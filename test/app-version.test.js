// Phone and Windows builds take their version from the newest release tag, because a release bumps
// package.json only inside release.yml and main keeps the old number (1.7.3 phones showed 1.7.0).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const load = () => import('../tools/app-version.mjs');

test('the newest release tag wins over an older package.json version', async () => {
  const { pickVersion } = await load();
  assert.strictEqual(pickVersion('1.7.0', ['refs/tags/v1.6.1', 'refs/tags/v1.7.3', 'refs/tags/v1.7.10', 'refs/tags/v1.7.2']), '1.7.10');
});

test('package.json wins when it is ahead of every tag, and odd tags are ignored', async () => {
  const { pickVersion } = await load();
  assert.strictEqual(pickVersion('1.8.0', ['refs/tags/v1.7.3', 'refs/tags/windows-latest', 'refs/tags/v2-beta']), '1.8.0');
  assert.strictEqual(pickVersion('1.7.0', []), '1.7.0');
});

test('every rolling build sets its version from the newest release before building', () => {
  for (const wf of ['android', 'ios', 'windows']) {
    const yml = read(`.github/workflows/${wf}.yml`);
    const set = yml.indexOf('npm version "$(node tools/app-version.mjs)"');
    assert.ok(set > 0, `${wf}.yml sets the version`);
    assert.ok(set < yml.indexOf('npm ci'), `${wf}.yml sets it before installing and building`);
  }
});

test('a release rebuilds the rolling phone and Windows builds so they pick up its number', () => {
  const yml = read('.github/workflows/release.yml');
  for (const wf of ['android.yml', 'ios.yml', 'windows.yml']) assert.match(yml, new RegExp(`\\b${wf.replace('.', '\\.')}\\b`));
  assert.match(yml, /gh workflow run "\$wf" --repo "\$GITHUB_REPOSITORY" --ref main/);
  assert.match(yml, /actions: write/);
});
