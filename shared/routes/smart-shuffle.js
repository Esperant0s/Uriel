// @ts-check
'use strict';
// Smart shuffle (/api/smart-shuffle): the genres of the songs in the queue, from Last.fm's tags (the song's own,
// its artist's when the song has none, then the genre iTunes gives the artist), weighed into a mix, and songs
// from outside the queue found for each genre in proportion, ready to play. The plain-data parts are in
// smart-shuffle-core.js; app/smartShuffle.js puts the songs in the queue.
const core = require('../smart-shuffle-core');
const recommendCore = require('../recommend-core');
const { getTrackNormalizedKey } = require('../track-match');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */
/** @typedef {import('../smart-shuffle-core')} Core */
/** @typedef {{ genre: string, weight: number }} SongGenre */
/** @typedef {{ artist: string, title: string, id: string, key: string, g: SongGenre[] | null, genre: string }} QueueSong */
/** @typedef {{ artist?: string, title?: string, match?: number, source?: string, playable?: boolean, id?: string }} Candidate */

const SAMPLE = 60; // songs looked up per call: a big playlist's mix is read from a random 60 of its songs
const LOOKUPS_AT_ONCE = 4; // Last.fm asks for no more than a few calls a second
const RESOLVE_AT_ONCE = 5; // YouTube Music searches at once
const DAY = 24 * 3600 * 1000;

/** @param {import('../server').SmartShuffleDeps} deps */
module.exports = function createSmartShuffle(deps) {
  const { MAX_BODY_BYTES, errMessage, safeJsonParse, lastfmGet, lastfmSimilarTracks, resolveCandidate, httpsJson, trimCache } = deps;

  /** @type {Map<string, { expires: number, value?: any, promise?: Promise<any> }>} */
  const cache = new Map();
  // one lookup per key at a time, kept for `ttl` (5 minutes when it failed, so a dropped connection isn't remembered)
  /** @template T @param {string} key @param {number} ttl @param {() => Promise<{ value: T, ok: boolean }>} load @returns {Promise<T>} */
  function cached(key, ttl, load) {
    const hit = cache.get(key);
    if (hit && hit.promise) return hit.promise;
    if (hit && Date.now() < hit.expires) return Promise.resolve(hit.value);
    const promise = load().then(({ value, ok }) => {
      cache.set(key, { expires: Date.now() + (ok ? ttl : 5 * 60 * 1000), value });
      trimCache(cache, 4000);
      return value;
    }, () => { cache.delete(key); return /** @type {any} */ (null); });
    cache.set(key, { expires: 0, promise });
    return promise;
  }

  const cleanArtist = (/** @type {unknown} */ a) => String(a || '').replace(/\s*-\s*Topic$/i, '').trim();
  const known = (/** @type {string} */ artist) => !!artist && !/^unknown artist$/i.test(artist);

  /** @param {Record<string, string>} params @param {string} artist @returns {Promise<{ value: SongGenre[], ok: boolean }>} */
  async function tagsOf(params, artist) {
    const data = await lastfmGet(params);
    const ok = !!data && !data.error;
    return { value: core.songGenres(core.parseTopTags(data), { artist }), ok };
  }
  // the genre iTunes files the artist under ("Alternative"): coarse, but there for nearly everyone
  /** @param {string} artist @returns {Promise<SongGenre[]>} */
  function itunesGenre(artist) {
    return cached(`itunes:${core.genreKey(artist)}`, 7 * DAY, async () => {
      const data = await httpsJson(`https://itunes.apple.com/search?term=${encodeURIComponent(artist)}&entity=musicArtist&limit=1`);
      const g = data && data.results && data.results[0] && data.results[0].primaryGenreName;
      return { value: g && core.isGenreTag(g) ? [{ genre: String(g).toLowerCase(), weight: 1 }] : [], ok: !!data };
    });
  }
  /** @param {QueueSong} s @returns {Promise<SongGenre[]>} */
  async function genresOf(s) {
    if (!known(s.artist)) return s.genre ? [{ genre: s.genre, weight: 1 }] : [];
    const own = s.title ? await cached(`track:${s.key}`, 7 * DAY, () => tagsOf({ method: 'track.gettoptags', artist: s.artist, track: s.title }, s.artist)) : null;
    if (own && own.length) return own;
    const art = await cached(`artist:${core.genreKey(s.artist)}`, 7 * DAY, () => tagsOf({ method: 'artist.gettoptags', artist: s.artist }, s.artist));
    if (art && art.length) return art;
    // a genre tag in the file itself, when the app sends one
    if (s.genre && core.isGenreTag(s.genre)) return [{ genre: s.genre.toLowerCase(), weight: 1 }];
    return (await itunesGenre(s.artist)) || [];
  }

  /** @template T @param {T[]} items @param {number} n @param {(t: T) => Promise<void>} fn */
  async function eachAtOnce(items, n, fn) {
    let next = 0;
    const worker = async () => { while (next < items.length) { const t = items[next++]; try { await fn(t); } catch (_) {} } };
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  }
  /** @template T @param {T[]} a */
  const shuffled = (a) => {
    const out = a.slice();
    for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
    return out;
  };

  // Last.fm's most tagged songs for a genre (the first 100, a random half of them each time, so they vary)
  /** @param {string} genre @returns {Promise<Candidate[]>} */
  async function topOfGenre(genre) {
    const all = await cached(`tagtop:${core.genreKey(genre)}`, DAY / 4, async () => {
      const data = await lastfmGet({ method: 'tag.gettoptracks', tag: genre, limit: '100' });
      return { value: core.parseTagTopTracks(data), ok: !!data && !data.error };
    });
    return shuffled(all || []).slice(0, 50).map((t) => ({ ...t, source: 'lastfm-tag' }));
  }

  /** The suggestions for a stretch of the queue. @param {any} payload */
  async function suggest(payload) {
    const want = Math.max(1, Math.min(40, Math.floor(Number(payload && payload.want)) || 10));
    const strings = (/** @type {unknown} */ v, max = 20000) => (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string').slice(0, max);
    /** @type {QueueSong[]} */
    const songs = (Array.isArray(payload && payload.songs) ? payload.songs : []).slice(0, 2000)
      .filter((/** @type {any} */ s) => s && typeof s === 'object' && (s.title || s.artist))
      .map((/** @type {any} */ s) => {
        const artist = cleanArtist(s.artist);
        const title = String(s.title || '').trim();
        const g = Array.isArray(s.g) ? s.g.filter((/** @type {any} */ x) => x && typeof x.genre === 'string' && Number(x.weight) > 0).map((/** @type {any} */ x) => ({ genre: x.genre, weight: Number(x.weight) })) : null;
        return { artist, title, id: String(s.id || ''), key: getTrackNormalizedKey(artist, title), g, genre: typeof s.genre === 'string' ? s.genre.trim() : '' };
      });
    if (!songs.length) return { mix: [], tracks: [], genres: {} };

    // the genres of the songs the app doesn't know yet (a random few of them); sent back for it to keep
    const unknown = shuffled(songs.filter((s) => !s.g)).slice(0, SAMPLE);
    /** @type {Record<string, SongGenre[]>} */
    const genres = {};
    await eachAtOnce(unknown, LOOKUPS_AT_ONCE, async (s) => { s.g = await genresOf(s); if (s.key) genres[s.key] = s.g; });
    const read = songs.filter((s) => s.g);
    const mix = core.genreMix(read.map((s) => /** @type {SongGenre[]} */ (s.g)));
    if (!mix.length) return { mix, tracks: [], genres };

    const ex = (payload && payload.exclude) || {};
    const skipKeys = new Set([...strings(ex.keys), ...strings(payload && payload.retired), ...strings(payload && payload.recent), ...songs.map((s) => s.key)]);
    const skipIds = new Set([...strings(ex.ids), ...songs.map((s) => s.id)].map((x) => x.replace(/^(yt_|youtube_)/, '')).filter(Boolean));
    const libraryKeys = new Set(strings(payload && payload.library, 50000));
    const blocks = { artists: strings(payload && payload.blocks && payload.blocks.artists), songs: (Array.isArray(payload && payload.blocks && payload.blocks.songs) ? payload.blocks.songs : []).filter((/** @type {unknown} */ x) => x && typeof x === 'object') };
    const keyOf = (/** @type {Candidate} */ t) => getTrackNormalizedKey(t.artist, t.title);
    const taken = new Set();
    /** @type {Map<string, number>} */
    const artistCount = new Map();
    // now and then a song from the library that hasn't been played lately (about 1 in 8)
    const library = { allowed: Math.floor(want / 8 + Math.random()) };
    const plan = core.allocate(mix, want).filter((g) => g.count > 0);

    // each genre's candidates: songs like a few of the queue's own songs of that genre, and the genre's top songs
    const picks = await Promise.all(plan.map(async (g) => {
      const seeds = shuffled(read.filter((s) => s.g && s.g[0] && core.genreKey(s.g[0].genre) === g.key)).slice(0, 2);
      const [similar, top] = await Promise.all([
        Promise.all(seeds.map((s) => lastfmSimilarTracks({ artist: s.artist, title: s.title }).catch(() => []))).then((l) => shuffled(l.flat().slice(0, 60))),
        topOfGenre(g.genre).catch(() => []),
      ]);
      const sources = [similar, top].map((l) => recommendCore.dropUnwanted(l, { blocks, keyOf }));
      return core.pickCandidates(sources, {
        keyOf, taken, artistCount, library,
        skip: (_t, key) => skipKeys.has(key),
        inLibrary: (key) => libraryKeys.has(key),
      }).slice(0, g.count * 3 + 3);
    }));

    // found on YouTube Music, a genre's picks in order until it has its share
    /** @type {any[][]} */
    const found = plan.map(() => []);
    const jobs = plan.map((g, i) => ({ g, i, at: 0, running: 0 }));
    let running = 0;
    await new Promise((resolve) => {
      const pump = () => {
        for (const job of jobs) {
          while (running < RESOLVE_AT_ONCE && found[job.i].length + job.running < job.g.count && job.at < picks[job.i].length) {
            const c = picks[job.i][job.at++];
            running++;
            job.running++;
            resolveCandidate(c).then((t) => {
              if (!t || !t.id || skipIds.has(String(t.id).replace(/^(yt_|youtube_)/, ''))) return;
              const named = t.platform === 'youtube' ? recommendCore.cleanVideoTitle(t.title, t.artist) : null;
              const track = named && (named.title !== t.title || named.artist !== t.artist) ? { ...t, title: named.title, artist: named.artist } : t;
              if (skipKeys.has(keyOf(track))) return;
              skipIds.add(String(t.id));
              if (found[job.i].length < job.g.count) found[job.i].push({ ...track, smartGenre: job.g.genre, inLibrary: libraryKeys.has(keyOf(c)) || undefined });
            }, () => {}).finally(() => { running--; job.running--; pump(); });
          }
        }
        if (!running) resolve(null);
      };
      pump();
    });

    // genres take turns in proportion ("a b a c a b ..."), so the mix holds in every part of the queue
    const tracks = found
      .flatMap((list) => list.map((t, j) => ({ t, at: (j + 0.5) / list.length })))
      .sort((a, b) => a.at - b.at)
      .map((x) => x.t);
    return { mix: mix.map((g) => ({ genre: g.genre, share: Math.round(g.share * 1000) / 1000 })), tracks, genres };
  }

  async function routeSmartShuffle(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    let body = '';
    req.on('data', (/** @type {Buffer} */ chunk) => { if (res.writableEnded) return; body += chunk; if (body.length > MAX_BODY_BYTES) { body = ''; req.removeAllListeners('data'); req.removeAllListeners('end'); res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'payload too large' })); req.resume(); } });
    req.on('end', async () => {
      try {
        const data = await suggest(safeJsonParse(body, {}));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, ...data }));
      } catch (error) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: errMessage(error) }));
      }
    });
  }

  return {
    suggest,
    routes: [{ path: '/api/smart-shuffle', method: 'POST', handle: routeSmartShuffle }],
  };
};
