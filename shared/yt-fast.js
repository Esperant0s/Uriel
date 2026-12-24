// @ts-check
// Fast YouTube stream lookup for the computer: one request to YouTube's player API as the visionOS client
// (the route the phone app uses, mobile/extract.ts) instead of starting yt-dlp, which takes seconds per
// song. YouTube doesn't hand out every song this way, so the link is checked before it's used (not for the song
// pressed play on: the app looks it up afresh, checked, when the link fails) and the caller falls back to yt-dlp
// when this returns null.
const https = require('https');

const VOS_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const VISITOR_MAX_AGE = 30 * 60e3;
const PREFERRED_ITAGS = [251, 140, 250, 249, 139];

/** @param {string} url @param {{ method?: string, headers?: Record<string, string>, body?: string | null, timeout?: number, maxBytes?: number, redirects?: number }} [o] @returns {Promise<{ status: number | undefined, body: string }>} */
function request(url, { method = 'GET', headers = {}, body = null, timeout = 4000, maxBytes = 4 * 1024 * 1024, redirects = 3 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers, timeout, maxHeaderSize: 128 * 1024 }, (res) => {
      // googlevideo moves a request to another server with a redirect; only https ones are followed
      if ([301, 302, 303, 307, 308].includes(res.statusCode || 0) && res.headers.location && redirects > 0 && method === 'GET') {
        res.resume();
        let next;
        try { next = new URL(res.headers.location, url); } catch (e) { reject(e); return; }
        if (next.protocol !== 'https:') { reject(new Error('insecure redirect')); return; }
        request(next.href, { method, headers, timeout, maxBytes, redirects: redirects - 1 }).then(resolve, reject);
        return;
      }
      /** @type {Buffer[]} */
      const chunks = [];
      let size = 0;
      res.on('data', (/** @type {Buffer} */ c) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(new Error('response too large')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/** @type {string | null} */
let visitor = null;
let visitorAt = 0;
/** @param {boolean} force */
async function visitorId(force) {
  if (visitor && !force && Date.now() - visitorAt < VISITOR_MAX_AGE) return visitor;
  const r = await request('https://www.youtube.com/', { headers: { 'User-Agent': VOS_UA, 'Accept-Language': 'en-US' } });
  visitor = (r.body.match(/"VISITOR_DATA":"([^"]+)"/) || [])[1] || null;
  visitorAt = Date.now();
  return visitor;
}

// the player request as the visionOS client, also sent by the phone app (mobile/extract.ts)
/** @param {string} id @param {string | null} v */
function playerBody(id, v) {
  return JSON.stringify({
    context: { client: { clientName: 'VISIONOS', clientVersion: '1.02', deviceMake: 'Apple', deviceModel: 'RealityDevice17,1', userAgent: VOS_UA, osName: 'visionOS', osVersion: '26.5.23O471', hl: 'en', timeZone: 'UTC', utcOffsetMinutes: 0, visitorData: v || undefined } },
    videoId: id, contentCheckOk: true, racyCheckOk: true,
  });
}

/** @param {string | null} v */
function playerHeaders(v) {
  /** @type {Record<string, string>} */
  const headers = { 'User-Agent': VOS_UA, 'Content-Type': 'application/json', 'X-Youtube-Client-Name': '101', 'X-Youtube-Client-Version': '1.02', Origin: 'https://www.youtube.com' };
  if (v) headers['X-Goog-Visitor-Id'] = v;
  return headers;
}

// audio-only formats with a plain link, best first
// one of the player answer's formats, the fields read here
/** @typedef {{ url?: string, mimeType?: string, itag?: number }} PlayerFormat */
/** @param {{ streamingData?: { adaptiveFormats?: PlayerFormat[] } } | null | undefined} player */
function pickFormats(player) {
  const formats = /** @type {(PlayerFormat & { url: string })[]} */ (((player && player.streamingData && player.streamingData.adaptiveFormats) || [])
    .filter((f) => f && f.url && /^audio\//.test(f.mimeType || '')));
  const rank = (/** @type {PlayerFormat} */ f) => { const i = PREFERRED_ITAGS.indexOf(Number(f.itag)); return i === -1 ? PREFERRED_ITAGS.length : i; };
  return formats.sort((a, b) => rank(a) - rank(b));
}

const videoId = (/** @type {unknown} */ u) => { const m = String(u || '').match(/(?:v=|youtu\.be\/|\/shorts\/|^)([\w-]{11})(?:[&?#]|$)/); return m ? m[1] : null; };

// while YouTube asks this address to prove it isn't a bot, looking up other uploads of a song this way is pointless
const BOT_PAUSE = 10 * 60 * 1000;
let botUntil = 0;
const botBlocked = () => Date.now() < botUntil;

/** @param {string} id @param {{ probe?: boolean }} [o] */
async function lookup(id, { probe = true } = {}) {
  if (!/^[\w-]{11}$/.test(String(id || ''))) return null;
  for (const force of [false, true]) {
    const v = await visitorId(force);
    const r = await request('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', { method: 'POST', headers: playerHeaders(v), body: playerBody(id, v) });
    let player = null;
    try { player = JSON.parse(r.body); } catch (_) { return null; }
    const status = player && player.playabilityStatus && player.playabilityStatus.status;
    if (status === 'LOGIN_REQUIRED' && !force) continue;
    // "Sign in to confirm you're not a bot": YouTube turns this address away for a while, for every video
    if (status === 'LOGIN_REQUIRED' && /not a bot/i.test(String(player.playabilityStatus.reason || ''))) botUntil = Date.now() + BOT_PAUSE;
    if (status !== 'OK') return null;
    const formats = pickFormats(player);
    if (!probe) return formats[0] ? { url: formats[0].url, headers: { 'User-Agent': VOS_UA }, itag: formats[0].itag } : null;
    // YouTube lists links it then refuses (403) for some songs: check the first one answers before using it
    for (const f of formats.slice(0, 2)) {
      try {
        const probe = await request(f.url, { headers: { 'User-Agent': VOS_UA, Range: 'bytes=0-1023' }, timeout: 3000, maxBytes: 4096 });
        if (probe.status === 200 || probe.status === 206) return { url: f.url, headers: { 'User-Agent': VOS_UA }, itag: f.itag };
      } catch (_) {}
    }
    return null;
  }
  return null;
}

// fetched once in the background when the server starts, so the first song doesn't wait for it (riff-muriel)
function prewarm() { visitorId(false).catch(() => {}); }

module.exports = { lookup, videoId, pickFormats, botBlocked, prewarm, VOS_UA, playerBody, playerHeaders };
