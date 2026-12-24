'use strict';

// Search (shared/routes/search.js) with YouTube, YouTube Music, SoundCloud and yt-dlp faked: where each platform's
// results come from, what's left out, and how searches are shared, remembered and forgotten.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const createSearch = require('../shared/routes/search');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uriel-search-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ---- the outside world, faked ----
// https.get / https.request answer with what `web(url, body)` returns: { status, body } or null for a network error
let web = () => null;
const realGet = https.get;
const realRequest = https.request;
function answer(target, sent, cb, req) {
  setImmediate(() => {
    const out = web(target, sent);
    if (!out) return req.emit('error', new Error('offline'));
    const res = new EventEmitter();
    res.statusCode = out.status || 200;
    res.setEncoding = () => {};
    res.resume = () => {};
    cb(res);
    res.emit('data', typeof out.body === 'string' ? out.body : JSON.stringify(out.body));
    res.emit('end');
  });
}
function fakeReq() {
  const req = new EventEmitter();
  req.destroy = () => {};
  req.setTimeout = () => req;
  return req;
}
https.get = (target, opts, cb) => { const req = fakeReq(); answer(String(target), '', cb, req); return req; };
https.request = (opts, cb) => {
  const req = fakeReq();
  let sent = '';
  req.write = (b) => { sent += b; };
  req.end = () => answer(`https://${opts.hostname}${opts.path}`, sent, cb, req);
  return req;
};
test.after(() => { https.get = realGet; https.request = realRequest; });

const jsonResponse = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

function make(o = {}) {
  const calls = { ytdlp: [], fetch: [], prefetch: [] };
  const dataDir = fs.mkdtempSync(path.join(tmp, 'data-'));
  // a SoundCloud client id kept from before, so soundcloud.com's scripts aren't read
  fs.writeFileSync(path.join(dataDir, 'soundcloud-client.json'), JSON.stringify({ id: 'kept-client-id-1234567890', at: Date.now() }));
  const search = createSearch({
    DATA_DIR: dataDir,
    errMessage: (e) => String((e && e.message) || e),
    executeYtDlp: async (args, timeoutMs, opts) => {
      calls.ytdlp.push({ args, opts });
      if (o.ytdlp) return o.ytdlp(args, opts);
      throw new Error('yt-dlp is not here');
    },
    fetchWithTimeout: async (url) => {
      calls.fetch.push(String(url));
      if (o.fetch) return o.fetch(String(url));
      throw new Error('offline');
    },
    findCachedFile: async (id) => (id === 'cachedSong1' ? '/cache/cachedSong1.opus' : null),
    logger: { log: () => {} },
    prefetchTrack: async (...args) => { calls.prefetch.push(args); },
    trimCache: () => {},
    writeJsonFile: () => {},
  });
  return { search, calls };
}

// runs /api/search and resolves to { status, body }
async function ask(search, query) {
  let resolve;
  const done = new Promise((r) => { resolve = r; });
  const res = { status: 0, writeHead(status) { res.status = status; }, end(body) { resolve({ status: res.status, body: JSON.parse(body) }); } };
  await search.routes.find((r) => r.path === '/api/search').handle({}, res, { query });
  return done;
}
const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));

// ---- YouTube's results page ----
const video = (id, title, channel, length, extra = {}) => ({ videoRenderer: {
  videoId: id, title: { runs: [{ text: title }] }, lengthText: { simpleText: length },
  ownerText: { runs: [{ text: channel, navigationEndpoint: { browseEndpoint: { browseId: 'UCabcdefghijklmnopqrstuv' } } }] },
  thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/small.jpg' }, { url: `https://i.ytimg.com/vi/${id}/hq.jpg` }] }, ...extra,
} });
const resultsPage = (items) => `<html><script>var ytInitialData = ${JSON.stringify({ contents: { twoColumnSearchResultsRenderer: { primaryContents: { sectionListRenderer: { contents: [{ itemSectionRenderer: { contents: items } }] } } } } })};</script></html>`;

test("YouTube search reads YouTube's own results page, with the channel, length, cover and explicit badge", async () => {
  web = (url) => (url.startsWith('https://www.youtube.com/results?search_query=daft%20punk') ? { body: resultsPage([
    video('getLucky001', 'Daft Punk - Get Lucky', 'Daft Punk', '4:08', { badges: [{ metadataBadgeRenderer: { label: 'Explicit' } }] }),
    video('cachedSong1', 'Daft Punk - One More Time', 'Daft Punk', '5:21'),
    { shelfRenderer: {} },
  ]) } : null);
  const { search, calls } = make();
  const out = await ask(search, { q: 'daft punk', platform: 'youtube' });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body.tracks[0], {
    id: 'getLucky001', title: 'Daft Punk - Get Lucky', artist: 'Daft Punk', artistId: 'UCabcdefghijklmnopqrstuv', duration: 248,
    thumbnail: 'https://i.ytimg.com/vi/getLucky001/hq.jpg', url: 'https://www.youtube.com/watch?v=getLucky001', platform: 'youtube', isCached: false, isExplicit: true,
  });
  assert.equal(out.body.tracks[1].isCached, true);
  assert.equal(calls.ytdlp.length, 0, 'no yt-dlp run');
  // the top result is prepared to play, in the background
  await settle(150);
  assert.deepEqual(calls.prefetch, [['https://www.youtube.com/watch?v=getLucky001', 'getLucky001', 'youtube']]);
});

test('a search asked again is answered from memory', async () => {
  let pages = 0;
  web = (url) => { pages++; return url.includes('/results?') ? { body: resultsPage([video('getLucky001', 'Get Lucky', 'Daft Punk', '4:08')]) } : null; };
  const { search } = make();
  const a = await ask(search, { q: 'get lucky', platform: 'youtube' });
  const b = await ask(search, { q: 'get lucky', platform: 'youtube' });
  assert.deepEqual(b.body, a.body);
  assert.equal(pages, 1);
  // a different limit is a different search
  await ask(search, { q: 'get lucky', platform: 'youtube', limit: '5' });
  assert.equal(pages, 2);
});

test("when YouTube's page has nothing, yt-dlp searches; the same search asked twice at once runs once", async () => {
  web = () => null;
  const { search, calls } = make({ ytdlp: async () => { await settle(20); return JSON.stringify({ entries: [{ id: 'aaaaaaaaaaa', title: 'Song', uploader: 'Band', duration: 200, channel_id: 'UCabcdefghijklmnopqrstuv' }] }); } });
  const [a, b] = await Promise.all([ask(search, { q: 'song', platform: 'youtube' }), ask(search, { q: 'song', platform: 'youtube' })]);
  assert.equal(calls.ytdlp.length, 1);
  assert.deepEqual(a, b);
  assert.equal(a.body.tracks[0].url, 'https://www.youtube.com/watch?v=aaaaaaaaaaa');
  assert.equal(a.body.tracks[0].artist, 'Band');
  assert.deepEqual(calls.ytdlp[0].args.slice(0, 2), ['ytsearch20:song', '--dump-single-json']);
  assert.equal(calls.ytdlp[0].opts.priority, 'play', 'someone is waiting on it');
});

test('a search that fails answers 500 and is not remembered', async () => {
  web = () => null;
  let fail = true;
  const { search, calls } = make({ ytdlp: async () => { if (fail) throw new Error('ERROR: network down'); return JSON.stringify({ entries: [] }); } });
  const first = await ask(search, { q: 'x', platform: 'youtube' });
  assert.equal(first.status, 500);
  assert.equal(first.body.success, false);
  assert.match(first.body.error, /network down/);
  fail = false;
  const second = await ask(search, { q: 'x', platform: 'youtube' });
  assert.equal(second.status, 200);
  assert.equal(calls.ytdlp.length, 2);
});

// ---- SoundCloud ----
const scTrack = (id, title, extra = {}) => ({ kind: 'track', id, title, duration: 200000, permalink_url: `https://soundcloud.com/band/${id}`, user: { username: 'Band' }, artwork_url: 'https://i1.sndcdn.com/a-large.jpg', media: { transcodings: [{ format: { protocol: 'progressive' } }] }, ...extra });

test("SoundCloud search asks SoundCloud's api with the kept client id, without yt-dlp", async () => {
  const { search, calls } = make({ fetch: async (url) => (url.includes('/search/tracks?q=band') ? jsonResponse({ collection: [scTrack(1, 'One'), scTrack(2, 'Preview', { policy: 'SNIP', duration: 30000 }), scTrack(3, 'Blocked', { policy: 'BLOCK' })] }) : jsonResponse({}, 404)) });
  const out = await ask(search, { q: 'band', platform: 'soundcloud' });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body.tracks.map((t) => t.title), ['One']);
  assert.equal(out.body.tracks[0].platform, 'soundcloud');
  assert.match(calls.fetch[0], /client_id=kept-client-id-1234567890/);
  assert.equal(calls.ytdlp.length, 0);
});

test("when SoundCloud's api fails, yt-dlp's scsearch finds the songs, and songs SoundCloud only streams encrypted are left out", async () => {
  const { search, calls } = make({
    fetch: async (url) => {
      if (url.includes('/search/tracks')) return jsonResponse({}, 500);
      // which of the found songs can be played: 22 is DRM-only
      if (url.includes('/tracks?ids=')) return jsonResponse([scTrack(11, 'Plays'), scTrack(22, 'DRM', { media: { transcodings: [{ format: { protocol: 'ctr-encrypted-hls' } }] } })]);
      return jsonResponse({}, 404);
    },
    ytdlp: async () => JSON.stringify({ entries: [{ id: '11', title: 'Plays', uploader: 'Band', url: 'https://soundcloud.com/band/plays' }, { id: '22', title: 'DRM', uploader: 'Band', url: 'https://soundcloud.com/band/drm' }] }),
  });
  const out = await ask(search, { q: 'band', platform: 'soundcloud', limit: '10' });
  assert.deepEqual(out.body.tracks.map((t) => t.title), ['Plays']);
  assert.equal(calls.ytdlp[0].args[0], 'scsearch10:band');
});

test('looking a song up on SoundCloud leaves out Go+ 30-second previews', async () => {
  const { search } = make({
    fetch: async (url) => (url.includes('/search/tracks') ? jsonResponse({}, 500) : jsonResponse(null, 500)),
    ytdlp: async () => JSON.stringify({ entries: [{ id: '1', title: 'Full', uploader: 'Band', duration: 201 }, { id: '2', title: 'Preview', uploader: 'Band', duration: 30 }] }),
  });
  const found = await search.searchSoundcloud('band song', 4);
  assert.deepEqual(found.map((t) => t.title), ['Full']);
});

// ---- YouTube Music ----
const ytmRow = (id, title, meta) => ({ musicResponsiveListItemRenderer: {
  playlistItemData: { videoId: id },
  flexColumns: [[title], meta].map((runs) => ({ musicResponsiveListItemFlexColumnRenderer: { text: { runs: runs.map((text) => ({ text })) } } })),
} });
const ytmPage = (rows) => ({ contents: { tabbedSearchResultsRenderer: { tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [{ musicShelfRenderer: { contents: rows } }] } } } }] } } });

test("YouTube Music search reads its song search: artist, album and length from the song's row", async () => {
  web = (url) => (url.startsWith('https://music.youtube.com/youtubei/v1/search') ? { body: ytmPage([ytmRow('getLucky001', 'Get Lucky', ['Song', ' • ', 'Daft Punk', ' • ', 'Random Access Memories', ' • ', '6:09'])]) } : null);
  const { search, calls } = make();
  const out = await ask(search, { q: 'get lucky', platform: 'ytmusic' });
  assert.equal(out.body.success, true);
  const [t] = out.body.tracks;
  assert.equal(t.title, 'Get Lucky');
  assert.equal(t.artist, 'Daft Punk');
  assert.equal(t.duration, 369);
  assert.equal(t.platform, 'youtube');
  assert.equal(calls.ytdlp.length, 0);
  // the same lookup is what recommendations find songs with
  const tracks = await search.searchYtmTracks('get lucky');
  assert.equal(tracks[0].url, 'https://www.youtube.com/watch?v=getLucky001');
});

test('after three YouTube Music failures in a row, its search is skipped for a while and yt-dlp searches instead', async () => {
  let asked = 0;
  web = (url) => { if (url.includes('music.youtube.com')) asked++; return { status: 500, body: '{}' }; };
  const { search, calls } = make({ ytdlp: async () => JSON.stringify({ entries: [{ id: 'aaaaaaaaaaa', title: 'Song', artists: ['Band'], duration: 200 }] }) });
  for (let i = 0; i < 3; i++) await ask(search, { q: `song ${i}`, platform: 'ytmusic' });
  assert.equal(search.ytmAvailable(), false);
  const before = asked;
  const out = await ask(search, { q: 'song 4', platform: 'ytmusic' });
  assert.equal(asked, before, 'YouTube Music was not asked');
  assert.equal(out.body.tracks[0].artist, 'Band');
  assert.match(calls.ytdlp.at(-1).args.at(-1), /^https:\/\/music\.youtube\.com\/search\?q=song%204#songs$/);
});
