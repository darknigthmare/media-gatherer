const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
const start = app.indexOf('const workflowPendingMonitors');
const workflows = app.slice(start, app.indexOf('\nfunction attachImageProxyFallback', start));
function fixture({ persistent = true, request = async () => ({}) } = {}) {
  const storage = new Map();
  const context = {
    console, Date, JSON, Set, Map, Number, String, Array, Promise, setTimeout, clearTimeout,
    API_BASE: '', localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    document: { getElementById: () => null, hidden: false }, window: {}, navigator: { onLine: true },
    lucide: { createIcons() {} }, sourceCatalogById: new Map(),
    ensureRuntimeStatus: async () => persistent, runtimePersistentStorage: persistent,
    searchHistory: [], savedMonitors: [], batchQueue: [], activeBatchJob: null, activeBatchJobId: null,
    batchPaused: false, batchCancelled: false, batchLoopActive: false,
    monitorSchedulerRunning: false, monitorSchedulerTimer: null,
    historyList: null, monitorList: null, batchList: null,
    normalizeSearchTerm: value => String(value).trim().toLowerCase(),
    fetch: async (url, options) => {
      const result = await request(url, options);
      return { ok: true, status: 200, json: async () => result };
    }
  };
  for (const name of ['btnHistoryClear', 'btnMonitorRun', 'btnMonitorClear', 'btnMonitorSave', 'btnBatchRun', 'btnBatchLoad', 'btnBatchClear', 'btnBatchPause', 'btnBatchResume', 'btnBatchCancel', 'batchInput']) context[name] = null;
  vm.createContext(context);
  vm.runInContext(workflows, context);
  return { context, storage, run: source => vm.runInContext(source, context), json: source => JSON.parse(vm.runInContext(`JSON.stringify(${source})`, context)) };
}

test('persistent history honors server deletions while retaining unsynchronized local searches', async () => {
  const f = fixture({ request: async () => ({ items: [] }) });
  f.context.searchHistory = [{ id: 'deleted-remotely', query: 'Old remote' }, { id: 'local', query: 'Not synced', localOnly: true }];
  await f.run('refreshSearchHistory()');
  assert.deepEqual(f.json('searchHistory.map(item => item.id)'), ['local']);
});

test('temporary server storage retains browser history and monitor copies without silently restarting monitors', async () => {
  const calls = [];
  const f = fixture({ persistent: false, request: async url => { calls.push(url); return { items: [] }; } });
  f.context.searchHistory = [{ id: 'lost-history', query: 'History fixture' }];
  f.context.savedMonitors = [{ id: 'lost-monitor', query: 'Monitor fixture', enabled: true }];
  await f.run('refreshSearchHistory()');
  await f.run('loadMonitors()');
  assert.equal(f.json('searchHistory[0].localOnly'), true);
  assert.equal(f.json('savedMonitors[0].localOnly'), true);
  assert.equal(await f.run("runSavedMonitor('lost-monitor')"), null);
  assert.deepEqual(calls, ['/api/history', '/api/monitors']);
});

test('restoring a local monitor retains its saved baseline and replaces its stale id', async () => {
  let body;
  const f = fixture({ persistent: false, request: async (url, options) => {
    body = JSON.parse(options.body);
    return { id: 'new-server-id', query: body.query, lastMediaKeys: ['known'], enabled: true };
  } });
  f.context.savedMonitors = [{ id: 'old-id', query: 'Fixture', enabled: true, localOnly: true, config: { checkedSources: ['sample'] }, lastMediaKeys: ['known'] }];
  await f.run("restoreSavedMonitor('old-id')");
  assert.deepEqual(body.baselineItems, [{ visualSignature: 'known' }]);
  assert.equal(f.json('savedMonitors.length'), 1);
  assert.equal(f.json('savedMonitors[0].id'), 'new-server-id');
  assert.equal(f.run('savedMonitors[0].localOnly'), undefined);
});

test('a reload restores acknowledged batch progress and waits for an explicit resume', async () => {
  const calls = [];
  const job = { id: 'job-1', queries: ['First', 'Second'], status: 'running', total: 2, completed: 1, results: [{ query: 'First', imagesCount: 1, videosCount: 0 }] };
  const f = fixture({ request: async url => { calls.push(url); return { jobs: [job] }; } });
  f.storage.set('mediagatherer_batch', JSON.stringify({ version: 1, id: job.id, job, queue: [{ query: 'First' }, { query: 'Second' }] }));
  await f.run('restoreBatchQueue()');
  assert.equal(f.json('batchPaused'), true);
  assert.equal(f.json('activeBatchJobId'), 'job-1');
  assert.equal(f.json('batchQueue[0].state'), 'done');
  assert.deepEqual(calls, ['/api/queue/jobs']);
  assert.equal(JSON.parse(f.storage.get('mediagatherer_batch')).job.completed, 1);
});

test('a lost server batch retains completed rows and rejects responses that reduce progress', async () => {
  const f = fixture({ persistent: false, request: async () => ({ jobs: [] }) });
  const job = { id: 'expired', queries: ['First', 'Second'], status: 'running', total: 2, completed: 1, results: [{ query: 'First', imagesCount: 1, videosCount: 0 }] };
  f.storage.set('mediagatherer_batch', JSON.stringify({ version: 1, id: job.id, job, queue: [{ query: 'First', state: 'done' }, { query: 'Second', state: 'pending' }] }));
  await f.run('restoreBatchQueue()');
  assert.equal(f.json('activeBatchJobId'), null);
  assert.equal(f.json('activeBatchJob.status'), 'interrupted');
  assert.equal(f.json('batchQueue[0].state'), 'done');
  f.context.activeBatchJob = job;
  await f.run("syncBatchQueueFromJob({id:'expired',queries:['First','Second'],completed:0,total:2,status:'paused',results:[]})");
  assert.equal(f.json('activeBatchJob.completed'), 1);
  assert.equal(f.json('batchQueue[0].state'), 'done');
  assert.equal(f.json('activeBatchJob.status'), 'paused');
});


test('restarting a lost batch sends only unfinished queries with its saved source settings', async () => {
  let submitted;
  const job = { id: 'replacement', queries: ['Second'], completed: 0, total: 1, status: 'pending', results: [] };
  const f = fixture({ request: async (url, options) => {
    if (url === '/api/queue/jobs') { submitted = JSON.parse(options.body); return job; }
    if (url.endsWith('/start')) return { job: { ...job, completed: 1, status: 'done', results: [{ query: 'Second', imagesCount: 1, videosCount: 0 }] } };
    return { items: [] };
  } });
  f.context.getCurrentSearchConfig = () => ({ checkedSources: ['wrong-current-source'], safeSearch: true });
  f.context.getSourceGroup = () => 'normal';
  f.context.addConsoleLog = () => {};
  f.context.activeBatchJob = { id: 'lost', queries: ['First', 'Second'], status: 'interrupted', completed: 1, total: 2, searchConfig: { checkedSources: ['saved-source'], safeSearch: true } };
  f.context.batchQueue = [{ query: 'First', state: 'done' }, { query: 'Second', state: 'pending' }];
  await f.run('runBatchQueue()');
  assert.deepEqual(submitted.queries, ['Second']);
  assert.equal(submitted.sources, 'saved-source');
  assert.deepEqual(f.json('batchQueue.map(item => item.state)'), ['done', 'done']);
});


test('history refresh keeps a search recorded after the server read began', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const f = fixture({ request: async () => pending });
  const refreshing = f.run('refreshSearchHistory()');
  f.context.searchHistory.push({ id: 'just-recorded', query: 'New search', createdAt: new Date().toISOString() });
  release({ items: [] });
  await refreshing;
  assert.equal(f.json('searchHistory[0].id'), 'just-recorded');
  assert.equal(f.run('searchHistory[0].localOnly'), undefined);
});
