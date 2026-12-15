'use strict';

// server.js, the route modules split out of it (shared/routes/) and the library's state (library-state.js), as one
// text, like app-source.js does for the app. The tests that look for a line in the server's code find it wherever
// it lives now. Pass a module's name ('stream') for that one file alone, when a test compares where things are in it.
const fs = require('fs');
const path = require('path');

const shared = path.join(__dirname, '..', 'shared');

module.exports = function serverSource(/** @type {string | undefined} */ only) {
  if (only) return fs.readFileSync(path.join(shared, 'routes', `${only}.js`), 'utf8');
  const parts = fs.readdirSync(path.join(shared, 'routes')).filter((f) => f.endsWith('.js')).sort();
  return [path.join(shared, 'server.js'), path.join(shared, 'library-state.js'), ...parts.map((f) => path.join(shared, 'routes', f))]
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');
};
