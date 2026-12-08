// @ts-check
'use strict';
// Translation: a song's lyrics (/api/translate), and the app's own words in the chosen language
// (/api/i18n-batch, Settings → Interface → Language), kept per language on disk.
const fs = require('fs');
const https = require('https');
const path = require('path');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */
/** @typedef {import('../server').HttpOutcome} HttpOutcome */

/** @param {import('../server').LanguageDeps} deps */
module.exports = function createLanguage(deps) {
  const { DATA_DIR, MAX_BODY_BYTES, errMessage, logger, safeJsonParse } = deps;

  /** @returns {Promise<string[] | null>} the lines translated, or null when the service didn't answer */
  function callTranslate(/** @type {string} */ text, /** @type {string} */ to) {
    return new Promise((resolve) => {
      const clients = ['dict-chrome-ex', 'gtx'];
      let idx = 0;
      function tryNext() {
        if (idx >= clients.length) return resolve(null);
        const c = clients[idx++];
        // a timeout destroys the request, which fires 'error' too: move on once per attempt, not twice
        let done = false;
        const next = () => { if (!done) { done = true; tryNext(); } };
        const u = `https://translate.googleapis.com/translate_a/single?client=${c}&sl=auto&tl=${encodeURIComponent(to)}&dt=t&q=${encodeURIComponent(text)}`;
        const req = https.get(u, { headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 8000 }, (res) => {
          let b = '';
          res.on('error', next);
          res.on('data', chunk => b += chunk);
          res.on('end', () => {
            if (res.statusCode !== 200) return next();
            try {
              const data = JSON.parse(b);
              if (data && Array.isArray(data[0])) {
                const joined = data[0].map((/** @type {string[]} */ s) => s[0]).join('').split('\n');
                done = true;
                return resolve(joined);
              }
            } catch (e) {}
            next();
          });
        });
        req.on('error', next);
        req.on('timeout', () => { req.destroy(); next(); });
      }
      tryNext();
    });
  }

  async function handleTranslate(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string[] | undefined} */ lines, to = 'en') {
    if (!Array.isArray(lines) || lines.length === 0) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: true, translations: [] }));
    }

    /** @type {string[][]} */
    const chunks = [];
    /** @type {string[]} */
    let curChunk = [];
    let curLen = 0;
    for (const line of lines) {
      if (curChunk.length > 0 && curLen + line.length + 1 > 1800) {
        chunks.push(curChunk);
        curChunk = [];
        curLen = 0;
      }
      curChunk.push(line);
      curLen += line.length + 1;
    }
    if (curChunk.length > 0) chunks.push(curChunk);

    /** @type {string[]} */
    const allTranslations = [];
    for (const chunk of chunks) {
      const joined = chunk.join('\n');
      let chunkTrans = await callTranslate(joined, to);
      if (!chunkTrans) {
        // no answer at all: going line by line would wait up to 16s per line (minutes for one song)
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: 'Translation service unavailable' }));
      }
      if (chunkTrans.length !== chunk.length) {
        // the lines came back merged or split: translate them one at a time, until the service stops answering
        chunkTrans = [];
        let reachable = true;
        for (const line of chunk) {
          if (!line.trim() || !reachable) {
            chunkTrans.push(line.trim() ? line : '');
            continue;
          }
          const single = await callTranslate(line, to);
          if (!single) reachable = false;
          chunkTrans.push((single && single[0]) ? single[0] : line);
        }
      }
      allTranslations.push(...chunkTrans);
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, translations: allTranslations }));
  }

  // ---- UI language (Settings → Interface → Language, i18n.js) ----
  // The app sends the English strings it shows (its own words only: never titles, names or anything from the
  // library) and gets them back translated by the same service as the lyrics (callTranslate). Every answer is kept
  // per language in <data>/i18n/<lang>.json (phones: the app's storage, through the fs shim) and in memory here, so
  // a string is translated once per device. English never leaves the device.
  const I18N_DIR = path.join(DATA_DIR, 'i18n');
  const I18N_LANG_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
  const I18N_MAX_TEXTS = 400;   // per request
  const I18N_MAX_LEN = 500;   // per string
  const I18N_MAX_ENTRIES = 20000;   // per language
  const i18nDicts = new Map();   // lang -> { dict, size }
  const i18nInFlight = new Map();   // lang + '\n' + text -> Promise, so two requests never translate the same string twice

  function i18nDict(/** @type {string} */ lang) {
    let d = i18nDicts.get(lang);
    if (d) return d;
    const dict = Object.create(null);
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(I18N_DIR, `${lang}.json`), 'utf8'));
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        // an answer the service sent garbled (U+FFFD where letters were) is dropped and asked for again (from Riff 43.1)
        for (const [k, v] of Object.entries(saved)) if (typeof v === 'string' && v && !v.includes('\uFFFD')) dict[k] = v;
      }
    } catch (e) {}
    d = { dict, size: Object.keys(dict).length };
    i18nDicts.set(lang, d);
    return d;
  }

  function i18nSave(/** @type {string} */ lang) {
    try {
      fs.mkdirSync(I18N_DIR, { recursive: true });
      fs.writeFileSync(path.join(I18N_DIR, `${lang}.json`), JSON.stringify(i18nDicts.get(lang).dict));
    } catch (e) {
      logger.warn(`[i18n] could not save ${lang}: ${errMessage(e)}`);
    }
  }

  // Many strings per request, joined by newlines like the lyrics. When the lines don't come back one for one, each
  // half is tried on its own (down to single strings), so one odd string doesn't cost a request per string.
  // Resolves { out: a translation or null per string, missed: the strings never tried because the service stopped answering }.
  async function i18nTranslate(/** @type {string[]} */ texts, /** @type {string} */ lang) {
    /** @type {(string | null)[]} */
    const out = new Array(texts.length).fill(null);
    const tried = new Array(texts.length).fill(false);
    let reachable = true;
    const clean = (/** @type {string | undefined} */ s, /** @type {string} */ src) => {
      const v = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '';
      return v && v.length <= src.length * 4 + 60 && !v.includes('\uFFFD') ? v : null;
    };
    async function run(/** @type {number[]} */ idx) {
      if (!reachable || !idx.length) return;
      const lines = idx.map((i) => texts[i]);
      const got = await callTranslate(lines.join('\n'), lang);
      if (!got) { reachable = false; return; }
      if (got.length === lines.length) { idx.forEach((i, k) => { out[i] = clean(got[k], texts[i]); tried[i] = true; }); return; }
      if (idx.length === 1) { out[idx[0]] = clean(got.join(' '), texts[idx[0]]); tried[idx[0]] = true; return; }
      const mid = idx.length >> 1;
      await run(idx.slice(0, mid));
      await run(idx.slice(mid));
    }
    // the strings in groups of up to 1500 characters (as indexes), three groups at a time
    /** @type {number[][]} */
    const groups = [];
    /** @type {number[]} */
    let cur = [];
    let len = 0;
    texts.forEach((s, i) => {
      if (cur.length && len + s.length + 1 > 1500) { groups.push(cur); cur = []; len = 0; }
      cur.push(i);
      len += s.length + 1;
    });
    if (cur.length) groups.push(cur);
    let next = 0;
    const worker = async () => { while (reachable && next < groups.length) await run(groups[next++]); };
    await Promise.all([worker(), worker(), worker()]);
    return { out, missed: new Set(texts.filter((_, i) => !tried[i])) };
  }

  // { target, texts: [...] } -> { success, translations: [string|null], complete }; null: not translated, show the
  // English. complete is false when the service didn't answer for some of them (worth asking again later); a string it
  // answered with nothing usable stays null without that.
  async function handleI18nBatch(/** @type {unknown} */ target, /** @type {unknown} */ rawTexts) {
    const lang = String(target || '');
    if (!I18N_LANG_RE.test(lang)) return { status: 400, body: { success: false, error: 'bad language' } };
    const texts = (Array.isArray(rawTexts) ? rawTexts : []).slice(0, I18N_MAX_TEXTS)
      .map((s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : ''))
      .map((s) => (s && s.length <= I18N_MAX_LEN ? s : ''));
    if (lang === 'en') return { status: 200, body: { success: true, translations: texts.map((s) => s || null), complete: true } };
    const d = i18nDict(lang);
    /** @type {Set<Promise<Set<string>>>} */
    const waits = new Set();
    /** @type {string[]} */
    const need = [];
    for (const s of new Set(texts)) {
      if (!s || s in d.dict) continue;
      const key = `${lang}\n${s}`;
      if (i18nInFlight.has(key)) waits.add(i18nInFlight.get(key));
      else need.push(s);
    }
    if (need.length) {
      const job = i18nTranslate(need, lang).then(({ out, missed }) => {
        let added = 0;
        out.forEach((tr, i) => {
          if (!tr || need[i] in d.dict || d.size >= I18N_MAX_ENTRIES) return;
          d.dict[need[i]] = tr;
          d.size++;
          added++;
        });
        if (added) i18nSave(lang);
        return missed;
      }).catch((e) => { logger.warn(`[i18n] ${errMessage(e)}`); return new Set(need); }).finally(() => {
        for (const s of need) i18nInFlight.delete(`${lang}\n${s}`);
      });
      for (const s of need) i18nInFlight.set(`${lang}\n${s}`, job);
      waits.add(job);
    }
    const missed = new Set();
    for (const m of await Promise.all(waits)) for (const s of m || []) missed.add(s);
    const translations = texts.map((s) => (s && s in d.dict ? d.dict[s] : null));
    return { status: 200, body: { success: true, translations, complete: !texts.some((s) => s && !(s in d.dict) && missed.has(s)) } };
  }

  // everything this device translated into `target` before: the app loads it in one go at start
  function i18nAll(/** @type {unknown} */ target) {
    const lang = String(target || '');
    if (!I18N_LANG_RE.test(lang)) return { status: 400, body: { success: false, error: 'bad language' } };
    return { status: 200, body: { success: true, translations: lang === 'en' ? {} : i18nDict(lang).dict } };
  }

  async function routeTranslate(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    let body = '';
    req.on('data', (/** @type {Buffer} */ chunk) => { if (res.writableEnded) return; body += chunk; if (body.length > MAX_BODY_BYTES) { body = ''; req.removeAllListeners('data'); req.removeAllListeners('end'); res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'payload too large' })); req.resume(); } });
    req.on('end', () => {
      const payload = safeJsonParse(body, {});
      const raw = payload.texts || payload.lines || [];
      // a null or number among the lines used to throw outside any handler and leave the request hanging
      const texts = Array.isArray(raw) ? raw.map((t) => (typeof t === 'string' ? t : t == null ? '' : String(t))) : [];
      const targetLang = typeof (payload.targetLang || payload.to) === 'string' ? (payload.targetLang || payload.to) : 'en';
      handleTranslate(req, res, texts, targetLang).catch((e) => {
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      });
    });
    return;
  }

  async function routeI18nBatch(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const reply = (/** @type {HttpOutcome} */ r) => { res.writeHead(r.status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r.body)); };
    if (req.method === 'GET') return reply(i18nAll(parsedUrl.query.target));
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    let body = '';
    req.on('data', (/** @type {Buffer} */ chunk) => { if (res.writableEnded) return; body += chunk; if (body.length > MAX_BODY_BYTES) { body = ''; req.removeAllListeners('data'); req.removeAllListeners('end'); res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'payload too large' })); req.resume(); } });
    req.on('end', () => {
      const payload = safeJsonParse(body, {}) || {};
      handleI18nBatch(payload.target || payload.targetLang || payload.to, payload.texts).then(reply, (e) => {
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      });
    });
    return;
  }

  return {
    routes: [
      { path: '/api/translate', method: 'POST', handle: routeTranslate },
      { path: '/api/i18n-batch', handle: routeI18nBatch },
    ],
  };
};
