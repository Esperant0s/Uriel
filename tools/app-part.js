'use strict';

// One feature of the app (shared/app/<name>.js) started on its own, the way app.js starts it, on a stand-in page: a
// window and document that keep event listeners and fire events, elements that remember their classes and
// attributes, and localStorage in memory. Every dependency the test doesn't pass is a function that does nothing.
// Tests then call what the feature hands back (its `out`) and check what it does, instead of reading its text.
//
//   const { part, window, document } = loadAppPart('playerBar', { state, shuffleQueue }, { elements: ['btn-shuffle'] });
const fs = require('fs');
const path = require('path');

const shared = path.join(__dirname, '..', 'shared');

class FakeClassList {
  constructor() { this.set = new Set(); }
  add(...c) { for (const x of c) this.set.add(x); }
  remove(...c) { for (const x of c) this.set.delete(x); }
  contains(c) { return this.set.has(c); }
  toggle(c, force) {
    const on = force === undefined ? !this.set.has(c) : !!force;
    if (on) this.set.add(c); else this.set.delete(c);
    return on;
  }
  get length() { return this.set.size; }
  toString() { return [...this.set].join(' '); }
}

class FakeElement extends EventTarget {
  constructor(tag = 'div', id = '') {
    super();
    this.tagName = String(tag).toUpperCase();
    this.id = id;
    this.dataset = {};
    this.style = { setProperty() {}, removeProperty() {} };
    this.classList = new FakeClassList();
    this.attrs = new Map();
    this.children = [];
    this.textContent = '';
    this.innerHTML = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
  }
  get className() { return this.classList.toString(); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  appendChild(c) { this.children.push(c); return c; }
  append(...c) { this.children.push(...c); }
  prepend(...c) { this.children.unshift(...c); }
  remove() {}
  replaceChildren(...c) { this.children = c; }
  // finds the children the test appended, by `.class`, `#id` or tag, or a list of those separated by commas
  querySelectorAll(sel) {
    const wants = String(sel).split(',').map((x) => x.trim());
    const one = (c, want) => (want.startsWith('.') ? c.classList.contains(want.slice(1)) : want.startsWith('#') ? c.id === want.slice(1) : c.tagName === want.toUpperCase());
    const hit = (c) => wants.some((w) => one(c, w));
    const out = [];
    const walk = (n) => { for (const c of n.children || []) { if (c instanceof FakeElement) { if (hit(c)) out.push(c); walk(c); } } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  insertAdjacentHTML(_where, html) { this.innerHTML += html; }
  closest() { return null; }
  contains() { return false; }
  focus() {}
  blur() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  click() { this.dispatchEvent(new Event('click')); }
}

// an <audio> element: play() works unless the test says how it fails
// (set `failWith` to make play() reject with it)
function fakeAudio() {
  const a = /** @type {any} */ (new FakeElement('audio', 'native-audio'));
  Object.assign(a, { src: '', currentSrc: '', paused: true, error: null, readyState: 0, networkState: 0, currentTime: 0, duration: 0, volume: 1, preload: '' });
  a.plays = 0;
  a.play = () => { a.plays++; if ('failWith' in a) return Promise.reject(a.failWith); a.paused = false; return Promise.resolve(); };
  a.pause = () => { a.paused = true; };
  a.load = () => {};
  return a;
}

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
    removeItem: (k) => { data.delete(k); },
    clear: () => data.clear(),
    key: (i) => [...data.keys()][i] ?? null,
    get length() { return data.size; },
  };
}

// a do-nothing stand-in for every dependency the test leaves out: it can be called, read from and written to, and
// whatever is read from it is the same do-nothing stand-in (so `visualizerPart.resetScrubber()` does nothing)
/** @type {any} */
const nothing = new Proxy(function nothing() {}, {
  get: (_t, k) => (k === 'then' ? undefined : k === Symbol.iterator ? function* () {} : k === Symbol.toPrimitive ? () => '' : nothing),
  set: () => true,
  apply: () => undefined,
  construct: () => nothing,
});
// the page's observers: they never fire here
class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }

/**
 * @param {string} name the feature's file in shared/app/ (and its name on window.UrielApp)
 * @param {Record<string, any>} [deps] what app.js would pass it; anything left out does nothing (pass state, el and any
 *   object whose fields the test cares about)
 * @param {{ elements?: string[], page?: Record<string, FakeElement>, storage?: Record<string, string>, scripts?: string[], window?: Record<string, any> }} [o]
 *   elements: ids that document.getElementById finds (new empty elements); page: elements the test built itself, by id; storage: localStorage's first contents; scripts: shared/
 *   files to run first (the plain-data modules the feature reads from window); window: more for the window to hold
 */
function loadAppPart(name, deps = {}, o = {}) {
  const elements = new Map((o.elements || []).map((id) => [id, new FakeElement('div', id)]));
  for (const [id, node] of Object.entries(o.page || {})) elements.set(id, node);
  const document = new FakeElement('#document');
  document.body = new FakeElement('body');
  document.documentElement = new FakeElement('html');
  document.getElementById = (id) => elements.get(id) || null;
  document.createElement = (tag) => new FakeElement(tag);
  document.createElementNS = (_ns, tag) => new FakeElement(tag);
  document.visibilityState = 'visible';
  document.hidden = false;

  const window = /** @type {any} */ (new EventTarget());
  Object.assign(window, {
    UrielApp: {},
    document,
    localStorage: memoryStorage(o.storage),
    navigator: { userAgent: 'node', onLine: true },
    // the local server isn't there: every request fails as if offline
    fetch: () => Promise.reject(new TypeError('fetch failed')),
    location: { href: 'file:///index.html', protocol: 'file:', hostname: '' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: (fn) => setTimeout(() => fn(Date.now()), 0),
    cancelAnimationFrame: (t) => clearTimeout(t),
    innerWidth: 1280,
    innerHeight: 800,
    ...o.window,
  });
  window.window = window;

  const run = (file) => {
    const src = fs.readFileSync(path.join(shared, file), 'utf8');
    // the browser's globals the app's files use, pointed at the stand-in page; the rest are Node's own
    // (module is hidden, so the files that also run under Node put themselves on the window as in the browser)
    const globals = { window, document, localStorage: window.localStorage, navigator: window.navigator, location: window.location, matchMedia: window.matchMedia, getComputedStyle: window.getComputedStyle, requestAnimationFrame: window.requestAnimationFrame, cancelAnimationFrame: window.cancelAnimationFrame, fetch: window.fetch, MutationObserver: Observer, ResizeObserver: Observer, IntersectionObserver: Observer, module: undefined, exports: undefined };
    new Function(...Object.keys(globals), src)(...Object.values(globals));
  };
  for (const s of o.scripts || []) run(s);
  run(`app/${name}.js`);
  const start = window.UrielApp[name];
  if (typeof start !== 'function') throw new Error(`shared/app/${name}.js sets no window.UrielApp.${name}`);

  const given = new Proxy(deps, { get: (t, k) => (k in t ? t[k] : nothing), has: () => true });
  const part = {};
  start(given, part);
  return { part, window, document, element: (id) => elements.get(id) || null };
}

module.exports = { loadAppPart, FakeElement, fakeAudio, nothing };
