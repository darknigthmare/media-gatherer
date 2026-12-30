const test = require('node:test');
const assert = require('node:assert/strict');
const { runSource, sources } = require('../src/sources/collectionCatalog');
const { SOURCE_META } = require('../src/sources/sourceRegistry');

function search(id, query, payload, options) {
  let calls = 0;
  return runSource(id, query, options, {
    fetchText: async () => {
      assert.equal(++calls, 1, 'Une seule page par collection');
      return payload;
    },
    enrichMedia: (row, _, sourceId) => ({ ...row, sourceId }),
    dedupeBestMedia: rows => [...new Map(rows.map(row => [row.url, row])).values()]
  });
}

test('les fonds passent un identifiant institutionnel distinct à leur API, même avec une requête complexe', () => {
  const identities = new Set();
  for (const source of sources) {
    const { provider, collectionId, channel } = SOURCE_META[source.id];
    assert.equal(channel, 'collection');
    assert.equal(SOURCE_META[source.id].defaultSelected, false);
    const key = provider + '/' + collectionId;
    assert.ok(!identities.has(key), key);
    identities.add(key);
    const url = new URL(source.searchUrl('Montréal " OR collection:autre &center=HQ'));
    assert.equal(url.host, source.domain);
    switch (provider) {
      case 'NASA':
        assert.deepEqual(url.searchParams.getAll('center'), [collectionId]);
        break;
      case 'Internet Archive':
        assert.ok(url.searchParams.get('q').startsWith(`collection:"${collectionId}" AND mediatype:`));
        assert.ok(!url.searchParams.get('q').includes('collection:autre'));
        break;
      case 'Library of Congress':
        assert.equal(url.pathname, '/collections/' + collectionId + '/');
        break;
      case 'MediaWiki':
        assert.equal(url.host, collectionId + '.wikipedia.org');
        assert.equal(url.searchParams.get('gsrnamespace'), '6');
        break;
      default:
        assert.fail('API de fonds non testée');
    }
  }
  assert.equal(identities.size, 72);
  assert.equal(SOURCE_META.artic.channel, 'direct');
});

test('la Library of Congress ne retient que les notices publiques et les images de ses domaines', async () => {
  const item = {
    title: 'Panorama de Montréal', url: 'https://www.loc.gov/item/001/',
    image_url: ['//cdn.loc.gov/small.jpg', 'https://tile.loc.gov/large.jpg#metadata'],
    contributor: ['Detroit Publishing Co.'], rights_advisory: 'No known restrictions on publication.'
  };
  const { images } = await search('locdetroit', 'Detroit Montreal', { results: [
    { ...item, access_restricted: true, image_url: ['https://tile.loc.gov/restricted.jpg'] },
    { ...item, image_url: ['https://tile.loc.gov.example.org/example.jpg'] },
    { ...item, title: 'Paris', image_url: ['https://tile.loc.gov/paris.jpg'] }, item
  ] });
  assert.equal(images.length, 1);
  assert.equal(images[0].url, 'https://tile.loc.gov/large.jpg');
  assert.equal(images[0].thumbnail, 'https://cdn.loc.gov/small.jpg');
  assert.equal(images[0].license, item.rights_advisory);
  assert.equal(images[0].collectionId, 'detroit-publishing-company');
});

test('Internet Archive exige le fonds demandé et ne transforme pas les couvertures en originaux', async () => {
  const item = {
    identifier: 'birds01', title: 'Birds of America', mediatype: 'texts', collection: ['smithsonian', 'americana'],
    licenseurl: 'http://creativecommons.org/publicdomain/mark/1.0/'
  };
  const { images } = await search('iasmithsonian', 'birds', { response: { docs: [
    { ...item, identifier: 'private', 'access-restricted-item': 'true' },
    { ...item, identifier: 'outside', collection: ['other'] },
    { ...item, identifier: 'unrelated', title: 'Cars' },
    { ...item, identifier: '../unsafe' }, item
  ] } });
  assert.equal(images.length, 1);
  assert.equal(images[0].url, 'https://archive.org/services/img/birds01');
  assert.equal(images[0].licenseUrl, 'https://creativecommons.org/publicdomain/mark/1.0/');
  assert.ok(!images[0].originalConfirmed && !images[0].bestDeclared);
  const films = await search('iaprelinger', 'city', { response: { docs: [
    { identifier: 'cityfilm', title: 'City lights', mediatype: 'movies', collection: 'prelinger' }
  ] } });
  assert.equal(films.videos[0].playback, 'external');
  assert.equal(films.videos[0].url, 'https://archive.org/details/cityfilm');
});

test('les médias NASA restent associés au centre demandé, au bon type et à leur notice', async () => {
  const mars = {
    data: [{ center: 'JPL', nasa_id: 'PIA2000', title: 'Mars rover', media_type: 'image' }],
    links: [{ rel: 'preview', href: 'https://images-assets.nasa.gov/image/PIA2000/PIA2000~thumb.jpg' }]
  };
  const movie = { ...mars, data: [{ ...mars.data[0], media_type: 'video', nasa_id: 'movie' }] };
  const { images, videos } = await search('nasajpl', 'Mars', { collection: { items: [
    { ...movie, data: [{ ...movie.data[0], center: 'GSFC', nasa_id: 'wrong' }] },
    { ...movie, links: [{ rel: 'preview', href: 'https://user@images-assets.nasa.gov/example.jpg' }] }, movie, mars
  ] } }, { mediaKind: 'videos' });
  assert.equal(images.length, 0);
  assert.equal(videos.length, 1);
  assert.equal(videos[0].link, 'https://images.nasa.gov/details/movie');
  assert.match(videos[0].license, /NASA/);
});

test('les fichiers MediaWiki locaux excluent Commons, les autres langues et les pages ordinaires', async () => {
  const info = {
    url: 'https://upload.wikimedia.org/wikipedia/fr/a/aa/Paris.png',
    descriptionurl: 'https://fr.wikipedia.org/wiki/Fichier:Paris.png', mime: 'image/png',
    extmetadata: { LicenseShortName: { value: 'CC BY 4.0' }, Artist: { value: '<b>Alex</b>' }, LicenseUrl: { value: 'https://invalid.example/' } }
  };
  const page = { title: 'Fichier:Paris.png', ns: 6, imagerepository: 'local', imageinfo: [info] };
  const { images } = await search('wikilocalfr', 'Paris', { query: { pages: [
    { ...page, imagerepository: 'shared', imageinfo: [{ ...info, url: info.url.replace('Paris', 'Shared') }] },
    { ...page, ns: 0, imageinfo: [{ ...info, url: info.url.replace('Paris', 'Article') }] },
    { ...page, imageinfo: [{ ...info, url: info.url.replace('/fr/', '/commons/') }] },
    { ...page, imageinfo: [{ ...info, url: info.url.replace('/fr/', '/en/') }] }, page
  ] } });
  assert.equal(images.length, 1);
  assert.equal(images[0].url, info.url);
  assert.equal(images[0].creator, 'Alex');
  assert.equal(images[0].license, 'CC BY 4.0');
  assert.equal(images[0].licenseUrl, '');
});

test('les canaux distinguent page vide, échec de transport, type incompatible et limite de pagination', async () => {
  assert.equal((await search('wikilocalja', '東京', { batchcomplete: true })).status.zeroReason, 'no_matching_public_media');
  await assert.rejects(search('wikilocalja', '東京', { error: { code: 'blocked' } }), /invalide/);
  assert.equal((await search('locjapan', 'Fuji', null, { mediaKind: 'videos' })).status.skipped, true);
  assert.equal(await runSource('unknown', 'Paris'), null);
  const docs = Array.from({ length: 60 }, (_, i) => ({
    identifier: 'doc' + i, title: 'Birds', mediatype: 'texts', collection: ['biodiversity']
  }));
  const result = await search('iabhl', 'birds', { response: { docs }, next: 'https://unrelated.invalid/' });
  assert.equal(result.images.length, 25);
  assert.equal((await search('iabhl', 'birds', { response: { docs } }, { imageLimit: 2 })).images.length, 2);
});
