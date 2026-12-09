'use strict';

// Song covers in My files and on Home after 1.7.0: a song Uriel downloaded gets the picture it was saved with (phones
// can't read it back out of the file), an iTunes lookup that couldn't be made is tried again, and a failed picture
// is handled once, so a row falls back to its music note instead of a blank square.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const createCovers = require('../shared/routes/covers');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(2000, 7)]);
const okResponse = (buf) => new Response(buf, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });

function setup(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uriel-covers-'));
  /** @type {string[]} */
  const fetched = [];
  const deps = {
    THUMBNAILS_DIR: dir,
    fetchItunesJson: async () => ({ results: [] }),
    fetchPublic: async (u) => { fetched.push(String(u)); return okResponse(JPEG); },
    fetchWithTimeout: async () => okResponse(JPEG),
    itunesCountryParam: () => '',
    knownCover: () => null,
    libraryFilePath: (item) => item.path || '',
    libraryItem: () => null,
    readCapped: async (res) => Buffer.from(await res.arrayBuffer()),
    resolveBinary: () => null,
    spawn: () => { throw new Error('no ffmpeg'); },
    streamFileToResponse: () => {},
    trimCache: () => {},
    ...over,
  };
  return { dir, fetched, covers: createCovers(deps) };
}

test('a downloaded song gets the cover it was saved with, YouTube frames without their black bars', async () => {
  const { dir, fetched, covers } = setup({ knownCover: () => ({ file: '', url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg' }) });
  const dest = path.join(dir, 'localcover_local_000000000000.jpg');
  assert.equal(await covers._test.saveKnownCover({ id: 'local_000000000000', vpath: '/device/Music/Uriel/A - B.m4a' }, dest), true);
  assert.deepEqual(fetched, ['https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg']);
  assert.ok(fs.readFileSync(dest).equals(JPEG));
});

test('a downloaded song whose song is in the cache takes that cover, with no request', async () => {
  const { dir, fetched, covers } = setup();
  const cached = path.join(dir, 'dQw4w9WgXcQ.jpg');
  fs.writeFileSync(cached, JPEG);
  const { covers: c2 } = setup({ THUMBNAILS_DIR: dir, knownCover: () => ({ file: cached, url: 'https://i.ytimg.com/vi/x/hq.jpg' }) });
  const dest = path.join(dir, 'localcover_local_111111111111.jpg');
  assert.equal(await c2._test.saveKnownCover({ id: 'local_111111111111' }, dest), true);
  assert.deepEqual(fetched, []);
  assert.ok(fs.readFileSync(dest).equals(JPEG));
  assert.equal(await covers._test.saveKnownCover({ id: 'local_111111111111' }, dest + '2'), false, 'a song Uriel did not download has no known cover');
});

test('the processing queue uses the known cover before ffmpeg and iTunes', async () => {
  let asked = 0;
  const item = { id: 'local_222222222222', vpath: '/device/Music/Uriel/A - B.m4a', title: 'B', artist: 'A' };
  const { dir, covers } = setup({
    libraryItem: (id) => (id === item.id ? item : null),
    knownCover: () => ({ file: '', url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg' }),
    fetchItunesJson: async () => { asked++; return { results: [] }; },
  });
  covers.queueLocalCovers([item.id]);
  for (let i = 0; i < 50 && !fs.existsSync(covers.localCoverPath(item.id)); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(fs.existsSync(path.join(dir, `localcover_${item.id}.jpg`)));
  assert.equal(asked, 0);
});

test('an iTunes lookup that could not be made is tried again; one that found nothing is not', async () => {
  let fail = true;
  const { covers } = setup({ fetchItunesJson: async () => { if (fail) throw new Error('HTTP 403'); return { results: [] }; } });
  assert.equal(await covers._test.fetchOnlineCover({ title: 'Song', artist: 'Band' }, path.join(os.tmpdir(), 'nope.jpg')), 'retry');
  fail = false;
  assert.equal(await covers._test.fetchOnlineCover({ title: 'Song', artist: 'Band' }, path.join(os.tmpdir(), 'nope.jpg')), false);
  const src = read('shared/routes/covers.js');
  assert.match(src, /if \(found === 'retry'\) localCoverQueued\.delete\(id\);/);
});

test('downloads remember the cover they were saved with, and the server hands it to the covers', () => {
  const dl = read('shared/routes/downloads.js');
  assert.match(dl, /const DOWNLOAD_COVERS_PATH = path\.join\(DATA_DIR, 'download-covers\.json'\);/);
  assert.match(dl, /rememberDownload\(saved\.filename, songId, String\(query\.thumbnail \|\| meta\.thumbnail \|\| ''\)\);/, 'phones');
  assert.match(dl, /rememberDownload\(savedName, songId, String\(query\.thumbnail \|\| meta\.thumbnail \|\| ''\)\);/);
  const server = read('shared/server.js');
  assert.match(server, /function knownCover\(/);
  assert.match(server, /const coversDeps = \{[^}]*\bknownCover\b/);
});

test('a picture with data-fallback is handled by img-fallback.js only, not a second time by covers.js', () => {
  const src = read('shared/app/covers.js');
  const at = src.indexOf("document.addEventListener('error', (e) => {");
  assert.ok(at > 0);
  assert.match(src.slice(at, at + 300), /img\.hasAttribute\('data-fallback'\)\) return;/);
});

// covers.js and img-fallback.js run on a tiny stand-in document: one failed cover must move one step, and a row
// with nothing left shows its music note (it used to be hidden, a blank square)
test('a song row whose cover fails moves to its next picture once, and ends on the music note', () => {
  /** @type {Record<string, ((e: object) => void)[]>} */
  const listeners = {};
  const doc = { addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); } };
  class Img {
    constructor(attrs) { this.attrs = { ...attrs }; this.tagName = 'IMG'; this.dataset = {}; this.style = {}; this.onerror = null; this.classList = { list: new Set(attrs.class ? attrs.class.split(' ') : []), add(c) { this.list.add(c); }, contains(c) { return this.list.has(c); } }; for (const [k, v] of Object.entries(attrs)) if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v; }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    hasAttribute(k) { return k in this.attrs; }
    set src(v) { this.attrs.src = v; }
    get src() { return this.attrs.src; }
    closest() { return null; }
    addEventListener() {}
  }
  const win = { UrielApp: {}, HTMLImageElement: Img };
  const run = (file) => new Function('window', 'document', 'HTMLImageElement', 'CSS', read(file))(win, doc, Img, undefined);
  run('shared/img-fallback.js');
  run('shared/app/covers.js');
  const out = {};
  win.UrielApp.covers({ getAdv: () => true, getTrackArt: () => ({}), getTrackCanonicalId: () => '', isPhoneApp: true, state: {}, tokenUrl: (u) => u }, out);
  const fire = (img) => { for (const fn of listeners.error || []) fn({ target: img }); };

  const good = 'https://example.com/good.jpg';
  const row = new Img({ class: 'track-row-thumb', src: 'https://example.com/dead.jpg', 'data-full': 'https://example.com/dead.jpg', 'data-art': JSON.stringify(['https://example.com/dead.jpg', good]), 'data-fallback': 'art' });
  fire(row);
  assert.equal(row.getAttribute('src'), good, 'the next picture, not one past it');
  fire(row);
  assert.match(row.getAttribute('src'), /^data:image\/svg\+xml/, 'nothing left: the music note');
  assert.notEqual(row.style.visibility, 'hidden');
});
