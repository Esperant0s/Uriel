// @ts-check
'use strict';
// Automatic backups: listing them, saving today's and reading one back (/api/auto-backups, /api/auto-backup).
const fs = require('fs');
const path = require('path');
const backupCore = require('../backup-core');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */

/** @param {import('../server').BackupsDeps} deps */
module.exports = function createBackups(deps) {
  const { DATA_DIR, errMessage } = deps;

  // automatic backups (backup.js): in the data folder, beside the songs
  const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
  const AUTO_BACKUP_MAX_BYTES = 64 * 1024 * 1024;

  // Automatic backups (backup.js): one file a day per profile in the data folder, the newest few kept. They are
  // files, so they are still there when the saved lists (the page's own storage) are lost.
  async function routeAutoBackups(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const profile = parsedUrl.query.profile || '';
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(profile)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'bad profile' }));
    }
    const dir = path.join(BACKUPS_DIR, profile);
    const names = async () => { try { return (await fs.promises.readdir(dir)).filter((n) => backupCore.AUTO_NAME.test(n)).sort().reverse(); } catch (e) { return []; } };
    if (parsedUrl.pathname === '/api/auto-backups') {
      const backups = [];
      for (const name of await names()) {
        try { backups.push({ name, day: backupCore.autoBackupDay(name), size: (await fs.promises.stat(path.join(dir, name))).size }); } catch (e) {}
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: true, backups }));
    }
    if (req.method === 'POST') {
      const name = backupCore.autoBackupName(parsedUrl.query.day || '');
      if (!backupCore.AUTO_NAME.test(name)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: 'bad day' }));
      }
      /** @type {Buffer[]} */
      const chunks = [];
      let size = 0;
      req.on('data', (/** @type {Buffer} */ chunk) => {
        if (res.writableEnded) return;
        size += chunk.length;
        if (size > AUTO_BACKUP_MAX_BYTES) { res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'backup too large' })); req.resume(); return; }
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      });
      req.on('end', async () => {
        if (res.writableEnded) return;
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          if (JSON.parse(text).kind !== 'uriel-backup') throw new Error('not a backup');
          await fs.promises.mkdir(dir, { recursive: true });
          const file = path.join(dir, name);
          // A day's backup is written once. The app asks again the same day only when it has forgotten that it
          // saved (its storage was lost), and what it has then must not replace what it had this morning.
          if (!fs.existsSync(file)) {
            // written beside and renamed into place, so a crash halfway never leaves half a backup under a good name
            await fs.promises.writeFile(`${file}.tmp`, text, 'utf-8');
            await fs.promises.rename(`${file}.tmp`, file);
          }
          for (const old of backupCore.autoBackupsToDrop(await names())) await fs.promises.unlink(path.join(dir, old)).catch(() => {});
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, name, kept: (await names()).length }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: errMessage(e) }));
        }
      });
      return;
    }
    const name = parsedUrl.query.name || '';
    if (!backupCore.AUTO_NAME.test(name)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'bad name' }));
    }
    try {
      const text = await fs.promises.readFile(path.join(dir, name), 'utf-8');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(text);
    } catch (e) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'no such backup' }));
    }
  }

  return {
    routes: [
      { path: '/api/auto-backups', handle: routeAutoBackups },
      { path: '/api/auto-backup', handle: routeAutoBackups },
    ],
  };
};
