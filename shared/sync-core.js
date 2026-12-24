// @ts-check
// Uriel sync, the part that decides what wins: every synced thing (a playlist, a favorite, a history entry,
// a setting) carries the time it last changed on any device, and when two devices meet the newer version
// wins item by item. Removing something leaves a dated "tombstone" so the removal spreads too. No network,
// no DOM: sync.js runs it in the app, test/sync-core.test.js in Node.
(function (/** @type {Record<string, unknown>} */ root) {
  // FNV-1a: cheap content fingerprint to notice "this item changed"
  /** @param {string} str */
  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16).padStart(8, '0');
  }
  const fingerprint = (/** @type {unknown} */ v) => hash(typeof v === 'string' ? v : JSON.stringify(v));

  // SHA-256 for the link handshake (WebCrypto isn't available in every WebView context)
  /** @type {number[]} */
  const K = [];
  /** @type {number[]} */
  const H0 = [];
  (() => {
    /** @type {number[]} */
    const primes = [];
    for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p)) primes.push(n);
    const frac = (/** @type {number} */ x) => ((x - Math.floor(x)) * 0x100000000) >>> 0;
    primes.forEach((p, i) => { K[i] = frac(Math.cbrt(p)); if (i < 8) H0[i] = frac(Math.sqrt(p)); });
  })();
  /** @param {string} str */
  function sha256(str) {
    const bytes = new TextEncoder().encode(str);
    const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const dv = new DataView(padded.buffer);
    const bits = bytes.length * 8;
    dv.setUint32(padded.length - 8, Math.floor(bits / 0x100000000));
    dv.setUint32(padded.length - 4, bits >>> 0);
    const h = H0.slice();
    const w = new Uint32Array(64);
    const ror = (/** @type {number} */ x, /** @type {number} */ n) => (x >>> n) | (x << (32 - n));
    for (let off = 0; off < padded.length; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
      for (let i = 16; i < 64; i++) {
        const s0 = ror(w[i - 15], 7) ^ ror(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = ror(w[i - 2], 17) ^ ror(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let [a, b, c, d, e, f, g, k] = h;
      for (let i = 0; i < 64; i++) {
        const t1 = (k + (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const t2 = ((ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      [a, b, c, d, e, f, g, k].forEach((v, i) => { h[i] = (h[i] + v) | 0; });
    }
    return h.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
  }

  /** @typedef {[number, string] | [number, string, number]} Meta */
  // meta entry: [changedAt, fingerprint] or [changedAt, '', 1] for a removal
  const isGone = (/** @type {Meta | null | undefined} */ m) => !!(m && m[2]);

  // Notes what changed in a list since the last look. The first look (prev === null) dates everything to `base`
  // (long ago), so data that was there before linking never overrides a real edit made elsewhere.
  /** @template T @param {Record<string, Meta> | null} prev @param {T[]} items @param {(item: T) => string} keyOf @param {number} now @param {number} [base] */
  function stampList(prev, items, keyOf, now, base = 1) {
    /** @type {Record<string, Meta>} */
    const meta = {};
    const first = !prev;
    prev = prev || {};
    const seen = new Set();
    for (const it of items || []) {
      const k = keyOf(it);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      const fp = fingerprint(it);
      const p = prev[k];
      meta[k] = p && !isGone(p) && p[1] === fp ? p : [first ? base : now, fp];
    }
    for (const [k, p] of Object.entries(prev)) {
      if (seen.has(k)) continue;
      meta[k] = isGone(p) ? p : [now, '', 1];
    }
    return meta;
  }

  // newer wins; on a tie the bigger fingerprint, so both devices pick the same one
  /** @param {Meta | undefined} l @param {Meta | undefined} r */
  function remoteWins(l, r) {
    if (!r) return false;
    if (!l) return true;
    if (r[0] !== l[0]) return r[0] > l[0];
    return (r[1] || '') > (l[1] || '');
  }

  // Merges a list item by item. Keeps this device's order; things only the other device has go at the end.
  /** @template T @param {{ items?: T[], meta?: Record<string, Meta> }} local @param {{ items?: T[], meta?: Record<string, Meta> }} remote @param {(item: T) => string} keyOf @param {{ sort?: (a: T, b: T) => number, cap?: number }} [opts] */
  function mergeList(local, remote, keyOf, opts = {}) {
    /** @type {Map<string, T>} */
    const lItems = new Map();
    /** @type {Map<string, T>} */
    const rItems = new Map();
    for (const it of local.items || []) { const k = keyOf(it); if (k && !lItems.has(k)) lItems.set(k, it); }
    for (const it of remote.items || []) { const k = keyOf(it); if (k && !rItems.has(k)) rItems.set(k, it); }
    /** @type {Record<string, Meta>} */
    const meta = {};
    /** @type {Record<string, 'l' | 'r'>} */
    const pick = {};
    for (const k of new Set([...Object.keys(local.meta || {}), ...Object.keys(remote.meta || {})])) {
      const l = (local.meta || {})[k], r = (remote.meta || {})[k];
      const useRemote = remoteWins(l, r) && (isGone(r) || rItems.has(k));
      meta[k] = /** @type {Meta} */ (useRemote ? r : (l || r));
      pick[k] = useRemote ? 'r' : 'l';
    }
    /** @type {T[]} */
    const out = [];
    const take = (/** @type {string} */ k) => {
      if (isGone(meta[k])) return;
      const it = pick[k] === 'r' ? rItems.get(k) : lItems.get(k);
      if (it !== undefined) out.push(it);
    };
    const placed = new Set();
    for (const k of lItems.keys()) { placed.add(k); take(k); }
    for (const k of rItems.keys()) if (!placed.has(k)) { placed.add(k); take(k); }
    let items = out;
    if (opts.sort) items = items.slice().sort(opts.sort);
    if (opts.cap) items = items.slice(0, opts.cap);
    const changed = items.length !== (local.items || []).length
      || items.some((it, i) => fingerprint(it) !== fingerprint((local.items || [])[i]));
    return { items, meta, changed };
  }

  // settings: one value per key (null = not set)
  /** @param {Record<string, Meta> | null} prev @param {Record<string, unknown>} values @param {number} now @param {number} [base] */
  function stampMap(prev, values, now, base = 1) {
    /** @type {Record<string, Meta>} */
    const meta = {};
    const first = !prev;
    prev = prev || {};
    for (const [k, v] of Object.entries(values)) {
      const fp = v == null ? '' : fingerprint(v);
      const p = prev[k];
      meta[k] = p && p[1] === fp ? p : [first ? base : now, fp];
    }
    return meta;
  }

  /** @param {{ values: Record<string, unknown>, meta: Record<string, Meta> }} local @param {{ values?: Record<string, unknown>, meta?: Record<string, Meta> }} remote */
  function mergeMap(local, remote) {
    const values = { ...local.values }, meta = { ...local.meta };
    const changedKeys = [];
    const remoteValues = remote.values || {};
    for (const [k, r] of Object.entries(remote.meta || {})) {
      if (!(k in remoteValues)) continue;
      if (!remoteWins(meta[k], r)) continue;
      meta[k] = r;
      if (values[k] !== remoteValues[k]) { values[k] = remoteValues[k]; changedKeys.push(k); }
    }
    return { values, meta, changedKeys };
  }

  // { id: { t, del?, ... } }: devices in the group, other devices' listening stats, what they're playing
  /** @template {{ t: number }} V @param {Record<string, V>} local @param {Record<string, V> | null | undefined} remote @param {string | null} [skipId] */
  function mergeById(local, remote, skipId) {
    const out = { ...local };
    let changed = false;
    for (const [id, r] of Object.entries(remote || {})) {
      if (id === skipId || !r || typeof r.t !== 'number') continue;
      if (!out[id] || r.t > out[id].t) { out[id] = r; changed = true; }
    }
    return { value: out, changed };
  }

  // tombstones only have to outlive the time a device can stay away; after that they're dropped
  /** @param {Record<string, Meta> | null | undefined} meta @param {number} now @param {number} maxAge */
  function pruneMeta(meta, now, maxAge) {
    /** @type {Record<string, Meta>} */
    const out = {};
    for (const [k, m] of Object.entries(meta || {})) if (!isGone(m) || now - m[0] < maxAge) out[k] = m;
    return out;
  }

  // ---------- relay server (TURN) ----------
  // Two devices on networks that block direct connections (mobile data, guest or office Wi-Fi) can still reach
  // each other through a relay: a TURN server the user sets in Settings → Sync. It only passes on the encrypted
  // WebRTC traffic; it never sees the data. The setting travels to linked devices with the rest of the state, the
  // newer one winning, so it only has to be typed on one device. { urls: [] } is a removed relay (it spreads too).
  /** @typedef {{ urls: string[], username: string, credential: string, t: number }} Relay */
  const RELAY_MAX_URLS = 4;
  const RELAY_MAX_LEN = 256;
  const HOST = '(?:\\[[0-9a-f:.]+\\]|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)';
  const TURN_URL = new RegExp(`^turns?:${HOST}(?::(\\d{1,5}))?(?:\\?transport=(?:udp|tcp))?$`, 'i');
  // a username or password: plain text on one line
  const plain = (/** @type {unknown} */ s) => typeof s === 'string' && s.length > 0 && s.length <= RELAY_MAX_LEN && !/[\u0000-\u001f\u007f]/.test(s);

  // one relay address as typed: turn:host:port, turns:host, or just host[:port] (taken as turn:)
  /** @param {unknown} raw @returns {string | null} */
  function relayUrl(raw) {
    let s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    if (!/^[a-z]+:/i.test(s) || /^[^:/]+:\d+$/.test(s)) s = `turn:${s}`;
    s = s.replace(/^turn(s?):\/\//i, 'turn$1:'); // turn://host is a common slip
    const m = TURN_URL.exec(s);
    if (!m) return null;
    if (m[1] && (+m[1] < 1 || +m[1] > 65535)) return null;
    return s.replace(/^turns?/i, (x) => x.toLowerCase());
  }

  // what's stored, or what a linked device sent: a relay as Uriel saves it, or null when it isn't one
  /** @param {unknown} r @returns {Relay | null} */
  function cleanRelay(r) {
    if (!r || typeof r !== 'object') return null;
    const o = /** @type {Record<string, unknown>} */ (r);
    if (typeof o.t !== 'number' || !isFinite(o.t) || o.t < 0 || !Array.isArray(o.urls)) return null;
    if (!o.urls.length) return { urls: [], username: '', credential: '', t: o.t }; // removed
    if (o.urls.length > RELAY_MAX_URLS || !o.urls.every((u) => typeof u === 'string' && relayUrl(u) === u)) return null;
    if (!plain(o.username) || !plain(o.credential)) return null;
    return { urls: [...new Set(/** @type {string[]} */ (o.urls))], username: /** @type {string} */ (o.username), credential: /** @type {string} */ (o.credential), t: o.t };
  }

  // the form in Settings → Sync: addresses separated by spaces, commas or lines, a username and a password
  /** @param {unknown} servers @param {unknown} username @param {unknown} password @param {number} now
   *  @returns {{ relay: Relay, error?: undefined } | { error: string, relay?: undefined }} */
  function parseRelay(servers, username, password, now) {
    const parts = String(servers == null ? '' : servers).split(/[\s,;]+/).filter(Boolean);
    if (!parts.length) return { error: 'Enter the address of your relay server, like turn:relay.example.com:3478.' };
    /** @type {string[]} */
    const urls = [];
    for (const p of parts) {
      const u = relayUrl(p);
      // what was typed stays out of the message: it's shown translated, and only Uriel's own words may be (i18n.js)
      if (!u) return { error: "That isn't a relay address. A relay address looks like turn:relay.example.com:3478." };
      if (!urls.includes(u)) urls.push(u);
    }
    if (urls.length > RELAY_MAX_URLS) return { error: 'A relay server can have up to 4 addresses.' };
    const user = String(username == null ? '' : username).trim();
    const pass = String(password == null ? '' : password);
    if (!plain(user) || !plain(pass)) return { error: 'A relay server needs its username and password.' };
    return { relay: { urls, username: user, credential: pass, t: now } };
  }

  // the newer relay wins; at the same moment the content decides, so every device ends up with the same one
  /** @param {unknown} local @param {unknown} remote @returns {{ value: Relay | null, changed: boolean }} */
  function mergeRelay(local, remote) {
    const mine = cleanRelay(local);
    const theirs = cleanRelay(remote);
    if (!theirs) return { value: mine, changed: false };
    if (!mine || theirs.t > mine.t || (theirs.t === mine.t && fingerprint(theirs) > fingerprint(mine))) {
      return { value: theirs, changed: !mine || fingerprint(theirs) !== fingerprint(mine) };
    }
    return { value: mine, changed: false };
  }

  // the ICE servers WebRTC gets: the STUN servers that find a direct route, then the relay for when there's none
  /** @param {unknown} relay @param {RTCIceServer[]} stun @returns {RTCIceServer[]} */
  function iceServers(relay, stun) {
    const r = cleanRelay(relay);
    return r && r.urls.length ? [...stun, { urls: r.urls, username: r.username, credential: r.credential }] : [...stun];
  }

  const api = { hash, fingerprint, sha256, stampList, mergeList, stampMap, mergeMap, mergeById, pruneMeta, isGone, relayUrl, cleanRelay, parseRelay, mergeRelay, iceServers };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.UrielSyncCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
