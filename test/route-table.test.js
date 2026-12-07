const test = require('node:test');
const assert = require('node:assert');
const { createRouteTable } = require('../shared/route-table');

const h = () => {};

test('a path matches exactly, and a one-method route only that method', () => {
  const get = () => 'get';
  const t = createRouteTable([{ path: '/api/a', handle: h }, { path: '/api/b', method: 'POST', handle: get }]);
  assert.equal(t.find('/api/a', 'GET').handle, h);
  assert.equal(t.find('/api/a', 'POST').handle, h);
  assert.equal(t.find('/api/a/', 'GET'), null);
  assert.equal(t.find('/api/b', 'POST').handle, get);
  assert.equal(t.find('/api/b', 'GET'), null);
  assert.equal(t.find('/api/c', 'GET'), null);
});

test('a prefix route takes every path under it', () => {
  const t = createRouteTable([{ prefix: '/api/lastfm/', handle: h }]);
  assert.equal(t.find('/api/lastfm/status', 'GET').handle, h);
  assert.equal(t.find('/api/lastfm', 'GET'), null);
});

test('a table refuses a path twice, a path under a prefix, or a route without a handler', () => {
  assert.throws(() => createRouteTable([{ path: '/x', handle: h }, { path: '/x', handle: h }]), /twice/);
  assert.throws(() => createRouteTable([{ prefix: '/x/', handle: h }, { path: '/x/y', handle: h }]), /hidden/);
  assert.throws(() => createRouteTable([{ path: '/x', handle: undefined }]), /no handler/);
});

test('the server answers the routes it always has', () => {
  const server = require('../shared/server');
  const paths = server._test.routePaths();
  for (const p of ['/api/stream-info', '/api/download', '/api/lyrics', '/api/search', '/api/library', '/api/spotify-import', '/api/translate', '/api/trending', '/api/lastfm/', '/api/auto-backup', '/api/auto-backups', '/api/lyrics-words']) {
    assert.ok(paths.includes(p), p);
  }
  assert.equal(paths.length, 59);
});
