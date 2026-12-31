const { test, after, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-catalog-'));
process.env.MEDIAGATHERER_DATA_DIR = directory;
process.env.NODE_ENV = 'test';
const app = require('../server');
const { CATALOG_APIS } = require('../src/sources/extendedSources');
const { SOURCE_META } = require('../src/sources/sourceRegistry');
const { sourceCanary } = require('../src/sources/sourceCanaries');
const { runSource } = require('../src/sources/referenceCatalog');

let server, base;
before(async () => {
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => {
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(directory, { recursive: true, force: true });
});

function parse(id, query, payload) {
  return runSource(id, query, {}, {
    fetchText: async () => payload,
    enrichMedia: (row, term, sourceId, type) => ({ ...row, sourceId, type }),
    dedupeBestMedia: rows => rows
  });
}

test('les nouveaux catalogues ont un contrat dédié et un canari sur leur domaine HTTPS', async () => {
  const { adapters } = await fetch(base + '/api/sources/adapters').then(r => r.json());
  assert.equal(CATALOG_APIS.size, 84);
  for (const [id, source] of CATALOG_APIS) {
    assert.equal(SOURCE_META[id].auth, 'none');
    assert.equal(SOURCE_META[id].nsfw, false);
    assert.equal(sourceCanary(id).query, source.query);
    const endpoint = new URL(source.searchUrl("O'Neil & été"));
    assert.equal(endpoint.hostname, source.domain);
    assert.equal(endpoint.protocol, 'https:');
    const adapter = adapters.find(item => item.id === id);
    assert.equal(adapter.implementation, 'dedicated-adapter');
    assert.equal(adapter.mode, id + '-api');
  }
});

test('Gallica accepte les identifiants ARK de la BnF et décode le titre de la notice', async () => {
  const result = await parse('gallica', 'paris', `<srw:searchRetrieveResponse><srw:records>
    <srw:recordData><dc:title>Paris &amp; la Seine</dc:title><dc:identifier>https://gallica.bnf.fr/ark:/12148/btv1b1234</dc:identifier></srw:recordData>
    <srw:recordData><dc:title>Paris</dc:title><dc:identifier>https://example.org/ark:/12148/other</dc:identifier></srw:recordData>
    </srw:records></srw:searchRetrieveResponse>`);
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].title, 'Paris & la Seine');
  assert.match(result.images[0].url, /iiif\/ark:\/12148\/btv1b1234\/f1/);
  await assert.rejects(parse('gallica', 'paris', '<html>Unavailable</html>'), /invalide/);
});

test('Gutendex conserve les couvertures pertinentes selon le nom d’auteur et les droits', async () => {
  const book = { id: 1342, title: 'Pride and Prejudice', copyright: false, authors: [{ name: 'Austen, Jane' }],
    formats: { 'image/jpeg': 'https://www.gutenberg.org/cache/epub/1342/pg1342.cover.medium.jpg' } };
  const result = await parse('gutendex', 'Jane Austen', { results: [book, { ...book, copyright: true }, { ...book, authors: [] }] });
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].link, 'https://www.gutenberg.org/ebooks/1342');
});

test('Open Food Facts conserve les images produit officielles et distingue erreur et liste vide', async () => {
  const product = { code: '12345678', product_name: 'Crème au chocolat', image_front_url: 'https://images.openfoodfacts.org/images/products/12345678/front_fr.1.400.jpg' };
  const response = await parse('openfoodfacts', 'creme', { products: [product, { ...product, image_front_url: 'https://example.org/image.jpg' }] });
  assert.equal(response.images.length, 1);
  assert.equal((await parse('openfoodfacts', 'café', { products: [] })).status.zeroReason, 'no_matching_public_media');
  await assert.rejects(parse('openfoodfacts', 'café', {}), /invalide/);
});

test('une panne ne vide pas la recherche suivante pendant 24 h', async t => {
  const catalog = CATALOG_APIS.get('gutendex');
  const real = catalog.run;
  let calls = 0;
  t.mock.method(catalog, 'run', async (id, query, options, deps) => {
    if (++calls === 1) throw new Error('panne temporaire');
    return real(id, query, options, { ...deps, fetchText: async () => ({ results: [
      { id: 1, title: 'Paris', copyright: false, formats: { 'image/jpeg': 'https://www.gutenberg.org/test.jpg' } }
    ] }) });
  });
  const search = () => fetch(base + '/api/search?q=Paris&sources=gutendex&record=false').then(r => r.json());
  assert.equal((await search()).status.gutendex.success, false);
  assert.equal((await search()).images.length, 1);
  assert.equal((await search()).cached, true);
  assert.equal(calls, 2);
});

test('les recherches simples et par lot refusent les sélections invalides sans changer de moteur', async () => {
  const batch = data => fetch(base + '/api/search/batch', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dryRun: true, ...data })
  });
  for (const sources of ['', 'inconnue', 'constructor', '__proto__']) {
    assert.equal((await fetch(base + '/api/search?q=Paris&sources=' + sources)).status, 400);
    assert.equal((await batch({ queries: ['Paris'], sources })).status, 400);
  }
  assert.equal((await batch({ queries: 'Paris' })).status, 400);
  assert.equal((await batch({ queries: Array.from({ length: 21 }, (_, i) => String(i)) })).status, 400);
  const valid = await batch({ queries: [' Paris ', 'Paris', 'Lille'], sources: ['gallica'] });
  assert.deepEqual(await valid.json(), { dryRun: true, queries: ['Paris', 'Lille'] });
});

test('un seul traitement par lot, avec pause, reprise et relance des échecs', async t => {
  const queue = base + '/api/queue/jobs';
  const post = (url, data = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  for (const queries of ['Paris', ['X'.repeat(161)], Array.from({ length: 21 }, (_, i) => String(i))]) {
    assert.equal((await post(queue, { queries })).status, 400);
  }
  const created = await post(queue, { queries: ['Paris', 'Lille'], sources: 'gallica', size: 'Large' }).then(r => r.json());
  const action = name => post(queue + '/' + created.id + '/' + name, { maxItems: 2 });
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const calls = [];
  t.mock.method(CATALOG_APIS.get('gallica'), 'run', async (id, query, options) => {
    calls.push([query, options.size]);
    started.resolve();
    await pending.promise;
    if (calls.length === 2) throw new Error('panne');
    return { images: [], videos: [], status: { success: true } };
  });
  const running = action('start');
  try {
    await started.promise;
    assert.equal((await action('resume')).status, 409);
    assert.equal((await action('pause')).status, 200);
  } finally { pending.resolve(); }
  const paused = (await (await running).json()).job;
  assert.equal(paused.completed, 1);
  assert.equal(paused.status, 'paused');
  const finished = (await (await action('resume')).json()).job;
  assert.equal(finished.status, 'done');
  assert.equal(finished.errors.length, 1);
  const retry = (await (await action('retry-errors')).json()).job;
  assert.equal(retry.results.length, 2);
  assert.equal(retry.errors.length, 0);
  assert.deepEqual(calls, [['Paris','Large'], ['Lille','Large'], ['Lille','Large']]);
});

test('fiabilité cumulée par source et distinction entre panne, résultat vide et média', async t => {
  let index = 0;
  t.mock.method(CATALOG_APIS.get('finna'), 'run', async () => {
    if (index++ === 0) throw new Error('test panne');
    const images = index === 2 ? [] : [{ confidenceScore: 90, title: 'Helsinki', url: 'https://www.finna.fi/1.jpg' }];
    return { images, videos: [], status: { success: true, imagesCount: images.length, videosCount: 0 } };
  });
  const test = () => fetch(base + '/api/sources/finna/test');
  assert.equal((await test()).status, 502);
  assert.equal((await (await test()).json()).runtime.hitRate, 0);
  assert.equal((await (await test()).json()).runtime.hitRate, 33);
  const info = (await (await fetch(base + '/api/sources/health')).json()).health.finna;
  assert.equal(info.successRate, 67);
  assert.equal(info.calls, 3);
  assert.equal(info.hits, 1);
});
