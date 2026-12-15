'use strict';

// library-state.js: the one owner of the library (library.json, the songs found on the device) and of the offline
// songs' details (metadata.json). Changes made through it are seen by every reader at once and reach the files.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const createLibraryState = require('../shared/library-state');

function setup({ library = {}, metadata = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uriel-library-state-'));
  const p = {
    METADATA_PATH: path.join(dir, 'metadata.json'),
    LIBRARY_PATH: path.join(dir, 'library.json'),
    LIBRARY_DIR: path.join(dir, 'library'),
    DEVICE_MUSIC_PATH: path.join(dir, 'device-music.json'),
    CACHE_DIR: path.join(dir, 'cache'),
    THUMBNAILS_DIR: path.join(dir, 'thumbnails'),
  };
  for (const d of [p.LIBRARY_DIR, p.CACHE_DIR, p.THUMBNAILS_DIR]) fs.mkdirSync(d);
  fs.writeFileSync(p.LIBRARY_PATH, JSON.stringify(library));
  fs.writeFileSync(p.METADATA_PATH, JSON.stringify(metadata));
  const read = (/** @type {string} */ f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {});
  const state = createLibraryState({
    ...p,
    findCachedFile: async (id) => (fs.existsSync(path.join(p.CACHE_DIR, `${id}.opus`)) ? path.join(p.CACHE_DIR, `${id}.opus`) : null),
    logger: { warnOnce() {}, log() {} },
    readJsonFile: read,
    writeJsonFile: (f, v) => fs.writeFileSync(f, JSON.stringify(v)),
  });
  return { state, p, read, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const song = (id, title, artist) => ({ id, file: `${id}.mp3`, title, artist, duration: 0, addedAt: 1 });

test('imported songs are added, measured and removed through the owner, and the files follow', () => {
  const { state, p, read, done } = setup();
  const v0 = state.localSongsVersion();
  state.addImportedSongs([song('local_000000000001', 'One More Time', 'Daft Punk')]);
  assert.ok(state.localSongsVersion() > v0, 'the page hears that the library changed');
  assert.equal(state.findLocalSong('One More Time', 'Daft Punk', 0).id, 'local_000000000001');
  state.setDuration('local_000000000001', 320);
  assert.equal(read(p.LIBRARY_PATH).local_000000000001.duration, 320);
  fs.writeFileSync(path.join(p.LIBRARY_DIR, 'local_000000000001.mp3'), 'x');
  state.removeSong('local_000000000001');
  assert.equal(state.libraryItem('local_000000000001'), null);
  assert.equal(state.findLocalSong('One More Time', 'Daft Punk', 0), null, 'the match index is built again');
  assert.equal(fs.existsSync(path.join(p.LIBRARY_DIR, 'local_000000000001.mp3')), false);
  assert.deepEqual(read(p.LIBRARY_PATH), {});
  done();
});

test('a found song taken out stays out of a later scan, and its file is kept', () => {
  const { state, p, read, done } = setup();
  const found = { id: 'local_00000000000a', path: '/music/a.mp3', title: 'A', artist: 'B' };
  state.setDeviceSongs([found]);
  assert.equal(state.foundSongs().length, 1);
  state.setDuration(found.id, 200);
  assert.equal(read(p.DEVICE_MUSIC_PATH).durations[found.id], 200);
  state.removeSong(found.id);
  state.setDeviceSongs([found]);
  assert.equal(state.foundSongs().length, 0);
  assert.equal(state.hiddenCount(), 1);
  state.setDeviceMusic({ unhide: true });
  state.setDeviceSongs([found]);
  assert.equal(state.foundSongs()[0].duration, 200, 'the measured length is remembered');
  state.setDeviceMusic({ enabled: false });
  assert.equal(state.libraryItem(found.id), null);
  assert.equal(read(p.DEVICE_MUSIC_PATH).enabled, false);
  done();
});

test('ids like __proto__ never reach the indexes', () => {
  const { state, done } = setup();
  state.setDuration('__proto__', 4242);
  state.saveTrackMetadata('__proto__', { title: 'x' });
  assert.equal(/** @type {any} */ ({}).duration, undefined);
  assert.equal(state.cachedMeta('__proto__'), undefined);
  assert.equal(state.cachedMeta('constructor'), undefined);
  done();
});

test('offline songs: saved, found by title, forgotten one at a time or all at once', async () => {
  const { state, p, read, done } = setup({ metadata: { old: { title: 'Old', artist: 'X' } } });
  state.saveTrackMetadata('vid1', { title: 'Harder Better', artist: 'Daft Punk', duration: 220 });
  fs.writeFileSync(path.join(p.CACHE_DIR, 'vid1.opus'), 'x');
  assert.equal(await state.findCachedSong('Harder Better', 'Daft Punk', 220), 'vid1');
  assert.ok(state.cachedMeta('vid1').lastPlayed > 0);
  state.forgetCachedSong('old');
  assert.deepEqual(Object.keys(read(p.METADATA_PATH)), ['vid1']);
  state.forgetAllCachedSongs();
  assert.deepEqual(read(p.METADATA_PATH), {});
  assert.equal(state.cachedMeta('vid1'), undefined);
  // what is saved after a clear is kept: no reader holds the old, replaced index
  state.saveTrackMetadata('vid2', { title: 'Digital Love' });
  assert.equal(state.cachedMeta('vid2').title, 'Digital Love');
  assert.deepEqual(Object.keys(read(p.METADATA_PATH)), ['vid2']);
  done();
});

test('SoundCloud previews saved as whole songs are dropped when the state is set up', () => {
  const { state, done } = setup({ metadata: {
    preview: { platform: 'soundcloud', duration: 180, fileSize: 30 * 16000 },
    full: { platform: 'soundcloud', duration: 180, fileSize: 180 * 16000 },
  } });
  assert.equal(state.cachedMeta('preview'), undefined);
  assert.ok(state.cachedMeta('full'));
  done();
});

test('the library state reaches desktop/ only through server.js', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'shared', 'library-state.js'), 'utf8');
  assert.doesNotMatch(src, /require\(['"][./]*desktop\//);
  assert.match(src, /^module\.exports = function create\w+\(deps\) \{$/m);
});
