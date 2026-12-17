// @ts-check
// Playlists: the list, a playlist's page and its buttons (play, shuffle, share, the More menu, rename, select),
// playlists on Home, which songs are downloaded, shared playlist links, and the new, delete and add-to dialogs.
// Part of app.js, which calls this once as it starts.
window.UrielApp = window.UrielApp || {};
/** @param {UrielAppDeps} deps @param {UrielPlaylistsPart} out */
window.UrielApp.playlists = function ({ goBack, likedMoves, rememberView, showRecommendations, canReorder, checkOffline, closeModal, downloadedInFolder, dragGrip, el, escapeHtml, exitMultiSelect, formatDuration, getCoverDominantColors, getLibrarySort, getTrackCanonicalId, getTrackSortMode, getTrackThumbUrl, I18N, isBlocked, isFavoriteSong, isPhoneApp, isSameTrack, matchesTrackQuery, multiSel, multiSelectSourceTracks, nextTrackArt, offlineChanged, offlineState, openModal, playTrack, queuePlayNext, renderFavoritesView, renderPlaylistDuplicateButton, renderTracks, rerenderMultiSelectView, saveLibrary, cycleShuffle, isSmartShuffleOn, setTrackSortMode, setupSortDropdown, showActionMenu, showToast, showUndoToast, skippedSongs, songRadioEnabled, sortedLibrary, sortTracksFor, stampAddedAt, startMultiSelect, startSongRadio, state, switchView, syncPlaylistFromSource, checkPlaylistMatches, syncSortDropdown, T, Tf, Tm, togglePlayPause, trackArtCandidates, updateFavoriteIcon, updateFavoritesBadge, updateMultiSelectBar, updateQueueBadge }, out) {
  function renderPlaylistCover(/** @type {HTMLElement} */ container, /** @type {UrielPlaylist} */ playlist, size = 64) {
    if (!container) return;
    container.innerHTML = '';
    container.classList.add('playlist-cover-art');

    function renderFallback() {
      container.innerHTML = '';
      container.classList.remove('cover-single', 'cover-empty');
      const tracks = (playlist && playlist.tracks) ? playlist.tracks : [];
      let firstThumb = null;
      let firstTrack = null;
      for (const t of tracks) {
        const src = getTrackThumbUrl(t);
        if (src) {
          firstThumb = src;
          firstTrack = t;
          break;
        }
      }

      if (firstThumb) {
        container.classList.add('cover-single');
        const img = document.createElement('img');
        img.className = 'cover-single-img';
        img.src = firstThumb;
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.style.objectFit = 'cover';
        img.dataset.art = JSON.stringify(trackArtCandidates(firstTrack));
        img.onerror = () => {
          if (nextTrackArt(img)) return;
          container.classList.remove('cover-single');
          container.classList.add('cover-empty');
          container.innerHTML = `<svg width="${Math.round(size * 0.45)}" height="${Math.round(size * 0.45)}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>`;
        };
        container.appendChild(img);
      } else {
        container.classList.add('cover-empty');
        container.innerHTML = `
          <svg width="${Math.round(size * 0.45)}" height="${Math.round(size * 0.45)}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M9 18V5l12-2v13"></path>
            <circle cx="6" cy="18" r="3"></circle>
            <circle cx="18" cy="16" r="3"></circle>
          </svg>
        `;
      }
    }

    if (playlist && playlist.cover && typeof playlist.cover === 'string' && playlist.cover.trim()) {
      container.classList.add('cover-single');
      const img = document.createElement('img');
      img.className = 'cover-single-img';
      img.src = playlist.cover.trim();
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.style.objectFit = 'cover';
      img.onerror = () => {
        renderFallback();
      };
      container.appendChild(img);
      return;
    }

    renderFallback();
  }

  // Home: "Your playlists". They only lived in a side drawer, and many people never found them.
  function renderHomePlaylists() {
    const box = document.getElementById('section-home-playlists');
    if (!box) return;
    const lists = state.playlists || [];
    box.innerHTML = `<div class="onrepeat-head"><h3 class="section-title" data-i18n>Your playlists</h3></div><div class="home-pl-row"></div>`;
    const row = /** @type {HTMLElement} */ (box.querySelector('.home-pl-row'));
    const card = (/** @type {string} */ cls, /** @type {() => void} */ onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `home-pl-card ${cls}`;
      b.addEventListener('click', onClick);
      row.appendChild(b);
      return b;
    };
    const add = card('home-pl-new', () => { if (el.btnNewPlaylist) el.btnNewPlaylist.click(); });
    add.innerHTML = `<span class="home-pl-cover"><svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg></span><b data-i18n>New playlist</b><span>${lists.length ? '&nbsp;' : 'Make your first one'}</span>`;
    lists.forEach((/** @type {UrielPlaylist} */ pl) => {
      const b = card('', () => openPlaylistDetail(pl.id));
      b.dataset.playlistId = pl.id;
      const cover = document.createElement('span');
      cover.className = 'home-pl-cover';
      renderPlaylistCover(cover, pl, 150);
      const n = (pl.tracks || []).length;
      b.append(cover);
      b.insertAdjacentHTML('beforeend', `<b>${escapeHtml(pl.name || 'Untitled')}</b><span data-i18n>${n} song${n === 1 ? '' : 's'}</span>${NOW_PLAYING_BARS}`);
    });
    markPlayingPlaylist();
  }

  // ---- which playlist is playing ----
  // The queue remembers the playlist it came from (state.queuePlaylistId, or state.queueLiked for Liked songs).
  // That playlist's row in Library and its card on Home get moving bars, and on its own page the Play button
  // becomes Pause / Play for it instead of starting it over.
  const NOW_PLAYING_BARS = '<span class="np-bars" aria-hidden="true"><i></i><i></i><i></i></span>';
  /** the open playlist is the one the queue came from, with a song of it loaded */
  const openPlaylistIsPlaying = () =>
    !!(state.currentTrack && state.queuePlaylistId && state.currentPlaylistId === state.queuePlaylistId);
  function markPlayingPlaylist() {
    const id = state.currentTrack ? state.queuePlaylistId || '' : '';
    const liked = !!(state.currentTrack && state.queueLiked);
    document.querySelectorAll('.playlist-item, .home-pl-card, .sb-pl').forEach((n) => {
      const item = /** @type {HTMLElement} */ (n);
      const on = item.dataset.liked === '1' ? liked : !!id && item.dataset.playlistId === id;
      item.classList.toggle('now-playing', on);
      if (on) item.setAttribute('aria-current', 'true');
      else item.removeAttribute('aria-current');
    });
    const btn = el.btnPlayPlaylist;
    if (btn) {
      const current = openPlaylistIsPlaying();
      const playing = current && !!state.isPlaying;
      btn.classList.toggle('now-playing', current);
      btn.classList.toggle('playing', playing);
      const label = T(playing ? 'Pause' : 'Play');
      btn.title = label;
      btn.setAttribute('aria-label', label);
    }
    // and the shuffle button shows the shuffle setting, like the player's (the sparkle is app/smartShuffle.js's)
    const shuffleBtn = document.getElementById('btn-shuffle-playlist');
    if (shuffleBtn) {
      shuffleBtn.classList.toggle('active', !!state.isShuffle);
      shuffleBtn.classList.toggle('smart', !!(state.isShuffle && state.smartShuffle));
      shuffleBtn.setAttribute('aria-pressed', String(!!state.isShuffle));
    }
  }
  window.addEventListener('uriel:queue-source', markPlayingPlaylist);
  window.addEventListener('uriel:modes', markPlayingPlaylist); // shuffle or smart shuffle turned on or off
  // body.is-playing follows play and pause (app/playback.js)
  let wasPlaying = document.body.classList.contains('is-playing');
  new MutationObserver(() => {
    const now = document.body.classList.contains('is-playing');
    if (now !== wasPlaying) { wasPlaying = now; markPlayingPlaylist(); }
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  // songs pinned to the sidebar (the song menu's Pin to sidebar), listed above the playlists
  const PINNED = 'uriel_pinned_songs';
  /** @returns {UrielTrack[]} */
  const pinnedSongs = () => { try { return JSON.parse(localStorage.getItem(PINNED) || '[]') || []; } catch (e) { return []; } };
  const isSongPinned = (/** @type {UrielTrack} */ t) => pinnedSongs().some((p) => isSameTrack(p, t));
  // pins the song, or unpins it if it was; true when it's pinned now
  function toggleSongPin(/** @type {UrielTrack} */ t) {
    const list = pinnedSongs();
    const at = list.findIndex((p) => isSameTrack(p, t));
    if (at >= 0) list.splice(at, 1);
    // without the app's own working fields (they start with _)
    else list.unshift(/** @type {UrielTrack} */ (Object.fromEntries(Object.entries(t).filter(([k]) => !k.startsWith('_')))));
    localStorage.setItem(PINNED, JSON.stringify(list.slice(0, 20)));
    renderPlaylistsList();
    return at < 0;
  }

  function renderPinnedSongs(/** @type {HTMLElement} */ list) {
    const pinned = pinnedSongs();
    pinned.forEach((t, i) => {
      const item = document.createElement('div');
      item.className = 'playlist-item pinned-song';
      if (state.currentTrack && isSameTrack(state.currentTrack, t)) item.classList.add('active');
      item.innerHTML = `
        <div class="playlist-item-thumb"><img src="${escapeHtml(getTrackThumbUrl(t) || '')}" alt="" loading="lazy" decoding="async"></div>
        <div class="playlist-item-info">
          <span class="playlist-item-name">${escapeHtml(t.title || '')}</span>
          <span class="playlist-item-count">${escapeHtml(t.artist || '')}</span>
        </div>
        <button class="btn-icon-pill pinned-song-unpin" type="button" title="${escapeHtml(T('Unpin'))}" aria-label="${escapeHtml(T('Unpin'))}">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 3h6l-1 7 3 3v2H7v-2l3-3-1-7z"/></svg>
        </button>`;
      item.addEventListener('click', (e) => {
        if (/** @type {HTMLElement} */ (e.target).closest('.pinned-song-unpin')) { toggleSongPin(t); return; }
        playTrack(t, pinned, i);
      });
      list.appendChild(item);
    });
  }

  // Liked songs (your favourites) as the Library's first row. It stays first unless Settings > Library > Let Liked
  // songs move is on; then it sits where it was dragged among the playlists (in their custom order only)
  const LIKED_POS = 'uriel_liked_pos';
  const likedPos = () => { const n = Number(localStorage.getItem(LIKED_POS)); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
  function likedRow() {
    const item = document.createElement('div');
    item.className = 'playlist-item liked-row';
    item.dataset.liked = '1';
    if (state.currentView === 'favorites') item.classList.add('active');
    const n = (state.favorites || []).length;
    const moves = likedMoves();
    item.innerHTML = `
      <div class="playlist-item-thumb liked-cover"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg></div>
      <div class="playlist-item-info">
        <span class="playlist-item-name">${escapeHtml(T('Liked songs'))}</span>
        <span class="playlist-item-count">${escapeHtml(moves ? '' : T('Pinned') + ' · ')}${n} ${escapeHtml(n === 1 ? T('song') : T('songs'))}</span>
      </div>
      ${NOW_PLAYING_BARS}
      ${moves ? '' : `<span class="liked-pin" role="img" title="${escapeHtml(T('Pinned to the top'))}" aria-label="${escapeHtml(T('Pinned to the top'))}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 3h6l-1 7 3 3v2H7v-2l3-3-1-7z"/></svg></span>`}`;
    if (moves && canReorder('playlists')) item.appendChild(dragGrip());
    item.addEventListener('click', () => switchView('favorites'));
    return item;
  }

  // wide windows: the sidebar lists Liked songs and your playlists under the nav (shown by desktop.css)
  const sidebarList = document.getElementById('sidebar-playlists-list');
  function renderSidebarPlaylists() {
    if (!sidebarList) return;
    sidebarList.innerHTML = '';
    const heart = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>';
    const row = (/** @type {string} */ name, /** @type {string} */ sub, /** @type {() => void} */ open) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sb-pl';
      b.innerHTML = `<span class="sb-pl-cover"></span><span class="sb-pl-text"><span class="sb-pl-name">${escapeHtml(name)}</span><span class="sb-pl-sub">${escapeHtml(sub)}</span></span>${NOW_PLAYING_BARS}`;
      b.addEventListener('click', open);
      return b;
    };
    const n = (state.favorites || []).length;
    const liked = row(T('Liked songs'), `${n} ${n === 1 ? T('song') : T('songs')}`, () => switchView('favorites'));
    liked.dataset.liked = '1';
    const cover = /** @type {HTMLElement} */ (liked.querySelector('.sb-pl-cover'));
    cover.classList.add('liked-cover');
    cover.innerHTML = heart;
    // pinned to the top of the list, as in the Library
    liked.insertAdjacentHTML('beforeend', '<svg class="sb-pl-pin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5M9 3h6l-1 7 3 3v2H7v-2l3-3-1-7z"/></svg>');
    sidebarList.appendChild(liked);
    sortedLibrary('playlists', state.playlists || []).forEach((/** @type {UrielPlaylist} */ pl) => {
      const k = (pl.tracks || []).length;
      const item = row(pl.name || 'untitled', `${k} ${k === 1 ? T('song') : T('songs')}`, () => openPlaylistDetail(pl.id));
      item.dataset.playlistId = pl.id;
      renderPlaylistCover(/** @type {HTMLElement} */ (item.querySelector('.sb-pl-cover')), pl, 36);
      sidebarList.appendChild(item);
    });
    markSidebarPlaylist();
  }
  // the row of the page on screen: Liked songs, or the open playlist
  function markSidebarPlaylist() {
    if (!sidebarList) return;
    sidebarList.querySelectorAll('.sb-pl').forEach((n) => {
      const b = /** @type {HTMLElement} */ (n);
      const on = b.dataset.liked ? state.currentView === 'favorites' : state.currentView === 'playlist-detail' && b.dataset.playlistId === state.currentPlaylistId;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
  }
  const sidebarNew = document.getElementById('btn-sidebar-new-playlist');
  if (sidebarNew) sidebarNew.addEventListener('click', () => { if (el.btnNewPlaylist) el.btnNewPlaylist.click(); });

  function renderPlaylistsList() {
    renderHomePlaylists();
    renderSidebarPlaylists();
    if (!el.playlistsList) return;
    el.playlistsList.innerHTML = '';
    const count = (state.playlists || []).length;
    const sub = document.getElementById('library-subtitle');
    if (sub) sub.textContent = `${count} ${count === 1 ? T('playlist') : T('playlists')}`;
    const liked = likedRow();
    // pinned to the top, or (moving on, custom order) where it was dragged to
    const likedAt = likedMoves() && getLibrarySort('playlists') === 'custom' ? Math.min(likedPos(), count) : 0;
    if (!likedAt) el.playlistsList.appendChild(liked);
    renderPinnedSongs(el.playlistsList);
    if (!count) {
      const emptyMsg = document.createElement('div');
      emptyMsg.className = 'playlists-empty-note';
      emptyMsg.style.cssText = 'padding: 24px 12px; text-align: center; color: var(--md-sys-color-on-surface-variant); font-size: calc(13px * var(--font-scale, 1));';
      emptyMsg.textContent = 'No playlists yet';
      emptyMsg.dataset.i18n = '';
      el.playlistsList.appendChild(emptyMsg);
      return;
    }
    sortedLibrary('playlists', state.playlists).forEach((/** @type {UrielPlaylist} */ pl, /** @type {number} */ i) => {
      if (likedAt && i === likedAt) el.playlistsList.appendChild(liked);
      const item = document.createElement('div');
      item.className = 'playlist-item';
      item.dataset.playlistId = pl.id;
      if (state.currentView === 'playlist-detail' && state.currentPlaylistId === pl.id) {
        item.classList.add('active');
      }

      const thumbEl = document.createElement('div');
      thumbEl.className = 'playlist-item-thumb';
      renderPlaylistCover(thumbEl, pl, 44);

      const infoEl = document.createElement('div');
      infoEl.className = 'playlist-item-info';
      const trackCount = (pl.tracks || []).length;
      infoEl.innerHTML = `
        <span class="playlist-item-name">${escapeHtml(pl.name || 'untitled')}</span>
        <span class="playlist-item-count" data-i18n>${trackCount} track${trackCount === 1 ? '' : 's'}</span>
      `;

      item.appendChild(thumbEl);
      item.appendChild(infoEl);
      item.insertAdjacentHTML('beforeend', NOW_PLAYING_BARS);
      if (canReorder('playlists')) item.appendChild(dragGrip());

      item.addEventListener('click', () => {
        openPlaylistDetail(pl.id);
      });
      el.playlistsList.appendChild(item);
    });
    if (likedAt >= count) el.playlistsList.appendChild(liked);
    markPlayingPlaylist();
  }

  function createPlaylist(/** @type {string} */ name, /** @type {UrielTrack[]} */ initialTracks = [], cover = '', { open = true } = {}) {
    if (!name || !name.trim()) return null;
    /** @type {UrielPlaylist} */
    const newPl = {
      id: 'pl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      name: name.trim(),
      tracks: Array.isArray(initialTracks)
        ? initialTracks.map(t => (t && typeof t.addedAt === 'number') ? t : stampAddedAt(t))
        : []
    };
    if (cover && typeof cover === 'string' && cover.trim()) {
      newPl.cover = cover.trim();
    }
    state.playlists.push(newPl);
    saveLibrary('playlists');
    renderPlaylistsList();
    if (open) openPlaylistDetail(newPl.id);
    return newPl;
  }

  // the open playlist's song list and its count, without the rest of the page (cover, colours, suggestions)
  function renderPlaylistTracks(/** @type {UrielPlaylist} */ pl) {
    const query = el.playlistSearchInput ? normalizeSearch(el.playlistSearchInput.value) : '';
    let filtered = sortTracksFor('playlist', pl.tracks);
    if (query) {
      filtered = filtered.filter((/** @type {UrielTrack} */ t) => matchesTrackQuery(t, query));
    }
    const downloadedOnly = !!plDownloadedChip && plDownloadedChip.classList.contains('active');
    if (downloadedOnly) {
      checkOffline(filtered);
      filtered = filtered.filter((/** @type {UrielTrack} */ t) => offlineState(t));
    }
    const totalSec = (pl.tracks || []).reduce((/** @type {number} */ acc, /** @type {UrielTrack} */ t) => acc + (t.duration || 0), 0);
    const durStr = totalSec > 0 ? ` • ${formatDuration(totalSec)}` : '';
    if (el.playlistDetailCount) el.playlistDetailCount.textContent = (query || downloadedOnly ? `${filtered.length} of ${pl.tracks.length} songs` : `${pl.tracks.length} songs`) + durStr;
    if (el.playlistTracksList) renderTracks(el.playlistTracksList, filtered, 'playlist');
    if (skippedSongs.renderHint) skippedSongs.renderHint(pl);
  }

  // only the songs that play without internet; drawn again as the answers about them come
  // (var: a playlist can open before this line has run)
  var plDownloadedChip = document.getElementById('playlist-downloaded-chip');
  if (plDownloadedChip) {
    const chip = plDownloadedChip;
    chip.addEventListener('click', () => {
      chip.setAttribute('aria-pressed', String(chip.classList.toggle('active')));
      const pl = state.playlists.find((/** @type {UrielPlaylist} */ p) => p.id === state.currentPlaylistId);
      if (pl) renderPlaylistTracks(pl);
    });
  }
  let offlineRedraw = 0;
  window.addEventListener('uriel:offline', () => {
    if (offlineRedraw || state.currentView !== 'playlist-detail' || !plDownloadedChip || !plDownloadedChip.classList.contains('active')) return;
    offlineRedraw = requestAnimationFrame(() => {
      offlineRedraw = 0;
      const pl = state.playlists.find((/** @type {UrielPlaylist} */ p) => p.id === state.currentPlaylistId);
      if (pl) renderPlaylistTracks(pl);
    });
  });

  function openPlaylistDetail(/** @type {string} */ playlistId) {
    const pl = state.playlists.find((/** @type {UrielPlaylist} */ p) => p.id === playlistId);
    if (!pl) return;
    // the page shares its scroll with the view it was opened from: opened from "Your playlists" low on the
    // home screen, it showed up halfway down its song list with the header out of sight
    const opening = state.currentView !== 'playlist-detail' || state.currentPlaylistId !== playlistId;
    if (opening) rememberView(() => openPlaylistDetail(playlistId));
    state.currentPlaylistId = playlistId;
    if (el.playlistDetailTitle) el.playlistDetailTitle.textContent = pl.name;
    const query = el.playlistSearchInput ? normalizeSearch(el.playlistSearchInput.value) : '';
    if (el.playlistSort) { el.playlistSort.value = getTrackSortMode('playlist'); syncSortDropdown('playlist'); }
    renderPlaylistDescription(pl);
    renderPlaylistDuplicateButton(pl);
    renderPlaylistSource(pl);
    const detailCover = document.getElementById('playlist-detail-cover');
    if (detailCover) renderPlaylistCover(detailCover, pl, 160);
    const coverSrc = (pl && pl.cover) ? pl.cover : ((pl.tracks && pl.tracks[0]) ? getTrackThumbUrl(pl.tracks[0]) : '');
    const plHeroFx = document.getElementById('playlist-hero-fx');
    if (plHeroFx) {
      plHeroFx.style.backgroundImage = coverSrc ? `url("${coverSrc}")` : '';
    }
    const headerEl = /** @type {HTMLElement} */ (document.querySelector('.playlist-detail-header'));
    if (headerEl) {
      if (coverSrc) {
        getCoverDominantColors(coverSrc).then((/** @type {string[]} */ [domColor]) => {
          if (state.currentPlaylistId === playlistId) {
            headerEl.style.setProperty('--playlist-accent-color', domColor);
            document.documentElement.style.setProperty('--playlist-accent-color', domColor);
          }
        });
      } else {
        headerEl.style.removeProperty('--playlist-accent-color');
        document.documentElement.style.removeProperty('--playlist-accent-color');
      }
    }
    if (opening) { const main = document.querySelector('.main-content'); if (main) main.scrollTop = 0; }
    renderPlaylistTracks(pl);
    if (!query) showRecommendations('playlist', pl);
    switchView('playlist-detail');
    renderPlaylistsList();
    refreshPlaylistDownloads(pl);
  }

  if (el.playlistSort) {
    el.playlistSort.addEventListener('change', () => {
      setTrackSortMode('playlist', el.playlistSort.value);
      if (state.currentPlaylistId) openPlaylistDetail(state.currentPlaylistId);
    });
    el.playlistSort.value = getTrackSortMode('playlist');
    setupSortDropdown('playlist', el.playlistSort);
  }

  // A playlist's description, written right on the page ("Add a description..."); it goes wherever the
  // playlist goes (sync, share links keep to name and songs)
  const playlistDescEl = document.getElementById('playlist-detail-desc');
  // "From Spotify · imported 3 Nov" on a playlist made from a link, with Sync (app/imports.js)
  /** @type {Record<string, string>} */
  const SOURCE_NAMES = { spotify: 'Spotify', apple: 'Apple Music', yandex: 'Yandex Music', youtube: 'YouTube', ytmusic: 'YouTube Music', soundcloud: 'SoundCloud' };
  function renderPlaylistSource(/** @type {UrielPlaylist} */ pl) {
    const box = document.getElementById('playlist-source');
    const text = document.getElementById('playlist-source-text');
    if (!box || !text) return;
    const src = pl && pl.source;
    box.hidden = !(src && src.url);
    if (!src || !src.url) return;
    const day = new Date(src.at || Date.now()).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    text.textContent = Tf('From {0} · synced {1}', SOURCE_NAMES[src.kind] || src.kind, day);
  }
  const btnSyncPlaylist = document.getElementById('btn-sync-playlist');
  if (btnSyncPlaylist) btnSyncPlaylist.addEventListener('click', () => {
    const pl = state.playlists.find((/** @type {UrielPlaylist} */ p) => p.id === state.currentPlaylistId);
    if (pl) syncPlaylistFromSource(pl);
  });

  function renderPlaylistDescription(/** @type {UrielPlaylist} */ pl) {
    const desc = document.getElementById('playlist-detail-desc');
    if (!desc || document.activeElement === desc) return;
    desc.textContent = (pl && pl.description) || '';
  }
  if (playlistDescEl) {
    try { playlistDescEl.contentEditable = 'plaintext-only'; } catch (e) {}
    if (playlistDescEl.contentEditable !== 'plaintext-only') playlistDescEl.contentEditable = 'true';
    playlistDescEl.spellcheck = false;
    playlistDescEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); playlistDescEl.blur(); }
      if (e.key === 'Escape') {
        const pl = state.playlists.find((/** @type {UrielPlaylist} */ p) => p.id === state.currentPlaylistId);
        playlistDescEl.textContent = (pl && pl.description) || '';
        playlistDescEl.blur();
      }
      e.stopPropagation();
    });
    playlistDescEl.addEventListener('blur', () => {
      const pl = state.playlists.find((/** @type {UrielPlaylist} */ p) => p.id === state.currentPlaylistId);
      if (!pl) return;
      const next = playlistDescEl.textContent.replace(/\s+\n/g, '\n').trim().slice(0, 300);
      if ((pl.description || '') !== next) {
        if (next) pl.description = next;
        else delete pl.description;
        saveLibrary('playlists');
      }
      playlistDescEl.textContent = pl.description || '';
    });
  }
  // Play starts the playlist the way the shuffle button is set, like Spotify: in the order shown, shuffled from a
  // random song, or shuffled with songs like the playlist's mixed in (smart shuffle, app/smartShuffle.js)
  function playOpenPlaylist() {
    const pl = state.playlists.find((/** @type {UrielPlaylist} */ p) => p.id === state.currentPlaylistId);
    if (!pl || !pl.tracks || !pl.tracks.length) return;
    const list = sortTracksFor('playlist', pl.tracks);
    const shuffle = !!state.isShuffle;
    const i = shuffle ? Math.floor(Math.random() * list.length) : 0;
    playTrack(list[i], list, i, 'playlist');
  }
  // Share: the playlist goes inside a link (share-link.js) that opens in the web player or in Uriel
  async function sharePlaylist(/** @type {{ name: string, tracks: UrielTrack[] } | undefined} */ pl) {
    const S = window.UrielShare;
    if (!pl || !S) return;
    let link, count;
    try { const r = await S.encode({ name: pl.name, tracks: pl.tracks || [] }); link = S.webLink(r.payload); count = r.count; } catch (e) { showToast(Tm("Couldn't make a link for this playlist"), 'error'); return; }
    if (!count) { showToast(Tm("Songs from your own files can't be shared, and this playlist has nothing else"), 'info'); return; }
    const skipped = (pl.tracks || []).length - count;
    const note = skipped > 0 ? ` (${skipped === 1 ? T('1 song from your own files left out') : Tf('{0} songs from your own files left out', skipped)})` : '';
    if (window.electronAPI && window.electronAPI.shareText) { // phones: the share sheet
      const r = await window.electronAPI.shareText(pl.name, `${pl.name} on Uriel 🎧 ${link}`);
      if (r === 'copied') showToast(Tm('Link copied{0}', note), 'success');
      else if (r === 'shared' && note) showToast(Tm('Shared{0}', note), 'info');
      else if (r === 'failed') showToast(Tm("Couldn't share the link"), 'error');
      return;
    }
    try {
      await navigator.clipboard.writeText(link);
      showToast(Tm('Link copied. Anyone can open it in the browser or in Uriel{0}', note), 'success');
    } catch (e) { window.prompt(T('Copy this link'), link); }
  }
  // ---- the playlist's "More" menu: the things Spotify keeps behind its ⋯ ----
  function queuePlaylist(/** @type {UrielPlaylist} */ pl, /** @type {boolean} */ next) {
    const tracks = (pl.tracks || []).filter((/** @type {UrielTrack} */ t) => !isBlocked(t));
    if (!tracks.length) { showToast(Tm('This playlist is empty'), 'info'); return; }
    // nothing playing yet: the playlist simply starts
    if (!state.queue.length || state.queueIndex < 0) { playTrack(tracks[0], tracks.slice(), 0, 'playlist'); return; }
    if (next) queuePlayNext(tracks);
    else { state.queue.push(...tracks); updateQueueBadge(); }
    window.dispatchEvent(new Event('uriel:queue'));
    showToast(next ? Tm('{0} songs play next', tracks.length) : Tm('{0} songs added to the queue', tracks.length), 'success');
  }
  function duplicatePlaylist(/** @type {UrielPlaylist} */ pl) {
    const taken = new Set(state.playlists.map((/** @type {UrielPlaylist} */ p) => p.name));
    let name = Tf('{0} (copy)', pl.name);
    for (let n = 2; taken.has(name); n++) name = Tf('{0} (copy {1})', pl.name, n);
    const copy = { ...pl, id: 'pl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), name, tracks: (pl.tracks || []).map((/** @type {UrielTrack} */ t) => ({ ...t })) };
    state.playlists.push(copy);
    saveLibrary('playlists');
    window.dispatchEvent(new Event('uriel:library'));
    renderPlaylistsList();
    openPlaylistDetail(copy.id);
    showToast(Tm('Made "{0}"', name), 'success');
  }
  const btnPlaylistMore = document.getElementById('btn-playlist-more');
  if (btnPlaylistMore) btnPlaylistMore.addEventListener('click', (e) => {
    e.stopPropagation();
    const pl = state.playlists.find((/** @type {UrielPlaylist} */ p) => p.id === state.currentPlaylistId);
    if (!pl) return;
    const click = (/** @type {string} */ id) => () => { const b = document.getElementById(id); if (b) b.click(); };
    const r = btnPlaylistMore.getBoundingClientRect();
    showActionMenu(r.left, r.bottom + 6, [
      { label: 'Play next', run: () => queuePlaylist(pl, true) },
      { label: 'Add to queue', run: () => queuePlaylist(pl, false) },
      ...(songRadioEnabled() && (pl.tracks || []).length ? [{ label: 'Start radio', run: () => startSongRadio((pl.tracks || []).slice(0, 5)) }] : []),
      { label: 'Edit details', run: click('btn-rename-playlist') },
      ...((pl.tracks || []).length ? [{ label: 'Check matches', run: () => checkPlaylistMatches(pl) }] : []),
      ...((pl.tracks || []).length ? [{ label: 'Review skipped songs', run: () => skippedSongs.review(pl) }] : []),
      { label: 'Duplicate', run: () => duplicatePlaylist(pl) },
      { label: 'Share…', run: () => sharePlaylist(pl) },
      { label: 'Export as file', run: click('btn-export-playlist') },
      { label: 'Delete playlist', danger: true, run: click('btn-delete-playlist') },
    ], r.top - 6);
  });

  // ---- which of a playlist's songs are already on this device ----
  // Songs from your own files always are; the others count when they're in the Downloads folder (what "Download
  // all" skips). Shown under the title ("12 of 40 downloaded") and on the Download button ("Download 28 more").
  let playlistDownloadsFor = '';
  async function refreshPlaylistDownloads(/** @type {UrielPlaylist | undefined} */ pl) {
    const stateEl = document.getElementById('playlist-download-state');
    const label = document.getElementById('btn-download-playlist-label');
    if (!pl || !stateEl) return;
    const id = pl.id;
    playlistDownloadsFor = id;
    const all = pl.tracks || [];
    const online = all.filter((/** @type {UrielTrack} */ t) => t.platform !== 'local');
    let present;
    try { present = online.length ? await downloadedInFolder(online) : []; } catch (e) { present = null; }
    if (playlistDownloadsFor !== id || state.currentPlaylistId !== id) return;
    if (!present) { stateEl.hidden = true; if (label) label.textContent = T('Download all'); return; }
    const have = present.filter(Boolean).length + (all.length - online.length);
    // the arrows on the rows agree with the count
    online.forEach((/** @type {UrielTrack} */ t, /** @type {number} */ i) => { if (present[i]) offlineChanged(t, true); });
    stateEl.hidden = !all.length || !have;
    stateEl.textContent = have >= all.length ? T('All downloaded') : Tf('{0} of {1} downloaded', have, all.length);
    stateEl.classList.toggle('complete', have >= all.length);
    if (label) label.textContent = have >= all.length && all.length ? T('Downloaded') : (have ? Tf('Download {0} more', all.length - have) : T('Download all'));
  }

  const btnSharePlaylist = document.getElementById('btn-share-playlist');
  if (btnSharePlaylist) btnSharePlaylist.addEventListener('click', () => sharePlaylist(state.playlists.find((/** @type {UrielPlaylist} */ p) => p.id === state.currentPlaylistId)));

  // a playlist someone shared: from a uriel://playlist link, the search bar or the link importer
  let importingShare = '';
  async function importSharedPlaylist(/** @type {string} */ text) {
    const S = window.UrielShare;
    const payload = S ? S.payloadFrom(text) : '';
    if (!payload) return false;
    if (importingShare === payload) return true;
    importingShare = payload;
    try {
      const { name, tracks } = await S.decode(payload);
      if (!tracks.length) { showToast(Tm('That playlist link has no songs Uriel can play'), 'info'); return true; }
      // short links carry only YouTube ids: look up titles and artists first
      if (tracks.some((/** @type {UrielTrack} */ t) => t.needsInfo)) { showToast(Tm('Adding "{0}"…', name), 'info'); await S.fillInfo(tracks); }
      const key = (/** @type {UrielTrack[]} */ list) => list.map((/** @type {UrielTrack} */ t) => `${t.platform}:${t.id}`).join('|');
      const same = state.playlists.find((/** @type {UrielPlaylist} */ p) => p.name === name && key(p.tracks || []) === key(tracks));
      if (same) { openPlaylistDetail(same.id); showToast(Tm('You already have "{0}"', name), 'info'); return true; }
      const taken = new Set(state.playlists.map((/** @type {UrielPlaylist} */ p) => p.name));
      let finalName = name;
      for (let i = 2; taken.has(finalName); i++) finalName = `${name} (${i})`;
      createPlaylist(finalName, tracks);
      showToast(tracks.length === 1 ? Tm('Added "{0}" (1 song)', finalName) : Tm('Added "{0}" ({1} songs)', finalName, tracks.length), 'success');
    } catch (e) {
      showToast(Tm("That playlist link didn't work. It may have been cut off, so ask for it again"), 'error');
    } finally {
      setTimeout(() => { if (importingShare === payload) importingShare = ''; }, 3000);
    }
    return true;
  }
  window.addEventListener('uriel:deeplink', (e) => { const d = /** @type {CustomEvent} */ (e).detail; if (/^(?:uriel|muriel):\/\/playlist/i.test(String(d || ''))) importSharedPlaylist(d); });

  // the playlist already playing pauses and goes on; any other one starts from the top
  if (el.btnPlayPlaylist) el.btnPlayPlaylist.addEventListener('click', () => {
    if (openPlaylistIsPlaying()) togglePlayPause();
    else playOpenPlaylist();
  });
  // the shuffle button is the player's: off, shuffle, smart shuffle, off. It plays nothing by itself; Play does.
  const btnShufflePlaylist = document.getElementById('btn-shuffle-playlist');
  // the setting itself: a Home row playing in order stays in order (the player's button shuffles that)
  if (btnShufflePlaylist) btnShufflePlaylist.addEventListener('click', () => cycleShuffle(true));

  // puts the songs that aren't favourites yet at the top, in their order. One index of the favourites for all
  // of them: asking isFavoriteSong after each add built it again per song.
  function addFavorites(/** @type {UrielTrack[]} */ tracks) {
    const index = favoriteIndex(state.favorites);
    const fresh = dedupeFavoriteTracks(tracks.filter((t) => t && !index.has(t)));
    state.favorites.unshift(...fresh.map(stampAddedAt));
    return fresh.length;
  }

  (function setupFavAllPlaylist() {
    const btn = document.getElementById('btn-fav-all-playlist');
    if (!btn) return;
    btn.addEventListener('click', () => {
      const pl = state.playlists.find((/** @type {UrielPlaylist} */ p) => p.id === state.currentPlaylistId);
      if (!pl || !pl.tracks) return;
      const added = addFavorites(pl.tracks);
      saveLibrary('favorites');
      updateFavoritesBadge();
      updateFavoriteIcon();
      btn.title = Tf('{0} added to favorites', added);
      const old = btn.style.color;
      btn.style.color = '#ff6b8a';
      setTimeout(() => { btn.style.color = old; btn.title = T('Add all to favorites'); }, 2500);
    });
  })();

  (function setupPlaylistRename() {
    const btn = document.getElementById('btn-rename-playlist');
    const titleEl = document.getElementById('playlist-detail-title');
    if (!btn || !titleEl) return;
    btn.addEventListener('click', () => {
      const pl = state.playlists.find((/** @type {UrielPlaylist} */ p) => p.id === state.currentPlaylistId);
      if (!pl || titleEl.querySelector('input')) return;
      const input = document.createElement('input');
      input.type = 'text';
      input.value = pl.name || '';
      input.style.cssText = 'font:inherit;color:inherit;background:rgba(255,255,255,0.1);border:1px solid rgba(255,255,255,0.4);border-radius:12px;padding:2px 12px;width:100%;max-width:600px;outline:none;';
      titleEl.textContent = '';
      titleEl.appendChild(input);
      input.focus();
      input.select();
      let done = false;
      const finish = (/** @type {boolean} */ save) => {
        if (done) return;
        done = true;
        const newName = input.value.trim();
        if (save && newName) {
          pl.name = newName;
          saveLibrary('playlists');
        }
        titleEl.textContent = pl.name;
        renderPlaylistsList();
      };
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
      });
      input.addEventListener('blur', () => finish(true));
    });
  })();

  (function setupMultiSelectControls() {
    const on = (/** @type {string} */ id, /** @type {() => void} */ fn) => { const b = document.getElementById(id); if (b) b.addEventListener('click', fn); };
    on('btn-select-playlist', () => startMultiSelect('playlist'));
    on('btn-select-favorites', () => startMultiSelect('favorites'));
    on('multi-select-done', () => exitMultiSelect());
    on('multi-select-all', () => {
      const all = multiSelectSourceTracks();
      const allSelected = all.length > 0 && all.every((/** @type {UrielTrack} */ t) => multiSel.tracks.has(getTrackCanonicalId(t)));
      multiSel.tracks.clear();
      if (!allSelected) all.forEach((/** @type {UrielTrack} */ t) => multiSel.tracks.set(getTrackCanonicalId(t), t));
      updateMultiSelectBar();
      rerenderMultiSelectView();
    });
    on('multi-select-fav', () => {
      const added = addFavorites(Array.from(multiSel.tracks.values()));
      saveLibrary('favorites');
      updateFavoritesBadge();
      updateFavoriteIcon();
      showToast(!added ? Tm('Already in favorites') : added === 1 ? Tm('Added 1 song to favorites') : Tm('Added {0} songs to favorites', added), added ? 'success' : 'info');
    });
    on('multi-select-radio', () => {
      const picked = Array.from(multiSel.tracks.values());
      if (!picked.length) return;
      if (picked.length > 5) showToast(Tm('Radio uses the first 5 selected songs'), 'info');
      exitMultiSelect();
      startSongRadio(picked);
    });
    on('multi-select-add', () => {
      const picked = Array.from(multiSel.tracks.values());
      if (picked.length) openAddToPlaylistModal(null, picked);
    });
    on('multi-select-remove', () => {
      const n = multiSel.tracks.size;
      if (!n) return;
      const picked = new Set(multiSel.tracks.keys());
      const text = n === 1 ? Tm('Removed 1 song') : Tm('Removed {0} songs', n);
      if (multiSel.context === 'favorites') {
        const removed = takeOut(state.favorites, (t) => picked.has(getTrackCanonicalId(t)));
        const favoritesChanged = () => {
          saveLibrary('favorites');
          updateFavoritesBadge();
          updateFavoriteIcon();
        };
        favoritesChanged();
        showUndoToast(text, () => {
          removed.forEach(([i, t]) => state.favorites.splice(Math.min(i, state.favorites.length), 0, t));
          favoritesChanged();
          if (state.currentView === 'favorites') renderFavoritesView();
        });
      } else {
        const pl = state.playlists.find((/** @type {UrielPlaylist} */ p) => p.id === state.currentPlaylistId);
        if (pl) {
          const removed = takeOut(pl.tracks, (t) => picked.has(getTrackCanonicalId(t)));
          saveLibrary('playlists');
          renderPlaylistsList();
          showUndoToast(text, () => putBack(pl, removed));
        }
      }
      multiSel.tracks.clear();
      updateMultiSelectBar();
      rerenderMultiSelectView();
    });
  })();

  // takes the row's song object: a playlist can hold the same song twice, and removing one copy took all of them
  function removeTrackFromCurrentPlaylist(/** @type {UrielTrack} */ track) {
    const pl = state.playlists.find((/** @type {UrielPlaylist} */ p) => p.id === state.currentPlaylistId);
    if (!pl) return;
    const at = pl.tracks.indexOf(track);
    const removed = takeOut(pl.tracks, at >= 0 ? (t) => t === track : (t) => isSameTrack(t, track), at >= 0);
    playlistSongsChanged(pl);
    showUndoToast(Tm('Removed from "{0}"', pl.name), () => putBack(pl, removed));
  }

  // takes the songs that match out of a list in place, and says where each one was, for Undo
  function takeOut(/** @type {UrielTrack[]} */ list, /** @type {(t: UrielTrack) => boolean} */ match, onlyFirst = false) {
    /** @type {[number, UrielTrack][]} */
    const removed = [];
    for (let i = 0; i < list.length; i++) {
      if (!match(list[i])) continue;
      removed.push([i, list[i]]);
      if (onlyFirst) break;
    }
    for (let k = removed.length - 1; k >= 0; k--) list.splice(removed[k][0], 1);
    return removed;
  }
  function putBack(/** @type {UrielPlaylist} */ pl, /** @type {[number, UrielTrack][]} */ removed) {
    removed.forEach(([i, t]) => pl.tracks.splice(Math.min(i, pl.tracks.length), 0, t));
    playlistSongsChanged(pl);
  }
  // only the list is drawn again, where it was scrolled to: opening the whole playlist again redid its cover
  // colours and suggestions for one song
  function playlistSongsChanged(/** @type {UrielPlaylist} */ pl) {
    saveLibrary('playlists');
    if (state.currentView === 'playlist-detail' && state.currentPlaylistId === pl.id) renderPlaylistTracks(pl);
    renderPlaylistsList();
  }

  function deleteCurrentPlaylist() {
    if (!state.currentPlaylistId) return;
    state.playlists = state.playlists.filter((/** @type {UrielPlaylist} */ p) => p.id !== state.currentPlaylistId);
    saveLibrary('playlists');
    state.currentPlaylistId = null;
    renderPlaylistsList();
    switchView('discover');
  }

  /** @type {UrielTrack | null} */
  let trackToAddToPlaylist = null;
  /** @type {UrielTrack[] | null} */
  let manyToAddToPlaylist = null;
  // tracks waiting for the playlist that "New playlist" in the add dialog is about to create
  /** @type {UrielTrack[] | null} */
  let tracksForNewPlaylist = null;
  function openAddToPlaylistModal(/** @type {UrielTrack | null} */ track, /** @type {UrielTrack[] | null} */ many = null) {
    trackToAddToPlaylist = track;
    manyToAddToPlaylist = many;
    if (!el.playlistPickList) return;

    const trackPreviewEl = document.getElementById('add-playlist-track-preview');
    if (trackPreviewEl) {
      if (track) {
        const thumb = getTrackThumbUrl(track) || '';
        trackPreviewEl.innerHTML = '';
        if (thumb) {
          const previewImg = document.createElement('img');
          previewImg.className = 'add-playlist-track-preview-thumb';
          previewImg.src = thumb;
          previewImg.alt = '';
          previewImg.style.width = '40px';
          previewImg.style.height = '40px';
          previewImg.style.flex = '0 0 40px';
          previewImg.onerror = () => { previewImg.style.visibility = 'hidden'; };
          trackPreviewEl.appendChild(previewImg);
        } else {
          const previewPlaceholder = document.createElement('div');
          previewPlaceholder.className = 'add-playlist-track-preview-thumb';
          previewPlaceholder.style.width = '40px';
          previewPlaceholder.style.height = '40px';
          previewPlaceholder.style.flex = '0 0 40px';
          previewPlaceholder.style.display = 'flex';
          previewPlaceholder.style.alignItems = 'center';
          previewPlaceholder.style.justifyContent = 'center';
          previewPlaceholder.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>';
          trackPreviewEl.appendChild(previewPlaceholder);
        }

        const previewInfo = document.createElement('div');
        previewInfo.className = 'add-playlist-track-preview-info';

        const previewTitle = document.createElement('span');
        previewTitle.className = 'add-playlist-track-preview-title';
        previewTitle.textContent = track.title || 'untitled';

        const previewArtist = document.createElement('span');
        previewArtist.className = 'add-playlist-track-preview-artist';
        previewArtist.textContent = track.artist || 'unknown artist';

        previewInfo.appendChild(previewTitle);
        previewInfo.appendChild(previewArtist);
        trackPreviewEl.appendChild(previewInfo);
        trackPreviewEl.style.display = 'flex';
      } else {
        trackPreviewEl.style.display = 'none';
        trackPreviewEl.innerHTML = '';
      }
    }

    el.playlistPickList.innerHTML = '';
    if (state.playlists.length === 0) {
      el.playlistPickList.innerHTML = '<div class="empty-hint" data-i18n style="padding: 24px 0; text-align: center; color: var(--md-sys-color-outline);">No playlists yet. Create one first.</div>';
    } else {
      state.playlists.forEach((/** @type {UrielPlaylist} */ pl, /** @type {number} */ idx) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'playlist-pick-item';
        item.style.animationDelay = `${idx * 25}ms`;

        const isAlreadyAdded = many
          ? many.length > 0 && many.every((/** @type {UrielTrack} */ m) => (pl.tracks || []).some((/** @type {UrielTrack} */ t) => t.id === m.id))
          : track && (pl.tracks || []).some((/** @type {UrielTrack} */ t) => t.id === track.id);
        if (isAlreadyAdded) item.classList.add('already-added');

        const thumbEl = document.createElement('div');
        thumbEl.className = 'playlist-pick-thumb';
        thumbEl.style.width = '44px';
        thumbEl.style.height = '44px';
        thumbEl.style.flex = '0 0 44px';
        renderPlaylistCover(thumbEl, pl, 44);
        const coverImg = thumbEl.querySelector('img');
        if (coverImg) {
          coverImg.style.width = '44px';
          coverImg.style.height = '44px';
          coverImg.style.objectFit = 'cover';
        }

        const infoEl = document.createElement('div');
        infoEl.className = 'playlist-pick-info';
        const trackCount = (pl.tracks || []).length;

        const nameEl = document.createElement('span');
        nameEl.className = 'playlist-pick-name';
        nameEl.textContent = pl.name || 'untitled';

        const countEl = document.createElement('span');
        countEl.className = 'playlist-pick-count';
        countEl.textContent = `${trackCount} song${trackCount === 1 ? '' : 's'}`;
        countEl.dataset.i18n = '';

        infoEl.appendChild(nameEl);
        infoEl.appendChild(countEl);

        const actionEl = document.createElement('div');
        if (isAlreadyAdded) {
          actionEl.className = 'playlist-pick-badge in-playlist';
          actionEl.innerHTML = `
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>
            Added
          `;
        } else {
          actionEl.className = 'playlist-pick-action-btn';
          actionEl.innerHTML = `
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
          `;
        }

        item.appendChild(thumbEl);
        item.appendChild(infoEl);
        item.appendChild(actionEl);

        item.addEventListener('click', () => {
          if (many) {
            const fresh = many.filter((/** @type {UrielTrack} */ m) => !pl.tracks.some((/** @type {UrielTrack} */ t) => t.id === m.id));
            fresh.forEach((/** @type {UrielTrack} */ m) => pl.tracks.push(stampAddedAt(m)));
            if (fresh.length) {
              saveLibrary('playlists');
              renderPlaylistsList();
            }
            showToast(!fresh.length ? Tm('Already in "{0}"', pl.name) : fresh.length === 1 ? Tm('Added 1 song to "{0}"', pl.name) : Tm('Added {0} songs to "{1}"', fresh.length, pl.name), fresh.length ? 'success' : 'info');
          } else if (track) {
            if (!pl.tracks.some((/** @type {UrielTrack} */ t) => t.id === track.id)) {
              pl.tracks.push(stampAddedAt(track));
              saveLibrary('playlists');
              renderPlaylistsList();
              showToast(Tm('Added to "{0}"', pl.name), 'success');
            } else {
              showToast(Tm('Already in "{0}"', pl.name), 'info');
            }
          }
          if (el.addToPlaylistModal) closeModal(el.addToPlaylistModal);
        });

        el.playlistPickList.appendChild(item);
      });
    }
    if (el.addToPlaylistModal) openModal(el.addToPlaylistModal);
  }

  if (el.playlistSearchInput) {
    let playlistFilterTimer = 0;
    el.playlistSearchInput.addEventListener('input', () => {
      clearTimeout(playlistFilterTimer);
      playlistFilterTimer = window.setTimeout(() => { if (state.currentPlaylistId) openPlaylistDetail(state.currentPlaylistId); }, 120);
    });
  }
  if (el.btnBackPlaylists) el.btnBackPlaylists.addEventListener('click', () => goBack());

  const deletePlaylistModal = document.getElementById('delete-playlist-modal');
  const deletePlaylistMsg = document.getElementById('delete-playlist-msg');
  const btnCancelDeletePlaylist = document.getElementById('btn-cancel-delete-playlist');
  const btnConfirmDeletePlaylist = document.getElementById('btn-confirm-delete-playlist');

  if (el.btnDeletePlaylist) {
    el.btnDeletePlaylist.addEventListener('click', () => {
      const pl = state.playlists.find((/** @type {UrielPlaylist} */ p) => p.id === state.currentPlaylistId);
      if (!pl) return;
      if (deletePlaylistMsg) I18N.text(deletePlaylistMsg, 'Delete playlist "{0}"? This action cannot be undone.', pl.name);
      if (deletePlaylistModal) openModal(deletePlaylistModal);
    });
  }

  if (btnCancelDeletePlaylist && deletePlaylistModal) {
    btnCancelDeletePlaylist.addEventListener('click', () => {
      closeModal(deletePlaylistModal);
    });
  }

  if (btnConfirmDeletePlaylist && deletePlaylistModal) {
    btnConfirmDeletePlaylist.addEventListener('click', () => {
      deleteCurrentPlaylist();
      closeModal(deletePlaylistModal);
      showToast(Tm('Playlist deleted'));
    });
  }

  // "Or import one" (the service buttons under Create) only when making an empty playlist
  const showCreateImportBar = (/** @type {boolean} */ on) => { const bar = el.createPlaylistModal && el.createPlaylistModal.querySelector('.cpm-import-bar'); if (bar) bar.classList.toggle('hidden', !on); };

  if (el.btnNewPlaylist) {
    el.btnNewPlaylist.addEventListener('click', () => {
      tracksForNewPlaylist = null;
      if (el.newPlaylistInput) el.newPlaylistInput.value = '';
      showCreateImportBar(true);
      if (el.createPlaylistModal) openModal(el.createPlaylistModal);
      if (el.newPlaylistInput) el.newPlaylistInput.focus();
    });
  }

  if (el.btnCancelNewPlaylist) {
    el.btnCancelNewPlaylist.addEventListener('click', () => {
      tracksForNewPlaylist = null;
      if (el.createPlaylistModal) closeModal(el.createPlaylistModal);
    });
  }

  if (el.btnConfirmNewPlaylist) {
    el.btnConfirmNewPlaylist.addEventListener('click', () => {
      const name = el.newPlaylistInput ? el.newPlaylistInput.value : '';
      if (!name.trim()) return;
      const pending = tracksForNewPlaylist;
      tracksForNewPlaylist = null;
      if (pending && pending.length) {
        // made from the add dialog: put the song(s) in and stay where the user was
        const seen = new Set();
        const pl = createPlaylist(name, pending.filter((/** @type {UrielTrack} */ t) => t && t.id && !seen.has(t.id) && seen.add(t.id)), '', { open: false });
        if (pl) showToast(pl.tracks.length === 1 ? Tm('Added to "{0}"', pl.name) : Tm('Added {0} songs to "{1}"', pl.tracks.length, pl.name), 'success');
      } else {
        createPlaylist(name);
      }
      if (el.createPlaylistModal) closeModal(el.createPlaylistModal);
    });
  }

  if (el.newPlaylistInput) {
    el.newPlaylistInput.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
      if (e.key === 'Enter' && el.btnConfirmNewPlaylist) el.btnConfirmNewPlaylist.click();
      if (e.key === 'Escape' && el.btnCancelNewPlaylist) el.btnCancelNewPlaylist.click();
    });
  }

  if (el.btnCancelAddPlaylist) {
    el.btnCancelAddPlaylist.addEventListener('click', () => {
      if (el.addToPlaylistModal) closeModal(el.addToPlaylistModal);
    });
  }

  const btnCloseAddPlaylist = document.getElementById('btn-close-add-playlist-modal');
  if (btnCloseAddPlaylist) {
    btnCloseAddPlaylist.addEventListener('click', () => {
      if (el.addToPlaylistModal) closeModal(el.addToPlaylistModal);
    });
  }

  const btnCreatePlFromAdd = document.getElementById('btn-create-pl-from-add-modal');
  if (btnCreatePlFromAdd) {
    btnCreatePlFromAdd.addEventListener('click', () => {
      tracksForNewPlaylist = manyToAddToPlaylist ? manyToAddToPlaylist.slice() : (trackToAddToPlaylist ? [trackToAddToPlaylist] : null);
      if (el.addToPlaylistModal) closeModal(el.addToPlaylistModal);
      if (el.createPlaylistModal) {
        if (el.newPlaylistInput) el.newPlaylistInput.value = '';
        showCreateImportBar(false);
        openModal(el.createPlaylistModal);
        if (el.newPlaylistInput) el.newPlaylistInput.focus();
      }
    });
  }

  /** @type {UrielPlaylistsPart} */
  const api = { markSidebarPlaylist, isSongPinned, toggleSongPin, renderPlaylistCover, renderPlaylistsList, createPlaylist, openPlaylistDetail, sharePlaylist, refreshPlaylistDownloads, importSharedPlaylist, removeTrackFromCurrentPlaylist, deleteCurrentPlaylist, openAddToPlaylistModal, playlistSongsChanged };
  Object.assign(out, api);
};
