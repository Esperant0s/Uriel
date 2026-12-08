// @ts-check
// Every popup menu in the app goes through here: the song menu, a playlist's More menu, the top-moment menu
// (app/trackRows.js showActionMenu) and the profile switcher (profiles.js). One menu is open at a time, and they
// all close the same way.
//
// Why it exists: the song menu closed itself when you scrolled it. Its closing rule was "any scroll anywhere"
// (a capturing 'scroll' listener on document), and on phones the menu is a sheet that scrolls once it's taller
// than 75% of the screen, which the song menu is. So swiping up to reach its lower items scrolled the sheet, and
// that scroll closed it. Swiping on the dimmed part around the sheet scrolled the list behind it (the dimming was
// a box-shadow, which doesn't catch touches), and that closed it too. The rules now live in closesOn() below,
// which test/popup-menu.test.js checks, and tools/smoke.mjs scrolls a real menu in the desktop app.
//
// The rules:
//  - Nothing that happens inside the menu closes it: scrolling it, a click between its items.
//  - Phones: the menu is a sheet over a scrim (a real element), so a tap outside closes it and a swipe outside
//    moves nothing. The page behind can't scroll, so no scroll closes it.
//  - Computers: the menu sits where it was opened, so the page scrolling under it closes it, the way a system
//    menu does (a menu that stays put on the screen, like the profile switcher, passes scrollAway: false).
//  - A click outside, Escape, the window losing focus, and a resize that changes the width (turning a phone, a
//    computer window made narrower) close it. One that only changes the height doesn't: that's a phone's
//    keyboard going away (tapping a song's ⋯ while the search box has focus) or its bars showing.
(function (/** @type {any} */ root) {
  /**
   * Whether `kind` closes the open menu.
   * @param {'scroll' | 'click' | 'escape' | 'blur' | 'resize'} kind
   * @param {{ inMenu?: boolean, phone?: boolean, scrollAway?: boolean, widthChanged?: boolean }} o
   *   inMenu: the event happened inside the menu; phone: the menu is a sheet; scrollAway: the menu belongs to a
   *   spot on the page (false for one fixed to the window); widthChanged: for 'resize'
   */
  function closesOn(kind, { inMenu = false, phone = false, scrollAway = true, widthChanged = true } = {}) {
    if (inMenu && (kind === 'scroll' || kind === 'click')) return false;
    if (kind === 'scroll') return !phone && scrollAway;
    if (kind === 'resize') return widthChanged;
    return true;
  }

  /**
   * @param {{ doc: Document, win: Window & typeof globalThis, isPhone: () => boolean }} env
   */
  function createPopupMenus({ doc, win, isPhone }) {
    /** @type {{ menu: HTMLElement, scrim: HTMLElement | null, phone: boolean, scrollAway: boolean, width: number, onClose?: () => void } | null} */
    let open = null;

    function close() {
      const o = open;
      if (!o) return;
      open = null;
      o.menu.remove();
      if (o.scrim) o.scrim.remove();
      if (o.onClose) o.onClose();
    }

    const inMenu = (/** @type {EventTarget | null} */ t) => !!(open && t instanceof win.Node && open.menu.contains(t));
    const closeIf = (/** @type {Parameters<typeof closesOn>[0]} */ kind, /** @type {Parameters<typeof closesOn>[1]} */ o) => {
      if (open && closesOn(kind, { phone: open.phone, scrollAway: open.scrollAway, ...o })) close();
    };

    doc.addEventListener('click', (e) => closeIf('click', { inMenu: inMenu(e.target) }));
    doc.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeIf('escape', {}); });
    win.addEventListener('blur', () => closeIf('blur', {}));
    win.addEventListener('resize', () => closeIf('resize', { widthChanged: !!open && Math.abs(win.innerWidth - open.width) > 1 }));
    // capturing: 'scroll' doesn't bubble, and this hears every scroller in the page
    doc.addEventListener('scroll', (e) => closeIf('scroll', { inMenu: inMenu(e.target) }), true);

    // Below the point when it fits, above it (aboveY) when not, and scrolling inside when neither. Kept clear of
    // the player bar.
    function place(/** @type {HTMLElement} */ menu, /** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ aboveY) {
      const bar = /** @type {HTMLElement | null} */ (doc.querySelector('.playbar'));
      const barTop = bar && bar.offsetParent ? bar.getBoundingClientRect().top : win.innerHeight;
      const bottom = Math.min(win.innerHeight, barTop) - 8;
      if (menu.getBoundingClientRect().height > bottom - 8) {
        menu.style.maxHeight = `${Math.max(160, bottom - 8)}px`;
        menu.style.overflowY = 'auto';
      }
      const rect = menu.getBoundingClientRect();
      let top = y;
      if (top + rect.height > bottom) top = aboveY - rect.height >= 8 ? aboveY - rect.height : bottom - rect.height;
      menu.style.left = `${Math.max(8, Math.min(x, win.innerWidth - rect.width - 8))}px`;
      menu.style.top = `${Math.max(8, top)}px`;
    }

    /**
     * Shows `menu` (closing any other). With x and y it's put at that point (above aboveY when it doesn't fit
     * below); without, the caller has placed it. Phones show it as a sheet along the bottom unless sheet: false.
     * @param {HTMLElement} menu
     * @param {{ x?: number, y?: number, aboveY?: number, sheet?: boolean, scrollAway?: boolean, onClose?: () => void }} [o]
     */
    function show(menu, { x, y, aboveY, sheet = true, scrollAway = true, onClose } = {}) {
      close();
      const phone = isPhone() && sheet;
      /** @type {HTMLElement | null} */
      let scrim = null;
      if (phone) {
        scrim = doc.createElement('div');
        scrim.className = 'popup-scrim';
        // the tap that ends on the scrim closes the menu (the document's click rule), and goes nowhere else
        scrim.addEventListener('click', (e) => { e.stopPropagation(); close(); });
        doc.body.appendChild(scrim);
        menu.classList.add('as-sheet');
      }
      menu.classList.add('popup-menu');
      doc.body.appendChild(menu);
      open = { menu, scrim, phone, scrollAway, width: win.innerWidth, onClose };
      if (!phone && typeof x === 'number' && typeof y === 'number') place(menu, x, y, aboveY == null ? y : aboveY);
      return menu;
    }

    return { show, close, isOpen: () => !!open, current: () => (open ? open.menu : null) };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { closesOn, createPopupMenus };
  if (root && root.document) {
    root.UrielPopupMenu = createPopupMenus({
      doc: root.document,
      win: root,
      isPhone: () => root.document.documentElement.classList.contains('is-mobile'),
    });
  }
})(typeof window !== 'undefined' ? window : null);
