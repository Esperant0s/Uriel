// @ts-check
// Settings that only matter while another one is on sit nested under it, and are greyed out while it's off.
// A dependent row says so in index.html:
//   data-sub-of="<id of the row it hangs under>"   it's drawn indented under that row (.setting-sub)
//   data-needs="<CSS selector>"                     it's usable only while something matches the selector, like
//                                                   "#btn-tr-enabled.active" (a switch that's on) or
//                                                   "#lyrics-wordstyle-menu [data-value='gradient'].selected" (a dropdown on Gradient)
// A row under a greyed-out row is greyed out too. A row whose main row isn't shown (a computer-only switch on a
// phone, say) is left as a normal row. Rows are watched instead of each switch's code calling in here, so the ~15
// switches and dropdowns involved don't each need a line, and new ones only need the two attributes.
(function () {
  /**
   * Which rows are nested and which are greyed out. Rows come in page order, so a main row comes before its own.
   * @param {{ id?: string, subOf: string, parentShown: boolean, needsMet: boolean }[]} rows
   * @returns {{ nested: boolean, depth: number, off: boolean }[]}
   */
  function decide(rows) {
    /** @type {Set<string>} */
    const offIds = new Set();
    /** @type {Map<string, number>} */
    const depths = new Map();
    return rows.map((r) => {
      if (!r.parentShown) return { nested: false, depth: 0, off: false };
      const off = !r.needsMet || offIds.has(r.subOf);
      const depth = (depths.get(r.subOf) || 0) + 1;
      if (r.id) { depths.set(r.id, depth); if (off) offIds.add(r.id); }
      return { nested: true, depth, off };
    });
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { decide };
  if (typeof document === 'undefined') return;

  /** @param {Element} el */
  function shown(el) {
    return !(/** @type {HTMLElement} */ (el).hidden) && getComputedStyle(el).display !== 'none';
  }

  /** @param {string} sel */
  function matches(sel) {
    try { return !!document.querySelector(sel); } catch (e) { return true; }
  }

  function refresh() {
    const rows = /** @type {HTMLElement[]} */ (Array.from(document.querySelectorAll('.setting-item[data-sub-of]')));
    const states = decide(rows.map((row) => {
      const parent = document.getElementById(row.dataset.subOf || '');
      return {
        id: row.id,
        subOf: row.dataset.subOf || '',
        parentShown: !!parent && shown(parent),
        needsMet: !row.dataset.needs || matches(row.dataset.needs),
      };
    }));
    rows.forEach((row, i) => {
      const { nested, depth, off } = states[i];
      if (row.classList.contains('setting-sub') !== nested) row.classList.toggle('setting-sub', nested);
      if (row.dataset.subDepth !== String(depth)) row.dataset.subDepth = String(depth);
      if (row.classList.contains('is-disabled') !== off) row.classList.toggle('is-disabled', off);
      // greyed-out rows can't be reached with Tab or a screen reader either
      if (row.inert !== off) row.inert = off;
    });
  }

  let queued = false;
  function queue() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; refresh(); });
  }

  function start() {
    const view = document.getElementById('view-settings') || document.body;
    // the page itself being shown, hidden or faded out (its own class and style) changes no row: reacting to it
    // measured every row in the frames right after a page switch
    new MutationObserver((records) => { if (records.some((r) => r.target !== view)) queue(); })
      .observe(view, { subtree: true, attributes: true, attributeFilter: ['class', 'disabled', 'hidden', 'style'] });
    refresh();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
