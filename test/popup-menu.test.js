'use strict';

// Popup menus (shared/popup-menu.js): the song menu closed itself when it was scrolled. Its rule was "any scroll
// anywhere closes it", and the phone sheet scrolls once it's taller than 75% of the screen. These tests keep the
// rules in one place and every menu on them; tools/smoke.mjs scrolls a real menu in the desktop app.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { closesOn } = require('../shared/popup-menu.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('scrolling inside a menu never closes it, on phones or computers', () => {
  for (const phone of [true, false]) {
    for (const scrollAway of [true, false]) {
      assert.equal(closesOn('scroll', { inMenu: true, phone, scrollAway }), false, `phone ${phone}, scrollAway ${scrollAway}`);
    }
  }
});

test('on phones no scroll closes the sheet; on computers the page scrolling under a menu closes it', () => {
  assert.equal(closesOn('scroll', { phone: true }), false);
  assert.equal(closesOn('scroll', { phone: false }), true);
  // the profile switcher stays put under its button
  assert.equal(closesOn('scroll', { phone: false, scrollAway: false }), false);
});

test('a click inside keeps it, a click outside, Escape and the window losing focus close it', () => {
  assert.equal(closesOn('click', { inMenu: true }), false);
  assert.equal(closesOn('click', { inMenu: false }), true);
  assert.equal(closesOn('escape', {}), true);
  assert.equal(closesOn('blur', {}), true);
});

test("only a resize that changes the width closes it (a phone's keyboard going away changes the height)", () => {
  assert.equal(closesOn('resize', { phone: true, widthChanged: false }), false);
  assert.equal(closesOn('resize', { phone: true, widthChanged: true }), true);
});

test('the module wires its closing rules to the scroll target, not to any scroll', () => {
  const src = read('shared/popup-menu.js');
  assert.match(src, /doc\.addEventListener\('scroll', \(e\) => closeIf\('scroll', \{ inMenu: inMenu\(e\.target\) \}\), true\)/);
  // phones get a real scrim element (a box-shadow dimming let swipes through to the list behind)
  assert.match(src, /scrim\.className = 'popup-scrim'/);
  const css = read('mobile/mobile.css');
  assert.match(css, /html\.is-mobile \.popup-scrim \{[^}]*position: fixed; inset: 0;[^}]*touch-action: none;/);
  assert.doesNotMatch(css, /100vmax/);
  assert.match(css, /\.track-context-menu\.as-sheet \{[^}]*overscroll-behavior: contain;/);
});

test('every popup menu goes through popup-menu.js, and nothing else closes menus on scroll', () => {
  const rows = read('shared/app/trackRows.js');
  assert.match(rows, /Menus\.show\(menu, \{ x, y, aboveY \}\)/);
  assert.doesNotMatch(rows, /function placeMenu/);
  const profiles = read('shared/profiles.js');
  assert.match(profiles, /window\.UrielPopupMenu\.show\(menu, \{ sheet: false, scrollAway: false,/);

  const dir = path.join(__dirname, '..', 'shared');
  const files = [...fs.readdirSync(dir).filter((f) => f.endsWith('.js')), ...fs.readdirSync(path.join(dir, 'app')).filter((f) => f.endsWith('.js')).map((f) => `app/${f}`)];
  for (const f of files) {
    if (f === 'popup-menu.js') continue;
    const src = read(`shared/${f}`);
    // a menu of its own, put on the page by hand, would bring back its own closing rules
    for (const cls of ['track-context-menu', 'profile-menu']) {
      const made = src.match(new RegExp(`className = '${cls}'[\\s\\S]{0,1500}`));
      if (made) assert.match(made[0], /UrielPopupMenu\.show|Menus\.show/, `${f} makes a ${cls} without popup-menu.js`);
    }
    // a 'scroll' listener that closes a menu
    for (const m of src.matchAll(/addEventListener\('scroll',\s*([^\n]*)/g)) {
      assert.doesNotMatch(m[1], /close|Menu/i, `${f}: ${m[0]}`);
    }
  }
});

test('popup-menu.js loads on computers and phones before the parts that use it, and Back closes a menu', () => {
  const html = read('shared/index.html');
  const at = html.indexOf('<script src="popup-menu.js">');
  assert.ok(at > 0);
  assert.ok(at < html.indexOf('<script src="app/trackRows.js">'));
  assert.ok(at < html.indexOf('<script src="profiles.js">'));
  assert.match(read('mobile/build.mjs'), /'popup-menu\.js'/);
  assert.match(read('mobile/bridge.ts'), /window\.UrielPopupMenu\.isOpen\(\)\) \{ window\.UrielPopupMenu\.close\(\); return; \}/);
});
