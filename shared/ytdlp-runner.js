// @ts-check
'use strict';
// Running yt-dlp: every run goes through one queue (ytdlp-queue.js, #16), with the listener's YouTube sign-in
// (cookies) and the outgoing proxy added to its arguments. server.js makes one runner and hands its parts to the
// route modules; the processes it starts come from `spawn` (child-procs.js, so they're stopped when Uriel quits) and
// `command` (platform.js: which yt-dlp, and the JavaScript runtime it gets).
const fs = require('fs');
const { StringDecoder } = require('string_decoder');
const { createTaskQueue, lowerPriority: lowerProcPriority } = require('./ytdlp-queue');

/** @typedef {{ bin: string, args: string[], env?: NodeJS.ProcessEnv }} YtDlpCommand */
/** @typedef {{ priority?: string, reason?: string, key?: string, cacheMs?: number, onChild?: (proc: import('child_process').ChildProcess) => void }} YtDlpOpts */
/** @typedef {{ log: (level: string, message: string) => void }} RunnerLogger */

/**
 * @param {{
 *   spawn: (command: string, args: string[], options: { windowsHide?: boolean, env?: NodeJS.ProcessEnv }) => import('child_process').ChildProcess,
 *   command: (args: string[]) => YtDlpCommand,
 *   logger: RunnerLogger,
 *   debug?: boolean,
 *   onSignedIn?: () => void,
 *   lowerPriority?: (pid: number | undefined) => void,
 *   fileExists?: (file: string) => boolean,
 *   queue?: ReturnType<typeof createTaskQueue>,
 * }} deps
 */
function createYtDlpRunner(deps) {
  const { spawn, command, logger, debug = false, onSignedIn = () => {}, lowerPriority = lowerProcPriority, fileExists = fs.existsSync } = deps;

  // Settings → Integrations → YouTube: "Play with my YouTube sign-in" (google-library.js writes the cookies.txt).
  // Every yt-dlp run then goes as that signed-in user, which is what gets past "confirm you're not a bot".
  /** @type {string | null} */
  let cookiesFile = null;
  function setCookies(/** @type {string | null} */ file) {
    cookiesFile = file && fileExists(file) ? file : null;
    // signed in now: YouTube may let yt-dlp in again, so stop skipping it
    if (cookiesFile) onSignedIn();
  }
  // ---- a proxy for what goes out (Settings → Advanced → Proxy, computers only; Riff 43.2) ----
  // yt-dlp gets --proxy; fetch goes through Electron's session, which main.js points at the proxy. The fast YouTube
  // look-up (yt-fast.js) makes its own connections, so with a proxy it's skipped and yt-dlp does the look-ups.
  let outProxy = '';
  function setProxy(/** @type {string} */ url) { outProxy = url || ''; }
  const proxy = () => outProxy;

  // after --no-config, which yt-dlp wants first
  const insertAfterConfig = (/** @type {string[]} */ args, /** @type {string[]} */ extra) => {
    const at = args[0] === '--no-config' ? 1 : 0;
    return [...args.slice(0, at), ...extra, ...args.slice(at)];
  };
  function withProxy(/** @type {string[]} */ args) {
    if (!outProxy || !Array.isArray(args) || args.includes('--proxy')) return args;
    return insertAfterConfig(args, ['--proxy', outProxy]);
  }
  function withCookies(/** @type {string[]} */ args) {
    if (!cookiesFile || !Array.isArray(args) || args.includes('--cookies')) return args;
    return insertAfterConfig(args, ['--cookies', cookiesFile]);
  }

  // Every yt-dlp run goes through one queue (#16): each can start a JavaScript runtime at full CPU, so at
  // most two run at once (one for background work), a song the listener started goes first, identical
  // requests share one run, and background work that failed waits before it is tried again.
  // opts.priority: 'play' (someone is waiting on it), 'normal' or 'background'; opts.key dedupes,
  // opts.cacheMs remembers the output, opts.reason names the caller in the log.
  const queue = deps.queue || createTaskQueue({ limit: 2, backgroundLimit: 1 });

  function spawnYtDlp(/** @type {YtDlpCommand} */ cmd, /** @type {string} */ priority, /** @type {string | undefined} */ reason) {
    const proc = spawn(cmd.bin, cmd.args, { windowsHide: true, env: cmd.env });
    // background runs (and the JS runtime they start, which inherits it) yield to the app and the desktop
    if (priority !== 'play') lowerPriority(proc.pid);
    if (debug) {
      try { logger.log('info', `yt-dlp spawn [${reason || 'unknown'}/${priority}] ${cmd.args.filter((a) => !/^--(no-config|no-warnings|no-playlist)$/.test(a)).join(' ').slice(0, 300)} ${JSON.stringify(queue.stats())}`); } catch (_) {}
    }
    return proc;
  }

  /** @returns {Promise<string>} yt-dlp's output */
  function executeYtDlp(/** @type {string[]} */ args, timeoutMs = 25000, /** @type {YtDlpOpts} */ opts = {}) {
    const priority = opts.priority || 'normal';
    const queuedAt = Date.now();
    return queue.run(() => {
      const startedAt = Date.now();
      const run = runNow(args, timeoutMs, opts, priority);
      // with URIEL_DEBUG_YTDLP: how long a run waited for its slot and how long it took (#17)
      if (debug) run.then(() => 0, () => 1).then((failed) => { try { logger.log('info', `yt-dlp done [${opts.reason || 'unknown'}/${priority}] waited ${startedAt - queuedAt}ms ran ${Date.now() - startedAt}ms${failed ? ' (failed)' : ''}`); } catch (_) {} });
      return run;
    }, { key: opts.key, priority, cacheMs: opts.cacheMs });
  }

  function runNow(/** @type {string[]} */ args, /** @type {number} */ timeoutMs, /** @type {YtDlpOpts} */ opts, /** @type {string} */ priority) {
    return /** @type {Promise<string>} */ (new Promise((resolve, reject) => {
      const cmd = command(withProxy(withCookies(args)));
      const proc = spawnYtDlp(cmd, priority, opts.reason);
      if (opts && typeof opts.onChild === 'function') {
        try { opts.onChild(proc); } catch (_) {}
      }
      let stdout = '';
      let stderr = '';
      const outDecoder = new StringDecoder('utf8');
      const errDecoder = new StringDecoder('utf8');
      /** @type {ReturnType<typeof setTimeout> | null} */
      let timer = null;
      let timedOut = false;

      if (timeoutMs > 0) {
        // the queue slot is given back once the process has really gone ('close'), not when it is told to
        timer = setTimeout(() => {
          timedOut = true;
          try { proc.kill('SIGKILL'); } catch (e) {}
        }, timeoutMs);
      }

      if (proc.stdout) proc.stdout.on('data', (/** @type {Buffer} */ d) => { stdout += outDecoder.write(d); });
      if (proc.stderr) proc.stderr.on('data', (/** @type {Buffer} */ d) => { stderr += errDecoder.write(d); });

      proc.on('close', (code) => {
        if (timer) clearTimeout(timer);
        if (timedOut) {
          reject(new Error(`yt-dlp timed out after ${timeoutMs}ms`));
        } else if (code === 0) {
          resolve(stdout);
        } else {
          const firstArgs = (args || []).slice(0, 3).join(' ');
          const errSnippet = String(stderr || `code ${code}`).slice(0, 300);
          try { logger.log('error', `yt-dlp failed: ${firstArgs} - ${errSnippet}`); } catch (_) {}
          reject(new Error(stderr || `yt-dlp exited with code ${code}`));
        }
      });

      proc.on('error', (err) => {
        if (timer) clearTimeout(timer);
        const firstArgs = (args || []).slice(0, 3).join(' ');
        const errSnippet = String(err && err.message ? err.message : err).slice(0, 300);
        try { logger.log('error', `yt-dlp spawn error: ${firstArgs} - ${errSnippet}`); } catch (_) {}
        reject(err);
      });
    }));
  }

  return { executeYtDlp, spawnYtDlp, queue, lowerPriority, setCookies, setProxy, proxy, withCookies, withProxy };
}

module.exports = { createYtDlpRunner };
