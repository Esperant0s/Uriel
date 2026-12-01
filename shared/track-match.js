// @ts-check
// Picks the search result that is the same recording as an imported song (Spotify, Yandex, link imports).
// Used by app.js (browser global) and tests (CommonJS). #18: matching on title words alone took songs of
// other artists with the same title, so the artist now has to match too.

// words that make an upload a different version of the song, unless the imported title has them as well
const MATCH_VERSION_WORDS = ['remix', 'sped up', 'speed up', 'slowed', 'nightcore', 'reverb', '8d', 'bass boosted', 'bass boost',
  'cover', 'flip', 'mashup', 'instrumental', 'karaoke', 'loop', 'bootleg', 'live', 'acoustic', 'tribute', 'piano version',
  'reaction', 'tutorial', 'lesson', 'chords', 'drum cover', 'guitar cover', 'lyrics translation', '1 hour', '10 hours',
  // acoustic and no-vocals versions, and karaoke tracks "originally performed by" the artist
  'stripped', 'unplugged', 'piano', 'lofi', 'lo fi', 'inst', 'backing track', 'no vocals', 'without vocals', 'off vocal',
  'acapella', 'a cappella', 'orchestral', 'music box', 'lullaby', 'type beat', 'mash up', 'medley',
  'originally performed', 'in the style of', 'made famous',
  // fan edits: "Song (But It's Even More Over Produced)", "A Minecraft Reenactment", game and anime music videos
  'but it s', 'but its', 'over produced', 'reenactment', 'reacts', 'gmv', 'amv'];
// words in an act's name that say it plays other people's songs (a "Piano Dreamers" upload of "Yellow")
const COVER_ACT_WORDS = ['piano', 'acoustic', 'karaoke', 'instrumental', 'instrumentals', 'lullaby', 'lullabies', 'rockabye baby',
  'guitar', 'cover', 'covers', 'tribute', 'orchestra', 'string quartet', 'music box', 'lofi', 'lo fi', 'cello', 'violin', 'choir',
  'acapella', 'a cappella', '8 bit', 'chiptune'];
// bracketed bits of a YouTube title that say nothing about the recording
const NOISE_WORDS = 'official|video|music|audio|lyrics?|lyric video|visuali[sz]er|hd|hq|4k|mv|m\\/v|remaster(ed)?(\\s+\\d{4})?|\\d{4}\\s+remaster(ed)?|explicit|clean|color coded|full song';
const NOISE = new RegExp(`\\b(${NOISE_WORDS})\\b`, 'g');
// "(from the film …)" only inside brackets: in a title, "from" is a word ("Letter from America", "From Me to You")
// and "(Attack on Titan Original Soundtrack)": the soundtrack's name, not the song's ("(Twilight Soundtrack Version)" stays)
const BRACKET_NOISE = new RegExp(`\\b(${NOISE_WORDS}|from .*|.*\\b(soundtrack|ost)$)\\b`, 'g');

// Cyrillic spelled in Latin letters, so "Кино" on Spotify meets "Kino" on YouTube
/** @type {Record<string, string>} */
const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', і: 'i', ї: 'yi', є: 'ye', ґ: 'g' };

/** @param {unknown} s */
function matchNorm(s) {
  return String(s || '').toLowerCase()
    .replace(/[а-яёіїєґ]/g, (c) => CYR[c])
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ').trim();
}

// "Artist A, Artist B & C feat. D" -> ['artist a', 'artist b', 'c', 'd']
/** @param {unknown} artist */
function splitArtists(artist) {
  return String(artist || '')
    .replace(/\s+-\s+topic\s*$/i, '')
    .split(/\s*(?:,|;|\/|&|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\bx\b|\bvs\.?)\s*/i)
    .map((a) => matchNorm(a.replace(/vevo$/i, '').replace(/\bofficial\b/i, '').replace(/\$/g, 's')))
    .filter(Boolean);
}

// Spotify's " - Remastered 2011", " - From "8 Mile" Soundtrack", " - Radio Edit" endings, which the uploads leave out
const TAIL_NOISE = /\b(\d{4} )?remaster(ed)?( \d{4})?( version)?|\b(radio|single|album) (edit|version)|\b(mono|stereo)( version)?|\bbonus track|\boriginal mix|\bedit\b/g;
/** @param {unknown} title */
function dropTail(title) {
  const parts = String(title || '').split(/\s[-–—]\s/);
  // "From …" only when it names a film or show: "The Beatles - From Me to You" is a song
  const noise = (/** @type {string} */ x) => /^from\s+["“']|^from\b.*\b(soundtrack|motion picture|film|movie|series|musical)\b|\b(original )?soundtrack$|\bost$/i.test(x.trim())
    || !matchNorm(x).replace(TAIL_NOISE, '').trim();
  while (parts.length > 1 && noise(parts[parts.length - 1])) parts.pop();
  return parts.join(' - ');
}

// Names written down as their consonants, in Latin or Arabic letters, so "Umm Kulthum", "Om Kolthoum" and
// "ام كلثوم" come out the same. Vowels, h, w and y are the parts transliterations disagree on.
/** @type {Record<string, string>} */
const ARABIC = { ب: 'b', ت: 't', ث: 't', ج: 'j', خ: 'k', د: 'd', ذ: 'd', ر: 'r', ز: 'z', س: 's', ش: 's', ص: 's', ض: 'd', ط: 't', ظ: 'z', غ: 'g', ف: 'f', ق: 'k', ك: 'k', ل: 'l', م: 'm', ن: 'n' };
/** @param {unknown} s */
function skeleton(s) {
  return matchNorm(s).replace(/[\u0600-\u06ff]/g, (c) => ARABIC[c] || '')
    .replace(/q/g, 'k').replace(/[^a-z0-9]|[aeiouyhw]/g, '').replace(/(.)\1+/g, '$1');
}
const isArabic = (/** @type {unknown} */ s) => /[\u0600-\u06ff]/.test(String(s || ''));
const isLatin = (/** @type {unknown} */ s) => !/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(String(s || ''));
// the same name in two spellings: short ones only count across scripts, where nothing else could match
/** @param {string} a @param {string} b */
function sameSkeleton(a, b) {
  const x = skeleton(a);
  return x === skeleton(b) && x.length >= (isArabic(a) !== isArabic(b) ? 3 : 5);
}

// credits that name no performer: the uploads of these songs are by whoever posted them
const NO_ARTIST = /^(various artists|unknown artist|.+ sound team)$/;
const realArtists = (/** @type {unknown} */ artist) => splitArtists(artist).filter((a) => !NO_ARTIST.test(a));

/** @param {unknown} t */
function stripFeat(t) {
  return String(t || '').replace(/[([]\s*(feat|ft|with)\.?\s[^)\]]*[)\]]/gi, ' ').replace(/\s(feat|ft)\.?\s.*$/i, ' ');
}

// the song title with the artist prefix, featured artists and "(Official Video)" style noise removed
/** @param {unknown} title @param {string[]} [artists] */
function cleanTitle(title, artists = []) {
  let t = stripFeat(dropTail(title));
  t = t.replace(/[([]([^)\]]*)[)\]]/g, (m, inner) => (matchNorm(inner).replace(BRACKET_NOISE, '').trim() ? ` ${inner} ` : ' '));
  // a title that is nothing but such words (Madonna's "Music") stays as it is
  const denoise = (/** @type {string} */ x) => matchNorm(x).replace(NOISE, ' ').replace(/\s+/g, ' ').trim() || matchNorm(x);
  let n = denoise(t);
  // "Artist - Title" uploads
  // split the title with its brackets already cleaned, so "(from Frozen)" and "(Official Video)" are gone here too
  const dash = t.split(/\s[-–—|]\s/);
  if (dash.length > 1) {
    const head = matchNorm(dash[0]);
    if (artists.some((a) => a && (head === a || head.includes(a) || a.includes(head)))) {
      n = denoise(dash.slice(1).join(' '));
    }
  }
  return n;
}

/** @param {unknown} s */
function tokens(s) { return new Set(matchNorm(s).split(' ').filter(Boolean)); }

/** @param {unknown} a @param {unknown} b */
function titleSimilarity(a, b) {
  const A = tokens(a); const B = tokens(b);
  if (!A.size || !B.size) return 0;
  const ca = [...A].join(''); const cb = [...B].join('');
  if (ca === cb) return 1;
  let hit = 0;
  A.forEach((t) => { if (B.has(t)) hit++; });
  // all of the wanted title's words present ("Yellow" in "Yellow (Live)") is close, but not exact
  const cover = hit / A.size;
  const jac = hit / Math.max(A.size, B.size);
  return Math.max(jac, cover * 0.85);
}

/** @param {string} text @param {string} word */
function hasWord(text, word) {
  return new RegExp(`(^| )${word.replace(/ /g, '[ -]?')}( |$)`).test(text);
}
/** @param {unknown} text */
function versionWords(text) {
  const n = matchNorm(text);
  return MATCH_VERSION_WORDS.filter((w) => hasWord(n, w));
}
/** @param {unknown} name */
function coverActWords(name) {
  const n = matchNorm(name);
  return COVER_ACT_WORDS.filter((w) => hasWord(n, w));
}

// "Yellow x Fix You", "Song A / Song B", "A + B", "A vs. B": two songs in one upload. Brackets and featured artists
// are left out ("(2011 Remaster / Mono)"), and so is an "Artist - " in front ("AC/DC - Thunderstruck").
const JOINED = /\s(?:x|\+|vs\.?)\s|\//i;
/** @param {unknown} title @param {string[]} artists */
function joinsSongs(title, artists) {
  let t = stripFeat(title).replace(/[([][^)\]]*[)\]]/g, ' ');
  const dash = t.split(/\s[-–—|]\s/);
  if (dash.length > 1) {
    const head = matchNorm(dash[0]);
    if (artists.some((a) => a && (head === a || head.includes(a) || a.includes(head)))) t = dash.slice(1).join(' - ');
  }
  return JOINED.test(t);
}

// how sure we are that the result is by (one of) the wanted artists: 0..1
/** @param {string[]} wanted @param {MatchSong} result */
function artistScore(wanted, result) {
  if (!wanted.length) return 0.5;
  const channel = splitArtists(result.artist || result.uploader || '');
  const compact = (/** @type {string} */ s) => s.replace(/^the /, '').replace(/ /g, '');
  let best = 0;
  for (const w of wanted) {
    for (const c of channel) {
      if (compact(c) === compact(w)) return 1;
      // "Sawano Hiroyuki" and "Hiroyuki Sawano"
      if (c.includes(' ') && c.split(' ').sort().join(' ') === w.split(' ').sort().join(' ')) return 1;
      const cc = compact(c); const cw = compact(w);
      // "Coldplay" vs "ColdplayVEVO"/"Coldplay Official" (already trimmed) or "Taylor Swift" vs "TaylorSwiftOfficial"
      // ...but not "Coldplay Tribute" or "Coldplay Karaoke"
      if (cw.length >= 4 && (cc.startsWith(cw) || cc.endsWith(cw)) && !versionWords(c).length) best = Math.max(best, 0.9);
      else if (sameSkeleton(w, c)) best = Math.max(best, 0.8);
      // "fin" on Spotify is "Fin Argus" on YouTube: the whole wanted name, then more
      else if (c.startsWith(w + ' ')) best = Math.max(best, 0.5);
    }
    // re-uploads named "Artist - Title" on someone else's channel
    const titleN = matchNorm(stripFeat(result.title || ''));
    const head = String(result.title || '').split(/\s[-–—|]\s/);
    if (head.length > 1 && splitArtists(head[0]).some((a) => compact(a) === compact(w))) best = Math.max(best, 0.8);
    else if (w.length >= 3 && hasWord(titleN, w)) best = Math.max(best, 0.6);
    // featured artists on the result's title
    if (w.length >= 3 && hasWord(matchNorm(result.title || ''), w)) best = Math.max(best, 0.6);
  }
  return best;
}

// sp: { title, artist, duration (s) }; results: search results { title, artist, duration }
/** @typedef {{ title?: string, artist?: string, uploader?: string, duration?: number }} MatchSong */
/** @param {MatchSong} sp @param {MatchSong} r */
function scoreCandidate(sp, r) {
  const wanted = realArtists(sp.artist);
  const wantTitle = cleanTitle(sp.title, wanted);
  const gotTitle = cleanTitle(r.title, wanted.concat(splitArtists(r.artist)));
  let tSim = titleSimilarity(wantTitle, gotTitle);
  if (tSim < 0.85 && sameSkeleton(wantTitle, gotTitle)) tSim = 0.85;
  const aSim = artistScore(wanted, r);
  const want = Number(sp.duration) || 0;
  const got = Number(r.duration) || 0;
  const dDiff = want && got ? Math.abs(want - got) : null;
  let score = tSim * 1.0 + aSim * 1.2;
  if (dDiff !== null) {
    if (dDiff <= 3) score += 0.4;
    else if (dDiff <= 10) score += 0.2;
    else if (dDiff > 30) score -= 0.5;
  }
  const wantVersions = new Set(versionWords(sp.title));
  const extra = versionWords(r.title).filter((w) => !wantVersions.has(w) && !hasWord(wantTitle, w));
  // a piano / acoustic / karaoke act, unless that is who was wanted
  const wantAct = new Set(coverActWords(sp.artist));
  extra.push(...coverActWords(r.artist || r.uploader || '').filter((w) => !wantAct.has(w)));
  // a mashup of the wanted song and another one
  if (!joinsSongs(sp.title, wanted) && joinsSongs(r.title, wanted.concat(splitArtists(r.artist || r.uploader)))) extra.push('mashup');
  if (extra.length) score -= 1.0;
  // missing a version the source has (wanted the remix, got the original)
  const missing = [...wantVersions].filter((w) => !hasWord(matchNorm(r.title), w));
  if (missing.length) score -= 0.5;
  // an official upload over a fan or lyrics one, when both are the song
  if (/\bofficial\b/i.test(String(r.title || ''))) score += 0.3;
  else if (/\blyrics?\b/i.test(String(r.title || ''))) score -= 0.3;
  const durationClose = dDiff !== null && dDiff <= 5;
  // an artist name in another script ("帆足圭吾" / "Keigo Hoashi"), which nothing else can match
  const otherScript = wanted.length > 0 && isLatin(sp.artist) !== isLatin(r.artist || r.uploader || '');
  const accept = !extra.length && tSim >= 0.5
    && (aSim >= 0.6 || (!wanted.length && tSim >= 0.8) || (aSim > 0 && durationClose && tSim >= 0.9)
      // game and film music is mostly uploaded by fans: the same title and the same length to the second or two
      // (a bare title credited to another artist is that artist's song: "Chippin' In" by the Edgerunners cast.
      // Fan uploads name the game: "[Okami] - Theme of the Celestials (HD)")
      || (tSim >= 0.85 && dDiff !== null && dDiff <= 2 && (aSim > 0 || otherScript || /[[(|]|\s[-–—]\s/.test(String(r.title || '')))));
  return { score, accept, tSim, aSim, dDiff };
}

/** @template {MatchSong} R @param {MatchSong} sp @param {R[] | null | undefined} results @returns {R | null} */
function pickBestMatch(sp, results) {
  let best = null;
  let bestScore = -Infinity;
  for (const r of results || []) {
    if (!r || !r.title) continue;
    const { score, accept } = scoreCandidate(sp, r);
    if (accept && score > bestScore) { best = r; bestScore = score; }
  }
  return best;
}

// search queries for an imported song, best first: main artist + clean title, then all artists + title
/** @param {MatchSong} sp */
function matchQueries(sp) {
  const artists = splitArtists(sp.artist);
  const title = String(stripFeat(dropTail(sp.title || ''))).trim();
  /** @type {string[]} */
  const out = [];
  const add = (/** @type {string} */ q) => { q = String(q || '').replace(/\s+/g, ' ').trim(); if (q && !out.includes(q)) out.push(q); };
  const main = String(sp.artist || '').split(/\s*(?:,|&|\bfeat\.?|\bft\.?)\s*/i)[0];
  add(/^various artists$/i.test(main.trim()) ? title : `${main} ${title}`);
  if (artists.length > 1) add(`${title} ${String(sp.artist || '')}`);
  return out;
}

// ---- Check matches (a playlist's songs that look like another version) ----

// karaoke uploads name whose song it is: "Yellow (Originally Performed by Coldplay)"
const PERFORMED_BY = /\b(?:originally performed by|in the style of|made famous by)\s+([^)\]]+)/i;

// the parts of a title that say which version it is: what's in brackets and after " - " ("Acoustic #3" and
// "Piano Man" are the songs' names, "Yellow (Acoustic)" and "Yellow - Stripped" are versions)
/** @param {unknown} title */
function versionParts(title) {
  const t = String(title || '');
  const brackets = [...t.matchAll(/[([]([^)\]]*)[)\]]/g)].map((m) => m[1]);
  const tails = t.replace(/[([][^)\]]*[)\]]/g, ' ').split(/\s[-–—]\s/).slice(1);
  return brackets.concat(tails);
}

// why a song in a playlist looks like karaoke, a cover, an acoustic version or a mashup; [] when it doesn't
/** @param {MatchSong} t */
function suspectReasons(t) {
  const words = versionParts(t.title).flatMap(versionWords);
  words.push(...coverActWords(t.artist || t.uploader || ''));
  // spaced joins only here: "Hate/Love" and "POP/STARS" are songs' names
  if (/\s(?:x|\+|vs\.?|\/)\s/i.test(stripFeat(t.title).replace(/[([][^)\]]*[)\]]/g, ' '))) words.push('mashup');
  return [...new Set(words)];
}

// the song a karaoke, acoustic or mashup version is of, to look for; null when whose song it is isn't known
/** @param {MatchSong} t @returns {{ title: string, artist: string, duration: number } | null} */
function originalOf(t) {
  const raw = String(t.title || '');
  const by = raw.match(PERFORMED_BY);
  const artist = by ? by[1].trim() : (coverActWords(t.artist || t.uploader || '').length ? '' : String(t.artist || t.uploader || ''));
  if (!artist) return null;
  let title = raw.replace(/[([]([^)\]]*)[)\]]/g, (m, inner) => (PERFORMED_BY.test(inner) || versionWords(inner).length ? ' ' : m));
  let parts = title.split(/\s[-–—]\s/);
  parts = [parts[0], ...parts.slice(1).filter((x) => !versionWords(x).length)];
  // "kt tunstall - suddenly i see (1 hour)" from someone else's channel: the song's artist is in front
  let who = artist;
  if (!by && parts.length > 1 && !splitArtists(artist).some((a) => hasWord(matchNorm(parts[0]), a))) { who = parts[0].trim(); parts = parts.slice(1); }
  title = parts.join(' - ');
  // a mashup: the first of its songs
  title = title.split(/\s(?:x|\+|vs\.?)\s|\//i)[0];
  title = title.replace(/\s+/g, ' ').trim();
  // a karaoke track keeps the song's length, an acoustic or live one doesn't
  return title ? { title, artist: who, duration: by ? Number(t.duration) || 0 : 0 } : null;
}

// the key the same song has however it is written: "Artist::title" without (Official Video), [tags] and feat.
// (\b: the "ft" in "Daft Punk" or "Swift" is not a featured artist)
function getTrackNormalizedKey(/** @type {unknown} */ artist, /** @type {unknown} */ title) {
  let a = String(artist || '').toLowerCase();
  let t = String(title || '').toLowerCase();
  t = t.replace(/\s*\([^)]*official[^)]*\)/gi, '')
       .replace(/\s*\[[^\]]*\]/gi, '')
       .replace(/\s*\([^)]*(video|audio|remaster(ed)?|lyrics?|visualizer)[^)]*\)/gi, '');
  t = t.replace(/\s*\b(feat\.?|ft\.?)\s+[^(\[-]+/gi, '')
       .replace(/\s*\((feat\.?|ft\.?)[^)]*\)/gi, '');
  a = a.replace(/\s*\b(feat\.?|ft\.?)\s+.*$/gi, '');
  a = a.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  return `${a}::${t}`;
}

// an artist name without "Official", "VEVO", "Records" or "Topic", for comparing
function normalizeArtistName(/** @type {string | null | undefined} */ name) {
  return String(name || '')
    .replace(/\b(official|vevo|records|topic)\b/gi, '')
    .replace(/[^\w\s&-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const trackMatch = { getTrackNormalizedKey, normalizeArtistName, suspectReasons, originalOf, matchNorm, splitArtists, cleanTitle, titleSimilarity, artistScore, scoreCandidate, pickBestMatch, matchQueries };
if (typeof module !== 'undefined' && module.exports) module.exports = trackMatch;
if (typeof window !== 'undefined') window.trackMatch = trackMatch;
