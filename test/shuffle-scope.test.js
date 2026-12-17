'use strict';

// Shuffle used to mix every new list, so a song tapped in Trending, Recently played or Recently added played first
// and the rest of the row came in a random order. Settings > Tracks > Shuffle applies to now picks between
// Everything and "Playlists, albums & Liked songs" (the default): other lists play in order from the song tapped,
// the player's shuffle button shows off for them, and tapping it shuffles that queue.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the setting has two choices and "Playlists, albums & Liked songs" is the default', () => {
  const html = read('shared/index.html');
  const at = html.indexOf('id="shuffle-scope-toggle"');
  assert.ok(at > html.indexOf('data-group="playback"'), 'in Settings > Tracks > Playback');
  const row = html.slice(at, html.indexOf('</div>', at));
  assert.match(row, /data-scope="all"[^>]*>Everything</);
  assert.match(row, /class="theme-mode-btn active" data-scope="collections"[^>]*>Playlists, albums &amp; Liked songs</);
  const app = read('shared/app.js');
  assert.match(app, /shuffleScope: localStorage\.getItem\('uriel_shuffle_scope'\) === 'all' \? 'all' : 'collections'/);
});

test('only playlists, Liked songs, albums, artists and My files are shuffled when a new list starts', () => {
  const src = read('shared/app/playback.js');
  assert.match(src, /const SHUFFLE_CONTEXTS = new Set\(\['playlist', 'favorites', 'album', 'artist', 'local'\]\);/);
  assert.match(src, /state\.queueInOrder = context !== 'wave' && state\.shuffleScope !== 'all' && !SHUFFLE_CONTEXTS\.has\(context \|\| ''\);/);
  assert.match(src, /if \(state\.isShuffle && context !== 'wave' && !state\.queueInOrder\) shuffleQueue\(\);/);
  // Home rows pass no context, so they are not one of the lists that shuffle
  const home = read('shared/app/home.js');
  assert.match(home, /playTrack\(t, \[\.\.\.tracks\], i\); \}/);
  assert.match(home, /playTrack\(t, \[\.\.\.list\], i\); \}/);
});

function cycleWith(state) {
  const src = read('shared/app/playerBar.js');
  const fn = src.slice(src.indexOf('  function cycleShuffle('), src.indexOf("  if (el.btnShuffle) el.btnShuffle.addEventListener('click'"));
  const calls = [];
  const smartShuffle = { setSmart: (on) => { state.smartShuffle = on; calls.push(`smart:${on}`); } };
  const setShuffle = (on) => { state.isShuffle = on; calls.push(`shuffle:${on}:${state.queueInOrder ? 'kept' : 'mixed'}`); };
  const cycleShuffle = new Function('state', 'smartShuffle', 'setShuffle', `${fn}; return cycleShuffle;`)(state, smartShuffle, setShuffle);
  return { cycleShuffle, calls };
}

test('on the player, a queue played in order is shuffled by a tap, then cycles as before', () => {
  const state = { isShuffle: true, smartShuffle: true, queueInOrder: true };
  const { cycleShuffle, calls } = cycleWith(state);
  cycleShuffle();
  assert.deepEqual(calls, ['smart:false', 'shuffle:true:mixed']);
  assert.equal(state.queueInOrder, false);
  cycleShuffle();
  assert.equal(state.smartShuffle, true);
  cycleShuffle();
  assert.equal(state.isShuffle, false);
});

test('a playlist page\'s button changes the setting and leaves a queue played in order alone', () => {
  const state = { isShuffle: false, smartShuffle: false, queueInOrder: true };
  const { cycleShuffle, calls } = cycleWith(state);
  cycleShuffle(true);
  assert.deepEqual(calls, ['smart:false', 'shuffle:true:kept']);
  assert.equal(state.queueInOrder, true);
  const bar = read('shared/app/playerBar.js');
  assert.match(bar, /if \(state\.isShuffle\) \{ if \(!state\.queueInOrder\) shuffleQueue\(\); \}/);
});

test('the player\'s buttons, the phone\'s controls and smart shuffle follow the queue, not just the setting', () => {
  const bar = read('shared/app/playerBar.js');
  assert.match(bar, /const on = !!\(state\.isShuffle && !state\.queueInOrder\);/);
  assert.match(bar, /window\.addEventListener\('uriel:modes', syncShuffleButtons\);/);
  assert.match(read('shared/app/smartShuffle.js'), /const isOn = \(\) => !!\(state\.isShuffle && state\.smartShuffle && !state\.queueInOrder\);/);
  assert.equal((read('mobile/media-controls.ts').match(/shuffle: !!\(c\.state\.isShuffle && !c\.state\.queueInOrder\)/g) || []).length, 2);
  assert.match(read('mobile/live-activity.ts'), /shuffle: !!\(core\(\)\.state\.isShuffle && !core\(\)\.state\.queueInOrder\)/);
});

test('a queue played in order is saved and brought back as one', () => {
  const app = read('shared/app.js');
  assert.match(app, /inOrder: !!state\.queueInOrder/);
  assert.match(app, /state\.queueInOrder = saved\.inOrder === true;/);
});
