// The version a build should carry: the newest release tag (vX.Y.Z) or package.json's version,
// whichever is higher. Releases set the version from the tag inside the release workflow only, so
// package.json on main can lag behind; the phone and Windows builds read this instead.
// Usage (CI): node tools/app-version.mjs   -> prints e.g. 1.7.3
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const parse = (v) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim());
  return m ? m.slice(1, 4).map(Number) : null;
};

/** Negative when a < b, 0 when equal, positive when a > b. Both must parse. */
export function compareVersions(a, b) {
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** Highest of the package version and any release-looking tag names; other tags are ignored. */
export function pickVersion(pkgVersion, tagNames = []) {
  let best = parse(pkgVersion) ? String(pkgVersion).trim() : '';
  for (const name of tagNames) {
    const tag = String(name).replace(/^refs\/tags\//, '').replace(/\^\{\}$/, '');
    if (!parse(tag)) continue;
    const v = tag.replace(/^v/, '');
    if (!best || compareVersions(v, best) > 0) best = v;
  }
  return best;
}

function remoteTags() {
  const repo = process.env.GITHUB_REPOSITORY;
  const remote = repo ? `${process.env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}.git` : 'origin';
  try {
    const out = execFileSync('git', ['ls-remote', '--tags', '--refs', remote, 'v*'], { encoding: 'utf8', timeout: 60000 });
    return out.split('\n').map((line) => line.split('\t')[1]).filter(Boolean);
  } catch (e) {
    console.error(`app-version: couldn't list release tags (${e.message.split('\n')[0]}); using package.json`);
    return [];
  }
}

if (process.argv[1] && process.argv[1].endsWith('app-version.mjs')) {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  process.stdout.write(`${pickVersion(pkg.version, remoteTags())}\n`);
}
