const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ytFast = require('../shared/yt-fast');
const serverSource = require('../tools/server-source');

test('fast lookup picks plain-link audio formats, Opus first', () => {
  const player = { streamingData: { adaptiveFormats: [
    { itag: 137, mimeType: 'video/mp4', url: 'v' },
    { itag: 140, mimeType: 'audio/mp4; codecs="mp4a.40.2"', url: 'a140' },
    { itag: 251, mimeType: 'audio/webm; codecs="opus"', url: 'a251' },
    { itag: 250, mimeType: 'audio/webm; codecs="opus"', signatureCipher: 's=...' },
  ] } };
  assert.deepEqual(ytFast.pickFormats(player).map((f) => f.itag), [251, 140]);
  assert.deepEqual(ytFast.pickFormats(null), []);
});

test('video ids come from links and bare ids only', () => {
  assert.equal(ytFast.videoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=x'), 'dQw4w9WgXcQ');
  assert.equal(ytFast.videoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(ytFast.videoId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(ytFast.videoId('soundcloud:123'), null);
});

test('song start, the next song and other uploads try the fast way before yt-dlp', () => {
  const stream = serverSource('stream');
  const order = (list) => list.map((name) => stream.indexOf(name, stream.indexOf('const DESKTOP_STRATEGIES')));
  // the resolver's computer strategies, in this order
  const [fast, ytDlp, other, sc] = order(["name: 'fast'", "name: 'ytDlp'", "name: 'otherUploads'", "name: 'soundcloud'"]);
  assert.ok(fast > 0 && fast < ytDlp && ytDlp < other && other < sc);
  // other uploads: the fast lookup before yt-dlp
  assert.ok(stream.indexOf('await fastYouTubeStream(alt, null)') < stream.indexOf("'stream-alternative'"));
  // the next song (prefetch) too: test/song-cache.test.js
});

test("YouTube's \"confirm you're not a bot\" is a block for the shared stream health, and a sign-in clears it", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uriel-ytfast-'));
  process.env.URIEL_DATA_DIR = path.join(tmp, 'data');
  test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const server = require('../shared/server');
  const { isStreamBlock, streamHealth } = server._test;
  assert.equal(isStreamBlock(new Error('ERROR: [youtube] sBzrzS1Ag_g: Sign in to confirm you’re not a bot.')), true);
  assert.equal(isStreamBlock(new Error("ERROR: [youtube] sBzrzS1Ag_g: Sign in to confirm you're not a bot")), true);
  assert.equal(isStreamBlock(new Error('ERROR: unable to download video data: HTTP Error 429: Too Many Requests')), true);
  assert.equal(isStreamBlock(new Error('ERROR: [youtube] x: Video unavailable')), false);
  // the stream resolver skips yt-dlp's YouTube tries while it's blocked (stream-resolver.test.js)
  assert.match(serverSource('stream'), /isBlocked: isStreamBlock/);

  streamHealth.block('youtube-ytdlp');
  assert.equal(streamHealth.blocked('youtube-ytdlp'), true);
  // a sign-in file that isn't there changes nothing
  server.setYtDlpCookies(path.join(tmp, 'missing.txt'));
  assert.equal(streamHealth.blocked('youtube-ytdlp'), true);
  // signing in lets yt-dlp try again at once
  const cookies = path.join(tmp, 'youtube-cookies.txt');
  fs.writeFileSync(cookies, '# Netscape HTTP Cookie File\n');
  server.setYtDlpCookies(cookies);
  assert.equal(streamHealth.blocked('youtube-ytdlp'), false);
  server.setYtDlpCookies(null);
});
