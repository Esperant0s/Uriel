// @ts-check
'use strict';
// Playlist imports from a shared link: Spotify, Apple Music, SoundCloud, YouTube (yt-dlp) and Yandex Music. Each
// gives back { name, cover, tracks } for the page to match songs against.
const http = require('http');
const https = require('https');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */
/** @typedef {import('../server').PageJson} PageJson */
/** @typedef {import('./spotify').SpotifyArtistRef} SpotifyArtistRef */

/** @param {import('../server').ImportsDeps} deps */
module.exports = function createImports(deps) {
  const { errMessage, executeYtDlp, fetchItunesJson, fetchWithTimeout, forgetSoundcloudClientId, lastfmText, logger, safeJsonParse, soundcloudClientId, trySpotifyWebApi } = deps;

  const SPOTIFY_PATHFINDER_URL = 'https://api-partner.spotify.com/pathfinder/v1/query';
  const SPOTIFY_FETCH_PLAYLIST_HASH = '8964e8eafb21aa992a7d951d256d83285c04be2105d209262901de70cb97584a';

  /** @returns {Promise<PageJson>} */
  function pathfinderRequest(/** @type {string} */ accessToken, /** @type {object} */ variables) {
    return new Promise((resolve, reject) => {
      const payload = JSON.stringify({
        variables,
        operationName: 'fetchPlaylist',
        extensions: { persistedQuery: { version: 1, sha256Hash: SPOTIFY_FETCH_PLAYLIST_HASH } }
      });
      const req = https.request(SPOTIFY_PATHFINDER_URL, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'Accept': 'text/html,application/json',
          'Accept-Language': 'en-US,en;q=0.9',
          'Referer': 'https://open.spotify.com/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        },
        timeout: 15000
      }, (r) => {
        try { logger.log(r.statusCode === 200 ? 'warn' : 'error', `api-partner.spotify.com status ${r.statusCode}`); } catch (_) {}
        let b = '';
        r.on('error', reject);
        r.on('data', c => b += c);
        r.on('end', () => {
          if (r.statusCode !== 200) return reject(new Error(`Pathfinder status ${r.statusCode}`));
          try { resolve(JSON.parse(b)); } catch (e) { reject(new Error('Invalid pathfinder response')); }
        });
      });
      req.on('error', (err) => {
        try { logger.log('error', `api-partner.spotify.com error: ${err.message}`); } catch (_) {}
        reject(err);
      });
      req.on('timeout', () => {
        req.destroy();
        try { logger.log('error', 'api-partner.spotify.com timeout'); } catch (_) {}
        reject(new Error('Pathfinder request timed out'));
      });
      req.write(payload);
      req.end();
    });
  }

  async function fetchFullSpotifyPlaylist(/** @type {string} */ playlistId, /** @type {string} */ accessToken) {
    const uri = `spotify:playlist:${playlistId}`;
    const first = await pathfinderRequest(accessToken, { uri, offset: 0, limit: 100, enableWatchFeedEntrypoint: true });
    const content = first?.data?.playlistV2?.content;
    if (!content || !Array.isArray(content.items)) return null;
    const total = content.totalCount || content.items.length;
    const items = content.items.slice();
    let offset = items.length;
    let guard = 0;
    while (offset < total && guard++ < 100) {
      const page = await pathfinderRequest(accessToken, { uri, offset, limit: 100, enableWatchFeedEntrypoint: true });
      const pageItems = page?.data?.playlistV2?.content?.items;
      if (!Array.isArray(pageItems) || pageItems.length === 0) throw new Error('Incomplete Pathfinder playlist');
      items.push(...pageItems);
      offset += pageItems.length;
    }
    if (offset < total) throw new Error('Incomplete Pathfinder playlist');
    const tracks = items.map((/** @type {PageJson} */ it) => {
      const t = it?.itemV2?.data || it?.item?.data || {};
      // the song's own artists: on a soundtrack or compilation the album's artist is "Various Artists"
      const own = (t.artists?.items || []).map((/** @type {SpotifyArtistRef} */ a) => a.profile?.name).filter(Boolean);
      const artists = own.length ? own : (t.albumOfTrack?.artists?.items || []).map((/** @type {SpotifyArtistRef} */ a) => a.profile?.name).filter(Boolean);
      const durationMs = t.trackDuration?.totalMilliseconds || t.duration?.totalMilliseconds || t.duration_ms;
      const duration = typeof durationMs === 'number' ? Math.round(durationMs / 1000) : 0;
      return { title: (t.name || '').trim(), artist: artists.join(', '), duration };
    }).filter((/** @type {{ title: string }} */ t) => t.title);
    return { tracks, total };
  }

  function fetchSpotifyEmbed(/** @type {string} */ playlistId, /** @type {string} */ ua) {
    return new Promise((resolve, reject) => {
      const embedUrl = `https://open.spotify.com/embed/playlist/${playlistId}`;
      const req = https.get(embedUrl, {
        headers: {
          'User-Agent': ua,
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept': 'text/html,application/json',
          'Referer': 'https://open.spotify.com/'
        },
        timeout: 10000
      }, (res) => {
        try { logger.log(res.statusCode === 200 ? 'warn' : 'error', `open.spotify.com status ${res.statusCode}`); } catch (_) {}
        let body = '';
        res.on('error', reject);
        res.on('data', chunk => body += chunk);
        res.on('end', () => resolve({ status: res.statusCode, body }));
      });
      req.on('error', (err) => {
        try { logger.log('error', `open.spotify.com error: ${err.message}`); } catch (_) {}
        reject(err);
      });
      req.on('timeout', () => {
        req.destroy();
        try { logger.log('error', 'open.spotify.com timeout'); } catch (_) {}
        reject(new Error('timeout'));
      });
    });
  }

  async function handleSpotifyImport(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string} */ inputUrl) {
    const m = (inputUrl || '').match(/^(?:(?:https:\/\/)?open\.spotify\.com\/(?:embed\/)?playlist\/|spotify:playlist:)([a-zA-Z0-9]{22})(?:[/?#]|$)/);
    if (!m) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, code: 'spotify_error', error: 'Invalid Spotify playlist URL' }));
    }
    const playlistId = m[1];
    const apiResult = await trySpotifyWebApi(playlistId);
    if (apiResult && apiResult.tracks.length) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(apiResult));
    }
    const primaryUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    const retryUa = 'Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0';

    let embedRes;
    try {
      embedRes = await fetchSpotifyEmbed(playlistId, primaryUa);
      if (embedRes.status === 403 || embedRes.status === 429) {
        await new Promise(r => setTimeout(r, 800));
        embedRes = await fetchSpotifyEmbed(playlistId, retryUa);
      }
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, code: 'spotify_error', error: 'Network error connecting to Spotify' }));
    }

    if (embedRes.status === 404) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, code: 'spotify_not_found', error: 'Playlist not found' }));
    }
    if (embedRes.status === 403) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, code: 'spotify_forbidden', error: 'Spotify refused request (403)' }));
    }
    if (embedRes.status === 429) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, code: 'spotify_rate_limited', error: 'Spotify rate limited (429)' }));
    }
    if (embedRes.status !== 200) {
      res.writeHead(embedRes.status || 500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, code: 'spotify_error', error: `Spotify returned status ${embedRes.status}` }));
    }

    try {
      const body = embedRes.body;
      const nextDataMatch = body.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      if (!nextDataMatch) {
        const isPriv = /private/i.test(body);
        res.writeHead(403, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, code: isPriv ? 'spotify_forbidden' : 'spotify_error', error: isPriv ? 'Private playlist' : 'Could not parse playlist' }));
      }

      const data = JSON.parse(nextDataMatch[1]);
      const pageProps = data?.props?.pageProps;
      if (pageProps?.status === 404) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, code: 'spotify_not_found', error: 'Playlist not found' }));
      }

      const entity = pageProps?.state?.data?.entity;
      const name = entity?.name || pageProps?.title || 'Spotify Playlist';
      const ogMatch = body.match(/<meta\s+(?:property|name)=["'](?:og:image|twitter:image)["']\s+content=["']([^"']+)["']/i);
      let cover = (entity?.images && Array.isArray(entity.images) && entity.images[0]?.url) ||
                  (entity?.coverArt?.sources && Array.isArray(entity.coverArt.sources) && entity.coverArt.sources[0]?.url) ||
                  entity?.image ||
                  pageProps?.metadata?.image ||
                  (ogMatch ? ogMatch[1] : '') ||
                  '';

      let tracks = [];
      let limited = false;
      const accessToken = pageProps?.state?.settings?.session?.accessToken;
      let total = 0;
      if (accessToken) {
        try {
          const full = await fetchFullSpotifyPlaylist(playlistId, accessToken);
          if (full && full.tracks && full.tracks.length) {
            tracks = full.tracks;
            total = full.tracks.length;
          } else {
            limited = true;
            try { logger.log('warn', 'Spotify pathfinder non-200 or empty, falling back to embed trackList'); } catch (_) {}
          }
        } catch (e) {
          limited = true;
          try { logger.log('warn', `Spotify pathfinder error: ${errMessage(e)}, falling back to embed trackList`); } catch (_) {}
        }
      } else {
        limited = true;
      }

      if (!tracks.length) {
        if (Array.isArray(entity?.trackList) && entity.trackList.length > 0) {
          tracks = entity.trackList.slice(0, 100).map((/** @type {PageJson} */ t) => {
            const duration = typeof t.duration === 'number' ? Math.round(t.duration / 1000) : (typeof t.duration_ms === 'number' ? Math.round(t.duration_ms / 1000) : 0);
            return {
              title: (t.title || t.name || '').trim(),
              artist: (t.subtitle || t.artist || '').trim(),
              duration
            };
          }).filter((/** @type {{ title: string }} */ t) => t.title);
        }
        if (!tracks.length) {
          const seen = new Set();
          function walk(/** @type {PageJson} */ node) {
            if (!node || typeof node !== 'object') return;
            if (Array.isArray(node)) { for (const item of node) walk(item); return; }
            const uri = typeof node.uri === 'string' ? node.uri : '';
            const title = node.title || node.name;
            const subtitle = node.subtitle || node.artist || (Array.isArray(node.artists) ? node.artists.map((/** @type {string | SpotifyArtistRef} */ a) => typeof a === 'string' ? a : (a.name || a.profile?.name)).filter(Boolean).join(', ') : (node.albumOfTrack?.artists?.items || []).map((/** @type {SpotifyArtistRef} */ a) => a.profile?.name).filter(Boolean).join(', '));
            const duration = node.duration?.totalMilliseconds || node.trackDuration?.totalMilliseconds || node.duration_ms || (typeof node.duration === 'number' ? node.duration : 0);
            if (title && typeof title === 'string' && (subtitle || uri.startsWith('spotify:track:')) && (uri.startsWith('spotify:track:') || node.entityType === 'track' || duration)) {
              const key = `${title}__${subtitle || ''}`;
              if (!seen.has(key)) {
                seen.add(key);
                const durSec = typeof duration === 'number' ? (duration > 1000 ? Math.round(duration / 1000) : Math.round(duration)) : 0;
                tracks.push({ title: title.trim(), artist: typeof subtitle === 'string' ? subtitle.trim() : '', duration: durSec });
              }
              return;
            }
            for (const k of Object.keys(node)) walk(node[k]);
          }
          walk(data);
          tracks = tracks.slice(0, 100);
        }
      }

      if (!total) {
        total = entity?.totalCount || (Array.isArray(entity?.trackList) ? entity.trackList.length : 0) || tracks.length;
      }

      if (!tracks.length) {
        const isPriv = /private/i.test(body) || /private/i.test(JSON.stringify(pageProps || {}));
        res.writeHead(403, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, code: isPriv ? 'spotify_forbidden' : 'spotify_error', error: isPriv ? 'Private playlist' : 'Could not read tracks' }));
      }

      if (limited && (!Array.isArray(entity?.trackList) || !Number.isInteger(entity.totalCount) || entity.totalCount > entity.trackList.length || entity.trackList.length > 100)) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, code: 'spotify_incomplete', error: 'Spotify exposed only part of this playlist. Connect your account or use Export files.' }));
      }
      const hasMore = false;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, name, cover, tracks, hasMore, total, limited }));
    } catch (err) {
      try { logger.log('error', `Spotify import failed: ${errMessage(err)}`); } catch (_) {}
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, code: 'spotify_error', error: 'Internal server error' }));
    }
  }

  function fetchHtmlWithRedirects(/** @type {string} */ targetUrl, maxRedirects = 5, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      let redirects = 0;
      function fetchUrl(/** @type {string} */ currentUrl) {
        let parsed;
        try { parsed = new URL(currentUrl); } catch (e) { return reject(e); }
        const client = parsed.protocol === 'http:' ? http : https;
        const req = client.get(currentUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept-Language': 'en-US,en;q=0.9'
          },
          timeout: timeoutMs
        }, (res) => {
          if (Number(res.statusCode) >= 300 && Number(res.statusCode) < 400 && res.headers.location) {
            res.resume(); // drain the redirect body so its socket is released
            if (++redirects > maxRedirects) {
              return reject(new Error('Too many redirects'));
            }
            let nextUrl;
            try { nextUrl = new URL(res.headers.location, currentUrl).toString(); } catch (e) { return reject(e); }
            return fetchUrl(nextUrl);
          }
          let body = '';
          res.on('error', reject);
          res.on('data', c => body += c);
          res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
        });
        req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
        req.on('error', reject);
      }
      fetchUrl(targetUrl);
    });
  }

  async function handleAppleImport(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string} */ inputUrl) {
    // only real Apple Music pages: the playlist branch fetches this URL, and a pattern that matched anywhere
    // in the string let a link like http://127.0.0.1/...music.apple.com/pl.x make Uriel fetch local addresses
    let host = '';
    inputUrl = String(inputUrl || '').trim();
    if (inputUrl && !/^[a-z][a-z0-9+.-]*:\/\//i.test(inputUrl)) inputUrl = `https://${inputUrl}`; // pasted without https://
    try {
      const parsed = new URL(inputUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') host = parsed.hostname.toLowerCase();
    } catch (e) {}
    if (host !== 'music.apple.com' && host !== 'itunes.apple.com') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Not an Apple Music link' }));
    }
    const albumMatch = (inputUrl || '').match(/music\.apple\.com\/(?:[a-z]{2}\/)?album\/(?:[^/]+\/)?(\d+)/i);
    if (albumMatch) {
      try {
        const data = await fetchItunesJson(`https://itunes.apple.com/lookup?id=${albumMatch[1]}&entity=song`);
        /** @type {{ wrapperType?: string, trackName?: string, artistName?: string, collectionName?: string, artworkUrl100?: string, trackTimeMillis?: number }[]} */
        const results = (data && Array.isArray(data.results)) ? data.results : [];
        const albumItem = results.find((r) => r && r.wrapperType === 'collection');
        if (albumItem) {
          const tracks = results
            .filter((r) => r && r.wrapperType === 'track')
            .map((item) => ({
              title: item.trackName || '',
              artist: item.artistName || albumItem.artistName || '',
              duration: item.trackTimeMillis ? Math.round(item.trackTimeMillis / 1000) : 0
            }));
          if (tracks.length > 0) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({
              success: true,
              name: albumItem.collectionName || 'Album',
              cover: (albumItem.artworkUrl100 || '').replace('100x100', '600x600'),
              tracks
            }));
          }
        }
      } catch (_) {}
    }

    const m = (inputUrl || '').match(/music\.apple\.com\/.*?(pl\.(?:u-)?[a-zA-Z0-9_-]+)/i);
    if (!m) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Invalid Apple Music playlist URL' }));
    }

    try {
      const fetched = await fetchHtmlWithRedirects(inputUrl, 5, 15000);
      const { statusCode, body } = fetched;

      if (statusCode === 404) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: 'not_found', status: 404 }));
      }
      if (statusCode === 429) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: 'rate_limit', status: 429 }));
      }
      if (statusCode === 401 || statusCode === 403) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: 'private', status: 403 }));
      }

      let parsedData = null;
      const serverDataMatch = body.match(/<script\s+type=["']application\/json["']\s+id=["']serialized-server-data["'][^>]*>([\s\S]*?)<\/script>/i);
      if (serverDataMatch) {
        try { parsedData = JSON.parse(serverDataMatch[1]); } catch (e) {}
      }
      if (!parsedData) {
        const ldMatch = body.match(/<script\s+id=["']schema:music-playlist["']\s+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i);
        if (ldMatch) {
          try { parsedData = JSON.parse(ldMatch[1]); } catch (e) {}
        }
      }

      if (!parsedData) {
        const isPriv = /private|sign\s*in|login/i.test(body);
        res.writeHead(403, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: isPriv ? 'private' : 'restricted', status: 403 }));
      }

      /** @type {{ title: string, artist: string, duration?: number }[]} */
      const tracks = [];
      const seen = new Set();
      let plTitle = '';
      let plCover = '';
      let totalCount = 0;

      function walk(/** @type {PageJson} */ node) {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          for (const item of node) walk(item);
          return;
        }

        if (!plTitle) {
          if (node.contentDescriptor?.kind === 'playlist' || node.type === 'playlists' || node.type === 'playlist') {
            plTitle = node.title || node.name || node.attributes?.name || '';
            if (node.artwork?.dictionary?.url) plCover = node.artwork.dictionary.url;
            else if (node.artwork?.url) plCover = node.artwork.url;
          } else if (node['@type'] === 'MusicPlaylist') {
            plTitle = node.name || '';
          }
        }

        if (!totalCount && typeof node.trackCount === 'number') {
          totalCount = node.trackCount;
        }

        const title = (typeof node.title === 'string' ? node.title : (typeof node.name === 'string' && (node['@type'] === 'MusicRecording' || node.type === 'songs') ? node.name : '')).trim();
        const artist = (typeof node.artistName === 'string' ? node.artistName : (typeof node.artist === 'string' ? node.artist : (typeof node.byArtist?.name === 'string' ? node.byArtist.name : ''))).trim();
        const durRaw = node.durationInMillis || node.duration || node.duration_ms;
        let duration;
        if (typeof durRaw === 'number') {
          duration = durRaw > 1000 ? Math.round(durRaw / 1000) : Math.round(durRaw);
        } else if (typeof durRaw === 'string' && durRaw.startsWith('PT')) {
          const mDur = durRaw.match(/PT(?:(\d+)M)?(?:(\d+)S)?/);
          if (mDur) duration = (parseInt(mDur[1] || '0', 10) * 60) + parseInt(mDur[2] || '0', 10);
        }

        if (title && artist && (node.contentDescriptor?.kind === 'song' || node.contentDescriptor?.kind === 'music-video' || node.type === 'songs' || node.type === 'song' || node.type === 'library-songs' || node['@type'] === 'MusicRecording' || duration || node.audioTraits)) {
          const key = `${title.toLowerCase()}___${artist.toLowerCase()}`;
          if (!seen.has(key)) {
            seen.add(key);
            tracks.push({ title, artist, duration });
          }
          return;
        }

        for (const k of Object.keys(node)) {
          walk(node[k]);
        }
      }

      walk(parsedData);

      if (!plTitle) {
        const ogMatch = body.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']*)["']/i);
        if (ogMatch) {
          plTitle = ogMatch[1].replace(/\s*on Apple Music\s*$/i, '').trim();
        } else {
          const titleMatch = body.match(/<title>([^<]*)<\/title>/i);
          if (titleMatch) {
            plTitle = titleMatch[1].replace(/\s*-\s*Playlist\s*-\s*Apple Music\s*$/i, '').replace(/^[^\w\s]+/, '').trim();
          }
        }
      }

      if (plCover && typeof plCover === 'string' && plCover.includes('{w}x{h}bb.{f}')) {
        plCover = plCover.replace('{w}x{h}bb.{f}', '600x600bb.jpg');
      }

      if (!tracks.length) {
        const isPriv = /private|sign\s*in|login/i.test(body) || !tracks.length;
        res.writeHead(403, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: isPriv ? 'private' : 'restricted', status: 403 }));
      }

      const total = totalCount || tracks.length;
      const hasMore = total > tracks.length;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: true, name: plTitle || 'Apple Music Playlist', cover: plCover, tracks, hasMore, total }));
    } catch (err) {
      try { logger.error('Apple import failed: ' + inputUrl, err); } catch (_) {}
      const why = err instanceof Error ? err.message : '';
      const isNet = why === 'timeout' || /fetch|network|dns|econnrefused|etimedout/i.test(why);
      res.writeHead(isNet ? 504 : 500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: isNet ? 'network' : 'unknown', status: isNet ? 504 : 500 }));
    }
  }

  // A SoundCloud link as the api resolves it: share links (on.soundcloud.com/…) are followed, the mobile site's
  // m.soundcloud.com becomes soundcloud.com, and share tracking (?si=…&utm_…) is dropped. Secret links keep
  // their token, which is part of the path.
  async function soundcloudCanonicalUrl(/** @type {string} */ link) {
    let u = new URL(String(link).trim());
    if (u.hostname === 'on.soundcloud.com') {
      const r = await fetchWithTimeout(u.href, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 10000);
      if (!r.url || /^https?:\/\/on\.soundcloud\.com/.test(r.url)) throw new Error('SoundCloud short link could not be opened');
      u = new URL(r.url);
    }
    if (/(^|\.)soundcloud\.com$/.test(u.hostname)) u.hostname = 'soundcloud.com';
    return `https://soundcloud.com${u.pathname.replace(/\/+$/, '')}`;
  }

  // a SoundCloud api-v2 track, user or set, the fields read here
  /** @typedef {{ id?: number | string, kind?: string, title?: string, tracks?: ScItem[], user?: { username?: string, name?: string, avatar_url?: string }, full_duration?: number, duration?: number, artwork_url?: string, permalink_url?: string }} ScItem */
  /** @returns {Promise<any>} JSON from SoundCloud: an ScItem, or a list of them for /tracks */
  async function soundcloudApi(/** @type {string} */ pathAndQuery) {
    for (const fresh of [false, true]) {
      if (fresh) forgetSoundcloudClientId();
      const cid = await soundcloudClientId();
      const r = await fetchWithTimeout(`https://api-v2.soundcloud.com${pathAndQuery}${pathAndQuery.includes('?') ? '&' : '?'}client_id=${cid}`, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 15000);
      if (r.status === 401 || r.status === 403) continue; // client_id rotated
      if (!r.ok) throw new Error(`SoundCloud ${r.status}`);
      return r.json();
    }
    throw new Error('SoundCloud refused the request');
  }

  // A SoundCloud set or track link → { name, cover, tracks } in the order of the set
  async function soundcloudImport(/** @type {string} */ link) {
    /** @type {ScItem} */
    const obj = await soundcloudApi(`/resolve?url=${encodeURIComponent(await soundcloudCanonicalUrl(link))}`);
    /** @type {ScItem[]} */
    const list = obj.kind === 'track' ? [obj] : (Array.isArray(obj.tracks) ? obj.tracks.slice(0, 5000) : []);
    // long sets only carry full data for their first few tracks; the rest is fetched by id
    const full = new Map(list.filter((t) => t && t.title).map((t) => [t.id, t]));
    const missing = list.filter((t) => t && !t.title).map((t) => t.id);
    for (let i = 0; i < missing.length; i += 50) {
      const items = await soundcloudApi(`/tracks?ids=${missing.slice(i, i + 50).join(',')}`).catch(() => []);
      if (Array.isArray(items)) items.forEach((/** @type {ScItem} */ t) => full.set(t.id, t));
    }
    const tracks = list.map((t) => t && full.get(t.id)).filter((t) => t !== undefined).map((t) => ({
      id: String(t.id),
      title: t.title || 'untitled',
      artist: (t.user && (t.user.username || t.user.name)) || 'unknown artist',
      duration: Math.round((t.full_duration || t.duration || 0) / 1000),
      thumbnail: t.artwork_url || (t.user && t.user.avatar_url) || '',
      url: t.permalink_url || '',
      platform: 'soundcloud',
      isCached: false
    }));
    return { name: obj.title || 'SoundCloud Playlist', cover: obj.artwork_url || (tracks[0] && tracks[0].thumbnail) || '', tracks };
  }

  async function handlePlaylistImport(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string} */ inputUrl) {
    let parsed;
    try {
      parsed = new URL(inputUrl);
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Unsupported link' }));
    }

    const host = (parsed.hostname || '').toLowerCase();
    const isSoundCloud = host === 'soundcloud.com' || host === 'www.soundcloud.com' || host.endsWith('.soundcloud.com');
    const isYouTube = host === 'youtube.com' || host === 'music.youtube.com' || host === 'www.youtube.com' || host === 'youtu.be' || host.endsWith('.youtube.com');

    if (!isSoundCloud && !isYouTube) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Unsupported link' }));
    }

    const platform = isSoundCloud ? 'soundcloud' : (host === 'music.youtube.com' ? 'ytmusic' : 'youtube');

    if (isSoundCloud) {
      // SoundCloud's own api: share links (on.soundcloud.com) and sets with songs SoundCloud only streams
      // encrypted both work here, where yt-dlp gives up on the whole set at the first DRM-only song (#13)
      try {
        const pl = await soundcloudImport(inputUrl);
        if (pl && pl.tracks.length > 0) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ success: true, ...pl }));
        }
      } catch (e) {
        try { logger.log('warn', `SoundCloud import via api failed, trying yt-dlp: ${errMessage(e)}`); } catch (_) {}
      }
    }
    const args = [
      '--dump-single-json',
      '--no-warnings',
      '--playlist-end',
      '5000'
    ];
    if (platform === 'youtube') {
      args.unshift('--flat-playlist');
      args.push('--extractor-args', 'youtube:player_client=android');
    }
    args.push(inputUrl);

    try {
      let raw = await executeYtDlp(args, 60000, { reason: 'import' });
      let data = JSON.parse(raw);
      let entries = Array.isArray(data.entries) ? data.entries : [data];

      if (entries.length > 0 && !entries[0].title && args.includes('--flat-playlist')) {
        const deepArgs = args.filter(a => a !== '--flat-playlist');
        const deepRaw = await executeYtDlp(deepArgs, 60000, { reason: 'import-deep' });
        data = JSON.parse(deepRaw);
        entries = Array.isArray(data.entries) ? data.entries : [data];
      }

      const tracks = [];

      for (const item of entries) {
        if (!item || !item.id) continue;
        if (item.title === '[Private video]' || item.title === '[Deleted video]') continue;

        const trackUrl = platform === 'youtube'
          ? `https://www.youtube.com/watch?v=${item.id}`
          : (item.webpage_url || item.url);
        if (!trackUrl) continue;

        let titleVal = (item.title || item.track || item.fulltitle || item.name || '').trim();
        let artistVal = (item.artist || (Array.isArray(item.artists) ? item.artists.join(', ') : '') || item.creator || item.channel || item.uploader || item.album_artist || '').trim();
        if (artistVal) artistVal = artistVal.replace(/\s*-\s*Topic$/i, '').trim();

        if (titleVal.includes(' - ')) {
          const parts = titleVal.split(' - ');
          if (!artistVal || artistVal.toLowerCase() === 'unknown artist' || artistVal.toLowerCase() === 'various artists') {
            artistVal = parts[0].trim();
            titleVal = parts.slice(1).join(' - ').trim() || titleVal;
          } else if (parts[0].trim().toLowerCase() === artistVal.toLowerCase()) {
            titleVal = parts.slice(1).join(' - ').trim() || titleVal;
          }
        }
        if (!titleVal) titleVal = 'untitled';
        if (!artistVal) artistVal = 'unknown artist';

        let thumbnail = '';
        if (platform === 'youtube') {
          thumbnail = `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`;
        } else {
          if (Array.isArray(item.thumbnails) && item.thumbnails.length > 0) {
            const t = item.thumbnails.find((/** @type {{ id?: string, url?: string }} */ x) => x.id === 't500x500' || x.id === 'large' || x.id === 'crop' || x.id === 'original') || item.thumbnails[item.thumbnails.length - 1];
            thumbnail = (t && t.url) ? t.url : '';
          }
          if (!thumbnail) thumbnail = item.thumbnail || item.artwork_url || item.avatar_url || '';
        }

        tracks.push({
          id: String(item.id),
          title: titleVal,
          artist: artistVal,
          duration: Math.round(item.duration || 0),
          thumbnail,
          url: trackUrl,
          platform,
          isCached: false
        });
      }

      if (!tracks.length) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: 'No tracks found' }));
      }

      let cover = '';
      if (Array.isArray(data.thumbnails) && data.thumbnails.length > 0) {
        const last = data.thumbnails[data.thumbnails.length - 1];
        cover = (last && last.url) ? last.url : (typeof last === 'string' ? last : '');
      }
      if (!cover && data.thumbnail) {
        cover = typeof data.thumbnail === 'string' ? data.thumbnail : (data.thumbnail.url || '');
      }
      if (!cover && tracks.length === 1 && tracks[0] && tracks[0].thumbnail) {
        cover = tracks[0].thumbnail;
      }
      if (!cover) cover = '';

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: true, name: data.title || 'Imported playlist', cover, tracks }));
    } catch (err) {
      try { logger.error('Playlist import failed: ' + inputUrl, err); } catch (_) {}
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: errMessage(err) }));
    }
  }

  // ---------- Yandex Music import ----------
  // Reads a public playlist, an album or a song through Yandex Music's API: title, artist and length of each song.
  // app.js then finds each song on YouTube, like a Spotify import.
  // music.yandex.ru/users/<owner>/playlists/<kind>, a shared /playlists/<uuid> (with or without "lk."),
  // /album/<id>, /album/<id>/track/<id> or /track/<id>
  const YANDEX_HEADERS = { 'User-Agent': 'Yandex-Music-API', 'X-Yandex-Music-Client': 'YandexMusicAndroid/24023231', 'Accept': 'application/json' };

  /** @returns {{ kind: 'playlist', path: string } | { kind: 'track', ids: string[] } | { kind: 'album', id: string } | null} */
  function parseYandexLink(/** @type {string} */ input) {
    let u;
    try { u = new URL(String(input || '').trim()); } catch (e) { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (!/^(?:www\.)?music\.yandex\.(?:ru|com|by|kz|uz|com\.tr)$/i.test(u.hostname)) return null;
    const users = u.pathname.match(/^\/users\/([A-Za-z0-9._-]{1,64})\/playlists\/(\d{1,12})\/?$/);
    if (users) return { kind: 'playlist', path: `/users/${encodeURIComponent(users[1])}/playlists/${users[2]}` };
    const shared = u.pathname.match(/^\/playlists\/((?:lk\.)?[a-f0-9-]{8,64})\/?$/i);
    if (shared) return { kind: 'playlist', path: `/playlist/${encodeURIComponent(shared[1])}` };
    const albumTrack = u.pathname.match(/^\/album\/(\d{1,12})\/track\/(\d{1,12})\/?$/);
    if (albumTrack) return { kind: 'track', ids: [`${albumTrack[2]}:${albumTrack[1]}`] };
    const track = u.pathname.match(/^\/track\/(\d{1,12})\/?$/);
    if (track) return { kind: 'track', ids: [track[1]] };
    const album = u.pathname.match(/^\/album\/(\d{1,12})\/?$/);
    if (album) return { kind: 'album', id: album[1] };
    return null;
  }

  function yandexCover(/** @type {unknown} */ uri) {
    const s = String(uri || '').trim();
    if (!s) return '';
    const full = /^https:\/\//i.test(s) ? s : `https://${s.replace(/^\/+/, '')}`;
    try {
      const u = new URL(full.replace('%%', '400x400'));
      return u.protocol === 'https:' && /(?:^|\.)yandex\.net$|(?:^|\.)yandex\.ru$/i.test(u.hostname) ? u.href : '';
    } catch (e) { return ''; }
  }

  function yandexTrack(/** @type {PageJson} */ t) {
    if (!t || typeof t !== 'object') return null;
    let title = lastfmText(t.title, 300);
    if (!title) return null;
    // "Song (Live)", "Song (Remix)": Yandex keeps the version apart
    const version = lastfmText(t.version, 100);
    if (version && !title.toLowerCase().includes(version.toLowerCase())) title = `${title} (${version})`.slice(0, 300);
    const artist = Array.isArray(t.artists) ? t.artists.map((/** @type {{ name?: string } | null} */ a) => a && lastfmText(a.name, 120)).filter(Boolean).join(', ') : lastfmText(t.artist, 300);
    const ms = Number(t.durationMs);
    const duration = ms > 0 ? Math.round(ms / 1000) : Math.max(0, Math.round(Number(t.duration) || 0));
    return { title, artist: artist.slice(0, 300), duration: duration < 86400 ? duration : 0 };
  }

  function yandexTracks(/** @type {PageJson} */ result) {
    const list = Array.isArray(result && result.tracks) ? result.tracks : [];
    /** @type {{ title: string, artist: string, duration: number }[]} */
    const out = [];
    for (const item of list.slice(0, 10000)) {
      const t = yandexTrack(item && item.track ? item.track : item);
      if (t) out.push(t);
    }
    return out;
  }

  // A playlist's songs can come back as bare ids ({ id, albumId }); /tracks gives their details, 100 at a time
  function yandexMissingIds(/** @type {PageJson} */ result) {
    const list = Array.isArray(result && result.tracks) ? result.tracks : [];
    const ids = [];
    for (const item of list.slice(0, 10000)) {
      if (!item || typeof item !== 'object' || (item.track && item.track.title) || item.title) continue;
      const id = String(item.id != null ? item.id : '');
      if (!/^\d{1,12}$/.test(id)) continue;
      const albumId = String(item.albumId != null ? item.albumId : '');
      ids.push(/^\d{1,12}$/.test(albumId) ? `${id}:${albumId}` : id);
    }
    return ids;
  }

  async function fetchYandexTracksByIds(/** @type {string[]} */ ids) {
    /** @type {{ title: string, artist: string, duration: number }[]} */
    const out = [];
    for (let i = 0; i < ids.length && i < 3000; i += 100) {
      const response = await fetchWithTimeout('https://api.music.yandex.net/tracks', {
        method: 'POST',
        headers: { ...YANDEX_HEADERS, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `track-ids=${encodeURIComponent(ids.slice(i, i + 100).join(','))}`
      }, 20000);
      if (!response.ok) { try { logger.log('warn', `Yandex import: /tracks answered ${response.status}`); } catch (_) {} continue; }
      const text = await response.text();
      if (text.length > 20e6) break;
      const data = safeJsonParse(text, null);
      for (const t of (data && Array.isArray(data.result) ? data.result : [])) {
        const track = yandexTrack(t);
        if (track) out.push(track);
      }
    }
    return out;
  }

  // A shared link (/playlists/lk.<uuid>) is read by its uuid. Yandex's API may list such a playlist's songs only
  // as ids unless asked for whole tracks, and may know it with or without the "lk." prefix, so the forms are
  // tried in turn; each answer that isn't a playlist is logged, so a shared error log says what Yandex said.
  function yandexApiPaths(/** @type {string} */ apiPath) {
    const m = apiPath.match(/^\/playlist\/(.+)$/);
    if (!m) return [apiPath];
    const uuid = decodeURIComponent(m[1]);
    const bare = uuid.replace(/^lk\./i, '');
    const paths = [`/playlist/${encodeURIComponent(uuid)}?richTracks=true`, `/playlist/${encodeURIComponent(uuid)}`];
    if (bare !== uuid) paths.push(`/playlist/${encodeURIComponent(bare)}?richTracks=true`);
    return paths;
  }

  async function handleYandexImport(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {string} */ inputUrl) {
    const reply = (/** @type {number} */ status, /** @type {unknown} */ data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    const link = parseYandexLink(inputUrl);
    if (!link) return reply(400, { success: false, error: 'unsupported link: not a Yandex Music playlist, album or song link', status: 404 });
    let lastStatus = 0;
    let empty = false;
    try {
      if (link.kind === 'track') {
        const tracks = await fetchYandexTracksByIds(link.ids);
        if (!tracks.length) return reply(404, { success: false, error: 'not found', status: 404 });
        return reply(200, { success: true, name: tracks[0].title, cover: '', tracks });
      }
      const paths = link.kind === 'album' ? [`/albums/${link.id}/with-tracks`] : yandexApiPaths(link.path);
      for (const p of paths) {
        const response = await fetchWithTimeout(`https://api.music.yandex.net${p}`, { headers: YANDEX_HEADERS }, 20000);
        if (!response.ok) {
          lastStatus = response.status;
          try { logger.log('warn', `Yandex import: ${p.split('?')[0]} answered ${response.status}`); } catch (_) {}
          continue;
        }
        const text = await response.text();
        if (text.length > 20e6) return reply(502, { success: false, error: 'Yandex Music sent too much data' });
        const data = safeJsonParse(text, null);
        const r = data && data.result && typeof data.result === 'object' ? data.result : (data || {});
        // an album lists its songs per disc (volumes)
        const source = link.kind === 'album' ? { tracks: (Array.isArray(r.volumes) ? r.volumes : []).filter(Array.isArray).flat() } : r;
        let tracks = yandexTracks(source);
        const missing = yandexMissingIds(source);
        if (missing.length) tracks = tracks.concat(await fetchYandexTracksByIds(missing));
        if (!tracks.length) {
          empty = true;
          try { logger.log('warn', `Yandex import: ${p.split('?')[0]} had no readable songs`); } catch (_) {}
          continue;
        }
        const cover = yandexCover(r.ogImage) || yandexCover(r.coverUri) || yandexCover(r.cover && (r.cover.uri || (Array.isArray(r.cover.itemsUri) && r.cover.itemsUri[0]))) || (typeof r.cover === 'string' ? yandexCover(r.cover) : '');
        const fallbackName = link.kind === 'album' ? 'Yandex Music album' : 'Yandex Music playlist';
        return reply(200, { success: true, name: lastfmText(r.title || r.name, 200) || fallbackName, cover, tracks });
      }
      // 451: Yandex Music doesn't serve the country the request comes from
      if (lastStatus === 451) return reply(451, { success: false, code: 'yandex_region', error: 'Yandex Music is not available here', status: 451 });
      if (lastStatus === 401 || lastStatus === 403) return reply(403, { success: false, code: 'yandex_private', error: 'private', status: 403 });
      if (empty || lastStatus === 404 || !lastStatus) return reply(404, { success: false, error: 'not found: the playlist is empty or private', status: 404 });
      return reply(502, { success: false, code: 'yandex_failed', error: `Yandex Music answered ${lastStatus}`, status: lastStatus });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const isNet = /timeout|abort|fetch|network|dns|econn|etimedout/i.test(msg) || (err instanceof Error && err.name === 'TimeoutError');
      return reply(isNet ? 504 : 500, { success: false, error: isNet ? 'network' : 'unknown', status: isNet ? 504 : 500 });
    }
  }

  async function routeSpotifyImport(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const spotifyUrl = parsedUrl.query.url || '';
    return handleSpotifyImport(req, res, spotifyUrl);
  }

  async function routeAppleImport(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const appleUrl = parsedUrl.query.url || '';
    return handleAppleImport(req, res, appleUrl);
  }

  async function routePlaylistImport(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const playlistUrl = parsedUrl.query.url || '';
    return handlePlaylistImport(req, res, playlistUrl);
  }

  async function routeYandexImport(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    return handleYandexImport(req, res, parsedUrl.query.url || '');
  }

  return {
    routes: [
      { path: '/api/spotify-import', handle: routeSpotifyImport },
      { path: '/api/apple-import', handle: routeAppleImport },
      { path: '/api/playlist-import', handle: routePlaylistImport },
      { path: '/api/yandex-import', handle: routeYandexImport },
    ],
  };
};
