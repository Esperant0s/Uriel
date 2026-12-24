// Starts the desktop app on an empty data folder and checks that it loads: no script throws, app.js ran to its
// end, and every part it is split into set itself up. `npm run smoke`; CI runs it on every push (test.yml).
// What it can't see: whether songs play (that needs yt-dlp and the network), and the phone apps.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const electron = createRequire(import.meta.url)('electron');
const PORT = 9339;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = mkdtempSync(join(tmpdir(), 'uriel-smoke-'));
// its own home, data and settings, so a run never reads or touches a real Uriel on this computer
const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, URIEL_DATA_DIR: join(tmp, 'data'), XDG_CONFIG_HOME: join(tmp, 'config'), APPDATA: join(tmp, 'config'), LOCALAPPDATA: join(tmp, 'config') };
// as if the welcome screen had been seen: a first run opens welcome.html, and this is about the app itself
mkdirSync(env.URIEL_DATA_DIR, { recursive: true });
writeFileSync(join(env.URIEL_DATA_DIR, '.urieltutorial'), '');
const args = [`--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'profile')}`];
// CI has no user namespace sandbox for Chromium to use, and no graphics card
if (process.env.CI) args.push('--no-sandbox', '--disable-gpu');
const app = spawn(electron, [...args, root], { env, stdio: ['ignore', 'pipe', 'pipe'] });
// what the app itself printed, for when it never gets as far as a window
let said = '';
let exited = null;
for (const out of [app.stdout, app.stderr]) out.on('data', (d) => { said = (said + d).slice(-4000); });
app.on('exit', (code, signal) => { exited = signal || code; });

let failed = [];
try {
  let page = null;
  for (let i = 0; i < 120 && !page && exited === null; i++) {
    try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((p) => p.type === 'page' && /index\.html/.test(p.url)); } catch (e) {}
    if (!page) await sleep(500);
  }
  if (!page) throw new Error(`the app's window never appeared${exited !== null ? ` (it quit: ${exited})` : ''}\n--- what the app printed ---\n${said.trim() || '(nothing)'}`);

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  let id = 0;
  const waiting = new Map();
  const thrown = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m.result); waiting.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      thrown.push(((d.exception && d.exception.description) || d.text || 'error').split('\n').slice(0, 3).join(' | '));
    }
  });
  const call = (method, params = {}) => new Promise((resolve) => { const n = ++id; waiting.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
  await call('Runtime.enable');
  await call('Page.enable');
  // again from the top, now that every thrown error is seen
  await call('Page.reload', { ignoreCache: true });

  const parts = readdirSync(join(root, 'shared', 'app')).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3)).filter((n) => n !== 'boot');
  const check = `(() => {
    const missing = [];
    for (const g of ['UrielCore', 'UrielImportCore', 'UrielBackup', 'UrielSync', 'UrielI18n', 'UrielProfiles']) if (!window[g]) missing.push(g);
    for (const p of ${JSON.stringify(parts)}) if (!window.UrielApp || typeof window.UrielApp[p] !== 'function') missing.push('UrielApp.' + p);
    return JSON.stringify({ ready: !!window.UrielCore, missing, view: window.UrielCore ? window.UrielCore.state.currentView : '' });
  })()`;
  let state = { ready: false, missing: ['nothing loaded'] };
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const r = await call('Runtime.evaluate', { expression: check, returnByValue: true });
    try { state = JSON.parse(r.result.value); } catch (e) {}
    if (state.ready && !state.missing.length) break;
  }
  // a little longer: what start-up sets off (the home page, the saved queue) has its chance to throw too
  await sleep(4000);

  // popup menus (shared/popup-menu.js): a menu too long for the window scrolls inside, and that scroll must not
  // close it (the song menu used to close itself as soon as it was scrolled); the page scrolling under it does
  const menuCheck = `(async () => {
    const wait = () => new Promise((r) => setTimeout(r, 150));
    const menu = document.createElement('div');
    menu.className = 'track-context-menu';
    for (let i = 0; i < 60; i++) { const b = document.createElement('button'); b.className = 'track-context-item'; b.textContent = 'Item ' + i; menu.appendChild(b); }
    window.UrielPopupMenu.show(menu, { x: 40, y: 40 });
    if (menu.scrollHeight <= menu.clientHeight) return 'the long menu does not scroll inside';
    menu.scrollTop = 200;
    await wait();
    if (!menu.isConnected || !window.UrielPopupMenu.isOpen()) return 'scrolling inside the menu closed it';
    const page = document.getElementById('main-content') || document.body;
    page.dispatchEvent(new Event('scroll'));
    await wait();
    if (menu.isConnected) return 'the page scrolling under the menu left it open';
    return '';
  })()`;
  if (state.ready) {
    const r = await call('Runtime.evaluate', { expression: menuCheck, awaitPromise: true, returnByValue: true });
    const v = r && r.result ? r.result.value : 'could not run';
    if (v) failed.push(`popup menu: ${v}`);
  }
  // screen readers (shared/a11y-labels.js): every on/off switch is a named switch that says whether it's on, and
  // every slider has a name
  const a11yCheck = `(() => {
    const bad = [];
    for (const b of document.querySelectorAll('.effect-switch-btn')) {
      if (b.getAttribute('role') !== 'switch' || !b.getAttribute('aria-label') || b.getAttribute('aria-checked') !== String(b.classList.contains('active'))) bad.push('switch ' + (b.id || b.dataset.adv || b.className));
    }
    for (const r of document.querySelectorAll('input[type=range]')) if (!r.getAttribute('aria-label') && !r.getAttribute('title')) bad.push('slider ' + (r.id || r.className));
    return bad.slice(0, 8).join(', ');
  })()`;
  if (state.ready) {
    const r = await call('Runtime.evaluate', { expression: a11yCheck, returnByValue: true });
    const v = r && r.result ? r.result.value : 'could not run';
    if (v) failed.push(`no screen-reader name or state: ${v}`);
  }

  // Settings → Sync → Relay server (shared/sync.js): a relay typed into the form is saved and handed to the
  // connections the app opens from then on; a wrong one is turned away with a message; Remove takes it out again
  const relayCheck = `(async () => {
    const wait = () => new Promise((r) => setTimeout(r, 150));
    const box = document.querySelector('.sync-section');
    if (!box) return 'Settings → Sync is missing';
    const click = (act) => { const b = box.querySelector('[data-act="' + act + '"]'); if (!b) return false; b.click(); return true; };
    const fill = (server, user, pass) => {
      const f = box.querySelector('.sync-relay-form');
      if (!f) return false;
      f.querySelector('.sync-relay-server').value = server;
      f.querySelector('.sync-relay-user').value = user;
      f.querySelector('.sync-relay-pass').value = pass;
      f.requestSubmit();
      return true;
    };
    const relayIn = () => window.UrielSync.iceServers().some((s) => [].concat(s.urls).includes('turn:relay.example.com:3478'));
    if (relayIn()) return 'a relay is set before anyone added one';
    if (!click('relay-edit')) return 'no "Add a relay server" button';
    await wait();
    if (!fill('stun:wrong.example.com', 'me', 'pw')) return 'the relay form did not open';
    await wait();
    if (!box.querySelector('.sync-relay .sync-error')) return 'a wrong relay address was not turned away';
    if (relayIn()) return 'a wrong relay address was saved';
    fill('relay.example.com:3478', 'me', 'pw');
    await wait();
    if (!relayIn()) return 'the relay was not used after saving it';
    if (!box.querySelector('.sync-relay-urls')) return 'the saved relay is not shown';
    const confirm0 = window.confirm;
    window.confirm = () => true;
    try { click('relay-remove'); } finally { window.confirm = confirm0; }
    await wait();
    if (relayIn()) return 'Remove left the relay in use';
    return '';
  })()`;
  if (state.ready) {
    const r = await call('Runtime.evaluate', { expression: relayCheck, awaitPromise: true, returnByValue: true });
    const v = r && r.result ? r.result.value : 'could not run';
    if (v) failed.push(`sync relay: ${v}`);
  }

  if (!state.ready) failed.push("app.js didn't finish starting (window.UrielCore is missing)");
  if (state.missing.length) failed.push(`not set up: ${state.missing.join(', ')}`);
  for (const t of thrown) failed.push(`a script threw: ${t}`);
  ws.close();
} catch (e) {
  failed.push(e.message);
} finally {
  app.kill();
  await sleep(500);
  try { rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
}

if (failed.length) {
  console.error(`smoke test failed:\n  ${failed.join('\n  ')}`);
  process.exit(1);
}
console.log('smoke test passed: the app starts, nothing throws, every part is set up, a long menu scrolls without closing, switches and sliders have names, a sync relay can be set and removed');
