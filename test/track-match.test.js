const test = require('node:test');
const assert = require('node:assert');
const { pickBestMatch, splitArtists, cleanTitle, matchQueries, getTrackNormalizedKey, normalizeArtistName, scoreCandidate: tmScore, suspectReasons, originalOf } = require('../shared/track-match');

const r = (artist, title, duration = 0) => ({ artist, title, duration });

test('same title by another artist is not taken (#18)', () => {
  const sp = { title: 'Yellow', artist: 'Coldplay', duration: 269 };
  const results = [r('Tame Impala', 'Yellow', 250), r('Some Band', 'Yellow (Coldplay Cover)', 268), r('Coldplay - Topic', 'Yellow', 267)];
  assert.strictEqual(pickBestMatch(sp, results).artist, 'Coldplay - Topic');
  assert.strictEqual(pickBestMatch(sp, results.slice(0, 1)), null);
});

test('official channel, VEVO and "Artist - Title" uploads count as the artist', () => {
  const sp = { title: 'Holocene', artist: 'Bon Iver', duration: 336 };
  assert.ok(pickBestMatch(sp, [r('boniver', 'Bon Iver - Holocene (Official Video)', 337)]));
  assert.ok(pickBestMatch({ title: 'Shake It Off', artist: 'Taylor Swift' }, [r('TaylorSwiftVEVO', 'Taylor Swift - Shake It Off')]));
  assert.ok(pickBestMatch({ title: 'Paradise', artist: 'Coldplay' }, [r('Random Uploads', 'Coldplay - Paradise (Lyrics)')]));
});

test('the artist wins over a closer duration from another artist', () => {
  const sp = { title: 'Home', artist: 'Edward Sharpe & The Magnetic Zeros', duration: 303 };
  const results = [r('Daughtry', 'Home', 303), r('Edward Sharpe & The Magnetic Zeros', 'Home', 306)];
  assert.strictEqual(pickBestMatch(sp, results).artist, 'Edward Sharpe & The Magnetic Zeros');
});

test('covers, karaoke, sped up and live lose unless the source is one', () => {
  const sp = { title: 'Creep', artist: 'Radiohead', duration: 239 };
  const results = [r('Radiohead', 'Creep (Live at Glastonbury)', 250), r('Sing King', 'Creep - Radiohead (Karaoke Version)', 239), r('sped', 'Radiohead - Creep (sped up)', 190), r('Radiohead', 'Creep', 238)];
  assert.strictEqual(pickBestMatch(sp, results).title, 'Creep');
  const live = { title: 'Creep - Live at Glastonbury', artist: 'Radiohead', duration: 250 };
  assert.strictEqual(pickBestMatch(live, results).title, 'Creep (Live at Glastonbury)');
});

test('featured and several artists', () => {
  assert.deepStrictEqual(splitArtists('Taylor Swift, Bon Iver'), ['taylor swift', 'bon iver']);
  assert.deepStrictEqual(splitArtists('Calvin Harris feat. Rihanna'), ['calvin harris', 'rihanna']);
  const sp = { title: 'exile (feat. Bon Iver)', artist: 'Taylor Swift, Bon Iver', duration: 285 };
  assert.ok(pickBestMatch(sp, [r('Taylor Swift - Topic', 'exile (feat. Bon Iver)', 286)]));
  assert.strictEqual(cleanTitle('When Love Takes Over (feat. Kelly Rowland)'), 'when love takes over');
});

test('queries carry the artist', () => {
  assert.deepStrictEqual(matchQueries({ title: 'Yellow', artist: 'Coldplay' }), ['Coldplay Yellow']);
  assert.strictEqual(matchQueries({ title: 'Hey Jude - Remastered 2015', artist: 'The Beatles' })[0], 'The Beatles Hey Jude');
});

test('Cyrillic source meets a transliterated upload', () => {
  assert.ok(pickBestMatch({ title: 'Группа крови', artist: 'Кино' }, [r('Kino', 'Gruppa krovi')]));
});

test("Spotify's \" - From …\", \" - Remastered\" and \" - Radio Edit\" endings aren't part of the title", () => {
  assert.ok(pickBestMatch({ title: 'Lose Yourself - From "8 Mile" Soundtrack', artist: 'Eminem' }, [r('Eminem', 'Lose Yourself')]));
  assert.ok(pickBestMatch({ title: 'Hello - Radio Edit', artist: 'Adele' }, [r('AdeleVEVO', 'Adele - Hello')]));
  assert.deepEqual(matchQueries({ title: 'Here Comes the Sun - Remastered 2009', artist: 'The Beatles' }), ['The Beatles Here Comes the Sun']);
  assert.ok(pickBestMatch({ title: 'From Me to You', artist: 'The Beatles' }, [r('The Beatles', 'From Me To You')]), 'a title starting with From');
});

test('Arabic names meet their Latin spellings, and the spellings meet each other', () => {
  assert.ok(pickBestMatch({ title: 'Enta Omri', artist: 'Umm Kulthum' }, [r('Om Kolthoum', 'انت عمري')]));
  assert.ok(pickBestMatch({ title: 'سكة السلامة', artist: 'كاظم الساهر' }, [r('Kazem Al Saher', 'سكة السلامة')]));
  assert.ok(!pickBestMatch({ title: 'Enta Omri', artist: 'Umm Kulthum' }, [r('Lole y Manuel', 'Anta Oumri')]));
});

test("a tribute channel isn't the artist", () => {
  assert.ok(!pickBestMatch({ title: 'Yellow', artist: 'Coldplay' }, [r('Coldplay Tribute', 'Yellow')]));
});

test('"Various Artists" and studio sound teams name no one: the title has to do', () => {
  assert.ok(pickBestMatch({ title: 'Majula', artist: 'FROMSOFTWARE SOUND TEAM' }, [r('Some Fan', 'Majula')]));
  assert.ok(pickBestMatch({ title: 'Dragula', artist: 'Various Artists' }, [r('Rob Zombie', 'Dragula')]));
  assert.deepEqual(matchQueries({ title: 'Dragula', artist: 'Various Artists' }), ['Dragula']);
});

test('a fan upload with the same title and length is taken, one with another length is not', () => {
  assert.ok(pickBestMatch({ title: 'Theme of the Celestials', artist: 'T’s MUSIC', duration: 167 }, [r('Ammy', '[Okami] - Theme of the Celestials (HD)', 168)]));
  assert.ok(!pickBestMatch({ title: 'Theme of the Celestials', artist: 'T’s MUSIC', duration: 167 }, [r('Ammy', 'Theme of the Celestials', 190)]));
  assert.ok(!pickBestMatch({ title: 'Yellow', artist: 'Coldplay', duration: 269 }, [r('Tame Impala', 'Yellow', 250)]));
});

test('the same song gets the same key however its title is written', () => {
  const key = getTrackNormalizedKey('Coldplay', 'Yellow');
  assert.equal(key, 'coldplay::yellow');
  assert.equal(getTrackNormalizedKey('Coldplay feat. Someone', 'Yellow (Official Video)'), key);
  assert.equal(getTrackNormalizedKey('coldplay', 'Yellow [HD]'), key);
  assert.equal(normalizeArtistName('Coldplay Topic'), 'coldplay');
  assert.equal(normalizeArtistName('Official Coldplay'), 'coldplay');
});

test('"ft" inside a name is not a featured artist (Daft Punk, Taylor Swift)', () => {
  assert.equal(getTrackNormalizedKey('Daft Punk', 'One More Time'), 'daft punk::one more time');
  assert.equal(getTrackNormalizedKey('Taylor Swift feat. Ed Sheeran', 'Everything Has Changed'), 'taylor swift::everything has changed');
  assert.equal(getTrackNormalizedKey('Daft Punk', 'Lose Yourself to Dance ft. Pharrell'), 'daft punk::lose yourself to dance');
  assert.notEqual(getTrackNormalizedKey('Daft Punk', 'Yellow'), getTrackNormalizedKey('Da', 'Yellow'));
});

test('karaoke and instrumental uploads "originally performed by" the artist are not the song', () => {
  const sp = { title: 'Yellow', artist: 'Coldplay', duration: 269 };
  assert.strictEqual(pickBestMatch(sp, [r('Karaoke Hits', 'Yellow (Originally Performed by Coldplay)', 268)]), null);
  assert.strictEqual(pickBestMatch(sp, [r('Party Tyme', 'Yellow (In the Style of Coldplay)', 269)]), null);
  assert.strictEqual(pickBestMatch(sp, [r('Hit Crew', 'Yellow (Made Famous by Coldplay)', 270)]), null);
});

test('a piano or acoustic act with the same title and length is not the song', () => {
  const sp = { title: 'Yellow', artist: 'Coldplay', duration: 269 };
  assert.strictEqual(pickBestMatch(sp, [r('Piano Dreamers', 'Yellow', 269)]), null);
  assert.strictEqual(pickBestMatch(sp, [r('Acoustic Guitar Covers', 'Yellow', 268)]), null);
  assert.strictEqual(pickBestMatch(sp, [r('Lullaby Baby Band', 'Yellow', 269)]), null);
  // ...unless the wanted artist is one of those
  assert.ok(pickBestMatch({ title: 'Kiss the Rain', artist: 'Piano Dreamers', duration: 200 }, [r('Piano Dreamers', 'Kiss the Rain', 200)]));
});

test('acoustic, stripped and no-vocals versions lose', () => {
  const sp = { title: 'Yellow', artist: 'Coldplay', duration: 269 };
  for (const title of ['Yellow (Stripped)', 'Yellow (Unplugged)', 'Yellow (Piano)', 'Yellow [Lofi]', 'Yellow (Lo-Fi Version)', 'Yellow (Inst.)', 'Yellow (Backing Track)', 'Yellow (No Vocals)', 'Yellow (Without Vocals)', 'Yellow (Off Vocal)', 'Yellow (Acapella)', 'Yellow (Orchestral)', 'Yellow (Music Box)']) {
    assert.strictEqual(pickBestMatch(sp, [r('Coldplay', title, 269)]), null, title);
  }
});

test('mashups and medleys of two songs are not one of them', () => {
  const sp = { title: 'Yellow', artist: 'Coldplay', duration: 269 };
  assert.strictEqual(pickBestMatch(sp, [r('Coldplay', 'Yellow x Fix You', 270)]), null);
  assert.strictEqual(pickBestMatch(sp, [r('Coldplay', 'Yellow / The Scientist', 272)]), null);
  assert.strictEqual(pickBestMatch(sp, [r('mashup guy', 'Coldplay - Yellow + Viva La Vida', 269)]), null);
  assert.strictEqual(pickBestMatch(sp, [r('Coldplay', 'Yellow vs. Clocks', 269)]), null);
  assert.strictEqual(pickBestMatch(sp, [r('Coldplay', 'Yellow Medley', 269)]), null);
  // the real song wins next to them
  assert.strictEqual(pickBestMatch(sp, [r('Coldplay', 'Yellow x Fix You', 269), r('Coldplay', 'Yellow', 267)]).title, 'Yellow');
});

test('songs whose own title joins two names still match themselves', () => {
  assert.ok(pickBestMatch({ title: 'after dark x sweater weather', artist: "daddy's girl & creamy", duration: 291 }, [r("daddy's girl", 'after dark x sweater weather', 291)]));
  assert.ok(pickBestMatch({ title: 'Somewhere Over The Rainbow/What A Wonderful World', artist: "Israel Kamakawiwo'ole", duration: 309 }, [r("Israel Kamakawiwo'ole", 'Somewhere Over The Rainbow/What A Wonderful World', 309)]));
  assert.ok(pickBestMatch({ title: 'POP/STARS', artist: 'K/DA', duration: 192 }, [r('K/DA', 'POP/STARS', 192)]));
  assert.ok(pickBestMatch({ title: 'Hate/Love', artist: 'Electric Callboy', duration: 188 }, [r('Electric Callboy', 'Hate/Love', 188)]));
  assert.ok(pickBestMatch({ title: 'Acoustic #3', artist: 'The Goo Goo Dolls', duration: 200 }, [r('The Goo Goo Dolls', 'Acoustic #3', 200)]));
});

test('a version word inside another word of the title ("Alive", "Discover") does not let that version through', () => {
  assert.strictEqual(pickBestMatch({ title: 'Alive', artist: 'Pearl Jam', duration: 341 }, [r('Pearl Jam', 'Alive (Live)', 350)]), null);
  assert.strictEqual(pickBestMatch({ title: 'Discover', artist: 'Some Artist', duration: 200 }, [r('Some Artist', 'Discover (Cover)', 200)]), null);
});

test('a soundtrack name in the title is not what the song is called (Hazbin Hotel)', () => {
  const sp = { title: 'Poison - Hazbin Hotel Original Soundtrack', artist: 'Blake Roman, Sam Haft, Andrew Underberg', duration: 128 };
  assert.strictEqual(pickBestMatch(sp, [r('Erika Henningsen, Stephanie Beatriz & Sam Haft', 'Happy Day In Hell (Hazbin Hotel Original Soundtrack) (feat. Mick Lauer, Keith David, Blake Roman & Andrew Underberg)', 178)]), null);
  assert.ok(pickBestMatch(sp, [r('Blake Roman', 'Poison (Hazbin Hotel Original Soundtrack)', 128)]));
});

test('of two edits of the song, the one with the closer length wins', () => {
  const sp = { title: 'Virtual Insanity - Remastered 2006', artist: 'Jamiroquai', duration: 229 };
  assert.strictEqual(pickBestMatch(sp, [r('Jamiroquai', 'Virtual Insanity', 341), r('Jamiroquai', 'Virtual Insanity (Radio Edit)', 230)]).duration, 230);
  assert.ok(pickBestMatch({ title: 'Babooshka', artist: 'Kate Bush', duration: 210 }, [r('Kate Bush', 'Babooshka', 200)]));
});

test('the same artist written another way: name order, $ for s', () => {
  const sp = { title: 'T-Kt', artist: 'Sawano Hiroyuki', duration: 175 };
  assert.ok(tmScore(sp, r('Hiroyuki Sawano', 'T-Kt', 175)).aSim >= 0.9);
  assert.ok(tmScore({ title: 'Die Young', artist: 'Kesha' }, r('Ke$ha', 'Die Young', 212)).aSim >= 0.9);
});

test('another artist\'s song with the same title and length is not taken', () => {
  assert.strictEqual(pickBestMatch({ title: "Chippin' In", artist: 'SAMURAI, Refused', duration: 214 }, [r('Damian Ukeje, P.T. Adamczyk & Kerry Eurodyne', "Chippin' In", 216)]), null);
  assert.strictEqual(pickBestMatch({ title: 'Just One Day', artist: '2winz²', duration: 213 }, [r('Servo', 'Just One Day', 214)]), null);
  // ...but a name in another script still is (帆足圭吾 is Keigo Hoashi)
  assert.ok(pickBestMatch({ title: 'Copied City', artist: '帆足圭吾', duration: 240 }, [r('Keigo Hoashi', '複製サレタ街 - Copied City', 240)]));
  // and a short name that is the start of the channel's still is ("fin" is Fin Argus)
  assert.ok(pickBestMatch({ title: 'Abandon Ship', artist: 'fin', duration: 229 }, [r('Fin Argus', 'Abandon Ship', 230)]));
});

test('a soundtrack version named in brackets is kept ("Twilight Soundtrack Version")', () => {
  assert.ok(pickBestMatch({ title: 'Decode - Twilight Soundtrack Version', artist: 'Paramore', duration: 262 }, [r('Paramore', 'Decode (Twilight Soundtrack Version)', 262)]));
});

test('the official upload wins over fan remixes and lyrics videos (Just One Day, Chippin\' In)', () => {
  const day = { title: 'Just One Day', artist: '2winz²', duration: 213 };
  const dayResults = [
    r('brian david gilbert', 'Just One Day - 2winz² (Official Video)', 240),
    r('Breaker Empathetic', 'Just One Day - 2winz²  Lyrics Video!', 206),
    r('Panathentic', "Just One Day - 2winz² (But It's Even More Over Produced) #stanjuunyur", 213),
    r('Joseph Fiddes', 'Just One Day - 2winz² (Even More Even More Over Produced) #justicefordale', 215),
    r('Eight-Bit Mushroom', '2Winz² JustOneDay - A Minecraft Reenactment', 208),
  ];
  assert.strictEqual(pickBestMatch(day, dayResults).artist, 'brian david gilbert');
  assert.strictEqual(pickBestMatch(day, dayResults.slice(2)), null);
  const chip = { title: "Chippin' In", artist: 'SAMURAI, Refused', duration: 214 };
  const chipResults = [
    r('Cyberpunk 2077', 'Cyberpunk 2077 — Chippin’ In by SAMURAI (Refused)', 216),
    r('Game Gh_OST', 'Cyberpunk 2077 [GMV] | Chippin’ In by SAMURAI', 156),
    r('XboxViewTV', 'Cyberpunk 2077 - Chippin’ In by SAMURAI (Refused)', 216),
    r('SGT', "Samurai - Chippin' In (Lyrics Video / Cyberpunk 2077)", 215),
  ];
  assert.strictEqual(pickBestMatch(chip, chipResults).artist, 'Cyberpunk 2077');
  assert.strictEqual(pickBestMatch(chip, [chipResults[1]]), null);
});

test('Check matches: which songs look like the wrong version, and what the original is', () => {
  assert.deepStrictEqual(suspectReasons({ artist: 'Coldplay', title: 'Yellow' }), []);
  assert.deepStrictEqual(suspectReasons({ artist: 'Coldplay', title: 'Yellow (Official Video)' }), []);
  assert.ok(suspectReasons({ artist: 'Karaoke Hits', title: 'Yellow (Originally Performed by Coldplay)' }).length);
  assert.ok(suspectReasons({ artist: 'Piano Dreamers', title: 'Yellow' }).includes('piano'));
  assert.ok(suspectReasons({ artist: 'Coldplay', title: 'Yellow (Acoustic)' }).includes('acoustic'));
  assert.ok(suspectReasons({ artist: 'mashups', title: 'Yellow x Fix You' }).includes('mashup'));
  // a song that is called that is fine
  assert.deepStrictEqual(suspectReasons({ artist: 'The Goo Goo Dolls', title: 'Acoustic #3' }), []);
  assert.deepStrictEqual(suspectReasons({ artist: 'Billy Joel', title: 'Piano Man' }), []);

  assert.deepStrictEqual(originalOf({ artist: 'Karaoke Hits', title: 'Yellow (Originally Performed by Coldplay)', duration: 268 }), { title: 'Yellow', artist: 'Coldplay', duration: 268 });
  assert.deepStrictEqual(originalOf({ artist: 'Party Tyme', title: 'Yellow (In the Style of Coldplay) [Karaoke Version]' }), { title: 'Yellow', artist: 'Coldplay', duration: 0 });
  assert.deepStrictEqual(originalOf({ artist: 'Coldplay', title: 'Yellow (Acoustic Version)', duration: 250 }), { title: 'Yellow', artist: 'Coldplay', duration: 0 });
  assert.deepStrictEqual(originalOf({ artist: 'Coldplay', title: 'Yellow - Stripped' }), { title: 'Yellow', artist: 'Coldplay', duration: 0 });
  assert.deepStrictEqual(originalOf({ artist: 'Coldplay', title: 'Yellow x Fix You' }), { title: 'Yellow', artist: 'Coldplay', duration: 0 });
  assert.deepStrictEqual(originalOf({ artist: 'someone', title: 'kt tunstall - suddenly i see (1 hour)' }), { title: 'suddenly i see', artist: 'kt tunstall', duration: 0 });
  assert.deepStrictEqual(suspectReasons({ artist: 'Electric Callboy', title: 'Hate/Love' }), []);
  // a piano act's "Yellow": whose song it is isn't known
  assert.strictEqual(originalOf({ artist: 'Piano Dreamers', title: 'Yellow' }), null);
});
