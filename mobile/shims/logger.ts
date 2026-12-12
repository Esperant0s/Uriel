// Phones keep no log file: writing one on every failed download only costs storage and battery. Errors and
// warnings from the in-app server go to the shareable error log (Settings → Share error log) instead of
// disappearing, so a failed download or import can still be diagnosed.
const describe = (message: string, err?: unknown): string => (err ? `${message}: ${(err instanceof Error && err.message) || err}` : message);
const toLog = (level: string, message: string): void => {
  try { if (typeof window !== 'undefined' && window.UrielLog) window.UrielLog.add(level, `[server] ${message}`); } catch (e) {}
};
const log = (level: string, message: string): void => { if (level === 'error' || level === 'warn') toLog(level, message); };
const error = (message: string, err?: unknown): void => toLog('error', describe(message, err));
const warn = (message: string, err?: unknown): void => toLog('warn', describe(message, err));
// as on computers (desktop/logger.js): the same key at most once every 10 minutes
const lastWarned = new Map<string, number>();
const warnOnce = (key: string, message: string, err?: unknown): void => {
  const now = Date.now();
  if (now - (lastWarned.get(key) || 0) < 10 * 60 * 1000) return;
  lastWarned.set(key, now);
  warn(message, err);
};
export = { log, error, warn, warnOnce, info: () => {}, tail: () => [], LOG_DIR: '/data/logs' };
