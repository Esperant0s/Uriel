// @ts-check
// In-app updates for the computer: "Update" in the update banner (update-notifier.js) downloads the new build here,
// checks the maintainer's signature (once a signing key is set, update-core.js) and GitHub's SHA-256 for that file, and puts it in place of this one on "Restart now", or when
// Uriel quits after "Later". Nothing opens in the browser. What gets replaced depends on how Uriel was installed:
//  - portable: the single Uriel.exe from windows-latest (windows.yml); swapped by a small PowerShell script once
//    Uriel has let go of the file
//  - nsis: the installer from a versioned release, run silently
//  - appimage: the AppImage file itself, renamed over (Linux lets a running file be replaced)
//  - mac: the Uriel.app bundle, swapped by a shell script; the builds are unsigned, so macOS's own updater can't
// Builds without a stamped channel (local and dev builds, `npm start`) never update themselves.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { once } = require('events');
const { spawn, execFile } = require('child_process');
const updateCore = require('../shared/update-core');

function readBuildInfo(dir = path.join(__dirname, '..', 'shared')) {
  try {
    const text = fs.readFileSync(path.join(dir, 'build-info.js'), 'utf8');
    return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  } catch (e) {
    return { sha: 'dev' };
  }
}

/** @param {string} dir */
// actually writes a file: on Windows fs.access only looks at the read-only flag, not the folder's permissions
function writable(dir) {
  const probe = path.join(dir, `.uriel-write-test-${process.pid}`);
  try { fs.writeFileSync(probe, ''); fs.rmSync(probe, { force: true }); return true; } catch (e) { return false; }
}

// how this copy of Uriel was installed, or null when it can't replace itself
/** @param {{ build: { sha?: string, channel?: string } | null | undefined, platform?: string, env?: NodeJS.ProcessEnv, exePath?: string, packaged?: boolean }} o */
function installKind({ build, platform = process.platform, env = process.env, exePath = '', packaged = true }) {
  if (!build || !build.sha || build.sha === 'dev' || !packaged) return null;
  if (platform === 'win32' && build.channel === 'windows' && env.PORTABLE_EXECUTABLE_FILE
    && writable(path.dirname(env.PORTABLE_EXECUTABLE_FILE))) return 'portable';
  if (platform === 'win32' && build.channel === 'windows-setup') return 'nsis';
  if (platform === 'linux' && build.channel === 'linux' && env.APPIMAGE && writable(path.dirname(env.APPIMAGE))) return 'appimage';
  if (platform === 'darwin' && build.channel === 'mac') {
    const bundle = macBundle(exePath);
    // a quarantined app run straight from Downloads is moved to a read-only spot by macOS (App Translocation)
    if (bundle && !bundle.includes('/AppTranslocation/') && writable(path.dirname(bundle))) return 'mac';
  }
  return null;
}

// .../Uriel.app/Contents/MacOS/Uriel -> .../Uriel.app
/** @param {unknown} exePath */
function macBundle(exePath) {
  const bundle = path.resolve(String(exePath || ''), '..', '..', '..');
  return /\.app$/.test(bundle) ? bundle : null;
}

// the maintainer's signature on a build (update-core.js checkSignature): Ed25519, key and signature in base64
/** @param {string} text @param {string} signature @param {string} key */
function verifyEd25519(text, signature, key) {
  const publicKey = crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' });
  return crypto.verify(null, Buffer.from(text), publicKey, Buffer.from(signature, 'base64'));
}

// Where GitHub's release files are also served, for places where GitHub's own downloads are slow or blocked. Only
// tried after GitHub itself failed, and a file from them still has to match GitHub's checksum before it's used.
const MIRRORS = ['https://ghfast.top/', 'https://ghp.ci/'];

// Streams url to dest, checking the size and SHA-256 on the way; dest only appears once both match.
// mirror: one of MIRRORS to fetch the GitHub url through.
/** @param {{ fetch: (url: string, init?: RequestInit) => Promise<Response>, url: string, sha256?: string, size?: number, dest: string, onProgress?: (p: { received: number, total: number }) => void, signal?: AbortSignal, mirror?: string }} o */
async function download({ fetch, url, sha256, size, dest, onProgress = () => {}, signal, mirror = '' }) {
  if (!updateCore.isGithubUrl(url)) throw new Error('not a GitHub download');
  if (mirror && (!MIRRORS.includes(mirror) || !sha256 || !size)) throw new Error('not a known mirror');
  const res = await fetch(mirror + url, { redirect: 'follow', signal });
  if (!res.ok || !res.body) throw new Error(`download failed (HTTP ${res.status})`);
  if (!mirror && res.url && !updateCore.isGithubUrl(res.url)) throw new Error('redirected away from GitHub');
  const total = size || Number(res.headers.get('content-length')) || 0;
  const part = `${dest}.part`;
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(part);
  let received = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      received += value.length;
      if (!out.write(value)) await once(out, 'drain');
      onProgress({ received, total });
    }
    await new Promise((/** @type {(value?: void) => void} */ resolve, reject) => out.end((/** @type {Error | null | undefined} */ e) => (e ? reject(e) : resolve())));
    if (size && received !== size) throw new Error('download incomplete');
    if (hash.digest('hex') !== sha256) throw new Error("download doesn't match GitHub's checksum");
    fs.renameSync(part, dest);
  } catch (e) {
    out.destroy();
    fs.rmSync(part, { force: true });
    throw e;
  }
}

// Windows: wait until Uriel has let go of its exe (the portable launcher holds it a moment after the app quits),
// then put the new one in its place or run the installer. If that fails the old Uriel is still there, so it's
// started again rather than leaving nothing running. The new exe is copied next to the old one first, since a
// move out of %TEMP% can be a copy to another drive and a half-copied exe wouldn't start.
const WINDOWS_SCRIPT = `param([int]$WaitPid, [string]$Kind, [string]$Src, [string]$Dst, [int]$Relaunch, [string]$Exe)
Wait-Process -Id $WaitPid -Timeout 60 -ErrorAction SilentlyContinue
if ($Kind -eq 'nsis') {
  $installArgs = @('/S')
  if ($Relaunch -eq 1) { $installArgs += '--force-run' }
  $code = 1
  try {
    $p = Start-Process -FilePath $Src -ArgumentList $installArgs -PassThru -ErrorAction Stop
    $p.WaitForExit()   # not -Wait, that would also wait for the Uriel it starts
    $code = $p.ExitCode
  } catch {}
  if ($code -ne 0 -and $Relaunch -eq 1) { Start-Process -FilePath $Exe }
  exit $code
}
$tmp = "$Dst.new"
$ok = $false
$deadline = (Get-Date).AddMinutes(2)
while (-not $ok -and (Get-Date) -lt $deadline) {
  try {
    Copy-Item -LiteralPath $Src -Destination $tmp -Force -ErrorAction Stop
    Move-Item -LiteralPath $tmp -Destination $Dst -Force -ErrorAction Stop
    $ok = $true
  } catch { Start-Sleep -Milliseconds 500 }
}
Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
if ($Relaunch -eq 1) { Start-Process -FilePath $Dst }
if (-not $ok) { exit 1 }
`;

// Mac: once Uriel has quit, swap the bundle (keeping the old one until the new one is in place), clear the
// download quarantine the unsigned app would otherwise be stopped by, and open it again. If the swap fails the
// old app is put back and opened, so Uriel doesn't just disappear.
const MAC_SCRIPT = `#!/bin/sh
pid="$1"; new="$2"; app="$3"; relaunch="$4"
i=0
while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 120 ]; do sleep 0.5; i=$((i + 1)); done
old="$app.old-$$"
status=0
if mv "$app" "$old"; then
  if mv "$new" "$app"; then
    rm -rf "$old"
    xattr -cr "$app" 2>/dev/null
  else
    # a half-moved copy would otherwise end up with the old app inside it
    rm -rf "$app"
    mv "$old" "$app"
    status=1
  fi
else
  status=1
fi
[ "$relaunch" = 1 ] && open "$app"
exit $status
`;

// Linux: start the new AppImage once this one has quit
const APPIMAGE_RELAUNCH = 'i=0; while kill -0 "$1" 2>/dev/null && [ "$i" -lt 100 ]; do sleep 0.2; i=$((i + 1)); done; exec "$2"';

// the environment for the new AppImage: without what the old one's launcher pointed into its own mount
// (APPDIR, its libraries and schemas, and those entries in PATH and XDG_DATA_DIRS), which is gone by then
/** @param {NodeJS.ProcessEnv} env */
function appImageEnv(env) {
  const mount = env.APPDIR;
  const out = { ...env };
  for (const key of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD']) delete out[key];
  if (!mount) return out;
  for (const [key, value] of Object.entries(out)) {
    if (typeof value !== 'string' || !value.includes(mount)) continue;
    const kept = value.split(':').filter((p) => p && !p.startsWith(mount));
    if (kept.length) out[key] = kept.join(':');
    else delete out[key];
  }
  return out;
}

function register() {
  const { app, ipcMain, net } = require('electron');
  const build = readBuildInfo();
  const kind = installKind({ build, exePath: app.getPath('exe'), packaged: app.isPackaged });
  const workDir = path.join(os.tmpdir(), 'uriel-update');
  const appImage = process.env.APPIMAGE || '';
  /** @type {Promise<{ ok: boolean, version?: string, error?: string }> | null} */
  let downloading = null;
  /** @type {{ kind: string | null, file: string, version: string } | null} */
  let staged = null; // { kind, file, version } once a verified update is ready to go in
  let applied = false;

  // what the last update left behind (the scripts, the installer); that installer can still be running just after
  // it starts the new Uriel, so this is allowed to fail
  try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (e) {}

  ipcMain.handle('updater-supported', () => !!kind);

  ipcMain.handle('updater-download', async (event) => {
    if (!kind) return { ok: false, error: 'unsupported' };
    if (staged) return { ok: true, version: staged.version };
    if (!downloading) {
      downloading = fetchUpdate((/** @type {{ received: number, total: number }} */ p) => { if (!event.sender.isDestroyed()) event.sender.send('updater-progress', p); })
        .then((s) => { staged = s; return { ok: true, version: s.version }; })
        .catch((/** @type {Error} */ e) => ({ ok: false, error: e.message }))
        .finally(() => { downloading = null; });
    }
    return downloading;
  });

  // "Restart now": on success Uriel exits here and the answer never arrives
  ipcMain.handle('updater-install', async () => {
    if (!staged || applied) return { ok: false, error: 'nothing downloaded' };
    try {
      await apply(true);
      return { ok: true };
    } catch (e) {
      applied = false;
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  // "Later": the downloaded update goes in as Uriel quits
  app.on('will-quit', () => {
    if (staged && !applied) apply(false).catch(() => {});
  });

  /** @param {(p: { received: number, total: number }) => void} onProgress */
  async function fetchUpdate(onProgress) {
    const api = /** @type {string} */ (updateCore.releaseApi(build.repo, build.channel));
    const res = await net.fetch(api, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const rel = await res.json();
    if (!updateCore.isNewer(rel, build, build.channel)) throw new Error('no newer build');
    const asset = updateCore.installAsset(rel, String(kind), process.arch);
    if (!asset) throw new Error('no verified download in this release');
    // before anything is downloaded: a build the maintainer hasn't signed is left to the browser download
    const unsigned = await updateCore.checkSignature(asset, verifyEd25519);
    if (unsigned) throw new Error(unsigned);
    const version = /** @type {{ version: string }} */ (updateCore.describe(rel, build, build.channel)).version;

    // the AppImage is downloaded next to the old one, so putting it in place is a rename on the same disk
    const dir = kind === 'appimage' ? path.dirname(appImage) : workDir;
    fs.mkdirSync(dir, { recursive: true });
    const file = kind === 'appimage' ? path.join(dir, `.${path.basename(appImage)}.update`) : path.join(dir, asset.name);
    fs.rmSync(file, { recursive: true, force: true });
    let last = 0;
    const get = (/** @type {string} */ mirror) => download({
      fetch: net.fetch, url: asset.url, sha256: asset.sha256, size: asset.size, dest: file, mirror,
      onProgress: (p) => { const now = Date.now(); if (now - last > 150 || p.received === p.total) { last = now; onProgress(p); } },
    });
    try {
      await get('');
    } catch (e) {
      // GitHub's download failed: the mirrors, one after the other, with the same checks
      let done = false;
      for (const mirror of MIRRORS) {
        try { await get(mirror); done = true; break; } catch (_) {}
      }
      if (!done) throw e;
    }
    if (kind === 'appimage') fs.chmodSync(file, 0o755);
    if (kind === 'mac') return { kind, file: await unzipApp(file), version };
    return { kind, file, version };
  }

  /** @param {string} zip */
  async function unzipApp(zip) {
    const out = path.join(workDir, 'app');
    fs.rmSync(out, { recursive: true, force: true });
    await new Promise((/** @type {(value?: void) => void} */ resolve, reject) => execFile('/usr/bin/ditto', ['-x', '-k', zip, out], (e) => (e ? reject(e) : resolve())));
    fs.rmSync(zip, { force: true });
    const name = fs.readdirSync(out).find((n) => n.endsWith('.app'));
    if (!name) throw new Error('no app in the download');
    return path.join(out, name);
  }

  // resolves once the helper has actually started, so Uriel never quits with nothing there to bring it back
  /** @param {string} cmd @param {string[]} args @param {import('child_process').SpawnOptions} [options] */
  function runDetached(cmd, args, options = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, ...options });
      child.unref();
      child.once('error', reject);
      child.once('spawn', resolve);
    });
  }

  /** @param {boolean} relaunch */
  async function apply(relaunch) {
    applied = true;
    const { file } = /** @type {{ file: string }} */ (staged);
    if (kind === 'appimage') {
      fs.renameSync(file, appImage);
      staged = null; // it's in place now, even if the relaunch below fails
      // not app.relaunch(): its helper is this build's binary, inside the AppImage's mount that goes away as Uriel
      // quits, and the new AppImage then can't mount ("Cannot mount AppImage, please check your FUSE setup")
      if (relaunch) {
        await runDetached('/bin/sh', ['-c', APPIMAGE_RELAUNCH, 'uriel-update', String(process.pid), appImage],
          { cwd: path.dirname(appImage), env: appImageEnv(process.env) });
        app.exit(0);
      }
      return;
    }
    if (kind === 'portable' || kind === 'nsis') {
      const script = path.join(workDir, 'apply-update.ps1');
      fs.writeFileSync(script, WINDOWS_SCRIPT);
      await runDetached('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script,
        '-WaitPid', String(process.pid), '-Kind', kind, '-Src', file, '-Dst', process.env.PORTABLE_EXECUTABLE_FILE || '', '-Relaunch', relaunch ? '1' : '0', '-Exe', process.execPath]);
    } else if (kind === 'mac') {
      const script = path.join(workDir, 'apply-update.sh');
      fs.writeFileSync(script, MAC_SCRIPT, { mode: 0o755 });
      await runDetached('/bin/sh', [script, String(process.pid), file, /** @type {string} */ (macBundle(app.getPath('exe'))), relaunch ? '1' : '0']);
    }
    if (relaunch) app.exit(0);
  }
}

module.exports = { register, readBuildInfo, installKind, macBundle, download, verifyEd25519, appImageEnv, WINDOWS_SCRIPT, MAC_SCRIPT, APPIMAGE_RELAUNCH };
