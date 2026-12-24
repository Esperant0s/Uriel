'use strict';

// sync-core.js: the relay server (TURN) from Settings → Sync, for devices on networks that block direct
// connections. What the form takes, what a linked device may send, which relay wins, and what WebRTC gets.
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../shared/sync-core.js');

const STUN = [{ urls: ['stun:stun.l.google.com:19302'] }];
const relay = (t, extra = {}) => ({ urls: ['turn:relay.example.com:3478'], username: 'me', credential: 'pw', t, ...extra });

test('a relay address can be typed with or without turn:', () => {
  assert.equal(C.relayUrl('turn:relay.example.com:3478'), 'turn:relay.example.com:3478');
  assert.equal(C.relayUrl('relay.example.com'), 'turn:relay.example.com');
  assert.equal(C.relayUrl('relay.example.com:3478'), 'turn:relay.example.com:3478');
  assert.equal(C.relayUrl('localhost:3478'), 'turn:localhost:3478');
  assert.equal(C.relayUrl('203.0.113.7:3478'), 'turn:203.0.113.7:3478');
  assert.equal(C.relayUrl('[2001:db8::1]:3478'), 'turn:[2001:db8::1]:3478');
  assert.equal(C.relayUrl('TURNS:relay.example.com:5349?transport=tcp'), 'turns:relay.example.com:5349?transport=tcp');
  assert.equal(C.relayUrl('turn://relay.example.com:3478'), 'turn:relay.example.com:3478', 'turn:// is a common slip');
  assert.equal(C.relayUrl('  turn:relay.example.com  '), 'turn:relay.example.com');
});

test('anything that isn\'t a TURN address is turned away', () => {
  for (const bad of ['', ' ', 'stun:stun.l.google.com:19302', 'https://relay.example.com', 'turn:', 'turn:relay.example.com:0',
    'turn:relay.example.com:70000', 'turn:relay.example.com:3478?transport=sctp', 'turn:rel ay.example.com', 'turn:-bad.example.com',
    'turn:relay.example.com/path', 'turn:user@relay.example.com', 'javascript:alert(1)', null, undefined]) {
    assert.equal(C.relayUrl(bad), null, String(bad));
  }
});

test('the form: addresses, a username and a password', () => {
  const ok = C.parseRelay('relay.example.com:3478, turns:relay.example.com:5349\nrelay.example.com:3478', ' me ', 'p w', 42);
  assert.deepEqual(ok, { relay: { urls: ['turn:relay.example.com:3478', 'turns:relay.example.com:5349'], username: 'me', credential: 'p w', t: 42 } });
  assert.match(C.parseRelay('', 'me', 'pw', 1).error, /address/);
  assert.match(C.parseRelay('stun:stun.example.com', 'me', 'pw', 1).error, /isn't a relay address/);
  assert.doesNotMatch(C.parseRelay('my-secret-host:99999', 'me', 'pw', 1).error, /my-secret-host/, 'what was typed never goes to the translator');
  assert.match(C.parseRelay('relay.example.com', '', 'pw', 1).error, /username and password/, 'browsers refuse a TURN server without both');
  assert.match(C.parseRelay('relay.example.com', 'me', '', 1).error, /username and password/);
  assert.match(C.parseRelay('relay.example.com', 'me', 'line\nbreak', 1).error, /username and password/);
  assert.match(C.parseRelay('a.example.com b.example.com c.example.com d.example.com e.example.com', 'me', 'pw', 1).error, /up to 4/);
});

test('only a well-formed relay is kept from storage or from a linked device', () => {
  assert.deepEqual(C.cleanRelay(relay(5)), relay(5));
  assert.deepEqual(C.cleanRelay({ urls: [], t: 9 }), { urls: [], username: '', credential: '', t: 9 }, 'a removed relay');
  for (const bad of [null, 'turn:x', {}, relay('5'), relay(5, { urls: 'turn:relay.example.com' }), relay(5, { urls: ['stun:stun.example.com'] }),
    relay(5, { urls: ['relay.example.com'] }), relay(5, { username: '' }), relay(5, { credential: 7 }), relay(-1), relay(Infinity),
    relay(5, { urls: Array(5).fill(0).map((_, i) => `turn:r${i}.example.com`) })]) {
    assert.equal(C.cleanRelay(bad), null, JSON.stringify(bad));
  }
  // nothing else a device sends comes along
  assert.deepEqual(Object.keys(C.cleanRelay(relay(5, { iceTransportPolicy: 'relay', extra: 1 }))).sort(), ['credential', 't', 'urls', 'username']);
});

test('the relay set last wins on every device, a removal too', () => {
  const a = relay(10);
  const b = relay(20, { urls: ['turn:other.example.com:3478'] });
  assert.deepEqual(C.mergeRelay(a, b), { value: b, changed: true });
  assert.deepEqual(C.mergeRelay(b, a), { value: b, changed: false });
  assert.deepEqual(C.mergeRelay(null, a), { value: a, changed: true });
  assert.deepEqual(C.mergeRelay(a, a), { value: a, changed: false });
  const removed = { urls: [], username: '', credential: '', t: 30 };
  assert.deepEqual(C.mergeRelay(b, removed), { value: removed, changed: true });
  assert.deepEqual(C.mergeRelay(removed, b), { value: removed, changed: false });
  // set on two devices at the same moment: both end up with the same one
  const x = relay(50, { username: 'x' }), y = relay(50, { username: 'y' });
  assert.deepEqual(C.mergeRelay(x, y).value, C.mergeRelay(y, x).value);
  // something that isn't a relay changes nothing
  assert.deepEqual(C.mergeRelay(a, { urls: ['https://evil.example.com'], username: 'u', credential: 'p', t: 99 }), { value: a, changed: false });
  assert.deepEqual(C.mergeRelay(a, undefined), { value: a, changed: false });
});

test('WebRTC gets the STUN servers first and the relay after them', () => {
  assert.deepEqual(C.iceServers(null, STUN), STUN);
  assert.deepEqual(C.iceServers({ urls: [], t: 3 }, STUN), STUN);
  assert.deepEqual(C.iceServers(relay(3), STUN), [...STUN, { urls: ['turn:relay.example.com:3478'], username: 'me', credential: 'pw' }]);
  assert.deepEqual(C.iceServers(relay(3, { urls: ['stun:x.example.com'] }), STUN), STUN, 'a bad stored relay is left out');
  assert.notEqual(C.iceServers(null, STUN), STUN, 'a copy, so the caller can\'t change the defaults');
});
