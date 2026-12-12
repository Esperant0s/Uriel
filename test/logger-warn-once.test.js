// Failures that used to be swallowed without a word now reach the log through warnOnce: once, then quiet for a
// while, so a save that keeps failing (a full disk) can't fill the log.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('warnOnce writes a failure once per key, with the error', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uriel-log-'));
  const before = process.env.URIEL_DATA_DIR;
  process.env.URIEL_DATA_DIR = tmp;
  t.after(() => {
    if (before === undefined) delete process.env.URIEL_DATA_DIR; else process.env.URIEL_DATA_DIR = before;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  // a fresh copy, so it writes into this folder
  for (const m of ['../desktop/logger', '../desktop/platform']) delete require.cache[require.resolve(m)];
  const logger = require('../desktop/logger');
  if (!path.resolve(logger.LOG_DIR).startsWith(path.resolve(tmp))) return t.skip('the data folder is not taken from URIEL_DATA_DIR here');

  logger.warnOnce('save-metadata', 'Saving song details failed', new Error('ENOSPC: no space left on device'));
  logger.warnOnce('save-metadata', 'Saving song details failed', new Error('ENOSPC again'));
  logger.warnOnce('save-library', 'Saving My files failed', new Error('EACCES'));
  // each entry carries its stack, so the file is read whole rather than by its last lines
  const lines = fs.readFileSync(path.join(logger.LOG_DIR, 'uriel.log'), 'utf8').split('\n');
  assert.equal(lines.filter((l) => l.includes('[warn] Saving song details failed')).length, 1);
  assert.match(lines.join('\n'), /\[warn\] Saving song details failed: Error: ENOSPC: no space left on device/);
  assert.match(lines.join('\n'), /Saving My files failed: Error: EACCES/);
});

test('the save paths log instead of swallowing', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'shared', 'server.js'), 'utf8');
  const downloads = fs.readFileSync(path.join(__dirname, '..', 'shared', 'routes', 'downloads.js'), 'utf8');
  // every writeJsonFile of the library's own records has a warning behind it
  for (const [src, name] of [[server, 'METADATA_PATH'], [server, 'LIBRARY_PATH'], [server, 'DEVICE_MUSIC_PATH'], [downloads, 'DOWNLOAD_COVERS_PATH'], [downloads, 'DOWNLOAD_IDS_PATH']]) {
    const silent = src.match(new RegExp(`writeJsonFile\\(${name}[^)]*\\);\\s*\\}\\s*catch \\(\\w+\\) \\{\\s*\\}`, 'g')) || [];
    assert.deepEqual(silent, [], `${name} is saved somewhere without a word if it fails`);
  }
});
