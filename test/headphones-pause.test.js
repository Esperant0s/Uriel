'use strict';

require('../tools/ts-require');

// mobile/audio-interruption.ts: on iPhone, a song that is playing pauses when headphones or a Bluetooth speaker go
// away (UrielAudioSessionPlugin reports the route change), instead of carrying on from the phone's speaker.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const path = require('path');

function setup({ platform = 'ios', isPlaying = true } = {}) {
  /** @type {Record<string, Function>} */
  const listeners = {};
  const fakeCore = {
    Capacitor: { getPlatform: () => platform },
    registerPlugin: () => ({ addListener: (name, cb) => { listeners[name] = cb; return Promise.resolve({ remove() {} }); } }),
  };
  const origLoad = Module._load;
  Module._load = function (request, ...rest) { return request === '@capacitor/core' ? fakeCore : origLoad.call(this, request, ...rest); };
  const file = path.join(__dirname, '../mobile/audio-interruption.ts');
  delete require.cache[file];
  const audio = new EventTarget();
  audio.paused = !isPlaying;
  audio.ended = false;
  const state = { isPlaying, pausedByUser: false, currentTrack: { id: 'x' } };
  let toggles = 0;
  global.window = new EventTarget();
  window.UrielCore = { state, audio, togglePlay: () => { toggles++; state.isPlaying = !state.isPlaying; } };
  try { require(file)(); } finally { Module._load = origLoad; }
  return { listeners, state, toggles: () => toggles };
}

test('pauses when headphones or a Bluetooth speaker go away', () => {
  const { listeners, state, toggles } = setup();
  assert.strictEqual(typeof listeners.route, 'function');
  listeners.route({ reason: 'deviceGone' });
  assert.strictEqual(toggles(), 1);
  assert.strictEqual(state.isPlaying, false);
});

test('a paused song stays paused, and other route changes are ignored', () => {
  const paused = setup({ isPlaying: false });
  paused.listeners.route({ reason: 'deviceGone' });
  assert.strictEqual(paused.toggles(), 0);
  const playing = setup();
  playing.listeners.route({});
  playing.listeners.route();
  assert.strictEqual(playing.toggles(), 0);
});

test('nothing is listened to outside the iPhone app', () => {
  const { listeners } = setup({ platform: 'android' });
  assert.strictEqual(listeners.route, undefined);
});
