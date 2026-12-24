'use strict';

// A playlist page had Play and a Shuffle button that started it shuffled, and smart shuffle could only be reached
// from the player's shuffle button. Now it works like Spotify: the button beside Play is the player's shuffle
// button (off, shuffle, smart shuffle), it plays nothing by itself, and Play starts the playlist that way.
// The app's parts are started on their own (tools/app-part.js) and checked by what they do.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cssSource = require('../tools/css-source');
const { loadAppPart, FakeElement } = require('../tools/app-part');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the playlist page has one shuffle icon button right after Play', () => {
  const html = read('shared/index.html');
  const play = html.indexOf('id="btn-play-playlist"');
  const shuffle = html.indexOf('id="btn-shuffle-playlist"');
  assert.ok(play > 0 && shuffle > play && shuffle < html.indexOf('id="btn-share-playlist"'));
  assert.equal(html.indexOf('id="btn-smart-shuffle-playlist"'), -1);
  const btn = html.slice(shuffle, html.indexOf('</button>', shuffle));
  assert.match(html.slice(shuffle - 40, shuffle), /class="btn-icon-pill"/);
  assert.match(btn, /aria-pressed="false"/);
  assert.doesNotMatch(btn, /<span>/, 'an icon, no label');
});

// the playlists part on its own (tools/app-part.js), with a playlist open and Play's and the shuffle button's effects recorded
function playlistPage(state) {
  const calls = { play: [], cycle: [], toggle: 0 };
  const shuffleBtn = new FakeElement('button', 'btn-shuffle-playlist');
  const el = { btnPlayPlaylist: new FakeElement('button', 'btn-play-playlist') };
  const loaded = loadAppPart('playlists', {
    state, el,
    T: (x) => x,
    sortTracksFor: (_c, t) => t,
    playTrack: (_t, list, i, ctx) => calls.play.push([list.length, i, ctx]),
    togglePlayPause: () => { calls.toggle++; },
    cycleShuffle: (setting) => calls.cycle.push(setting),
  }, { page: { 'btn-shuffle-playlist': shuffleBtn } });
  return { calls, el, shuffleBtn, window: loaded.window };
}

test("the shuffle button cycles the player's setting and Play starts the playlist that way", () => {
  const state = { playlists: [{ id: 'p', tracks: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }], currentPlaylistId: 'p', isShuffle: false };
  const page = playlistPage(state);
  page.shuffleBtn.click();
  assert.deepEqual(page.calls.cycle, [true], 'the setting itself, not the queue playing');
  assert.deepEqual(page.calls.play, [], 'it plays nothing by itself');

  page.el.btnPlayPlaylist.click();
  assert.deepEqual(page.calls.play.pop(), [3, 0, 'playlist'], 'shuffle off: from the top');
  state.isShuffle = true;
  const starts = new Set();
  for (let n = 0; n < 40; n++) { page.el.btnPlayPlaylist.click(); starts.add(page.calls.play.pop()[1]); }
  assert.ok(starts.size > 1 && [...starts].every((i) => i >= 0 && i < 3), 'shuffle on: a random song, and playTrack shuffles the queue');
  assert.equal(state.isShuffle, true, 'Play leaves the shuffle setting as it is');
});

test('the button shows the setting: lit when on, with the smart shuffle sparkle', () => {
  const state = { playlists: [], isShuffle: false, smartShuffle: false };
  const page = playlistPage(state);
  const show = () => [page.shuffleBtn.classList.contains('active'), page.shuffleBtn.classList.contains('smart'), page.shuffleBtn.getAttribute('aria-pressed')];
  // shuffle or smart shuffle changed (app/playerBar.js, app/smartShuffle.js announce it)
  state.isShuffle = true;
  page.window.dispatchEvent(new Event('uriel:modes'));
  assert.deepEqual(show(), [true, false, 'true']);
  state.smartShuffle = true;
  page.window.dispatchEvent(new Event('uriel:modes'));
  assert.deepEqual(show(), [true, true, 'true']);
  state.isShuffle = false;
  page.window.dispatchEvent(new Event('uriel:modes'));
  assert.deepEqual(show(), [false, false, 'false']);
});

test('smart shuffle announces itself when turned on or off, and puts its sparkle on the playlist button too', () => {
  const state = { isShuffle: true, smartShuffle: false, queueInOrder: false, queue: [], queueIndex: -1 };
  const shuffleBtn = new FakeElement('button', 'btn-shuffle-playlist');
  const { part, window } = loadAppPart('smartShuffle', { state, el: {}, T: (x) => x }, { scripts: ['smart-shuffle-core.js'], page: { 'btn-shuffle-playlist': shuffleBtn } });
  let modes = 0;
  window.addEventListener('uriel:modes', () => { modes++; });
  part.setSmart(true);
  assert.equal(modes, 1);
  assert.equal(shuffleBtn.classList.contains('smart'), true);
  assert.match(shuffleBtn.innerHTML, /smart-shuffle-mark/);
  part.setSmart(true);
  assert.equal(modes, 1, 'nothing changed: nothing said');
  part.setSmart(false);
  assert.equal(modes, 2);
  assert.equal(shuffleBtn.classList.contains('smart'), false);
});

test('the playlist page gets the player bar\'s own cycle, and its shuffle button is styled when on', () => {
  const { part } = loadAppPart('playerBar', { state: { isShuffle: false }, el: {}, smartShuffle: { syncButtons() {} } });
  assert.equal(typeof part.cycleShuffle, 'function');
  assert.match(cssSource(), /\.playlist-actions #btn-shuffle-playlist\.active \{/);
});
