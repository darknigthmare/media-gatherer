// Bump SHELL for public asset releases and MODEL for a new encoder or its worker.
const PREFIX = 'mediagatherer-';
const SHELL = PREFIX + 'shell-v1';
const MODEL = PREFIX + 'mini-v1';
const shell = new Set([
  '/mark.svg', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png',
  '/vendor/inter.woff2', '/vendor/lucide.min.js', '/vendor/jszip.min.js', '/vendor/FileSaver.min.js',
  ...['style', 'explorer', 'profiles', 'tools', 'workflows', 'library', 'duplicates', 'studio'].map(name => '/css/' + name + '.css'),
  ...['appearance', 'app', 'explorer', 'library', 'duplicates', 'intent', 'search-assistant', 'reliability'].map(name => '/js/' + name + '.js'),
  '/gallery/dolomites.webp',
  ...['one', 'two'].flatMap(row => Array.from({ length: 6 }, (_, index) => '/gallery/' + row + '-' + index + '.webp'))
]);
const model = new Set(['/js/semantic-worker.js', '/model/mini-v1/engine.js', '/model/mini-v1/0', '/model/mini-v1/1']);

async function anonymous(path) {
  const response = await fetch(path, { credentials: 'omit', redirect: 'error', cache: 'no-cache' });
  if (response.status !== 200) throw new Error('Asset unavailable: ' + path);
  return response;
}

async function cacheDocument(cache) {
  // Express issues a session cookie even for index.html. Rebuild only the
  // anonymous static document with its security headers, never a navigation.
  const html = await anonymous('/index.html');
  if (!html.headers.get('content-type')?.startsWith('text/html')) throw new Error('Invalid document');
  const headers = new Headers();
  for (const key of ['content-type', 'content-security-policy', 'cross-origin-opener-policy',
    'cross-origin-resource-policy', 'referrer-policy', 'permissions-policy', 'x-frame-options', 'x-content-type-options']) {
    if (html.headers.has(key)) headers.set(key, html.headers.get(key));
  }
  await cache.put('/index.html', new Response(html.body, { headers }));
}

async function download(path) {
  const response = await anonymous(path);
  if (response.headers.get('content-type')?.includes('text/html') ||
      /private|no-store/i.test(response.headers.get('cache-control'))) throw new Error('Invalid asset: ' + path);
  return response;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await Promise.all([cacheDocument(cache), ...Array.from(shell, async path => {
      await cache.put(path, await download(path));
    })]);
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'ACTIVATE_UPDATE') event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const obsolete = (await caches.keys()).filter(key => key.startsWith(PREFIX) && key !== SHELL && key !== MODEL);
    await Promise.all(obsolete.map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function navigate(request) {
  // Always let the server set or refresh the real session when online.
  try {
    const response = await fetch(request);
    if (response.status < 500) return response;
  } catch { /* Offline */ }
  return (await caches.match('/index.html', { cacheName: SHELL })) || Response.error();
}

async function asset(path) {
  const cache = await caches.open(model.has(path) ? MODEL : SHELL);
  const cached = await cache.match(path);
  if (cached) return cached;
  const response = await download(path);
  try { await cache.put(path, response.clone()); } catch { /* A full cache must not block inference. */ }
  return response;
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('authorization') || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html')) {
    event.respondWith(navigate(request));
  } else if (!url.search && (shell.has(url.pathname) || model.has(url.pathname))) {
    event.respondWith(asset(url.pathname));
  }
});
