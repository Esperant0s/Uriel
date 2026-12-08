// @ts-check
// Smart shuffle, the parts that are plain data. Smart shuffle reads the genres of the songs in the queue (Last.fm's
// tags for each song, its artist's tags when the song has none), weighs them into a mix ("50% indie rock, 30%
// synth-pop, 20% shoegaze") and mixes in songs from outside the queue in the same proportions: one about every
// 3 to 4 songs, spread through the whole queue. A suggestion that is skipped more often than it is played stops
// being suggested. No DOM, no network: server.js looks the tags up and finds the songs, app/smartShuffle.js puts
// them in the queue, test/smart-shuffle-core.test.js runs this in Node.
(function (/** @type {Record<string, unknown>} */ root) {
  /** @returns {any[]} */
  const list = (/** @type {unknown} */ v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : []);

  // ---------- genres from Last.fm tags ----------
  // "Synth-pop", "synthpop" and "Synth Pop" are one genre
  const genreKey = (/** @type {unknown} */ name) => String(name || '').normalize('NFKD').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]/gu, '');

  // Last.fm's tags are whatever listeners typed: most are genres, the rest say what people think of a song, who
  // sings it or where it's from. Those are left out (by their genreKey).
  const NOT_GENRE = new Set([
    'seenlive', 'live', 'favorite', 'favorites', 'favourite', 'favourites', 'favoritesongs', 'favouritesongs', 'myfavorite', 'favs', 'fav',
    'love', 'loved', 'lovesongs', 'lovesong', 'awesome', 'amazing', 'beautiful', 'good', 'great', 'best', 'cool', 'fun', 'catchy', 'sexy',
    'epic', 'perfect', 'masterpiece', 'classic', 'classics', 'oldies', 'guiltypleasure', 'guiltypleasures', 'myspotigrambot', 'spotify',
    'femalevocalists', 'femalevocalist', 'malevocalists', 'malevocalist', 'femalevocals', 'malevocals', 'female', 'male', 'vocals',
    'cover', 'covers', 'remix', 'remixes', 'albumsiown', 'checkout', 'tolisten', 'under2000listeners', 'music', 'all', 'song', 'songs',
    'single', 'singles', 'happy', 'sad', 'mellow', 'romantic', 'melancholy', 'melancholic', 'emotional', 'chill', 'relax', 'relaxing',
    'party', 'dancefloor', 'summer', 'winter', 'night', 'driving', 'workout', 'british', 'american', 'english', 'uk', 'usa', 'us',
    'canadian', 'australian', 'irish', 'scottish', 'swedish', 'norwegian', 'danish', 'finnish', 'german', 'french', 'italian', 'spanish',
    'dutch', 'belgian', 'japanese', 'korean', 'chinese', 'brazilian', 'mexican', 'russian', 'polish', 'icelandic', 'newzealand',
  ]);
  // "80s", "1990s", "2014", "00s": when, not what
  const YEARS = /^(?:(?:19|20)?\d0s|(?:19|20)\d\d)$/;

  /** @param {unknown} name @param {unknown} [artist] the song's artist: a tag that is just its name isn't a genre */
  function isGenreTag(name, artist) {
    const k = genreKey(name);
    if (k.length < 2 || k.length > 30 || NOT_GENRE.has(k) || YEARS.test(k)) return false;
    if (artist && k === genreKey(artist)) return false;
    return true;
  }

  // track.getTopTags / artist.getTopTags: [{ name, count }], count 0..100 (how often, against the top tag)
  /** @param {any} json */
  function parseTopTags(json) {
    return list(json && json.toptags && json.toptags.tag)
      .map((t) => ({ name: String((t && t.name) || '').trim().toLowerCase(), count: Number(t && t.count) || 0 }))
      .filter((t) => t.name);
  }

  // A song's genres from its tags: the top few that are genres, weighted by how often they were given, adding up
  // to 1 (so every song counts once in the mix, however many tags it has). Tags given a lot less than the top one
  // are noise. [] when none is a genre.
  /** @typedef {{ genre: string, weight: number }} SongGenre */
  /** @param {{ name: string, count: number }[]} tags @param {{ artist?: string, max?: number, min?: number }} [o] @returns {SongGenre[]} */
  function songGenres(tags, { artist = '', max = 3, min = 20 } = {}) {
    const genres = (tags || []).filter((t) => t && isGenreTag(t.name, artist));
    if (!genres.length) return [];
    const top = Math.max(...genres.map((t) => t.count || 0), 1);
    const seen = new Set();
    const kept = genres
      .filter((t) => (t.count || 0) >= Math.min(min, top) && !seen.has(genreKey(t.name)) && seen.add(genreKey(t.name)))
      .slice(0, max);
    const sum = kept.reduce((n, t) => n + (t.count || 1), 0);
    return kept.map((t) => ({ genre: t.name, weight: (t.count || 1) / sum }));
  }

  // The queue's mix: every song's genres added up and turned into shares of the whole. Genres with a small share
  // are dropped (and the rest scaled up again), so a few odd tags don't each get a suggestion of their own.
  /** @typedef {{ genre: string, key: string, share: number, songs: number }} GenreShare */
  /** @param {SongGenre[][]} perSong @param {{ maxGenres?: number, minShare?: number }} [o] @returns {GenreShare[]} */
  function genreMix(perSong, { maxGenres = 6, minShare = 0.06 } = {}) {
    /** @type {Map<string, { genre: string, score: number, songs: number, names: Map<string, number> }>} */
    const by = new Map();
    let total = 0;
    for (const song of perSong || []) {
      for (const g of song || []) {
        const k = genreKey(g.genre);
        if (!k || !(g.weight > 0)) continue;
        const e = by.get(k) || { genre: g.genre, score: 0, songs: 0, names: new Map() };
        e.score += g.weight;
        e.songs += 1;
        // the spelling given most often is the one shown
        e.names.set(g.genre, (e.names.get(g.genre) || 0) + g.weight);
        by.set(k, e);
        total += g.weight;
      }
    }
    if (!total) return [];
    const ranked = [...by.entries()]
      .map(([key, e]) => ({ key, genre: [...e.names.entries()].sort((a, b) => b[1] - a[1])[0][0], share: e.score / total, songs: e.songs }))
      .sort((a, b) => b.share - a.share);
    const kept = ranked.filter((g, i) => i === 0 || g.share >= minShare).slice(0, maxGenres);
    const sum = kept.reduce((n, g) => n + g.share, 0);
    return kept.map((g) => ({ ...g, share: g.share / sum }));
  }

  // How many of n suggestions each genre gets: in proportion to its share, rounded so they add up to n (the
  // largest remainders get the leftover ones).
  /** @param {GenreShare[]} mix @param {number} n @returns {(GenreShare & { count: number })[]} */
  function allocate(mix, n) {
    const want = Math.max(0, Math.floor(n) || 0);
    const rows = (mix || []).map((g, i) => ({ ...g, count: Math.floor(g.share * want), rest: g.share * want - Math.floor(g.share * want), i }));
    let left = want - rows.reduce((s, r) => s + r.count, 0);
    for (const r of [...rows].sort((a, b) => b.rest - a.rest || a.i - b.i)) {
      if (left <= 0) break;
      r.count++;
      left--;
    }
    return rows.map(({ rest, i, ...r }) => r);
  }

  // ---------- where the suggestions go ----------
  const EVERY = 3.5; // one suggestion about every 3 to 4 songs

  // how many suggestions a stretch of `songs` queue songs gets
  const suggestionCount = (/** @type {number} */ songs) => Math.max(0, Math.floor((Number(songs) || 0) / EVERY));

  // The songs with the suggestions spread evenly among them: the j-th suggestion follows song round(j * gap), so
  // the gaps take turns at 3 and 4 songs and none bunch up at the end. With fewer suggestions than the stretch
  // has room for (fewer were found), the gap grows and they still cover all of it.
  /** @template T @param {T[]} songs @param {T[]} suggestions @returns {T[]} */
  function spread(songs, suggestions) {
    const n = (songs || []).length;
    const k = Math.min((suggestions || []).length, Math.max(n, 0));
    if (!k) return (songs || []).slice();
    const gap = n / k;
    /** @type {T[]} */
    const out = [];
    let j = 0;
    for (let i = 0; i < n; i++) {
      out.push(songs[i]);
      // after song number i + 1
      while (j < k && Math.min(n, Math.max(1, Math.round((j + 1) * gap))) === i + 1) out.push(suggestions[j++]);
    }
    return out;
  }

  // ---------- suggestions from Last.fm ----------
  // tag.getTopTracks: the songs most tagged with a genre, [{ title, artist }]
  /** @param {any} json */
  function parseTagTopTracks(json) {
    return list(json && json.tracks && json.tracks.track).map((t) => ({
      title: String((t && t.name) || '').trim(),
      artist: String((t && t.artist && t.artist.name) || '').trim(),
    })).filter((t) => t.title && t.artist);
  }

  // Picks a genre's candidates in order: songs like the queue's own come first (they fit it best), Last.fm's
  // top songs for the genre fill in. Not in the queue, not retired, not blocked (`skip`), at most `perArtist` by one
  // artist. Songs already in the library are kept out, except for `libraryAllowed` of them across the call
  // (library songs not played lately: the caller leaves recently played ones in `skip`).
  /** @template {{ title?: string, artist?: string }} T
   * @param {T[][]} sources best first @param {{ keyOf: (t: T) => string, skip: (t: T, key: string) => boolean, inLibrary: (key: string) => boolean, library: { allowed: number }, taken: Set<string>, perArtist?: number, artistCount?: Map<string, number> }} o @returns {T[]} */
  function pickCandidates(sources, { keyOf, skip, inLibrary, library, taken, perArtist = 2, artistCount = new Map() }) {
    /** @type {T[]} */
    const out = [];
    const longest = Math.max(0, ...(sources || []).map((s) => (s || []).length));
    // one from each source in turn, so the top songs of the genre don't push out all the similar ones
    for (let i = 0; i < longest; i++) {
      for (const src of sources || []) {
        const t = src && src[i];
        if (!t || !t.title) continue;
        const key = keyOf(t);
        if (!key || taken.has(key) || skip(t, key)) continue;
        const a = genreKey(t.artist);
        if ((artistCount.get(a) || 0) >= perArtist) continue;
        if (inLibrary(key)) {
          if (library.allowed <= 0) continue;
          library.allowed--;
        }
        taken.add(key);
        artistCount.set(a, (artistCount.get(a) || 0) + 1);
        out.push(t);
      }
    }
    return out;
  }

  // ---------- skips ----------
  // A suggestion counts as played once it has been listened to for 30 seconds (or half of a shorter song), and as
  // skipped when something else starts before that. Once it has been skipped more often than played, and at
  // least twice, it isn't suggested again (one skip can be a mood). Kept per song as [plays, skips, last time].
  const MAX_SONGS = 1500;
  /** @param {number} listened seconds @param {number} duration seconds, 0 when not known */
  function wasPlayed(listened, duration) {
    const d = Number(duration) || 0;
    const need = d > 0 ? Math.min(30, d / 2) : 30;
    return (Number(listened) || 0) >= need;
  }
  /** @typedef {Record<string, [number, number, number]>} SkipData */
  /** @param {unknown} saved @param {() => number} [now] */
  function createSkipBook(saved, now = () => Date.now()) {
    /** @type {SkipData} */
    const data = {};
    if (saved && typeof saved === 'object') {
      for (const [k, v] of Object.entries(saved)) {
        if (k === '__proto__' || !Array.isArray(v)) continue;
        data[k] = [Math.max(0, Number(v[0]) || 0), Math.max(0, Number(v[1]) || 0), Number(v[2]) || 0];
      }
    }
    const retired = (/** @type {string} */ key) => {
      const e = Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
      return !!e && e[1] >= 2 && e[1] > e[0];
    };
    return {
      /** @param {string} key @param {boolean} played */
      record(key, played) {
        if (!key || key === '__proto__') return;
        const e = data[key] || (data[key] = [0, 0, 0]);
        if (played) e[0]++; else e[1]++;
        e[2] = now();
        const keys = Object.keys(data);
        // the songs heard longest ago go first
        if (keys.length > MAX_SONGS) keys.sort((a, b) => data[a][2] - data[b][2]).slice(0, keys.length - MAX_SONGS).forEach((k) => { delete data[k]; });
      },
      retired,
      /** @param {string} key */
      counts(key) { const e = data[key]; return e ? { plays: e[0], skips: e[1] } : { plays: 0, skips: 0 }; },
      retiredKeys() { return Object.keys(data).filter(retired); },
      toJSON() { return data; },
    };
  }

  const api = { genreKey, isGenreTag, parseTopTags, songGenres, genreMix, allocate, EVERY, suggestionCount, spread, parseTagTopTracks, pickCandidates, wasPlayed, createSkipBook };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.UrielSmartShuffle = api;
})(typeof window !== 'undefined' ? window : globalThis);
