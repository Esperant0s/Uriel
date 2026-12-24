# Uriel

A lightweight music player for Windows, Linux, macOS, Android and iPhone. Stream from YouTube, YouTube Music and SoundCloud, download for offline listening, and keep a local library — no account, no subscription.

Uriel is a fork of [Muriel](https://github.com/cloverscripts/riff-muriel) by cloverscripts, which is based on
[Riff](https://github.com/rootscripts/riff) by rootscripts (MIT). It adds in-app updates, finds the music already on
your device, marks songs that play offline, and fixes a round of bugs.

> Uriel is an independent, non-commercial open-source project and is not affiliated with YouTube, Google,
> SoundCloud, Spotify or Apple. It hosts no music. Use it for private listening and only download music you
> have the right to. See [LEGAL.md](LEGAL.md) (also for rights holders).

## Download

Get the latest version from the [Releases page](https://github.com/Esperant0s/Uriel/releases).

| Device | Download | How to install |
|---|---|---|
| **Android** | [Uriel.apk](https://github.com/Esperant0s/Uriel/releases/download/android-latest/Uriel.apk) | Open it on your phone and allow installs from your browser if asked. It installs next to the original Uriel; both can stay. |
| **iPhone** | [Uriel.ipa](https://github.com/Esperant0s/Uriel/releases/download/ios-latest/Uriel.ipa) | Install with SideStore, AltStore or Sideloadly (iOS 16.2 or newer). |
| **Windows** | [Uriel.exe](https://github.com/Esperant0s/Uriel/releases/download/windows-latest/Uriel.exe) (portable) or the installer on the [latest release](https://github.com/Esperant0s/Uriel/releases/latest) | If SmartScreen warns: More info → Run anyway. |
| **macOS** | `.dmg` on the [latest release](https://github.com/Esperant0s/Uriel/releases/latest) (Apple Silicon or Intel) | If macOS blocks it: System Settings → Privacy & Security → Open Anyway. |
| **Linux** | `.AppImage` on the [latest release](https://github.com/Esperant0s/Uriel/releases/latest) | Make it executable and run it (needs FUSE 2). |

Once installed, Uriel checks for updates when it opens and can download and install them itself.

## Features

- **Streaming & downloads** — YouTube, YouTube Music and SoundCloud via yt-dlp and ffmpeg (installed automatically on first run)
- **Phone apps** — Android and iPhone: songs you play stay on the phone for offline listening, the music already on the phone shows in My files, and play, pause and skip work from the lock screen. Lyrics show on the iPhone lock screen and in the Dynamic Island; Android has controls in the notification
- **Local library** — reads tags and album art, folders and playlists, original files stay untouched
- **Lyrics** — online synced lyrics, translations, LRC files, an editor to write and time your own, fullscreen karaoke and a TV karaoke mode
- **Themes** — ready-made themes (Plain, Light, From the cover, System and a dozen more) and a theme maker for your own: seven colours, corners, font, see-through panels, glass and background, with a live preview
- **Song colours** — the cover background takes each song's colours and blends them with your theme, so it stays in the theme's colours; the accent can follow the song too
- **Home & discovery** — My Wave and For you picks from what you play, and smart shuffle, which mixes songs of the same genres into the queue
- **Uriel Encore** — your top songs, artists, minutes and streaks for the week, month, year or all time, kept on your device
- **Imports** — Spotify and Apple Music (a link or the export files), YouTube Music liked songs and playlists, and playlist links
- **Profiles & backups** — separate profiles, each with its own playlists, favourites, history and settings; back up and restore a profile or export playlists as JSON
- **Last.fm** — scrobbles what each profile plays
- **Languages** — the interface in other languages, translated the first time each word is needed
- **Audio** — EQ, presets, real-time speed, reverb, crossfade, sleep timer, and a small editor for trimming and exporting clips
- **Compact layout** — slim navigation rail, slide-over drawer for now playing, lyrics and the queue, a mini player, and a command palette (Ctrl+K)
- **Custom background** — image, GIF or video, with optional glass blur on the interface; pauses while Uriel is hidden
- **Desktop extras** — plugins and Discord status
- **Performance settings** — lightweight thumbnails, blur on/off, visualizer frame-rate cap, memory trimming in the background, hardware acceleration toggle

## Getting started

Requires Node.js 18 or newer.

```bash
git clone https://github.com/Esperant0s/Uriel.git
cd Uriel
npm install
npm start
```

## Building

```bash
npm run dist
```

Installers land in `dist/`. Builds are unsigned: on macOS, right-click Uriel in Applications and choose Open; if macOS says the app is damaged, run `xattr -cr /Applications/Uriel.app`.

To build the phone apps, run these from the repo root, then build the APK or IPA from `mobile/android` or `mobile/ios`:

```bash
node mobile/build.mjs
npx cap sync
```

## Signing updates

In-app updates can require the maintainer's own signature on top of GitHub's checksum, so an update can't be handed out by whoever gets into the GitHub account or its Actions. The key is made and kept on your own computer and never goes to GitHub.

```bash
node tools/update-signing.mjs init   # once: makes ~/.config/uriel/update-signing-key.pem and puts its public half in shared/update-core.js
npm run sign                         # after CI has built: signs latest, windows-latest and android-latest
```

Commit the change `init` makes to `shared/update-core.js`. From the release that carries it, the apps only install signed builds and send unsigned ones to the browser download. Back up the key file: it's the only copy. `sign` needs the GitHub CLI (`gh`) signed in.

## Project layout

| Folder | What goes here | Used by |
| --- | --- | --- |
| `desktop/` | Electron window and menus, PC updater, yt-dlp and ffmpeg handling, Discord, welcome page | PC only |
| `mobile/` | Android and iOS projects, phone interface (`mobile-ui.ts`, `mobile.css`), native bridges, and `shims/`, which replace PC-only code on phones | Phones only |
| `shared/` | The main interface (`app.js`, `index.html`, `styles/`), `server.js`, playback, library, lyrics, sync, icons | Both |

The phone layer in `mobile/` is TypeScript. `mobile/build.mjs` compiles it with esbuild as it bundles, so nothing else needs building, and the tests load the `.ts` files through `tools/ts-require.js`. `shared/` and `desktop/` are JavaScript that runs as it is; a file there is type-checked once its first line is `// @ts-check`. Check all of it with:

```bash
npm run typecheck
```

A change in `desktop/` or `mobile/` affects only that version. A change in `shared/` reaches both. `shared/server.js` loads four PC files from `desktop/` (`platform`, `tools`, `logger`, `audio-output`), and `mobile/build.mjs` swaps them for the versions in `mobile/shims/` when building for phones. A new browser script in `shared/` also needs adding to the file list in `mobile/build.mjs`.

## Sync

Settings → Sync links your devices with a code or a QR code, and keeps playlists, favorites, history, Encore stats, the theme and what you're listening to the same on all of them. There's no Uriel server and no account: every device keeps its own data, and linked devices talk to each other directly (WebRTC, encrypted) while they're open. A public PeerJS server only introduces them to each other.

Some networks block direct connections between devices: mobile data, guest Wi-Fi, office and school networks. Two devices on networks like that find each other but can't connect. For them, add a **relay server** in Settings → Sync → Relay server: a [TURN](https://datatracker.ietf.org/doc/html/rfc8656) server that passes the encrypted traffic on when there's no direct route. It never sees your data. Set it on one device and your linked devices get it too; set it on the device that shows the code, and the new device can link through it.

Uriel doesn't come with a relay. You can rent one from a TURN service or run your own, for example [coturn](https://github.com/coturn/coturn) on a small server with a public IP address:

```bash
turnserver --lt-cred-mech --user uriel:choose-a-password --realm uriel \
  --listening-port 3478 --min-port 49160 --max-port 49200 --external-ip <the server's public IP>
```

Open UDP and TCP port 3478 and UDP ports 49160–49200 on the server, then enter `turn:<the server's address>:3478`, the username `uriel` and the password in Settings → Sync. **Test** checks that this device can reach it.

## Data

- Windows: `%LOCALAPPDATA%\Uriel`
- macOS: `~/Library/Application Support/Uriel`
- Linux: `~/.cache/uriel` (settings in `~/.config/uriel`)

## Legal

Uriel is a player: it doesn't host, upload or sell music, has no ads, accounts or tracking, and nobody earns
money from it. You're responsible for using it in line with copyright and the terms of the services you use.
Rights holders can reach us through a [rights holder request](https://github.com/Esperant0s/Uriel/issues/new?template=rights-holder-request.yml).
Details, also in German: [LEGAL.md](LEGAL.md).

## License

MIT. See [LICENSE](LICENSE). Original Riff code © rootscripts.

The phone app's MP3 encoding uses [lamejs](https://github.com/breezystack/lamejs) (LGPL-3.0), kept in its own
file (`encode-worker.js` in the phone build) so it can be swapped out.
