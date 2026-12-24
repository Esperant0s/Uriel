// Code signing for the desktop builds, switched on only when its secrets are there.
//
// Unsigned builds make Windows SmartScreen and macOS Gatekeeper warn on every install. Signing needs paid
// accounts (Apple Developer Program for macOS, Azure Artifact Signing for Windows); until they exist the
// workflows leave the secrets empty and this keeps building exactly what it builds today. Setting only some
// of one platform's secrets is a mistake, so that stops the build instead of quietly shipping it unsigned.
//
//   node tools/signing-config.mjs <mac|win|linux> <out.json>
//
// writes package.json's "build" with signing on or off for that platform (electron-builder --config out.json),
// prints what it did, and when GITHUB_OUTPUT is set adds sign=on|off and notarize=on|off to it.
// Write out.json outside the project folder: electron-builder packs every file it finds there.
// See docs/code-signing.md for the accounts and the secrets.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// macOS: the Developer ID Application certificate as a base64 .p12 and its password (electron-builder's names)
export const MAC_SIGN = ['CSC_LINK', 'CSC_KEY_PASSWORD'];
// macOS notarization with an App Store Connect API key: APPLE_API_KEY is the path to the .p8 file
export const MAC_NOTARIZE = ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'];
// Windows: an Entra app allowed to sign ("Artifact Signing Certificate Profile Signer"), and where to sign
export const WIN_SIGN = ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET',
  'AZURE_SIGNING_ENDPOINT', 'AZURE_SIGNING_ACCOUNT', 'AZURE_SIGNING_PROFILE', 'AZURE_SIGNING_PUBLISHER'];
export const ENTITLEMENTS = 'tools/entitlements.mac.plist';

/**
 * Which of names are set. A secret that doesn't exist reaches the job as an empty string.
 * @param {string[]} names @param {Record<string, string | undefined>} env
 * @returns {'all' | 'none'} or throws when only some are set
 */
function group(names, env, what) {
  const set = names.filter((n) => String(env[n] || '').trim() !== '');
  if (set.length === names.length) return 'all';
  if (!set.length) return 'none';
  const missing = names.filter((n) => !set.includes(n));
  throw new Error(`${what}: ${set.join(', ')} ${set.length === 1 ? 'is' : 'are'} set but ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not. Set all of them, or none to build unsigned.`);
}

/**
 * package.json's build config with signing switched on or off for one platform.
 * @param {any} build @param {string} platform mac, win or linux @param {Record<string, string | undefined>} env
 * @returns {{ config: any, sign: boolean, notarize: boolean, notes: string[] }}
 */
export function signingConfig(build, platform, env = process.env) {
  const config = structuredClone(build || {});
  const notes = [];
  if (platform === 'mac') {
    const sign = group(MAC_SIGN, env, 'macOS signing') === 'all';
    const notarize = group(MAC_NOTARIZE, env, 'macOS notarization') === 'all';
    if (notarize && !sign) throw new Error('macOS notarization is set up but signing is not: Apple only notarizes signed apps. Add CSC_LINK and CSC_KEY_PASSWORD, or remove the notarization secrets.');
    const mac = { ...(config.mac || {}) };
    if (sign) {
      // no identity: electron-builder takes the one certificate in CSC_LINK. Notarization needs the hardened runtime,
      // and Electron's JIT needs the entitlements in ENTITLEMENTS to run under it.
      delete mac.identity;
      mac.hardenedRuntime = true;
      mac.entitlements = ENTITLEMENTS;
      mac.entitlementsInherit = ENTITLEMENTS;
      notes.push('macOS: signing with the Developer ID certificate');
      if (!notarize) notes.push('macOS: NOT notarized (no App Store Connect key): Gatekeeper will still stop the downloaded app');
    } else {
      mac.identity = null;
      notes.push('macOS: unsigned (no certificate set up)');
    }
    // electron-builder notarizes whenever the APPLE_* variables are there; say it outright either way
    mac.notarize = notarize;
    if (notarize) notes.push('macOS: notarizing with Apple');
    config.mac = mac;
    return { config, sign, notarize, notes };
  }
  if (platform === 'win') {
    const sign = group(WIN_SIGN, env, 'Windows signing') === 'all';
    const win = { ...(config.win || {}) };
    delete win.azureSignOptions;
    if (sign) {
      // the AZURE_TENANT_ID, AZURE_CLIENT_ID and AZURE_CLIENT_SECRET variables are read by the signing module itself
      win.azureSignOptions = {
        publisherName: String(env.AZURE_SIGNING_PUBLISHER).trim(),
        endpoint: String(env.AZURE_SIGNING_ENDPOINT).trim(),
        codeSigningAccountName: String(env.AZURE_SIGNING_ACCOUNT).trim(),
        certificateProfileName: String(env.AZURE_SIGNING_PROFILE).trim(),
      };
      notes.push(`Windows: signing with Azure Artifact Signing as "${win.azureSignOptions.publisherName}"`);
    } else {
      notes.push('Windows: unsigned (no Azure Artifact Signing set up)');
    }
    config.win = win;
    return { config, sign, notarize: false, notes };
  }
  if (platform === 'linux') return { config, sign: false, notarize: false, notes: ['Linux: AppImages are not code signed'] };
  throw new Error(`Unknown platform "${platform}": use mac, win or linux`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [platform, out] = process.argv.slice(2);
  if (!platform || !out) { console.error('Usage: node tools/signing-config.mjs <mac|win|linux> <out.json>'); process.exit(1); }
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  let result;
  try { result = signingConfig(pkg.build, platform, process.env); } catch (e) { console.error(String(e instanceof Error ? e.message : e)); process.exit(1); }
  writeFileSync(out, JSON.stringify(result.config, null, 2));
  for (const n of result.notes) console.log(n);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `sign=${result.sign ? 'on' : 'off'}\nnotarize=${result.notarize ? 'on' : 'off'}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, result.notes.map((n) => `- ${n}`).join('\n') + '\n');
}
