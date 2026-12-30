// Real Chromium raster transforms. Uses only repository images and loopback HTTP.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../public');
const assets = ['dolomites', ...Array.from({ length: 6 }, (_, i) => `one-${i}`), ...Array.from({ length: 6 }, (_, i) => `two-${i}`)];
const chrome = [process.env.CHROME_BIN, process.env.BROWSER_BIN, '/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'].filter(Boolean).find(file => fs.existsSync(file));
if (!chrome) throw new Error('Chromium requis : définissez CHROME_BIN pour exécuter ce test.');

class Client {
  constructor(url) { this.ws = new WebSocket(url); this.serial = 0; this.pending = new Map(); }
  async connect() {
    await new Promise((resolve, reject) => { this.ws.addEventListener('open', resolve, { once: true }); this.ws.addEventListener('error', reject, { once: true }); });
    this.ws.addEventListener('message', event => { const data = JSON.parse(String(event.data)); const task = this.pending.get(data.id); if (!task) return; this.pending.delete(data.id); data.error ? task.reject(new Error(data.error.message)) : task.resolve(data.result); });
  }
  send(method, params = {}) { return new Promise((resolve, reject) => { const id = ++this.serial; this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async evaluate(expression) { const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result?.value; }
  close() { this.ws.close(); }
}
async function waitFor(probe, message) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) { try { const result = await probe(); if (result) return result; } catch {} await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error(message);
}
async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-duplicates-'));
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/') {
      res.setHeader('content-type', 'text/html');
      res.end('<!doctype html><meta charset="utf-8"><style>body{font-family:Arial}.media-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.media-card{border:1px solid #ddd;padding:8px}.media-card img{width:100%}</style><link rel="stylesheet" href="/css/duplicates.css"><section class="images-zone"><div class="zone-content-scroll"><div class="media-grid" id="images-grid"></div></div></section><script src="/js/duplicates.js"></script>');
      return;
    }
    const allowed = ['/js/duplicates.js', '/css/duplicates.css', ...assets.map(name => `/gallery/${name}.webp`)];
    if (!allowed.includes(pathname)) { res.statusCode = 404; res.end(); return; }
    res.setHeader('content-type', pathname.endsWith('.js') ? 'text/javascript' : pathname.endsWith('.css') ? 'text/css' : 'image/webp');
    res.end(fs.readFileSync(path.join(root, pathname)));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const chromeProcess = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let cdp;
  try {
    const port = await waitFor(() => fs.existsSync(path.join(profile, 'DevToolsActivePort')) && Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]), 'Chrome ne démarre pas');
    const targets = await waitFor(async () => { const response = await fetch(`http://127.0.0.1:${port}/json/list`); const rows = await response.json(); return rows.find(row => row.type === 'page'); }, 'Onglet Chrome introuvable');
    cdp = new Client(targets.webSocketDebuggerUrl); await cdp.connect(); await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
    await waitFor(() => cdp.evaluate('Boolean(window.MediaDuplicates)'), 'Module de déduplication non chargé');
    const result = await cdp.evaluate(`(async () => {
      const engine = MediaDuplicates.engine, failures = [], originals = [], entries = [];
      let positive = 0, negative = 0;
      const load = async name => createImageBitmap(await (await fetch('/gallery/' + name + '.webp')).blob());
      function canvas(bitmap, crop = [0,0,1,1], size = 320) {
        const sw = bitmap.width * crop[2], sh = bitmap.height * crop[3], output = document.createElement('canvas');
        output.width = Math.round(size * Math.min(1, sw / sh)); output.height = Math.round(size * Math.min(1, sh / sw));
        output.getContext('2d').drawImage(bitmap, bitmap.width * crop[0], bitmap.height * crop[1], sw, sh, 0, 0, output.width, output.height); return output;
      }
      async function encode(output, quality) {
        const blob = await new Promise(resolve => output.toBlob(resolve, 'image/jpeg', quality));
        const decoded = await createImageBitmap(blob), copy = document.createElement('canvas'); copy.width = decoded.width; copy.height = decoded.height; copy.getContext('2d').drawImage(decoded, 0, 0); decoded.close();
        return { descriptor: engine.describe(copy.getContext('2d').getImageData(0, 0, copy.width, copy.height)), blob };
      }
      const started = performance.now();
      for (const name of ${JSON.stringify(assets)}) {
        const bitmap = await load(name), original = await encode(canvas(bitmap), .96);
        originals.push({ name, descriptor: original.descriptor }); entries.push({ id: name + ':original', descriptor: original.descriptor });
        for (const [label, crop, quality, size] of [['jpeg',[0,0,1,1],.2,320], ['resize',[0,0,1,1],.55,192], ['center',[.15,.15,.7,.7],.65,320], ['offset',[.1,.05,.6,.75],.5,320], ['half',[.25,.25,.5,.5],.55,320]]) {
          const changed = await encode(canvas(bitmap, crop, size), quality);
          for (const [a,b] of [[original.descriptor,changed.descriptor],[changed.descriptor,original.descriptor]]) { const match=engine.compare(a,b); positive++; if(!match.matched)failures.push({name,label,...match}); }
          if (label === 'jpeg' || label === 'offset') entries.push({id:name+':'+label,descriptor:changed.descriptor});
        }
        bitmap.close();
      }
      for(let i=0;i<originals.length;i++)for(let j=0;j<i;j++){negative++;const match=engine.compare(originals[i].descriptor,originals[j].descriptor);if(match.matched)failures.push({unrelated:[originals[i].name,originals[j].name],...match});}
      // A shared corner logo must not turn unrelated scenes into duplicates.
      const stamped=[];
      for(const name of ['one-0','two-4']){const bitmap=await load(name), output=canvas(bitmap), ctx=output.getContext('2d');ctx.fillStyle='#ff5a20';ctx.fillRect(6,6,95,58);ctx.fillStyle='#fff';ctx.font='bold 17px sans-serif';ctx.fillText('SAME LOGO',8,40);stamped.push((await encode(output,.8)).descriptor);bitmap.close();}
      negative++;if(engine.compare(stamped[0],stamped[1]).matched)failures.push({sharedLogo:true});
      const groupingStarted=performance.now(), grouped=engine.group(entries), groupingMs=performance.now()-groupingStarted;
      if(grouped.groups.length!==originals.length || grouped.groups.some(group=>group.length!==3||new Set(group.map(id=>id.split(':')[0])).size!==1))failures.push({grouping:grouped.groups});
      // Retain distinct originals in data, hide only the extra cards, allow choosing and restoring.
      const bitmap=await load('one-2'), original=await encode(canvas(bitmap),.96), jpeg=await encode(canvas(bitmap),.25), cropped=await encode(canvas(bitmap,[.15,.15,.7,.7]),.6);
      window.filteredImages=[original,jpeg,cropped].map((row,i)=>({url:URL.createObjectURL(row.blob),title:'Fixture '+i,source:'Locale',width:320-i*20,height:320-i*20}));
      const dataBefore=JSON.stringify(filteredImages);
      document.getElementById('images-grid').innerHTML=filteredImages.map(item=>'<article class="media-card"><img src="'+item.url+'"><div class="media-card-details">'+item.title+'</div></article>').join('');
      MediaDuplicates.refresh();
      const deadline=performance.now()+15000;while((MediaDuplicates.getStatus().busy||!MediaDuplicates.getStatus().groups.length)&&performance.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
      if(MediaDuplicates.getStatus().groups.length!==1||document.querySelectorAll('[data-duplicate-hidden]').length!==2)failures.push({uiGrouping:MediaDuplicates.getStatus()});
      document.querySelector('.duplicates-variants')?.click();
      if(!document.querySelector('.duplicates-dialog[open]')||document.querySelectorAll('.duplicates-variant').length!==3)failures.push({variantsDialog:true});
      document.querySelector('[data-choose="1"]')?.click();
      if(!document.querySelector('.duplicates-variant:nth-child(2).selected'))failures.push({chooseVariant:true});
      document.querySelector('[data-close]')?.click();
      MediaDuplicates.restoreOriginals();
      if(document.querySelectorAll('[data-duplicate-hidden]').length||JSON.stringify(filteredImages)!==dataBefore)failures.push({nonDestructiveRestore:true});
      document.getElementById('duplicates-toggle').checked=true;document.getElementById('duplicates-toggle').dispatchEvent(new Event('change'));
      document.querySelector('.duplicates-variants')?.click();document.querySelector('[data-ungroup]')?.click();
      if(document.querySelectorAll('[data-duplicate-hidden]').length)failures.push({ungroup:true});
      bitmap.close();
      return {positive,negative,groups:grouped.groups.length,comparisons:grouped.comparisons,groupingMs:Math.round(groupingMs),totalMs:Math.round(performance.now()-started),failures};
    })()`);
    assert.deepEqual(result.failures, [], JSON.stringify(result.failures, null, 2));
    assert.ok(result.comparisons < 39 * 38 / 2, 'The indexed path should avoid an exhaustive pair scan');
    console.log(`PASS | ${result.positive} crop/recompression/resize checks; ${result.negative} unrelated/logo checks; ${result.groups} correct groups (${result.comparisons} candidate pairs, ${result.groupingMs} ms); variants, selection and non-destructive restore (${result.totalMs} ms total).`);
  } finally {
    cdp?.close();
    if (chromeProcess.exitCode === null && chromeProcess.signalCode === null) {
      const stopped = new Promise(resolve => chromeProcess.once('exit', resolve));
      chromeProcess.kill('SIGKILL');
      await stopped;
    }
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
