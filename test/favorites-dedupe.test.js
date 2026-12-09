'use strict';

// #10: one song favourited from the album page, the player bar and a search was kept once per place
const test = require('node:test');
const assert = require('node:assert');

const { favoriteTrackKey, isSameSong, dedupeFavoriteTracks } = require('../shared/track-sort');

const yt = { id: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up (Official Video)', artist: 'Rick Astley', duration: 213, platform: 'youtube' };

test('youtube, ytmusic, no platform and a watch url are the same video', () => {
  const k = favoriteTrackKey(yt);
  assert.strictEqual(favoriteTrackKey({ ...yt, platform: 'ytmusic' }), k);
  assert.strictEqual(favoriteTrackKey({ ...yt, platform: undefined }), k);
  assert.strictEqual(favoriteTrackKey({ id: 'yt:dQw4w9WgXcQ' }), k);
  assert.strictEqual(favoriteTrackKey({ url: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=x' }), k);
  assert.strictEqual(favoriteTrackKey({ url: 'https://youtu.be/dQw4w9WgXcQ' }), k);
  assert.notStrictEqual(favoriteTrackKey({ id: 'dQw4w9WgXcQ', platform: 'soundcloud' }), k);
});

test('an album row is the same song as the video it plays', () => {
  const albumRow = { id: '1440_1_1', title: 'Never Gonna Give You Up', artist: 'Rick Astley', duration: 214 };
  assert.ok(isSameSong(albumRow, yt));
  assert.ok(isSameSong({ ...albumRow, artist: 'Rick Astley - Topic' }, yt));
  assert.ok(isSameSong({ ...albumRow, artist: 'Rick Astley feat. Someone' }, yt));
});

test('other songs, versions and lengths stay apart', () => {
  assert.ok(!isSameSong({ id: 'a', title: 'Never Gonna Give You Up (Live)', artist: 'Rick Astley', duration: 260 }, yt));
  assert.ok(!isSameSong({ id: 'b', title: 'Never Gonna Give You Up', artist: 'Rick Astley', duration: 400 }, yt));
  assert.ok(!isSameSong({ id: 'c', title: 'Never Gonna Give You Up', artist: 'Cover Band', duration: 213 }, yt));
  assert.ok(!isSameSong({ id: 'local1', title: 'Never Gonna Give You Up', artist: 'Rick Astley', duration: 230, platform: 'local' }, yt));
  assert.ok(!isSameSong({ id: 'x1', title: '', artist: '' }, { id: 'x2', title: '', artist: '' }));
});

test('dedupe keeps the first copy and the order, and returns the same array when clean', () => {
  const list = [
    yt,
    { id: 'zzzzzzzzzzz', title: 'Other', artist: 'Someone', duration: 100, platform: 'youtube' },
    { id: '1440_1_1', title: 'Never Gonna Give You Up', artist: 'Rick Astley', duration: 214 },
    { ...yt, platform: 'ytmusic' },
  ];
  const out = dedupeFavoriteTracks(list);
  assert.deepStrictEqual(out.map((t) => t.id), ['dQw4w9WgXcQ', 'zzzzzzzzzzz']);
  assert.strictEqual(out[0], yt);
  const clean = [yt, list[1]];
  assert.strictEqual(dedupeFavoriteTracks(clean), clean);
  assert.deepStrictEqual(dedupeFavoriteTracks([null, yt]), [yt]);
});

// a song liked while streaming and again from its file in My files (or as an upload on another channel) was listed twice
test('a downloaded file is the same song as the one it was saved from', () => {
  const file = { id: 'local_0123456789ab', platform: 'local', title: 'Rick Astley - Never Gonna Give You Up', artist: 'Unknown artist', duration: 0, songId: 'dQw4w9WgXcQ' };
  assert.ok(isSameSong(file, yt));
  assert.ok(isSameSong(yt, file));
  assert.ok(isSameSong(file, { ...file, id: 'local_ba9876543210' }));
  assert.ok(!isSameSong({ ...file, songId: 'zzzzzzzzzzz' }, yt));
});

test('a local file matches by title, artist and a length within 3 seconds', () => {
  const file = { id: 'local_0123456789ab', platform: 'local', title: 'Never Gonna Give You Up', artist: 'Rick Astley', duration: 212 };
  assert.ok(isSameSong(file, yt));
  assert.ok(!isSameSong({ ...file, duration: 218 }, yt)); // another cut
  assert.ok(!isSameSong({ ...file, duration: 0 }, yt)); // length unknown
  assert.ok(!isSameSong({ ...file, artist: 'Unknown artist' }, { ...yt, artist: 'Unknown artist' }));
});

test('uploads named "Artist - Song", channels ending in VEVO and remaster tags are the same song', () => {
  const song = { id: 'aaaaaaaaaaa', platform: 'youtube', title: 'Never Gonna Give You Up', artist: 'Rick Astley', duration: 213 };
  assert.ok(isSameSong(song, { id: 'bbbbbbbbbbb', platform: 'youtube', title: 'Rick Astley - Never Gonna Give You Up (Official Music Video)', artist: 'RickAstleyVEVO', duration: 214 }));
  assert.ok(isSameSong(song, { ...song, id: 'ccccccccccc', title: 'Never Gonna Give You Up - Remastered 2022' }));
  assert.ok(isSameSong(song, { ...song, id: 'ddddddddddd', title: 'Never Gonna Give You Up - 2022 Remaster' }));
  assert.ok(!isSameSong(song, { ...song, id: 'eeeeeeeeeee', title: 'Never Gonna Give You Up - Live at Wembley' }));
  assert.ok(!isSameSong(song, { ...song, id: 'fffffffffff', title: 'Never Gonna Give You Up (Pianoforte Remix)' }));
});

test('dedupe drops a downloaded copy of a song already liked, newest heart first', () => {
  const file = { id: 'local_0123456789ab', platform: 'local', title: 'Never Gonna Give You Up', artist: 'Rick Astley', duration: 0, songId: 'dQw4w9WgXcQ' };
  const out = dedupeFavoriteTracks([file, yt, { ...file, id: 'local_ba9876543210' }]);
  assert.deepStrictEqual(out, [file]);
});
