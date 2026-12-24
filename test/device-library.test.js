'use strict';

// Music already on the device (device-library.js, server.js): found in the Music and downloads folders, listed in
// the library, played from where it is, and never deleted when taken out of the library.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uriel-device-'));
for (const key of ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME']) process.env[key] = tmp;
process.env.URIEL_DATA_DIR = path.join(tmp, 'data');
const music = path.join(tmp, 'Music');
const put = (file, bytes) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.alloc(bytes, 1)); };
put(path.join(music, 'Daft Punk - Get Lucky.mp3'), 4000);
put(path.join(music, 'Albums', 'Random Access Memories', '01 - Daft Punk - Give Life Back to Music.flac'), 5000);
put(path.join(music, 'notes.txt'), 10);
put(path.join(music, '.hidden', 'secret.mp3'), 10);

const lib = require('../shared/device-library');
// Get Lucky was saved by Uriel from a streamed song (routes/downloads.js remembers which one)
fs.mkdirSync(process.env.URIEL_DATA_DIR, { recursive: true });
fs.writeFileSync(path.join(process.env.URIEL_DATA_DIR, 'download-ids.json'), JSON.stringify({ 'daft punk - get lucky.mp3': '5NV6Rdv1a3I' }));

test('a found song gets the id an import of the same file gets', () => {
  assert.equal(lib.idFor('Daft Punk - Get Lucky.mp3', 4000), lib.songFromFile('/x/Daft Punk - Get Lucky.mp3', 4000, 'music').id);
  assert.deepEqual(lib.titleFromName('01 - Daft Punk - Give Life Back to Music'), { artist: 'Daft Punk', title: 'Give Life Back to Music' });
  assert.deepEqual(lib.titleFromName('Interlude'), { artist: 'Unknown artist', title: 'Interlude' });
  assert.equal(lib.songFromFile('/x/notes.txt', 10, 'music'), null);
});

test('folders are scanned deep or only at the top, without hidden folders', async () => {
  const deep = await lib.scanFolders([{ dir: music, deep: true, source: 'music' }]);
  assert.deepEqual(deep.map((s) => s.title).sort(), ['Get Lucky', 'Give Life Back to Music']);
  const top = await lib.scanFolders([{ dir: music, deep: false, source: 'downloads' }]);
  assert.deepEqual(top.map((s) => s.title), ['Get Lucky']);
  assert.equal(top[0].source, 'downloads');
});

const { startServer, stopServer, getServerToken, rescanDeviceMusic } = require('../shared/server');
let port;
test.before(async () => { port = await startServer(0); });
test.after(async () => { await stopServer(); fs.rmSync(tmp, { recursive: true, force: true }); });

const call = (route, body) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: route, method: body ? 'POST' : 'GET', headers: { 'x-uriel-token': getServerToken(), 'Content-Type': 'application/json' } }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
  });
  req.on('error', reject);
  req.end(body ? JSON.stringify(body) : undefined);
});
const library = async () => JSON.parse((await call('/api/library')).body);

test('songs in the Music folder show up in the library and play from where they are', async () => {
  await rescanDeviceMusic();
  const songs = await library();
  const lucky = songs.find((s) => s.title === 'Get Lucky');
  assert.ok(lucky, 'found');
  assert.equal(lucky.source, 'music');
  assert.equal(lucky.platform, 'local');
  // so liking the file and that song is one favourite (track-sort.js)
  assert.equal(lucky.songId, '5NV6Rdv1a3I');
  assert.equal(songs.find((s) => s.title === 'Give Life Back to Music').songId, '');
  const file = await call(`/api/library-file?id=${lucky.id}`);
  assert.equal(file.status, 200);
  assert.equal(file.body.length, 4000);
  assert.ok(fs.existsSync(path.join(music, 'Daft Punk - Get Lucky.mp3')), 'nothing copied or moved');
  assert.equal(fs.existsSync(path.join(process.env.URIEL_DATA_DIR, 'library', `${lucky.id}.mp3`)), false);
  const status = JSON.parse((await call('/api/device-music')).body);
  assert.equal(status.enabled, true);
  assert.equal(status.count, 2);
  assert.ok(status.folders.includes(music));
});

test('taking a found song out of the library keeps the file, and it stays out after a rescan', async () => {
  const lucky = (await library()).find((s) => s.title === 'Get Lucky');
  assert.equal((await call('/api/library-remove', { id: lucky.id })).status, 200);
  assert.ok(fs.existsSync(path.join(music, 'Daft Punk - Get Lucky.mp3')), 'the file is never deleted');
  await rescanDeviceMusic();
  assert.equal((await library()).some((s) => s.id === lucky.id), false);
  await call('/api/device-music', { unhide: true });
  assert.equal((await library()).some((s) => s.id === lucky.id), true, '"show removed songs again" brings it back');
});

test('rescans started together leave one set of folder watchers, not one per scan', async () => {
  const realWatch = fs.watch;
  let open = 0;
  fs.watch = (...args) => { const w = realWatch(...args); open++; const close = w.close.bind(w); w.close = () => { open--; return close(); }; return w; };
  try {
    // (recursive watching opens one watcher per subfolder here, so the baseline is what one scan leaves)
    await rescanDeviceMusic();
    const one = open;
    await Promise.all([rescanDeviceMusic(), rescanDeviceMusic(), rescanDeviceMusic()]);
    assert.ok(one > 0);
    assert.equal(open, one, `three scans at once leave ${open} watchers, one scan ${one}`);
  } finally { fs.watch = realWatch; }
});

test('turning it off empties the found songs', async () => {
  await call('/api/device-music', { enabled: false });
  assert.equal((await library()).length, 0);
  assert.equal((await call(`/api/library-file?id=${lib.idFor('Daft Punk - Get Lucky.mp3', 4000)}`)).status, 404);
  await call('/api/device-music', { enabled: true });
  assert.equal((await library()).length, 2);
});

test('a computer looks in its Music folder with subfolders, and in the downloads folder at the top only', () => {
  assert.deepEqual(lib.computerFolders('/home/a/Music', '/home/a/Downloads'), [
    { dir: '/home/a/Music', deep: true, source: 'music' },
    { dir: '/home/a/Downloads', deep: false, source: 'downloads' },
  ]);
  // downloads saved into the Music folder: one folder, looked at once
  assert.deepEqual(lib.computerFolders('/home/a/Music', '/home/a/Music/'), [{ dir: '/home/a/Music', deep: true, source: 'music' }]);
});

test('the scan keeps the newest scan\'s songs and watchers, follows changes and stops', async () => {
  const scans = [];
  let watching = 0;
  let onChange = null;
  let songs = null;
  let enabled = true;
  const scan = lib.createDeviceScan({
    folders: () => [{ dir: '/music', deep: true, source: 'music' }],
    enabled: () => enabled,
    setSongs: (list) => { songs = list; },
    // each scan ends when the test says so
    scan: () => new Promise((resolve) => scans.push(resolve)),
    watch: (folders, change) => { watching++; onChange = change; return () => { watching--; }; },
  });
  const first = scan.rescan();
  const second = scan.rescan();
  scans[1]([{ id: 'new' }]);
  await second;
  // the older scan ends last: its songs and watchers are not used
  scans[0]([{ id: 'old' }]);
  await first;
  assert.deepEqual(songs, [{ id: 'new' }]);
  assert.equal(watching, 1);

  // a change in a folder scans again, with one set of watchers after it
  onChange();
  assert.equal(scans.length, 3);
  assert.equal(watching, 0, 'the old watchers close when the next scan starts');
  scans[2]([{ id: 'changed' }]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(songs, [{ id: 'changed' }]);
  assert.equal(watching, 1);

  // turned off: no songs and no watchers
  enabled = false;
  await scan.rescan();
  assert.deepEqual(songs, []);
  assert.equal(watching, 0);
  assert.equal(scans.length, 3, 'nothing is scanned');

  enabled = true;
  const again = scan.rescan();
  scans[3]([]);
  await again;
  assert.equal(watching, 1);
  scan.stop();
  assert.equal(watching, 0);
});
