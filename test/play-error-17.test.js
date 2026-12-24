'use strict';

// #17: the first click on a song failed with "Could not play this song" and the log only said
// "Play error: [object DOMException]". The play() rejection now says which DOMException it was, our own
// interruptions (AbortError) are not failures, and anything else gets one fresh lookup first.
// app/playback.js is started on its own (tools/app-part.js) and its play() made to fail.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadAppPart, fakeAudio } = require('../tools/app-part');

const main = fs.readFileSync(path.join(__dirname, '..', 'desktop/main.js'), 'utf8');

function domError(name, message) {
  const e = new Error(message);
  e.name = name;
  return e;
}

// playback with the player's play() failing; what it logs, retries and shows is recorded
function failingPlay(failWith, audioState = {}) {
  const audio = Object.assign(fakeAudio(), { failWith, src: 'https://rr3---sn.googlevideo.com/videoplayback?x=1&sig=secret' }, audioState);
  const state = { queue: [], queueIndex: -1, queueHistory: [], history: [], loadToken: 7, vfx: {}, trackLoading: true, currentTrack: { id: 'abcdefghijk', title: 'Song', artist: 'Band', url: 'https://www.youtube.com/watch?v=abcdefghijk' } };
  const seen = { appLog: [], console: [], buttons: [], toasts: 0 };
  const { part } = loadAppPart('playback', {
    state, el: { nativeAudio: audio }, playback: { hls: null, gaplessToken: -1 }, audioEngine: null,
    updatePlayPauseButton: (playing, loading) => seen.buttons.push([playing, loading]),
    showToast: (msg) => { seen.toasts++; seen.toast = msg; },
    getTrackCanonicalId: (t) => t.id, getTrackNormalizedKey: () => '',
  }, { scripts: ['playback-recovery.js'], window: { __riffLogError: (level, line) => seen.appLog.push([level, line]) } });
  return { part, state, audio, seen };
}

// `meanwhile` runs while play() is still under way, before it fails
async function run(t, failWith, audioState, meanwhile) {
  const f = failingPlay(failWith, audioState);
  const play = f.audio.play;
  f.audio.play = () => { if (meanwhile) meanwhile(f); return play(); };
  const warn = t.mock.method(console, 'warn', (line) => { f.seen.console.push(String(line)); });
  await f.part.playSmooth();
  await new Promise((r) => setTimeout(r, 10));
  warn.mock.restore();
  return f;
}

test('a play() rejection is logged with its name, message and the element state, also to the app log', async (t) => {
  const { seen } = await run(t, domError('NotSupportedError', 'Failed to load because no supported source was found.'), { error: { code: 4, message: 'Format error' }, networkState: 3 });
  const line = seen.console[0];
  assert.match(line, /^Play error: NotSupportedError: Failed to load because no supported source was found\./);
  assert.match(line, /mediaError=4 Format error readyState=0 networkState=3 paused=true src=rr3---sn\.googlevideo\.com \| load=7/);
  assert.doesNotMatch(line, /videoplayback|secret/, 'only the host, not the signed URL');
  assert.deepEqual(seen.appLog, [['WARN', line]]);
});

test('no source and no error still log cleanly', async (t) => {
  const { seen } = await run(t, null, { src: '' });
  assert.match(seen.console[0], /^Play error: no details \| mediaError=none .*src=\(none\)/);
});

test('our own interruptions and a load that was replaced meanwhile are not failures', async (t) => {
  const aborted = await run(t, domError('AbortError', 'The play() request was interrupted by a call to pause().'));
  assert.equal(aborted.seen.console.length, 1, 'logged, nothing more');
  assert.deepEqual(aborted.seen.buttons.slice(1), [], 'the button is left alone');
  assert.equal(aborted.state.isPlaying, true);

  // another song was started while this play() was failing
  const replaced = await run(t, domError('NotAllowedError', 'denied'), {}, (f) => { f.state.loadToken = 8; });
  assert.equal(replaced.seen.console.length, 1);
  assert.equal(replaced.state.isPlaying, true);

  // a media error: the element's own 'error' event deals with it
  const broken = await run(t, domError('NotSupportedError', 'no source'), { error: { code: 4 } });
  assert.equal(broken.seen.console.length, 1);
});

test('any other failure is looked up afresh once; with nothing left to try, the player shows paused, without a message', async (t) => {
  const retried = await run(t, domError('NotAllowedError', 'denied'));
  assert.ok(retried.seen.console.includes('Track playback: retrying with a fresh lookup'));

  // a song from the device has nothing to look up again
  const local = await run(t, domError('NotAllowedError', 'denied'), {}, (f) => { f.state.currentTrack.platform = 'local'; });
  assert.ok(!local.seen.console.includes('Track playback: retrying with a fresh lookup'));
  assert.equal(local.state.isPlaying, false);
  assert.equal(local.state.trackLoading, false);
  assert.deepEqual(local.seen.buttons.at(-1), [false, false]);
  assert.equal(local.seen.toasts, 0, 'no "could not play" message');
});

test('the window lets songs start without a fresh click', () => {
  assert.match(main, /autoplayPolicy:\s*'no-user-gesture-required'/);
});
