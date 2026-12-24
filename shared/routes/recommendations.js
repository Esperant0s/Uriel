// @ts-check
'use strict';
// Recommendations: the For you mixes and My Wave (/api/vibe) and song radio (/api/radio). Candidates come from
// YouTube Music's radio for a song, Last.fm's similar songs, Deezer's related artists and artist radio, and yt-dlp's
// YouTube mix when YouTube Music has none; they're ranked (artists spread out, songs heard or picked just now left
// out) and found on YouTube Music or SoundCloud to play. The plain-data parts are in recommend-core.js.
const recommendCore = require('../recommend-core');
const libraryPages = require('../library-pages');
const { getTrackNormalizedKey, normalizeArtistName } = require('../track-match');
const { isSpamOrUnofficial, normalizeTrack } = require('../track-checks');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */
/** @typedef {import('../server').YtDlpEntry} YtDlpEntry */
/** @typedef {import('../server').DeezerItem} DeezerItem */
/** @typedef {import('../server').RecCandidate} RecCandidate */
/** @typedef {import('../server').ListenProfile} ListenProfile */

/** @param {import('../server').RecommendationsDeps} deps */
module.exports = function createRecommendations(deps) {
  const { MAX_BODY_BYTES, cleanTrackId, errMessage, executeYtDlp, httpGetJson, lastfmGet, resolveBinary, safeJsonParse, searchSoundcloud, searchYtmTracks, trimCache, ytmAvailable, ytmRequest } = deps;

  // the last My Wave and For you picks for the same seeds, for 20 minutes
  const vibeCache = new Map();
  // songs recommended a moment ago, so the next mix doesn't repeat them
  const recentlyRecommendedTrackIds = new Set();
  const recentlyRecommendedKeys = new Set();

  function buildDiscoveryQueries(/** @type {ListenProfile} */ profile) {
    const artists = (profile.topArtists || []).map((a) => typeof a === 'string' ? a : a.name).filter(Boolean);
    const shuffled = [...artists].sort(() => Math.random() - 0.5);
    const queries = [];

    if (shuffled.length > 0) {
      queries.push(shuffled[0]);
      if (shuffled.length > 1) {
        queries.push(shuffled[1]);
      }
    }

    if (profile.dominantScript === 'Cyrillic' && shuffled.length > 0) {
      queries.push(`${shuffled[0]} похожие песни`);
    }

    if (queries.length === 0) {
      queries.push('synthwave chill', 'indie electronic');
    }

    return queries;
  }

  function scoreDiscoveryCandidate(/** @type {Partial<UrielTrack>} */ track, /** @type {ListenProfile} */ profile, /** @type {Set<string>} */ heardKeys, /** @type {Set<string>} */ heardIds) {
    const normalized = normalizeTrack(track);
    if (!normalized) return null;
    const key = getTrackNormalizedKey(normalized.artist, normalized.title);
    if (!normalized.url || !normalized.id) return null;

    if (heardIds.has(normalized.id) || (key && heardKeys.has(key))) return null;
    if (recentlyRecommendedTrackIds.has(normalized.id) || (key && recentlyRecommendedKeys.has(key))) return null;
    if (isSpamOrUnofficial(normalized.title, normalized.duration, normalized.artist)) return null;

    let score = 1.0;

    if (/-\s*topic$/i.test(normalized.artist || '')) {
      score += 1.5;
    }

    if (/^.+?\s+-\s+.+$/.test(normalized.title || '')) {
      score += 1.0;
    }

    const candArtist = normalizeArtistName(normalized.artist);
    const artistNames = (profile.topArtists || []).map((a) => typeof a === 'string' ? a : a.name);
    if (artistNames.some((a) => candArtist.includes(a) || a.includes(candArtist))) {
      score += 3.0;
    }

    const isCyrillic = /[\u0400-\u04FF]/.test(normalized.title);
    if (profile.dominantScript === 'Cyrillic' && isCyrillic) {
      score += 2.0;
    } else if (profile.dominantScript !== 'Cyrillic' && !isCyrillic) {
      score += 1.0;
    }

    if (normalized.duration > 0 && profile.typicalDuration && profile.typicalDuration > 0) {
      const delta = Math.abs(normalized.duration - profile.typicalDuration);
      score += Math.max(0, 2.0 - (delta / 60));
    }

    score += Math.random() * 1.5;

    return {
      ...normalized,
      score
    };
  }

  const dzArtistIdCache = new Map();

  async function dzArtistId(/** @type {string | null | undefined} */ name) {
    if (!name || typeof name !== 'string') return null;
    const clean = normalizeArtistName(name);
    if (!clean) return null;
    const cached = dzArtistIdCache.get(clean);
    if (cached && Date.now() < cached.expires) {
      return cached.id;
    }
    if (cached?.promise) {
      return cached.promise;
    }

    /** @type {Promise<string | null> | undefined} */

    let lookupPromise;

    lookupPromise = (async () => {
      try {
        const url = `https://api.deezer.com/search/artist?q=${encodeURIComponent(name.trim())}&limit=1`;
        const data = await httpGetJson(url, 6000);
        const id = data?.data?.[0]?.id ? String(data.data[0].id) : null;
        // a failed request also lands here as null: retry that after 10 minutes, not a day
        dzArtistIdCache.set(clean, { id, expires: Date.now() + (data ? 24 * 3600 * 1000 : 10 * 60 * 1000) });
        trimCache(dzArtistIdCache, 500);
        return id;
      } catch (_) {
        if (dzArtistIdCache.get(clean)?.promise === lookupPromise) {
          dzArtistIdCache.delete(clean);
        }
        return null;
      }
    })();
    dzArtistIdCache.set(clean, { promise: lookupPromise, expires: 0 });
    return lookupPromise;
  }

  /** @returns {Promise<RecCandidate[]>} */
  async function dzRelatedTracks(/** @type {string | undefined} */ artist) {
    try {
      const id = await dzArtistId(artist);
      if (!id) return [];
      const relUrl = `https://api.deezer.com/artist/${encodeURIComponent(id)}/related?limit=12`;
      const relData = await httpGetJson(relUrl, 6000);
      /** @type {DeezerItem[]} */
      const relatedList = (relData?.data || []).slice(0, 6);
      if (relatedList.length === 0) return [];

      const tracksNested = await Promise.all(relatedList.map(async (relArtist, relatedIndex) => {
        try {
          if (!relArtist?.id) return [];
          const topUrl = `https://api.deezer.com/artist/${encodeURIComponent(relArtist.id)}/top?limit=4`;
          const topData = await httpGetJson(topUrl, 6000);
          /** @type {DeezerItem[]} */
          const topTracks = topData?.data || [];
          const match = 1 - (relatedIndex / 12) * 0.6;
          return topTracks.map((item) => ({
            artist: item.artist?.name || relArtist.name || 'unknown artist',
            title: item.title || 'untitled',
            match,
            source: 'deezer'
          }));
        } catch (_) {
          return [];
        }
      }));
      return tracksNested.flat();
    } catch (_) {
      return [];
    }
  }

  /** @returns {Promise<RecCandidate[]>} */
  async function dzRadioTracks(/** @type {string | undefined} */ artist) {
    try {
      const id = await dzArtistId(artist);
      if (!id) return [];
      const radUrl = `https://api.deezer.com/artist/${encodeURIComponent(id)}/radio?limit=25`;
      const radData = await httpGetJson(radUrl, 6000);
      /** @type {DeezerItem[]} */
      const items = radData?.data || [];
      return items.map((item) => ({
        artist: item.artist?.name || 'unknown artist',
        title: item.title || 'untitled',
        match: 0.7,
        source: 'deezer'
      }));
    } catch (_) {
      return [];
    }
  }

  const ytMixCache = new Map();

  /** @returns {Promise<RecCandidate[]>} */
  async function ytMixTracks(/** @type {Partial<UrielTrack> | null | undefined} */ seed) {
    if (!seed || seed.platform !== 'youtube') return [];
    let id = cleanTrackId(seed.id || '');
    if (id.length > 11 && (id.startsWith('yt_') || id.startsWith('youtube_'))) {
      id = id.replace(/^(yt_|youtube_)/, '');
    }
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return [];

    const cached = ytMixCache.get(id);
    if (cached && Date.now() < cached.expires) {
      return cached.tracks;
    }
    if (cached?.promise) {
      return cached.promise;
    }

    /** @type {Promise<RecCandidate[]> | undefined} */

    let lookupPromise;

    lookupPromise = (async () => {
      try {
        const args = [
          '--flat-playlist',
          '--dump-single-json',
          '--no-warnings',
          '--playlist-end',
          '25',
          '--extractor-args',
          'youtube:player_client=android',
          `https://www.youtube.com/watch?v=${id}&list=RD${id}`
        ];
        const raw = await executeYtDlp(args, 25000, { reason: 'recommend-mix' });
        /** @type {YtDlpEntry} */
        const data = JSON.parse(raw);
        const entries = Array.isArray(data?.entries) ? data.entries : [];
        /** @type {RecCandidate[]} */
        const results = [];

        entries.forEach((entry, index) => {
          if (!entry || !entry.id || entry.id === id) return;
          const duration = Number(entry.duration) || 0;
          if (duration > 480) return;
          const artist = entry.uploader || entry.channel || 'unknown artist';
          const title = entry.title || 'untitled';
          if (isSpamOrUnofficial(title, duration, artist)) return;

          let thumbnail = '';
          if (Array.isArray(entry.thumbnails) && entry.thumbnails.length > 0) {
            thumbnail = entry.thumbnails[entry.thumbnails.length - 1].url || '';
          } else if (entry.thumbnail) {
            thumbnail = entry.thumbnail;
          }

          results.push({
            id: entry.id,
            title,
            artist,
            duration,
            thumbnail,
            url: `https://www.youtube.com/watch?v=${entry.id}`,
            platform: 'youtube',
            isCached: false,
            match: 1 - (index / 25) * 0.5,
            source: 'ytmix',
            playable: true
          });
        });

        ytMixCache.set(id, { expires: Date.now() + 30 * 60 * 1000, tracks: results });
        trimCache(ytMixCache, 200);
        return results;
      } catch (_) {
        if (ytMixCache.get(id)?.promise === lookupPromise) {
          ytMixCache.delete(id);
        }
        return [];
      }
    })();
    ytMixCache.set(id, { expires: 0, promise: lookupPromise });
    return lookupPromise;
  }

  // YouTube Music's radio for a song (#19): what it would play next, over plain HTTPS (no yt-dlp, so it works on
  // phones too). These are songs, not search results, and play as they are.
  const ytmRadioCache = new Map();
  function seedVideoId(/** @type {Partial<UrielTrack> | null | undefined} */ seed) {
    if (!seed || (seed.platform && seed.platform !== 'youtube' && seed.platform !== 'ytmusic')) return '';
    const id = cleanTrackId(String(seed.id || '')).replace(/^(yt_|youtube_)/, '');
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : '';
  }
  /** @returns {Promise<RecCandidate[]>} */
  async function ytmRadioTracks(/** @type {Partial<UrielTrack> | null | undefined} */ seed) {
    const id = seedVideoId(seed);
    if (!id) return [];
    const cached = ytmRadioCache.get(id);
    if (cached && Date.now() < cached.expires) return cached.tracks;
    if (cached && cached.promise) return cached.promise;
    const lookup = (async () => {
      /** @type {RecCandidate[]} */
      let tracks = [];
      try {
        const json = await ytmRequest('next', { videoId: id, playlistId: `RDAMVM${id}`, isAudioOnly: true }, 6000);
        const found = recommendCore.parseWatchPlaylist(json, id).slice(0, 30);
        tracks = found.filter((t) => !isSpamOrUnofficial(t.title, t.duration, t.artist)).map((t, index) => ({
          ...t, isCached: false, match: 1 - (index / 30) * 0.5, source: 'ytmradio', playable: true,
        }));
      } catch (_) {}
      // nothing (or a failure): try again in 5 minutes rather than half an hour
      ytmRadioCache.set(id, { expires: Date.now() + (tracks.length ? 30 : 5) * 60 * 1000, tracks });
      trimCache(ytmRadioCache, 200);
      return tracks;
    })();
    ytmRadioCache.set(id, { expires: 0, promise: lookup });
    return lookup;
  }

  // Last.fm's similar songs (track.getSimilar), with the key Uriel scrobbles with; when Last.fm knows none for the
  // song, the top songs of the artists most like this one (artist.getSimilar). Found on YouTube when picked.
  const lastfmSimilarCache = new Map();

  /** @returns {Promise<RecCandidate[]>} */
  async function lastfmSimilarTracks(/** @type {Partial<UrielTrack> | null | undefined} */ seed) {
    const artist = String((seed && seed.artist) || '').replace(/\s*-\s*Topic$/i, '').trim();
    const title = String((seed && seed.title) || '').trim();
    if (!artist || /unknown artist/i.test(artist)) return [];
    const key = getTrackNormalizedKey(artist, title) || normalizeArtistName(artist);
    const cached = lastfmSimilarCache.get(key);
    if (cached && Date.now() < cached.expires) return cached.tracks;
    if (cached && cached.promise) return cached.promise;
    const lookup = (async () => {
      /** @type {RecCandidate[]} */
      let tracks = [];
      let reached = false;
      try {
        if (title) {
          const data = await lastfmGet({ method: 'track.getsimilar', artist, track: title, limit: '30' });
          if (data && !data.error) reached = true;
          tracks = recommendCore.parseSimilarTracks(data).map((t) => ({ artist: t.artist, title: t.title, match: 0.5 + t.match * 0.7, source: 'lastfm' }));
        }
        if (tracks.length < 5) {
          const data = await lastfmGet({ method: 'artist.getsimilar', artist, limit: '8' });
          if (data && !data.error) reached = true;
          const similar = recommendCore.parseSimilarArtists(data).slice(0, 5);
          const tops = await Promise.all(similar.map(async (a, i) => {
            const top = await lastfmGet({ method: 'artist.gettoptracks', artist: a.name, limit: '3' }).catch(() => null);
            return recommendCore.parseTopTracks(top, a.name).map((t) => ({ artist: t.artist, title: t.title, match: 0.4 + a.match * 0.5 - i * 0.03, source: 'lastfm' }));
          }));
          tracks.push(...tops.flat());
        }
      } catch (_) {}
      lastfmSimilarCache.set(key, { expires: Date.now() + (reached ? 6 * 3600 : 5 * 60) * 1000, tracks });
      trimCache(lastfmSimilarCache, 300);
      return tracks;
    })();
    lastfmSimilarCache.set(key, { expires: 0, promise: lookup });
    return lookup;
  }

  async function gatherCandidates(/** @type {(Partial<UrielTrack> & { weight?: number })[]} */ seeds) {
    const seedList = (Array.isArray(seeds) ? seeds : []).slice(0, 4);
    const perSeed = await Promise.all(seedList.map(async (seed) => {
      const weight = Number(seed?.weight) || 1;
      const [radio, similar, dzRel, dzRad] = await Promise.all([
        ytmRadioTracks(seed).catch(() => []),
        lastfmSimilarTracks(seed).catch(() => []),
        dzRelatedTracks(seed?.artist).catch(() => []),
        dzRadioTracks(seed?.artist).catch(() => [])
      ]);
      // the yt-dlp mix only when YouTube Music's radio had nothing (it costs a yt-dlp run, and phones have none)
      const ytmix = radio && radio.length ? [] : await ytMixTracks(seed).catch(() => []);
      /** @type {RecCandidate[]} */
      const list = [];
      (radio || []).forEach((t) => {
        list.push({ ...t, match: (Number(t.match) || 0.7) * 1.4, seedWeight: weight });
      });
      (similar || []).forEach((t) => {
        list.push({ ...t, seedWeight: weight });
      });
      (ytmix || []).forEach((t) => {
        list.push({ ...t, match: (Number(t.match) || 0.7) * 1.3, seedWeight: weight });
      });
      (dzRel || []).forEach(t => {
        list.push({ ...t, seedWeight: weight });
      });
      (dzRad || []).forEach((t) => {
        list.push({ ...t, seedWeight: weight });
      });
      return list;
    }));
    return perSeed.flat();
  }

  /** @typedef {{ keys?: Set<string>, artists?: Set<string>, artistNames?: string[] }} RecAvoid */
  function rankCandidates(/** @type {RecCandidate[]} */ cands, /** @type {ListenProfile | null | undefined} */ profile, /** @type {Set<string> | null | undefined} */ heardKeys, /** @type {RecAvoid | null | undefined} */ avoid, limit = 10) {
    const avoidKeys = avoid?.keys instanceof Set ? avoid.keys : new Set();
    const avoidArtists = avoid?.artists instanceof Set ? avoid.artists : new Set();
    const heardKeySet = heardKeys instanceof Set ? heardKeys : new Set();

    const grouped = new Map();
    for (const c of (cands || [])) {
      const artist = c.artist || '';
      const title = c.title || '';
      const key = getTrackNormalizedKey(artist, title);
      if (!key) continue;
      if (heardKeySet.has(key)) continue;
      if (recentlyRecommendedKeys && recentlyRecommendedKeys.has(key)) continue;
      if (avoidKeys.has(key)) continue;

      const normArtist = normalizeArtistName(artist);
      if (avoidArtists.has(normArtist)) continue;
      // "Queen & David Bowie" when Queen is blocked (library-pages.js)
      if (avoid?.artistNames?.length && libraryPages.isArtistBlocked(avoid.artistNames, artist)) continue;

      const weight = Number(c.seedWeight) || 1;
      const match = Number(c.match) || 0.5;
      const scoreVal = match * weight;

      if (!grouped.has(key)) {
        grouped.set(key, {
          key,
          title,
          artist,
          normArtist,
          scoreSum: scoreVal,
          sources: new Set([c.source]),
          bestCand: c
        });
      } else {
        const g = grouped.get(key);
        g.scoreSum += scoreVal;
        g.sources.add(c.source);
        if (c.playable && !g.bestCand.playable) {
          g.bestCand = c;
        }
      }
    }

    const topArtistNames = new Set(
      (profile?.topArtists || [])
        .map((a) => typeof a === 'string' ? a : a?.name)
        .filter(Boolean)
        .map(normalizeArtistName)
    );
    const isCyrillicProfile = profile?.dominantScript === 'Cyrillic';

    const scoredList = [];
    for (const entry of grouped.values()) {
      let score = entry.scoreSum;
      const isTop = topArtistNames.has(entry.normArtist) || Array.from(topArtistNames).some(a => entry.normArtist.includes(a) || a.includes(entry.normArtist));
      score += isTop ? -0.4 : 0.6;
      if (isCyrillicProfile && /[\u0400-\u04FF]/.test(entry.title)) {
        score += 0.3;
      }
      score += Math.random() * 0.15;

      scoredList.push({
        ...entry.bestCand,
        key: entry.key,
        normArtist: entry.normArtist,
        isTop,
        rankScore: score
      });
    }

    scoredList.sort((a, b) => b.rankScore - a.rankScore);

    const targetCount = (limit || 10) * 2;
    const maxTopCount = Math.max(1, Math.floor(targetCount * 0.3));
    /** @type {Record<string, number>} */
    const artistCounts = {};
    let topCount = 0;
    const result = [];

    for (const item of scoredList) {
      const aCount = artistCounts[item.normArtist] || 0;
      if (aCount >= 2) continue;
      if (item.isTop && topCount >= maxTopCount) continue;

      artistCounts[item.normArtist] = aCount + 1;
      if (item.isTop) topCount++;
      result.push(item);
      if (result.length >= targetCount) break;
    }

    return result;
  }

  const resolvedCache = new Map();

  /** @returns {Promise<Partial<UrielTrack> | null>} */
  async function resolveCandidate(/** @type {RecCandidate | null | undefined} */ c) {
    if (!c) return null;
    if (c.playable) {
      const { match, source, seedWeight, playable, key, normArtist, isTop, rankScore, ...clean } = c;
      return clean;
    }

    const key = getTrackNormalizedKey(c.artist, c.title);
    if (!key) return null;

    const cached = resolvedCache.get(key);
    if (cached && Date.now() < cached.expires) {
      return cached.track;
    }
    if (cached?.promise) {
      return cached.promise;
    }

    /** @type {Promise<Partial<UrielTrack> | null> | undefined} */

    let lookupPromise;

    lookupPromise = (async () => {
      /** @type {Partial<UrielTrack> | null} */
      let resolved = null;
      // the song on YouTube Music (a song row, by the same artist and title) first; SoundCloud after
      try {
        const candArtistNorm = normalizeArtistName(c.artist);
        const candTitleNorm = (c.title || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
        if (ytmAvailable() && candArtistNorm && candTitleNorm) {
          const songs = await searchYtmTracks(`${c.artist} ${c.title}`.trim(), 5);
          const hit = (songs || []).find((/** @type {UrielTrack} */ r) => {
            const rArtistNorm = normalizeArtistName(r.artist || '');
            const rTitleNorm = (r.title || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
            return rArtistNorm && rTitleNorm && (rArtistNorm.includes(candArtistNorm) || candArtistNorm.includes(rArtistNorm))
              && (rTitleNorm.includes(candTitleNorm) || candTitleNorm.includes(rTitleNorm));
          });
          if (hit) resolved = { ...hit, isCached: false };
        }
      } catch (_) {}
      if (!resolved) try {
        const candArtistNorm = normalizeArtistName(c.artist);
        const candTitleNorm = (c.title || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
        const query = `${c.artist} ${c.title}`.trim();
        const scResults = await searchSoundcloud(query, 4);

        for (const r of (scResults || [])) {
          const rArtistNorm = normalizeArtistName(r.artist || r.uploader || '');
          const rTitleNorm = (r.title || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
          const artistMatch = rArtistNorm.includes(candArtistNorm) || candArtistNorm.includes(rArtistNorm);
          const titleMatch = rTitleNorm.includes(candTitleNorm) || candTitleNorm.includes(rTitleNorm);
          if (artistMatch && titleMatch) {
            resolved = normalizeTrack(r);
            break;
          }
        }
      } catch (_) {}

      if (resolvedCache.get(key)?.promise === lookupPromise) {
        if (!resolved && !resolveBinary('yt-dlp')) {
          // yt-dlp isn't installed yet (first run): nothing was really searched, so remember nothing
          resolvedCache.delete(key);
        } else {
          // no match can also be a network blip: keep that for 10 minutes, a real match for a day
          resolvedCache.set(key, { expires: Date.now() + (resolved ? 24 * 3600 * 1000 : 10 * 60 * 1000), track: resolved });
        }
      }
      return resolved;
    })();

    if (resolvedCache.size >= 500) {
      const oldest = resolvedCache.keys().next().value;
      resolvedCache.delete(oldest);
    }
    resolvedCache.set(key, { expires: 0, promise: lookupPromise });
    return lookupPromise;
  }

  /** @template {{ weight?: number }} S @param {S[]} seeds @returns {S[]} */
  function pickWeightedSeeds(seeds, count = 4) {
    const pool = [...seeds];
    const picked = [];
    while (picked.length < count && pool.length > 0) {
      const totalWeight = pool.reduce((acc, s) => acc + (Number(s.weight) || 1), 0);
      let r = Math.random() * totalWeight;
      let selectedIdx = 0;
      for (let i = 0; i < pool.length; i++) {
        r -= (Number(pool[i].weight) || 1);
        if (r <= 0) {
          selectedIdx = i;
          break;
        }
      }
      picked.push(pool[selectedIdx]);
      pool.splice(selectedIdx, 1);
    }
    return picked;
  }

  // extra.seeds: songs to start from instead of the history; extra.avoid: songs and artists to leave out
  /** @typedef {{ seeds?: (Partial<UrielTrack> & { weight?: number })[], avoid?: { keys?: string[], artists?: string[] }, refresh?: boolean }} VibeExtra */
  async function recommendVibeTracks(/** @type {Partial<UrielTrack>[] | null | undefined} */ historyTracks, /** @type {Partial<UrielTrack>[] | null | undefined} */ favoriteTracks, platform = 'youtube', limit = 10, /** @type {{ topArtists?: (string | { name: string })[], dominantScript?: string, avgDuration?: number } | null} */ clientProfile = null, /** @type {VibeExtra} */ extra = {}) {
    const normalizedHistory = (historyTracks || []).map(normalizeTrack).filter((t) => t !== null);
    const normalizedFavorites = (favoriteTracks || []).map(normalizeTrack).filter((t) => t !== null);
    const totalUserTracks = normalizedFavorites.length + normalizedHistory.length;
    const hasExtraSeeds = Array.isArray(extra?.seeds) && extra.seeds.length > 0;

    const heardIds = new Set();
    const heardKeys = new Set();
    [...normalizedHistory, ...normalizedFavorites].forEach(track => {
      if (track.id) heardIds.add(track.id);
      const key = getTrackNormalizedKey(track.artist, track.title);
      if (key) heardKeys.add(key);
    });

    /** @type {Record<string, number>} */
    const artistCounts = {};
    let cyrillicCount = 0;
    /** @type {number[]} */
    const durations = [];

    [...normalizedFavorites, ...normalizedHistory].forEach(t => {
      if (t.artist && t.artist.trim()) {
        const a = normalizeArtistName(t.artist);
        artistCounts[a] = (artistCounts[a] || 0) + 1;
      }
      if (t.title && /[\u0400-\u04FF]/.test(t.title)) cyrillicCount++;
      if (t.duration > 0) durations.push(t.duration);
    });

    const sortedArtists = Object.entries(artistCounts)
      .sort((a, b) => b[1] - a[1])
      .map(e => e[0]);

    /** @type {ListenProfile} */
    const profile = {
      topArtists: (clientProfile?.topArtists && clientProfile.topArtists.length > 0) ? clientProfile.topArtists : sortedArtists.slice(0, 5),
      dominantScript: clientProfile?.dominantScript || (cyrillicCount > (normalizedFavorites.length + normalizedHistory.length) * 0.35 ? 'Cyrillic' : 'Latin'),
      typicalDuration: clientProfile?.avgDuration || (durations.length > 0 ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 210),
      trackCount: totalUserTracks
    };

    if (totalUserTracks < 5 && !hasExtraSeeds) {
      return {
        profile,
        tracks: []
      };
    }

    /** @type {{ artist: string, title: string, id: string, platform: string, weight: number }[]} */
    let candidateSeeds = [];
    if (extra.seeds && hasExtraSeeds) {
      candidateSeeds = extra.seeds.map((s) => ({
        artist: s.artist || '',
        title: s.title || '',
        id: s.id || '',
        platform: s.platform || 'youtube',
        weight: Number(s.weight) || 1
      }));
    } else {
      const seedMap = new Map();
      normalizedFavorites.forEach((t) => {
        const k = getTrackNormalizedKey(t.artist, t.title);
        if (k && !seedMap.has(k)) {
          seedMap.set(k, { artist: t.artist, title: t.title, id: t.id, platform: t.platform || 'youtube', weight: 3 });
        }
      });
      normalizedHistory.forEach((t) => {
        const k = getTrackNormalizedKey(t.artist, t.title);
        if (k && !seedMap.has(k)) {
          seedMap.set(k, { artist: t.artist, title: t.title, id: t.id, platform: t.platform || 'youtube', weight: 1 });
        }
      });
      candidateSeeds = Array.from(seedMap.values()).slice(0, 8);
    }

    const chosenSeeds = pickWeightedSeeds(candidateSeeds, 4);

    const avoidKeys = new Set(Array.isArray(extra?.avoid?.keys) ? extra.avoid.keys : []);
    const avoidArtists = new Set(
      (Array.isArray(extra?.avoid?.artists) ? extra.avoid.artists : [])
        .map(normalizeArtistName)
        .filter(Boolean)
    );
    const avoidArtistNames = (Array.isArray(extra?.avoid?.artists) ? extra.avoid.artists : []).filter((a) => typeof a === 'string');
    const avoid = { keys: avoidKeys, artists: avoidArtists, artistNames: avoidArtistNames };

    const sortedSeedKeys = chosenSeeds.map(s => getTrackNormalizedKey(s.artist, s.title) || s.id).sort().join('|');
    if (!extra?.refresh && sortedSeedKeys && vibeCache.has(sortedSeedKeys)) {
      const cached = vibeCache.get(sortedSeedKeys);
      if (cached && Date.now() < cached.expires) {
        const filtered = (cached.tracks || []).filter((/** @type {Partial<UrielTrack>} */ t) => {
          const k = getTrackNormalizedKey(t.artist, t.title);
          return !recentlyRecommendedTrackIds.has(t.id) && (!k || !recentlyRecommendedKeys.has(k));
        });
        if (filtered.length >= limit) {
          return { profile, tracks: filtered.slice(0, limit) };
        }
      }
    }

    /** @type {Partial<UrielTrack>[]} */
    let finalTracks = [];
    try {
      const cands = await gatherCandidates(chosenSeeds);
      const ranked = rankCandidates(cands, profile, heardKeys, avoid, limit);
      let rIdx = 0;
      const resolveWorker = async () => {
        while (rIdx < ranked.length && finalTracks.length < limit) {
          const c = ranked[rIdx++];
          try {
            const track = await resolveCandidate(c);
            if (track && !finalTracks.some(t => t.id === track.id)) {
              const k = getTrackNormalizedKey(track.artist, track.title);
              if (!heardIds.has(track.id) && (!k || !heardKeys.has(k)) &&
                  !recentlyRecommendedTrackIds.has(track.id) && (!k || !recentlyRecommendedKeys.has(k))) {
                if (finalTracks.length < limit) {
                  finalTracks.push(track);
                }
              }
            }
          } catch (_) {}
        }
      };
      const concurrency = Math.min(4, ranked.length);
      if (concurrency > 0) {
        await Promise.all(Array.from({ length: concurrency }, () => resolveWorker()));
      }
    } catch (_) {}

    // a video's title without "Artist - " and "(Official Video)" (recommend-core.js), so it reads like a song
    finalTracks = finalTracks.map((t) => {
      if (!t || t.platform !== 'youtube') return t;
      const named = recommendCore.cleanVideoTitle(t.title, t.artist);
      return named.title === t.title && named.artist === t.artist ? t : { ...t, title: named.title, artist: named.artist };
    });
    // blocked artists and songs (and collaborations of a blocked artist), and anything heard or picked just now
    finalTracks = recommendCore.dropUnwanted(finalTracks, {
      blocks: { artists: avoidArtistNames, songs: [] },
      recentKeys: new Set([...heardKeys, ...avoidKeys]),
      recentIds: heardIds,
      keyOf: (t) => getTrackNormalizedKey(t.artist, t.title),
    });
    if (finalTracks.length > 0) {
      finalTracks.forEach(track => {
        recentlyRecommendedTrackIds.add(track.id);
        const nKey = getTrackNormalizedKey(track.artist, track.title);
        if (nKey) recentlyRecommendedKeys.add(nKey);
        if (recentlyRecommendedTrackIds.size > 100) {
          const first = recentlyRecommendedTrackIds.values().next().value;
          recentlyRecommendedTrackIds.delete(first);
        }
        if (recentlyRecommendedKeys.size > 100) {
          const firstK = recentlyRecommendedKeys.values().next().value;
          recentlyRecommendedKeys.delete(firstK);
        }
      });

      if (sortedSeedKeys) {
        vibeCache.delete(sortedSeedKeys);
        vibeCache.set(sortedSeedKeys, {
          expires: Date.now() + 20 * 60 * 1000,
          tracks: finalTracks
        });
        trimCache(vibeCache, 50);
      }

      return {
        profile,
        tracks: finalTracks
      };
    }

    const queries = [];
    if (profile.topArtists && profile.topArtists.length > 0) {
      queries.push(...buildDiscoveryQueries(profile));
    }
    if (queries.length === 0) {
      queries.push('Top Hits 2025', 'Trending Music', 'Pop Hits');
    }

    const resultsArr = await Promise.all(queries.slice(0, 3).map(q => searchYtmTracks(q, 16)));
    const candidateMap = new Map();
    const allFound = [];

    for (const results of resultsArr) {
      if (Array.isArray(results)) {
        for (const track of results) {
          allFound.push(track);
          const scored = scoreDiscoveryCandidate(track, profile, heardKeys, heardIds);
          if (scored) {
            if (!candidateMap.has(scored.id) || candidateMap.get(scored.id).score < scored.score) {
              candidateMap.set(scored.id, scored);
            }
          }
        }
      }
    }

    if (candidateMap.size < limit) {
      for (const track of allFound) {
        if (!candidateMap.has(track.id)) {
          candidateMap.set(track.id, { ...track, score: 50 });
        }
        if (candidateMap.size >= limit * 2) break;
      }
    }

    let ranked = Array.from(candidateMap.values()).sort((a, b) => b.score - a.score);

    const unshown = ranked.filter(t => !recentlyRecommendedTrackIds.has(t.id));
    if (unshown.length >= limit) {
      ranked = unshown;
    }

    /** @type {Record<string, number>} */
    const artistTrackCount = {};
    const fallbackTracks = [];
    for (const track of ranked) {
      const a = normalizeArtistName(track.artist);
      if ((artistTrackCount[a] || 0) < 3) {
        artistTrackCount[a] = (artistTrackCount[a] || 0) + 1;
        fallbackTracks.push(track);
        recentlyRecommendedTrackIds.add(track.id);
        const nKey = getTrackNormalizedKey(track.artist, track.title);
        if (nKey) recentlyRecommendedKeys.add(nKey);
        if (recentlyRecommendedTrackIds.size > 100) {
          const first = recentlyRecommendedTrackIds.values().next().value;
          recentlyRecommendedTrackIds.delete(first);
        }
        if (recentlyRecommendedKeys.size > 100) {
          const firstK = recentlyRecommendedKeys.values().next().value;
          recentlyRecommendedKeys.delete(firstK);
        }
        if (fallbackTracks.length >= limit) break;
      }
    }

    if (fallbackTracks.length < limit) {
      for (const track of allFound) {
        if (!fallbackTracks.some(t => t.id === track.id)) {
          fallbackTracks.push(track);
          if (fallbackTracks.length >= limit) break;
        }
      }
    }

    return {
      profile,
      tracks: recommendCore.dropUnwanted(fallbackTracks, {
        blocks: { artists: avoidArtistNames, songs: [] },
        recentKeys: avoidKeys,
        keyOf: (t) => getTrackNormalizedKey(t.artist, t.title),
      })
    };
  }

  /** @typedef {{ history?: Partial<UrielTrack>[], favorites?: Partial<UrielTrack>[], limit?: string | number, clientProfile?: Parameters<typeof recommendVibeTracks>[4], seeds?: VibeExtra['seeds'], avoid?: VibeExtra['avoid'], refresh?: boolean }} VibeRequest */
  async function handleVibeRecommendations(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {VibeRequest | null} */ payload) {
    const historyTracks = Array.isArray(payload?.history) ? payload.history : [];
    const favoriteTracks = Array.isArray(payload?.favorites) ? payload.favorites : [];
    const platform = 'youtube';
    const limit = Math.max(4, Math.min(parseInt(String(payload?.limit || '10'), 10) || 10, 16));
    const clientProfile = payload?.clientProfile || null;
    const extra = {
      seeds: payload?.seeds,
      avoid: payload?.avoid,
      refresh: payload?.refresh
    };

    try {
      const result = await recommendVibeTracks(historyTracks, favoriteTracks, platform, limit, clientProfile, extra);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, ...result }));
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: errMessage(error) }));
    }
  }

  // Song radio (#28): "Start radio" on one song, or on a few picked together. Each seed's own candidates (YouTube
  // Music's radio, Last.fm's similar songs, Deezer), mixed evenly across the seeds (recommend-core.js mixRadio),
  // leaving out the seeds, what this radio already queued, and blocked artists and songs. Unlike My Wave it does not
  // care what was heard before: a radio is about the songs it was started from.
  /** @param {Partial<UrielTrack>[] | undefined} seeds @param {{ limit?: number, exclude?: { keys?: string[], ids?: string[] }, blocks?: { artists?: string[], songs?: object[] } }} [o] */
  async function songRadioTracks(seeds, { limit = 25, exclude = {}, blocks = {} } = {}) {
    const seedList = (Array.isArray(seeds) ? seeds : []).filter((s) => s && (s.title || s.id)).slice(0, 5).map((s) => ({
      artist: String(s.artist || ''), title: String(s.title || ''), id: String(s.id || ''), platform: s.platform || 'youtube', weight: 1,
    }));
    if (!seedList.length) return [];
    const keyOf = (/** @type {Partial<UrielTrack>} */ t) => getTrackNormalizedKey(t.artist, t.title);
    const exKeys = new Set((Array.isArray(exclude.keys) ? exclude.keys : []).filter((k) => typeof k === 'string'));
    const exIds = new Set((Array.isArray(exclude.ids) ? exclude.ids : []).map((x) => String(x || '').replace(/^(yt_|youtube_)/, '')).filter(Boolean));
    for (const s of seedList) {
      const k = keyOf(s);
      if (k) exKeys.add(k);
      const v = seedVideoId(s);
      if (v) exIds.add(v);
    }
    const blockArtists = (Array.isArray(blocks.artists) ? blocks.artists : []).filter((a) => typeof a === 'string');
    const blockSongs = (Array.isArray(blocks.songs) ? blocks.songs : []).filter((x) => x && typeof x === 'object');
    const blockSet = { artists: blockArtists, songs: blockSongs };
    const perSeed = await Promise.all(seedList.map((seed) => gatherCandidates([seed]).catch(() => [])));
    const filtered = perSeed.map((l) => recommendCore.dropUnwanted(l, { blocks: blockSet, keyOf }));
    const mixed = recommendCore.mixRadio(filtered, { limit: limit * 2, exclude: { keys: exKeys, ids: exIds }, keyOf, perArtist: seedList.length > 1 ? 3 : 2 });
    // found on YouTube a few at a time; the order of the mix is kept
    const resolved = new Array(mixed.length).fill(null);
    let next = 0;
    let found = 0;
    const worker = async () => {
      while (next < mixed.length && found < limit) {
        const i = next++;
        try {
          const t = await resolveCandidate(mixed[i]);
          if (t) { resolved[i] = t; found++; }
        } catch (_) {}
      }
    };
    await Promise.all(Array.from({ length: Math.min(5, mixed.length) }, worker));
    const tracks = resolved.filter(Boolean).map((t) => {
      if (t.platform !== 'youtube') return t;
      const named = recommendCore.cleanVideoTitle(t.title, t.artist);
      return named.title === t.title && named.artist === t.artist ? t : { ...t, title: named.title, artist: named.artist };
    });
    return recommendCore.dropUnwanted(tracks, { blocks: blockSet, recentKeys: exKeys, recentIds: exIds, keyOf }).slice(0, limit);
  }

  /** @typedef {{ limit?: string | number, seeds?: Partial<UrielTrack>[], exclude?: { keys?: string[], ids?: string[] }, blocks?: { artists?: string[], songs?: object[] } }} RadioRequest */
  async function handleSongRadio(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RadioRequest | null} */ payload) {
    const limit = Math.max(5, Math.min(parseInt(String(payload?.limit || '25'), 10) || 25, 40));
    try {
      const tracks = await songRadioTracks(payload?.seeds, { limit, exclude: payload?.exclude || {}, blocks: payload?.blocks || {} });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, tracks }));
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: errMessage(error) }));
    }
  }

  async function routeVibe(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    let body = '';
    req.on('data', (/** @type {Buffer} */ chunk) => { if (res.writableEnded) return; body += chunk; if (body.length > MAX_BODY_BYTES) { body = ''; req.removeAllListeners('data'); req.removeAllListeners('end'); res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'payload too large' })); req.resume(); } });
    req.on('end', () => {
      const payload = safeJsonParse(body, {});
      handleVibeRecommendations(req, res, payload);
    });
    return;
  }

  async function routeRadio(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    let body = '';
    req.on('data', (/** @type {Buffer} */ chunk) => { if (res.writableEnded) return; body += chunk; if (body.length > MAX_BODY_BYTES) { body = ''; req.removeAllListeners('data'); req.removeAllListeners('end'); res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ success: false, error: 'payload too large' })); req.resume(); } });
    req.on('end', () => handleSongRadio(req, res, safeJsonParse(body, {})));
    return;
  }

  return {
    resolveCandidate, lastfmSimilarTracks, recommendVibeTracks, songRadioTracks,
    routes: [
      { path: '/api/vibe', method: 'POST', handle: routeVibe },
      { path: '/api/radio', method: 'POST', handle: routeRadio },
    ],
  };
};
