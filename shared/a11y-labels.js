// @ts-check
// Names and states for screen readers, for controls whose label is just text next to them on the screen:
//  - the on/off switches (.effect-switch-btn) are buttons holding only a knob, so a screen reader said "button";
//    they become role="switch", named by their row's label, with aria-checked following their "active" class
//  - sliders (EQ, karaoke settings) are named by their row's label the same way
// Done here once for the whole page, also for rows added later (plugins, the EQ bands), instead of an aria-label on
// each of the ~60 switches in index.html that would have to be kept in step with the text beside it.
(function () {
  const LABEL = '.setting-name, .tvk-label, .eq-name, .eq-band-freq, .ct-name';
  const CONTROL = '.effect-switch-btn, input[type="range"]';

  // the nearest label text around the control: its row, or a few levels up for nested layouts
  /** @param {Element} el */
  function labelFor(el) {
    let node = el.parentElement;
    for (let i = 0; node && i < 4; i++, node = node.parentElement) {
      const label = Array.from(node.querySelectorAll(LABEL)).find((l) => !el.contains(l) && (l.textContent || '').trim());
      if (label) return /** @type {string} */ (label.textContent).trim();
    }
    return '';
  }

  /** @type {WeakSet<Element>} */
  const watched = new WeakSet();
  const checkedSync = new MutationObserver((records) => {
    for (const r of records) sync(/** @type {Element} */ (r.target));
  });
  /** @param {Element} el */
  function sync(el) {
    el.setAttribute('aria-checked', el.classList.contains('active') ? 'true' : 'false');
  }

  /** @param {Element} el */
  function fix(el) {
    // a name someone gave on purpose stays; one this file gave is refreshed (the label text can be translated later)
    if (!el.hasAttribute('aria-labelledby') && (!el.hasAttribute('aria-label') || el.hasAttribute('data-auto-label'))) {
      const name = el.getAttribute('title') || labelFor(el);
      if (name) { el.setAttribute('aria-label', name); el.setAttribute('data-auto-label', ''); }
    }
    if (el.classList.contains('effect-switch-btn') && !watched.has(el)) {
      watched.add(el);
      el.setAttribute('role', 'switch');
      sync(el);
      checkedSync.observe(el, { attributes: true, attributeFilter: ['class'] });
    }
  }

  /** @param {ParentNode} root */
  function scan(root) {
    if (root instanceof Element && root.matches(CONTROL)) fix(root);
    root.querySelectorAll(CONTROL).forEach(fix);
  }

  function start() {
    scan(document);
    new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n instanceof Element) scan(n);
    }).observe(document.body, { childList: true, subtree: true });
    // the labels beside the controls are translated after start-up and when the language changes (i18n.js)
    window.addEventListener('uriel:i18n', () => setTimeout(() => scan(document), 0));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
