'use strict';

// Smart shuffle's pieces are where the app looks for them: the core loads before its app part on both builds,
// shuffling announces itself so suggestions are spread again, and the shuffle button goes off, shuffle, smart.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the core is loaded before the app part, and the phone build copies it', () => {
  const html = read('shared/index.html');
  const core = html.indexOf('<script src="smart-shuffle-core.js"></script>');
  const part = html.indexOf('<script src="app/smartShuffle.js"></script>');
  assert.ok(core > 0 && part > core);
  assert.ok(part < html.indexOf('<script src="app/playerBar.js"></script>'));
  assert.match(read('mobile/build.mjs'), /'smart-shuffle-core\.js'/);
});

test('shuffling the queue tells smart shuffle, and turning shuffle off takes the suggestions out first', () => {
  const playback = read('shared/app/playback.js');
  const shuffle = playback.slice(playback.indexOf('  function shuffleQueue() {'), playback.indexOf('  // Play next a few times'));
  assert.match(shuffle, /dispatchEvent\(new Event\('uriel:queue-shuffled'\)\)/);
  const bar = read('shared/app/playerBar.js');
  assert.match(bar, /else \{ smartShuffle\.removeSuggestions\(\); unshuffleQueue\(\); \}/);
});

test('the shuffle button goes off, shuffle, smart shuffle, off', () => {
  const bar = read('shared/app/playerBar.js');
  const cycle = bar.slice(bar.indexOf('  function cycleShuffle('), bar.indexOf('  if (el.btnShuffle) el.btnShuffle.addEventListener', bar.indexOf('  function cycleShuffle(')));
  const setSmart = [];
  const state = { isShuffle: false, smartShuffle: false, queueInOrder: false };
  const run = new Function('state', 'smartShuffle', 'setShuffle', `${cycle}; return cycleShuffle;`)(
    state,
    { setSmart: (on) => { state.smartShuffle = on; setSmart.push(on); } },
    (on) => { state.isShuffle = on; },
  );
  const seen = [];
  for (let i = 0; i < 4; i++) { run(); seen.push(`${state.isShuffle ? 'shuffle' : 'off'}${state.isShuffle && state.smartShuffle ? '+smart' : ''}`); }
  assert.deepEqual(seen, ['shuffle', 'shuffle+smart', 'off', 'shuffle']);
});
