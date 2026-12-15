'use strict';

// The app's styles (shared/styles/<area>/NN-name.css), as one text in the order index.html loads them. The tests that look for a
// rule find it in whichever file it lives in now, and the ones that check a rule is gone check every file.
const fs = require('fs');
const path = require('path');

const shared = path.join(__dirname, '..', 'shared');

function cssFiles() {
  const html = fs.readFileSync(path.join(shared, 'index.html'), 'utf8');
  return [...html.matchAll(/<link rel="stylesheet" href="(styles\/[^"]+\.css)">/g)].map((m) => m[1]);
}

module.exports = function cssSource() {
  return cssFiles().map((f) => fs.readFileSync(path.join(shared, f), 'utf8')).join('\n');
};
module.exports.cssFiles = cssFiles;
