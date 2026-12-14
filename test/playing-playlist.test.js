'use strict';

// Playing a playlist showed no sign of it outside the song row: the playlist's Play button stayed a Play button
// (and pressing it again started the playlist over), and Library and Home didn't mark which playlist was on.
// app/playlists.js now marks the playlist the queue came from (state.queuePlaylistId, state.queueLiked).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cssSource = require('../tools/css-source');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('a new queue says which playlist (or Liked songs) it came from', () => {
  const src = read('shared/app/playback.js');
  assert.match(src, /state\.queueLiked = context === 'favorites'/);
  assert.match(src, /dispatchEvent\(new Event\('uriel:queue-source'\)\)/);
  // and a queue restored at start-up too
  assert.match(read('shared/app.js'), /state\.queueLiked = saved\.liked === true;\s*window\.dispatchEvent\(new Event\('uriel:queue-source'\)\)/);
});

test('the playing playlist is marked in Library, on Home and on its own page', () => {
  const src = read('shared/app/playlists.js');
  assert.match(src, /addEventListener\('uriel:queue-source', markPlayingPlaylist\)/);
  // every list of playlists draws the bars and marks itself once drawn
  assert.ok((src.match(/NOW_PLAYING_BARS/g) || []).length >= 4, 'bars on Library rows, Liked songs and Home cards');
  assert.ok((src.match(/markPlayingPlaylist\(\);/g) || []).length >= 2, 'marked after Home and after Library are drawn');
  // its own Play button pauses and goes on instead of starting the playlist over
  assert.match(src, /if \(openPlaylistIsPlaying\(\)\) togglePlayPause\(\);\s*else playOpenPlaylist\(false\);/);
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
