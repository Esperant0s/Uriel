'use strict';

// Songs cached ahead of playing (shared/routes/song-cache.js) with the lookups faked: the next song's stream is looked
// up the fast way before yt-dlp, the headers yt-dlp gives are kept for the audio proxy, YouTube turning yt-dlp away
// pauses it, and songs that are already on hand aren't looked up again.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const createSongCache = require('../shared/routes/song-cache');
const { createHealth } = require('../shared/stream-resolver');
const { createTaskQueue } = require('../shared/ytdlp-queue');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uriel-songcache-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const VIDEO = 'dQw4w9WgXcQ';
const WATCH = `https://www.youtube.com/watch?v=${VIDEO}`;
const cleanTrackId = (id) => (id || '').replace(/[^a-zA-Z0-9_-]/g, '_');

function make(o = {}) {
  const calls = { ytdlp: [], fast: [], headers: [], search: [] };
  const streamHealth = createHealth();
  const streamUrlCache = new Map();
  const cache = createSongCache({
    CACHE_DIR: tmp, IMAGE_PROXY_MAX: 1024, STREAM_VIA_CACHE: !!o.phone, THUMBNAILS_DIR: tmp, YTDLP_DEBUG: false,
    YT_PLAYER_CLIENTS: 'youtube:player_client=web_embedded,android', YT_RETRY_CLIENTS: 'youtube:player_client=tv',
    cleanTrackId,
    directYoutubeSearch: async (q) => { calls.search.push(q); return o.searchHits || []; },
    downloadFailures: new Map(), downloadingPromises: new Map(), downloadingSet: new Set(), downloadProcs: new Map(),
    enforceCacheLimit: () => {},
    executeYtDlp: async (args, timeoutMs, opts) => {
      calls.ytdlp.push({ args, opts });
      if (o.ytdlpError) throw new Error(o.ytdlpError);
      return o.ytdlpOut || 'https://rr1.googlevideo.com/videoplayback?id=1\n{"User-Agent": "yt-dlp-agent"}\n';
    },
    fastYouTubeStream: async (url, id) => { calls.fast.push([url, id]); return o.fastUrl || null; },
    fetchPublic: async () => null,
    findCachedFile: async (id) => (o.cached && o.cached.includes(id) ? path.join(tmp, `${id}.opus`) : null),
    findCachedSong: async () => null,
    findLocalSong: (title) => (o.onDevice && o.onDevice === title ? { id: 'local_1' } : null),
    isSafeMediaUrl: (u) => /^https?:\/\//.test(String(u)),
    isStreamBlock: (e) => /confirm you.?re not a bot|HTTP Error 429/i.test(String(e && e.message)),
    logger: { log: () => {}, error: () => {} },
    lowerPriority: () => {},
    prefetchingSet: new Set(),
    readCapped: async () => null,
    rememberStreamHeaders: (url, headers) => calls.headers.push([url, headers]),
    resolveBinary: () => null,
    saveTrackMetadata: () => {},
    serverOrigin: () => 'http://127.0.0.1:38472',
    spawnYtDlp: () => { throw new Error('no downloads in these tests'); },
    streamHealth,
    streamUrlCache,
    trimCache: () => {},
    withToken: (u) => `${u}${u.includes('?') ? '&' : '?'}t=TOKEN`,
    withYtDlpCookies: (a) => a,
    ytDlpCommand: (args) => ({ bin: 'yt-dlp', args }),
    youtubeExtractTarget: (url, id, platform) => {
      if (/\/results\?/.test(url || '')) return { url: '', youtube: false, unresolved: true };
      return platform === 'youtube' ? { url: `https://www.youtube.com/watch?v=${cleanTrackId(id)}`, youtube: true } : { url, youtube: false };
    },
    youtubeSearchPageQuery: (url) => { try { return new URL(url).searchParams.get('search_query') || ''; } catch (e) { return ''; } },
    ytdlpQueue: createTaskQueue(),
  });
  return { cache, calls, streamHealth, streamUrlCache };
}

test('the next song is looked up the fast way first, and its stream is kept for when it plays', async () => {
  const { cache, calls, streamUrlCache } = make({ fastUrl: 'https://rr2.googlevideo.com/videoplayback?id=fast' });
  await cache.prefetchTrack(WATCH, VIDEO, 'youtube');
  assert.deepEqual(calls.fast, [[WATCH, VIDEO]]);
  assert.equal(calls.ytdlp.length, 0, 'no yt-dlp run when the fast way found it');
  const kept = streamUrlCache.get(VIDEO.toLowerCase());
  assert.equal(kept.data.streamUrl, 'https://rr2.googlevideo.com/videoplayback?id=fast');
  assert.equal(kept.data.proxyUrl, `http://127.0.0.1:38472/api/audio-proxy?url=${encodeURIComponent('https://rr2.googlevideo.com/videoplayback?id=fast')}&t=TOKEN`);
  assert.deepEqual(streamUrlCache.get(VIDEO).data, kept.data, 'kept under the id as it is too');
});

test('when the fast way has nothing, yt-dlp looks it up the way playing would, and its headers are kept', async () => {
  const { cache, calls, streamUrlCache } = make();
  await cache.prefetchTrack(WATCH, VIDEO, 'youtube', null, 'normal');
  assert.equal(calls.fast.length, 1);
  assert.equal(calls.ytdlp.length, 1);
  const { args, opts } = calls.ytdlp[0];
  // the same key as /api/stream-info's lookup, so a song started meanwhile waits for this run
  assert.deepEqual(opts, { key: `g:${WATCH}`, priority: 'normal', reason: 'prefetch' });
  assert.deepEqual(args.slice(-4), ['--extractor-args', 'youtube:player_client=web_embedded,android', '--', WATCH]);
  assert.deepEqual(calls.headers, [['https://rr1.googlevideo.com/videoplayback?id=1', { 'User-Agent': 'yt-dlp-agent' }]]);
  assert.equal(streamUrlCache.get(VIDEO.toLowerCase()).data.streamUrl, 'https://rr1.googlevideo.com/videoplayback?id=1');
});

test("YouTube asking yt-dlp to confirm it's not a bot pauses yt-dlp, and the next song isn't looked up with it meanwhile", async () => {
  const { cache, calls, streamHealth } = make({ ytdlpError: "ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot" });
  await cache.prefetchTrack(WATCH, VIDEO, 'youtube');
  assert.equal(streamHealth.blocked('youtube-ytdlp'), true);
  await cache.prefetchTrack('https://www.youtube.com/watch?v=aaaaaaaaaaa', 'aaaaaaaaaaa', 'youtube');
  assert.equal(calls.ytdlp.length, 1, 'the second song was not handed to yt-dlp');
  assert.equal(calls.fast.length, 2, 'it still tried the fast way');
});

test('another failure does not pause yt-dlp', async () => {
  const { cache, streamHealth } = make({ ytdlpError: 'ERROR: [youtube] x: Video unavailable' });
  await cache.prefetchTrack(WATCH, VIDEO, 'youtube');
  assert.equal(streamHealth.blocked('youtube-ytdlp'), false);
});

test('a song that is cached, on the device or looked up already is not looked up again', async () => {
  const cached = make({ cached: [VIDEO] });
  await cached.cache.prefetchTrack(WATCH, VIDEO, 'youtube');
  assert.equal(cached.calls.fast.length + cached.calls.ytdlp.length, 0);

  const local = make({ onDevice: 'Never Gonna Give You Up' });
  await local.cache.prefetchTrack(WATCH, VIDEO, 'youtube', { title: 'Never Gonna Give You Up', artist: 'Rick Astley' });
  assert.equal(local.calls.fast.length + local.calls.ytdlp.length, 0);

  const twice = make({ fastUrl: 'https://rr2.googlevideo.com/x' });
  await twice.cache.prefetchTrack(WATCH, VIDEO, 'youtube');
  await twice.cache.prefetchTrack(WATCH, VIDEO, 'youtube');
  assert.equal(twice.calls.fast.length, 1);
});

test('a song without a video yet is prepared as the video the app will find when it plays', async () => {
  const hit = { id: VIDEO, url: WATCH, title: 'Song' };
  const { cache, calls, streamUrlCache } = make({ fastUrl: 'https://rr2.googlevideo.com/x', searchHits: [hit] });
  await cache.prefetchTrack('https://www.youtube.com/results?search_query=Rick+Astley+Song', 'dz_123', 'youtube', { title: 'Song', artist: 'Rick Astley' });
  assert.deepEqual(calls.search, ['Rick Astley Song']);
  assert.ok(streamUrlCache.has(VIDEO));
});

test('phones only cache songs the app is about to play, not guesses like the top search result', async () => {
  const { cache, calls } = make({ phone: true });
  await cache.prefetchTrack(WATCH, VIDEO, 'youtube');
  assert.equal(calls.fast.length + calls.ytdlp.length, 0);
});

function fakeRes() {
  const res = { status: 0, body: '', headers: {} };
  res.writeHead = (status, headers) => { res.status = status; Object.assign(res.headers, headers || {}); };
  res.end = (body) => { res.body = body || ''; res.ended = true; };
  return res;
}
const route = (cache, p) => cache.routes.find((r) => r.path === p).handle;

test('/api/check-cache says whether a song is cached, and where it plays from', async () => {
  const { cache } = make({ cached: [VIDEO] });
  const res = fakeRes();
  await route(cache, '/api/check-cache')({}, res, { query: { id: VIDEO } });
  assert.deepEqual(JSON.parse(res.body), { cached: true, streamUrl: `http://127.0.0.1:38472/api/local-track?id=${VIDEO}&t=TOKEN` });
  const miss = fakeRes();
  await route(cache, '/api/check-cache')({}, miss, { query: { id: 'aaaaaaaaaaa' } });
  assert.deepEqual(JSON.parse(miss.body), { cached: false, streamUrl: null });
});

test('/api/prefetch answers at once and looks the song up behind it', async () => {
  const { cache, calls } = make({ fastUrl: 'https://rr2.googlevideo.com/x' });
  const res = fakeRes();
  await route(cache, '/api/prefetch')({}, res, { query: { url: WATCH, id: VIDEO, platform: 'youtube', next: '1' } });
  assert.deepEqual(JSON.parse(res.body), { success: true });
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.fast.length, 1);
});
