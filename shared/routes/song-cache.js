// @ts-check
'use strict';
// Songs cached ahead of playing (/api/prefetch, /api/check-cache): the next song's stream looked up early, and a
// song saved to the cache folder, copied from the stream it plays from (ffmpeg) or downloaded by yt-dlp, so it
// plays offline and from the start next time. Phones (STREAM_VIA_CACHE) play every song from this cache.
const fs = require('fs');
const path = require('path');
const streamSource = require('../stream-source');
const { copyStreamToCache } = require('../cache-copy');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */
/** @typedef {import('../server').DownloadMeta} DownloadMeta */

/** @param {import('../server').SongCacheDeps} deps */
module.exports = function createSongCache(deps) {
  const { CACHE_DIR, IMAGE_PROXY_MAX, STREAM_VIA_CACHE, THUMBNAILS_DIR, YTDLP_DEBUG, YT_PLAYER_CLIENTS, YT_RETRY_CLIENTS, cleanTrackId, directYoutubeSearch, downloadFailures, downloadingPromises, downloadingSet, downloadProcs, enforceCacheLimit, executeYtDlp, fastYouTubeStream, fetchPublic, findCachedFile, findCachedSong, findLocalSong, isSafeMediaUrl, isStreamBlock, logger, lowerPriority, prefetchingSet, readCapped, rememberStreamHeaders, resolveBinary, saveTrackMetadata, serverOrigin, spawnYtDlp, streamHealth, streamUrlCache, trimCache, withToken, withYtDlpCookies, ytDlpCommand, youtubeExtractTarget, youtubeSearchPageQuery, ytdlpQueue } = deps;

  // YouTube turning yt-dlp away ("confirm you're not a bot", 429): the shared health board (stream-resolver.js) skips
  // its other YouTube tries for a while
  const ytBotBlocked = () => streamHealth.blocked('youtube-ytdlp');
  function noteYtDlpError(/** @type {unknown} */ e) {
    if (isStreamBlock(e)) streamHealth.block('youtube-ytdlp');
  }

  async function cacheThumbnailToDisk(/** @type {string} */ cleanId, /** @type {string | null | undefined} */ thumbnailUrl) {
    if (!cleanId || !thumbnailUrl || !thumbnailUrl.startsWith('http')) return null;
    const destPath = path.join(THUMBNAILS_DIR, `${cleanId}.jpg`);
    if (fs.existsSync(destPath)) return destPath;
    try {
      // the URL comes from the request: never let it point the server at the local network
      const res = await fetchPublic(thumbnailUrl);
      if (!res || !res.ok) return null;
      const buffer = await readCapped(res, IMAGE_PROXY_MAX);
      if (buffer && buffer.length > 500) {
        await fs.promises.writeFile(destPath, buffer);
        return destPath;
      }
    } catch (e) {}
    return null;
  }

  // priority: 'play' when the listener is waiting for this song (phones play from the cache), otherwise
  // 'background' (caching a song that already plays, or the next one); a background download that failed
  // isn't tried again until its backoff has passed

  /** @returns {Promise<void>} */
  async function downloadTrackToDisk(/** @type {string} */ trackUrl, /** @type {string} */ trackId, /** @type {string} */ platform, /** @type {DownloadMeta} */ meta = {}, priority = 'background', clients = YT_PLAYER_CLIENTS) {
    const cleanId = cleanTrackId(trackId);
    const target = youtubeExtractTarget(trackUrl, trackId, platform);
    if (target.unresolved) return;
    trackUrl = target.url;
    if (priority === 'background' && ytdlpQueue.backingOff(`dl:${cleanId}`)) return;
    // a prefetch may already be fetching this song: wait for it instead of reporting it missing
    if (downloadingSet.has(cleanId)) return downloadingPromises.get(cleanId);
    if (await findCachedFile(cleanId)) return;
    if (downloadingSet.has(cleanId)) return downloadingPromises.get(cleanId);
    downloadingSet.add(cleanId);

    const tempPrefix = `${cleanId}.temp.`;
    const tempPath = path.join(CACHE_DIR, `${cleanId}.temp.opus`);
    // the iOS extractor keeps the original container (m4a/mp3), so let it pick the extension
    const outTemplate = STREAM_VIA_CACHE ? path.join(CACHE_DIR, `${tempPrefix}%(ext)s`) : tempPath;

    const args = [
      '--no-config',
      '--no-playlist',
      '--no-warnings',
      '-x',
      '--audio-format', 'opus',
      '--audio-quality', '128K',
      '-o', outTemplate
    ];

    if (target.youtube) args.push('--extractor-args', clients);

    args.push('--', trackUrl);

    if (meta.thumbnail) {
      cacheThumbnailToDisk(cleanId, meta.thumbnail).catch(() => {});
    }

    let cmd;
    try { cmd = ytDlpCommand(withYtDlpCookies(args)); } catch (e) { downloadingSet.delete(cleanId); try { logger.error('Download command error: ' + (meta.title || trackId), e); } catch (_) {} return; }

    const findTemp = () => {
      if (fs.existsSync(tempPath)) return tempPath;
      try {
        const name = fs.readdirSync(CACHE_DIR).find((f) => f.startsWith(tempPrefix));
        return name ? path.join(CACHE_DIR, name) : null;
      } catch (e) { return null; }
    };

    // until it gets a slot, a skip (phones) cancels the queued download instead of a process
    let cancelled = false;
    let forbidden = false;
    const placeholder = { kill() { cancelled = true; } };
    downloadProcs.set(cleanId, placeholder);
    // the computer already has the URL the song plays from: ffmpeg copies that instead of a second yt-dlp
    // extraction (#17); only when it fails (expired, 403) does yt-dlp run
    const copyFromStream = async () => {
      if (STREAM_VIA_CACHE || cancelled || !meta.streamUrl || !isSafeMediaUrl(meta.streamUrl)) return false;
      const started = Date.now();
      const done = await copyStreamToCache(/** @type {string} */ (resolveBinary('ffmpeg')), meta.streamUrl, tempPath, {
        onChild: (proc) => { if (priority !== 'play') lowerPriority(proc.pid); downloadProcs.set(cleanId, proc); },
      }).catch(() => false);
      if (downloadProcs.get(cleanId) !== placeholder) downloadProcs.set(cleanId, placeholder);
      if (YTDLP_DEBUG) { try { logger.log('info', `cache-copy ${cleanId} ${done ? 'ok' : 'failed'} in ${Date.now() - started}ms`); } catch (_) {} }
      if (!done) return false;
      try {
        const stat = await fs.promises.stat(tempPath);
        await fs.promises.rename(tempPath, path.join(CACHE_DIR, `${cleanId}.opus`));
        saveTrackMetadata(cleanId, { id: trackId, title: meta.title || '', artist: meta.artist || '', duration: meta.duration || 0, thumbnail: meta.thumbnail || '', platform: platform || 'youtube', fileSize: stat.size });
        enforceCacheLimit();
      } catch (e) { return false; }
      if (downloadProcs.get(cleanId) === placeholder) downloadProcs.delete(cleanId);
      return true;
    };
    /** @type {Promise<void>} */
    const job = ytdlpQueue.run(() => copyFromStream().then((copied) => (copied ? undefined : new Promise((/** @type {(value?: void) => void} */ resolve, reject) => {
      if (cancelled) { if (downloadProcs.get(cleanId) === placeholder) downloadProcs.delete(cleanId); return resolve(); }
      const proc = spawnYtDlp(cmd, priority, 'cache-download');
      downloadProcs.set(cleanId, proc);
      // yt-dlp's reason ("ERROR: ...") goes into the log, so a shared error log says why a song failed
      let errText = '';
      if (proc.stderr) proc.stderr.on('data', (/** @type {Buffer} */ d) => { errText = (errText + d).slice(-2000); });
      proc.on('close', async (code) => {
        if (downloadProcs.get(cleanId) === proc) downloadProcs.delete(cleanId);
        const found = findTemp();
        if (code === 0 && found) {
          try {
            const stat = await fs.promises.stat(found);
            if (stat.size > 60000) {
              const outputPath = path.join(CACHE_DIR, `${cleanId}${path.extname(found)}`);
              await fs.promises.rename(found, outputPath);
              saveTrackMetadata(cleanId, {
                id: trackId,
                title: meta.title || '',
                artist: meta.artist || '',
                duration: meta.duration || 0,
                thumbnail: meta.thumbnail || '',
                platform: platform || 'youtube',
                fileSize: stat.size
              });
              enforceCacheLimit();
            } else {
              try { await fs.promises.unlink(found); } catch (e) {}
            }
          } catch (e) {}
        } else {
          const reason = (errText.match(/ERROR:[^\n]*/g) || []).pop();
          downloadFailures.set(cleanId, reason || errText.slice(-300));
          trimCache(downloadFailures, 200);
          try { logger.error('Download failure: ' + (meta.title || trackId) + ' (exit code ' + code + ')' + (reason ? ': ' + reason.slice(0, 300) : '')); } catch (_) {}
          if (found) try { await fs.promises.unlink(found); } catch (e) {}
          forbidden = /HTTP Error 403/i.test(errText);
          // a killed (skipped) download isn't a failure of the song
          if (code !== null) return reject(new Error('download failed'));
        }
        resolve();
      });

      proc.on('error', (err) => {
        try { logger.error('Download spawn error: ' + (meta.title || trackId), err); } catch (_) {}
        reject(err);
      });
    }))), { key: `dl:${cleanId}`, priority }).catch(() => {}).finally(() => { downloadingSet.delete(cleanId); downloadingPromises.delete(cleanId); })
      // YouTube refused the media of these clients: one more go with a different set before giving up
      .then(() => (forbidden && target.youtube && clients !== YT_RETRY_CLIENTS
        ? downloadTrackToDisk(trackUrl, trackId, platform, meta, priority, YT_RETRY_CLIENTS) : undefined));
    downloadingPromises.set(cleanId, job);
    return job;
  }

  // priority 'normal' for the song that plays next (the app asks near the end of the current one, and it
  // should be ready in time), 'background' for guesses such as the top search result
  async function prefetchTrack(/** @type {string} */ trackUrl, /** @type {string} */ trackId, /** @type {string} */ platform, /** @type {DownloadMeta | null} */ meta = null, priority = 'background') {
    // a song without a video yet: prepare the video the app will find when it is played (the same search)
    if (youtubeExtractTarget(trackUrl, trackId, platform).unresolved) {
      if (prefetchingSet.size > 2) return;
      if (meta && (findLocalSong(meta.title, meta.artist, meta.duration) || await findCachedSong(meta.title, meta.artist, meta.duration))) return;
      const query = youtubeSearchPageQuery(trackUrl) || (meta ? `${meta.artist || ''} ${meta.title || ''}`.trim() : '');
      const [found] = query ? await directYoutubeSearch(query).catch(() => []) : [];
      if (found && found.url) await prefetchTrack(found.url, found.id, 'youtube', meta, priority);
      return;
    }
    let cleanId = cleanTrackId(trackId);
    if (!cleanId && trackUrl && trackUrl.includes('v=')) {
      cleanId = cleanTrackId(trackUrl.split('v=')[1].split('&')[0]);
    }
    const cacheKey = (cleanId || trackUrl || '').toLowerCase();
    if (!cacheKey || prefetchingSet.size > 2) return;
    // on the device already: nothing to fetch
    if (meta && findLocalSong(meta.title, meta.artist, meta.duration)) return;
    const isCached = (cleanId && await findCachedFile(cleanId)) || streamUrlCache.has(cacheKey) || (cleanId && streamUrlCache.has(cleanId));
    if (isCached || prefetchingSet.has(cacheKey)) return;
    if (STREAM_VIA_CACHE) {
      // only pre-download songs the app is about to play (it sends their metadata); skip speculative
      // search-result prefetches, which would cost a whole download on mobile data
      if (!cleanId || !meta || !meta.title) return;
      if (platform === 'youtube' && (!trackUrl || !trackUrl.startsWith('http'))) trackUrl = `https://www.youtube.com/watch?v=${cleanId}`;
      prefetchingSet.add(cacheKey);
      try { await downloadTrackToDisk(trackUrl, cleanId, platform, meta, priority); } finally { prefetchingSet.delete(cacheKey); }
      return;
    }
    prefetchingSet.add(cacheKey);

    try {
      const target = youtubeExtractTarget(trackUrl, cleanId, platform);
      trackUrl = target.url;
      if (!isSafeMediaUrl(trackUrl)) return;
      let streamUrl = target.youtube ? await fastYouTubeStream(trackUrl, cleanId) : null;
      // YouTube is turning yt-dlp away for now: preparing the next song that way would only add to it
      if (!streamUrl && target.youtube && ytBotBlocked()) return;
      if (!streamUrl) {
        const args = ['--no-config', ...streamSource.LOOKUP_PRINT_ARGS, '--no-warnings', '--no-playlist', '--prefer-free-formats', '-f', 'bestaudio/best'];
        if (target.youtube) args.push('--extractor-args', YT_PLAYER_CLIENTS);
        args.push('--', trackUrl);

        // the same lookup (same arguments and key) as /api/stream-info: if the song is started meanwhile, it waits for this run
        const raw = await executeYtDlp(args, 18000, { key: `g:${trackUrl}`, priority, reason: 'prefetch' });
        const found = streamSource.parseLookup(raw);
        streamUrl = found.url;
        rememberStreamHeaders(streamUrl, found.headers);
      }

      if (streamUrl) {
        const isHls = streamUrl.includes('.m3u8');
        const data = {
          success: true,
          isLocal: false,
          streamUrl: streamUrl,
          isHls: isHls,
          proxyUrl: withToken(`${serverOrigin()}/api/audio-proxy?url=${encodeURIComponent(streamUrl)}`)
        };
        streamUrlCache.set(cacheKey, { timestamp: Date.now(), data });
        if (cleanId && cleanId !== cacheKey) {
          streamUrlCache.set(cleanId, { timestamp: Date.now(), data });
        }
        trimCache(streamUrlCache, 300);
      }
    } catch (e) {
      noteYtDlpError(e);
    } finally {
      prefetchingSet.delete(cacheKey);
    }
  }

  async function routePrefetch(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const trackUrl = parsedUrl.query.url || '';
    const trackId = parsedUrl.query.id || '';
    const platform = parsedUrl.query.platform || 'youtube';
    const q = parsedUrl.query;
    prefetchTrack(trackUrl, trackId, platform, q.title ? { title: q.title, artist: q.artist || '', duration: Number(q.duration) || 0, thumbnail: q.thumbnail || '' } : null, q.next === '1' ? 'normal' : 'background');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: true }));
  }

  async function routeCheckCache(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const trackId = parsedUrl.query.id || '';
    const cleanId = cleanTrackId(trackId);
    const cachedFile = await findCachedFile(cleanId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ 
      cached: !!cachedFile, 
      streamUrl: cachedFile ? withToken(`${serverOrigin()}/api/local-track?id=${encodeURIComponent(cleanId)}`) : null 
    }));
  }

  return {
    cacheThumbnailToDisk, downloadTrackToDisk, prefetchTrack,
    routes: [
      { path: '/api/prefetch', handle: routePrefetch },
      { path: '/api/check-cache', handle: routeCheckCache },
    ],
  };
};
