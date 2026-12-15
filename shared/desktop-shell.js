// @ts-check
// Small pieces of the computer window's "D1 · Sidebar" look (desktop.css) that need markup: the search source as a
// chip inside the search bar, a heart beside the song in Now playing, and Settings as a round button at the foot of
// the sidebar. Each one only forwards to the control the app already has, so there is one source of truth: the
// YouTube / YouTube Music / SoundCloud switch, the player bar's heart, and the Settings nav item. desktop.css shows
// them in wide computer windows only; phones never do.
(function () {
  if (typeof document === 'undefined') return;
  const T = (/** @type {string} */ s) => (window.UrielI18n && window.UrielI18n.T ? window.UrielI18n.T(s) : s);

  function sourceChip() {
    const box = document.querySelector('.search-box');
    const sw = document.querySelector('.platform-pill-switch');
    if (!box || !sw || document.getElementById('search-source-chip')) return;
    const btns = /** @type {HTMLElement[]} */ (Array.from(sw.querySelectorAll('.platform-btn')));
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.id = 'search-source-chip';
    chip.className = 'search-source-chip';
    chip.setAttribute('aria-haspopup', 'menu');
    const label = () => {
      const on = btns.find((b) => b.classList.contains('active')) || btns[0];
      const name = on ? (on.textContent || '').trim() : 'YouTube';
      chip.innerHTML = `<span>${name}</span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>`;
      chip.title = T('Search on');
      chip.setAttribute('aria-label', `${T('Search on')}: ${name}`);
    };
    label();
    new MutationObserver(label).observe(sw, { subtree: true, attributes: true, attributeFilter: ['class'] });
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      const menus = window.UrielPopupMenu;
      if (!menus) return;
      if (menus.isOpen() && menus.current() && /** @type {HTMLElement} */ (menus.current()).id === 'search-source-menu') { menus.close(); return; }
      const menu = document.createElement('div');
      menu.id = 'search-source-menu';
      menu.className = 'profile-menu search-source-menu';
      menu.setAttribute('role', 'menu');
      btns.forEach((b) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'profile-menu-item' + (b.classList.contains('active') ? ' current' : '');
        item.setAttribute('role', 'menuitemradio');
        item.setAttribute('aria-checked', String(b.classList.contains('active')));
        item.innerHTML = `<span class="profile-menu-name">${(b.textContent || '').trim()}</span>`;
        item.addEventListener('click', () => { menus.close(); b.click(); });
        menu.appendChild(item);
      });
      const r = chip.getBoundingClientRect();
      menus.show(menu, { sheet: false, scrollAway: false, onClose: () => chip.setAttribute('aria-expanded', 'false') });
      menu.style.top = `${Math.round(r.bottom + 6)}px`;
      menu.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
      chip.setAttribute('aria-expanded', 'true');
    });
    const clear = box.querySelector('.search-clear-btn');
    box.insertBefore(chip, clear ? clear.nextSibling : null);
  }

  function panelHeart() {
    const row = document.querySelector('.right-panel-title-row');
    const fav = document.getElementById('btn-toggle-fav');
    const icon = document.getElementById('fav-icon');
    if (!row || !fav || !icon || document.getElementById('btn-panel-fav')) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.id = 'btn-panel-fav';
    b.className = 'panel-fav-btn';
    b.title = T('Favorite');
    b.setAttribute('aria-label', T('Favorite'));
    b.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>';
    const svg = /** @type {SVGElement} */ (b.querySelector('svg'));
    const sync = () => {
      const on = icon.getAttribute('fill') === 'currentColor';
      svg.setAttribute('fill', on ? 'currentColor' : 'none');
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    };
    sync();
    new MutationObserver(sync).observe(icon, { attributes: true, attributeFilter: ['fill'] });
    b.addEventListener('click', () => fav.click());
    row.appendChild(b);
  }

  function settingsButton() {
    const group = document.querySelector('.rail-action-group');
    const nav = document.getElementById('nav-settings');
    if (!group || !nav || document.getElementById('btn-rail-settings')) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.id = 'btn-rail-settings';
    b.className = 'rail-icon-btn rail-settings-btn';
    b.title = T('Settings');
    b.setAttribute('aria-label', T('Settings'));
    const icon = nav.querySelector('svg');
    b.innerHTML = icon ? icon.outerHTML : '';
    b.addEventListener('click', () => nav.click());
    // follows the nav item: highlighted while Settings is open
    new MutationObserver(() => b.classList.toggle('active', nav.classList.contains('active'))).observe(nav, { attributes: true, attributeFilter: ['class'] });
    group.insertBefore(b, group.firstChild);
  }

  // Home starts with a greeting for the time of day, over the quick tiles
  function greeting() {
    const quick = document.getElementById('sp-quick-sec');
    if (!quick || !quick.parentElement || document.getElementById('sp-greeting')) return;
    const h = document.createElement('h1');
    h.id = 'sp-greeting';
    h.className = 'sp-greeting';
    const set = () => {
      const hour = new Date().getHours();
      h.textContent = T(hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening');
    };
    set();
    setInterval(set, 10 * 60 * 1000);
    quick.parentElement.insertBefore(h, quick);
  }

  function start() { sourceChip(); panelHeart(); settingsButton(); greeting(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
