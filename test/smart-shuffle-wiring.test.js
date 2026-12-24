'use strict';

// Smart shuffle's pieces are where the app looks for them: the core loads before its app part on both builds,
// shuffling announces itself so suggestions are spread again, and the shuffle button goes off, shuffle, smart.
// The app's parts are started on their own (tools/app-part.js) and checked by what they do.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadAppPart, fakeAudio, FakeElement } = require('../tools/app-part');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the core is loaded before the app part, and the phone build copies it', () => {
  const html = read('shared/index.html');
  const core = html.indexOf('<script src="smart-shuffle-core.js"></script>');
  const part = html.indexOf('<script src="app/smartShuffle.js"></script>');
  assert.ok(core > 0 && part > core);
  assert.ok(part < html.indexOf('<script src="app/playerBar.js"></script>'));
  assert.match(read('mobile/build.mjs'), /'smart-shuffle-core\.js'/);
});

test('shuffling the queue tells smart shuffle, so it spreads its suggestions again', () => {
  const state = { queue: ['a', 'b', 'c'].map((id) => ({ id })), queueIndex: 0, queueHistory: [], unshuffledQueue: null, history: [], vfx: {} };
  const { part, window } = loadAppPart('playback', { state, el: { nativeAudio: fakeAudio() }, playback: { hls: null }, getTrackCanonicalId: (t) => t.id, getTrackNormalizedKey: () => '' }, { scripts: ['playback-recovery.js'] });
  let told = 0;
  window.addEventListener('uriel:queue-shuffled', () => { told++; });
  part.shuffleQueue();
  assert.equal(told, 1);
});

// the player bar, with smart shuffle and the queue's own steps recorded in order
function playerBar(state) {
  const calls = [];
  const el = { btnShuffle: new FakeElement('button', 'btn-shuffle') };
  const { part } = loadAppPart('playerBar', {
    state, el,
    smartShuffle: { setSmart: (on) => { state.smartShuffle = on; calls.push(`smart:${on}`); }, removeSuggestions: () => calls.push('remove-suggestions'), syncButtons() {} },
    shuffleQueue: () => calls.push('shuffle'),
    unshuffleQueue: () => calls.push('unshuffle'),
  });
  return { ...part, calls, el };
}

test('turning shuffle off takes the suggestions out before the queue goes back to its order', () => {
  const state = { isShuffle: true, smartShuffle: true, queueInOrder: false };
  const bar = playerBar(state);
  bar.cycleShuffle();
  assert.equal(state.isShuffle, false);
  assert.deepEqual(bar.calls, ['smart:false', 'remove-suggestions', 'unshuffle']);
});

test('the shuffle button goes off, shuffle, smart shuffle, off', () => {
  const state = { isShuffle: false, smartShuffle: false, queueInOrder: false };
  const bar = playerBar(state);
  const seen = [];
  for (let i = 0; i < 4; i++) {
    bar.el.btnShuffle.click();
    seen.push(`${state.isShuffle ? 'shuffle' : 'off'}${state.isShuffle && state.smartShuffle ? '+smart' : ''}`);
  }
  assert.deepEqual(seen, ['shuffle', 'shuffle+smart', 'off', 'shuffle']);
  assert.equal(bar.el.btnShuffle.classList.contains('active'), true, 'lit while shuffle is on');
});
