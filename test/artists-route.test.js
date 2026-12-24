'use strict';

// Artist pages (shared/routes/artists.js) with Deezer, Wikipedia, YouTube and YouTube Music faked: the page of the
// best-known artist of that name, its songs and bio, what is remembered, and the chooser's other artists.
const test = require('node:test');
const assert = require('node:assert/strict');
const createArtists = require('../shared/routes/artists');

function make(o = {}) {
  const calls = { json: [], ytm: [], yt: [] };
  const albumCache = new Map();
  const artists = createArtists({
    YTM_ARTISTS_PARAMS: 'ARTISTS',
    directYoutubeSearch: async (q) => { calls.yt.push(q); return o.youtube || []; },
    getAlbumCache: (k) => albumCache.get(k) || null,
    setAlbumCache: (k, v) => albumCache.set(k, v),
    httpsJson: async (url) => { calls.json.push(url); return o.web ? o.web(url) : null; },
    trimCache: () => {},
    ytmRequest: async (endpoint, payload) => { calls.ytm.push([endpoint, payload]); if (o.ytm) return o.ytm(endpoint, payload); throw new Error('YouTube Music is not faked'); },
  });
  return { artists, calls };
}

const deezer = (url) => {
  if (url.startsWith('https://api.deezer.com/search/artist?q=Queen')) {
    return { data: [
      { name: 'Queen(Ares)', nb_fan: 900000, picture_xl: 'https://e-cdns.dz/ares.jpg', tracklist: 'https://api.deezer.com/artist/2/top' },
      { name: 'Queen', nb_fan: 5000000, picture_xl: 'https://e-cdns.dz/queen.jpg', tracklist: 'https://api.deezer.com/artist/1/top' },
      { name: 'queen', nb_fan: 12, tracklist: 'https://api.deezer.com/artist/3/top' },
    ] };
  }
  if (url === 'https://api.deezer.com/artist/1/top') {
    return { data: [
      { id: 11, title: 'Bohemian Rhapsody', duration: 354, artist: { name: 'Queen' }, album: { cover_medium: 'https://e-cdns.dz/opera.jpg' } },
      { id: 12, title: 'Intro', duration: 20, artist: { name: 'Queen' } },
      { id: 13, title: 'Live at Wembley full concert', duration: 300, artist: { name: 'Queen' } },
      { id: 14, title: 'Fat Bottomed Girls', duration: 256, artist: { name: 'Queen' }, explicit_lyrics: true },
    ] };
  }
  if (url.startsWith('https://en.wikipedia.org/api/rest_v1/page/summary/Queen')) return { type: 'standard', extract: 'Queen are a British rock band formed in London in 1970.' };
  return null;
};

test('by name, the page is the best-known artist of exactly that name, with its songs and bio', async () => {
  const { artists } = make({ web: deezer });
  const page = await artists.fetchArtistInfo('Queen');
  assert.equal(page.name, 'Queen');
  assert.equal(page.avatar, 'https://e-cdns.dz/queen.jpg');
  assert.equal(page.fans, 5000000);
  assert.equal(page.isVerified, true);
  assert.equal(page.bio, 'Queen are a British rock band formed in London in 1970.');
  // too short and not-a-song uploads are left out
  assert.deepEqual(page.tracks.map((t) => t.title), ['Bohemian Rhapsody', 'Fat Bottomed Girls']);
  const [song, explicit] = page.tracks;
  assert.equal(song.id, 'dz_11');
  assert.equal(song.searchQuery, 'Queen - Bohemian Rhapsody official audio');
  assert.equal(song.url, `https://www.youtube.com/results?search_query=${encodeURIComponent('Queen - Bohemian Rhapsody official audio')}`);
  assert.equal(explicit.isExplicit, true);
});

test('"VEVO", "Official" and " - Topic" are not part of the name', async () => {
  const { artists, calls } = make({ web: deezer });
  await artists.fetchArtistInfo('Queen - Topic');
  assert.match(calls.json[0], /search\/artist\?q=Queen$/);
});

test("a disambiguation page or one that never mentions the name is no bio; without Deezer's songs, YouTube's are used", async () => {
  const { artists, calls } = make({
    web: (url) => (url.includes('wikipedia') ? { type: 'disambiguation', extract: 'Nobody may refer to:' } : null),
    youtube: [{ id: 'aaaaaaaaaaa', title: 'Nobody - Song (Official Audio)', artist: 'Nobody', duration: 200, thumbnail: 'https://i.ytimg.com/a.jpg' }, { id: 'bbbbbbbbbbb', title: 'Nobody reaction', artist: 'Fan', duration: 200 }],
  });
  const page = await artists.fetchArtistInfo('Nobody');
  assert.equal(page.bio, '');
  assert.deepEqual(calls.yt, ['Nobody official audio']);
  assert.deepEqual(page.tracks.map((t) => t.id), ['aaaaaaaaaaa']);
  assert.equal(page.avatar, 'https://i.ytimg.com/a.jpg');
});

test('a page is remembered, and asked for twice at once it is looked up once; an empty one (offline) is not kept', async () => {
  const { artists, calls } = make({ web: deezer });
  const [a, b] = await Promise.all([artists.fetchArtistInfo('Queen'), artists.fetchArtistInfo('Queen')]);
  assert.equal(a, b);
  const asked = calls.json.length;
  await artists.fetchArtistInfo('Queen');
  assert.equal(calls.json.length, asked, 'from memory');

  const offline = make();
  await offline.artists.fetchArtistInfo('Queen');
  const first = offline.calls.json.length;
  await offline.artists.fetchArtistInfo('Queen');
  assert.ok(offline.calls.json.length > first, 'looked up again');
});

test("with the artist's channel, a channel YouTube Music can't open falls back to the page by name", async () => {
  const { artists, calls } = make({ web: deezer });
  const page = await artists.fetchArtistInfo('Queen', 'UCiMhD4jzUqG-IgPzUmmytRQ');
  assert.deepEqual(calls.ytm[0], ['browse', { browseId: 'UCiMhD4jzUqG-IgPzUmmytRQ' }]);
  assert.equal(page.name, 'Queen');
  // an id that is no channel is ignored, and so is a "video" that is no video id
  assert.equal(await artists.resolveArtistId('Queen', 'not-a-channel', 'nope'), '');
});

function call(artists, p, query) {
  return new Promise((resolve) => {
    const res = { writeHead(status) { res.status = status; }, end(body) { resolve({ status: res.status, body: JSON.parse(body) }); } };
    artists.routes.find((r) => r.path === p).handle({}, res, { query });
  });
}

test('/api/artist needs a name; /api/artist-matches lists the artists of exactly that name, and remembers them', async () => {
  const row = (id, name) => ({ musicResponsiveListItemRenderer: { navigationEndpoint: { browseEndpoint: { browseId: id } }, flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: name }] } } }] } });
  const { artists, calls } = make({ web: deezer, ytm: () => ({ contents: [row('UCaaaaaaaaaaaaaaaaaaaaaa', 'Queen'), row('UCbbbbbbbbbbbbbbbbbbbbbb', 'Queen Latifah'), row('UCcccccccccccccccccccccc', 'QUEEN')] }) });
  assert.deepEqual(await call(artists, '/api/artist', {}), { status: 400, body: { success: false, error: 'Missing artist name' } });
  const page = await call(artists, '/api/artist', { name: 'Queen' });
  assert.equal(page.body.artist.name, 'Queen');

  const matches = await call(artists, '/api/artist-matches', { name: 'Queen' });
  assert.equal(matches.body.success, true);
  assert.deepEqual(matches.body.artists.map((a) => a.id), ['UCaaaaaaaaaaaaaaaaaaaaaa', 'UCcccccccccccccccccccccc']);
  assert.deepEqual(calls.ytm[0], ['search', { query: 'Queen', params: 'ARTISTS' }]);
  await call(artists, '/api/artist-matches', { name: 'Queen' });
  assert.equal(calls.ytm.length, 1, 'from memory');
});
