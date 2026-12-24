// iPhone: play again once another app's sound is over (#26). A call, Siri or a video in another app pauses
// Uriel; iOS then says when it's done and whether to start again, but by then Uriel sits paused in the
// background and WebKit didn't start the song again. The app (UrielAudioSessionPlugin in
// ios/App/App/AppDelegate.swift) passes on the start and end of each interruption, and this plays the song
// again when it was playing and nobody paused it meanwhile. It also pauses when headphones or a Bluetooth speaker
// go away.
import { Capacitor, registerPlugin } from '@capacitor/core';
import nowPlayingModule = require('../shared/now-playing');
const { wasPlayingAtInterruption, resumeAfterInterruption } = nowPlayingModule;

// what iOS says about another app's sound (UrielAudioSessionPlugin)
interface Interruption { type?: 'began' | 'ended'; shouldResume?: boolean }
// and about the output: 'deviceGone' when headphones or a Bluetooth speaker went away
interface RouteChange { reason?: 'deviceGone' }

function audioInterruption(): void {
  if (Capacitor.getPlatform() !== 'ios') return;
  const plugin = registerPlugin<{ addListener: AddListener<{ interruption: Interruption; route: RouteChange }> }>('UrielAudioSession');
  const core = () => window.UrielCore;
  let lastPlayingAt = 0;
  let wasPlaying = false;

  function hook() {
    const c = core();
    if (!c || !c.audio) return;
    const a = c.audio;
    const heard = () => { if (!a.paused) lastPlayingAt = Date.now(); };
    ['playing', 'timeupdate'].forEach((ev) => a.addEventListener(ev, heard));
    plugin.addListener('interruption', ({ type, shouldResume }: Interruption = {}) => {
      if (type === 'began') {
        wasPlaying = wasPlayingAtInterruption({ paused: a.paused, ended: a.ended, pausedByUser: !!c.state.pausedByUser, lastPlayingAt, now: Date.now() });
        return;
      }
      if (type !== 'ended') return;
      // the song plays through the effects chain, whose audio context the interruption left 'interrupted': start
      // it again first, or a play (ours or the lock screen's) stays silent until the app is opened (#26)
      if (c.resumeAudio) c.resumeAudio();
      const resume = resumeAfterInterruption({ wasPlaying, shouldResume: !!shouldResume, pausedByUser: !!c.state.pausedByUser, paused: a.paused, ended: a.ended, hasTrack: !!c.state.currentTrack });
      wasPlaying = false;
      if (!resume) return;
      // the 'pause' iOS caused left state.isPlaying false, so this is a play, not a pause
      if (c.state.isPlaying) a.play().catch(() => {});
      else c.togglePlay();
    });
    // headphones or a Bluetooth speaker went away while playing: pause, like Android's "becoming noisy" does,
    // instead of carrying on out loud from the phone's speaker (riff-muriel #32)
    plugin.addListener('route', ({ reason }: RouteChange = {}) => {
      if (reason === 'deviceGone' && c.state.isPlaying) c.togglePlay();
    });
  }
  if (window.UrielCore) hook(); else window.addEventListener('uriel:ready', hook, { once: true });
}

export = audioInterruption;
