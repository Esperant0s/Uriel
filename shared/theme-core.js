// @ts-check
// Themes, without the page: what a theme is, the person's own themes in storage, colours worked out from one
// colour, and moving the old colour settings (Theme mode, accent, Custom app theme) over to themes once.
// Read by app/themeCards.js (the Theme page and the theme maker) and app/themePalette.js (painting), app/theme.js (the song's colours
// inside a theme), and by the tests in node.
//
// A theme is the whole look: seven colours plus a `look` (corners, font, see-through panels, glass, background).
// Ready-made themes come with the app (SITE_THEMES in app/themePalette.js, plus From the cover and System); your
// own live under uriel_my_themes. uriel_theme is the one in use.
(function (/** @type {Record<string, unknown>} */ root) {
  const ACTIVE_KEY = 'uriel_theme';
  const MINE_KEY = 'uriel_my_themes';
  /** @type {('bg' | 'bg2' | 'bg3' | 'text' | 'accent' | 'accent2' | 'pop')[]} */
  const COLOR_KEYS = ['bg', 'bg2', 'bg3', 'text', 'accent', 'accent2', 'pop'];
  const COLOR_LABELS = { bg: 'Background', bg2: 'Panels', bg3: 'Raised panels', text: 'Text', accent: 'Accent', accent2: 'Second accent', pop: 'Highlights' };

  // The look a theme carries, each part kept where its own setting always kept it, so the code that paints it is
  // unchanged: [storage key, default, how it's stored]
  /** @type {Record<string, [string, number | string | boolean, 'int' | 'str' | 'bool' | 'bit']>} */
  const LOOK_KEYS = {
    corners: ['uriel_corner_radius', 16, 'int'],
    font: ['uriel_font', 'google', 'str'],
    panels: ['uriel_ui_alpha', 85, 'int'],
    text: ['uriel_text_alpha', 100, 'int'],
    glass: ['uriel_adv_glass_blur', false, 'bool'],
    glassBlur: ['uriel_glass_blur', 16, 'int'],
    highlight: ['uriel_highlight_buttons', true, 'bit'],
    coverBg: ['uriel_adv_cover_bg', true, 'bool'],
    coverBgBrightness: ['uriel_cover_bg_brightness', 45, 'int'],
    bgOpacity: ['uriel_bg_opacity', 100, 'int'],
    bgBlur: ['uriel_bg_blur', 0, 'int'],
  };
  /** @returns {Record<string, number | string | boolean>} */
  function defaultLook() {
    /** @type {Record<string, number | string | boolean>} */
    const out = {};
    for (const [k, [, d]] of Object.entries(LOOK_KEYS)) out[k] = d;
    return out;
  }
  /** the look as the settings are now @param {(k: string) => string | null} get */
  function lookFromStorage(get) {
    /** @type {Record<string, number | string | boolean>} */
    const out = {};
    for (const [k, [key, d, kind]] of Object.entries(LOOK_KEYS)) {
      const raw = get(key);
      if (raw === null || raw === undefined) { out[k] = d; continue; }
      if (kind === 'int') { const n = parseInt(raw, 10); out[k] = Number.isFinite(n) ? n : d; }
      else if (kind === 'bool') out[k] = raw === 'true';
      else if (kind === 'bit') out[k] = raw !== '0';
      else out[k] = raw;
    }
    return out;
  }
  /** a saved look with anything missing or of the wrong kind back to the default @param {unknown} look */
  function cleanLook(look) {
    const out = defaultLook();
    if (!look || typeof look !== 'object') return out;
    const l = /** @type {Record<string, unknown>} */ (look);
    for (const [k, [, d]] of Object.entries(LOOK_KEYS)) if (typeof l[k] === typeof d) out[k] = /** @type {number | string | boolean} */ (l[k]);
    if (!['google', 'sf', 'system'].includes(String(out.font))) out.font = 'google';
    return out;
  }

  // ---- colours ----
  const isHex = (/** @type {unknown} */ c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
  function hexToRgb(/** @type {string} */ h) { return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); }
  function rgbToHsl(/** @type {number[]} */ [r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l: l * 100 };
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: h * 60, s: s * 100, l: l * 100 };
  }
  function hsl(/** @type {number} */ h, /** @type {number} */ s, /** @type {number} */ l) {
    h = ((h % 360) + 360) % 360; s = Math.max(0, Math.min(100, s)) / 100; l = Math.max(0, Math.min(100, l)) / 100;
    const k = (/** @type {number} */ n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (/** @type {number} */ n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return '#' + [f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
  }
  function luminance(/** @type {string} */ h) {
    const c = hexToRgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function contrast(/** @type {string} */ a, /** @type {string} */ b) {
    const la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  /** text and buttons readable on these colours @param {Record<string, string>} c */
  function readable(c) { return contrast(c.text, c.bg) >= 4.5 && contrast(c.text, c.bg2) >= 4.5 && contrast(c.accent, c.bg) >= 3; }

  // "Start from one colour": all seven from one, dark or light, soft to vivid
  const MOODS = { soft: 0.5, balanced: 0.8, vivid: 1.05 };
  /** @param {string} hex @param {{ dark?: boolean, mood?: string }} [opts] */
  function generateColors(hex, opts = {}) {
    const dark = opts.dark !== false;
    const k = MOODS[/** @type {keyof typeof MOODS} */ (opts.mood || 'balanced')] || MOODS.balanced;
    const { h, s } = rgbToHsl(hexToRgb(isHex(hex) ? hex : '#7AA7FF'));
    const sat = Math.min(95, Math.max(35, s) * k);
    const tint = 16 * k;
    if (dark) {
      return {
        bg: hsl(h, tint, 7), bg2: hsl(h, tint, 12), bg3: hsl(h, tint, 22), text: hsl(h, tint * 0.6, 92),
        accent: hsl(h, sat, 70), accent2: hsl(h + 35, sat * 0.75, 64), pop: hsl(h + 180, sat * 0.85, 72),
      };
    }
    return {
      bg: hsl(h, tint * 1.2, 97), bg2: hsl(h, tint * 1.5, 99), bg3: hsl(h, tint, 89), text: hsl(h, tint * 0.8, 12),
      accent: hsl(h, sat, 36), accent2: hsl(h + 35, sat * 0.75, 42), pop: hsl(h + 180, sat * 0.85, 40),
    };
  }

  // ---- the song's colours inside a theme ----
  // With a theme on, the cover background isn't the cover itself (its colours would paint over the theme's): it is
  // a glow in the cover's colours pulled toward the theme's accent, no more vivid than the theme allows and as
  // dark (or as light) as the theme's background, so each song still changes the mood inside the theme's colours.
  function mix(/** @type {string} */ a, /** @type {string} */ b, /** @type {number} */ k) {
    const x = hexToRgb(a), y = hexToRgb(b);
    return '#' + x.map((v, i) => Math.round(v * (1 - k) + y[i] * k).toString(16).padStart(2, '0')).join('').toUpperCase();
  }
  /** a cover colour moved into the theme @param {string} cover @param {{ bg: string, accent: string }} theme @param {number} [pull] how far a near hue moves to the theme's, 0 to 1 */
  function blendCoverColor(cover, theme, pull = 0.5) {
    const accent = isHex(theme.accent) ? theme.accent : '#7AA7FF';
    const bg = isHex(theme.bg) ? theme.bg : '#121214';
    const C = rgbToHsl(hexToRgb(isHex(cover) ? cover : accent));
    const A = rgbToHsl(hexToRgb(accent)), B = rgbToHsl(hexToRgb(bg));
    // a gray cover has no hue of its own: a faint tint of the theme's
    const gray = C.s < 10;
    const d = ((A.h - C.h + 540) % 360) - 180;
    // near hues meet halfway; far ones barely move and go softer instead, since halfway between blue and gold is
    // green, a colour neither the song nor the theme has
    const far = Math.abs(d) / 180;
    const h = gray ? A.h : C.h + d * pull * (1 - far);
    const s = gray ? Math.min(20, A.s * 0.3) : Math.min(C.s, Math.max(30, A.s * 0.7)) * (1 - 0.4 * far);
    const l = luminance(bg) > 0.4 ? Math.max(84, B.l - 6) : Math.min(26, B.l + 14);
    return hsl(h, s, l);
  }
  /** the cover background's paint with a theme on: the cover's two main colours as glows @param {string} c1 @param {string | null | undefined} c2 @param {{ bg: string, accent: string }} theme */
  function coverGlow(c1, c2, theme) {
    const g1 = blendCoverColor(c1, theme), g2 = blendCoverColor(c2 || c1, theme);
    const base = mix(isHex(theme.bg) ? theme.bg : '#121214', mix(g1, g2, 0.5), 0.3);
    return `radial-gradient(circle at 15% 12%, ${g1} 0%, transparent 62%), radial-gradient(circle at 90% 75%, ${g2} 0%, transparent 60%), ${base}`;
  }

  // ---- your themes ----
  /** a saved theme, or null if it can't be one @param {unknown} t */
  function cleanTheme(t) {
    if (!t || typeof t !== 'object') return null;
    const o = /** @type {Record<string, unknown>} */ (t);
    if (typeof o.id !== 'string' || !o.id.startsWith('mine-')) return null;
    const src = /** @type {Record<string, unknown>} */ (o.colors && typeof o.colors === 'object' ? o.colors : {});
    /** @type {Record<string, string>} */
    const colors = {};
    const fallback = generateColors('#7AA7FF');
    for (const k of COLOR_KEYS) colors[k] = isHex(src[k]) ? String(src[k]).toUpperCase() : fallback[k];
    const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 40) : 'My theme';
    return { id: o.id, name, colors, look: cleanLook(o.look), followCover: o.followCover === true };
  }
  /** @param {(k: string) => string | null} get */
  function readMine(get) {
    let list = [];
    try { list = JSON.parse(get(MINE_KEY) || '[]'); } catch (e) { list = []; }
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    /** @type {UrielOwnTheme[]} */
    const out = [];
    for (const t of list) {
      const c = cleanTheme(t);
      if (c && !seen.has(c.id)) { seen.add(c.id); out.push(/** @type {UrielOwnTheme} */ (c)); }
    }
    return out;
  }
  function newId() { return 'mine-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  /** a name not taken yet: "My theme", "My theme 2", … @param {UrielOwnTheme[]} mine @param {string} [base] */
  function freeName(mine, base = 'My theme') {
    const names = new Set(mine.map((t) => t.name));
    if (!names.has(base)) return base;
    for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
  }

  // ---- the old settings, moved over once ----
  // Before themes there were: Theme mode (light, dark, auto = cover colours), an accent with intensity, an App
  // theme (a website theme, System or Custom with seven colours). Whatever was on screen becomes the theme in use:
  // a website theme or System stays itself, auto becomes From the cover, Custom and a plain accent palette become
  // one of your own themes, with the look as it is now.
  /** @param {(k: string) => string | null} get @param {(k: string, v: string) => void} set @param {string[]} [readyIds] the ready-made themes' ids (any name passes without) */
  function migrate(get, set, readyIds) {
    if (get(ACTIVE_KEY) !== null) return;
    const mine = readMine(get);
    // never chosen: Plain, the default since 2026-12
    const site = get('uriel_site_theme') ?? 'plain';
    const mode = get('uriel_theme_mode') || 'dark';
    let active = 'plain';
    const own = (/** @type {string} */ name, /** @type {Record<string, string>} */ colors) => {
      const t = cleanTheme({ id: newId(), name: freeName(mine, name), colors, look: lookFromStorage(get) });
      if (t) { mine.push(/** @type {UrielOwnTheme} */ (t)); active = t.id; }
    };
    // your own accent: the same colour, dark or light; gray at intensity 0 stays soft
    const accentTheme = () => {
      const intensity = parseInt(get('uriel_theme_intensity') || '0', 10) || 0;
      own('My colours', generateColors(get('uriel_theme_accent') || '#6750A4', { dark: mode !== 'light', mood: intensity < 40 ? 'soft' : intensity < 75 ? 'balanced' : 'vivid' }));
    };
    // App themes applied only in dark mode; light mode and auto (cover colours) went past them
    if (site === 'system') active = 'system';
    else if (mode === 'auto') active = 'cover';
    else if (mode === 'light') accentTheme();
    else if (site === 'custom') {
      let saved = {};
      try { saved = JSON.parse(get('uriel_custom_theme') || '{}') || {}; } catch (e) { saved = {}; }
      own('My theme', /** @type {Record<string, string>} */ (saved));
    } else if (readyIds ? readyIds.includes(site) : !!site) active = site;
    else accentTheme();
    set(MINE_KEY, JSON.stringify(mine));
    set(ACTIVE_KEY, active);
  }

  const api = { ACTIVE_KEY, MINE_KEY, COLOR_KEYS, COLOR_LABELS, LOOK_KEYS, defaultLook, lookFromStorage, cleanLook, generateColors, contrast, readable, blendCoverColor, coverGlow, isHex, cleanTheme, readMine, newId, freeName, migrate };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.UrielThemeCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
