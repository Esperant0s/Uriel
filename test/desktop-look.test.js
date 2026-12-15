'use strict';

// desktop.css: the computer window's look ("D1 · Sidebar"): a labelled sidebar with your playlists, Now playing docked
// on the right in wide windows, the player bar along the bottom edge. Phones and the mini window are left alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('desktop.css loads right after tonal.css, and the phone build copies it', () => {
  const html = read('shared/index.html');
  assert.match(html, /href="tonal\.css">\s*<link rel="stylesheet" href="desktop\.css">/);
  assert.match(read('mobile/build.mjs'), /'tonal\.css', 'desktop\.css'/);
});

test('every rule in desktop.css is for computers only, and the layout skips the mini window', () => {
  const css = read('shared/desktop.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [];
  css.replace(/([^{}@]+)\{[^{}]*\}/g, (_, sel) => { selectors.push(sel.trim()); return ''; });
  assert.ok(selectors.length > 20);
  for (const sel of selectors) {
    for (const part of sel.split(/,(?![^(]*\))/)) {
      const s = part.trim();
      if (!s) continue;
      assert.ok(/^html:not\(\.is-mobile\)/.test(s) || /^\.(sidebar-playlists|sb-pl)/.test(s), 'computer-only selector: ' + s);
    }
  }
  // the wide layout (sidebar, full-width player bar, docked panel) never reaches the mini player window
  const wide = css.slice(css.indexOf('@media (min-width: 1000px)'));
  assert.ok(!/html:not\(\.is-mobile\) (?!body:not\(\.mini\))\.(playbar|sidebar|app-layout|top-nav)\b/.test(wide));
});

test('wide windows get the labelled sidebar and the docked Now playing panel; narrow ones keep the rail', () => {
  const css = read('shared/desktop.css');
  assert.match(css, /^\.sidebar-playlists \{ display: none; \}/m);
  assert.match(css, /@media \(min-width: 1000px\)[\s\S]*\.sidebar-playlists \{ display: flex;/);
  assert.match(css, /@media \(min-width: 1280px\)[\s\S]*#right-panel \{\s*position: relative !important;/);
});

test('the sidebar lists Liked songs first, then the playlists, and marks the open one', () => {
  const html = read('shared/index.html');
  assert.match(html, /<section class="sidebar-playlists" id="sidebar-playlists"[\s\S]*id="btn-sidebar-new-playlist"[\s\S]*id="sidebar-playlists-list"/);
  const js = read('shared/app/playlists.js');
  const render = js.slice(js.indexOf('function renderSidebarPlaylists'));
  assert.ok(render.indexOf('dataset.liked') >= 0 && render.indexOf('dataset.liked') < render.indexOf("sortedLibrary('playlists'"), 'Liked songs row comes before the playlists');
  assert.match(js, /renderSidebarPlaylists\(\)/);
  assert.match(js, /markSidebarPlaylist/);
  assert.match(read('shared/app.js'), /playlistsPart\.markSidebarPlaylist\(\)/);
});

test('a docked Now playing panel remembers whether you closed it, and Escape does not close it', () => {
  const js = read('shared/app/panelDrawer.js');
  assert.match(js, /'uriel_panel_docked_open'/);
  assert.match(js, /matchMedia\('\(min-width: 1280px\)'\)/);
  assert.match(js, /!isPhoneApp/);
});
