// @ts-check
// Playlists, favorites and history in IndexedDB instead of localStorage (docs/adr/0001, action item 1).
// localStorage holds ~5 MB for everything; a big library filled it and saving anything failed. These three lists
// now live in IndexedDB (no such cap) and every other key stays where it was.
//
// How: profiles-core.js routes every localStorage key through one raw store ({ get, set, remove, keys }). This
// file wraps that store, so profiles, Sync, backups and the rest of the app keep calling localStorage as before.
// IndexedDB is async and localStorage is not, so the lists are read into memory once at start-up (app.js waits
// for `ready`) and every change is written back in the background.
//  - First start: the lists move from localStorage into IndexedDB, then leave localStorage.
//  - A copy in localStorage always wins over IndexedDB at start-up: it is either data not moved yet or a change
//    saved there because the page was closing before IndexedDB had it (see `pagehide`).
//  - IndexedDB missing or broken before the move (some private windows): everything stays in localStorage.
//  - IndexedDB failing after the move: the lists are in there and nowhere else. Try again a few times, then go
//    'unavailable': changes stay in memory only, because anything saved to localStorage would win over the real
//    lists at the next start. app.js tells the user and sync.js stays off (it would read the gaps as deletions).
//  - The queue, Encore's listening and the skip counts are big and written often, so they live in here too
//    (MORE). Their copies in localStorage move over at the next start, like the lists did.
//  - Playlists are saved one by one: each playlist is a record of its own ("<key>#pl:<id>", in the order kept in
//    "<key>#order"), and a change writes only the playlists that changed, not all of them. The app still reads and
//    writes the whole list as one text (localStorage.getItem('devsize_playlists')); this file puts it together at
//    start-up and takes it apart on the way in. The old single record moves over at the first save.
// No DOM: test/library-store.test.js runs this in Node with a fake database.
(function (/** @type {{ UrielLibraryStore?: { store?: ReturnType<typeof createStore> | null, ready?: Promise<string> }, indexedDB?: IDBFactory, addEventListener?: Window['addEventListener'] }} */ root) {
  const LISTS = ['devsize_playlists', 'devsize_favorites', 'devsize_history'];
  const MORE = ['uriel_queue_state', 'uriel_listens_v1', 'uriel_playlist_skips_v1'];
  const KEYS = [...LISTS, ...MORE];
  // every profile's copy too ("uriel_p:<id>:devsize_playlists", profiles-core.js)
  const isLibraryKey = (/** @type {string} */ k) => KEYS.some((l) => k === l || (k.startsWith('uriel_p:') && k.endsWith(':' + l)));
  const isPlaylistsKey = (/** @type {string} */ k) => k === 'devsize_playlists' || (k.startsWith('uriel_p:') && k.endsWith(':devsize_playlists'));
  const ORDER = '#order';
  const ONE = '#pl:';

  // a list of playlists as one text plus each playlist's own text; null when it can't be kept one by one
  // (not a list, a playlist without an id, or two with the same id): then it is kept whole, as before
  /** @typedef {{ whole: string, ids: string[], parts: string[] }} Split */
  /** @param {unknown} list @returns {Split | null} */
  function splitList(list) {
    if (!Array.isArray(list)) return null;
    const ids = [];
    const parts = [];
    const seen = new Set();
    for (const pl of list) {
      if (!pl || typeof pl !== 'object' || Array.isArray(pl)) return null;
      const id = /** @type {{ id?: unknown }} */ (pl).id;
      if (typeof id !== 'string' || !id || seen.has(id)) return null;
      seen.add(id);
      ids.push(id);
      parts.push(JSON.stringify(pl));
    }
    return { whole: `[${parts.join(',')}]`, ids, parts };
  }
  /** @param {string} text */
  const splitText = (text) => { try { return splitList(JSON.parse(text)); } catch (e) { return null; } };
  // set once the lists have moved: from then on a slow IndexedDB is waited for, never skipped (skipping would
  // show empty lists, and the next change would overwrite the real ones)
  const MOVED = 'uriel_library_idb';
  const FIRST_OPEN_MS = 8000;
  const MOVED_OPEN_MS = 20000; // long enough for a slow disk; after this the app says so instead of a blank window
  const RETRY_MS = [300, 1200];

  // base: the real localStorage ({ get, set, remove, keys }); db: { loadAll() -> Map, put(k, v), del(k), and
  // batch(puts, dels) to change several records at once, all or nothing }
  /** @typedef {{ get(k: string): string | null, set(k: string, v: string): void, remove(k: string): void, keys(): string[] }} KvBase */
  /** @typedef {{ loadAll(): Promise<Map<string, unknown>>, put(k: string, v: string): unknown, del(k: string): unknown, batch?(puts: [string, string][], dels: string[]): unknown }} KvDb */
  /** @param {KvBase} base @param {KvDb} db @param {{ onError?: (e: unknown, key?: string) => void, timeoutMs?: number, movedTimeoutMs?: number, retryMs?: number[] }} [o] */
  function createStore(base, db, { onError = () => {}, timeoutMs = FIRST_OPEN_MS, movedTimeoutMs = MOVED_OPEN_MS, retryMs = RETRY_MS } = {}) {
    /** @type {Map<string, string | null>} */
    const mem = new Map();
    const seq = new Map(); // a write's number per key, so an older write finishing late can't undo a newer one
    const pending = new Set(); // keys IndexedDB doesn't have yet
    let mode = 'starting'; // 'starting' | 'idb' | 'local' | 'unavailable'
    let closing = false;
    // playlists: what the database holds for each list (its order, each playlist's text, an old single record)
    /** @type {Map<string, { order: string, parts: Map<string, string>, single: boolean }>} */
    const saved = new Map();
    // the split the app made of the text it is about to save (prepare), so it isn't read back in
    /** @type {Split | null} */
    let prepared = null;
    /** @type {Map<string, Split | null>} */
    const splits = new Map();

    const keep = (/** @type {string} */ k, /** @type {string} */ v) => { try { base.set(k, v); return true; } catch (e) { onError(e, k); return false; } };
    const batch = (/** @type {[string, string][]} */ puts, /** @type {string[]} */ dels) => (db.batch
      ? db.batch(puts, dels)
      : Promise.all([...puts.map(([k, v]) => db.put(k, v)), ...dels.map((k) => db.del(k))]));
    // only the playlists that changed are written; the ones that went are deleted; all in one go
    /** @param {string} k @param {string | null | undefined} v @param {Split | null | undefined} split */
    function writePlaylists(k, v, split) {
      const had = saved.get(k) || { order: '', parts: new Map(), single: false };
      /** @type {[string, string][]} */
      const puts = [];
      const dels = [];
      /** @type {{ order: string, parts: Map<string, string>, single: boolean }} */
      let next;
      if (v == null || !split) {
        // removed, or kept whole
        for (const id of had.parts.keys()) dels.push(k + ONE + id);
        if (had.order) dels.push(k + ORDER);
        if (v == null) { if (had.single) dels.push(k); } else puts.push([k, v]);
        next = { order: '', parts: new Map(), single: v != null };
      } else {
        const parts = new Map();
        split.ids.forEach((id, i) => {
          parts.set(id, split.parts[i]);
          if (had.parts.get(id) !== split.parts[i]) puts.push([k + ONE + id, split.parts[i]]);
        });
        const order = JSON.stringify(split.ids);
        if (order !== had.order) puts.push([k + ORDER, order]);
        for (const id of had.parts.keys()) if (!parts.has(id)) dels.push(k + ONE + id);
        if (had.single) dels.push(k);
        next = { order, parts, single: false };
      }
      if (!puts.length && !dels.length) return Promise.resolve();
      // the next change compares with this one at once, even while this is still being written (writes go in turn)
      saved.set(k, next);
      return Promise.resolve(batch(puts, dels)).catch((e) => {
        // not known what got written: the next save writes every playlist again and deletes all the old ones
        const unknown = new Map();
        for (const id of [...had.parts.keys(), ...next.parts.keys()]) unknown.set(id, '\0');
        saved.set(k, { order: '\0', parts: unknown, single: true });
        throw e;
      });
    }
    /** @param {string} k */
    function write(k) {
      const n = (seq.get(k) || 0) + 1;
      seq.set(k, n);
      pending.add(k);
      const v = mem.has(k) ? mem.get(k) : null;
      if (closing) { if (v == null) base.remove(k); else keep(k, v); }
      const split = splits.get(k);
      splits.delete(k);
      const saving = isPlaylistsKey(k) ? writePlaylists(k, v, v == null ? null : split !== undefined ? split : splitText(v)) : v == null ? db.del(k) : db.put(k, v);
      Promise.resolve(saving).then(() => {
        if (seq.get(k) !== n) return;
        pending.delete(k);
        // the copy kept while closing (or not moved yet) isn't needed now
        if (!closing) base.remove(k);
      }, (e) => {
        onError(e, k);
        if (seq.get(k) === n && v != null) keep(k, v);
      });
    }

    // closing, ready and mode are added below, once what they use exists
    /** @type {KvBase & { closing: (on?: boolean) => void, ready: Promise<string>, mode: () => string, prepare: (list: unknown) => string }} */
    const store = /** @type {never} */ ({
      get: (/** @type {string} */ k) => {
        if (!isLibraryKey(k)) return base.get(k);
        if (mode === 'idb') return mem.has(k) ? mem.get(k) : null;
        return mode === 'unavailable' && mem.has(k) ? mem.get(k) : base.get(k);
      },
      set: (/** @type {string} */ k, /** @type {string} */ v) => {
        if (mode === 'unavailable' && isLibraryKey(k)) { mem.set(k, String(v)); return; }
        if (mode !== 'idb' || !isLibraryKey(k)) return base.set(k, v);
        mem.set(k, String(v));
        if (isPlaylistsKey(k) && prepared && prepared.whole === v) splits.set(k, prepared);
        prepared = null;
        write(k);
      },
      remove: (/** @type {string} */ k) => {
        if (mode === 'unavailable' && isLibraryKey(k)) { mem.set(k, null); return; }
        if (mode !== 'idb' || !isLibraryKey(k)) return base.remove(k);
        mem.delete(k);
        base.remove(k);
        write(k);
      },
      keys: () => {
        const out = base.keys();
        if (mode === 'idb') for (const k of mem.keys()) if (!out.includes(k)) out.push(k);
        if (mode === 'unavailable') for (const [k, v] of mem) { const at = out.indexOf(k); if (v == null) { if (at >= 0) out.splice(at, 1); } else if (at < 0) out.push(k); }
        return out;
      },
    });

    // the page is going (closing, reloading for another profile): what IndexedDB hasn't confirmed goes to
    // localStorage too, which wins at the next start
    store.closing = (on = true) => {
      closing = on;
      if (on) for (const k of pending) { const v = mem.get(k); if (v != null) keep(k, v); }
    };

    const loadWithin = (/** @type {number} */ ms) => {
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;
      return Promise.race([
        Promise.resolve().then(() => db.loadAll()),
        new Promise((_, no) => { timer = setTimeout(() => no(new Error('IndexedDB took too long')), ms); }),
      ]).finally(() => clearTimeout(timer));
    };

    // what the database holds, into memory; playlists kept one by one are put back together in their order
    /** @param {Map<string, unknown>} found */
    function read(found) {
      /** @type {Map<string, { order?: string, parts: Map<string, string> }>} */
      const lists = new Map();
      const listOf = (/** @type {string} */ k) => lists.get(k) || (lists.set(k, { parts: new Map() }), /** @type {{ order?: string, parts: Map<string, string> }} */ (lists.get(k)));
      for (const [rk, v] of found) {
        if (typeof v !== 'string') continue;
        const o = rk.endsWith(ORDER) ? rk.slice(0, -ORDER.length) : '';
        const at = rk.indexOf(ONE);
        if (o && isPlaylistsKey(o)) listOf(o).order = v;
        else if (at > 0 && isPlaylistsKey(rk.slice(0, at))) listOf(rk.slice(0, at)).parts.set(rk.slice(at + ONE.length), v);
        else if (isLibraryKey(rk)) {
          mem.set(rk, v);
          if (isPlaylistsKey(rk)) saved.set(rk, { order: '', parts: new Map(), single: true });
        }
      }
      for (const [k, { order, parts }] of lists) {
        /** @type {string[]} */
        let ids = [];
        try { const o = JSON.parse(order || '[]'); if (Array.isArray(o)) ids = o.filter((id) => typeof id === 'string' && parts.has(id)); } catch (e) {}
        // a playlist whose place was lost still counts
        for (const id of parts.keys()) if (!ids.includes(id)) ids.push(id);
        const had = saved.get(k);
        saved.set(k, { order: order || '', parts, single: !!(had && had.single) });
        const text = `[${ids.map((id) => parts.get(id)).join(',')}]`;
        const old = mem.get(k);
        if (old == null) { mem.set(k, text); continue; }
        // an old single record next to the new ones: an older Uriel saved it after this one. Its playlists win,
        // and the ones only kept here stay (merged by id), then everything is saved one by one again.
        let merged = null;
        try {
          const a = JSON.parse(old);
          const b = JSON.parse(text);
          if (Array.isArray(a) && Array.isArray(b)) {
            const ids2 = new Set(a.map((pl) => pl && pl.id));
            merged = JSON.stringify([...a, ...b.filter((pl) => pl && !ids2.has(pl.id))]);
          }
        } catch (e) {}
        mem.set(k, merged || text);
        write(k);
      }
    }

    async function start() {
      const moved = base.get(MOVED) === '1';
      /** @type {Map<string, unknown> | undefined} */
      let found;
      if (moved) {
        // the lists are only in there: a slow database gets time and a broken one more tries
        for (let attempt = 0; !found; attempt++) {
          try {
            found = /** @type {Map<string, unknown>} */ (await loadWithin(movedTimeoutMs));
          } catch (e) {
            onError(e);
            if (attempt >= retryMs.length || /too long/.test(e instanceof Error ? e.message : '')) { mode = 'unavailable'; return mode; }
            await new Promise((r) => setTimeout(r, retryMs[attempt]));
          }
        }
      } else {
        try {
          // before anything has moved, localStorage still has it all: don't hold the app up for a stuck database
          found = /** @type {Map<string, unknown>} */ (await loadWithin(timeoutMs));
        } catch (e) {
          onError(e);
          mode = 'local';
          return mode;
        }
      }
      read(found);
      mode = 'idb';
      // not moved yet, or saved while the page was closing: localStorage's copy is the newer one
      for (const k of base.keys()) {
        if (!isLibraryKey(k)) continue;
        const v = base.get(k);
        if (v == null) continue;
        mem.set(k, v);
        write(k);
      }
      if (!moved) keep(MOVED, '1');
      return mode;
    }
    store.ready = start();
    store.mode = () => mode;
    // the app's playlists as the text to save: the split it makes on the way is used instead of reading the text
    // back in, so saving a big library costs what JSON.stringify did before
    store.prepare = (/** @type {unknown} */ list) => {
      const split = splitList(list);
      prepared = split;
      return split ? split.whole : JSON.stringify(list);
    };
    return store;
  }

  // IndexedDB: one table of key → text
  /** @param {IDBFactory} indexedDB @param {string} [name] */
  function idbBackend(indexedDB, name = 'mural-library') {
    /** @type {Promise<IDBDatabase> | null} */
    let opening = null;
    const open = () => opening || (opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('IndexedDB is blocked'));
    }).catch((e) => { opening = null; throw e; })); // a retry opens it again rather than repeating this failure
    const tx = (/** @type {IDBTransactionMode} */ mode, /** @type {(s: IDBObjectStore) => IDBRequest} */ fn) => open().then((db) => new Promise((resolve, reject) => {
      const t = db.transaction('kv', mode);
      const out = fn(t.objectStore('kv'));
      t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('IndexedDB write was cancelled'));
    }));
    return {
      loadAll: () => open().then((db) => new Promise((resolve, reject) => {
        const map = new Map();
        const req = db.transaction('kv', 'readonly').objectStore('kv').openCursor();
        req.onsuccess = () => { const c = req.result; if (!c) return resolve(map); map.set(String(c.key), c.value); c.continue(); };
        req.onerror = () => reject(req.error);
      })),
      put: (/** @type {string} */ k, /** @type {string} */ v) => tx('readwrite', (s) => s.put(v, k)),
      del: (/** @type {string} */ k) => tx('readwrite', (s) => s.delete(k)),
      // one transaction: all of it is saved or none of it
      batch: (/** @type {[string, string][]} */ puts, /** @type {string[]} */ dels) => tx('readwrite', (s) => {
        /** @type {IDBRequest | undefined} */
        let last;
        for (const k of dels) last = s.delete(k);
        for (const [k, v] of puts) last = s.put(v, k);
        return /** @type {IDBRequest} */ (last);
      }),
    };
  }

  // for profiles-core.js: wrap the raw store it built, once
  /** @param {KvBase} base */
  function attach(base) {
    if (root.UrielLibraryStore && root.UrielLibraryStore.store) return root.UrielLibraryStore.store;
    let idb = null;
    try { idb = root.indexedDB || null; } catch (e) {}
    if (!idb) return null;
    const store = createStore(base, idbBackend(idb), { onError: (e, k) => { try { console.warn('library storage', k || '', e); } catch (_) {} } });
    // only the page calls this, where this file has put itself on window
    const own = /** @type {NonNullable<typeof root.UrielLibraryStore>} */ (root.UrielLibraryStore);
    own.store = store;
    own.ready = store.ready;
    if (root.addEventListener) {
      root.addEventListener('pagehide', () => store.closing(true));
      root.addEventListener('beforeunload', () => store.closing(true));
      root.addEventListener('pageshow', () => store.closing(false));
    }
    return store;
  }

  const api = { LISTS, MORE, MOVED, ORDER, ONE, isLibraryKey, isPlaylistsKey, splitList, createStore, idbBackend, attach, ready: Promise.resolve('local'), store: /** @type {ReturnType<typeof createStore> | null} */ (null) };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.UrielLibraryStore = api;
})(typeof window !== 'undefined' ? window : globalThis);
