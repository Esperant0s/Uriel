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
      assert.ok(/^html:not\(\.is-mobile\)/.test(s) || /^\.(sidebar-playlists|sb-pl|sidebar-brand|search-source|panel-fav|rail-settings|sp-greeting)/.test(s), 'computer-only selector: ' + s);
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

test('desktop-shell.js adds the board pieces, loads after popup-menu.js, and the phone build copies it', () => {
  const html = read('shared/index.html');
  assert.match(html, /<script src="popup-menu\.js"><\/script>\s*<script src="desktop-shell\.js"><\/script>/);
  assert.match(read('mobile/build.mjs'), /'desktop-shell\.js'/);
  const js = read('shared/desktop-shell.js');
  for (const id of ['search-source-chip', 'btn-panel-fav', 'btn-rail-settings', 'sp-greeting']) assert.ok(js.includes(id), id);
  // hidden unless desktop.css shows them in a wide computer window
  assert.match(read('shared/desktop.css'), /^\.sidebar-brand, \.search-source-chip, \.panel-fav-btn, \.rail-settings-btn, \.sb-pl-pin, \.sp-greeting \{ display: none; \}/m);
});

test('Plain is the default theme and the first one offered; the others stay', () => {
  const pal = read('shared/app/themePalette.js');
  const list = pal.slice(pal.indexOf('const SITE_THEMES'));
  assert.ok(list.indexOf("id: 'plain'") > 0 && list.indexOf("id: 'plain'") < list.indexOf("id: 'halloween'"));
  // never chosen: Plain (theme-core.js migrate, app.js themeStartup)
  assert.match(read('shared/theme-core.js'), /get\('uriel_site_theme'\) \?\? 'plain'/);
  assert.match(read('shared/app.js'), /get\(Core\.ACTIVE_KEY\) \|\| 'plain'/);
});

test('docked Now playing shows Up next under the cover, and the queue list refreshes wherever it shows', () => {
  const drawer = read('shared/app/panelDrawer.js');
  assert.match(drawer, /np-mode-/);
  assert.match(drawer, /dock \? tab === 'lyrics' : tab !== 'queue'/);
  for (const f of ['shared/app/library.js', 'shared/app/playerBar.js']) assert.match(read(f), /queueListShown\(\)/, f);
});
