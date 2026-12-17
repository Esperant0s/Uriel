'use strict';

// A playlist page had Play and a Shuffle button that started it shuffled, and smart shuffle could only be reached
// from the player's shuffle button. Now it works like Spotify: the button beside Play is the player's shuffle
// button (off, shuffle, smart shuffle), it plays nothing by itself, and Play starts the playlist that way.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cssSource = require('../tools/css-source');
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

test('the shuffle button cycles the player\'s setting and Play starts the playlist that way', () => {
  const src = read('shared/app/playlists.js');
  assert.match(src, /btnShufflePlaylist\.addEventListener\('click', \(\) => cycleShuffle\(true\)\)/);
  const fn = src.slice(src.indexOf('  function playOpenPlaylist('), src.indexOf('  // Share: the playlist goes inside a link'));
  /** @type {any[]} */ const calls = [];
  const state = { playlists: [{ id: 'p', tracks: [{ title: 'a' }, { title: 'b' }, { title: 'c' }] }], currentPlaylistId: 'p', isShuffle: false };
  const play = new Function('state', 'sortTracksFor', 'playTrack', `${fn}; return playOpenPlaylist;`)(
    state, (_c, t) => t, (_t, list, i, ctx) => calls.push([list.length, i, ctx]),
  );
  play();
  assert.deepEqual(calls.pop(), [3, 0, 'playlist'], 'shuffle off: from the top');
  state.isShuffle = true;
  play();
  const [, i] = calls.pop();
  assert.ok(i >= 0 && i < 3, 'shuffle on: a random song, and the queue is shuffled by playTrack');
  assert.doesNotMatch(fn, /setShuffle|setSmart/, 'Play leaves the shuffle setting as it is');
});

test('the button shows the setting: lit when on, with the smart shuffle sparkle', () => {
  const src = read('shared/app/playlists.js');
  assert.match(src, /shuffleBtn\.classList\.toggle\('active', !!state\.isShuffle\)/);
  assert.match(src, /shuffleBtn\.classList\.toggle\('smart', !!\(state\.isShuffle && state\.smartShuffle\)\)/);
  assert.match(src, /addEventListener\('uriel:modes', markPlayingPlaylist\)/);
  const smart = read('shared/app/smartShuffle.js');
  assert.match(smart, /\[el\.btnShuffle, el\.btnTvkShuffle, document\.getElementById\('btn-shuffle-playlist'\)\]/);
  const setSmart = smart.slice(smart.indexOf('  function setSmart('), smart.indexOf('  // shuffle mixed the queue again'));
  assert.match(setSmart, /dispatchEvent\(new Event\('uriel:modes'\)\)/);
  assert.match(read('shared/app/playerBar.js'), /const api = \{[^}]*\bcycleShuffle\b/);
  assert.match(cssSource(), /\.playlist-actions #btn-shuffle-playlist\.active \{/);
});
