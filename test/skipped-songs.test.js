'use strict';

// Often skipped songs (skipped-songs-core.js, app/skippedSongs.js): what counts as a skip, the strictness levels,
// counts kept per playlist, and where the app wires it in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../shared/skipped-songs-core.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('a skip early in the song counts, leaving near the end counts as played, the middle says nothing', () => {
  const d = 200;
  assert.equal(S.outcome({ secs: 5, position: 5, duration: d }), 'skipped');
  assert.equal(S.outcome({ secs: 70, position: 70, duration: d }), 'skipped', 'still in the first 40%');
  assert.equal(S.outcome({ secs: 100, position: 100, duration: d }), null, 'halfway: neither');
  assert.equal(S.outcome({ secs: 165, position: 165, duration: d }), 'played', 'the last 20%');
  assert.equal(S.outcome({ secs: 20, position: 185, duration: d }), 'played', 'the last 20 seconds, after a seek');
  assert.equal(S.outcome({ secs: 3, position: 3, duration: d, ended: true }), 'played');
  assert.equal(S.outcome({ secs: Infinity, position: 0, duration: d, ended: true }), 'played');
});

test('a song that never really started says nothing, and an unknown length uses the first 30 seconds', () => {
  assert.equal(S.outcome({ secs: 0, position: 0, duration: 200 }), null);
  assert.equal(S.outcome({ secs: 10, position: 10, duration: 0 }), 'skipped');
  assert.equal(S.outcome({ secs: 45, position: 45, duration: 0 }), null);
});

test('the strictness levels', () => {
  // balanced (the default): at least 3 listens, skipped more often than played
  assert.equal(S.isOftenSkipped(0, 2), false, 'two listens are not enough');
  assert.equal(S.isOftenSkipped(1, 2), true);
  assert.equal(S.isOftenSkipped(2, 2), false, 'as often as played is not more often');
  assert.equal(S.isOftenSkipped(0, 2, 'strict'), true);
  assert.equal(S.isOftenSkipped(1, 1, 'strict'), false);
  assert.equal(S.isOftenSkipped(1, 3, 'relaxed'), false, 'only 4 listens');
  assert.equal(S.isOftenSkipped(2, 3, 'relaxed'), false, 'not twice as often');
  assert.equal(S.isOftenSkipped(2, 4, 'relaxed'), true);
  assert.equal(S.levelOf('nonsense'), 'balanced');
  assert.equal(S.levelOf('__proto__'), 'balanced');
});

test('counts are kept per playlist: a song skipped in one can stay in another', () => {
  const book = S.createBook(null, () => 1);
  for (let i = 0; i < 3; i++) book.record('gym', 'a|song', 'skipped');
  book.record('chill', 'a|song', 'played');
  const tracks = [{ k: 'a|song' }, { k: 'b|other' }];
  const keyOf = (t) => t.k;
  assert.deepEqual(book.flagged('gym', tracks, keyOf).map((r) => [r.key, r.plays, r.skips]), [['a|song', 0, 3]]);
  assert.deepEqual(book.flagged('chill', tracks, keyOf), []);
  assert.deepEqual(book.counts('chill', 'a|song'), { plays: 1, skips: 0 });
});

test('flagged lists each song once, most skipped first, and only songs still in the playlist', () => {
  const book = S.createBook({ pl: { x: [0, 5, 1], y: [1, 3, 1], gone: [0, 9, 1] } });
  const tracks = [{ k: 'y' }, { k: 'x' }, { k: 'x' }];
  assert.deepEqual(book.flagged('pl', tracks, (t) => t.k).map((r) => r.key), ['x', 'y']);
});

test('removed songs start counting again, and deleted playlists lose their counts', () => {
  const book = S.createBook({ pl: { x: [0, 5, 1] }, old: { z: [0, 3, 1] } });
  assert.equal(book.forget('pl', ['x']), true);
  assert.deepEqual(book.counts('pl', 'x'), { plays: 0, skips: 0 });
  assert.equal(book.prune(['pl']), true);
  assert.deepEqual(JSON.parse(JSON.stringify(book)), {});
});

test('a kept song is not flagged again in that playlist, even if it keeps being skipped, until brought back', () => {
  const book = S.createBook(null, () => 1);
  const tracks = [{ k: 'x' }];
  const keyOf = (t) => t.k;
  for (let i = 0; i < 3; i++) book.record('pl', 'x', 'skipped');
  assert.equal(book.flagged('pl', tracks, keyOf).length, 1);
  assert.equal(book.keep('pl', ['x']), true);
  assert.equal(book.keep('pl', ['x']), false, 'already kept');
  for (let i = 0; i < 10; i++) book.record('pl', 'x', 'skipped');
  assert.deepEqual(book.flagged('pl', tracks, keyOf), []);
  assert.equal(book.isKept('pl', 'x'), true);
  assert.equal(book.isKept('other', 'x'), false, 'kept per playlist');
  const again = S.createBook(JSON.parse(JSON.stringify(book)));
  assert.equal(again.isKept('pl', 'x'), true, 'kept survives a restart');
  assert.deepEqual(again.flagged('pl', tracks, keyOf), []);
  assert.equal(again.unkeepAll(), true);
  assert.equal(again.flagged('pl', tracks, keyOf).length, 1, 'brought back with its counts');
  assert.equal(again.unkeepAll(), false);
});

test('kept songs are the last to go when a playlist has too many counted', () => {
  let t = 0;
  const book = S.createBook(null, () => ++t);
  book.record('pl', 'kept', 'skipped');
  book.keep('pl', ['kept']);
  for (let i = 0; i < S.MAX_PER_PLAYLIST; i++) book.record('pl', `s${i}`, 'skipped');
  assert.equal(book.isKept('pl', 'kept'), true);
  assert.equal(Object.keys(book.toJSON().pl).length, S.MAX_PER_PLAYLIST);
});

test('saved counts are read defensively, and nothing counts that says nothing', () => {
  const book = S.createBook({ __proto__: { x: [1, 1, 1] }, pl: { a: 'bad', b: [-3, '2', 0], __proto__: [9, 9, 9] }, list: [1, 2] });
  assert.deepEqual(book.counts('pl', 'b'), { plays: 0, skips: 2 });
  assert.deepEqual(book.counts('pl', 'a'), { plays: 0, skips: 0 });
  assert.equal(book.record('pl', 'b', null), false);
  assert.equal(book.record('__proto__', 'b', 'skipped'), false);
  assert.equal(({}).polluted, undefined);
});

test('a playlist keeps at most a set number of songs, the ones heard longest ago go first', () => {
  let t = 0;
  const book = S.createBook(null, () => ++t);
  for (let i = 0; i <= S.MAX_PER_PLAYLIST; i++) book.record('pl', `s${i}`, 'skipped');
  assert.equal(Object.keys(book.toJSON().pl).length, S.MAX_PER_PLAYLIST);
  assert.deepEqual(book.counts('pl', 's0'), { plays: 0, skips: 0 });
});

test('wiring: the core loads before its part on both builds, the More menu and the hint use it', () => {
  const html = read('shared/index.html');
  const core = html.indexOf('<script src="skipped-songs-core.js"></script>');
  const part = html.indexOf('<script src="app/skippedSongs.js"></script>');
  assert.ok(core > 0 && part > core);
  assert.ok(part < html.indexOf('<script src="app.js"></script>'));
  assert.match(read('mobile/build.mjs'), /'skipped-songs-core\.js'/);
  for (const id of ['skipped-songs-modal', 'skipped-songs-list', 'btn-remove-skipped', 'btn-keep-skipped', 'playlist-skipped-hint', 'btn-skipped-hint', 'btn-unkeep-skipped']) assert.ok(html.includes(`id="${id}"`), id);
  for (const level of Object.keys(S.LEVELS)) assert.ok(html.includes(`data-skip-level="${level}"`), level);
  const playlists = read('shared/app/playlists.js');
  assert.match(playlists, /label: 'Review skipped songs', run: \(\) => skippedSongs\.review\(pl\)/);
  assert.match(playlists, /skippedSongs\.renderHint\(pl\)/);
});

test('wiring: every listen is announced with the playlist it was played from', () => {
  const smart = read('shared/app/smartShuffle.js');
  assert.match(smart, /new CustomEvent\('uriel:listened', \{ detail \}\)/);
  assert.match(smart, /from: state\.queuePlaylistId \|\| null/);
  const playback = read('shared/app/playback.js');
  assert.match(playback, /state\.queuePlaylistId = context === 'playlist' \? state\.currentPlaylistId \|\| null : null;/);
  assert.match(read('shared/app.js'), /playlistId: state\.queuePlaylistId \|\| null/);
});

test('nothing is removed without asking: removal only happens from the dialog\'s Remove button', () => {
  const part = read('shared/app/skippedSongs.js');
  const removes = part.split('removeSongs(').length - 1;
  assert.equal(removes, 2, 'defined once, called once');
  assert.match(part, /btnRemove\.addEventListener\('click', \(\) => finish\(true\)\)/);
  assert.match(part, /showUndoToast\(/);
});

test('the hint has a dismiss button, and keeping marks songs kept', () => {
  const part = read('shared/app/skippedSongs.js');
  assert.match(part, /const HINT_AT = 3;/);
  assert.match(part, /class="playlist-skipped-dismiss"/);
  assert.match(part, /closest\('\.playlist-skipped-dismiss'\)\) dismissHint\(pl\)/);
  assert.match(part, /book\.keep\(pl\.id, kept\)/);
  assert.match(read('shared/index.html'), /<div class="playlist-skipped-hint" id="playlist-skipped-hint" hidden><\/div>/);
});
