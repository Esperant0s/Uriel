// Persistent storage behind the fs shim. Virtual paths under /data map to Capacitor Filesystem paths under
// Mural/ (IndexedDB in a browser): in Documents on iOS, visible in the Files app; in the app's private storage
// on Android, except the songs people download, which go to Music/Uriel (see "Android: downloads" below).
import path = require('path');
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Capacitor } from '@capacitor/core';

// where a file really is: a path inside one of Capacitor's folders
interface Loc { path: string; directory: Directory }
// a file or folder as the fs shim lists it (rpath: its real path, for the ones found in the public folder)
interface Entry { vpath: string; rpath?: string; isDir: boolean; size: number; mtimeMs: number }

const ROOT = 'Mural';
const ANDROID = Capacitor.getPlatform() === 'android';
// iOS: Documents (shown in the Files app). Android: app-private storage; public Documents needs permissions.
const DIR = ANDROID ? Directory.Data : Directory.Documents;

const toReal = (vpath: string) => ROOT + vpath.replace(/^\/data/, '');
const toVirtual = (rpath: string) => '/data' + rpath.slice(ROOT.length);
const priv = (vpath: string) => ({ path: toReal(vpath), directory: DIR });

// Makes a folder unless it is there. Asking for one that exists fails, and Capacitor logs every failed call as an
// error: two of them went into the error log people share (bridge.ts) each time the app started.
async function ensureDir(loc: Loc): Promise<boolean> {
  try { return (await Filesystem.stat(loc)).type === 'directory'; } catch (e) {}
  try { await Filesystem.mkdir({ ...loc, recursive: true }); return true; } catch (e) { return false; }
}

// ---- Android: downloads ----
// Songs saved with Download (/data/Downloads) go to Music/Uriel on the phone's shared storage (Documents/Uriel
// if Music can't be used), where file managers and music apps find them. The song cache and the rest stay private.
// Android 11+ lets an app save files there without asking. Android 10 and older need the storage permission
// (AndroidManifest.xml); it's asked for when the first song is saved, and without it downloads stay private.
const DOWNLOADS = '/data/Downloads';
const PUBLIC = Directory.ExternalStorage;
const PUBLIC_ROOTS = ['Music/Uriel', 'Documents/Uriel'];
// where downloads went before the folder was renamed: moved into the one in use at launch
const OLD_ROOTS = ['Music/Mural', 'Documents/Mural'];
let pub: string | null = null; // the public folder in use, e.g. 'Music/Uriel'
let mayAsk = false; // Android 10 and older: storage permission not given, but may be
let asked = false;
// where each download really is: found at launch, or saved this session (a download from before: private)
const placed = new Map<string, Loc>(); // vpath -> { path, directory }
const leftovers: Loc[] = []; // private copies of songs that are in the public folder already
const inUse = new Set<string>(); // downloads whose file URL the app holds (bridge.ts keeps it): those move next launch

const isDownload = (vpath: string) => ANDROID && vpath.startsWith(DOWNLOADS + '/');
// Android files .webm as video, and Music/ only takes audio: a WebM song (Opus) is saved as .mka there, which
// it is too (WebM is a kind of Matroska), so music apps list it. Inside the app it keeps its .webm name.
const pubLoc = (vpath: string) => ({ path: pub + vpath.slice(DOWNLOADS.length).replace(/\.webm$/i, '.mka'), directory: PUBLIC });
const fromPub = (rpath: string) => DOWNLOADS + rpath.slice((pub || '').length).replace(/\.mka$/i, '.webm');

// where a file is (everything outside Downloads: in the app's own storage)
function where(vpath: string) {
  if (!ANDROID) return priv(vpath);
  if (vpath === DOWNLOADS) return pub ? { path: pub, directory: PUBLIC } : priv(vpath);
  if (!isDownload(vpath)) return priv(vpath);
  return placed.get(vpath) || (pub ? pubLoc(vpath) : priv(vpath));
}

// where a file being saved goes. On Android 10 and older the first download asks for the permission, without
// waiting for the answer: with Uriel in the background the question waits for its return, and the music (which
// waits for files to be saved) would too. Songs saved meanwhile stay private and move once it's given.
function saveTo(vpath: string) {
  if (isDownload(vpath) && !pub && mayAsk && !asked) {
    asked = true;
    Filesystem.requestPermissions()
      .then((r) => (r.publicStorage === 'granted' ? openPublic() : null))
      .catch(() => {})
      .then(() => { mayAsk = false; });
  }
  return where(vpath);
}

function saved(vpath: string, loc: Loc) {
  if (!isDownload(vpath)) return;
  placed.set(vpath, loc);
  scan(loc);
}

// Android 10 and older only index new files at their next full scan: tell the media index now, so the song shows
// up in music apps right away (Android 11+ does that by itself; MediaControlsPlugin.java)
function scan(loc: Loc) {
  // registered by media-controls.ts (Capacitor keeps its plugins here, though its types don't say so)
  const plugins = (Capacitor as unknown as { Plugins?: { UrielMedia?: UrielMediaPlugin } }).Plugins;
  const media = plugins && plugins.UrielMedia;
  if (loc.directory !== PUBLIC || !media) return;
  Filesystem.getUri(loc).then(({ uri }) => media.scanFile({ path: uri })).catch(() => {});
}

async function openPublic() {
  for (const root of PUBLIC_ROOTS) {
    if (!(await ensureDir({ path: root, directory: PUBLIC }))) continue;
    pub = root;
    setTimeout(moveOldDownloads, 10000); // once the app has started
    return;
  }
}

// Songs downloaded before this went to the app's private storage, where nobody could find them: they move to the
// public folder, one at a time in the background
async function moveOldDownloads() {
  for (const old of leftovers.splice(0)) await Filesystem.deleteFile(old).catch(() => {});
  for (const [vpath, from] of [...placed]) {
    if (from.directory !== DIR || path.dirname(vpath) !== DOWNLOADS || inUse.has(vpath)) continue;
    const to = pubLoc(vpath);
    try {
      await Filesystem.copy({ from: from.path, directory: from.directory, to: to.path, toDirectory: to.directory });
    } catch (e) { continue; } // a type Android won't keep in Music/, say: it stays where it is
    saved(vpath, to);
    await Filesystem.deleteFile(from).catch(() => {});
  }
}

// Songs in the old Music/Mural move into the folder in use. One that can't be moved (Android only lets an app
// touch the files it saved itself, and a reinstall loses that) stays where it is and is still listed, and the old
// folder is only deleted once nothing is left in it.
async function moveOldFolder(oldRoot: string, found: (Entry & { rpath: string })[]) {
  const old: Entry[] = [];
  await walk(oldRoot, PUBLIC, (r) => r, old);
  if (!old.length) {
    await Filesystem.rmdir({ path: oldRoot, directory: PUBLIC }).catch(() => {});
    return;
  }
  let left = 0;
  for (const e of old) {
    if (e.isDir || !e.rpath) continue;
    const rel = e.rpath.slice(oldRoot.length);
    const to = { path: (pub || '') + rel, directory: PUBLIC };
    let there = null;
    try { there = await Filesystem.stat(to); } catch (err) {}
    const sameThere = !!there && there.size === e.size;
    try {
      // the same song in both: the copy in the new folder is the one kept
      if (sameThere) await Filesystem.deleteFile({ path: e.rpath, directory: PUBLIC });
      else if (there) throw new Error('a different file with that name is there');
      else {
        await ensureDir({ path: path.dirname(to.path), directory: PUBLIC });
        await Filesystem.rename({ from: e.rpath, directory: PUBLIC, to: to.path, toDirectory: PUBLIC });
        scan(to);
        // with "Music and audio" allowed, a song saved before a reinstall can be read but not deleted: the
        // rename then copies it and reports success with the original still there
        let stuck = false;
        try { await Filesystem.stat({ path: e.rpath, directory: PUBLIC }); stuck = true; } catch (err) {}
        if (stuck) left++;
      }
    } catch (err) {
      left++;
      // a copy already in the new folder is the one listed; the old one is only left where it is
      const vpath = DOWNLOADS + rel.replace(/\.mka$/i, '.webm');
      if (!sameThere && (!placed.has(vpath) || placed.get(vpath)!.directory === DIR)) found.push({ vpath, rpath: e.rpath, isDir: false, size: e.size, mtimeMs: e.mtimeMs });
    }
  }
  if (!left) await Filesystem.rmdir({ path: oldRoot, directory: PUBLIC, recursive: true }).catch(() => {});
}

async function listDownloads(out: Entry[]) {
  for (const e of out) if (!e.isDir && isDownload(e.vpath)) placed.set(e.vpath, priv(e.vpath));
  let perm = null;
  try { perm = (await Filesystem.checkPermissions()).publicStorage; } catch (e) {}
  if (perm === 'granted') await openPublic();
  else mayAsk = perm === 'prompt' || perm === 'prompt-with-rationale';
  if (!pub) return;
  const found: (Entry & { rpath: string })[] = [];
  for (const oldRoot of OLD_ROOTS) {
    let old = null;
    try { old = await Filesystem.stat({ path: oldRoot, directory: PUBLIC }); } catch (e) {}
    if (old && old.type === 'directory') await moveOldFolder(oldRoot, found);
  }
  await walk(pub, PUBLIC, fromPub, found);
  for (const e of found) {
    if (e.isDir) continue;
    const old = placed.get(e.vpath);
    if (old && old.directory === DIR) leftovers.push(old); // copied over before, but not deleted
    placed.set(e.vpath, { path: e.rpath, directory: PUBLIC });
  }
  out.push({ vpath: DOWNLOADS, isDir: true, size: 0, mtimeMs: Date.now() }, ...found);
}

function b64FromBytes(bytes: Uint8Array) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(s);
}

// Files reach the native side as base64 text. A FLAC (30-150 MB) used to go over as one string, held several
// times over on both sides of the bridge, and that crashed the app. Now they go in pieces this big
// (a multiple of 3, so the base64 of the pieces joins up into the base64 of the whole file).
const PIECE = 3 * 256 * 1024;

async function writeInPieces(vpath: string, size: number, piece: (from: number, to: number) => Promise<Uint8Array>) {
  const writeTo = async (loc: Loc) => {
    let at = 0;
    try {
      do {
        const data = b64FromBytes(await piece(at, Math.min(size, at + PIECE)));
        if (at === 0) await Filesystem.writeFile({ ...loc, data, recursive: true });
        else await Filesystem.appendFile({ ...loc, data });
        at += PIECE;
      } while (at < size);
    } catch (e) {
      // no half-written file left behind (it would look like the whole song)
      try { await Filesystem.deleteFile(loc); } catch (x) {}
      throw e;
    }
    saved(vpath, loc);
  };
  const loc = saveTo(vpath);
  try {
    await writeTo(loc);
  } catch (e) {
    // the public folder refused it (see copy below): kept in the app's storage
    if (loc.directory !== PUBLIC) throw e;
    await writeTo(priv(vpath));
  }
}

async function walk(rpath: string, directory: Directory, toV: (rpath: string) => string, out: Entry[]) {
  let res;
  try { res = await Filesystem.readdir({ path: rpath, directory }); } catch (e) { return; }
  for (const f of res.files) {
    const child = `${rpath}/${f.name}`;
    const isDir = f.type === 'directory';
    out.push({ vpath: toV(child), rpath: child, isDir, size: f.size || 0, mtimeMs: Number(f.mtime) || Date.now() });
    if (isDir) await walk(child, directory, toV, out);
  }
}

export = {
  isNative: () => Capacitor.isNativePlatform(),

  async list() {
    await ensureDir({ path: ROOT, directory: DIR });
    const out: Entry[] = [];
    await walk(ROOT, DIR, toVirtual, out);
    if (ANDROID) await listDownloads(out);
    return out;
  },

  // the folder downloads go to, as people see it on their phone (null: inside the app, where only it sees them)
  downloadsFolder: () => pub || (mayAsk ? PUBLIC_ROOTS[0] : null),

  async readText(vpath: string) {
    const r = await Filesystem.readFile({ ...where(vpath), encoding: Encoding.UTF8 });
    return typeof r.data === 'string' ? r.data : await r.data.text();
  },

  async writeText(vpath: string, text: string) {
    const loc = saveTo(vpath);
    await Filesystem.writeFile({ ...loc, data: text, encoding: Encoding.UTF8, recursive: true });
    saved(vpath, loc);
  },

  writeBytes: (vpath: string, bytes: Uint8Array) => writeInPieces(vpath, bytes.length, async (from, to) => bytes.subarray(from, to)),

  // a picked File: only one piece of it is ever read into memory
  writeBlob: (vpath: string, blob: Blob) => writeInPieces(vpath, blob.size, async (from, to) => new Uint8Array(await blob.slice(from, to).arrayBuffer())),

  async remove(vpath: string, isDir: boolean) {
    const loc = where(vpath);
    if (isDir) await Filesystem.rmdir({ ...loc, recursive: true });
    else await Filesystem.deleteFile(loc);
    for (const k of [...placed.keys()]) if (k === vpath || k.startsWith(vpath + '/')) placed.delete(k);
    scan(loc);
  },

  async mkdir(vpath: string) {
    await ensureDir(where(vpath));
  },

  async rename(from: string, to: string) {
    const a = where(from);
    const b = saveTo(to);
    await Filesystem.rename({ from: a.path, directory: a.directory, to: b.path, toDirectory: b.directory });
    placed.delete(from);
    scan(a);
    saved(to, b);
  },

  async copy(from: string, to: string) {
    const a = where(from);
    const copyTo = async (b: Loc) => {
      // a download's folder may not be there yet (which one it is can change while the app runs)
      if (isDownload(to)) await ensureDir({ path: path.dirname(b.path), directory: b.directory });
      await Filesystem.copy({ from: a.path, directory: a.directory, to: b.path, toDirectory: b.directory });
      saved(to, b);
    };
    const b = saveTo(to);
    try {
      await copyTo(b);
    } catch (e) {
      if (b.directory !== PUBLIC) throw e;
      // the public folder refused it (Android 11+ won't let the app replace a song a former install of it saved
      // there, for one): kept in the app's storage, as before
      await copyTo(priv(to));
    }
  },

  // Streams a remote file straight to disk natively; returns the byte size.
  async download(url: string, vpath: string, headers = {}) {
    const loc = saveTo(vpath);
    if (!Capacitor.isNativePlatform()) {
      // browser harness: downloadFile would hit CORS, so go through the dev proxy
      const r = await globalThis.__urielFetch(url, { headers });
      if (!r.ok) throw new Error(`download failed: ${r.status}`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      await Filesystem.writeFile({ ...loc, data: b64FromBytes(bytes), recursive: true });
      return bytes.length;
    }
    await Filesystem.downloadFile({ url, ...loc, recursive: true, headers });
    const st = await Filesystem.stat(loc);
    saved(vpath, loc);
    return st.size || 0;
  },

  // a whole file, read through its URL: the fs shim keeps only text files in memory
  async readBytes(vpath: string) {
    const r = await fetch(await this.fileUrl(vpath));
    if (!r.ok) throw new Error(`couldn't read ${vpath}: ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  },

  // the real path of a file the native side writes itself (a song playing while it downloads: live-song.ts)
  async nativePath(vpath: string) {
    const loc = saveTo(vpath);
    await ensureDir({ path: path.dirname(loc.path), directory: loc.directory });
    return (await Filesystem.getUri(loc)).uri.replace(/^file:\/\//, '');
  },

  // A URL the WebView can load directly (same origin, so Web Audio can process it).
  async fileUrl(vpath: string, mime?: string) {
    // a song found on the phone (mobile/device-music.ts): /device + its real path, played from where it is
    if (vpath.startsWith('/device/')) return Capacitor.convertFileSrc('file://' + vpath.slice('/device'.length));
    const loc = where(vpath);
    if (isDownload(vpath)) inUse.add(vpath);
    if (Capacitor.isNativePlatform()) {
      const { uri } = await Filesystem.getUri(loc);
      return Capacitor.convertFileSrc(uri);
    }
    const r = await Filesystem.readFile(loc);
    const blob = r.data instanceof Blob ? r.data : await (await fetch(`data:${mime || 'application/octet-stream'};base64,${r.data}`)).blob();
    return URL.createObjectURL(blob);
  },
};
