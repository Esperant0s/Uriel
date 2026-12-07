// @ts-check
'use strict';
// Browsing: Discover (genre and similar-artist picks from the listening history), album search, an artist's
// albums and an album's songs (iTunes, then Deezer), and the home page's Trending and Hot picks.
const https = require('https');
const libraryPages = require('../library-pages');
const ytmArtist = require('../ytm-artist');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */
/** @typedef {import('../server').PageJson} PageJson */
/** @typedef {import('../server').ItunesItem} ItunesItem */
/** @typedef {import('../server').HttpOutcome} HttpOutcome */
/** @typedef {import('../server').DeezerItem} DeezerItem */
/** @typedef {import('../server').AlbumTrack} AlbumTrack */

/** @param {import('../server').BrowseDeps} deps */
module.exports = function createBrowse(deps) {
  const { MAX_BODY_BYTES, errMessage, fetchArtistInfo, resolveArtistId, resolveCandidate, safeJsonParse } = deps;

  // ---- Discover: genre + similar-artist recommendations from listening history ----
  // iTunes gives each artist's genre, Deezer gives related artists, their top tracks and per-genre charts.
  // Deezer tracks are played by YouTube search (searchQuery), same as the artist pages.
  /** @type {Record<string, number>} */
  const ITUNES_TO_DEEZER_GENRE = {
    'pop': 132, 'hip-hop/rap': 116, 'rap': 116, 'rock': 152, 'dance': 113, 'r&b/soul': 165, 'alternative': 85,
    'electronic': 106, 'metal': 464, 'hard rock': 464, 'singer/songwriter': 466, 'folk': 466, 'reggae': 144, 'jazz': 129,
    'country': 84, 'classical': 98, 'soundtrack': 173, 'latin': 197, 'k-pop': 16, 'j-pop': 16, 'blues': 153, 'soul': 169,
    'house': 113, 'techno': 106, 'indie pop': 85, 'german pop': 459, 'german hip hop': 116,
  };
  const discoverCache = new Map();
  const discoverInFlight = new Map();

  function setDiscoverCache(/** @type {string} */ key, /** @type {object} */ data) {
    discoverCache.delete(key);
    if (discoverCache.size >= 50) discoverCache.delete(discoverCache.keys().next().value);
    discoverCache.set(key, { at: Date.now(), data });
  }

  /** @returns {Promise<any>} JSON from the internet (null when it couldn't be had), so its shape is whatever the caller expects */
  function httpsJson(/** @type {string} */ target, timeout = 5000, userAgent = 'Mozilla/5.0') {
    return new Promise((resolve) => {
      https.get(target, { headers: { 'User-Agent': userAgent }, timeout }, (r) => {
        let d = '';
        r.on('data', (c) => { d += c; });
        r.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { resolve(null); } });
        r.on('error', () => resolve(null));
      }).on('error', () => resolve(null)).on('timeout', /** @this {import('http').ClientRequest} */ function () { this.destroy(); resolve(null); });
    });
  }

  /** @param {DeezerItem} t @returns {UrielTrack} */
  function deezerTrackToTrack(t) {
    const artist = (t.artist && t.artist.name) || '';
    return {
      id: `dz_${t.id}`, title: t.title_short || t.title || 'untitled', artist, duration: t.duration || 0,
      thumbnail: (t.album && (t.album.cover_big || t.album.cover_medium)) || '',
      url: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${artist} - ${t.title} official audio`)}`,
      searchQuery: `${artist} - ${t.title} official audio`, platform: 'youtube', isCached: false,
    };
  }

  async function buildDiscover(/** @type {Partial<UrielTrack>[]} */ historyTracks, /** @type {Partial<UrielTrack>[]} */ favoriteTracks) {
    /** @type {Map<string, { name: string, score: number }>} */
    const counts = new Map();
    const add = (/** @type {Partial<UrielTrack> | null} */ t, /** @type {number} */ w) => {
      const name = String((t && t.artist) || '').replace(/\s*-\s*Topic$/i, '').split(/,|&| feat\.| ft\./i)[0].trim();
      if (!name || /unknown artist/i.test(name)) return;
      const k = name.toLowerCase();
      const had = counts.get(k);
      counts.set(k, { name: (had && had.name) || name, score: ((had && had.score) || 0) + w });
    };
    favoriteTracks.forEach((t) => add(t, 3));
    historyTracks.slice(0, 60).forEach((t, i) => add(t, 1 + (60 - i) / 60));
    const topArtists = [...counts.values()].sort((a, b) => b.score - a.score).slice(0, 5);
    const known = new Set([...counts.keys()]);

    const key = topArtists.map((a) => a.name.toLowerCase()).join('|') || 'none';
    const hit = discoverCache.get(key);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
    // one build is dozens of iTunes/Deezer calls: a second request while it runs shares it
    if (discoverInFlight.has(key)) return discoverInFlight.get(key);
    const job = fetchDiscover(key, topArtists, known).finally(() => discoverInFlight.delete(key));
    discoverInFlight.set(key, job);
    return job;
  }

  async function fetchDiscover(/** @type {string} */ key, /** @type {{ name: string, score: number }[]} */ topArtists, /** @type {Set<string>} */ known) {
    /** @type {object[]} */
    const sections = [];
    if (!topArtists.length) {
      const [chart, artists] = await Promise.all([httpsJson('https://api.deezer.com/chart/0/tracks?limit=20'), httpsJson('https://api.deezer.com/chart/0/artists?limit=12')]);
      if (artists && artists.data) sections.push({ type: 'artists', title: 'Popular artists', items: artists.data.map((/** @type {DeezerItem} */ a) => ({ name: a.name, picture: a.picture_big || a.picture_medium })) });
      if (chart && chart.data) sections.push({ type: 'tracks', title: 'Top songs right now', tracks: chart.data.map(deezerTrackToTrack) });
      const data = { genres: [], sections };
      setDiscoverCache(key, data);
      return data;
    }

    const lookups = await Promise.all(topArtists.map(async (a) => {
      const [it, dz] = await Promise.all([
        httpsJson(`https://itunes.apple.com/search?term=${encodeURIComponent(a.name)}&entity=musicArtist&limit=1`),
        httpsJson(`https://api.deezer.com/search/artist?q=${encodeURIComponent(a.name)}&limit=1`),
      ]);
      /** @type {string | undefined} */
      const genre = it && it.results && it.results[0] && it.results[0].primaryGenreName;
      /** @type {DeezerItem | undefined} */
      const found = dz && dz.data && dz.data[0];
      return { ...a, genre, dz: found };
    }));

    /** @type {Map<string, number>} */
    const genreScore = new Map();
    lookups.forEach((l) => { if (l.genre) genreScore.set(l.genre, (genreScore.get(l.genre) || 0) + l.score); });
    const genres = [...genreScore.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g);

    /** @type {Map<string, { name: string, picture?: string, id?: number | string, because: string }>} */
    const related = new Map();
    await Promise.all(lookups.slice(0, 3).map(async (l) => {
      if (!l.dz) return;
      const r = await httpsJson(`https://api.deezer.com/artist/${l.dz.id}/related?limit=10`);
      (r && r.data || []).forEach((/** @type {DeezerItem & { name: string }} */ a) => {
        const k = a.name.toLowerCase();
        if (known.has(k) || related.has(k)) return;
        related.set(k, { name: a.name, picture: a.picture_big || a.picture_medium, id: a.id, because: l.name });
      });
    }));
    const similar = [...related.values()].slice(0, 14);
    if (similar.length) sections.push({ type: 'artists', title: `Because you listen to ${lookups[0].name}`, items: similar });

    /** @type {UrielTrack[]} */
    const picks = [];
    await Promise.all(similar.slice(0, 8).map(async (a) => {
      const top = await httpsJson(`https://api.deezer.com/artist/${a.id}/top?limit=2`);
      (top && top.data || []).forEach((/** @type {DeezerItem} */ t) => picks.push(deezerTrackToTrack(t)));
    }));
    if (picks.length) sections.push({ type: 'tracks', title: 'New for you', tracks: picks.sort(() => Math.random() - 0.5).slice(0, 14) });

    for (const g of genres.slice(0, 2)) {
      const gid = ITUNES_TO_DEEZER_GENRE[g.toLowerCase()];
      if (!gid) continue;
      const chart = await httpsJson(`https://api.deezer.com/chart/${gid}/tracks?limit=15`);
      if (chart && chart.data && chart.data.length) sections.push({ type: 'tracks', title: `Top ${g}`, genre: g, tracks: chart.data.map(deezerTrackToTrack) });
    }

    const data = { genres, topArtists: lookups.map((l) => ({ name: l.name, genre: l.genre || '', picture: l.dz ? (l.dz.picture_big || l.dz.picture_medium) : '' })), sections };
    setDiscoverCache(key, data);
    return data;
  }

  const albumCache = new Map();

  function getAlbumCache(/** @type {string} */ key) {
    const entry = albumCache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expires) {
      albumCache.delete(key);
      return null;
    }
    return entry.data;
  }

  function setAlbumCache(/** @type {string} */ key, /** @type {unknown} */ data) {
    if (albumCache.has(key)) {
      albumCache.delete(key);
    } else if (albumCache.size >= 100) {
      const oldestKey = albumCache.keys().next().value;
      albumCache.delete(oldestKey);
    }
    albumCache.set(key, { data, expires: Date.now() + 15 * 60 * 1000 });
  }

  // iTunes serves a different catalog per storefront; use the user's region when known.
  function itunesCountryCode() {
    try {
      const code = process.versions.electron ? require('electron').app.getLocaleCountryCode() : '';
      return /^[A-Za-z]{2}$/.test(code) ? code.toLowerCase() : '';
    } catch (e) {
      return '';
    }
  }

  function itunesCountryParam() {
    const code = itunesCountryCode();
    return code ? `&country=${code.toUpperCase()}` : '';
  }

  function fetchItunesJson(/** @type {string} */ url) {
    return new Promise((resolve, reject) => {
      const req = https.get(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        timeout: 10000
      }, (res) => {
        if (Number(res.statusCode) < 200 || Number(res.statusCode) >= 300) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        let raw = '';
        res.on('error', reject);
        res.on('data', c => raw += c);
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch (e) {
            reject(e);
          }
        });
      });
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('timeout'));
      });
      req.on('error', err => reject(err));
    });
  }

  async function handleAlbumSearch(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const q = (parsedUrl.query.q || '').trim();

    if (!q) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: true, albums: [] }));
    }

    const cacheKey = `search:${q.toLowerCase()}`;
    const cached = getAlbumCache(cacheKey);
    if (cached) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(cached));
    }

    const inFlight = albumCache.get(cacheKey);
    if (inFlight?.promise) {
      const outcome = await inFlight.promise;
      res.writeHead(outcome.status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(outcome.body));
    }

    /** @type {(value: HttpOutcome) => void} */
    let resolveSearch = () => {};
    /** @type {Promise<HttpOutcome>} */
    const searchPromise = new Promise(resolve => { resolveSearch = resolve; });
    const inFlightEntry = { promise: searchPromise };
    albumCache.set(cacheKey, inFlightEntry);
    /** @type {HttpOutcome | null} */
    let outcome = null;
    const sendResponse = (/** @type {number} */ status, /** @type {unknown} */ body) => {
      outcome = { status, body };
      resolveSearch(outcome);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(body));
    };

    try {
      const albumUrlMatch = q.match(/music\.apple\.com\/(?:[a-z]{2}\/)?album\/(?:[^/]+\/)?(\d+)/i);
      if (albumUrlMatch) {
        const data = await fetchItunesJson(`https://itunes.apple.com/lookup?id=${albumUrlMatch[1]}&entity=album${itunesCountryParam()}`);
        /** @type {ItunesItem[]} */
        const results = (data && Array.isArray(data.results)) ? data.results : [];
        const item = results.find((r) => r && r.wrapperType === 'collection');
        if (item) {
          const responseData = {
            success: true,
            albums: [{
              id: String(item.collectionId),
              title: item.collectionName || '',
              artist: item.artistName || '',
              year: item.releaseDate ? item.releaseDate.slice(0, 4) : '',
              trackCount: item.trackCount || 0,
              cover: (item.artworkUrl100 || '').replace('100x100', '600x600')
            }]
          };
          setAlbumCache(cacheKey, responseData);
          return sendResponse(200, responseData);
        }
      }

      const cleanQ = q.replace(/\s+-\s+/g, ' ').replace(/\bby\b/gi, ' ').replace(/\s+/g, ' ').trim();
      const urls = [
        `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=album&media=music&limit=25${itunesCountryParam()}`,
        `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&limit=25${itunesCountryParam()}`
      ];
      if (cleanQ && cleanQ.toLowerCase() !== q.toLowerCase()) {
        urls.push(`https://itunes.apple.com/search?term=${encodeURIComponent(cleanQ)}&entity=album&media=music&limit=25${itunesCountryParam()}`);
        urls.push(`https://itunes.apple.com/search?term=${encodeURIComponent(cleanQ)}&media=music&limit=25${itunesCountryParam()}`);
      }

      const responses = await Promise.all(urls.map(u => fetchItunesJson(u).catch(() => null)));
      // every lookup failed (offline, iTunes down): report it instead of caching "no albums" for 15 minutes
      if (responses.every(data => !data)) {
        return sendResponse(502, { success: false, error: 'Album service unavailable' });
      }
      /** @type {ItunesItem[]} */
      const results = [];
      for (const data of responses) {
        if (data && Array.isArray(data.results)) {
          results.push(...data.results);
        }
      }

      const albums = [];
      const seen = new Set();
      const normalize = (/** @type {string | undefined} */ s) => (s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

      for (const item of results) {
        if (!item || item.collectionId == null) continue;
        const name = item.collectionName || '';
        if (/\s-\s*Single$/i.test(name)) continue;
        const trackCount = item.trackCount || 0;
        if (trackCount < 4 && !/\s-\s*EP$/i.test(name)) continue;

        const normKey = `${normalize(name)}:${normalize(item.artistName)}`;
        if (seen.has(normKey)) continue;
        seen.add(normKey);

        albums.push({
          id: String(item.collectionId),
          title: name,
          artist: item.artistName || '',
          year: item.releaseDate ? item.releaseDate.slice(0, 4) : '',
          trackCount: trackCount,
          cover: (item.artworkUrl100 || '').replace('100x100', '600x600')
        });
      }

      const words = cleanQ.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 1);
      const scoreAlbum = (/** @type {{ title: string, artist: string }} */ album) => {
        const title = (album.title || '').toLowerCase();
        const artist = (album.artist || '').toLowerCase();
        const full = title + ' ' + artist;
        let score = 0;
        for (const w of words) {
          if (title.includes(w)) score += 15;
          else if (artist.includes(w)) score += 10;
        }
        if (title === cleanQ.toLowerCase() || full === cleanQ.toLowerCase()) score += 50;
        else if (full.includes(cleanQ.toLowerCase()) || cleanQ.toLowerCase().includes(title)) score += 25;
        return score;
      };

      albums.sort((a, b) => scoreAlbum(b) - scoreAlbum(a));
      const responseData = { success: true, albums: albums.slice(0, 12) };
      setAlbumCache(cacheKey, responseData);
      return sendResponse(200, responseData);
    } catch (err) {
      return sendResponse(502, { success: false, error: 'Album service unavailable' });
    } finally {
      if (!outcome) {
        outcome = { status: 502, body: { success: false, error: 'Album service unavailable' } };
        resolveSearch(outcome);
      }
      if (albumCache.get(cacheKey) === inFlightEntry) {
        albumCache.delete(cacheKey);
      }
    }
  }

  async function handleArtistAlbums(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const name = (parsedUrl.query.name || '').trim();
    if (!name) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: true, albums: [] }));
    }
    const artistId = await resolveArtistId(name, parsedUrl.query.id || '', parsedUrl.query.video || '');
    const cacheKey = `artist-albums:${artistId || name.toLowerCase()}`;
    const cached = getAlbumCache(cacheKey);
    if (cached) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(cached));
    }
    try {
      const normalize = (/** @type {string | undefined} */ s) => (s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      const target = normalize(name);
      const artistSearch = await fetchItunesJson(`https://itunes.apple.com/search?term=${encodeURIComponent(name)}&entity=musicArtist&limit=10${itunesCountryParam()}`);
      /** @type {ItunesItem[]} */
      const artists = (artistSearch && Array.isArray(artistSearch.results)) ? artistSearch.results : [];
      /** @returns {Promise<ItunesItem[]>} */
      const lookupAlbums = async (/** @type {number[]} */ ids) => {
        const lookup = await fetchItunesJson(`https://itunes.apple.com/lookup?id=${ids.join(',')}&entity=album&limit=200${itunesCountryParam()}`);
        return (lookup && Array.isArray(lookup.results)) ? lookup.results : [];
      };
      // iTunes has namesakes too: for an artist known by its YouTube Music page, only the one that released its songs
      const page = artistId ? await fetchArtistInfo(name, artistId) : null;
      let releases = null;
      if (page && page.releases) {
        /** @type {string[]} */
        const known = [...page.releases, ...page.tracks.map((/** @type {UrielTrack} */ t) => t.title)];
        const namesakes = known.length ? artists.filter((a) => normalize(a.artistName) === target && a.artistId != null) : [];
        // one lookup for all of them: it lists each artist followed by its releases
        /** @type {Map<number | undefined, ItunesItem[]>} */
        const byArtist = new Map();
        /** @type {number | undefined} */
        let current;
        for (const r of namesakes.length ? await lookupAlbums(namesakes.map((a) => /** @type {number} */ (a.artistId))) : []) {
          if (r && r.wrapperType === 'artist') byArtist.set(current = r.artistId, []);
          else if (r && r.wrapperType === 'collection') byArtist.get(current)?.push(r);
        }
        let bestShared = 0;
        for (const list of byArtist.values()) {
          const shared = ytmArtist.sharedTitles(known, list.map((r) => r.collectionName));
          if (shared > bestShared) { bestShared = shared; releases = list; }
        }
        // none of them: this artist isn't on iTunes, and a namesake's albums would be wrong
        releases = releases || [];
      }
      /** @type {{ id: string, title: string, artist: string, year: string, trackCount: number, cover: string, date: string }[]} */
      const albums = [];
      const seen = new Set();
      const addAlbum = (/** @type {ItunesItem} */ item) => {
        if (!item || item.collectionId == null) return;
        const title = item.collectionName || '';
        if (/\s-\s*Single$/i.test(title)) return;
        const normKey = normalize(title.replace(/\(.*?\)|\[.*?\]/g, ''));
        if (seen.has(normKey)) return;
        seen.add(normKey);
        albums.push({
          id: String(item.collectionId),
          title,
          artist: item.artistName || name,
          year: item.releaseDate ? item.releaseDate.slice(0, 4) : '',
          trackCount: item.trackCount || 0,
          cover: (item.artworkUrl100 || '').replace('100x100', '600x600'),
          date: item.releaseDate || ''
        });
      };
      if (releases) {
        releases.forEach(addAlbum);
      } else {
        const best = artists.find((a) => normalize(a.artistName) === target) || artists.find((a) => normalize(a.artistName).includes(target) || target.includes(normalize(a.artistName))) || artists[0];
        if (best && best.artistId != null) (await lookupAlbums([best.artistId])).filter((r) => r && r.wrapperType === 'collection').forEach(addAlbum);
        if (albums.length === 0) {
          const fallback = await fetchItunesJson(`https://itunes.apple.com/search?term=${encodeURIComponent(name)}&entity=album&attribute=artistTerm&limit=200${itunesCountryParam()}`);
          /** @type {ItunesItem[]} */
          const items = (fallback && Array.isArray(fallback.results)) ? fallback.results : [];
          items.filter((r) => r && normalize(r.artistName).includes(target)).forEach(addAlbum);
        }
      }
      albums.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      const responseData = { success: true, albums };
      setAlbumCache(cacheKey, responseData);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(responseData));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Album service unavailable' }));
    }
  }

  // An album's songs: by its iTunes id (Uriel's albums come from iTunes), by its Deezer id (source=deezer), and by
  // title and artist when the id finds nothing (a saved album synced from a phone in another country, where iTunes
  // gives the album another id). Also at /api/album and /api/album-tracks.
  function itunesAlbumTracks(/** @type {ItunesItem[]} */ results, /** @type {ItunesItem | null} */ albumItem) {
    return results
      .filter((r) => r && r.wrapperType === 'track' && (!albumItem || r.collectionId === albumItem.collectionId))
      .map((item) => {
        /** @type {AlbumTrack} */
        const t = {
          no: item.trackNumber || 1,
          disc: item.discNumber || 1,
          title: item.trackName || '',
          artist: item.artistName || '',
          durationMs: item.trackTimeMillis || 0
        };
        if (item.trackExplicitness === 'explicit' || libraryPages.isExplicitText(item.trackName)) t.isExplicit = true;
        return t;
      })
      .sort((a, b) => (a.disc - b.disc) || (a.no - b.no));
  }

  async function lookupItunesAlbum(/** @type {string} */ id) {
    const data = await fetchItunesJson(`https://itunes.apple.com/lookup?id=${id}&entity=song${itunesCountryParam()}`);
    /** @type {ItunesItem[]} */
    const results = (data && Array.isArray(data.results)) ? data.results : [];
    const albumItem = results.find((r) => r && r.wrapperType === 'collection');
    if (!albumItem) return null;
    const album = {
      id: String(albumItem.collectionId),
      title: albumItem.collectionName || '',
      artist: albumItem.artistName || '',
      year: albumItem.releaseDate ? albumItem.releaseDate.slice(0, 4) : '',
      trackCount: albumItem.trackCount || 0,
      cover: (albumItem.artworkUrl100 || '').replace('100x100', '600x600')
    };
    return { album, tracks: itunesAlbumTracks(results, albumItem) };
  }

  async function lookupDeezerAlbum(/** @type {string} */ id) {
    const data = await httpsJson(`https://api.deezer.com/album/${id}`, 6000);
    /** @type {DeezerItem[]} */
    const items = (data && data.tracks && Array.isArray(data.tracks.data)) ? data.tracks.data : [];
    if (!data || data.error || !items.length) return null;
    const artist = (data.artist && data.artist.name) || '';
    const album = {
      id: String(data.id || id),
      title: data.title || '',
      artist,
      year: data.release_date ? String(data.release_date).slice(0, 4) : '',
      trackCount: data.nb_tracks || items.length,
      cover: data.cover_xl || data.cover_big || data.cover_medium || '',
      source: 'deezer'
    };
    const tracks = items.map((item, idx) => {
      /** @type {AlbumTrack} */
      const t = {
        no: item.track_position || idx + 1,
        disc: item.disk_number || 1,
        title: item.title || '',
        artist: (item.artist && item.artist.name) || artist,
        durationMs: (Number(item.duration) || 0) * 1000
      };
      if (item.explicit_lyrics || item.explicit_content_lyrics === 1 || libraryPages.isExplicitText(item.title)) t.isExplicit = true;
      return t;
    }).sort((a, b) => (a.disc - b.disc) || (a.no - b.no));
    return { album, tracks };
  }

  async function findItunesAlbum(/** @type {string} */ title, /** @type {string} */ artist) {
    const data = await fetchItunesJson(`https://itunes.apple.com/search?term=${encodeURIComponent(`${artist} ${title}`.trim())}&entity=album&limit=25${itunesCountryParam()}`);
    /** @type {ItunesItem[]} */
    const results = (data && Array.isArray(data.results)) ? data.results : [];
    const hit = results.find((r) => r && r.collectionId != null && ytmArtist.sharedTitles([title], [r.collectionName]) > 0
      && (!artist || ytmArtist.nameKey(r.artistName) === ytmArtist.nameKey(artist)));
    return hit ? lookupItunesAlbum(String(hit.collectionId)) : null;
  }

  async function handleAlbumTracks(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const id = (parsedUrl.query.id || '').trim();
    const title = (parsedUrl.query.title || '').trim();
    const artist = (parsedUrl.query.artist || '').trim();
    const source = parsedUrl.query.source === 'deezer' ? 'deezer' : 'itunes';
    if ((id && !/^\d+$/.test(id)) || (!id && !title)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Invalid album id' }));
    }

    const cacheKey = id ? `tracks:${source === 'deezer' ? 'dz:' : ''}${id}` : `tracks:${ytmArtist.nameKey(artist)}:${ytmArtist.nameKey(title)}`;
    const cached = getAlbumCache(cacheKey);
    if (cached) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(cached));
    }

    const inFlight = albumCache.get(cacheKey);
    if (inFlight?.promise) {
      const outcome = await inFlight.promise;
      res.writeHead(outcome.status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(outcome.body));
    }

    /** @type {(value: HttpOutcome) => void} */
    let resolveLookup = () => {};
    /** @type {Promise<HttpOutcome>} */
    const lookupPromise = new Promise(resolve => { resolveLookup = resolve; });
    const inFlightEntry = { promise: lookupPromise };
    albumCache.set(cacheKey, inFlightEntry);
    /** @type {HttpOutcome | null} */
    let outcome = null;
    const sendResponse = (/** @type {number} */ status, /** @type {unknown} */ body) => {
      outcome = { status, body };
      resolveLookup(outcome);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(body));
    };

    try {
      /** @typedef {{ album: object, tracks: AlbumTrack[] }} AlbumFound */
      /** @type {AlbumFound | null} */
      let found = null;
      let failed = false;
      const attempt = async (/** @type {() => Promise<AlbumFound | null>} */ fn, /** @type {AlbumFound | null} */ had) => {
        if (had && had.tracks.length) return had;
        try { return (await fn()) || had; } catch (e) { failed = true; return had; }
      };
      if (id) found = await attempt(() => (source === 'deezer' ? lookupDeezerAlbum(id) : lookupItunesAlbum(id)), found);
      if (title) found = await attempt(() => findItunesAlbum(title, artist), found);
      if (!found || !found.tracks.length) {
        return failed && !found
          ? sendResponse(502, { success: false, error: 'Album service unavailable' })
          : sendResponse(404, { success: false, error: 'Album not found' });
      }
      const responseData = { success: true, album: found.album, tracks: found.tracks };
      setAlbumCache(cacheKey, responseData);
      return sendResponse(200, responseData);
    } catch (err) {
      return sendResponse(502, { success: false, error: 'Album service unavailable' });
    } finally {
      if (!outcome) {
        outcome = { status: 502, body: { success: false, error: 'Album service unavailable' } };
        resolveLookup(outcome);
      }
      if (albumCache.get(cacheKey) === inFlightEntry) {
        albumCache.delete(cacheKey);
      }
    }
  }

  // ---- Trending now (the Spotify-style home): Apple Music's most played songs in your country, or else Deezer's
  // chart. Played by YouTube search (searchQuery), like the Deezer songs of Discover.
  /** @type {{ at: number, tracks: UrielTrack[] }} */
  let trendingCache = { at: 0, tracks: [] };
  const TRENDING_TTL = 2 * 3600 * 1000;

  function parseAppleTopSongs(/** @type {PageJson} */ json) {
    /** @type {{ id?: string, name?: string, artistName?: string, artworkUrl100?: string, contentAdvisoryRating?: string }[]} */
    const results = (json && json.feed && Array.isArray(json.feed.results)) ? json.feed.results : [];
    return results.map((r) => {
      const title = (r && r.name) || '';
      const artist = (r && r.artistName) || '';
      if (!title || !artist) return null;
      const query = `${artist} - ${title} official audio`;
      /** @type {UrielTrack} */
      const t = {
        id: `am_${r.id || title}`, title, artist, duration: 0,
        thumbnail: String(r.artworkUrl100 || '').replace(/\/\d+x\d+bb\./i, '/600x600bb.'),
        url: `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
        searchQuery: query, platform: 'youtube', isCached: false
      };
      // Apple spells it "Explict"
      if (/^explic/i.test(r.contentAdvisoryRating || '') || libraryPages.isExplicitText(title)) t.isExplicit = true;
      return t;
    }).filter((t) => t !== null);
  }

  async function handleTrending(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res) {
    if (trendingCache.tracks.length && Date.now() - trendingCache.at < TRENDING_TTL) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: true, tracks: trendingCache.tracks }));
    }
    // the computer's region; on phones (no Electron) the language's region: "de-AT" is at
    const lang = (typeof navigator !== 'undefined' && navigator.language) || '';
    const region = itunesCountryCode() || ((/-([A-Za-z]{2})$/.exec(lang) || [])[1] || 'us').toLowerCase();
    let tracks = parseAppleTopSongs(await httpsJson(`https://rss.marketingtools.apple.com/api/v2/${region}/music/most-played/25/songs.json`, 6000));
    if (!tracks.length) {
      const chart = await httpsJson('https://api.deezer.com/chart/0/tracks?limit=24', 6000);
      tracks = ((chart && Array.isArray(chart.data)) ? chart.data : []).filter((/** @type {DeezerItem} */ t) => t && t.title && t.artist).map((/** @type {DeezerItem} */ t) => {
        const track = deezerTrackToTrack(t);
        if (t.explicit_lyrics || t.explicit_content_lyrics === 1) track.isExplicit = true;
        return track;
      });
    }
    if (tracks.length) trendingCache = { at: Date.now(), tracks };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: tracks.length > 0, tracks }));
  }

  /** @typedef {{ status: number, body: { success: boolean, title?: string, tracks?: Partial<UrielTrack>[] } }} HotPicksOutcome */
  /** @type {{ data: { title: string, tracks: Partial<UrielTrack>[] } | null, expires: number, promise?: Promise<HotPicksOutcome> }} */
  let hotPicksCache = { data: null, expires: 0 };

  async function handleHotPicks(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const limit = Math.max(1, Math.min(25, parseInt(parsedUrl.query.limit || '12', 10) || 12));

    if (hotPicksCache.promise) {
      const outcome = await hotPicksCache.promise;
      res.writeHead(outcome.status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(outcome.body.success ? {
        success: true,
        title: outcome.body.title,
        tracks: (outcome.body.tracks || []).slice(0, limit)
      } : outcome.body));
    }

    if (hotPicksCache.data && Date.now() < hotPicksCache.expires) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        success: true,
        title: hotPicksCache.data.title,
        tracks: hotPicksCache.data.tracks.slice(0, limit)
      }));
    }

    /** @type {(value: HotPicksOutcome) => void} */
    let resolveLookup = () => {};
    /** @type {Promise<HotPicksOutcome>} */
    const lookupPromise = new Promise(resolve => { resolveLookup = resolve; });
    hotPicksCache = { data: null, expires: 0, promise: lookupPromise };
    /** @type {HotPicksOutcome | null} */
    let outcome = null;
    const sendResponse = (/** @type {number} */ status, /** @type {HotPicksOutcome['body']} */ body) => {
      outcome = { status, body };
      resolveLookup(outcome);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(body));
    };

    try {
      const data = await fetchItunesJson('https://api.deezer.com/chart/0/tracks?limit=40');
      /** @type {DeezerItem[]} */
      const rawItems = (data && Array.isArray(data.data)) ? data.data : [];
      const candidates = rawItems
        .filter((item) => item && item.title && item.artist && item.artist.name)
        .map((item) => ({ artist: item.artist?.name, title: item.title, isExplicit: !!(item.explicit_lyrics || item.explicit_content_lyrics === 1) }));
      if (candidates.length === 0) {
        return sendResponse(200, { success: false });
      }

      /** @type {Partial<UrielTrack>[]} */
      const resolvedTracks = [];
      const seenIds = new Set();
      let cIdx = 0;

      const worker = async () => {
        while (cIdx < candidates.length && resolvedTracks.length < 12) {
          const c = candidates[cIdx++];
          if (!c) break;
          try {
            const track = await resolveCandidate(c);
            if (track && !seenIds.has(track.id)) {
              if (c.isExplicit) track.isExplicit = true;
              seenIds.add(track.id);
              if (resolvedTracks.length < 12) {
                resolvedTracks.push(track);
              }
            }
          } catch (_) {}
        }
      };

      await Promise.all([worker(), worker(), worker(), worker()]);

      if (resolvedTracks.length === 0) {
        return sendResponse(200, { success: false });
      }

      const title = 'Hot picks ' + new Date().getFullYear();
      hotPicksCache = {
        data: { title, tracks: resolvedTracks },
        expires: Date.now() + 60 * 60 * 1000
      };

      return sendResponse(200, {
        success: true,
        title,
        tracks: resolvedTracks
      });
    } catch (err) {
      return sendResponse(200, { success: false });
    } finally {
      if (!outcome) {
        outcome = { status: 200, body: { success: false } };
        resolveLookup(outcome);
      }
      if (hotPicksCache.promise === lookupPromise) {
        hotPicksCache = { data: null, expires: 0 };
      }
    }
  }

  async function routeAlbumsSearch(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    return handleAlbumSearch(req, res, parsedUrl);
  }

  async function routeArtistAlbums(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    return handleArtistAlbums(req, res, parsedUrl);
  }

  async function routeAlbumTracks(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    return handleAlbumTracks(req, res, parsedUrl);
  }

  async function routeTrending(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    return handleTrending(req, res);
  }

  async function routeHot(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    return handleHotPicks(req, res, parsedUrl);
  }

  async function routeDiscover(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    let body = '';
    req.on('data', (/** @type {Buffer} */ chunk) => { if (res.writableEnded) return; body += chunk; if (body.length > MAX_BODY_BYTES) { body = ''; req.removeAllListeners('data'); req.removeAllListeners('end'); res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'payload too large' })); req.resume(); } });
    req.on('end', async () => {
      const payload = safeJsonParse(body, {});
      try {
        const data = await buildDiscover(Array.isArray(payload.history) ? payload.history : [], Array.isArray(payload.favorites) ? payload.favorites : []);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, ...data }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: errMessage(e) }));
      }
    });
    return;
  }

  return {
    routes: [
      { path: '/api/albums/search', handle: routeAlbumsSearch },
      { path: '/api/artist-albums', handle: routeArtistAlbums },
      { path: '/api/album-tracks', handle: routeAlbumTracks },
      { path: '/api/trending', handle: routeTrending },
      { path: '/api/hot', handle: routeHot },
      { path: '/api/discover', method: 'POST', handle: routeDiscover },
    ],
    fetchItunesJson, getAlbumCache, httpsJson, itunesCountryParam, setAlbumCache,
  };
};
