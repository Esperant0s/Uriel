'use strict';

// Settings that depend on another one (shared/setting-nesting.js): they hang under it and grey out while it's off.
// These check the rule itself and that every dependent row in index.html points at a real row above it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { decide } = require('../shared/setting-nesting.js');
const html = fs.readFileSync(path.join(__dirname, '..', 'shared', 'index.html'), 'utf8');

test('a row is greyed out while what it needs is off, and so is everything under it', () => {
  const rows = [
    { id: 'style', subOf: 'karaoke', parentShown: true, needsMet: false },
    { id: 'tightness', subOf: 'style', parentShown: true, needsMet: true },
    { id: 'other', subOf: 'karaoke', parentShown: true, needsMet: true },
  ];
  assert.deepEqual(decide(rows), [
    { nested: true, depth: 1, off: true },
    { nested: true, depth: 2, off: true },
    { nested: true, depth: 1, off: false },
  ]);
});

test('when the main row is on, its rows are usable', () => {
  assert.deepEqual(decide([{ id: 'lang', subOf: 'tr', parentShown: true, needsMet: true }]), [{ nested: true, depth: 1, off: false }]);
});

test('a row whose main row is not shown (a computer-only switch on a phone) stays a normal row', () => {
  assert.deepEqual(decide([{ id: 'pos', subOf: 'bar-wave', parentShown: false, needsMet: false }]), [{ nested: false, depth: 0, off: false }]);
});

test('every dependent row in Settings hangs under a row that comes before it, in the same group', () => {
  const re = /<div class="setting-item[^"]*"([^>]*)data-sub-of="([^"]+)"([^>]*)>/g;
  let m;
  let count = 0;
  while ((m = re.exec(html))) {
    count++;
    const parentId = m[2];
    const parentAt = html.indexOf(`id="${parentId}"`);
    assert.ok(parentAt >= 0 && parentAt < m.index, `${parentId} is a row above the one that hangs under it`);
    const between = html.slice(parentAt, m.index);
    assert.ok(!between.includes('class="m3-group'), `${parentId} and its row are in the same group`);
    assert.match(m[1] + m[3], /data-needs="[^"]+"/, `the row under ${parentId} says what it needs`);
  }
  assert.ok(count >= 10, `found ${count} dependent rows`);
});

test('the phone build ships the file and the page loads it', () => {
  assert.match(html, /<script src="setting-nesting\.js"><\/script>/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'mobile', 'build.mjs'), 'utf8'), /'setting-nesting\.js'/);
});
