// @ts-check
// What a picture does when it fails to load, named by its data-fallback attribute. These used to be inline
// onerror="..." handlers, which the page's Content-Security-Policy (index.html) no longer runs: an inline handler
// is also what an injected <img onerror> would use. Load errors don't bubble, so one listener catches them all on
// the way down. Loaded first, so pictures in the page's own HTML are covered too.
(function () {
  const GREY = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='280' height='280' fill='%23555'><rect width='100%' height='100%'/></svg>";
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    const kind = img.dataset.fallback;
    if (!kind) return;
    if (kind === 'art') {
      // the next cover this song has (covers.js), else the full-size one, else nothing
      if (window.urielArtNext) window.urielArtNext(img);
      else if (img.dataset.full && img.src !== img.dataset.full) img.src = img.dataset.full;
      else img.style.visibility = 'hidden';
    } else if (kind === 'hide') {
      img.style.visibility = 'hidden';
    } else if (kind === 'none') {
      img.style.display = 'none';
    } else if (kind === 'grey') {
      // once only: if the grey square failed too, stop
      if (img.src !== GREY) img.src = GREY;
    }
  }, true);
})();
