// @ts-check
const { app, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const linuxIcon = require('./linux-icon');

const NAME = 'Uriel';
const COMMENT = 'Uriel - music player';
// Must match build.appId (package.json) and the ID main.js gives the process, so the Start Menu shortcut, a pinned
// taskbar icon and the running window all share one taskbar identity. Ported from riff-muriel (#23 there).
const APP_ID = 'io.github.esperant0s.uriel';

function winShortcutPath() {
  return path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${NAME}.lnk`);
}

function quickLaunchDir() {
  return path.join(app.getPath('appData'), 'Microsoft', 'Internet Explorer', 'Quick Launch');
}

function winTaskbarDir() {
  return path.join(quickLaunchDir(), 'User Pinned', 'TaskBar');
}

// Pins made from a running window have no matching Start Menu shortcut, so Windows keeps them in an
// ImplicitAppShortcuts\<id> folder instead of the TaskBar folder.
function implicitAppShortcutsDir() {
  return path.join(quickLaunchDir(), 'ImplicitAppShortcuts');
}

function linuxDesktopPath() {
  return linuxIcon.paths().desktop;
}

function linuxIconPath() {
  return linuxIcon.paths().appIcon;
}

function getLauncherInfo() {
  if (process.platform === 'win32') {
    if (!app.isPackaged) return { platform: 'win32', canInstall: false, installed: false, reason: 'Available in the installed app' };
    return { platform: 'win32', canInstall: true, installed: fs.existsSync(winShortcutPath()), reason: '' };
  }
  if (process.platform === 'linux') {
    if (!process.env.APPIMAGE) return { platform: 'linux', canInstall: false, installed: false, reason: 'Available when Uriel runs as an AppImage' };
    try { linuxIcon.adoptOldEntry(os.homedir(), process.env.APPIMAGE); } catch (e) {}
    return { platform: 'linux', canInstall: true, installed: fs.existsSync(linuxDesktopPath()), reason: '' };
  }
  return { platform: process.platform, canInstall: false, installed: false, reason: 'Not supported on this system' };
}

// The portable build runs from a temporary folder that disappears when the app closes, so shortcuts point at the
// outer portable launcher instead.
function launchTarget() {
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
}

/**
 * @param {string} lnk
 * @param {string} target
 */
function writeWindowsShortcut(lnk, target) {
  fs.mkdirSync(path.dirname(lnk), { recursive: true });
  /** @type {Electron.ShortcutDetails} */
  const options = { target, cwd: path.dirname(target), description: COMMENT, icon: target, iconIndex: 0, appUserModelId: APP_ID };
  return shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', options);
}

// Windows takes a shortcut's AppUserModelID from its target unless the link carries one. Only links that launch
// Uriel (or already carry its ID) are touched.
/** @param {Electron.ShortcutDetails | null | undefined} details */
function isUrielShortcut(details) {
  if (!details) return false;
  if (details.appUserModelId === APP_ID) return true;
  return path.basename(String(details.target || '')).toLowerCase() === `${NAME.toLowerCase()}.exe`;
}

/**
 * @param {string | undefined} a
 * @param {string | undefined} b
 */
function samePath(a, b) {
  if (!a || !b) return false;
  return path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();
}

/**
 * @param {string} lnk
 * @param {string} target
 */
function repairWindowsShortcut(lnk, target) {
  try {
    if (!fs.existsSync(lnk)) return false;
    const details = shell.readShortcutLink(lnk);
    if (!isUrielShortcut(details)) return false;
    if (samePath(details.target, target) && details.appUserModelId === APP_ID && samePath(details.icon, target)) return true;
    return writeWindowsShortcut(lnk, target);
  } catch (e) {
    return false;
  }
}

/** @param {string} dir */
function shortcutsIn(dir) {
  /** @type {string[]} */
  const found = [];
  /** @type {fs.Dirent[]} */
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return found; }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.lnk')) continue;
    const lnk = path.join(dir, entry.name);
    try { if (isUrielShortcut(shell.readShortcutLink(lnk))) found.push(lnk); } catch (e) {}
  }
  return found;
}

function pinnedUrielShortcuts() {
  const found = shortcutsIn(winTaskbarDir());
  /** @type {fs.Dirent[]} */
  let groups = [];
  try { groups = fs.readdirSync(implicitAppShortcutsDir(), { withFileTypes: true }); } catch (e) {}
  for (const group of groups) {
    if (group.isDirectory()) found.push(...shortcutsIn(path.join(implicitAppShortcutsDir(), group.name)));
  }
  return found;
}

// Pins and Start Menu entries made by older builds point at the temporary extraction folder and carry no
// AppUserModelID: Windows then showed a second icon beside the pin, and the pin stopped opening Uriel after an
// update. Every start rewrites Uriel's own shortcuts to launch the current build under the shared ID; other
// applications' pins are left alone.
function repairWindowsShortcuts() {
  if (process.platform !== 'win32' || !app.isPackaged) return { ok: false, repaired: /** @type {string[]} */ ([]) };
  const target = launchTarget();
  const repaired = [];
  for (const lnk of new Set([winShortcutPath(), ...pinnedUrielShortcuts()])) {
    if (repairWindowsShortcut(lnk, target)) repaired.push(lnk);
  }
  return { ok: repaired.length > 0, repaired };
}

/** @param {string} target */
function retargetPinnedShortcuts(target) {
  if (process.platform !== 'win32' || !app.isPackaged) return { ok: false, retargeted: /** @type {string[]} */ ([]) };
  const retargeted = [];
  for (const lnk of new Set(pinnedUrielShortcuts())) {
    if (repairWindowsShortcut(lnk, target)) retargeted.push(lnk);
  }
  return { ok: retargeted.length > 0, retargeted };
}

// A window hidden in the tray has no taskbar button, so clicking the pin starts its target. While hidden, the
// pins point at the running (extracted) executable, so restoring the window only starts a second process that
// hands focus back, instead of unpacking the whole portable build again (19 s down to 0.3 s in riff-muriel). The
// Start Menu shortcut always keeps the stable target, so there is a working entry even after a crash.
function pointPinsAtRunningApp() {
  return retargetPinnedShortcuts(process.execPath);
}

function pointPinsAtInstall() {
  return retargetPinnedShortcuts(launchTarget());
}

function installWindows() {
  return { ok: writeWindowsShortcut(winShortcutPath(), launchTarget()) };
}

/** @param {string} file */
function quoteExec(file) {
  return '"' + file.replace(/(["`$\\])/g, '\\$1').replace(/%/g, '%%') + '"';
}

function installLinux() {
  const image = process.env.APPIMAGE;
  if (!image) return { ok: false };
  try { fs.chmodSync(image, 0o755); } catch (e) {}
  const desktop = linuxDesktopPath();
  const iconDest = linuxIconPath();
  let icon = 'audio-x-generic';
  try {
    fs.mkdirSync(path.dirname(iconDest), { recursive: true });
    fs.writeFileSync(iconDest, fs.readFileSync(path.join(__dirname, '..', 'shared', 'assets', 'icon.png')));
    icon = iconDest;
  } catch (e) {}
  const lines = [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    `Name=${NAME}`,
    'GenericName=Music Player',
    `Comment=${COMMENT}`,
    `Exec=${quoteExec(image)} %U`,
    `TryExec=${image}`,
    `Icon=${icon}`,
    'Terminal=false',
    'Categories=AudioVideo;Audio;Player;Music;',
    `StartupWMClass=${app.getName()}`,
    'StartupNotify=true',
    ''
  ];
  fs.mkdirSync(path.dirname(desktop), { recursive: true });
  fs.writeFileSync(desktop, lines.join('\n'));
  fs.chmodSync(desktop, 0o755);
  execFile('update-desktop-database', [path.dirname(desktop)], () => {});
  return { ok: true };
}

function installLauncher() {
  try {
    if (!getLauncherInfo().canInstall) return { ok: false };
    if (process.platform === 'win32') return installWindows();
    if (process.platform === 'linux') return installLinux();
  } catch (e) {}
  return { ok: false };
}

module.exports = { APP_ID, getLauncherInfo, installLauncher, repairWindowsShortcuts, pointPinsAtRunningApp, pointPinsAtInstall };
