'use strict';

// library-store.js: playlists, favorites and history move from localStorage into IndexedDB (a fake one here)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../shared/library-store.js');
const P = require('../shared/profiles-core.js');

// the real localStorage, as profiles-core.js reaches it
function local(init = {}) {
  const m = new Map(Object.entries(init));
  return { m, get: (k) => (m.has(k) ? m.get(k) : null), set: (k, v) => { m.set(k, String(v)); }, remove: (k) => { m.delete(k); }, keys: () => [...m.keys()] };
}
// IndexedDB: answers after a tick, like the real one; `fail` makes it throw, `hang` never answers
function idb(init = {}, { fail = false, hang = false } = {}) {
  const m = new Map(Object.entries(init));
  const later = (fn) => (hang ? new Promise(() => {}) : new Promise((resolve, reject) => setImmediate(() => { if (fail) reject(new Error('broken')); else resolve(fn()); })));
  const writes = [];
  return {
    m, writes,
    loadAll: () => later(() => new Map(m)),
    put: (k, v) => later(() => { writes.push(k); m.set(k, v); }),
    del: (k) => later(() => { m.delete(k); }),
    batch: (puts, dels) => later(() => { dels.forEach((k) => m.delete(k)); puts.forEach(([k, v]) => { writes.push(k); m.set(k, v); }); }),
  };
}
// the playlists as the database holds them, put back together
const playlistsIn = (m, key = 'devsize_playlists') => {
  if (m.has(key)) return m.get(key);
  const order = m.get(key + L.ORDER);
  return order == null ? undefined : `[${JSON.parse(order).map((id) => m.get(key + L.ONE + id)).join(',')}]`;
};
const settle = () => new Promise((r) => setTimeout(r, 5));
const PL = JSON.stringify([{ id: 'pl_1', name: 'Road trip', tracks: [] }]);

test('first start: the lists move into IndexedDB and leave localStorage; settings stay', async () => {
  const ls = local({ devsize_playlists: PL, devsize_favorites: '[]', uriel_theme_mode: 'dark' });
  const db = idb();
  const s = L.createStore(ls, db);
  assert.equal(await s.ready, 'idb');
  await settle();
  assert.equal(playlistsIn(db.m), PL);
  assert.equal(db.m.has('devsize_playlists'), false, 'kept one by one, not as one record');
  assert.equal(ls.m.has('devsize_playlists'), false, 'out of localStorage, so it stops counting towards the 5 MB');
  assert.equal(ls.get('uriel_theme_mode'), 'dark');
  assert.equal(ls.get(L.MOVED), '1');
  assert.equal(s.get('devsize_playlists'), PL);
  assert.ok(s.keys().includes('devsize_playlists'), 'backups and profiles still see the key');
});

test('after the move, changes go to IndexedDB only, and come back at the next start', async () => {
  const ls = local({ [L.MOVED]: '1' });
  const db = idb({ devsize_favorites: '[]' });
  const s = L.createStore(ls, db);
  await s.ready;
  const big = JSON.stringify(Array.from({ length: 20000 }, (_, i) => ({ id: `v${i}`, title: `Song ${i}` })));
  s.set('devsize_favorites', big);
  assert.equal(s.get('devsize_favorites'), big, 'readable at once, without waiting for the database');
  await settle();
  assert.equal(ls.m.has('devsize_favorites'), false);
  const again = L.createStore(ls, db);
  await again.ready;
  assert.equal(again.get('devsize_favorites'), big);
  s.remove('devsize_favorites');
  await settle();
  assert.equal(db.m.has('devsize_favorites'), false);
});

test('closing the page: what IndexedDB has not confirmed is kept in localStorage, and wins next time', async () => {
  const ls = local({ [L.MOVED]: '1' });
  const hung = idb({ devsize_history: '[]' });
  const s = L.createStore(ls, { loadAll: hung.loadAll, put: () => new Promise(() => {}), del: () => new Promise(() => {}) });
  await s.ready;
  s.set('devsize_history', '[{"id":"last"}]');
  s.closing(true);
  assert.equal(ls.get('devsize_history'), '[{"id":"last"}]');
  const next = L.createStore(ls, hung);
  await next.ready;
  assert.equal(next.get('devsize_history'), '[{"id":"last"}]');
  await settle();
  assert.equal(hung.m.get('devsize_history'), '[{"id":"last"}]', 'moved into the database');
  assert.equal(ls.m.has('devsize_history'), false);
});

test('no working IndexedDB: everything stays in localStorage, as before', async () => {
  const ls = local({ devsize_playlists: PL });
  const s = L.createStore(ls, idb({}, { fail: true }));
  assert.equal(await s.ready, 'local');
  s.set('devsize_favorites', '[1]');
  assert.equal(ls.get('devsize_favorites'), '[1]');
  assert.equal(s.get('devsize_playlists'), PL);
});

test('a stuck database is skipped before the move (localStorage has it all), waited for after it', async () => {
  const before = L.createStore(local({ devsize_playlists: PL }), idb({}, { hang: true }), { timeoutMs: 20 });
  assert.equal(await before.ready, 'local');
  assert.equal(before.get('devsize_playlists'), PL);
  const after = L.createStore(local({ [L.MOVED]: '1' }), idb({}, { hang: true }), { timeoutMs: 20, movedTimeoutMs: 200 });
  const won = await Promise.race([after.ready, new Promise((r) => setTimeout(() => r('still waiting'), 60))]);
  assert.equal(won, 'still waiting', 'showing empty lists would let the next change overwrite the real ones');
});

test('a failed load after the move never overwrites the real lists', async () => {
  const ls = local({ [L.MOVED]: '1' });
  const broken = idb({ devsize_playlists: PL }, { fail: true });
  const s = L.createStore(ls, broken, { retryMs: [1] });
  assert.equal(await s.ready, 'unavailable');
  assert.equal(s.get('devsize_favorites'), null);
  s.set('devsize_favorites', '[1]');
  assert.equal(s.get('devsize_favorites'), '[1]', 'this session still works, in memory');
  s.closing(true);
  await settle();
  assert.equal(ls.m.has('devsize_favorites'), false, 'a copy here would win at the next start');
  // the database recovers: everything is still there
  const fixed = idb(Object.fromEntries(broken.m));
  const next = L.createStore(ls, fixed);
  assert.equal(await next.ready, 'idb');
  assert.equal(next.get('devsize_playlists'), PL);
  assert.equal(next.get('devsize_favorites'), null);
});

test('a failed load is tried again before giving up', async () => {
  let calls = 0;
  const good = idb({ devsize_playlists: PL });
  const flaky = { ...good, loadAll: () => (++calls < 3 ? Promise.reject(new Error('busy')) : good.loadAll()) };
  const s = L.createStore(local({ [L.MOVED]: '1' }), flaky, { retryMs: [1, 1] });
  assert.equal(await s.ready, 'idb');
  assert.equal(calls, 3);
  assert.equal(s.get('devsize_playlists'), PL);
});

test('a database stuck for good after the move ends in unavailable, not a blank window', async () => {
  const s = L.createStore(local({ [L.MOVED]: '1' }), idb({}, { hang: true }), { movedTimeoutMs: 10 });
  assert.equal(await s.ready, 'unavailable');
});

test('removing a list while unavailable leaves the saved copies alone', async () => {
  const ls = local({ [L.MOVED]: '1', devsize_history: '[9]', uriel_font: 'serif' });
  const s = L.createStore(ls, idb({}, { fail: true }), { retryMs: [] });
  await s.ready;
  assert.equal(s.get('devsize_history'), '[9]', 'kept while closing last time');
  s.remove('devsize_history');
  assert.equal(s.get('devsize_history'), null);
  assert.equal(ls.get('devsize_history'), '[9]');
  assert.equal(s.keys().includes('devsize_history'), false);
  s.set('uriel_font', 'sans');
  assert.equal(ls.get('uriel_font'), 'sans', 'other settings save as usual');
});

test("a change saved before the database opened isn't lost", async () => {
  const ls = local({ [L.MOVED]: '1' });
  const db = idb({ devsize_playlists: '[]' });
  const s = L.createStore(ls, db);
  s.set('devsize_playlists', PL);
  await s.ready;
  assert.equal(s.get('devsize_playlists'), PL);
});

test('every profile has its own lists in IndexedDB; the move flag belongs to the device', async () => {
  const ls = local({ [`${P.PREFIX}abcd1234:devsize_history`]: '[2]', [`${P.PREFIX}abcd1234:uriel_font`]: 'serif' });
  const db = idb();
  const s = L.createStore(ls, db);
  await s.ready;
  await settle();
  assert.equal(db.m.get(`${P.PREFIX}abcd1234:devsize_history`), '[2]');
  assert.equal(ls.get(`${P.PREFIX}abcd1234:uriel_font`), 'serif');
  const v = P.view(s, 'abcd1234');
  assert.equal(v.getItem('devsize_history'), '[2]');
  v.setItem('devsize_playlists', PL);
  await settle();
  assert.equal(playlistsIn(db.m, `${P.PREFIX}abcd1234:devsize_playlists`), PL);
  assert.equal(P.view(s, P.FIRST).getItem('devsize_playlists'), null, "another profile's list stays apart");
  assert.equal(P.isDevice(L.MOVED), true);
});

test('loaded before profiles-core.js, on computers and phones', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'shared/index.html'), 'utf8');
  const at = (f) => html.indexOf(`<script src="${f}"></script>`);
  assert.ok(at('library-store.js') >= 0 && at('library-store.js') < at('profiles-core.js'));
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'mobile', 'build.mjs'), 'utf8'), /'library-store\.js'/);
});

// ---- playlists one by one, and the queue and Encore out of localStorage ----
const many = (n, edit = {}) => Array.from({ length: n }, (_, i) => ({ id: `pl_${i}`, name: `List ${i}`, tracks: [{ id: `v${i}`, title: `Song ${i}` }], ...(edit[i] || {}) }));

test('a playlist edit writes that playlist only, not all of them', async () => {
  const ls = local({ [L.MOVED]: '1' });
  const db = idb();
  const s = L.createStore(ls, db);
  await s.ready;
  s.set('devsize_playlists', JSON.stringify(many(50)));
  await settle();
  assert.equal(playlistsIn(db.m), JSON.stringify(many(50)));
  db.writes.length = 0;
  const edited = many(50, { 7: { name: 'Renamed' } });
  s.set('devsize_playlists', s.prepare(edited));
  await settle();
  assert.deepEqual(db.writes, ['devsize_playlists#pl:pl_7']);
  assert.equal(s.get('devsize_playlists'), JSON.stringify(edited), 'the app still reads the whole list as one text');
  const again = L.createStore(ls, db);
  await again.ready;
  assert.equal(again.get('devsize_playlists'), JSON.stringify(edited));
});

test('the text the app saves is the same as JSON.stringify, with or without prepare', async () => {
  const s = L.createStore(local({ [L.MOVED]: '1' }), idb());
  await s.ready;
  const lists = many(3);
  assert.equal(s.prepare(lists), JSON.stringify(lists));
  const odd = [{ id: 'a' }, { id: 'a' }];
  assert.equal(s.prepare(odd), JSON.stringify(odd));
  assert.equal(L.splitList(odd), null, 'two with one id are kept whole');
  assert.equal(L.splitList([{ name: 'no id' }]), null);
});

test('reordering writes the order only; deleting a playlist deletes its record', async () => {
  const ls = local({ [L.MOVED]: '1' });
  const db = idb();
  const s = L.createStore(ls, db);
  await s.ready;
  const lists = many(4);
  s.set('devsize_playlists', s.prepare(lists));
  await settle();
  db.writes.length = 0;
  const moved = [lists[2], lists[0], lists[1], lists[3]];
  s.set('devsize_playlists', s.prepare(moved));
  await settle();
  assert.deepEqual(db.writes, ['devsize_playlists' + L.ORDER]);
  s.set('devsize_playlists', s.prepare(moved.filter((p) => p.id !== 'pl_1')));
  await settle();
  assert.equal(db.m.has('devsize_playlists#pl:pl_1'), false);
  const again = L.createStore(ls, db);
  await again.ready;
  assert.deepEqual(JSON.parse(again.get('devsize_playlists')).map((p) => p.id), ['pl_2', 'pl_0', 'pl_3']);
});

test('the old single record moves over to one record per playlist at the first start', async () => {
  const ls = local({ [L.MOVED]: '1' });
  const old = JSON.stringify(many(3));
  const db = idb({ devsize_playlists: old });
  const s = L.createStore(ls, db);
  await s.ready;
  assert.equal(s.get('devsize_playlists'), old);
  s.set('devsize_playlists', s.prepare(many(3, { 1: { name: 'Changed' } })));
  await settle();
  assert.equal(db.m.has('devsize_playlists'), false, 'the single record is gone');
  assert.equal(playlistsIn(db.m), JSON.stringify(many(3, { 1: { name: 'Changed' } })));
});

test('a playlist text saved by an older Uriel next to the new records is merged, not lost', async () => {
  const ls = local({ [L.MOVED]: '1' });
  const db = idb({
    'devsize_playlists#order': JSON.stringify(['pl_0', 'pl_1']),
    'devsize_playlists#pl:pl_0': JSON.stringify({ id: 'pl_0', name: 'Kept here', tracks: [] }),
    'devsize_playlists#pl:pl_1': JSON.stringify({ id: 'pl_1', name: 'Old name', tracks: [] }),
    devsize_playlists: JSON.stringify([{ id: 'pl_1', name: 'New name', tracks: [] }, { id: 'pl_9', name: 'Made there', tracks: [] }]),
  });
  const s = L.createStore(ls, db);
  await s.ready;
  await settle();
  assert.deepEqual(JSON.parse(s.get('devsize_playlists')).map((p) => p.name), ['New name', 'Made there', 'Kept here']);
  assert.equal(db.m.has('devsize_playlists'), false);
});

test('a write that fails keeps the playlists in localStorage, and they win at the next start', async () => {
  const ls = local({ [L.MOVED]: '1' });
  const db = idb();
  const s = L.createStore(ls, { ...db, batch: () => Promise.reject(new Error('disk full')) });
  await s.ready;
  s.set('devsize_playlists', s.prepare(many(2)));
  await settle();
  assert.equal(ls.get('devsize_playlists'), JSON.stringify(many(2)));
  const next = L.createStore(ls, db);
  await next.ready;
  await settle();
  assert.equal(playlistsIn(db.m), JSON.stringify(many(2)));
  assert.equal(ls.m.has('devsize_playlists'), false);
});

test('the queue, Encore and the skip counts move out of localStorage too', async () => {
  const queue = JSON.stringify({ queue: [{ id: 'q' }], queueIndex: 0 });
  const ls = local({ [L.MOVED]: '1', uriel_queue_state: queue, uriel_listens_v1: '{"v":1}', uriel_playlist_skips_v1: '{}', uriel_queue_position: '42' });
  const db = idb({ devsize_favorites: '[]' });
  const s = L.createStore(ls, db);
  await s.ready;
  await settle();
  assert.equal(db.m.get('uriel_queue_state'), queue);
  assert.equal(db.m.get('uriel_listens_v1'), '{"v":1}');
  assert.equal(ls.m.has('uriel_queue_state'), false);
  assert.equal(ls.m.has('uriel_listens_v1'), false);
  assert.equal(s.get('uriel_queue_state'), queue);
  assert.equal(ls.get('uriel_queue_position'), '42', 'the small place in the song stays');
  s.set('uriel_queue_state', '{"queue":[]}');
  await settle();
  assert.equal(db.m.get('uriel_queue_state'), '{"queue":[]}');
  assert.equal(ls.m.has('uriel_queue_state'), false);
});

test('Encore waits for the stored listening before it reads it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'shared/encore.js'), 'utf8');
  const wait = src.indexOf('L.ready');
  assert.ok(wait > 0 && wait < src.indexOf("localStorage.getItem(KEY)"));
  const html = fs.readFileSync(path.join(__dirname, '..', 'shared/index.html'), 'utf8');
  assert.ok(html.indexOf('<script src="encore.js"></script>') > html.indexOf('<script src="library-store.js"></script>'));
});

test('a change made while the last one is still being written is compared with that one, not the saved one', async () => {
  const ls = local({ [L.MOVED]: '1' });
  const db = idb();
  const s = L.createStore(ls, db);
  await s.ready;
  s.set('devsize_playlists', s.prepare(many(2)));
  await settle();
  s.set('devsize_playlists', s.prepare(many(2, { 0: { name: 'B' } })));
  s.set('devsize_playlists', s.prepare(many(2)));
  await settle();
  assert.equal(playlistsIn(db.m), JSON.stringify(many(2)), 'back to the first name, not left on B');
});

test('after a failed write, the next one writes everything again', async () => {
  const ls = local({ [L.MOVED]: '1' });
  const db = idb();
  let fail = false;
  const s = L.createStore(ls, { ...db, batch: (p, d) => (fail ? Promise.reject(new Error('busy')) : db.batch(p, d)) });
  await s.ready;
  s.set('devsize_playlists', s.prepare(many(3)));
  await settle();
  fail = true;
  s.set('devsize_playlists', s.prepare(many(2, { 1: { name: 'X' } })));
  await settle();
  fail = false;
  s.set('devsize_playlists', s.prepare(many(2, { 1: { name: 'Y' } })));
  await settle();
  assert.equal(playlistsIn(db.m), JSON.stringify(many(2, { 1: { name: 'Y' } })));
  assert.equal(db.m.has('devsize_playlists#pl:pl_2'), false);
});
