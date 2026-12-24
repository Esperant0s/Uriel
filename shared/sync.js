// @ts-check
// Uriel sync (free, no account): link your devices with a code or a QR code, and playlists,
// favorites, history, Encore stats, the look of the app and what you're listening to stay the same on all of
// them. There is no Uriel server and no account: every device keeps its own data, and linked devices talk to
// each other directly (WebRTC, encrypted) whenever they're open at the same time. A public PeerJS server only
// introduces them to each other; it never sees the data. Where a network blocks direct connections, a relay
// server (TURN) set in Settings → Sync carries the encrypted traffic instead. Merging (who wins when both
// changed) is in sync-core.js.
(() => {
  if (!window.UrielSyncCore || !window.localStorage) return;
  const Core = window.UrielSyncCore;
  // UI language (i18n.js); without it everything stays English
  const I18n = window.UrielI18n || (() => { const f = (/** @type {unknown} */ s, /** @type {unknown[]} */ ...a) => String(s).replace(/\{(\d)\}/g, (_, i) => (a[i] != null ? String(a[i]) : '')); return { T: (/** @type {unknown} */ s) => s, Tf: f, Tm: f, Th: f, text: (/** @type {HTMLElement} */ el, /** @type {unknown} */ s, /** @type {unknown[]} */ ...a) => { if (el) el.textContent = f(s, ...a); } }; })();

  const LINK_PAGE = 'https://esperant0s.github.io/Uriel/link.html';
  const DAY = 864e5;
  const LINK_TTL = 5 * 60e3;
  const KEEP_TOMBSTONES = 120 * DAY;
  const CONTINUE_WITHIN = 12 * 3600e3;

  const K = {
    device: 'uriel_sync_device', group: 'uriel_sync_group', members: 'uriel_sync_members', meta: 'uriel_sync_meta',
    listens: 'uriel_sync_listens', np: 'uriel_sync_np', cats: 'uriel_sync_cats', seen: 'uriel_sync_seen',
    dismissed: 'uriel_sync_np_dismissed', invite: 'uriel_sync_invite', relay: 'uriel_sync_relay',
  };

  // ---------- what is kept and sent ----------
  /** @typedef {{ name: string, kind: string, t: number, del?: number }} SyncMember */
  /** @typedef {{ t: number, name: string, track: ReturnType<typeof trackInfo>, pos: number, playing: boolean }} SyncNowPlaying */
  /** @typedef {{ t: number, name: string, db: unknown }} SyncListens */
  /** @typedef {[number, string] | [number, string, number]} SyncMeta */
  // a playlist, song, album or artist in one of the synced lists
  /** @typedef {{ id?: string | number, name?: string, title?: string, artist?: string, platform?: string, url?: string, playedAt?: number }} SyncItem */
  /** @typedef {{ members?: Record<string, SyncMember>, lists?: Record<string, { items?: SyncItem[], meta?: Record<string, SyncMeta> }>, settings?: { values?: Record<string, unknown>, meta?: Record<string, SyncMeta> }, listens?: Record<string, SyncListens>, np?: Record<string, SyncNowPlaying>, relay?: SyncRelay }} SyncState */
  // the relay server from Settings → Sync (sync-core.js cleanRelay); { urls: [] } is a removed one
  /** @typedef {{ urls: string[], username: string, credential: string, t: number }} SyncRelay */
  // what linked devices send each other (t says which kind)
  /** @typedef {{ t?: string, id?: string, name?: string, kind?: string, nonce?: string, mac?: string, s?: SyncState, np?: Record<string, SyncNowPlaying>, group?: { id: string, secret: string }, members?: Record<string, SyncMember>, relay?: unknown, from?: { id?: string, name?: string } }} SyncMsg */

  // ---------- storage ----------
  let applying = false; // writes made by sync itself (not the user) don't count as local changes
  const rawSet = Storage.prototype.setItem;
  const rawRemove = Storage.prototype.removeItem;
  /** @returns {any} what was saved as JSON (or fb), so its shape is whatever the caller saved there */
  const read = (/** @type {string} */ k, /** @type {unknown} */ fb = null) => { try { const v = localStorage.getItem(k); return v == null ? fb : JSON.parse(v); } catch (e) { return fb; } };
  const write = (/** @type {string} */ k, /** @type {unknown} */ v) => { applying = true; try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} finally { applying = false; } };
  const writeRaw = (/** @type {string} */ k, /** @type {string | null | undefined} */ v) => { applying = true; try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} finally { applying = false; } };
  const hex = (/** @type {number} */ n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');

  const platform = (() => { try { return window.Capacitor && window.Capacitor.getPlatform ? window.Capacitor.getPlatform() : 'web'; } catch (e) { return 'web'; } })();
  function defaultName() {
    const ua = navigator.userAgent || '';
    if (platform === 'ios') return /iPad/.test(ua) ? 'iPad' : 'iPhone';
    if (platform === 'android') return 'Android phone';
    if (/Windows/.test(ua)) return 'Windows PC';
    if (/Mac/.test(ua)) return 'Mac';
    if (/Linux/.test(ua)) return 'Linux PC';
    return 'Computer';
  }
  const kind = platform === 'ios' || platform === 'android' ? 'phone' : 'computer';
  /** @type {{ id: string, name: string }} */
  let device = read(K.device);
  if (!device || !device.id) { device = { id: hex(16), name: defaultName() }; write(K.device, device); }

  /** @type {{ id: string, secret: string } | null} */
  let group = read(K.group);
  /** @type {Record<string, SyncMember>} */
  let members = read(K.members, {});
  /** @type {{ lists?: Record<string, Record<string, SyncMeta>>, settings?: Record<string, SyncMeta>, listensT?: number }} */
  let meta = read(K.meta) || {};
  /** @type {Record<string, SyncListens>} */
  let listens = read(K.listens, {}); // other devices' Encore data
  /** @type {Record<string, SyncNowPlaying>} */
  let np = read(K.np, {}); // what each device last played
  /** @type {Record<string, number>} */
  let seen = read(K.seen, {});
  const catsOn = () => ({ library: true, history: true, look: true, continue: true, ...read(K.cats, {}) });

  const active = () => !!group;
  const liveMembers = () => Object.entries(members).filter(([id, m]) => id !== device.id && m && !m.del);

  // ---------- what syncs ----------
  const trackKey = (/** @type {SyncItem | null | undefined} */ t) => {
    if (!t) return '';
    const p = t.platform || 'youtube';
    if (t.id) return `${p}:${t.id}`;
    if (t.url) return `${p}:${t.url}`;
    return `${p}:${(t.title || '').trim().toLowerCase()}|${(t.artist || '').trim().toLowerCase()}`;
  };
  // a followed artist is its YouTube Music channel when known (namesakes stay apart), otherwise its name
  const artistKey = (/** @type {SyncItem | null | undefined} */ a) => (!a ? '' : a.id ? `id:${a.id}` : a.name ? `name:${String(a.name).trim().toLowerCase()}` : '');
  /** @type {Record<string, { key: string, cat: string, id: (item: SyncItem) => string, sort?: (a: SyncItem, b: SyncItem) => number, cap?: number }>} */
  const LISTS = {
    playlists: { key: 'devsize_playlists', cat: 'library', id: (p) => (p && p.id ? String(p.id) : '') },
    favorites: { key: 'devsize_favorites', cat: 'library', id: trackKey },
    albums: { key: 'uriel_saved_albums', cat: 'library', id: (a) => (a && a.id ? String(a.id) : '') },
    artists: { key: 'uriel_followed_artists', cat: 'library', id: artistKey },
    history: { key: 'devsize_history', cat: 'history', id: (t) => (trackKey(t) ? `${trackKey(t)}@${t.playedAt || 0}` : ''), sort: (a, b) => (b.playedAt || 0) - (a.playedAt || 0), cap: 100 },
  };
  // the look of the app; sizes, volume, folders and anything else that belongs to one device stay local
  const SETTINGS = ['uriel_theme', 'uriel_my_themes', 'uriel_theme_mode', 'uriel_theme_accent',
    'uriel_mesh_brightness', 'uriel_mesh_cfg', 'uriel_font', 'uriel_corner_radius', 'uriel_glass_blur', 'uriel_ui_alpha', 'uriel_text_alpha',
    'uriel_cover_bg_brightness', 'devsize_vfx', 'uriel_lyrics_word_style', 'uriel_lyrics_ease', 'uriel_lyrics_speed',
    'uriel_lyrics_gradient_tightness', 'uriel_gradient_tight', 'uriel_wavy_progress', 'uriel_progress_knob', 'uriel_progress_bg',
    'uriel_highlight_buttons', 'uriel_track_art', 'uriel_tr_enabled', 'uriel_tr_lang', 'uriel_tr_auto', 'uriel_crossfade',
    'uriel_icon_pack', 'uriel_adv_intensity_bg', 'uriel_lyrics_source', 'uriel_word_source', 'uriel_track_trims',
    'uriel_blocked_artists', 'uriel_blocked_tracks'];
  const LISTENS_KEY = 'uriel_listens_v1';
  const WATCH = new Map(/** @type {[string, string][]} */ ([...Object.entries(LISTS).map(([n, l]) => [l.key, n]), ...SETTINGS.map((k) => [k, 'settings']), [LISTENS_KEY, 'listens']]));

  /** @returns {SyncItem[]} */
  const listItems = (/** @type {string} */ name) => { const v = read(LISTS[name].key, []); return Array.isArray(v) ? v : []; };
  const settingValues = () => Object.fromEntries(SETTINGS.map((k) => [k, localStorage.getItem(k)]));
  const lists = () => meta.lists || (meta.lists = {});

  // the lists couldn't be read (library-store.js): what looks missing isn't deleted, so nothing here may say it is
  const libraryUnavailable = () => { const L = window.UrielLibraryStore; return !!(L && L.store && L.store.mode() === 'unavailable'); };

  function stamp(/** @type {string} */ name) {
    if (libraryUnavailable()) return;
    const now = Date.now();
    if (name === 'settings') meta.settings = Core.stampMap(meta.settings || null, settingValues(), now);
    else lists()[name] = Core.pruneMeta(Core.stampList(lists()[name] || null, listItems(name), LISTS[name].id, now), now, KEEP_TOMBSTONES);
  }
  const saveMeta = () => write(K.meta, meta);

  function ownListens() {
    const E = window.UrielEncore;
    const db = E && E.own ? E.own() : read(LISTENS_KEY);
    return db ? { t: meta.listensT || 1, name: device.name, db } : null;
  }

  // the part of this device's state the other side gets; `only` limits it to what just changed
  /** @param {string[]} [only] */
  function snapshot(only) {
    const want = (/** @type {string} */ x) => !only || only.includes(x);
    const cats = catsOn();
    /** @type {SyncState} */
    const s = { members };
    for (const [name, l] of Object.entries(LISTS)) {
      if (!cats[l.cat] || !want(name)) continue;
      stamp(name);
      (s.lists || (s.lists = {}))[name] = { items: listItems(name), meta: lists()[name] };
    }
    if (cats.look && want('settings')) { stamp('settings'); s.settings = { values: settingValues(), meta: meta.settings }; }
    if (cats.history && want('listens')) { const mine = ownListens(); s.listens = { ...listens, ...(mine ? { [device.id]: mine } : {}) }; }
    if (cats.continue && want('np')) s.np = np;
    // the relay isn't one of the switches: it's how the devices reach each other at all
    if (want('relay')) { const r = Core.cleanRelay(read(K.relay)); if (r) s.relay = r; }
    saveMeta();
    return s;
  }

  // ---------- applying what another device sent ----------
  function applyRemote(/** @type {SyncState | null | undefined} */ r) {
    if (!r || typeof r !== 'object') return false;
    let any = false;
    const changedKeys = [];
    if (r.members) {
      const m = Core.mergeById(members, r.members, null);
      if (m.changed) { members = m.value; write(K.members, members); any = true; }
      if (members[device.id] && members[device.id].del) { leaveLocally('This device was unlinked'); return true; }
    }
    const cats = catsOn();
    for (const [name, l] of Object.entries(LISTS)) {
      const theirs = r.lists && r.lists[name];
      if (!theirs || !cats[l.cat]) continue;
      stamp(name);
      const res = Core.mergeList({ items: listItems(name), meta: lists()[name] }, theirs, l.id, { sort: l.sort, cap: l.cap });
      lists()[name] = res.meta;
      // history entries are per play, but the app keeps one per song: a song played on both devices would show twice
      if (name === 'history') {
        const seen = new Set();
        res.items = res.items.filter((t) => { const k = trackKey(t); if (seen.has(k)) return false; seen.add(k); return true; });
      }
      if (res.changed) { write(l.key, res.items); changedKeys.push(l.key); }
    }
    if (r.settings && cats.look) {
      stamp('settings');
      // only the settings that sync, as strings: anything else a linked device sends (the sync server, custom
      // CSS, a background file path) would otherwise be written into this device's storage as it is
      /** @type {{ values: Record<string, unknown>, meta: Record<string, SyncMeta> }} */
      const theirs = { values: {}, meta: {} };
      for (const k of SETTINGS) {
        // a device still on Muriel or Mural sends the same settings as muriel_x
        const sent = r.settings.meta && r.settings.meta[k] ? k : k.replace(/^uriel_/, 'muriel_');
        const v = r.settings.values && r.settings.values[sent];
        if (r.settings.meta && r.settings.meta[sent] && (v === null || typeof v === 'string')) { theirs.values[k] = v; theirs.meta[k] = r.settings.meta[sent]; }
      }
      const res = Core.mergeMap({ values: settingValues(), meta: meta.settings || {} }, theirs);
      meta.settings = res.meta;
      res.changedKeys.forEach((k) => { writeRaw(k, /** @type {string | null} */ (res.values[k])); changedKeys.push(k); });
    }
    if (r.listens && cats.history) {
      const res = Core.mergeById(listens, r.listens, device.id);
      if (res.changed) {
        listens = res.value;
        write(K.listens, listens);
        any = true;
        try { window.UrielEncore && window.UrielEncore.refresh && window.UrielEncore.refresh(); } catch (e) {}
      }
    }
    if (r.np && cats.continue) {
      const res = Core.mergeById(np, r.np, device.id);
      if (res.changed) { np = res.value; write(K.np, np); any = true; updateContinue(); }
    }
    if (r.relay) {
      const res = Core.mergeRelay(read(K.relay), r.relay);
      if (res.changed && res.value) { write(K.relay, res.value); useRelay(); relayNote = null; any = true; }
    }
    saveMeta();
    if (changedKeys.length) {
      any = true;
      try { window.UrielCore && window.UrielCore.reloadFromStorage(changedKeys); } catch (e) { console.warn('[sync] reload', e); }
    }
    if (any) render();
    return any || changedKeys.length > 0;
  }

  // ---------- noticing local changes ----------
  const dirty = new Set();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let flushTimer;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let listensTimer = null;
  function noteLocal(/** @type {string} */ key) {
    if (!group) return;
    const what = WATCH.get(key);
    if (what === 'listens') {
      meta.listensT = Date.now();
      // Encore saves every few seconds while music plays; the others get it every two minutes
      if (!listensTimer) listensTimer = setTimeout(() => { listensTimer = null; saveMeta(); broadcast(snapshot(['listens'])); }, 120e3);
      return;
    }
    dirty.add(what);
    clearTimeout(flushTimer);
    flushTimer = setTimeout(() => { const only = [...dirty]; dirty.clear(); broadcast(snapshot(only)); }, 400);
  }
  Storage.prototype.setItem = function (/** @type {string} */ key, /** @type {string} */ value) {
    const r = rawSet.call(this, key, value);
    if (!applying && this === window.localStorage && WATCH.has(key)) noteLocal(key);
    return r;
  };
  Storage.prototype.removeItem = function (/** @type {string} */ key) {
    const r = rawRemove.call(this, key);
    if (!applying && this === window.localStorage && WATCH.has(key)) noteLocal(key);
    return r;
  };

  // ---------- connections ----------
  // Peer ids on the public PeerJS server. Only the device with the smaller id dials, so two devices never
  // open two connections to each other.
  const peerId = (/** @type {string} */ id) => `uriel-${id}`;
  // PeerJS's built-in TURN relays (eu-0 / us-0.turn.peerjs.com) no longer exist: their names don't resolve, and every
  // connection logged a burst of "Failed to resolve address" errors trying them. Google's STUN servers find the
  // route between two devices, and the relay server from Settings → Sync (uriel_sync_relay) carries the traffic
  // where there is none. A sync server set in uriel_sync_server (with its own config) still wins over both.
  const STUN = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  const iceConfig = () => ({ iceServers: Core.iceServers(read(K.relay), STUN) });
  const serverOpts = () => ({ debug: 0, config: iceConfig(), ...(read('uriel_sync_server') || {}) });
  const hasRelay = () => { const r = Core.cleanRelay(read(K.relay)); return !!(r && r.urls.length); };
  /** @type {UrielPeer | null} */
  let peer = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let peerRetry;
  /** @type {ReturnType<typeof setInterval> | null} */
  let dialTimer = null;
  /** @typedef {{ conn: UrielPeerConn, ok: boolean, id: string | null, created: number }} SyncConn */
  /** @type {Map<string, SyncConn>} */
  const conns = new Map();

  // PeerJS and the QR code maker load the first time sync needs them, not on every start of the app
  /** @type {Record<string, Promise<void>>} */
  const libs = {};
  const loadLib = (/** @type {string} */ src) => libs[src] || (libs[src] = new Promise((resolve, reject) => {
    const tag = document.createElement('script');
    tag.src = src;
    tag.onload = () => resolve();
    tag.onerror = () => { delete libs[src]; tag.remove(); reject(new Error(`${src} did not load`)); };
    document.head.appendChild(tag);
  }));
  // true when PeerJS is here; otherwise loads it and runs `then` once it is
  const havePeer = (/** @type {() => void} */ then) => {
    if (typeof window.Peer === 'function') return true;
    loadLib('assets/peerjs.min.js').then(then, () => {});
    return false;
  };

  function startPeer() {
    if (peer || !active() || libraryUnavailable() || !havePeer(startPeer)) return;
    const Peer = /** @type {NonNullable<typeof window.Peer>} */ (window.Peer);
    /** @type {UrielPeer} */
    let p;
    try { p = new Peer(peerId(device.id), serverOpts()); } catch (e) { peer = null; return; }
    peer = p;
    p.on('open', () => { dialAll(); });
    p.on('connection', (conn) => accept(conn, false));
    p.on('disconnected', () => { setTimeout(() => { if (peer && !peer.destroyed && peer.disconnected) try { peer.reconnect(); } catch (e) {} }, 3000); });
    p.on('error', (err) => {
      const type = err && err.type;
      if (type === 'peer-unavailable') return; // that device just isn't open right now
      if (type === 'unavailable-id' || type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed') {
        stopPeer();
        clearTimeout(peerRetry);
        peerRetry = setTimeout(startPeer, type === 'unavailable-id' ? 15000 : 30000);
      }
    });
    if (dialTimer) clearInterval(dialTimer);
    dialTimer = setInterval(dialAll, 12000);
  }
  function stopPeer() {
    if (dialTimer) clearInterval(dialTimer);
    dialTimer = null;
    for (const { conn } of conns.values()) try { conn.close(); } catch (e) {}
    conns.clear();
    if (peer) { try { peer.destroy(); } catch (e) {} peer = null; }
    render();
  }
  function dialAll() {
    if (!peer || peer.disconnected || document.hidden) return;
    for (const [id] of liveMembers()) {
      if (!(device.id < id)) continue;
      const st = conns.get(id);
      if (st && (st.ok || Date.now() - st.created < 15000)) continue;
      if (st) { try { st.conn.close(); } catch (e) {} conns.delete(id); } // that device wasn't there; try again
      const p = peer;
      try { accept(p.connect(peerId(id), { reliable: true }), true, id); } catch (e) {}
    }
  }

  // a new or removed relay counts from the next connection on; the ones already open keep going as they are
  function useRelay() {
    if (read('uriel_sync_server')) return;
    for (const p of [peer, linking && linking.peer]) {
      const o = p && /** @type {{ options?: { config?: object } }} */ (/** @type {unknown} */ (p)).options;
      if (o) o.config = iceConfig();
    }
    if (active()) dialAll();
  }

  // Both sides prove they hold the group secret before anything else is exchanged.
  /** @param {UrielPeerConn} conn @param {boolean} outgoing @param {string} [expectId] */
  function accept(conn, outgoing, expectId) {
    const g = group;
    if (!conn || !g) return;
    const nonce = hex(16);
    /** @type {SyncConn} */
    const st = { conn, ok: false, id: expectId || null, created: Date.now() };
    if (expectId) conns.set(expectId, st);
    const fail = () => { try { conn.close(); } catch (e) {} };
    conn.on('open', () => conn.send({ t: 'hi', id: device.id, nonce, v: 1 }));
    conn.on('data', (data) => {
      if (!data || typeof data !== 'object') return;
      const msg = /** @type {SyncMsg} */ (data);
      if (msg.t === 'hi' && msg.id) {
        const m = members[msg.id];
        if (m && m.del && msg.nonce && conn.peer === peerId(msg.id)) {
          // it was unlinked while it was away: tell it (proven with the group secret) instead of letting it knock forever
          conn.send({ t: 'bye', mac: Core.sha256(`${g.secret}|${msg.nonce}|bye`) });
          setTimeout(fail, 500);
          return;
        }
        if (msg.id === device.id || !m || conn.peer !== peerId(msg.id) || (expectId && msg.id !== expectId)) return fail();
        if (!outgoing) {
          const old = conns.get(msg.id);
          if (old && old.conn !== conn) try { old.conn.close(); } catch (e) {}
          st.id = msg.id;
          conns.set(msg.id, st);
        }
        conn.send({ t: 'proof', mac: Core.sha256(`${g.secret}|${msg.nonce}|${device.id}`) });
        return;
      }
      if (msg.t === 'hi') return fail();
      if (msg.t === 'proof') {
        if (!st.id || msg.mac !== Core.sha256(`${g.secret}|${nonce}|${st.id}`)) return fail();
        st.ok = true;
        seen[st.id] = Date.now();
        write(K.seen, seen);
        conn.send({ t: 'state', s: snapshot() });
        render();
        return;
      }
      if (msg.t === 'bye' && (st.ok || msg.mac === Core.sha256(`${g.secret}|${nonce}|bye`))) {
        fail();
        leaveLocally('This device was unlinked');
        return;
      }
      if (!st.ok || !st.id) return;
      seen[st.id] = Date.now();
      if (msg.t === 'state') {
        // pass what was new on to the other linked devices too (three or more devices)
        if (applyRemote(msg.s)) broadcast(snapshot(), st.id);
      } else if (msg.t === 'np') {
        if (applyRemote({ np: msg.np })) broadcast({ np }, st.id);
      } else if (msg.t === 'handoff') {
        const C = window.UrielCore;
        if (C && C.state.isPlaying) { C.togglePlay(); if (C.toast) C.toast(I18n.Tm('Now playing on another device'), 'info'); }
      }
    });
    const gone = () => { if (st.id && conns.get(st.id) === st) conns.delete(st.id); write(K.seen, seen); render(); };
    conn.on('close', gone);
    conn.on('error', gone);
  }

  /** @param {SyncState} state @param {string} [exceptId] */
  function broadcast(state, exceptId) {
    if (!state) return;
    for (const [id, st] of conns) if (st.ok && id !== exceptId) try { st.conn.send({ t: 'state', s: state }); } catch (e) {}
  }
  function sendTo(/** @type {string} */ id, /** @type {SyncMsg} */ msg) { const st = conns.get(id); if (st && st.ok) try { st.conn.send(msg); } catch (e) {} }

  // ---------- linking ----------
  const CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  const newCode = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
  const cleanCode = (/** @type {unknown} */ c) => String(c || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[O]/g, '0').slice(0, 8);
  const showCode = (/** @type {string} */ c) => `${c.slice(0, 4)}-${c.slice(4)}`;
  // knock: a device got through and is linking now
  /** @typedef {{ code: string, peer: UrielPeer, until: number, timer: ReturnType<typeof setTimeout>, error: string, knock?: boolean }} SyncLinking */
  /** @type {SyncLinking | null} */
  let linking = null;
  // the devices found each other through the link service but couldn't open a connection: without a relay that
  // needs both on the same network, and some networks (mobile data, guest Wi-Fi) still block it (#39)
  const noDirect = () => (hasRelay()
    ? "Found your other device but couldn't connect to it, even through your relay server. Check the relay server in Settings → Sync and try again."
    : "Found your other device but couldn't connect to it. Put both on the same Wi-Fi (not mobile data or a guest network), or add a relay server in Settings → Sync, and try again.");

  function ensureGroup() {
    if (group) return;
    group = { id: hex(8), secret: hex(32) };
    members = { [device.id]: { name: device.name, kind, t: Date.now() } };
    write(K.group, group);
    write(K.members, members);
  }

  function startLinking() {
    if (libraryUnavailable() || !havePeer(startLinking)) return;
    stopLinking();
    ensureGroup();
    startPeer();
    const code = newCode();
    const Peer = /** @type {NonNullable<typeof window.Peer>} */ (window.Peer);
    const lp = new Peer(`uriel-link-${code.toLowerCase()}`, serverOpts());
    const link = { code, peer: lp, until: Date.now() + LINK_TTL, timer: setTimeout(stopLinking, LINK_TTL), error: '', knock: false };
    linking = link;
    lp.on('error', (err) => {
      if (!linking || linking.peer !== lp) return;
      if (err && err.type === 'unavailable-id') { startLinking(); return; }
      linking.error = "Couldn't reach the link service. Check your internet connection.";
      render();
    });
    lp.on('connection', (conn) => {
      // shown right away, so this device doesn't sit there silent while the other one tries
      link.knock = true;
      link.error = '';
      render();
      const failed = setTimeout(() => { if (linking && linking.peer === lp) { linking.knock = false; linking.error = noDirect(); render(); } }, 20000);
      conn.on('data', (data) => {
        const msg = /** @type {SyncMsg | null} */ (data);
        if (!msg || msg.t !== 'join' || !msg.id || msg.id === device.id) return;
        clearTimeout(failed);
        members = { ...members, [msg.id]: { name: String(msg.name || 'Device').slice(0, 40), kind: msg.kind === 'phone' ? 'phone' : 'computer', t: Date.now() } };
        write(K.members, members);
        const relay = Core.cleanRelay(read(K.relay));
        conn.send({ t: 'welcome', group, members, ...(relay ? { relay } : {}), from: { id: device.id, name: device.name } });
        toast(I18n.Tm('Linked with {0}', members[msg.id].name));
        setTimeout(() => { stopLinking(); broadcast({ members }); }, 1500);
        [2000, 5000, 9000].forEach((ms) => setTimeout(dialAll, ms)); // the new device needs a moment to come online
      });
    });
    render();
  }
  function stopLinking() {
    if (!linking) return;
    clearTimeout(linking.timer);
    try { linking.peer.destroy(); } catch (e) {}
    linking = null;
    render();
  }

  /** @type {{ code?: string, busy?: boolean, error?: string } | null} */
  let joining = null;
  function joinWithCode(/** @type {unknown} */ raw) {
    if (libraryUnavailable()) return;
    const code = cleanCode(raw);
    if (code.length !== 8) { joining = { error: 'The code has 8 letters and numbers, like K7M2-9QXP.' }; render(); return; }
    if (!havePeer(() => joinWithCode(raw))) return;
    joining = { code, busy: true };
    render();
    const Peer = /** @type {NonNullable<typeof window.Peer>} */ (window.Peer);
    const tp = new Peer(`uriel-j-${hex(12)}`, serverOpts());
    const done = (/** @type {string} */ error) => { clearTimeout(timer); try { tp.destroy(); } catch (e) {} joining = error ? { code, error } : null; render(); };
    // a wrong code fails at once (peer-unavailable), so still waiting here means the device was found
    const timer = setTimeout(() => done(noDirect()), 20000);
    tp.on('error', (err) => done(err && err.type === 'peer-unavailable' ? 'No device is showing that code right now.' : "Couldn't reach the link service. Check your internet connection."));
    tp.on('open', () => {
      const conn = tp.connect(`uriel-link-${code.toLowerCase()}`, { reliable: true });
      conn.on('iceStateChanged', (st) => { if (st === 'failed') done(noDirect()); });
      conn.on('open', () => conn.send({ t: 'join', id: device.id, name: device.name, kind, v: 1 }));
      conn.on('data', (data) => {
        const msg = /** @type {SyncMsg | null} */ (data);
        if (!msg || msg.t !== 'welcome' || !msg.group || !msg.group.secret) return;
        if (group && group.id !== msg.group.id) leaveLocally();
        group = msg.group;
        members = Core.mergeById(msg.members || {}, { [device.id]: { name: device.name, kind, t: Date.now() } }, null).value;
        // this device takes on the look of the devices it joins (if the theme syncs), so linking never
        // swaps someone's theme at random: dated before everything there, its own look loses the first merge
        if (!meta.settings) { meta.settings = Core.stampMap(null, settingValues(), Date.now(), 0); saveMeta(); }
        // the relay that got this device through is the one the group uses from now on (if it's newer)
        if (msg.relay) { const res = Core.mergeRelay(read(K.relay), msg.relay); if (res.changed && res.value) write(K.relay, res.value); }
        write(K.group, group);
        write(K.members, members);
        toast(msg.from && msg.from.name ? I18n.Tm('Linked with {0}', msg.from.name) : I18n.Tm('Linked with your device'));
        wantCode = false;
        done('');
        stopPeer();
        startPeer();
      });
    });
  }

  function unlink(/** @type {string} */ id) {
    if (!members[id]) return;
    sendTo(id, { t: 'bye' });
    members = { ...members, [id]: { ...members[id], del: 1, t: Date.now() } };
    write(K.members, members);
    broadcast({ members });
    const st = conns.get(id);
    if (st) setTimeout(() => { try { st.conn.close(); } catch (e) {} }, 500);
    render();
  }
  function leave() {
    if (!group) return;
    members = { ...members, [device.id]: { ...(members[device.id] || { name: device.name, kind }), del: 1, t: Date.now() } };
    broadcast({ members });
    setTimeout(() => leaveLocally('This device left sync'), 600);
  }
  // keeps the music, playlists and everything else on this device; only the link is gone
  /** @param {string} [msg] */
  function leaveLocally(msg) {
    stopLinking();
    stopPeer();
    group = null; members = {}; meta = {}; listens = {}; np = {};
    [K.group, K.members, K.meta, K.listens, K.np, K.seen].forEach((k) => { try { rawRemove.call(localStorage, k); } catch (e) {} });
    try { window.UrielEncore && window.UrielEncore.refresh && window.UrielEncore.refresh(); } catch (e) {}
    updateContinue();
    if (msg) toast(I18n.Tm(msg));
    render();
  }

  // ---------- continue listening ----------
  const trackInfo = (/** @type {UrielTrack | null | undefined} */ t) => (t ? { id: t.id, title: t.title, artist: t.artist, album: t.album, thumbnail: t.thumbnail, platform: t.platform, url: t.url, duration: t.duration } : null);
  let npTimer = null, lastNpSent = 0;
  function publishNp(/** @type {boolean} */ force) {
    const C = window.UrielCore;
    if (!group || !catsOn().continue || !C || !C.state.currentTrack) return;
    const now = Date.now();
    if (!force && now - lastNpSent < 15000) return;
    lastNpSent = now;
    np = { ...np, [device.id]: { t: now, name: device.name, track: trackInfo(C.state.currentTrack), pos: Math.floor(C.audio.currentTime || 0), playing: !!C.state.isPlaying } };
    write(K.np, np);
    for (const [id, st] of conns) if (st.ok) try { st.conn.send({ t: 'np', np: { [device.id]: np[device.id] } }); } catch (e) {}
    updateContinue();
  }

  /** @type {HTMLElement | null} */
  let banner = null;
  // "Not now" quiets that device for half an hour, and for the song it was playing for good: a device that keeps
  // playing sends a fresh update every 15 s, so remembering only that update brought the banner straight back
  const DISMISS_FOR = 30 * 60e3;
  const songKey = (/** @type {ReturnType<typeof trackInfo>} */ t) => (t ? String(t.id || `${t.artist || ''} - ${t.title || ''}`) : '');
  const isDismissed = (/** @type {number | { key: string, until: number } | undefined} */ d, /** @type {SyncNowPlaying} */ e) => !!d && (d === e.t || (typeof d === 'object' && (Date.now() < d.until || d.key === songKey(e.track))));
  function dismiss(/** @type {string} */ id, /** @type {SyncNowPlaying} */ e) { write(K.dismissed, { ...read(K.dismissed, {}), [id]: { key: songKey(e.track), until: Date.now() + DISMISS_FOR } }); }
  function candidate() {
    const C = window.UrielCore;
    if (!group || !catsOn().continue || !C || C.state.isPlaying) return null;
    const mine = np[device.id];
    const dismissed = read(K.dismissed, {});
    /** @type {{ id: string, e: SyncNowPlaying, track: NonNullable<SyncNowPlaying['track']> } | null} */
    let best = null;
    for (const [id, e] of Object.entries(np)) {
      if (id === device.id || !e || !e.track || !members[id] || members[id].del) continue;
      if (Date.now() - e.t > CONTINUE_WITHIN || (mine && mine.t >= e.t) || isDismissed(dismissed[id], e)) continue;
      if (!best || e.t > best.e.t) best = { id, e, track: e.track };
    }
    return best;
  }
  function updateContinue() {
    const c = candidate();
    if (!c) { if (banner) { const b = banner; banner = null; b.classList.remove('show'); setTimeout(() => b.remove(), 400); } return; }
    const fmt = (/** @type {number} */ s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    if (!banner) {
      banner = document.createElement('div');
      banner.className = 'update-banner sync-continue';
      banner.setAttribute('role', 'status');
      banner.innerHTML = `
        <svg class="update-banner-star" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
        <div class="update-banner-text"><b></b><span></span></div>
        <button type="button" class="update-banner-later" data-i18n>Not now</button>
        <button type="button" class="update-banner-go" data-i18n>Play here</button>`;
      document.body.appendChild(banner);
      requestAnimationFrame(() => requestAnimationFrame(() => banner && banner.classList.add('show')));
    }
    const { id, e, track } = c;
    const live = e.playing && Date.now() - e.t < 60e3;
    I18n.text(banner.querySelector('b'), live ? 'Playing on {0}' : 'Continue from {0}', e.name);
    /** @type {HTMLElement} */ (banner.querySelector('span')).textContent = `${track.title || I18n.T('Unknown')}${track.artist ? ` · ${track.artist}` : ''} · ${fmt(e.pos || 0)}`;
    /** @type {HTMLElement} */ (banner.querySelector('.update-banner-later')).onclick = () => { dismiss(id, e); updateContinue(); };
    /** @type {HTMLElement} */ (banner.querySelector('.update-banner-go')).onclick = () => {
      const C = window.UrielCore;
      const at = (e.pos || 0) + (live ? (Date.now() - e.t) / 1000 : 0);
      dismiss(id, e);
      if (live) sendTo(id, { t: 'handoff' });
      C.playTrack(track);
      const seekOnce = () => { C.audio.removeEventListener('loadedmetadata', seekOnce); if (at > 3 && (!C.audio.duration || at < C.audio.duration - 5)) C.seek(at); };
      C.audio.addEventListener('loadedmetadata', seekOnce);
      updateContinue();
    };
  }

  // ---------- Settings → Sync ----------
  const esc = (/** @type {unknown} */ s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => /** @type {Record<string, string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const toast = (/** @type {UrielText} */ m) => { try { window.UrielCore && window.UrielCore.toast(m, 'info'); } catch (e) {} };
  // UI language (i18n.js): data-i18n marks Uriel's own words in the HTML below; names only ever go into {0} slots
  // phones hand outside links to the browser; the desktop app opens https links in the default browser
  const openUrl = (/** @type {string} */ u) => { if (platform === 'ios' || platform === 'android') location.href = u; else window.open(u, '_blank'); };
  const qrSvg = (/** @type {string} */ text) => {
    if (typeof window.qrcode !== 'function') { loadLib('assets/qrcode.js').then(render, () => {}); return ''; }
    const q = window.qrcode(0, 'M');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  };
  const ago = (/** @type {number | undefined} */ t) => {
    if (!t) return 'Not synced yet';
    const m = Math.round((Date.now() - t) / 60e3);
    if (m < 1) return 'Synced just now';
    if (m < 60) return `Synced ${m} min ago`;
    const h = Math.round(m / 60);
    return h < 48 ? `Synced ${h} h ago` : `Synced ${Math.round(h / 24)} days ago`;
  };
  const ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="12" height="9" rx="1.5"/><path d="M5 17h6"/><rect x="15" y="8" width="7" height="13" rx="1.5"/><path d="M18 18h1"/></svg>';
  const deviceIcon = (/** @type {string} */ k) => (k === 'phone'
    ? '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/></svg>'
    : '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>');

  /** @type {HTMLElement | null} */
  let section = null;
  function mount() {
    const nav = document.getElementById('settings-nav');
    const about = document.getElementById('settings-section-about');
    if (!nav || !about || section) return;
    const btn = document.createElement('button');
    btn.className = 'settings-nav-btn';
    btn.dataset.cat = 'sync';
    btn.innerHTML = `${ICON}<span data-i18n>Sync</span>`;
    nav.insertBefore(btn, nav.querySelector('[data-cat="storage"]') || nav.querySelector('[data-cat="about"]'));
    section = document.createElement('div');
    section.className = 'settings-section sync-section';
    section.dataset.cat = 'sync';
    /** @type {HTMLElement} */ (about.parentElement).insertBefore(section, about);
    section.addEventListener('click', onClick);
    section.addEventListener('submit', onSubmit);
    render();
  }

  // pieces shared by Settings → Sync and the invite on the home screen
  const linkButtons = () => `<div class="sync-row"><button class="btn-pill-primary" data-act="link" data-i18n>Show a code</button><button class="btn-outline-pill" data-act="want-code" data-i18n>I have a code</button></div>`;
  function linkPanel(/** @type {SyncLinking} */ linking) {
    const left = Math.max(0, Math.round((linking.until - Date.now()) / 1000));
    return `<div class="sync-pair">
      <div class="sync-qr">${qrSvg(`${LINK_PAGE}#${linking.code}`)}</div>
      <div class="sync-pair-text"><span>${I18n.Th("On your other device open {0}, or scan this with your phone's camera.", `<b>${esc(`${I18n.T('Settings')} → ${I18n.T('Sync')} → ${I18n.T('I have a code')}`)}</b>`)}</span>
      <div class="sync-code">${showCode(linking.code)}</div>
      ${linking.error ? `<span class="sync-note sync-error" data-i18n>${esc(linking.error)}</span>` : linking.knock ? '<span class="sync-note" data-i18n>Another device is linking…</span>' : `<span class="sync-note" data-countdown data-i18n>Works for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}</span>`}
      <div class="sync-row"><button class="btn-outline-pill" data-act="stop-link" data-i18n>Done</button></div></div></div>`;
  }
  function joinForm() {
    const note = joining && joining.error ? `<span class="sync-note sync-error" data-i18n>${esc(joining.error)}</span>`
      : joining && joining.busy ? '<span class="sync-note" data-i18n>Linking…</span>'
        : '<span class="sync-note" data-i18n>Enter the code your other device shows.</span>';
    return `<form class="sync-join">
      <input class="m3-input sync-code-input" placeholder="Code" data-i18n-attr="placeholder" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="9">
      <button class="btn-pill-primary" type="submit"${joining && joining.busy ? ' disabled' : ''} data-i18n>Link</button></form>${note}`;
  }
  let wantCode = false; // "I have a code" was tapped

  // ---------- Settings → Sync → Relay server ----------
  let relayEditing = false;
  /** @type {{ text: string, error?: boolean } | null} */
  let relayNote = null;
  let relayTesting = false;
  // Can this device reach the relay with that username and password? Asks the relay for an address of its own
  // (a "relay" ICE candidate) the way a real connection would, and nothing else: no other device is involved.
  /** @param {SyncRelay} relay @returns {Promise<{ ok: boolean, text: string }>} */
  async function testRelay(relay) {
    if (typeof RTCPeerConnection !== 'function') return { ok: false, text: "This device can't test a relay server." };
    /** @type {RTCPeerConnection} */
    let pc;
    try { pc = new RTCPeerConnection({ iceServers: Core.iceServers(relay, []), iceTransportPolicy: 'relay' }); } catch (e) { return { ok: false, text: "That relay address can't be used." }; }
    let refused = false;
    try {
      pc.addEventListener('icecandidateerror', (e) => { if (/** @type {RTCPeerConnectionIceErrorEvent} */ (e).errorCode === 401) refused = true; });
      const found = new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 12000);
        pc.addEventListener('icecandidate', (e) => {
          if (e.candidate && / typ relay /.test(e.candidate.candidate)) { clearTimeout(timer); resolve(true); }
          else if (!e.candidate) { clearTimeout(timer); resolve(false); }
        });
      });
      pc.createDataChannel('uriel-relay-test');
      await pc.setLocalDescription(await pc.createOffer());
      if (await found) return { ok: true, text: 'The relay server works.' };
      return { ok: false, text: refused ? "The relay server didn't accept that username or password." : "Couldn't reach the relay server. Check the address, and that the server is running." };
    } catch (e) {
      return { ok: false, text: "Couldn't reach the relay server. Check the address, and that the server is running." };
    } finally { try { pc.close(); } catch (e) {} }
  }
  async function runRelayTest() {
    const r = Core.cleanRelay(read(K.relay));
    if (!r || !r.urls.length || relayTesting) return;
    relayTesting = true; relayNote = { text: 'Testing the relay server…' }; render();
    const res = await testRelay(r);
    relayTesting = false; relayNote = { text: res.text, error: !res.ok }; render();
  }
  /** @param {SyncRelay} relay */
  function saveRelay(relay) {
    write(K.relay, relay);
    useRelay();
    broadcast(snapshot(['relay']));
  }
  function relayBlock() {
    const r = Core.cleanRelay(read(K.relay));
    const on = !!(r && r.urls.length);
    const note = relayNote ? `<span class="sync-note${relayNote.error ? ' sync-error' : ''}" data-i18n>${esc(relayNote.text)}</span>` : '';
    let body;
    if (relayEditing) {
      body = `<form class="sync-relay-form">
        <input class="m3-input sync-relay-server" placeholder="turn:relay.example.com:3478" data-no-i18n autocomplete="off" autocapitalize="off" spellcheck="false" value="${on && r ? esc(r.urls.join(' ')) : ''}">
        <input class="m3-input sync-relay-user" placeholder="Username" data-i18n-attr="placeholder" autocomplete="off" autocapitalize="off" spellcheck="false" value="${on && r ? esc(r.username) : ''}">
        <input class="m3-input sync-relay-pass" type="password" placeholder="Password" data-i18n-attr="placeholder" autocomplete="new-password" value="${on && r ? esc(r.credential) : ''}">
        <div class="sync-row"><button class="btn-pill-primary" type="submit" data-i18n>Save</button><button class="btn-outline-pill" type="button" data-act="relay-cancel" data-i18n>Cancel</button></div>
      </form>`;
    } else if (on && r) {
      body = `<span class="sync-note sync-relay-urls" data-no-i18n>${esc(r.urls.join(', '))}</span>
        <div class="sync-row"><button class="btn-outline-pill" data-act="relay-test"${relayTesting ? ' disabled' : ''} data-i18n>Test</button><button class="btn-outline-pill" data-act="relay-edit" data-i18n>Change</button><button class="btn-outline-pill" data-act="relay-remove" data-i18n>Remove</button></div>`;
    } else {
      body = '<div class="sync-row"><button class="btn-outline-pill" data-act="relay-edit" data-i18n>Add a relay server</button></div>';
    }
    return `<div class="m3-group"><div class="setting-item sync-block sync-relay">
      <span class="setting-name" data-i18n>Relay server</span>
      <span class="sync-note" data-i18n>For networks that block direct connections, like mobile data or office Wi-Fi: your devices connect through a TURN server you run or rent. It only passes on the encrypted traffic, and your linked devices use it too.</span>
      ${body}${note}</div></div>`;
  }

  function render() {
    renderInvite();
    if (!section) return;
    const cats = catsOn();
    const parts = [`<span class="settings-section-title" data-i18n>Sync <span class="sync-badge" data-i18n>New</span></span>`];
    // every profile on this device has its own group (its keys, device id included, are its own: profiles-core.js)
    const prof = window.UrielProfiles;
    const profNote = prof && prof.list().length > 1
      ? `<span>${I18n.Th('This links the profile “{0}”; every profile on this device links its own devices. Open the same profile on the other device before you link.', esc(prof.current().name))}</span>` : '';
    parts.push(`<div class="m3-group"><div class="setting-item"><div class="sync-intro">
      <b data-i18n>Your music on all your devices</b>
      <span data-i18n>Link your phone and computer: playlists, favorites, history, Encore stats and what you're listening to stay the same everywhere. Free, no account. Your data stays on your devices; linked devices talk to each other directly while they're open.</span>
      ${profNote}
    </div></div></div>`);
    if (group) {
      const rows = [`<div class="setting-item sync-device"><span class="sync-dev-icon">${deviceIcon(kind)}</span><div class="sync-dev-text"><b>${esc(device.name)}</b><span data-i18n>This device</span></div></div>`];
      for (const [id, m] of liveMembers()) {
        const on = conns.get(id)?.ok;
        rows.push(`<div class="setting-item sync-device"><span class="sync-dev-icon">${deviceIcon(m.kind)}</span><div class="sync-dev-text"><b>${esc(m.name)}</b><span class="${on ? 'sync-online' : ''}" data-i18n>${on ? 'Connected' : ago(seen[id])}</span></div><button class="btn-outline-pill" data-act="unlink" data-id="${esc(id)}" data-i18n>Unlink</button></div>`);
      }
      parts.push(`<div class="m3-group">${rows.join('')}</div>`);
    }
    const pairing = linking ? linkPanel(linking) : wantCode || (joining && (joining.busy || joining.error)) ? joinForm() : linkButtons();
    parts.push(`<div class="m3-group"><div class="setting-item sync-block">${group && !linking ? '<span class="setting-name" data-i18n>Link another device</span>' : ''}${pairing}</div></div>`);
    const sw = (/** @type {string} */ c, /** @type {string} */ name, /** @type {string} */ hint) => `<div class="setting-item"><div class="setting-item-top" style="align-items:center;"><div style="display:flex;flex-direction:column;gap:2px;"><span class="setting-name" data-i18n>${name}</span><span class="sync-note" data-i18n>${hint}</span></div><button class="effect-switch-btn${cats[c] ? ' active' : ''}" type="button" data-act="cat" data-cat-key="${c}" aria-label="${name}" data-i18n-attr="aria-label"><span class="thumb"></span></button></div></div>`;
    parts.push(`<div class="m3-group">
      ${sw('library', 'Library', 'Playlists, favorites, saved albums and the artists you follow')}
      ${sw('history', 'History and stats', 'Recently played and Encore')}
      ${sw('look', 'Theme', 'Same colors, font and lyrics style on every device')}
      ${sw('continue', 'Continue listening', 'Pick up where another device left off')}
    </div>`);
    parts.push(relayBlock());
    if (group) parts.push(`<div class="m3-group"><div class="setting-item sync-block"><div class="sync-row"><button class="btn-outline-pill" data-act="leave" data-i18n>Stop syncing this device</button></div></div></div>`);
    paint(section, parts.join(''));
  }

  // re-renders (a device connecting, the countdown) keep a half-typed code or relay, and the field being typed in
  const FIELDS = ['sync-code-input', 'sync-relay-server', 'sync-relay-user', 'sync-relay-pass'];
  function paint(/** @type {HTMLElement} */ el, /** @type {string} */ html) {
    /** @type {Record<string, string>} */
    const typed = {};
    for (const c of FIELDS) { const i = /** @type {HTMLInputElement | null} */ (el.querySelector(`.${c}`)); if (i) typed[c] = i.value; }
    const a = document.activeElement;
    const focused = a && el.contains(a) ? FIELDS.find((c) => a.classList.contains(c)) : undefined;
    el.innerHTML = html;
    for (const [c, v] of Object.entries(typed)) { const i = /** @type {HTMLInputElement | null} */ (el.querySelector(`.${c}`)); if (i) i.value = v; }
    if (focused) { const i = /** @type {HTMLInputElement | null} */ (el.querySelector(`.${focused}`)); if (i) i.focus(); }
  }

  // ---------- home screen: "Sync your devices?" ----------
  // asks once (until linked or "Not now"), then whether the theme should follow too, then links
  let inviteStep = 'ask';
  function renderInvite() {
    const box = document.getElementById('section-sync-invite');
    if (!box) return;
    // "Show a code" sets up the group right away: the card stays up while that code is on screen
    const show = (!group && read(K.invite) !== 'dismissed') || (inviteStep === 'pair' && !!linking);
    box.hidden = !show;
    if (!show) { if (box.innerHTML) box.innerHTML = ''; return; }
    let body;
    if (inviteStep === 'theme') {
      body = `<div class="sync-invite-text"><b data-i18n>Keep the same theme on every device?</b><span data-i18n>Colors, font and lyrics style follow you too. You can change this later in Settings → Sync.</span></div>
        <div class="sync-row"><button class="btn-pill-primary" data-act="theme-yes" data-i18n>Yes, sync my theme</button><button class="btn-outline-pill" data-act="theme-no" data-i18n>No, just my music</button></div>`;
    } else if (inviteStep === 'pair') {
      const pairing = linking ? linkPanel(linking) : wantCode || (joining && (joining.busy || joining.error)) ? joinForm() : linkButtons();
      body = `<div class="sync-invite-text"><b data-i18n>Link your other device</b><span data-i18n>Show a code here and enter it on the other device (or scan the QR code with your phone), or enter the code your other device shows.</span></div>${pairing}`;
    } else {
      body = `<div class="sync-invite-text"><b data-i18n>Sync your devices?</b><span data-i18n>Keep playlists, favorites and history the same on your phone and computer. Free, no account.</span></div>
        <div class="sync-row"><button class="btn-pill-primary" data-act="invite-setup" data-i18n>Set up sync</button><button class="btn-outline-pill" data-act="invite-dismiss" data-i18n>Not now</button></div>`;
    }
    paint(box, `<div class="sync-invite"><span class="sync-invite-icon">${ICON}</span><div class="sync-invite-body">${body}</div></div>`);
  }
  const mounted = new WeakSet();
  function mountInvite() {
    const box = document.getElementById('section-sync-invite');
    if (!box || mounted.has(box)) return;
    mounted.add(box);
    box.addEventListener('click', onClick);
    box.addEventListener('submit', onSubmit);
    renderInvite();
  }

  function onSubmit(/** @type {SubmitEvent} */ e) {
    e.preventDefault();
    const form = /** @type {HTMLElement} */ (e.target);
    if (form.classList.contains('sync-relay-form')) {
      const val = (/** @type {string} */ c) => { const i = /** @type {HTMLInputElement | null} */ (form.querySelector(`.${c}`)); return i ? i.value : ''; };
      const res = Core.parseRelay(val('sync-relay-server'), val('sync-relay-user'), val('sync-relay-pass'), Date.now());
      if (res.error !== undefined) { relayNote = { text: res.error, error: true }; render(); return; }
      saveRelay(res.relay);
      relayEditing = false;
      relayNote = null;
      // the form is gone now: the next render starts from what was saved
      form.querySelectorAll('input').forEach((i) => { i.value = ''; });
      render();
      runRelayTest();
      return;
    }
    const i = /** @type {HTMLInputElement | null} */ (form.querySelector('.sync-code-input'));
    if (i) joinWithCode(i.value);
  }
  function onClick(/** @type {MouseEvent} */ e) {
    const b = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('[data-act]'));
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'link') { wantCode = false; startLinking(); }
    else if (act === 'want-code') {
      const where = b.closest('#section-sync-invite') ? '#section-sync-invite' : '.sync-section';
      wantCode = true; joining = null; render();
      const f = /** @type {HTMLElement | null} */ (document.querySelector(`${where} .sync-code-input`));
      if (f) f.focus();
    }
    else if (act === 'stop-link') { wantCode = false; stopLinking(); }
    else if (act === 'unlink') { const id = b.dataset.id || ''; const m = members[id]; if (m && confirm(I18n.Tf('Unlink {0}? Its music stays on it, it just stops syncing.', m.name))) unlink(id); }
    else if (act === 'leave') { if (confirm(I18n.T('Stop syncing this device? Everything stays on it.'))) leave(); }
    else if (act === 'relay-edit') {
      relayEditing = true; relayNote = null; render();
      const f = /** @type {HTMLElement | null} */ (document.querySelector('.sync-section .sync-relay-server'));
      if (f) f.focus();
    }
    else if (act === 'relay-cancel') { relayEditing = false; relayNote = null; render(); }
    else if (act === 'relay-test') runRelayTest();
    else if (act === 'relay-remove') {
      if (confirm(I18n.T('Remove the relay server? Your linked devices stop using it too.'))) { saveRelay({ urls: [], username: '', credential: '', t: Date.now() }); relayNote = null; render(); }
    }
    else if (act === 'invite-setup') { inviteStep = 'theme'; renderInvite(); }
    else if (act === 'invite-dismiss') { write(K.invite, 'dismissed'); renderInvite(); }
    else if (act === 'theme-yes' || act === 'theme-no') { write(K.cats, { ...read(K.cats, {}), look: act === 'theme-yes' }); inviteStep = 'pair'; render(); }
    else if (act === 'cat') {
      const c = b.dataset.catKey || '';
      const next = { ...read(K.cats, {}), [c]: !catsOn()[c] };
      write(K.cats, next);
      render();
      if (next[c]) for (const [id] of conns) sendTo(id, { t: 'state', s: snapshot() });
    }
  }

  // ---------- links from the QR code (uriel://link?code=…) ----------
  function handleLink(/** @type {string} */ url) {
    // muriel:// is the same link from before the rename (the Sync page still makes it)
    const m = /^(?:uriel|muriel):\/\/link\/?\?(?:.*&)?code=([0-9A-Za-z-]+)/i.exec(String(url || ''));
    if (!m) return;
    if (window.showSettingsCategory) { const nav = document.getElementById('nav-settings'); if (nav) nav.click(); window.showSettingsCategory('sync'); }
    joinWithCode(m[1]);
  }
  window.addEventListener('uriel:deeplink', (e) => handleLink(/** @type {CustomEvent} */ (e).detail));
  // another language, or its words just came in: the sentences with names in them are built here
  window.addEventListener('uriel:i18n', () => { if (section || document.getElementById('section-sync-invite')) render(); });

  // ---------- start ----------
  function wake() {
    if (document.hidden) return;
    if (active()) { startPeer(); if (peer && peer.disconnected) try { peer.reconnect(); } catch (e) {} dialAll(); }
    updateContinue();
    render();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); else if (group) publishNp(true); });
  window.addEventListener('online', wake);
  setInterval(() => {
    if (!linking) return;
    const left = Math.max(0, Math.round((linking.until - Date.now()) / 1000));
    document.querySelectorAll('[data-countdown]').forEach((c) => { c.textContent = `Works for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`; });
  }, 1000);

  function hook() {
    const C = window.UrielCore;
    if (C && C.audio) {
      window.addEventListener('uriel:track', () => publishNp(true));
      C.audio.addEventListener('playing', () => { publishNp(true); updateContinue(); });
      C.audio.addEventListener('pause', () => publishNp(true));
      C.audio.addEventListener('timeupdate', () => publishNp(false));
    }
    mount();
    mountInvite();
    if (active()) startPeer();
    updateContinue();
  }
  if (window.UrielCore) hook(); else window.addEventListener('uriel:ready', hook, { once: true });

  window.UrielSync = {
    // other devices' Encore data, for encore.js
    listenDbs: () => (catsOn().history ? Object.entries(listens).filter(([id]) => id !== device.id && members[id] && !members[id].del).map(([, e]) => e.db).filter(Boolean) : []),
    status: () => ({ device, group: !!group, members, connected: [...conns].filter(([, s]) => s.ok).map(([id]) => id) }),
    // the ICE servers new connections get (the relay from Settings → Sync among them), for the smoke test
    iceServers: () => /** @type {{ config?: { iceServers?: RTCIceServer[] } }} */ (serverOpts()).config?.iceServers || [],
    link: startLinking,
    join: joinWithCode,
    handleLink,
    // before switching profiles (profiles.js): leaves the link service now instead of when the page goes
    stop: () => { stopLinking(); stopPeer(); },
  };
})();
