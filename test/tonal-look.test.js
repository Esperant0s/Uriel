'use strict';

// tonal.css: the Tonal look, loaded after the app's styles (shared/styles/) on computers and after mobile.css on phones
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cssSource = require('../tools/css-source');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the page loads every file of shared/styles/ in number order, then tonal.css, and the phone build copies them', () => {
  const html = read('shared/index.html');
  const stylesDir = path.join(__dirname, '..', 'shared', 'styles');
  // one folder per area (base, layout, pages, player, dialogs, settings); the number in front of each file name is
  // its place in the load order across all the folders
  const files = fs.readdirSync(stylesDir, { recursive: true }).map((f) => f.split(path.sep).join('/')).filter((f) => f.endsWith('.css'));
  assert.ok(files.length > 1);
  assert.ok(files.every((f) => /^[a-z]+\/\d{2}-[a-z0-9-]+\.css$/.test(f)), 'every style file sits in an area folder and starts with its number');
  files.sort((a, b) => a.split('/')[1].localeCompare(b.split('/')[1]));
  assert.deepEqual(files.map((f) => Number(f.split('/')[1].slice(0, 2))), files.map((_, i) => i + 1), 'numbered 01, 02, ... with no gaps or twins');
  // every style file once, in number order, one after another, and tonal.css right after the last
  const links = files.map((f) => `  <link rel="stylesheet" href="styles/${f}">`).join('\n');
  assert.ok(html.includes(`${links}\n  <link rel="stylesheet" href="tonal.css">`), 'index.html links shared/styles/ in number order, then tonal.css');
  assert.deepEqual(cssSource.cssFiles(), files.map((f) => `styles/${f}`));
  const build = read('mobile/build.mjs');
  assert.match(build, /'tonal\.css'/);
  assert.match(build, /cpSync\(join\(shared, 'styles'\), join\(out, 'styles'\), \{ recursive: true \}\)/);
});

test('the phone build puts mobile.css right after the last style file, so it lands before tonal.css', () => {
  const build = read('mobile/build.mjs');
  const m = build.match(/\.replace\((\/\(<link rel="stylesheet" href="styles.*?\/), '(.*?)'\)\n/);
  assert.ok(m, 'build.mjs inserts mobile.css after the styles');
  const re = new Function(`return ${m[1]}`)();
  const out = read('shared/index.html').replace(re, m[2].replace(/\\n/g, '\n'));
  assert.match(out, /href="styles\/[^"]+">\n {2}<link rel="stylesheet" href="mobile\.css">\n {2}<link rel="stylesheet" href="tonal\.css">/);
  assert.equal(out.split('mobile.css').length, 2);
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

test('vinyl mode keeps its round cover: the 28px corners skip it', () => {
  const css = read('shared/tonal.css');
  assert.match(css, /\.cover-container:not\(\.vinyl-mode\) :is\(\.right-panel-cover, \.right-panel-cover-fallback\) \{ border-radius: 28px/);
  // the phone's size rule for the cover sets no corners of its own, which would beat vinyl mode's 50%
  assert.doesNotMatch(css, /html\.is-mobile \.right-panel-cover-fallback \{[^}]*border-radius/);
});

test('the desktop window gets the tint on the player bar, rail and Now Playing, and leaves the mini window alone', () => {
  const css = read('shared/tonal.css');
  assert.match(css, /html:not\(\.is-mobile\) body:not\(\.mini\) \.playbar \{ background: var\(--tonal-container\)/);
  assert.match(css, /html:not\(\.is-mobile\) \.nav-active-indicator \{ background: var\(--tonal-container-strong\)/);
  assert.match(css, /html:not\(\.is-mobile\) \.right-panel \{/);
});
