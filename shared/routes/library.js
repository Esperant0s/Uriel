// @ts-check
'use strict';
// My files and the offline songs: the library list and its changes (/api/library, /api/library-add,
// /api/library-update, /api/library-remove), Settings → Local files (/api/device-music) and Settings → Storage's
// offline songs (/api/offline-library, /api/offline-delete, /api/clear-offline-library, /api/cache-limit,
// /api/local-thumbnail). Their state belongs to library-state.js, which server.js hands over as deps.library.
const fs = require('fs');
const path = require('path');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */
/** @typedef {import('../library-state').LibrarySong} LibrarySong */

/** @param {import('../server').LibraryDeps} deps */
module.exports = function createLibrary(deps) {
  const { CACHE_DIR, LIBRARY_DIR, MAX_BODY_BYTES, STREAM_VIA_CACHE, THUMBNAILS_DIR, buildDownloadsIndex, cleanTrackId, deviceFolders, downloadIds, downloadedSongId, errMessage, findCachedFile, library, localCoverPath, logger, queueLocalCovers, rescanDeviceMusic, safeJsonParse, serverOrigin, streamFileToResponse, withToken } = deps;

  async function routeLibraryAdd(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    let body = '';
    req.on('data', (/** @type {Buffer} */ chunk) => { if (res.writableEnded) return; body += chunk; if (body.length > MAX_BODY_BYTES) { body = ''; req.removeAllListeners('data'); req.removeAllListeners('end'); res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'payload too large' })); req.resume(); } });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const items = Array.isArray(payload.items) ? payload.items : [];
        const fileRegex = /^local_[a-f0-9]{12}\.[a-z0-9]+$/;
        /** @type {LibrarySong[]} */
        const added = [];
        for (const item of items) {
          // "__proto__" as a key would replace the index's prototype instead of adding a track
          if (!item || typeof item.id !== 'string' || !item.id || item.id === '__proto__' || typeof item.file !== 'string') continue;
          if (!fileRegex.test(item.file)) continue;
          const fullPath = path.join(LIBRARY_DIR, item.file);
          if (!fs.existsSync(fullPath)) continue;

          let rawName = String(item.name || '').trim();
          let cleanName = rawName.replace(/^\d+(?:[.\s-]+)\s*/, '').trim() || rawName || 'Untitled';

          const dashIdx = cleanName.indexOf(' - ');
          let artist = 'Unknown artist';
          let title = cleanName;
          if (dashIdx !== -1) {
            artist = cleanName.slice(0, dashIdx).trim() || 'Unknown artist';
            title = cleanName.slice(dashIdx + 3).trim() || cleanName;
          }

          added.push({
            id: item.id,
            file: item.file,
            ext: item.ext || path.extname(item.file).slice(1).toLowerCase(),
            title: title,
            artist: artist,
            duration: 0,
            addedAt: Date.now()
          });
        }
        library.addImportedSongs(added);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, count: added.length }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: errMessage(err) }));
      }
    });
    return;
  }

  async function routeLibraryUpdate(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    let body = '';
    req.on('data', (/** @type {Buffer} */ chunk) => { if (res.writableEnded) return; body += chunk; if (body.length > MAX_BODY_BYTES) { body = ''; req.removeAllListeners('data'); req.removeAllListeners('end'); res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'payload too large' })); req.resume(); } });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        library.setDuration(payload.id, payload.duration);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: errMessage(err) }));
      }
    });
    return;
  }

  // Settings → Local files: whether music on the device is found, and where it is looked for
  async function routeDeviceMusic(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const answer = () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        enabled: library.deviceMusicEnabled(),
        count: library.foundSongs().length,
        hidden: library.hiddenCount(),
        // changes when the songs on the device do (local-match.js): the page asks about "offline" again
        localVersion: library.localSongsVersion(),
        folders: STREAM_VIA_CACHE ? [] : deviceFolders().map((f) => f.dir),
      }));
    };
    if (req.method !== 'POST') return answer();
    let body = '';
    req.on('data', (/** @type {Buffer} */ chunk) => { body += chunk; if (body.length > 4096) req.destroy(); });
    req.on('end', async () => {
      const payload = safeJsonParse(body, {});
      // enabled: on or off; unhide: "Show removed songs again"
      library.setDeviceMusic(payload);
      try { await rescanDeviceMusic(); } catch (e) { logger.warnOnce('rescan-device-music', 'Scanning the device for music failed', e); }
      answer();
    });
    return;
  }

  async function routeLibrary(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    // imported songs first (newest first), then the ones found on the device, by artist and title
    const found = library.foundSongs()
      .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0) || String(a.artist).localeCompare(String(b.artist)) || String(a.title).localeCompare(String(b.title)));
    const items = library.importedSongs().sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)).concat(found);
    queueLocalCovers(items.map(item => item.id));
    const list = items.map(item => ({
        id: item.id,
        platform: 'local',
        title: item.title,
        artist: item.artist,
        album: item.album || '',
        duration: Number(item.duration) || 0,
        addedAt: Number(item.addedAt) || 0,
        // 'imported' (copied into Uriel) or where a found song is: 'music', 'downloads', 'device', 'files'
        source: item.source || 'imported',
        // the song a file Uriel downloaded was saved from: liking the file and that song is one favourite (track-sort.js)
        songId: downloadedSongId(item),
        thumbnail: fs.existsSync(localCoverPath(item.id)) ? withToken(`${serverOrigin()}/api/local-cover?id=${encodeURIComponent(item.id)}`) : ''
      }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(list));
  }

  async function routeLibraryRemove(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    let body = '';
    req.on('data', (/** @type {Buffer} */ chunk) => { if (res.writableEnded) return; body += chunk; if (body.length > MAX_BODY_BYTES) { body = ''; req.removeAllListeners('data'); req.removeAllListeners('end'); res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'payload too large' })); req.resume(); } });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        // an imported song is deleted with its file; one found on the device is only left out of the library
        library.removeSong(payload.id || parsedUrl.query.id || '');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: errMessage(err) }));
      }
    });
    return;
  }

  async function routeLocalThumbnail(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const trackId = parsedUrl.query.id || '';
    const cleanId = cleanTrackId(trackId);
    const thumbPath = path.join(THUMBNAILS_DIR, `${cleanId}.jpg`);
    if (fs.existsSync(thumbPath)) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000' });
      return streamFileToResponse(fs.createReadStream(thumbPath), res);
    }
    res.writeHead(404);
    return res.end('Thumbnail not cached');
  }

  async function routeOfflineLibrary(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const tracks = [];
    let totalBytes = 0;
    try {
      const files = await fs.promises.readdir(CACHE_DIR);
      const audioExtRegex = /\.(opus|webm|m4a|mp3|aac)$/i;
      for (const file of files) {
        if (audioExtRegex.test(file) && !file.includes('.temp.')) {
          const cleanId = file.replace(audioExtRegex, '');
          const stat = await fs.promises.stat(path.join(CACHE_DIR, file));
          totalBytes += stat.size;
          const meta = library.cachedMeta(cleanId) || {};
          tracks.push({
            id: meta.id || cleanId,
            cleanId: cleanId,
            title: meta.title || cleanId,
            artist: meta.artist || 'Unknown artist',
            duration: meta.duration || 0,
            thumbnail: meta.thumbnail || '',
            localThumbnail: fs.existsSync(path.join(THUMBNAILS_DIR, `${cleanId}.jpg`)) ? withToken(`${serverOrigin()}/api/local-thumbnail?id=${cleanId}`) : (meta.thumbnail || ''),
            platform: meta.platform || 'youtube',
            fileSize: stat.size,
            lastPlayed: meta.lastPlayed || stat.mtimeMs
          });
        }
      }
    } catch (e) {}
    // the restore dialog (Settings → Storage) also lists the songs in the Downloads folder: they outlive a wiped
    // library too. Their names are "Artist - Title", and the song each was saved from is known for newer ones.
    const downloads = [];
    if (parsedUrl.query.downloads === '1') {
      const have = new Set(tracks.map((t) => t.id));
      for (const file of (await buildDownloadsIndex()).values()) {
        const id = downloadIds[file.toLowerCase()] || '';
        if (id && have.has(id)) continue;
        const base = file.slice(0, file.length - path.extname(file).length);
        const cut = base.indexOf(' - ');
        const artist = cut > 0 ? base.slice(0, cut).trim() : '';
        downloads.push({ id, title: (cut > 0 ? base.slice(cut + 3) : base).trim(), artist: /^unknown artist$/i.test(artist) ? '' : artist, download: file });
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: true, count: tracks.length, totalBytes, tracks, downloads }));
  }

  async function routeOfflineDelete(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const trackId = parsedUrl.query.id || '';
    const cleanId = cleanTrackId(trackId);
    const audioPath = await findCachedFile(cleanId);
    const thumbPath = path.join(THUMBNAILS_DIR, `${cleanId}.jpg`);
    try { if (audioPath && fs.existsSync(audioPath)) await fs.promises.unlink(audioPath); } catch (e) {}
    try { if (fs.existsSync(thumbPath)) await fs.promises.unlink(thumbPath); } catch (e) {}
    library.forgetCachedSong(cleanId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: true }));
  }

  // apply=1: the user just changed it, so it applies now. Otherwise it applies after the next finished download,
  // so opening the app never deletes anything by itself.
  async function routeCacheLimit(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const mb = Number(parsedUrl.query.mb);
    if (!Number.isFinite(mb) || mb < 0) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'bad limit' }));
    }
    library.setCacheLimit(mb * 1024 * 1024);
    if (parsedUrl.query.apply === '1') await library.enforceCacheLimit();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: true }));
  }

  async function routeClearOfflineLibrary(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    try {
      const files = await fs.promises.readdir(CACHE_DIR);
      const audioExtRegex = /\.(opus|webm|m4a|mp3|aac)$/i;
      for (const file of files) {
        if (audioExtRegex.test(file)) {
          try { await fs.promises.unlink(path.join(CACHE_DIR, file)); } catch (e) {}
        }
      }
      const thumbFiles = await fs.promises.readdir(THUMBNAILS_DIR);
      for (const file of thumbFiles) {
        try { await fs.promises.unlink(path.join(THUMBNAILS_DIR, file)); } catch (e) {}
      }
      library.forgetAllCachedSongs();
    } catch (e) {}
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: true }));
  }

  return {
    routes: [
      { path: '/api/library-add', method: 'POST', handle: routeLibraryAdd },
      { path: '/api/library-update', method: 'POST', handle: routeLibraryUpdate },
      { path: '/api/device-music', handle: routeDeviceMusic },
      { path: '/api/library', handle: routeLibrary },
      { path: '/api/library-remove', method: 'POST', handle: routeLibraryRemove },
      { path: '/api/local-thumbnail', handle: routeLocalThumbnail },
      { path: '/api/offline-library', handle: routeOfflineLibrary },
      { path: '/api/offline-delete', method: 'POST', handle: routeOfflineDelete },
      { path: '/api/cache-limit', method: 'POST', handle: routeCacheLimit },
      { path: '/api/clear-offline-library', method: 'POST', handle: routeClearOfflineLibrary },
    ],
  };
};
