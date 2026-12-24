'use strict';

// Shuffle used to mix every new list, so a song tapped in Trending, Recently played or Recently added played first
// and the rest of the row came in a random order. Settings > Tracks > Shuffle applies to now picks between
// Everything and "Playlists, albums & Liked songs" (the default): other lists play in order from the song tapped,
// the player's shuffle button shows off for them, and tapping it shuffles that queue.
// The app's parts are started on their own (tools/app-part.js) and checked by what they do.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadAppPart, fakeAudio, FakeElement } = require('../tools/app-part');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the setting has two choices and "Playlists, albums & Liked songs" is the default', () => {
  const html = read('shared/index.html');
  const at = html.indexOf('id="shuffle-scope-toggle"');
  assert.ok(at > html.indexOf('data-group="playback"'), 'in Settings > Tracks > Playback');
  const row = html.slice(at, html.indexOf('</div>', at));
  assert.match(row, /data-scope="all"[^>]*>Everything</);
  assert.match(row, /class="theme-mode-btn active" data-scope="collections"[^>]*>Playlists, albums &amp; Liked songs</);
  // app.js reads the saved choice as it starts
  assert.match(read('shared/app.js'), /shuffleScope: localStorage\.getItem\('uriel_shuffle_scope'\) === 'all' \? 'all' : 'collections'/);
});

const songs = () => ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => ({ id, title: id, artist: 'Band', platform: 'local' }));

function playback(state) {
  Object.assign(state, { queue: [], queueIndex: -1, queueHistory: [], unshuffledQueue: null, history: [], loadToken: 0, vfx: {} }, { ...state });
  const loaded = loadAppPart('playback', {
    state, el: { nativeAudio: fakeAudio() }, playback: { hls: null, albumRunId: 0, gaplessToken: -1 },
    isSameTrack: (a, b) => !!a && !!b && a.id === b.id, getTrackCanonicalId: (t) => t.id, getTrackNormalizedKey: (a, t) => `${a}::${t}`,
    tokenUrl: (u) => u, sourceOverride: () => null, audioEngine: null,
  }, { scripts: ['playback-recovery.js'] });
  let modes = 0;
  loaded.window.addEventListener('uriel:modes', () => { modes++; });
  return { ...loaded.part, modes: () => modes };
}
const inOrder = (state) => state.queue.map((t) => t.id).join('') === 'abcdefgh';

test('only playlists, Liked songs, albums, artists and My files are shuffled when a new list starts', async () => {
  for (const context of ['playlist', 'favorites', 'album', 'artist', 'local']) {
    const state = { isShuffle: true, shuffleScope: 'collections' };
    const p = playback(state);
    // shuffling 8 songs back into the same order is 1 in 5,040: try a few times
    let mixed = false;
    for (let i = 0; i < 4 && !mixed; i++) { await p.playTrack(songs()[0], songs(), 0, context); mixed = !inOrder(state); }
    assert.equal(state.queueInOrder, false, context);
    assert.ok(mixed, `${context} is shuffled`);
  }
  // Home rows (they pass no context), search, History: in order from the song tapped, and the buttons hear of it
  for (const context of [null, 'search', 'history']) {
    const state = { isShuffle: true, shuffleScope: 'collections' };
    const p = playback(state);
    await p.playTrack(songs()[2], songs(), 2, context);
    assert.equal(state.queueInOrder, true, String(context));
    assert.ok(inOrder(state), `${context} plays in order`);
    assert.equal(state.queueIndex, 2);
    assert.equal(p.modes(), 1, 'the shuffle buttons are told');
  }
  // "Everything" shuffles a Home row too; My Wave is never mixed
  const all = { isShuffle: true, shuffleScope: 'all' };
  await playback(all).playTrack(songs()[0], songs(), 0, null);
  assert.equal(all.queueInOrder, false);
  const wave = { isShuffle: true, shuffleScope: 'all' };
  await playback(wave).playTrack(songs()[0], songs(), 0, 'wave');
  assert.ok(inOrder(wave));
});

function scopeToggle() {
  const scope = new FakeElement('div', 'shuffle-scope-toggle');
  const buttons = ['all', 'collections'].map((s) => { const b = new FakeElement('button'); b.classList.add('theme-mode-btn'); b.dataset.scope = s; scope.appendChild(b); return b; });
  return { scope, buttons };
}

function playerBar(state) {
  const calls = [];
  const el = { btnShuffle: new FakeElement('button', 'btn-shuffle'), btnTvkShuffle: new FakeElement('button', 'btn-tvk-shuffle') };
  const toggle = scopeToggle();
  const loaded = loadAppPart('playerBar', {
    state, el,
    smartShuffle: { setSmart: (on) => { state.smartShuffle = on; calls.push(`smart:${on}`); }, removeSuggestions() {}, syncButtons() {} },
    shuffleQueue: () => calls.push(`shuffle:${state.queueInOrder ? 'kept' : 'mixed'}`),
    unshuffleQueue: () => calls.push('unshuffle'),
  }, { page: { 'shuffle-scope-toggle': toggle.scope } });
  return { ...loaded.part, calls, el, window: loaded.window, scopeButtons: toggle.buttons };
}

test('on the player, a queue played in order is shuffled by a tap, then cycles as before', () => {
  const state = { isShuffle: true, smartShuffle: true, queueInOrder: true };
  const bar = playerBar(state);
  bar.el.btnShuffle.click();
  assert.deepEqual(bar.calls, ['smart:false', 'shuffle:mixed']);
  assert.equal(state.queueInOrder, false);
  bar.el.btnShuffle.click();
  assert.equal(state.smartShuffle, true);
  bar.el.btnShuffle.click();
  assert.equal(state.isShuffle, false);
});

test("a playlist page's button changes the setting and leaves a queue played in order alone", () => {
  const state = { isShuffle: false, smartShuffle: false, queueInOrder: true };
  const bar = playerBar(state);
  bar.cycleShuffle(true);
  assert.deepEqual(bar.calls, ['smart:false']);
  assert.equal(state.isShuffle, true);
  assert.equal(state.queueInOrder, true, 'the queue playing keeps its order');
});

test("the player's buttons show off for a queue played in order, and follow a new queue", () => {
  const state = { isShuffle: true, smartShuffle: false, queueInOrder: true };
  const bar = playerBar(state);
  assert.equal(bar.el.btnShuffle.classList.contains('active'), false);
  assert.equal(bar.el.btnTvkShuffle.getAttribute('aria-pressed'), 'false');
  // a playlist starts (app/playback.js announces the change)
  state.queueInOrder = false;
  bar.window.dispatchEvent(new Event('uriel:modes'));
  assert.equal(bar.el.btnShuffle.classList.contains('active'), true);
  assert.equal(bar.el.btnTvkShuffle.getAttribute('aria-pressed'), 'true');
});

test('Settings > Shuffle applies to shows and saves the choice', () => {
  const state = { isShuffle: false, smartShuffle: false, shuffleScope: 'collections' };
  const bar = playerBar(state);
  const [all, collections] = bar.scopeButtons;
  assert.equal(collections.classList.contains('active'), true, 'the choice is shown');
  all.click();
  assert.equal(state.shuffleScope, 'all');
  assert.equal(bar.window.localStorage.getItem('uriel_shuffle_scope'), 'all');
  assert.equal(all.getAttribute('aria-pressed'), 'true');
  assert.equal(collections.classList.contains('active'), false);
});

test('smart shuffle is only on for a shuffled queue', () => {
  const state = { isShuffle: true, smartShuffle: true, queueInOrder: true, queue: [], queueIndex: -1 };
  // (smart shuffle was left on last time)
  const { part } = loadAppPart('smartShuffle', { state, el: {}, T: (s) => s }, { scripts: ['smart-shuffle-core.js'], storage: { uriel_smart_shuffle: '1' } });
  assert.equal(state.smartShuffle, true);
  assert.equal(part.isOn(), false);
  state.queueInOrder = false;
  assert.equal(part.isOn(), true);
});

test("the phone's controls follow the queue, not just the setting, and a queue played in order is saved as one", () => {
  // the phone layer (TypeScript) and app.js's saved queue
  assert.equal((read('mobile/media-controls.ts').match(/shuffle: !!\(c\.state\.isShuffle && !c\.state\.queueInOrder\)/g) || []).length, 2);
  assert.match(read('mobile/live-activity.ts'), /shuffle: !!\(core\(\)\.state\.isShuffle && !core\(\)\.state\.queueInOrder\)/);
  const app = read('shared/app.js');
  assert.match(app, /inOrder: !!state\.queueInOrder/);
  assert.match(app, /state\.queueInOrder = saved\.inOrder === true;/);
});
