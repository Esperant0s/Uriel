'use strict';

// The Library tab: Favorites (now Liked songs), the playlists, Albums and Artists behind one nav item
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cssSource = require('../tools/css-source');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const html = read('shared/index.html');

test('one Library nav item; the old Favorites, Albums, Artists and Playlists buttons are kept but hidden', () => {
  assert.match(html, /<button class="nav-item" data-view="library" id="nav-library" title="Library">/);
  for (const id of ['nav-favorites', 'nav-albums', 'nav-artists', 'btn-toggle-playlists-drawer']) {
    const tag = html.match(new RegExp(`<button [^>]*id="${id}"[^>]*>`));
    assert.ok(tag, id);
    assert.match(tag[0], /nav-retired/, id);
    assert.match(tag[0], / hidden>$/, id);
  }
  assert.match(cssSource(), /\.nav-retired \{ display: none !important; \}/);
});

test('the playlists list lives in the Library page, and every Library page has the chips', () => {
  const lib = html.slice(html.indexOf('<section class="content-view" id="view-library">'), html.indexOf('<section class="content-view" id="view-favorites">'));
  assert.match(lib, /id="playlists-list"/);
  assert.match(lib, /id="playlists-sort-dropdown"/);
  assert.doesNotMatch(html, /id="drawer-section-playlists"/);
  for (const view of ['view-library', 'view-albums', 'view-artists']) {
    const start = html.indexOf(`id="${view}"`);
    const section = html.slice(start, html.indexOf('</section>', start));
    assert.match(section, /class="library-chips"/, view);
    assert.equal((section.match(/class="chip-btn library-chip"/g) || []).length, 3, view);
  }
});

test('the Liked songs page has a way back to Library', () => {
  const fav = html.slice(html.indexOf('id="view-favorites"'), html.indexOf('</section>', html.indexOf('id="view-favorites"')));
  assert.match(fav, /id="btn-liked-back"/);
  assert.match(fav, /<h2>Liked songs<\/h2>/);
});

test('Settings > Library holds the Liked songs switch, the chip switches and where Library opens', () => {
  assert.match(html, /<button class="settings-nav-btn" data-cat="library">/);
  const sec = html.slice(html.indexOf('<div class="settings-section" data-cat="library">'), html.indexOf('<div class="settings-section" data-cat="theme">'));
  for (const id of ['btn-liked-move', 'btn-show-albums', 'btn-show-artists', 'library-start-toggle']) assert.match(sec, new RegExp(`id="${id}"`), id);
  // moved, not copied: Interface no longer has them
  assert.equal((html.match(/id="btn-show-albums"/g) || []).length, 1);
});

test('libraryTab.js loads after navigation.js, before app.js', () => {
  const nav = html.indexOf('<script src="app/navigation.js">');
  const lib = html.indexOf('<script src="app/libraryTab.js">');
  const app = html.indexOf('<script src="app.js">');
  assert.ok(nav > 0 && lib > nav && app > lib);
});

test('Liked songs stays put unless moving it is switched on; pinned songs never move', () => {
  const reorder = read('shared/app/reorder.js');
  assert.match(reorder, /canDragItem: \(item\) => !item\.classList\.contains\('pinned-song'\) && \(!item\.dataset\.liked \|\| localStorage\.getItem\('uriel_liked_move'\) === '1'\)/);
  assert.match(reorder, /localStorage\.setItem\('uriel_liked_pos', String\(liked\)\)/);
});

test('Albums and Artists show unless switched off', () => {
  assert.match(read('shared/app/albums.js'), /localStorage\.getItem\('uriel_show_albums'\) !== '0'/);
  assert.match(read('shared/app.js'), /localStorage\.getItem\('uriel_show_artists'\) !== '0'/);
});
