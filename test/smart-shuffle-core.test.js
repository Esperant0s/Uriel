'use strict';

// Smart shuffle's plain-data parts (shared/smart-shuffle-core.js): which Last.fm tags are genres, the queue's
// genre mix, how many suggestions each genre gets, where they go in the queue, and when one stops being suggested.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../shared/smart-shuffle-core');

test('tags that say when, where from, who sings or what people think are not genres', () => {
  for (const g of ['indie rock', 'Synth-pop', 'shoegaze', 'hip-hop', 'drum and bass', 'post-punk']) assert.equal(S.isGenreTag(g), true, g);
  for (const g of ['seen live', 'favorites', 'Female vocalists', '80s', '1990s', '2014', 'british', 'love', 'chill', '', 'x']) assert.equal(S.isGenreTag(g), false, g);
  assert.equal(S.isGenreTag('radiohead', 'Radiohead'), false, 'a tag that is the artist\'s own name');
});

test('spellings of one genre are one genre', () => {
  assert.equal(S.genreKey('Synth-pop'), S.genreKey('synthpop'));
  assert.equal(S.genreKey('Synth Pop'), S.genreKey('synth-pop'));
  assert.equal(S.genreKey('Drum & Bass'), S.genreKey('drum and bass'));
});

test('Last.fm\'s top tags are read, one tag or many', () => {
  assert.deepEqual(S.parseTopTags({ toptags: { tag: [{ name: 'Shoegaze', count: 100 }, { name: 'dream pop', count: '40' }] } }), [{ name: 'shoegaze', count: 100 }, { name: 'dream pop', count: 40 }]);
  assert.deepEqual(S.parseTopTags({ toptags: { tag: { name: 'Jazz', count: 100 } } }), [{ name: 'jazz', count: 100 }]);
  assert.deepEqual(S.parseTopTags({ error: 6 }), []);
  assert.deepEqual(S.parseTopTags(null), []);
});

test('a song\'s genres are its top genre tags, adding up to 1', () => {
  const g = S.songGenres([
    { name: 'seen live', count: 100 }, { name: 'indie rock', count: 80 }, { name: 'indie', count: 40 },
    { name: 'shoegaze', count: 20 }, { name: 'post-rock', count: 5 }, { name: 'Indie Rock', count: 30 },
  ]);
  assert.deepEqual(g.map((x) => x.genre), ['indie rock', 'indie', 'shoegaze']);
  assert.ok(Math.abs(g.reduce((n, x) => n + x.weight, 0) - 1) < 1e-9);
  assert.ok(g[0].weight > g[1].weight && g[1].weight > g[2].weight);
  assert.deepEqual(S.songGenres([{ name: 'favorites', count: 100 }]), []);
  // only weak tags: the strongest of them still counts
  assert.deepEqual(S.songGenres([{ name: 'vaporwave', count: 3 }]).map((x) => x.genre), ['vaporwave']);
});

test('the mix weighs every song once and drops genres with a tiny share', () => {
  const song = (genre) => [{ genre, weight: 1 }];
  const mix = S.genreMix([
    song('indie rock'), song('indie rock'), song('Indie Rock'), song('indie rock'), song('indie rock'),
    song('synth-pop'), song('synthpop'), song('synth-pop'),
    song('shoegaze'), song('shoegaze'),
  ]);
  assert.deepEqual(mix.map((g) => [g.genre, Math.round(g.share * 100)]), [['indie rock', 50], ['synth-pop', 30], ['shoegaze', 20]]);
  const withNoise = S.genreMix([...Array(40)].map(() => song('rock')).concat([song('polka')]));
  assert.deepEqual(withNoise.map((g) => g.genre), ['rock']);
  assert.deepEqual(S.genreMix([]), []);
});

test('suggestions are shared out in proportion and add up', () => {
  const mix = [{ genre: 'a', key: 'a', share: 0.5, songs: 5 }, { genre: 'b', key: 'b', share: 0.3, songs: 3 }, { genre: 'c', key: 'c', share: 0.2, songs: 2 }];
  assert.deepEqual(S.allocate(mix, 10).map((g) => g.count), [5, 3, 2]);
  assert.deepEqual(S.allocate(mix, 4).map((g) => g.count), [2, 1, 1]);
  assert.equal(S.allocate(mix, 7).reduce((n, g) => n + g.count, 0), 7);
  assert.deepEqual(S.allocate(mix, 0).map((g) => g.count), [0, 0, 0]);
});

test('about one suggestion every 3 to 4 songs', () => {
  assert.equal(S.suggestionCount(2), 0);
  assert.equal(S.suggestionCount(7), 2);
  assert.equal(S.suggestionCount(35), 10);
  assert.equal(S.suggestionCount(100), 28);
});

const gapsOf = (merged) => {
  const gaps = [];
  let run = 0;
  for (const x of merged) {
    if (String(x).startsWith('s')) { gaps.push(run); run = 0; } else run++;
  }
  return { gaps, tail: run };
};

test('suggestions are spread evenly through the songs, not bunched at the end', () => {
  const songs = [...Array(35)].map((_, i) => i);
  const sugg = [...Array(10)].map((_, i) => `s${i}`);
  const merged = S.spread(songs, sugg);
  assert.equal(merged.length, 45);
  assert.deepEqual(merged.filter((x) => typeof x === 'number'), songs, 'the songs keep their order');
  const { gaps, tail } = gapsOf(merged);
  assert.equal(gaps.length, 10);
  for (const g of gaps) assert.ok(g === 3 || g === 4, `gap ${g}`);
  assert.ok(tail <= 4);
  assert.ok(merged.indexOf('s0') >= 3, 'the first one comes after a few songs');
});

test('fewer suggestions than room still cover the whole stretch', () => {
  const songs = [...Array(40)].map((_, i) => i);
  const merged = S.spread(songs, ['s0', 's1', 's2', 's3']);
  const { gaps } = gapsOf(merged);
  assert.deepEqual(gaps, [10, 10, 10, 10]);
  assert.deepEqual(S.spread([1, 2], []), [1, 2]);
  assert.deepEqual(S.spread([], ['s0']), []);
});

test('tag.getTopTracks is read', () => {
  assert.deepEqual(S.parseTagTopTracks({ tracks: { track: [{ name: 'Only Shallow', artist: { name: 'my bloody valentine' } }, { name: '', artist: { name: 'x' } }] } }), [{ title: 'Only Shallow', artist: 'my bloody valentine' }]);
  assert.deepEqual(S.parseTagTopTracks({}), []);
});

test('candidates: similar songs and top songs in turn, nothing taken, skipped or over the artist limit, few library songs', () => {
  const t = (artist, title) => ({ artist, title });
  const keyOf = (x) => `${x.artist}::${x.title}`.toLowerCase();
  const similar = [t('A', '1'), t('A', '2'), t('A', '3'), t('Lib', 'x'), t('Lib', 'y')];
  const top = [t('B', '1'), t('Blocked', '1'), t('C', '1')];
  const library = { allowed: 1 };
  const taken = new Set(['c::1']);
  const out = S.pickCandidates([similar, top], {
    keyOf, taken, library,
    skip: (x) => x.artist === 'Blocked',
    inLibrary: (k) => k.startsWith('lib::'),
  });
  assert.deepEqual(out.map(keyOf), ['a::1', 'b::1', 'a::2', 'lib::x']);
  assert.equal(library.allowed, 0);
  assert.ok(taken.has('a::1') && taken.has('lib::x'));
});

test('a suggestion counts as played after 30 seconds, or half of a short song', () => {
  assert.equal(S.wasPlayed(29, 200), false);
  assert.equal(S.wasPlayed(30, 200), true);
  assert.equal(S.wasPlayed(20, 40), true);
  assert.equal(S.wasPlayed(10, 0), false);
});

test('a suggestion skipped more often than played, and at least twice, is retired', () => {
  let clock = 1;
  const book = S.createSkipBook(null, () => clock++);
  book.record('a', false);
  assert.equal(book.retired('a'), false, 'one skip can be a mood');
  book.record('a', false);
  assert.equal(book.retired('a'), true);
  book.record('b', false); book.record('b', true); book.record('b', false);
  assert.equal(book.retired('b'), true, '2 skips, 1 play');
  book.record('c', false); book.record('c', false); book.record('c', true); book.record('c', true);
  assert.equal(book.retired('c'), false, 'as often played as skipped');
  assert.deepEqual(book.retiredKeys().sort(), ['a', 'b']);
  // saved and read back
  const again = S.createSkipBook(JSON.parse(JSON.stringify(book.toJSON())));
  assert.equal(again.retired('a'), true);
  assert.deepEqual(again.counts('c'), { plays: 2, skips: 2 });
  assert.equal(S.createSkipBook({ __proto__: [1, 2, 3], x: 'bad' }).retiredKeys().length, 0);
});

test('the skip book keeps the songs heard most recently', () => {
  let clock = 1;
  const book = S.createSkipBook(null, () => clock++);
  for (let i = 0; i < 1510; i++) book.record(`k${i}`, true);
  const keys = Object.keys(book.toJSON());
  assert.equal(keys.length, 1500);
  assert.ok(!keys.includes('k0') && keys.includes('k1509'));
});
