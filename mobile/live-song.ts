// Android: a YouTube song that isn't saved yet plays while it downloads. The native player (LiveSong.kt) fetches
// the Opus file into the song cache and plays it as it fills up, so the first sound comes after the first piece
// instead of the whole song, and the song is still downloaded only once.
// native-audio.ts asks liveInfo for every song, so the rest is only loaded once a song is started this way
import { registerPlugin } from '@capacitor/core';
type Extract = typeof import('./extract');
type Store = typeof import('./shims/store');
type Fs = typeof import('./shims/fs');
type CacheLimit = typeof import('./cache-limit');

// what native-audio.ts hands the player with the song's URL
interface LiveInfo { id: string; url: string; headers: Record<string, string>; size: number; temp: string; done: string; saved?: boolean }

// the song being started (one at a time), and who waits for it to be saved
let current: LiveInfo | null = null;
let whenSaved: ((size: number) => void) | null = null;
let listening = false;

function listen() {
  if (listening) return;
  listening = true;
  const player = registerPlugin<UrielPlayerPlugin>('UrielPlayer');
  player.addListener('live', (e) => {
    if (!current || !e || e.id !== current.id) return;
    const save = whenSaved;
    whenSaved = null;
    if (e.ok) {
      current.saved = true;
      (require('./shims/fs') as Fs)._register(`/data/tracks/${e.id}.webm`, Number(e.size) || 0);
      (require('./cache-limit') as CacheLimit).enforceCacheLimit();
    }
    if (save) save(e.ok ? Number(e.size) || 0 : 0);
  });
}

// For shared/server.js: the URL to play and a promise of the saved size (0 when it wasn't saved), or null when
// this song can't be played this way (iOS, or no Opus version) and is downloaded first as before.
async function liveStream(target: string, id: string): Promise<{ url: string; saved: Promise<number> } | null> {
  if (!globalThis.__urielPlaysOpus) return null;
  const audio = await (require('./extract') as Extract).resolveAudio(target);
  if (!audio.opus || !audio.opus.size) return null;
  const store = require('./shims/store') as Store;
  const [temp, done] = await Promise.all([store.nativePath(`/data/tracks/${id}.temp.webm`), store.nativePath(`/data/tracks/${id}.webm`)]);
  listen();
  if (whenSaved) whenSaved(0);
  current = { id, url: audio.opus.url, headers: audio.headers || {}, size: audio.opus.size, temp, done };
  const saved = new Promise<number>((resolve) => { whenSaved = resolve; });
  return { url: current.url, saved };
}

// what the player needs to download and play this URL itself, if it's the song being started
const liveInfo = (url: string): LiveInfo | null => (current && current.url === url ? current : null);

// the saved file of a song that was played while it downloaded, once it's all there (a crossfade opens it again)
const savedFile = (url: string): string => (current && current.url === url && current.saved ? current.done : '');

export = { liveStream, liveInfo, savedFile };
