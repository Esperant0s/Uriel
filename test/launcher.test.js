'use strict';

// desktop/launcher.js on Windows: Uriel's Start Menu shortcut and taskbar pins launch the current build under the
// shared AppUserModelID, and point at the running copy only while the window is hidden in the tray. Ported from
// riff-muriel's launcher tests. Runs on any system: Electron's shortcut calls are an in-memory store and the
// platform reads as win32 while launcher.js is in use.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const APP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'uriel-launcher-'));
const EXE = path.join(APP_DATA, 'apps', 'Uriel.exe');
const TEMP_EXE = path.join(APP_DATA, 'Temp', 'extracted', 'Uriel.exe');
const START_MENU = path.join(APP_DATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Uriel.lnk');
const TASKBAR_DIR = path.join(APP_DATA, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar');
const TASKBAR = path.join(TASKBAR_DIR, 'Uriel.lnk');
const IMPLICIT_DIR = path.join(APP_DATA, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'ImplicitAppShortcuts', '0123abcd');
const IMPLICIT = path.join(IMPLICIT_DIR, 'Uriel.lnk');
const OTHER = path.join(TASKBAR_DIR, 'Other.lnk');

fs.mkdirSync(path.dirname(EXE), { recursive: true });
fs.writeFileSync(EXE, '');
fs.mkdirSync(TASKBAR_DIR, { recursive: true });

/** @type {Map<string, object>} */
const links = new Map();
const electron = {
  app: { isPackaged: true, getPath: () => APP_DATA, getName: () => 'Uriel' },
  shell: {
    readShortcutLink(/** @type {string} */ linkPath) {
      const value = links.get(path.resolve(linkPath));
      if (!value) throw new Error('shortcut not found');
      return Object.assign({}, value);
    },
    writeShortcutLink(/** @type {string} */ linkPath, /** @type {string} */ operation, /** @type {object} */ options) {
      const key = path.resolve(linkPath);
      if (operation === 'create' && links.has(key)) return false;
      links.set(key, Object.assign({}, options));
      return true;
    },
  },
};

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
const asWindows = () => Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
const restorePlatform = () => Object.defineProperty(process, 'platform', /** @type {PropertyDescriptor} */ (realPlatform));

const originalLoad = Module._load;
Module._load = function (/** @type {string} */ request, /** @type {any[]} */ ...rest) {
  if (request === 'electron') return electron;
  return originalLoad.call(this, request, ...rest);
};
const launcher = require('../desktop/launcher');
Module._load = originalLoad;

test.after(() => {
  restorePlatform();
  try { fs.rmSync(APP_DATA, { recursive: true, force: true }); } catch (e) {}
});

function reset() {
  links.clear();
  for (const link of [START_MENU, TASKBAR, IMPLICIT, OTHER]) {
    try { fs.unlinkSync(link); } catch (e) {}
  }
  process.env.PORTABLE_EXECUTABLE_FILE = EXE;
  electron.app.isPackaged = true;
  asWindows();
}

/** @param {string} linkPath @param {object} details */
function addLink(linkPath, details) {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.writeFileSync(linkPath, '');
  links.set(path.resolve(linkPath), details);
}

/** @param {string} linkPath */
const linkAt = (linkPath) => /** @type {Record<string, unknown>} */ (links.get(path.resolve(linkPath)));

test('the shared ID matches build.appId in package.json', () => {
  assert.strictEqual(launcher.APP_ID, require('../package.json').build.appId);
});

test('installs a Start Menu shortcut that carries the shared AppUserModelID', () => {
  reset();
  assert.strictEqual(launcher.installLauncher().ok, true);
  assert.strictEqual(linkAt(START_MENU).target, EXE);
  assert.strictEqual(linkAt(START_MENU).appUserModelId, launcher.APP_ID);
});

test('repairs a stale Start Menu shortcut left by an older build', () => {
  reset();
  addLink(START_MENU, { target: TEMP_EXE, icon: TEMP_EXE, description: 'Uriel' });
  launcher.repairWindowsShortcuts();
  assert.strictEqual(linkAt(START_MENU).target, EXE);
  assert.strictEqual(linkAt(START_MENU).icon, EXE);
  assert.strictEqual(linkAt(START_MENU).appUserModelId, launcher.APP_ID);
});

test('repairs a pinned taskbar shortcut that points at the temporary extraction folder', () => {
  reset();
  addLink(TASKBAR, { target: TEMP_EXE, icon: TEMP_EXE, description: 'Uriel' });
  assert.deepStrictEqual(launcher.repairWindowsShortcuts().repaired, [TASKBAR]);
  assert.strictEqual(linkAt(TASKBAR).target, EXE);
  assert.strictEqual(linkAt(TASKBAR).appUserModelId, launcher.APP_ID);
});

test('repairs a pin Windows stored under ImplicitAppShortcuts', () => {
  reset();
  addLink(IMPLICIT, { target: TEMP_EXE, icon: TEMP_EXE, description: 'Uriel' });
  assert.deepStrictEqual(launcher.repairWindowsShortcuts().repaired, [IMPLICIT]);
  assert.strictEqual(linkAt(IMPLICIT).target, EXE);
});

test('points pins at the running executable while the window is hidden in the tray', () => {
  reset();
  addLink(TASKBAR, { target: EXE, icon: EXE, appUserModelId: launcher.APP_ID });
  assert.deepStrictEqual(launcher.pointPinsAtRunningApp().retargeted, [TASKBAR]);
  assert.strictEqual(linkAt(TASKBAR).target, process.execPath);
  assert.strictEqual(linkAt(TASKBAR).appUserModelId, launcher.APP_ID);
});

test('puts the stable target back when the window is shown again', () => {
  reset();
  addLink(TASKBAR, { target: process.execPath, icon: process.execPath, appUserModelId: launcher.APP_ID });
  launcher.pointPinsAtInstall();
  assert.strictEqual(linkAt(TASKBAR).target, EXE);
  assert.strictEqual(linkAt(TASKBAR).icon, EXE);
});

test('the Start Menu shortcut keeps the stable target while the window is hidden', () => {
  reset();
  addLink(START_MENU, { target: EXE, icon: EXE, appUserModelId: launcher.APP_ID });
  launcher.pointPinsAtRunningApp();
  assert.strictEqual(linkAt(START_MENU).target, EXE);
});

test('leaves other applications pinned to the taskbar alone', () => {
  reset();
  const notepad = { target: 'C:\\Windows\\System32\\notepad.exe', icon: 'C:\\Windows\\System32\\notepad.exe' };
  addLink(OTHER, notepad);
  launcher.repairWindowsShortcuts();
  launcher.pointPinsAtRunningApp();
  assert.deepStrictEqual(linkAt(OTHER), notepad);
});

test('does nothing when the app is not packaged or not on Windows', () => {
  reset();
  electron.app.isPackaged = false;
  addLink(TASKBAR, { target: TEMP_EXE, icon: TEMP_EXE });
  assert.deepStrictEqual(launcher.repairWindowsShortcuts(), { ok: false, repaired: [] });
  assert.strictEqual(linkAt(TASKBAR).target, TEMP_EXE);
  electron.app.isPackaged = true;
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
  assert.deepStrictEqual(launcher.pointPinsAtRunningApp(), { ok: false, retargeted: [] });
  assert.strictEqual(linkAt(TASKBAR).target, TEMP_EXE);
});
