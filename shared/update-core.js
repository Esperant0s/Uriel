// @ts-check
// Which release is an update for this build, and which file of it to download. Shared by the page
// (update-notifier.js) and the computer's main process (desktop-updater.js); test/update-core.test.js runs it in Node.
//
// Channels (tools/build-info.mjs stamps one into each CI build):
//  - windows, android, ios: the rolling "<channel>-latest" release, rebuilt on every push to main
//  - windows-setup, linux, mac: the installer, AppImage and app from the versioned releases (release.yml)
(function (/** @type {Record<string, unknown>} */ root) {
  'use strict';

  // what GitHub's releases api answers, the fields read here
  /** @typedef {{ name?: string, browser_download_url?: string, size?: number, digest?: string }} ReleaseAsset */
  /** @typedef {{ tag_name?: string, body?: string, target_commitish?: string, published_at?: string, created_at?: string, html_url?: string, assets?: ReleaseAsset[] }} Release */
  // this build (build-info.js)
  /** @typedef {{ sha?: string, version?: string, builtAt?: string }} BuildInfo */

  // The public half of the key the maintainer signs builds with, on their own computer (tools/update-signing.mjs).
  // While it is empty, an in-app update only needs GitHub's checksum. Once it is set, a build also needs the
  // maintainer's signature in its release notes, so whoever got hold of the GitHub account or its Actions can't hand
  // out an update: the private key never goes to GitHub. `node tools/update-signing.mjs init` fills this in.
  const SIGNING_KEY = 'MCowBQYDK2VwAyEAsF+Lp3YEd9xG0esS+m09/BWOFyEeYea4BRf89kiVKqc=';

  /** @type {Record<string, string>} */
  const TAGS = { ios: 'ios-latest', android: 'android-latest', windows: 'windows-latest', 'windows-setup': 'latest', linux: 'latest', mac: 'latest' };
  const VERSIONED = new Set(['windows-setup', 'linux', 'mac']);
  // the file the browser fallback opens; iOS (sideloaded) and the Mac go to the release page
  /** @type {Record<string, RegExp>} */
  const BROWSER_ASSET = { android: /^(Uriel|Mural)\.apk$/, windows: /^(Uriel|Mural)\.exe$/, 'windows-setup': /-win-x64\.exe$/, linux: /-linux-x86_64\.AppImage$/ };

  const releaseApi = (/** @type {string} */ repo, /** @type {string} */ channel) => {
    const tag = TAGS[channel];
    if (!tag || !/^[\w.-]+\/[\w.-]+$/.test(String(repo || ''))) return null;
    return `https://api.github.com/repos/${repo}/releases/${tag === 'latest' ? 'latest' : `tags/${tag}`}`;
  };

  // 1.10.0 > 1.9.3; anything after a "-" (1.4.0-beta) is ignored
  /** @param {unknown} a @param {unknown} b */
  function compareVersions(a, b) {
    const parts = (/** @type {unknown} */ v) => String(v || '').replace(/^v/, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
    const x = parts(a);
    const y = parts(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1;
    }
    return 0;
  }

  const releaseVersion = (/** @type {Release} */ rel) => ((rel.body || '').match(/(?:uriel|muriel)-version: ([0-9][\w.-]*)/) || [])[1] || String(rel.tag_name || '').replace(/^v(?=\d)/, '');

  // Versioned channels: a higher version. Rolling ones: built from another commit and published after this
  // build was made (so test builds that are newer than the public release don't get told to "update" to an older one).
  /** @param {Release | null | undefined} rel @param {BuildInfo | null | undefined} build @param {string} channel */
  function isNewer(rel, build, channel) {
    if (!rel || !build || !build.sha || build.sha === 'dev') return false;
    if (VERSIONED.has(channel)) return compareVersions(releaseVersion(rel), build.version) > 0;
    if (!rel.target_commitish || rel.target_commitish === build.sha) return false;
    const published = Date.parse(String(rel.published_at || rel.created_at || 0));
    const built = Date.parse(String(build.builtAt || 0));
    return published > built + 60000;
  }

  // the file an in-app update downloads: kind is desktop-updater.js's (portable, nsis, appimage, mac) or "android"
  /** @type {Record<string, (arch?: string) => RegExp>} */
  const INSTALL_ASSET = {
    portable: () => /^(Uriel|Mural)\.exe$/,
    nsis: () => /-win-x64\.exe$/,
    appimage: () => /-linux-x86_64\.AppImage$/,
    mac: (/** @type {string | undefined} */ arch) => new RegExp(`-mac-${arch === 'arm64' ? 'arm64' : 'x64'}\\.zip$`),
    android: () => /^(Uriel|Mural)\.apk$/,
  };
  /** @param {Release | null | undefined} rel @param {string} kind @param {string} [arch] */
  function installAsset(rel, kind, arch) {
    const pattern = INSTALL_ASSET[kind] && INSTALL_ASSET[kind](arch);
    const asset = pattern && ((rel && rel.assets) || []).find((a) => pattern.test(a.name || ''));
    const sha256 = asset && (String(asset.digest || '').match(/^sha256:([0-9a-f]{64})$/) || [])[1];
    // GitHub's own checksum is what makes the download safe to run: no checksum, no in-app update
    if (!asset || !sha256 || !isGithubUrl(asset.browser_download_url)) return null;
    // the name matched the pattern and the url was checked just above, so both are there
    return { name: String(asset.name), url: String(asset.browser_download_url), size: Number(asset.size) || 0, sha256,
      tag: String((rel && rel.tag_name) || ''), signature: signatureOf(rel, String(asset.name)) };
  }

  // What the maintainer signs for one file of one release: the release, the file's name and GitHub's SHA-256 of it.
  /** @param {string} tag @param {string} name @param {string} sha256 */
  const signedText = (tag, name, sha256) => `uriel-update-v1\n${tag}\n${name}\n${sha256}`;

  // the signature tools/update-signing.mjs put in the release notes for that file:
  // <!-- uriel-signature <file name> <base64> -->
  /** @param {Release | null | undefined} rel @param {string} name */
  function signatureOf(rel, name) {
    for (const m of String((rel && rel.body) || '').matchAll(/<!-- uriel-signature (\S+) ([A-Za-z0-9+/=]{20,200}) -->/g)) {
      if (m[1] === name) return m[2];
    }
    return '';
  }

  // null when the download may go ahead, else why not. verify(text, signature, key) checks an Ed25519 signature
  // (Node's crypto on computers, WebCrypto on phones); both are base64. key is only passed by the tests.
  /** @param {{ name: string, sha256: string, tag?: string, signature?: string }} asset @param {(text: string, signature: string, key: string) => boolean | Promise<boolean>} verify @param {string} [key] */
  async function checkSignature(asset, verify, key = SIGNING_KEY) {
    if (!key) return null;
    if (!asset.signature || !asset.tag) return 'this build is not signed yet';
    let ok = false;
    try { ok = await verify(signedText(asset.tag, asset.name, asset.sha256), asset.signature, key); } catch (e) { ok = false; }
    return ok ? null : "this build's signature doesn't match";
  }

  // downloads only ever come from GitHub (release links redirect to its download servers)
  /** @param {unknown} u */
  function isGithubUrl(u) {
    let url;
    try { url = new URL(String(u)); } catch (e) { return false; }
    return url.protocol === 'https:' && (url.hostname === 'github.com' || url.hostname === 'api.github.com' || /\.githubusercontent\.com$/.test(url.hostname));
  }

  /** @param {Release | null | undefined} rel @param {BuildInfo | null | undefined} build @param {string} channel */
  function describe(rel, build, channel) {
    if (!rel || !isNewer(rel, build, channel)) return null;
    const pattern = BROWSER_ASSET[channel];
    const asset = pattern && (rel.assets || []).find((a) => pattern.test(a.name || ''));
    const run = Number(((rel.body || '').match(/run (\d+)/) || [])[1]) || 0;
    return {
      sha: rel.target_commitish || rel.tag_name, run, version: releaseVersion(rel),
      url: (asset && asset.browser_download_url) || rel.html_url, page: rel.html_url,
      apk: channel === 'android' ? installAsset(rel, 'android') : null,
    };
  }

  const core = { TAGS, VERSIONED, SIGNING_KEY, releaseApi, compareVersions, isNewer, installAsset, isGithubUrl, describe, signedText, signatureOf, checkSignature };
  if (typeof module !== 'undefined' && module.exports) module.exports = core;
  else root.UrielUpdateCore = core;
})(typeof window !== 'undefined' ? window : globalThis);
