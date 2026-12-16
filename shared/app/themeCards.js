// @ts-check
// Settings → Theme: the ready-made themes and your own as cards with a small picture of the app in their colours,
// and the theme maker that makes or changes one of yours (Colours, Look and Background tabs, with a preview at the
// top). A theme is the whole look: its seven colours and the look in theme-core.js (corners, font, see-through
// panels, glass, background). Part of app.js, which calls this once as it starts.
//
// The Look and Background tabs hold the same controls those settings always had (index.html), so they paint and
// save as before; a theme is a snapshot of them (theme-core.js lookFromStorage), put back by working the controls.
window.UrielApp = window.UrielApp || {};
/** @param {UrielAppDeps} deps @param {UrielThemeCardsPart} out */
window.UrielApp.themeCards = function ({ myThemes, setDraftTheme, showToast, SITE_THEMES, smoothThemeSwap, state, themeColors, Tm, updateThemeFromState }, out) {
  const Core = window.UrielThemeCore;
  const mineList = () => /** @type {UrielOwnTheme[]} */ (myThemes());
  const SHOWN_READY = 6;

  // the ready-made themes, in the order the page shows them: Plain, Light, From the cover, System, then the rest
  /** @type {{ id: string, name: string, tag: string, colors?: UrielSiteTheme, kind: 'colors' | 'cover' | 'system' }[]} */
  const READY = [];
  for (const t of SITE_THEMES) READY.push({ id: t.id, name: t.name, tag: t.tag, colors: t, kind: 'colors' });
  READY.splice(2, 0,
    { id: 'cover', name: 'From the cover', tag: 'Changes with each song', kind: 'cover' },
    { id: 'system', name: 'System', tag: "Your device's colours", kind: 'system' });
  // a ready-made theme's look: the defaults, with solid panels on Light (see-through reads badly there)
  const readyLook = (/** @type {string} */ id) => ({ ...Core.defaultLook(), ...(id === 'light' ? { panels: 100 } : {}) });

  const currentId = () => localStorage.getItem(Core.ACTIVE_KEY) || 'plain';
  const saveMine = (/** @type {UrielOwnTheme[]} */ list) => localStorage.setItem(Core.MINE_KEY, JSON.stringify(list));

  // ---- painting a theme ----
  // what app/theme.js and app/themePalette.js paint from: From the cover is the cover-colours mode, System the
  // device's accent, the rest a theme's seven colours
  function engineFor(/** @type {string} */ id) {
    if (id === 'cover') {
      state.siteTheme = '';
      state.themeMode = 'auto';
      return;
    }
    if (id === 'system') {
      state.siteTheme = 'system';
      // the device's accent as it is: at intensity 0 every accent comes out grey
      state.themeIntensity = 100;
      return;
    }
    state.siteTheme = id;
    state.themeMode = 'dark';
    const c = themeColors(id);
    if (c) state.themeAccent = c.accent;
  }
  function repaint() {
    if (state.siteTheme === 'system') { applySystemColors(); return; }
    smoothThemeSwap(updateThemeFromState);
  }
  // a picker sends many colours a second while dragged: paint at most once a frame
  let repaintQueued = false;
  function repaintSoon() {
    if (repaintQueued) return;
    repaintQueued = true;
    requestAnimationFrame(() => { repaintQueued = false; updateThemeFromState(); });
  }

  // the look, by working its controls as a person would, so each paints and saves itself
  function setRange(/** @type {string} */ id, /** @type {unknown} */ v) {
    const s = /** @type {HTMLInputElement | null} */ (document.getElementById(id));
    if (!s || s.value === String(v)) return;
    s.value = String(v);
    s.dispatchEvent(new Event('input', { bubbles: true }));
    s.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function setSwitch(/** @type {Element | null} */ btn, /** @type {unknown} */ on) {
    if (btn && btn.classList.contains('active') !== !!on) /** @type {HTMLElement} */ (btn).click();
  }
  function applyLook(/** @type {Record<string, unknown>} */ look) {
    // the background first: turning one on can lower the panels' opacity, which the theme then sets
    setSwitch(document.querySelector('.effect-switch-btn[data-adv="cover_bg"]'), look.coverBg);
    setRange('slider-cover-bg-brightness', look.coverBgBrightness);
    setRange('slider-bg-opacity', look.bgOpacity);
    setRange('slider-bg-blur', look.bgBlur);
    setRange('slider-corner-radius', look.corners);
    const font = document.getElementById(`font-opt-${look.font}`);
    if (font && !font.classList.contains('active')) font.click();
    setRange('slider-ui-alpha', look.panels);
    setRange('slider-text-alpha', look.text);
    setRange('slider-glass-blur', look.glassBlur);
    setSwitch(document.querySelector('.effect-switch-btn[data-adv="glass_blur"]'), look.glass);
    setSwitch(document.getElementById('btn-highlight-buttons'), look.highlight);
  }
  const lookNow = () => Core.lookFromStorage((k) => localStorage.getItem(k));

  // picking a theme: its colours and its look
  function useTheme(/** @type {string} */ id) {
    const mine = mineList().find((t) => t.id === id);
    if (!mine && !READY.some((t) => t.id === id)) id = 'plain';
    localStorage.setItem(Core.ACTIVE_KEY, id);
    engineFor(id);
    applyLook(mine ? mine.look : readyLook(id));
    repaint();
    renderCards();
  }

  // ---- the cards ----
  // a small picture of the app in a theme's colours: a title, two chips and the player bar
  function preview(/** @type {Partial<UrielSiteTheme>} */ c, /** @type {string} */ kind) {
    const p = document.createElement('span');
    p.className = 'theme-card-preview' + (kind === 'cover' ? ' is-cover' : '');
    p.setAttribute('aria-hidden', 'true');
    if (c.bg) {
      p.style.setProperty('--tp-bg', c.bg);
      p.style.setProperty('--tp-panel', c.bg2 || c.bg);
      p.style.setProperty('--tp-raised', c.bg3 || c.bg);
      p.style.setProperty('--tp-text', c.text || '#fff');
      p.style.setProperty('--tp-accent', c.accent || '#fff');
      p.style.setProperty('--tp-accent2', c.accent2 || c.accent || '#fff');
    }
    p.innerHTML = '<span class="tp-title"></span><span class="tp-chip"></span><span class="tp-chip2"></span>' +
      '<span class="tp-bar"><span class="tp-cover"></span><span class="tp-line"></span><span class="tp-play"></span></span>';
    return p;
  }
  const CHECK = '<svg class="theme-card-check" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"></path></svg>';
  function card(/** @type {string} */ id, /** @type {string} */ name, /** @type {string} */ tag, /** @type {HTMLElement} */ pic, /** @type {boolean} */ editable) {
    const box = document.createElement('div');
    box.className = 'theme-card';
    box.dataset.themeId = id;
    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'theme-card-main';
    main.append(pic);
    const text = document.createElement('span');
    text.className = 'theme-card-text';
    const n = document.createElement('span');
    n.className = 'theme-card-name';
    n.textContent = name;
    const t = document.createElement('span');
    t.className = 'theme-card-tag';
    t.textContent = tag;
    if (!editable) { n.dataset.i18n = ''; t.dataset.i18n = ''; }
    text.append(n, t);
    main.append(text);
    main.insertAdjacentHTML('beforeend', CHECK);
    main.addEventListener('click', () => useTheme(id));
    box.append(main);
    if (editable) {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'theme-card-edit';
      edit.setAttribute('aria-label', `Edit ${name}`);
      edit.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"></path></svg>';
      edit.addEventListener('click', () => openMaker(id));
      box.append(edit);
    }
    return box;
  }
  let showAll = false;
  /** @type {{ dark: boolean, accent: string } | null} */
  let systemLook = null;
  function renderCards() {
    const ready = document.getElementById('theme-ready-grid');
    const mineGrid = document.getElementById('theme-mine-grid');
    if (!ready || !mineGrid) return;
    const active = currentId();
    // the theme in use stays in view when the list is short
    const activeAt = READY.findIndex((t) => t.id === active);
    const list = showAll ? READY : READY.filter((t, i) => i < SHOWN_READY || i === activeAt);
    ready.replaceChildren(...list.map((t) => {
      /** @type {Partial<UrielSiteTheme>} */
      let colors = t.colors || {};
      if (t.kind === 'system') {
        const s = systemLook || { dark: true, accent: '#3584E4' };
        colors = s.dark ? { bg: '#141518', bg2: '#202227', bg3: '#33363D', text: '#E6E6E8', accent: s.accent, accent2: s.accent }
          : { bg: '#F4F4F6', bg2: '#FFFFFF', bg3: '#E2E2E7', text: '#1C1B1F', accent: s.accent, accent2: s.accent };
      }
      return card(t.id, t.name, t.tag, preview(colors, t.kind), false);
    }));
    const more = document.getElementById('theme-see-all');
    if (more) {
      more.textContent = showAll ? 'Show fewer' : `See all ${READY.length}`;
      more.setAttribute('aria-expanded', String(showAll));
    }
    const mine = mineList();
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'theme-card-add';
    add.innerHTML = '<span class="theme-card-add-icon"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg></span><span class="theme-card-name" data-i18n>Make a theme</span><span class="theme-card-tag" data-i18n>Starts from the one you use</span>';
    add.addEventListener('click', () => openMaker(null));
    mineGrid.replaceChildren(...mine.map((t) => card(t.id, t.name, 'Made by you', preview({ ...t.colors }, 'colors'), true)), add);
    syncActive();
  }
  // the card of the theme in use is marked
  function syncActive() {
    const active = currentId();
    /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.theme-card')).forEach((c) => {
      const on = c.dataset.themeId === active;
      c.classList.toggle('active', on);
      const main = c.querySelector('.theme-card-main');
      if (main) main.setAttribute('aria-pressed', String(on));
    });
  }
  const seeAll = document.getElementById('theme-see-all');
  if (seeAll) seeAll.addEventListener('click', () => { showAll = !showAll; renderCards(); });

  // ---- the System theme: the accent the computer or phone uses (Windows, macOS, GNOME, Material You on
  // Android 12+, the system blue on iPhones) and its dark or light mode, read again whenever Uriel comes back ----
  async function systemColors() {
    const api = window.electronAPI;
    let c = null;
    try { c = api && api.getSystemColors ? await api.getSystemColors() : null; } catch (e) {}
    return {
      dark: c && typeof c.dark === 'boolean' ? c.dark : matchMedia('(prefers-color-scheme: dark)').matches,
      // nothing to go by (an older Android, a Linux desktop without accents): GNOME's blue
      accent: (c && c.accent) || '#3584e4',
    };
  }
  async function applySystemColors() {
    const { dark, accent } = await systemColors();
    const changed = !systemLook || systemLook.dark !== dark || systemLook.accent !== accent;
    systemLook = { dark, accent };
    if (changed) renderCards();
    if (state.siteTheme !== 'system') return;
    const mode = dark ? 'dark' : 'light';
    if (state.themeAccent === accent && state.themeMode === mode && document.body.classList.contains(`theme-${mode}`)) return;
    state.themeAccent = accent;
    state.themeMode = mode;
    state.themeIntensity = 100;
    localStorage.setItem('uriel_theme_accent', accent);
    localStorage.setItem('uriel_theme_mode', mode);
    smoothThemeSwap(updateThemeFromState);
  }

  // ---- the theme maker ----
  const maker = document.getElementById('theme-maker');
  const picker = document.getElementById('theme-picker');
  const nameInput = /** @type {HTMLInputElement | null} */ (document.getElementById('theme-maker-name'));
  /** @type {UrielOwnTheme | null} */
  let draft = null;
  /** @type {string | null} the theme being changed, null for a new one */
  let editing = null;
  /** @type {{ id: string, look: Record<string, unknown> } | null} what to go back to when it's closed unsaved */
  let before = null;
  let startDark = true;
  let startMood = 'balanced';

  function paintDraft() {
    if (!draft) return;
    setDraftTheme({ id: '__draft', name: draft.name, tag: '', ...draft.colors }, draft.followCover);
    state.siteTheme = '__draft';
    state.themeMode = 'dark';
    state.themeAccent = draft.colors.accent;
    repaintSoon();
    syncColourRows();
  }

  function openMaker(/** @type {string | null} */ id) {
    if (!maker || !picker) return;
    const mine = mineList();
    const own = id ? mine.find((t) => t.id === id) : null;
    before = { id: currentId(), look: lookNow() };
    editing = own ? own.id : null;
    if (own) {
      draft = JSON.parse(JSON.stringify(own));
    } else {
      // a new theme starts as a copy of the one in use; From the cover and System start from their accent
      const c = themeColors(currentId());
      const light = document.body.classList.contains('theme-light');
      /** @type {Record<string, string>} */
      const colors = c ? { bg: c.bg, bg2: c.bg2, bg3: c.bg3, text: c.text, accent: c.accent, accent2: c.accent2, pop: c.pop }
        : Core.generateColors(state.themeAccent || '#7AA7FF', { dark: !light });
      draft = /** @type {UrielOwnTheme} */ ({ id: '', name: Core.freeName(mine), colors, look: lookNow(), followCover: false });
    }
    if (!draft) return;
    if (own) applyLook(own.look);
    // the starting colour is the theme's own accent
    if (startInput) {
      startInput.value = draft.colors.accent.toLowerCase();
      if (startInput.parentElement) startInput.parentElement.style.background = draft.colors.accent;
    }
    if (nameInput) nameInput.value = draft.name;
    const follow = document.getElementById('btn-follow-cover');
    if (follow) follow.classList.toggle('active', draft.followCover);
    const actions = document.getElementById('theme-maker-actions');
    if (actions) actions.hidden = !editing;
    resetDelete();
    picker.hidden = true;
    maker.hidden = false;
    showTab('colours');
    paintDraft();
    scrollMakerToTop();
  }

  // the maker's top at the top of the pane it scrolls in, and nothing else moved: scrollIntoView also scrolled
  // every box above that pane, <body> included, which slid the whole app up on phones (the header gone, the tab
  // bar and mini player raised, a blank strip under them)
  function scrollMakerToTop() {
    if (!maker) return;
    let n = maker.parentElement;
    while (n && n !== document.body) {
      const y = getComputedStyle(n).overflowY;
      if ((y === 'auto' || y === 'scroll') && n.scrollHeight > n.clientHeight) {
        n.scrollTop += maker.getBoundingClientRect().top - n.getBoundingClientRect().top;
        return;
      }
      n = n.parentElement;
    }
  }

  function closeMaker() {
    if (!maker || !picker) return;
    draft = null;
    editing = null;
    before = null;
    setDraftTheme(null);
    maker.hidden = true;
    picker.hidden = false;
    renderCards();
  }
  // closed without saving: the theme and look from before
  function cancelMaker() {
    if (!before) return closeMaker();
    const back = before;
    setDraftTheme(null);
    applyLook(back.look);
    localStorage.setItem(Core.ACTIVE_KEY, back.id);
    engineFor(back.id);
    repaint();
    closeMaker();
  }
  function saveMaker() {
    if (!draft) return;
    const mine = mineList().slice();
    const name = (nameInput && nameInput.value.trim()) || draft.name || Core.freeName(mine);
    const saved = Core.cleanTheme({ ...draft, id: editing || Core.newId(), name, look: lookNow() });
    if (!saved) return;
    const at = mine.findIndex((t) => t.id === saved.id);
    if (at >= 0) mine[at] = /** @type {UrielOwnTheme} */ (saved); else mine.push(/** @type {UrielOwnTheme} */ (saved));
    saveMine(mine);
    localStorage.setItem(Core.ACTIVE_KEY, saved.id);
    setDraftTheme(null);
    engineFor(saved.id);
    updateThemeFromState();
    closeMaker();
    showToast(Tm('Saved {0}', saved.name), 'success');
  }

  // Android back and the ✕ close it without saving
  window.UrielThemeMakerBack = () => { if (!maker || maker.hidden) return false; cancelMaker(); return true; };
  // the app closing with the maker open: the look as it was, so an unsaved change doesn't stay
  window.addEventListener('pagehide', () => {
    if (!before || !maker || maker.hidden) return;
    for (const [k, [key, , kind]] of Object.entries(Core.LOOK_KEYS)) {
      const v = before.look[k];
      localStorage.setItem(key, kind === 'bit' ? (v ? '1' : '0') : String(v));
    }
  });

  // tabs
  function showTab(/** @type {string} */ name) {
    /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.theme-maker-tab')).forEach((b) => {
      const on = b.dataset.tab === name;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    for (const t of ['colours', 'look', 'background']) {
      const panel = document.getElementById(`theme-panel-${t}`);
      if (panel) panel.hidden = t !== name;
    }
  }
  const tabs = /** @type {HTMLElement[]} */ ([...document.querySelectorAll('.theme-maker-tab')]);
  tabs.forEach((b, i) => {
    b.addEventListener('click', () => showTab(b.dataset.tab || 'colours'));
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      next.focus();
      showTab(next.dataset.tab || 'colours');
    });
  });

  // Colours: one picker per colour
  const list = document.getElementById('theme-colour-list');
  if (list) {
    for (const key of Core.COLOR_KEYS) {
      const row = document.createElement('label');
      row.className = 'custom-theme-color';
      const input = document.createElement('input');
      input.type = 'color';
      input.dataset.themeColor = key;
      const name = document.createElement('span');
      name.className = 'custom-theme-color-name';
      name.dataset.i18n = '';
      name.textContent = Core.COLOR_LABELS[key];
      const value = document.createElement('span');
      value.className = 'custom-theme-color-value';
      row.append(input, name, value);
      // input while dragging, change for pickers that only send that
      const pick = () => {
        if (!draft || !Core.isHex(input.value)) return;
        draft.colors[key] = input.value.toUpperCase();
        paintDraft();
      };
      input.addEventListener('input', pick);
      input.addEventListener('change', pick);
      list.appendChild(row);
    }
  }
  function syncColourRows() {
    if (!draft) return;
    const d = draft;
    /** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll('#theme-colour-list input[data-theme-color]')).forEach((input) => {
      const c = d.colors[/** @type {string} */ (input.dataset.themeColor)];
      // not the picker in use: setting it under the pointer closed or reset it
      if (document.activeElement !== input && input.value.toLowerCase() !== c.toLowerCase()) input.value = c.toLowerCase();
      const label = input.parentElement && input.parentElement.querySelector('.custom-theme-color-value');
      if (label) label.textContent = c;
    });
    const ok = document.getElementById('theme-readable');
    if (ok) {
      const good = Core.readable(d.colors);
      ok.classList.toggle('is-warn', !good);
      ok.textContent = good ? 'Text and buttons are easy to read with these colours' : 'Some of these colours are close together, so text or buttons may be hard to read';
    }
  }

  // Colours: start from one colour, dark or light, soft to vivid
  const startInput = /** @type {HTMLInputElement | null} */ (document.getElementById('theme-start-input'));
  function startFromColour() {
    if (!draft || !startInput || !Core.isHex(startInput.value)) return;
    draft.colors = Core.generateColors(startInput.value, { dark: startDark, mood: startMood });
    const sw = startInput.parentElement;
    if (sw) sw.style.background = startInput.value;
    paintDraft();
  }
  if (startInput) {
    startInput.addEventListener('input', startFromColour);
    startInput.addEventListener('change', startFromColour);
  }
  const chips = document.getElementById('theme-start-chips');
  if (chips) chips.addEventListener('click', (e) => {
    const b = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('.theme-chip'));
    if (!b) return;
    if (b.dataset.startDark) startDark = b.dataset.startDark === 'true';
    if (b.dataset.startMood) startMood = b.dataset.startMood;
    chips.querySelectorAll('.theme-chip').forEach((c) => {
      const el = /** @type {HTMLElement} */ (c);
      const on = el.dataset.startDark ? (el.dataset.startDark === 'true') === startDark : el.dataset.startMood === startMood;
      el.setAttribute('aria-pressed', String(on));
    });
    startFromColour();
  });

  // Look: the accent follows the song (only own themes)
  const follow = document.getElementById('btn-follow-cover');
  if (follow) follow.addEventListener('click', () => {
    if (!draft) return;
    draft.followCover = !draft.followCover;
    follow.classList.toggle('active', draft.followCover);
    paintDraft();
  });

  // Duplicate and Delete, for a theme of yours
  const dup = document.getElementById('theme-maker-duplicate');
  if (dup) dup.addEventListener('click', () => {
    if (!draft) return;
    const mine = mineList().slice();
    const copy = Core.cleanTheme({ ...draft, id: Core.newId(), name: Core.freeName(mine, `${(nameInput && nameInput.value.trim()) || draft.name} copy`), look: lookNow() });
    if (!copy) return;
    mine.push(/** @type {UrielOwnTheme} */ (copy));
    saveMine(mine);
    showToast(Tm('Saved a copy: {0}', copy.name), 'success');
  });
  const del = document.getElementById('theme-maker-delete');
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let delTimer;
  function resetDelete() {
    clearTimeout(delTimer);
    if (del) { del.textContent = 'Delete'; del.classList.remove('confirm'); }
  }
  // two taps: the first asks, the second deletes
  if (del) del.addEventListener('click', () => {
    if (!editing) return;
    if (!del.classList.contains('confirm')) {
      del.classList.add('confirm');
      del.textContent = 'Tap again to delete';
      delTimer = setTimeout(resetDelete, 4000);
      return;
    }
    const gone = editing;
    const name = draft ? draft.name : '';
    saveMine(mineList().filter((t) => t.id !== gone));
    if (before && before.id === gone) before = { id: 'plain', look: before.look };
    cancelMaker();
    showToast(Tm('Deleted {0}', name), 'info');
  });

  const closeBtn = document.getElementById('theme-maker-close');
  if (closeBtn) closeBtn.addEventListener('click', cancelMaker);
  const saveBtn = document.getElementById('theme-maker-save');
  if (saveBtn) saveBtn.addEventListener('click', saveMaker);
  if (nameInput) nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveMaker(); });

  renderCards();
  systemColors().then(({ dark, accent }) => { systemLook = { dark, accent }; renderCards(); });

  // one of your own themes from one colour, put to use (the welcome screen's colour pick on computers)
  function useColourTheme(/** @type {string} */ hex, dark = true) {
    const mine = mineList().slice();
    const t = Core.cleanTheme({ id: Core.newId(), name: Core.freeName(mine, 'My colours'), colors: Core.generateColors(hex, { dark }), look: lookNow() });
    if (!t) return;
    mine.push(/** @type {UrielOwnTheme} */ (t));
    saveMine(mine);
    useTheme(t.id);
  }

  /** @type {UrielThemeCardsPart} */
  const api = { setSiteTheme: useTheme, applySystemColors, syncCustomEditor: syncActive, useColourTheme };
  Object.assign(out, api);
};
