// @ts-check
// Often skipped songs: each playlist counts how often each of its songs is skipped and how often it is let play
// (the rules are in skipped-songs-core.js), and More → Review skipped songs lists the ones skipped more often than
// played. They can all be removed, some of them, or kept; nothing is removed without asking, and a song kept is not
// brought up again in that playlist. A small hint on the playlist says when a few have built up (its ✕ hides it until
// another song is flagged), and Settings → Library sets how strict the rule is. The listening itself
// is timed in app/smartShuffle.js, which announces every listen as 'uriel:listened'. Part of app.js, which calls
// this once as it starts.
window.UrielApp = window.UrielApp || {};
/** @param {UrielAppDeps} deps @param {UrielSkippedSongsPart} out */
window.UrielApp.skippedSongs = function ({ state, T, Tf, Tm, escapeHtml, getTrackNormalizedKey, getTrackThumbUrl, listThumb, openModal, closeModal, showToast, showUndoToast, playlistSongsChanged }, out) {
  const S = window.UrielSkippedSongs;
  const COUNTS_KEY = 'uriel_playlist_skips_v1';
  const LEVEL_KEY = 'uriel_skipped_level';
  const HINT_KEY = 'uriel_skipped_hint';
  const HINT_AT = 3; // "a few"
  const DISMISSED_KEY = 'uriel_skipped_dismissed'; // playlist id → the songs flagged when its hint was dismissed

  const book = S.createBook((() => { try { return JSON.parse(localStorage.getItem(COUNTS_KEY) || 'null'); } catch (e) { return null; } })());
  const level = () => { try { return S.levelOf(localStorage.getItem(LEVEL_KEY)); } catch (e) { return S.DEFAULT_LEVEL; } };
  const hintOn = () => { try { return localStorage.getItem(HINT_KEY) !== '0'; } catch (e) { return true; } };
  const keyOf = (/** @type {Partial<UrielTrack> | null | undefined} */ t) => (t && t.title ? getTrackNormalizedKey(t.artist, t.title) : '');
  /** @type {Record<string, string[]>} */
  const dismissed = (() => {
    /** @type {Record<string, string[]>} */
    const out = Object.create(null);
    try {
      const saved = JSON.parse(localStorage.getItem(DISMISSED_KEY) || 'null');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        for (const [pl, keys] of Object.entries(saved)) if (Array.isArray(keys)) out[pl] = keys.filter((k) => typeof k === 'string');
      }
    } catch (e) {}
    return out;
  })();
  const saveDismissed = () => { try { localStorage.setItem(DISMISSED_KEY, JSON.stringify(dismissed)); } catch (e) {} };
  const playlistById = (/** @type {string | null | undefined} */ id) => (id ? state.playlists.find((/** @type {UrielPlaylist} */ p) => p && p.id === id) : undefined);

  // counted often (every song change): written a moment later, and at once when the app is hidden
  /** @type {ReturnType<typeof setTimeout> | null} */
  let saveTimer = null;
  function save() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    const ids = state.playlists.map((/** @type {UrielPlaylist} */ p) => p.id);
    book.prune(ids);
    const gone = Object.keys(dismissed).filter((pl) => !ids.includes(pl));
    gone.forEach((pl) => { delete dismissed[pl]; });
    if (gone.length) saveDismissed();
    try { localStorage.setItem(COUNTS_KEY, JSON.stringify(book)); } catch (e) {}
  }
  const saveSoon = () => { if (!saveTimer) saveTimer = setTimeout(save, 2000); };
  document.addEventListener('visibilitychange', () => { if (document.hidden && saveTimer) save(); });
  window.addEventListener('pagehide', () => { if (saveTimer) save(); });

  // a song from a playlist's own list (not a smart shuffle suggestion, a radio song or one added to the queue)
  window.addEventListener('uriel:listened', (e) => {
    const l = /** @type {UrielListen} */ (/** @type {CustomEvent} */ (e).detail);
    if (!l || !l.track || l.track._smart || l.track._radio) return;
    const pl = playlistById(l.playlistId);
    const key = keyOf(l.track);
    if (!pl || !key || !(pl.tracks || []).some((/** @type {UrielTrack} */ t) => keyOf(t) === key)) return;
    if (!book.record(pl.id, key, S.outcome(l))) return;
    saveSoon();
    if (state.currentView === 'playlist-detail' && state.currentPlaylistId === pl.id) renderHint(pl);
  });

  /** @param {UrielPlaylist} pl */
  const flagged = (pl) => book.flagged(pl.id, pl.tracks || [], keyOf, level());

  // "3 songs you often skip · Review ✕" under the playlist's title once a few have built up; once dismissed it
  // stays away until a song is flagged that wasn't when it was dismissed
  function renderHint(/** @type {UrielPlaylist | undefined} */ pl) {
    const hint = document.getElementById('playlist-skipped-hint');
    if (!hint) return;
    const keys = pl && hintOn() ? flagged(pl).map((r) => r.key) : [];
    const seen = pl && Object.prototype.hasOwnProperty.call(dismissed, pl.id) ? new Set(dismissed[pl.id]) : null;
    hint.hidden = keys.length < HINT_AT || (!!seen && keys.every((k) => seen.has(k)));
    if (hint.hidden) return;
    const text = Tf('{0} songs you often skip', keys.length);
    hint.innerHTML = `<button type="button" class="playlist-skipped-open"><span>${escapeHtml(text)}</span><span class="playlist-skipped-review">${escapeHtml(T('Review'))}</span></button>` +
      `<button type="button" class="playlist-skipped-dismiss" title="${escapeHtml(T('Dismiss'))}" aria-label="${escapeHtml(T('Dismiss'))}">✕</button>`;
  }
  /** @param {UrielPlaylist | undefined} pl */
  function dismissHint(pl) {
    if (!pl) return;
    dismissed[pl.id] = flagged(pl).map((r) => r.key);
    saveDismissed();
    renderHint(pl);
  }

  // ---- the review dialog ----
  const modal = document.getElementById('skipped-songs-modal');
  const list = /** @type {HTMLElement | null} */ (document.getElementById('skipped-songs-list'));
  const all = /** @type {HTMLInputElement | null} */ (document.getElementById('skipped-songs-all'));
  const countEl = document.getElementById('skipped-songs-count');
  const btnRemove = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-remove-skipped'));
  const btnKeep = document.getElementById('btn-keep-skipped');
  /** @type {{ pl: UrielPlaylist, rows: { track: UrielTrack, key: string, plays: number, skips: number }[] } | null} */
  let open = null;

  const boxes = () => /** @type {HTMLInputElement[]} */ ([...(list ? list.querySelectorAll('input[type=checkbox]') : [])]);
  function updateCount() {
    const b = boxes();
    const n = b.filter((x) => x.checked).length;
    if (all) all.checked = n === b.length && n > 0;
    if (countEl) countEl.textContent = String(Tm('Select all ({0} of {1})', n, b.length));
    if (btnRemove) {
      btnRemove.disabled = n === 0;
      btnRemove.textContent = n === b.length && n > 1 ? T('Remove all') : (n === 1 ? T('Remove 1 song') : Tf('Remove {0} songs', n));
    }
  }

  const art = (/** @type {UrielTrack} */ t) => listThumb(getTrackThumbUrl(t)) || '';
  function review(/** @type {UrielPlaylist | undefined} */ pl) {
    if (!pl || !modal || !list) return;
    const rows = flagged(pl);
    if (!rows.length) {
      showToast(Tm('No songs you often skip in "{0}" yet', pl.name), 'info');
      return;
    }
    open = { pl, rows };
    const title = document.getElementById('skipped-songs-title');
    if (title) title.textContent = Tf('Often skipped in "{0}"', pl.name);
    list.innerHTML = rows.map((r, i) => {
      const t = r.track;
      const times = r.skips + r.plays;
      return `<label class="restore-offline-row skipped-song-row"><input type="checkbox" class="m3-checkbox" data-i="${i}" checked>` +
        (art(t) ? `<img src="${escapeHtml(art(t))}" alt="" loading="lazy">` : '<span class="skipped-song-art" aria-hidden="true"></span>') +
        `<span class="restore-offline-text"><span>${escapeHtml(t.title || '')}</span><span>${escapeHtml(t.artist || '')}</span></span>` +
        `<span class="skipped-song-count">${escapeHtml(Tf('Skipped {0} of {1} times', r.skips, times))}</span></label>`;
    }).join('');
    updateCount();
    openModal(modal);
  }

  /** @param {UrielPlaylist} pl @param {Set<string>} keys */
  function removeSongs(pl, keys) {
    /** @type {[number, UrielTrack][]} */
    const removed = [];
    (pl.tracks || []).forEach((/** @type {UrielTrack} */ t, /** @type {number} */ i) => { if (keys.has(keyOf(t))) removed.push([i, t]); });
    for (let k = removed.length - 1; k >= 0; k--) pl.tracks.splice(removed[k][0], 1);
    return removed;
  }

  function finish(/** @type {boolean} */ remove) {
    if (!open || !modal) return;
    const { pl, rows } = open;
    open = null;
    const picked = remove ? new Set(boxes().filter((b) => b.checked).map((b) => rows[Number(b.dataset.i)].key)) : new Set();
    closeModal(modal);
    // the songs not ticked are kept, and not brought up again in this playlist; the removed ones start counting
    // again, should they be added back
    const kept = rows.map((r) => r.key).filter((k) => !picked.has(k));
    book.keep(pl.id, kept);
    book.forget(pl.id, [...picked]);
    delete dismissed[pl.id];
    saveDismissed();
    save();
    if (!picked.size) {
      showToast(rows.length === 1 ? Tm("Kept the song. It won't be brought up again here") : Tm("Kept {0} songs. They won't be brought up again here", rows.length), 'info');
      renderHint(pl);
      return;
    }
    const removed = removeSongs(pl, picked);
    playlistSongsChanged(pl);
    renderHint(pl);
    const text = picked.size === 1 ? Tm('Removed 1 song from "{0}"', pl.name) : Tm('Removed {0} songs from "{1}"', picked.size, pl.name);
    showUndoToast(text, () => {
      removed.forEach(([i, t]) => pl.tracks.splice(Math.min(i, pl.tracks.length), 0, t));
      playlistSongsChanged(pl);
    });
  }

  if (modal && list) {
    list.addEventListener('change', updateCount);
    if (all) all.addEventListener('change', () => { boxes().forEach((b) => { b.checked = all.checked; }); updateCount(); });
    if (btnRemove) btnRemove.addEventListener('click', () => finish(true));
    if (btnKeep) btnKeep.addEventListener('click', () => finish(false));
    const cancel = document.getElementById('btn-cancel-skipped');
    if (cancel) cancel.addEventListener('click', () => { open = null; closeModal(modal); });
  }
  const hintEl = document.getElementById('playlist-skipped-hint');
  if (hintEl) hintEl.addEventListener('click', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    const pl = playlistById(state.currentPlaylistId);
    if (target.closest('.playlist-skipped-dismiss')) dismissHint(pl);
    else if (target.closest('.playlist-skipped-open')) review(pl);
  });

  // ---- Settings → Library → Often skipped songs ----
  const hintToggle = document.getElementById('btn-skipped-hint');
  const levelButtons = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-skip-level]'));
  function syncSettings() {
    if (hintToggle) { hintToggle.classList.toggle('active', hintOn()); hintToggle.setAttribute('aria-pressed', String(hintOn())); }
    const l = level();
    levelButtons.forEach((b) => b.classList.toggle('active', b.dataset.skipLevel === l));
  }
  if (hintToggle) hintToggle.addEventListener('click', () => {
    try { localStorage.setItem(HINT_KEY, hintOn() ? '0' : '1'); } catch (e) {}
    syncSettings();
    renderHint(playlistById(state.currentPlaylistId));
  });
  levelButtons.forEach((b) => b.addEventListener('click', () => {
    try { localStorage.setItem(LEVEL_KEY, S.levelOf(b.dataset.skipLevel)); } catch (e) {}
    syncSettings();
    renderHint(playlistById(state.currentPlaylistId));
  }));
  const unkeep = document.getElementById('btn-unkeep-skipped');
  if (unkeep) unkeep.addEventListener('click', () => {
    if (!book.unkeepAll()) { showToast(T("You haven't kept any songs yet"), 'info'); return; }
    save();
    showToast(T('Songs you kept can be brought up again'), 'info');
    renderHint(playlistById(state.currentPlaylistId));
  });
  syncSettings();

  /** @type {UrielSkippedSongsPart} */
  const api = { review, renderHint, flagged, book };
  Object.assign(out, api);
};
