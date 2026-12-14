'use strict';

// A playlist page had Play and Shuffle, but smart shuffle could only be reached by cycling the player's shuffle
// button (off, shuffle, smart). The page now has a Smart shuffle button next to Shuffle, and the one the
// playlist is playing with is lit (app/playlists.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cssSource = require('../tools/css-source');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the playlist page has a Smart shuffle button right after Shuffle', () => {
  const html = read('shared/index.html');
  const shuffle = html.indexOf('id="btn-shuffle-playlist"');
  const smart = html.indexOf('id="btn-smart-shuffle-playlist"');
  assert.ok(shuffle > 0 && smart > shuffle);
  assert.ok(smart < html.indexOf('id="btn-share-playlist"'));
  const btn = html.slice(smart, html.indexOf('</button>', smart));
  assert.match(btn, /aria-label="Smart shuffle"/);
  assert.match(btn, /aria-pressed="false"/);
  assert.match(btn, /<span>Smart shuffle<\/span>/);
});

test('Smart shuffle starts the playlist shuffled with smart shuffle on; Shuffle is plain shuffle', () => {
  const src = read('shared/app/playlists.js');
  const fn = src.slice(src.indexOf('  function playOpenPlaylist('), src.indexOf('  // Share: the playlist goes inside a link'));
  const calls = [];
  const state = { playlists: [{ id: 'p', tracks: [{ title: 'a' }, { title: 'b' }] }], currentPlaylistId: 'p' };
  const play = new Function('state', 'sortTracksFor', 'setSmartShuffle', 'setShuffle', 'playTrack', `${fn}; return playOpenPlaylist;`)(
    state,
    (_c, t) => t,
    (on, opts) => calls.push(['smart', on, !!(opts && opts.quiet)]),
    (on) => calls.push(['shuffle', on]),
    (_t, list) => calls.push(['play', list.length]),
  );
  play(true, true);
  assert.deepEqual(calls, [['smart', true, true], ['shuffle', true], ['play', 2]], 'smart set quietly before the new queue starts');
  calls.length = 0;
  play(true);
  assert.deepEqual(calls, [['smart', false, true], ['shuffle', true], ['play', 2]]);
  calls.length = 0;
  play(false);
  assert.deepEqual(calls, [['shuffle', false], ['play', 2]], 'Play in order leaves the smart setting alone');
  assert.match(src, /btnSmartPlaylist\.addEventListener\('click', \(\) => playOpenPlaylist\(true, true\)\)/);
});

test('a quiet setSmart doesn\'t look for songs, and a change of setting is announced', () => {
  const src = read('shared/app/smartShuffle.js');
  const fn = src.slice(src.indexOf('  function setSmart('), src.indexOf('  // shuffle mixed the queue again'));
  assert.match(fn, /if \(isOn\(\) && !quiet\) fill\(\);/);
  assert.match(fn, /dispatchEvent\(new Event\('uriel:modes'\)\)/);
});

test('the button for the way the playlist is playing is lit', () => {
  const src = read('shared/app/playlists.js');
  assert.match(src, /\['btn-shuffle-playlist', current && !smart\], \['btn-smart-shuffle-playlist', smart\]/);
  assert.match(src, /addEventListener\('uriel:modes', markPlayingPlaylist\)/);
  assert.match(cssSource(), /:is\(#btn-shuffle-playlist, #btn-smart-shuffle-playlist\)\.active \{/);
});
