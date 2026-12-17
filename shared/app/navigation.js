// @ts-check
// Moving between views (Home, Library and the pages in it, your files, History, Settings...), the
// stacked rounded corners of the side nav and Settings lists, and the indicator that slides to the active nav
// item. Part of app.js, which calls this once as it starts.
window.UrielApp = window.UrielApp || {};
/** @param {UrielAppDeps} deps @param {UrielNavigationPart} out */
window.UrielApp.navigation = function ({ checkToolsStatus, el, enterSettings, exitMultiSelect, highlightPlayingRow, isSpotifyHome, loadForYou, markLibraryChips, multiSel, openPanelDrawer, refreshYtSignin, renderArtistsTab, renderBlockedSettings, renderFavoritesView, renderHistoryView, renderLocalView, renderPlaylistsList, renderQueueView, renderSavedAlbums, renderSpotifyHome, state, syncHomeAmbientVisibility, updateDeviceMusicUI, updateDownloadCaptionPath, updateDownloadFolderUI, updateFxVisibility, updateMusicFolderUI, updateOfflineStorageUI }, out) {
  // Back history. Opening an album, artist or playlist page remembers the page it was opened from, with how far
  // down it was scrolled; Back opens that again, and Forward the page Back left. Picking a page in the side nav
  // starts the history over.
  const DETAIL_VIEWS = ['album', 'artist', 'playlist-detail'];
  // the pages the Library tab holds: its nav item stays marked on each of them
  const LIBRARY_VIEWS = ['library', 'favorites', 'albums', 'artists', 'playlist-detail'];
  const navLibrary = document.getElementById('nav-library');
  const viewLibrary = document.getElementById('view-library');
  /** @typedef {{ view: string, reopen: (() => void) | null, scrollTop: number }} BackEntry */
  /** @type {BackEntry[]} */
  const backStack = [];
  /** @type {BackEntry[]} */
  const forwardStack = [];
  const btnBack = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-nav-back'));
  const btnForward = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-nav-forward'));
  const updateArrows = () => {
    if (btnBack) btnBack.disabled = !backStack.length;
    if (btnForward) btnForward.disabled = !forwardStack.length;
  };
  /** @returns {BackEntry} */
  const here = () => {
    const main = document.querySelector('.main-content');
    return { view: state.currentView, reopen: reopenCurrent, scrollTop: main ? main.scrollTop : 0 };
  };
  // opens the album, artist or playlist on screen again (null for the other pages)
  /** @type {(() => void) | null} */
  let reopenCurrent = null;
  let goingBack = false;

  // called by a page that is about to open, with how to open it again later
  function rememberView(/** @type {() => void} */ reopen) {
    if (!goingBack) {
      backStack.push(here());
      if (backStack.length > 30) backStack.shift();
      forwardStack.length = 0;
    }
    reopenCurrent = reopen;
    updateArrows();
  }

  function canGoBack() { return backStack.length > 0; }

  // opens a page from the history; the page on screen goes on the other list
  function reopenEntry(/** @type {BackEntry | undefined} */ entry, /** @type {BackEntry[]} */ other) {
    if (entry) other.push(here());
    goingBack = true;
    if (entry && entry.reopen) entry.reopen(); else switchView(entry ? entry.view : 'discover');
    goingBack = false;
    if (entry) restoreScroll(entry.scrollTop);
    updateArrows();
  }
  const goBack = () => reopenEntry(backStack.pop(), forwardStack);
  const goForward = () => { if (forwardStack.length) reopenEntry(forwardStack.pop(), backStack); };

  if (btnBack) btnBack.addEventListener('click', () => { if (backStack.length) goBack(); });
  if (btnForward) btnForward.addEventListener('click', goForward);
  // the mouse's own back and forward buttons, and Alt+Left / Alt+Right, as in a browser
  window.addEventListener('mouseup', (e) => {
    if (e.button === 3 && backStack.length) { e.preventDefault(); goBack(); }
    else if (e.button === 4) { e.preventDefault(); goForward(); }
  });
  window.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === 'ArrowLeft' && backStack.length) { e.preventDefault(); goBack(); }
    else if (e.key === 'ArrowRight' && forwardStack.length) { e.preventDefault(); goForward(); }
  });

  // an artist or album may still be loading its songs: keep trying for a moment until the page is tall enough to
  // scroll that far
  function restoreScroll(/** @type {number} */ top) {
    const main = document.querySelector('.main-content');
    if (!main || !top) return;
    let tries = 0;
    const attempt = () => {
      main.scrollTop = top;
      if (Math.abs(main.scrollTop - top) > 2 && ++tries < 30) setTimeout(attempt, 50);
    };
    setTimeout(attempt, 0);
  }

  function switchView(/** @type {string} */ viewName) {
    // the queue lives in the drawer now, not in its own page
    if (viewName === 'queue') { openPanelDrawer('queue'); return; }
    if (!DETAIL_VIEWS.includes(viewName)) {
      reopenCurrent = null;
      if (!goingBack) { backStack.length = 0; forwardStack.length = 0; }
      updateArrows();
    }
    state.currentView = viewName;
    if (multiSel.active) {
      const keep = (viewName === 'playlist-detail' && multiSel.context === 'playlist') || (viewName === 'favorites' && multiSel.context === 'favorites');
      if (!keep) exitMultiSelect(false);
    }

    // the page changes in this frame (it used to wait for the next one); the page being left fades out on top
    const main = /** @type {HTMLElement | null} */ (document.querySelector('.main-content'));
    const old = /** @type {HTMLElement | null} */ (document.querySelector('.content-view.active'));
    const oldBox = old && main ? { top: old.offsetTop - main.scrollTop, left: old.offsetLeft, width: old.offsetWidth, height: old.offsetHeight } : null;
    document.querySelectorAll('.content-view.leaving').forEach((v) => endLeaving(/** @type {HTMLElement} */ (v)));
    {
      document.querySelectorAll('.no-enter-anim').forEach(c => c.classList.remove('no-enter-anim'));
      [el.viewDiscover, viewLibrary, el.viewFavorites, el.viewAlbums, document.getElementById('view-artists'), el.viewLocal, el.viewHistory, el.viewQueue, el.viewPlaylistDetail, el.viewAlbum, el.viewArtist, el.viewSettings].forEach(v => {
        if (v) v.classList.remove('active');
      });

        [el.navDiscover, navLibrary, el.navFavorites, el.navAlbums, document.getElementById('nav-artists'), el.navLocal, el.navHistory, el.navQueue, el.navSettings].forEach(n => {
          if (n) n.classList.remove('active');
        });

          if (viewName === 'discover') {
            if (el.viewDiscover) el.viewDiscover.classList.add('active');
            if (el.navDiscover) el.navDiscover.classList.add('active');
            loadForYou();
            if (isSpotifyHome()) renderSpotifyHome();
          } else if (viewName === 'library') {
            if (viewLibrary) viewLibrary.classList.add('active');
            renderPlaylistsList();
          } else if (viewName === 'favorites') {
            if (el.viewFavorites) el.viewFavorites.classList.add('active');
            if (el.navFavorites) el.navFavorites.classList.add('active');
            renderFavoritesView();
          } else if (viewName === 'albums') {
            if (el.viewAlbums) el.viewAlbums.classList.add('active');
            if (el.navAlbums) el.navAlbums.classList.add('active');
            renderSavedAlbums();
          } else if (viewName === 'artists') {
            const v = document.getElementById('view-artists');
            const n = document.getElementById('nav-artists');
            if (v) v.classList.add('active');
            if (n) n.classList.add('active');
            renderArtistsTab();
          } else if (viewName === 'local') {
            if (el.viewLocal) el.viewLocal.classList.add('active');
            if (el.navLocal) el.navLocal.classList.add('active');
            renderLocalView();
          } else if (viewName === 'history') {
            if (el.viewHistory) el.viewHistory.classList.add('active');
            if (el.navHistory) el.navHistory.classList.add('active');
            renderHistoryView();
          } else if (viewName === 'queue') {
            if (el.viewQueue) el.viewQueue.classList.add('active');
            if (el.navQueue) el.navQueue.classList.add('active');
            renderQueueView();
          } else if (viewName === 'playlist-detail') {
            if (el.viewPlaylistDetail) el.viewPlaylistDetail.classList.add('active');
          } else if (viewName === 'album') {
            if (el.viewAlbum) el.viewAlbum.classList.add('active');
          } else if (viewName === 'artist') {
            if (el.viewArtist) el.viewArtist.classList.add('active');
          } else if (viewName === 'settings') {
            if (el.viewSettings) el.viewSettings.classList.add('active');
            if (el.navSettings) el.navSettings.classList.add('active');
            enterSettings();
            renderBlockedSettings(); // a linked device may have changed it
            updateOfflineStorageUI();
            updateDeviceMusicUI();
            if (typeof refreshYtSignin === 'function') refreshYtSignin(); // signed in or out from the import window
            updateMusicFolderUI();
  updateDownloadFolderUI();
  updateDownloadCaptionPath();
            checkToolsStatus(false);
          }

          if (navLibrary && LIBRARY_VIEWS.includes(viewName)) navLibrary.classList.add('active');
          if (typeof markLibraryChips === 'function') markLibraryChips(viewName);

          // the page being left stays exactly where and how big it was, on top, and fades out there (before the
          // glow and fx checks below, so they can tell Discover is still on screen)
          const leaving = !!(old && oldBox && main && !old.classList.contains('active') && !document.documentElement.classList.contains('force-reduced-motion'));
          if (leaving && old && oldBox && main) {
            old.classList.add('leaving');
            old.style.top = `${oldBox.top + main.scrollTop}px`;
            old.style.left = `${oldBox.left}px`;
            old.style.width = `${oldBox.width}px`;
            old.style.height = `${oldBox.height}px`;
            // gone when its fade has played to the end (a timer cut it off part-way when the tap's frame was slow)
            const done = () => endLeaving(old);
            old._leaveEnd = (/** @type {AnimationEvent} */ e) => { if (e.target === old) done(); };
            old.addEventListener('animationend', old._leaveEnd);
            old._leaveTimer = window.setTimeout(done, 400);
          }

          // next frame: the new view gets laid out once, then the indicator reads where the item is
          requestAnimationFrame(() => updateNavIndicator(true));

          highlightPlayingRow();
          if (typeof syncHomeAmbientVisibility === 'function') syncHomeAmbientVisibility();
          updateFxVisibility();
    }
  }

  function endLeaving(/** @type {HTMLElement} */ v) {
    clearTimeout(v._leaveTimer);
    if (v._leaveEnd) { v.removeEventListener('animationend', v._leaveEnd); v._leaveEnd = undefined; }
    v.classList.remove('leaving');
    v.style.top = v.style.left = v.style.width = v.style.height = '';
    // Discover's glow stayed while the page faded out; now it can go
    if (v === el.viewDiscover && typeof syncHomeAmbientVisibility === 'function') syncHomeAmbientVisibility();
  }

  function applyStackedRadius(/** @type {Element | Element[] | null} */ container, /** @type {string | null} */ itemSelector, /** @type {boolean} */ horizontal) {
    if (!container) return;
    const raw = Array.isArray(container) ? container : [...container.querySelectorAll(itemSelector || '*')];
    const items = raw.filter((n) => n.getBoundingClientRect().height > 1 && getComputedStyle(n).display !== 'none');
    const stackClasses = ['stack-only', 'stack-first', 'stack-mid', 'stack-last'];
    items.forEach((n, i) => {
      const target = items.length === 1 ? 'stack-only' : i === 0 ? 'stack-first' : i === items.length - 1 ? 'stack-last' : 'stack-mid';
      const needH = !!horizontal;
      if (n.classList.contains('stack-h') !== needH) n.classList.toggle('stack-h', needH);
      stackClasses.forEach((cls) => {
        if (cls === target) {
          if (!n.classList.contains(cls)) n.classList.add(cls);
        } else {
          if (n.classList.contains(cls)) n.classList.remove(cls);
        }
      });
    });
  }
  let stackRetry = false;
  function refreshStacks() {
    const sNav = document.querySelector('.sidebar-nav');
    if (sNav) {
      const all = [...sNav.querySelectorAll('.nav-item')];
      const visible = all.filter((n) => n.getBoundingClientRect().height > 1 && getComputedStyle(n).display !== 'none');
      if (all.length > 0 && visible.length === 0) {
        if (!stackRetry) {
          stackRetry = true;
          requestAnimationFrame(() => { stackRetry = false; refreshStacks(); });
        }
        return;
      }
      const div = sNav.querySelector('.rail-divider');
      if (div) {
        const divIdx = [...sNav.children].indexOf(div);
        applyStackedRadius(all.filter((n) => [...sNav.children].indexOf(n) < divIdx), null, false);
        applyStackedRadius(all.filter((n) => [...sNav.children].indexOf(n) > divIdx), null, false);
      } else {
        applyStackedRadius(all, null, false);
      }
    }
    applyStackedRadius(/** @type {HTMLElement} */ (document.querySelector('.settings-nav')), '.settings-nav-btn', false);
    applyStackedRadius(/** @type {HTMLElement} */ (document.getElementById('audio-tabs')), '.audio-tab', false);
  }

  let stackRaf = 0;
  // Marking the current item (active), a press (pressed, ripple), the sliding indicator or refreshStacks' own corner
  // classes don't change which items are shown, so those don't measure the nav again: they did on every page switch,
  // which laid out the whole page again in the frame after the tap.
  const IGNORED_CLASSES = /^(active|pressed|stack-(only|first|mid|last|h))$/;
  const classKey = (/** @type {string | null} */ c) => (c || '').split(/\s+/).filter((x) => x && !IGNORED_CLASSES.test(x)).sort().join(' ');
  const isRipple = (/** @type {Node} */ n) => n instanceof Element && (n.classList.contains('ripple') || n.classList.contains('ripple-host'));
  const matters = (/** @type {MutationRecord} */ r) => {
    if (r.type === 'childList') return ![...r.addedNodes, ...r.removedNodes].every(isRipple);
    if (isRipple(r.target) || r.target === el.navActiveIndicator) return false;
    if (r.attributeName !== 'class') return true;
    return classKey(r.oldValue) !== classKey(/** @type {Element} */ (r.target).getAttribute('class'));
  };
  const stackObserver = new MutationObserver((records) => {
    if (!records.some(matters) || stackRaf) return;
    stackRaf = requestAnimationFrame(() => { stackRaf = 0; refreshStacks(); });
  });
  ['.sidebar-nav', '.settings-nav', '#audio-tabs'].forEach((s) => { const n = document.querySelector(s); if (n) stackObserver.observe(n, { attributes: true, attributeFilter: ['class', 'style'], attributeOldValue: true, childList: true, subtree: true }); });

  let navIndicatorTimer = 0;
  let navIndicatorReady = false;
  function navIndicatorRadius(/** @type {HTMLElement} */ active) {
    const r = getComputedStyle(active).borderRadius;
    if (r && parseFloat(r) > 0) return r;
    return getComputedStyle(document.documentElement).getPropertyValue('--stack-mid').trim() || '14px';
  }
  // (the nav's stacked corners are refreshStacks' job, run by stackObserver when the nav changes: calling it here
  // measured every nav item right after a view switch, forcing an extra layout of the page)
  function updateNavIndicator(/** @type {boolean} */ animate) {
    const ind = el.navActiveIndicator;
    if (!ind) return;
    const active = /** @type {HTMLElement} */ (document.querySelector('.sidebar-nav .nav-item.active'));
    if (!active || !active.offsetParent) { ind.classList.add('is-hidden'); return; }
    const nav = /** @type {HTMLElement} */ (active.closest('.sidebar-nav'));
    const nr = nav.getBoundingClientRect();
    const r = active.getBoundingClientRect();
    if (!r.height) return;
    const top = Math.round(r.top - nr.top + (r.height - 48) / 2);
    ind.classList.remove('is-hidden');
    clearTimeout(navIndicatorTimer);
    if (!animate || !navIndicatorReady) {
      ind.style.transition = 'opacity 0.2s ease';
      ind.style.height = '48px';
      ind.style.transform = `translateY(${top}px)`;
      ind.style.borderRadius = navIndicatorRadius(active);
      navIndicatorReady = true;
      return;
    }
    const curTop = new DOMMatrix(getComputedStyle(ind).transform).m42;
    const curH = ind.getBoundingClientRect().height || 48;
    const curBottom = curTop + curH;
    const newTop = Math.min(curTop, top);
    const newBottom = Math.max(curBottom, top + 48);
    ind.style.transition = 'transform 0.26s cubic-bezier(0.3, 0, 0.8, 0.15), height 0.26s cubic-bezier(0.3, 0, 0.8, 0.15), opacity 0.2s ease';
    ind.style.transform = `translateY(${newTop}px)`;
    ind.style.height = `${newBottom - newTop}px`;
    ind.style.borderRadius = '24px';
    navIndicatorTimer = window.setTimeout(() => {
      ind.style.transition = 'transform 0.34s cubic-bezier(0.2, 0, 0, 1), height 0.34s cubic-bezier(0.2, 0, 0, 1), border-radius 0.34s cubic-bezier(0.2, 0, 0, 1), opacity 0.2s ease';
      ind.style.transform = `translateY(${top}px)`;
      ind.style.height = '48px';
      ind.style.borderRadius = navIndicatorRadius(active);
    }, 260);
  }

  window.addEventListener('resize', () => updateNavIndicator(false));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => updateNavIndicator(false));
  const sidebarNavElem = document.querySelector('.sidebar-nav');
  if (sidebarNavElem) {
    refreshStacks();
    new ResizeObserver(() => updateNavIndicator(false)).observe(sidebarNavElem);
  }

  /** @type {UrielNavigationPart} */
  const api = { switchView, rememberView, goBack, canGoBack, refreshStacks, updateNavIndicator };
  Object.assign(out, api);
};
