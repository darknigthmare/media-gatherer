const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

test('Redis REST · deux instances, perte du disque temporaire, erreur de lecture et échec d’écriture', async t => {
  const values = new Map();
  let outage;
  const redis = http.createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer local-test') return res.writeHead(401).end();
    let data = '';
    for await (const chunk of req) data += chunk;
    const [command, key, value, ex, ttl] = JSON.parse(data);
    if (outage === command) return res.writeHead(503).end();
    if (command === 'SET') {
      if (ex !== 'EX' || !Number(ttl)) return res.writeHead(400).end();
      values.set(key, value);
    }
    res.end(JSON.stringify({ result: command === 'SET' ? 'OK' : values.get(key) || null }));
  });
  async function listen(server) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    return 'http://127.0.0.1:' + server.address().port;
  }
  process.env.VERCEL = '1';
  process.env.APP_WRITE_TOKEN = '';
  process.env.KV_REST_API_URL = await listen(redis);
  process.env.KV_REST_API_TOKEN = 'local-test';
  const createApp = async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-redis-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    process.env.MEDIAGATHERER_DATA_DIR = dir;
    delete require.cache[require.resolve('../server')];
    return listen(http.createServer(require('../server')));
  };
  const first = await createApp();
  const second = await createApp();
  const cookie = (await fetch(first + '/')).headers.get('set-cookie').split(';')[0];
  const headers = { cookie, 'content-type': 'application/json' };
  const save = (base, query) => fetch(base + '/api/history', { method:'POST', headers, body:JSON.stringify({query}) });
  const history = async base => (await (await fetch(base + '/api/history',{headers})).json()).items.map(row=>row.query);
  assert.equal((await save(first,'Alpes')).status,200);
  assert.deepEqual(await history(second),['Alpes']);
  assert.equal((await save(second,'Tokyo')).status,200);
  assert.deepEqual(await history(first),['Tokyo','Alpes']);
  outage = 'GET';
  assert.equal((await save(first,'lecture impossible')).status,503);
  assert.equal((await (await fetch(first + '/api/health',{headers})).json()).storage.persistent,false);
  outage = 'SET';
  assert.equal((await save(first,'écriture impossible')).status,503);
  outage = null;
  assert.deepEqual(await history(first),['Tokyo','Alpes']);
  assert.equal(values.size,1);
});
