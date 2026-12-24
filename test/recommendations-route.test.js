'use strict';

// Recommendations (shared/routes/recommendations.js) with Last.fm, Deezer, YouTube Music, SoundCloud and yt-dlp faked:
// what song radio and the For you mixes pick, what they leave out, and how a suggested song is found to play.
const test = require('node:test');
const assert = require('node:assert/strict');
const createRecommendations = require('../shared/routes/recommendations');
const { getTrackNormalizedKey } = require('../shared/track-match');

const keyOf = (artist, title) => `${artist}/${title}`.toLowerCase();
const ytId = (artist, title) => require('node:crypto').createHash('sha1').update(keyOf(artist, title)).digest('hex').slice(0, 11);

// songs YouTube Music knows, found by "artist title"
function catalogue(songs) {
  const byQuery = new Map(songs.map(([artist, title]) => [`${artist} ${title}`.toLowerCase(), { id: ytId(artist, title), title, artist, duration: 200, url: `https://www.youtube.com/watch?v=${ytId(artist, title)}`, platform: 'youtube' }]));
  return byQuery;
}

function make(o = {}) {
  const calls = { ytm: [], sc: [], ytdlp: [], lastfm: [] };
  const known = o.catalogue || new Map();
  const recs = createRecommendations({
    MAX_BODY_BYTES: 1e6,
    cleanTrackId: (id) => (id || '').replace(/[^a-zA-Z0-9_-]/g, '_'),
    errMessage: (e) => String((e && e.message) || e),
    executeYtDlp: async (args, timeoutMs, opts) => { calls.ytdlp.push({ args, opts }); if (o.mix) return JSON.stringify({ entries: o.mix }); throw new Error('no mix'); },
    httpGetJson: async () => null,
    lastfmGet: async (p) => { calls.lastfm.push(p); return o.lastfm ? o.lastfm(p) : null; },
    resolveBinary: () => (o.noYtDlp ? null : '/usr/bin/yt-dlp'),
    safeJsonParse: (s, d) => { try { return JSON.parse(s); } catch (e) { return d; } },
    searchSoundcloud: async (q) => { calls.sc.push(q); return o.soundcloud ? o.soundcloud(q) : []; },
    searchYtmTracks: async (q) => { calls.ytm.push(q); const hit = known.get(q.toLowerCase()); return hit ? [hit] : []; },
    trimCache: () => {},
    ytmAvailable: () => o.ytmDown !== true,
    ytmRequest: async () => { throw new Error('YouTube Music radio is not faked'); },
  });
  return { recs, calls };
}

const similar = (pairs) => ({ similartracks: { track: pairs.map(([artist, name], i) => ({ name, artist: { name: artist }, match: 1 - i * 0.05 })) } });

test('a suggested song is found on YouTube Music by the same artist and title', async () => {
  const { recs, calls } = make({ catalogue: catalogue([['Daft Punk', 'Get Lucky']]) });
  const t = await recs.resolveCandidate({ artist: 'Daft Punk', title: 'Get Lucky', match: 0.9, source: 'lastfm' });
  assert.equal(t.id, ytId('Daft Punk', 'Get Lucky'));
  assert.equal(t.isCached, false);
  assert.deepEqual(calls.sc, [], 'SoundCloud is not asked');
  // a song that already plays as it is goes back without the ranking's fields
  const ready = await recs.resolveCandidate({ id: 'aaaaaaaaaaa', title: 'Song', artist: 'Band', playable: true, match: 1, source: 'ytmradio', seedWeight: 2 });
  assert.deepEqual(ready, { id: 'aaaaaaaaaaa', title: 'Song', artist: 'Band' });
});

test('a song YouTube Music does not have, or while it is down, is looked for on SoundCloud', async () => {
  const sc = (q) => (q === 'Band Song' ? [{ id: '123', title: 'Song', artist: 'Band', duration: 200, url: 'https://soundcloud.com/band/song', platform: 'soundcloud' }] : []);
  const { recs, calls } = make({ soundcloud: sc });
  const t = await recs.resolveCandidate({ artist: 'Band', title: 'Song' });
  assert.equal(t.url, 'https://soundcloud.com/band/song');
  assert.deepEqual(calls.ytm, ['Band Song']);

  const down = make({ soundcloud: sc, ytmDown: true });
  assert.equal((await down.recs.resolveCandidate({ artist: 'Band', title: 'Song' })).platform, 'soundcloud');
  assert.deepEqual(down.calls.ytm, [], 'YouTube Music was skipped');
  // a song by another artist of a similar title is no match
  assert.equal(await make({ soundcloud: () => [{ id: '9', title: 'Song', artist: 'Someone Else', url: 'https://soundcloud.com/x' }] }).recs.resolveCandidate({ artist: 'Band', title: 'Song' }), null);
});

test('a song found nowhere is remembered for a while, unless yt-dlp is not installed yet', async () => {
  const { recs, calls } = make();
  assert.equal(await recs.resolveCandidate({ artist: 'Nobody', title: 'Nothing' }), null);
  assert.equal(await recs.resolveCandidate({ artist: 'Nobody', title: 'Nothing' }), null);
  assert.equal(calls.sc.length, 1);

  const first = make({ noYtDlp: true });
  await first.recs.resolveCandidate({ artist: 'Nobody', title: 'Nothing' });
  await first.recs.resolveCandidate({ artist: 'Nobody', title: 'Nothing' });
  assert.equal(first.calls.sc.length, 2, 'looked for again once yt-dlp may be there');
});

test("song radio mixes the seed's similar songs, leaving out the seed, the radio's own songs and blocked artists", async () => {
  const pairs = [['Alpha', 'One'], ['Blocked Band', 'Two'], ['Gamma', 'Three'], ['Delta', 'Four'], ['Seed Band', 'Seed Song'], ['Eps', 'Five'], ['Zeta', 'Six']];
  const { recs, calls } = make({
    catalogue: catalogue(pairs),
    lastfm: (p) => (p.method === 'track.getsimilar' && p.artist === 'Seed Band' ? similar(pairs) : null),
  });
  const seed = { artist: 'Seed Band', title: 'Seed Song', id: ytId('Seed Band', 'Seed Song'), platform: 'youtube' };
  const tracks = await recs.songRadioTracks([seed], { limit: 5, exclude: { keys: [getTrackNormalizedKey('Delta', 'Four')] }, blocks: { artists: ['Blocked Band'] } });
  const titles = tracks.map((t) => t.title);
  assert.ok(tracks.length > 0 && tracks.length <= 5);
  assert.ok(!titles.includes('Seed Song'), 'not the seed');
  assert.ok(!titles.includes('Two'), 'not a blocked artist');
  assert.ok(!titles.includes('Four'), 'not a song this radio queued already');
  assert.ok(tracks.every((t) => t.platform === 'youtube' && t.url.startsWith('https://www.youtube.com/watch?v=')));
  // YouTube Music's radio had nothing for the seed, so the yt-dlp mix was asked too
  assert.equal(calls.ytdlp.length, 1);
  assert.match(calls.ytdlp[0].args.at(-1), /&list=RD/);
  assert.deepEqual(await recs.songRadioTracks([]), []);
});

test('the yt-dlp mix plays as it is, without the seed and without uploads that are not songs', async () => {
  const seedId = 'seedvideo01';
  const { recs } = make({ mix: [
    { id: seedId, title: 'Seed', uploader: 'Band', duration: 200 },
    { id: 'mixsong0001', title: 'Mix Song', uploader: 'Other Band', duration: 210 },
    { id: 'mixsong0002', title: 'Full Album Stream', uploader: 'Other Band', duration: 3600 },
    { id: 'mixsong0003', title: 'Official Trailer', uploader: 'Studio', duration: 120 },
  ] });
  const tracks = await recs.songRadioTracks([{ artist: 'Band', title: 'Seed', id: seedId, platform: 'youtube' }], { limit: 5 });
  assert.deepEqual(tracks.map((t) => t.id), ['mixsong0001']);
});

test('My Wave needs five songs of history before it suggests anything', async () => {
  const { recs, calls } = make();
  const history = [1, 2, 3].map((i) => ({ id: `h${i}`, title: `Heard ${i}`, artist: 'Band', duration: 200 }));
  const out = await recs.recommendVibeTracks(history, [], 'youtube', 10);
  assert.deepEqual(out.tracks, []);
  assert.equal(out.profile.trackCount, 3);
  assert.deepEqual(out.profile.topArtists, ['band']);
  assert.equal(calls.lastfm.length, 0);
});

test('My Wave picks songs not heard yet, and the next mix does not repeat them', async () => {
  const heard = [1, 2, 3, 4, 5, 6].map((i) => ({ id: ytId('Heard Band', `Heard ${i}`), title: `Heard ${i}`, artist: 'Heard Band', duration: 200, platform: 'youtube' }));
  const fresh = Array.from({ length: 30 }, (_, i) => [`Artist ${i}`, `Fresh ${i}`]);
  const all = [...fresh, ...heard.map((h) => [h.artist, h.title])];
  const { recs } = make({
    catalogue: catalogue(all),
    // every seed's similar songs: the heard songs and fresh ones
    lastfm: (p) => (p.method === 'track.getsimilar' ? similar(all) : null),
  });
  const first = await recs.recommendVibeTracks(heard, [], 'youtube', 4);
  assert.equal(first.tracks.length, 4);
  const heardIds = new Set(heard.map((h) => h.id));
  assert.ok(first.tracks.every((t) => !heardIds.has(t.id)), 'nothing heard before');
  const second = await recs.recommendVibeTracks(heard, [], 'youtube', 4, null, { refresh: true });
  const firstIds = new Set(first.tracks.map((t) => t.id));
  assert.ok(second.tracks.length > 0);
  assert.ok(second.tracks.every((t) => !firstIds.has(t.id)), 'the second mix has new songs');
});

test('/api/vibe and /api/radio read the request and answer with the songs', async () => {
  const { recs } = make();
  const post = (p, body) => new Promise((resolve) => {
    const { EventEmitter } = require('node:events');
    const req = new EventEmitter();
    const res = { writableEnded: false, writeHead(status) { res.status = status; }, end(b) { res.writableEnded = true; resolve({ status: res.status, body: JSON.parse(b) }); } };
    recs.routes.find((r) => r.path === p).handle(req, res, { query: {} });
    req.emit('data', Buffer.from(JSON.stringify(body)));
    req.emit('end');
  });
  const vibe = await post('/api/vibe', { history: [{ id: 'a', title: 'A', artist: 'B' }] });
  assert.equal(vibe.status, 200);
  assert.equal(vibe.body.success, true);
  assert.deepEqual(vibe.body.tracks, []);
  const radio = await post('/api/radio', { seeds: [] });
  assert.deepEqual(radio, { status: 200, body: { success: true, tracks: [] } });
  assert.deepEqual(recs.routes.map((r) => [r.path, r.method]), [['/api/vibe', 'POST'], ['/api/radio', 'POST']]);
});
