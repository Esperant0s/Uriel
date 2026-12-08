## Uriel 1.7.0

Uriel is the new name of the Esperant0s fork of [Muriel](https://github.com/cloverscripts/riff-muriel) by cloverscripts, itself based on [Riff](https://github.com/rootscripts/riff) by rootscripts (MIT). It is its own app now and installs next to Muriel.

**Downloads**
- **Android:** [android-latest](https://github.com/Esperant0s/Uriel/releases/tag/android-latest) (`Uriel.apk`). Open it on your phone and allow installs from your browser if Android asks.
- **iPhone:** [ios-latest](https://github.com/Esperant0s/Uriel/releases/tag/ios-latest) (`Uriel.ipa`, install with SideStore, AltStore or Sideloadly). Needs iOS 16.2 or newer
- **Windows:** installer below, or the portable exe on [windows-latest](https://github.com/Esperant0s/Uriel/releases/tag/windows-latest). Windows SmartScreen may warn because the files are unsigned: More info → Run anyway.
- **macOS:** `.dmg` / `.zip` below, for Apple Silicon and Intel. The app is unsigned: if macOS blocks it, open System Settings → Privacy & Security → Open Anyway.
- **Linux:** `.AppImage` below (needs FUSE 2: `fuse2` / `libfuse2`)

**New in 1.7.0**
- **Clean up songs you skip:** each playlist now counts how often you skip each of its songs and how often you let them play. A skip early in a song counts, a skip near the end doesn't. A song you skip more often than you play, over a few listens, shows up in the playlist's More menu → Review skipped songs, where you can remove all of them, pick some, or keep them. Nothing is removed unless you say so, and songs you keep start counting again. It's judged per playlist, so a song you skip in your gym mix can stay in your chill mix. A small hint shows on a playlist once it has a few, and Settings → Library → Often skipped songs sets how strict the rule is or turns the hint off.
- **Smart shuffle:** the shuffle button now goes off → shuffle → smart shuffle. Smart shuffle looks at the genres of the songs in your queue and mixes in new songs in the same proportions, about one every 3 to 4 songs, spread through the whole queue. They're marked in the queue, never saved to your playlists, and go away when you turn smart shuffle off. A suggestion you skip more often than you play isn't suggested again.
- **Library tab:** Playlists, Liked songs, Albums and Artists in one place, with chips to switch between them, so phones go from six tabs to five. Liked songs is the first row of Playlists. Settings → Library can let it move, hide the Albums or Artists chips, and pick what Library opens on.
- **A new look on phones:** the mini player, bottom bar and Now Playing take their colours from the cover, and the settings list shows what's in each section.
- **Check matches:** in a playlist's More menu, swaps karaoke, acoustic, cover and wrongly matched songs for the real ones.
- **Pin songs** to the sidebar from their menu: they're listed above the playlists, one click to play.
- **Computers:** back and forward arrows at the top (Alt+Left/Right and the mouse's side buttons work too), and a Plays column in the song table with each song's Last.fm play count.
- **Song editor:** set the album and a YouTube link to play the song from, and a rename reaches your playlists too.
- **Spotify:** a Disconnect button next to Log in.

**Faster and safer in 1.7.0**
- **Big libraries save faster:** each playlist is now saved on its own, so changing one playlist writes just that playlist instead of all of them (in a test library of 60 playlists, one change wrote 70 KB instead of 4 MB). The queue and Encore moved out of the small browser storage too. Everything moves over by itself the first time 1.7.0 starts.
- **Plugins ask first:** turning a plugin on now shows a warning, because plugins can do anything Uriel can. Only turn on plugins from someone you trust.
- **Computers:** the app window runs only Uriel's own scripts (web security is back on, with a Content-Security-Policy), and if an update can't be downloaded from GitHub, two mirrors are tried, using only a file that matches GitHub's checksum.
- **Playlist imports:** official uploads win over lyric videos, and karaoke, acoustic, cover-act, mashup and fan-edit uploads are no longer picked in place of the song.

**Fixed in 1.7.0**
- **Menus:** the song menu on phones no longer closes when you scroll it, and a swipe on the dimmed area no longer scrolls the list behind it.
- **Song matching:** the "ft" in names like Daft Punk or Taylor Swift is no longer read as a featured artist.

**Going back to an older version**
- After 1.7.0 has started once, an older Uriel shows your playlists as empty, because it can't read playlists saved one by one. They aren't lost: they come back when you update to 1.7.0 again.

**New in 1.6.1**
- **Gapless on iPhone:** the next song starts the moment the last one ends on iPhones too, with Crossfade off. It's new there and hasn't been tried on a real iPhone yet, so if you hear a gap between songs, please open an issue and say whether the screen was locked.

**Fixed in 1.6.1**
- **Gapless:** if the end of a song is paused by the system, the next song now starts anyway after a moment, instead of the music stopping.
- **Android:** with Crossfade on, the end of a song that played while it downloaded comes from the saved file instead of being downloaded again.

**Phones: a new app id in 1.6.0**
- The Android and iPhone apps are now `io.github.esperant0s.uriel` (they were `io.github.esperant0s.mural`), so 1.6.0 installs as a new app next to the old one. Your playlists and favourites don't move over by themselves: in the old app, go to Settings → Storage → Back up this profile, then use Restore a backup in the new one. Once it's all there, the old app can go.

**New in 1.6.0**
- **Songs start sooner on Android:** a song that isn't saved yet plays while it downloads, about 1.2 s after you press play instead of 3 s or more. It's still downloaded only once and saved for next time.
- **Gapless playback:** on computers, and on Android when the next song is saved on the phone, the next song starts the moment the last one ends, so albums that run from one song into the next play without a gap. It's on when Crossfade is off.
- **Search as you type:** results come in while you type, recent searches show under the empty search box, the best match gets its own card, and More results goes past the first 20 songs.
- **Undo instead of "Are you sure?":** removing a song from Favourites, a playlist, the queue or My files, and clearing the queue, can be undone from the message that pops up. Deleting a file from your device still asks first.
- **Queue:** Play next plays songs in the order you picked them, songs can be taken out of the queue from their menu, and Previous goes back to the song before without moving it to the end.
- **Back remembers where you were:** Back (and the Android back button) steps through every page you came from (Favourites, an artist, an album...) and puts each one back where you had scrolled to.
- **Finding songs in your library:** a sort menu in My files, a sort order of its own for each playlist, an A to Z strip beside long sorted lists, a Downloaded chip that shows only songs that play without internet, a search box in History, and Recently played and Recently added rows on Home.
- **Phones:** swipe the mini player left or right to skip, swipe a song right to play it next, flick Now Playing down to close it, and watch the mini player's cover grow into the big one when you open it. Pinch-zoom works again.
- **Downloads:** phones can save songs as Original, M4A, MP3 or FLAC, with the title, artist, album and cover inside the file. Computers save the album, track number, year and cover with every download. A song's offline mark fills up as it downloads, and on computers each song in a batch shows its percentage.
- **Lyrics:** scroll the lyrics yourself and they stay put for a few seconds, with a Back to current line button. A music note fills up during intros and long instrumental breaks. Lyrics have a new last-resort source, and the song's credits show under them.
- **Fixing and finding songs:** Find another version swaps a song YouTube matched wrong, Top moment marks a song's best part on the progress bar, Recommended for you suggests songs under playlists and Liked songs, and a playlist imported from a link can be synced with where it came from.
- **Sleep timer:** +5 min and End of playlist buttons, and on phones it fades out even with the screen locked.
- **Keyboard and accessibility:** ? shows the keyboard shortcuts, and the keys show in the Ctrl+K palette and in tooltips. Space presses the button you tabbed to, dialogs are announced and keep the focus inside them, buttons on phones are bigger, and with Reduce motion on, lyrics jump to the line and pages switch without the fade.
- **Computers:** a proxy setting for people who need one, and an optional song table with album and date added columns.

**Faster and smoother in 1.6.0**
- Long lists sort, filter and scroll faster, covers load without holding the app up, and saving your library no longer happens on every single change.
- Android uses less battery while paused, and doesn't download the next songs again after every pause.
- Uriel starts without waiting for its font to download, and the font shows offline too.
- Pages switch at once with a short fade, and the window opens in your theme's color instead of black.

**Fixed in 1.6.0**
- Shuffle reorders the queue, and the queue no longer slides away or jumps when you scroll it.
- The wavy progress bars no longer start filled at the right end.
- Android downloads keep going with Uriel out of sight.
- A different song with the same name downloads as "(2)" instead of replacing the first, and FLAC downloads are no longer broken after their first few seconds.
- A song in the old Music/Mural folder isn't listed twice.

**New in 1.5.13**
- **Names under the icons:** the tab bar on phones and the left rail on computers show each button's name, so Playlists and the rest are easy to find.
- **Ask before removing:** the bin icon in My files now asks first, and says whether the file stays on your device or Uriel's copy is deleted.
- **Keyboard focus:** moving around with Tab shows a ring in your accent color on the button you're on.

**Fixed in 1.5.13**
- **Light mode:** a playlist's name and details are readable again on its header.
- **Queue:** song titles use the panel's full width instead of being cut to a few letters.
- **My files:** songs without a cover show a music note instead of an empty gap, and titles like "Artist - Song" show just the song.
- **Easier to read and use:** stronger contrast on song lengths, subtitles and badges, bigger source buttons on phones, a Songs heading in search results, and names for every control for screen readers.
- **Wording:** Uriel says "songs" everywhere now instead of mixing in "tracks".

**Changed in 1.5.12**
- **App Look is gone:** the Verdant and Crimson layouts and their color themes are removed, and Uriel always uses its own layout again. If you had the Verdant or Crimson App theme picked, Uriel goes back to your accent color; the System theme and the other App themes stay.

**New in 1.5.11**
- **App Look:** the setting that was called Player style is now App Look, and it changes the layout rather than the colors. Verdant gives you a library column with your playlists, big playlist headers with a round play button, and a now-playing panel with the lyrics on a colored card. Crimson gives you a side menu, a player bar with the song in the middle, playlist pages in two columns, and covers that show a play button when you point at them.
- **App theme:** the setting that was called Website themes is now App theme, and it sets the colors for any App Look. Verdant (green on black) and Crimson (red on black) are the colors those looks were made with.
- **System theme:** the first App theme takes your device's own colors: light or dark from the system, and its accent color on Windows, macOS, GNOME and Android 12 or newer. On iPhone it uses the system blue.
- **Playing song:** in Verdant and Crimson the song that's playing shows small moving bars in place of its number or over its cover.

**New in 1.5.10**
- **Player styles:** Settings → Theme → Player style. Verdant (black panels, green, compact lists) and Crimson (flat black, red, the progress line across the top of the player bar) restyle the whole app on computers and phones. Uriel is the usual look.
- **Drag by the grip on phones:** playlists, a playlist's songs, favourites and the queue have a grip at the end of each row. Drag from it to move the row; swiping anywhere else still scrolls.
- **yt-dlp and ffmpeg are a choice again:** the desktop app no longer comes with them. If one is missing, Uriel says what it's for and offers to download it. "Not now" is remembered, and you're only asked again when you play or download something that needs it.

**Fixed in 1.5.10**
- **Spotify imports:** songs from soundtracks and compilations get their real artists instead of "Various Artists", so far more of them are found. A playlist of 708 songs now imports 707.
- **Reordering:** a row dragged upwards lands where you drop it, not one place higher. On phones, dragging downwards works. Holding a playlist at the edge of a long list scrolls the list.
- **Menus:** the More menu on a playlist page opens above its button when there's no room below and scrolls when it's taller than the window. On phones, menus open as a sheet along the bottom of the screen.

**New in 1.5.9**
- **Automatic backups:** once a day Uriel saves a copy of your profile on the device and keeps the newest 7. If your library ever comes up empty, it offers to bring back the newest one. Settings → Storage → Automatic backups lists them.
- **Download queue:** while a download is running, other songs and playlists can be added to a queue, and they start one after another.
- **Reorder the queue:** drag songs in the queue to change what plays next. The song playing keeps playing.
- **Add folder on Android:** pick a folder and Uriel adds every song in it, and in the folders inside it.
- **yt-dlp and ffmpeg come with the desktop app:** songs play and download on a fresh install without setting anything up. On macOS only yt-dlp comes with it.

**Fixed in 1.5.9**
- **Spotify imports:** far fewer songs come back as not found. Titles like "Song - From "Film" Soundtrack" or "Song - 2011 Remaster" now match, Arabic and Latin spellings of the same name find each other, and a search that fails mid-import is tried again.
- **Phones:** opening Uriel after skipping songs from your earbuds or lock screen starts the song you were on, not the first one of that session.
- **Downloads:** "Download additional songs" shows how many are left from the start instead of the whole playlist first, and the X closes the window without stopping the download.
- **Android:** fixed a crash at the end of a short batch of downloads.

**Fixed in 1.5.8**
- **Phones:** the error log you can share from Settings no longer gets two false errors every time Uriel starts.
- **Downloads:** a downloaded song's length is saved as a number, not as text.
- **Under the hood:** the app's biggest file is split into parts, and importing from Spotify and Apple Music has tests of its own. Nothing looks or works differently.

**New in 1.5.7**
- **Visualizer on Android:** Settings → Interface → Visualizer. Bars that move with the music behind the mini player, and in full-screen lyrics. Off unless you switch it on; it only runs while Uriel is on screen and a song plays.

**New in 1.5.6**
- **Mural is now Uriel:** same app with a new name. It updates in place and keeps everything.
- **Android plays through a native player:** the notification, lock screen, earbuds and Bluetooth buttons all work like in Spotify, even with Uriel closed: a tap on your earbuds plays the last song from where it stopped. EQ, effects, Enhance, Normalize volume and crossfade work in it too.
- **Play alongside other apps** (Android): Settings → Tracks → Playback. With it on, a game or video no longer pauses your music; calls still do.
- **Restore from downloads:** lost your playlists? Settings → Storage → Restore from downloads puts your offline songs back into a new or existing playlist.
- **Songs on your device play from the file:** a playlist song that's also in your Music or Downloads folder (or the phone's library) plays from there instead of streaming.
- **Songs pick up where they stopped** when the connection drops mid-song, instead of skipping or failing.

**Fixed in 1.5.6**
- **Music no longer stops after a song or two in the background** on phones.
- **Lyrics:** no more lyrics of another artist's song with the same name, and lyrics no longer run ahead of a music video that has an intro.
- **Covers:** music videos shot in widescreen lose their black bars, and covers no longer blink out while you scroll a long list.
- **Plugins** (computers): files with any name ending in .js show up now, like "plugin (1).js" or names with accents; a file Notepad saved as .js.txt gets a hint to rename it.
- **Sync:** when two devices find each other but can't connect, both say so and what to try, instead of "No device answered".
- **Phones:** downloads work and keep going in the background with a progress notification, swipes no longer light up buttons, and the queue no longer scrolls sideways.
- **Pauses when headphones or a speaker disconnect**, instead of playing out loud.
- **iPhone:** the lock screen's play button works again after another app's sound has played.
- **Computers:** fast mouse-wheel scrolling on Home goes the whole way, Ctrl and = zooms in, and the player bar's controls look like Spotify's.
- **Safer:** Electron updated past its security advisories.

**New in 1.5.5**
- **More song and playlist controls:** a song's menu can share it or copy its link, and every playlist has a ⋯ menu with Play next, Add to queue, Start radio, Edit details, Duplicate, Share, Export and Delete.
- **See what's downloaded:** playlists show how many of their songs are already on your device ("12 of 40 downloaded"), the Download button how many are left, and the download dialog how many it will skip.
- **Less waiting on Home:** My Wave and For you show your last recommendations right away while new ones load, and the first few songs are prepared ahead so they start quickly (on phones only on Wi-Fi, never with Data Saver).
- **Smarter shuffle:** songs you've already heard since opening Uriel wait until everything else in the queue has played.

**Fixed in 1.5.5**
- **One loading circle:** a song that's loading shows its spinner in the play button only, not a second one over the player bar.
- **No broken pictures:** a cover or photo that won't load tries other sizes, then steps aside instead of showing a broken-image icon.
- **Player bar:** the cover sits inside the bar, the buttons and seek bar are centred together, and the song title always has room.
- **Android:** pages have their titles back, the bottom bar's buttons are evenly spaced, the status and gesture bars take your theme's colours, and the now-playing controls are centred.
- **Faster with big libraries:** lists with many favourites draw much quicker, and a long queue no longer slows down saving.

**New in 1.5.4**
- **No size limit for your library:** playlists, favorites and history now live in the app's database instead of the browser storage that capped everything at about 5 MB. They move over by themselves the first time you open 1.5.4.
- **A smooth start:** the opening star stays until Uriel has finished loading and runs smoothly, then the app fades in. Start-up itself is also about a second shorter.

**Fixed in 1.5.4**
- **Your theme from the first moment:** Uriel no longer shows its default purple for a second or two before switching to the theme you picked.
- **Player bar:** the play button and the controls beside it sit in the middle of the bar instead of riding up to its top edge.
- **Mac and iPhone downloads:** they're built on machines GitHub can actually provide; 1.5.1 to 1.5.3 were missing them at first.

**New in 1.5.3**
- **Easier to read:** panels start 85% solid instead of see-through, and dialogs, menus and messages are always solid, whatever the opacity setting.
- **One way to find songs on every device:** computers and phones now share the same rules for finding a playable stream. When YouTube is turning lookups away, a song that can't play says so in under a second, songs that SoundCloud has start in about 2 seconds, and the message points to Play with my YouTube sign-in.

**Fixed in 1.5.3**
- **YouTube sign-in:** the file Uriel gives yt-dlp now holds only YouTube's cookies, not the rest of your Google account's.
- **Music folders:** rescanning your music no longer leaves old folder watchers running in the background.

**New in 1.5.2**
- **The app icon changes too:** picking an icon in Settings → Theme → App icon now changes Uriel's own icon, not just the Home button: the phone's home-screen icon (one of the 12 styles; Android and iPhone can't use your own picture there) and, on computers, the window, taskbar and Dock icon (your own picture works too). iPhone shows a short "You have changed the icon" message; that's iOS.

**Fixed in 1.5.2**
- **Buttons are one size:** buttons in Settings no longer mix two sizes, and labels don't wrap or sit cramped inside them.
- **Toggles:** no thin coloured ring around the switch when it's on.
- **Sync:** linking devices no longer tries PeerJS's old relay servers, which no longer exist and filled the log with errors.

**New in 1.5.1**
- **Play with your YouTube sign-in** (computers): when YouTube answers "Sign in to confirm you're not a bot" and songs won't play, turn on Settings → Integrations → YouTube → Play with my YouTube sign-in. Your sign-in stays on this computer; a spare Google account is the safer choice, since YouTube can limit accounts used this way.
- **New themes:** 13 presets in Settings → Theme, with Halloween Glow as the default.
- **Finds yt-dlp and ffmpeg** you already have (package managers, Muriel's old folder) instead of downloading them again.

**Fixed in 1.5.1**
- **Songs that won't play fail in seconds, not half a minute:** while YouTube is blocking lookups, Uriel stops retrying it and goes straight to SoundCloud.
- **Smoother animations** when switching pages and opening dialogs: far fewer GPU layers, no blur on closed dialogs.
- **The search bar** is no longer covered by messages or the update banner, and doesn't run under the YouTube / SoundCloud buttons in narrow windows.
- **The player bar** fits narrow windows; the volume no longer runs off the edge.
- **Faster start:** parts of the app load only when first needed.

**New in 1.5.0**
- **Uriel:** a new name and its own app. On computers, the first start brings over your Muriel playlists, favorites, settings, library and offline songs (Muriel itself is left as it is). Phones start fresh.
- **Finds the music already on your device:** the Music and Downloads folders on computers (and keeps watching them), the phone's music library on Android, and Uriel's folder in the Files app on iPhone. Songs play from where they are, nothing is copied, and removing one from My files never deletes the file. Settings → Storage → Music on this device.
- **"Available offline" mark:** a small arrow before the artist on every song that plays without internet (local files, downloads and songs kept from playing them).
- **Each app shows what works on it:** phones no longer show computer-only settings (visualizers, output device, Discord, plugins, keyboard shortcuts and more), and the Windows media-key option shows on Windows only.

**Updating from 1.4.0**
- **Computers:** install Uriel; your Muriel library comes over on its first start. The 1.4.0 update button opens this page instead of installing, because the files have new names.
- **Android:** install `Uriel.apk` as a new app, then uninstall the old one if you like.
