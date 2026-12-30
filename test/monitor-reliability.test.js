const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { AsyncLocalStorage } = require('node:async_hooks');
const { createMonitorRouter } = require('../src/routes/monitor.routes');
const { normalizeMonitor, applyMonitorResults } = require('../src/services/monitor.service');

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture(t, scrape = async () => ({ images: [], videos: [] })) {
  const scopes = new Map();
  const context = new AsyncLocalStorage();
  const scope = () => context.getStore() || 'a';
  const store = () => {
    if (!scopes.has(scope())) scopes.set(scope(), { monitors: [] });
    return scopes.get(scope());
  };
  let serial = 0;
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => context.run(req.headers['x-test-scope'] || 'a', next));
  app.use('/api/monitors', createMonitorRouter({
    readStore: () => structuredClone(store()),
    mutateStore: mutate => { const next = structuredClone(store()); mutate(next); scopes.set(scope(), next); },
    storeScope: () => ({ id: scope() }),
    makeId: () => `monitor-${++serial}`,
    sourceMeta: { sample: {}, other: {} },
    adultSearchGuard: () => ({ allowed: true, adultConfirmed: true }),
    scrape
  }));
  app.use((error, req, res, next) => res.status(error.status || 500).json({ error: error.message }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const request = async (path = '', method = 'GET', body, session = 'a') => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/monitors${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-test-scope': session },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: response.status, data: await response.json() };
  };
  const create = async () => (await request('', 'POST', {
    query: 'Local fixture', config: { checkedSources: ['sample'], safeSearch: false, adultConfirmed: true },
    enabled: true, intervalMinutes: 60, baselineItems: [{ url: 'https://example.test/known.jpg' }]
  })).data;
  return { request, create, scopes };
}

test('a monitor setting update preserves search safety flags and explicit baseline reset updates counts', () => {
  const original = normalizeMonitor({ query: 'Fixture', config: { safeSearch: false, adultConfirmed: true, checkedSources: ['sample'] }, lastMediaKeys: [], lastImages: 0 }, {}, { id: 'm', acceptBaseline: true, now: 1000 });
  const changed = normalizeMonitor({ intervalMinutes: 180 }, original, { now: 2000 });
  assert.equal(changed.config.safeSearch, false);
  assert.equal(changed.config.adultConfirmed, true);
  const reset = normalizeMonitor({ lastMediaKeys: ['new-baseline'], lastImages: 7, lastRunAt: '2026-01-01T00:00:00Z' }, { ...changed, newImages: 2, lastError: 'old error' }, { acceptBaseline: true, now: 3000 });
  assert.equal(reset.lastImages, 7);
  assert.equal(reset.newImages, 0);
  assert.equal(reset.lastError, null);
  assert.equal(reset.lastRunAt, '2026-01-01T00:00:00Z');
});

test('an empty baseline detects its first result and seen media do not become new again after an empty response', () => {
  const baseline = normalizeMonitor({ query: 'Fixture', lastMediaKeys: [] }, {}, { id: 'm', acceptBaseline: true, now: 1000 });
  const first = applyMonitorResults(baseline, [{ url: 'https://example.test/a.jpg' }, { url: 'https://example.test/a.jpg' }], [{ url: 'https://example.test/v.mp4' }], { now: 2000 });
  assert.equal(first.monitor.newImages, 1);
  assert.equal(first.monitor.newVideos, 1);
  assert.equal(first.newItems.length, 2);
  const empty = applyMonitorResults(first.monitor, [], [], { now: 3000 });
  const reappeared = applyMonitorResults(empty.monitor, [{ url: 'https://example.test/a.jpg' }], [], { now: 4000 });
  assert.equal(reappeared.monitor.newImages, 0);
  assert.equal(reappeared.monitor.lastMediaKeys.length, 2);
});

test('a run preserves pause and interval changes made while its request is pending', async t => {
  const started = deferred(), result = deferred();
  const f = await fixture(t, async () => { started.resolve(); return result.promise; });
  const monitor = await f.create();
  const run = f.request(`/${monitor.id}/run`, 'POST', {});
  await started.promise;
  assert.equal((await f.request(`/${monitor.id}/run`, 'POST', {})).status, 409);
  assert.equal((await f.request(`/${monitor.id}`, 'PATCH', { enabled: false, intervalMinutes: 180 })).status, 200);
  result.resolve({ images: [{ url: 'https://example.test/new.jpg' }], videos: [] });
  const response = await run;
  assert.equal(response.status, 200);
  assert.equal(response.data.monitor.enabled, false);
  assert.equal(response.data.monitor.intervalMinutes, 180);
  assert.equal(response.data.monitor.nextRunAt, null);
  assert.equal(response.data.monitor.config.safeSearch, false);
  assert.equal(response.data.monitor.config.adultConfirmed, true);
});

test('a changed query rejects stale results and a deleted monitor is not resurrected by a pending run', async t => {
  let started = deferred(), result = deferred();
  const f = await fixture(t, async () => { started.resolve(); return result.promise; });
  const monitor = await f.create();
  const run = f.request(`/${monitor.id}/run`, 'POST', {});
  await started.promise;
  await f.request(`/${monitor.id}`, 'PATCH', { query: 'Replacement' });
  result.resolve({ images: [{ url: 'https://example.test/stale.jpg' }], videos: [] });
  assert.equal((await run).status, 409);
  assert.equal((await f.request()).data.items[0].lastImages, 0);
  started = deferred(); result = deferred();
  const secondRun = f.request(`/${monitor.id}/run`, 'POST', {});
  await started.promise;
  await f.request(`/${monitor.id}`, 'DELETE');
  result.resolve({ images: [], videos: [] });
  assert.equal((await secondRun).status, 404);
  assert.deepEqual((await f.request()).data.items, []);
});

test('source failures report an error and retain the prior baseline', async t => {
  const f = await fixture(t, async () => ({ images: [], videos: [], status: { sample: { success: false, error: 'Offline fixture' } } }));
  const monitor = await f.create();
  const result = await f.request(`/${monitor.id}/run`, 'POST', {});
  assert.equal(result.status, 502);
  assert.deepEqual(result.data.monitor.lastMediaKeys, monitor.lastMediaKeys);
  assert.ok(result.data.monitor.lastError);
  assert.equal((await f.request(`/${monitor.id}`, 'PATCH', { query: '' })).status, 400);
  assert.equal((await f.request(`/${monitor.id}`, 'PATCH', { config: { checkedSources: 'bad' } })).status, 400);
});

test('identical monitor ids in different storage scopes do not block one another', async t => {
  const started = deferred(), bothStarted = deferred(), release = deferred();
  let calls = 0;
  const f = await fixture(t, async () => { calls += 1; started.resolve(); if (calls === 2) bothStarted.resolve(); return release.promise; });
  t.after(() => release.resolve({ images: [], videos: [] }));
  const monitor = await f.create();
  f.scopes.set('b', { monitors: [{ ...monitor }] });
  const first = f.request(`/${monitor.id}/run`, 'POST', {}, 'a');
  await started.promise;
  const second = f.request(`/${monitor.id}/run`, 'POST', {}, 'b');
  const enteredBothScopes = await Promise.race([bothStarted.promise.then(() => true), second.then(() => false)]);
  release.resolve({ images: [], videos: [] });
  assert.equal(enteredBothScopes, true, 'the second scope must enter scrape while the first is running');
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
});

test('les vérifications reprennent les filtres de la recherche enregistrée', async t => {
  let options;
  const f = await fixture(t, async (query, sources, config) => {
    options = config;
    return { images: [], videos: [] };
  });
  const { data } = await f.request('', 'POST', { query: 'Patrimoine',
    config: { checkedSources: ['sample'], sizeVal: 'Large', typeVal: 'photo', mediaKind: 'photos' } });
  assert.equal((await f.request('/' + data.id + '/run', 'POST', {})).status, 200);
  assert.equal(options.mediaKind, 'photos');
  assert.equal(options.size, 'Large');
  assert.equal(options.type, 'photo');
});
