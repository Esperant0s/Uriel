// @ts-check
'use strict';
// The Spotify account (Settings → Integrations → Spotify): the login, its token kept encrypted, and the
// user's own playlists and saved songs read through Spotify's Web API.
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');
/** @typedef {import('../route-table').RequestUrl} RequestUrl */
/** @typedef {import('../server').PageJson} PageJson */
/** @typedef {{ name?: string, profile?: { name?: string } }} SpotifyArtistRef */

/** @param {import('../server').SpotifyDeps} deps */
module.exports = function createSpotify(deps) {
  const { DATA_DIR, errMessage, serverOrigin } = deps;

  async function trySpotifyWebApi(/** @type {string} */ playlistId) {
    loadSpotifyAuth();
    if (!spotifyAuth.token && !spotifyAuth.refreshToken) return null;
    try {
      const resp = await spotifyGetWithRetry(`https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}`);
      if (resp.status >= 200 && resp.status < 300) {
        const d = JSON.parse(resp.body);
        const name = d.name || 'Spotify Playlist';
        const cover = (d.images && Array.isArray(d.images) && d.images[0] && d.images[0].url) ? d.images[0].url : '';
        const playlistItems = d.items || d.tracks;
        if (!Array.isArray(playlistItems?.items)) return null;
        let items = playlistItems.items.slice();
        let nextUrl = playlistItems?.next;
        let guard = 0;
        while (nextUrl && guard++ < 100) {
          const nextResp = await spotifyGetWithRetry(nextUrl);
          if (nextResp.status < 200 || nextResp.status >= 300) return null;
          const nextData = JSON.parse(nextResp.body);
          if (!Array.isArray(nextData.items) || !nextData.items.length) return null;
          items.push(...nextData.items);
          nextUrl = nextData.next;
        }
        if (nextUrl || (Number.isInteger(playlistItems.total) && items.length < playlistItems.total)) return null;
        const tracks = items.map((/** @type {PageJson} */ it) => {
          const t = it?.item || it?.track || it || {};
          return {
            title: t.name || '',
            artist: Array.isArray(t.artists) ? t.artists.map((/** @type {SpotifyArtistRef} */ a) => a.name).join(', ') : '',
            duration: t.duration_ms ? Math.round(t.duration_ms / 1000) : undefined
          };
        }).filter((/** @type {{ title: string }} */ t) => t.title);
        return { success: true, name, cover, tracks, total: tracks.length };
      }
    } catch (e) {}
    return null;
  }

  const SPOTIFY_SCOPES = 'user-library-read playlist-read-private playlist-read-collaborative';
  let spotifyAuth = { verifier: '', state: '', clientId: '', token: '', refreshToken: '', expiresAt: 0 };
  let spotifyAuthError = '';
  let spotifyAuthLoaded = false;
  // shortcut: refreshes are serialized per process; coordinate through shared storage if concurrent app instances need the same Spotify session.
  /** @type {Promise<string> | null} */
  let spotifyRefreshPromise = null;
  const spotifyAuthPath = path.join(DATA_DIR, 'spotify-auth.enc');
  // only used where process.versions.electron is set, so it's there
  const spotifySafeStorage = /** @type {Electron.SafeStorage} */ (process.versions.electron ? require('electron').safeStorage : null);

  function canStoreSpotifyAuth() {
    return spotifySafeStorage?.isEncryptionAvailable() &&
      (process.platform !== 'linux' || typeof spotifySafeStorage.getSelectedStorageBackend !== 'function' ||
        spotifySafeStorage.getSelectedStorageBackend() !== 'basic_text');
  }

  function loadSpotifyAuth() {
    if (spotifyAuthLoaded) return;
    if (!canStoreSpotifyAuth()) return;
    spotifyAuthLoaded = true;
    try {
      const saved = JSON.parse(spotifySafeStorage.decryptString(fs.readFileSync(spotifyAuthPath)));
      if (/^[a-f0-9]{32}$/i.test(saved.clientId) && typeof saved.refreshToken === 'string' && saved.refreshToken) {
        spotifyAuth = { ...spotifyAuth, clientId: saved.clientId, refreshToken: saved.refreshToken };
      }
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ENOENT') spotifyAuthError = 'Stored Spotify login could not be read. Please connect again.';
    }
  }

  function saveSpotifyAuth() {
    if (!canStoreSpotifyAuth()) return false;
    const tmp = `${spotifyAuthPath}.tmp`;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(tmp, spotifySafeStorage.encryptString(JSON.stringify({ clientId: spotifyAuth.clientId, refreshToken: spotifyAuth.refreshToken })), { mode: 0o600 });
      fs.renameSync(tmp, spotifyAuthPath);
      return true;
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch (_) {}
      return false;
    }
  }

  function clearStoredSpotifyAuth() {
    fs.rmSync(spotifyAuthPath, { force: true });
  }

  function getSpotifyRedirectUri() {
    return `${serverOrigin()}/api/spotify-callback`;
  }

  /** @typedef {{ access_token?: string, refresh_token?: string, expires_in?: number, error?: string, [field: string]: unknown }} SpotifyTokenData */
  /** @returns {Promise<{ status: number, data?: SpotifyTokenData, error?: unknown }>} */
  function requestSpotifyToken(/** @type {Record<string, string>} */ params) {
    return new Promise((resolve, reject) => {
      const postData = new URLSearchParams(params).toString();

      const req = https.request('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(postData)
        },
        timeout: 15000
      }, (resp) => {
        let body = '';
        resp.on('error', reject);
        resp.on('data', c => body += c);
        resp.on('end', () => {
          try {
            const data = JSON.parse(body);
            resolve({ status: Number(resp.statusCode), data });
          } catch (e) {
            resolve({ status: Number(resp.statusCode), error: e });
          }
        });
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('Token exchange timed out')); });
      req.write(postData);
      req.end();
    });
  }

  async function getSpotifyAccessToken(forceRefresh = false) {
    loadSpotifyAuth();
    if (!forceRefresh && spotifyAuth.token && (!spotifyAuth.expiresAt || Date.now() < spotifyAuth.expiresAt - 60000)) return spotifyAuth.token;
    if (!spotifyAuth.refreshToken) throw new Error('Spotify session expired. Connect your account again.');
    if (!spotifyRefreshPromise) {
      spotifyRefreshPromise = (async () => {
        const session = spotifyAuth;
        /** @type {Awaited<ReturnType<typeof requestSpotifyToken>> | undefined} */
        let answer;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            answer = await requestSpotifyToken({ grant_type: 'refresh_token', refresh_token: session.refreshToken, client_id: session.clientId });
          } catch (err) {
            answer = undefined;
            if (attempt === 2) throw err;
          }
          if (answer && answer.status !== 429 && answer.status < 500) break;
          if (attempt < 2) await new Promise(r => setTimeout(r, 250 * (attempt + 1)));
        }
        // the last try either answered or threw
        const result = /** @type {Awaited<ReturnType<typeof requestSpotifyToken>>} */ (answer);
        if (spotifyAuth !== session) throw new Error('Spotify session changed. Try again.');
        if (result.data?.error === 'invalid_grant') {
          spotifyAuth.token = '';
          spotifyAuth.refreshToken = '';
          spotifyAuth.expiresAt = 0;
          clearStoredSpotifyAuth();
          throw new Error('Spotify login expired. Connect your account again.');
        }
        const expiresIn = typeof result.data?.expires_in === 'number' ? result.data.expires_in : NaN;
        if (result.status !== 200 || typeof result.data?.access_token !== 'string' || !result.data.access_token || !Number.isFinite(expiresIn) || expiresIn <= 0) {
          throw new Error(`Spotify token refresh failed (HTTP ${result.status}). Try again later.`);
        }
        spotifyAuth.token = result.data.access_token;
        spotifyAuth.expiresAt = Date.now() + expiresIn * 1000;
        spotifyAuthError = '';
        if (typeof result.data.refresh_token === 'string' && result.data.refresh_token) {
          spotifyAuth.refreshToken = result.data.refresh_token;
          if (!saveSpotifyAuth()) spotifyAuthError = 'Spotify login could not be saved securely; reconnect after restarting Uriel.';
        }
        return spotifyAuth.token;
      })().finally(() => { spotifyRefreshPromise = null; });
    }
    return spotifyRefreshPromise;
  }

  /** @typedef {{ status: number, headers: import('http').IncomingHttpHeaders, body: string }} SpotifyResponse */
  /** @returns {Promise<SpotifyResponse>} */
  function spotifyApiGet(/** @type {string} */ requestUrl, /** @type {string} */ token) {
    return new Promise((resolve, reject) => {
      const u = new URL(requestUrl);
      if (u.protocol !== 'https:' || u.hostname !== 'api.spotify.com') return reject(new Error('Invalid Spotify API URL'));
      const req = https.get(u, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        },
        timeout: 15000
      }, (resp) => {
        let body = '';
        resp.on('error', reject);
        resp.on('data', c => body += c);
        resp.on('end', () => {
          resolve({ status: Number(resp.statusCode), headers: resp.headers, body });
        });
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('Spotify API timed out')); });
    });
  }

  async function spotifyGetWithRetry(/** @type {string} */ requestUrl) {
    let token = await getSpotifyAccessToken();
    let resp = await spotifyApiGet(requestUrl, token);
    if (resp.status === 401 && spotifyAuth.refreshToken) {
      token = await getSpotifyAccessToken(true);
      resp = await spotifyApiGet(requestUrl, token);
    }
    for (let attempt = 0; resp.status === 429 && attempt < 3; attempt++) {
      const retryAfter = spotifyRetryAfterSeconds(resp);
      if (retryAfter > 30) return resp;
      await new Promise(r => setTimeout(r, retryAfter * 1000));
      resp = await spotifyApiGet(requestUrl, token);
    }
    return resp;
  }

  function spotifyRetryAfterSeconds(/** @type {SpotifyResponse} */ resp) {
    const raw = resp.headers?.['retry-after'];
    const seconds = Number(raw);
    if (raw !== undefined && Number.isFinite(seconds) && seconds >= 0) return seconds;
    const date = Date.parse(String(raw));
    return Number.isFinite(date) ? Math.max(0, (date - Date.now()) / 1000) : 1;
  }

  function spotifyApiFailure(/** @type {SpotifyResponse} */ resp, /** @type {string} */ endpoint) {
    let detail = '';
    try {
      const error = JSON.parse(resp.body).error;
      detail = typeof error === 'string' ? error : (error?.message || '');
    } catch (e) {}
    const failure = new Error(resp.status === 429
      ? 'Spotify rate limited the request. Try again later.'
      : `Spotify ${endpoint} returned HTTP ${resp.status}${detail ? `: ${detail}` : ''}`);
    return Object.assign(failure, { status: resp.status });
  }

  async function handleSpotifyLibrary(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {Record<string, string>} */ query) {
    loadSpotifyAuth();
    if (!spotifyAuth.token && !spotifyAuth.refreshToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Unauthorized' }));
    }

    const wantLikes = query.likes === '1' || query.likes === 'true';
    const wantPlaylists = query.playlists === '1' || query.playlists === 'true';

    let likes = [];
    let playlists = [];
    const skippedPlaylists = [];

    try {
      if (wantLikes) {
        let nextUrl = 'https://api.spotify.com/v1/me/tracks?limit=50';
        while (nextUrl && likes.length < 5000) {
          const resp = await spotifyGetWithRetry(nextUrl);
          if (resp.status < 200 || resp.status >= 300) throw spotifyApiFailure(resp, 'saved tracks');
          const data = JSON.parse(resp.body);
          if (!Array.isArray(data.items)) throw new Error('Invalid Spotify saved tracks response');
          const items = data.items;
          for (const it of items) {
            const t = it?.item || it?.track;
            if (!t || t.is_local || t.type === 'episode') continue;
            const artist = (Array.isArray(t.artists) && t.artists[0]?.name) || '';
            const title = t.name || '';
            const duration = t.duration_ms ? Math.round(t.duration_ms / 1000) : undefined;
            if (title) likes.push({ title, artist, duration });
            if (likes.length >= 5000) break;
          }
          nextUrl = data.next || null;
        }
      }

      if (wantPlaylists) {
        let userPlaylists = [];
        let plNext = 'https://api.spotify.com/v1/me/playlists?limit=50';
        while (plNext) {
          const resp = await spotifyGetWithRetry(plNext);
          if (resp.status < 200 || resp.status >= 300) throw spotifyApiFailure(resp, 'playlists');
          const data = JSON.parse(resp.body);
          if (!Array.isArray(data.items)) throw new Error('Invalid Spotify playlists response');
          const items = data.items;
          for (const pl of items) {
            if (pl && pl.id && pl.name) {
              userPlaylists.push({ id: pl.id, name: pl.name });
            }
          }
          plNext = data.next || null;
        }

        playlistLoop: for (const pl of userPlaylists) {
          const plTracks = [];
          let itemUrl = `https://api.spotify.com/v1/playlists/${encodeURIComponent(pl.id)}/items?limit=50`;
          let resp = await spotifyGetWithRetry(itemUrl);
          if (resp.status === 404 || resp.status === 400) {
            itemUrl = `https://api.spotify.com/v1/playlists/${encodeURIComponent(pl.id)}/tracks?limit=50`;
            resp = await spotifyGetWithRetry(itemUrl);
          }

          if (resp.status === 403) {
            skippedPlaylists.push({ name: pl.name, error: spotifyApiFailure(resp, `playlist items (${pl.name})`).message });
            continue;
          }
          if (resp.status < 200 || resp.status >= 300) throw spotifyApiFailure(resp, `playlist items (${pl.name})`);

          const pageData = JSON.parse(resp.body);
          if (!Array.isArray(pageData.items)) throw new Error(`Invalid Spotify playlist items (${pl.name}) response`);
          const pageItems = pageData.items;
          for (const it of pageItems) {
            const t = it?.item || it?.track;
            if (!t || t.is_local || t.type === 'episode') continue;
            const artist = (Array.isArray(t.artists) && t.artists[0]?.name) || '';
            const title = t.name || '';
            const duration = t.duration_ms ? Math.round(t.duration_ms / 1000) : undefined;
            if (title) plTracks.push({ title, artist, duration });
          }
          let trackNext = pageData.next || null;
          while (trackNext) {
            const nextResp = await spotifyGetWithRetry(trackNext);
            if (nextResp.status === 403) {
              skippedPlaylists.push({ name: pl.name, error: spotifyApiFailure(nextResp, `playlist items (${pl.name})`).message });
              continue playlistLoop;
            }
            if (nextResp.status < 200 || nextResp.status >= 300) throw spotifyApiFailure(nextResp, `playlist items (${pl.name})`);
            const nextData = JSON.parse(nextResp.body);
            if (!Array.isArray(nextData.items)) throw new Error(`Invalid Spotify playlist items (${pl.name}) response`);
            const nextItems = nextData.items;
            for (const it of nextItems) {
              const t = it?.item || it?.track;
              if (!t || t.is_local || t.type === 'episode') continue;
              const artist = (Array.isArray(t.artists) && t.artists[0]?.name) || '';
              const title = t.name || '';
              const duration = t.duration_ms ? Math.round(t.duration_ms / 1000) : undefined;
              if (title) plTracks.push({ title, artist, duration });
            }
            trackNext = nextData.next || null;
          }
          playlists.push({ name: pl.name, tracks: plTracks });
        }
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, partial: skippedPlaylists.length > 0, likes, playlists, skippedPlaylists }));
    } catch (err) {
      const status = /** @type {{ status?: number }} */ (err).status;
      res.writeHead(status === 403 ? 403 : status === 429 ? 429 : 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: errMessage(err) }));
    }
  }

  async function routeSpotifyAuthStart(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    loadSpotifyAuth();
    spotifyAuthLoaded = true;
    const clientId = parsedUrl.query.clientId || '';
    if (!/^[a-f0-9]{32}$/i.test(clientId)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Invalid Client ID' }));
    }
    const verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const state = crypto.randomBytes(16).toString('hex');
    spotifyAuth = { verifier, state, clientId, token: '', refreshToken: '', expiresAt: 0 };
    spotifyAuthError = '';
    const redirectUri = getSpotifyRedirectUri();
    const authUrl = `https://accounts.spotify.com/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&scope=${encodeURIComponent(SPOTIFY_SCOPES)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}&code_challenge_method=S256&code_challenge=${encodeURIComponent(challenge)}`;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: true, url: authUrl, redirectUri }));
  }

  async function routeSpotifyCallback(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    const code = parsedUrl.query.code;
    const state = parsedUrl.query.state;
    const errParam = parsedUrl.query.error;
    if (!spotifyAuth.state || !state || state !== spotifyAuth.state) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!DOCTYPE html><html><body><p>Invalid Spotify login session.</p></body></html>');
    }
    if (errParam || !code) {
      spotifyAuthError = errParam === 'access_denied' ? 'Spotify authorization was denied.' : 'Spotify login failed. Check the Client ID, allowed account and redirect URI.';
      spotifyAuth.state = '';
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!DOCTYPE html><html><body><p>Spotify login failed. Return to Uriel for details.</p></body></html>');
    }
    const redirectUri = getSpotifyRedirectUri();
    try {
      const session = spotifyAuth;
      const tokenResult = await requestSpotifyToken({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: spotifyAuth.clientId, code_verifier: spotifyAuth.verifier });
      if (spotifyAuth !== session) {
        res.writeHead(409, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<!DOCTYPE html><html><body><p>Spotify login session changed. Return to Uriel and try again.</p></body></html>');
      }
      spotifyAuth.state = '';
      if (tokenResult.status >= 200 && tokenResult.status < 300 && typeof tokenResult.data?.access_token === 'string' && tokenResult.data.access_token) {
        spotifyAuth.token = tokenResult.data.access_token;
        spotifyAuth.refreshToken = typeof tokenResult.data.refresh_token === 'string' ? tokenResult.data.refresh_token : '';
        const expiresIn = tokenResult.data.expires_in;
        spotifyAuth.expiresAt = Date.now() + (typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600) * 1000;
        if (!spotifyAuth.refreshToken) spotifyAuthError = 'Spotify did not provide a refresh token; reconnect when this session expires.';
        else if (!saveSpotifyAuth()) spotifyAuthError = 'Spotify login could not be saved securely; reconnect after restarting Uriel.';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<!DOCTYPE html><html><body><p>Uriel is connected to Spotify. You can close this tab.</p></body></html>');
      } else {
        const reason = tokenResult.data?.error_description || tokenResult.data?.error || `HTTP ${tokenResult.status}`;
        spotifyAuthError = `Spotify token exchange failed: ${reason}`;
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<!DOCTYPE html><html><body><p>Spotify login failed. Return to Uriel for details.</p></body></html>');
      }
    } catch (err) {
      spotifyAuth.state = '';
      spotifyAuthError = `Could not reach Spotify: ${errMessage(err)}`;
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!DOCTYPE html><html><body><p>Spotify login failed. Return to Uriel for details.</p></body></html>');
    }
  }

  async function routeSpotifyStatus(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    loadSpotifyAuth();
    if (spotifyAuth.refreshToken) {
      try { await getSpotifyAccessToken(); }
      catch (e) { spotifyAuthError = errMessage(e); }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ connected: Boolean(spotifyAuth.token && (!spotifyAuth.expiresAt || Date.now() < spotifyAuth.expiresAt)), error: spotifyAuthError }));
  }

  async function routeSpotifyLogout(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    try { clearStoredSpotifyAuth(); }
    catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: 'Could not remove saved Spotify login' }));
    }
    spotifyAuth = { verifier: '', state: '', clientId: '', token: '', refreshToken: '', expiresAt: 0 };
    spotifyAuthError = '';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: true }));
  }

  async function routeSpotifyLibrary(/** @type {import('http').IncomingMessage} */ req, /** @type {import('http').ServerResponse} */ res, /** @type {RequestUrl} */ parsedUrl) {
    return handleSpotifyLibrary(req, res, parsedUrl.query);
  }

  return {
    routes: [
      { path: '/api/spotify-auth-start', handle: routeSpotifyAuthStart },
      { path: '/api/spotify-callback', handle: routeSpotifyCallback },
      { path: '/api/spotify-status', handle: routeSpotifyStatus },
      { path: '/api/spotify-logout', handle: routeSpotifyLogout },
      { path: '/api/spotify-library', handle: routeSpotifyLibrary },
    ],
    canStoreSpotifyAuth, spotifySafeStorage, trySpotifyWebApi,
  };
};
