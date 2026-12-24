// @ts-check
'use strict';
// Search (/api/search): YouTube's own results page first, YouTube Music's song search (its innertube api, with
// yt-dlp when that fails three times in a row), SoundCloud's api (yt-dlp's scsearch when that fails), and yt-dlp's
// search for the rest. The YouTube Music and SoundCloud lookups are also what recommendations (routes/
// recommendations.js), artist pages (routes/artists.js) and playlist imports find songs with.
const fs = require('fs');
const path = require('path');
const https = require('https');
const { StringDecoder } = require('string_decoder');
const ytmArtist = require('../ytm-artist');
const libraryPages = require('../library-pages');
const { searchSoundcloudApi, soundcloudPlayable } = require('../soundcloud-search');
const { parseDurationSeconds, isSpamOrUnofficial } = require('../track-checks');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */
/** @typedef {import('../server').YtDlpEntry} YtDlpEntry */
/** @typedef {import('../server').PageJson} PageJson */
/** @typedef {import('../server').HttpOutcome} HttpOutcome */

/** @param {import('../server').SearchDeps} deps */
module.exports = function createSearch(deps) {
  const { DATA_DIR, errMessage, executeYtDlp, fetchWithTimeout, findCachedFile, logger, prefetchTrack, trimCache, writeJsonFile } = deps;

  const searchCache = new Map();
  // who a YouTube video is by, as the searches found it (yt-dlp's flat search often leaves it out)
  const ytArtistCache = new Map();

  // Search results go stale (isCached flags, new uploads) and every query adds a key, so they expire after
  // five minutes and the cache keeps at most 500 of them.
  function cacheSearchResult(/** @type {string} */ key, /** @type {unknown} */ value, ttlMs = 300000) {
    searchCache.set(key, value);
    const timer = setTimeout(() => { if (searchCache.get(key) === value) searchCache.delete(key); }, ttlMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    trimCache(searchCache, 500);
  }

  // The SoundCloud web client's public client_id, read from soundcloud.com's script bundles (it rotates now and then).
  // Finding it means downloading a script of about 3 MB, so it is kept between starts. If it rotated sooner, the calls
  // that get refused (401/403) reset it and read it again.
  const SC_CLIENT_ID_PATH = path.join(DATA_DIR, 'soundcloud-client.json');
  const SC_CLIENT_ID_MAX_AGE = 7 * 24 * 3600 * 1000;
  /** @type {{ id: string, at: number } | null} */
  let scClientIdCache = null;
  function scClientIdKept() {
    if (scClientIdCache) return scClientIdCache;
    let cache = { id: '', at: 0 };
    try {
      const kept = JSON.parse(fs.readFileSync(SC_CLIENT_ID_PATH, 'utf8'));
      if (kept && typeof kept.id === 'string' && Number.isFinite(kept.at)) cache = kept;
    } catch (_) {}
    scClientIdCache = cache;
    return cache;
  }
  // SoundCloud turned the kept client_id away: the next soundcloudClientId() finds it again
  function forgetSoundcloudClientId() {
    scClientIdCache = { id: '', at: 0 };
  }
  /** @param {string} [html] */
  async function soundcloudClientId(html) {
    const kept = scClientIdKept();
    if (kept.id && Date.now() - kept.at < SC_CLIENT_ID_MAX_AGE) return kept.id;
    const page = /** @type {string} */ (html || await fetchWithTimeout('https://soundcloud.com/', { headers: { 'User-Agent': 'Mozilla/5.0' } }, 8000).then((r) => r.text()));
    const scripts = [...page.matchAll(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map((x) => x[1]).reverse();
    for (const s of scripts) {
      try {
        const m = (await fetchWithTimeout(s, {}, 8000).then((r) => r.text())).match(/client_id\s*[:=]\s*["']([a-zA-Z0-9]{20,})["']/);
        if (m) {
          scClientIdCache = { id: m[1], at: Date.now() };
          try { writeJsonFile(SC_CLIENT_ID_PATH, scClientIdCache); } catch (_) {}
          return m[1];
        }
      } catch (_) {}
    }
    throw new Error('SoundCloud client id not found');
  }

  // Of these SoundCloud track ids, the ones that can be played; null when SoundCloud couldn't be asked
  // (then nothing is left out: a song that fails still falls back to YouTube when played).
  async function soundcloudPlayableIds(/** @type {string[]} */ ids) {
    if (!ids.length) return new Set();
    try {
      const cid = await soundcloudClientId();
      const items = await fetchWithTimeout(`https://api-v2.soundcloud.com/tracks?ids=${ids.slice(0, 50).join(',')}&client_id=${cid}`, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 8000).then((r) => (r.ok ? r.json() : null));
      if (!Array.isArray(items)) return null;
      return new Set(items.filter(soundcloudPlayable).map((t) => String(t.id)));
    } catch (_) {
      return null;
    }
  }

  // SoundCloud search without a yt-dlp process (#17): SoundCloud's api first, yt-dlp's scsearch only when that
  // fails. Resolves to the flat-search JSON yt-dlp would print ({ entries }).
  /** @returns {Promise<YtDlpEntry>} */
  async function soundcloudFlatSearch(/** @type {string} */ query, /** @type {number} */ limit, /** @type {string} */ priority, /** @type {string} */ reason) {
    try {
      const entries = await searchSoundcloudApi(query, limit, {
        fetch: (u) => fetchWithTimeout(u, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 8000),
        clientId: () => soundcloudClientId(),
        resetClientId: () => { scClientIdCache = { id: '', at: 0 }; },
      });
      return { entries };
    } catch (e) {
      try { logger.log('warn', `SoundCloud api search failed, using yt-dlp: ${errMessage(e).slice(0, 200)}`); } catch (_) {}
    }
    const raw = await executeYtDlp([`scsearch${limit}:${query}`, '--dump-single-json', '--flat-playlist', '--skip-download', '--no-warnings'], 18000, { priority, reason });
    return JSON.parse(raw);
  }

  /** @returns {Promise<UrielTrack[]>} */
  async function searchSoundcloud(/** @type {string} */ query, limit = 14, priority = 'normal') {
    const cacheKey = `sc:${limit}:${String(query || '').trim().toLowerCase()}`;
    if (searchCache.has(cacheKey)) {
      return searchCache.get(cacheKey);
    }

    /** @type {Promise<UrielTrack[]> | undefined} */

    let searchPromise;

    searchPromise = (async () => {
      try {
        const data = await soundcloudFlatSearch(query, limit, priority, 'soundcloud-search');
        let entries = (data.entries || []).map((item) => {
          let thumbnail = '';
          if (item.thumbnails && item.thumbnails.length > 0) {
            thumbnail = item.thumbnails[item.thumbnails.length - 1].url || '';
          } else if (item.thumbnail) {
            thumbnail = item.thumbnail;
          }

          const cleanTitle = (item.title || 'untitled');
          const cleanArtist = (item.uploader || item.channel || item.artist || 'unknown artist');
          const trackUrl = item.webpage_url || item.url || '';

          return {
            id: String(item.id || Math.random().toString(36).substring(2)),
            title: cleanTitle,
            artist: cleanArtist,
            duration: item.duration || 0,
            thumbnail: thumbnail,
            url: trackUrl,
            platform: 'soundcloud',
            playable: item.playable === true
          };
        // SoundCloud Go+ previews (always exactly 30 s) only ever play the first 30 seconds
        }).filter((t) => !(t.duration >= 29.5 && t.duration <= 30.5));
        // yt-dlp's search doesn't say which songs are DRM-only and can never play; ask SoundCloud
        // (the phone build's search already checked, and marks its results playable)
        const unknown = entries.filter((t) => !t.playable && /^\d+$/.test(t.id)).map((t) => t.id);
        const ok = unknown.length ? await soundcloudPlayableIds(unknown) : null;
        const found = entries.filter((t) => !ok || !unknown.includes(t.id) || ok.has(t.id)).map(({ playable, ...t }) => t);

        if (found.length > 0) {
          cacheSearchResult(cacheKey, found);
        } else if (searchCache.get(cacheKey) === searchPromise) {
          searchCache.delete(cacheKey);
        }
        return found;
      } catch (err) {
        if (searchCache.get(cacheKey) === searchPromise) {
          searchCache.delete(cacheKey);
        }
        return [];
      }
    })();
    searchCache.set(cacheKey, searchPromise);
    return searchPromise;
  }

  /** @returns {Promise<UrielTrack[]>} */
  function directYoutubeSearch(/** @type {string} */ query, filterSpam = false) {
    return new Promise((resolve) => {
      const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
      const req = https.get(searchUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                            'Accept-Language': 'en-US,en;q=0.9'
        },
        timeout: 7000
      }, (res) => {
        let html = '';
        const dec = new StringDecoder('utf8');
        res.on('error', () => resolve([]));
        res.on('data', chunk => { html += dec.write(chunk); });
        res.on('end', async () => {
          try {
            const match = html.match(/var ytInitialData = ({.*?});<\/script>/);
            if (!match) return resolve([]);

            const json = JSON.parse(match[1]);
            const contents = json.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
            /** @type {UrielTrack[]} */
            const tracks = [];

            for (const section of contents) {
              const items = section.itemSectionRenderer?.contents || [];
              for (const item of items) {
                const v = item.videoRenderer;
                if (v && v.videoId) {
                  const vidId = v.videoId;
                  const title = (v.title?.runs?.[0]?.text || 'untitled');
                  const artist = (v.ownerText?.runs?.[0]?.text || 'unknown artist');
                  const artistId = ytmArtist.channelId(v.ownerText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId);
                  const durStr = v.lengthText?.simpleText || '0:00';
                  const durSec = parseDurationSeconds(durStr);
                  const thumbs = v.thumbnail?.thumbnails || [];
                  const thumbnail = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : '';

                  if (filterSpam && isSpamOrUnofficial(title, durSec, artist)) {
                    continue;
                  }

                  const isCached = await findCachedFile(vidId);
                  const isExplicit = libraryPages.isExplicitText(title) || (v.badges || []).some((/** @type {{ metadataBadgeRenderer?: { label?: string } }} */ b) => /explicit/i.test((b.metadataBadgeRenderer && b.metadataBadgeRenderer.label) || ''));

                  tracks.push({
                    id: vidId,
                    title: title,
                    artist: artist,
                    artistId,
                    duration: durSec,
                    thumbnail: thumbnail,
                    url: `https://www.youtube.com/watch?v=${vidId}`,
                    platform: 'youtube',
                    isCached: !!isCached,
                    ...(isExplicit ? { isExplicit: true } : {})
                  });
                }
              }
            }
            resolve(tracks);
          } catch (e) {
            resolve([]);
          }
        });
      });

      req.on('error', () => resolve([]));
      req.on('timeout', () => { req.destroy(); resolve([]); });
    });
  }

  const YTM_SONGS_PARAMS = 'EgWKAQIIAWoMEA4QChADEAQQCRAF';
  // The "Videos" filter. Where YouTube Music has no song catalogue (it is licensed per country) the Songs
  // filter answers "No results" for every query; the official music videos are the next best thing.
  const YTM_VIDEOS_PARAMS = 'EgWKAQIQAWoMEAUQEBAEEBUQChAR';
  const YTM_ARTISTS_PARAMS = 'EgWKAQIgAWoMEA4QChADEAQQCRAF';
  const YTM_CLIENT_VERSION = '1.20250101.01.00';
  let ytmFailUntil = 0;
  let ytmFailCount = 0;

  function ytmSearchRequest(/** @type {string} */ query, params = YTM_SONGS_PARAMS) {
    return ytmRequest('search', { query, params });
  }

  // one YouTube Music innertube call: 'search', 'browse' (artist pages, playlists) or 'next' (who a video is by)
  /** @returns {Promise<PageJson>} */
  function ytmRequest(/** @type {string} */ endpoint, /** @type {object} */ payload, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify({
        context: { client: { clientName: 'WEB_REMIX', clientVersion: YTM_CLIENT_VERSION, hl: 'en', gl: 'US' } },
        ...payload
      });
      const req = https.request({
        hostname: 'music.youtube.com',
        path: `/youtubei/v1/${endpoint}?prettyPrint=false`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'Origin': 'https://music.youtube.com',
          'Referer': 'https://music.youtube.com/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
        }
      }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('error', reject);
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            try { logger.log('warn', `ytmusic ${endpoint} status ${res.statusCode}`); } catch (_) {}
            return reject(new Error(`ytmusic status ${res.statusCode}`));
          }
          try { resolve(JSON.parse(data)); } catch (e) {
            try { logger.log('warn', `ytmusic ${endpoint} parse error: ${errMessage(e)}`); } catch (_) {}
            reject(e);
          }
        });
      });
      req.setTimeout(timeoutMs, () => {
        try { logger.log('warn', `ytmusic ${endpoint} timeout`); } catch (_) {}
        req.destroy(new Error('ytmusic timeout'));
      });
      req.on('error', (err) => {
        try { logger.log('warn', `ytmusic ${endpoint} error: ${err.message}`); } catch (_) {}
        reject(err);
      });
      req.write(body);
      req.end();
    });
  }

  function parseYtmDuration(/** @type {string | undefined} */ text) {
    if (!text || !/^\d+(:\d{1,2}){1,2}$/.test(text.trim())) return 0;
    return text.trim().split(':').map(Number).reduce((acc, n) => acc * 60 + n, 0);
  }

  function parseYtmSongs(/** @type {PageJson} */ json) {
    const out = [];
    const tabs = (json && json.contents && json.contents.tabbedSearchResultsRenderer && json.contents.tabbedSearchResultsRenderer.tabs) || [];
    const sections = (tabs[0] && tabs[0].tabRenderer && tabs[0].tabRenderer.content && tabs[0].tabRenderer.content.sectionListRenderer && tabs[0].tabRenderer.content.sectionListRenderer.contents) || [];
    for (const section of sections) {
      const items = (section && section.musicShelfRenderer && section.musicShelfRenderer.contents) || [];
      for (const wrap of items) {
        const r = wrap && wrap.musicResponsiveListItemRenderer;
        if (!r) continue;
        const cols = r.flexColumns || [];
        const runsOf = (/** @type {number} */ i) => (cols[i] && cols[i].musicResponsiveListItemFlexColumnRenderer && cols[i].musicResponsiveListItemFlexColumnRenderer.text && cols[i].musicResponsiveListItemFlexColumnRenderer.text.runs) || [];
        const overlay = r.overlay && r.overlay.musicItemThumbnailOverlayRenderer && r.overlay.musicItemThumbnailOverlayRenderer.content && r.overlay.musicItemThumbnailOverlayRenderer.content.musicPlayButtonRenderer;
        const videoId = (r.playlistItemData && r.playlistItemData.videoId) || (overlay && overlay.playNavigationEndpoint && overlay.playNavigationEndpoint.watchEndpoint && overlay.playNavigationEndpoint.watchEndpoint.videoId);
        if (!videoId || !/^[\w-]{11}$/.test(videoId)) continue;

        const title = runsOf(0).map((/** @type {{ text: string }} */ x) => x.text).join('').trim();
        const segments = [];
        let cur = [];
        for (const run of runsOf(1)) {
          if (run.text === ' • ') { segments.push(cur.join('').trim()); cur = []; } else cur.push(run.text);
        }
        segments.push(cur.join('').trim());
        const clean = segments.filter((s) => s && !/^(song|video)$/i.test(s));
        let duration = 0;
        if (clean.length && parseYtmDuration(clean[clean.length - 1])) duration = parseYtmDuration(clean.pop());
        const artist = (clean[0] || '').replace(/\s*-\s*Topic$/i, '').trim();
        // the artist's channel: other artists can have the same name
        const artistRun = ytmArtist.artistRuns(runsOf(1))[0];
        const album = clean[1] || '';

        const thumbs = (r.thumbnail && r.thumbnail.musicThumbnailRenderer && r.thumbnail.musicThumbnailRenderer.thumbnail && r.thumbnail.musicThumbnailRenderer.thumbnail.thumbnails) || [];
        let thumbnail = thumbs.length ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
        thumbnail = thumbnail.replace(/=w\d+-h\d+[^&]*$/, '=w544-h544');

        if (!title || (duration && duration < 30)) continue;
        const isExplicit = ytmArtist.explicitBadge(r) || libraryPages.isExplicitText(title);
        out.push({ id: videoId, title, artist: artist || 'Unknown Artist', artistId: artistRun && artistRun.id, album, duration, thumbnail, ...(isExplicit ? { isExplicit: true } : {}) });
      }
    }
    return out;
  }

  // Songs first; music videos when the songs search comes back empty
  async function searchYtmSongs(/** @type {string} */ query) {
    const songs = parseYtmSongs(await ytmSearchRequest(query));
    if (songs.length) return songs;
    const videos = parseYtmSongs(await ytmSearchRequest(query, YTM_VIDEOS_PARAMS));
    // a video row reads "Artist • 1.2B views • 4:08": the middle part is not an album
    return videos.map((v) => (/\bviews?$/i.test(v.album) ? { ...v, album: '' } : v));
  }

  /** @returns {Promise<UrielTrack[]>} */
  async function searchYtmTracks(/** @type {string} */ query, limit = 16) {
    const cacheKey = `ytm_vibe:${limit}:${String(query || '').trim().toLowerCase()}`;
    if (searchCache.has(cacheKey)) {
      return searchCache.get(cacheKey);
    }
    try {
      const songs = (await searchYtmSongs(query)).slice(0, limit);
      const tracks = songs.map(s => {
        ytArtistCache.set(s.id, s.artist);
        trimCache(ytArtistCache, 2000);
        return {
          id: s.id,
          title: s.title,
          artist: s.artist,
          artistId: s.artistId,
          duration: s.duration || 180,
          thumbnail: s.thumbnail || `https://i.ytimg.com/vi/${s.id}/hqdefault.jpg`,
          url: `https://www.youtube.com/watch?v=${s.id}`,
          platform: 'youtube',
          ...(s.isExplicit ? { isExplicit: true } : {})
        };
      });
      if (tracks.length > 0) {
        cacheSearchResult(cacheKey, tracks);
      }
      return tracks;
    } catch (e) {
      try {
        const dy = await directYoutubeSearch(query, true);
        return (dy || []).slice(0, limit).map((t) => ({
          ...t,
          platform: 'youtube'
        }));
      } catch (_) {
        return [];
      }
    }
  }

  async function handleSearch(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string} */ query, platform = 'youtube', limit = 20) {
    const cacheKey = `${platform}:${query}:${limit}`;
    while (true) {
      const cached = searchCache.get(cacheKey);
      if (cached === undefined) break;
      if (cached?.promise instanceof Promise) {
        const outcome = await cached.promise;
        res.writeHead(outcome.status, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(outcome.body));
      }
      if (searchCache.has(cacheKey)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(cached));
      }
    }

    /** @type {(value: HttpOutcome) => void} */
    let resolveSearchOutcome = () => {};
    /** @type {Promise<HttpOutcome>} */
    const searchOutcome = new Promise(resolve => { resolveSearchOutcome = resolve; });
    const cacheEntry = { promise: searchOutcome };
    searchCache.set(cacheKey, cacheEntry);
    /** @type {HttpOutcome | null} */
    let responseOutcome = null;
    const sendResponse = (/** @type {number} */ status, /** @type {unknown} */ body) => {
      responseOutcome = { status, body };
      resolveSearchOutcome(responseOutcome);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(body));
    };
    try {
    if (platform === 'youtube') {
      try {
        const directTracks = await directYoutubeSearch(query);
        if (directTracks && directTracks.length > 0) {
          const result = { success: true, tracks: directTracks.slice(0, limit) };
          cacheSearchResult(cacheKey, result);

          setTimeout(() => {
            if (directTracks[0] && directTracks[0].url) {
              prefetchTrack(directTracks[0].url, directTracks[0].id, 'youtube').catch(() => {});
            }
          }, 100);

          return sendResponse(200, result);
        }
      } catch (e) {}
    }

    if (platform === 'ytmusic') {
      if (Date.now() >= ytmFailUntil) {
        try {
          const songs = (await searchYtmSongs(query)).slice(0, limit);
          if (songs.length > 0) {
            ytmFailCount = 0;
            const entries = await Promise.all(songs.map(async (s) => {
              ytArtistCache.set(s.id, s.artist);
              trimCache(ytArtistCache, 2000);
              const isCached = await findCachedFile(s.id);
              return { id: s.id, title: s.title, artist: s.artist, artistId: s.artistId, duration: s.duration, thumbnail: s.thumbnail, url: `https://www.youtube.com/watch?v=${s.id}`, platform: 'youtube', isCached: !!isCached, ...(s.isExplicit ? { isExplicit: true } : {}) };
            }));
            const result = { success: true, tracks: entries };
            cacheSearchResult(cacheKey, result);
            setTimeout(() => {
              if (entries[0] && entries[0].url) prefetchTrack(entries[0].url, entries[0].id, 'youtube').catch(() => {});
            }, 60);
            return sendResponse(200, result);
          } else {
            ytmFailCount++;
            if (ytmFailCount >= 3) {
              ytmFailUntil = Date.now() + 5 * 60 * 1000;
              try { logger.log('warn', 'ytmusic circuit breaker tripped (3 failures), backing off 5m'); } catch (_) {}
            }
          }
        } catch (e) {
          ytmFailCount++;
          if (ytmFailCount >= 3) {
            ytmFailUntil = Date.now() + 5 * 60 * 1000;
            try { logger.log('warn', 'ytmusic circuit breaker tripped (3 failures), backing off 5m'); } catch (_) {}
          }
        }
      }

      try {
        const args = ['--flat-playlist', '--playlist-end', String(limit), '-J', `https://music.youtube.com/search?q=${encodeURIComponent(query)}#songs`];
        const raw = await executeYtDlp(args, 25000, { priority: 'play', reason: 'search-ytmusic' });
        /** @type {YtDlpEntry} */
        const data = JSON.parse(raw);
        const rawEntries = (data.entries || []).filter((item) => item && /^[\w-]{11}$/.test(String(item.id || '')) && item.live_status !== 'is_live' && !(item.duration && (item.duration < 30 || item.duration > 1200)) && !/\b(advert(isement)?|sponsored|ad)\b|реклама/i.test(item.title || '')).slice(0, limit);

        function extractArtist(/** @type {YtDlpEntry} */ item) {
          let a = '';
          if (Array.isArray(item.artists) && item.artists.length > 0) a = item.artists.join(', ');
          else if (item.artist) a = item.artist;
          else if (item.creator) a = item.creator;
          else if (item.channel) a = item.channel;
          else if (item.uploader) a = item.uploader;
          return a ? a.replace(/\s*-\s*Topic$/i, '').trim() : '';
        }

        /** @type {YtDlpEntry[]} */
        const toFetch = [];
        for (let i = 0; i < Math.min(20, rawEntries.length); i++) {
          const item = rawEntries[i];
          const flatA = extractArtist(item);
          if (flatA) {
            item._artist = flatA;
          } else if (ytArtistCache.has(item.id)) {
            item._artist = ytArtistCache.get(item.id);
          } else {
            toFetch.push(item);
          }
        }

        if (toFetch.length > 0) {
          let fIdx = 0;
          const fetchWorker = async () => {
            while (fIdx < toFetch.length) {
              const item = toFetch[fIdx++];
              try {
                // only the metadata is needed: skipping the player JS keeps the JS runtime from starting
                const out = await executeYtDlp([
                  '--skip-download',
                  '--no-playlist',
                  '--ignore-no-formats-error',
                  '--extractor-args',
                  'youtube:player_skip=js',
                  '--print',
                  '%(artist,artists.0,channel,uploader)s',
                  `https://www.youtube.com/watch?v=${item.id}`
                // 'normal', not 'play': up to 20 of these per search must not hold up a song the listener clicks (#17)
                ], 10000, { priority: 'normal', key: `artist:${item.id}`, reason: 'search-artist' });
                const lines = (out || '').split('\n').map((s) => s.trim()).filter((s) => s && s !== 'NA');
                if (lines.length > 0) {
                  const val = lines[0].replace(/\s*-\s*Topic$/i, '').trim();
                  if (val) {
                    item._artist = val;
                    ytArtistCache.set(item.id, val);
                    trimCache(ytArtistCache, 2000);
                  }
                }
              } catch (e) {}
            }
          };
          const workers = Array.from({ length: Math.min(5, toFetch.length) }, () => fetchWorker());
          await Promise.all(workers);
        }

        const entries = await Promise.all(rawEntries.map(async (item) => {
          let thumbnail = `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`;
          if (item.thumbnails && item.thumbnails.length > 0) {
            thumbnail = item.thumbnails[item.thumbnails.length - 1].url || '';
          } else if (item.thumbnail) {
            thumbnail = item.thumbnail;
          }
          let titleVal = item.title || 'untitled';
          let artistVal = item._artist || ytArtistCache.get(item.id) || extractArtist(item) || '';
          if (!artistVal && titleVal.includes(' - ')) {
            const parts = titleVal.split(' - ');
            artistVal = parts[0].trim();
            titleVal = parts.slice(1).join(' - ').trim() || titleVal;
          }
          if (!artistVal) artistVal = 'Unknown Artist';
          const isCached = await findCachedFile(String(item.id));
          return {
            id: String(item.id),
            title: titleVal,
            artist: artistVal,
            artistId: ytmArtist.channelId(item.channel_id),
            duration: item.duration || 0,
            thumbnail: thumbnail,
            url: `https://www.youtube.com/watch?v=${item.id}`,
            platform: 'youtube',
            isCached: !!isCached
          };
        }));
        const result = { success: true, tracks: entries };
        cacheSearchResult(cacheKey, result);
        setTimeout(() => {
          if (entries[0] && entries[0].url) prefetchTrack(entries[0].url, entries[0].id, 'youtube').catch(() => {});
        }, 60);
        return sendResponse(200, result);
      } catch (err) {
        return sendResponse(200, { success: false, tracks: [], error: 'YouTube Music is unavailable' });
      }
    }

    const prefix = platform === 'soundcloud' ? `scsearch${limit}:` : `ytsearch${limit}:`;
    const args = [
      `${prefix}${query}`,
      '--dump-single-json',
      '--flat-playlist',
      '--skip-download',
      '--no-warnings',
    ];

    if (platform === 'youtube') {
      args.push('--extractor-args', 'youtube:player_client=android');
    }

    try {
      /** @type {YtDlpEntry} */
      const data = platform === 'soundcloud'
        ? await soundcloudFlatSearch(query, limit, 'play', 'search')
        : JSON.parse(await executeYtDlp(args, 25000, { priority: 'play', reason: 'search' }));
      let found = data.entries || [];
      if (platform === 'soundcloud') {
        // songs SoundCloud only streams encrypted (DRM) can never play here: leave them out (#13).
        // The phone build's search checked already and marks its results playable.
        const unknown = found.filter((item) => item && item.playable !== true && /^\d+$/.test(String(item.id))).map((item) => String(item.id));
        const ok = unknown.length ? await soundcloudPlayableIds(unknown) : null;
        if (ok) found = found.filter((item) => !item || !unknown.includes(String(item.id)) || ok.has(String(item.id)));
      }
      const entries = await Promise.all(found.map(async (item) => {
        let thumbnail = '';
        if (item.thumbnails && item.thumbnails.length > 0) {
          thumbnail = item.thumbnails[item.thumbnails.length - 1].url || '';
        } else if (item.thumbnail) {
          thumbnail = item.thumbnail;
        }

        const cleanTitle = (item.title || 'untitled');
        const cleanArtist = (item.uploader || item.channel || item.artist || 'unknown artist');

        let trackUrl = item.webpage_url || item.url;
        if (platform === 'youtube' && !trackUrl) {
          trackUrl = `https://www.youtube.com/watch?v=${item.id}`;
        }

        const isCached = await findCachedFile(item.id || '');

        return {
          id: String(item.id || Math.random().toString(36).substring(2)),
                                                                 title: cleanTitle,
                                                                 artist: cleanArtist,
                                                                 artistId: platform === 'youtube' ? ytmArtist.channelId(item.channel_id) : undefined,
                                                                 duration: item.duration || 0,
                                                                 thumbnail: thumbnail,
                                                                 url: trackUrl,
                                                                 platform: platform,
                                                                 isCached: !!isCached
        };
      }));

      const result = { success: true, tracks: entries };
      cacheSearchResult(cacheKey, result);

      setTimeout(() => {
        if (entries[0] && entries[0].url) prefetchTrack(entries[0].url, entries[0].id, platform).catch(() => {});
      }, 60);

      return sendResponse(200, result);
    } catch (err) {
      return sendResponse(500, { success: false, error: errMessage(err) });
    }
    } finally {
      if (!responseOutcome) {
        const outcome = { status: 500, body: { success: false, error: 'Search failed' } };
        responseOutcome = outcome;
        resolveSearchOutcome(outcome);
      }
      if (searchCache.get(cacheKey) === cacheEntry) {
        searchCache.delete(cacheKey);
      }
    }
  }

  async function routeSearch(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const q = parsedUrl.query.q || '';
    const platform = parsedUrl.query.platform || 'youtube';
    const limit = Math.max(1, Math.min(50, parseInt(parsedUrl.query.limit || '20', 10) || 20));
    return handleSearch(req, res, q, platform, limit);
  }

  return {
    directYoutubeSearch, searchSoundcloud, soundcloudClientId, forgetSoundcloudClientId, ytmRequest, searchYtmTracks,
    // false while YouTube Music's search is failing (it is skipped for 5 minutes after three failures in a row)
    ytmAvailable: () => Date.now() >= ytmFailUntil,
    YTM_ARTISTS_PARAMS,
    routes: [{ path: '/api/search', handle: routeSearch }],
  };
};
