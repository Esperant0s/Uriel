// The maintainer's signature on in-app updates: update-core.js checks it, desktop-updater.js and the phone app call
// it before downloading, and tools/update-signing.mjs makes it. The tool is run for real against a stand-in `gh`.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const core = require('../shared/update-core');
const { verifyEd25519 } = require('../desktop/desktop-updater');

const root = path.join(__dirname, '..');
const SHA = 'c'.repeat(64);
const { privateKey } = crypto.generateKeyPairSync('ed25519');
const KEY = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64');
const signFor = (/** @type {string} */ tag, /** @type {string} */ name, sha = SHA, key = privateKey) => crypto.sign(null, Buffer.from(core.signedText(tag, name, sha)), key).toString('base64');
const release = (/** @type {string} */ body) => ({ tag_name: 'v1.8.0', body, assets: [{ name: 'uriel-1.8.0-linux-x86_64.AppImage', size: 5, digest: `sha256:${SHA}`, browser_download_url: 'https://github.com/Esperant0s/Uriel/releases/download/v1.8.0/uriel-1.8.0-linux-x86_64.AppImage' }] });

test('without a key, updates need only the checksum', async () => {
  const asset = core.installAsset(release(''), 'appimage');
  assert.ok(asset);
  assert.equal(await core.checkSignature(asset, verifyEd25519, ''), null);
});

test('the key in update-core.js, when set, is an Ed25519 public key', () => {
  if (!core.SIGNING_KEY) return;
  const key = crypto.createPublicKey({ key: Buffer.from(core.SIGNING_KEY, 'base64'), format: 'der', type: 'spki' });
  assert.equal(key.asymmetricKeyType, 'ed25519');
});

test('with a key, a signed build goes ahead', async () => {
  const asset = core.installAsset(release(`notes\n<!-- uriel-signature uriel-1.8.0-linux-x86_64.AppImage ${signFor('v1.8.0', 'uriel-1.8.0-linux-x86_64.AppImage')} -->`), 'appimage');
  assert.equal(asset && asset.tag, 'v1.8.0');
  assert.equal(await core.checkSignature(/** @type {any} */ (asset), verifyEd25519, KEY), null);
});

test('with a key, unsigned or wrongly signed builds are refused', async () => {
  const name = 'uriel-1.8.0-linux-x86_64.AppImage';
  const check = (/** @type {string} */ body) => core.checkSignature(/** @type {any} */ (core.installAsset(release(body), 'appimage')), verifyEd25519, KEY);
  assert.equal(await check('no signature here'), 'this build is not signed yet');
  // another file's signature, another release's, another checksum, another key
  assert.match(String(await check(`<!-- uriel-signature other.exe ${signFor('v1.8.0', 'other.exe')} -->`)), /not signed/);
  assert.match(String(await check(`<!-- uriel-signature ${name} ${signFor('v1.7.0', name)} -->`)), /doesn't match/);
  assert.match(String(await check(`<!-- uriel-signature ${name} ${signFor('v1.8.0', name, 'd'.repeat(64))} -->`)), /doesn't match/);
  const other = crypto.generateKeyPairSync('ed25519').privateKey;
  assert.match(String(await check(`<!-- uriel-signature ${name} ${signFor('v1.8.0', name, SHA, other)} -->`)), /doesn't match/);
  assert.match(String(await check(`<!-- uriel-signature ${name} ${'A'.repeat(88)} -->`)), /doesn't match/);
});

test('tools/update-signing.mjs: init puts the public key in, sign writes signatures the app accepts', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uriel-signing-'));
  try {
    for (const f of ['package.json', 'shared/update-core.js', 'tools/update-signing.mjs']) {
      fs.mkdirSync(path.join(tmp, path.dirname(f)), { recursive: true });
      fs.copyFileSync(path.join(root, f), path.join(tmp, f));
    }
    // a stand-in for the GitHub CLI: answers the release, keeps what the tool sends back
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    const rel = { id: 7, tag_name: 'windows-latest', target_commitish: 'abc1234', body: 'Uriel 1.8.0.<!-- uriel-version: 1.8.0 -->\n<!-- uriel-signature Uriel.exe old -->',
      assets: [{ name: 'Uriel.exe', digest: `sha256:${SHA}` }, { name: 'notes.txt' }] };
    fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node\nconst a = process.argv.slice(2);\nif (a.includes('PATCH')) require('fs').writeFileSync(${JSON.stringify(path.join(tmp, 'patched'))}, a[a.length - 1]);\nelse process.stdout.write(${JSON.stringify(JSON.stringify(rel))});\n`, { mode: 0o755 });
    const env = { ...process.env, URIEL_SIGNING_KEY: path.join(tmp, 'key', 'k.pem'), PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    const run = (/** @type {string[]} */ a) => execFileSync(process.execPath, [path.join(tmp, 'tools', 'update-signing.mjs'), ...a], { env, encoding: 'utf8' });

    run(['init']);
    assert.equal((fs.statSync(env.URIEL_SIGNING_KEY).mode & 0o777).toString(8), '600');
    const key = (fs.readFileSync(path.join(tmp, 'shared', 'update-core.js'), 'utf8').match(/const SIGNING_KEY = '([^']+)';/) || [])[1];
    assert.ok(key, 'the public key is written in');
    assert.throws(() => run(['init']), 'a second init would make a new key and strand the apps that have the old one');

    assert.match(run(['sign', 'windows-latest']), /signed 1 file/);
    const body = fs.readFileSync(path.join(tmp, 'patched'), 'utf8').replace(/^body=/, '');
    assert.match(body, /<!-- uriel-version: 1\.8\.0 -->/, 'the rest of the notes stay');
    assert.equal((body.match(/uriel-signature/g) || []).length, 1, 'the old signature is replaced, not added to');
    const asset = { name: 'Uriel.exe', sha256: SHA, tag: 'windows-latest', signature: core.signatureOf({ body }, 'Uriel.exe') };
    assert.equal(verifyEd25519(core.signedText(asset.tag, asset.name, asset.sha256), asset.signature, key), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
