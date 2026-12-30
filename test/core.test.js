const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const lucide = require('lucide');

const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mediagatherer-test-'));
process.env.MEDIAGATHERER_DATA_DIR = testDataDir;
process.env.NODE_ENV = 'test';

const app = require('../server');
const {
  normalizeSearchTerm,
  repairMojibake,
  evaluateMediaMatch,
  enrichMedia,
  dedupeBestMedia,
  isPrivateIp,
  validatePublicMediaUrl,
  isLikelyUiAsset,
  extractImagesFromHtml,
  extractLinksAsVideos,
  extractAdapterPageLinks,
  extractSearchResultPages,
  extractPublicAccountLinks,
  extractMediaFromSourcePage,
  parseDuckDuckGoWebResults,
  parseBingWebResults,
  bingAsyncImageUrl,
  parseEpornerApiResults,
  sourceSearchUrls,
  pageMatchesAdapter,
  isProfileLikeSourcePage,
  discoveredVideoPageCandidates,
  isTrustedIdentityResultPage,
  discoverAliases,
  inferProfileIdentityAliases,
  mergeIdentityEvidence,
  applyIdentityEvidenceToPerson,
  searchModeThreshold,
  filterBySearchMode,
  collectSourceStatusUrls,
  guessWaybackDomains,
  buildWaybackCdxUrls,
  normalizeWaybackCdxPayload,
  buildPersonQueries,
  scorePersonMedia,
  validatePersonPayload,
  isPersonMinorOrAgeAmbiguous,
  personRuleMatches,
  applyPersonRules,
  buildPersonTimeline,
  adultSearchGuard,
  hammingDistance,
  textMatchesAllQueryTokens,
  parseBlueskyResults,
  parseTumblrResults,
  parseImgurResults,
  parsePeerTubeResults,
  parseArquivoResults,
  parseOpenverseResults,
  parseSearxngResults,
  parseLemmyResults,
  parseGithubUsers,
  parseOdyseeClaims,
  parseGdeltArticles,
  parsePodcastFeeds,
  parsePexelsResults,
  parseGiphyResults,
  parseGelbooruPosts,
  parseDanbooruPosts,
  parseWikipediaResults,
  parseTvmazePeople,
  parseOpenLibraryAuthors,
  parseNasaLibraryResults,
  parseLocResults,
  parseMetMuseumObject,
  parseSafebooruPosts,
  parseMoebooruPosts,
  parseRedgifsApiResults,
  parseYandexImageResults,
  parseBingVideoResults,
  parseCivitaiResults,
  parseRedtubeApiResults,
  parseE621Posts,
  parseClevelandArtResults,
  parseVamResults,
  parseItunesResults,
  parseDeezerArtists,
  parseInaturalistObservations,
  parseDerpibooruImages,
  parseKitsuResults,
  parseAnilistResults,
  parseGbifResults,
  parseSpaceflightNewsResults,
  renderPersonReportHtml,
  findSimilarByHash,
  isLikelyFileHosterUrl,
  coomerProfileMatches,
  decodeWarcHtml,
  selectWikidataEntity,
  selectTmdbPerson,
  buildGoogleCseUrl
} = app.locals.testables;

const extendedFixtures = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'extended-sources.json'), 'utf8'));

let server;
let baseUrl;

test.before(async () => {
  await new Promise(resolve => {
    server = app.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

test('normalise les accents et exige une preuve textuelle', () => {
  assert.equal(normalizeSearchTerm(' Sxÿsindy '), 'sxysindy');
  assert.equal(evaluateMediaMatch({ title: 'Sxysindy official gallery' }, 'sxysindy').score, 96);
  assert.equal(evaluateMediaMatch({ title: 'Random image', url: 'https://cdn.test/random.jpg', link: 'https://google.com/search?q=sxysindy' }, 'sxysindy').score, 20);
  assert.equal(evaluateMediaMatch({ title: 'Random filename', trustedContext: true }, 'sxysindy').score, 68);
  assert.equal(enrichMedia({ title: 'Sxysindy result', confidenceScore: 0 }, 'sxysindy', 'bing').confidenceScore, 0);
});

test('les adaptateurs API et IAFD rejettent les correspondances partielles', () => {
  assert.equal(textMatchesAllQueryTokens('NASA launch archive', 'NASA'), true);
  assert.equal(textMatchesAllQueryTokens('Douglas Noel Adams profile', 'Douglas Adams'), true);
  assert.equal(textMatchesAllQueryTokens('Kay Adams public profile', 'Douglas Adams'), false);
  assert.equal(pageMatchesAdapter('https://www.iafd.com/person.rme/perfid=miakhalifa', 'iafd'), true);
  assert.equal(pageMatchesAdapter('https://www.iafd.com/title.rme/id=example', 'iafd'), false);
});

test('repare les titres UTF-8 interpretes en latin1', () => {
  assert.equal(repairMojibake('Amazing Five â» Mia'), 'Amazing Five ※ Mia');
  assert.equal(repairMojibake('Titre français normal'), 'Titre français normal');
});

test('rejette les assets UI et les cartes hors sujet sur une page de recherche', () => {
  const html = `
    <html><head><title>Search results</title></head><body>
      <img src="/logo.png" alt="Logo" width="64" height="32">
      <article><h2>Sxysindy gallery</h2><img src="https://cdn.example/full-sxysindy.jpg" alt="Sxysindy portrait" width="1200" height="1600"></article>
      <article><h2>Another person</h2><img src="https://cdn.example/random.jpg" alt="Random portrait" width="1200" height="1600"></article>
      <video src="https://cdn.example/random.mp4"></video>
      <article><a href="/video/sxysindy">Sxysindy video</a><img src="/sxysindy-poster.jpg" alt="Sxysindy"></article>
      <a href="/feedback/?ref=https://example.com/video/sxysindy">Report Sxysindy video</a>
    </body></html>`;
  const images = extractImagesFromHtml(html, 'https://erome.com/search?q=sxysindy', 'sxysindy', 'erome');
  const videos = extractLinksAsVideos(html, 'https://erome.com/search?q=sxysindy', 'sxysindy', 'erome');
  assert.equal(images.length, 2);
  assert.ok(images.every(item => /sxysindy/i.test(item.url) || /sxysindy/i.test(item.title)));
  assert.ok(images.some(item => /full-sxysindy\.jpg/.test(item.url)));
  assert.equal(videos.length, 1);
  assert.match(videos[0].url, /video\/sxysindy/);
  assert.equal(isLikelyUiAsset('https://forum.example/styles/default/xenforo/bell.png', 'Search'), true);

  const falseVideoHtml = `
    <html><head>
      <link rel="manifest" href="https://www.nasa.gov/assets/favicons/site.webmanifest">
      <meta property="og:image" content="https://www.nasa.gov/hero.jpg">
    </head><body>
      <a href="https://science.nasa.gov/skywatching/">NASA Skywatching</a>
      <a href="https://www.nasa.gov/blogs/watch-the-skies/2026/">NASA Watch the skies</a>
      <a href="https://www.nasa.gov/watch/nasa-launch">NASA Launch Watch</a>
    </body></html>`;
  const cleanVideos = extractLinksAsVideos(falseVideoHtml, 'https://www.nasa.gov/', 'NASA', 'duckduckgo', 20, { trustedContext: true });
  assert.equal(cleanVideos.length, 1);
  assert.equal(cleanVideos[0].url, 'https://www.nasa.gov/watch/nasa-launch');
  assert.equal(cleanVideos[0].thumbnail, 'https://www.nasa.gov/hero.jpg');
});

test('limite un profil Linktree aux medias du profil et remonte les comptes candidats', () => {
  const html = `
    <html><head><title>SxySindy4u OnlyFans Official - Linktree</title><meta property="og:image" content="https://linktr.ee/og/image/sxysindy.jpg"></head><body>
      <img src="https://ugc.production.linktr.ee/profile_image?io=true&size=avatar-v3_0" alt="SxySindy4u">
      <img src="https://assets.production.linktr.ee/soco/sponsorship-banners/hulu.webp" alt="Hulu">
      <a href="https://www.snapchat.com/add/gwenbearxo">Snapchat</a>
    </body></html>`;
  const media = extractMediaFromSourcePage(html, 'https://linktr.ee/sxysindy', 'sxysindy', 'linktree', { trustedContext: true });
  assert.equal(media.images.length, 2);
  assert.ok(media.images.every(item => !item.url.includes('sponsorship-banners')));
  const accounts = extractPublicAccountLinks(html, 'https://linktr.ee/sxysindy', 'linktree');
  assert.deepEqual(accounts, ['https://www.snapchat.com/add/gwenbearxo']);
  const aliases = inferProfileIdentityAliases('sxysindy', media.images, accounts);
  assert.ok(aliases.some(alias => alias.value === 'SxySindy4u' && alias.confidence === 84));
  assert.ok(aliases.some(alias => alias.value === '@gwenbearxo' && alias.confidence === 78));
});

test('extrait tout le media d une page de compte publique validee', () => {
  const html = '<html><head><title>Public profile</title></head><body><img src="https://cdn.example/random-file.jpg" width="1400" height="1000"><video src="https://cdn.example/random-file.mp4" poster="https://cdn.example/poster.jpg"></video></body></html>';
  const images = extractImagesFromHtml(html, 'https://erome.com/a/public-profile', 'sxysindy', 'erome', 35, { trustedContext: true });
  const videos = extractLinksAsVideos(html, 'https://erome.com/a/public-profile', 'sxysindy', 'erome', 20, { trustedContext: true });
  assert.equal(images.length, 2);
  assert.equal(videos.length, 1);
  assert.equal(videos[0].confidenceScore, 68);
  assert.match(videos[0].thumbnail, /poster\.jpg/);
});

test('valide un profil ou tag public exact avant extraction complete', () => {
  assert.equal(isTrustedIdentityResultPage('https://example.com/tags/sxysindy/', 'Sxysindy videos', 'sxysindy'), true);
  assert.equal(isTrustedIdentityResultPage('https://example.com/sxysindy/', 'Sxysindy public profile', 'sxysindy'), true);
  assert.equal(isTrustedIdentityResultPage('https://example.com/tags/another/', 'Another profile', 'sxysindy'), false);
  const images = extractImagesFromHtml('<img src="https://cdn.example/random-name.jpg" width="1200" height="900">', 'https://example.com/tags/sxysindy/', 'sxysindy', 'bing', 35, { trustedContext: true });
  assert.equal(images.length, 1);
  assert.equal(images[0].trustedContext, true);
});

test('applique les seuils strict et profond', () => {
  const rows = [
    { confidenceScore: 96, title: 'exact' },
    { confidenceScore: 68, title: 'trusted' },
    { confidenceScore: 20, title: 'noise' }
  ];
  assert.deepEqual(filterBySearchMode(rows, 'strict').map(row => row.title), ['exact']);
  assert.deepEqual(filterBySearchMode(rows, 'smart').map(row => row.title), ['exact', 'trusted']);
  assert.deepEqual(filterBySearchMode(rows).map(row => row.title), ['exact', 'trusted']);
  assert.equal(searchModeThreshold(), 50);
});

test('construit une recherche Wayback rapide par domaine et exploite les pages decouvertes', () => {
  const urls = buildWaybackCdxUrls('sxysindy.com');
  assert.match(urls[0], /url=sxysindy\.com/);
  assert.match(urls[0], /matchType=domain/);
  assert.doesNotMatch(urls[0], /%2A/);
  assert.deepEqual(normalizeWaybackCdxPayload('[["original","timestamp","mimetype"]]'), [['original', 'timestamp', 'mimetype']]);
  assert.deepEqual(collectSourceStatusUrls({
    bing: {
      accounts: ['https://example.com/sxysindy'],
      pageSamples: [{ url: 'https://sxysindy.com/' }]
    }
  }), ['https://example.com/sxysindy', 'https://sxysindy.com/']);
  assert.deepEqual(guessWaybackDomains('sxysindy').slice(0, 3), [
    'sxysindy.com',
    'sxysindy.tumblr.com',
    'thesxysindy.weebly.com'
  ]);
});

test('lit les fallbacks web DuckDuckGo et Bing', () => {
  const duck = parseDuckDuckGoWebResults('<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fsxysindy">Sxysindy profile</a><div class="result__snippet">Public media</div></div>', 'sxysindy');
  const bing = parseBingWebResults('<li class="b_algo"><h2><a href="https://example.com/video/sxysindy">Sxysindy video</a></h2><div class="b_caption"><p>Public media</p></div></li>', 'sxysindy');
  assert.equal(duck[0].url, 'https://example.com/sxysindy');
  assert.equal(bing[0].url, 'https://example.com/video/sxysindy');
  const candidates = discoveredVideoPageCandidates(bing, 'sxysindy', 'bing');
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].playback, 'external');
  assert.equal(candidates[0].thumbnail, '');
  const asyncUrl = new URL(bingAsyncImageUrl('sxysindy', { safe: false }, 35));
  assert.equal(asyncUrl.pathname, '/images/async');
  assert.equal(asyncUrl.searchParams.get('adlt'), 'off');
  assert.equal(asyncUrl.searchParams.get('count'), '35');
});

test('normalise l API Eporner et conserve la meilleure miniature', () => {
  const videos = parseEpornerApiResults({
    videos: [{
      id: 'abc123',
      title: 'Mia public video',
      keywords: 'mia creator',
      url: 'https://www.eporner.com/video-abc123/mia-public-video/',
      embed: 'https://www.eporner.com/embed/abc123/',
      length_sec: 125,
      default_thumb: { src: 'https://cdn.example/640.jpg', width: 640, height: 360 },
      thumbs: [{ src: 'https://cdn.example/1280.jpg', width: 1280, height: 720 }]
    }, {
      id: 'noise',
      title: 'Unrelated result',
      keywords: 'another person',
      url: 'https://www.eporner.com/video-noise/unrelated/'
    }]
  }, 'mia', 10);
  assert.equal(videos.length, 1);
  assert.equal(videos[0].thumbnail, 'https://cdn.example/1280.jpg');
  assert.equal(videos[0].embedUrl, 'https://www.eporner.com/embed/abc123/');
  assert.equal(videos[0].duration, '2:05');
});

test('valide uniquement les metadonnees de profil publiques Coomer', () => {
  const profile = { id: 'samplecreator', public_id: 'samplecreator', name: 'Sample Creator', service: 'onlyfans' };
  assert.equal(coomerProfileMatches(profile, '@samplecreator'), true);
  assert.equal(coomerProfileMatches(profile, 'anothercreator'), false);
});

test('enregistre les nouvelles routes de recherche NSFW publiques', () => {
  assert.match(sourceSearchUrls('xnxx', 'mia')[0], /xnxx\.com\/search\/mia\/0/);
  assert.match(sourceSearchUrls('hqporner', 'mia')[0], /hqporner\.com\/\?q=mia/);
  assert.match(sourceSearchUrls('youjizz', 'mia')[0], /youjizz\.com\/search\/mia-1\.html/);
  assert.match(sourceSearchUrls('phunforum', 'mia')[0], /forum\.phun\.org\/search/);
  assert.match(sourceSearchUrls('planetsuzy', 'mia')[0], /planetsuzy\.org\/search\.php/);
  assert.match(sourceSearchUrls('bellazon', 'mia')[0], /bellazon\.com\/main\/search/);
  assert.equal(pageMatchesAdapter('https://www.xnxx.com/video-abc/mia-public-video', 'xnxx'), true);
  assert.equal(pageMatchesAdapter('https://hqporner.com/hdporn/123_mia.html', 'hqporner'), true);
  assert.equal(pageMatchesAdapter('https://pornone.com/category/pornone-sex-video-123/123/', 'pornone'), true);
  assert.equal(pageMatchesAdapter('https://example.com/video-abc/mia', 'xnxx'), false);
  assert.equal(pageMatchesAdapter('https://forum.phun.org/threads/mia-public-gallery.12345/', 'phunforum'), true);
  assert.equal(pageMatchesAdapter('https://www.planetsuzy.org/showthread.php?t=12345', 'planetsuzy'), true);
  assert.equal(pageMatchesAdapter('https://www.bellazon.com/main/topic/126814-mia-khalifa/', 'bellazon'), true);
  assert.equal(isProfileLikeSourcePage('https://www.xnxx.com/porn-maker/mia', 'xnxx'), true);
  assert.equal(isProfileLikeSourcePage('https://www.xnxx.com/video-abc/mia', 'xnxx'), false);

  const trustedHqRows = extractAdapterPageLinks(
    '<section><a href="/hdporn/123_related-result.html"><img src="/thumb.jpg">Related result</a></section>',
    'https://hqporner.com/?q=mia',
    'mia',
    'hqporner',
    5,
    { trustedSearchResults: true }
  );
  assert.equal(trustedHqRows.length, 1);
  assert.equal(trustedHqRows[0].trustedContext, true);
  assert.equal(trustedHqRows[0].thumbnail, 'https://hqporner.com/thumb.jpg');

  const unrelatedHqRows = extractAdapterPageLinks(
    '<section><a href="/hdporn/123_related-result.html"><img src="/thumb.jpg">Related result</a></section>',
    'https://hqporner.com/?q=sxysindy',
    'sxysindy',
    'hqporner',
    5
  );
  assert.equal(unrelatedHqRows.length, 0);
});

test('ne compte pas les logos de profils JS ni plusieurs apercus pour une seule video', () => {
  const shell = '<html><head><title>Fansly.com</title><meta property="og:image" content="/assets/twitter-card-image.png"></head><body><img src="/assets/fansly_dark_v3.webp"></body></html>';
  const shellMedia = extractMediaFromSourcePage(shell, 'https://fansly.com/sxysindy', 'sxysindy', 'fansly');
  assert.equal(shellMedia.images.length, 0);

  const detail = `<html><head><title>Sxysindy Webcam Striptease</title><meta property="og:image" content="https://cdn.example/poster.jpg"></head><body>
    <video src="https://cdn.example/media/videos/tmb/1/1.mp4"></video>
    <video src="https://cdn.example/media/videos/tmb/2/2.mp4"></video>
  </body></html>`;
  const detailMedia = extractMediaFromSourcePage(detail, 'https://www.drtuber.com/video/123/sxysindy-webcam-striptease', 'sxysindy', 'drtuber', { trustedContext: true });
  assert.equal(detailMedia.videos.length, 1);
  assert.equal(detailMedia.videos[0].playback, 'preview');
  assert.match(detailMedia.videos[0].thumbnail, /poster\.jpg/);
});

test('deduit les noms publics et usernames seulement avec une preuve de profil', () => {
  const aliases = discoverAliases('sxysindy', [{
    sourceId: 'instagram',
    title: 'SxySindy (@sxysindy) • Photos et vidéos Instagram',
    link: 'https://www.instagram.com/sxysindy/'
  }, {
    sourceId: 'x',
    title: 'Sxy Sindy (@sindy_alt)',
    link: 'https://x.com/sindy_alt'
  }, {
    sourceId: 'bing',
    title: 'Unrelated person',
    link: 'https://example.com/random'
  }], [], {});
  assert.ok(aliases.some(alias => alias.kind === 'display_name' && alias.value === 'SxySindy'));
  assert.ok(aliases.some(alias => alias.kind === 'username' && alias.value === '@sindy_alt'));
  assert.ok(!aliases.some(alias => /unrelated/i.test(alias.value)));

  const forumAliases = discoverAliases('mia khalifa', [{
    sourceId: 'bellazon',
    title: 'Mia Khalifa',
    link: 'https://www.bellazon.com/main/topic/126814-mia-khalifa/'
  }, {
    sourceId: 'planetsuzy',
    title: 'Mia Khalifa',
    link: 'http://www.planetsuzy.org/showthread.php?t=756611'
  }], [], {});
  assert.deepEqual(forumAliases, []);

  const accountAliases = discoverAliases('sxysindy', [{
    sourceId: 'reddit',
    title: 'Sxysindy public post',
    accountUrl: 'https://www.reddit.com/user/sxysindy_alt'
  }, {
    sourceId: 'instagram',
    title: 'Sxysindy public profile',
    link: 'https://www.instagram.com/sxysindy_alt/'
  }], [], {});
  assert.ok(accountAliases.some(alias => alias.value === '@sxysindy_alt'));
  assert.ok(!accountAliases.some(alias => alias.value === '@user'));

  const discoveredPageAliases = discoverAliases('sxysindy', [], [], {
    instagram: {
      pageSamples: [{
        title: 'SxySindy (@sxysindy) - Photos et videos Instagram',
        url: 'https://www.instagram.com/sxysindy/'
      }]
    }
  });
  assert.ok(discoveredPageAliases.some(alias => alias.kind === 'display_name' && alias.value === 'SxySindy'));

  const technicalAliases = discoverAliases('sxysindy', [], [], {
    instagram: {
      pageSamples: [{
        title: 'Mot de passe oublie ?',
        url: 'https://www.instagram.com/accounts/password/reset/?next=https%3A%2F%2Fwww.instagram.com%2Fsxysindy%2F'
      }, {
        title: 'Confidentialite',
        url: 'https://www.instagram.com/legal/privacy/?next=https%3A%2F%2Fwww.instagram.com%2Fsxysindy%2F'
      }]
    }
  });
  assert.deepEqual(technicalAliases, []);

  const technicalPages = extractSearchResultPages(
    '<a href="/accounts/password/reset/?next=https%3A%2F%2Fwww.instagram.com%2Fsxysindy%2F">Mot de passe oublie ?</a><a href="/sxysindy/">SxySindy (@sxysindy)</a>',
    'https://www.instagram.com/sxysindy/',
    'sxysindy',
    'instagram'
  );
  assert.equal(technicalPages.length, 1);
  assert.equal(technicalPages[0].url, 'https://www.instagram.com/sxysindy/');
});

test('normalise les nouveaux adaptateurs API avec medias et preuves identite', () => {
  const bluesky = parseBlueskyResults(extendedFixtures.bluesky);
  assert.equal(bluesky.media.length, 1);
  assert.equal(bluesky.media[0].type, 'image');
  assert.ok(bluesky.aliases.some(alias => alias.value === '@sxysindy.bsky.social'));

  const blueskyNoise = parseBlueskyResults({ posts: [{
    uri: 'at://did:plc:test/app.bsky.feed.post/noise',
    author: { handle: 'weather.test', displayName: 'Weather' },
    record: { text: 'Douglas, Jefferson and Adams counties' },
    embed: { images: [{ fullsize: 'https://cdn.bsky.app/noise.jpg' }] }
  }] }, 'Douglas Adams');
  assert.equal(blueskyNoise.media.length, 0);
  assert.equal(blueskyNoise.aliases.length, 0);

  const tumblr = parseTumblrResults(extendedFixtures.tumblr);
  assert.equal(tumblr.media[0].url, 'https://64.media.tumblr.com/photo.jpg');
  assert.ok(tumblr.aliases.some(alias => alias.value === '@sxysindy'));

  const imgur = parseImgurResults(extendedFixtures.imgur);
  assert.deepEqual(imgur.media.map(item => item.type), ['image', 'video']);
  assert.equal(imgur.media[1].url, 'https://i.imgur.com/clip.mp4');
  assert.equal(imgur.media[1].thumbnail, 'https://i.imgur.com/cliph.jpg');

  const peertube = parsePeerTubeResults(extendedFixtures.peertube, 'https://peertube.example');
  assert.equal(peertube.media[0].thumbnail, 'https://peertube.example/lazy-static/previews/video.jpg');

  const arquivo = parseArquivoResults(extendedFixtures.arquivo);
  assert.equal(arquivo.media[0].width, 1280);

  const openverse = parseOpenverseResults({ results: [{ title: 'NASA image', url: 'https://images.example/nasa.jpg', thumbnail: 'https://api.openverse.org/thumb/nasa', foreign_landing_url: 'https://www.flickr.com/photos/nasa/1', width: 1600, height: 900, license: 'cc0' }] });
  assert.equal(openverse.media[0].url, 'https://images.example/nasa.jpg');
  assert.equal(openverse.media[0].link, 'https://www.flickr.com/photos/nasa/1');
  assert.equal(openverse.media[0].license, 'cc0');
});

test('normalise les sources de decouverte, identite et archives ajoutees', () => {
  const searx = parseSearxngResults({ results: [
    { category: 'images', title: 'Sxysindy portrait', url: 'https://example.com/profile', img_src: 'https://cdn.example/sxysindy.jpg', thumbnail_src: 'https://cdn.example/thumb.jpg' },
    { category: 'videos', title: 'Sxysindy interview', url: 'https://video.example/watch/sxysindy', thumbnail: 'https://cdn.example/video.jpg' },
    { category: 'images', title: 'Another person', url: 'https://example.com/other', img_src: 'https://cdn.example/other.jpg' }
  ] }, 'sxysindy');
  assert.deepEqual(searx.media.map(item => item.type), ['image', 'video']);

  const lemmy = parseLemmyResults({ posts: [{
    post: { id: 12, name: 'Sxysindy public post', url: 'https://cdn.example/sxysindy.webp', ap_id: 'https://lemmy.world/post/12' },
    creator: { name: 'sxysindy_alt', display_name: 'Sxy Sindy', actor_id: 'https://lemmy.world/u/sxysindy_alt' }
  }] }, 'sxysindy', 'https://lemmy.world');
  assert.equal(lemmy.media.length, 1);
  assert.ok(lemmy.aliases.some(alias => alias.value === '@sxysindy_alt'));

  const github = parseGithubUsers([{ login: 'sxysindy', name: 'Sxy Sindy', bio: 'Public creator', avatar_url: 'https://avatars.githubusercontent.com/u/1', html_url: 'https://github.com/sxysindy', twitter_username: 'sindy_alt' }], 'sxysindy');
  assert.equal(github.media.length, 1);
  assert.ok(github.aliases.some(alias => alias.value === '@sindy_alt'));

  const odysee = parseOdyseeClaims({ result: { items: [{ canonical_url: 'lbry://@sxysindy#abc/video#def', name: 'video', value: { title: 'Sxysindy interview', thumbnail: { url: 'https://thumbnails.odycdn.com/card.jpg' } }, signing_channel: { name: '@sxysindy', canonical_url: 'lbry://@sxysindy#abc' } }] } }, 'sxysindy');
  assert.match(odysee.media[0].url, /odysee\.com\/@sxysindy:abc\/video:def/);

  const gdelt = parseGdeltArticles({ articles: [{ title: 'Sxysindy interview', url: 'https://news.example/sxysindy', socialimage: 'https://news.example/image.jpg', domain: 'news.example' }] }, 'sxysindy');
  assert.equal(gdelt.media[0].type, 'image');

  const podcasts = parsePodcastFeeds({ feeds: [{ title: 'Sxysindy podcast', author: 'Sxy Sindy', artwork: 'https://pod.example/art.jpg', link: 'https://pod.example/' }] }, 'sxysindy');
  assert.equal(podcasts.media.length, 1);
  assert.ok(podcasts.aliases.some(alias => alias.value === 'Sxy Sindy'));
});

test('normalise Pexels, GIPHY et les deux API booru', () => {
  const pexels = parsePexelsResults({ photos: [{ id: 1, alt: 'Sxysindy portrait', url: 'https://pexels.com/photo/1', width: 2000, height: 3000, src: { original: 'https://images.pexels.com/original.jpg', medium: 'https://images.pexels.com/medium.jpg' } }] }, { videos: [{ id: 2, url: 'https://pexels.com/video/2', image: 'https://images.pexels.com/poster.jpg', duration: 8, video_files: [{ link: 'https://videos.pexels.com/720.mp4', width: 1280, height: 720 }, { link: 'https://videos.pexels.com/1080.mp4', width: 1920, height: 1080 }] }] });
  assert.deepEqual(pexels.media.map(item => item.type), ['image', 'video']);
  assert.equal(pexels.media[1].url, 'https://videos.pexels.com/1080.mp4');

  const giphy = parseGiphyResults({ data: [{ title: 'Sxysindy GIF', url: 'https://giphy.com/gifs/1', images: { original: { url: 'https://media.giphy.com/1.gif', width: '800', height: '600' }, fixed_width: { url: 'https://media.giphy.com/1-small.gif' } } }] });
  assert.equal(giphy.media[0].thumbnail, 'https://media.giphy.com/1-small.gif');

  const gelbooru = parseGelbooruPosts({ post: [{ id: 1, file_url: '//img.gelbooru.com/a.jpg', preview_url: '//img.gelbooru.com/t.jpg', tags: 'sxysindy portrait', width: 1200, height: 1800 }, { id: 3, file_url: '//img.gelbooru.com/a.webm', preview_url: '//img.gelbooru.com/v.jpg', tags: 'sxysindy animation' }] });
  assert.equal(gelbooru.media[0].url, 'https://img.gelbooru.com/a.jpg');
  assert.equal(gelbooru.media[1].type, 'video');

  const danbooru = parseDanbooruPosts([{ id: 2, large_file_url: 'https://cdn.donmai.us/a.jpg', preview_file_url: 'https://cdn.donmai.us/t.jpg', tag_string_character: 'sxysindy', image_width: 1600, image_height: 1200 }, { id: 4, file_url: 'https://cdn.donmai.us/a.mp4', large_file_url: 'https://cdn.donmai.us/a-large.jpg', preview_file_url: 'https://cdn.donmai.us/v.jpg', file_ext: 'mp4', tag_string_character: 'sxysindy' }]);
  assert.equal(danbooru.media[0].link, 'https://danbooru.donmai.us/posts/2');
  assert.equal(danbooru.media[1].type, 'video');
  assert.equal(danbooru.media[1].url, 'https://cdn.donmai.us/a.mp4');
});

test('decode un WARC sans confondre X-Crawler-Content-Encoding avec le corps HTTP', () => {
  const html = '<!doctype html><html><body><img src="https://example.com/original.jpg"></body></html>';
  const record = [
    'WARC/1.0',
    'WARC-Type: response',
    `Content-Length: ${html.length}`,
    '',
    'HTTP/1.1 200 OK',
    'Content-Type: text/html; charset=UTF-8',
    'X-Crawler-Content-Encoding: br',
    '',
    html
  ].join('\r\n');
  assert.equal(decodeWarcHtml(zlib.gzipSync(Buffer.from(record))), html);
});

test('selectionne une seule identite Wikidata et rejette les homonymes', () => {
  const rows = [
    { id: 'QENGINEER', label: 'Douglas Adams', description: 'ingenieur americain', match: { text: 'Douglas Adams' } },
    { id: 'Q42', label: 'Douglas Adams', description: 'ecrivain britannique', match: { text: 'Douglas Adams' } },
    { id: 'QDISAMBIG', label: 'Douglas Adams', description: 'page homonymie', match: { text: 'Douglas Adams' } }
  ];
  const entities = {
    QENGINEER: { labels: { fr: { value: 'Douglas Adams' } }, descriptions: { fr: { value: 'ingenieur americain' } }, claims: { P31: [{ mainsnak: { datavalue: { value: { id: 'Q5' } } } }] }, sitelinks: { enwiki: {} } },
    Q42: {
      labels: { fr: { value: 'Douglas Adams' } },
      descriptions: { fr: { value: 'ecrivain de science-fiction britannique' } },
      claims: {
        P31: [{ mainsnak: { datavalue: { value: { id: 'Q5' } } } }],
        P569: [{ mainsnak: { datavalue: { value: { time: '+1952-03-11T00:00:00Z' } } } }],
        P18: [{ mainsnak: { datavalue: { value: 'Douglas adams portrait cropped.jpg' } } }]
      },
      sitelinks: Object.fromEntries(Array.from({ length: 90 }, (_, index) => [`wiki${index}`, {}]))
    },
    QDISAMBIG: { labels: { fr: { value: 'Douglas Adams' } }, claims: { P31: [{ mainsnak: { datavalue: { value: { id: 'Q4167410' } } } }] }, sitelinks: {} }
  };
  const selected = selectWikidataEntity(rows, entities, 'Douglas Adams', { birthYear: 1952, positiveKeywords: ['science-fiction'] });
  assert.equal(selected.row.id, 'Q42');
  assert.ok(selected.score > 200);

  const tmdb = selectTmdbPerson([
    { id: 1, name: 'Alex Smith', popularity: 2, known_for: [{ title: 'News' }] },
    { id: 2, name: 'Alex Smith', popularity: 80, profile_path: '/alex.jpg', known_for: [{ title: 'Science Fiction Story' }] }
  ], 'Alex Smith', { positiveKeywords: ['science fiction'] });
  assert.equal(tmdb.person.id, 2);
});

test('fusionne les preuves identite et applique le garde-fou adulte', () => {
  const aliases = mergeIdentityEvidence('sxysindy', [], {
    wikidata: { identityAliases: [{ value: 'Sxy Sindy', kind: 'display_name', confidence: 91, evidence: ['Q1'] }] },
    bluesky: { identityAliases: [{ value: '@sindy-alt', kind: 'username', confidence: 94, evidence: ['bsky'] }] }
  });
  assert.ok(aliases.some(alias => alias.value === 'Sxy Sindy'));
  assert.ok(aliases.some(alias => alias.value === '@sindy-alt'));
  const nsfwSources = new Set(['erome']);
  assert.equal(adultSearchGuard({ safe: false, selectedSources: ['erome'], nsfwSources, adultConfirmed: false }).allowed, false);
  assert.equal(adultSearchGuard({ safe: false, selectedSources: ['erome'], nsfwSources, adultConfirmed: true }).allowed, true);
  assert.equal(adultSearchGuard({ safe: true, selectedSources: ['wikidata'], nsfwSources, adultConfirmed: false }).allowed, true);
});

test('ne reintroduit pas un alias rejete lors d une nouvelle resolution identite', () => {
  const rejected = {
    displayName: 'Taylor Swift',
    aliases: ['Nils Sjoberg'],
    usernames: [],
    accounts: [],
    aliasEvidence: [{ value: 'Nils Sjoberg', kind: 'display_name', status: 'rejected' }]
  };
  const updated = applyIdentityEvidenceToPerson(rejected, [{
    value: 'Nils Sjoberg',
    kind: 'display_name',
    confidence: 99,
    sources: ['wikidata']
  }], []);
  assert.ok(!updated.aliases.includes('Nils Sjoberg'));
  assert.equal(updated.aliasEvidence.find(row => row.value === 'Nils Sjoberg').status, 'rejected');
});

test('conserve les alias et comptes decouverts en candidats tant qu ils ne sont pas confirmes', () => {
  const updated = applyIdentityEvidenceToPerson({
    displayName: 'Creator Example',
    aliases: [],
    usernames: [],
    accounts: []
  }, [{
    value: 'Creator Alt',
    kind: 'display_name',
    confidence: 98,
    sources: ['wikidata']
  }, {
    value: '@creator-alt',
    kind: 'username',
    confidence: 96,
    sources: ['bluesky']
  }], [{ platform: 'bluesky', username: 'creator-alt', url: 'https://bsky.app/profile/creator-alt' }]);
  assert.deepEqual(updated.aliases, []);
  assert.deepEqual(updated.usernames, []);
  assert.equal(updated.aliasEvidence.length, 2);
  assert.equal(updated.discoveredAccounts[0].status, 'to_review');
  assert.deepEqual(updated.accounts, []);
});

test('valide strictement les profils Person Finder et bloque un age mineur ou ambigu', () => {
  assert.equal(isPersonMinorOrAgeAmbiguous({ birthYear: new Date().getFullYear() - 18 }), true);
  assert.equal(isPersonMinorOrAgeAmbiguous({ birthYear: new Date().getFullYear() - 19 }), false);
  assert.equal(validatePersonPayload({ name: '', publicOnly: true, safeMode: true }).error, 'Nom requis');
  assert.equal(validatePersonPayload({ name: 'Test', publicOnly: false, safeMode: true }).error, 'Person Finder exige publicOnly et safeMode actifs');
  assert.equal(validatePersonPayload({
    name: 'Test',
    publicOnly: true,
    safeMode: true,
    adultConfirmed: true,
    birthYear: new Date().getFullYear() - 18
  }).code, 'minor_or_age_ambiguous');
  const valid = validatePersonPayload({
    name: 'Test',
    publicOnly: true,
    safeMode: true,
    accounts: [{ platform: 'youtube', username: 'test', url: 'https://youtube.com/@test' }]
  });
  assert.equal(valid.error, undefined);
  assert.equal(valid.value.accounts.length, 1);
  assert.ok(valid.value.accounts[0].id);
});

test('applique les types actions et priorites des regles Person Finder', () => {
  const link = {
    status: 'to_review',
    personScore: 60,
    query: '"Creator" interview',
    media: {
      title: 'Creator interview',
      source: 'YouTube',
      sourceId: 'youtube',
      url: 'https://cdn.example.com/video.mp4',
      link: 'https://youtube.com/watch?v=1'
    }
  };
  assert.equal(personRuleMatches({ type: 'domain', value: 'youtube.com' }, link), true);
  assert.equal(personRuleMatches({ type: 'source', value: 'youtube' }, link), true);
  assert.equal(personRuleMatches({ type: 'query', value: 'interview' }, link), true);
  assert.equal(personRuleMatches({ type: 'title', value: 'unrelated' }, link), false);
  const store = {
    personValidationRules: [
      { id: 'newest', personId: 'p1', type: 'source', value: 'youtube', action: 'review', createdAt: '2026-01-03' },
      { id: 'boost', personId: 'p1', type: 'domain', value: 'youtube.com', action: 'boost', boost: 15, createdAt: '2026-01-02' },
      { id: 'oldest', personId: 'p1', type: 'keyword', value: 'creator', action: 'confirm', createdAt: '2026-01-01' }
    ]
  };
  const applied = applyPersonRules(store, 'p1', link);
  assert.equal(applied.status, 'to_review');
  assert.equal(applied.personScore, 75);
  assert.deepEqual(applied.matchedRules, ['oldest', 'boost', 'newest']);
});

test('score les comptes confirmes et penalise une date de naissance contradictoire', () => {
  const person = {
    displayName: 'Alex Example',
    birthYear: 1990,
    aliases: [],
    usernames: [],
    positiveKeywords: [],
    excludeKeywords: [],
    accounts: [{ platform: 'youtube', username: 'alexofficial', url: 'https://youtube.com/@alexofficial', status: 'confirmed' }]
  };
  const accountMatch = scorePersonMedia(person, { title: 'alexofficial new video', confidenceScore: 20 });
  assert.equal(accountMatch.score, 94);
  const contradiction = scorePersonMedia(person, { title: 'Alex Example', description: 'born in 1982', confidenceScore: 20 });
  assert.ok(contradiction.score <= 40);
  assert.ok(contradiction.evidence.some(reason => reason.includes('contradictoire')));
});

test('calcule la distance de Hamming des empreintes perceptuelles', () => {
  assert.equal(hammingDistance('0000000000000000', '0000000000000000'), 0);
  assert.equal(hammingDistance('0000000000000000', 'ffffffffffffffff'), 64);
  assert.equal(hammingDistance('invalid', 'ffffffffffffffff'), Number.POSITIVE_INFINITY);
});

test('conserve l original plutot que sa miniature', () => {
  const extracted = extractImagesFromHtml(
    '<img src="https://cdn.example/photo.thumb.jpg" data-full-image="https://cdn.example/photo-original.jpg" alt="Mia portrait" width="300" height="300">',
    'https://example.com/topic/mia',
    'mia',
    'bellazon',
    10,
    { trustedContext: true }
  );
  assert.equal(extracted[0].url, 'https://cdn.example/photo-original.jpg');

  const rows = dedupeBestMedia([
    { type: 'image', url: 'https://cdn.example/album/thumbs/photo.jpg' },
    { type: 'image', url: 'https://cdn.example/album/photo.jpg' }
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].url, 'https://cdn.example/album/photo.jpg');

  const forumRows = dedupeBestMedia([
    { type: 'image', url: 'https://www.bellazon.com/main/uploads/photo.thumb.jpg.aaaaaaaa.jpg' },
    { type: 'image', url: 'https://www.bellazon.com/main/uploads/photo.jpg.bbbbbbbb.jpg' }
  ]);
  assert.equal(forumRows.length, 1);
  assert.equal(forumRows[0].url, 'https://www.bellazon.com/main/uploads/photo.jpg.bbbbbbbb.jpg');
});

test('bloque les plages privees et les URLs locales', async () => {
  ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.1.1', '::1', '::ffff:127.0.0.1'].forEach(address => assert.equal(isPrivateIp(address), true));
  assert.equal(isPrivateIp('8.8.8.8'), false);
  await assert.rejects(() => validatePublicMediaUrl('http://127.0.0.1/private'), /privee/);
  await assert.rejects(() => validatePublicMediaUrl('http://localhost/private'), /local/);
  await assert.rejects(() => validatePublicMediaUrl('file:///etc/passwd'), /http/);
});

test('construit un plan Person Finder borne et sans doublon', () => {
  const queries = buildPersonQueries({ displayName: 'Sxysindy', aliases: ['Sxysindy', 'AliasX'], usernames: ['sxysindy'], positiveKeywords: ['creator'], accounts: [] }, 'deep');
  assert.ok(queries.length <= 32);
  assert.equal(new Set(queries).size, queries.length);
  assert.ok(queries.some(query => query.includes('AliasX')));
});

test('utilise le moteur Google programmable fourni et respecte SafeSearch', () => {
  const safeUrl = new URL(buildGoogleCseUrl('Sxysindy', { imageLimit: 35, safe: true }, 'test-key'));
  assert.equal(safeUrl.searchParams.get('cx'), '155c4d451e53743c2');
  assert.equal(safeUrl.searchParams.get('searchType'), 'image');
  assert.equal(safeUrl.searchParams.get('num'), '10');
  assert.equal(safeUrl.searchParams.get('safe'), 'active');

  const adultUrl = new URL(buildGoogleCseUrl('Sxysindy', { imageLimit: 1, safe: false }, 'test-key'));
  assert.equal(adultUrl.searchParams.get('safe'), 'off');
});

test('expose des contrats API coherents', async () => {
  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).app, 'MediaGatherer');

  const missingQuery = await fetch(`${baseUrl}/api/search`);
  assert.equal(missingQuery.status, 400);

  const unknownApi = await fetch(`${baseUrl}/api/does-not-exist`);
  assert.equal(unknownApi.status, 404);
  assert.match(unknownApi.headers.get('content-type'), /application\/json/);

  const blockedProxy = await fetch(`${baseUrl}/api/proxy?url=${encodeURIComponent('http://127.0.0.1/private')}`);
  assert.equal(blockedProxy.status, 400);

  const blockedAccount = await fetch(`${baseUrl}/api/account/scrape?url=${encodeURIComponent('http://127.0.0.1/private')}`);
  assert.equal(blockedAccount.status, 400);

  const blockedAdultWayback = await fetch(`${baseUrl}/api/wayback/hosts?q=sxysindy&safe=false`);
  assert.equal(blockedAdultWayback.status, 403);

  const blockedAdultSource = await fetch(`${baseUrl}/api/sources/gelbooru/test?q=test&safe=false`);
  assert.equal(blockedAdultSource.status, 403);

  const unknownJob = await fetch(`${baseUrl}/api/queue/jobs/not-found/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(unknownJob.status, 404);

  const rejectedCollection = await fetch(`${baseUrl}/api/collection`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'javascript:alert(1)' }) });
  assert.equal(rejectedCollection.status, 400);

  const history = await fetch(`${baseUrl}/api/history`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'client-controlled', createdAt: '2000-01-01', query: 'sxysindy' }) });
  const historyItem = await history.json();
  assert.equal(history.status, 200);
  assert.notEqual(historyItem.id, 'client-controlled');
  assert.notEqual(historyItem.createdAt, '2000-01-01');

  const corsRejected = await fetch(`${baseUrl}/api/health`, { headers: { origin: 'https://attacker.invalid' } });
  assert.equal(corsRejected.status, 403);

  const desktopQa = await fetch(`${baseUrl}/api/desktop/qa`);
  assert.equal(desktopQa.status, 200);
  assert.equal((await desktopQa.json()).assetsReady, true);

  const adapters = await fetch(`${baseUrl}/api/sources/adapters`).then(response => response.json());
  const eporner = adapters.adapters.find(adapter => adapter.id === 'eporner');
  assert.equal(eporner.mode, 'eporner-api-v2');
  assert.equal(eporner.availability, 'official-public-api-with-html-fallback');
  assert.equal(adapters.adapters.find(adapter => adapter.id === 'phunforum').subtype, 'forum');
  assert.equal(adapters.adapters.find(adapter => adapter.id === 'google').authRequired, true);
  assert.match(adapters.adapters.find(adapter => adapter.id === 'flickr').availability, /^(?:public-fallback-available|official-api-configured-with-public-fallback)$/);
  assert.equal(adapters.adapters.find(adapter => adapter.id === 'wayback').mode, 'wayback-cdx');
  assert.equal(adapters.adapters.find(adapter => adapter.id === 'telegram').mode, 'telegram-web-public-bounded');
  assert.equal(adapters.adapters.find(adapter => adapter.id === 'telegram').implementation, 'dedicated-adapter');
  assert.equal(adapters.adapters.find(adapter => adapter.id === 'telegram').availability, 'bounded-public-channel-web');
  assert.equal(adapters.adapters.find(adapter => adapter.id === 'openverse').implementation, 'dedicated-adapter');
  assert.equal(adapters.adapters.find(adapter => adapter.id === 'commoncrawl').mode, 'commoncrawl-warc');
  assert.equal(adapters.adapters.find(adapter => adapter.id === 'github').mode, 'github-users-api');
  assert.equal(adapters.adapters.find(adapter => adapter.id === 'gelbooru').mode, 'gelbooru-dapi');
  assert.equal(adapters.adapters.find(adapter => adapter.id === 'fanvue').implementation, 'source-crawl-adapter');
  assert.equal(adapters.adapters.find(adapter => adapter.id === 'coomer').mode, 'coomer-profile-api-v1');
  assert.equal(adapters.adapters.find(adapter => adapter.id === 'coomer').availability, 'public-identity-metadata-only');

  const providersResponse = await fetch(`${baseUrl}/api/connections/providers`);
  const connectionCookie = providersResponse.headers.get('set-cookie').split(';')[0];
  const providers = await providersResponse.json();
  const google = providers.providers.find(provider => provider.id === 'google');
  assert.equal(google.fields.find(field => field.name === 'cx').defaultValue, '155c4d451e53743c2');
  assert.deepEqual(google.fields.filter(field => field.required).map(field => field.name), ['apiKey']);
  assert.ok(['searxng', 'lemmy', 'pixelfed', 'github', 'podcastindex', 'pexels', 'giphy', 'gelbooru', 'danbooru'].every(id => providers.providers.some(provider => provider.id === id)));

  const googleSave = await fetch(`${baseUrl}/api/connections/google`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: connectionCookie }, body: JSON.stringify({ apiKey: 'test-key' }) });
  assert.equal(googleSave.status, 200);
  const configuredProviders = await fetch(`${baseUrl}/api/connections/providers`, { headers: { cookie: connectionCookie } }).then(response => response.json());
  assert.equal(configuredProviders.providers.find(provider => provider.id === 'google').storage, 'isolated-session-memory');
  const isolatedProviders = await fetch(`${baseUrl}/api/connections/providers`).then(response => response.json());
  assert.equal(isolatedProviders.providers.find(provider => provider.id === 'google').storage, 'none');
  const googleClear = await fetch(`${baseUrl}/api/connections/google`, { method: 'DELETE', headers: { cookie: connectionCookie } });
  assert.equal(googleClear.status, 200);
  assert.equal((await googleClear.json()).removed, true);
});

test('conserve les preuves et le statut des alias entre Media Finder et Person Finder', async () => {
  const personResponse = await fetch(`${baseUrl}/api/persons`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Alias Workflow Test', publicOnly: true, safeMode: true })
  });
  assert.equal(personResponse.status, 200);
  const person = await personResponse.json();

  const bulkResponse = await fetch(`${baseUrl}/api/aliases/candidates/bulk`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      personId: person.id,
      query: 'Alias Workflow Test',
      candidates: [{
        value: 'Nils Sjoberg',
        kind: 'display_name',
        status: 'to_review',
        confidence: 93,
        sources: ['wikidata'],
        evidence: ['https://www.wikidata.org/wiki/Q26876']
      }]
    })
  });
  assert.equal(bulkResponse.status, 200);
  const candidate = (await bulkResponse.json()).candidates[0];
  assert.equal(candidate.status, 'to_review');
  assert.equal(candidate.personId, person.id);
  assert.deepEqual(candidate.sources, ['wikidata']);

  const personCandidates = await fetch(`${baseUrl}/api/aliases/candidates?personId=${encodeURIComponent(person.id)}`).then(response => response.json());
  assert.equal(personCandidates.candidates.length, 1);
  assert.equal(personCandidates.candidates[0].confidence, 93);
  assert.deepEqual(personCandidates.candidates[0].evidence, ['https://www.wikidata.org/wiki/Q26876']);

  const confirmedResponse = await fetch(`${baseUrl}/api/aliases/candidates/${encodeURIComponent(candidate.id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'confirmed' })
  });
  assert.equal(confirmedResponse.status, 200);
  let updatedPerson = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}`).then(response => response.json());
  assert.ok(updatedPerson.aliases.includes('Nils Sjoberg'));
  assert.equal(updatedPerson.aliasEvidence.find(row => row.id === candidate.id)?.status, 'confirmed');

  const rejectedResponse = await fetch(`${baseUrl}/api/aliases/candidates/${encodeURIComponent(candidate.id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'rejected' })
  });
  assert.equal(rejectedResponse.status, 200);
  updatedPerson = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}`).then(response => response.json());
  assert.ok(!updatedPerson.aliases.includes('Nils Sjoberg'));
  assert.equal(updatedPerson.aliasEvidence.find(row => row.id === candidate.id)?.status, 'rejected');

  const deleteCandidate = await fetch(`${baseUrl}/api/aliases/candidates/${encodeURIComponent(candidate.id)}`, { method: 'DELETE' });
  assert.equal(deleteCandidate.status, 200);
  updatedPerson = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}`).then(response => response.json());
  assert.ok(!updatedPerson.aliasEvidence.some(row => row.id === candidate.id));

  const deletePerson = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}`, { method: 'DELETE' });
  assert.equal(deletePerson.status, 200);
});

test('securise le cycle complet profil comptes validation timeline rapport et graphe', async () => {
  const currentYear = new Date().getFullYear();
  const rejectedMinor = await fetch(`${baseUrl}/api/persons`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Minor Guard Test',
      publicOnly: true,
      safeMode: true,
      adultConfirmed: true,
      birthYear: currentYear - 18
    })
  });
  assert.equal(rejectedMinor.status, 400);
  assert.equal((await rejectedMinor.json()).code, 'minor_or_age_ambiguous');

  const personResponse = await fetch(`${baseUrl}/api/persons`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Person Workflow Test',
      type: 'creator',
      publicOnly: true,
      safeMode: true,
      birthYear: 1990
    })
  });
  assert.equal(personResponse.status, 200);
  const person = await personResponse.json();

  const invalidPatch = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ aliases: 'not-an-array' })
  });
  assert.equal(invalidPatch.status, 400);
  const unsafePatch = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ publicOnly: false })
  });
  assert.equal(unsafePatch.status, 400);

  const invalidAccount = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'javascript:alert(1)' })
  });
  assert.equal(invalidAccount.status, 400);
  const accountResponse = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ platform: 'youtube', username: 'workflow', url: 'https://youtube.com/@workflow' })
  });
  assert.equal(accountResponse.status, 200);
  const account = (await accountResponse.json()).account;
  assert.ok(account.id);
  const duplicateAccount = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ platform: 'youtube', username: 'workflow', url: 'https://youtube.com/@workflow' })
  });
  assert.equal(duplicateAccount.status, 409);
  const editedAccount = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}/accounts/${encodeURIComponent(account.id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'workflow-edited' })
  });
  assert.equal(editedAccount.status, 200);

  const searchPlan = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}/search-plan?depth=normal&maxQueries=4&sources=duckduckgo,telegram,youtube,wikidata`).then(response => response.json());
  assert.equal(searchPlan.tasks.length, 4);
  assert.ok(searchPlan.coverage.some(row => row.identityValue === 'workflow-edited' && row.sourceId === 'youtube' && row.state === 'planned'));
  assert.ok(searchPlan.coverage.some(row => row.identityValue === 'Person Workflow Test' && row.sourceId === 'telegram' && row.reason === 'telegram_requires_username'));
  const drySearch = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      depth: 'normal',
      maxQueries: 4,
      sources: 'duckduckgo,telegram,youtube,wikidata',
      resolveIdentity: false,
      dryRun: true
    })
  });
  assert.equal(drySearch.status, 200);
  assert.equal((await drySearch.json()).dryRun, true);

  const mediaResponse = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}/media`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      media: {
        title: 'Person Workflow Test interview',
        url: 'https://cdn.example.com/workflow.jpg',
        link: 'https://youtube.com/watch?v=workflow',
        source: 'YouTube'
      },
      mediaType: 'image',
      personScore: 91,
      evidence: ['nom exact']
    })
  });
  assert.equal(mediaResponse.status, 200);
  const mediaLink = await mediaResponse.json();
  const validation = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}/media/${encodeURIComponent(mediaLink.id)}/validate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'confirmed', note: 'preuve verifiee' })
  });
  assert.equal(validation.status, 200);

  const ruleResponse = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}/validation/rules`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'source', action: 'boost', value: 'youtube', boost: 12 })
  });
  assert.equal(ruleResponse.status, 200);
  assert.equal((await ruleResponse.json()).boost, 12);

  const timeline = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}/timeline`).then(response => response.json());
  assert.ok(timeline.events.some(event => event.type === 'account_added'));
  assert.ok(timeline.events.some(event => event.type === 'media_discovered'));
  assert.ok(timeline.events.some(event => event.type === 'media_validated'));
  assert.ok(timeline.events.some(event => event.type === 'rule_created'));
  const timelineStats = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}/timeline/stats`).then(response => response.json());
  assert.equal(timelineStats.media, 1);
  assert.equal(timelineStats.validated, 1);
  const timelineExport = await fetch(`${baseUrl}/api/exports/person-timeline?personId=${encodeURIComponent(person.id)}&format=json`);
  assert.equal(timelineExport.status, 200);
  assert.match(await timelineExport.text(), /media_discovered/);

  const graph = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}/graph`).then(response => response.json());
  assert.ok(graph.nodes.some(node => node.type === 'person'));
  assert.ok(graph.nodes.some(node => node.type === 'media'));
  const report = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}/report`).then(response => response.json());
  assert.equal(report.scope.publicOnly, true);
  assert.equal(report.stats.media.validated, 1);

  const deleteAccount = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}/accounts/${encodeURIComponent(account.id)}`, { method: 'DELETE' });
  assert.equal(deleteAccount.status, 200);
  const deletePerson = await fetch(`${baseUrl}/api/persons/${encodeURIComponent(person.id)}`, { method: 'DELETE' });
  assert.equal(deletePerson.status, 200);
});

test('garde les contrats DOM et le registre de sources synchronises', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const client = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  const styles = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
  const htmlIds = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  const duplicateIds = htmlIds.filter((id, index) => htmlIds.indexOf(id) !== index);
  assert.deepEqual(duplicateIds, []);

  const explorer = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'explorer.js'), 'utf8');
  const requiredIds = [
    ...client.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g),
    ...explorer.matchAll(/byId\(['"]([^'"]+)['"]\)/g)
  ].map(match => match[1]);
  const missingIds = [...new Set(requiredIds)].filter(id => !htmlIds.includes(id));
  assert.deepEqual(missingIds, []);

  const sourcePayload = await fetch(`${baseUrl}/api/sources`).then(response => response.json());
  const sourceIds = sourcePayload.sources.map(source => source.id);
  const addedSources = [
    'artic', 'wellcome', 'finna', 'museumsvictoria', 'jikan', 'cheapshark', 'freetogame', 'pokemontcg', 'disney',
    'gallica', 'gutendex', 'openfoodfacts',
    'commoncrawl', 'searxng', 'lemmy', 'github', 'odysee', 'musicbrainz', 'gdelt', 'podcastindex', 'coomer',
    'fanvue', 'chaturbate', 'stripchat', 'camsoda', 'livejasmin', 'indexxx', 'boobpedia', 'gelbooru', 'danbooru',
    'pixelfed', 'pexels', 'giphy',
    'wikipedia', 'tvmaze', 'openlibrary', 'nasalibrary', 'loc', 'metmuseum', 'safebooru', 'yandere', 'konachan',
    'yandex', 'bingvideos', 'civitai', 'redtube', 'e621', 'porntrex',
    'clevelandart', 'vam', 'itunes', 'deezer', 'inaturalist', 'derpibooru', 'kitsu', 'anilist', 'gbif', 'spaceflightnews'
  ];
  assert.equal(sourceIds.length, 206);
  assert.ok(['openverse', 'snapchat', 'threads', ...addedSources].every(sourceId => sourceIds.includes(sourceId)));
  assert.match(client, /fetch\(`\$\{API_BASE\}\/api\/sources`\)/);
  assert.match(client, /createSourceChip\(source\)/);
  assert.match(client, /populateSourceFilter\(\)/);
  assert.match(html, /<option value="smart" selected>Intelligent<\/option>/);
  assert.match(client, /mediagatherer-search-cache-v1/);
  assert.match(client, /restoreSearchSnapshot\(lastSearchConfig\)/);
  assert.match(html, /id="images-results-scroll" class="zone-content-scroll" role="region" aria-labelledby="images-zone-title" tabindex="0"/);
  assert.match(html, /id="videos-results-scroll" class="zone-content-scroll" role="region" aria-labelledby="videos-zone-title" tabindex="0"/);
  assert.match(html, /id="alias-action-panel"/);
  assert.match(html, /id="person-alias-candidates"/);
  assert.match(styles, /--media-results-height:\s*clamp\(/);
  assert.match(styles, /\.zone-content-scroll\s*\{[^}]*overflow-y:\s*auto;/s);
  assert.match(styles, /\.alias-action-panel\s*\{/);
  assert.match(client, /\/api\/aliases\/candidates\/bulk/);
  assert.match(client, /runSearchWithCurrentControls\(\{ append: true, aliasOf: parentQuery \}\)/);
  assert.match(client, /searchForm\.requestSubmit\(\)/);
  assert.ok(sourcePayload.sources.every(source => ['normal', 'social', 'identity', 'nsfw'].includes(source.category)));
  assert.equal(sourcePayload.sources.filter(source => source.category === 'nsfw').length, 57);
  assert.equal(new Set(sourceIds).size, sourceIds.length);
});

test('chaque source expose un contrat de transport public testable', async () => {
  const sourcePayload = await fetch(`${baseUrl}/api/sources`).then(response => response.json());
  const adapterPayload = await fetch(`${baseUrl}/api/sources/adapters`).then(response => response.json());
  assert.equal(adapterPayload.adapters.length, sourcePayload.sources.length);
  for (const source of sourcePayload.sources) {
    const adapter = adapterPayload.adapters.find(row => row.id === source.id);
    assert.ok(adapter, `adaptateur absent: ${source.id}`);
    assert.ok(Array.isArray(adapter.supports) && adapter.supports.length > 0, `supports absents: ${source.id}`);
    assert.ok(Array.isArray(adapter.domains) && adapter.domains.length > 0, `domaine absent: ${source.id}`);
    assert.ok(adapter.canary?.query && adapter.canary?.inputType && adapter.canary?.expected, `canari absent: ${source.id}`);
    const urls = sourceSearchUrls(source.id, 'test');
    assert.ok(urls.length > 0 && urls.every(url => /^https:\/\//.test(url)), `transport invalide: ${source.id}`);
  }
});

test('persiste la frequence et l activation des veilles dans le routeur dedie', async () => {
  const createdResponse = await fetch(`${baseUrl}/api/monitors`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      query: 'Monitor Workflow Test',
      enabled: true,
      intervalMinutes: 1,
      newOnly: true,
      config: {
        query: 'Monitor Workflow Test',
        checkedSources: ['duckduckgo', 'unknown-source'],
        safeSearch: true,
        mediaKind: 'both'
      },
      baselineItems: [{ url: 'https://cdn.example.com/baseline.jpg' }]
    })
  });
  assert.equal(createdResponse.status, 200);
  const monitor = await createdResponse.json();
  assert.equal(monitor.intervalMinutes, 15);
  assert.deepEqual(monitor.config.checkedSources, ['duckduckgo']);
  assert.equal(monitor.lastMediaKeys.length, 1);

  const due = await fetch(`${baseUrl}/api/monitors?due=true`).then(response => response.json());
  assert.ok(!due.items.some(item => item.id === monitor.id));

  const patchedResponse = await fetch(`${baseUrl}/api/monitors/${encodeURIComponent(monitor.id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false, intervalMinutes: 30 })
  });
  assert.equal(patchedResponse.status, 200);
  const patched = await patchedResponse.json();
  assert.equal(patched.enabled, false);
  assert.equal(patched.intervalMinutes, 30);
  assert.equal(patched.nextRunAt, null);

  const deleted = await fetch(`${baseUrl}/api/monitors/${encodeURIComponent(monitor.id)}`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
});

test('utilise uniquement des icones Lucide disponibles', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const iconNames = [...html.matchAll(/data-lucide="([^"]+)"/g)].map(match => match[1]);
  const toPascalCase = value => value.split('-').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join('');
  const missing = [...new Set(iconNames)].filter(name => !lucide.icons[toPascalCase(name)]);
  assert.deepEqual(missing, []);
});

test('exporte les resultats en CSV et Markdown', async () => {
  const payload = { images: [{ title: 'Sxysindy photo', url: 'https://example.com/photo.jpg' }], videos: [] };
  const csv = await fetch(`${baseUrl}/api/exports/results?format=csv`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition'), /results\.csv/);
  assert.match(await csv.text(), /Sxysindy photo/);

  const markdown = await fetch(`${baseUrl}/api/exports/results?format=markdown`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  assert.equal(markdown.status, 200);
  assert.match(await markdown.text(), /Sxysindy photo/);
});

test('normalise les 9 nouvelles sources catalogue public et l API RedGIFs v2', () => {
  const wiki = parseWikipediaResults({
    query: {
      pages: {
        8091: {
          title: 'Douglas Adams',
          index: 1,
          extract: 'English author and satirist.',
          fullurl: 'https://en.wikipedia.org/wiki/Douglas_Adams',
          original: { source: 'https://upload.wikimedia.org/douglas.jpg', width: 1000, height: 1200 },
          thumbnail: { source: 'https://upload.wikimedia.org/douglas_600.jpg', width: 600, height: 720 }
        }
      }
    }
  }, 'Douglas Adams');
  assert.equal(wiki.media.length, 1);
  assert.equal(wiki.media[0].originalConfirmed, true);
  assert.equal(wiki.aliases[0].value, 'Douglas Adams');

  const tvmaze = parseTvmazePeople([{
    score: 1,
    person: {
      id: 46432,
      name: 'Tom Hanks',
      url: 'https://www.tvmaze.com/people/46432/tom-hanks',
      birthday: '1956-07-09',
      image: { original: 'https://static.tvmaze.com/orig.jpg', medium: 'https://static.tvmaze.com/med.jpg' }
    }
  }], 'Tom Hanks');
  assert.equal(tvmaze.media.length, 1);
  assert.equal(tvmaze.media[0].url, 'https://static.tvmaze.com/orig.jpg');

  const openlib = parseOpenLibraryAuthors({
    docs: [{
      key: 'OL272947A',
      name: 'Douglas Adams',
      alternate_names: ['Douglas Noël Adams', 'Adams, Douglas'],
      birth_date: '11 March 1952'
    }]
  }, 'Douglas Adams');
  assert.equal(openlib.media.length, 1);
  assert.ok(openlib.aliases.some(a => a.value === 'Douglas Noël Adams'));
  assert.ok(!openlib.aliases.some(a => a.value === 'Adams, Douglas'));

  const nasa = parseNasaLibraryResults({
    collection: {
      items: [{
        data: [{ nasa_id: 'AS11-40-5874', title: 'Apollo 11 Moonwalk', media_type: 'image', description: 'NASA Apollo mission' }],
        links: [{ rel: 'preview', href: 'https://images-assets.nasa.gov/image/AS11-40-5874/thumb.jpg' }]
      }]
    }
  }, 'Apollo');
  assert.equal(nasa.media.length, 1);
  assert.match(nasa.media[0].link, /images\.nasa\.gov\/details\/AS11-40-5874/);

  const loc = parseLocResults({
    results: [{
      title: 'NASA Launch Pad',
      url: 'https://www.loc.gov/item/123/',
      image_url: ['https://tile.loc.gov/small.jpg#w=150', 'https://tile.loc.gov/large.jpg#w=1024'],
      description: ['Archival NASA photograph']
    }]
  }, 'NASA');
  assert.equal(loc.media.length, 1);
  assert.equal(loc.media[0].url, 'https://tile.loc.gov/large.jpg');

  const met = parseMetMuseumObject({
    objectID: 436524,
    title: 'Sunflowers',
    artistDisplayName: 'Vincent van Gogh',
    primaryImage: 'https://images.metmuseum.org/orig.jpg',
    primaryImageSmall: 'https://images.metmuseum.org/small.jpg',
    objectURL: 'https://www.metmuseum.org/art/collection/search/436524'
  }, 'sunflowers');
  assert.equal(met.originalConfirmed, true);
  assert.equal(met.url, 'https://images.metmuseum.org/orig.jpg');

  const safebooru = parseSafebooruPosts([{ id: 10, tags: 'landscape sky', file_url: 'https://safebooru.org/images/1/a.png', preview_url: 'https://safebooru.org/thumbnails/1/a.jpg', width: 1200, height: 800 }]);
  assert.equal(safebooru.media.length, 1);

  const moe = parseMoebooruPosts([{ id: 99, tags: 'landscape clouds', file_url: 'https://files.yande.re/image/99.jpg', preview_url: 'https://assets.yande.re/prev/99.jpg', width: 1920, height: 1080, rating: 's' }], 'yande.re');
  assert.equal(moe.media.length, 1);
  assert.equal(moe.media[0].link, 'https://yande.re/post/show/99');

  const redgifs = parseRedgifsApiResults({
    gifs: [
      { id: 'unrelated1', userName: 'other', tags: ['unrelated'], urls: { hd: 'https://media.redgifs.com/other.mp4', poster: 'https://media.redgifs.com/other.jpg' } },
      { id: 'match1', userName: 'miakhalifa', tags: ['Mia Khalifa'], duration: 14, width: 720, height: 1280, urls: { hd: 'https://media.redgifs.com/match1.mp4', poster: 'https://media.redgifs.com/match1.jpg', html: 'https://www.redgifs.com/ifr/match1' } }
    ]
  }, 'mia khalifa', 5);
  assert.equal(redgifs.media.length, 1);
  assert.equal(redgifs.media[0].url, 'https://media.redgifs.com/match1.mp4');
  assert.equal(redgifs.media[0].embedUrl, 'https://www.redgifs.com/ifr/match1');

  assert.equal(isLikelyFileHosterUrl('https://k2s.cc/file/abc/video.mp4'), true);
  assert.equal(isLikelyFileHosterUrl('https://filejoker.net/xyz/video.mp4'), true);
  assert.equal(isLikelyFileHosterUrl('https://cdn.example.com/video.mp4'), false);

  const pt = parsePeerTubeResults({
    data: [{
      uuid: 'abc',
      name: 'NASA Mars Rover',
      url: 'https://tube.example.org/w/abc',
      previewPath: '/lazy-static/previews/abc.jpg'
    }]
  }, 'https://sepiasearch.org');
  assert.equal(pt.media[0].thumbnail, 'https://tube.example.org/lazy-static/previews/abc.jpg');

  const yandexState = JSON.stringify({
    initialState: {
      serpList: {
        items: {
          entities: {
            e1: {
              viewerData: {
                preview: [{ url: 'https://cdn.example/nasa-small.jpg', w: 400, h: 300 }],
                dups: [{ url: 'https://cdn.example/nasa-hd.jpg', w: 1920, h: 1080 }],
                thumb: { url: '//avatars.mds.yandex.net/i?id=abc' }
              },
              snippet: { title: 'NASA Telescope', url: 'https://science.nasa.gov/article' }
            }
          }
        }
      }
    }
  }).replace(/"/g, '&quot;');
  const yandex = parseYandexImageResults(`<div data-state="${yandexState}"></div>`, 'NASA', 10);
  assert.equal(yandex.media.length, 1);
  assert.equal(yandex.media[0].url, 'https://cdn.example/nasa-hd.jpg');
  assert.equal(yandex.media[0].width, 1920);

  const bvHtml = `<div class="mc_vtvc"><div vrhm='{"murl":"https://www.tiktok.com/@nasa/video/123","du":"01:40","purl":"/videos/riverview?churl=https%3A%2F%2Fwww.tiktok.com%2F%40nasa"}'></div><div class="mc_vtvc_title">NASA Launch</div><img src="https://tse1.mm.bing.net/thumb.jpg"></div>`;
  const bv = parseBingVideoResults(bvHtml, 'NASA', 10);
  assert.equal(bv.media.length, 1);
  assert.equal(bv.media[0].duration, '01:40');
  assert.deepEqual(bv.accounts, ['https://www.tiktok.com/@nasa']);

  const civ = parseCivitaiResults({
    items: [{
      id: 128,
      name: 'Cyberpunk Art',
      creator: { username: 'cyberartist' },
      tags: ['cyberpunk'],
      modelVersions: [{ images: [{ url: 'https://image.civitai.com/original=true/1.jpeg', nsfwLevel: 1, width: 1024, height: 1024, type: 'image' }] }]
    }]
  }, 'cyberpunk', false);
  assert.equal(civ.media.length, 1);
  assert.equal(civ.media[0].originalConfirmed, true);

  const rt = parseRedtubeApiResults({
    videos: [{ video: { video_id: '42', title: 'Mia Khalifa sample', url: 'https://www.redtube.com/42', embed_url: 'https://embed.redtube.com/?id=42', duration: '10:00', default_thumb: 'https://cdn.rdt/42.jpg' } }]
  }, 'mia khalifa', 5);
  assert.equal(rt.media.length, 1);
  assert.equal(rt.media[0].embedUrl, 'https://embed.redtube.com/?id=42');

  const e6 = parseE621Posts([{
    id: 77,
    tags: ['landscape', 'sky'],
    rating: 's',
    files: { meta: { ext: 'mp4', duration: 12 }, original: { url: 'https://static1.e621.net/77.mp4', width: 1920, height: 1080 }, preview: { jpg: 'https://static1.e621.net/77.jpg' } }
  }]);
  assert.equal(e6.media.length, 1);
  assert.equal(e6.media[0].type, 'video');
});

test('normalise les 8 nouvelles sources publiques (musees, musique, communautes, anime)', () => {
  const cma = parseClevelandArtResults({
    data: [{
      accession_number: '1958.39',
      title: 'The Red Kerchief',
      tombstone: 'Claude Monet, oil on fabric',
      url: 'https://clevelandart.org/art/1958.39',
      images: { print: { url: 'https://cdn.cma.test/print.jpg', width: 2732, height: 3400 }, web: { url: 'https://cdn.cma.test/web.jpg', width: 723, height: 900 } }
    }]
  }, 'Monet');
  assert.equal(cma.media.length, 1);
  assert.equal(cma.media[0].originalConfirmed, true);

  const vam = parseVamResults({
    records: [{
      systemNumber: 'O1476560',
      objectType: 'Photograph',
      _primaryTitle: 'A portrait of a man',
      _primaryMaker: { name: 'Studio' },
      _images: { _iiif_image_base_url: 'https://framemark.vam.ac.uk/collections/2026PP1985/', _primary_thumbnail: 'https://framemark.vam.ac.uk/collections/2026PP1985/thumb.jpg' }
    }]
  }, 'portrait');
  assert.equal(vam.media.length, 1);
  assert.match(vam.media[0].url, /!1200,1200/);

  const itunes = parseItunesResults({
    results: [{
      kind: 'music-video',
      artistName: 'David Bowie',
      trackName: 'Space Oddity',
      artworkUrl100: 'https://is1-ssl.mzstatic.com/image/100x100bb.jpg',
      previewUrl: 'https://video-ssl.itunes.apple.com/preview.m4v',
      artistViewUrl: 'https://music.apple.com/artist/david-bowie'
    }]
  }, 'David Bowie');
  assert.equal(itunes.media.length, 1);
  assert.equal(itunes.media[0].type, 'video');
  assert.equal(itunes.aliases[0].value, 'David Bowie');

  const deezer = parseDeezerArtists({
    data: [{ id: 997, name: 'David Bowie', link: 'https://www.deezer.com/artist/997', picture_xl: 'https://cdn.dz.test/1000.jpg' }]
  }, 'David Bowie');
  assert.equal(deezer.media.length, 1);
  assert.equal(deezer.accounts[0], 'https://www.deezer.com/artist/997');

  const inat = parseInaturalistObservations({
    results: [{
      id: 42,
      uri: 'https://www.inaturalist.org/observations/42',
      taxon: { preferred_common_name: 'Red Fox' },
      user: { login: 'naturalist1' },
      photos: [{ url: 'https://inat.test/photos/1/square.jpg', original_dimensions: { width: 2048, height: 1365 } }]
    }]
  }, 'fox');
  assert.equal(inat.media.length, 1);
  assert.match(inat.media[0].url, /\/large\.jpg$/);

  const derp = parseDerpibooruImages({
    images: [{ id: 99, format: 'webm', width: 1280, height: 720, tags: ['landscape', 'safe'], representations: { full: 'https://derpicdn.net/99.webm', medium: 'https://derpicdn.net/99.jpg' } }]
  }, 'landscape');
  assert.equal(derp.media.length, 1);
  assert.equal(derp.media[0].type, 'video');

  const kitsu = parseKitsuResults({
    data: [{ attributes: { slug: 'naruto', canonicalTitle: 'Naruto', posterImage: { original: 'https://media.kitsu.app/orig.jpg', small: 'https://media.kitsu.app/small.jpg' }, youtubeVideoId: 'abc123' } }]
  }, 'naruto');
  assert.equal(kitsu.media.length, 2);
  assert.equal(kitsu.media[1].type, 'video');

  const ani = parseAnilistResults({
    data: { Page: { staff: [{ id: 1, name: { full: 'Hayao Miyazaki', native: '宮崎駿', alternative: [] }, image: { large: 'https://s4.anilist.co/large.png' }, siteUrl: 'https://anilist.co/staff/1' }], characters: [] } }
  }, 'Miyazaki');
  assert.equal(ani.media.length, 1);
  assert.equal(ani.aliases.length, 2);

  const gbif = parseGbifResults({
    results: [{ key: 555, species: 'Vulpes vulpes', country: 'FR', media: [{ identifier: 'https://gbif.test/fox.jpg', rightsHolder: 'Bio' }] }]
  }, 'Vulpes');
  assert.equal(gbif.media.length, 1);

  const sn = parseSpaceflightNewsResults({
    results: [{ title: 'NASA Artemis Update', url: 'https://nasa.test/artemis', image_url: 'https://nasa.test/artemis.png', news_site: 'NASA', summary: 'Launch window.' }]
  }, 'NASA');
  assert.equal(sn.media.length, 1);
});

test('dedupe perceptuelle conserve la meilleure qualite, fusionne alsoFoundOn, genere le dossier HTML et expose /api/sources/health', async () => {
  const { dedupePerceptual } = require('../src/services/perceptual.service');
  const merged = dedupePerceptual([
    { url: 'https://a.test/thumb.jpg', sourceId: 'bing', width: 320, height: 240, qualityState: 'thumbnail_only', perceptualHash: 'ffffffffffffffff' },
    { url: 'https://b.test/orig.jpg', sourceId: 'wikimedia', width: 2000, height: 1500, originalConfirmed: true, qualityState: 'original_confirmed', perceptualHash: 'fffffffffffffffe' }
  ], 6);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].sourceId, 'wikimedia');
  assert.ok(merged[0].alsoFoundOn.includes('bing') && merged[0].alsoFoundOn.includes('wikimedia'));
  assert.equal(findSimilarByHash('ffffffffffffffff', merged, 6).length, 1);

  const html = renderPersonReportHtml({
    report: {
      subject: { displayName: 'Douglas <script>Adams</script>', type: 'public_figure', aliases: [{ value: 'DNA' }], accounts: [] },
      stats: { media: { total: 2, validated: 1 }, accounts: { confirmed: 1 }, aliases: { confirmed: 1 }, searches: { runs: 1 }, sources: [] },
      proofs: []
    },
    graph: { nodes: [{ id: 'p1', type: 'person', label: 'Douglas Adams' }], edges: [] },
    timeline: []
  });
  assert.match(html, /<!doctype html>/i);
  assert.doesNotMatch(html, /<script>Adams<\/script>/);
  assert.match(html, /window\.print\(\)/);

  const healthRes = await fetch(`${baseUrl}/api/sources/health`).then(r => r.json());
  assert.equal(healthRes.ok, true);
  assert.equal(healthRes.count, 206);
});
