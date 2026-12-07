const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (/** @type {string} */ f) => fs.readFileSync(path.join(root, f), 'utf8');

// The desktop page runs with web security on and a Content-Security-Policy that runs no inline code, so a song
// title or lyric that slipped past escapeHtml can't run anything. These guard the two settings, and that no
// inline handler sneaks back in (the policy would silently stop it from working).

test('the desktop window keeps web security on', () => {
  assert.doesNotMatch(read('desktop/main.js'), /webSecurity:\s*false/);
});

test('index.html has a policy that runs only script files', () => {
  const html = read('shared/index.html');
  const m = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  assert.ok(m, 'the policy is there');
  const scriptSrc = (m[1].split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src')) || '');
  assert.ok(scriptSrc, 'script-src is set');
  assert.doesNotMatch(scriptSrc, /unsafe-inline|\*/);
  assert.doesNotMatch(html, /<script>(?!\s*<\/script>)/, 'no inline <script> blocks');
});

test('no inline on...= handlers in the page or the HTML the app builds', () => {
  const files = ['shared/index.html', 'shared/app.js', ...fs.readdirSync(path.join(root, 'shared', 'app')).map((f) => `shared/app/${f}`)];
  for (const f of files) {
    const hits = read(f).match(/<[a-z][^<>]*\son[a-z]+=["'\\]/gi) || [];
    assert.deepEqual(hits, [], `${f} uses an inline handler: give the element data-fallback (img-fallback.js) or addEventListener`);
  }
});

test('the phone build loads img-fallback.js', () => {
  assert.match(read('mobile/build.mjs'), /'img-fallback\.js'/);
});
