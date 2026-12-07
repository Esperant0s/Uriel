'use strict';

// tonal.css: the Tonal look, loaded after the base styles on computers and after mobile.css on phones
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the page loads tonal.css right after styles.css, and the phone build copies it', () => {
  assert.match(read('shared/index.html'), /<link rel="stylesheet" href="styles\.css">\n {2}<link rel="stylesheet" href="tonal\.css">/);
  const build = read('mobile/build.mjs');
  assert.match(build, /'tonal\.css'/);
  // mobile.css is put right after styles.css, so it lands between styles.css and tonal.css
  assert.match(build, /\.replace\('<link rel="stylesheet" href="styles\.css">', '<link rel="stylesheet" href="styles\.css">\\n {2}<link rel="stylesheet" href="mobile\.css">'\)/);
});

test('old WebViews without color-mix() still get a tint (a plain surface), never a missing colour', () => {
  const css = read('shared/tonal.css');
  const plain = css.slice(0, css.indexOf('@supports')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(plain, /--tonal-container: var\(--md-sys-color-surface-container-high-solid/);
  assert.doesNotMatch(plain, /color-mix\(/, 'color-mix() only inside @supports');
});

test('the play button keeps its paused circle and playing square, and its wrapper fits the wider shape', () => {
  const css = read('shared/tonal.css');
  assert.match(css, /body\.np-open \.play-pause-wrapper \{ width: 92px/);
  assert.match(css, /body\.np-open \.btn-play-pause\.playing \{ width: 92px !important; border-radius: 26px/);
  assert.match(css, /body\.np-open \.btn-play-pause \{\n {2}width: 72px[^}]*border-radius: 36px/);
});
