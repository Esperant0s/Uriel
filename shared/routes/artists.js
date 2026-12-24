// @ts-check
'use strict';
// Artist pages (/api/artist) and the other artists of the same name (/api/artist-matches): the artist's YouTube
// Music channel when the song names it (or YouTube Music credits the video to one of that name), Deezer and
// Wikipedia by name otherwise.
const libraryPages = require('../library-pages');
const ytmArtist = require('../ytm-artist');
const { isSpamOrUnofficial } = require('../track-checks');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */

/** @param {import('../server').ArtistsDeps} deps */
module.exports = function createArtists(deps) {
  const { YTM_ARTISTS_PARAMS, directYoutubeSearch, getAlbumCache, httpsJson, setAlbumCache, trimCache, ytmRequest } = deps;

  const artistCache = new Map();
  const artistInFlight = new Map();
  const videoArtists = new Map();

  // Several artists can share a name. With the artist's channel id (tracks from YouTube / YouTube Music carry it)
  // or the video a track plays, the page is the one of that artist; with only a name it's the best-known namesake.
  /** @returns {Promise<UrielArtist>} */
  async function fetchArtistInfo(/** @type {string | null | undefined} */ artistName, artistId = '', videoId = '') {
    const cleanName = (artistName || '').replace(/ - Topic|VEVO|Official|Records/gi, '').trim();
    const id = await resolveArtistId(cleanName, artistId, videoId);
    const cacheKey = id ? `id:${id}` : cleanName.toLowerCase();
    if (artistCache.has(cacheKey)) return artistCache.get(cacheKey);
    // the same artist page requested again while its lookup runs shares that lookup
    if (artistInFlight.has(cacheKey)) return artistInFlight.get(cacheKey);
    /** @type {Promise<UrielArtist>} */
    const lookup = (id ? lookupYtmArtist(id, cleanName, cacheKey) : lookupArtistInfo(cleanName, cacheKey)).finally(() => artistInFlight.delete(cacheKey));
    artistInFlight.set(cacheKey, lookup);
    return lookup;
  }

  // Tracks saved before they kept `artistId`: the artist YouTube Music credits the video to, if it has that name
  async function resolveArtistId(/** @type {string} */ cleanName, /** @type {string} */ artistId, /** @type {string} */ videoId) {
    if (ytmArtist.channelId(artistId)) return artistId;
    if (!ytmArtist.VIDEO_ID.test(videoId || '')) return '';
    if (!videoArtists.has(videoId)) {
      const credits = ytmRequest('next', { videoId, isAudioOnly: true }, 4000)
        .then((json) => ytmArtist.parseWatchArtists(json, videoId))
        .catch(() => { videoArtists.delete(videoId); return []; });
      videoArtists.set(videoId, credits);
      trimCache(videoArtists, 500);
    }
    /** @type {{ name: string, id: string }[]} */
    const credits = await videoArtists.get(videoId);
    const hit = ytmArtist.pickArtist(credits, cleanName);
    return hit ? hit.id : '';
  }

  // the artist page from the artist's YouTube Music channel; the page by name when that can't be reached
  /** @returns {Promise<UrielArtist>} */
  async function lookupYtmArtist(/** @type {string} */ id, /** @type {string} */ cleanName, /** @type {string} */ cacheKey) {
    let page = null;
    try { page = ytmArtist.parseArtistPage(await ytmRequest('browse', { browseId: id }, 5000), id); } catch (e) {}
    if (!page) return fetchArtistInfo(cleanName);

    let songs = page.songs;
    if (page.playlist) {
      try {
        const all = ytmArtist.parseSongRows(await ytmRequest('browse', { browseId: page.playlist }, 4000));
        if (all.length) songs = all;
      } catch (e) {}
    }
    // channels without a song catalogue (an uploader, or a country where YouTube Music has no songs) have videos
    const seen = new Set();
    const tracks = [...songs, ...(songs.length < 10 ? page.videos : [])]
      .filter((t) => !seen.has(t.id) && seen.add(t.id))
      .slice(0, 35)
      .map((t) => ({ ...t, isCached: false }));

    const result = {
      id,
      ids: page.ids,
      name: page.name,
      bio: page.bio,
      avatar: page.avatar || (tracks[0] ? tracks[0].thumbnail : ''),
      banner: page.banner || page.avatar || '',
      fans: page.fans || 0,
      fansText: page.fansText || '',
      isVerified: page.isVerified,
      tracks,
      releases: page.releases
    };
    artistCache.set(cacheKey, result);
    trimCache(artistCache, 100);
    return result;
  }

  // other artists with the same name, for the chooser on the artist page
  async function handleArtistMatches(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const name = (parsedUrl.query.name || '').trim();
    const cacheKey = `artist-matches:${ytmArtist.nameKey(name)}`;
    let artists = getAlbumCache(cacheKey);
    if (!artists && name) {
      try {
        const found = ytmArtist.parseArtistResults(await ytmRequest('search', { query: name, params: YTM_ARTISTS_PARAMS }, 5000));
        artists = found.filter((a) => ytmArtist.nameKey(a.name) === ytmArtist.nameKey(name)).slice(0, 8);
        setAlbumCache(cacheKey, artists);
      } catch (e) {}
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: true, artists: artists || [] }));
  }

  /** @returns {Promise<UrielArtist>} */
  async function lookupArtistInfo(/** @type {string} */ cleanName, /** @type {string} */ cacheKey) {
    let bio = '';
    let avatar = '';
    let isVerified = false;
    let fans = 0;
    /** @type {UrielTrack[]} */
    let tracks = [];
    let resolvedName = cleanName;

    try {
      const dzUrl = `https://api.deezer.com/search/artist?q=${encodeURIComponent(cleanName)}`;
      /** @type {{ data?: { name?: string, nb_fan?: number, picture_xl?: string, picture_big?: string, picture_medium?: string, tracklist?: string }[] } | null} */
      const dzData = await httpsJson(dzUrl, 4000);

      if (dzData && dzData.data && dzData.data.length > 0) {
        // Deezer's first hit for "Queen" is "Queen(Ares)": the best-known artist of exactly that name first
        const sameName = dzData.data.filter((a) => a && ytmArtist.nameKey(a.name) === ytmArtist.nameKey(cleanName));
        const topArtist = sameName.sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0] || dzData.data[0];
        if (topArtist.name) resolvedName = topArtist.name;
        avatar = topArtist.picture_xl || topArtist.picture_big || topArtist.picture_medium || '';
        isVerified = (topArtist.nb_fan || 0) > 30000;
        fans = topArtist.nb_fan || 0;

        if (topArtist.tracklist) {
          const tlistData = await httpsJson(topArtist.tracklist, 4000);

          if (tlistData && Array.isArray(tlistData.data)) {
            for (const item of tlistData.data) {
              const dur = item.duration || 180;
              if (dur >= 50 && dur <= 450 && !isSpamOrUnofficial(item.title, dur)) {
                tracks.push({
                  id: `dz_${item.id}`,
                  title: (item.title || 'untitled'),
                            artist: (item.artist?.name || cleanName),
                            duration: dur,
                            thumbnail: item.album?.cover_medium || item.album?.cover_big || avatar,
                            url: `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanName + ' - ' + item.title + ' official audio')}`,
                            searchQuery: `${cleanName} - ${item.title} official audio`,
                            platform: 'youtube',
                            isCached: false,
                            ...(item.explicit_lyrics || libraryPages.isExplicitText(item.title) ? { isExplicit: true } : {})
                });
              }
            }
          }
        }
      }
    } catch (e) {}

    try {
      const wikiUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(cleanName)}`;
      const wikiData = await httpsJson(wikiUrl, 3500, 'devsize/2.0');

      // not a list of everything called that ("Queen most commonly refers to...")
      // and about this name at all, not a page the title lookup landed on that never mentions it
      const extLower = String(wikiData && wikiData.extract || '').toLowerCase();
      const nameLower = cleanName.toLowerCase();
      const aboutName = extLower.includes(nameLower) || nameLower.split(/\s+/).some((w) => w.length >= 3 && extLower.includes(w));
      if (wikiData && wikiData.extract && wikiData.type !== 'disambiguation' && aboutName) {
        bio = wikiData.extract;
        if (!avatar && wikiData.originalimage?.source) {
          avatar = wikiData.originalimage.source;
        }
      }
    } catch (e) {}

    if (tracks.length === 0) {
      try {
        const ytOfficialTracks = await directYoutubeSearch(`${cleanName} official audio`, true);
        tracks = (ytOfficialTracks || []).filter((t) => !isSpamOrUnofficial(t.title, t.duration)).slice(0, 25);
      } catch (e) {}
    }

    const result = {
      name: resolvedName,
      bio: (bio || '').trim(),
      avatar: avatar || (tracks[0] ? tracks[0].thumbnail : ''),
      banner: avatar || (tracks[0] ? tracks[0].thumbnail : ''),
      fans,
      isVerified: isVerified,
      tracks: tracks.slice(0, 35)
    };

    // an empty page usually means the lookups failed (offline): don't keep that until the app restarts
    if (result.tracks.length || result.bio) {
      artistCache.set(cacheKey, result);
      trimCache(artistCache, 100);
    }
    return result;
  }

  async function routeArtist(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const name = parsedUrl.query.name || '';
    if (!name) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Missing artist name' }));
    }
    const info = await fetchArtistInfo(name, parsedUrl.query.id || '', parsedUrl.query.video || '');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: true, artist: info }));
  }

  async function routeArtistMatches(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    return handleArtistMatches(req, res, parsedUrl);
  }

  return {
    fetchArtistInfo, resolveArtistId,
    routes: [
      { path: '/api/artist', handle: routeArtist },
      { path: '/api/artist-matches', handle: routeArtistMatches },
    ],
  };
};
