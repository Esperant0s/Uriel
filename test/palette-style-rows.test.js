'use strict';

// Settings → Colors: Palette style and Intensity only shape the palette made from your own accent color. Under an
// app theme (Plain is the default) or at gray intensity they did nothing, so app/theme.js greys them out and says why.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the rows and notes app/theme.js toggles are in the page', () => {
  const html = read('shared/index.html');
  for (const id of ['setting-palette-style', 'setting-intensity-bg-row', 'palette-style-why-theme', 'palette-style-why-gray', 'intensity-why-theme']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  const theme = read('shared/app/theme.js');
  for (const id of ['setting-palette-style', 'setting-intensity-bg-row', 'palette-style-why-theme', 'palette-style-why-gray', 'intensity-why-theme']) {
    assert.ok(theme.includes(`'${id}'`), id);
  }
  assert.match(theme, /syncPaletteOnlyRows\(!!site, mono\)/);
});

test('picking your own accent at gray intensity turns Intensity up', () => {
  const src = read('shared/app/interfaceSettings.js');
  // the swatches, the custom color picker and the hue slider
  assert.equal(src.match(/setSiteTheme\('', false\);\n\s+showAccent\(\);/g).length, 3);
});
