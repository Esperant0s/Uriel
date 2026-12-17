// @ts-check
// Smart shuffle: the shuffle button's third setting (off, shuffle, smart shuffle). It reads the genres of the
// songs in the queue (server.js /api/smart-shuffle, from Last.fm's tags) and mixes in songs from outside the
// queue in the same proportions, one about every 3 to 4 songs, all through it. They are marked in the queue, are
// never saved into a playlist, and go when smart shuffle is turned off. A suggestion that is skipped more often
// than played stops being suggested. The plain-data parts are in smart-shuffle-core.js. Part of app.js, which
// calls this once as it starts.
window.UrielApp = window.UrielApp || {};
/** @param {UrielAppDeps} deps @param {UrielSmartShufflePart} out */
window.UrielApp.smartShuffle = function ({ state, el, T, Tm, I18N, showToast, getBlocks, isBlocked, getTrackNormalizedKey, updateQueueBadge }, out) {
  const S = window.UrielSmartShuffle;
  const ON_KEY = 'uriel_smart_shuffle';
  const GENRES_KEY = 'uriel_smart_genres_v1';
  const SKIPS_KEY = 'uriel_smart_skips_v1';
  const MAX_GENRES = 3000;
  const FIRST_STRETCH = 28; // songs covered by the first call (8 suggestions): it answers in a few seconds
  const STRETCH = 56; // and by each top-up after it, made as the queue gets near the end of what's covered
  const TOP_UP_WITHIN = 8;

  const read = (/** @type {string} */ k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const write = (/** @type {string} */ k, /** @type {unknown} */ v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

  state.smartShuffle = (() => { try { return localStorage.getItem(ON_KEY) === '1'; } catch (e) { return false; } })();
  // a song's genres as the server found them, by song key, so a playlist is only looked up once
  /** @type {Record<string, { genre: string, weight: number }[]>} */
  const genres = (() => { const g = read(GENRES_KEY); return g && typeof g === 'object' && !Array.isArray(g) ? g : {}; })();
  const skips = S.createSkipBook(read(SKIPS_KEY));

  const keyOf = (/** @type {Partial<UrielTrack> | null | undefined} */ t) => (t ? getTrackNormalizedKey(t.artist, t.title) : '');
  // a queue that shuffle leaves in order (Home rows, search: state.queueInOrder) gets no suggestions either
  const isOn = () => !!(state.isShuffle && state.smartShuffle && !state.queueInOrder);
  // My Wave and song radio are recommendations already
  const applies = () => !state.myWaveActive && !state.queue.some((/** @type {UrielTrack} */ t) => t && t._radio);

  /** @type {UrielTrack | null} the last queue song the suggestions so far are spread up to */
  let coveredThrough = null;
  let run = 0; // a new run makes an answer still on its way be thrown away
  let loading = false;
  /** @type {{ genre: string, share: number }[]} */
  let mix = [];

  function refreshQueue() {
    if (el.queueTracksList) el.queueTracksList._renderedQueue = null;
    updateQueueBadge();
    renderLabel();
  }

  // every suggestion out of the queue (the one playing stays until it ends)
  function removeSuggestions() {
    run++;
    loading = false;
    coveredThrough = null;
    mix = [];
    const q = state.queue;
    const playing = q[state.queueIndex];
    let removed = 0;
    for (let i = q.length - 1; i >= 0; i--) {
      if (q[i] && q[i]._smart && q[i] !== playing) {
        q.splice(i, 1);
        if (i < state.queueIndex) state.queueIndex--;
        removed++;
      }
    }
    if (state.unshuffledQueue) state.unshuffledQueue = state.unshuffledQueue.filter((/** @type {UrielTrack} */ t) => !t || !t._smart || t === playing);
    if (Array.isArray(state.queueHistory)) state.queueHistory = [state.queueIndex];
    if (removed) refreshQueue(); else renderLabel();
    return removed;
  }

  // what the server needs: the queue's songs (with the genres already known), what to leave out
  function requestBody(/** @type {number} */ want) {
    const songs = state.queue.filter((/** @type {UrielTrack} */ t) => t && !t._smart && t.title);
    const sample = songs.length > 400 ? songs.slice().sort(() => Math.random() - 0.5).slice(0, 400) : songs;
    const library = new Set();
    const addAll = (/** @type {UrielTrack[] | undefined} */ list) => (list || []).forEach((t) => { if (t && t.title && library.size < 20000) library.add(keyOf(t)); });
    addAll(state.favorites);
    (state.playlists || []).forEach((/** @type {UrielPlaylist} */ p) => addAll(p && p.tracks));
    addAll(state.localTracks);
    const blocks = getBlocks();
    return {
      want,
      songs: sample.map((/** @type {UrielTrack} */ t) => {
        const k = keyOf(t);
        return { artist: t.artist || '', title: t.title || '', id: t.id || '', ...(genres[k] ? { g: genres[k] } : {}) };
      }),
      exclude: { keys: state.queue.map(keyOf).filter(Boolean), ids: state.queue.map((/** @type {UrielTrack} */ t) => String((t && t.id) || '')).filter(Boolean) },
      retired: skips.retiredKeys(),
      // played lately: a library song may come back as a suggestion now and then, but not one just heard
      recent: (state.history || []).slice(0, 200).map(keyOf).filter(Boolean),
      library: [...library],
      blocks: { artists: blocks.artists, songs: blocks.songs },
    };
  }

  function rememberGenres(/** @type {Record<string, { genre: string, weight: number }[]>} */ found) {
    let changed = false;
    for (const [k, g] of Object.entries(found || {})) {
      if (!k || k === '__proto__' || !Array.isArray(g)) continue;
      delete genres[k]; // re-added last, so the oldest go first when it's full
      genres[k] = g;
      changed = true;
    }
    const keys = Object.keys(genres);
    if (keys.length > MAX_GENRES) keys.slice(0, keys.length - MAX_GENRES).forEach((k) => { delete genres[k]; });
    if (changed) write(GENRES_KEY, genres);
  }

  // Suggestions for the next stretch of the queue, spread through it
  async function fill() {
    if (!isOn() || !applies() || loading) return;
    const q = state.queue;
    let start = coveredThrough ? q.indexOf(coveredThrough) + 1 : 0;
    if (start <= state.queueIndex) start = state.queueIndex + 1;
    const first = !coveredThrough;
    const stretch = q.slice(start).filter((/** @type {UrielTrack} */ t) => t && !t._smart).slice(0, first ? FIRST_STRETCH : STRETCH);
    const want = S.suggestionCount(stretch.length);
    if (!want) return;
    const mine = ++run;
    loading = true;
    if (first) showToast(Tm('Smart shuffle: finding songs that fit this queue…'), 'info');
    /** @type {any} */
    let data = null;
    try {
      const res = await fetch(`http://127.0.0.1:${state.serverPort}/api/smart-shuffle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody(want)),
      });
      data = await res.json();
    } catch (e) {
      console.warn('[smart shuffle]', e instanceof Error ? e.message : e);
    }
    if (mine !== run) return;
    loading = false;
    if (data && data.genres) rememberGenres(data.genres);
    if (!isOn() || state.queue !== q) return;
    if (!data || !data.success) {
      if (first) showToast(navigator.onLine === false ? Tm('Smart shuffle needs the internet') : Tm("Smart shuffle couldn't find songs right now"), 'error');
      return;
    }
    if (Array.isArray(data.mix) && data.mix.length) mix = data.mix;
    const queueKeys = new Set(q.map(keyOf));
    /** @type {UrielTrack[]} */
    const found = (Array.isArray(data.tracks) ? data.tracks : []).filter((/** @type {UrielTrack} */ t) => t && t.title && !isBlocked(t) && !queueKeys.has(keyOf(t)));
    if (!found.length) {
      if (first) showToast(mix.length ? Tm("Smart shuffle couldn't find new songs for this queue") : Tm("Smart shuffle couldn't tell this queue's genres"), 'info');
      return;
    }
    found.forEach((t) => { t._smart = String(t.smartGenre || '') || true; delete t.smartGenre; });

    // the queue may have moved on while the songs were found: spread them over what is still to come of the stretch
    const still = stretch.filter((t) => q.indexOf(t) > state.queueIndex);
    if (!still.length) return;
    const from = q.indexOf(still[0]);
    const to = q.indexOf(still[still.length - 1]);
    const merged = S.spread(q.slice(from, to + 1), found.slice(0, Math.max(1, S.suggestionCount(still.length))));
    // in place: the same array, so anything else holding the queue keeps up
    q.splice(from, to - from + 1, ...merged);
    coveredThrough = still[still.length - 1];
    refreshQueue();
    if (first) showToast(Tm('Smart shuffle mixed in songs: {0}', mixText()), 'success');
  }

  // near the end of what's covered: the next stretch
  function topUp() {
    if (!isOn() || !applies() || loading || !coveredThrough) return;
    const at = state.queue.indexOf(coveredThrough);
    if (at < 0) { coveredThrough = null; fill(); return; }
    if (at - state.queueIndex <= TOP_UP_WITHIN && at < state.queue.length - 3) fill();
  }

  const mixText = () => mix.slice(0, 4).map((g) => `${g.genre} ${Math.round(g.share * 100)}%`).join(' · ');

  // "Smart shuffle · indie rock 50% · synth-pop 30% · shoegaze 20%" above the queue
  function renderLabel() {
    const list = el.queueTracksList;
    if (!list || !list.parentNode) return;
    let label = document.getElementById('queue-smart-label');
    const shown = isOn() && state.queue.some((/** @type {UrielTrack} */ t) => t && t._smart);
    if (!shown) { if (label) label.hidden = true; return; }
    if (!label) {
      label = document.createElement('div');
      label.id = 'queue-smart-label';
      label.className = 'queue-radio-label queue-smart-label';
      label.innerHTML = `${SPARKLE}<span class="queue-smart-text"></span>`;
      list.parentNode.insertBefore(label, list);
    }
    label.hidden = false;
    const text = /** @type {HTMLElement} */ (label.querySelector('.queue-smart-text'));
    if (I18N && typeof I18N.text === 'function') I18N.text(text, mix.length ? Tm('Smart shuffle · {0}', mixText()) : Tm('Smart shuffle'));
    else text.textContent = String(mix.length ? `Smart shuffle · ${mixText()}` : 'Smart shuffle');
  }

  const SPARKLE = '<svg class="smart-sparkle" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l2.2 6.6L21 11l-6.8 2.4L12 20l-2.2-6.6L3 11l6.8-2.4z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z"/></svg>';

  // the shuffle buttons: lit for shuffle, with a sparkle for smart shuffle (the player's, TV mode's, a playlist page's).
  // The player's show the queue playing (off for a Home row played in order); a playlist page's shows the setting.
  function syncButtons() {
    const setting = !!(state.isShuffle && state.smartShuffle);
    for (const b of [el.btnShuffle, el.btnTvkShuffle, document.getElementById('btn-shuffle-playlist')]) {
      if (!b) continue;
      if (!b.querySelector('.smart-shuffle-mark')) b.insertAdjacentHTML('beforeend', `<span class="smart-shuffle-mark" aria-hidden="true">${SPARKLE}</span>`);
      const smart = b.id === 'btn-shuffle-playlist' ? setting : isOn();
      b.classList.toggle('smart', smart);
      const title = smart ? 'Smart shuffle' : 'Shuffle';
      b.title = T(title);
      b.setAttribute('aria-label', b.title);
    }
  }

  // smart shuffle's own setting, apart from shuffle (Shuffle play on a playlist keeps it)
  function setSmart(/** @type {boolean} */ on) {
    const was = state.smartShuffle;
    state.smartShuffle = !!on;
    try { localStorage.setItem(ON_KEY, on ? '1' : '0'); } catch (e) {}
    if (!isOn()) removeSuggestions();
    syncButtons();
    if (isOn()) fill();
    if (was !== state.smartShuffle) window.dispatchEvent(new Event('uriel:modes'));
  }

  // shuffle mixed the queue again (a new list, or shuffle turned on): suggestions are spread again from the start
  window.addEventListener('uriel:queue-shuffled', () => {
    if (!state.queue.some((/** @type {UrielTrack} */ t) => t && t._smart) && !coveredThrough && !loading) { if (isOn()) setTimeout(fill, 0); return; }
    removeSuggestions();
    if (isOn()) setTimeout(fill, 0);
  });

  // ---- skips: how long each song was listened to before something else started ----
  // Smart shuffle counts its suggestions' skips here; every song's listen is also announced as 'uriel:listened'
  // (where it got to, and the playlist it was played from), which the skipped-songs count reads (app/skippedSongs.js).
  /** @type {{ track: UrielTrack, secs: number, last: number, from: string | null, ended: boolean } | null} */
  let cur = null;
  function settle() {
    if (cur && cur.track._smart) {
      skips.record(keyOf(cur.track), S.wasPlayed(cur.secs, Number(cur.track.duration) || 0));
      write(SKIPS_KEY, skips.toJSON());
    }
    if (cur) {
      /** @type {UrielListen} */
      const detail = { track: cur.track, secs: cur.secs, position: cur.last, duration: Number(cur.track.duration) || 0, ended: cur.ended, playlistId: cur.from };
      window.dispatchEvent(new CustomEvent('uriel:listened', { detail }));
    }
    cur = null;
  }
  window.addEventListener('uriel:track', (e) => {
    const t = /** @type {CustomEvent} */ (e).detail;
    if (cur && t === cur.track) return;
    settle();
    const audio = el.nativeAudio;
    cur = t ? { track: t, secs: 0, last: audio ? audio.currentTime || 0 : 0, from: state.queuePlaylistId || null, ended: false } : null;
    topUp();
  });
  if (el.nativeAudio) {
    const audio = el.nativeAudio;
    audio.addEventListener('timeupdate', () => {
      if (!cur) return;
      const t = audio.currentTime || 0, d = t - cur.last;
      cur.last = t;
      if (!audio.paused && d > 0 && d < 3) cur.secs += d; // seeks and pauses aren't listening
    });
    audio.addEventListener('seeked', () => { if (cur) cur.last = audio.currentTime || 0; });
    // played to the end: played, whatever its length
    audio.addEventListener('ended', () => { if (cur) { cur.secs = Infinity; cur.ended = true; settle(); } });
  }
  window.addEventListener('uriel:queue', renderLabel);

  syncButtons();
  /** @type {UrielSmartShufflePart} */
  const api = { isOn, setSmart, removeSuggestions, fill, syncButtons, skips };
  Object.assign(out, api);
};
