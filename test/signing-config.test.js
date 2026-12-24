// Code signing for the desktop builds switches on only once its secrets exist (tools/signing-config.mjs), so the
// workflows can carry it before there are certificates, and a half-done setup stops the build instead of shipping
// an unsigned one by mistake.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = () => import('../tools/signing-config.mjs');
const build = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).build;
const env = (names, extra = {}) => Object.fromEntries([...names.map((n) => [n, `value of ${n}`]), ...Object.entries(extra)]);

test('with no secrets every platform builds exactly as before: unsigned, nothing notarized', async () => {
  const { signingConfig } = await load();
  const before = build();
  for (const platform of ['mac', 'win', 'linux']) {
    const r = signingConfig(before, platform, { CSC_LINK: '', AZURE_CLIENT_ID: '' });
    assert.equal(r.sign, false, platform);
    assert.equal(r.notarize, false, platform);
  }
  const mac = signingConfig(before, 'mac', {}).config.mac;
  assert.equal(mac.identity, null);
  assert.equal(mac.notarize, false);
  assert.equal(mac.hardenedRuntime, before.mac.hardenedRuntime);
  const win = signingConfig(before, 'win', {}).config.win;
  assert.deepEqual(win, before.win);
  // the rest of the config (targets, files, publishing) is untouched
  assert.deepEqual(signingConfig(before, 'linux', {}).config, before);
  assert.deepEqual(before, build(), 'package.json\'s config is not changed in place');
});

test('a Mac certificate turns on signing with the hardened runtime and entitlements; the API key adds notarization', async () => {
  const { signingConfig, MAC_SIGN, MAC_NOTARIZE, ENTITLEMENTS } = await load();
  const signed = signingConfig(build(), 'mac', env(MAC_SIGN));
  assert.equal(signed.sign, true);
  assert.equal(signed.notarize, false);
  assert.equal('identity' in signed.config.mac, false, 'electron-builder takes the certificate from CSC_LINK');
  assert.equal(signed.config.mac.hardenedRuntime, true);
  assert.equal(signed.config.mac.entitlements, ENTITLEMENTS);
  assert.ok(signed.notes.some((n) => /NOT notarized/.test(n)));
  assert.ok(fs.existsSync(path.join(__dirname, '..', ENTITLEMENTS)));

  const notarized = signingConfig(build(), 'mac', env([...MAC_SIGN, ...MAC_NOTARIZE]));
  assert.equal(notarized.sign, true);
  assert.equal(notarized.notarize, true);
  assert.equal(notarized.config.mac.notarize, true);
});

test('Azure Artifact Signing settings turn on Windows signing with the publisher name from the setup', async () => {
  const { signingConfig, WIN_SIGN } = await load();
  const r = signingConfig(build(), 'win', env(WIN_SIGN, { AZURE_SIGNING_PUBLISHER: ' Majd Example ', AZURE_SIGNING_ENDPOINT: 'https://eus.codesigning.azure.net/' }));
  assert.equal(r.sign, true);
  assert.deepEqual(r.config.win.azureSignOptions, {
    publisherName: 'Majd Example',
    endpoint: 'https://eus.codesigning.azure.net/',
    codeSigningAccountName: 'value of AZURE_SIGNING_ACCOUNT',
    certificateProfileName: 'value of AZURE_SIGNING_PROFILE',
  });
  assert.equal(JSON.stringify(r.config).includes('AZURE_CLIENT_SECRET'), false, 'the secret is never written into the config');
});

test('a half-done setup stops the build and names what is missing', async () => {
  const { signingConfig, WIN_SIGN, MAC_SIGN, MAC_NOTARIZE } = await load();
  assert.throws(() => signingConfig(build(), 'win', env(WIN_SIGN.slice(0, 3))), /AZURE_SIGNING_ENDPOINT/);
  assert.throws(() => signingConfig(build(), 'mac', env(['CSC_LINK'])), /CSC_KEY_PASSWORD/);
  assert.throws(() => signingConfig(build(), 'mac', env([...MAC_SIGN, 'APPLE_API_KEY_ID'])), /APPLE_API_ISSUER/);
  assert.throws(() => signingConfig(build(), 'mac', env(MAC_NOTARIZE)), /only notarizes signed apps/);
  assert.throws(() => signingConfig(build(), 'beos', {}), /Unknown platform/);
});

test('the release and Windows builds use the signing config, and each job only gets its own platform\'s secrets', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const release = read('.github/workflows/release.yml');
  assert.match(release, /source \.github\/signing-env\.sh \$\{\{ matrix\.signing \}\}/);
  assert.match(release, /electron-builder --config "\$RUNNER_TEMP\/electron-builder\.json"/);
  for (const line of release.split('\n').filter((l) => /secrets\.(MAC|APPLE)_/.test(l))) assert.match(line, /matrix\.signing == 'mac'/);
  for (const line of release.split('\n').filter((l) => /(secrets|vars)\.AZURE_/.test(l))) assert.match(line, /matrix\.signing == 'win'/);
  const windows = read('.github/workflows/windows.yml');
  assert.match(windows, /source \.github\/signing-env\.sh win/);
  assert.match(windows, /electron-builder --config "\$RUNNER_TEMP\/electron-builder\.json" --win portable/);
});
