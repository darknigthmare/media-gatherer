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
    stdio: 'ignore'
  });
  let chromeProc = null;
  let cdp = null;

  try {
    await waitForHttp(`http://127.0.0.1:${appPort}/api/health`);

    chromeProc = spawn(browserBin, [
      '--headless=new',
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

    // Wait for sources to load from /api/sources
    const loadedSources = await cdp.eval(`(async () => {
      for (let i = 0; i < 60; i++) {
        const count = document.querySelectorAll('.sources-list .source-chip input[type="checkbox"]').length;
        if (count >= 120) return count;
        await new Promise(r => setTimeout(r, 100));
      }
      return document.querySelectorAll('.sources-list .source-chip input[type="checkbox"]').length;
    })()`);
    assert.ok(loadedSources >= 122, `Expected >= 122 source chips in DOM, got ${loadedSources}`);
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
  } finally {
    if (cdp) cdp.close();
    try { chromeProc?.kill('SIGKILL'); } catch {}
    try { serverProc?.kill('SIGKILL'); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch(err => {
  console.error('FAIL | Browser E2E:', err);
  process.exit(1);
});
