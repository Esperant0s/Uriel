// @ts-check
// The slide-over drawer: "Now playing" (cover + lyrics) and "Queue" tabs, closed by default, and dragging its
// edge to make it wider. Part of app.js, which calls this once as it starts.
window.UrielApp = window.UrielApp || {};
/** @param {UrielAppDeps} deps @param {UrielPanelDrawerPart} out */
window.UrielApp.panelDrawer = function ({ el, isPhoneApp, renderQueueView, resizeCanvases, startVisualizers, state, viz }, out) {
  const btnToggleQueue = document.getElementById('btn-toggle-queue');
  const drawerTabs = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.drawer-tab'));
  // Docked (wide computer windows, below) Now playing shows the cover with Up next under it; the lyrics button
  // swaps Up next for the lyrics ('lyrics', docked only) and the queue button shows the whole queue.
  function syncDrawerUI() {
    const open = state.isRightPanelOpen;
    const dock = docked();
    if (!dock && state.drawerTab === 'lyrics') state.drawerTab = 'now';
    const tab = state.drawerTab;
    if (open && !viz.animationFrameId) { viz.hasDrawnPausedFrame = false; startVisualizers(); }
    if (el.rightPanel) {
      el.rightPanel.classList.toggle('hidden', !open);
      ['now', 'lyrics', 'queue'].forEach((m) => /** @type {HTMLElement} */ (el.rightPanel).classList.toggle('np-mode-' + m, dock && tab === m));
    }
    drawerTabs.forEach((t) => {
      const on = t.dataset.drawerTab === (tab === 'lyrics' ? 'now' : tab);
      t.classList.toggle('active', on);
      t.setAttribute('aria-pressed', String(on));
    });
    const now = document.getElementById('drawer-now');
    const queue = document.getElementById('drawer-queue');
    if (now) now.classList.toggle('hidden', dock ? tab === 'queue' : tab !== 'now');
    if (queue) queue.classList.toggle('hidden', dock ? tab === 'lyrics' : tab !== 'queue');
    if (el.btnToggleLyricsPanel) el.btnToggleLyricsPanel.classList.toggle('active', open && tab === (dock ? 'lyrics' : 'now'));
    if (btnToggleQueue) btnToggleQueue.classList.toggle('active', open && tab === 'queue');
  }
  function openPanelDrawer(/** @type {string} */ tab) {
    state.drawerTab = tab || state.drawerTab;
    state.isRightPanelOpen = true;
    syncDrawerUI();
    // drawn once the pane shows: while hidden it has no height, and the list drew only its first rows
    if (state.drawerTab === 'queue' || (docked() && state.drawerTab === 'now')) { renderQueueView(); showPlayingInQueue(); }
    setTimeout(resizeCanvases, 150);
  }
  // the queue opens on the song playing (the one before it just above), not on songs that played long ago
  function showPlayingInQueue() {
    const pane = document.getElementById('drawer-queue-scroll');
    const list = /** @type {HTMLElement} */ (el.queueTracksList);
    if (!pane || !list || state.queueIndex < 0) return;
    const listTop = list.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
    pane.scrollTop = listTop + Math.max(0, state.queueIndex - 1) * (list._rowHeight || 64);
  }
  function closePanelDrawer() {
    state.isRightPanelOpen = false;
    syncDrawerUI();
  }
  // Wide computer windows keep Now playing docked beside the page (desktop.css), open unless it was closed there
  const DOCK_KEY = 'uriel_panel_docked_open';
  const wide = window.matchMedia('(min-width: 1280px)');
  const docked = () => !isPhoneApp && wide.matches && !document.body.classList.contains('mini');
  const rememberDock = () => { if (docked()) { try { localStorage.setItem(DOCK_KEY, state.isRightPanelOpen ? '1' : '0'); } catch (e) {} } };
  if (docked()) { try { state.isRightPanelOpen = localStorage.getItem(DOCK_KEY) !== '0'; } catch (e) { state.isRightPanelOpen = true; } }
  function togglePanelDrawer(/** @type {string} */ tab) {
    if (state.isRightPanelOpen && state.drawerTab === tab) closePanelDrawer(); else openPanelDrawer(tab);
  }
  // docked, the panel stays open: these buttons switch it between lyrics or the queue and the cover with Up next
  const dockToggle = (/** @type {string} */ tab) => { if (state.isRightPanelOpen && state.drawerTab === tab) openPanelDrawer('now'); else openPanelDrawer(tab); };
  if (el.btnToggleLyricsPanel) el.btnToggleLyricsPanel.addEventListener('click', () => { if (docked()) dockToggle('lyrics'); else togglePanelDrawer('now'); rememberDock(); });
  if (btnToggleQueue) btnToggleQueue.addEventListener('click', () => { if (docked()) dockToggle('queue'); else togglePanelDrawer('queue'); rememberDock(); });
  wide.addEventListener('change', () => { syncDrawerUI(); if (docked() && state.isRightPanelOpen && state.drawerTab === 'now') renderQueueView(); });
  if (el.btnCloseRightPanel) el.btnCloseRightPanel.addEventListener('click', () => { closePanelDrawer(); rememberDock(); });
  drawerTabs.forEach((t) => t.addEventListener('click', () => openPanelDrawer(t.dataset.drawerTab || '')));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.isRightPanelOpen && !docked() && !document.querySelector('.modal-backdrop:not(.hidden)')) closePanelDrawer();
  });
  syncDrawerUI();

  (function initPanelResize() {
    const edge = document.getElementById('panel-resize-edge');
    const panel = el.rightPanel || document.getElementById('right-panel');
    if (!edge || !panel) return;

    const savedWidth = localStorage.getItem('uriel_right_panel_width');
    if (savedWidth) {
      const w = parseInt(savedWidth, 10);
      if (w >= 260 && w <= 720) {
        panel.style.width = `${w}px`;
        panel.style.setProperty('--right-panel-width', `${w}px`);
      }
    }

    let startX = 0;
    let startW = 0;
    let pendingW = 0;
    let raf = 0;

    const limits = () => ({ min: 260, max: Math.min(720, window.innerWidth - 300) });

    edge.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      edge.setPointerCapture(e.pointerId);
      startX = e.clientX;
      startW = panel.getBoundingClientRect().width;
      pendingW = Math.round(startW);
      edge.classList.add('dragging');
      document.body.classList.add('is-resizing-panel');
      e.preventDefault();
    });

    edge.addEventListener('pointermove', (e) => {
      if (!edge.hasPointerCapture(e.pointerId)) return;
      const { min, max } = limits();
      pendingW = Math.max(min, Math.min(max, Math.round(startW + (startX - e.clientX))));
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0;
          panel.style.width = `${pendingW}px`;
          panel.style.setProperty('--right-panel-width', `${pendingW}px`);
        });
      }
    });

    const stopDrag = (/** @type {PointerEvent} */ e) => {
      if (!edge.hasPointerCapture(e.pointerId)) return;
      try { edge.releasePointerCapture(e.pointerId); } catch (_) {}
      edge.classList.remove('dragging');
      document.body.classList.remove('is-resizing-panel');
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (pendingW >= 260 && pendingW <= 720) {
        localStorage.setItem('uriel_right_panel_width', pendingW.toString());
      }
      if (typeof resizeCanvases === 'function') resizeCanvases();
    };

    edge.addEventListener('pointerup', stopDrag);
    edge.addEventListener('pointercancel', stopDrag);

    edge.addEventListener('dblclick', () => {
      panel.style.width = '340px';
      panel.style.setProperty('--right-panel-width', '340px');
      localStorage.setItem('uriel_right_panel_width', '340px');
      if (typeof resizeCanvases === 'function') resizeCanvases();
    });
  })();

  /** @type {UrielPanelDrawerPart} */
  const api = { openPanelDrawer, showPlayingInQueue };
  Object.assign(out, api);
};
