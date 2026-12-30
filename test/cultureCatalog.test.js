const test = require('node:test');
const assert = require('node:assert/strict');
const { sources, runSource } = require('../src/sources/cultureCatalog');

function fixtures(payload) {
  return {
    fetchText: async () => payload,
    enrichMedia: (item, query, sourceId, type) => ({ ...item, sourceId, type }),
    dedupeBestMedia: items => [...new Map(items.map(item => [item.url, item])).values()]
  };
}

test('Art Institute ne conserve que les œuvres publiques pertinentes et dédoublonne avant la limite', async () => {
  const painting = {
    id: 16568, title: 'Water Lilies', artist_title: 'Claude Monet', date_display: '1906',
    image_id: '98b616fc-a523-cd12-7d11-dbbf73b66964', is_public_domain: true
  };
  const result = await runSource('artic', 'Monet water', { imageLimit: 2 }, fixtures({ data: [
    { ...painting, is_public_domain: false, id: 3, image_id: 'abcd' },
    { ...painting, artist_title: 'Another painter', id: 4, image_id: 'ef01' },
    { ...painting, image_id: null }, painting, painting, { ...painting, id: 5, image_id: 'abca' },
    { ...painting, id: 6, image_id: 'abcb' }
  ] }));
  assert.deepEqual(result.images.map(item => item.link), ['https://www.artic.edu/artworks/16568', 'https://www.artic.edu/artworks/5']);
  assert.match(result.images[0].url, /\/full\/1686,\/0\/default\.jpg$/);
  assert.equal(result.status.imagesCount, 2);
  assert.equal(result.status.pageSamples[0].title, 'Water Lilies');
});

test('Wellcome utilise le service IIIF institutionnel, sans accepter d’URL injectée', async () => {
  const row = { id: 'mct7r4b9', title: 'Étude anatomique', description: '<p>La main</p>' };
  const hosts = ['localhost', 'iiif.wellcomecollection.org.evil.test', 'user@iiif.wellcomecollection.org', 'iiif.wellcomecollection.org'];
  const results = hosts.map(host => ({
    ...row, thumbnail: { url: `https://${host}/image/V000001.jpg/full/!400,400/0/default.jpg` }
  }));
  const { images } = await runSource('wellcome', 'etude main', {}, fixtures({ results }));
  assert.equal(images.length, 1);
  assert.equal(images[0].url, 'https://iiif.wellcomecollection.org/image/V000001.jpg/full/!1600,1600/0/default.jpg');
  assert.equal(images[0].description, 'La main');
});

test('Finna rattache uniquement la couverture du bon document à sa notice', async () => {
  const row = { id: 'hkm.8219', title: 'Helsinki', year: '1921' };
  const records = ['/Cover/Show?id=hkm.8219&index=0&size=small', '/Cover/Show?id=hkm.8220', '//external.test/Cover/Show?id=hkm.8219']
    .map(image => ({ ...row, images: [image] }));
  const { images } = await runSource('finna', 'Helsinki', {}, fixtures({ records }));
  assert.equal(images.length, 1);
  assert.equal(new URL(images[0].url).searchParams.get('size'), 'large');
  assert.equal(new URL(images[0].thumbnail).searchParams.get('size'), 'small');
  assert.equal(images[0].link, 'https://www.finna.fi/Record/hkm.8219');
});

test('Museums Victoria choisit les variantes image publiées et distingue les zéros des erreurs', async () => {
  const base = 'https://collections.museumsvictoria.com.au';
  const record = {
    displayTitle: 'Melbourne tram', url: `${base}/items/5678`,
    media: [
      { type: 'video', large: { uri: `${base}/video.mp4` } },
      { type: 'image', thumbnail: { uri: `${base}/small.jpg` }, large: { uri: `${base}/large.jpg` } }
    ]
  };
  const { images } = await runSource('museumsvictoria', 'tram', {}, fixtures([record]));
  assert.equal(images[0].thumbnail, `${base}/small.jpg`);
  assert.equal(images[0].url, `${base}/large.jpg`);
  const empty = await runSource('museumsvictoria', 'unrelated', {}, fixtures([record]));
  assert.equal(empty.status.zeroReason, 'no_matching_public_media');
  await assert.rejects(runSource('museumsvictoria', 'tram', {}, fixtures('<html>Error</html>')), /inattendue/);
});

test('les requêtes restent sur chaque API et ne modifient pas les paramètres de recherche', async () => {
  const query = 'Été &pageSize=300 #summer';
  for (const source of sources) {
    const url = new URL(source.searchUrl(query));
    assert.equal(url.origin, `https://${source.domain}`);
    assert.ok([...url.searchParams.values()].includes(query));
    assert.notEqual(url.searchParams.get('pageSize'), '300');
    const forbiddenFetch = { ...fixtures(null), fetchText: () => assert.fail('requête inutile') };
    assert.deepEqual((await runSource(source.id, query, { mediaKind: 'videos' }, forbiddenFetch)).images, []);
  }
  assert.equal(await runSource('unknown', 'test'), null);
});
