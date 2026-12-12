// Signs Uriel's builds with the maintainer's own key, on their own computer, so an in-app update can't be handed
// out by whoever gets hold of the GitHub account or its Actions: the private key never goes to GitHub.
//
//   node tools/update-signing.mjs init            once: makes the key and puts its public half in shared/update-core.js
//   node tools/update-signing.mjs sign [tag...]   after CI has built: signs the releases' files (default: the three
//                                                 that in-app updates read: latest, windows-latest, android-latest)
//
// The key is kept at ~/.config/uriel/update-signing-key.pem (URIEL_SIGNING_KEY picks another file). Back it up:
// without it no new build can be signed, and the apps that have the public key will only update through the browser.
// `sign` uses the GitHub CLI (gh), signed in to an account that can edit the releases. It writes one line per file
// into the release notes, <!-- uriel-signature <file> <base64> -->, which the apps check (update-core.js).
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const corePath = join(root, 'shared', 'update-core.js');
const keyPath = process.env.URIEL_SIGNING_KEY || join(homedir(), '.config', 'uriel', 'update-signing-key.pem');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const repo = (String(pkg.repository && pkg.repository.url).match(/github\.com\/([^/]+\/[^/.]+)/) || [])[1];
const fail = (/** @type {string} */ message) => { console.error(message); process.exit(1); };
const publicB64 = (/** @type {import('node:crypto').KeyObject} */ key) => createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64');

const [command, ...args] = process.argv.slice(2);

if (command === 'init') {
  if (existsSync(keyPath)) fail(`There is a key at ${keyPath} already. Move it away first if you really want a new one: apps that have the old public key won't accept builds signed with a new one.`);
  const { privateKey } = generateKeyPairSync('ed25519');
  mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
  writeFileSync(keyPath, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const source = readFileSync(corePath, 'utf8');
  const next = source.replace(/const SIGNING_KEY = '[^']*';/, `const SIGNING_KEY = '${publicB64(privateKey)}';`);
  if (next === source) fail(`Couldn't find SIGNING_KEY in ${corePath}`);
  writeFileSync(corePath, next);
  console.log(`Key saved to ${keyPath}. Back that file up somewhere safe (a password manager, a USB stick): it is the only copy.`);
  console.log('The public key is now in shared/update-core.js. Commit it; from the release after that, in-app updates need your signature.');
} else if (command === 'sign') {
  if (!existsSync(keyPath)) fail(`No key at ${keyPath}. Run "node tools/update-signing.mjs init" first, or point URIEL_SIGNING_KEY at it.`);
  if (!repo) fail("Couldn't read the GitHub repository from package.json");
  const privateKey = createPrivateKey(readFileSync(keyPath));
  const core = require(corePath);
  if (core.SIGNING_KEY !== publicB64(privateKey)) fail('This key is not the one in shared/update-core.js: the apps would refuse what it signs.');
  const gh = (/** @type {string[]} */ a) => execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const tags = args.length ? args : ['latest', 'windows-latest', 'android-latest'];
  for (const tag of tags) {
    const rel = JSON.parse(gh(['api', tag === 'latest' ? `repos/${repo}/releases/latest` : `repos/${repo}/releases/tags/${tag}`]));
    const lines = [];
    for (const asset of rel.assets || []) {
      const sha256 = (String(asset.digest || '').match(/^sha256:([0-9a-f]{64})$/) || [])[1];
      if (!sha256) continue;
      const text = core.signedText(rel.tag_name, asset.name, sha256);
      const signature = sign(null, Buffer.from(text), privateKey).toString('base64');
      if (!verify(null, Buffer.from(text), createPublicKey(privateKey), Buffer.from(signature, 'base64'))) fail('A signature failed its own check');
      lines.push(`<!-- uriel-signature ${asset.name} ${signature} -->`);
    }
    if (!lines.length) { console.log(`${rel.tag_name}: no files with a GitHub checksum, nothing signed`); continue; }
    // signatures from an earlier run go, so signing twice gives the same notes
    const body = String(rel.body || '').replace(/\n?<!-- uriel-signature \S+ \S+ -->/g, '').trimEnd();
    gh(['api', '-X', 'PATCH', `repos/${repo}/releases/${rel.id}`, '-f', `body=${body}\n${lines.join('\n')}`]);
    console.log(`${rel.tag_name}: signed ${lines.length} file${lines.length === 1 ? '' : 's'} (${(rel.target_commitish || '').slice(0, 7)})`);
  }
} else {
  fail('Use "node tools/update-signing.mjs init" once, then "node tools/update-signing.mjs sign" after each build.');
}
