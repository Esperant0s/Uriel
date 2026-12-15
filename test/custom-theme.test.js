'use strict';

// Settings → Theme → App theme → Custom: the person's own seven colors (app/themePalette.js keeps them,
// app/themeCards.js shows the card and the color pickers).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

function palette(saved, siteTheme = 'custom', themeMode = 'dark') {
  const store = new Map(saved === undefined ? [] : [['uriel_custom_theme', typeof saved === 'string' ? saved : JSON.stringify(saved)]]);
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  const window = { UrielApp: {}, CSS: { supports: () => true } };
  vm.runInNewContext(read('shared/app/themePalette.js'), { window, localStorage, CSS: window.CSS, document: {} });
  const out = {};
  const noop = () => '#000000';
  window.UrielApp.themePalette({ getAdv: () => false, hexToRgb: noop, hslToHex: noop, mixHex: noop, relLuminance: () => 0, rgbToHsl: noop, state: { siteTheme, themeMode } }, out);
  return { out, store };
}

test('never picked, Custom starts from the Plain theme', () => {
  const { out } = palette(undefined);
  const plain = out.SITE_THEMES.find((t) => t.id === 'plain');
  const c = out.customTheme();
  assert.equal(c.id, 'custom');
  for (const k of ['bg', 'bg2', 'bg3', 'text', 'accent', 'accent2', 'pop']) assert.equal(c[k], plain[k], k);
  assert.equal(out.hasCustomTheme(), false);
});

test('saved colors are used, and anything that is not #rrggbb falls back', () => {
  const { out } = palette({ bg: '#ffffff', text: 'red', accent: 'url(x)', pop: '#12345' });
  const plain = out.SITE_THEMES.find((t) => t.id === 'plain');
  const c = out.customTheme();
  assert.equal(c.bg, '#FFFFFF');
  assert.equal(c.text, plain.text);
  assert.equal(c.accent, plain.accent);
  assert.equal(c.pop, plain.pop);
  assert.equal(palette('not json').out.customTheme().bg, plain.bg);
});

test('saving keeps only the seven colors', () => {
  const { out, store } = palette(undefined);
  out.saveCustomTheme({ bg: '#0a0b0c', accent: '#ff0000', evil: '#000000', text: 'nope' });
  const saved = JSON.parse(store.get('uriel_custom_theme'));
  assert.deepEqual(Object.keys(saved).sort(), ['accent', 'accent2', 'bg', 'bg2', 'bg3', 'pop', 'text']);
  assert.equal(saved.bg, '#0A0B0C');
  assert.equal(saved.accent, '#FF0000');
  assert.equal(saved.text, out.SITE_THEMES.find((t) => t.id === 'plain').text);
  out.resetCustomTheme();
  assert.equal(JSON.parse(store.get('uriel_custom_theme')).bg, out.SITE_THEMES.find((t) => t.id === 'plain').bg);
});

test('Custom applies like the other app themes: in dark mode only', () => {
  assert.equal(palette({ bg: '#101010' }).out.activeSiteTheme().id, 'custom');
  assert.equal(palette({ bg: '#101010' }, 'custom', 'light').out.activeSiteTheme(), null);
  assert.equal(palette({ bg: '#101010' }, 'custom', 'auto').out.activeSiteTheme(), null);
});

test('Settings has the Custom card and its color pickers', () => {
  const html = read('shared/index.html');
  const grid = html.indexOf('id="site-theme-grid"');
  const editor = html.indexOf('id="custom-theme-editor"');
  assert.ok(grid > 0 && editor > grid, 'the editor sits under the theme cards');
  assert.match(html, /id="custom-theme-colors"/);
  assert.match(html, /id="custom-theme-reset"/);
  const cards = read('shared/app/themeCards.js');
  assert.match(cards, /dataset\.siteTheme = 'custom'/);
  assert.match(cards, /input\.type = 'color'/);
  assert.match(read('shared/app.js'), /'uriel_custom_theme'\]\.some\(has\)/, 'another window picks up new colors');
});
