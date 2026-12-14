'use strict';

// Fixes found running the Android app in an emulator: one loading circle, no broken-image icons, page titles and an
// even bottom bar on phones, and system bars in the theme's colours
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const appSource = require('../tools/app-source');
const cssSource = require('../tools/css-source');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('a song that is loading shows one circle (the play button), not a second one over the player bar', () => {
  assert.equal(read('shared/index.html').includes('track-loading-overlay'), false);
  assert.equal(appSource().includes('trackLoadingOverlay'), false);
  assert.equal(cssSource().includes('.track-loading-overlay'), false);
});

test('pictures without a fallback of their own try other sizes, then hide instead of showing a broken icon', () => {
  const app = appSource();
  const at = app.indexOf("document.addEventListener('error', (e) => {");
  assert.ok(at > 0);
  const handler = app.slice(at, at + 400);
  assert.match(handler, /img\.tagName !== 'IMG' \|\| img\.onerror \|\| img\.hasAttribute\('onerror'\)/, 'leaves pictures with their own onerror alone');
  assert.match(handler, /nextTrackArt\(img\)/);
  assert.match(handler, /, true\);/, 'capture phase: error events do not bubble');
});

test('phones show page titles and an evenly spaced bottom bar', () => {
  const css = read('mobile/mobile.css');
  assert.match(css, /html\.is-mobile :is\(#view-favorites, #view-local, #view-history\) \.view-header h2 \{\s*display: block !important;/);
  // the rail's button group holds nothing on phones: drawn, it kept an empty sixth of the bar after the last tab
  assert.match(css, /html\.is-mobile #sidebar \.rail-action-group \{ display: none !important; \}/);
  assert.doesNotMatch(css, /\.rail-action-group \{ display: flex !important; \}/);
  assert.doesNotMatch(css, /\.rail-action-group \{ flex: 0 0 calc\(\(100% - 8px\) \/ 6\)/);
});

test('Android colours its system bars from the theme', () => {
  assert.match(read('mobile/android/app/src/main/java/io/github/esperant0s/uriel/MainActivity.java'), /registerPlugin\(SystemBarsPlugin\.class\)/);
  assert.match(read('mobile/bridge.ts'), /import systemBars = require\('\.\/system-bars'\);[\s\S]*\nsystemBars\(\);/);
  const js = read('mobile/system-bars.ts');
  assert.match(js, /registerPlugin<[^\n]*>\('UrielSystemBars'\)/);
  assert.match(read('mobile/android/app/src/main/java/io/github/esperant0s/uriel/SystemBarsPlugin.java'), /@CapacitorPlugin\(name = "UrielSystemBars"\)/);
});
