// @ts-check
'use strict';
// Lyrics: lrclib first, then Genius and Kugou for plain text and NetEase for word timings (karaoke); the
// user's own lyrics and the ones fetched before, kept on disk; songwriter credits from Kugou.
const { StringDecoder } = require("string_decoder");
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const lyricsSources = require('../lyrics-sources');
const path = require('path');
const { parseForLyrics, pickBest, syncedFits, withLength, dropLength, savedFits, untimed } = require('../lyrics-match');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */

/** @param {import('../server').LyricsDeps} deps */
module.exports = function createLyrics(deps) {
  const { CUSTOM_LYRICS_DIR, LYRICS_DIR, MAX_BODY_BYTES, errMessage, lyricsCache, trimCache } = deps;

  const LRCLIB_UA = 'Uriel (https://github.com/Esperant0s/Uriel)';

  /** @typedef {{ syncedLyrics?: string, plainLyrics?: string, duration?: number }} LrclibHit */
  /** @returns {Promise<any>} lrclib's answer: one LrclibHit for /api/get, a list of them for /api/search */
  function lrclibJson(/** @type {string} */ pathAndQuery) {
    return new Promise((resolve) => {
      const req = https.get(`https://lrclib.net${pathAndQuery}`, { headers: { 'User-Agent': LRCLIB_UA }, timeout: 5000 }, (res) => {
        let data = '';
        const dec = new StringDecoder('utf8');
        res.on('data', (c) => { data += typeof c === 'string' ? c : dec.write(c); });
        res.on('end', () => {
          if (res.statusCode !== 200) return resolve(null);
          try { resolve(JSON.parse(data)); } catch (e) { resolve(null); }
        });
        res.on('error', () => resolve(null));
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => { req.destroy(); resolve(null); });
    });
  }

  // YouTube-style titles ("Artist, Feat - Song (Official Video)") are cleaned into what lrclib lists, tried as
  // exact lookups first (with the song length when known), then as a search where only a real match counts
  async function fetchLyricsDirect(/** @type {string} */ title, /** @type {string} */ artist, duration = 0) {
    const want = parseForLyrics(title, artist);
    const [t0, t1] = want.titles;
    const [a0, a1] = want.artists;
    if (!t0) return null;
    const q = (/** @type {Record<string, string | number>} */ o) => Object.entries(o).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    const dur = duration > 0 ? Math.round(duration) : 0;
    const tries = [[t0, a0, dur], [t0, a0, 0], [t0, a1, 0], [t1, a0, 0]].filter(([t, a, d], i) => t && a && (i !== 1 || dur));
    /** @type {(LrclibHit | null)[]} */
    const exact = await Promise.all(tries.map(([t, a, d]) => lrclibJson(`/api/get?${q({ track_name: t, artist_name: a, duration: d })}`)));
    let plain = null;
    for (const hit of exact) {
      // the lookups without a length can return another cut of the song, whose timing doesn't fit (#33)
      if (hit && hit.syncedLyrics && syncedFits(hit, dur)) return withLength(hit.syncedLyrics, hit.duration);
      if (hit && hit.plainLyrics && !plain) plain = hit.plainLyrics;
    }
    const primary = want.artists.find((a) => !/[,&]/.test(a)) || a0 || '';
    const searches = await Promise.all([
      lrclibJson(`/api/search?${q({ track_name: t0, artist_name: primary })}`),
      lrclibJson(`/api/search?${q({ q: `${primary} ${t0}`.trim() })}`),
    ]);
    // last resort: the title alone; pickBest still wants the artist or the length to match
    if (!plain && !searches.some((list) => pickBest(list, want, dur))) searches.push(await lrclibJson(`/api/search?${q({ track_name: t0 })}`));
    for (const list of searches) {
      const best = pickBest(list, want, dur);
      if (best && best.syncedLyrics) return withLength(best.syncedLyrics, best.duration);
      if (best && best.plainLyrics && !plain) plain = best.plainLyrics;
    }
    return plain;
  }

  // ---------- Riff 43: Genius (plain lyrics) and NetEase (word timings) ----------
  const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

  function lyricsPageText(/** @type {string} */ url, headers = {}, timeoutMs = 8000) {
    return new Promise((resolve) => {
      const req = https.get(url, { headers: { 'User-Agent': BROWSER_UA, ...headers }, timeout: timeoutMs }, (res) => {
        let data = '';
        const dec = new StringDecoder('utf8');
        res.on('data', (c) => { data += typeof c === 'string' ? c : dec.write(c); if (data.length > 4e6) req.destroy(); });
        res.on('end', () => resolve(res.statusCode === 200 ? data : null));
        res.on('error', () => resolve(null));
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => { req.destroy(); resolve(null); });
    });
  }
  /** @param {string} url @param {Record<string, string>} [headers] @returns {Promise<any>} JSON from the site */
  const lyricsPageJson = async (url, headers) => { const t = await lyricsPageText(url, headers); try { return t ? JSON.parse(t) : null; } catch (e) { return null; } };

  // the song's page on Genius, found by its cleaned-up title and artist; only a real title match counts
  async function fetchGeniusLyrics(/** @type {string} */ title, /** @type {string} */ artist) {
    const want = parseForLyrics(title, artist);
    const t0 = want.titles[0];
    const a0 = want.artists.find((a) => !/[,&]/.test(a)) || want.artists[0] || '';
    if (!t0) return null;
    const json = await lyricsPageJson(`https://genius.com/api/search/song?q=${encodeURIComponent(`${t0} ${a0}`.trim())}`);
    const sections = (json && json.response && json.response.sections) || [];
    const hits = sections.flatMap((/** @type {{ hits?: object[] }} */ s) => (s && s.hits) || []);
    const url = lyricsSources.pickGeniusHit(hits, t0, want.artists.join(', '));
    if (!url) return null;
    const html = await lyricsPageText(url);
    const text = html ? lyricsSources.extractGeniusLyrics(html) : '';
    return text || null;
  }

  // NetEase's word-timed lyrics for karaoke: [{ start, end, text, words: [{ text, start, end }] }] or null
  const NETEASE_HEADERS = { Referer: 'https://music.163.com/' };
  const wordsCache = new Map();
  async function fetchNetEaseWords(/** @type {string} */ title, /** @type {string} */ artist, duration = 0) {
    const want = parseForLyrics(title, artist);
    const t0 = want.titles[0];
    const a0 = want.artists.find((a) => !/[,&]/.test(a)) || want.artists[0] || '';
    if (!t0) return null;
    const key = `${t0}\u0000${a0}\u0000${Math.round(duration || 0)}`;
    const hit = wordsCache.get(key);
    if (hit && (!hit.expires || Date.now() < hit.expires)) return hit.lines;
    let lines = null;
    const search = await lyricsPageJson(`https://music.163.com/api/search/get?s=${encodeURIComponent(`${t0} ${a0}`.trim())}&type=1&limit=8`, NETEASE_HEADERS);
    const songs = (search && search.result && search.result.songs) || [];
    const id = lyricsSources.pickNetEaseSong(songs, t0, want.artists.join(', '), duration);
    if (id) {
      const lyr = await lyricsPageJson(`https://music.163.com/api/song/lyric?id=${encodeURIComponent(id)}&lv=1&kv=1&tv=-1&yv=1`, NETEASE_HEADERS);
      const parsed = lyr && lyr.yrc && lyr.yrc.lyric ? lyricsSources.parseYrc(lyr.yrc.lyric) : [];
      if (parsed.length) lines = parsed;
    }
    // nothing found looks the same as a network hiccup: ask again after 10 minutes
    wordsCache.set(key, lines ? { lines } : { lines: null, expires: Date.now() + 10 * 60 * 1000 });
    trimCache(wordsCache, 200);
    return lines;
  }

  // ---------- Riff 0.7: Kugou, asked last when lrclib and Genius have nothing ----------
  // (Riff's other new one, Musixmatch, answers apps without an account with another song's made-up lyrics)
  async function fetchKugouLyrics(/** @type {string} */ title, /** @type {string} */ artist, duration = 0) {
    const want = parseForLyrics(title, artist);
    if (!want.titles[0]) return null;
    const keyword = `${want.artists[0] || artist} - ${want.titles[0]}`;
    const found = await lyricsPageJson(`https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(keyword)}&duration=${Math.round(duration * 1000)}&hash=`);
    // the same check as lrclib's results: title, artist, and a length that fits the timing
    const list = (found && Array.isArray(found.candidates) ? found.candidates : [])
      .map((/** @type {Record<string, unknown>} */ c) => ({ ...c, trackName: c.song, artistName: c.singer, duration: (Number(c.duration) || 0) / 1000, syncedLyrics: 'yes' }));
    const best = pickBest(list, want, duration);
    if (!best || !best.syncedLyrics || !best.id || !best.accesskey) return null;
    const file = await lyricsPageJson(`https://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(String(best.id))}&accesskey=${encodeURIComponent(String(best.accesskey))}&fmt=lrc&charset=utf8`);
    if (!file || typeof file.content !== 'string') return null;
    const lrc = Buffer.from(file.content, 'base64').toString('utf8').replace(/^\[(?:id|ti|ar|al|by|hash|sign|qq|total|offset):[^\]]*\]\r?\n?/gim, '').trim();
    const { lyrics, credits } = splitKugouCredits(lrc);
    kugouCredits.set(`${artist}:${title}`, credits);
    trimCache(kugouCredits, 200);
    return /^\[\d+:\d/m.test(lyrics) ? withLength(lyrics, best.duration) : null;
  }
  // Kugou's files start with "Title - Artist" and who wrote, composed and produced the song: those go to the song's
  // credits (Now playing), not into its lyrics
  const CREDIT_LINE = /^(Lyrics by|Written by|Composed by|Composer|Lyricist|Produced by|Producer|Arranged by|作词|作曲|编曲|制作人|词|曲)\s*[：:]\s*(.+)$/i;
  /** @type {Map<string, Record<string, string>>} */
  const kugouCredits = new Map();
  function splitKugouCredits(/** @type {string} */ lrc) {
    /** @type {Record<string, string>} */
    const credits = {};
    const lines = lrc.split(/\r?\n/);
    const out = [];
    for (const [i, line] of lines.entries()) {
      const m = /^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/.exec(line);
      const text = m ? m[3].trim() : line.trim();
      const early = !m || Number(m[1]) * 60 + Number(m[2]) < 30;
      const credit = early && CREDIT_LINE.exec(text);
      if (credit) {
        const key = /produc|制作/i.test(credit[1]) ? 'produced' : /compos|作曲|^曲/i.test(credit[1]) ? 'composed' : /arrang|编曲/i.test(credit[1]) ? 'arranged' : 'lyrics';
        credits[key] = credit[2].split(/\s*[\/、,]\s*/).filter(Boolean).join(', ');
        continue;
      }
      // the title line: the first line, "Song - Artist", before anyone sings
      if (i === 0 && early && / - /.test(text) && Object.keys(credits).length === 0 && lines.slice(1, 4).some((l) => CREDIT_LINE.test(l.replace(/^\[[^\]]*\]/, '').trim()))) continue;
      out.push(line);
    }
    return { lyrics: out.join('\n').trim(), credits };
  }

  function legacyCustomLyricsPath(/** @type {string} */ title, /** @type {string} */ artist) {
    const safeName = `${(artist || 'unknown').replace(/[^\w\s-]/g, '_')}_${(title || 'untitled').replace(/[^\w\s-]/g, '_')}.lrc`.toLowerCase().replace(/\s+/g, '_');
    return path.join(CUSTOM_LYRICS_DIR, safeName);
  }

  function legacyFetchedLyricsPath(/** @type {string} */ title, /** @type {string} */ artist) {
    const cleanTitle = (title || '').replace(/[^a-zA-Z0-9_-]/g, '_').toLowerCase();
    const cleanArtist = (artist || '').replace(/[^a-zA-Z0-9_-]/g, '_').toLowerCase();
    return path.join(LYRICS_DIR, `${cleanArtist}___${cleanTitle}.lrc`);
  }

  function lyricsKey(/** @type {string} */ title, /** @type {string} */ artist) {
    return crypto.createHash('sha1').update(`${(artist || '').trim().toLowerCase()}\u0000${(title || '').trim().toLowerCase()}`).digest('hex').slice(0, 16);
  }

  function getCustomLyricsPath(/** @type {string} */ title, /** @type {string} */ artist) {
    return path.join(CUSTOM_LYRICS_DIR, lyricsKey(title, artist) + '.lrc');
  }

  function getFetchedLyricsPath(/** @type {string} */ title, /** @type {string} */ artist, source = 'lrclib') {
    return path.join(LYRICS_DIR, lyricsKey(title, artist) + (source === 'lrclib' ? '' : `_${source}`) + '.lrc');
  }

  async function handleLyrics(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string} */ title, /** @type {string} */ artist, allowOnline = true, duration = 0, source = 'lrclib') {
    // Settings → Lyrics source picks which site is asked first; the other one is the fallback, then Kugou
    const order = source === 'genius' ? ['genius', 'lrclib', 'kugou'] : ['lrclib', 'genius', 'kugou'];
    const cacheKey = order[0] === 'genius' ? `${artist}:${title}:genius` : `${artist}:${title}`;
    let cached = lyricsCache.get(cacheKey);
    // kept for another cut of the same song (the studio song, then its music video): look again for this one
    const otherLength = (/** @type {{ promise?: unknown, dur?: number } | undefined} */ c) => !!c && !c.promise && duration > 0 && !!c.dur && c.dur > 0 && Math.abs(c.dur - duration) > 6;
    if ((cached && cached.expires && Date.now() > cached.expires) || otherLength(cached)) {
      lyricsCache.delete(cacheKey);
      cached = undefined;
    }
    if (cached?.promise) {
      const outcome = await cached.promise;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(outcome));
    }
    if (cached) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: true, lyrics: dropLength(cached.text), isCustom: cached.isCustom || false }));
    }

    /** @typedef {{ success: boolean, lyrics: string | null, isCustom: boolean }} LyricsOutcome */
    /** @type {(value: LyricsOutcome) => void} */
    let resolveLyrics = () => {};
    /** @type {Promise<LyricsOutcome>} */
    const lyricsPromise = new Promise(resolve => { resolveLyrics = resolve; });
    const inFlightEntry = { promise: lyricsPromise };
    lyricsCache.set(cacheKey, inFlightEntry);
    /** @type {LyricsOutcome | null} */
    let outcome = null;
    const sendLyrics = (/** @type {string | null} */ lyrics, isCustom = false) => {
      outcome = { success: true, lyrics: dropLength(lyrics), isCustom };
      resolveLyrics(outcome);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(outcome));
    };

    try {
    let customPath = getCustomLyricsPath(title, artist);
    if (!fs.existsSync(customPath) && /^[\x00-\x7F]*$/.test((title || '') + (artist || ''))) {
      const legacyPath = legacyCustomLyricsPath(title, artist);
      if (fs.existsSync(legacyPath)) {
        customPath = legacyPath;
      }
    }

    if (fs.existsSync(customPath)) {
      try {
        const customLyrics = await fs.promises.readFile(customPath, 'utf-8');
        if (lyricsCache.get(cacheKey) === inFlightEntry) {
          lyricsCache.set(cacheKey, { text: customLyrics, isCustom: true });
        }
        return sendLyrics(customLyrics, true);
      } catch (e) {}
    }

    // each site's lyrics are saved in their own file; the preferred site (saved or asked) comes first, then the other
    let rawLyrics = null;
    let stale = null; // saved lyrics timed for another cut (or saved without their length), used when nothing better comes
    for (const backend of order) {
      let keepTimed = false;
      let fetchedLyricsPath = getFetchedLyricsPath(title, artist, backend);
      if (backend === 'lrclib' && !fs.existsSync(fetchedLyricsPath) && /^[\x00-\x7F]*$/.test((title || '') + (artist || ''))) {
        const legacyFetched = legacyFetchedLyricsPath(title, artist);
        if (fs.existsSync(legacyFetched)) {
          fetchedLyricsPath = legacyFetched;
        }
      }

      if (fs.existsSync(fetchedLyricsPath)) {
        try {
          const diskLyrics = await fs.promises.readFile(fetchedLyricsPath, 'utf-8');
          const fits = savedFits(diskLyrics, duration);
          // timed for another cut, or saved before the length was kept: asked again once online (#33)
          if (fits === false || (fits === null && allowOnline)) {
            if (!stale) stale = fits === false ? untimed(diskLyrics) : diskLyrics;
            keepTimed = true;
          } else {
            if (lyricsCache.get(cacheKey) === inFlightEntry) {
              lyricsCache.set(cacheKey, { text: diskLyrics, isCustom: false, dur: duration });
            }
            return sendLyrics(diskLyrics);
          }
        } catch (e) {}
      }

      if (!allowOnline) continue;

      try {
        rawLyrics = backend === 'genius' ? await fetchGeniusLyrics(title, artist) : backend === 'kugou' ? await fetchKugouLyrics(title, artist, duration) : await fetchLyricsDirect(title, artist, duration);
      } catch (err) {
        rawLyrics = null;
      }
      if (rawLyrics && rawLyrics.trim().length > 0) {
        // timed lyrics already saved (another cut's, or of unknown length) are only replaced by timed ones for this cut
        if (!keepTimed || /^\[\d+:\d/m.test(rawLyrics)) {
          try {
            await fs.promises.writeFile(fetchedLyricsPath, rawLyrics, 'utf-8');
          } catch (e) {}
        }
        break;
      }
    }

    if (!rawLyrics && stale) rawLyrics = stale;
    if (!allowOnline) {
      return sendLyrics(rawLyrics || '');
    }

    if (lyricsCache.get(cacheKey) === inFlightEntry) {
      // "nothing found" is also what a network hiccup looks like: look again after 10 minutes
      // instead of showing no lyrics for this song until the app restarts
      lyricsCache.set(cacheKey, rawLyrics ? { text: rawLyrics, isCustom: false, dur: duration } : { text: rawLyrics, isCustom: false, dur: duration, expires: Date.now() + 10 * 60 * 1000 });
    }
    return sendLyrics(rawLyrics);
    } finally {
      if (!outcome) {
        outcome = { success: true, lyrics: '', isCustom: false };
        resolveLyrics(outcome);
      }
      if (lyricsCache.get(cacheKey) === inFlightEntry) {
        lyricsCache.delete(cacheKey);
      }
      trimCache(lyricsCache, 300);
    }
  }

  async function handleSaveCustomLyrics(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string} */ title, /** @type {string} */ artist) {
    let body = '';
    req.on('data', (/** @type {Buffer} */ chunk) => { if (res.writableEnded) return; body += chunk; if (body.length > MAX_BODY_BYTES) { body = ''; req.removeAllListeners('data'); req.removeAllListeners('end'); res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'payload too large' })); req.resume(); } });
    req.on('end', async () => {
      try {
        const { lyrics } = JSON.parse(body);
        if (typeof lyrics !== 'string') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ success: false, error: 'No lyrics provided' }));
        }

        const customPath = getCustomLyricsPath(title, artist);
        await fs.promises.writeFile(customPath, lyrics, 'utf-8');

        const cacheKey = `${artist}:${title}`;
        lyricsCache.delete(cacheKey);
        lyricsCache.delete(`${cacheKey}:genius`);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: errMessage(e) }));
      }
    });
  }

  async function routeSaveCustomLyrics(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const title = parsedUrl.query.title || '';
    const artist = parsedUrl.query.artist || '';
    return handleSaveCustomLyrics(req, res, title, artist);
  }

  async function routeLyrics(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const title = parsedUrl.query.title || '';
    const artist = parsedUrl.query.artist || '';
    const allowOnline = parsedUrl.query.online !== '0';
    const duration = Number(parsedUrl.query.duration) || 0;
    const source = parsedUrl.query.source === 'genius' ? 'genius' : 'lrclib';
    return handleLyrics(req, res, title, artist, allowOnline, duration, source);
  }

  // who wrote, composed and produced the song (Now playing), from the same Kugou lookup as its lyrics
  async function routeCredits(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const title = parsedUrl.query.title || '';
    const artist = parsedUrl.query.artist || '';
    const key = `${artist}:${title}`;
    if (!kugouCredits.has(key)) {
      try { await fetchKugouLyrics(title, artist, Number(parsedUrl.query.duration) || 0); } catch (e) {}
      if (!kugouCredits.has(key)) kugouCredits.set(key, {}); // nothing found: not asked again for this song
    }
    const credits = kugouCredits.get(key) || {};
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: Object.keys(credits).length > 0, credits }));
  }

  // word timings for karaoke (Settings → Word-by-word source), lined up with the lyrics by app.js
  async function routeLyricsWords(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const title = parsedUrl.query.title || '';
    const artist = parsedUrl.query.artist || '';
    const duration = Number(parsedUrl.query.duration) || 0;
    let lines = null;
    try { lines = await fetchNetEaseWords(title, artist, duration); } catch (e) {}
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: !!(lines && lines.length), lines: lines || [] }));
  }

  return {
    routes: [
      { path: '/api/save-custom-lyrics', method: 'POST', handle: routeSaveCustomLyrics },
      { path: '/api/lyrics', handle: routeLyrics },
      { path: '/api/credits', handle: routeCredits },
      { path: '/api/lyrics-words', handle: routeLyricsWords },
    ],
    fetchKugouLyrics,
  };
};
