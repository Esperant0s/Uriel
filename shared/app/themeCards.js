// @ts-check
// Settings → Theme → App theme: one card per website theme with its colours as a strip, the System theme, which
// takes the accent the computer or phone uses, and the Custom theme, whose seven colours the person picks below
// the cards. Part of app.js, which calls this once as it starts.
window.UrielApp = window.UrielApp || {};
/** @param {UrielAppDeps} deps @param {UrielThemeCardsPart} out */
window.UrielApp.themeCards = function ({ activeSiteTheme, CUSTOM_THEME_FIELDS, customTheme, hasCustomTheme, relLuminance, resetCustomTheme, saveCustomTheme, SITE_THEMES, smoothThemeSwap, state, syncSiteThemeCards, updateThemeFromState }, out) {
  const stripOf = (/** @type {UrielSiteTheme} */ t) => [t.bg, t.bg3, t.accent2, t.accent, t.pop].map((c) => {
    const sw = document.createElement('span');
    sw.style.background = c;
    return sw;
  });
  // Settings → Theme → App theme: one card per SITE_THEMES entry, with its colors as a strip
  function renderSiteThemeCards() {
    const grid = document.getElementById('site-theme-grid');
    if (!grid || grid.childElementCount) return;
    const frag = document.createDocumentFragment();
    // first, the computer's or phone's own colors (setSiteTheme('system')): its strip is painted once they're known
    const sys = document.createElement('button');
    sys.type = 'button';
    sys.className = 'site-theme-card';
    sys.dataset.siteTheme = 'system';
    sys.setAttribute('aria-pressed', 'false');
    sys.innerHTML = '<span class="site-theme-strip" aria-hidden="true"></span><span class="site-theme-name" data-i18n>System</span><span class="site-theme-tag" data-i18n>Your device\'s colors, dark or light</span>';
    sys.addEventListener('click', () => useSystemTheme());
    frag.appendChild(sys);
    paintSystemStrip(sys);
    SITE_THEMES.forEach((/** @type {UrielSiteTheme} */ t) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'site-theme-card';
      card.dataset.siteTheme = t.id;
      card.setAttribute('aria-pressed', 'false');
      card.innerHTML = '<span class="site-theme-strip" aria-hidden="true"></span><span class="site-theme-name"></span><span class="site-theme-tag"></span>';
      /** @type {HTMLElement} */ (card.querySelector('.site-theme-strip')).append(...stripOf(t));
      /** @type {HTMLElement} */ (card.querySelector('.site-theme-name')).textContent = t.name;
      /** @type {HTMLElement} */ (card.querySelector('.site-theme-tag')).textContent = t.tag;
      card.addEventListener('click', () => setSiteTheme(t.id));
      frag.appendChild(card);
    });
    // last, the person's own colors, picked in the editor right under the cards
    const custom = document.createElement('button');
    custom.type = 'button';
    custom.className = 'site-theme-card';
    custom.dataset.siteTheme = 'custom';
    custom.setAttribute('aria-pressed', 'false');
    custom.setAttribute('aria-controls', 'custom-theme-editor');
    custom.innerHTML = '<span class="site-theme-strip" aria-hidden="true"></span><span class="site-theme-name" data-i18n>Custom</span><span class="site-theme-tag" data-i18n>Pick every color yourself</span>';
    custom.addEventListener('click', () => {
      setSiteTheme('custom');
      const editor = document.getElementById('custom-theme-editor');
      if (!editor) return;
      editor.hidden = false;
      requestAnimationFrame(() => editor.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    });
    frag.appendChild(custom);
    grid.appendChild(frag);
    renderCustomEditor();
    syncSiteThemeCards();
  }

  // The Custom theme's editor: one color picker per color, shown while Custom is the app theme
  function renderCustomEditor() {
    const box = document.getElementById('custom-theme-colors');
    if (!box || box.childElementCount) return;
    for (const f of CUSTOM_THEME_FIELDS) {
      const row = document.createElement('label');
      row.className = 'custom-theme-color';
      const input = document.createElement('input');
      input.type = 'color';
      input.dataset.customColor = f.key;
      const name = document.createElement('span');
      name.className = 'custom-theme-color-name';
      name.dataset.i18n = '';
      name.textContent = f.label;
      const value = document.createElement('span');
      value.className = 'custom-theme-color-value';
      row.append(input, name, value);
      // input while dragging, change for pickers that only send that (as with the accent picker)
      const pick = () => {
        if (!/^#[0-9a-f]{6}$/i.test(input.value)) return;
        saveCustomTheme({ ...customTheme(), [f.key]: input.value });
        repaintSoon();
      };
      input.addEventListener('input', pick);
      input.addEventListener('change', pick);
      box.appendChild(row);
    }
    const reset = document.getElementById('custom-theme-reset');
    if (reset) reset.addEventListener('click', () => { resetCustomTheme(); smoothThemeSwap(updateThemeFromState); });
    syncCustomEditor();
  }
  // a picker sends many colors a second while dragged: paint at most once a frame
  let repaintQueued = false;
  function repaintSoon() {
    if (repaintQueued) return;
    repaintQueued = true;
    requestAnimationFrame(() => { repaintQueued = false; updateThemeFromState(); });
  }
  const contrast = (/** @type {string} */ a, /** @type {string} */ b) => {
    const la = relLuminance(a), lb = relLuminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  // the Custom card's strip, the pickers and the hard-to-read warning follow the saved colors; the editor shows
  // only while Custom applies (it doesn't in light or cover-colors mode)
  function syncCustomEditor() {
    const t = customTheme();
    const card = document.querySelector('.site-theme-card[data-site-theme="custom"] .site-theme-strip');
    if (card) card.replaceChildren(...stripOf(t));
    const editor = document.getElementById('custom-theme-editor');
    if (!editor) return;
    const site = activeSiteTheme();
    editor.hidden = !(site && site.id === 'custom');
    /** @type {NodeListOf<HTMLInputElement>} */ (editor.querySelectorAll('input[data-custom-color]')).forEach((input) => {
      const c = t[/** @type {keyof UrielSiteTheme} */ (input.dataset.customColor)];
      // not the picker in use: setting it under the pointer closed or reset it
      if (document.activeElement !== input && input.value.toLowerCase() !== c.toLowerCase()) input.value = c.toLowerCase();
      const label = input.parentElement && input.parentElement.querySelector('.custom-theme-color-value');
      if (label) label.textContent = c;
    });
    const warn = document.getElementById('custom-theme-warn');
    if (warn) warn.hidden = contrast(t.text, t.bg) >= 4.5 && contrast(t.text, t.bg2) >= 4.5 && contrast(t.accent, t.bg) >= 3;
  }
  // id '' goes back to the accent-only palette; `apply` false when the caller repaints the theme itself
  function setSiteTheme(/** @type {string} */ id, apply = true) {
    if (id === 'system') {
      state.siteTheme = 'system';
      try { localStorage.setItem('uriel_site_theme', 'system'); } catch (e) {}
      if (apply) applySystemColors();
      return;
    }
    // Custom picked for the first time starts from the theme on screen, so it can be changed one color at a time
    if (id === 'custom' && !hasCustomTheme()) {
      const now = activeSiteTheme();
      if (now) saveCustomTheme(now);
    }
    const t = id === 'custom' ? customTheme() : SITE_THEMES.find((/** @type {UrielSiteTheme} */ x) => x.id === id);
    state.siteTheme = t ? t.id : '';
    try { localStorage.setItem('uriel_site_theme', state.siteTheme); } catch (e) {}
    if (!t || !apply) return;
    state.themeAccent = t.accent;
    localStorage.setItem('uriel_theme_accent', t.accent);
    if (state.themeMode !== 'dark') {
      state.themeMode = 'dark';
      localStorage.setItem('uriel_theme_mode', 'dark');
    }
    smoothThemeSwap(updateThemeFromState);
  }
  window.setSiteTheme = setSiteTheme;

  // The System app theme: the accent the computer or phone uses (Windows, macOS, GNOME, Material You on Android 12+,
  // the system blue on iPhones) and its dark or light mode, read again whenever Uriel comes back to the front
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
  async function paintSystemStrip(/** @type {HTMLElement} */ card) {
    const { dark, accent } = await systemColors();
    const strip = /** @type {HTMLElement} */ (card.querySelector('.site-theme-strip'));
    strip.replaceChildren(...[dark ? '#121212' : '#f5f5f5', dark ? '#2a2a2a' : '#e0e0e0', accent, accent, dark ? '#ffffff' : '#000000'].map((c) => {
      const sw = document.createElement('span');
      sw.style.background = c;
      return sw;
    }));
  }
  async function applySystemColors() {
    const { dark, accent } = await systemColors();
    const mode = dark ? 'dark' : 'light';
    if (state.siteTheme !== 'system' || (state.themeAccent === accent && state.themeMode === mode)) { syncSiteThemeCards(); return; }
    state.themeAccent = accent;
    state.themeMode = mode;
    localStorage.setItem('uriel_theme_accent', accent);
    localStorage.setItem('uriel_theme_mode', mode);
    smoothThemeSwap(updateThemeFromState);
  }
  // picking System shows the device's accent as it is: at intensity 0 every accent comes out grey
  function useSystemTheme() {
    if (state.siteTheme !== 'system' && state.themeIntensity < 60) {
      state.themeIntensity = 100;
      localStorage.setItem('uriel_theme_intensity', '100');
    }
    setSiteTheme('system');
  }
  renderSiteThemeCards();

  /** @type {UrielThemeCardsPart} */
  const api = { setSiteTheme, applySystemColors, syncCustomEditor };
  Object.assign(out, api);
};
