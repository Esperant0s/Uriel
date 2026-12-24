'use strict';

// Running yt-dlp (shared/ytdlp-runner.js) with the process faked: what a run hands back, how a failure, a timeout
// and a process that can't start end, and the sign-in cookies and the proxy every run gets.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createYtDlpRunner } = require('../shared/ytdlp-runner');

// a yt-dlp process the test ends by hand: proc.finish(code, out, err)
function fakeProc() {
  const proc = /** @type {any} */ (new EventEmitter());
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.pid = 4242;
  proc.killed = null;
  proc.kill = (signal) => { proc.killed = signal; setImmediate(() => proc.emit('close', null)); };
  proc.finish = (code, out = '', err = '') => {
    if (out) proc.stdout.write(out);
    if (err) proc.stderr.write(err);
    setImmediate(() => proc.emit('close', code));
  };
  return proc;
}

function make(o = {}) {
  const runs = [];
  const logs = [];
  const lowered = [];
  const runner = createYtDlpRunner({
    spawn: (bin, args, options) => {
      const proc = fakeProc();
      runs.push({ bin, args, options, proc });
      if (o.onSpawn) o.onSpawn(proc, args);
      return proc;
    },
    command: (args) => ({ bin: 'yt-dlp', args }),
    logger: { log: (level, message) => logs.push([level, message]) },
    lowerPriority: (pid) => lowered.push(pid),
    ...o.deps,
  });
  return { runner, runs, logs, lowered };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uriel-ytdlp-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("a run hands back yt-dlp's output", async () => {
  const { runner, runs } = make({ onSpawn: (proc) => proc.finish(0, 'https://example.test/a.webm\n') });
  assert.equal(await runner.executeYtDlp(['-g', 'x']), 'https://example.test/a.webm\n');
  assert.deepEqual(runs[0].args, ['-g', 'x']);
  assert.equal(runs[0].options.windowsHide, true);
});

test('a run that fails rejects with what yt-dlp said, and the failure is logged', async () => {
  const { runner, logs } = make({ onSpawn: (proc) => proc.finish(1, '', 'ERROR: [youtube] abc: Video unavailable') });
  await assert.rejects(runner.executeYtDlp(['-g', 'https://www.youtube.com/watch?v=abc']), /Video unavailable/);
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], 'error');
  assert.match(logs[0][1], /yt-dlp failed: -g https:\/\/www\.youtube\.com\/watch\?v=abc - ERROR/);
});

test('a run without output on stderr names its exit code', async () => {
  const { runner } = make({ onSpawn: (proc) => proc.finish(2) });
  await assert.rejects(runner.executeYtDlp(['-g', 'x']), /yt-dlp exited with code 2/);
});

test('a run that takes too long is killed, and its slot is free once the process has gone', async () => {
  const { runner, runs } = make();
  await assert.rejects(runner.executeYtDlp(['-g', 'slow'], 20), /yt-dlp timed out after 20ms/);
  assert.equal(runs[0].proc.killed, 'SIGKILL');
  assert.equal(runner.queue.stats().running.total, 0);
});

test('a yt-dlp that cannot start rejects with the reason', async () => {
  const { runner, logs } = make({ onSpawn: (proc) => setImmediate(() => proc.emit('error', new Error('spawn yt-dlp ENOENT'))) });
  await assert.rejects(runner.executeYtDlp(['-g', 'x']), /ENOENT/);
  assert.match(logs[0][1], /yt-dlp spawn error: -g x - spawn yt-dlp ENOENT/);
});

test('background runs yield to the app; a song the listener started does not', async () => {
  const { runner, lowered } = make({ onSpawn: (proc) => proc.finish(0, 'ok') });
  await runner.executeYtDlp(['a'], 1000, { priority: 'background' });
  await runner.executeYtDlp(['b'], 1000, { priority: 'normal' });
  assert.deepEqual(lowered, [4242, 4242]);
  await runner.executeYtDlp(['c'], 1000, { priority: 'play' });
  assert.equal(lowered.length, 2);
});

test('two callers asking for the same thing share one run', async () => {
  const { runner, runs } = make({ onSpawn: (proc) => setTimeout(() => proc.finish(0, 'shared'), 10) });
  const [a, b] = await Promise.all([
    runner.executeYtDlp(['-g', 'x'], 1000, { key: 'g:x' }),
    runner.executeYtDlp(['-g', 'x'], 1000, { key: 'g:x' }),
  ]);
  assert.equal(a, 'shared');
  assert.equal(b, 'shared');
  assert.equal(runs.length, 1);
});

test('onChild gets the process, so a caller can stop it', async () => {
  let child = null;
  const { runner, runs } = make({ onSpawn: (proc) => proc.finish(0, 'x') });
  await runner.executeYtDlp(['a'], 1000, { onChild: (proc) => { child = proc; } });
  assert.equal(child, runs[0].proc);
});

test('with the YouTube sign-in every run gets the cookie file, after --no-config; a missing file is not passed', async () => {
  let signedIn = 0;
  const { runner, runs } = make({ deps: { onSignedIn: () => { signedIn++; } }, onSpawn: (proc) => proc.finish(0, 'ok') });
  const file = path.join(tmp, 'youtube-cookies.txt');
  fs.writeFileSync(file, '# Netscape HTTP Cookie File\n');
  const args = ['--no-config', '-g', '--', 'https://www.youtube.com/watch?v=abcdefghijk'];
  assert.deepEqual(runner.withCookies(args), args, 'off: unchanged');

  runner.setCookies(file);
  assert.equal(signedIn, 1, 'signing in ends the pause on yt-dlp');
  await runner.executeYtDlp(args);
  assert.deepEqual(runs[0].args, ['--no-config', '--cookies', file, '-g', '--', 'https://www.youtube.com/watch?v=abcdefghijk']);
  // a caller that passes its own cookies keeps them
  assert.deepEqual(runner.withCookies(['--cookies', 'mine.txt', '-g']), ['--cookies', 'mine.txt', '-g']);
  // without --no-config they go first
  assert.deepEqual(runner.withCookies(['-g', 'x']), ['--cookies', file, '-g', 'x']);

  runner.setCookies(null);
  assert.deepEqual(runner.withCookies(args), args, 'off again');
  runner.setCookies(path.join(tmp, 'missing.txt'));
  assert.deepEqual(runner.withCookies(args), args, 'a file that is gone is not passed');
  assert.equal(signedIn, 1);
});

test('with a proxy set every run goes through it, next to the cookies', async () => {
  const { runner, runs } = make({ onSpawn: (proc) => proc.finish(0, 'ok') });
  assert.equal(runner.proxy(), '');
  runner.setProxy('socks5://127.0.0.1:1080');
  assert.equal(runner.proxy(), 'socks5://127.0.0.1:1080');
  const file = path.join(tmp, 'cookies-2.txt');
  fs.writeFileSync(file, '');
  runner.setCookies(file);
  await runner.executeYtDlp(['--no-config', '-g', 'x']);
  assert.deepEqual(runs[0].args, ['--no-config', '--proxy', 'socks5://127.0.0.1:1080', '--cookies', file, '-g', 'x']);
  assert.deepEqual(runner.withProxy(['--proxy', 'http://mine', '-g']), ['--proxy', 'http://mine', '-g']);
  runner.setProxy('');
  assert.deepEqual(runner.withProxy(['-g']), ['-g']);
});
