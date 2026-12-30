const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

function findBrowserBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    process.env.BROWSER_BIN,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  return candidates.find(bin => fs.existsSync(bin)) || '';
}

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`Timeout waiting for ${url}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 0;
    this.pending = new Map();
    this.exceptions = [];
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', event => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const desc = msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'Uncaught exception';
        this.exceptions.push(desc);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval failed');
    }
    return res?.result?.value;
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

async function main() {
  const browserBin = findBrowserBinary();
  if (!browserBin) {
    console.log('SKIP: No Chrome/Chromium/Edge binary found for browser E2E.');
    process.exit(0);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-browser-e2e-'));
  const chromeProfile = path.join(tmpDir, 'chrome-profile');
  fs.mkdirSync(chromeProfile, { recursive: true });
  const appPort = 3240 + Math.floor(Math.random() * 200);
  const cdpPort = 9340 + Math.floor(Math.random() * 200);

  const serverProc = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT: String(appPort), MEDIAGATHERER_DATA_DIR: path.join(tmpDir, 'data') },
    stdio: ['ignore','ignore','inherit']
  });
  let chromeProc = null;
  let cdp = null;

  try {
    await waitForHttp(`http://127.0.0.1:${appPort}/api/health`);

    chromeProc = spawn(browserBin, [
      '--headless=new', '--disable-background-networking', '--no-first-run', '--disable-extensions', '--no-default-browser-check',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${chromeProfile}`,
      '--window-size=1440,960',
      'about:blank'
    ], { stdio: 'ignore' });

    const targetsRes = await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`, 15000);
    const targets = await targetsRes.json();
    const pageTarget = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
    assert.ok(pageTarget, 'No debuggable Chrome page target found');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${appPort}/` });

    // Poll from Node so a navigation that destroys the initial about:blank
    // context cannot strand a promise or report a stale DOM.
    const expected = require('../src/sources/sourceRegistry').SOURCE_IDS.length;
    const deadline = Date.now() + 20000;
    let loadedSources = 0;
    while (Date.now() < deadline) {
      loadedSources = await cdp.eval("document.querySelectorAll('.sources-list .source-chip input[type=checkbox]').length").catch(() => 0);
      if (loadedSources === expected) break;
      await new Promise(resolve => setTimeout(resolve, 125));
    }
    assert.equal(loadedSources, expected, 'Catalogue incomplet. ' + cdp.exceptions.join(' · '));
    console.log(`PASS | Boot & dynamic catalog loaded (${loadedSources} sources in DOM)`);

    // 1. Test source catalog quick search
    const filteredChipCount = await cdp.eval(`(() => {
      const input = document.getElementById('source-catalog-search');
      input.value = 'wayback';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const visible = [...document.querySelectorAll('.sources-list .source-chip:not(.hidden)')].map(el => el.querySelector('input')?.value);
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return visible;
    })()`);
    assert.ok(filteredChipCount.includes('wayback') && filteredChipCount.length <= 3, `Unexpected quick-filter result: ${JSON.stringify(filteredChipCount)}`);
    console.log(`PASS | Source catalog quick-search works (${filteredChipCount.join(', ')})`);

    // 2. Test all 4 exclusive tabs
    const tabChecks = await cdp.eval(`(() => {
      const tabs = ['persons', 'connections', 'reverse', 'search'];
      const results = {};
      for (const t of tabs) {
        document.querySelector(\`[data-tab="\${t}"]\`).click();
        const visibleViews = [...document.querySelectorAll('.app-view:not(.hidden)')].map(el => el.dataset.appView);
        results[t] = visibleViews;
      }
      return {
        results,
        searchFormVisible: !document.getElementById('search-form').closest('.hidden'),
        hasReverseDrop: Boolean(document.getElementById('reverse-drop-zone')),
        hasHtmlReportBtn: Boolean(document.getElementById('btn-person-report-html'))
      };
    })()`);
    assert.deepEqual(tabChecks.results.persons, ['persons']);
    assert.deepEqual(tabChecks.results.connections, ['connections']);
    assert.deepEqual(tabChecks.results.reverse, ['reverse']);
    assert.deepEqual(tabChecks.results.search, []);
    assert.equal(tabChecks.searchFormVisible, true);
    assert.equal(tabChecks.hasReverseDrop, true);
    assert.equal(tabChecks.hasHtmlReportBtn, true);
    console.log('PASS | All 4 exclusive tabs + Reverse dropzone + Person HTML report button verified');

    // Exercise the local gallery and persist a favorite in the isolated test collection.
    const discovery = await cdp.eval(`(async () => {
      const byId = id => document.getElementById(id);
      const topics = [...document.querySelectorAll('.topics button')];
      const count = () => document.querySelectorAll('#discover-grid .photo').length;
      const total = count();
      topics.find(button => button.textContent === 'Nature').click();
      const filtered = count();
      document.querySelector('#discover-grid .view-photo').click();
      const title = byId('lightbox-title').textContent;
      window.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight'}));
      const next = byId('lightbox-title').textContent;
      byId('lightbox-favorite').click();
      for (let i = 0; i < 50 && byId('favorite-count').textContent !== '1'; i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      byId('lightbox-close').click();
      byId('tab-favorites').click();
      const favorite = document.querySelector('#images-grid .media-card');
      const saved = Boolean(favorite?.getClientRects().length && favorite.textContent.includes(next));
      const views = ['batch', 'history', 'monitors'].map(tab => {
        byId('tab-' + tab).click();
        return [...document.querySelectorAll('.workflow-drawer')]
          .filter(drawer => drawer.open && drawer.getClientRects().length).map(drawer => drawer.id);
      });
      byId('tab-search').click();
      topics.find(button => button.textContent === 'Tout').click();
      return {total, filtered, title, next, saved, views, restored: count()};
    })()`);
    assert.ok(discovery.filtered > 1 && discovery.filtered < discovery.total);
    assert.equal(discovery.restored, discovery.total);
    assert.notEqual(discovery.title, discovery.next);
    assert.ok(discovery.saved, 'Favorite did not appear in the collection');
    assert.deepEqual(discovery.views, [['batch-view'], ['history-view'], ['monitors-view']]);
    console.log('PASS | Discovery filters, keyboard viewer, favorites and workflow navigation');

    // Stop while both the archive lookup and the first server request are pending.
    const cancelled = await cdp.eval(`(async () => {
      const originalFetch = window.fetch;
      let started = 0;
      window.fetch = (url, options) => {
        if (!String(url).includes('/api/search?') && !String(url).includes('web.archive.org/')) {
          return originalFetch(url, options);
        }
        started++;
        return new Promise((resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(options.signal.reason), {once: true});
        });
      };
      try {
        document.querySelectorAll('.sources-list input').forEach(input => {
          input.checked = ['wikimedia', 'wayback'].includes(input.value);
        });
        document.getElementById('search-input').value = 'Test annulation';
        document.getElementById('search-form').requestSubmit();
        for (let i = 0; i < 50 && started < 2; i++) await new Promise(resolve => setTimeout(resolve, 50));
        document.getElementById('btn-cancel-search').click();
        await new Promise(resolve => setTimeout(resolve, 50));
        return {started, summary: document.getElementById('results-summary').textContent};
      } finally {
        window.fetch = originalFetch;
        document.getElementById('back-discover').click();
        document.querySelector('[data-preset="default"]').click();
      }
    })()`);
    assert.equal(cancelled.started, 2);
    assert.match(cancelled.summary, /Recherche annulée/);
    console.log('PASS | Cancelling concurrent search and archive requests');

    // Real UI, deterministic provider responses and isolated session data.
    const sources = await cdp.eval(`(async () => {
      const byId = id => document.getElementById(id);
      const change = (id, value) => {
        byId(id).value = value;
        byId(id).dispatchEvent(new Event('change', { bubbles: true }));
      };
      const waitFor = async condition => {
        for (let i = 0; i < 100; i++) {
          if (condition()) return;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw new Error('Source controls did not settle');
      };
      const realFetch = window.fetch;
      const calls = [];
      window.fetch = async (input, options) => {
        const url = new URL(input, location.href);
        if (url.pathname === '/api/sources/gallica/test') {
          return Response.json({query: 'Paris', status: {success: true, imagesCount: 2, videosCount: 0}});
        }
        if (url.pathname !== '/api/search') return realFetch(input, options);
        const id = url.searchParams.get('sources');
        calls.push(id);
        const success = id === 'gallica' || url.searchParams.get('fresh') === 'true';
        const image = {sourceId: id, title: 'Test ' + id, url: location.origin + '/gallery/' + (id === 'gallica' ? 'one-0' : 'two-0') + '.webp'};
        return Response.json({images: success ? [image] : [], videos: [], status: {
          [id]: {success, imagesCount: success ? 1 : 0, videosCount: 0}
        }});
      };
      try {
        document.querySelector('.hero-options [data-panel=sources]').click();
        change('source-scope', 'new');
        const newCount = document.querySelectorAll('.sources-list .source-chip:not(.hidden)').length;
        change('source-pack', 'culture');
        const selection = getCurrentSearchConfig().checkedSources;
        byId('catalog-test').open = true;
        await waitFor(() => byId('test-source-id').options.length === selection.length);
        change('test-source-id', 'gallica');
        byId('run-source-test').click();
        await waitFor(() => byId('test-source-result').textContent.includes('2 médias'));
        document.querySelectorAll('.sources-list input').forEach(input => {
          input.checked = ['artic', 'gallica'].includes(input.value);
        });
        byId('remember-sources').checked = true;
        byId('sources-panel').close();
        await waitFor(() => !byId('catalog-test').open);
        document.querySelector('[data-preset="clear"]').click();
        restoreRememberedSources();
        const restored = getCurrentSearchConfig().checkedSources;
        byId('search-input').value = 'Test sources';
        byId('search-form').requestSubmit();
        await waitFor(() => !byId('retry-failed').hidden);
        const firstCount = document.querySelectorAll('#images-grid .media-card').length;
        byId('retry-failed').click();
        await waitFor(() => byId('search-form').getAttribute('aria-busy') === 'false');
        const secondCount = document.querySelectorAll('#images-grid .media-card').length;
        return {newCount, selection, restored, firstCount, secondCount, calls, done: byId('retry-failed').hidden};
      } finally {
        window.fetch = realFetch;
        byId('back-discover').click();
        document.querySelector('[data-preset="default"]').click();
      }
    })()`);
    assert.equal(sources.newCount, require('../src/sources/extendedSources').CATALOG_APIS.size);
    assert.ok(sources.selection.includes('artic') && sources.selection.includes('gallica'));
    assert.deepEqual(sources.restored, ['artic', 'gallica']);
    assert.equal(sources.firstCount, 1);
    assert.equal(sources.secondCount, 2);
    assert.deepEqual(sources.calls, ['artic', 'gallica', 'artic']);
    assert.equal(sources.done, true);
    console.log('PASS | New sources, thematic presets, saved selection, individual check and selective retry');


    // 3. Test Breakdown panel: pink NSFW frame, greyed-out unselected panels, real counts preserved, Ctrl+Click multi-select, NSFW drawer stays open, Wayback explorer
    const breakdownChecks = await cdp.eval(`(() => {
      allImages = [
        { title: 'NASA Apollo', url: 'https://example.com/a.jpg', thumbnail: 'https://example.com/a.jpg', source: 'Wikimedia', sourceId: 'wikimedia', width: 1200, height: 800, qualityState: 'original_confirmed', alsoFoundOn: ['wikimedia', 'bing'] },
        { title: 'NASA Shuttle', url: 'https://example.com/b.jpg', thumbnail: 'https://example.com/b.jpg', source: 'Bing', sourceId: 'bing', width: 800, height: 600, qualityState: 'best_declared' },
        { title: 'Archive 2024', url: 'https://web.archive.org/web/20240501if_/https://sxysindy.com/1.jpg', thumbnail: 'https://web.archive.org/web/20240501if_/https://sxysindy.com/1.jpg', source: 'Wayback', sourceId: 'wayback', archivedDomain: 'sxysindy.com' },
        { title: 'Archive 2018', url: 'https://web.archive.org/web/20180301if_/https://sxysindy.com/2.jpg', thumbnail: 'https://web.archive.org/web/20180301if_/https://sxysindy.com/2.jpg', source: 'Wayback', sourceId: 'wayback', archivedDomain: 'sxysindy.com' },
        { title: 'Adult sample', url: 'https://example.com/nsfw.jpg', thumbnail: 'https://example.com/nsfw.jpg', source: 'Eporner', sourceId: 'eporner' }
      ];
      allVideos = [];
      discoveredWaybackDomains = ['sxysindy.com'];
      applyFilters();

      const nsfwBar = document.querySelector('.stat-bar-container[data-source-id="eporner"]');
      const nsfwStyle = getComputedStyle(nsfwBar);
      const nsfwBorderBefore = nsfwStyle.borderColor;
      const crossBadge = Boolean(document.querySelector('.cross-source-badge'));

      // Single click on eporner (NSFW)
      nsfwBar.click();
      const afterNsfwClick = {
        filteredImagesCount: filteredImages.length,
        hasActiveClass: document.getElementById('stats-breakdown-bars').classList.contains('has-active-filter'),
        nsfwDrawerOpen: document.querySelector('.stats-drawer-nsfw')?.open === true,
        resetBtnVisible: !document.getElementById('btn-reset-source-filter').classList.contains('hidden'),
        wikimediaStillHasCount1: document.querySelector('.stat-bar-container[data-source-id="wikimedia"] .source-percent')?.textContent.includes('1 médias'),
        wikimediaFilterCss: getComputedStyle(document.querySelector('.stat-bar-container[data-source-id="wikimedia"]')).filter,
        wikimediaOpacity: Number(getComputedStyle(document.querySelector('.stat-bar-container[data-source-id="wikimedia"]')).opacity)
      };

      // Ctrl+Click on wikimedia (multi-select: eporner + wikimedia = 2 images)
      document.querySelector('.stat-bar-container[data-source-id="wikimedia"]').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      const afterMultiClick = {
        filteredImagesCount: filteredImages.length,
        activeCount: document.querySelectorAll('.stat-bar-container.active').length
      };

      // Reset filter button
      document.getElementById('btn-reset-source-filter').click();
      const afterReset = {
        filteredImagesCount: filteredImages.length,
        hasActiveClass: document.getElementById('stats-breakdown-bars').classList.contains('has-active-filter')
      };

      // Wayback explorer year filter
      const wbVisible = !document.getElementById('wayback-explorer').classList.contains('hidden');
      const year2024Btn = [...document.querySelectorAll('#wayback-year-pills .wayback-pill')].find(b => b.textContent.includes('2024'));
      year2024Btn?.click();
      const afterYear2024 = filteredImages.length;

      return { nsfwBorderBefore, crossBadge, afterNsfwClick, afterMultiClick, afterReset, wbVisible, afterYear2024 };
    })()`);

    assert.match(breakdownChecks.nsfwBorderBefore, /244,\s*63,\s*94/, `Expected pink NSFW border, got ${breakdownChecks.nsfwBorderBefore}`);
    assert.equal(breakdownChecks.crossBadge, true, 'Missing cross-source duplicate badge');
    assert.equal(breakdownChecks.afterNsfwClick.filteredImagesCount, 1);
    assert.equal(breakdownChecks.afterNsfwClick.hasActiveClass, true);
    assert.equal(breakdownChecks.afterNsfwClick.nsfwDrawerOpen, true, 'NSFW drawer collapsed on click!');
    assert.equal(breakdownChecks.afterNsfwClick.resetBtnVisible, true);
    assert.equal(breakdownChecks.afterNsfwClick.wikimediaStillHasCount1, true, 'Unselected source count dropped to 0!');
    assert.match(breakdownChecks.afterNsfwClick.wikimediaFilterCss, /grayscale/i);
    assert.ok(breakdownChecks.afterNsfwClick.wikimediaOpacity < 0.5);
    assert.equal(breakdownChecks.afterMultiClick.filteredImagesCount, 2, 'Ctrl+Click multi-select failed');
    assert.equal(breakdownChecks.afterMultiClick.activeCount, 2);
    assert.equal(breakdownChecks.afterReset.filteredImagesCount, 5);
    assert.equal(breakdownChecks.afterReset.hasActiveClass, false);
    assert.equal(breakdownChecks.wbVisible, true, 'Wayback explorer stayed hidden');
    assert.equal(breakdownChecks.afterYear2024, 1, 'Wayback year 2024 filter failed');
    assert.equal(cdp.exceptions.length, 0, `Uncaught page exceptions: ${cdp.exceptions.join('; ')}`);

    console.log('PASS | Breakdown UI (pink NSFW, greyed-out unselected, preserved counts, Ctrl+Click multi-select, reset, Wayback year filter) verified in real Chrome!');
    await require('./library-e2e')(cdp);
    const studio = await cdp.eval(`(async () => {
      byId('tab-search').click();
      byId('back-discover').click();
      byId('search-input').value = 'montagne';
      byId('search-input').dispatchEvent(new Event('input'));
      const count = byId('query-suggestions').children.length;
      byId('search-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
      const selected = byId('search-input').getAttribute('aria-activedescendant');
      byId('search-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      const hidden = byId('query-suggestions').hidden;
      document.querySelector('[name=theme][value=dark]').click();
      document.querySelector('[name=accent][value=indigo]').click();
      const colors = [document.documentElement.dataset.theme, document.documentElement.dataset.accent];
      const manifest = await (await fetch('/manifest.webmanifest')).json();
      const scores = await new Promise((resolve, reject) => {
        const worker = new Worker('/js/semantic-worker.js');
        const timer = setTimeout(() => reject(new Error('Model timed out')), 15000);
        worker.onmessage = ({ data }) => { clearTimeout(timer); worker.terminate(); resolve(data.scores); };
        worker.onerror = event => reject(new Error(event.message));
        worker.postMessage({id: 1, query: MediaIntent.interpret('Des montagnes dans la brume').vector,
          rows: ['Misty mountains in the Alps', 'A racing car on a highway']});
      });
      return { scores, count, selected, hidden, colors, display: manifest.display };
    })()`);
    assert.equal(studio.count,10);
    assert.equal(studio.selected,'suggest-0');
    assert.equal(studio.hidden,true);
    assert.deepEqual(studio.colors,['dark','indigo']);
    assert.equal(studio.display,'standalone');
    assert.ok(studio.scores[0] > studio.scores[1]);
    assert.deepEqual(cdp.exceptions, []);
    console.log('PASS | 10 suggestions, clavier, modèle IA réel, thème et manifeste installable');
  } finally {
    if (cdp) cdp.close();
    try { chromeProc?.kill('SIGKILL'); } catch {}
    try { serverProc?.kill('SIGKILL'); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
  }
}

main().catch(err => {
  console.error('FAIL | Browser E2E:', err);
  process.exit(1);
});
