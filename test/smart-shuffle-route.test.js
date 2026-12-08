'use strict';

// /api/smart-shuffle (shared/routes/smart-shuffle.js) with Last.fm, iTunes and YouTube Music faked: the mix comes
// from song tags, then artist tags, then iTunes; suggestions follow the mix, leave out the queue, retired, recent
// and blocked songs, and let in only a few library songs.
const test = require('node:test');
const assert = require('node:assert/strict');
const createSmartShuffle = require('../shared/routes/smart-shuffle');

const tags = (...names) => ({ toptags: { tag: names.map((name, i) => ({ name, count: 100 - i * 30 })) } });
const tops = (genre, n) => ({ tracks: { track: [...Array(n)].map((_, i) => ({ name: `${genre} hit ${i}`, artist: { name: `${genre} artist ${i}` } })) } });

function make({ trackTags = {}, artistTags = {}, itunes = {}, calls = [] } = {}) {
  return createSmartShuffle({
    MAX_BODY_BYTES: 1e6,
    errMessage: (e) => String(e && e.message),
    safeJsonParse: (s, d) => { try { return JSON.parse(s); } catch (e) { return d; } },
    trimCache: () => {},
    lastfmGet: async (p) => {
      calls.push(p);
      if (p.method === 'track.gettoptags') return trackTags[`${p.artist}/${p.track}`] || { toptags: { tag: [] } };
      if (p.method === 'artist.gettoptags') return artistTags[p.artist] || { toptags: { tag: [] } };
      if (p.method === 'tag.gettoptracks') return tops(p.tag, 30);
      return null;
    },
    lastfmSimilarTracks: async (seed) => [{ artist: `like ${seed.artist}`, title: 'similar song', match: 1 }],
    resolveCandidate: async (c) => ({ id: `yt_${Buffer.from(`${c.artist}/${c.title}`).toString('hex').slice(0, 11)}`, title: c.title, artist: c.artist, platform: 'ytmusic' }),
    httpsJson: async (url) => { const a = decodeURIComponent(url.match(/term=([^&]+)/)[1]); return itunes[a] ? { results: [{ primaryGenreName: itunes[a] }] } : { results: [] }; },
  });
}

const song = (artist, title) => ({ artist, title, id: `${artist}-${title}` });

test('the mix follows the songs\' genres, and suggestions follow the mix', async () => {
  const trackTags = {};
  const songs = [];
  for (let i = 0; i < 5; i++) { songs.push(song(`R${i}`, 's')); trackTags[`R${i}/s`] = tags('indie rock'); }
  for (let i = 0; i < 3; i++) { songs.push(song(`P${i}`, 's')); trackTags[`P${i}/s`] = tags('synth-pop'); }
  for (let i = 0; i < 2; i++) { songs.push(song(`G${i}`, 's')); trackTags[`G${i}/s`] = tags('shoegaze', 'seen live'); }
  const { suggest } = make({ trackTags });
  const out = await suggest({ songs, want: 10 });
  assert.deepEqual(out.mix.map((g) => [g.genre, g.share]), [['indie rock', 0.5], ['synth-pop', 0.3], ['shoegaze', 0.2]]);
  assert.equal(out.tracks.length, 10);
  const count = (g) => out.tracks.filter((t) => t.smartGenre === g).length;
  assert.deepEqual([count('indie rock'), count('synth-pop'), count('shoegaze')], [5, 3, 2]);
  // genres take turns rather than coming in blocks
  assert.notEqual(out.tracks[1].smartGenre, out.tracks[0].smartGenre);
  // the genres found are sent back for the app to keep
  assert.deepEqual(out.genres['r0::s'], [{ genre: 'indie rock', weight: 1 }]);
  // no song of the queue itself
  const queueKeys = new Set(songs.map((s) => `${s.artist}::${s.title}`.toLowerCase()));
  assert.ok(out.tracks.every((t) => !queueKeys.has(`${t.artist}::${t.title}`.toLowerCase())));
});

test('a song without tags uses its artist\'s, then iTunes\'s genre; genres the app already knows are not looked up', async () => {
  const calls = [];
  const { suggest } = make({ artistTags: { Known: tags('post-punk') }, itunes: { Obscure: 'Alternative' }, calls });
  const out = await suggest({ songs: [song('Known', 'a'), song('Obscure', 'b'), { ...song('Cached', 'c'), g: [{ genre: 'jazz', weight: 1 }] }], want: 3 });
  assert.deepEqual(out.genres['known::a'], [{ genre: 'post-punk', weight: 1 }]);
  assert.deepEqual(out.genres['obscure::b'], [{ genre: 'alternative', weight: 1 }]);
  assert.equal(out.genres['cached::c'], undefined);
  assert.ok(!calls.some((p) => p.artist === 'Cached' && /gettoptags/.test(p.method)));
  assert.deepEqual(out.mix.map((g) => g.genre).sort(), ['alternative', 'jazz', 'post-punk']);
});

test('retired, recently played, blocked and (mostly) library songs are left out', async () => {
  const trackTags = { 'A/s': tags('dream pop') };
  const { suggest } = make({ trackTags });
  const retired = ['dream pop artist 0::dream pop hit 0'];
  const recent = ['dream pop artist 1::dream pop hit 1'];
  const library = [...Array(30)].map((_, i) => `dream pop artist ${i}::dream pop hit ${i}`);
  for (let run = 0; run < 5; run++) {
    const out = await suggest({ songs: [song('A', 's')], want: 8, retired, recent, library, blocks: { artists: ['like A'], songs: [] } });
    const keys = out.tracks.map((t) => `${t.artist}::${t.title}`.toLowerCase());
    assert.ok(!keys.includes(retired[0]) && !keys.includes(recent[0]));
    assert.ok(!out.tracks.some((t) => t.artist === 'like A'), 'blocked artist');
    // all 30 top songs are in the library: only the 1-in-8 allowance gets through
    assert.ok(out.tracks.length <= 2, `${out.tracks.length} library songs`);
    assert.ok(out.tracks.every((t) => t.inLibrary));
  }
});

test('nothing to go on: no mix, no suggestions', async () => {
  const { suggest } = make();
  assert.deepEqual((await suggest({ songs: [song('Unknown artist', 'x')], want: 5 })).tracks, []);
  assert.deepEqual((await suggest({ songs: [], want: 5 })).tracks, []);
});
