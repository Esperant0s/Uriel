// @ts-check
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./platform');

const LOG_DIR = path.join(DATA_DIR, 'logs');
const LOG_PATH = path.join(LOG_DIR, 'uriel.log');
const MAX_BYTES = 1024 * 1024;

function rotate() {
  try {
    if (fs.existsSync(LOG_PATH) && fs.statSync(LOG_PATH).size > MAX_BYTES) fs.renameSync(LOG_PATH, `${LOG_PATH}.1`);
  } catch (e) {}
}

/** @param {string} level @param {unknown} message */
function log(level, message) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    rotate();
    fs.appendFileSync(LOG_PATH, `${new Date().toISOString()} [${level}] ${String(message).slice(0, 800)}\n`);
  } catch (e) {}
}

/** @param {number} lines */
function tail(lines) {
  try { return fs.readFileSync(LOG_PATH, 'utf8').split('\n').filter(Boolean).slice(-lines); } catch (e) { return []; }
}

const describe = (/** @type {string} */ message, /** @type {unknown} */ err) => (err ? `${message}: ${(err instanceof Error && (err.stack || err.message)) || /** @type {{ message?: string }} */ (err).message || err}` : message);
/** @param {string} message @param {unknown} [err] */
const error = (message, err) => log('error', describe(message, err));
/** @param {string} message @param {unknown} [err] */
const warn = (message, err) => log('warn', describe(message, err));
const info = (/** @type {string} */ message) => log('info', message);

// For a failure that used to be swallowed without a word (a save that didn't happen, a folder that couldn't be
// made): written as a warning, but the same `key` at most once every 10 minutes, so a full disk doesn't fill the log.
/** @type {Map<string, number>} */
const lastWarned = new Map();
/** @param {string} key @param {string} message @param {unknown} [err] */
function warnOnce(key, message, err) {
  const now = Date.now();
  if (now - (lastWarned.get(key) || 0) < 10 * 60 * 1000) return;
  lastWarned.set(key, now);
  warn(message, err);
}

module.exports = { log, error, warn, warnOnce, info, tail, LOG_DIR };
