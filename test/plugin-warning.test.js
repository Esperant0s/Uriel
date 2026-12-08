'use strict';

// Turning a plugin on asks first: plugins can do anything Uriel can (app/plugins.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('a plugin is only turned on once the warning was answered with Turn on', () => {
  const src = read('shared/app/plugins.js');
  const click = src.slice(src.indexOf("toggle.addEventListener('click'"), src.indexOf("card.querySelector('.ct-remove')"));
  const ask = click.indexOf('if (!p.enabled && !(await confirmPlugin(p))) return;');
  assert.ok(ask > 0, 'asks before turning on');
  assert.ok(ask < click.indexOf('pluginsApi.setPluginEnabled'), 'before it is saved as on');
  assert.ok(ask < click.indexOf('runPlugin(p)'), 'before it runs');
  // turning one off doesn't ask
  assert.match(click, /if \(!p\.enabled && /);
});

test('closing the warning any other way leaves the plugin off', () => {
  const src = read('shared/app/plugins.js');
  assert.match(src, /addEventListener\('click', \(\) => answerPlugin\(false\)\)/);
  assert.match(src, /if \(answer && warnModal\.classList\.contains\('hidden'\)\) answerPlugin\(false\)/);
});

test('the warning says what plugins can do; Cancel comes first, so it has the focus', () => {
  const html = read('shared/index.html');
  const at = html.indexOf('id="plugin-warning-modal"');
  assert.ok(at > 0);
  const modal = html.slice(at, html.indexOf('</div>\n  </div>', at));
  assert.match(modal, /Plugins can do anything Uriel can/);
  assert.ok(modal.indexOf('btn-cancel-plugin') < modal.indexOf('btn-confirm-plugin'));
});
