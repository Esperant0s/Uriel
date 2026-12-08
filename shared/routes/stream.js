// @ts-check
'use strict';
// Playing a song: finding its stream through the one resolver (stream-resolver.js) with the strategies this
// platform has, serving files already on the device, and the audio proxy for streams the page can't play directly.
const { createResolver, ResolveError } = require('../stream-resolver');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const streamSource = require('../stream-source');
const ytFast = require('../yt-fast');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */
/** @typedef {import('../server').DownloadMeta} DownloadMeta */

/** @param {import('../server').StreamDeps} deps */
module.exports = function createStream(deps) {
  const { AUDIO_PROXY_DEBUG, STREAM_VIA_CACHE, YTDLP_DEBUG, YT_PLAYER_CLIENTS, cleanTrackId, directYoutubeSearch, downloadProcs, downloadTrackToDisk, downloadedFileFor, downloadingSet, errMessage, executeYtDlp, fastYouTubeStream, findCachedFile, findCachedSong, findLocalSong, isSafeMediaUrl, isStreamBlock, libraryFilePath, libraryItem, logger, phoneLiveStream, publicAddressOf, rememberStreamHeaders, saveTrackMetadata, searchSoundcloud, sendFileWithRange, serverOrigin, streamHeaders, streamHealth, streamUrlCache, trimCache, withToken, youtubeExtractTarget } = deps;

  // shown to the listener as is: by now every other upload and SoundCloud were tried too
  const STREAM_FAILED = "Couldn't play this song. Try another version from search";
  const STREAM_BLOCKED = STREAM_VIA_CACHE
    ? "YouTube is asking to confirm you're not a bot, so this song can't play right now. Try again later"
    : "YouTube is asking to confirm you're not a bot. Settings → Integrations → YouTube → Play with my YouTube sign-in lets songs play again";
  // why the last download of a song failed (phones: the in-app extractor's message), so a block can be told apart
  const downloadFailures = new Map();

  // ---- finding a stream: one resolver, the strategies this platform has (stream-resolver.js) ----
  async function ytDlpLookup(/** @type {string} */ url, /** @type {string | null} */ clients, /** @type {number} */ timeoutMs, /** @type {string} */ reason) {
    const args = ['--no-config', ...streamSource.LOOKUP_PRINT_ARGS, '--no-warnings', '--no-playlist', '--prefer-free-formats', '-f', 'bestaudio/best'];
    if (clients) args.push('--extractor-args', clients);
    args.push('--', url);
    const found = streamSource.parseLookup(await executeYtDlp(args, timeoutMs, { key: `g:${url}`, priority: 'play', reason }));
    if (found.url) rememberStreamHeaders(found.url, found.headers);
    return found.url || null;
  }
  const fastTurnedAway = () => new Error("YouTube's fast lookup: confirm you're not a bot");

  // the song a stream is looked for; safe (computers): trackUrl may be given to yt-dlp as it is
  /** @typedef {{ id: string, cleanId: string, trackUrl: string, platform: string, title: string, artist: string, duration: number, meta?: DownloadMeta, safe?: boolean, youtube: boolean, fresh?: boolean }} StreamSong */
  /** @typedef {ReturnType<typeof import('../stream-resolver').createHealth>} StreamHealth */
  // one way of finding a stream (stream-resolver.js runs them in order)
  /** @typedef {{ name: string, source: string | null | ((s: StreamSong) => string | null), maxMs: number, canHandle: (s: StreamSong, health: StreamHealth) => boolean, attempt: (s: StreamSong, o: { health: StreamHealth, signal?: { aborted: boolean } }) => Promise<{ url?: string, local?: boolean } | null> }} StreamStrategy */

  // computers: a stream URL, played through the audio proxy
  /** @type {StreamStrategy[]} */
  const DESKTOP_STRATEGIES = [
    { name: 'fast', source: 'youtube-fast', maxMs: 10000, canHandle: (s) => !!s.safe && s.youtube,
      async attempt(s) {
        // the song pressed play on goes without the link check; a retry (fresh) checks it
        const url = await fastYouTubeStream(s.trackUrl, s.cleanId, !!s.fresh);
        if (url) return { url };
        if (ytFast.botBlocked()) throw fastTurnedAway();
        return null;
      } },
    { name: 'ytDlp', source: (s) => (s.youtube ? 'youtube-ytdlp' : null), maxMs: 25000, canHandle: (s) => !!s.safe,
      async attempt(s) {
        const url = await ytDlpLookup(s.trackUrl, s.youtube ? YT_PLAYER_CLIENTS : null, 25000, 'stream');
        return url ? { url } : null;
      } },
    // other YouTube uploads of the song: the fast lookup first, yt-dlp while YouTube lets it in
    // (no search for them at all while both YouTube routes are turned away: it cost a second for nothing)
    { name: 'otherUploads', source: null, maxMs: 20000,
      canHandle: (s, health) => s.platform !== 'local' && !!(s.title || s.artist) && !(health.blocked('youtube-fast') && health.blocked('youtube-ytdlp')),
      async attempt(s, { health, signal }) {
        for (const alt of await alternativeUploads(s.cleanId, s.title, s.artist, s.duration)) {
          if (signal && signal.aborted) return null;
          if (health.blocked('youtube-fast') && health.blocked('youtube-ytdlp')) return null;
          if (!health.blocked('youtube-fast')) {
            const url = await fastYouTubeStream(alt, null);
            if (url) return { url };
            if (ytFast.botBlocked()) health.block('youtube-fast');
          }
          if (health.blocked('youtube-ytdlp')) continue;
          try {
            const url = await ytDlpLookup(alt, 'youtube:player_client=default,android', 18000, 'stream-alternative');
            if (url) return { url };
          } catch (e) {
            if (isStreamBlock(e)) health.block('youtube-ytdlp');
            try { logger.error('Stream resolve alternative error: ' + alt, e); } catch (_) {}
          }
        }
        return null;
      } },
    { name: 'soundcloud', source: 'soundcloud', maxMs: 20000, canHandle: (s) => !!(s.title || s.artist),
      async attempt(s) {
        const sc = await soundcloudFallback(s.title, s.artist, s.duration);
        if (!sc) return null;
        const raw = await executeYtDlp(['--no-config', '-g', '--no-warnings', '--no-playlist', '--prefer-free-formats', '-f', 'bestaudio/best', '--', sc], 15000, { key: `g:${sc}`, priority: 'play', reason: 'stream-soundcloud' });
        const url = raw.trim().split('\n').map((l) => l.trim()).find((l) => l.startsWith('http'));
        return url ? { url } : null;
      } },
  ];

  // phones: the song is downloaded into the cache by the in-app extractor and played from there
  async function downloadInto(/** @type {StreamSong} */ s, /** @type {string} */ url, /** @type {string} */ platform) {
    downloadFailures.delete(s.cleanId);
    await downloadTrackToDisk(url, s.cleanId, platform, s.meta, 'play');
    if (await findCachedFile(s.cleanId)) return { local: true };
    const why = downloadFailures.get(s.cleanId);
    if (why && isStreamBlock(why)) throw new Error(why);
    return null;
  }
  /** @type {StreamStrategy[]} */
  const PHONE_STRATEGIES = [
    { name: 'download', source: (s) => (s.youtube ? 'youtube-fast' : null), maxMs: 60000, canHandle: (s) => !!s.cleanId && !!s.trackUrl,
      attempt: (s) => downloadInto(s, s.trackUrl, s.platform) },
    // any song that won't play (SoundCloud and YouTube Music included) tries other YouTube uploads of it
    { name: 'otherUploads', source: 'youtube-fast', maxMs: 90000, canHandle: (s) => !!s.cleanId && s.platform !== 'local' && !!(s.title || s.artist),
      async attempt(s, { signal }) {
        for (const alt of await alternativeUploads(s.cleanId, s.title, s.artist, s.duration)) {
          if (signal && signal.aborted) return null;
          try { logger.log('warn', `stream: ${s.cleanId} unavailable, trying another upload ${alt}`); } catch (_) {}
          const got = await downloadInto(s, alt, 'youtube');
          if (got) return got;
        }
        return null;
      } },
    { name: 'soundcloud', source: 'soundcloud', maxMs: 60000, canHandle: (s) => !!s.cleanId && !!(s.title || s.artist),
      async attempt(s) {
        const sc = await soundcloudFallback(s.title, s.artist, s.duration);
        return sc ? downloadInto(s, sc, 'soundcloud') : null;
      } },
  ];

  const streamResolver = createResolver({
    strategies: STREAM_VIA_CACHE ? PHONE_STRATEGIES : DESKTOP_STRATEGIES,
    health: streamHealth,
    isBlocked: isStreamBlock,
    log: (/** @type {StreamSong} */ song, tried) => {
      const ok = tried.some((t) => t.outcome === 'ok');
      if (ok && !YTDLP_DEBUG) return;
      const steps = tried.map((t) => `${t.name} ${t.outcome}${t.ms != null ? ` ${t.ms}ms` : ''}`).join(', ');
      try { logger.log(ok ? 'info' : 'error', `Stream ${ok ? 'resolved' : 'resolve failed'}: ${song.title || song.trackUrl} (${steps})`); } catch (_) {}
    },
  });

  // YouTube refuses some uploads outright ("This video is not available": blocked in the listener's country,
  // taken down, age-gated). The same song is usually up several more times, so before giving up (or falling back
  // to SoundCloud) the stream lookup tries up to two other uploads of about the same length.
  // SoundCloud, for a song YouTube won't give us. For big-label songs its top search result is often a
  // 30-second preview (SoundCloud Go+): that was played as the whole song and stopped at 0:29. Only a full
  // upload of about the same length counts, and remixes / sped-up versions only when the song is one.
  const VERSION_WORDS = /\b(remix|sped[ -]?up|slowed|nightcore|reverb|8d|bass[ -]?boost(ed)?|cover|flip|mashup|instrumental|karaoke|loop)\b/i;
  async function soundcloudFallback(/** @type {string | null | undefined} */ title, /** @type {string | null | undefined} */ artist, /** @type {unknown} */ duration) {
    const query = `${artist || ''} ${title || ''}`.trim();
    if (!query) return null;
    const want = Number(duration) || 0;
    const wantsVersion = VERSION_WORDS.test(title || '');
    const found = await searchSoundcloud(query, 8, 'play').catch(() => []);
    const pick = (found || []).find((t) => t && t.url
      && (t.duration || 0) > 31 // previews are exactly 30 s
      && (!want || Math.abs((t.duration || 0) - want) <= Math.max(12, want * 0.08))
      && (wantsVersion || !VERSION_WORDS.test(t.title || '')));
    return pick ? pick.url : null;
  }

  // a download with no link to go by is searched for on YouTube: its first result used to be saved whatever it was
  // (a live version, a 1-hour loop). An upload of about the song's length is taken instead when there is one.
  function pickByLength(/** @type {{ id?: string, title?: string, duration?: number }[]} */ found, /** @type {string} */ title, /** @type {number} */ duration) {
    const wantsVersion = VERSION_WORDS.test(title || '');
    const pick = found.find((t) => t && t.id && t.duration
      && Math.abs(t.duration - duration) <= Math.max(10, duration * 0.08)
      && (wantsVersion || !VERSION_WORDS.test(t.title || '')));
    return pick ? `https://www.youtube.com/watch?v=${pick.id}` : null;
  }

  async function alternativeUploads(/** @type {string} */ cleanId, /** @type {string | null | undefined} */ title, /** @type {string | null | undefined} */ artist, /** @type {unknown} */ duration) {
    const query = `${artist || ''} ${title || ''}`.trim();
    if (!query) return [];
    const want = Number(duration) || 0;
    const found = await directYoutubeSearch(query).catch(() => []);
    return (found || [])
      .filter((t) => t && t.id && t.id !== cleanId && (!want || !t.duration || Math.abs(t.duration - want) <= Math.max(15, want * 0.12)))
      .slice(0, 2)
      .map((t) => `https://www.youtube.com/watch?v=${t.id}`);
  }

  // The answer for a song already on this device, or null. Touches no network.
  async function localCopyAnswer(/** @type {string} */ cleanId, /** @type {string} */ trackUrl, /** @type {string} */ trackId, /** @type {string} */ platform, /** @type {string} */ title, /** @type {string} */ artist, /** @type {number} */ duration) {
    const [cachedFile, downloadedName] = await Promise.all([
      cleanId ? findCachedFile(cleanId) : Promise.resolve(null),
      (title || artist) ? downloadedFileFor(title, artist) : Promise.resolve(null)
    ]);
    if (cachedFile) {
      return { success: true, isLocal: true, streamUrl: withToken(`${serverOrigin()}/api/local-track?id=${encodeURIComponent(cleanId)}`) };
    }
    if (downloadedName) {
      return { success: true, isLocal: true, isDownload: true, streamUrl: withToken(`${serverOrigin()}/api/downloaded-track?name=${encodeURIComponent(downloadedName)}`) };
    }
    // the same song is on the device already (Music folder, phone library, imported): play that file
    const localSong = findLocalSong(title, artist, duration);
    if (localSong) {
      return { success: true, isLocal: true, localId: localSong.id, streamUrl: withToken(`${serverOrigin()}/api/library-file?id=${encodeURIComponent(localSong.id)}`) };
    }
    // only a song with no video in mind: one picked by its video plays that video, not another upload of the song
    if (!cleanId || youtubeExtractTarget(trackUrl, trackId, platform).unresolved) {
      const savedId = await findCachedSong(title, artist, duration);
      if (savedId) return { success: true, isLocal: true, streamUrl: withToken(`${serverOrigin()}/api/local-track?id=${encodeURIComponent(savedId)}`) };
    }
    return null;
  }

  // fresh: the app could not play the URL it got last time (or the lookup failed): skip the remembered URL.
  // localOnly: answer from this device or not at all, so the app can ask before it searches online.
  async function handleStreamInfo(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string} */ trackUrl, /** @type {string} */ trackId, platform = 'youtube', title = '', artist = '', duration = 0, thumbnail = '', fresh = false, localOnly = false) {
    let cleanId = cleanTrackId(trackId);
    if (!cleanId && trackUrl && trackUrl.includes('v=')) {
      cleanId = cleanTrackId(trackUrl.split('v=')[1].split('&')[0]);
    }
    const meta = { title, artist, duration, thumbnail };

    const localCopy = await localCopyAnswer(cleanId, trackUrl, trackId, platform, title, artist, duration);
    if (localCopy || localOnly) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(localCopy || { success: false, notLocal: true }));
    }

    const cacheKey = (cleanId || trackUrl || `${artist}_${title}`).toLowerCase();
    if (cacheKey && (streamUrlCache.has(cacheKey) || (cleanId && streamUrlCache.has(cleanId)))) {
      const cached = streamUrlCache.get(cacheKey) || (cleanId ? streamUrlCache.get(cleanId) : null);
      let joined = null;
      if (cached?.promise) {
        // someone else wants this song too: a skip by the first requester must not cancel the download
        cached.waiters = (cached.waiters || 0) + 1;
        joined = await cached.promise;
        if (joined.success) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify(joined));
        }
        // that lookup failed (or was cancelled): this request looks the song up itself instead of passing
        // the failure on, the way pressing Retry would
      }
      if (joined || fresh) {
        for (const k of [cacheKey, cleanId]) if (k && streamUrlCache.get(k) && !streamUrlCache.get(k).promise) streamUrlCache.delete(k);
      } else if (cached && (Date.now() - cached.timestamp < 1800000)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (cleanId) setTimeout(() => downloadTrackToDisk(trackUrl, cleanId, platform, { ...meta, streamUrl: cached.data && cached.data.streamUrl }), 10000);
        return res.end(JSON.stringify(cached.data));
      }
    }

    /** @typedef {{ success: boolean, error?: string, blocked?: boolean, isLocal?: boolean, streamUrl?: string, [field: string]: unknown }} StreamAnswer */
    /** @type {(value: StreamAnswer) => void} */
    let resolveLookup = () => {};
    /** @type {Promise<StreamAnswer>} */
    const lookupPromise = new Promise(resolve => { resolveLookup = resolve; });
    /** @type {{ promise: Promise<StreamAnswer>, waiters?: number }} */
    const inFlightEntry = { promise: lookupPromise };
    if (cacheKey) streamUrlCache.set(cacheKey, inFlightEntry);

    try {
    const ytTarget = youtubeExtractTarget(trackUrl, cleanId, platform);
    trackUrl = ytTarget.url;

    if (STREAM_VIA_CACHE) {
      // the app gave up on this song (the listener skipped on): stop downloading it, and don't start fallbacks
      let gone = false;
      req.on('close', () => {
        if (res.writableEnded || inFlightEntry.waiters) return;
        gone = true;
        const proc = downloadProcs.get(cleanId);
        if (proc) { try { proc.kill(); } catch (e) {} }
      });
      const skip = { aborted: false };
      req.on('close', () => { if (gone) skip.aborted = true; });
      // the player downloads it while it plays: the answer comes once the URL is known, not the whole song.
      // A download already under way (the next song, fetched ahead) is waited for as before.
      const live = phoneLiveStream && ytTarget.youtube && cleanId && !downloadingSet.has(cleanId)
        ? await phoneLiveStream(trackUrl, cleanId).catch(() => null) : null;
      if (gone) { resolveLookup({ success: false, error: 'cancelled' }); if (cacheKey && streamUrlCache.get(cacheKey) === inFlightEntry) streamUrlCache.delete(cacheKey); return; }
      if (live) {
        live.saved.then((size) => {
          if (size) saveTrackMetadata(cleanId, { id: cleanId, title: title || '', artist: artist || '', duration: Number(duration) || 0, thumbnail: thumbnail || '', platform: platform || 'youtube', fileSize: size });
        });
        const outcome = { success: true, streamUrl: live.url };
        resolveLookup(outcome);
        if (cacheKey && streamUrlCache.get(cacheKey) === inFlightEntry) streamUrlCache.delete(cacheKey);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(outcome));
      }
      let blocked = false;
      try {
        await streamResolver.resolve({ id: cleanId, cleanId, trackUrl, platform, title, artist, duration, meta, youtube: ytTarget.youtube }, { reason: 'play', deadlineMs: 180000, signal: skip });
      } catch (e) { blocked = e instanceof ResolveError && e.code === 'blocked'; }
      if (gone) { resolveLookup({ success: false, error: 'cancelled' }); if (cacheKey && streamUrlCache.get(cacheKey) === inFlightEntry) streamUrlCache.delete(cacheKey); return; }
      // settle the in-flight entry so concurrent lookups for this track don't wait forever,
      // and drop it so later prefetches don't mistake it for a cached stream URL
      const outcome = await findCachedFile(cleanId)
        ? { success: true, isLocal: true, streamUrl: withToken(`${serverOrigin()}/api/local-track?id=${encodeURIComponent(cleanId)}`) }
        : { success: false, error: blocked ? STREAM_BLOCKED : STREAM_FAILED, blocked };
      resolveLookup(outcome);
      if (cacheKey && streamUrlCache.get(cacheKey) === inFlightEntry) streamUrlCache.delete(cacheKey);
      res.writeHead(outcome.success ? 200 : 500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(outcome));
    }

    let streamUrl = null;
    let blocked = false;
    try {
      const found = await streamResolver.resolve({ id: cleanId || trackUrl, cleanId, trackUrl, platform, title, artist, duration, safe: isSafeMediaUrl(trackUrl), youtube: ytTarget.youtube, fresh }, { reason: 'play' });
      streamUrl = found.url;
    } catch (e) { blocked = e instanceof ResolveError && e.code === 'blocked'; }

    if (!streamUrl) {
      const failure = { success: false, error: blocked ? STREAM_BLOCKED : STREAM_FAILED, blocked };
      resolveLookup(failure);
      if (cacheKey && streamUrlCache.get(cacheKey) === inFlightEntry) {
        streamUrlCache.delete(cacheKey);
      }
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(failure));
    }

    const isHls = streamUrl.includes('.m3u8');
    const data = {
      success: true,
      isLocal: false,
      streamUrl: streamUrl,
      isHls: isHls,
      proxyUrl: withToken(`${serverOrigin()}/api/audio-proxy?url=${encodeURIComponent(streamUrl)}`)
    };

    resolveLookup(data);
    if (cacheKey) streamUrlCache.set(cacheKey, { timestamp: Date.now(), data });
    if (cleanId && cleanId !== cacheKey) streamUrlCache.set(cleanId, { timestamp: Date.now(), data });
    trimCache(streamUrlCache, 300);
    if (cleanId) setTimeout(() => downloadTrackToDisk(trackUrl, cleanId, platform, { ...meta, streamUrl }), 10000);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
    } catch (error) {
      const failure = { success: false, error: errMessage(error) };
      resolveLookup(failure);
      if (cacheKey && streamUrlCache.get(cacheKey) === inFlightEntry) {
        streamUrlCache.delete(cacheKey);
      }
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(failure));
    }
  }

  async function handleLocalTrack(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string} */ trackId) {
    const cleanId = cleanTrackId(trackId);
    const filePath = await findCachedFile(cleanId);

    if (!filePath) {
      res.writeHead(404);
      return res.end('File not found in local cache');
    }

    try {
      const stat = await fs.promises.stat(filePath);
      const fileSize = stat.size;

      const ext = path.extname(filePath).toLowerCase();
      /** @type {Record<string, string>} */
      const mimeTypes = {
        '.opus': 'audio/ogg; codecs=opus',
        '.webm': 'audio/webm',
        '.m4a': 'audio/mp4',
        '.mp3': 'audio/mpeg',
        '.aac': 'audio/aac'
      };
      const contentType = mimeTypes[ext] || 'audio/mpeg';
      sendFileWithRange(req, res, filePath, fileSize, contentType);
    } catch (e) {
      res.writeHead(500);
      res.end('Error reading local file');
    }
  }

  /** @type {Record<string, string>} */
  const LIBRARY_MIME_TYPES = {
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.flac': 'audio/flac',
    '.opus': 'audio/ogg; codecs=opus',
    '.ogg': 'audio/ogg',
    '.oga': 'audio/ogg',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
    '.webm': 'audio/webm',
    '.weba': 'audio/webm'
  };

  async function handleLibraryFile(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string} */ trackId) {
    const item = libraryItem(trackId);
    if (!item || (!item.file && !item.path && !item.vpath)) {
      res.writeHead(404);
      return res.end('File not found in library');
    }
    // a phone's own song: the app hands the WebView a URL for the file itself (mobile/shims/store.ts)
    if (item.vpath) {
      const pipeFile = /** @type {import('http').ServerResponse & { __pipeFile?: (vpath: string) => void }} */ (res).__pipeFile;
      if (typeof pipeFile === 'function') return pipeFile(item.vpath);
      res.writeHead(404);
      return res.end('File not found in library');
    }

    const filePath = libraryFilePath(item);
    try {
      const stat = await fs.promises.stat(filePath);
      const fileSize = stat.size;

      const ext = path.extname(filePath).toLowerCase();
      const contentType = LIBRARY_MIME_TYPES[ext] || 'audio/mpeg';
      sendFileWithRange(req, res, filePath, fileSize, contentType);
    } catch (e) {
      res.writeHead(404);
      res.end('File not found in library');
    }
  }

  function forgetStreamUrl(/** @type {string} */ streamUrl) {
    for (const [key, entry] of streamUrlCache) {
      if (entry && entry.data && entry.data.streamUrl === streamUrl) streamUrlCache.delete(key);
    }
  }

  async function handleAudioProxy(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string} */ targetUrl) {
    if (!targetUrl) {
      res.writeHead(400);
      return res.end('Missing url');
    }

    try {
      let parsed;
      try {
        parsed = new URL(targetUrl);
      } catch (e) {
        res.writeHead(400);
        return res.end('Invalid url');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        res.writeHead(400);
        return res.end('Unsupported protocol');
      }
      // media only: a page that got hold of this route shouldn't be able to POST through it
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405);
        return res.end('Method not allowed');
      }
      // the headers yt-dlp resolved this URL with (#17): YouTube serves an android/tv client's stream only
      // to a request that looks like that client, not to Chromium's own User-Agent
      const ytHeaders = streamHeaders.get(targetUrl) || null;
      const headers = streamSource.upstreamHeaders(req.headers, ytHeaders, { googlevideo: streamSource.isGoogleVideoUrl(targetUrl) });
      // #17: googlevideo refuses an open-ended Range ("bytes=0-") with 403 for some videos and serves bounded
      // ones, so the stream is fetched in bounded chunks and handed to the player as one answer (pipeChunks)
      const chunkFrom = req.method === 'GET' && streamSource.isGoogleVideoUrl(targetUrl) ? streamSource.openRangeStart(headers.range) : -1;
      if (chunkFrom >= 0) headers.range = streamSource.chunkRange(chunkFrom, 0);
      const host = (() => { try { return parsed.host; } catch (_) { return '?'; } })();
      let clientGone = false;
      /** @type {import('http').ClientRequest | null} */
      let proxyReq = null;
      res.on('close', () => {
        // the player drops a request on every seek; without this the upstream download keeps its
        // connection open until the 60s idle timeout
        if (res.writableFinished) return;
        clientGone = true;
        try { if (proxyReq) proxyReq.destroy(); } catch (e) {}
      });
      req.on('error', () => { try { if (proxyReq) proxyReq.destroy(); } catch (e) {} });

      const fail = (/** @type {number} */ code, /** @type {string} */ text) => {
        if (clientGone) return;
        if (!res.headersSent) { res.writeHead(code); res.end(text); } else { try { res.destroy(); } catch (err) {} }
      };

      // the rest of a chunked stream (#17): each chunk's bytes go to the player as they come, then the next chunk
      // is asked for from where the last one really ended, until the end of the file
      /** @typedef {{ client: typeof http | typeof https, url: string, host: string, lookup: import('net').LookupFunction }} ProxyConn */
      const pipeChunks = (/** @type {import('http').IncomingMessage} */ chunkRes, /** @type {number} */ chunkStart, /** @type {number} */ total, /** @type {ProxyConn} */ conn) => {
        let got = 0;
        chunkRes.on('data', (/** @type {Buffer} */ b) => { got += b.length; });
        chunkRes.on('error', () => { try { res.destroy(); } catch (e) {} });
        chunkRes.on('end', () => {
          if (clientGone || res.destroyed) return;
          const from = chunkStart + got;
          if (from >= total) { res.end(); return; }
          if (!got) { try { res.destroy(); } catch (e) {} return; } // an empty chunk would loop forever
          const chunkReq = conn.client.request(conn.url, {
            lookup: conn.lookup,
            method: 'GET',
            headers: { ...headers, range: streamSource.chunkRange(from, total), host: conn.host }
          }, (next) => {
            if (clientGone) { next.destroy(); return; }
            const cr = next.statusCode === 206 ? streamSource.parseContentRange(next.headers['content-range']) : null;
            if (!cr || cr.start !== from) {
              try { logger.log('warn', `audio-proxy ${host}: chunk at ${from} answered HTTP ${next.statusCode} ${next.headers['content-range'] || '-'}`); } catch (_) {}
              if (next.statusCode === 403 || next.statusCode === 410) forgetStreamUrl(targetUrl);
              next.resume();
              try { res.destroy(); } catch (e) {}
              return;
            }
            pipeChunks(next, from, total, conn);
          });
          proxyReq = chunkReq;
          chunkReq.setTimeout(60000, () => { chunkReq.destroy(new Error('Proxy timeout')); });
          chunkReq.on('error', (e) => {
            try { logger.log('warn', `audio-proxy ${host}: ${e && e.message}`); } catch (_) {}
            try { res.destroy(); } catch (err) {}
          });
          chunkReq.end();
        });
        chunkRes.pipe(res, { end: false });
      };

      // googlevideo answers some requests with a redirect to another rr server; follow it (each hop is
      // checked like the first) instead of handing the audio element a redirect to a host it then fetches
      // with its own headers
      /** @returns {Promise<void>} */
      const fetchHop = async (/** @type {string} */ hopUrl, /** @type {number} */ hops) => {
        let hopParsed;
        try { hopParsed = new URL(hopUrl); } catch (e) { return fail(502, 'Bad redirect'); }
        if (hopParsed.protocol !== 'http:' && hopParsed.protocol !== 'https:') return fail(502, 'Bad redirect');
        const target = await publicAddressOf(hopParsed.hostname);
        if (!target) return fail(403, 'Blocked target');
        if (clientGone) return;
        const client = hopParsed.protocol === 'https:' ? https : http;
        // connect to the address checked above instead of resolving the name a second time
        /** @type {import('net').LookupFunction} */
        const lookup = (hostname, opts, cb) => (opts && opts.all ? cb(null, [target]) : cb(null, target.address, target.family));
        const hopReq = client.request(hopUrl, {
          lookup,
          method: req.method,
          headers: { ...headers, host: hopParsed.host }
        }, (proxyRes) => {
          const status = /** @type {number} */ (proxyRes.statusCode);
          if (res.writableEnded || clientGone) { proxyRes.destroy(); return; }
          if ([301, 302, 303, 307, 308].includes(status) && proxyRes.headers.location && hops < 5) {
            proxyRes.resume();
            let next;
            try { next = new URL(proxyRes.headers.location, hopUrl).toString(); } catch (e) { return fail(502, 'Bad redirect'); }
            fetchHop(next, hops + 1).catch(() => fail(500, 'Proxy failed'));
            return;
          }
          // what the stream answered, for #17-style reports: refusals always, everything with URIEL_DEBUG(_YTDLP)
          if (status >= 400 || AUDIO_PROXY_DEBUG) {
            try { logger.log(status >= 400 ? 'warn' : 'info', `audio-proxy ${req.method} ${host}${hops ? ` (+${hops} redirect)` : ''} -> HTTP ${status} ${proxyRes.headers['content-type'] || '-'} len=${proxyRes.headers['content-length'] || '-'} range=${headers.range || '-'} ytHeaders=${ytHeaders ? 'yes' : 'no'}`); } catch (_) {}
          }
          // a media URL YouTube now refuses must not be handed out again from the lookup cache: the next
          // play (or a source switch) resolves the song afresh instead of reusing the dead link (#18)
          if (status === 403 || status === 410) forgetStreamUrl(targetUrl);
          // the audio element loads with crossorigin="anonymous": googlevideo's own CORS answer (for youtube.com)
          // must not replace ours, or the element refuses the stream it just got
          const out = streamSource.downstreamHeaders(proxyRes.headers);
          // a chunked request (#17): the player asked for everything from chunkFrom on, so it is told about all of
          // it at once and gets the following chunks in the same answer
          const cr = chunkFrom >= 0 && status === 206 ? streamSource.parseContentRange(proxyRes.headers['content-range']) : null;
          if (cr && cr.start === chunkFrom && cr.total > cr.end + 1) {
            out['content-range'] = `bytes ${cr.start}-${cr.total - 1}/${cr.total}`;
            out['content-length'] = String(cr.total - cr.start);
            res.writeHead(206, out);
            pipeChunks(proxyRes, cr.start, cr.total, { client, url: hopUrl, host: hopParsed.host, lookup });
            return;
          }
          res.writeHead(status, out);
          proxyRes.on('error', () => { try { res.destroy(); } catch (e) {} });
          proxyRes.pipe(res);
        });
        proxyReq = hopReq;
        hopReq.setTimeout(60000, () => { hopReq.destroy(new Error('Proxy timeout')); });
        hopReq.on('error', (e) => {
          try { logger.log('warn', `audio-proxy ${host}: ${e && e.message}`); } catch (_) {}
          fail(502, 'Proxy error');
        });
        hopReq.end();
      };
      await fetchHop(targetUrl, 0);
    } catch (e) {
      if (!res.headersSent) {
        res.writeHead(500);
        res.end('Proxy failed');
      }
    }
  }

  async function routeStreamInfo(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const trackUrl = parsedUrl.query.url || '';
    const trackId = parsedUrl.query.id || '';
    const platform = parsedUrl.query.platform || 'youtube';
    const title = parsedUrl.query.title || '';
    const artist = parsedUrl.query.artist || '';
    // a number: as text it went on into the saved song details ("239")
    const duration = Number(parsedUrl.query.duration) || 0;
    const thumbnail = parsedUrl.query.thumbnail || '';
    return handleStreamInfo(req, res, trackUrl, trackId, platform, title, artist, duration, thumbnail, parsedUrl.query.fresh === '1', parsedUrl.query.localOnly === '1');
  }

  async function routeLocalTrack(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const trackId = parsedUrl.query.id || '';
    return handleLocalTrack(req, res, trackId);
  }

  async function routeLibraryFile(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const trackId = parsedUrl.query.id || '';
    return handleLibraryFile(req, res, trackId);
  }

  async function routeAudioProxy(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const targetUrl = parsedUrl.query.url || '';
    return handleAudioProxy(req, res, targetUrl);
  }

  return {
    routes: [
      { path: '/api/stream-info', handle: routeStreamInfo },
      { path: '/api/local-track', handle: routeLocalTrack },
      { path: '/api/library-file', handle: routeLibraryFile },
      { path: '/api/audio-proxy', handle: routeAudioProxy },
    ],
    LIBRARY_MIME_TYPES, STREAM_BLOCKED, downloadFailures, pickByLength, streamResolver,
  };
};
