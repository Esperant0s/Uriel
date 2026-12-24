// @ts-check
require('./legacy-env');
const http = require('http');
const https = require('https');
const url = require('url');
const fs = require('fs');
const path = require('path');
const os = require('os');
const childProcs = require('./child-procs');
/** @param {string} command @param {readonly string[]} args @param {import('child_process').SpawnOptionsWithoutStdio} options */
const spawn = (command, args, options) => childProcs.track(require('child_process').spawn(command, args, options));
const dns = require('dns');
const net = require('net');

const PORT = 38472;
const { DATA_DIR, CACHE_DIR, CUSTOM_LYRICS_DIR, LYRICS_DIR, THUMBNAILS_DIR, METADATA_PATH, LIBRARY_DIR, LIBRARY_PATH, ytDlpCommand, resolveDownloadDir, resolveBinary } = require('../desktop/platform');
// iOS can't hand a cross-origin stream to Web Audio, so it plays everything from the disk cache.
const STREAM_VIA_CACHE = !!/** @type {{ STREAM_VIA_CACHE?: boolean }} */ (require('../desktop/platform')).STREAM_VIA_CACHE;
// Android: a song plays while its player downloads it (mobile/live-song.ts)
const phoneLiveStream = /** @type {{ liveStream?: (target: string, id: string) => Promise<{ url: string, saved: Promise<number> } | null> }} */ (require('../desktop/platform')).liveStream;
// phones only: writes a downloaded song in the chosen format with its tags (mobile/save-download.ts)
/** @type {((o: { cached: string, dir: string, base: string, format: string, quality: string, duration: number, tags: import('./audio-tags').Tags, thumbnail?: string, source: string, id: string, signal?: AbortSignal }) => Promise<{ filename: string, note?: string }>) | undefined} */
const phoneSaveDownload = /** @type {{ saveDownload?: any }} */ (require('../desktop/platform')).saveDownload;
const logger = require('../desktop/logger');
const { getSystemAudioOutputInfo } = require('../desktop/audio-output');
const deviceLibrary = require('./device-library');
const diskCache = require('./disk-cache');
const ytFast = require('./yt-fast');
const { createRouteTable } = require('./route-table');
/** @typedef {import('./route-table').RequestUrl} RequestUrl */
// request headers yt-dlp would use for each media URL it resolved (#17), for the audio proxy
const streamHeaders = new Map();
function rememberStreamHeaders(/** @type {string | null | undefined} */ url, /** @type {Record<string, string> | undefined} */ headers) {
  if (!url || !headers) return;
  streamHeaders.delete(url);
  streamHeaders.set(url, headers);
  while (streamHeaders.size > 200) streamHeaders.delete(streamHeaders.keys().next().value);
}
// The fast way to a YouTube stream (yt-fast.js, one API request instead of a yt-dlp run); null when
// YouTube doesn't give this song out that way, and the caller then asks yt-dlp
// YouTube asking yt-dlp to "confirm you're not a bot": it asks that for every video from this address for a while
// (every player client gets the same answer), so the other yt-dlp YouTube tries are skipped until then and a song
// goes straight to the fast lookup and the fallbacks. Before, a blocked song tried yt-dlp three more times and
// failed only after ~30 seconds.
// (the pause lives in the shared health board of stream-resolver.js: 'youtube-ytdlp', 'youtube-fast', 'soundcloud')
const YT_BOT_RE = /confirm you.?re not a bot/i;
const { createHealth, createResolver, ResolveError } = require('./stream-resolver');
const streamHealth = createHealth();
// an error's message, or the thing itself when it isn't an error (yt-dlp runs reject with their stderr text)
const errMessage = (/** @type {unknown} */ e) => String((e && /** @type {{ message?: unknown }} */ (e).message) || e);
const isStreamBlock = (/** @type {unknown} */ e) => !!e && (YT_BOT_RE.test(errMessage(e)) || /HTTP Error 429/.test(errMessage(e)));

async function fastYouTubeStream(/** @type {string} */ trackUrl, /** @type {string | null} */ id, probe = true) {
  const vid = ytFast.videoId(id) || ytFast.videoId(trackUrl);
  if (!vid || ytdlp.proxy()) return null;
  const started = Date.now();
  try {
    const r = await ytFast.lookup(vid, { probe });
    if (YTDLP_DEBUG) logger.log('info', `yt-fast ${vid}: ${r ? 'itag ' + r.itag : 'no stream'} in ${Date.now() - started} ms`);
    if (!r) return null;
    rememberStreamHeaders(r.url, r.headers);
    return r.url;
  } catch (e) {
    if (YTDLP_DEBUG) logger.log('info', `yt-fast ${vid} failed: ${errMessage(e)}`);
    return null;
  }
}

// URIEL_DEBUG_YTDLP=1 logs every yt-dlp run with its reason and arguments
const YTDLP_DEBUG = !!process.env.URIEL_DEBUG_YTDLP;
const AUDIO_PROXY_DEBUG = YTDLP_DEBUG || process.env.URIEL_DEBUG === '1';

// every yt-dlp run, with the YouTube sign-in and the proxy (Settings): ytdlp-runner.js
const ytdlp = require('./ytdlp-runner').createYtDlpRunner({ spawn, command: ytDlpCommand, logger, debug: YTDLP_DEBUG, onSignedIn: () => streamHealth.reset('youtube-ytdlp') });
const { executeYtDlp, spawnYtDlp, lowerPriority, withCookies: withYtDlpCookies, setCookies: setYtDlpCookies, setProxy: setOutProxy } = ytdlp;
const ytdlpQueue = ytdlp.queue;

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const SAFE_MEDIA_URL = /^https?:\/\//i;

function isSafeMediaUrl(/** @type {unknown} */ value) {
  return typeof value === 'string' && SAFE_MEDIA_URL.test(value);
}

function ipv4IsPrivate(/** @type {number} */ a, /** @type {number} */ b) {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIp(/** @type {string} */ address) {
  const kind = net.isIP(address);
  if (kind === 4) {
    const p = address.split('.').map(Number);
    return ipv4IsPrivate(p[0], p[1]);
  }
  if (kind === 6) {
    const w = ipv6Words(address);
    if (!w) return true;
    const zeros = (/** @type {number} */ from, /** @type {number} */ to) => w.slice(from, to).every((x) => x === 0);
    if (zeros(0, 8)) return true; // ::
    if (zeros(0, 7) && w[7] === 1) return true; // ::1
    if ((w[0] & 0xffc0) === 0xfe80) return true; // link-local
    if ((w[0] & 0xfe00) === 0xfc00) return true; // unique local
    if ((w[0] & 0xff00) === 0xff00) return true; // multicast
    // forms that carry an IPv4 address: ::ffff:a.b.c.d (also written ::ffff:7f00:1), ::a.b.c.d, NAT64 64:ff9b::/96,
    // 6to4 2002:AABB:CCDD::. new URL() normalises [::ffff:127.0.0.1] to [::ffff:7f00:1], which used to pass as public.
    const v4 = (/** @type {number} */ hi) => ipv4IsPrivate(hi >> 8, hi & 255);
    if (zeros(0, 5) && (w[5] === 0xffff || w[5] === 0)) return v4(w[6]);
    if (w[0] === 0x64 && w[1] === 0xff9b && zeros(2, 6)) return v4(w[6]);
    if (w[0] === 0x2002) return v4(w[1]);
    return false;
  }
  return true;
}

// "::ffff:7f00:1" or "::ffff:127.0.0.1" -> eight 16-bit numbers, or null
function ipv6Words(/** @type {string} */ address) {
  let a = String(address).toLowerCase().replace(/%.*$/, '');
  const dotted = a.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (dotted) {
    const b = dotted.slice(2).map(Number);
    if (b.some((n) => n > 255)) return null;
    a = `${dotted[1]}${((b[0] << 8) | b[1]).toString(16)}:${((b[2] << 8) | b[3]).toString(16)}`;
  }
  const halves = a.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const words = [...head, ...new Array(fill).fill('0'), ...tail].map((x) => parseInt(x, 16));
  return words.length === 8 && words.every((x) => Number.isInteger(x) && x >= 0 && x <= 0xffff) ? words : null;
}

function normalizeNumericHost(/** @type {string} */ h) {
  if (/^\d+$/.test(h) && h.length < 11) {
    const n = Number(h);
    if (n >= 0 && n <= 0xffffffff) {
      return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
    }
  }
  const hex = h.match(/^0x([0-9a-f]+)$/);
  if (hex) {
    const n = parseInt(hex[1], 16);
    if (n >= 0 && n <= 0xffffffff) {
      return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
    }
  }
  return null;
}

// The address to connect to for a public host, or null when the host is (or resolves to) anything private.
async function publicAddressOf(/** @type {string | null | undefined} */ hostname) {
  let host = (hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return null;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null;
  const numeric = normalizeNumericHost(host);
  if (numeric) host = numeric;
  if (net.isIP(host)) return isPrivateIp(host) ? null : { address: host, family: net.isIP(host) };
  try {
    const addrs = await dns.promises.lookup(host, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) return null;
    return addrs[0];
  } catch (e) {
    return null;
  }
}

function streamFileToResponse(/** @type {import('fs').ReadStream} */ stream, /** @type {import('http').ServerResponse} */ res) {
  stream.on('error', () => {
    if (!res.headersSent) {
      try { res.writeHead(500); } catch (e) {}
      try { res.end('Error reading file'); } catch (e) {}
    } else {
      // the headers already promised a Content-Length: ending normally would leave the client waiting for it
      try { res.destroy(); } catch (e) {}
    }
    try { stream.destroy(); } catch (e) {}
  });
  res.on('close', () => { try { stream.destroy(); } catch (e) {} });
  stream.pipe(res);
}

// Serves an audio file with HTTP Range support. An end past the file is clamped (a Content-Length larger
// than the bytes sent leaves the player waiting forever) and an unsatisfiable range gets a 416.
function sendFileWithRange(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string} */ filePath, /** @type {number} */ fileSize, /** @type {string} */ contentType) {
  const range = req.headers.range;
  if (!range || !/^bytes=/i.test(range)) {
    res.writeHead(200, { 'Content-Length': fileSize, 'Content-Type': contentType, 'Accept-Ranges': 'bytes' });
    return streamFileToResponse(fs.createReadStream(filePath), res);
  }
  const m = /^bytes=\s*(\d*)\s*-\s*(\d*)/i.exec(range);
  let start = m && m[1] ? Number(m[1]) : NaN;
  let end = m && m[2] ? Number(m[2]) : fileSize - 1;
  if (m && !m[1] && m[2]) { // "bytes=-500": the last 500 bytes
    start = Math.max(0, fileSize - Number(m[2]));
    end = fileSize - 1;
  }
  end = Math.min(end, fileSize - 1);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= fileSize) {
    res.writeHead(416, { 'Content-Range': `bytes */${fileSize}`, 'Accept-Ranges': 'bytes' });
    return res.end();
  }
  res.writeHead(206, {
    'Content-Range': `bytes ${start}-${end}/${fileSize}`,
    'Accept-Ranges': 'bytes',
    'Content-Length': (end - start) + 1,
    'Content-Type': contentType,
  });
  streamFileToResponse(fs.createReadStream(filePath, { start, end }), res);
}

const hasOwn = (/** @type {object} */ obj, /** @type {string} */ key) => Object.prototype.hasOwnProperty.call(obj, key);

// The in-memory caches live as long as the app does; past `max` entries the oldest go first.
function trimCache(/** @type {Map<unknown, unknown> | Set<unknown>} */ map, /** @type {number} */ max) {
  while (map.size > max) map.delete(map.keys().next().value);
}

// A bare fetch() waits up to five minutes on a server that stops answering.
function fetchWithTimeout(/** @type {string | URL} */ target, /** @type {RequestInit} */ options = {}, timeoutMs = 15000) {
  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined;
  const go = ytdlp.proxy() && globalThis.urielSessionFetch ? globalThis.urielSessionFetch : fetch;
  return go(target, signal ? { ...options, signal } : options);
}

// fetch() follows redirects on its own, so a public URL could bounce the server into the local network before
// anything checked where it landed. This follows them by hand and checks every hop; null when one is private.
async function fetchPublic(/** @type {string | URL} */ target, /** @type {RequestInit} */ options = {}, timeoutMs = 15000, hops = 5) {
  let url = String(target);
  for (let i = 0; i <= hops; i++) {
    let u;
    try { u = new URL(url); } catch (e) { return null; }
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !(await publicAddressOf(u.hostname))) return null;
    const r = await fetchWithTimeout(u.href, { ...options, redirect: 'manual' }, timeoutMs);
    const location = r.status >= 300 && r.status < 400 && r.headers.get('location');
    if (!location) return r;
    try { await r.body?.cancel(); } catch (e) {}
    url = new URL(location, u).href;
  }
  return null;
}

// a response body up to max bytes, or null beyond that: Content-Length can be missing (chunked) or wrong, and
// arrayBuffer() would hold an endless body in memory until the timeout
async function readCapped(/** @type {Response} */ res, /** @type {number} */ max) {
  if (Number(res.headers.get('content-length')) > max) { try { await res.body?.cancel(); } catch (e) {} return null; }
  const reader = /** @type {ReadableStream<Uint8Array>} */ (res.body).getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { try { await reader.cancel(); } catch (e) {} return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
if (!fs.existsSync(CUSTOM_LYRICS_DIR)) fs.mkdirSync(CUSTOM_LYRICS_DIR, { recursive: true });
if (!fs.existsSync(LYRICS_DIR)) fs.mkdirSync(LYRICS_DIR, { recursive: true });
if (!fs.existsSync(THUMBNAILS_DIR)) fs.mkdirSync(THUMBNAILS_DIR, { recursive: true });
if (!fs.existsSync(LIBRARY_DIR)) fs.mkdirSync(LIBRARY_DIR, { recursive: true });

// library.json and metadata.json used to be rewritten in place: a crash halfway left half a file, the next
// start read that as empty and the next save wiped the index. On desktop the new file is written beside the
// old one and swapped in. Phones keep the plain write (their file store's rename onto an existing file is
// not something to rely on); there the write goes through an in-memory copy first anyway.
const SWAP_WRITES = !(process.versions && process.versions.mobile);

function writeJsonFile(/** @type {string} */ file, /** @type {unknown} */ value) {
  const text = JSON.stringify(value, null, 2);
  if (!SWAP_WRITES) return fs.writeFileSync(file, text, 'utf-8');
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf-8');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    // Windows refuses the swap while something (a virus scanner) holds the file: write it directly
    fs.writeFileSync(file, text, 'utf-8');
    try { fs.unlinkSync(tmp); } catch (_) {}
  }
}

function readJsonFile(/** @type {string} */ file) {
  if (!fs.existsSync(file)) return {};
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (e) {
    // move the unreadable file aside (once): the next save would otherwise overwrite the only copy
    try { fs.renameSync(file, `${file}.broken-${Date.now()}`); } catch (e) { logger.warnOnce(`set-aside-${file}`, `Couldn't set aside the unreadable ${path.basename(file)}`, e); }
    return {};
  }
}

// what yt-dlp's JSON output (one video, or one entry of a flat search) gives, the fields read here
/** @typedef {{ id?: string, title?: string, uploader?: string, channel?: string, channel_id?: string, artist?: string, artists?: string[], creator?: string, track?: string, duration?: number, live_status?: string, thumbnails?: { url?: string }[], thumbnail?: string, webpage_url?: string, url?: string, playable?: boolean, entries?: YtDlpEntry[], _artist?: string, [field: string]: unknown }} YtDlpEntry */
// JSON from a site's own pages or private api (YouTube's innertube, Spotify's pathfinder and embed page): big,
// undocumented and it changes often, so it isn't typed; the parsers check every step with && or ?. instead
/** @typedef {any} PageJson */
// a Deezer api track or artist, the fields read here
/** @typedef {{ id?: number | string, title?: string, title_short?: string, name?: string, duration?: number, artist?: { name?: string }, album?: { title?: string, cover_xl?: string, cover_big?: string, cover_medium?: string }, picture_big?: string, picture_medium?: string, track_position?: number, disk_number?: number, explicit_lyrics?: boolean, explicit_content_lyrics?: number, [field: string]: unknown }} DeezerItem */
// an iTunes search or lookup result (a song, an album or an artist), the fields read here
/** @typedef {{ wrapperType?: string, collectionId?: number, collectionName?: string, artistId?: number, artistName?: string, releaseDate?: string, trackCount?: number, artworkUrl100?: string, trackName?: string, trackTimeMillis?: number, trackNumber?: number, discNumber?: number, trackExplicitness?: string }} ItunesItem */
// one song of an album page
/** @typedef {{ no: number, disc: number, title: string, artist: string, durationMs: number, isExplicit?: boolean }} AlbumTrack */
// a song some source suggests for the For you mixes and the radio: what it found, and how sure it is (match)
/** @typedef {Partial<UrielTrack> & { match?: number, source?: string, seedWeight?: number, playable?: boolean }} RecCandidate */
// what the server knows of the listener's taste (topArtists comes from the page as names or { name })
/** @typedef {{ topArtists?: (string | { name: string })[], dominantScript?: string, typicalDuration?: number, trackCount?: number }} ListenProfile */
// a JSON answer of a route, kept so a second request for the same thing can get it too
/** @typedef {{ status: number, body: unknown }} HttpOutcome */
// The library and the offline songs (library.json, device-music.json, metadata.json and the cache limit) have one
// owner, library-state.js: everything here and in the route modules goes through it.
/** @typedef {import('./library-state').CachedTrackMeta} CachedTrackMeta */
/** @typedef {import('./library-state').LibrarySong} LibrarySong */
const library = require('./library-state')({ METADATA_PATH, LIBRARY_PATH, LIBRARY_DIR, DEVICE_MUSIC_PATH: path.join(DATA_DIR, 'device-music.json'), CACHE_DIR, THUMBNAILS_DIR, findCachedFile, logger, readJsonFile, writeJsonFile });
const { saveTrackMetadata, findCachedSong, enforceCacheLimit, libraryItem, findLocalSong, libraryFilePath, setDeviceSongs } = library;

const streamUrlCache = new Map();
const lyricsCache = new Map();
const downloadingSet = new Set();
const downloadingPromises = new Map(); // cleanId -> promise of the running download, so callers can wait on it
const prefetchingSet = new Set();
const downloadInFlight = new Map();
const downloadProcs = new Map(); // cleanId -> the yt-dlp process caching it (phones cancel it on skip)

let currentAppState = {};
const sseClients = new Set();

function broadcastSSE(/** @type {unknown} */ data) {
  const msg = `data: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(msg);
    } catch (e) {
      sseClients.delete(client);
    }
  }
}

function cleanTrackId(/** @type {string | null | undefined} */ id) {
  return (id || '').replace(/[^a-zA-Z0-9_-]/g, '_');
}

// YouTube Music tracks (platform 'ytmusic', music.youtube.com URLs) are the same videos as on youtube.com.
// Given to yt-dlp as music.youtube.com links without our player clients they hit YouTube Music's web client,
// whose media URLs answer "HTTP Error 403: Forbidden" on many desktops (#18). Extract every YouTube-family
// track from a plain youtube.com watch URL with the same clients the YouTube source uses.
// web_embedded answers fastest and needs no login (Riff 44); android, which needs no JavaScript challenge,
// covers videos that can't be embedded
const YT_PLAYER_CLIENTS = 'youtube:player_client=web_embedded,android';
const YT_RETRY_CLIENTS = 'youtube:player_client=tv,web_safari,android_vr';
function youtubeVideoId(/** @type {string} */ trackUrl) {
  try {
    const u = new URL(trackUrl);
    const host = u.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') return u.pathname.slice(1).split('/')[0] || '';
    if (host === 'youtube.com' || host.endsWith('.youtube.com')) return u.searchParams.get('v') || '';
  } catch (_) {}
  return '';
}
// Deezer and Apple Music songs (dz_30879048, am_123) have no video yet: the id is the catalogue's and the url a
// YouTube search page, and the video is found by search. `unresolved`: there is nothing to give yt-dlp yet.
const CATALOG_TRACK_ID = /^(dz|am)_/;
function youtubeSearchPageQuery(/** @type {string} */ trackUrl) {
  try {
    const u = new URL(trackUrl);
    const host = u.hostname.replace(/^www\./, '');
    if ((host === 'youtube.com' || host.endsWith('.youtube.com')) && u.pathname === '/results') return u.searchParams.get('search_query') || '';
  } catch (_) {}
  return '';
}
function youtubeExtractTarget(/** @type {string} */ trackUrl, /** @type {string} */ trackId, /** @type {string} */ platform) {
  // a search for yt-dlp (a download with no video in mind): the id only names its cache file
  if (/^ytsearch\d*:/.test(trackUrl || '')) return { url: trackUrl, youtube: true };
  const fromUrl = trackUrl ? youtubeVideoId(trackUrl) : '';
  const isYt = platform === 'youtube' || platform === 'ytmusic' || !!fromUrl;
  if (!fromUrl && (youtubeSearchPageQuery(trackUrl) || (isYt && CATALOG_TRACK_ID.test(trackId || '')))) return { url: '', youtube: false, unresolved: true };
  if (!isYt) return { url: trackUrl, youtube: false };
  const id = cleanTrackId(fromUrl || trackId);
  if (!/^[A-Za-z0-9_-]{6,}$/.test(id)) return { url: trackUrl, youtube: platform === 'youtube' };
  return { url: `https://www.youtube.com/watch?v=${id}`, youtube: true };
}

async function findCachedFile(/** @type {string} */ trackId) {
  const cleanId = cleanTrackId(trackId);
  const extensions = ['.opus', '.webm', '.m4a', '.mp3', '.aac'];
  for (const ext of extensions) {
    const filePath = path.join(CACHE_DIR, `${cleanId}${ext}`);
    try {
      const stat = await fs.promises.stat(filePath);
      if (stat.size > 60000) {
        const now = new Date();
        try {
          await fs.promises.utimes(filePath, now, now);
        } catch (e) {}
        return filePath;
      }
    } catch (e) {}
  }
  return null;
}

async function pruneDiskCache() {
  try {
    const files = await fs.promises.readdir(CACHE_DIR);
    const now = Date.now();
    for (const file of files) {
      const fullPath = path.join(CACHE_DIR, file);
      try {
        const stat = await fs.promises.stat(fullPath);
        if (file.includes('.temp.')) {
          if (now - stat.mtimeMs > 10 * 60 * 1000) {
            await fs.promises.unlink(fullPath);
          }
          continue;
        }
        if (stat.size < 1000) {
          await fs.promises.unlink(fullPath);
          continue;
        }
      } catch (e) {}
    }
  } catch (e) {
    console.warn('Prune cache error:', e);
  }
}

pruneDiskCache();

// JSON over plain http(s) with a size cap (Deezer, Last.fm): null when it can't be had
/** @returns {Promise<any>} JSON from the internet, so its shape is whatever the caller expects */
async function httpGetJson(/** @type {string} */ url, timeoutMs = 6000) {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(url);
      const mod = parsed.protocol === 'http:' ? http : https;
      const req = mod.get(url, { headers: { 'User-Agent': 'Uriel' }, timeout: timeoutMs }, (res) => {
        if (Number(res.statusCode) < 200 || Number(res.statusCode) >= 300) {
          res.resume();
          return resolve(null);
        }
        // a connection dropped mid-body fires neither 'end' nor 'timeout', only this
        res.on('error', () => resolve(null));
        let data = '';
        let bytesRead = 0;
        res.on('data', chunk => {
          bytesRead += chunk.length;
          if (bytesRead > 1024 * 1024) {
            res.destroy();
            return resolve(null);
          }
          data += chunk;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (_) {
            resolve(null);
          }
        });
      });
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
      req.on('error', () => {
        resolve(null);
      });
    } catch (_) {
      resolve(null);
    }
  });
}

function safeJsonParse(/** @type {string} */ value, /** @type {unknown} */ fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch (error) {
    return fallback;
  }
}

// what the caller knows of a song it caches: saved next to the copy, and streamUrl (the URL it plays from) to copy from
/** @typedef {{ title?: string, artist?: string, duration?: number, thumbnail?: string, streamUrl?: string }} DownloadMeta */
// ---- parts reached before their module is set up ----
// routes/song-cache.js needs the stream's download failures and the covers' size cap, and routes/artists.js needs
// browse's album cache, so they're set up after the modules that call them; those reach them through these.
/** @param {string} trackUrl @param {string} trackId @param {string} platform @param {DownloadMeta} [meta] @param {string} [priority] @returns {Promise<void>} */
function downloadTrackToDisk(trackUrl, trackId, platform, meta, priority) { return songCache.downloadTrackToDisk(trackUrl, trackId, platform, meta, priority); }
/** @param {string} trackUrl @param {string} trackId @param {string} platform @param {DownloadMeta | null} [meta] @param {string} [priority] @returns {Promise<void>} */
function prefetchTrack(trackUrl, trackId, platform, meta, priority) { return songCache.prefetchTrack(trackUrl, trackId, platform, meta, priority); }
/** @param {string} cleanId @param {string | null | undefined} thumbnailUrl @returns {Promise<string | null>} */
function cacheThumbnailToDisk(cleanId, thumbnailUrl) { return songCache.cacheThumbnailToDisk(cleanId, thumbnailUrl); }
/** @param {string | null | undefined} artistName @param {string} [artistId] @param {string} [videoId] @returns {Promise<UrielArtist>} */
function fetchArtistInfo(artistName, artistId, videoId) { return artists.fetchArtistInfo(artistName, artistId, videoId); }
/** @param {string} cleanName @param {string} artistId @param {string} videoId @returns {Promise<string>} */
function resolveArtistId(cleanName, artistId, videoId) { return artists.resolveArtistId(cleanName, artistId, videoId); }

// search, and the YouTube Music and SoundCloud lookups everything else finds songs with: routes/search.js
const searchDeps = { DATA_DIR, errMessage, executeYtDlp, fetchWithTimeout, findCachedFile, logger, prefetchTrack, trimCache, writeJsonFile };
/** @typedef {typeof searchDeps} SearchDeps */
const search = require('./routes/search')(searchDeps);
const { YTM_ARTISTS_PARAMS, directYoutubeSearch, forgetSoundcloudClientId, searchSoundcloud, searchYtmTracks, soundcloudClientId, ytmAvailable, ytmRequest } = search;

// finding and serving streams: routes/stream.js
const streamDeps = { AUDIO_PROXY_DEBUG, STREAM_VIA_CACHE, YTDLP_DEBUG, YT_PLAYER_CLIENTS, cleanTrackId, directYoutubeSearch, downloadProcs, downloadTrackToDisk, downloadedFileFor, downloadingSet, errMessage, executeYtDlp, fastYouTubeStream, findCachedFile, findCachedSong, findLocalSong, isSafeMediaUrl, isStreamBlock, libraryFilePath, libraryItem, logger, phoneLiveStream, publicAddressOf, rememberStreamHeaders, saveTrackMetadata, searchSoundcloud, sendFileWithRange, serverOrigin, streamHeaders, streamHealth, streamUrlCache, trimCache, withToken, youtubeExtractTarget };
/** @typedef {typeof streamDeps} StreamDeps */
const stream = require('./routes/stream')(streamDeps);
const { LIBRARY_MIME_TYPES, STREAM_BLOCKED, downloadFailures, pickByLength, streamResolver } = stream;
function streamHealthStats() { return streamHealth.stats(); }

// routes/stream.js is set up before routes/downloads.js, which needs it; this reaches downloads.js's index when a
// song is played, by when both are ready
/** @returns {Promise<string | null>} */
function downloadedFileFor(/** @type {string | null | undefined} */ title, /** @type {string | null | undefined} */ artist) {
  return findDownloadedFile(title, artist);
}

// downloads: routes/downloads.js
const downloadsDeps = { DATA_DIR, LIBRARY_MIME_TYPES, MAX_BODY_BYTES, STREAM_BLOCKED, STREAM_VIA_CACHE, cacheThumbnailToDisk, cleanTrackId, directYoutubeSearch, downloadInFlight, downloadProcs, errMessage, executeYtDlp, findCachedFile, findLocalSong, isSafeMediaUrl, library, logger, phoneSaveDownload, pickByLength, readJsonFile, resolveBinary, resolveDownloadDir, safeJsonParse, sendFileWithRange, spawn, streamResolver, writeJsonFile, youtubeExtractTarget, youtubeSearchPageQuery, ytdlpQueue };
/** @typedef {typeof downloadsDeps} DownloadsDeps */
const downloads = require('./routes/downloads')(downloadsDeps);
const { buildDownloadsIndex, downloadBase, downloadErrorText, downloadIds, downloadedCover, findDownloadedFile, getDownloadsDir, isDownloaded, parseYtDlpProgress, rememberDownload, retagDownload, ytdlpTimeoutFor } = downloads;

const crypto = require('crypto');

const SERVER_TOKEN = crypto.randomBytes(24).toString('hex');

const TOKEN_PROTECTED_ROUTES = new Set([
  '/api/state',
  '/api/translate',
  '/api/i18n-batch',
  '/api/vibe',
  '/api/radio',
  '/api/smart-shuffle',
  '/api/search',
  '/api/artist',
  '/api/lyrics',
  '/api/download',
  '/api/spotify-import',
  '/api/spotify-auth-start',
  '/api/spotify-status',
  '/api/spotify-library',
  '/api/spotify-logout',
  '/api/prefetch',
  '/api/check-cache',
  '/api/stream-info',
  '/api/tools-status',
  '/api/tools-install',
  '/api/library',
  '/api/library-add',
  '/api/library-update',
  '/api/library-remove',
  '/api/device-music',
  '/api/offline-library',
  '/api/auto-backup',
  '/api/auto-backups',
  '/api/offline-delete',
  '/api/clear-offline-library',
  '/api/save-custom-lyrics',
  '/api/encode',
  '/api/apple-import',
  '/api/playlist-import',
  '/api/yandex-import'
]);

// Every route needs the token: any web page the user visits can send requests to 127.0.0.1, so a route without
// it was usable by any site (an open proxy into the home network, reading Downloads, what's playing).
// Only the Spotify login redirect (it comes from the browser) and the CLI's lyrics feed go without; the feed
// refuses any request a web page makes (those carry an Origin header).
const PUBLIC_ROUTES = new Set(['/api/spotify-callback', '/api/lyrics-stream']);
const routeNeedsToken = (/** @type {string} */ pathname) => pathname.startsWith('/api/') && !PUBLIC_ROUTES.has(pathname);
// <audio>/<img> can't send headers, so the media URLs the server hands out carry the token as ?t=
function withToken(/** @type {string} */ u) { return `${u}${u.includes('?') ? '&' : '?'}t=${encodeURIComponent(SERVER_TOKEN)}`; }

function getServerToken() {
  return SERVER_TOKEN;
}

function tokenMatches(/** @type {unknown} */ provided) {
  if (typeof provided !== 'string') return false;
  const expected = Buffer.from(SERVER_TOKEN);
  const given = Buffer.from(provided);
  if (given.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(given, expected);
  } catch (e) {
    return false;
  }
}

// lyrics: routes/lyrics.js
const lyricsDeps = { CUSTOM_LYRICS_DIR, LYRICS_DIR, MAX_BODY_BYTES, errMessage, lyricsCache, trimCache };
/** @typedef {typeof lyricsDeps} LyricsDeps */
const lyrics = require('./routes/lyrics')(lyricsDeps);
const { fetchKugouLyrics } = lyrics;

// this server's own address, on the port it really got: when 38472 is taken it listens on another one, and
// links built with the fixed port would point at whatever holds 38472 (and hand it the session token)
function serverOrigin() {
  const a = server.address();
  const port = (a && typeof a === 'object' && a.port) ? a.port : PORT;
  return `http://127.0.0.1:${port}`;
}

// the Spotify account: routes/spotify.js
const spotifyDeps = { DATA_DIR, errMessage, serverOrigin };
/** @typedef {typeof spotifyDeps} SpotifyDeps */
const spotify = require('./routes/spotify')(spotifyDeps);
const { canStoreSpotifyAuth, spotifySafeStorage, trySpotifyWebApi } = spotify;

// translation and the UI language: routes/language.js
const languageDeps = { DATA_DIR, MAX_BODY_BYTES, errMessage, logger, safeJsonParse };
/** @typedef {typeof languageDeps} LanguageDeps */
const language = require('./routes/language')(languageDeps);

// Last.fm: routes/lastfm.js
const lastfmDeps = { DATA_DIR, canStoreSpotifyAuth, httpGetJson, safeJsonParse, spotifySafeStorage };
/** @typedef {typeof lastfmDeps} LastfmDeps */
const lastfm = require('./routes/lastfm')(lastfmDeps);
const { lastfmGet, lastfmText } = lastfm;

// For you, My Wave and song radio: routes/recommendations.js
const recommendationsDeps = { MAX_BODY_BYTES, cleanTrackId, errMessage, executeYtDlp, httpGetJson, lastfmGet, resolveBinary, safeJsonParse, searchSoundcloud, searchYtmTracks, trimCache, ytmAvailable, ytmRequest };
/** @typedef {typeof recommendationsDeps} RecommendationsDeps */
const recommendations = require('./routes/recommendations')(recommendationsDeps);
const { lastfmSimilarTracks, resolveCandidate } = recommendations;

// Discover, albums and the home page: routes/browse.js
const browseDeps = { MAX_BODY_BYTES, errMessage, fetchArtistInfo, resolveArtistId, resolveCandidate, safeJsonParse };
/** @typedef {typeof browseDeps} BrowseDeps */
const browse = require('./routes/browse')(browseDeps);
const { fetchItunesJson, getAlbumCache, httpsJson, itunesCountryParam, setAlbumCache } = browse;

// artist pages: routes/artists.js
const artistsDeps = { YTM_ARTISTS_PARAMS, directYoutubeSearch, getAlbumCache, httpsJson, setAlbumCache, trimCache, ytmRequest };
/** @typedef {typeof artistsDeps} ArtistsDeps */
const artists = require('./routes/artists')(artistsDeps);

// playlist imports: routes/imports.js
const importsDeps = { errMessage, executeYtDlp, fetchItunesJson, fetchWithTimeout, forgetSoundcloudClientId, lastfmText, logger, safeJsonParse, soundcloudClientId, trySpotifyWebApi };
/** @typedef {typeof importsDeps} ImportsDeps */
const imports = require('./routes/imports')(importsDeps);

// cover art: routes/covers.js
// a song in My files that Uriel downloaded: the cover it was saved with (routes/downloads.js), or the cached cover of
// the song it came from (cacheThumbnailToDisk keeps those by song id)
function knownCover(/** @type {LibrarySong} */ item) {
  const name = path.basename(String(item.vpath || item.path || item.file || ''));
  const known = name ? downloadedCover(name) : null;
  if (!known) return null;
  const clean = known.songId ? cleanTrackId(known.songId) : '';
  const cached = clean ? path.join(THUMBNAILS_DIR, `${clean}.jpg`) : '';
  return { file: cached && fs.existsSync(cached) ? cached : '', url: known.url || (clean && (library.cachedMeta(clean) || {}).thumbnail) || '' };
}
function downloadedSongId(/** @type {LibrarySong} */ item) {
  const name = path.basename(String(item.vpath || item.path || item.file || ''));
  const known = name ? downloadedCover(name) : null;
  return known && known.songId ? String(known.songId) : '';
}
const coversDeps = { THUMBNAILS_DIR, fetchItunesJson, fetchPublic, fetchWithTimeout, itunesCountryParam, knownCover, libraryFilePath, libraryItem, readCapped, resolveBinary, spawn, streamFileToResponse, trimCache };
/** @typedef {typeof coversDeps} CoversDeps */
const covers = require('./routes/covers')(coversDeps);
const { IMAGE_PROXY_MAX, localCoverPath, queueLocalCovers } = covers;

// songs cached ahead of playing: routes/song-cache.js
const songCacheDeps = { CACHE_DIR, IMAGE_PROXY_MAX, STREAM_VIA_CACHE, THUMBNAILS_DIR, YTDLP_DEBUG, YT_PLAYER_CLIENTS, YT_RETRY_CLIENTS, cleanTrackId, directYoutubeSearch, downloadFailures, downloadingPromises, downloadingSet, downloadProcs, enforceCacheLimit, executeYtDlp, fastYouTubeStream, fetchPublic, findCachedFile, findCachedSong, findLocalSong, isSafeMediaUrl, isStreamBlock, logger, lowerPriority, prefetchingSet, readCapped, rememberStreamHeaders, resolveBinary, saveTrackMetadata, serverOrigin, spawnYtDlp, streamHealth, streamUrlCache, trimCache, withToken, withYtDlpCookies, ytDlpCommand, youtubeExtractTarget, youtubeSearchPageQuery, ytdlpQueue };
/** @typedef {typeof songCacheDeps} SongCacheDeps */
const songCache = require('./routes/song-cache')(songCacheDeps);

// smart shuffle: routes/smart-shuffle.js
const smartShuffleDeps = { MAX_BODY_BYTES, errMessage, safeJsonParse, lastfmGet, lastfmSimilarTracks, resolveCandidate, httpsJson, trimCache };
/** @typedef {typeof smartShuffleDeps} SmartShuffleDeps */
const smartShuffle = require('./routes/smart-shuffle')(smartShuffleDeps);

// ---- music already on the device (device-library.js) ----
// Listed in the library next to imported songs and played from where they are. On computers this server scans
// the Music folder and the downloads folder and watches them; phones hand their list over (setDeviceSongs).
function deviceFolders() {
  let music = path.join(os.homedir(), 'Music');
  try { music = require('electron').app.getPath('music') || music; } catch (e) {}
  return deviceLibrary.computerFolders(music, getDownloadsDir());
}
const deviceScan = deviceLibrary.createDeviceScan({ folders: deviceFolders, enabled: () => library.deviceMusicEnabled(), setSongs: setDeviceSongs });
async function rescanDeviceMusic() {
  if (STREAM_VIA_CACHE) return;
  return deviceScan.rescan();
}

// My files and the offline songs: routes/library.js (their state: library-state.js)
const libraryDeps = { CACHE_DIR, LIBRARY_DIR, MAX_BODY_BYTES, STREAM_VIA_CACHE, THUMBNAILS_DIR, buildDownloadsIndex, cleanTrackId, deviceFolders, downloadIds, downloadedSongId, errMessage, findCachedFile, library, localCoverPath, logger, queueLocalCovers, rescanDeviceMusic, safeJsonParse, serverOrigin, streamFileToResponse, withToken };
/** @typedef {typeof libraryDeps} LibraryDeps */
const libraryRoutes = require('./routes/library')(libraryDeps);

// automatic backups: routes/backups.js
const backupsDeps = { DATA_DIR, errMessage };
/** @typedef {typeof backupsDeps} BackupsDeps */
const backups = require('./routes/backups')(backupsDeps);

// ---- the routes: one function each, found through the table below (route-table.js) ----

async function routeAudioOutputInfo(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
  const info = await getSystemAudioOutputInfo();
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end(JSON.stringify(info));
}

async function routeState(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
  let body = '';
  req.on('data', (/** @type {Buffer} */ chunk) => { if (res.writableEnded) return; body += chunk; if (body.length > MAX_BODY_BYTES) { body = ''; req.removeAllListeners('data'); req.removeAllListeners('end'); res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'payload too large' })); req.resume(); } });
  req.on('end', () => {
    try {
      const state = JSON.parse(body);
      currentAppState = state;
      broadcastSSE(state);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
    } catch (e) {
      res.writeHead(400); res.end();
    }
  });
  return;
}

async function routeLyricsStream(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*'
  });
  sseClients.add(res);
  res.write(`data: ${JSON.stringify(currentAppState)}\n\n`);
  req.on('close', () => sseClients.delete(res));
  return;
}








async function routeToolsStatus(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end(JSON.stringify(require('../desktop/tools').toolsStatus()));
}

async function routeToolsInstall(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
  require('../desktop/tools').ensureTools().catch(() => {});
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end(JSON.stringify({ started: true }));
}

// Settings → Proxy → Test: can the proxy be reached, and how fast
async function routeProxyTest(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
  let u = null;
  try { u = new URL(String(parsedUrl.query.url || '')); } catch (e) {}
  const port = u ? Number(u.port) || (u.protocol === 'https:' ? 443 : 80) : 0;
  const started = Date.now();
  const ok = await new Promise((resolve) => {
    if (!u || !/^(https?|socks[45]):$/.test(u.protocol)) return resolve(false);
    const sock = require('net').connect({ host: u.hostname, port, timeout: 4000 });
    const done = (/** @type {boolean} */ v) => { try { sock.destroy(); } catch (e) {} resolve(v); };
    sock.on('connect', () => done(true));
    sock.on('timeout', () => done(false));
    sock.on('error', () => done(false));
  });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end(JSON.stringify({ success: ok, ms: ok ? Date.now() - started : null }));
}

// Every route the server answers: its path (or a path prefix), the one method it takes when it takes only one, and
// its handler. Anything else is a 404.
const routes = createRouteTable([
  { path: '/api/audio-output-info', method: 'GET', handle: routeAudioOutputInfo },
  { path: '/api/state', method: 'POST', handle: routeState },
  { path: '/api/lyrics-stream', handle: routeLyricsStream },
  { path: '/api/tools-status', handle: routeToolsStatus },
  { path: '/api/tools-install', handle: routeToolsInstall },
  { path: '/api/proxy-test', handle: routeProxyTest },
  ...search.routes,
  ...recommendations.routes,
  ...artists.routes,
  ...songCache.routes,
  ...lastfm.routes,
  ...lyrics.routes,
  ...spotify.routes,
  ...imports.routes,
  ...browse.routes,
  ...smartShuffle.routes,
  ...language.routes,
  ...downloads.routes,
  ...stream.routes,
  ...backups.routes,
  ...covers.routes,
  ...libraryRoutes.routes,
]);

// a throw inside a route must not become an unhandled rejection that leaves the request hanging
const guardHandler = (/** @type {(req: import('http').IncomingMessage, res: import('http').ServerResponse) => unknown} */ handler) => (/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res) => {
  Promise.resolve().then(() => handler(req, res)).catch((e) => {
    try { logger.error('Request handler error: ' + (req.url || '').split('?')[0], e); } catch (_) {}
    try {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'internal error' }));
    } catch (_) {}
  });
};

/** @type {import('http').Server} */
const server = http.createServer(guardHandler(async (/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');

  const requestOrigin = req.headers.origin;
  if (requestOrigin && requestOrigin !== 'null') {
    let originAllowed = false;
    try {
      const originUrl = new URL(requestOrigin);
      originAllowed = originUrl.protocol === 'file:' || originUrl.hostname === '127.0.0.1' || originUrl.hostname === 'localhost' || originUrl.hostname === '::1';
    } catch (e) {
      originAllowed = false;
    }
    if (!originAllowed) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'forbidden' }));
    }
  }

  const hostName = (req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (hostName && hostName !== '127.0.0.1' && hostName !== 'localhost' && hostName !== '::1') {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: false, error: 'forbidden' }));
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  // (the query has single values only: see just below)
  const parsedUrl = /** @type {RequestUrl} */ (url.parse(req.url || '', true));
  // a repeated parameter (?id=a&id=b) arrives as an array, which every route would choke on; keep the last
  // value like the phone build's url shim does
  for (const key of Object.keys(parsedUrl.query)) {
    const value = parsedUrl.query[key];
    if (Array.isArray(value)) parsedUrl.query[key] = value[value.length - 1];
  }

  if ((TOKEN_PROTECTED_ROUTES.has(parsedUrl.pathname) || routeNeedsToken(parsedUrl.pathname)) && !tokenMatches(req.headers['x-uriel-token']) && !tokenMatches(parsedUrl.query.t)) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: false, error: 'forbidden' }));
  }
  if (parsedUrl.pathname === '/api/lyrics-stream' && req.headers.origin) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: false, error: 'forbidden' }));
  }

  const route = routes.find(parsedUrl.pathname, req.method || '');
  if (route) return route.handle(req, res, parsedUrl);

  res.writeHead(404);
  res.end('Not found');
}));

function startServer(port = PORT) {
  // the fast YouTube lookup's session, ready before the first song (computers only: phones take their own route)
  if (!STREAM_VIA_CACHE && !process.env.NODE_TEST_CONTEXT) setTimeout(() => ytFast.prewarm(), 1500).unref();
  if (server.listening) {
    const address = server.address();
    return Promise.resolve(address && typeof address === 'object' ? address.port : port);
  }
  return new Promise((resolve, reject) => {
    // The usual port can be taken (EADDRINUSE) or, on Windows, inside a range the system reserves (EACCES, common
    // with Hyper-V or WSL): either way the server moves to a free port. Before, EACCES rejected and a packaged
    // Windows build sat with no window. Ported from Riff (4554145).
    // listen() is given the callback (not a 'listening' handler) because the phones' stand-in server only calls that
    let retriedFallback = false;
    const onListening = () => {
      server.removeListener('error', onError);
      const address = server.address();
      const bound = address && typeof address === 'object' ? address.port : port;
      console.log(`devsize internal server running on ${retriedFallback ? 'fallback port ' : ''}http://127.0.0.1:${bound}`);
      require('../desktop/tools').updateYtDlpIfManaged().catch(() => {});
      if (!process.env.NODE_TEST_CONTEXT) rescanDeviceMusic().catch(() => {});
      resolve(bound);
    };
    const onError = (/** @type {NodeJS.ErrnoException} */ err) => {
      if (!retriedFallback && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
        retriedFallback = true;
        server.removeListener('listening', onListening);
        server.listen(0, '127.0.0.1', onListening);
        return;
      }
      server.removeListener('listening', onListening);
      server.removeListener('error', onError);
      reject(err);
    };
    server.on('error', onError);
    server.listen(port, '127.0.0.1', onListening);
  });
}

function stopServer() {
  deviceScan.stop();
  return new Promise((/** @type {(value?: void) => void} */ resolve) => {
    if (!server.listening) return resolve();
    server.close(() => resolve());
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}

// Inner parts for the tests. Typed loosely on purpose: their types come from the route modules, whose dependencies'
// types come from this file, and spelling them out here would make that a loop.
/** @returns {Record<string, any>} */
function testHooks() {
  return { routePaths: () => routes.paths(), isStreamBlock, streamHealth, withYtDlpCookies, youtubeExtractTarget, fetchKugouLyrics, ytdlpTimeoutFor, retagDownload, parseYtDlpProgress, downloadErrorText, pickByLength, downloadBase, rememberDownload, isDownloaded };
}

module.exports = { startServer, stopServer, stopChildren: () => childProcs.stopAll(), PORT, getServerToken, setDeviceSongs, rescanDeviceMusic, setYtDlpCookies, setOutProxy, streamHealthStats, _test: testHooks() };

if (require.main === module) {
  startServer();
}
