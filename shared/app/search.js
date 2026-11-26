// @ts-check
// The search results page: songs from the chosen source, with the artist and albums that match above them, and a
// shared playlist link opened when one is pasted in. Part of app.js, which calls this once as it starts.
window.UrielApp = window.UrielApp || {};
/** @param {UrielAppDeps} deps @param {UrielSearchPart} out */
window.UrielApp.search = function ({ T, Tm, bindHorizontalWheel, el, escapeHtml, fetchArtistCardForSearch, getAdv, getTrackThumbUrl, importSharedPlaylist, openAlbum, playTrack, renderTracks, showToast, state, switchView, syncHomeAmbientVisibility, updateRowFade }, out) {
  async function fetchAlbumsForSearch(/** @type {string} */ query, /** @type {number} */ token) {
    let container = document.getElementById('search-albums-container');
    if (!container) {
      const artistContainer = document.getElementById('search-artist-card-container');
      if (artistContainer && artistContainer.parentNode) {
        container = document.createElement('div');
        container.id = 'search-albums-container';
        artistContainer.parentNode.insertBefore(container, artistContainer.nextSibling);
      }
    }
    if (!container) return;

    try {
      const res = await fetch(`http://127.0.0.1:${state.serverPort}/api/albums/search?q=${encodeURIComponent(query)}`);
      const data = await res.json();
      if (state.searchToken !== token) return;
      if (!data || !data.success || !Array.isArray(data.albums) || data.albums.length === 0) {
        container.innerHTML = '';
        return;
      }

      const albums = data.albums;
      container.innerHTML = `
        <div class="search-albums-section">
          <div class="section-sub-header">
            <h3 data-i18n>Albums</h3>
          </div>
          <div class="search-albums-row">
            ${albums.map((/** @type {UrielAlbum} */ album) => {
              const sub = album.year ? `${escapeHtml(album.artist)} · ${escapeHtml(album.year)}` : escapeHtml(album.artist || '');
              return `
                <div class="search-album-card" role="button" tabindex="0">
                  <img class="search-album-cover" src="${escapeHtml(album.cover || '')}" alt="${escapeHtml(album.title)}" loading="lazy" />
                  <div class="search-album-info">
                    <span class="search-album-title" title="${escapeHtml(album.title)}">${escapeHtml(album.title)}</span>
                    <span class="search-album-sub" title="${sub}">${sub}</span>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;

      const row = /** @type {HTMLElement | null} */ (container.querySelector('.search-albums-row'));
      if (row) {
        bindHorizontalWheel(row);
        requestAnimationFrame(() => updateRowFade(row));
      }

      const cards = /** @type {NodeListOf<HTMLElement>} */ (container.querySelectorAll('.search-album-card'));
      cards.forEach((card, idx) => {
        const album = albums[idx];
        if (!album) return;
        card.addEventListener('click', () => openAlbum(album));
        card.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openAlbum(album);
          }
        });
      });
    } catch (e) {
      if (state.searchToken === token && container) {
        container.innerHTML = '';
      }
    }
  }

  // the server answers up to 50 songs and has no pages: More asks again for 20 more
  const SEARCH_PAGE = 20;
  const SEARCH_MAX = 50;
  async function fetchResults(/** @type {number} */ limit) {
    const res = await fetch(`http://127.0.0.1:${state.serverPort}/api/search?q=${encodeURIComponent(state.searchQuery)}&platform=${state.platform}&limit=${limit}`);
    return res.json();
  }

  function renderMoreButton(/** @type {{ limit: number, token: number } | null} */ page) {
    let btn = /** @type {HTMLButtonElement | null} */ (document.getElementById('search-more-btn'));
    if (!page || page.limit >= SEARCH_MAX) { if (btn) btn.remove(); return; }
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'search-more-btn';
      btn.className = 'btn-outline-pill search-more-btn';
      if (el.searchTracksList) el.searchTracksList.after(btn);
    }
    const b = btn;
    b.textContent = T('More results');
    b.disabled = false;
    b.onclick = async () => {
      const limit = Math.min(SEARCH_MAX, page.limit + SEARCH_PAGE);
      b.disabled = true;
      try {
        const data = await fetchResults(limit);
        if (state.searchToken !== page.token) return;
        if (!data.success || !Array.isArray(data.tracks)) throw new Error(data.error || 'no results');
        state.searchResults = data.tracks;
        if (el.searchTracksList) renderTracks(el.searchTracksList, data.tracks, 'search');
        renderMoreButton(data.tracks.length >= limit ? { limit, token: page.token } : null);
      } catch (e) {
        b.disabled = false;
        showToast(Tm("Couldn't load more results"), 'error');
      }
    };
  }

  // the first song big, above the rest, with its own Play button
  function renderTopResult(/** @type {UrielTrack | null} */ track) {
    let box = document.getElementById('search-top-result');
    if (!track) { if (box) box.innerHTML = ''; return; }
    if (!box) {
      const artistContainer = document.getElementById('search-artist-card-container');
      if (!artistContainer) return;
      box = document.createElement('div');
      box.id = 'search-top-result';
      artistContainer.before(box);
    }
    const thumb = getTrackThumbUrl(track) || '';
    box.innerHTML = `
      <div class="section-sub-header"><h3>${escapeHtml(T('Top result'))}</h3></div>
      <div class="search-top-result" role="button" tabindex="0">
        <img class="search-top-cover" src="${escapeHtml(thumb)}" alt="" decoding="async">
        <div class="search-top-info">
          <span class="search-top-title">${escapeHtml(track.title || '')}</span>
          <span class="search-top-sub">${escapeHtml(T('Song'))} · ${escapeHtml(track.artist || '')}</span>
        </div>
        <span class="search-top-play" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"></path></svg></span>
      </div>`;
    const card = /** @type {HTMLElement} */ (box.querySelector('.search-top-result'));
    const play = () => playTrack(track, state.searchResults || [track], 0, 'search');
    card.addEventListener('click', play);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); play(); } });
  }

  async function performSearch(/** @type {string} */ query) {
    if (!query || !query.trim()) return;
    // a shared playlist link pasted into the search bar adds the playlist
    if (window.UrielShare && window.UrielShare.payloadFrom(query)) {
      if (el.searchInput) { el.searchInput.value = ''; el.searchInput.blur(); }
      if (el.searchClearBtn) el.searchClearBtn.classList.add('hidden');
      importSharedPlaylist(query);
      return;
    }

    const searchToken = (state.searchToken || 0) + 1;
    state.searchToken = searchToken;

    state.searchQuery = query.trim().toLowerCase();
    switchView('discover');

    if (el.discoverEmpty) el.discoverEmpty.classList.add('hidden');
    if (el.searchResultsContainer) el.searchResultsContainer.classList.remove('hidden');
    if (typeof syncHomeAmbientVisibility === 'function') syncHomeAmbientVisibility();

    const artistCardContainer = document.getElementById('search-artist-card-container');
    if (artistCardContainer) artistCardContainer.innerHTML = '';

    const albumsContainer = document.getElementById('search-albums-container');
    if (albumsContainer) albumsContainer.innerHTML = '';
    renderTopResult(null);
    renderMoreButton(null);

    const trimmedQuery = query.trim();
    if (getAdv('albums', true) && trimmedQuery.length >= 3) {
      fetchAlbumsForSearch(trimmedQuery, searchToken);
    }

    if (el.searchTracksList) {
      el.searchTracksList.innerHTML = `<div class="m3-loader-container" style="display: flex; justify-content: center; align-items: center; padding: 64px 0; width: 100%;">
        <svg class="g-spinner" viewBox="0 0 48 48"><circle cx="24" cy="24" r="20"/></svg>
      </div>`;
    }

    try {
      if (!navigator.onLine) {
        if (el.searchTracksList) el.searchTracksList.innerHTML = `<div class="empty-hint" data-i18n>Offline: connect to the internet to search new songs</div>`;
        return;
      }
      const data = await fetchResults(SEARCH_PAGE);
      if (state.searchToken !== searchToken) return;

      if (!data.success || !data.tracks) {
        if (state.platform === 'ytmusic') showToast(Tm('YouTube Music is unavailable'));
        throw new Error(data.error || 'Failed to load search results');
      }

      state.searchResults = data.tracks;

      requestAnimationFrame(() => {
        if (state.searchToken !== searchToken) return;
        renderTopResult(data.tracks[0] || null);
        if (el.searchTracksList) renderTracks(el.searchTracksList, data.tracks, 'search');
        renderMoreButton(data.tracks.length >= SEARCH_PAGE ? { limit: SEARCH_PAGE, token: searchToken } : null);
      });

      const showArtists = localStorage.getItem('uriel_search_artists') !== '0';
      const trimmedQuery = query.trim();
      if (showArtists && trimmedQuery.length >= 3) {
        fetchArtistCardForSearch(trimmedQuery, searchToken, data.tracks);
      }
    } catch (err) {
      if (state.searchToken !== searchToken) return;
      console.error('Search error:', err);
      const isOff = !navigator.onLine;
      if (el.searchTracksList) el.searchTracksList.innerHTML = `<div class="empty-hint">${isOff ? 'Offline: connect to the internet to search new songs' : 'Error fetching results: ' + escapeHtml((err instanceof Error ? err.message : String(err)))}</div>`;
    }
  }

  // Recent searches, shown under the empty search box while it has focus. A search counts once it was used:
  // Enter, or a click on one of its results (typing alone doesn't add every half-typed word).
  const RECENT_KEY = 'uriel_recent_searches';
  function recentSearches() {
    try {
      const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      return Array.isArray(list) ? list.filter((q) => typeof q === 'string') : [];
    } catch (e) { return []; }
  }
  function rememberSearch(/** @type {string} */ query) {
    const q = query.trim();
    if (q.length < 2 || (window.UrielShare && window.UrielShare.payloadFrom(q))) return;
    const list = [q, ...recentSearches().filter((r) => r.toLowerCase() !== q.toLowerCase())].slice(0, 8);
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  }

  const searchWrapper = el.searchInput && el.searchInput.closest('.search-box-wrapper');
  /** @type {HTMLElement | null} */
  let recentsEl = null;
  function hideRecents() { if (recentsEl) recentsEl.hidden = true; }
  function showRecents() {
    const list = recentSearches();
    if (!searchWrapper || !el.searchInput || el.searchInput.value.trim() || !list.length) { hideRecents(); return; }
    if (!recentsEl) {
      recentsEl = document.createElement('div');
      recentsEl.className = 'search-recents';
      recentsEl.setAttribute('role', 'listbox');
      // a press inside keeps the focus in the box, so the click lands before blur hides the list
      recentsEl.addEventListener('mousedown', (e) => e.preventDefault());
      searchWrapper.appendChild(recentsEl);
    }
    recentsEl.innerHTML = `<div class="search-recents-head"><span>${escapeHtml(T('Recent searches'))}</span><button type="button" class="search-recents-clear">${escapeHtml(T('Clear'))}</button></div>`
      + list.map((q) => `<button type="button" class="search-recent" role="option" data-q="${escapeHtml(q)}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15 14"></polyline></svg><span>${escapeHtml(q)}</span></button>`).join('');
    const clear = recentsEl.querySelector('.search-recents-clear');
    if (clear) clear.addEventListener('click', () => { localStorage.removeItem(RECENT_KEY); hideRecents(); });
    /** @type {NodeListOf<HTMLElement>} */ (recentsEl.querySelectorAll('.search-recent')).forEach((b) => b.addEventListener('click', () => {
      const q = b.dataset.q || '';
      hideRecents();
      if (el.searchInput) el.searchInput.value = q;
      if (el.searchClearBtn) el.searchClearBtn.classList.remove('hidden');
      rememberSearch(q);
      performSearch(q);
    }));
    recentsEl.hidden = false;
  }
  if (el.searchInput) {
    el.searchInput.addEventListener('focus', showRecents);
    el.searchInput.addEventListener('blur', hideRecents);
    el.searchInput.addEventListener('input', showRecents);
    el.searchInput.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
      if (e.key === 'Enter') { rememberSearch(el.searchInput.value); hideRecents(); }
      else if (e.key === 'Escape') hideRecents();
    });
  }
  if (el.searchResultsContainer) {
    el.searchResultsContainer.addEventListener('click', (/** @type {MouseEvent} */ e) => {
      if (el.searchInput && /** @type {HTMLElement} */ (e.target).closest('.track-row, .search-album-card, .search-top-result, #search-artist-card-container')) rememberSearch(el.searchInput.value);
    });
  }

  /** @type {UrielSearchPart} */
  const api = { performSearch };
  Object.assign(out, api);
};
