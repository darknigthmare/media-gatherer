const catalogs = [require('./cultureCatalog'), require('./mediaCatalog'), require('./referenceCatalog'), require('./collectionCatalog')];
const CATALOG_APIS = new Map();
for (const catalog of catalogs) {
  for (const source of catalog.sources) {
    if (CATALOG_APIS.has(source.id)) throw new Error('Duplicate catalog source: ' + source.id);
    CATALOG_APIS.set(source.id, { channel: 'direct', provider: source.label, ...source, run: catalog.runSource });
  }
}

const EXTENDED_SOURCE_DEFINITIONS = [
  { id: 'wikidata', label: 'Wikidata identite', category: 'identity', supports: ['image', 'page'], adapter: 'wikidata-api', subtype: 'metadata', purpose: 'identity', defaultSelected: true },
  { id: 'tmdb', label: 'TMDB Person', category: 'identity', supports: ['image', 'page'], adapter: 'tmdb-api', subtype: 'metadata', purpose: 'identity', auth: 'api-key' },
  { id: 'openverse', label: 'Openverse', category: 'normal', supports: ['image'], adapter: 'openverse-api', subtype: 'image', purpose: 'media' },
  { id: 'internetarchive', label: 'Internet Archive', category: 'normal', supports: ['image', 'video', 'page'], adapter: 'archive-org-api', subtype: 'archive', purpose: 'media', defaultSelected: true },
  { id: 'arquivo', label: 'Arquivo.pt Images', category: 'normal', supports: ['image', 'page'], adapter: 'arquivo-api', subtype: 'archive', purpose: 'media' },
  { id: 'imgur', label: 'Imgur', category: 'normal', supports: ['image', 'video'], adapter: 'imgur-api', subtype: 'platform', purpose: 'media', auth: 'client-id' },
  { id: 'peertube', label: 'PeerTube', category: 'normal', supports: ['video'], adapter: 'peertube-api', subtype: 'video', purpose: 'media' },
  { id: 'commoncrawl', label: 'Common Crawl', category: 'normal', supports: ['image', 'video', 'page'], adapter: 'commoncrawl-warc', subtype: 'archive', purpose: 'media' },
  { id: 'searxng', label: 'SearXNG', category: 'normal', supports: ['image', 'video', 'page'], adapter: 'searxng-api', subtype: 'search-engine', purpose: 'media', auth: 'endpoint' },
  { id: 'odysee', label: 'Odysee / LBRY', category: 'normal', supports: ['video', 'page'], adapter: 'odysee-claims-api', subtype: 'video', purpose: 'media' },
  { id: 'gdelt', label: 'GDELT Actualites', category: 'normal', supports: ['image', 'page'], adapter: 'gdelt-doc-api', subtype: 'news', purpose: 'media' },
  { id: 'podcastindex', label: 'Podcast Index', category: 'normal', supports: ['image', 'page'], adapter: 'podcast-index-api', subtype: 'podcast', purpose: 'media', auth: 'api-key' },
  { id: 'pexels', label: 'Pexels', category: 'normal', supports: ['image', 'video'], adapter: 'pexels-api', subtype: 'stock-media', purpose: 'media', auth: 'api-key' },
  { id: 'giphy', label: 'GIPHY', category: 'normal', supports: ['image'], adapter: 'giphy-api', subtype: 'animated-image', purpose: 'media', auth: 'api-key' },
  { id: 'bluesky', label: 'Bluesky', category: 'social', supports: ['image', 'video', 'page'], adapter: 'bluesky-api', subtype: 'social', purpose: 'identity', defaultSelected: true },
  { id: 'mastodon', label: 'Mastodon', category: 'social', supports: ['image', 'video', 'page'], adapter: 'mastodon-api', subtype: 'social', purpose: 'identity' },
  { id: 'lemmy', label: 'Lemmy', category: 'social', supports: ['image', 'video', 'page'], adapter: 'lemmy-api', subtype: 'social', purpose: 'identity', auth: 'instance-optional' },
  { id: 'pixelfed', label: 'Pixelfed', category: 'social', supports: ['image', 'video', 'page'], adapter: 'pixelfed-api', subtype: 'social-image', purpose: 'identity', auth: 'instance-optional' },
  { id: 'tumblr', label: 'Tumblr', category: 'social', supports: ['image', 'video', 'page'], adapter: 'tumblr-api', subtype: 'social', purpose: 'identity', auth: 'api-key' },
  { id: 'twitch', label: 'Twitch Clips', category: 'social', supports: ['image', 'video', 'page'], adapter: 'twitch-api', subtype: 'social', purpose: 'identity', auth: 'client-credentials' },
  { id: 'github', label: 'GitHub Public', category: 'identity', supports: ['image', 'page'], adapter: 'github-users-api', subtype: 'developer-profile', purpose: 'identity', auth: 'token-optional' },
  { id: 'musicbrainz', label: 'MusicBrainz', category: 'identity', supports: ['page'], adapter: 'musicbrainz-api', subtype: 'music-metadata', purpose: 'identity' },
  { id: 'linktree', label: 'Linktree', category: 'identity', supports: ['image', 'page'], adapter: 'public-profile-crawl', subtype: 'link-hub', purpose: 'identity' },
  { id: 'beacons', label: 'Beacons', category: 'identity', supports: ['image', 'page'], adapter: 'public-profile-crawl', subtype: 'link-hub', purpose: 'identity' },
  { id: 'allmylinks', label: 'AllMyLinks', category: 'identity', supports: ['image', 'page'], adapter: 'public-profile-crawl', subtype: 'link-hub', purpose: 'identity' },
  { id: 'carrd', label: 'Carrd', category: 'identity', supports: ['image', 'page'], adapter: 'public-profile-crawl', subtype: 'link-hub', purpose: 'identity' },
  { id: 'stashdb', label: 'StashDB', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'stashdb-graphql', subtype: 'metadata', purpose: 'identity', auth: 'api-key' },
  { id: 'iafd', label: 'IAFD', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'public-metadata-crawl', subtype: 'metadata', purpose: 'identity' },
  { id: 'adultdatabase', label: 'Adult Database', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'public-metadata-crawl', subtype: 'metadata', purpose: 'identity' },
  { id: 'theporndb', label: 'ThePornDB', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'public-metadata-crawl', subtype: 'metadata', purpose: 'identity', auth: 'api-key-optional' },
  { id: 'coomer', label: 'Coomer public profiles', category: 'nsfw', nsfw: true, supports: ['page'], adapter: 'coomer-profile-api-v1', subtype: 'creator-index', purpose: 'identity' },
  { id: 'fancentro', label: 'FanCentro public', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'public-profile-crawl', subtype: 'platform', purpose: 'identity' },
  { id: 'loyalfans', label: 'LoyalFans public', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'public-profile-crawl', subtype: 'platform', purpose: 'identity' },
  { id: 'manyvids', label: 'ManyVids public', category: 'nsfw', nsfw: true, supports: ['image', 'video', 'page'], adapter: 'public-profile-crawl', subtype: 'platform', purpose: 'media' },
  { id: 'clips4sale', label: 'Clips4Sale public', category: 'nsfw', nsfw: true, supports: ['image', 'video', 'page'], adapter: 'public-profile-crawl', subtype: 'platform', purpose: 'media' },
  { id: 'lpsg', label: 'LPSG Forum', category: 'nsfw', nsfw: true, supports: ['image', 'video', 'page'], adapter: 'public-forum-crawl', subtype: 'forum', purpose: 'discovery' },
  { id: 'adultdvdtalk', label: 'Adult DVD Talk Forum', category: 'nsfw', nsfw: true, supports: ['image', 'video', 'page'], adapter: 'public-forum-crawl', subtype: 'forum', purpose: 'discovery' },
  { id: 'fanvue', label: 'Fanvue public', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'public-profile-crawl', subtype: 'creator-platform', purpose: 'identity' },
  { id: 'chaturbate', label: 'Chaturbate public', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'public-profile-crawl', subtype: 'live-creator', purpose: 'identity' },
  { id: 'stripchat', label: 'Stripchat public', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'public-profile-crawl', subtype: 'live-creator', purpose: 'identity' },
  { id: 'camsoda', label: 'CamSoda public', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'public-profile-crawl', subtype: 'live-creator', purpose: 'identity' },
  { id: 'livejasmin', label: 'LiveJasmin public', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'public-profile-crawl', subtype: 'live-creator', purpose: 'identity' },
  { id: 'indexxx', label: 'Indexxx', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'public-metadata-crawl', subtype: 'metadata', purpose: 'identity' },
  { id: 'boobpedia', label: 'Boobpedia', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'public-metadata-crawl', subtype: 'metadata', purpose: 'identity' },
  { id: 'gelbooru', label: 'Gelbooru', category: 'nsfw', nsfw: true, supports: ['image', 'video', 'page'], adapter: 'gelbooru-dapi', subtype: 'illustration', purpose: 'media', auth: 'api-key-optional' },
  { id: 'danbooru', label: 'Danbooru', category: 'nsfw', nsfw: true, supports: ['image', 'video', 'page'], adapter: 'danbooru-api', subtype: 'illustration', purpose: 'media', auth: 'api-key-optional' },
  { id: 'wikipedia', label: 'Wikipedia Public', category: 'identity', supports: ['image', 'page'], adapter: 'wikipedia-api', subtype: 'metadata', purpose: 'identity', defaultSelected: true },
  { id: 'tvmaze', label: 'TVMaze People', category: 'identity', supports: ['image', 'page'], adapter: 'tvmaze-api', subtype: 'metadata', purpose: 'identity' },
  { id: 'openlibrary', label: 'Open Library Authors', category: 'identity', supports: ['image', 'page'], adapter: 'openlibrary-api', subtype: 'metadata', purpose: 'identity' },
  { id: 'nasalibrary', label: 'NASA Media Library', category: 'normal', supports: ['image', 'video', 'page'], adapter: 'nasa-images-api', subtype: 'archive', purpose: 'media' },
  { id: 'loc', label: 'Library of Congress', category: 'normal', supports: ['image', 'page'], adapter: 'loc-api', subtype: 'archive', purpose: 'media' },
  { id: 'metmuseum', label: 'Metropolitan Museum', category: 'normal', supports: ['image', 'page'], adapter: 'metmuseum-api', subtype: 'archive', purpose: 'media' },
  { id: 'safebooru', label: 'Safebooru', category: 'normal', supports: ['image', 'page'], adapter: 'safebooru-dapi', subtype: 'illustration', purpose: 'media' },
  { id: 'yandere', label: 'Yande.re', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'yandere-api', subtype: 'illustration', purpose: 'media' },
  { id: 'konachan', label: 'Konachan', category: 'nsfw', nsfw: true, supports: ['image', 'page'], adapter: 'konachan-api', subtype: 'illustration', purpose: 'media' },
  { id: 'yandex', label: 'Yandex Images', category: 'normal', supports: ['image', 'page'], adapter: 'yandex-images', subtype: 'search-engine', purpose: 'media' },
  { id: 'bingvideos', label: 'Bing Videos', category: 'normal', supports: ['video', 'page'], adapter: 'bing-videos', subtype: 'search-engine', purpose: 'media', defaultSelected: true },
  { id: 'civitai', label: 'Civitai Community', category: 'normal', supports: ['image', 'video', 'page'], adapter: 'civitai-api', subtype: 'community', purpose: 'media' },
  { id: 'redtube', label: 'RedTube', category: 'nsfw', nsfw: true, supports: ['video'], adapter: 'redtube-api', subtype: 'platform', purpose: 'media' },
  { id: 'e621', label: 'e621 Community', category: 'nsfw', nsfw: true, supports: ['image', 'video', 'page'], adapter: 'e621-api', subtype: 'illustration', purpose: 'media' },
  { id: 'porntrex', label: 'PornTrex', category: 'nsfw', nsfw: true, supports: ['video'], adapter: 'source-crawl', subtype: 'platform', purpose: 'media' },
  { id: 'clevelandart', label: 'Cleveland Museum of Art', category: 'normal', supports: ['image', 'page'], adapter: 'clevelandart-api', subtype: 'archive', purpose: 'media' },
  { id: 'vam', label: 'Victoria & Albert Museum', category: 'normal', supports: ['image', 'page'], adapter: 'vam-api', subtype: 'archive', purpose: 'media' },
  { id: 'itunes', label: 'Apple iTunes Public', category: 'identity', supports: ['image', 'video', 'page'], adapter: 'itunes-api', subtype: 'metadata', purpose: 'identity' },
  { id: 'deezer', label: 'Deezer Public', category: 'identity', supports: ['image', 'page'], adapter: 'deezer-api', subtype: 'metadata', purpose: 'identity' },
  { id: 'inaturalist', label: 'iNaturalist Community', category: 'normal', supports: ['image', 'page'], adapter: 'inaturalist-api', subtype: 'community', purpose: 'media' },
  { id: 'derpibooru', label: 'Derpibooru Community', category: 'normal', supports: ['image', 'video', 'page'], adapter: 'derpibooru-api', subtype: 'illustration', purpose: 'media' },
  { id: 'kitsu', label: 'Kitsu Anime & Media', category: 'normal', supports: ['image', 'video', 'page'], adapter: 'kitsu-api', subtype: 'community', purpose: 'media' },
  { id: 'anilist', label: 'AniList Public', category: 'identity', supports: ['image', 'page'], adapter: 'anilist-graphql', subtype: 'metadata', purpose: 'identity' },
  { id: 'gbif', label: 'GBIF Biodiversity Media', category: 'normal', supports: ['image', 'page'], adapter: 'gbif-api', subtype: 'archive', purpose: 'media' },
  { id: 'spaceflightnews', label: 'Spaceflight News Media', category: 'normal', supports: ['image', 'page'], adapter: 'spaceflightnews-api', subtype: 'news', purpose: 'media' },
  ...Array.from(CATALOG_APIS.values(), ({ id, label, subtype, supports, channel, provider, collectionId }) => ({
    id, label, category: 'normal', supports: supports || ['image', 'page'], adapter: id + '-api', subtype, purpose: 'media',
    channel, provider, collectionId
  }))
];

const EXTENDED_SOURCE_ADAPTERS = {
  linktree: {
    domains: ['linktr.ee'],
    pagePatterns: [/^\/[a-z0-9._-]+\/?$/i],
    media: ['image', 'page'],
    crawlLimit: 3,
    publicProfileOnly: true,
    identityOnly: true,
    assetPatterns: [/^https:\/\/ugc\.production\.linktr\.ee\//i, /^https:\/\/linktr\.ee\/og\/image\//i]
  },
  beacons: { domains: ['beacons.ai'], pagePatterns: [/^\/[a-z0-9._-]+\/?$/i], media: ['image', 'page'], crawlLimit: 3, publicProfileOnly: true, identityOnly: true },
  allmylinks: { domains: ['allmylinks.com'], pagePatterns: [/^\/[a-z0-9._-]+\/?$/i], media: ['image', 'page'], crawlLimit: 3, publicProfileOnly: true, identityOnly: true },
  carrd: { domains: ['carrd.co'], pagePatterns: [/^\/[a-z0-9._-]+\/?$/i], media: ['image', 'page'], crawlLimit: 3, publicProfileOnly: true, identityOnly: true },
  iafd: { domains: ['iafd.com'], pagePatterns: [/\/person\.rme/i], assetPatterns: [/\/graphics\/headshots\//i], media: ['image', 'page'], crawlLimit: 4, publicProfileOnly: true, identityOnly: true },
  adultdatabase: { domains: ['adultdatabase.com'], pagePatterns: [/\/(?:actor|actress|star|performer|model|profile)s?\//i], media: ['image', 'page'], crawlLimit: 4, publicProfileOnly: true, identityOnly: true },
  theporndb: { domains: ['theporndb.net'], pagePatterns: [/\/(?:performers?|people|scenes?)\//i], media: ['image', 'page'], crawlLimit: 4, publicProfileOnly: true, identityOnly: true },
  coomer: {
    domains: ['site1.coomer.com.co'],
    pagePatterns: [/\/(?:onlyfans|fansly|candfans)\/user\/[^/]+\/?$/i],
    media: ['page'],
    crawlLimit: 1,
    publicProfileOnly: true,
    identityOnly: true,
    transport: 'coomer-profile-api-v1'
  },
  fancentro: { domains: ['fancentro.com'], pagePatterns: [/^\/[a-z0-9._-]+\/?$/i, /\/store\//i], media: ['image', 'page'], crawlLimit: 3, publicProfileOnly: true },
  loyalfans: { domains: ['loyalfans.com'], pagePatterns: [/\/(?:creator|model|profile)\//i, /^\/[a-z0-9._-]+\/?$/i], media: ['image', 'page'], crawlLimit: 3, publicProfileOnly: true },
  manyvids: { domains: ['manyvids.com'], pagePatterns: [/\/(?:Profile|Video|Store)\//i], media: ['image', 'video', 'page'], crawlLimit: 4, publicProfileOnly: true },
  clips4sale: { domains: ['clips4sale.com'], pagePatterns: [/\/(?:studio|studios|clip)\//i], media: ['image', 'video', 'page'], crawlLimit: 4, publicProfileOnly: true },
  lpsg: { domains: ['lpsg.com'], pagePatterns: [/\/threads\//i, /\/members\//i], media: ['image', 'video', 'page'], crawlLimit: 4, forum: true, transport: 'public-forum-get' },
  adultdvdtalk: { domains: ['adultdvdtalk.com', 'forum.adultdvdtalk.com'], pagePatterns: [/\/(?:forum|threads?|profile|pornstar)\//i, /forum\.asp/i], media: ['image', 'video', 'page'], crawlLimit: 4, forum: true, transport: 'public-forum-get' },
  fanvue: { domains: ['fanvue.com'], pagePatterns: [/^\/[a-z0-9._-]+\/?$/i, /\/(?:creator|profile|discover)\//i], media: ['image', 'page'], crawlLimit: 3, publicProfileOnly: true, identityOnly: true },
  chaturbate: { domains: ['chaturbate.com'], pagePatterns: [/^\/[a-z0-9._-]+\/?$/i], media: ['image', 'page'], crawlLimit: 3, publicProfileOnly: true, identityOnly: true },
  stripchat: { domains: ['stripchat.com'], pagePatterns: [/^\/[a-z0-9._-]+\/?$/i, /\/model\//i], media: ['image', 'page'], crawlLimit: 3, publicProfileOnly: true, identityOnly: true },
  camsoda: { domains: ['camsoda.com'], pagePatterns: [/^\/[a-z0-9._-]+\/?$/i, /\/(?:model|profile)\//i], media: ['image', 'page'], crawlLimit: 3, publicProfileOnly: true, identityOnly: true },
  livejasmin: { domains: ['livejasmin.com'], pagePatterns: [/\/(?:en\/)?chat\/[a-z0-9._-]+/i, /\/(?:model|performer)\//i], media: ['image', 'page'], crawlLimit: 3, publicProfileOnly: true, identityOnly: true },
  indexxx: { domains: ['indexxx.com'], pagePatterns: [/\/(?:m|model|performer|pornstar)\//i], media: ['image', 'page'], crawlLimit: 4, publicProfileOnly: true, identityOnly: true },
  boobpedia: { domains: ['boobpedia.com'], pagePatterns: [/\/boobs\/(?:index\.php\?title=)?[^/?#]+/i, /\/index\.php\?title=/i], media: ['image', 'page'], crawlLimit: 4, publicProfileOnly: true, identityOnly: true },
  porntrex: { domains: ['porntrex.com'], pagePatterns: [/\/video\/\d+\//i], media: ['video'], crawlLimit: 5 }
};

module.exports = {
  CATALOG_APIS,
  EXTENDED_SOURCE_DEFINITIONS,
  EXTENDED_SOURCE_ADAPTERS
};
