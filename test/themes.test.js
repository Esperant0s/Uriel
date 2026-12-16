'use strict';

// Settings → Theme: ready-made themes and your own (theme-core.js), how they're painted (app/themePalette.js) and
// the page with the theme maker (index.html, app/themeCards.js).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const Core = require('../shared/theme-core.js');

const store = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { m, get: (k) => (m.has(k) ? m.get(k) : null), set: (k, v) => m.set(k, String(v)) };
};

test('one colour gives seven, readable in dark and light, soft to vivid', () => {
  for (const hex of ['#7AA7FF', '#F5B83D', '#E53935', '#6DD58C', '#000000', '#FFFFFF']) {
    for (const dark of [true, false]) {
      for (const mood of ['soft', 'balanced', 'vivid']) {
        const c = Core.generateColors(hex, { dark, mood });
        assert.deepEqual(Object.keys(c).sort(), [...Core.COLOR_KEYS].sort());
        for (const v of Object.values(c)) assert.match(v, /^#[0-9A-F]{6}$/);
        assert.ok(Core.readable(c), `${hex} ${dark ? 'dark' : 'light'} ${mood}`);
      }
    }
  }
  const soft = Core.generateColors('#E53935', { mood: 'soft' }), vivid = Core.generateColors('#E53935', { mood: 'vivid' });
  assert.notEqual(soft.accent, vivid.accent);
});

test('the look is read from the settings it always lived in, with defaults', () => {
  const s = store({ uriel_corner_radius: '24', uriel_font: 'sf', uriel_adv_glass_blur: 'true', uriel_highlight_buttons: '0' });
  const look = Core.lookFromStorage(s.get);
  assert.equal(look.corners, 24);
  assert.equal(look.font, 'sf');
  assert.equal(look.glass, true);
  assert.equal(look.highlight, false);
  assert.equal(look.panels, 85);
  assert.equal(look.coverBg, true);
  assert.deepEqual(Core.cleanLook({ corners: 'x', font: 'comic' }), Core.defaultLook());
});

test('your themes: broken entries are dropped, bad colours fall back', () => {
  const s = store({ uriel_my_themes: JSON.stringify([
    { id: 'mine-a', name: ' Night ', colors: { bg: '#000000', text: 'red' }, followCover: true },
    { id: 'mine-a', name: 'duplicate' },
    { id: 'plain', name: 'not mine' },
    'junk',
  ]) });
  const mine = Core.readMine(s.get);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].name, 'Night');
  assert.equal(mine[0].colors.bg, '#000000');
  assert.match(mine[0].colors.text, /^#[0-9A-F]{6}$/);
  assert.equal(mine[0].followCover, true);
  assert.equal(Core.readMine(store({ uriel_my_themes: '{bad' }).get).length, 0);
  assert.equal(Core.freeName([{ name: 'My theme' }, { name: 'My theme 2' }]), 'My theme 3');
});

test('the old colour settings move over once, as what was on screen', () => {
  const ready = ['plain', 'light', 'halloween'];
  const run = (init) => { const s = store(init); Core.migrate(s.get, s.set, ready); return { active: s.get('uriel_theme'), mine: Core.readMine(s.get) }; };
  assert.deepEqual(run({}), { active: 'plain', mine: [] });
  assert.equal(run({ uriel_site_theme: 'halloween' }).active, 'halloween');
  assert.equal(run({ uriel_site_theme: 'system' }).active, 'system');
  assert.equal(run({ uriel_theme_mode: 'auto', uriel_site_theme: 'halloween' }).active, 'cover');
  const custom = run({ uriel_site_theme: 'custom', uriel_custom_theme: JSON.stringify({ bg: '#FFFFFF' }), uriel_corner_radius: '8' });
  assert.equal(custom.mine.length, 1);
  assert.equal(custom.active, custom.mine[0].id);
  assert.equal(custom.mine[0].colors.bg, '#FFFFFF');
  assert.equal(custom.mine[0].look.corners, 8);
  const light = run({ uriel_site_theme: 'halloween', uriel_theme_mode: 'light', uriel_theme_accent: '#3366CC' });
  assert.equal(light.mine[0].name, 'My colours');
  assert.ok(Core.contrast(light.mine[0].colors.bg, '#FFFFFF') < 1.2, 'light stays light');
  // already moved: nothing changes
  const s = store({ uriel_theme: 'light', uriel_site_theme: 'custom' });
  Core.migrate(s.get, s.set, ready);
  assert.equal(s.get('uriel_theme'), 'light');
  assert.equal(s.get('uriel_my_themes'), null);
});

function palette({ siteTheme, themeMode = 'dark', mine = [], coverAccent = null }) {
  const storage = new Map([['uriel_my_themes', JSON.stringify(mine)]]);
  const localStorage = { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)) };
  const window = { UrielApp: {}, CSS: { supports: () => true }, UrielThemeCore: Core };
  vm.runInNewContext(read('shared/app/themePalette.js'), { window, localStorage, CSS: window.CSS, document: {} });
  const out = {};
  const noop = () => '#000000';
  const state = { siteTheme, themeMode, coverAccent };
  window.UrielApp.themePalette({ getAdv: () => false, hexToRgb: noop, hslToHex: noop, mixHex: noop, relLuminance: () => 0, rgbToHsl: noop, state }, out);
  return { out, state };
}

test('painting: ready-made, your own, the one in the maker, and an accent from the cover', () => {
  assert.equal(palette({ siteTheme: 'plain' }).out.activeSiteTheme().id, 'plain');
  assert.equal(palette({ siteTheme: 'light' }).out.activeSiteTheme().bg, '#F4F4F6');
  assert.equal(palette({ siteTheme: '' , themeMode: 'auto' }).out.activeSiteTheme(), null, 'From the cover');
  assert.equal(palette({ siteTheme: 'system' }).out.activeSiteTheme(), null);
  const own = { id: 'mine-x', name: 'Mine', colors: { bg: '#101010', bg2: '#202020', bg3: '#303030', text: '#EEEEEE', accent: '#FF0000', accent2: '#00FF00', pop: '#0000FF' }, followCover: true };
  const p = palette({ siteTheme: 'mine-x', mine: [own] });
  assert.equal(p.out.activeSiteTheme().bg, '#101010');
  assert.equal(p.out.themeFollowsCover(), true);
  p.state.coverAccent = '#123456';
  assert.equal(p.out.activeSiteTheme().accent, '#123456');
  const d = palette({ siteTheme: '__draft' });
  d.out.setDraftTheme({ id: '__draft', name: 'x', tag: '', ...own.colors }, false);
  assert.equal(d.out.activeSiteTheme().accent, '#FF0000');
  assert.equal(d.out.themeFollowsCover(), false);
  assert.equal(palette({ siteTheme: 'mine-gone' }).out.activeSiteTheme(), null);
});

test('Settings → Theme: the cards, the maker with its tabs, and the look controls moved into it', () => {
  const html = read('shared/index.html');
  const section = html.slice(html.indexOf('class="settings-section" data-cat="theme"'), html.indexOf('class="settings-section" data-cat="tracks"'));
  for (const id of ['theme-ready-grid', 'theme-mine-grid', 'theme-maker', 'theme-preview', 'theme-panel-colours', 'theme-panel-look', 'theme-panel-background', 'theme-colour-list', 'theme-start-input', 'btn-follow-cover']) {
    assert.match(section, new RegExp(`id="${id}"`), id);
  }
  // each look control is on the page once, in the maker
  const look = section.slice(section.indexOf('id="theme-panel-look"'), section.indexOf('id="theme-panel-background"'));
  for (const id of ['slider-corner-radius', 'font-opt-google', 'slider-ui-alpha', 'slider-text-alpha', 'slider-glass-blur', 'btn-highlight-buttons']) {
    assert.equal(html.split(`id="${id}"`).length, 2, id);
    assert.ok(look.includes(`id="${id}"`), id);
  }
  const bg = section.slice(section.indexOf('id="theme-panel-background"'));
  for (const id of ['btn-choose-custom-bg', 'slider-bg-opacity', 'slider-bg-blur', 'slider-cover-bg-brightness']) assert.ok(bg.includes(`id="${id}"`), id);
  // what themes replaced is gone
  for (const id of ['palette-style-dropdown', 'slider-theme-intensity', 'slider-theme-hue', 'slider-theme-brightness', 'btn-intensity-bg', 'site-theme-grid', 'custom-theme-editor', 'settings-custom-color-input']) {
    assert.ok(!html.includes(`id="${id}"`), id);
  }
  assert.ok(!/data-theme-mode=/.test(html), 'Theme mode');
  // the theme maker works the same controls (so each paints and saves itself), and back closes it
  const cards = read('shared/app/themeCards.js');
  for (const id of ['slider-corner-radius', 'slider-ui-alpha', 'slider-cover-bg-brightness', 'btn-highlight-buttons']) assert.ok(cards.includes(`'${id}'`), id);
  for (const key of Object.keys(Core.LOOK_KEYS)) assert.ok(cards.includes(`look.${key}`), key);
  assert.match(read('shared/app/settings.js'), /UrielThemeMakerBack/);
  assert.match(read('mobile/build.mjs'), /'theme-core\.js'/);
  assert.match(html, /<script src="theme-core\.js"><\/script>/);
  // another device's themes show without a restart
  assert.match(read('shared/sync.js'), /'uriel_theme', 'uriel_my_themes'/);
});

// On a phone, opening the maker slid the whole app up: the header went off the top, the tab bar and mini player rose
// and a blank strip was left under them. scrollIntoView scrolled <body>, which holds every fixed bar (its `contain`).
test('opening the theme maker scrolls only its own pane, and <body> can never be scrolled', () => {
  const cards = read('shared/app/themeCards.js');
  assert.doesNotMatch(cards, /maker\.scrollIntoView\(/);
  assert.match(cards, /function scrollMakerToTop\(\)[\s\S]*?while \(n && n !== document\.body\)/);
  const reset = read('shared/styles/base/01-tokens-and-reset.css');
  const body = reset.slice(reset.indexOf('\nbody {'), reset.indexOf('}', reset.indexOf('\nbody {')));
  assert.match(body, /contain: strict;/);
  assert.match(body, /overflow: hidden;[\s\S]*overflow: clip;/, 'clip after hidden, so clip wins where it is known');
});

test("a song's cover colours stay inside the theme's: hue pulled to the accent, as dark or light as the background", () => {
  const dark = { bg: '#0E0B10', accent: '#F5A623' };
  const light = { bg: '#F7EFF2', accent: '#C2185B' };
  const hsl = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
    if (!d) return { h: 0, s: 0, l: l * 100 };
    const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: h * 60, s: (l > 0.5 ? d / (2 - max - min) : d / (max + min)) * 100, l: l * 100 };
  };
  const hueGap = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
  for (const cover of ['#E01818', '#1E6FD9', '#3FA34D', '#8E2DE2', '#FFFFFF', '#000000', '#808080']) {
    const g = Core.blendCoverColor(cover, dark);
    assert.match(g, /^#[0-9A-F]{6}$/);
    assert.ok(hsl(g).l <= 27, `${cover} on a dark theme stays dark: ${g}`);
    // text on the theme's background stays readable over the glow
    assert.ok(Core.contrast('#F2ECE6', g) >= 4.5, `${cover}: text readable over ${g}`);
    const gl = Core.blendCoverColor(cover, light);
    assert.ok(hsl(gl).l >= 83, `${cover} on a light theme stays light: ${gl}`);
    assert.ok(Core.contrast('#2A1B21', gl) >= 4.5, `${cover}: dark text readable over ${gl}`);
  }
  // a red cover on a gold theme lands between the two
  const red = hsl('#E01818').h, gold = hsl('#F5A623').h, got = hsl(Core.blendCoverColor('#E01818', dark)).h;
  assert.ok(hueGap(got, gold) < hueGap(red, gold) && hueGap(got, red) < hueGap(red, gold), `hue ${got} between ${red} and ${gold}`);
  // a blue cover on a gold theme stays blue, only softer, and never turns into green on the way
  const blue = hsl('#1E6FD9'), onGold = hsl(Core.blendCoverColor('#1E6FD9', dark));
  assert.ok(hueGap(onGold.h, blue.h) < 15, `blue stays blue: ${onGold.h}`);
  // different songs still look different
  assert.notEqual(Core.blendCoverColor('#E01818', dark), Core.blendCoverColor('#1E6FD9', dark));
  // a gray cover takes a faint tint of the theme's hue
  const grayGlow = hsl(Core.blendCoverColor('#808080', dark));
  assert.ok(grayGlow.s > 0 && hueGap(grayGlow.h, gold) < 8, `gray cover tinted gold: ${JSON.stringify(grayGlow)}`);
  const paint = Core.coverGlow('#E01818', '#2A3F8F', dark);
  assert.match(paint, /^radial-gradient\(.*\), #[0-9A-F]{6}$/);
  assert.ok(!paint.includes('url('));
  assert.equal(Core.coverGlow('#E01818', null, dark), Core.coverGlow('#E01818', '#E01818', dark));
});

test('with a theme on, the cover background is the blended glow, not the cover itself', () => {
  const src = read('shared/app/theme.js');
  assert.match(src, /activeSiteTheme\(\) && Core[\s\S]*Core\.coverGlow\(/);
  // a change of theme (or a colour in the theme maker) repaints it
  assert.match(src, /updateMeshGradient\([^\n]*\n[^\n]*\n\s*paintCoverBg\(\);/);
  const css = read('shared/styles/base/27-cover-background.css');
  assert.match(css, /\.cover-bg-layer\.glow \{ filter: none; \}/);
});
