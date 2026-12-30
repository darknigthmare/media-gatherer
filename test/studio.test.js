const test = require('node:test');
const assert = require('node:assert/strict');
const { resumeHeaders, rangeResponse } = require('../src/services/mediaRange');
const { interpret, suggest } = require('../public/js/intent');
const { embed, cosineSim } = require('@ternlight/mini');

test('10 suggestions distinctes, contextuelles et sans historique sensible', () => {
  const history = [
    { query: 'montagne en hiver', options: { safeSearch: true } },
    { query: 'montagne privée', options: { safeSearch: false } },
    { query: 'montagne inconnue', options: {} }
  ];
  for (const term of ['montagne','Japon','Océan','été','x'.repeat(160),'東京']) {
    const labels = suggest(term, history).map(row => row.label);
    assert.equal(new Set(labels).size, 10);
    assert.ok(labels.every(label => label.length <= 160));
    assert.ok(!labels.includes('montagne privée') && !labels.includes('montagne inconnue'));
  }
  assert.equal(suggest('montagne', history)[0].reason, 'Historique');
  assert.match(suggest('Tokyo', [], 'videos')[0].label, /mouvement/);
  assert.deepEqual(suggest('  '), []);
});

test('la recherche comprend une description française et classe réellement avec le modèle embarqué', () => {
  const intent = interpret('Je cherche des photos de montagnes dans la brume');
  assert.equal(intent.web, 'mountain mist');
  const query = embed(intent.vector);
  const related = cosineSim(query, embed('Misty alpine mountains with fog'));
  const other = cosineSim(query, embed('A racing car on the highway'));
  assert.ok(related > other);
  assert.equal(interpret('Tokyo sous la pluie').web, 'tokyo under rain');
  assert.equal(interpret('Une image de la Voie lactée').web, 'milky way');
});

test('reprise HTTP limitée aux plages cohérentes et aux octets MediaGatherer', () => {
  const limit = 1024;
  const req = resumeHeaders({ range: 'bytes=40-', 'if-range': '"abc"' }, limit);
  assert.equal(req['if-range'], '"abc"');
  for (const range of ['bytes=1024-', 'bytes=-12', 'bytes=20-30,40-60','items=2-']) {
    assert.equal(resumeHeaders({range}, limit), null);
  }
  const reply = (range, headers) => rangeResponse(req, { status: 206, headers: { 'content-range': range, ...headers } },limit);
  assert.equal(reply('bytes 40-2047/2048').error, 413);
  assert.equal(reply('bytes 0-127/128').error, 502);
  assert.equal(reply('bytes 40-60/*').error, 502);
  assert.equal(reply('bytes 40-127/128', { 'content-length': '87' }).error, 502);
  assert.equal(reply('bytes 40-127/128', { 'content-encoding': 'gzip' }).error, 502);
  const result = reply('bytes 40-127/128', { etag: '"abc"', 'set-cookie': 'private' });
  assert.equal(result.maxBytes, 88);
  assert.deepEqual(result.headers, { 'content-range':'bytes 40-127/128', 'content-length':'88', etag:'"abc"' });
  assert.equal(rangeResponse(req, { status: 200, headers: {} }, limit).maxBytes, limit);
});
