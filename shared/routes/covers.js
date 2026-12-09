// @ts-check
'use strict';
// Cover art: for local library songs (the embedded picture first, then iTunes), and the image proxy that is the
// last source a cover tries on computers (/api/image-proxy).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */

/** @param {import('../server').CoversDeps} deps */
module.exports = function createCovers(deps) {
  const { THUMBNAILS_DIR, fetchItunesJson, fetchPublic, fetchWithTimeout, itunesCountryParam, knownCover, libraryFilePath, libraryItem, readCapped, resolveBinary, spawn, streamFileToResponse, trimCache } = deps;

  // ---- cover art for local library tracks: embedded picture first, then iTunes ----
  const localCoverQueued = new Set();
  /** @type {string[]} */
  const localCoverQueue = [];
  let localCoverWorking = false;
  let lastOnlineCoverLookup = 0;

  function localCoverPath(/** @type {string} */ id) {
    return path.join(THUMBNAILS_DIR, `localcover_${id}.jpg`);
  }

  function extractEmbeddedCover(/** @type {string} */ src, /** @type {string} */ dest) {
    return /** @type {Promise<boolean>} */ (new Promise((resolve) => {
      const ffmpegBin = resolveBinary('ffmpeg');
      if (!ffmpegBin || !fs.existsSync(src)) return resolve(false);
      const tmp = `${dest}.tmp.jpg`;
      let proc;
      try {
        proc = spawn(ffmpegBin, ['-y', '-v', 'error', '-i', src, '-map', '0:v:0', '-frames:v', '1', '-vf', "scale='min(600,iw)':-2", tmp], { windowsHide: true });
      } catch (e) { return resolve(false); }
      const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_) {} }, 20000);
      proc.on('error', () => { clearTimeout(timer); resolve(false); });
      proc.on('close', (code) => {
        clearTimeout(timer);
        try {
          if (code === 0 && fs.existsSync(tmp) && fs.statSync(tmp).size > 500) {
            fs.renameSync(tmp, dest);
            return resolve(true);
          }
          fs.rmSync(tmp, { force: true });
        } catch (_) {}
        resolve(false);
      });
    }));
  }

  // A song Uriel saved itself has its cover on record (routes/downloads.js): the picture it was saved with, or the
  // cached cover of the song it came from. Phones have no ffmpeg to read the cover back out of the file, and
  // iTunes rarely knows a YouTube upload, so without this a downloaded song had no picture in My files.
  async function saveKnownCover(/** @type {import('../server').LibrarySong} */ item, /** @type {string} */ dest) {
    const known = knownCover ? knownCover(item) : null;
    if (!known) return false;
    try {
      if (known.file && fs.existsSync(known.file)) {
        await fs.promises.copyFile(known.file, dest);
        return true;
      }
      // YouTube's 4:3 frames have black bars above and below: the 16:9 one has none, and a square crop of it is the picture
      const url = String(known.url || '').replace(/^(https?:\/\/i\d?\.ytimg\.com\/vi(?:_webp)?\/[\w-]{11}\/)(?:hqdefault|sddefault|default|[0-3])\.(?:jpg|webp)(\?.*)?$/, '$1mqdefault.jpg');
      if (!/^https?:\/\//.test(url)) return false;
      const res = await fetchPublic(url, {}, 15000);
      if (!res || !res.ok) return false;
      const buf = await readCapped(res, IMAGE_PROXY_MAX);
      if (!buf || buf.length < 500) return false;
      await fs.promises.writeFile(dest, buf);
      return true;
    } catch (e) {
      return false;
    }
  }

  // true: saved; false: iTunes has no such song; 'retry': iTunes couldn't be asked (offline, or too many lookups
  // a minute: smart shuffle asks it too), so the song is looked up again later instead of being given up on
  /** @returns {Promise<boolean | 'retry'>} */
  async function fetchOnlineCover(/** @type {{ title?: string, artist?: string }} */ item, /** @type {string} */ dest) {
    let asked = false;
    try {
      const norm = (/** @type {string | undefined} */ s) => (s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      const title = (item.title || '').replace(/\(.*?\)|\[.*?\]/g, '').trim();
      if (!title) return false;
      const artist = item.artist && !/^unknown artist$/i.test(item.artist) ? item.artist : '';
      const term = `${artist} ${title}`.trim();
      const data = await fetchItunesJson(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=5${itunesCountryParam()}`);
      asked = true;
      /** @type {{ artworkUrl100?: string, trackName?: string, artistName?: string }[]} */
      const results = (data && Array.isArray(data.results)) ? data.results : [];
      const hit = results.find((r) => r && r.artworkUrl100 && norm(r.trackName).includes(norm(title)) && (!artist || norm(r.artistName).includes(norm(artist)) || norm(artist).includes(norm(r.artistName))));
      if (!hit || !hit.artworkUrl100) return false;
      const res = await fetchWithTimeout(hit.artworkUrl100.replace('100x100', '600x600'));
      if (!res.ok) return false;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 500) return false;
      await fs.promises.writeFile(dest, buf);
      return true;
    } catch (e) {
      return asked ? false : 'retry';
    }
  }

  // ---- /api/image-proxy: the last cover a picture tries (app.js trackArtCandidates, computers only) ----
  // From Riff 43: the picture fetched here and kept on disk, so a cover host that is blocked or down (i.ytimg.com
  // in some countries) costs one try; when it gives nothing, the song's cover from iTunes by artist and title.
  // Public hosts only (the same check as every other fetch the server makes for the page), at most 8 MB.
  const IMAGE_PROXY_MAX = 8 * 1024 * 1024;
  const imageHostFails = new Map();   // hostname -> retry after (ms)
  const imageCoverMisses = new Map();   // artist + title -> no iTunes cover, ask again after (ms)

  function imageContentType(/** @type {Buffer} */ buf) {
    if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
    if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
    if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    if (buf.length > 6 && buf.toString('ascii', 0, 3) === 'GIF') return 'image/gif';
    return '';
  }

  async function fetchProxiedImage(/** @type {string} */ target) {
    let u;
    try { u = new URL(target); } catch (e) { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if ((imageHostFails.get(u.hostname) || 0) > Date.now()) return null;
    try {
      const r = await fetchPublic(u.href, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36' } }, 6000);
      if (!r || !r.ok) return null;
      const buf = await readCapped(r, IMAGE_PROXY_MAX);
      return buf && buf.length >= 500 && imageContentType(buf) ? buf : null;
    } catch (e) {
      imageHostFails.set(u.hostname, Date.now() + 10 * 60 * 1000);
      trimCache(imageHostFails, 200);
      return null;
    }
  }

  async function handleImageProxy(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const target = String(parsedUrl.query.url || '');
    const artist = String(parsedUrl.query.artist || '').slice(0, 200);
    const title = String(parsedUrl.query.title || '').slice(0, 300);
    if ((target && !/^https?:\/\//i.test(target)) || target.length > 2048 || (!target && !title)) { res.writeHead(400); return res.end(); }
    let buffer = null;
    if (target) {
      const cachePath = path.join(THUMBNAILS_DIR, `proxy-${crypto.createHash('sha1').update(target).digest('hex')}.img`);
      try { buffer = await fs.promises.readFile(cachePath); } catch (e) {}
      if (buffer) return sendImage(res, buffer);
      buffer = await fetchProxiedImage(target);
      if (buffer) fs.promises.writeFile(cachePath, buffer).catch(() => {});
    }
    if (!buffer && title) {
      const coverKey = crypto.createHash('sha1').update(`${artist}\u0000${title}`.toLowerCase()).digest('hex').slice(0, 16);
      const coverPath = path.join(THUMBNAILS_DIR, `cover-${coverKey}.jpg`);
      try { buffer = await fs.promises.readFile(coverPath); } catch (e) {
        if ((imageCoverMisses.get(coverKey) || 0) < Date.now()) {
          if (await fetchOnlineCover({ title, artist }, coverPath)) {
            try { buffer = await fs.promises.readFile(coverPath); } catch (_) {}
          } else {
            imageCoverMisses.set(coverKey, Date.now() + 60 * 60 * 1000);
            trimCache(imageCoverMisses, 500);
          }
        }
      }
    }
    if (!buffer) { res.writeHead(404); return res.end(); }
    return sendImage(res, buffer);
  }

  function sendImage(/** @type {import('http').ServerResponse} */ res, /** @type {Buffer} */ buffer) {
    res.writeHead(200, { 'Content-Type': imageContentType(buffer) || 'image/jpeg', 'Cache-Control': 'private, max-age=31536000' });
    return res.end(buffer);
  }

  async function processLocalCovers() {
    if (localCoverWorking) return;
    localCoverWorking = true;
    try {
      while (localCoverQueue.length) {
        const id = /** @type {string} */ (localCoverQueue.shift());
        const item = libraryItem(id);
        if (!item) continue;
        const dest = localCoverPath(id);
        if (fs.existsSync(dest)) continue;
        let ok = await saveKnownCover(item, dest);
        if (!ok) ok = !item.vpath && await extractEmbeddedCover(libraryFilePath(item), dest);
        if (!ok) {
          // iTunes allows only a few lookups per minute, so space them out
          const wait = 4000 - (Date.now() - lastOnlineCoverLookup);
          if (wait > 0) await new Promise(r => setTimeout(r, wait));
          lastOnlineCoverLookup = Date.now();
          const found = await fetchOnlineCover(item, dest);
          // not asked: the next look at My files queues it again
          if (found === 'retry') localCoverQueued.delete(id);
        }
      }
    } finally {
      localCoverWorking = false;
    }
  }

  function queueLocalCovers(/** @type {string[]} */ ids) {
    for (const id of ids) {
      if (localCoverQueued.has(id) || fs.existsSync(localCoverPath(id))) continue;
      localCoverQueued.add(id);
      localCoverQueue.push(id);
    }
    if (localCoverQueue.length) processLocalCovers().catch(() => {});
  }

  function handleLocalCover(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const id = String(parsedUrl.query.id || '');
    const file = /^[\w-]{1,64}$/.test(id) && libraryItem(id) ? localCoverPath(id) : '';
    if (!file || !fs.existsSync(file)) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=3600' });
    // a read error (file gone since the exists check) must end the response, not crash the process
    streamFileToResponse(fs.createReadStream(file), res);
  }

  async function routeLocalCover(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    return handleLocalCover(req, res, parsedUrl);
  }

  async function routeImageProxy(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    return handleImageProxy(req, res, parsedUrl);
  }

  return {
    routes: [
      { path: '/api/local-cover', handle: routeLocalCover },
      { path: '/api/image-proxy', handle: routeImageProxy },
    ],
    IMAGE_PROXY_MAX, localCoverPath, queueLocalCovers,
    _test: { saveKnownCover, fetchOnlineCover, processLocalCovers },
  };
};
