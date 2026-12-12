// @ts-check
'use strict';
// Downloads: saving a song to the Downloads folder in the chosen format (yt-dlp and ffmpeg on computers, the
// phone's own encoder on phones), its tags and cover, the progress the page shows, and which songs are saved already.
const { ResolveError } = require('../stream-resolver');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const url = require('url');
const audioTags = require('../audio-tags');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */
/** @typedef {import('../server').HttpOutcome} HttpOutcome */

/** @param {import('../server').DownloadsDeps} deps */
module.exports = function createDownloads(deps) {
  const { DATA_DIR, LIBRARY_MIME_TYPES, MAX_BODY_BYTES, STREAM_BLOCKED, STREAM_VIA_CACHE, cacheThumbnailToDisk, cleanTrackId, directYoutubeSearch, downloadInFlight, downloadProcs, errMessage, executeYtDlp, findCachedFile, findLocalSong, isSafeMediaUrl, localSongsVersionNow, logger, metadataIndex, phoneSaveDownload, pickByLength, readJsonFile, resolveBinary, resolveDownloadDir, safeJsonParse, sendFileWithRange, spawn, streamResolver, writeJsonFile, youtubeExtractTarget, youtubeSearchPageQuery, ytdlpQueue } = deps;

  async function handleDownloadedTrack(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string} */ name) {
    const safeName = path.basename(String(name || ''));
    const ext = path.extname(safeName).toLowerCase();
    const dir = getDownloadsDir();
    const filePath = path.join(dir, safeName);

    if (!safeName || !AUDIO_EXTENSIONS.has(ext) || path.dirname(filePath) !== dir) {
      res.writeHead(404);
      return res.end('File not found in downloads');
    }

    try {
      const stat = await fs.promises.stat(filePath);
      const fileSize = stat.size;

      const contentType = LIBRARY_MIME_TYPES[ext] || 'audio/mpeg';
      sendFileWithRange(req, res, filePath, fileSize, contentType);
    } catch (e) {
      res.writeHead(404);
      res.end('File not found in downloads');
    }
  }

  function defaultDownloadsDir() {
    try { return require('electron').app.getPath('downloads'); } catch (e) { return path.join(os.homedir(), 'Downloads'); }
  }

  function getDownloadsDir() {
    const dir = resolveDownloadDir() || defaultDownloadsDir();
    if (!fs.existsSync(dir)) {
      try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { logger.warnOnce(`mkdir-${dir}`, `Couldn't make the downloads folder ${dir}`, e); }
    }
    return dir;
  }

  function sanitizeFilename(/** @type {string} */ str) {
    return (str || 'track')
    .replace(/[<>:"/\\|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  }

  const AUDIO_EXTENSIONS = new Set(['.mp3', '.m4a', '.flac', '.opus', '.wav', '.ogg', '.oga', '.aac', '.webm', '.weba']);

  /** @type {Map<string, string> | null} */
  let downloadsIndex = null;
  let downloadsIndexBuiltAt = 0;
  const DOWNLOADS_INDEX_TTL = 15000;

  async function buildDownloadsIndex() {
    const dir = getDownloadsDir();
    /** @type {Map<string, string>} */
    const map = new Map();
    try {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!AUDIO_EXTENSIONS.has(ext)) continue;
        const base = entry.name.slice(0, entry.name.length - ext.length).toLowerCase();
        if (base) map.set(base, entry.name);
      }
    } catch (e) {}
    downloadsIndex = map;
    downloadsIndexBuiltAt = Date.now();
    return map;
  }

  // which song each download is (file name → song id): a different song with the same "Artist - Title" got
  // saved over it, and counted as downloaded already. Files saved before this aren't in it and go by name as before.
  const DOWNLOAD_IDS_PATH = path.join(DATA_DIR, 'download-ids.json');
  /** @type {Record<string, string>} */
  const downloadIds = readJsonFile(DOWNLOAD_IDS_PATH);
  function rememberDownload(/** @type {string} */ filename, /** @type {string | null | undefined} */ id, /** @type {string | null | undefined} */ cover = '') {
    if (filename && cover && /^https?:\/\//.test(cover)) {
      downloadCovers[filename.toLowerCase()] = cover;
      try { writeJsonFile(DOWNLOAD_COVERS_PATH, downloadCovers); } catch (e) { logger.warnOnce('save-download-covers', 'Saving download covers failed', e); }
    }
    if (!id || !filename) return;
    downloadIds[filename.toLowerCase()] = id;
    try { writeJsonFile(DOWNLOAD_IDS_PATH, downloadIds); } catch (e) { logger.warnOnce('save-download-ids', 'Saving the list of downloaded songs failed', e); }
  }
  // and each download's cover (file name → picture URL). A phone has no ffmpeg to read the cover back out of the
  // file, so My files had only iTunes to go on, which knows few YouTube uploads and allows few lookups a minute:
  // a song saved from Uriel showed no picture. Now My files uses the picture it was saved with (routes/covers.js).
  const DOWNLOAD_COVERS_PATH = path.join(DATA_DIR, 'download-covers.json');
  /** @type {Record<string, string>} */
  const downloadCovers = readJsonFile(DOWNLOAD_COVERS_PATH);
  // what is known of a downloaded file's cover: the URL it was saved with, or the song it was saved from
  function downloadedCover(/** @type {string} */ filename) {
    const key = String(filename || '').toLowerCase();
    if (!key) return null;
    const cover = Object.prototype.hasOwnProperty.call(downloadCovers, key) ? downloadCovers[key] : '';
    const id = Object.prototype.hasOwnProperty.call(downloadIds, key) ? downloadIds[key] : '';
    return cover || id ? { url: cover || '', songId: id || '' } : null;
  }

  async function downloadBase(/** @type {string} */ base, /** @type {string | null | undefined} */ id) {
    const index = await buildDownloadsIndex();
    for (let n = 1; n < 100; n++) {
      const name = n === 1 ? base : `${base} (${n})`;
      const file = index.get(name.toLowerCase());
      const owner = file && downloadIds[file.toLowerCase()];
      if (!file || !owner || !id || owner === id) return name;
    }
    return base;
  }

  // downloaded already: a file saved for this song, or one with its name that isn't known to be another song
  async function isDownloaded(/** @type {string} */ title, /** @type {string} */ artist, /** @type {string} */ id) {
    const index = downloadsIndex && Date.now() - downloadsIndexBuiltAt <= DOWNLOADS_INDEX_TTL ? downloadsIndex : await buildDownloadsIndex();
    if (id) {
      for (const file of index.values()) if (downloadIds[file.toLowerCase()] === id) return true;
    }
    const file = (title || artist) ? await findDownloadedFile(title, artist) : null;
    const owner = file && downloadIds[file.toLowerCase()];
    return !!file && (!owner || !id || owner === id);
  }

  async function findDownloadedFile(/** @type {string | null | undefined} */ title, /** @type {string | null | undefined} */ artist) {
    if (!title && !artist) return null;
    let index = downloadsIndex;
    if (!index || Date.now() - downloadsIndexBuiltAt > DOWNLOADS_INDEX_TTL) {
      index = await buildDownloadsIndex();
    }
    const key = `${sanitizeFilename(artist || 'unknown artist')} - ${sanitizeFilename(title || 'untitled')}`.toLowerCase();
    return index.get(key) || null;
  }

  async function cleanupDownloadArtifacts(/** @type {string} */ dir, /** @type {Set<string>} */ beforeSet, /** @type {string} */ baseName, /** @type {string} */ videoId, /** @type {string} */ chosenExt, /** @type {boolean} */ keepSuccessFile) {
    try {
      const afterFiles = await fs.promises.readdir(dir);
      const trashExts = new Set(['.webp', '.webm', '.part', '.ytdl', '.temp', '.jpg', '.jpeg', '.png', '.json', '.vtt', '.m4a', '.opus', '.mp4']);
      const chosenExtWithDot = '.' + chosenExt.toLowerCase();

      for (const f of afterFiles) {
        if (beforeSet.has(f)) continue;

        const fileExt = path.extname(f).toLowerCase();
        // "Artist - Song.<ext>" and yt-dlp's working files (.webm, .f251.webm, .temp.mp3, .part), but not another
        // download running alongside, such as "Artist - Song (Live).webm"
        const belongs = f.startsWith(`${baseName}.`) || (videoId && f.includes(videoId));
        if (!belongs) continue;

        if (keepSuccessFile && f === `${baseName}${chosenExtWithDot}`) {
          continue;
        }

        if (trashExts.has(fileExt) || !keepSuccessFile) {
          if (fileExt === chosenExtWithDot && keepSuccessFile) {
            continue;
          }
          try {
            await fs.promises.unlink(path.join(dir, f));
          } catch (_) {}
        }
      }
    } catch (_) {}
  }

  /** @typedef {{ title?: string, artist?: string, album?: string, track?: string | number, year?: string | number }} DownloadTags */

  // ffmpeg arguments that put the tags and the cover into a download: `inputs` go after the audio input (0),
  // `args` before the output file. Ogg can't hold a cover as a picture stream, so there it's the
  // METADATA_BLOCK_PICTURE tag, given through a metadata file (a whole image is too long for a command line on
  // Windows); `tmp` is that file, for the caller to delete.
  async function ffmpegTagArgs(/** @type {string} */ ext, /** @type {DownloadTags} */ tags, /** @type {string | null} */ coverPath, keepOldCover = false) {
    /** @type {string[]} */
    const inputs = [];
    /** @type {string[]} */
    const args = ['-map', '0:a'];
    /** @type {string | null} */
    let tmp = null;
    const fields = [['title', tags.title], ['artist', tags.artist], ['album', tags.album], ['track', tags.track], ['date', tags.year]];
    if (coverPath && ['mp3', 'm4a', 'flac'].includes(ext)) {
      inputs.push('-i', coverPath);
      args.push('-map', '1:v', '-c:v', 'copy', '-disposition:v', 'attached_pic');
    } else if (keepOldCover && ['mp3', 'm4a', 'flac'].includes(ext)) {
      args.push('-map', '0:v?', '-c:v', 'copy');
    } else if (coverPath && ['opus', 'ogg'].includes(ext)) {
      const picture = audioTags.metadataBlockPicture({ mime: 'image/jpeg', data: await fs.promises.readFile(coverPath) });
      // ffmetadata escapes = ; # \ and newlines with a backslash
      tmp = path.join(os.tmpdir(), `uriel-tags-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`);
      await fs.promises.writeFile(tmp, `;FFMETADATA1\nMETADATA_BLOCK_PICTURE=${picture.replace(/[=;#\\\n]/g, (m) => '\\' + m)}\n`);
      inputs.push('-i', tmp);
      args.push('-map_metadata', '1');
    }
    // Ogg's tags are the audio stream's: set there, or the video's own title would stay
    const metaFlag = ext === 'opus' || ext === 'ogg' ? '-metadata:s:a:0' : '-metadata';
    for (const [k, v] of fields) if (v) args.push(metaFlag, `${k}=${v}`);
    if (ext === 'mp3') args.push('-id3v2_version', '3');
    return { inputs, args, tmp };
  }

  // the tags and cover put into a file yt-dlp saved: copied over, not re-encoded
  async function retagDownload(/** @type {string} */ file, /** @type {DownloadTags} */ tags, /** @type {string | null} */ coverPath) {
    const ffmpegBin = resolveBinary('ffmpeg');
    const ext = path.extname(file).slice(1).toLowerCase();
    if (!ffmpegBin || ext === 'wav') return;
    const t = await ffmpegTagArgs(ext, tags, coverPath, true);
    const tmpOut = `${file}.tagging.${ext}`;
    try {
      await runFfmpeg(ffmpegBin, ['-y', '-v', 'error', '-i', file, ...t.inputs, ...t.args, '-c:a', 'copy', tmpOut]);
      await fs.promises.rename(tmpOut, file);
    } catch (e) {
      // the song is there already: without the tags is better than not at all
      try { logger.error('Tagging a download failed: ' + file, e); } catch (_) {}
      try { await fs.promises.unlink(tmpOut); } catch (_) {}
    } finally {
      if (t.tmp) fs.promises.unlink(t.tmp).catch(() => {});
    }
  }

  function runFfmpeg(/** @type {string} */ bin, /** @type {string[]} */ args, /** @type {(p: import('child_process').ChildProcess) => void} */ onProc = () => {}) {
    return new Promise((/** @type {(value?: void) => void} */ resolve, reject) => {
      const proc = spawn(bin, args, { windowsHide: true });
      onProc(proc);
      proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with code ${code}`))));
      proc.on('error', reject);
    });
  }

  // how far each running yt-dlp download is, by song id, for the dialog's percentage (GET /api/download-progress)
  /** @type {Map<string, { stage: string, percent: number }>} */
  const downloadProgress = new Map();
  const PROGRESS_TEMPLATE = 'download:URIEL %(progress.downloaded_bytes)s %(progress.total_bytes,progress.total_bytes_estimate)s';
  // a line of yt-dlp's output: the download's percentage (from PROGRESS_TEMPLATE), 'convert' once it's working on
  // the file, or null
  function parseYtDlpProgress(/** @type {string} */ line) {
    const m = /^URIEL (\d+) (\d+(?:\.\d+)?)/.exec(line.trim());
    if (m) return Math.min(100, Math.round((Number(m[1]) / Number(m[2])) * 100));
    if (/^\[(ExtractAudio|EmbedThumbnail|Metadata|FFmpeg\w*)\]/.test(line.trim())) return 'convert';
    return null;
  }

  // what the app shows for a failed download: yt-dlp's stderr is long and full of URLs
  function downloadErrorText(/** @type {string} */ msg) {
    const m = String(msg || '');
    if (/\b429\b|too many requests|sign in to confirm|not a bot|\b403\b|forbidden/i.test(m)) return { refused: true, text: 'YouTube is refusing downloads right now. Try again in a while' };
    if (/confirm your age|age.restricted|inappropriate for some users/i.test(m)) return { refused: false, text: 'YouTube only shows this song to signed-in adults' };
    if (/private video|video unavailable|not available|has been removed|no longer available/i.test(m)) return { refused: false, text: "This song isn't available on YouTube any more" };
    if (/timed out/i.test(m)) return { refused: false, text: 'It took too long. Try again' };
    if (/no video results|no results|nothing found/i.test(m)) return { refused: false, text: "Couldn't find this song on YouTube" };
    const line = (m.split('\n').find((l) => /^ERROR:/.test(l)) || m.split('\n')[0] || 'Download failed').replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/, '');
    return { refused: false, text: line.length > 160 ? `${line.slice(0, 157)}...` : line };
  }

  // how long one download may take: 3 minutes used to cut off hour-long mixes on a slow line
  function ytdlpTimeoutFor(/** @type {number} */ duration) {
    return Math.min(60 * 60000, Math.max(180000, 120000 + 2000 * (Number(duration) || 0)));
  }

  async function handleDownload(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string} */ trackUrl, /** @type {string} */ title, /** @type {string} */ artist, format = 'mp3', quality = '0', /** @type {number | string | null} */ startParam = null, /** @type {number | string | null} */ endParam = null, /** @type {string | null} */ trackId = null, /** @type {string | null} */ streamUrlParam = null) {
    if (!trackUrl && (!title || !artist)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'missing track information' }));
    }
    // Cancel in the app closes the request: from then on nothing more is started for it (a killed run used to
    // look like a failure and start the fallback download, which nothing could stop)
    let clientGone = false;
    res.on('close', () => { if (!res.writableEnded) clientGone = true; });
    // the rest of what the app sends: platform, length, and album/track/year/cover for the tags
    const query = url.parse(req.url || '', true).query;
    const duration = Number(query.duration) || 0;
    // the same download asked for twice (Download all and a single download of that song) shares one run: it only
    // counts as cancelled once every request waiting for it is gone
    /** @type {(Promise<HttpOutcome> & { waiting?: number }) | null} */
    let downloadPromise = null;
    const abandoned = () => clientGone && !(downloadPromise && (downloadPromise.waiting || 0) > 0);

    let start = null;
    if (startParam !== null && startParam !== undefined && startParam !== '') {
      const n = typeof startParam === 'number' ? startParam : parseFloat(startParam);
      if (!isNaN(n)) start = Math.max(0, n);
    }
    let end = null;
    if (endParam !== null && endParam !== undefined && endParam !== '') {
      const n = typeof endParam === 'number' ? endParam : parseFloat(endParam);
      if (!isNaN(n)) end = Math.max(0, n);
    }

    const trimArgs = [];
    if (start !== null || end !== null) {
      const s = start !== null ? start : 0;
      trimArgs.push('--postprocessor-args', 'ffmpeg:-ss ' + s + (end ? ' -to ' + end : ''));
    }

    const downloadsDir = getDownloadsDir();

    const cleanTitle = sanitizeFilename(title || 'untitled');
    const cleanArtist = sanitizeFilename(artist || 'unknown artist');
    const validFormats = ['original', 'mp3', 'm4a', 'flac', 'opus', 'wav', 'ogg'];
    const safeFormat = String(format || '').toLowerCase();
    const ext = validFormats.includes(safeFormat) ? safeFormat : 'mp3';
    const safeQuality = /^\d+$/.test(String(quality)) ? String(quality) : '0';

    // a % in a title would be read by yt-dlp as a template field: %% writes a plain %
    const tplSafe = (/** @type {string} */ x) => String(x).replace(/%/g, '%%');

    let targetUrl = trackUrl;
    if (!isSafeMediaUrl(targetUrl) || targetUrl.includes('deezer.com') || youtubeSearchPageQuery(targetUrl)) {
      targetUrl = `ytsearch1:${cleanArtist} ${cleanTitle} official audio`;
    }

    let cleanId = cleanTrackId(trackId);
    if (!cleanId && targetUrl) {
      const vidMatch = String(targetUrl).match(/(?:v=|\/embed\/|\/watch\/|youtu\.be\/|\/v\/)([a-zA-Z0-9_-]{11})/);
      if (vidMatch) cleanId = cleanTrackId(vidMatch[1]);
    }

    // which song this is, for the downloads' file → song list (an album's song is asked for by its YouTube id)
    const songId = cleanTrackId(String(query.songId || '')) || cleanId;
    // "Artist - Title", or "Artist - Title (2)" when a different song is saved under that name already
    const fileBase = await downloadBase(`${cleanArtist} - ${cleanTitle}`, songId);
    const outFilename = `${fileBase}.${ext}`;
    const outPath = path.join(downloadsDir, outFilename);
    const tempTemplate = path.join(downloadsDir, `${tplSafe(fileBase)}.%(ext)s`);

    const downloadKey = JSON.stringify([cleanId || targetUrl, cleanArtist, cleanTitle, ext, safeQuality, start, end]);
    if (downloadInFlight.has(downloadKey)) {
      const shared = downloadInFlight.get(downloadKey);
      shared.waiting = (shared.waiting || 0) + 1;
      res.on('close', () => { if (!res.writableEnded) shared.waiting--; });
      const outcome = await shared;
      res.writeHead(outcome.status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(outcome.body));
    }

    /** @type {(value: HttpOutcome) => void} */
    let resolveDownload = () => {};
    downloadPromise = new Promise(resolve => { resolveDownload = resolve; });
    downloadInFlight.set(downloadKey, downloadPromise);
    /** @type {HttpOutcome | null} */
    let downloadOutcome = null;
    const sendDownloadResponse = (/** @type {number} */ status, /** @type {unknown} */ body) => {
      downloadOutcome = { status, body };
      resolveDownload(downloadOutcome);
      if (!res.writableEnded) {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      }
    };

    try {
    // Phones have no ffmpeg: fetch the song the way playback does (into the cache) and copy that file into
    // Downloads under its real extension. Before, the response named a .mp3 while an .aac was written, cached
    // songs were downloaded again, and a cancelled download kept running next to its retry.
    if (STREAM_VIA_CACHE) {
      const cacheId = cleanId || cleanTrackId(`dl_${crypto.createHash('sha1').update(`${cleanArtist}|${cleanTitle}`).digest('hex').slice(0, 12)}`);
      // a download the listener asked for runs at 'normal' priority: as 'background' a song that had failed once
      // (YouTube refusing a long "Download all", #29) was skipped without a try for the next minutes, so retrying
      // it failed at once. A retry (fresh=1) also forgets that failure.
      if (/[?&]fresh=1(&|$)/.test(req.url || '')) ytdlpQueue.forget(`dl:${cacheId}`);
      // the same routes as playback, not only YouTube's first answer: a song that plays could still fail to download
      // when YouTube refused the download but another upload or SoundCloud had it
      let cached = await findCachedFile(cacheId);
      let blocked = false;
      if (!cached) {
        const platform = String(query.platform || 'youtube');
        const ytTarget = youtubeExtractTarget(targetUrl, cacheId, platform);
        const skip = { aborted: false };
        res.on('close', () => {
          if (!abandoned()) return;
          skip.aborted = true;
          const proc = downloadProcs.get(cacheId);
          if (proc) { try { proc.kill(); } catch (e) {} }
        });
        try {
          await streamResolver.resolve({ id: cacheId, cleanId: cacheId, trackUrl: ytTarget.url, platform, title, artist, duration, meta: { title, artist }, youtube: ytTarget.youtube }, { reason: 'play', deadlineMs: ytdlpTimeoutFor(duration), signal: skip });
        } catch (e) { blocked = e instanceof ResolveError && e.code === 'blocked'; }
        cached = await findCachedFile(cacheId);
      }
      if (!cached) return sendDownloadResponse(blocked ? 429 : 500, { success: false, blocked, error: blocked ? STREAM_BLOCKED : "Couldn't get this song right now. Try again later, or another version from search" });
      await fs.promises.mkdir(downloadsDir, { recursive: true });
      const meta = metadataIndex()[cacheId] || {};
      const base = fileBase;
      if (phoneSaveDownload) {
        const stop = new AbortController();
        res.on('close', () => { if (abandoned()) stop.abort(); });
        const saved = await phoneSaveDownload({
          cached, dir: downloadsDir, base, format: String(query.format || 'original'), quality: safeQuality, duration,
          tags: { title, artist, album: String(query.album || ''), track: String(query.track || ''), year: String(query.year || '') },
          thumbnail: String(query.thumbnail || meta.thumbnail || ''),
          source: youtubeExtractTarget(targetUrl, cacheId, String(query.platform || 'youtube')).url, id: cacheId, signal: stop.signal,
        });
        downloadsIndex = null;
        rememberDownload(saved.filename, songId, String(query.thumbnail || meta.thumbnail || ''));
        return sendDownloadResponse(200, { success: true, filename: saved.filename, note: saved.note, directory: downloadsDir });
      }
      const savedName = `${base}${path.extname(cached)}`;
      await fs.promises.copyFile(cached, path.join(downloadsDir, savedName));
      downloadsIndex = null;
      rememberDownload(savedName, songId, String(query.thumbnail || meta.thumbnail || ''));
      return sendDownloadResponse(200, { success: true, filename: savedName, directory: downloadsDir });
    }
    const tags = { title: title || cleanTitle, artist: artist || cleanArtist, album: String(query.album || ''), track: String(query.track || ''), year: String(query.year || '') };
    // the cover: the song's thumbnail, kept with the cache's (THUMBNAILS_DIR)
    const coverPath = cleanId ? await cacheThumbnailToDisk(cleanId, String(query.thumbnail || (metadataIndex()[cleanId] || {}).thumbnail || '')) : null;
    // Original is YouTube's own file: the cache can hold a re-encoded copy (cache-copy.js), so it isn't used
    const cachedFile = cleanId && ext !== 'original' ? await findCachedFile(cleanId) : null;
    if (cachedFile) {
      const ffmpegBin = resolveBinary('ffmpeg');
      if (ffmpegBin) {
        /** @type {Record<string, string>} */
        const bitrateMap = { '0': '320k', '2': '256k', '4': '192k', '5': '128k' };
        const bitrate = bitrateMap[safeQuality] || '320k';
        const ffmpegArgs = ['-y'];
        if (start !== null) ffmpegArgs.push('-ss', String(start));
        if (end !== null) ffmpegArgs.push('-to', String(end));
        ffmpegArgs.push('-i', cachedFile);
        const tagArgs = await ffmpegTagArgs(ext, tags, coverPath);
        ffmpegArgs.push(...tagArgs.inputs, ...tagArgs.args);
        if (['mp3', 'm4a', 'opus', 'ogg'].includes(ext)) {
          ffmpegArgs.push('-b:a', bitrate);
        }
        ffmpegArgs.push(outPath);

        /** @type {import('child_process').ChildProcess | null} */
        let ffmpegProc = null;
        res.on('close', () => {
          if (abandoned() && ffmpegProc) {
            try { ffmpegProc.kill('SIGKILL'); } catch (_) {}
            try { fs.unlinkSync(outPath); } catch (_) {}
          }
        });
        // cancelled while the cached file and ffmpeg were being looked up: the close above has already passed
        if (abandoned()) return;

        try {
          await runFfmpeg(ffmpegBin, ffmpegArgs, (p) => { ffmpegProc = p; }).finally(() => { if (tagArgs.tmp) fs.promises.unlink(tagArgs.tmp).catch(() => {}); });
          downloadsIndex = null;
          rememberDownload(outFilename, songId);
          return sendDownloadResponse(200, {
            success: true,
            filename: outFilename,
            directory: downloadsDir
          });
        } catch (cachedErr) {
          try { await fs.promises.unlink(outPath); } catch (_) {}
          if (abandoned()) return;
        }
      }
    }

    const beforeFiles = new Set(await fs.promises.readdir(downloadsDir).catch(() => []));
    /** @type {import('child_process').ChildProcess | null} */
    let child = null;

    async function cleanupPartial() {
      try {
        const files = await fs.promises.readdir(downloadsDir);
        const prefix = `${fileBase}.`;
        for (const f of files) {
          if (beforeFiles.has(f)) continue;
          if (!f.startsWith(prefix)) continue;
          const lower = f.toLowerCase();
          if (
            lower.endsWith('.part') ||
            lower.endsWith('.ytdl') ||
            lower.endsWith('.temp') ||
            f === outFilename ||
            !res.writableEnded
          ) {
            try { await fs.promises.unlink(path.join(downloadsDir, f)); } catch (_) {}
          }
        }
      } catch (_) {}
    }

    res.on('close', () => {
      if (abandoned() && child) {
        try { child.kill('SIGKILL'); } catch (e) {}
        cleanupPartial();
      }
    });
    // a run that was still waiting in the yt-dlp queue when the app cancelled is stopped as soon as it starts
    const progressId = cleanId || '';
    const onChild = (/** @type {import('child_process').ChildProcess} */ c) => {
      child = c;
      if (abandoned()) { try { c.kill('SIGKILL'); } catch (e) {} }
      if (!progressId || !c.stdout) return;
      let rest = '';
      c.stdout.on('data', (/** @type {Buffer} */ d) => {
        const lines = (rest + d.toString()).split('\n');
        rest = lines.pop() || '';
        for (const line of lines) {
          const p = parseYtDlpProgress(line);
          if (p === 'convert') downloadProgress.set(progressId, { stage: 'convert', percent: 100 });
          else if (p !== null) downloadProgress.set(progressId, { stage: 'download', percent: p });
        }
      });
    };

    const baseName = fileBase;
    const videoId = cleanId;

    const coverFormats = ['original', 'mp3', 'm4a', 'flac', 'opus', 'ogg'];
    const canCarryCover = coverFormats.includes(ext);

    if (targetUrl.startsWith('ytsearch1:') && duration > 0) {
      const found = await directYoutubeSearch(`${cleanArtist} ${cleanTitle}`).catch(() => []);
      targetUrl = pickByLength(found || [], cleanTitle, duration) || targetUrl;
    }

    // Original: the audio YouTube sends, taken out of the video file without re-encoding (Opus or AAC)
    const formatArgs = ext === 'original' ? ['--audio-format', 'best'] : ['--audio-format', ext, '--audio-quality', safeQuality];
    // with Original the extension is only known afterwards: the new "Artist - Title.*" audio file
    const savedName = async () => {
      if (ext !== 'original') return outFilename;
      const files = await fs.promises.readdir(downloadsDir).catch(() => /** @type {string[]} */ ([]));
      const audio = files.filter((f) => f.startsWith(`${baseName}.`) && /\.(opus|m4a|ogg|mp3|aac|flac|webm)$/i.test(f));
      return audio.find((f) => !beforeFiles.has(f)) || audio[0] || outFilename;
    };
    // the file yt-dlp saved gets the app's title, artist, album and cover (yt-dlp's are the video's)
    const finishSaved = async () => {
      const name = await savedName();
      await cleanupDownloadArtifacts(downloadsDir, beforeFiles, baseName, videoId, path.extname(name).slice(1), true);
      await retagDownload(path.join(downloadsDir, name), tags, coverPath);
      downloadsIndex = null;
      rememberDownload(name, songId);
      return name;
    };

    const args = [
      '--no-playlist',
      '--no-warnings',
      '-x',
      ...formatArgs,
      '--embed-metadata',
      '--newline', '--progress-template', PROGRESS_TEMPLATE,
      '-o', tempTemplate,
      '--extractor-args', 'youtube:player_client=default,android',
    ];
    if (canCarryCover) {
      args.push('--embed-thumbnail', '--convert-thumbnails', 'jpg');
    }
    if (trimArgs.length) {
      args.push(...trimArgs);
    }
    args.push('--', targetUrl);

    try {
      await executeYtDlp(args, ytdlpTimeoutFor(duration), { onChild, reason: 'download' });
      const name = await finishSaved();
      sendDownloadResponse(200, {
        success: true,
        filename: name,
        directory: downloadsDir
      });
    } catch (err) {
      try { logger.error('Download primary failed: ' + (title || trackUrl), err); } catch (_) {}
      if (res.writableEnded) {
        sendDownloadResponse(500, { success: false, error: errMessage(err) });
        return;
      }
      if (abandoned()) {
        await cleanupPartial();
        return;
      }
      try {
        const fallbackArgs = [
          '--no-playlist',
          '--no-warnings',
          '-x',
          ...formatArgs,
          '--embed-metadata',
          '--newline', '--progress-template', PROGRESS_TEMPLATE,
          '-o', tempTemplate,
        ];
        if (canCarryCover) {
          fallbackArgs.push('--embed-thumbnail', '--convert-thumbnails', 'jpg');
        }
        if (trimArgs.length) {
          fallbackArgs.push(...trimArgs);
        }
        fallbackArgs.push('--', targetUrl);

        await executeYtDlp(fallbackArgs, ytdlpTimeoutFor(duration), { onChild, reason: 'download-fallback' });
        const name = await finishSaved();
        sendDownloadResponse(200, {
          success: true,
          filename: name,
          directory: downloadsDir
        });
      } catch (e2) {
        await cleanupDownloadArtifacts(downloadsDir, beforeFiles, baseName, videoId, ext, false);
        const why = (e2 instanceof Error && e2.message) || errMessage(err);
        try { logger.error('Download failure: ' + (title || trackUrl) + ' (' + why + ')', e2); } catch (_) {}
        const short = downloadErrorText(why);
        // 429 lets the app's batch wait before the next try instead of hammering YouTube
        sendDownloadResponse(short.refused ? 429 : 500, { success: false, blocked: short.refused, error: short.text });
      }
    }
    } finally {
      if (cleanId) downloadProgress.delete(cleanId);
      if (downloadInFlight.get(downloadKey) === downloadPromise) {
        downloadInFlight.delete(downloadKey);
      }
      if (!downloadOutcome) {
        resolveDownload({ status: 500, body: { success: false, error: 'Download ended without a result' } });
      }
    }
  }

  async function handleEncode(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const title = parsedUrl.query.title || 'untitled';
    const artist = parsedUrl.query.artist || 'unknown artist';
    const format = parsedUrl.query.format || 'mp3';
    const quality = parsedUrl.query.quality || '0';

    const validFormats = ['mp3', 'm4a', 'flac', 'opus', 'wav', 'ogg'];
    const safeFormat = String(format || '').toLowerCase();
    const ext = validFormats.includes(safeFormat) ? safeFormat : 'mp3';
    /** @type {Record<string, string>} */
    const bitrateMap = {
      '0': '320k',
      '2': '256k',
      '4': '192k',
      '5': '128k',
    };
    const bitrate = bitrateMap[String(quality)] || '320k';

    const downloadsDir = getDownloadsDir();
    const tmpDir = path.join(downloadsDir, '.tmp');
    if (!fs.existsSync(tmpDir)) {
      try { await fs.promises.mkdir(tmpDir, { recursive: true }); } catch (e) { logger.warnOnce(`mkdir-${tmpDir}`, `Couldn't make the download work folder ${tmpDir}`, e); }
    }
    const cleanTitle = sanitizeFilename(title);
    const cleanArtist = sanitizeFilename(artist);
    const outFilename = `${cleanArtist} - ${cleanTitle}.${ext}`;
    const outPath = path.join(downloadsDir, outFilename);

    const renderTempName = 'render_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8) + '.wav';
    const renderTempPath = path.join(tmpDir, renderTempName);

    const MAX_BODY_SIZE = 500 * 1024 * 1024;
    let receivedBytes = 0;
    let aborted = false;

    const fileWriteStream = fs.createWriteStream(renderTempPath);

    try {
      await new Promise((/** @type {(value?: void) => void} */ resolve, reject) => {
        req.on('data', (/** @type {Buffer} */ chunk) => {
          receivedBytes += chunk.length;
          if (receivedBytes > MAX_BODY_SIZE) {
            aborted = true;
            try { req.destroy(new Error('Payload too large')); } catch (_) {}
            try { fileWriteStream.destroy(); } catch (_) {}
            try { fs.unlinkSync(renderTempPath); } catch (_) {}
            if (!res.writableEnded) {
              res.writeHead(413, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'WAV exceeds 500MB limit' }));
            }
            reject(new Error('Payload too large'));
            return;
          }
          fileWriteStream.write(chunk);
        });
        req.on('end', () => {
          fileWriteStream.end(() => resolve());
        });
        req.on('error', (err) => {
          try { fs.unlinkSync(renderTempPath); } catch (_) {}
          reject(err);
        });
        fileWriteStream.on('error', err => {
          try { fs.unlinkSync(renderTempPath); } catch (_) {}
          reject(err);
        });
      });
    } catch (readErr) {
      if (aborted) return;
      try { fs.unlinkSync(renderTempPath); } catch (_) {}
      if (!res.writableEnded) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: (readErr instanceof Error && readErr.message) || 'Failed to read audio body' }));
      }
      return;
    }

    const ffmpegBin = resolveBinary('ffmpeg');
    if (!ffmpegBin) {
      try { await fs.promises.unlink(renderTempPath); } catch (_) {}
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'ffmpeg not found' }));
      }
      return;
    }

    /** @type {import('child_process').ChildProcess | null} */
    let ffmpegProc = null;
    res.on('close', () => {
      if (!res.writableEnded && ffmpegProc) {
        try { ffmpegProc.kill('SIGKILL'); } catch (_) {}
        try { fs.unlinkSync(renderTempPath); } catch (_) {}
        try { fs.unlinkSync(outPath); } catch (_) {}
      }
    });

    const q = parsedUrl.query;
    const coverPath = q.id ? await cacheThumbnailToDisk(cleanTrackId(q.id), q.thumbnail || '') : null;
    const tagArgs = await ffmpegTagArgs(ext, { title, artist, album: q.album, track: q.track, year: q.year }, coverPath);
    const ffmpegArgs = ['-y', '-i', renderTempPath, ...tagArgs.inputs, ...tagArgs.args];
    if (['mp3', 'm4a', 'opus', 'ogg'].includes(ext)) {
      ffmpegArgs.push('-b:a', bitrate);
    }
    ffmpegArgs.push(outPath);

    try {
      await runFfmpeg(ffmpegBin, ffmpegArgs, (p) => { ffmpegProc = p; }).finally(() => { if (tagArgs.tmp) fs.promises.unlink(tagArgs.tmp).catch(() => {}); });

      downloadsIndex = null;
      if (!res.writableEnded) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          filename: outFilename,
          directory: downloadsDir
        }));
      }
    } catch (err) {
      const why = err instanceof Error ? err.message : '';
      try { logger.error('Encode failure: ' + title + ' (' + why + ')', err); } catch (_) {}
      try { await fs.promises.unlink(outPath); } catch (_) {}
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: why || 'Encoding failed' }));
      }
    } finally {
      try { await fs.promises.unlink(renderTempPath); } catch (_) {}
    }
  }

  async function routeDownload(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const trackUrl = parsedUrl.query.url || '';
    const trackId = parsedUrl.query.id || '';
    const streamUrl = parsedUrl.query.streamUrl || '';
    const title = parsedUrl.query.title || '';
    const artist = parsedUrl.query.artist || '';
    const format = parsedUrl.query.format || 'mp3';
    const quality = parsedUrl.query.quality || '0';
    let start = null;
    if (parsedUrl.query.start !== undefined && parsedUrl.query.start !== '') {
      const n = parseFloat(parsedUrl.query.start);
      if (!isNaN(n)) start = Math.max(0, n);
    }
    let end = null;
    if (parsedUrl.query.end !== undefined && parsedUrl.query.end !== '') {
      const n = parseFloat(parsedUrl.query.end);
      if (!isNaN(n)) end = Math.max(0, n);
    }
    return handleDownload(req, res, trackUrl, title, artist, format, quality, start, end, trackId, streamUrl);
  }

  async function routeEncode(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    return handleEncode(req, res, parsedUrl);
  }

  // which songs of a list are on this device already (a downloaded file, or the offline cache): the album
  // page's Download button (#19) skips them and says so
  async function routeDownloadProgress(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(downloadProgress.get(cleanTrackId(String(parsedUrl.query.id || ''))) || {}));
  }

  async function routeDownloadedStatus(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    let body = '';
    req.on('data', (/** @type {Buffer} */ chunk) => { if (res.writableEnded) return; body += chunk; if (body.length > MAX_BODY_BYTES) { body = ''; req.removeAllListeners('data'); req.removeAllListeners('end'); res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'payload too large' })); req.resume(); } });
    req.on('end', async () => {
      const payload = safeJsonParse(body, {});
      const tracks = (Array.isArray(payload.tracks) ? payload.tracks : []).slice(0, 500);
      try {
        const downloaded = await Promise.all(tracks.map(async (/** @type {Partial<UrielTrack> | null} */ t) => {
          if (!t || typeof t !== 'object') return false;
          const title = typeof t.title === 'string' ? t.title : '';
          const artist = typeof t.artist === 'string' ? t.artist : '';
          if (await isDownloaded(title, artist, cleanTrackId(typeof t.id === 'string' ? t.id : ''))) return true;
          // the same song already on the device (Music folder, phone library) is not downloaded again either
          if (findLocalSong(title, artist, t.duration)) return true;
          // "Download all" (#29) only skips songs that are in the Downloads folder, not ones merely cached
          if (payload.filesOnly) return false;
          const id = cleanTrackId(typeof t.id === 'string' ? t.id : '');
          return !!(id && await findCachedFile(id));
        }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, downloaded, localVersion: localSongsVersionNow() }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: errMessage(e) }));
      }
    });
    return;
  }

  async function routeDownloadedTrack(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const name = parsedUrl.query.name || '';
    return handleDownloadedTrack(req, res, name);
  }

  return {
    routes: [
      { path: '/api/download', handle: routeDownload },
      { path: '/api/encode', method: 'POST', handle: routeEncode },
      { path: '/api/download-progress', handle: routeDownloadProgress },
      { path: '/api/downloaded-status', method: 'POST', handle: routeDownloadedStatus },
      { path: '/api/downloaded-track', handle: routeDownloadedTrack },
    ],
    buildDownloadsIndex, downloadBase, downloadErrorText, downloadIds, downloadedCover, findDownloadedFile, getDownloadsDir, isDownloaded, parseYtDlpProgress, rememberDownload, retagDownload, ytdlpTimeoutFor,
  };
};
