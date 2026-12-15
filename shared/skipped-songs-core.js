// @ts-check
// Skipped songs: Uriel counts, for each playlist, how often each of its songs is skipped and how often it is let
// play, and marks the ones skipped more often than played as "often skipped" in that playlist. The playlist's More
// menu lists them (app/skippedSongs.js), and nothing is removed without asking. Judged per playlist: a song
// skipped in the gym mix can stay in the chill mix.
//  - A skip counts when something else starts in the first part of the song (before 40% of it, or the first 30
//    seconds when its length isn't known). Leaving near the end (the last 20% or the last 20 seconds) counts as
//    played, like playing it to the end. In between counts as neither.
//  - A song kept after a review is not flagged again in that playlist (until Settings → Library brings it back).
//  - Plain data, no DOM: test/skipped-songs-core.test.js runs it in Node.
(function (/** @type {Record<string, unknown>} */ root) {
  const EARLY = 0.4;
  const NEAR_END = 0.8;
  const NEAR_END_SECS = 20;
  const UNKNOWN_LENGTH_SKIP = 30;

  /**
   * What one listen says about a song.
   * @param {{ secs?: number, position?: number, duration?: number, ended?: boolean }} l secs: listened (seeks and
   *   pauses left out), position: where it was when something else started, duration: 0 when not known
   * @returns {'played' | 'skipped' | null}
   */
  function outcome({ secs = 0, position = 0, duration = 0, ended = false }) {
    if (ended) return 'played';
    const heard = Math.max(0, Number(secs) || 0);
    // never really started (it failed, or Next was pressed while it loaded): says nothing about the song
    if (!(heard > 0)) return null;
    const at = Math.max(heard, Number(position) || 0);
    const d = Number(duration) || 0;
    if (d > 0) {
      if (at >= d * NEAR_END || d - at <= NEAR_END_SECS) return 'played';
      return at < d * EARLY ? 'skipped' : null;
    }
    return at < UNKNOWN_LENGTH_SKIP ? 'skipped' : null;
  }

  // how strict the rule is (Settings → Library → Often skipped songs)
  /** @type {Record<string, { min: number, flagged: (plays: number, skips: number) => boolean }>} */
  const LEVELS = {
    // at least 5 listens, skipped at least twice as often as played
    relaxed: { min: 5, flagged: (plays, skips) => skips >= 2 * plays && skips > plays },
    // at least 3 listens, skipped more often than played
    balanced: { min: 3, flagged: (plays, skips) => skips > plays },
    // at least 2 listens, skipped more often than played
    strict: { min: 2, flagged: (plays, skips) => skips > plays },
  };
  const DEFAULT_LEVEL = 'balanced';
  const levelOf = (/** @type {unknown} */ l) => (typeof l === 'string' && Object.prototype.hasOwnProperty.call(LEVELS, l) ? l : DEFAULT_LEVEL);

  /** @param {number} plays @param {number} skips @param {string} [level] */
  function isOftenSkipped(plays, skips, level) {
    const rule = LEVELS[levelOf(level)];
    return plays + skips >= rule.min && rule.flagged(plays, skips);
  }

  const MAX_PER_PLAYLIST = 2000;
  const bad = (/** @type {string} */ k) => !k || k === '__proto__' || k === 'constructor' || k === 'prototype';

  /** @typedef {number[]} Entry [plays, skips, last time] and a 4th item, 1, when kept */
  /** @typedef {Record<string, Record<string, Entry>>} SkipCounts playlist id → song key → Entry */
  /** @param {unknown} saved @param {() => number} [now] */
  function createBook(saved, now = () => Date.now()) {
    /** @type {SkipCounts} */
    const data = Object.create(null);
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const [pl, songs] of Object.entries(saved)) {
        if (bad(pl) || !songs || typeof songs !== 'object' || Array.isArray(songs)) continue;
        /** @type {Record<string, Entry>} */
        const own = Object.create(null);
        for (const [k, v] of Object.entries(songs)) {
          if (bad(k) || !Array.isArray(v)) continue;
          /** @type {Entry} */
          const e = [Math.max(0, Math.floor(Number(v[0]) || 0)), Math.max(0, Math.floor(Number(v[1]) || 0)), Number(v[2]) || 0];
          if (v[3] === 1) e[3] = 1;
          own[k] = e;
        }
        if (Object.keys(own).length) data[pl] = own;
      }
    }
    const own = (/** @type {string} */ pl) => (Object.prototype.hasOwnProperty.call(data, pl) ? data[pl] : null);

    return {
      /** @param {string} pl @param {string} key @param {'played' | 'skipped' | null} result @returns {boolean} whether anything changed */
      record(pl, key, result) {
        if (bad(pl) || bad(key) || (result !== 'played' && result !== 'skipped')) return false;
        const songs = own(pl) || (data[pl] = Object.create(null));
        const e = songs[key] || (songs[key] = /** @type {Entry} */ ([0, 0, 0]));
        if (result === 'played') e[0]++; else e[1]++;
        e[2] = now();
        const keys = Object.keys(songs);
        // the songs heard longest ago go first, kept songs last of all (so they stay kept)
        if (keys.length > MAX_PER_PLAYLIST) keys.sort((a, b) => (songs[a][3] || 0) - (songs[b][3] || 0) || songs[a][2] - songs[b][2]).slice(0, keys.length - MAX_PER_PLAYLIST).forEach((k) => { delete songs[k]; });
        return true;
      },
      /** @param {string} pl @param {string} key */
      counts(pl, key) {
        const songs = own(pl);
        const e = songs && Object.prototype.hasOwnProperty.call(songs, key) ? songs[key] : null;
        return e ? { plays: e[0], skips: e[1] } : { plays: 0, skips: 0 };
      },
      /** @param {string} pl @param {string} key */
      isKept(pl, key) {
        const songs = own(pl);
        return !!(songs && Object.prototype.hasOwnProperty.call(songs, key) && songs[key][3] === 1);
      },
      /**
       * The playlist's often-skipped songs, most skipped first; each song once, however often it is in the list.
       * @template {object} T @param {string} pl @param {T[]} tracks @param {(t: T) => string} keyOf @param {string} [level]
       * @returns {{ track: T, key: string, plays: number, skips: number }[]}
       */
      flagged(pl, tracks, keyOf, level) {
        const songs = own(pl);
        if (!songs) return [];
        const seen = new Set();
        /** @type {{ track: T, key: string, plays: number, skips: number }[]} */
        const out = [];
        for (const t of tracks || []) {
          const key = t ? keyOf(t) : '';
          if (!key || seen.has(key) || !Object.prototype.hasOwnProperty.call(songs, key)) continue;
          seen.add(key);
          const [plays, skips, , kept] = songs[key];
          if (kept !== 1 && isOftenSkipped(plays, skips, level)) out.push({ track: t, key, plays, skips });
        }
        return out.sort((a, b) => (b.skips - b.plays) - (a.skips - a.plays) || b.skips - a.skips);
      },
      // kept after a review: never brought up again in this playlist (their counts carry on, out of sight)
      /** @param {string} pl @param {string[]} keys @returns {boolean} whether anything changed */
      keep(pl, keys) {
        if (bad(pl)) return false;
        let changed = false;
        for (const k of keys) {
          if (bad(k)) continue;
          const songs = own(pl) || (data[pl] = Object.create(null));
          const e = songs[k] || (songs[k] = /** @type {Entry} */ ([0, 0, now()]));
          if (e[3] !== 1) { e[3] = 1; changed = true; }
        }
        return changed;
      },
      // let kept songs be brought up again (Settings → Library)
      unkeepAll() {
        let changed = false;
        for (const songs of Object.values(data)) for (const e of Object.values(songs)) if (e[3] === 1) { e.pop(); changed = true; }
        return changed;
      },
      // removed from the playlist: their counts start again, should they come back
      /** @param {string} pl @param {string[]} keys */
      forget(pl, keys) {
        const songs = own(pl);
        if (!songs) return false;
        let changed = false;
        for (const k of keys) if (Object.prototype.hasOwnProperty.call(songs, k)) { delete songs[k]; changed = true; }
        if (!Object.keys(songs).length) delete data[pl];
        return changed;
      },
      // playlists that were deleted take their counts with them
      /** @param {Iterable<string>} ids */
      prune(ids) {
        const keep = new Set(ids);
        let changed = false;
        for (const pl of Object.keys(data)) if (!keep.has(pl)) { delete data[pl]; changed = true; }
        return changed;
      },
      toJSON() { return data; },
    };
  }

  const api = { outcome, LEVELS, DEFAULT_LEVEL, levelOf, isOftenSkipped, createBook, MAX_PER_PLAYLIST };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.UrielSkippedSongs = api;
})(typeof window !== 'undefined' ? window : globalThis);
