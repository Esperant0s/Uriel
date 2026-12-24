'use strict';

// Shuffle mixes the queue itself (so the queue shows what plays next), leaves songs already played this session
// for last, and turning it off puts the old order back: app/playback.js started on its own (tools/app-part.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadAppPart, fakeAudio } = require('../tools/app-part');

const songs = () => ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, title: `Song ${id}`, artist: 'Band', platform: 'local' }));
const ids = (list) => list.map((t) => t.id);

function playback(state) {
  const audio = fakeAudio();
  const { part } = loadAppPart('playback', {
    // the fields playback reads, filled in on the test's own state
    state: Object.assign(state, { queue: [], queueIndex: -1, queueHistory: [], unshuffledQueue: null, history: [], loadToken: 0, vfx: {} }, { ...state }),
    el: { nativeAudio: audio },
    playback: { hls: null, albumRunId: 0, gaplessToken: -1 },
    // songs are the same when their ids are; the canonical id is the id, the key artist + title
    isSameTrack: (a, b) => !!a && !!b && a.id === b.id,
    getTrackCanonicalId: (t) => t.id,
    getTrackNormalizedKey: (artist, title) => `${artist}::${title}`.toLowerCase(),
    tokenUrl: (u) => u,
    sourceOverride: () => null,
    audioEngine: null,
  }, { scripts: ['playback-recovery.js'] });
  return { ...part, audio };
}

test('the playing song goes first and every other song follows once, in the same array', () => {
  const q = songs();
  const state = { queue: q, queueIndex: 3 };
  const p = playback(state);
  p.shuffleQueue();
  assert.equal(state.queue, q);
  assert.equal(state.queueIndex, 0);
  assert.equal(q[0].id, 'd');
  assert.deepEqual(ids(q).sort(), ['a', 'b', 'c', 'd', 'e', 'f']);
});

test('songs heard earlier this session come after the others; a song counts as heard the moment it starts', async () => {
  const state = { queue: [], queueIndex: -1 };
  const p = playback(state);
  const list = songs();
  // b and c play (from any queue): the player says they started
  for (const id of ['b', 'c']) {
    await p.playTrack(list.find((t) => t.id === id), [list.find((t) => t.id === id)], 0, 'queue');
    p.audio.dispatchEvent(new Event('playing'));
  }
  state.queue = songs();
  state.queueIndex = 0;
  p.shuffleQueue();
  assert.deepEqual(ids(state.queue.slice(4)).sort(), ['b', 'c']);
  // a song by the same artist and title from another source counts as the same song
  const [a, , c, d, e, f] = songs();
  state.queue = [a, c, d, e, f, { id: 'yt_other', title: 'Song b', artist: 'Band' }];
  state.queueIndex = 0;
  p.shuffleQueue();
  assert.deepEqual(ids(state.queue.slice(4)).sort(), ['c', 'yt_other']);
});

test('turning shuffle off puts the order back on the song playing, with added songs after', () => {
  const q = songs();
  const state = { queue: q, queueIndex: 2 };
  const p = playback(state);
  p.shuffleQueue();
  state.queueIndex = 3;
  const playing = q[3];
  q.push({ id: 'g' });
  const [removed] = q.splice(5, 1);
  p.unshuffleQueue();
  assert.deepEqual(ids(q), ['a', 'b', 'c', 'd', 'e', 'f', 'g'].filter((id) => id !== removed.id));
  assert.equal(q[state.queueIndex], playing);
  assert.equal(state.unshuffledQueue, null);
});

test('a song in the queue twice stays twice', () => {
  const q = songs();
  const state = { queue: q, queueIndex: 0 };
  const p = playback(state);
  p.shuffleQueue();
  q.push(q[2]);
  p.unshuffleQueue();
  assert.equal(q.length, 7);
  assert.deepEqual(ids(q.slice(0, 6)), ['a', 'b', 'c', 'd', 'e', 'f']);
});

test('Next follows the queue order with shuffle on, it does not pick at random', async () => {
  const state = { isShuffle: true, shuffleScope: 'all' };
  const p = playback(state);
  const list = songs();
  await p.playTrack(list[0], list, 0, 'playlist');
  const order = ids(state.queue);
  assert.equal(order[0], 'a', 'the tapped song first');
  const played = [state.currentTrack.id];
  for (let i = 0; i < 5; i++) { await p.playNext(); played.push(state.currentTrack.id); }
  assert.deepEqual(played, order);
});
