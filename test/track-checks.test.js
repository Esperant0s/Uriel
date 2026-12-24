'use strict';

// shared/track-checks.js: the checks every song the server finds goes through (search, recommendations, artist pages).
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDurationSeconds, isSpamOrUnofficial, normalizeTrack } = require('../shared/track-checks');

test('a clock text is read as seconds', () => {
  assert.equal(parseDurationSeconds('3:05'), 185);
  assert.equal(parseDurationSeconds('1:02:03'), 3723);
  assert.equal(parseDurationSeconds(''), 0);
  assert.equal(parseDurationSeconds('LIVE'), 0);
});

test('songs pass; lectures, trailers, reactions, loops and compilations do not', () => {
  for (const [title, channel] of [['Daft Punk - Get Lucky (Official Audio)', 'Daft Punk'], ['Get Lucky', 'Daft Punk - Topic'], ['Кино - Группа крови', 'Кино']]) {
    assert.equal(isSpamOrUnofficial(title, 245, channel), false, title);
  }
  for (const title of ['A lecture on harmony', 'Dune: Part Two - Official Trailer', 'Rapper REACTS (reaction)', 'Lofi beats 10 hours',
    'Greatest hits full album', 'Song (slowed + reverb)', 'Making of the album', 'Season 2 Episode 4', 'Album review']) {
    assert.equal(isSpamOrUnofficial(title, 245, 'Somebody'), true, title);
  }
  // the channel's name counts too
  assert.equal(isSpamOrUnofficial('Episode', 245, 'The Music Podcast'), true);
});

test('only song lengths pass: under a minute and a half or over seven minutes is out; an unknown length is fine', () => {
  assert.equal(isSpamOrUnofficial('Song', 89), true);
  assert.equal(isSpamOrUnofficial('Song', 90), false);
  assert.equal(isSpamOrUnofficial('Song', 420), false);
  assert.equal(isSpamOrUnofficial('Song', 421), true);
  assert.equal(isSpamOrUnofficial('Song', 0), false);
  assert.equal(isSpamOrUnofficial('Song', null), false);
});

test('a found song is put in one shape; nothing at all is no song', () => {
  assert.deepEqual(normalizeTrack({ id: 'abc', title: '  Song ', artist: ' Band ', duration: '200', platform: 'youtube', url: 'https://x' }), {
    id: 'abc', title: 'Song', artist: 'Band', duration: 200, thumbnail: '', url: 'https://x', platform: 'youtube', searchQuery: '',
  });
  // without an id the url, then "artist:title" names it; a missing platform is SoundCloud's
  assert.equal(normalizeTrack({ url: 'https://soundcloud.com/a/b', title: 'B' }).id, 'https://soundcloud.com/a/b');
  const named = normalizeTrack({ title: 'Song', artist: 'Band' });
  assert.equal(named.id, 'band:song');
  assert.equal(named.platform, 'soundcloud');
  assert.equal(normalizeTrack({}).title, 'untitled');
  assert.equal(normalizeTrack({}).artist, 'unknown artist');
  assert.equal(normalizeTrack(null), null);
  assert.equal(normalizeTrack('a song'), null);
});
