// @ts-check
// The Library tab: one place for your playlists, Liked songs (the old Favorites page), saved albums and the
// artists you follow. Its chips switch between Playlists, Albums and Artists, which stay their own pages
// underneath; Settings > Library picks which one the tab opens on, which chips show, and whether Liked songs may
// be moved among the playlists. Part of app.js, which calls this once as it starts.
window.UrielApp = window.UrielApp || {};
/** @param {UrielAppDeps} deps @param {UrielLibraryTabPart} out */
window.UrielApp.libraryTab = function ({ el, renderPlaylistsList, state, switchView }, out) {
  const START_KEY = 'uriel_library_start';
  const MOVE_KEY = 'uriel_liked_move';
  /** the pages the Library tab holds, each with the chip that opens it */
  const CHIP_VIEWS = ['library', 'albums', 'artists'];

  // a chip switched off in Settings is not a place to open on
  const chipShown = (/** @type {string} */ view) =>
    view === 'library' ||
    (view === 'albums' && !document.body.classList.contains('hide-albums-tab')) ||
    (view === 'artists' && !document.body.classList.contains('hide-artists-tab'));

  function startView() {
    let v = 'library';
    try { v = localStorage.getItem(START_KEY) || 'library'; } catch (e) {}
    return CHIP_VIEWS.includes(v) && chipShown(v) ? v : 'library';
  }

  // the Library nav item opens the chip picked in Settings
  const navLibrary = document.getElementById('nav-library');
  if (navLibrary) navLibrary.addEventListener('click', () => switchView(startView()));

  document.addEventListener('click', (e) => {
    const chip = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('.library-chip'));
    if (chip && chip.dataset.lib && chip.dataset.lib !== state.currentView) switchView(chip.dataset.lib);
  });

  // the chip of the page on screen, in every copy of the chip row
  function markChips(/** @type {string} */ view) {
    document.querySelectorAll('.library-chip').forEach((c) => {
      const on = /** @type {HTMLElement} */ (c).dataset.lib === view;
      c.classList.toggle('active', on);
      c.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  const back = document.getElementById('btn-liked-back');
  if (back) back.addEventListener('click', () => switchView('library'));

  const newPlaylist = document.getElementById('btn-library-new-playlist');
  if (newPlaylist) newPlaylist.addEventListener('click', () => { if (el.btnNewPlaylist) el.btnNewPlaylist.click(); });

  // ---- Settings > Library ----
  const likedMoves = () => { try { return localStorage.getItem(MOVE_KEY) === '1'; } catch (e) { return false; } };
  const btnMove = document.getElementById('btn-liked-move');
  function applyMove() {
    const on = likedMoves();
    if (btnMove) { btnMove.classList.toggle('active', on); btnMove.setAttribute('aria-pressed', on ? 'true' : 'false'); }
  }
  if (btnMove) btnMove.addEventListener('click', () => {
    try { localStorage.setItem(MOVE_KEY, likedMoves() ? '0' : '1'); } catch (e) {}
    applyMove();
    renderPlaylistsList();
  });
  applyMove();

  const startToggle = document.getElementById('library-start-toggle');
  function applyStart() {
    let v = 'library';
    try { v = localStorage.getItem(START_KEY) || 'library'; } catch (e) {}
    if (!startToggle) return;
    startToggle.querySelectorAll('.theme-mode-btn').forEach((b) => {
      const lib = /** @type {HTMLElement} */ (b).dataset.lib || '';
      b.classList.toggle('active', lib === v);
      // a chip that is switched off can't be where Library opens
      /** @type {HTMLButtonElement} */ (b).disabled = !chipShown(lib);
    });
  }
  if (startToggle) startToggle.addEventListener('click', (e) => {
    const b = /** @type {HTMLButtonElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('.theme-mode-btn'));
    if (!b || b.disabled || !b.dataset.lib) return;
    try { localStorage.setItem(START_KEY, b.dataset.lib); } catch (e) {}
    applyStart();
  });
  applyStart();
  // the Albums and Artists switches change which chips show
  new MutationObserver(applyStart).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  /** @type {UrielLibraryTabPart} */
  const api = { markChips, likedMoves, startView };
  Object.assign(out, api);
};
