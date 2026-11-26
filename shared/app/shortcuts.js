// @ts-check
// Keyboard shortcuts: Space, the arrows, Ctrl+K and the rest, kept out of text boxes. Part of app.js, which
// calls this once as it starts.
window.UrielApp = window.UrielApp || {};
/** @param {UrielAppDeps} deps */
window.UrielApp.shortcuts = function ({ applyAudioSettings, closeModal, closeTvKaraoke, el, goBack, handleSyncLineClick, openModal, openTvKaraoke, persistVolumeState, playNext, playPrev, resetTvIdleTimer, state, syncState, syncVolumeControls, toggleMiniWindow, togglePlayPause }) {
  function isTextInput(/** @type {EventTarget | null} */ target) {
    if (!target) return false;
    const node = /** @type {HTMLElement} */ (target);
    const tag = (node.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!node.isContentEditable;
  }

  // A button or switch reached with Tab (or in an open dialog) gets Space like any other page. One that was just
  // clicked keeps focus too, but then Space should still play and pause. (:focus-visible can't tell them apart:
  // any key press turns it on.)
  let focusFromPointer = false;
  window.addEventListener('pointerdown', () => { focusFromPointer = true; }, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Tab') focusFromPointer = false; }, true);
  function isFocusedControl(/** @type {EventTarget | null} */ target) {
    const node = /** @type {HTMLElement} */ (target);
    return !!node
      && node.matches('button, a[href], summary, [role="button"], [role="switch"], [role="tab"], [role="menuitem"]')
      && (!focusFromPointer || !!node.closest('.modal-backdrop'));
  }

  function adjustVolume(/** @type {number} */ delta) {
    state.volume = Math.max(0, Math.min(1, Math.round((state.volume + delta) * 100) / 100));
    state.isMuted = false;
    syncVolumeControls();
    persistVolumeState();
    applyAudioSettings();
  }

  // a button's keys show in its tooltip while the pointer is on it. Only then: the tooltip is translated text the
  // language switch looks after, so it gets its own words back on leaving.
  const BUTTON_KEYS = {
    'btn-play-pause': 'Space', 'btn-next': 'Ctrl+→', 'btn-prev': 'Ctrl+←', 'btn-shuffle': 'H', 'btn-repeat': 'R',
    'btn-toggle-lyrics-panel': 'L', 'btn-volume-mute': 'M', 'btn-mini-player': 'P', 'btn-tv-karaoke': 'F'
  };
  for (const [id, keys] of Object.entries(BUTTON_KEYS)) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    btn.setAttribute('aria-keyshortcuts', keys.replace('Ctrl', 'Control').replace('→', 'ArrowRight').replace('←', 'ArrowLeft'));
    let plain = '';
    btn.addEventListener('pointerenter', () => {
      plain = btn.title;
      if (plain) btn.title = `${plain} (${keys})`;
    });
    btn.addEventListener('pointerleave', () => {
      if (plain && btn.title === `${plain} (${keys})`) btn.title = plain;
    });
  }

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space' && !isTextInput(e.target) && !isFocusedControl(e.target)) {
      e.preventDefault();
    }
  }, true);

  window.addEventListener('keydown', (e) => {
    // Encore (full-screen) handles its own keys; shortcuts here acted on the app hidden behind it
    if (document.querySelector('.encore')) return;
    const inInput = isTextInput(e.target);

    if (e.code === 'Escape' || e.key === 'Escape') {
      const openModals = Array.from(/** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.modal-backdrop:not(.hidden)')));
      if (openModals.length > 0) {
        e.preventDefault();
        closeModal(openModals[openModals.length - 1]);
        return;
      }
      const tvkPanel = document.getElementById('tvk-panel');
      if (state.isTvKaraokeOpen && tvkPanel && tvkPanel.classList.contains('open')) {
        e.preventDefault();
        tvkPanel.classList.remove('open');
        const btnSettings = document.getElementById('btn-tvk-settings');
        if (btnSettings) btnSettings.classList.remove('open');
        resetTvIdleTimer();
        return;
      }
      if (state.isTvKaraokeOpen && typeof closeTvKaraoke === 'function') {
        e.preventDefault();
        closeTvKaraoke();
        return;
      }
      if (inInput) {
        e.preventDefault();
        /** @type {HTMLElement} */ (e.target).blur();
        return;
      }
      if (state.currentView === 'album' || state.currentView === 'artist') {
        e.preventDefault();
        goBack();
        return;
      }
      return;
    }

    if (inInput) {
      if ((e.code === 'ArrowLeft' || e.code === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') && (e.ctrlKey || e.metaKey || e.shiftKey)) {
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        return;
      }
    }

    if (e.code === 'Space') {
      if (isFocusedControl(e.target)) return;
      e.preventDefault();
      if (syncState && syncState.active && syncState.currentIndex < syncState.lines.length) {
        handleSyncLineClick(syncState.currentIndex);
      } else {
        togglePlayPause();
      }
      return;
    }

    if (!inInput && e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      openModal(document.getElementById('shortcuts-modal'));
      return;
    }

    if ((e.code === 'KeyK' && (e.ctrlKey || e.metaKey)) || (!inInput && (e.code === 'Slash' || e.key === '/'))) {
      e.preventDefault();
      if (el.searchInput) {
        el.searchInput.focus();
        el.searchInput.select();
      }
      return;
    }

    if ((e.ctrlKey || e.metaKey) && !e.shiftKey) {
      if (e.code === 'ArrowRight' || e.key === 'ArrowRight') {
        e.preventDefault();
        playNext();
        return;
      }
      if (e.code === 'ArrowLeft' || e.key === 'ArrowLeft') {
        e.preventDefault();
        playPrev();
        return;
      }
      if (e.code === 'ArrowUp' || e.key === 'ArrowUp') {
        e.preventDefault();
        adjustVolume(0.05);
        return;
      }
      if (e.code === 'ArrowDown' || e.key === 'ArrowDown') {
        e.preventDefault();
        adjustVolume(-0.05);
        return;
      }
    }

    if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.code === 'ArrowRight' || e.key === 'ArrowRight') {
        e.preventDefault();
        if (el.nativeAudio) el.nativeAudio.currentTime = Math.min(el.nativeAudio.duration || 0, el.nativeAudio.currentTime + 5);
        return;
      }
      if (e.code === 'ArrowLeft' || e.key === 'ArrowLeft') {
        e.preventDefault();
        if (el.nativeAudio) el.nativeAudio.currentTime = Math.max(0, el.nativeAudio.currentTime - 5);
        return;
      }
    }

    if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      if (e.code === 'KeyM') {
        e.preventDefault();
        if (el.btnVolumeMute) el.btnVolumeMute.click();
        return;
      }
      if (e.code === 'KeyH') {
        e.preventDefault();
        if (typeof window.toggleShuffle === 'function') window.toggleShuffle();
        return;
      }
      if (e.code === 'KeyR') {
        e.preventDefault();
        if (typeof window.toggleRepeat === 'function') window.toggleRepeat();
        return;
      }
      if (e.code === 'KeyL') {
        e.preventDefault();
        if (el.btnToggleLyricsPanel) el.btnToggleLyricsPanel.click();
        return;
      }
      if (e.code === 'KeyF') {
        e.preventDefault();
        if (typeof openTvKaraoke === 'function') openTvKaraoke();
        return;
      }
      if (e.code === 'KeyP') {
        e.preventDefault();
        if (typeof toggleMiniWindow === 'function') toggleMiniWindow();
        return;
      }
    }
  }, true);
};
