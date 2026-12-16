// Builds the phone web bundle into mobile/www/: Uriel's shared frontend + server.js running in-app.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildInfoScript } from '../tools/build-info.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'mobile', 'www');
const shared = join(root, 'shared');
const shim = (n) => join(root, 'mobile', 'shims', `${n}.ts`);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// server.js requires the PC's platform, tools, logger and audio-output from desktop/; on phones those resolve to the shims.
const swapLocal = {
  name: 'uriel-ios-swaps',
  setup(b) {
    b.onResolve({ filter: /^\.\.\/desktop\/(platform|tools|logger|audio-output)$/ }, (a) => (a.importer.endsWith('server.js') ? { path: shim(a.path.slice('../desktop/'.length)) } : undefined));
  },
};

await build({
  entryPoints: [join(root, 'mobile', 'bridge.ts')],
  outfile: join(out, 'mobile-bridge.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['safari16'],
  minify: true,
  sourcemap: 'linked',
  legalComments: 'none',
  alias: {
    fs: shim('fs'), http: shim('http'), https: shim('https'), child_process: shim('child_process'),
    os: shim('os'), url: shim('url'), string_decoder: shim('string_decoder'), crypto: shim('crypto'),
    electron: shim('electron'), dns: shim('dns'), net: shim('net'), path: 'path-browserify', events: 'events', buffer: 'buffer',
  },
  inject: [join(root, 'mobile', 'globals.ts')],
  define: { 'process.env.NODE_ENV': '"production"', 'require.main': 'undefined' },
  plugins: [swapLocal],
  logLevel: 'warning',
});

// MP3 and FLAC encoding runs in a worker of its own (mobile/save-download.ts starts it)
await build({
  entryPoints: [join(root, 'mobile', 'encode-worker.ts')],
  outfile: join(out, 'encode-worker.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['safari16'],
  minify: true,
  legalComments: 'none',
  alias: { buffer: 'buffer' },
  logLevel: 'warning',
});

for (const f of ['img-fallback.js', 'a11y-labels.js', 'setting-nesting.js', 'theme-core.js', 'storage-migrate.js', 'app.js', 'tonal.css', 'desktop.css', 'desktop-shell.js', 'audio-engine.js', 'm3shapes.js', 'lyrics-rtl.js', 'playback-recovery.js', 'track-sort.js', 'search-text.js', 'track-match.js', 'library-tools.js', 'library-pages.js', 'update-core.js', 'update-notifier.js', 'lyrics-match.js', 'encore.js', 'sync-core.js', 'sync.js', 'share-link.js', 'library-store.js', 'profiles-core.js', 'theme-boot.js', 'popup-menu.js', 'profiles.js', 'lastfm-core.js', 'lastfm.js', 'backup-core.js', 'backup.js', 'i18n.js', 'lyrics-sources.js', 'track-trim.js', 'download-batch.js', 'track-audio.js', 'now-playing.js', 'import-core.js', 'smart-shuffle-core.js', 'skipped-songs-core.js']) cpSync(join(shared, f), join(out, f));
// iOS or Android is read at runtime; CI fills in the commit and run number
writeFileSync(join(out, 'build-info.js'), buildInfoScript(''));
cpSync(join(shared, 'assets'), join(out, 'assets'), { recursive: true });
// the parts app.js is split into (shared/app/)
cpSync(join(shared, 'app'), join(out, 'app'), { recursive: true });
// the app's styles, in folders by area (shared/styles/)
cpSync(join(shared, 'styles'), join(out, 'styles'), { recursive: true });
cpSync(join(root, 'mobile', 'mobile.css'), join(out, 'mobile.css'));
// mobile-ui.ts is a plain script beside app.js, not part of the bundle: its types are taken off, and it is wrapped
// so its own helpers stay out of the page's globals
await build({ entryPoints: [join(root, 'mobile', 'mobile-ui.ts')], outfile: join(out, 'mobile-ui.js'), bundle: false, format: 'iife', target: ['safari16'], legalComments: 'none', logLevel: 'warning' });

// profiles-core.js stays the first script: everything after it (mobile-bridge.js too) sees the open profile's storage
let html = readFileSync(join(shared, 'index.html'), 'utf8');
html = html
  // the desktop page's Content-Security-Policy is not tried on phones yet: their WebViews load from their own
  // origins and native bridges, which need checking on a device first
  .replace(/  <!-- Only Uriel's own script files run[\s\S]*?<meta http-equiv="Content-Security-Policy"[^>]*>\n/, '')
  .replace('<meta name="viewport"', '<meta name="viewport-desktop"')
  .replace('<head>', '<head>\n  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">')
  // mobile.css goes right after the last of the app's styles (shared/styles/), before tonal.css
  .replace(/(<link rel="stylesheet" href="styles\/[^"]+">\n)(?!\s*<link rel="stylesheet" href="styles\/)/, '$1  <link rel="stylesheet" href="mobile.css">\n')
  .replace('<script src="audio-engine.js"></script>', '<script src="mobile-bridge.js"></script>\n  <script src="audio-engine.js"></script>')
  .replace('<script src="app.js"></script>', '<script src="app.js"></script>\n  <script src="mobile-ui.js"></script>');
writeFileSync(join(out, 'index.html'), html);
console.log('mobile/www/ ready');
