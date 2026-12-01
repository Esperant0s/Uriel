// @ts-check
// Importing music from elsewhere: Spotify (a link, the export files or a login), Apple Music (a link or the export
// files), the YouTube sign-in for importing from YouTube Music, and import by link (Yandex and others). Part of
// app.js, which calls this once as it starts.
window.UrielApp = window.UrielApp || {};
/** @param {UrielAppDeps} deps */
window.UrielApp.imports = function ({ normalizeImportText, state, pool, escapeHtml, T, openModal, closeModal, getTrackCanonicalId, stampAddedAt, createWavyProgress, updateFavoritesBadge, updateFavoriteIcon, renderFavoritesView, createPlaylist, showToast, renderPlaylistsList, I18N, Tm, isSameTrack, openPlaylistDetail, isFavoriteSong, importSharedPlaylist, setPlatform, showUndoToast, el }, /** @type {UrielImportsPart} */ out) {
  /** @type {UrielImportsPart} */
  const api = {
    refreshYtSignin, matchSpotifyTracks, syncPlaylistFromSource, checkPlaylistMatches,
  };
  Object.assign(out, api);

  const Core = window.UrielImportCore;
  const { normalizeForMatch, parseAppleExportCSV, parseAppleExportJSON } = Core;

  // the artist has to match as well as the title, covers / live / sped-up uploads lose (#18; track-match.js)
  const pickBestMatch = (/** @type {Partial<UrielImportSong>} */ sp, /** @type {UrielTrack[]} */ results) => window.trackMatch.pickBestMatch(sp, results);

  async function matchSpotifyTracks(/** @type {Partial<UrielImportSong>[]} */ list, /** @type {((done: number, total: number) => void) | undefined} */ onProgress) {
    const total = Array.isArray(list) ? list.length : 0;
    let completed = 0;
    let errorCount = 0;
    let nomatchCount = 0;
    let aborted = false;
    /** @type {Record<string, number>} */
    const errorMap = {};

    if (typeof onProgress === 'function') onProgress(0, total);

    async function searchCandidates(/** @type {string} */ q, plat = state.platform || 'youtube', again = true) {
      // a search that fails in the middle of a big import is usually the source being busy: wait and ask once more
      if (again) {
        try { return await searchCandidates(q, plat, false); } catch (e) {
          await new Promise((r) => setTimeout(r, 2000));
          return searchCandidates(q, plat, false);
        }
      }
      const sRes = await fetch(`http://127.0.0.1:${state.serverPort}/api/search?q=${encodeURIComponent(q)}&platform=${plat}&limit=8`);
      const sData = await sRes.json();
      if (sData && sData.success && Array.isArray(sData.tracks)) {
        return sData.tracks.slice(0, 8);
      }
      throw new Error((sData && sData.error) || `Status ${sRes.status}`);
    }

    const results = await pool(list || [], 6, async (/** @type {Partial<UrielImportSong>} */ t) => {
      if (aborted) return null;
      let matched = null;
      let lastErr = null;
      let hadCandidates = false;

      // YouTube Music's song results (artist-tagged official audio) first, then the chosen source
      const plat = state.platform || 'youtube';
      const platforms = plat === 'soundcloud' ? ['soundcloud'] : Array.from(new Set(['ytmusic', plat]));
      const queries = window.trackMatch.matchQueries(t);
      const q1 = queries[0] || '';
      outer: for (const p of platforms) {
        for (const q of queries) {
          if (aborted) break outer;
          try {
            const r = await searchCandidates(q, p);
            hadCandidates = true;
            matched = pickBestMatch(t, r);
            if (matched) break outer;
          } catch (e) {
            lastErr = (e instanceof Error && e.message) || String(e);
          }
        }
      }

      const fullText = `${t.artist || ''} ${t.title || ''}`;
      if (!matched && !aborted && /[а-яёіїєґ]/i.test(fullText)) {
        const q3 = normalizeForMatch(fullText);
        if (q3 && q3 !== q1) {
          try {
            const r3 = await searchCandidates(q3);
            hadCandidates = true;
            matched = pickBestMatch(t, r3);
          } catch (e) {
            lastErr = (e instanceof Error && e.message) || String(e);
          }
        }
      }

      completed++;
      if (!matched) {
        if (!hadCandidates && lastErr) {
          errorCount++;
          errorMap[lastErr] = (errorMap[lastErr] || 0) + 1;
        } else {
          nomatchCount++;
        }
      }

      if (completed <= 8 && completed === errorCount) {
        if (completed === 8) {
          aborted = true;
        }
      }

      if (typeof onProgress === 'function') onProgress(completed, total);
      // the song it was matched for, so Check matches can tell later whether it still is that song
      return matched ? { ...matched, from: { id: t.id, title: t.title, artist: t.artist, duration: t.duration } } : null;
    });

    if (aborted) {
      throw new Error('search_unresponsive');
    }

    let commonError = '';
    let maxErrCount = 0;
    for (const [k, v] of Object.entries(errorMap)) {
      if (v > maxErrCount) {
        maxErrCount = v;
        commonError = k;
      }
    }

    const matchedTracks = results.filter(Boolean);
    matchedTracks.failStats = {
      errors: errorCount,
      nomatch: nomatchCount,
      commonError
    };
    return matchedTracks;
  }

  const spotifyModal = /** @type {HTMLElement} */ (document.getElementById('spotify-import-modal'));
  const btnOpenSpotifyImport = /** @type {HTMLButtonElement} */ (document.getElementById('btn-open-spotify-import'));
  const btnCancelSpotifyImport = /** @type {HTMLButtonElement} */ (document.getElementById('btn-cancel-spotify-import'));
  const btnConfirmSpotifyImport = /** @type {HTMLButtonElement} */ (document.getElementById('btn-confirm-spotify-import'));
  const spotifyImportUrl = /** @type {HTMLInputElement} */ (document.getElementById('spotify-import-url'));
  const spotifyImportTarget = /** @type {HTMLSelectElement} */ (document.getElementById('spotify-import-target'));
  const spotifyTargetDropdown = /** @type {HTMLElement} */ (document.getElementById('spotify-target-dropdown'));
  const spotifyTargetTrigger = /** @type {HTMLButtonElement} */ (document.getElementById('spotify-target-trigger'));
  const spotifyTargetLabel = /** @type {HTMLElement} */ (document.getElementById('spotify-target-label'));
  const spotifyTargetMenu = /** @type {HTMLElement} */ (document.getElementById('spotify-target-menu'));
  const spotifyProgressWrap = /** @type {HTMLElement} */ (document.getElementById('spotify-import-progress-wrap'));
  const spotifyWavyContainer = /** @type {HTMLElement} */ (document.getElementById('spotify-import-wavy-container'));
  const spotifyProgressLabel = /** @type {HTMLElement} */ (document.getElementById('spotify-import-progress-label'));
  const spotifyStatus = /** @type {HTMLElement} */ (document.getElementById('spotify-import-status'));
  const spotifyLinkError = /** @type {HTMLElement} */ (document.getElementById('spotify-link-error'));
  const spotifyBtnIcon = /** @type {HTMLElement} */ (document.getElementById('spotify-import-btn-icon'));
  const spotifyBtnText = /** @type {HTMLElement} */ (document.getElementById('spotify-import-btn-text'));

  const spModesContainer = /** @type {HTMLElement} */ (document.getElementById('sp-modes'));
  const btnSpPickFiles = /** @type {HTMLButtonElement} */ (document.getElementById('btn-sp-pick-files'));
  const spFileInput = /** @type {HTMLInputElement} */ (document.getElementById('sp-file-input'));
  const spFileInfo = /** @type {HTMLElement} */ (document.getElementById('sp-file-info'));
  const spChkLikes = /** @type {HTMLInputElement} */ (document.getElementById('sp-chk-likes'));
  const spChkPlaylists = /** @type {HTMLInputElement} */ (document.getElementById('sp-chk-playlists'));
  const spClientIdInput = /** @type {HTMLInputElement} */ (document.getElementById('sp-client-id'));
  const btnSpLogin = /** @type {HTMLButtonElement} */ (document.getElementById('btn-sp-login'));
  const btnSpLogout = /** @type {HTMLButtonElement} */ (document.getElementById('btn-sp-logout'));
  const spRedirectUri = /** @type {HTMLElement} */ (document.getElementById('sp-redirect-uri'));
  const spLoginStatus = /** @type {HTMLElement} */ (document.getElementById('sp-login-status'));
  const spChkLikes2 = /** @type {HTMLInputElement} */ (document.getElementById('sp-chk-likes-2'));
  const spChkPlaylists2 = /** @type {HTMLInputElement} */ (document.getElementById('sp-chk-playlists-2'));
  let currentSpotifyImportMode = 'link';
  /** @type {{ likes: UrielImportSong[], playlists: UrielImportPlaylist[] }} */
  let parsedSpotifyExport = { likes: [], playlists: [] };
  /** @type {ReturnType<typeof setInterval> | null} */
  let spLoginPollTimer = null;
  let spotifyConnected = false;
  const spotifyHeaders = { 'X-Uriel-Token': window.electronAPI?.serverToken || '' };

  async function checkSpotifyAuthStatus() {
    try {
      const res = await fetch(`http://127.0.0.1:${state.serverPort}/api/spotify-status`, { headers: spotifyHeaders });
      const data = await res.json();
      spotifyConnected = !!data.connected;
      if (btnSpLogout) btnSpLogout.classList.toggle('hidden', !spotifyConnected);
      if (spLoginStatus) {
        if (spotifyConnected) {
          spLoginStatus.textContent = data.error ? `Connected · ${data.error}` : 'Connected';
          spLoginStatus.style.color = 'var(--md-sys-color-primary, #6750A4)';
        } else {
          spLoginStatus.textContent = data.error || 'Not connected';
          spLoginStatus.style.color = data.error ? 'var(--md-sys-color-error, #ba1a1a)' : 'var(--md-sys-color-outline)';
        }
      }
      if (currentSpotifyImportMode === 'login' && btnConfirmSpotifyImport && btnConfirmSpotifyImport.dataset.action !== 'done') {
        btnConfirmSpotifyImport.disabled = !spotifyConnected;
      }
    } catch (e) {}
  }

  /** @type {Record<string, string>} */
  const IMPORT_ICONS = {
    lock: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
    search: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
    clock: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
    network: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"/><path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"/><path d="M10.71 5.05A16 16 0 0 1 22.58 9"/><path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>`,
    restricted: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>`,
    unknown: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
  };
  // what went wrong, with its picture (import-core.js decides which)
  function classifyImportError(/** @type {string} */ provider, /** @type {unknown} */ statusOrError, /** @type {Parameters<typeof Core.classifyImportError>[2]} */ body) {
    const info = Core.classifyImportError(provider, statusOrError, body, navigator.onLine);
    return { ...info, icon: IMPORT_ICONS[info.icon] };
  }

  function showImportError(/** @type {HTMLElement} */ containerEl, /** @type {ReturnType<typeof classifyImportError>} */ errInfo) {
    if (!containerEl) return;
    containerEl.innerHTML = `
      <div class="import-error-icon">${errInfo.icon}</div>
      <div class="import-error-content">
        <div class="import-error-title">${escapeHtml(T(errInfo.title))}</div>
        <div class="import-error-hint">${escapeHtml(errInfo.hint ? T(errInfo.hint) : '')}</div>
      </div>
    `;
    containerEl.classList.remove('hidden');
  }

  function clearImportError(/** @type {HTMLElement} */ containerEl) {
    if (!containerEl) return;
    containerEl.innerHTML = '';
    containerEl.classList.add('hidden');
  }

  function setSpotifyImportMode(/** @type {string | undefined} */ mode) {
    currentSpotifyImportMode = mode || 'link';
    if (spModesContainer) {
      /** @type {NodeListOf<HTMLElement>} */ (spModesContainer.querySelectorAll('button')).forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mode === currentSpotifyImportMode);
      });
    }
    clearImportError(spotifyLinkError);
    if (spotifyModal) {
      /** @type {NodeListOf<HTMLElement>} */ (spotifyModal.querySelectorAll('.sp-pane')).forEach((pane) => {
        pane.classList.toggle('hidden', pane.dataset.mode !== currentSpotifyImportMode);
      });
    }
    if (spotifyStatus) {
      spotifyStatus.classList.add('hidden');
      spotifyStatus.textContent = '';
      spotifyStatus.style.color = '';
    }
    if (currentSpotifyImportMode === 'login') {
      checkSpotifyAuthStatus();
    } else {
      if (btnConfirmSpotifyImport && btnConfirmSpotifyImport.dataset.action !== 'done') {
        btnConfirmSpotifyImport.disabled = false;
      }
    }
  }

  if (spModesContainer) {
    /** @type {NodeListOf<HTMLElement>} */ (spModesContainer.querySelectorAll('button')).forEach((btn) => {
      btn.addEventListener('click', () => {
        setSpotifyImportMode(btn.dataset.mode);
      });
    });
  }

  if (spClientIdInput) {
    const savedId = localStorage.getItem('uriel_spotify_client_id') || '';
    spClientIdInput.value = savedId;
    if (btnSpLogin) {
      btnSpLogin.disabled = !/^[a-f0-9]{32}$/i.test(savedId.trim());
    }
    spClientIdInput.addEventListener('input', () => {
      const val = spClientIdInput.value.trim();
      localStorage.setItem('uriel_spotify_client_id', val);
      if (btnSpLogin) {
        btnSpLogin.disabled = !/^[a-f0-9]{32}$/i.test(val);
      }
    });
  }

  if (btnSpLogin) {
    btnSpLogin.addEventListener('click', async () => {
      const clientId = spClientIdInput ? spClientIdInput.value.trim() : '';
      if (!/^[a-f0-9]{32}$/i.test(clientId)) {
        if (spLoginStatus) {
          spLoginStatus.textContent = 'Invalid Client ID';
          spLoginStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
        }
        return;
      }

      if (spLoginStatus) {
        spLoginStatus.textContent = 'Starting login...';
        spLoginStatus.style.color = 'var(--md-sys-color-on-surface-variant)';
      }

      try {
        const res = await fetch(`http://127.0.0.1:${state.serverPort}/api/spotify-auth-start?clientId=${encodeURIComponent(clientId)}`, { headers: spotifyHeaders });
        const data = await res.json();
        if (!data.success) {
          if (spLoginStatus) {
            spLoginStatus.textContent = data.error || 'Failed to start auth';
            spLoginStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
          }
          return;
        }

        if (spRedirectUri && data.redirectUri) {
          spRedirectUri.textContent = data.redirectUri;
        }

        if (window.electronAPI && typeof window.electronAPI.openExternal === 'function') {
          window.electronAPI.openExternal(data.url);
        } else {
          window.open(data.url, '_blank');
        }

        if (spLoginStatus) {
          spLoginStatus.textContent = 'Waiting for login in browser...';
          spLoginStatus.style.color = 'var(--md-sys-color-on-surface-variant)';
        }

        if (spLoginPollTimer) clearInterval(spLoginPollTimer);
        let elapsed = 0;
        spLoginPollTimer = setInterval(async () => {
          elapsed += 2000;
          if (elapsed > 180000) {
            if (spLoginPollTimer) clearInterval(spLoginPollTimer);
            spLoginPollTimer = null;
            if (spLoginStatus) {
              spLoginStatus.textContent = 'Login timed out';
              spLoginStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
            }
            return;
          }
          try {
            const sRes = await fetch(`http://127.0.0.1:${state.serverPort}/api/spotify-status`, { headers: spotifyHeaders });
            const sData = await sRes.json();
            if (sData.connected) {
              if (spLoginPollTimer) clearInterval(spLoginPollTimer);
              spLoginPollTimer = null;
              spotifyConnected = true;
              if (btnSpLogout) btnSpLogout.classList.remove('hidden');
              if (spLoginStatus) {
                spLoginStatus.textContent = sData.error ? `Connected · ${sData.error}` : 'Connected';
                spLoginStatus.style.color = 'var(--md-sys-color-primary, #6750A4)';
              }
              if (currentSpotifyImportMode === 'login' && btnConfirmSpotifyImport) {
                btnConfirmSpotifyImport.disabled = false;
              }
            } else if (sData.error) {
              if (spLoginPollTimer) clearInterval(spLoginPollTimer);
              spLoginPollTimer = null;
              if (spLoginStatus) {
                spLoginStatus.textContent = sData.error;
                spLoginStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
              }
              return;
            }
          } catch (e) {}
        }, 2000);
      } catch (err) {
        if (spLoginStatus) {
          spLoginStatus.textContent = (err instanceof Error && err.message) || 'Error connecting to server';
          spLoginStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
        }
      }
    });
  }

  if (btnSpLogout) {
    btnSpLogout.addEventListener('click', async () => {
      btnSpLogout.disabled = true;
      try {
        const res = await fetch(`http://127.0.0.1:${state.serverPort}/api/spotify-logout`, { method: 'POST', headers: spotifyHeaders });
        const data = await res.json();
        if (!data.success && spLoginStatus) {
          spLoginStatus.textContent = data.error || 'Could not disconnect';
          spLoginStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
          return;
        }
        await checkSpotifyAuthStatus();
      } catch (e) {
        if (spLoginStatus) {
          spLoginStatus.textContent = 'Error connecting to server';
          spLoginStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
        }
      } finally {
        btnSpLogout.disabled = false;
      }
    });
  }

  if (btnSpPickFiles && spFileInput) {
    btnSpPickFiles.addEventListener('click', () => spFileInput.click());
    spFileInput.addEventListener('change', async () => {
      parsedSpotifyExport = { likes: [], playlists: [] };
      const files = Array.from(spFileInput.files || []);
      if (!files.length) {
        if (spFileInfo) spFileInfo.textContent = 'No files selected';
        return;
      }
      const names = [];
      for (const file of files) {
        names.push(file.name);
        try {
          const text = await file.text();
          const got = Core.parseSpotifyExport(JSON.parse(text));
          parsedSpotifyExport.likes.push(...got.likes);
          parsedSpotifyExport.playlists.push(...got.playlists);
        } catch (e) {}
      }
      parsedSpotifyExport.likes = Core.uniqueSongs(parsedSpotifyExport.likes);
      if (spFileInfo) spFileInfo.textContent = names.join(', ');
    });
  }

  if (spotifyTargetTrigger && spotifyTargetDropdown) {
    spotifyTargetTrigger.addEventListener('click', (/** @type {MouseEvent} */ e) => {
      e.stopPropagation();
      spotifyTargetDropdown.classList.toggle('open');
    });
    document.addEventListener('click', () => {
      spotifyTargetDropdown.classList.remove('open');
    });
  }

  function openSpotifyImportModal() {
    if (!spotifyModal) return;
    if (spLoginPollTimer) { clearInterval(spLoginPollTimer); spLoginPollTimer = null; }
    setSpotifyImportMode('link');
    parsedSpotifyExport = { likes: [], playlists: [] };
    if (spFileInput) spFileInput.value = '';
    if (spFileInfo) spFileInfo.textContent = 'No files selected';
    if (spChkLikes) { spChkLikes.checked = true; spChkLikes.disabled = false; }
    if (spChkPlaylists) { spChkPlaylists.checked = true; spChkPlaylists.disabled = false; }
    if (spChkLikes2) { spChkLikes2.checked = true; spChkLikes2.disabled = false; }
    if (spChkPlaylists2) { spChkPlaylists2.checked = true; spChkPlaylists2.disabled = false; }
    if (btnSpPickFiles) btnSpPickFiles.disabled = false;
    const savedId = localStorage.getItem('uriel_spotify_client_id') || '';
    if (spClientIdInput) spClientIdInput.value = savedId;
    if (btnSpLogin) btnSpLogin.disabled = !/^[a-f0-9]{32}$/i.test(savedId.trim());
    if (spRedirectUri) spRedirectUri.textContent = `http://127.0.0.1:${state.serverPort || 38472}/api/spotify-callback`;
    if (spotifyImportUrl) {
      spotifyImportUrl.value = '';
      spotifyImportUrl.disabled = false;
    }
    clearImportError(spotifyLinkError);
    if (spotifyTargetTrigger) spotifyTargetTrigger.disabled = false;
    if (spotifyImportTarget) {
      spotifyImportTarget.disabled = false;
      spotifyImportTarget.innerHTML = '<option value="new">New playlist (Spotify name)</option>';
      state.playlists.forEach((p) => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name;
        spotifyImportTarget.appendChild(opt);
      });
      spotifyImportTarget.value = 'new';
    }
    if (spotifyTargetMenu) {
      spotifyTargetMenu.innerHTML = '<button class="m3-dropdown-option selected" data-value="new" type="button">New playlist (Spotify name)</button>';
      if (spotifyTargetLabel) spotifyTargetLabel.textContent = 'New playlist (Spotify name)';
      state.playlists.forEach((p) => {
        const opt = document.createElement('button');
        opt.type = 'button';
        opt.className = 'm3-dropdown-option';
        opt.dataset.value = p.id;
        opt.textContent = p.name || 'untitled';
        spotifyTargetMenu.appendChild(opt);
      });
      /** @type {NodeListOf<HTMLElement>} */ (spotifyTargetMenu.querySelectorAll('.m3-dropdown-option')).forEach((opt) => {
        opt.addEventListener('click', (/** @type {MouseEvent} */ e) => {
          e.stopPropagation();
          const val = opt.dataset.value || '';
          if (spotifyImportTarget) spotifyImportTarget.value = val;
          if (spotifyTargetLabel) spotifyTargetLabel.textContent = opt.textContent;
          spotifyTargetMenu.querySelectorAll('.m3-dropdown-option').forEach((/** @type {Element} */ o) => o.classList.remove('selected'));
          opt.classList.add('selected');
          if (spotifyTargetDropdown) spotifyTargetDropdown.classList.remove('open');
        });
      });
    }
    if (spotifyProgressWrap) spotifyProgressWrap.classList.add('hidden');
    if (spotifyWavyContainer) spotifyWavyContainer.innerHTML = '';
    if (spotifyStatus) {
      spotifyStatus.classList.add('hidden');
      spotifyStatus.textContent = '';
      spotifyStatus.style.color = '';
    }
    if (btnConfirmSpotifyImport) {
      btnConfirmSpotifyImport.disabled = false;
      if (spotifyBtnIcon) spotifyBtnIcon.classList.remove('hidden');
      if (spotifyBtnText) spotifyBtnText.textContent = 'Import from Spotify';
      btnConfirmSpotifyImport.dataset.action = 'import';
    }
    if (btnCancelSpotifyImport) btnCancelSpotifyImport.disabled = false;
    openModal(spotifyModal);
    if (spotifyImportUrl) spotifyImportUrl.focus();
  }

  function closeSpotifyImportModal() {
    if (spLoginPollTimer) { clearInterval(spLoginPollTimer); spLoginPollTimer = null; }
    if (spotifyModal) closeModal(spotifyModal);
  }

  const importErrorText = (/** @type {unknown} */ err, fallback = 'Failed to import songs') => {
    const msg = err instanceof Error ? err.message : '';
    return msg === 'search_unresponsive'
      ? 'Search is not responding, so the import stopped. Try again later; nothing gets added twice. If it keeps happening, open Settings -> About -> Copy diagnostics and send it with your report.'
      : msg || fallback;
  };

  // adds the songs that aren't favorites yet (one pass with a Set; comparing every pair froze big imports)
  function mergeIntoFavorites(/** @type {UrielTrack[]} */ tracks) {
    const have = new Set(state.favorites.map(getTrackCanonicalId));
    let added = 0;
    for (const track of tracks || []) {
      const id = getTrackCanonicalId(track);
      if (have.has(id)) continue;
      have.add(id);
      state.favorites.push(stampAddedAt(track));
      added++;
    }
    return added;
  }

  /** @param {{ likes?: UrielImportSong[], playlists?: UrielImportPlaylist[], skippedPlaylists?: UrielImportPlaylist[] }} o */
  async function runSpotifyImport({ likes = [], playlists = [], skippedPlaylists = [] }) {
    const likesToImport = likes || [];
    const playlistsToImport = playlists || [];
    const totalItemsCount = likesToImport.length + playlistsToImport.reduce((acc, p) => acc + (p.tracks ? p.tracks.length : 0), 0);

    if (totalItemsCount === 0) {
      if (spotifyStatus) {
        spotifyStatus.textContent = 'No songs found to import';
        spotifyStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
        spotifyStatus.classList.remove('hidden');
      }
      return;
    }

    if (spotifyStatus) spotifyStatus.classList.add('hidden');
    if (btnConfirmSpotifyImport) btnConfirmSpotifyImport.disabled = true;
    if (btnCancelSpotifyImport) btnCancelSpotifyImport.disabled = true;
    if (btnSpPickFiles) btnSpPickFiles.disabled = true;
    if (btnSpLogin) btnSpLogin.disabled = true;
    if (spChkLikes) spChkLikes.disabled = true;
    if (spChkPlaylists) spChkPlaylists.disabled = true;
    if (spChkLikes2) spChkLikes2.disabled = true;
    if (spChkPlaylists2) spChkPlaylists2.disabled = true;

    if (spotifyProgressWrap) spotifyProgressWrap.classList.remove('hidden');
    if (spotifyProgressLabel) spotifyProgressLabel.textContent = `0 / ${totalItemsCount}`;
    const wavy = spotifyWavyContainer ? createWavyProgress(spotifyWavyContainer) : { set() {} };
    wavy.set(0);

    if (totalItemsCount > 2000 && spotifyStatus) {
      spotifyStatus.textContent = `This will take a while (${totalItemsCount} songs)`;
      spotifyStatus.style.color = 'var(--md-sys-color-primary, #6750A4)';
      spotifyStatus.classList.remove('hidden');
    }


    let globalCompleted = 0;
    let totalFoundCount = 0;
    try {
      if (likesToImport.length > 0) {
        const foundLikes = await matchSpotifyTracks(likesToImport, (/** @type {number} */ completed) => {
          const cur = globalCompleted + completed;
          wavy.set(Math.round((cur / totalItemsCount) * 100));
          if (spotifyProgressLabel) spotifyProgressLabel.textContent = `${cur} / ${totalItemsCount}`;
        });
        globalCompleted += likesToImport.length;
        totalFoundCount += foundLikes.length;
        const addedFav = mergeIntoFavorites(foundLikes) > 0;
        if (addedFav) {
          localStorage.setItem('devsize_favorites', JSON.stringify(state.favorites));
          updateFavoritesBadge();
          updateFavoriteIcon();
          if (state.currentView === 'favorites') renderFavoritesView();
        }
      }

      if (playlistsToImport.length > 0) {
        // match every playlist before creating any: a failure half way left some behind, and a retry made them twice
        const matched = [];
        for (const pl of playlistsToImport) {
          const found = await matchSpotifyTracks(pl.tracks || [], (/** @type {number} */ completed) => {
            const cur = globalCompleted + completed;
            wavy.set(Math.round((cur / totalItemsCount) * 100));
            if (spotifyProgressLabel) spotifyProgressLabel.textContent = `${cur} / ${totalItemsCount}`;
          });
          globalCompleted += (pl.tracks || []).length;
          totalFoundCount += found.length;
          matched.push([pl, found]);
        }
        matched.forEach(([pl, found]) => createPlaylist(pl.name, found, pl.cover || ''));
      }

      const notFound = totalItemsCount - totalFoundCount;
      if (spotifyProgressWrap) spotifyProgressWrap.classList.add('hidden');
      const finishMsg = (notFound > 0
        ? `Imported ${totalFoundCount} songs (${notFound} skipped)`
        : `Imported ${totalFoundCount} songs`) + (skippedPlaylists.length ? `; ${skippedPlaylists.length} Spotify playlists unavailable` : '');
      if (spotifyStatus) {
        spotifyStatus.textContent = finishMsg;
        spotifyStatus.style.color = 'var(--md-sys-color-primary, #6750A4)';
        spotifyStatus.classList.remove('hidden');
      }
      if (typeof showToast === 'function') showToast(finishMsg, 'success');

      if (btnConfirmSpotifyImport) {
        btnConfirmSpotifyImport.disabled = false;
        if (spotifyBtnIcon) spotifyBtnIcon.classList.add('hidden');
        if (spotifyBtnText) spotifyBtnText.textContent = 'Done';
        btnConfirmSpotifyImport.dataset.action = 'done';
      }
      if (btnCancelSpotifyImport) btnCancelSpotifyImport.disabled = false;
    } catch (err) {
      if (spotifyProgressWrap) spotifyProgressWrap.classList.add('hidden');
      if (spotifyStatus) {
        spotifyStatus.textContent = importErrorText(err);
        spotifyStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
        spotifyStatus.classList.remove('hidden');
      }
      if (btnConfirmSpotifyImport) btnConfirmSpotifyImport.disabled = false;
      if (btnCancelSpotifyImport) btnCancelSpotifyImport.disabled = false;
    } finally {
      if (btnSpPickFiles) btnSpPickFiles.disabled = false;
      if (btnSpLogin && spClientIdInput) btnSpLogin.disabled = !/^[a-f0-9]{32}$/i.test(spClientIdInput.value.trim());
      if (spChkLikes) spChkLikes.disabled = false;
      if (spChkPlaylists) spChkPlaylists.disabled = false;
      if (spChkLikes2) spChkLikes2.disabled = false;
      if (spChkPlaylists2) spChkPlaylists2.disabled = false;
    }
  }

  async function handleSpotifyFileImport() {
    const doLikes = !!(spChkLikes && spChkLikes.checked);
    const doPlaylists = !!(spChkPlaylists && spChkPlaylists.checked);

    if (!doLikes && !doPlaylists) {
      if (spotifyStatus) {
        spotifyStatus.textContent = 'Select at least Liked songs or Playlists';
        spotifyStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
        spotifyStatus.classList.remove('hidden');
      }
      return;
    }

    const likesToImport = doLikes ? (parsedSpotifyExport.likes || []) : [];
    const playlistsToImport = doPlaylists ? (parsedSpotifyExport.playlists || []) : [];
    if (!likesToImport.length && !playlistsToImport.length) {
      if (spotifyStatus) {
        spotifyStatus.textContent = 'No songs found in the selected files';
        spotifyStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
        spotifyStatus.classList.remove('hidden');
      }
      return;
    }
    await runSpotifyImport({ likes: likesToImport, playlists: playlistsToImport });
  }

  async function handleSpotifyLoginImport() {
    const doLikes = !!(spChkLikes2 && spChkLikes2.checked);
    const doPlaylists = !!(spChkPlaylists2 && spChkPlaylists2.checked);

    if (!doLikes && !doPlaylists) {
      if (spotifyStatus) {
        spotifyStatus.textContent = 'Select at least Liked songs or Playlists';
        spotifyStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
        spotifyStatus.classList.remove('hidden');
      }
      return;
    }

    if (spotifyStatus) {
      spotifyStatus.textContent = 'Fetching Spotify library...';
      spotifyStatus.style.color = 'var(--md-sys-color-primary, #6750A4)';
      spotifyStatus.classList.remove('hidden');
    }
    if (btnConfirmSpotifyImport) btnConfirmSpotifyImport.disabled = true;
    if (btnCancelSpotifyImport) btnCancelSpotifyImport.disabled = true;

    try {
      const res = await fetch(`http://127.0.0.1:${state.serverPort}/api/spotify-library?likes=${doLikes ? 1 : 0}&playlists=${doPlaylists ? 1 : 0}`, { headers: spotifyHeaders });
      const data = await res.json();
      if (!data.success) {
        if (spotifyStatus) {
          spotifyStatus.textContent = data.error || 'Failed to fetch Spotify library';
          spotifyStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
          spotifyStatus.classList.remove('hidden');
        }
        if (btnConfirmSpotifyImport) btnConfirmSpotifyImport.disabled = false;
        if (btnCancelSpotifyImport) btnCancelSpotifyImport.disabled = false;
        return;
      }

      if (!(data.likes?.length || data.playlists?.some((/** @type {UrielImportPlaylist} */ pl) => pl.tracks?.length))) {
        if (spotifyStatus) {
          spotifyStatus.textContent = data.partial
            ? `No available songs to import. ${(data.skippedPlaylists || []).map((/** @type {UrielImportPlaylist} */ pl) => `${pl.name}: ${pl.error}`).join('; ')}`
            : 'No songs found in your Spotify library';
          spotifyStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
          spotifyStatus.classList.remove('hidden');
        }
        if (btnConfirmSpotifyImport) btnConfirmSpotifyImport.disabled = false;
        if (btnCancelSpotifyImport) btnCancelSpotifyImport.disabled = false;
        return;
      }
      if (data.partial) {
        const skipped = data.skippedPlaylists || [];
        const details = skipped.map((/** @type {UrielImportPlaylist} */ pl) => `• ${pl.name}: ${pl.error}`).join('\n');
        if (!window.confirm(`${skipped.length} Spotify playlist(s) could not be read:\n${details}\n\nImport the available songs only?`)) {
          if (spotifyStatus) {
            spotifyStatus.textContent = 'Partial import cancelled';
            spotifyStatus.classList.remove('hidden');
          }
          if (btnConfirmSpotifyImport) btnConfirmSpotifyImport.disabled = false;
          if (btnCancelSpotifyImport) btnCancelSpotifyImport.disabled = false;
          return;
        }
      }
      await runSpotifyImport({ likes: data.likes || [], playlists: data.playlists || [], skippedPlaylists: data.skippedPlaylists || [] });
    } catch (err) {
      if (spotifyStatus) {
        spotifyStatus.textContent = (err instanceof Error && err.message) || 'Failed to fetch Spotify library';
        spotifyStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
        spotifyStatus.classList.remove('hidden');
      }
      if (btnConfirmSpotifyImport) btnConfirmSpotifyImport.disabled = false;
      if (btnCancelSpotifyImport) btnCancelSpotifyImport.disabled = false;
    }
  }

  async function handleSpotifyImportAction() {
    if (btnConfirmSpotifyImport && btnConfirmSpotifyImport.dataset.action === 'done') {
      closeSpotifyImportModal();
      return;
    }

    if (currentSpotifyImportMode === 'file') {
      return handleSpotifyFileImport();
    }

    if (currentSpotifyImportMode === 'login') {
      return handleSpotifyLoginImport();
    }

    const url = spotifyImportUrl ? spotifyImportUrl.value.trim() : '';
    if (!url) {
      const errInfo = classifyImportError('spotify', 404, 'invalid spotify playlist url');
      showImportError(spotifyLinkError, errInfo);
      return;
    }

    clearImportError(spotifyLinkError);
    if (spotifyStatus) {
      spotifyStatus.classList.add('hidden');
      spotifyStatus.textContent = '';
    }
    if (spotifyImportUrl) spotifyImportUrl.disabled = true;
    if (spotifyImportTarget) spotifyImportTarget.disabled = true;
    if (spotifyTargetTrigger) spotifyTargetTrigger.disabled = true;
    if (btnConfirmSpotifyImport) btnConfirmSpotifyImport.disabled = true;
    if (btnCancelSpotifyImport) btnCancelSpotifyImport.disabled = true;

    if (spotifyProgressWrap) spotifyProgressWrap.classList.remove('hidden');
    if (spotifyProgressLabel) spotifyProgressLabel.textContent = '0 / 0';
    const wavy = spotifyWavyContainer ? createWavyProgress(spotifyWavyContainer) : { set() {} };
    wavy.set(0);

    try {
      const res = await fetch(`http://127.0.0.1:${state.serverPort}/api/spotify-import?url=${encodeURIComponent(url)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !Array.isArray(data.tracks) || data.tracks.length === 0) {
        if (spotifyProgressWrap) spotifyProgressWrap.classList.add('hidden');
        const errInfo = classifyImportError('spotify', res.status, data);
        showImportError(spotifyLinkError, errInfo);
        if (spotifyImportUrl) spotifyImportUrl.disabled = false;
        if (spotifyImportTarget) spotifyImportTarget.disabled = false;
        if (spotifyTargetTrigger) spotifyTargetTrigger.disabled = false;
        if (btnConfirmSpotifyImport) btnConfirmSpotifyImport.disabled = false;
        if (btnCancelSpotifyImport) btnCancelSpotifyImport.disabled = false;
        return;
      }

      const tracks = data.tracks;
      const total = tracks.length;
      if (spotifyProgressLabel) spotifyProgressLabel.textContent = `0 / ${total}`;

      let foundTracks;
      try {
        foundTracks = await matchSpotifyTracks(tracks, (/** @type {number} */ completed, /** @type {number} */ tot) => {
          wavy.set(Math.round((completed / tot) * 100));
          if (spotifyProgressLabel) spotifyProgressLabel.textContent = `${completed} / ${tot}`;
        });
      } catch (err) {
        if (spotifyProgressWrap) spotifyProgressWrap.classList.add('hidden');
        const msg = importErrorText(err, 'Import failed');
        if (spotifyStatus) {
          spotifyStatus.textContent = msg;
          spotifyStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
          spotifyStatus.classList.remove('hidden');
        }
        if (typeof showToast === 'function') showToast(msg, 'error');
        if (spotifyImportUrl) spotifyImportUrl.disabled = false;
        if (spotifyImportTarget) spotifyImportTarget.disabled = false;
        if (spotifyTargetTrigger) spotifyTargetTrigger.disabled = false;
        if (btnConfirmSpotifyImport) btnConfirmSpotifyImport.disabled = false;
        if (btnCancelSpotifyImport) btnCancelSpotifyImport.disabled = false;
        return;
      }
      const notFound = total - foundTracks.length;

      const targetVal = spotifyImportTarget ? spotifyImportTarget.value : 'new';
      if (targetVal === 'new') {
        rememberSource(createPlaylist(data.name || 'Spotify Playlist', foundTracks, data.cover || ''), 'spotify', url, tracks);
      } else {
        const pl = state.playlists.find((p) => p.id === targetVal);
        if (pl) {
          if (!pl.cover && data.cover) pl.cover = data.cover;
          const existingIds = new Set(pl.tracks.map((t) => t.id));
          const newTracks = foundTracks.filter((/** @type {UrielTrack} */ t) => !existingIds.has(t.id));
          pl.tracks.push(...newTracks.map(stampAddedAt));
          localStorage.setItem('devsize_playlists', JSON.stringify(state.playlists));
          renderPlaylistsList();
        }
      }

      if (spotifyProgressWrap) spotifyProgressWrap.classList.add('hidden');
      let finishMsg = `Imported ${foundTracks.length} songs.`;
      if (notFound > 0) {
        finishMsg = `Imported ${foundTracks.length} songs. ${notFound} not found.`;
        const fs = foundTracks.failStats || {};
        if (fs.errors > notFound / 2 && fs.commonError) {
          finishMsg += ` Search errors: ${fs.commonError}`;
        }
      }
      if (window.__riffLogError) window.__riffLogError('INFO', 'Import summary: ' + finishMsg);
      if (spotifyStatus) {
        spotifyStatus.textContent = finishMsg;
        spotifyStatus.style.color = 'var(--md-sys-color-primary, #6750A4)';
        spotifyStatus.classList.remove('hidden');
      }
      if (typeof showToast === 'function') showToast(finishMsg, 'success');

      if (btnConfirmSpotifyImport) {
        btnConfirmSpotifyImport.disabled = false;
        if (spotifyBtnIcon) spotifyBtnIcon.classList.add('hidden');
        if (spotifyBtnText) spotifyBtnText.textContent = 'Done';
        btnConfirmSpotifyImport.dataset.action = 'done';
      }
      if (btnCancelSpotifyImport) btnCancelSpotifyImport.disabled = false;
    } catch (err) {
      if (spotifyProgressWrap) spotifyProgressWrap.classList.add('hidden');
      const errInfo = classifyImportError('spotify', err, err instanceof Error ? err.message : undefined);
      showImportError(spotifyLinkError, errInfo);
      if (spotifyImportUrl) spotifyImportUrl.disabled = false;
      if (spotifyImportTarget) spotifyImportTarget.disabled = false;
      if (spotifyTargetTrigger) spotifyTargetTrigger.disabled = false;
      if (btnConfirmSpotifyImport) btnConfirmSpotifyImport.disabled = false;
      if (btnCancelSpotifyImport) btnCancelSpotifyImport.disabled = false;
    }
  }

  if (btnOpenSpotifyImport) btnOpenSpotifyImport.addEventListener('click', openSpotifyImportModal);
  if (btnCancelSpotifyImport) btnCancelSpotifyImport.addEventListener('click', closeSpotifyImportModal);
  if (btnConfirmSpotifyImport) btnConfirmSpotifyImport.addEventListener('click', handleSpotifyImportAction);
  if (spotifyImportUrl) {
    spotifyImportUrl.addEventListener('input', () => clearImportError(spotifyLinkError));
    spotifyImportUrl.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleSpotifyImportAction();
      }
    });
  }

  const appleModal = /** @type {HTMLElement} */ (document.getElementById('apple-import-modal'));
  const btnOpenAppleImport = /** @type {HTMLButtonElement} */ (document.getElementById('btn-open-apple-import'));
  const btnCancelAppleImport = /** @type {HTMLButtonElement} */ (document.getElementById('btn-cancel-apple-import'));
  const btnConfirmAppleImport = /** @type {HTMLButtonElement} */ (document.getElementById('btn-confirm-apple-import'));
  const appleImportUrl = /** @type {HTMLInputElement} */ (document.getElementById('apple-import-url'));
  const appleLinkError = /** @type {HTMLElement} */ (document.getElementById('apple-link-error'));
  const appleImportTarget = /** @type {HTMLSelectElement} */ (document.getElementById('apple-import-target'));
  const appleTargetDropdown = /** @type {HTMLElement} */ (document.getElementById('apple-target-dropdown'));
  const appleTargetTrigger = /** @type {HTMLButtonElement} */ (document.getElementById('apple-target-trigger'));
  const appleTargetLabel = /** @type {HTMLElement} */ (document.getElementById('apple-target-label'));
  const appleTargetMenu = /** @type {HTMLElement} */ (document.getElementById('apple-target-menu'));
  const appleModesContainer = /** @type {HTMLElement} */ (document.getElementById('apple-modes'));
  const btnApplePickFiles = /** @type {HTMLButtonElement} */ (document.getElementById('btn-apple-pick-files'));
  const appleFileInput = /** @type {HTMLInputElement} */ (document.getElementById('apple-file-input'));
  const appleFileInfo = /** @type {HTMLElement} */ (document.getElementById('apple-file-info'));
  const appleChkContainer = /** @type {HTMLElement} */ (document.getElementById('apple-chk-container'));
  const appleChkLikes = /** @type {HTMLInputElement} */ (document.getElementById('apple-chk-likes'));
  const appleChkPlaylists = /** @type {HTMLInputElement} */ (document.getElementById('apple-chk-playlists'));
  const appleFileSummary = /** @type {HTMLElement} */ (document.getElementById('apple-file-summary'));
  const appleProgressWrap = /** @type {HTMLElement} */ (document.getElementById('apple-import-progress-wrap'));
  const appleWavyContainer = /** @type {HTMLElement} */ (document.getElementById('apple-import-wavy-container'));
  const appleProgressLabel = /** @type {HTMLElement} */ (document.getElementById('apple-import-progress-label'));
  const appleStatus = /** @type {HTMLElement} */ (document.getElementById('apple-import-status'));
  const appleBtnIcon = /** @type {HTMLElement} */ (document.getElementById('apple-import-btn-icon'));
  const appleBtnText = /** @type {HTMLElement} */ (document.getElementById('apple-import-btn-text'));

  let currentAppleImportMode = 'link';
  /** @type {{ likes: UrielImportSong[], playlists: UrielImportPlaylist[] }} */
  let parsedAppleExport = { likes: [], playlists: [] };

  function setAppleImportMode(/** @type {string | undefined} */ mode) {
    currentAppleImportMode = mode || 'link';
    if (appleModesContainer) {
      /** @type {NodeListOf<HTMLElement>} */ (appleModesContainer.querySelectorAll('button')).forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.mode === currentAppleImportMode);
      });
    }
    clearImportError(appleLinkError);
    if (appleModal) {
      /** @type {NodeListOf<HTMLElement>} */ (appleModal.querySelectorAll('.sp-pane')).forEach((pane) => {
        pane.classList.toggle('hidden', pane.dataset.mode !== currentAppleImportMode);
      });
    }
    if (appleStatus) {
      appleStatus.classList.add('hidden');
      appleStatus.textContent = '';
      appleStatus.style.color = '';
    }
    if (btnConfirmAppleImport && btnConfirmAppleImport.dataset.action !== 'done') {
      btnConfirmAppleImport.disabled = false;
    }
  }

  if (appleModesContainer) {
    /** @type {NodeListOf<HTMLElement>} */ (appleModesContainer.querySelectorAll('button')).forEach((btn) => {
      btn.addEventListener('click', () => {
        setAppleImportMode(btn.dataset.mode);
      });
    });
  }

  if (btnApplePickFiles && appleFileInput) {
    btnApplePickFiles.addEventListener('click', () => {
      appleFileInput.click();
    });

    appleFileInput.addEventListener('change', async () => {
      const files = Array.from(appleFileInput.files || []);
      if (!files.length) return;
      parsedAppleExport = { likes: [], playlists: [] };
      const names = [];
      for (const file of files) {
        names.push(file.name);
        try {
          const text = await file.text();
          if (file.name.toLowerCase().endsWith('.json')) {
            const json = JSON.parse(text);
            const res = parseAppleExportJSON(json);
            parsedAppleExport.likes.push(...res.likes);
            parsedAppleExport.playlists.push(...res.playlists);
          } else {
            const res = parseAppleExportCSV(text);
            parsedAppleExport.likes.push(...res.likes);
            parsedAppleExport.playlists.push(...res.playlists);
          }
        } catch (err) {}
      }
      if (appleFileInfo) appleFileInfo.textContent = names.join(', ');

      const hasLikes = parsedAppleExport.likes.length > 0;
      const hasPlaylists = parsedAppleExport.playlists.length > 0;

      if (hasLikes && hasPlaylists) {
        if (appleChkContainer) appleChkContainer.classList.remove('hidden');
        if (appleChkLikes) { appleChkLikes.checked = true; appleChkLikes.disabled = false; }
        if (appleChkPlaylists) { appleChkPlaylists.checked = true; appleChkPlaylists.disabled = false; }
        if (appleFileSummary) {
          appleFileSummary.classList.remove('hidden');
          appleFileSummary.textContent = `Found ${parsedAppleExport.likes.length} liked songs and ${parsedAppleExport.playlists.length} playlists`;
        }
      } else {
        if (appleChkContainer) appleChkContainer.classList.add('hidden');
        if (appleFileSummary) {
          appleFileSummary.classList.remove('hidden');
          if (hasPlaylists) {
            const totalTracks = parsedAppleExport.playlists.reduce((acc, p) => acc + (p.tracks ? p.tracks.length : 0), 0);
            appleFileSummary.textContent = `Found ${parsedAppleExport.playlists.length} playlists (${totalTracks} songs)`;
          } else if (hasLikes) {
            appleFileSummary.textContent = `Found ${parsedAppleExport.likes.length} liked songs`;
          } else {
            appleFileSummary.textContent = 'No songs found in selected files';
          }
        }
      }
    });
  }

  if (appleTargetTrigger && appleTargetDropdown) {
    appleTargetTrigger.addEventListener('click', (/** @type {MouseEvent} */ e) => {
      e.stopPropagation();
      appleTargetDropdown.classList.toggle('open');
    });
    document.addEventListener('click', () => {
      appleTargetDropdown.classList.remove('open');
    });
  }

  function openAppleImportModal() {
    if (!appleModal) return;
    setAppleImportMode('link');
    parsedAppleExport = { likes: [], playlists: [] };
    if (appleFileInput) appleFileInput.value = '';
    if (appleFileInfo) appleFileInfo.textContent = 'No files selected';
    if (appleChkContainer) appleChkContainer.classList.add('hidden');
    if (appleChkLikes) { appleChkLikes.checked = true; appleChkLikes.disabled = false; }
    if (appleChkPlaylists) { appleChkPlaylists.checked = true; appleChkPlaylists.disabled = false; }
    if (appleFileSummary) { appleFileSummary.classList.add('hidden'); appleFileSummary.textContent = ''; }
    if (btnApplePickFiles) btnApplePickFiles.disabled = false;
    if (appleImportUrl) {
      appleImportUrl.value = '';
      appleImportUrl.disabled = false;
    }
    clearImportError(appleLinkError);
    if (appleTargetTrigger) appleTargetTrigger.disabled = false;
    if (appleImportTarget) {
      appleImportTarget.disabled = false;
      appleImportTarget.innerHTML = '<option value="new">New playlist (Apple Music name)</option>';
      state.playlists.forEach((p) => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name;
        appleImportTarget.appendChild(opt);
      });
      appleImportTarget.value = 'new';
    }
    if (appleTargetMenu) {
      appleTargetMenu.innerHTML = '<button class="m3-dropdown-option selected" data-value="new" type="button">New playlist (Apple Music name)</button>';
      if (appleTargetLabel) appleTargetLabel.textContent = 'New playlist (Apple Music name)';
      state.playlists.forEach((p) => {
        const opt = document.createElement('button');
        opt.type = 'button';
        opt.className = 'm3-dropdown-option';
        opt.dataset.value = p.id;
        opt.textContent = p.name || 'untitled';
        appleTargetMenu.appendChild(opt);
      });
      /** @type {NodeListOf<HTMLElement>} */ (appleTargetMenu.querySelectorAll('.m3-dropdown-option')).forEach((opt) => {
        opt.addEventListener('click', (/** @type {MouseEvent} */ e) => {
          e.stopPropagation();
          const val = opt.dataset.value || '';
          if (appleImportTarget) appleImportTarget.value = val;
          if (appleTargetLabel) appleTargetLabel.textContent = opt.textContent;
          appleTargetMenu.querySelectorAll('.m3-dropdown-option').forEach((/** @type {Element} */ o) => o.classList.remove('selected'));
          opt.classList.add('selected');
          if (appleTargetDropdown) appleTargetDropdown.classList.remove('open');
        });
      });
    }
    if (appleProgressWrap) appleProgressWrap.classList.add('hidden');
    if (appleWavyContainer) appleWavyContainer.innerHTML = '';
    if (appleStatus) {
      appleStatus.classList.add('hidden');
      appleStatus.textContent = '';
      appleStatus.style.color = '';
    }
    if (btnConfirmAppleImport) {
      btnConfirmAppleImport.disabled = false;
      if (appleBtnIcon) appleBtnIcon.classList.remove('hidden');
      if (appleBtnText) appleBtnText.textContent = 'Import from Apple Music';
      btnConfirmAppleImport.dataset.action = 'import';
    }
    if (btnCancelAppleImport) btnCancelAppleImport.disabled = false;
    openModal(appleModal);
    if (appleImportUrl) appleImportUrl.focus();
  }

  function closeAppleImportModal() {
    if (appleModal) closeModal(appleModal);
  }

  async function handleAppleImportAction() {
    if (btnConfirmAppleImport && btnConfirmAppleImport.dataset.action === 'done') {
      closeAppleImportModal();
      return;
    }

    if (currentAppleImportMode === 'file') {
      const hasLikes = parsedAppleExport.likes.length > 0;
      const hasPlaylists = parsedAppleExport.playlists.length > 0;
      /** @type {UrielImportSong[]} */
      let likesToImport = [];
      /** @type {UrielImportPlaylist[]} */
      let playlistsToImport = [];

      if (hasLikes && hasPlaylists) {
        if (appleChkLikes && appleChkLikes.checked) likesToImport = parsedAppleExport.likes;
        if (appleChkPlaylists && appleChkPlaylists.checked) playlistsToImport = parsedAppleExport.playlists;
      } else if (hasPlaylists) {
        playlistsToImport = parsedAppleExport.playlists;
      } else if (hasLikes) {
        likesToImport = parsedAppleExport.likes;
      }

      const totalItemsCount = likesToImport.length + playlistsToImport.reduce((acc, p) => acc + (p.tracks ? p.tracks.length : 0), 0);
      if (totalItemsCount === 0) {
        if (appleStatus) {
          appleStatus.textContent = 'No songs selected or found to import';
          appleStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
          appleStatus.classList.remove('hidden');
        }
        return;
      }

      if (btnConfirmAppleImport) btnConfirmAppleImport.disabled = true;
      if (btnCancelAppleImport) btnCancelAppleImport.disabled = true;
      if (btnApplePickFiles) btnApplePickFiles.disabled = true;
      if (appleChkLikes) appleChkLikes.disabled = true;
      if (appleChkPlaylists) appleChkPlaylists.disabled = true;

      if (appleProgressWrap) appleProgressWrap.classList.remove('hidden');
      if (appleProgressLabel) appleProgressLabel.textContent = `0 / ${totalItemsCount}`;
      const wavy = appleWavyContainer ? createWavyProgress(appleWavyContainer) : { set() {} };
      wavy.set(0);


      let globalCompleted = 0;
      let totalFoundCount = 0;
      try {
        if (likesToImport.length > 0) {
          const foundLikes = await matchSpotifyTracks(likesToImport, (/** @type {number} */ completed) => {
            const cur = globalCompleted + completed;
            wavy.set(Math.round((cur / totalItemsCount) * 100));
            if (appleProgressLabel) appleProgressLabel.textContent = `${cur} / ${totalItemsCount}`;
          });
          globalCompleted += likesToImport.length;
          totalFoundCount += foundLikes.length;
          const addedFav = mergeIntoFavorites(foundLikes) > 0;
          if (addedFav) {
            localStorage.setItem('devsize_favorites', JSON.stringify(state.favorites));
            updateFavoritesBadge();
            updateFavoriteIcon();
            if (state.currentView === 'favorites') renderFavoritesView();
          }
        }

        if (playlistsToImport.length > 0) {
          // match every playlist before creating any (see the Spotify import)
          const matched = [];
          for (const pl of playlistsToImport) {
            const found = await matchSpotifyTracks(pl.tracks || [], (/** @type {number} */ completed) => {
              const cur = globalCompleted + completed;
              wavy.set(Math.round((cur / totalItemsCount) * 100));
              if (appleProgressLabel) appleProgressLabel.textContent = `${cur} / ${totalItemsCount}`;
            });
            globalCompleted += (pl.tracks || []).length;
            totalFoundCount += found.length;
            matched.push([pl, found]);
          }
          matched.forEach(([pl, found]) => createPlaylist(pl.name, found, pl.cover || ''));
        }

        const notFound = totalItemsCount - totalFoundCount;
        if (appleProgressWrap) appleProgressWrap.classList.add('hidden');
        const finishMsg = notFound > 0
          ? `Imported ${totalFoundCount} songs (${notFound} skipped)`
          : `Imported ${totalFoundCount} songs`;
        if (appleStatus) {
          appleStatus.textContent = finishMsg;
          appleStatus.style.color = 'var(--md-sys-color-primary, #6750A4)';
          appleStatus.classList.remove('hidden');
        }
        if (typeof showToast === 'function') showToast(finishMsg, 'success');

        if (btnConfirmAppleImport) {
          btnConfirmAppleImport.disabled = false;
          if (appleBtnIcon) appleBtnIcon.classList.add('hidden');
          if (appleBtnText) appleBtnText.textContent = 'Done';
          btnConfirmAppleImport.dataset.action = 'done';
        }
        if (btnCancelAppleImport) btnCancelAppleImport.disabled = false;
      } catch (err) {
        if (appleProgressWrap) appleProgressWrap.classList.add('hidden');
        if (appleStatus) {
          appleStatus.textContent = importErrorText(err);
          appleStatus.style.color = 'var(--md-sys-color-error, #ba1a1a)';
          appleStatus.classList.remove('hidden');
        }
        if (btnConfirmAppleImport) btnConfirmAppleImport.disabled = false;
        if (btnCancelAppleImport) btnCancelAppleImport.disabled = false;
      } finally {
        if (btnApplePickFiles) btnApplePickFiles.disabled = false;
        if (appleChkLikes) appleChkLikes.disabled = false;
        if (appleChkPlaylists) appleChkPlaylists.disabled = false;
      }
      return;
    }

    const url = appleImportUrl ? appleImportUrl.value.trim() : '';
    if (!url) {
      const errInfo = classifyImportError('apple', 404, 'invalid apple music playlist url');
      showImportError(appleLinkError, errInfo);
      return;
    }

    clearImportError(appleLinkError);
    if (appleStatus) {
      appleStatus.classList.add('hidden');
      appleStatus.textContent = '';
    }
    if (appleImportUrl) appleImportUrl.disabled = true;
    if (appleImportTarget) appleImportTarget.disabled = true;
    if (appleTargetTrigger) appleTargetTrigger.disabled = true;
    if (btnConfirmAppleImport) btnConfirmAppleImport.disabled = true;
    if (btnCancelAppleImport) btnCancelAppleImport.disabled = true;

    if (appleProgressWrap) appleProgressWrap.classList.remove('hidden');
    if (appleProgressLabel) appleProgressLabel.textContent = '0 / 0';
    const wavy = appleWavyContainer ? createWavyProgress(appleWavyContainer) : { set() {} };
    wavy.set(0);

    try {
      const res = await fetch(`http://127.0.0.1:${state.serverPort}/api/apple-import?url=${encodeURIComponent(url)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !Array.isArray(data.tracks) || data.tracks.length === 0) {
        if (appleProgressWrap) appleProgressWrap.classList.add('hidden');
        const errInfo = classifyImportError('apple', res.status, data);
        showImportError(appleLinkError, errInfo);
        if (appleImportUrl) appleImportUrl.disabled = false;
        if (appleImportTarget) appleImportTarget.disabled = false;
        if (appleTargetTrigger) appleTargetTrigger.disabled = false;
        if (btnConfirmAppleImport) btnConfirmAppleImport.disabled = false;
        if (btnCancelAppleImport) btnCancelAppleImport.disabled = false;
        return;
      }

      const tracks = data.tracks;
      const total = tracks.length;
      if (appleProgressLabel) appleProgressLabel.textContent = `0 / ${total}`;

      const foundTracks = await matchSpotifyTracks(tracks, (/** @type {number} */ completed, /** @type {number} */ tot) => {
        wavy.set(Math.round((completed / tot) * 100));
        if (appleProgressLabel) appleProgressLabel.textContent = `${completed} / ${tot}`;
      });
      const notFound = total - foundTracks.length;

      const targetVal = appleImportTarget ? appleImportTarget.value : 'new';
      if (targetVal === 'new') {
        rememberSource(createPlaylist(data.name || 'Apple Music Playlist', foundTracks, data.cover || ''), 'apple', url, tracks);
      } else {
        const pl = state.playlists.find((p) => p.id === targetVal);
        if (pl) {
          if (!pl.cover && data.cover) pl.cover = data.cover;
          const existingIds = new Set(pl.tracks.map((t) => t.id));
          const newTracks = foundTracks.filter((/** @type {UrielTrack} */ t) => !existingIds.has(t.id));
          pl.tracks.push(...newTracks.map(stampAddedAt));
          localStorage.setItem('devsize_playlists', JSON.stringify(state.playlists));
          renderPlaylistsList();
        }
      }

      if (appleProgressWrap) appleProgressWrap.classList.add('hidden');
      let finishMsg = notFound > 0
        ? `Imported ${foundTracks.length} songs (${notFound} skipped)`
        : `Imported ${foundTracks.length} songs`;
      if (data.hasMore) {
        finishMsg += `. Imported the first ${tracks.length} songs. Use Export files to import everything.`;
      }
      if (appleStatus) {
        appleStatus.textContent = finishMsg;
        appleStatus.style.color = 'var(--md-sys-color-primary, #6750A4)';
        appleStatus.classList.remove('hidden');
      }
      if (typeof showToast === 'function') showToast(finishMsg, 'success');

      if (btnConfirmAppleImport) {
        btnConfirmAppleImport.disabled = false;
        if (appleBtnIcon) appleBtnIcon.classList.add('hidden');
        if (appleBtnText) appleBtnText.textContent = 'Done';
        btnConfirmAppleImport.dataset.action = 'done';
      }
      if (btnCancelAppleImport) btnCancelAppleImport.disabled = false;
    } catch (err) {
      if (appleProgressWrap) appleProgressWrap.classList.add('hidden');
      const errInfo = classifyImportError('apple', err, err instanceof Error ? err.message : undefined);
      showImportError(appleLinkError, errInfo);
      if (appleImportUrl) appleImportUrl.disabled = false;
      if (appleImportTarget) appleImportTarget.disabled = false;
      if (appleTargetTrigger) appleTargetTrigger.disabled = false;
      if (btnConfirmAppleImport) btnConfirmAppleImport.disabled = false;
      if (btnCancelAppleImport) btnCancelAppleImport.disabled = false;
    }
  }

  if (btnOpenAppleImport) btnOpenAppleImport.addEventListener('click', openAppleImportModal);
  if (btnCancelAppleImport) btnCancelAppleImport.addEventListener('click', closeAppleImportModal);
  if (btnConfirmAppleImport) btnConfirmAppleImport.addEventListener('click', handleAppleImportAction);
  if (appleImportUrl) {
    appleImportUrl.addEventListener('input', () => clearImportError(appleLinkError));
    appleImportUrl.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleAppleImportAction();
      }
    });
  }

  const linkImportModal = /** @type {HTMLElement} */ (document.getElementById('link-import-modal'));
  const btnOpenLinkImport = /** @type {HTMLButtonElement} */ (document.getElementById('btn-open-link-import'));
  const btnCancelLinkImport = /** @type {HTMLButtonElement} */ (document.getElementById('btn-cancel-link-import'));
  const btnConfirmLinkImport = /** @type {HTMLButtonElement} */ (document.getElementById('btn-confirm-link-import'));
  const linkImportUrl = /** @type {HTMLInputElement} */ (document.getElementById('link-import-url'));
  const linkImportStatus = /** @type {HTMLElement} */ (document.getElementById('link-import-status'));
  const linkImportError = /** @type {HTMLElement} */ (document.getElementById('link-import-error'));
  const linkImportTitle = /** @type {HTMLElement} */ (document.getElementById('link-import-title'));
  const linkModesContainer = /** @type {HTMLElement} */ (document.getElementById('link-modes'));
  const linkImportProgressWrap = /** @type {HTMLElement} */ (document.getElementById('link-import-progress-wrap'));
  const linkImportProgressLabel = /** @type {HTMLElement} */ (document.getElementById('link-import-progress-label'));
  const linkImportWavyContainer = /** @type {HTMLElement} */ (document.getElementById('link-import-wavy-container'));
  const btnGoogleLogin = /** @type {HTMLButtonElement} */ (document.getElementById('btn-google-login'));
  const btnGoogleLogout = /** @type {HTMLButtonElement} */ (document.getElementById('btn-google-logout'));
  const googleLoginStatus = /** @type {HTMLElement} */ (document.getElementById('google-login-status'));
  const googleChkLikes = /** @type {HTMLInputElement} */ (document.getElementById('google-chk-likes'));
  const googleChkPlaylists = /** @type {HTMLInputElement} */ (document.getElementById('google-chk-playlists'));
  let currentLinkImportMode = 'link';
  let currentLinkImportPlatform = '';
  let googleConnected = false;
  // YouTube / YouTube Music "Log in" (desktop): the Google login lives in its own browser storage in main.js
  // (google-library.js), one per profile; this page only learns whether it is logged in and gets the songs back
  const googleApi = () => (window.electronAPI && typeof window.electronAPI.googleImportLibrary === 'function' && !window.electronAPI.isMobile ? /** @type {UrielDesktopApi} */ (window.electronAPI) : null);
  const googleProfile = () => (window.UrielProfiles && window.UrielProfiles.id) || 'default';

  // Settings → Integrations → YouTube → "Play with my YouTube sign-in" (computers: yt-dlp uses the Google login of
  // the library import, so songs play while YouTube is asking this address to prove it isn't a bot)
  const ytSigninToggle = /** @type {HTMLButtonElement} */ (document.getElementById('toggle-yt-signin'));
  const ytSigninBtn = /** @type {HTMLButtonElement} */ (document.getElementById('btn-yt-signin'));
  const ytSigninStatus = /** @type {HTMLElement} */ (document.getElementById('yt-signin-status'));
  const YT_SIGNIN_HINT = ytSigninStatus ? ytSigninStatus.textContent : '';
  function showYtSignin(/** @type {{ enabled?: boolean, loggedIn?: boolean, error?: string } | null | undefined} */ st) {
    if (!ytSigninToggle || !st) return;
    ytSigninToggle.classList.toggle('active', !!st.enabled);
    if (ytSigninBtn) ytSigninBtn.hidden = !!st.loggedIn;
    if (ytSigninStatus) {
      I18N.text(ytSigninStatus, st.error || (st.enabled ? 'On: songs are looked up with your YouTube sign-in' : YT_SIGNIN_HINT));
    }
  }
  async function refreshYtSignin() {
    const api = window.electronAPI;
    if (!ytSigninToggle || !api || !api.ytSigninStatus) return;
    try { showYtSignin(await api.ytSigninStatus(googleProfile())); } catch (e) {}
  }
  if (ytSigninToggle && window.electronAPI && window.electronAPI.ytSigninSet) {
    ytSigninToggle.addEventListener('click', async () => {
      const api = /** @type {UrielDesktopApi} */ (window.electronAPI);
      const enabled = !ytSigninToggle.classList.contains('active');
      // turning it on without a sign-in: sign in first (the same Google window as the library import)
      if (enabled) {
        const st = await api.ytSigninStatus(googleProfile()).catch(() => null);
        if (!st || !st.loggedIn) {
          const r = await api.googleLogin(googleProfile()).catch(() => null);
          if (!r || !r.loggedIn) { refreshYtSignin(); return; }
        }
      }
      try {
        const st = await api.ytSigninSet({ enabled, profile: googleProfile() });
        showYtSignin(st);
        if (enabled && st && st.enabled) showToast(Tm('Songs now play with your YouTube sign-in'), 'success');
      } catch (e) { refreshYtSignin(); }
    });
    if (ytSigninBtn) ytSigninBtn.addEventListener('click', async () => {
      await /** @type {UrielDesktopApi} */ (window.electronAPI).googleLogin(googleProfile()).catch(() => null);
      refreshYtSignin();
    });
    refreshYtSignin();
  }

  /** @param {string} text @param {boolean} [isError] */
  function setLinkStatus(text, isError) {
    if (!linkImportStatus) return;
    linkImportStatus.textContent = text || '';
    linkImportStatus.style.color = isError ? 'var(--md-sys-color-error, #ba1a1a)' : 'var(--md-sys-color-primary, #6750A4)';
    linkImportStatus.classList.toggle('hidden', !text);
  }

  /** @param {boolean} busy @param {string} [label] */
  function setLinkImportBusy(busy, label) {
    if (linkImportUrl) linkImportUrl.disabled = busy;
    if (btnConfirmLinkImport) {
      btnConfirmLinkImport.disabled = busy || (currentLinkImportMode === 'login' && !googleConnected);
      btnConfirmLinkImport.textContent = label || (busy ? 'Loading…' : 'Import');
    }
    if (btnCancelLinkImport) btnCancelLinkImport.disabled = busy;
    ['link-target-trigger', 'google-target-trigger', 'btn-google-login', 'btn-google-logout'].forEach((id) => { const b = /** @type {HTMLButtonElement | null} */ (document.getElementById(id)); if (b) b.disabled = busy; });
  }

  // "Import into": a new playlist, or one of yours (the hidden <select> holds the choice)
  function fillImportTarget(/** @type {string} */ prefix, /** @type {string} */ newLabel) {
    const sel = /** @type {HTMLSelectElement | null} */ (document.getElementById(`${prefix}-import-target`));
    const menu = document.getElementById(`${prefix}-target-menu`);
    const label = document.getElementById(`${prefix}-target-label`);
    const drop = document.getElementById(`${prefix}-target-dropdown`);
    // _targetBound: its click handler is on already (the dialog fills this list every time it opens)
    const trigger = /** @type {(HTMLElement & { _targetBound?: boolean }) | null} */ (document.getElementById(`${prefix}-target-trigger`));
    if (!sel || !menu) return;
    sel.innerHTML = '';
    menu.innerHTML = '';
    const add = (/** @type {string} */ value, /** @type {string} */ text, /** @type {boolean} */ selected) => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = text;
      sel.appendChild(opt);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'm3-dropdown-option' + (selected ? ' selected' : '');
      b.dataset.value = value;
      b.textContent = text;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        sel.value = value;
        if (label) label.textContent = text;
        menu.querySelectorAll('.m3-dropdown-option').forEach((/** @type {Element} */ o) => o.classList.toggle('selected', o === b));
        if (drop) drop.classList.remove('open');
      });
      menu.appendChild(b);
    };
    add('new', newLabel, true);
    state.playlists.forEach((p) => add(p.id, p.name || 'untitled', false));
    sel.value = 'new';
    if (label) label.textContent = newLabel;
    if (trigger && drop && !trigger._targetBound) {
      trigger._targetBound = true;
      trigger.addEventListener('click', (/** @type {MouseEvent} */ e) => { e.stopPropagation(); drop.classList.toggle('open'); });
      document.addEventListener('click', () => drop.classList.remove('open'));
    }
  }

  // ---- where an imported playlist came from, and Sync (Riff 0.7) ----
  // A playlist made from a link keeps the link, when, and which of its songs were there (by id, or by title and
  // artist for Spotify, Apple Music and Yandex, whose songs are matched on YouTube). Sync reads the link again
  // and adds only the songs that are new there: songs taken out here by hand don't come back.
  const sourceKey = (/** @type {UrielTrack} */ t) => (t && t.id ? String(t.id) : `${normalizeImportText(t && t.title)}|${normalizeImportText(t && t.artist)}`);
  function rememberSource(/** @type {UrielPlaylist | null} */ pl, /** @type {string} */ kind, /** @type {string} */ url, /** @type {UrielTrack[]} */ from) {
    if (!pl || !url) return;
    pl.source = { kind, url, at: Date.now(), keys: (from || []).map(sourceKey) };
    localStorage.setItem('devsize_playlists', JSON.stringify(state.playlists));
    if (state.currentPlaylistId === pl.id) openPlaylistDetail(pl.id);
  }
  const MATCHED = new Set(['spotify', 'apple', 'yandex']);
  /** @type {Record<string, string>} */
  const READ_FROM = { spotify: 'spotify-import', apple: 'apple-import', yandex: 'yandex-import' };
  let syncing = false;
  async function syncPlaylistFromSource(/** @type {UrielPlaylist} */ pl) {
    const src = pl && pl.source;
    if (!src || !src.url || syncing) return;
    syncing = true;
    showToast(Tm('Syncing {0}…', pl.name), 'info');
    try {
      const res = await fetch(`http://127.0.0.1:${state.serverPort}/api/${READ_FROM[src.kind] || 'playlist-import'}?url=${encodeURIComponent(src.url)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !Array.isArray(data.tracks)) { showToast(Tm("Couldn't read the playlist there"), 'error'); return; }
      const known = new Set(src.keys || []);
      const fresh = data.tracks.filter((/** @type {UrielTrack} */ t) => !known.has(sourceKey(t)));
      const found = fresh.length && MATCHED.has(src.kind) ? await matchSpotifyTracks(fresh, () => {}) : fresh;
      const add = found.filter((/** @type {UrielTrack} */ t) => !pl.tracks.some((x) => isSameTrack(x, t)));
      pl.tracks.push(...add.map(stampAddedAt));
      pl.source = { ...src, at: Date.now(), keys: data.tracks.map(sourceKey) };
      localStorage.setItem('devsize_playlists', JSON.stringify(state.playlists));
      renderPlaylistsList();
      if (state.currentPlaylistId === pl.id) openPlaylistDetail(pl.id);
      showToast(add.length ? Tm('Added {0} new songs', add.length) : Tm('Already up to date'), 'success');
    } catch (e) {
      showToast(Tm("Couldn't read the playlist there"), 'error');
    } finally {
      syncing = false;
    }
  }

  // ---- Check matches: songs in a playlist that are karaoke, a cover, an acoustic version or a mashup ----
  // A playlist imported from a link is read again and each of its songs checked against the one in its place;
  // any playlist's songs whose own title or uploader says they're another version are looked up as well.
  // Nothing changes until the listener picks the swaps in the dialog.
  const checkModal = /** @type {HTMLElement} */ (document.getElementById('check-matches-modal'));
  const checkList = /** @type {HTMLElement} */ (document.getElementById('check-matches-list'));
  const checkStatus = /** @type {HTMLElement} */ (document.getElementById('check-matches-status'));
  const btnConfirmCheck = /** @type {HTMLButtonElement} */ (document.getElementById('btn-confirm-check-matches'));
  /** @type {Record<string, string>} */
  const SOURCE_LABEL = { spotify: 'Spotify', apple: 'Apple Music', yandex: 'Yandex Music' };
  /** @type {{ pl: UrielPlaylist, swaps: { track: UrielTrack, next: UrielTrack, why: string }[] } | null} */
  let checking = null;
  // a newer check (or Cancel) makes an older one stop
  let checkRun = 0;

  // which song of the playlist stands for a song of the source: the one matched for it, or else the closest title
  function standIn(/** @type {UrielPlaylist} */ pl, /** @type {UrielTrack} */ s, /** @type {Set<UrielTrack>} */ taken) {
    const key = sourceKey(s);
    const exact = pl.tracks.find((t) => !taken.has(t) && t.from && sourceKey(t.from) === key);
    if (exact) return exact;
    const want = window.trackMatch.cleanTitle(s.title, window.trackMatch.splitArtists(s.artist));
    let best = null;
    let bestSim = 0.5;
    for (const t of pl.tracks) {
      if (taken.has(t) || t.from) continue;
      const sim = window.trackMatch.titleSimilarity(want, window.trackMatch.cleanTitle(t.title, window.trackMatch.splitArtists(t.artist)));
      if (sim > bestSim) { best = t; bestSim = sim; }
    }
    return best;
  }

  async function checkPlaylistMatches(/** @type {UrielPlaylist} */ pl) {
    if (!pl || !checkModal) return;
    const run = ++checkRun;
    checking = null;
    checkList.innerHTML = '';
    checkStatus.textContent = T('Checking the songs…');
    btnConfirmCheck.disabled = true;
    openModal(checkModal);
    try {
      /** @type {{ track: UrielTrack, want: Partial<UrielImportSong>, why: string }[]} */
      const todo = [];
      const src = pl.source;
      if (src && src.url && MATCHED.has(src.kind)) {
        const res = await fetch(`http://127.0.0.1:${state.serverPort}/api/${READ_FROM[src.kind]}?url=${encodeURIComponent(src.url)}`);
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success && Array.isArray(data.tracks)) {
          /** @type {Set<UrielTrack>} */
          const taken = new Set();
          for (const s of data.tracks) {
            const t = standIn(pl, s, taken);
            if (!t) continue;
            taken.add(t);
            if (!window.trackMatch.pickBestMatch(s, [t])) todo.push({ track: t, want: s, why: String(Tm('Not the song in {0}', SOURCE_LABEL[src.kind] || src.kind)) });
          }
        }
      }
      for (const t of pl.tracks) {
        if (todo.some((x) => x.track === t)) continue;
        const reasons = window.trackMatch.suspectReasons(t);
        const want = reasons.length ? t.from || window.trackMatch.originalOf(t) : null;
        if (want) todo.push({ track: t, want, why: reasons.join(', ') });
      }
      if (run !== checkRun) return;
      if (!todo.length) { checkStatus.textContent = T('Every song looks right'); return; }
      checkStatus.textContent = todo.length === 1 ? T('Looking for 1 song…') : String(Tm('Looking for {0} songs…', todo.length));
      const found = await matchSpotifyTracks(todo.map((x) => x.want), (done, total) => { if (run === checkRun) checkStatus.textContent = String(Tm('Looking for songs… {0} of {1}', done, total)); });
      if (run !== checkRun) return;
      /** @type {{ track: UrielTrack, next: UrielTrack, why: string }[]} */
      const swaps = [];
      for (const x of todo) {
        const key = sourceKey(/** @type {UrielTrack} */ (x.want));
        const next = found.find((/** @type {UrielTrack} */ f) => f.from && sourceKey(f.from) === key);
        if (next && !isSameTrack(next, x.track) && !pl.tracks.some((t) => isSameTrack(t, next))) swaps.push({ track: x.track, next, why: x.why });
      }
      if (!swaps.length) { checkStatus.textContent = T('Some songs looked off, but no better match was found'); return; }
      checkStatus.textContent = swaps.length === 1 ? T('1 song can be swapped for a better match') : String(Tm('{0} songs can be swapped for a better match', swaps.length));
      checkList.innerHTML = swaps.map((x, i) => `<label class="check-matches-row"><input type="checkbox" class="m3-checkbox" data-i="${i}" checked>` +
        `<span class="check-matches-text"><span class="check-matches-old">${escapeHtml(x.track.title || '')} · ${escapeHtml(x.track.artist || '')}</span>` +
        `<span class="check-matches-new">${escapeHtml(x.next.title || '')} · ${escapeHtml(x.next.artist || '')}</span>` +
        `<span class="check-matches-why">${escapeHtml(x.why)}</span></span></label>`).join('');
      checking = { pl, swaps };
      btnConfirmCheck.disabled = false;
    } catch (e) {
      if (run === checkRun) checkStatus.textContent = T("Couldn't check the songs right now");
    }
  }

  if (checkModal) {
    /** @type {HTMLElement} */ (document.getElementById('btn-cancel-check-matches')).addEventListener('click', () => { checkRun++; checking = null; closeModal(checkModal); });
    checkList.addEventListener('change', () => { btnConfirmCheck.disabled = !checkList.querySelector('input:checked'); });
    btnConfirmCheck.addEventListener('click', () => {
      if (!checking) return;
      const { pl, swaps } = checking;
      const picked = [.../** @type {NodeListOf<HTMLInputElement>} */ (checkList.querySelectorAll('input:checked'))].map((b) => swaps[Number(b.dataset.i)]);
      checking = null;
      closeModal(checkModal);
      /** @type {{ at: number, track: UrielTrack }[]} */
      const undo = [];
      for (const x of picked) {
        const at = pl.tracks.indexOf(x.track);
        if (at === -1) continue;
        // the new song takes the old one's place and when it was added
        pl.tracks[at] = { ...x.next, addedAt: x.track.addedAt };
        undo.push({ at, track: x.track });
      }
      if (!undo.length) return;
      const save = () => {
        localStorage.setItem('devsize_playlists', JSON.stringify(state.playlists));
        renderPlaylistsList();
        if (state.currentPlaylistId === pl.id) openPlaylistDetail(pl.id);
      };
      save();
      showUndoToast(undo.length === 1 ? Tm('Swapped 1 song') : Tm('Swapped {0} songs', undo.length), () => {
        for (const u of undo) pl.tracks[u.at] = u.track;
        save();
      });
    });
  }

  // songs into the playlist picked under "Import into" (or a new one, opened unless several come in a row);
  // returns how many went in
  /** @param {{ kind: string, url: string, from: UrielTrack[] } | null} [source] where a new playlist came from, for Sync */
  function addImportedTracks(/** @type {string} */ targetId, /** @type {string} */ name, /** @type {UrielTrack[]} */ tracks, /** @type {string} */ cover, open = true, source = null) {
    const target = targetId && targetId !== 'new' ? state.playlists.find((p) => p.id === targetId) : null;
    if (!target) {
      const pl = createPlaylist(name || 'Imported playlist', tracks, cover || '', { open });
      if (pl && source) rememberSource(pl, source.kind, source.url, source.from);
      return pl ? pl.tracks.length : 0;
    }
    if (!target.cover && cover) target.cover = cover;
    const fresh = tracks.filter((t) => !target.tracks.some((x) => isSameTrack(x, t)));
    target.tracks.push(...fresh.map(stampAddedAt));
    localStorage.setItem('devsize_playlists', JSON.stringify(state.playlists));
    renderPlaylistsList();
    if (state.currentView === 'playlist-detail' && state.currentPlaylistId === target.id) openPlaylistDetail(target.id);
    return fresh.length;
  }

  function updateGoogleAuthUI() {
    if (googleLoginStatus) {
      googleLoginStatus.textContent = googleConnected ? 'Connected' : 'Not connected';
      googleLoginStatus.style.color = googleConnected ? 'var(--md-sys-color-primary, #6750A4)' : 'var(--md-sys-color-outline)';
    }
    if (btnGoogleLogin) btnGoogleLogin.textContent = googleConnected ? 'Switch account' : 'Log in with Google';
    if (btnGoogleLogout) btnGoogleLogout.classList.toggle('hidden', !googleConnected);
    if (currentLinkImportMode === 'login' && btnConfirmLinkImport && btnConfirmLinkImport.dataset.action !== 'done') btnConfirmLinkImport.disabled = !googleConnected;
  }

  async function checkGoogleAuthStatus() {
    const api = googleApi();
    try { googleConnected = !!(api && (await api.googleAuthStatus(googleProfile())).loggedIn); } catch (e) { googleConnected = false; }
    updateGoogleAuthUI();
  }

  function setLinkImportMode(/** @type {string | undefined} */ mode) {
    currentLinkImportMode = mode === 'login' && googleApi() ? 'login' : 'link';
    if (linkModesContainer) /** @type {NodeListOf<HTMLElement>} */ (linkModesContainer.querySelectorAll('button')).forEach((b) => b.classList.toggle('active', b.dataset.mode === currentLinkImportMode));
    if (linkImportModal) /** @type {NodeListOf<HTMLElement>} */ (linkImportModal.querySelectorAll('.link-pane')).forEach((p) => p.classList.toggle('hidden', p.dataset.mode !== currentLinkImportMode));
    clearImportError(linkImportError);
    setLinkStatus('');
    if (btnConfirmLinkImport && btnConfirmLinkImport.dataset.action !== 'done') {
      btnConfirmLinkImport.textContent = 'Import';
      btnConfirmLinkImport.disabled = currentLinkImportMode === 'login' && !googleConnected;
    }
    if (currentLinkImportMode === 'login') checkGoogleAuthStatus();
  }

  if (linkModesContainer) /** @type {NodeListOf<HTMLElement>} */ (linkModesContainer.querySelectorAll('button')).forEach((b) => b.addEventListener('click', () => setLinkImportMode(b.dataset.mode)));

  if (btnGoogleLogin) {
    btnGoogleLogin.addEventListener('click', async () => {
      const api = googleApi();
      if (!api) return;
      if (googleLoginStatus) { googleLoginStatus.textContent = 'Logging in…'; googleLoginStatus.style.color = 'var(--md-sys-color-on-surface-variant)'; }
      try { googleConnected = !!(await api.googleLogin(googleProfile())).loggedIn; } catch (e) {}
      updateGoogleAuthUI();
      // Google often refuses sign-ins inside an app window ("This browser or app may not be secure", #10):
      // say so, and point to what still works without a login
      if (!googleConnected && googleLoginStatus) {
        googleLoginStatus.textContent = T('Not connected. If Google said this browser or app may not be secure, it blocks sign-ins inside apps: import your public playlists with their link instead.');
      }
    });
  }
  if (btnGoogleLogout) {
    btnGoogleLogout.addEventListener('click', async () => {
      const api = googleApi();
      try { if (api) await api.googleLogout(googleProfile()); } catch (e) {}
      googleConnected = false;
      updateGoogleAuthUI();
    });
  }

  function openLinkImportModal(platform = '') {
    if (!linkImportModal) return;
    currentLinkImportPlatform = platform || '';
    clearImportError(linkImportError);
    /** @type {Record<string, string>} */
    const titles = { youtube: 'Import from YouTube', ytmusic: 'Import from YouTube Music', soundcloud: 'Import from SoundCloud', yandex: 'Import from Yandex Music' };
    if (linkImportTitle) linkImportTitle.textContent = T(titles[platform] || 'Import from link');
    // logging in to Google works for YouTube and YouTube Music, and only in the desktop app
    if (linkModesContainer) linkModesContainer.classList.toggle('hidden', !(googleApi() && (platform === 'youtube' || platform === 'ytmusic')));
    if (linkImportUrl) {
      linkImportUrl.value = '';
      linkImportUrl.disabled = false;
      if (platform === 'youtube') {
        linkImportUrl.placeholder = T('Paste a YouTube playlist or video link');
      } else if (platform === 'ytmusic') {
        linkImportUrl.placeholder = T('Paste a YouTube Music link');
      } else if (platform === 'soundcloud') {
        linkImportUrl.placeholder = T('Paste a SoundCloud playlist or song link');
      } else if (platform === 'yandex') {
        linkImportUrl.placeholder = T('Paste a Yandex Music playlist, album or song link');
      } else {
        linkImportUrl.placeholder = T('Paste a YouTube, YouTube Music, SoundCloud or Yandex Music link');
      }
    }
    fillImportTarget('link', T('New playlist'));
    fillImportTarget('google', T('Separate playlists'));
    if (linkImportProgressWrap) linkImportProgressWrap.classList.add('hidden');
    if (linkImportWavyContainer) linkImportWavyContainer.innerHTML = '';
    if (btnConfirmLinkImport) btnConfirmLinkImport.dataset.action = 'import';
    setLinkImportMode('link');
    setLinkImportBusy(false);
    openModal(linkImportModal);
    if (linkImportUrl) linkImportUrl.focus();
  }

  function closeLinkImportModal() {
    if (linkImportModal) closeModal(linkImportModal);
  }

  function linkImportDone(/** @type {string} */ message) {
    if (linkImportProgressWrap) linkImportProgressWrap.classList.add('hidden');
    setLinkImportBusy(false, 'Done');
    if (btnConfirmLinkImport) { btnConfirmLinkImport.disabled = false; btnConfirmLinkImport.dataset.action = 'done'; }
    setLinkStatus(message);
    showToast(message, 'success');
  }

  function linkImportProgress() {
    if (linkImportProgressWrap) linkImportProgressWrap.classList.remove('hidden');
    if (linkImportProgressLabel) linkImportProgressLabel.textContent = '0 / 0';
    const wavy = linkImportWavyContainer ? createWavyProgress(linkImportWavyContainer) : { set() {} };
    wavy.set(0);
    return (/** @type {number} */ done, /** @type {number} */ total) => {
      wavy.set(total ? Math.round((done / total) * 100) : 0);
      if (linkImportProgressLabel) linkImportProgressLabel.textContent = `${done} / ${total}`;
    };
  }

  // Yandex Music: the server reads the playlist (titles and artists), then each song is found on YouTube
  async function handleYandexLinkImport(/** @type {string} */ url) {
    const progress = linkImportProgress();
    const res = await fetch(`http://127.0.0.1:${state.serverPort}/api/yandex-import?url=${encodeURIComponent(url)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success || !Array.isArray(data.tracks) || !data.tracks.length) {
      if (linkImportProgressWrap) linkImportProgressWrap.classList.add('hidden');
      showImportError(linkImportError, classifyImportError('link', res.status, data));
      setLinkImportBusy(false);
      return;
    }
    progress(0, data.tracks.length);
    let found;
    try {
      found = await matchSpotifyTracks(data.tracks, progress);
    } catch (err) {
      if (linkImportProgressWrap) linkImportProgressWrap.classList.add('hidden');
      setLinkStatus(importErrorText(err, 'Import failed'), true);
      setLinkImportBusy(false);
      return;
    }
    const target = /** @type {HTMLSelectElement} */ (document.getElementById('link-import-target'));
    const added = addImportedTracks(target ? target.value : 'new', data.name || 'Yandex Music playlist', found, data.cover || '', true, { kind: 'yandex', url, from: data.tracks });
    const missing = data.tracks.length - found.length;
    linkImportDone(missing > 0 ? `Imported ${added} songs. ${missing} not found on YouTube.` : `Imported ${added} songs.`);
  }

  async function handleGoogleLoginImport() {
    const api = googleApi();
    if (!api) return;
    const doLikes = !!(googleChkLikes && googleChkLikes.checked);
    const doPlaylists = !!(googleChkPlaylists && googleChkPlaylists.checked);
    if (!doLikes && !doPlaylists) { setLinkStatus('Pick liked songs, playlists or both', true); return; }
    clearImportError(linkImportError);
    setLinkImportBusy(true);
    setLinkStatus('Reading your library…');
    try {
      const res = await api.googleImportLibrary({ profile: googleProfile(), platform: currentLinkImportPlatform === 'ytmusic' ? 'ytmusic' : 'youtube', doLikes, doPlaylists });
      if (!res || !res.success) {
        const loggedOut = !!(res && res.code === 'not_logged_in');
        if (loggedOut) googleConnected = false;
        setLinkImportBusy(false);
        updateGoogleAuthUI();
        setLinkStatus(loggedOut ? 'Google logged Uriel out. Log in again.' : `Couldn't read your library: ${(res && res.error) || 'try again later'}`, true);
        return;
      }
      const likes = Array.isArray(res.likes) ? res.likes : [];
      const playlists = Array.isArray(res.playlists) ? res.playlists : [];
      const total = likes.length + playlists.reduce((/** @type {number} */ n, /** @type {{ tracks?: unknown }} */ p) => n + (Array.isArray(p.tracks) ? p.tracks.length : 0), 0);
      if (!total) { setLinkStatus('No songs found to import', true); setLinkImportBusy(false); return; }
      const progress = linkImportProgress();
      let done = 0;
      // liked songs become favorites of the open profile
      let newFavorites = 0;
      for (const t of likes) {
        if (!isFavoriteSong(t)) { state.favorites.push(stampAddedAt(t)); newFavorites++; }
        progress(++done, total);
      }
      if (newFavorites) {
        localStorage.setItem('devsize_favorites', JSON.stringify(state.favorites));
        updateFavoritesBadge();
        updateFavoriteIcon();
        if (state.currentView === 'favorites') renderFavoritesView();
        window.dispatchEvent(new Event('uriel:library'));
      }
      const target = /** @type {HTMLSelectElement} */ (document.getElementById('google-import-target'));
      const targetId = target ? target.value : 'new';
      let added = 0;
      for (const pl of playlists) {
        const tracks = Array.isArray(pl.tracks) ? pl.tracks : [];
        if (tracks.length) added += addImportedTracks(targetId, pl.name, tracks, pl.cover || '', false);
        done += tracks.length;
        progress(done, total);
      }
      const parts = [];
      if (doLikes) parts.push(`${newFavorites} new favorite${newFavorites === 1 ? '' : 's'}`);
      if (doPlaylists) parts.push(`${playlists.length} playlist${playlists.length === 1 ? '' : 's'} (${added} songs)`);
      linkImportDone(`Imported ${parts.join(' and ')}.`);
    } catch (err) {
      if (linkImportProgressWrap) linkImportProgressWrap.classList.add('hidden');
      setLinkImportBusy(false);
      setLinkStatus("Couldn't read your library. Check your connection and try again.", true);
    }
  }

  async function handleLinkImportAction() {
    if (btnConfirmLinkImport && btnConfirmLinkImport.dataset.action === 'done') { closeLinkImportModal(); return; }
    if (currentLinkImportMode === 'login') { await handleGoogleLoginImport(); return; }
    clearImportError(linkImportError);
    const url = linkImportUrl ? linkImportUrl.value.trim() : '';
    if (window.UrielShare && window.UrielShare.payloadFrom(url)) { closeLinkImportModal(); importSharedPlaylist(url); return; }
    if (!url) {
      const errInfo = classifyImportError('link', 404, 'unsupported link');
      showImportError(linkImportError, errInfo);
      return;
    }

    setLinkStatus('');
    setLinkImportBusy(true);

    try {
      if (/^https?:\/\/(?:[\w-]+\.)*music\.yandex\./i.test(url) || (currentLinkImportPlatform === 'yandex' && /yandex\./i.test(url))) {
        await handleYandexLinkImport(url);
        return;
      }
      if (url.includes('soundcloud.com')) setPlatform('soundcloud', false);
      else if (url.includes('music.youtube.com')) setPlatform('ytmusic', false);
      else if (url.includes('youtube.com') || url.includes('youtu.be')) setPlatform('youtube', false);

      const res = await fetch(`http://127.0.0.1:${state.serverPort}/api/playlist-import?url=${encodeURIComponent(url)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data || !data.success || !Array.isArray(data.tracks) || data.tracks.length === 0) {
        const errInfo = classifyImportError('link', res.status, data);
        showImportError(linkImportError, errInfo);
        setLinkImportBusy(false);
        return;
      }
      const target = /** @type {HTMLSelectElement} */ (document.getElementById('link-import-target'));
      const targetId = target ? target.value : 'new';
      const kind = url.includes('soundcloud.com') ? 'soundcloud' : url.includes('music.youtube.com') ? 'ytmusic' : 'youtube';
      const added = addImportedTracks(targetId, data.name, data.tracks, data.cover || '', true, { kind, url, from: data.tracks });
      showToast(`Imported ${added} songs`, 'success');
      closeLinkImportModal();
    } catch (err) {
      if (linkImportProgressWrap) linkImportProgressWrap.classList.add('hidden');
      const errInfo = classifyImportError('link', err, err instanceof Error ? err.message : undefined);
      showImportError(linkImportError, errInfo);
      setLinkImportBusy(false);
    }
  }

  const linkImportBtns = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.btn-open-link-import, #btn-open-link-import'));
  linkImportBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      // the round buttons in "Create playlist" open the importer in its place
      if (el.createPlaylistModal && el.createPlaylistModal.contains(btn)) closeModal(el.createPlaylistModal);
      if (btn.dataset.platform && btn.dataset.platform !== 'yandex') setPlatform(btn.dataset.platform, false);
      openLinkImportModal(btn.dataset.platform || '');
    });
  });
  // "Create playlist" → import from Spotify / Apple Music: the same dialogs as in Settings → Integrations
  [['btn-cpm-spotify', 'btn-open-spotify-import'], ['btn-cpm-apple', 'btn-open-apple-import']].forEach(([from, to]) => {
    const b = document.getElementById(from);
    if (b) b.addEventListener('click', () => {
      if (el.createPlaylistModal) closeModal(el.createPlaylistModal);
      const target = document.getElementById(to);
      if (target) target.click();
    });
  });
  if (btnCancelLinkImport) btnCancelLinkImport.addEventListener('click', closeLinkImportModal);
  if (btnConfirmLinkImport) btnConfirmLinkImport.addEventListener('click', handleLinkImportAction);
  if (linkImportUrl) {
    linkImportUrl.addEventListener('input', () => clearImportError(linkImportError));
    linkImportUrl.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleLinkImportAction();
      }
    });
  }
};
