// @ts-check
// Editing the playing song: its title, artist and album everywhere the song is kept, and the YouTube video it plays
// from. Part of app.js, which calls this once as it starts.
window.UrielApp = window.UrielApp || {};
/** @param {UrielAppDeps} deps */
window.UrielApp.renameTrack = function ({ closeModal, el, openModal, playTrack, renderQueueView, saveLibrary, sendStateToServer, setSourceLink, showToast, sourceOverride, state, Tm, updateMediaSession, updateNowPlayingUI }) {
  const linkLabel = document.getElementById('rename-track-link-label');

  function openTrackRenameDialog() {
    const t = state.currentTrack;
    if (el.inputRenameTitle) el.inputRenameTitle.value = t?.title || '';
    if (el.inputRenameArtist) el.inputRenameArtist.value = t?.artist || '';
    if (el.inputRenameAlbum) el.inputRenameAlbum.value = t?.album || '';
    // a file on this device plays from itself
    const canLink = !!t && t.platform !== 'local';
    if (el.inputRenameLink) {
      el.inputRenameLink.hidden = !canLink;
      const override = canLink ? sourceOverride(t) : null;
      el.inputRenameLink.value = override ? override.url : '';
    }
    if (linkLabel) linkLabel.hidden = !canLink;
    if (el.renameTrackModal) openModal(el.renameTrackModal);
    if (el.inputRenameTitle) el.inputRenameTitle.focus();
  }

  if (el.btnEditCurrentTrack) el.btnEditCurrentTrack.addEventListener('click', openTrackRenameDialog);
  if (el.btnCancelRenameTrack) el.btnCancelRenameTrack.addEventListener('click', () => closeModal(el.renameTrackModal));

  if (el.btnConfirmRenameTrack) {
    el.btnConfirmRenameTrack.addEventListener('click', () => {
      const track = state.currentTrack;
      if (!track) { closeModal(el.renameTrackModal); return; }
      const newTitle = el.inputRenameTitle ? el.inputRenameTitle.value.trim() || 'Untitled song' : 'Untitled song';
      const newArtist = el.inputRenameArtist ? el.inputRenameArtist.value.trim() || 'Unknown artist' : 'Unknown artist';
      const newAlbum = el.inputRenameAlbum ? el.inputRenameAlbum.value.trim() : '';

      // the link first: a wrong one keeps the dialog open to fix it
      let relink = false;
      if (el.inputRenameLink && !el.inputRenameLink.hidden) {
        const link = el.inputRenameLink.value.trim();
        const before = sourceOverride(track);
        if (link !== (before ? before.url : '')) {
          if (!setSourceLink(track, link)) { showToast(Tm('That isn\'t a YouTube link'), 'error'); el.inputRenameLink.focus(); return; }
          relink = true;
        }
      }

      // the artist's channel stays with the artist it came with, not with a name typed over it
      const artistChanged = track.artist !== newArtist;
      const id = track.id;
      const apply = (/** @type {UrielTrack} */ t) => {
        t.title = newTitle;
        t.artist = newArtist;
        if (newAlbum) t.album = newAlbum; else delete t.album;
        if (artistChanged) delete t.artistId;
      };
      apply(track);
      updateNowPlayingUI(track);

      const updateArr = (/** @type {UrielTrack[]} */ arr) => {
        let updated = false;
        arr.forEach((/** @type {UrielTrack} */ t) => {
          if (t !== track && t.id === id) { apply(t); updated = true; }
        });
        return updated || arr.includes(track);
      };

      if (updateArr(state.history)) saveLibrary('history');
      if (updateArr(state.favorites)) saveLibrary('favorites');
      if (state.playlists.some((/** @type {UrielPlaylist} */ pl) => updateArr(pl.tracks))) saveLibrary('playlists');
      // the sorted lists are kept per list
      window.dispatchEvent(new Event('uriel:library'));
      if (updateArr(state.queue)) renderQueueView();

      sendStateToServer();
      updateMediaSession();

      if (el.renameTrackModal) closeModal(el.renameTrackModal);
      showToast(Tm('Song info updated'), 'info');
      // a new video to play from: it starts now
      if (relink) playTrack(track);
    });
  }
};
