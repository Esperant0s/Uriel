// @ts-check
'use strict';
// The library's state and the offline songs' state, in one place: what is in My files (library.json), the music
// found on the device (device-music.json and the last scan), and what is known about each song saved for offline
// (metadata.json) with the size limit on them. server.js and the route modules read and change these only through
// what this returns, so nothing holds a copy that goes stale when one of them is replaced.
const fs = require('fs');
const path = require('path');
const diskCache = require('./disk-cache');
const { createLocalIndex } = require('./local-match');

const hasOwn = (/** @type {object} */ obj, /** @type {string} */ key) => Object.prototype.hasOwnProperty.call(obj, key);

// metadata.json: what is known about each cached song, by its clean id
/** @typedef {{ title?: string, artist?: string, duration?: number, platform?: string, fileSize?: number, lastPlayed?: number, [field: string]: unknown }} CachedTrackMeta */
// a song in library.json (imported: file in the library folder, or path for one added where it is) or one
// found on the device (path on computers, vpath on phones)
/** @typedef {{ id: string, title?: string, artist?: string, album?: string, file?: string, path?: string, vpath?: string, duration?: number, addedAt?: number, [field: string]: unknown }} LibrarySong */
/** @typedef {{ METADATA_PATH: string, LIBRARY_PATH: string, LIBRARY_DIR: string, DEVICE_MUSIC_PATH: string, CACHE_DIR: string, THUMBNAILS_DIR: string, findCachedFile: (id: string) => Promise<string | null>, logger: { warnOnce: (key: string, message: string, e?: unknown) => void, log: (level: string, message: string) => void }, readJsonFile: (file: string) => Record<string, any>, writeJsonFile: (file: string, value: unknown) => void }} LibraryStateDeps */

/** @param {LibraryStateDeps} deps */
module.exports = function createLibraryState(deps) {
  const { METADATA_PATH, LIBRARY_PATH, LIBRARY_DIR, DEVICE_MUSIC_PATH, CACHE_DIR, THUMBNAILS_DIR, findCachedFile, logger, readJsonFile, writeJsonFile } = deps;

  // ---- the offline songs (the disk cache) ----

  // the object stays the same for the app's whole run (emptied, never replaced), so a reference to it never goes stale
  /** @type {Record<string, CachedTrackMeta>} */
  const trackMetadata = readJsonFile(METADATA_PATH);
  // the saved title and artist of each cached song, for findCachedSong; built again after a change
  /** @type {ReturnType<typeof createLocalIndex> | null} */
  let cachedSongIndex = null;

  function saveMetadata() {
    try { writeJsonFile(METADATA_PATH, trackMetadata); } catch (e) { logger.warnOnce('save-metadata', 'Saving song details failed', e); }
  }

  function saveTrackMetadata(/** @type {string} */ cleanId, /** @type {CachedTrackMeta} */ meta) {
    // "__proto__" survives cleanTrackId and would swap the index's prototype instead of adding an entry
    if (!cleanId || cleanId === '__proto__') return;
    trackMetadata[cleanId] = {
      ...(trackMetadata[cleanId] || {}),
      ...meta,
      lastPlayed: Date.now()
    };
    cachedSongIndex = null;
    saveMetadata();
  }

  /** what is known about this cached song, or undefined */
  const cachedMeta = (/** @type {string} */ cleanId) => (hasOwn(trackMetadata, cleanId) ? trackMetadata[cleanId] : undefined);

  // a cached song deleted (Settings → Storage): its details go too
  function forgetCachedSong(/** @type {string} */ cleanId) {
    delete trackMetadata[cleanId];
    saveMetadata();
  }

  // every cached song deleted at once
  function forgetAllCachedSongs() {
    for (const id of Object.keys(trackMetadata)) delete trackMetadata[id];
    saveMetadata();
  }

  // The SoundCloud fallback used to cache 30-second previews as the whole song (see soundcloudFallback), and a
  // cached song plays from disk from then on. Drop those, so the song is looked up again.
  function dropCachedPreviews() {
    let changed = false;
    for (const [id, m] of Object.entries(trackMetadata)) {
      if (!m || m.platform !== 'soundcloud') continue;
      const want = Number(m.duration) || 0;
      const size = Number(m.fileSize) || 0;
      // a full song is about 16 KB a second (128 kbps); a 30-second preview of a 3-minute one is a sixth of that
      if (want < 60 || !size || size > want * 16000 * 0.6) continue;
      for (const ext of ['.opus', '.webm', '.m4a', '.mp3', '.aac']) {
        try { fs.unlinkSync(path.join(CACHE_DIR, `${id}${ext}`)); } catch (e) {}
      }
      delete trackMetadata[id];
      changed = true;
    }
    if (changed) saveMetadata();
  }
  try { dropCachedPreviews(); } catch (e) {}

  // A Deezer or Apple Music song has no video until it is searched for, and its copy is saved under the video's id,
  // so its own id never finds it. The saved title and artist do (the same rule as songs on the device).
  async function findCachedSong(/** @type {string | null | undefined} */ title, /** @type {string | null | undefined} */ artist, /** @type {unknown} */ duration) {
    if (!title) return null;
    if (!cachedSongIndex) {
      cachedSongIndex = createLocalIndex(Object.entries(trackMetadata).map(([id, m]) => ({ id, title: m && m.title, artist: m && m.artist, duration: m && m.duration })));
    }
    const song = cachedSongIndex.find({ title, artist, duration: Number(duration) || 0 });
    return song && await findCachedFile(song.id) ? song.id : null;
  }

  // The offline songs' size limit (Settings → Storage). 0 until the page says, so nothing is removed before then.
  let cacheLimitBytes = 0;
  let cacheLimitRunning = false;
  function setCacheLimit(/** @type {number} */ bytes) { cacheLimitBytes = bytes; }
  async function enforceCacheLimit() {
    if (!cacheLimitBytes || cacheLimitRunning) return;
    cacheLimitRunning = true;
    let changed = false;
    try {
      await diskCache.enforceLimit(CACHE_DIR, cacheLimitBytes, {
        lastPlayed: (id) => (trackMetadata[id] && trackMetadata[id].lastPlayed) || 0,
        onRemoved: (id) => {
          delete trackMetadata[id];
          changed = true;
          fs.promises.unlink(path.join(THUMBNAILS_DIR, `${id}.jpg`)).catch(() => {});
        },
      });
    } catch (e) {
      try { logger.log('warn', `cache limit: ${e instanceof Error ? e.message : e}`); } catch (_) {}
    } finally {
      cacheLimitRunning = false;
    }
    if (changed) saveMetadata();
  }

  // ---- the library: imported songs and the ones found on the device ----

  // like trackMetadata, these objects are changed in place and never replaced
  /** @type {Record<string, LibrarySong>} */
  const libraryIndex = readJsonFile(LIBRARY_PATH);
  // enabled: Settings → Local files. hidden: found songs taken out of the library (their files stay).
  // durations: measured once by the page, kept so a rescan doesn't forget them.
  /** @type {{ enabled: boolean, hidden: string[], durations: Record<string, number>, [k: string]: unknown }} */
  const deviceMusic = { enabled: true, hidden: [], durations: {}, ...readJsonFile(DEVICE_MUSIC_PATH) };
  /** @type {Record<string, LibrarySong>} */
  let deviceIndex = {};
  // local-match.js over the imported and found songs (findLocalSong), built again after a change
  /** @type {ReturnType<typeof createLocalIndex> | null} */
  let localMatchIndex = null;
  // changes when the songs on the device or in My files do (local-match.js): the page asks about "offline" again
  let localSongsVersion = 0;

  // after any change to the library: the match index is built again and the page hears of it
  function libraryChanged() {
    localMatchIndex = null;
    localSongsVersion++;
  }

  function saveLibraryIndex() {
    libraryChanged();
    try {
      writeJsonFile(LIBRARY_PATH, libraryIndex);
    } catch (e) { logger.warnOnce('save-library', 'Saving My files failed', e); }
  }
  function saveDeviceMusic() {
    try { writeJsonFile(DEVICE_MUSIC_PATH, deviceMusic); } catch (e) { logger.warnOnce('save-device-music', 'Saving the device music list failed', e); }
  }

  function setDeviceSongs(/** @type {unknown} */ list) {
    const hidden = new Set(deviceMusic.hidden);
    /** @type {Record<string, LibrarySong>} */
    const next = {};
    for (const song of Array.isArray(list) ? list : []) {
      if (!song || typeof song.id !== 'string' || !/^local_[a-f0-9]{12}$/.test(song.id) || hidden.has(song.id)) continue;
      if (typeof song.path !== 'string' && typeof song.vpath !== 'string') continue;
      next[song.id] = { ...song, duration: Number(song.duration) || Number(deviceMusic.durations[song.id]) || 0, addedAt: Number(song.addedAt) || 0 };
    }
    deviceIndex = next;
    libraryChanged();
  }

  // an imported song, or a found one that is still in the library
  function libraryItem(/** @type {string} */ id) {
    if (typeof id !== 'string') return null;
    if (hasOwn(libraryIndex, id)) return libraryIndex[id];
    return deviceMusic.enabled && hasOwn(deviceIndex, id) ? deviceIndex[id] : null;
  }
  const isImported = (/** @type {unknown} */ id) => typeof id === 'string' && hasOwn(libraryIndex, id);
  // the found songs still in the library that weren't also imported
  const foundSongs = () => (deviceMusic.enabled ? Object.values(deviceIndex).filter((d) => !hasOwn(libraryIndex, d.id)) : []);
  const importedSongs = () => Object.values(libraryIndex);

  // A playlist song that is already on the device plays from that file and counts as offline (local-match.js).
  // The index is built again after a scan or a library change; the version tells the page its answers changed.
  function findLocalSong(/** @type {string | null | undefined} */ title, /** @type {string | null | undefined} */ artist, /** @type {unknown} */ duration) {
    if (!title) return null;
    if (!localMatchIndex) {
      const songs = Object.values(libraryIndex);
      if (deviceMusic.enabled) for (const d of Object.values(deviceIndex)) if (!hasOwn(libraryIndex, d.id)) songs.push(d);
      localMatchIndex = createLocalIndex(songs);
    }
    const song = localMatchIndex.find({ title, artist, duration: Number(duration) || 0 });
    return song && libraryItem(song.id) ? song : null;
  }
  const libraryFilePath = (/** @type {{ path?: string, file?: string }} */ item) => item.path || path.join(LIBRARY_DIR, item.file || '');

  // songs copied into My files: added under their ids (already checked by the caller), then saved once
  function addImportedSongs(/** @type {LibrarySong[]} */ songs) {
    for (const song of songs) libraryIndex[song.id] = song;
    saveLibraryIndex();
  }

  // the length the page measured for a song: kept with an imported song, or remembered for a found one
  function setDuration(/** @type {unknown} */ id, /** @type {unknown} */ duration) {
    // own keys only: id "__proto__" used to write `duration` onto Object.prototype for the whole process
    if (typeof id === 'string' && hasOwn(libraryIndex, id) && typeof duration === 'number' && !isNaN(duration)) {
      libraryIndex[id].duration = duration;
      saveLibraryIndex();
    } else if (typeof id === 'string' && libraryItem(id) && typeof duration === 'number' && duration > 0) {
      deviceIndex[id].duration = duration;
      deviceMusic.durations[id] = duration;
      saveDeviceMusic();
    }
  }

  // A song taken out of the library. An imported one is deleted with its file; one found on the device is never
  // deleted, only left out of the library from now on.
  function removeSong(/** @type {unknown} */ id) {
    if (typeof id === 'string' && hasOwn(libraryIndex, id)) {
      const item = libraryIndex[id];
      if (item.file) {
        const fullPath = path.join(LIBRARY_DIR, item.file);
        try {
          if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
        } catch (e) { logger.warnOnce(`delete-${item.file}`, `Deleting ${item.file} from My files failed; the file is still there`, e); }
      }
      delete libraryIndex[id];
      saveLibraryIndex();
    } else if (typeof id === 'string' && libraryItem(id)) {
      if (!deviceMusic.hidden.includes(id)) deviceMusic.hidden.push(id);
      delete deviceIndex[id];
      libraryChanged();
      saveDeviceMusic();
    }
  }

  // Settings → Local files: on or off, and "Show removed songs again"
  function setDeviceMusic(/** @type {{ enabled?: unknown, unhide?: unknown }} */ change) {
    if (typeof change.enabled === 'boolean') deviceMusic.enabled = change.enabled;
    if (change.unhide === true) deviceMusic.hidden = [];
    saveDeviceMusic();
  }

  return {
    // offline songs
    saveTrackMetadata, cachedMeta, forgetCachedSong, forgetAllCachedSongs, findCachedSong, setCacheLimit, enforceCacheLimit,
    // the library
    libraryItem, isImported, foundSongs, importedSongs, findLocalSong, libraryFilePath, setDeviceSongs,
    addImportedSongs, setDuration, removeSong, setDeviceMusic,
    deviceMusicEnabled: () => deviceMusic.enabled,
    hiddenCount: () => deviceMusic.hidden.length,
    localSongsVersion: () => localSongsVersion,
  };
};
