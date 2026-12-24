'use strict';

// Playing a playlist showed no sign of it outside the song row: the playlist's Play button stayed a Play button
// (and pressing it again started the playlist over), and Library and Home didn't mark which playlist was on.
// app/playlists.js now marks the playlist the queue came from (state.queuePlaylistId, state.queueLiked).
// The app's parts are started on their own (tools/app-part.js) and checked by what they do.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cssSource = require('../tools/css-source');
const { loadAppPart, fakeAudio, FakeElement } = require('../tools/app-part');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const songs = () => ['a', 'b', 'c'].map((id) => ({ id, title: id, artist: 'Band', platform: 'local' }));

function playback(state) {
  Object.assign(state, { queue: [], queueIndex: -1, queueHistory: [], unshuffledQueue: null, history: [], loadToken: 0, vfx: {} }, { ...state });
  const loaded = loadAppPart('playback', {
    state, el: { nativeAudio: fakeAudio() }, playback: { hls: null, albumRunId: 0, gaplessToken: -1 },
    isSameTrack: (a, b) => !!a && !!b && a.id === b.id, getTrackCanonicalId: (t) => t.id, getTrackNormalizedKey: (a, t) => `${a}::${t}`,
    tokenUrl: (u) => u, sourceOverride: () => null, audioEngine: null,
  }, { scripts: ['playback-recovery.js'] });
  let told = 0;
  loaded.window.addEventListener('uriel:queue-source', () => { told++; });
  return { ...loaded.part, told: () => told };
}

test('a new queue says which playlist (or Liked songs) it came from', async () => {
  const state = { currentPlaylistId: 'mix' };
  const p = playback(state);
  await p.playTrack(songs()[0], songs(), 0, 'playlist');
  assert.equal(state.queuePlaylistId, 'mix');
  assert.equal(state.queueLiked, false);
  assert.equal(p.told(), 1);
  await p.playTrack(songs()[1], songs(), 1, 'favorites');
  assert.equal(state.queuePlaylistId, null);
  assert.equal(state.queueLiked, true);
  // a song tapped in the queue playing keeps where the queue came from
  await p.playTrack(state.queue[2], state.queue, 2, 'queue');
  assert.equal(state.queueLiked, true);
  assert.equal(p.told(), 2);
  // and a queue restored at start-up too (app.js)
  assert.match(read('shared/app.js'), /state\.queueLiked = saved\.liked === true;\s*window\.dispatchEvent\(new Event\('uriel:queue-source'\)\)/);
});

// the playlists part with Library rows and Home cards on the page
function library(state) {
  const calls = { play: 0, toggle: 0 };
  const el = { btnPlayPlaylist: new FakeElement('button', 'btn-play-playlist') };
  const loaded = loadAppPart('playlists', {
    state, el, T: (x) => x, sortTracksFor: (_c, t) => t,
    playTrack: () => { calls.play++; }, togglePlayPause: () => { calls.toggle++; },
  });
  const item = (cls, data) => { const n = new FakeElement('div'); n.classList.add(cls); Object.assign(n.dataset, data); loaded.document.appendChild(n); return n; };
  return { calls, el, window: loaded.window, item };
}

test('the playing playlist is marked in Library, on Home and on its own page', () => {
  const state = { playlists: [{ id: 'mix', tracks: songs() }], currentPlaylistId: 'mix', isPlaying: true };
  const lib = library(state);
  const row = lib.item('playlist-item', { playlistId: 'mix' });
  const card = lib.item('home-pl-card', { playlistId: 'mix' });
  const other = lib.item('playlist-item', { playlistId: 'other' });
  const liked = lib.item('playlist-item', { liked: '1' });
  // a song of it starts (app/playback.js announces where the queue came from)
  Object.assign(state, { currentTrack: songs()[0], queuePlaylistId: 'mix', queueLiked: false });
  lib.window.dispatchEvent(new Event('uriel:queue-source'));
  assert.deepEqual([row, card, other, liked].map((n) => n.classList.contains('now-playing')), [true, true, false, false]);
  assert.equal(row.getAttribute('aria-current'), 'true');
  assert.equal(lib.el.btnPlayPlaylist.classList.contains('playing'), true);
  assert.equal(lib.el.btnPlayPlaylist.getAttribute('aria-label'), 'Pause');

  // its own Play button pauses and goes on instead of starting the playlist over
  lib.el.btnPlayPlaylist.click();
  assert.deepEqual(lib.calls, { play: 0, toggle: 1 });
  // another playlist's page starts its own
  state.currentPlaylistId = 'other';
  lib.el.btnPlayPlaylist.click();
  assert.deepEqual(lib.calls, { play: 0, toggle: 1 }, 'an empty playlist plays nothing');
  state.playlists.push({ id: 'other', tracks: songs() });
  lib.el.btnPlayPlaylist.click();
  assert.deepEqual(lib.calls, { play: 1, toggle: 1 });

  // Liked songs
  Object.assign(state, { queuePlaylistId: null, queueLiked: true });
  lib.window.dispatchEvent(new Event('uriel:queue-source'));
  assert.deepEqual([row, liked].map((n) => n.classList.contains('now-playing')), [false, true]);
  assert.equal(row.getAttribute('aria-current'), null);
});

test('the Play button has a pause icon to switch to', () => {
  const html = read('shared/index.html');
  const btn = html.slice(html.indexOf('id="btn-play-playlist"'), html.indexOf('</button>', html.indexOf('id="btn-play-playlist"')));
  assert.match(btn, /class="pl-play-icon"/);
  assert.match(btn, /class="pl-pause-icon"/);
  const css = cssSource();
  assert.match(css, /#btn-play-playlist\.playing \.pl-pause-icon \{ display: block; \}/);
  assert.match(css, /prefers-reduced-motion: reduce\)\s*\{\s*body\.is-playing \.now-playing > \.np-bars i \{ animation: none; \}/);
});
