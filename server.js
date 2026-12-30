const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const axios = require('axios');
const cheerio = require('./src/utils/htmlQuery');
const path = require('path');
const { resumeHeaders, rangeResponse } = require('./src/services/mediaRange');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const dotenv = require('dotenv');
const dnsModule = require('dns');
const dns = dnsModule.promises;
const net = require('net');
const { AsyncLocalStorage } = require('async_hooks');
const ENV_PATH = process.pkg ? path.join(path.dirname(process.execPath), '.env') : path.join(__dirname, '.env');
dotenv.config({ path: ENV_PATH });
const { version: APP_VERSION } = require('./package.json');
const DEFAULT_GOOGLE_CX = '155c4d451e53743c2';
const {
  SOURCE_IDS,
  NSFW_SOURCES,
  SOURCE_LABELS,
  SOURCE_CRAWL_ADAPTERS,
  SOURCE_META
} = require('./src/sources/sourceRegistry');
const { CATALOG_APIS } = require('./src/sources/extendedSources');
const { sourceCanary } = require('./src/sources/sourceCanaries');
const {
  textMatchesAllQueryTokens,
  runExtendedApiSource,
  parseBlueskyResults,
  parseTumblrResults,
  parseImgurResults,
  parsePeerTubeResults,
  parseArquivoResults,
  parseOpenverseResults,
  selectWikidataEntity,
  selectTmdbPerson
} = require('./src/sources/publicApiAdapters');
const {
  runDiscoverySource,
  parseSearxngResults,
  parseLemmyResults,
  parseGithubUsers,
  parseOdyseeClaims,
  parseGdeltArticles,
  parsePodcastFeeds,
  parsePexelsResults,
  parseGiphyResults,
  parseGelbooruPosts,
  parseDanbooruPosts,
  decodeWarcHtml
} = require('./src/sources/discoveryAdapters');
const {
  runPublicCatalogSource,
  runRedgifsApi,
  fetchYandexImageSearch,
  fetchBingVideoSearch,
  parseWikipediaResults,
  parseTvmazePeople,
  parseOpenLibraryAuthors,
  parseNasaLibraryResults,
  parseLocResults,
  parseMetMuseumObject,
  parseSafebooruPosts,
  parseMoebooruPosts,
  parseRedgifsApiResults,
  parseYandexImageResults,
  parseBingVideoResults,
  parseCivitaiResults,
  parseRedtubeApiResults,
  parseE621Posts,
  parseClevelandArtResults,
  parseVamResults,
  parseItunesResults,
  parseDeezerArtists,
  parseInaturalistObservations,
  parseDerpibooruImages,
  parseKitsuResults,
  parseAnilistResults,
  parseGbifResults,
  parseSpaceflightNewsResults
} = require('./src/sources/publicCatalogAdapters');
const {
  coomerProfileMatches,
  resolveCoomerPublicProfile
} = require('./src/sources/coomerAdapter');
const {
  normalizeTelegramUsername,
  runTelegramPublicAdapter
} = require('./src/sources/telegramPublicAdapter');
const { normalizeIdentityValue, mergeIdentityEvidence, applyIdentityEvidenceToPerson, adultSearchGuard } = require('./src/services/identity.service');
const { hammingDistance, dedupePerceptual, mergeVisualDuplicateMetadata, findSimilarByHash } = require('./src/services/perceptual.service');
const { buildPersonGraph, buildPersonPublicReport } = require('./src/services/personGraph.service');
const { renderPersonReportHtml } = require('./src/services/personReportHtml.service');
const {
  normalizeDepth: normalizePlannedPersonDepth,
  buildPersonSearchPlan,
  personSourcesForDepth: plannedPersonSourcesForDepth
} = require('./src/services/personQueryPlanner.service');
const { executePersonSearchPlan } = require('./src/services/personSearch.service');
const { classifyMediaQuality } = require('./src/services/mediaQuality.service');
const { createMonitorRouter } = require('./src/routes/monitor.routes');
const { createRemoteStore } = require('./src/storage/remoteStore');
const { normalizeBoundedStore } = require('./src/storage/storePolicy');
const {
  normalizeSessionId,
  generateSessionId,
  resolveStoreScope,
  deriveLocalStorePath,
  planSessionFileCleanup
} = require('./src/storage/storeScope');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const APP_DATA_ROOT = process.pkg ? path.dirname(process.execPath) : __dirname;
const DATA_DIR = process.env.MEDIAGATHERER_DATA_DIR || (process.env.VERCEL ? path.join(os.tmpdir(), 'mediagatherer-data') : path.join(APP_DATA_ROOT, 'data'));
const EXPORT_DIR = path.join(DATA_DIR, 'exports');
const STORE_PATH = path.join(DATA_DIR, 'mediagatherer.store.json');
const SESSION_STORE_DIR = path.join(DATA_DIR, 'sessions');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_SCHEMA_VERSION = '2026-07-26-media-13';
const MAX_HTML_BYTES = 8 * 1024 * 1024;
const MAX_PROXY_BYTES = 32 * 1024 * 1024;
const IS_VOLATILE_STORAGE = Boolean(process.env.VERCEL && !process.env.MEDIAGATHERER_DATA_DIR);
const IS_SESSION_SCOPED_STORE = Boolean(process.env.VERCEL);
const SESSION_CONNECTIONS = new Map();
const SESSION_CONTEXT = new AsyncLocalStorage();
const SESSION_CONNECTION_TTL_MS = 2 * 60 * 60 * 1000;
const DATA_SESSION_TTL_DAYS = Math.max(1, Math.min(Number(process.env.MEDIAGATHERER_SESSION_TTL_DAYS) || 30, 365));
const DATA_SESSION_TTL_MS = DATA_SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
const MAX_CONNECTION_SESSIONS = 100;
const REMOTE_STORE = createRemoteStore({
  url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
  key: process.env.MEDIAGATHERER_REMOTE_KEY || 'mediagatherer:store',
  ttlSeconds: Math.floor(DATA_SESSION_TTL_MS / 1000)
});
const REMOTE_HYDRATION_PROMISES = new Map();
let lastSessionStoreCleanupAt = 0;

app.set('trust proxy', 1);
const configuredOrigins = String(process.env.CORS_ORIGINS || '')
  .split(',')
  .map(value => value.trim())
  .filter(Boolean);
const allowedOrigins = new Set([
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`,
  'https://media-gatherer.vercel.app',
  ...[process.env.VERCEL_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL].filter(Boolean).map(host => 'https://' + host),
  ...configuredOrigins
]);
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) return callback(null, true);
    return callback(new Error('Origine CORS non autorisee'));
  },
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'X-App-Token']
}));
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      mediaSrc: ["'self'", 'blob:', 'https:'],
      connectSrc: ["'self'", 'https:'],
      frameSrc: ['https:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"]
    }
  }
}));
app.use(express.json({ limit: '5mb' }));
// Establish a session on the HTML response, before the first parallel API requests.
function attachSession(req, res, next) {
  const cookieHeader = String(req.headers.cookie || '');
  const cookieValue = cookieHeader.split(';').map(value => value.trim()).find(value => value.startsWith('mg_session='));
  const candidate = cookieValue ? cookieValue.slice('mg_session='.length) : '';
  const sessionId = normalizeSessionId(candidate) || generateSessionId(crypto.randomBytes);
  const maxAgeSeconds = Math.floor(DATA_SESSION_TTL_MS / 1000);
  res.setHeader('set-cookie', `mg_session=${sessionId}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${process.env.VERCEL ? '; Secure' : ''}`);
  res.setHeader('Cache-Control', 'private, no-store');
  SESSION_CONTEXT.run({ sessionId }, next);
}
app.get(['/', '/index.html'], attachSession);
app.use(express.static(path.join(__dirname, 'public')));
// Serve pinned model weights in two parts below the serverless response limit.
const semanticDir = path.dirname(require.resolve('@ternlight/mini/web'));
app.get('/model/mini-v1/engine.js', (req, res) => res.sendFile(path.join(semanticDir, 'tern_engine.js')));
app.get('/model/mini-v1/:part', (req, res) => {
  if (!['0', '1'].includes(req.params.part)) return res.sendStatus(404);
  const filename = path.join(semanticDir, 'tern_engine_bg.wasm');
  const bytes = fs.statSync(filename).size;
  const half = Math.ceil(bytes / 2);
  const start = req.params.part === '0' ? 0 : half;
  const end = start ? bytes : half;
  res.set({ 'Content-Type': 'application/octet-stream', 'Content-Length': String(end - start), 'Cache-Control': 'public, max-age=31536000, immutable' });
  fs.createReadStream(filename, { start, end: end - 1 }).on('error', () => res.destroy()).pipe(res);
});
app.use('/api', attachSession);

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Trop de requetes. Reessayez plus tard.' }
});
const searchLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 90,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Limite de recherche atteinte. Reessayez plus tard.' }
});
const probeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 220, standardHeaders: 'draft-8', legacyHeaders: false,
  message: { error: 'Quota de tests atteint. Réessayez plus tard.' }
});
const proxyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 180,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Limite du proxy atteinte. Reessayez plus tard.' }
});
const unlockLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Trop de tentatives de deverrouillage. Reessayez plus tard.' }
});
app.use('/api', apiLimiter);

function requestCookie(req, name) {
  const prefix = `${name}=`;
  const row = String(req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(prefix));
  return row ? row.slice(prefix.length) : '';
}

function safeSecretEqual(left, right) {
  const leftDigest = crypto.createHash('sha256').update(String(left || '')).digest();
  const rightDigest = crypto.createHash('sha256').update(String(right || '')).digest();
  return crypto.timingSafeEqual(leftDigest, rightDigest);
}

function writeSessionSignature(sessionId, expiresAt) {
  if (
    !process.env.APP_WRITE_TOKEN ||
    !normalizeSessionId(sessionId) ||
    !Number.isSafeInteger(expiresAt)
  ) {
    return '';
  }
  return crypto.createHmac('sha256', process.env.APP_WRITE_TOKEN).update(`write:${sessionId}:${expiresAt}`).digest('hex');
}

function writeSessionUnlocked(req) {
  if (!process.env.APP_WRITE_TOKEN) return true;
  const sessionId = SESSION_CONTEXT.getStore()?.sessionId;
  const match = requestCookie(req, 'mg_write').match(/^(\d{13})\.([a-f0-9]{64})$/i);
  if (!match) return false;
  const expiresAt = Number(match[1]);
  if (
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= Date.now() ||
    expiresAt > Date.now() + SESSION_CONNECTION_TTL_MS + 60 * 1000
  ) {
    return false;
  }
  return safeSecretEqual(match[2], writeSessionSignature(sessionId, expiresAt));
}

app.get('/api/session/status', (req, res) => {
  res.json({
    configured: Boolean(process.env.APP_WRITE_TOKEN),
    required: Boolean(process.env.APP_WRITE_TOKEN),
    unlocked: writeSessionUnlocked(req),
    expiresInMs: SESSION_CONNECTION_TTL_MS
  });
});

app.post('/api/session/unlock', unlockLimiter, (req, res) => {
  const requiredToken = process.env.APP_WRITE_TOKEN;
  if (!requiredToken) return res.status(400).json({ error: 'Aucun jeton ecriture configure sur le serveur' });
  const token = String(req.body?.token || '');
  if (!token || token.length > 512 || !safeSecretEqual(token, requiredToken)) {
    return res.status(401).json({ error: 'Jeton ecriture invalide' });
  }
  const sessionId = SESSION_CONTEXT.getStore()?.sessionId;
  const expiresAt = Date.now() + SESSION_CONNECTION_TTL_MS;
  const signature = `${expiresAt}.${writeSessionSignature(sessionId, expiresAt)}`;
  res.append('set-cookie', `mg_write=${signature}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(SESSION_CONNECTION_TTL_MS / 1000)}${process.env.VERCEL ? '; Secure' : ''}`);
  return res.json({ ok: true, configured: true, required: true, unlocked: true, expiresInMs: SESSION_CONNECTION_TTL_MS });
});

app.delete('/api/session/lock', (req, res) => {
  res.append('set-cookie', `mg_write=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${process.env.VERCEL ? '; Secure' : ''}`);
  return res.json({ ok: true, configured: Boolean(process.env.APP_WRITE_TOKEN), required: Boolean(process.env.APP_WRITE_TOKEN), unlocked: !process.env.APP_WRITE_TOKEN });
});

app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const requiredToken = process.env.APP_WRITE_TOKEN;
  const headerUnlocked = requiredToken && safeSecretEqual(req.get('x-app-token'), requiredToken);
  if (requiredToken && !headerUnlocked && !writeSessionUnlocked(req)) return res.status(401).json({ error: 'Jeton ecriture requis' });
  const origin = req.get('origin');
  if (origin && !allowedOrigins.has(origin)) return res.status(403).json({ error: 'Origine ecriture interdite' });
  return next();
});

function ensureLocalDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(EXPORT_DIR, { recursive: true });
  if (IS_SESSION_SCOPED_STORE) fs.mkdirSync(SESSION_STORE_DIR, { recursive: true });
}

function currentStoreScope() {
  return resolveStoreScope({
    vercel: IS_SESSION_SCOPED_STORE,
    sessionId: SESSION_CONTEXT.getStore()?.sessionId
  });
}

function storePathForScope(scope = currentStoreScope()) {
  return scope.type === 'global' ? STORE_PATH : deriveLocalStorePath(DATA_DIR, scope);
}

function maybeCleanupSessionStores() {
  if (!IS_SESSION_SCOPED_STORE || Date.now() - lastSessionStoreCleanupAt < 60 * 1000) return;
  lastSessionStoreCleanupAt = Date.now();
  ensureLocalDirs();
  const files = fs.readdirSync(SESSION_STORE_DIR, { withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => {
      const stat = fs.statSync(path.join(SESSION_STORE_DIR, entry.name));
      return { name: entry.name, mtimeMs: stat.mtimeMs, size: stat.size };
    });
  const cleanup = planSessionFileCleanup(files, {
    nowMs: Date.now(),
    ttlMs: DATA_SESSION_TTL_MS,
    maxFiles: 100,
    maxTotalBytes: 64 * 1024 * 1024
  });
  [...cleanup.expired, ...cleanup.overflow].forEach(file => {
    if (/^[a-f0-9]{32}\.json$/i.test(file.name)) {
      fs.unlinkSync(path.join(SESSION_STORE_DIR, file.name));
    }
  });
}

function defaultStore() {
  return {
    history: [],
    collection: [],
    cache: {},
    queue: [],
    persons: [],
    personMediaLinks: [],
    personSearchRuns: [],
    personValidationRules: [],
    aliasCandidates: [],
    sourceDiagnostics: {},
    resultSnapshots: [],
    monitors: [],
    settings: {}
  };
}

function readStore(scope = currentStoreScope()) {
  ensureLocalDirs();
  const storePath = storePathForScope(scope);
  if (!fs.existsSync(storePath)) return defaultStore();
  try {
    return normalizeBoundedStore(JSON.parse(fs.readFileSync(storePath, 'utf8')), defaultStore());
  } catch (error) {
    console.warn('[STORE] Lecture impossible, fallback vide:', error.message);
    return defaultStore();
  }
}

function writeLocalStore(store, scope = currentStoreScope()) {
  ensureLocalDirs();
  const storePath = storePathForScope(scope);
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  const payload = JSON.stringify(normalizeBoundedStore(store, defaultStore()), null, 2);
  const temporaryPath = `${storePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temporaryPath, payload, 'utf8');
  try {
    fs.renameSync(temporaryPath, storePath);
  } catch (error) {
    fs.copyFileSync(temporaryPath, storePath);
    fs.unlinkSync(temporaryPath);
  }
  maybeCleanupSessionStores();
}

function writeStore(store, scope = currentStoreScope()) {
  const normalized = normalizeBoundedStore(store, defaultStore());
  writeLocalStore(normalized, scope);
  if (REMOTE_STORE.enabled && !SESSION_CONTEXT.getStore()?.redisUnavailable) {
    REMOTE_STORE.persist(normalized, scope.id).catch(error => console.warn('[STORE] Persistance distante impossible:', error.message));
  }
}

function ensureRemoteStoreReady() {
  if (!REMOTE_STORE.enabled) return Promise.resolve();
  const scope = currentStoreScope();
  if (!REMOTE_HYDRATION_PROMISES.has(scope.id)) {
    const hydration = REMOTE_STORE.flush(scope.id).then(() => REMOTE_STORE.load(scope.id))
      .then(remotePayload => {
        if (remotePayload || IS_SESSION_SCOPED_STORE) writeLocalStore({ ...defaultStore(), ...remotePayload }, scope);
        else if (fs.existsSync(storePathForScope(scope))) return REMOTE_STORE.persist(readStore(scope), scope.id);
        return null;
      })
      .catch(error => {
        REMOTE_HYDRATION_PROMISES.delete(scope.id);
        console.warn('[STORE] Hydratation distante impossible, fallback local:', error.message);
        return false;
      });
    REMOTE_HYDRATION_PROMISES.set(scope.id, hydration);
    if (REMOTE_HYDRATION_PROMISES.size > 100) {
      const oldestScope = REMOTE_HYDRATION_PROMISES.keys().next().value;
      if (oldestScope !== scope.id) REMOTE_HYDRATION_PROMISES.delete(oldestScope);
    }
  }
  return REMOTE_HYDRATION_PROMISES.get(scope.id);
}

function mutateStore(mutator) {
  const scope = currentStoreScope();
  const store = readStore(scope);
  const result = mutator(store);
  writeStore(store, scope);
  return result;
}

app.use('/api', async (req, res, next) => {
  if (!REMOTE_STORE.enabled) return next();
  if (req.path === '/proxy' || req.path === '/sources' || req.path === '/sources/adapters') return next();
  const scope = currentStoreScope();
  const hydration = ensureRemoteStoreReady();
  const ready = await hydration;
  if (IS_SESSION_SCOPED_STORE && REMOTE_HYDRATION_PROMISES.get(scope.id) === hydration) {
    REMOTE_HYDRATION_PROMISES.delete(scope.id);
  }
  if (ready === false) {
    SESSION_CONTEXT.getStore().redisUnavailable = true;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      return res.status(503).json({ error: 'Redis est indisponible. Modification non enregistrée.' });
    }
  }
  const originalJson = res.json.bind(res);
  let responseScheduled = false;
  res.json = body => {
    if (responseScheduled) return res;
    responseScheduled = true;
    REMOTE_STORE.flush(scope.id).then(saved => {
      if (res.headersSent) return;
      if (!saved && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && res.statusCode < 400) {
        res.status(503);
        return originalJson({ error: 'Échec de la sauvegarde Redis. Réessayez.' });
      }
      originalJson(body);
    });
    return res;
  };
  return next();
});

function makeId(prefix = 'id') {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function stableHash(value) {
  return crypto.createHash('sha1').update(JSON.stringify(value || {})).digest('hex');
}

function normalizeSearchTerm(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function repairMojibake(value) {
  const text = String(value || '');
  if (!/(?:Ã.|Â.|â[\u0080-\u00bf]|ð[\u0080-\u00bf])/u.test(text)) return text;
  const repaired = Buffer.from(text, 'latin1').toString('utf8');
  const replacementCount = candidate => (candidate.match(/�/g) || []).length;
  return replacementCount(repaired) <= replacementCount(text) ? repaired : text;
}

function isSafeHttpUrl(value) {
  try {
    const parsed = new URL(String(value || ''));
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function textMatchesQuery(value, query) {
  const haystack = normalizeSearchTerm(value);
  const needle = normalizeSearchTerm(query);
  if (!needle) return true;
  if (haystack.includes(needle)) return true;
  const compactHaystack = haystack.replace(/[^a-z0-9]+/g, '');
  const compactNeedle = needle.replace(/[^a-z0-9]+/g, '');
  return compactNeedle.length >= 3 && compactHaystack.includes(compactNeedle);
}

function uniq(items) {
  return [...new Set((items || []).map(item => String(item || '').trim()).filter(Boolean))];
}

function mediaText(item) {
  return [item?.title, item?.url, item?.thumbnail, item?.link, item?.source, item?.accountUrl, item?.description]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function compactSearchTerm(value) {
  return normalizeSearchTerm(value).replace(/[^a-z0-9]+/g, '');
}

function searchTokens(value) {
  return normalizeSearchTerm(value).split(/[^a-z0-9]+/).filter(token => token.length >= 2);
}

function isSearchPageUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    const host = parsed.hostname.replace(/^www\./, '');
    return ['bing.com', 'google.com', 'duckduckgo.com', 'search.brave.com'].some(domain => host === domain || host.endsWith(`.${domain}`)) ||
      /\/(?:search|results?|images\/search)(?:\/|$)/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

function sourceLabel(source) {
  return SOURCE_META[source]?.label || source || 'Source';
}

function sourceDomain(sourceId) {
  const catalog = CATALOG_APIS.get(sourceId);
  if (catalog) return catalog.domain.replace(/^(?:www|api)\./, '');
  const domains = {
    duckduckgo: 'duckduckgo.com',
    bing: 'bing.com',
    google: 'google.com',
    brave: 'search.brave.com',
    flickr: 'flickr.com',
    wikimedia: 'commons.wikimedia.org',
    youtube: 'youtube.com',
    reddit: 'reddit.com',
    telegram: 't.me',
    instagram: 'instagram.com',
    facebook: 'facebook.com',
    tiktok: 'tiktok.com',
    x: 'x.com',
    pinterest: 'pinterest.com',
    snapchat: 'snapchat.com',
    threads: 'threads.net',
    wayback: 'web.archive.org',
    vimeo: 'vimeo.com',
    dailymotion: 'dailymotion.com',
    wikidata: 'wikidata.org',
    tmdb: 'themoviedb.org',
    openverse: 'openverse.org',
    internetarchive: 'archive.org',
    arquivo: 'arquivo.pt',
    imgur: 'imgur.com',
    peertube: 'peertube.tv',
    commoncrawl: 'commoncrawl.org',
    searxng: 'docs.searxng.org',
    odysee: 'odysee.com',
    gdelt: 'gdeltproject.org',
    podcastindex: 'podcastindex.org',
    pexels: 'pexels.com',
    giphy: 'giphy.com',
    bluesky: 'bsky.app',
    mastodon: 'mastodon.social',
    lemmy: 'lemmy.world',
    pixelfed: 'pixelfed.social',
    tumblr: 'tumblr.com',
    twitch: 'twitch.tv',
    github: 'github.com',
    musicbrainz: 'musicbrainz.org',
    linktree: 'linktr.ee',
    beacons: 'beacons.ai',
    allmylinks: 'allmylinks.com',
    carrd: 'carrd.co',
    erome: 'erome.com',
    redgifs: 'redgifs.com',
    imagebam: 'imagebam.com',
    imagefap: 'imagefap.com',
    pornpics: 'pornpics.com',
    babepedia: 'babepedia.com',
    camwhores: 'camwhores.tv',
    pornzog: 'pornzog.com',
    xhamster: 'xhamster.com',
    xvideos: 'xvideos.com',
    spankbang: 'spankbang.com',
    freeones: 'freeones.com',
    freeonesforum: 'freeones.com',
    babesource: 'babesource.com',
    onlyfans: 'onlyfans.com',
    fansly: 'fansly.com',
    mym: 'mym.fans',
    pornhub: 'pornhub.com',
    youporn: 'youporn.com',
    tube8: 'tube8.com',
    tnaflix: 'tnaflix.com',
    motherless: 'motherless.com',
    eporner: 'eporner.com',
    xnxx: 'xnxx.com',
    hqporner: 'hqporner.com',
    nuvid: 'nuvid.com',
    drtuber: 'drtuber.com',
    pornone: 'pornone.com',
    youjizz: 'youjizz.com',
    phunforum: 'forum.phun.org',
    planetsuzy: 'planetsuzy.org',
    bellazon: 'bellazon.com',
    stashdb: 'stashdb.org',
    iafd: 'iafd.com',
    adultdatabase: 'adultdatabase.com',
    theporndb: 'theporndb.net',
    coomer: 'site1.coomer.com.co',
    fancentro: 'fancentro.com',
    loyalfans: 'loyalfans.com',
    manyvids: 'manyvids.com',
    clips4sale: 'clips4sale.com',
    lpsg: 'lpsg.com',
    adultdvdtalk: 'adultdvdtalk.com',
    fanvue: 'fanvue.com',
    chaturbate: 'chaturbate.com',
    stripchat: 'stripchat.com',
    camsoda: 'camsoda.com',
    livejasmin: 'livejasmin.com',
    indexxx: 'indexxx.com',
    boobpedia: 'boobpedia.com',
    gelbooru: 'gelbooru.com',
    danbooru: 'danbooru.donmai.us',
    wikipedia: 'en.wikipedia.org',
    tvmaze: 'tvmaze.com',
    openlibrary: 'openlibrary.org',
    nasalibrary: 'images.nasa.gov',
    loc: 'loc.gov',
    metmuseum: 'metmuseum.org',
    safebooru: 'safebooru.org',
    yandere: 'yande.re',
    konachan: 'konachan.com',
    yandex: 'yandex.com',
    bingvideos: 'bing.com',
    civitai: 'civitai.com',
    redtube: 'redtube.com',
    e621: 'e621.net',
    porntrex: 'porntrex.com',
    clevelandart: 'clevelandart.org',
    vam: 'collections.vam.ac.uk',
    itunes: 'music.apple.com',
    deezer: 'deezer.com',
    inaturalist: 'inaturalist.org',
    derpibooru: 'derpibooru.org',
    kitsu: 'kitsu.app',
    anilist: 'anilist.co',
    gbif: 'gbif.org',
    spaceflightnews: 'spaceflightnewsapi.net'
  };
  return domains[sourceId] || `${sourceId}.com`;
}

function sourceDomains(sourceId) {
  return SOURCE_CRAWL_ADAPTERS[sourceId]?.domains || [sourceDomain(sourceId)];
}

function hostMatchesSource(rawUrl, sourceId) {
  try {
    const host = new URL(rawUrl).hostname.replace(/^www\./, '').toLowerCase();
    return sourceDomains(sourceId).some(domain => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

function inferMediaType(item) {
  if (item.type) return item.type;
  const url = String(item.url || item.thumbnail || '').toLowerCase();
  if (/\.(mp4|webm|m3u8|mov)(\?|$)/.test(url) || item.embedUrl || item.duration) return 'video';
  if (/\.(jpg|jpeg|png|gif|webp|avif)(\?|$)/.test(url)) return 'image';
  return 'page';
}

function evaluateMediaMatch(item, query) {
  const needle = compactSearchTerm(query);
  if (!needle) return { score: 40, reasons: ['requete vide'] };
  const title = compactSearchTerm(item?.title);
  const description = compactSearchTerm(item?.description);
  const mediaUrl = compactSearchTerm(item?.url || item?.thumbnail);
  const account = compactSearchTerm(item?.accountUrl);
  const pageUrl = isSearchPageUrl(item?.link) ? '' : compactSearchTerm(item?.link);
  const tokens = searchTokens(query);
  const titleText = normalizeSearchTerm(item?.title);
  const descriptionText = normalizeSearchTerm(item?.description);
  const tokenHits = tokens.filter(token => titleText.includes(token) || descriptionText.includes(token)).length;

  if (account && account.includes(needle)) return { score: 100, reasons: ['username exact dans le compte public'] };
  if (title && title.includes(needle)) return { score: 96, reasons: ['terme exact dans le titre'] };
  if (pageUrl && pageUrl.includes(needle)) return { score: 90, reasons: ['terme exact dans la page source'] };
  if (mediaUrl && mediaUrl.includes(needle)) return { score: 86, reasons: ['terme exact dans URL media'] };
  if (description && description.includes(needle)) return { score: 82, reasons: ['terme exact dans la description'] };
  if (tokens.length && tokenHits === tokens.length) return { score: 76, reasons: ['tous les termes dans le contexte'] };
  if (item?.trustedContext) return { score: 68, reasons: ['media extrait depuis une page cible validee'] };
  if (tokenHits > 0) return { score: 52, reasons: ['correspondance partielle a verifier'] };
  return { score: 20, reasons: ['aucune preuve textuelle suffisante'] };
}

function enrichMedia(item, query, sourceId, kind = 'image') {
  const normalizedItem = {
    ...item,
    title: repairMojibake(item?.title),
    description: repairMojibake(item?.description)
  };
  const match = evaluateMediaMatch(normalizedItem, query);
  const explicitScore = Number(normalizedItem.confidenceScore);
  const score = Number.isFinite(explicitScore) ? explicitScore : match.score;
  const source = normalizedItem.source || sourceLabel(sourceId);
  const url = normalizedItem.url || normalizedItem.thumbnail || normalizedItem.link;
  const thumbnail = normalizedItem.thumbnail || ((normalizedItem.type || kind) === 'image' && looksLikeImage(url) ? url : '');
  const media = {
    ...normalizedItem,
    type: normalizedItem.type || kind,
    source,
    sourceId,
    sourceLabel: sourceLabel(sourceId),
    title: normalizedItem.title || `${source} media`,
    url,
    thumbnail,
    link: normalizedItem.link || normalizedItem.url,
    confidenceScore: score,
    confidenceLabel: score >= 80 ? 'haute' : (score >= 55 ? 'moyenne' : 'faible'),
    matchReasons: normalizedItem.matchReasons || match.reasons,
    visualSignature: normalizedItem.visualSignature || stableHash({ type: normalizedItem.type || kind, media: canonicalMediaKey({ ...normalizedItem, url }) })
  };
  const quality = classifyMediaQuality(media, media.type);
  return {
    ...media,
    ...quality,
    qualityLabel: normalizedItem.qualityLabel ||
      (normalizedItem.width && normalizedItem.height ? `${normalizedItem.width}x${normalizedItem.height}` : quality.qualityStateLabel)
  };
}

function filterMediaKind(payload, mediaKind) {
  if (mediaKind === 'photos') payload.videos = [];
  if (mediaKind === 'videos') payload.images = [];
  return payload;
}

function dedupeBy(items, keyFn) {
  const seen = new Set();
  return (items || []).filter(item => {
    const key = keyFn(item);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function canonicalMediaKey(item = {}) {
  const rawUrl = String(item.url || item.thumbnail || item.link || '');
  try {
    const parsed = new URL(rawUrl);
    const normalizedPath = decodeURIComponent(parsed.pathname)
      .replace(/\/(?:thumbs?|thumbnails?|previews?|small|medium)\//gi, '/')
      .replace(/\.thumb(?=\.[a-z0-9]{2,5}\.[a-f0-9]{8,}\.[a-z0-9]{2,5}$)/i, '')
      .replace(/(\.[a-z0-9]{2,5})\.[a-f0-9]{8,}(?=\.[a-z0-9]{2,5}$)/i, '$1')
      .replace(/(?:[-_.](?:thumb|thumbnail|small|medium|preview|\d{2,4}x\d{2,4}))(?=\.[a-z0-9]{2,5}$)/gi, '')
      .replace(/_(?:240p|360p|480p|720p|1080p|2160p)(?=\.[a-z0-9]{2,5}$)/i, '');
    return `${parsed.hostname.toLowerCase()}${normalizedPath.toLowerCase()}`;
  } catch {
    return normalizeSearchTerm(rawUrl);
  }
}

function mediaQualityScore(item = {}) {
  const url = String(item.url || '');
  const pixels = Math.min((Number(item.width) || 0) * (Number(item.height) || 0), 100000000) / 1000000;
  return pixels +
    (item.originalConfirmed === true || item.qualityState === 'original_confirmed' ? 30 : 0) +
    (item.bestDeclared === true || item.qualityState === 'best_declared' ? 15 : 0) +
    (item.qualityVerified === true ? 5 : 0) +
    (/original|master|source|full|large|1080|2160|4k/i.test(url) ? 12 : 0) +
    (/\/(?:thumbs?|thumbnails?|previews?|small|medium)\//i.test(url) ? -20 : 0) +
    (/(?:\/|[-_.])(?:thumb|thumbnail|preview)(?:[\/_\-.]|$)/i.test(url) ? -20 : 0) +
    (/\.(?:jpg|jpeg|png|webp|avif|mp4|webm)(?:[?#]|$)/i.test(url) ? 4 : 0) +
    (item.thumbnail && item.thumbnail !== item.url ? 2 : 0);
}

function dedupeBestMedia(items = []) {
  const best = new Map();
  for (const item of items) {
    const key = `${inferMediaType(item)}:${canonicalMediaKey(item)}`;
    const current = best.get(key);
    if (!current) {
      best.set(key, item);
    } else if (mediaQualityScore(item) > mediaQualityScore(current)) {
      best.set(key, mergeVisualDuplicateMetadata(item, current));
    } else {
      best.set(key, mergeVisualDuplicateMetadata(current, item));
    }
  }
  return dedupePerceptual([...best.values()], 6);
}

const PUBLIC_GET_CACHE = new Map();
const PUBLIC_GET_CACHE_TTL_MS = 45 * 1000;
const PUBLIC_GET_CACHE_MAX = 200;

function readPublicGetCache(cacheKey) {
  const entry = PUBLIC_GET_CACHE.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    PUBLIC_GET_CACHE.delete(cacheKey);
    return null;
  }
  return entry.value;
}

function writePublicGetCache(cacheKey, value) {
  if (PUBLIC_GET_CACHE.size >= PUBLIC_GET_CACHE_MAX) {
    const oldestKey = PUBLIC_GET_CACHE.keys().next().value;
    if (oldestKey) PUBLIC_GET_CACHE.delete(oldestKey);
  }
  PUBLIC_GET_CACHE.set(cacheKey, { value, expiresAt: Date.now() + PUBLIC_GET_CACHE_TTL_MS });
}

function storeSourceCheck(store, health, elapsedMs) {
  const prior = store.sourceDiagnostics[health.sourceId]?.runtime || { calls: 0, successes: 0, hits: 0, totalMs: 0 };
  const skipped = health.skipped || /^missing_(credentials|configuration)$/.test(health.zeroReason);
  const ok = health.success === true && !health.error && !['access_blocked', 'rate_limited', 'request_failed'].includes(health.zeroReason);
  const calls = prior.calls + (skipped ? 0 : 1);
  const successes = prior.successes + Number(!skipped && ok);
  const hits = prior.hits + Number(!skipped && ok && (health.imagesCount > 0 || health.videosCount > 0));
  const totalMs = prior.totalMs + (skipped ? 0 : Math.max(0, Number(elapsedMs) || 0));
  const runtime = {
    calls, successes, hits, errors: calls - successes, totalMs,
    avgMs: calls ? Math.round(totalMs / calls) : null,
    successRate: calls ? Math.round(100 * successes / calls) : null,
    hitRate: calls ? Math.round(100 * hits / calls) : null
  };
  store.sourceDiagnostics[health.sourceId] = { ...health, runtime };
  return runtime;
}

const PUBLIC_REQUEST_HEADERS = {
  'user-agent': `MediaGatherer/${APP_VERSION} (+public-media-research)`,
  accept: 'text/html,application/xhtml+xml,application/json,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'accept-language': 'fr-FR,fr;q=0.9,en;q=0.8'
};

async function requestPublicUrl(rawUrl, options = {}) {
  let currentUrl = await validatePublicMediaUrl(rawUrl);
  const redirectLimit = Number.isFinite(options.redirectLimit) ? options.redirectLimit : 4;
  const maxRetries = options.noRetry ? 0 : 1;
  for (let redirectCount = 0; redirectCount <= redirectLimit; redirectCount += 1) {
    let response;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      response = await axios.get(currentUrl, {
        timeout: options.timeout || 14000,
        responseType: options.responseType || 'text',
        maxRedirects: 0,
        decompress: options.responseType !== 'stream',
        maxContentLength: options.maxContentLength || MAX_HTML_BYTES,
        maxBodyLength: options.maxBodyLength || options.maxContentLength || MAX_HTML_BYTES,
        headers: {
          ...PUBLIC_REQUEST_HEADERS,
          referer: new URL(currentUrl).origin,
          ...(options.headers || {})
        },
        lookup: safeDnsLookup,
        validateStatus: status => status >= 200 && status < 504
      });
      if ((response.status === 429 || response.status === 503) && attempt < maxRetries) {
        response.data?.destroy?.();
        const retryAfterSec = Number.parseFloat(String(response.headers?.['retry-after'] || ''));
        const delayMs = Number.isFinite(retryAfterSec)
          ? Math.min(Math.max(250, Math.round(retryAfterSec * 1000)), 1200)
          : 450 + Math.floor(Math.random() * 350);
        await new Promise(resolve => setTimeout(resolve, delayMs));
        continue;
      }
      break;
    }
    if (response.status < 300 || response.status >= 400) {
      response.finalUrl = currentUrl;
      return response;
    }
    response.data?.destroy?.();
    const location = response.headers.location;
    if (!location) throw new Error('Redirection sans destination');
    if (redirectCount === redirectLimit) throw new Error('Trop de redirections');
    currentUrl = await validatePublicMediaUrl(new URL(location, currentUrl).toString());
  }
  throw new Error('Redirection non resolue');
}

async function fetchText(url, options = {}) {
  const publicHeaders = Object.keys(options.headers || {}).every(key => /^(?:accept|user-agent|accept-language)$/i.test(key));
  const canCache = publicHeaders && !/[?&](?:api_?key|key|token|access_token|client_id)=/i.test(url)
    && !options.noCache && (!options.responseType || options.responseType === 'text');
  const cacheKey = canCache ? `${url}|${options.headers?.accept || ''}` : '';
  if (cacheKey) {
    const cached = readPublicGetCache(cacheKey);
    if (cached !== null) return cached;
  }
  const response = await requestPublicUrl(url, {
    timeout: options.timeout || 12000,
    responseType: options.responseType || 'text',
    headers: options.headers,
    maxContentLength: options.maxContentLength || MAX_HTML_BYTES
  });
  if (response.status >= 400) {
    const error = new Error(`HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const contentType = String(response.headers?.['content-type'] || '');
  let result = response.data;
  if (typeof response.data === 'string' && /application\/(?:json|[^;]+\+json)/i.test(contentType)) {
    try { result = JSON.parse(response.data); } catch { result = response.data; }
  }
  if (cacheKey && result !== undefined && result !== null) writePublicGetCache(cacheKey, result);
  return result;
}

async function postJson(rawUrl, payload, options = {}) {
  const url = await validatePublicMediaUrl(rawUrl);
  const response = await axios.post(url, payload, {
    timeout: options.timeout || 14000,
    responseType: 'json',
    maxRedirects: 0,
    maxContentLength: options.maxContentLength || MAX_HTML_BYTES,
    maxBodyLength: options.maxBodyLength || MAX_HTML_BYTES,
    headers: {
      ...PUBLIC_REQUEST_HEADERS,
      accept: 'application/json',
      'content-type': 'application/json',
      origin: new URL(url).origin,
      referer: new URL(url).origin,
      ...(options.headers || {})
    },
    lookup: safeDnsLookup,
    validateStatus: status => status >= 200 && status < 500
  });
  if (response.status >= 400) {
    const error = new Error(`HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.data;
}

async function fetchBinaryRange(rawUrl, offset, length, options = {}) {
  const start = Math.max(0, Number(offset) || 0);
  const requestedSize = Number(length);
  if (!Number.isFinite(requestedSize) || requestedSize <= 0) throw new Error('Plage binaire invalide');
  const size = Math.min(requestedSize, 6 * 1024 * 1024);
  const response = await requestPublicUrl(rawUrl, {
    timeout: options.timeout || 14000,
    responseType: 'arraybuffer',
    headers: { range: `bytes=${start}-${start + size - 1}`, accept: 'application/octet-stream' },
    maxContentLength: size + 1024
  });
  if (![200, 206].includes(response.status)) {
    const error = new Error(`HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return Buffer.from(response.data);
}

async function fetchPage(url, options = {}) {
  const response = await requestPublicUrl(url, {
    timeout: options.timeout || 14000,
    responseType: 'text',
    headers: options.headers,
    maxContentLength: MAX_HTML_BYTES
  });
  return {
    html: String(response.data || ''),
    statusCode: response.status,
    finalUrl: response.finalUrl || url,
    contentType: response.headers?.['content-type'] || '',
    headers: response.headers || {}
  };
}

function cookieHeaderFromResponse(headers = {}) {
  const values = headers['set-cookie'];
  return (Array.isArray(values) ? values : (values ? [values] : []))
    .map(value => String(value).split(';', 1)[0])
    .filter(Boolean)
    .join('; ');
}

async function postPublicForm(rawUrl, fields, initialPage, options = {}) {
  const url = await validatePublicMediaUrl(rawUrl);
  const cookie = cookieHeaderFromResponse(initialPage?.headers);
  const response = await axios.post(url, new URLSearchParams(fields).toString(), {
    timeout: options.timeout || 14000,
    responseType: 'text',
    maxRedirects: 0,
    maxContentLength: MAX_HTML_BYTES,
    maxBodyLength: MAX_HTML_BYTES,
    headers: {
      ...PUBLIC_REQUEST_HEADERS,
      'content-type': 'application/x-www-form-urlencoded',
      origin: new URL(url).origin,
      referer: initialPage?.finalUrl || new URL(url).origin,
      ...(cookie ? { cookie } : {})
    },
    lookup: safeDnsLookup,
    validateStatus: status => status >= 200 && status < 500
  });
  if (response.status >= 300 && response.status < 400 && response.headers.location) {
    return fetchPage(new URL(response.headers.location, url).toString(), {
      timeout: options.timeout || 14000,
      headers: cookie ? { cookie } : undefined
    });
  }
  return {
    html: String(response.data || ''),
    statusCode: response.status,
    finalUrl: url,
    contentType: response.headers?.['content-type'] || '',
    headers: response.headers || {}
  };
}

async function fetchPublicForumSearchPage(sourceId, query, options = {}) {
  const definitions = {
    planetsuzy: {
      formUrl: 'http://www.planetsuzy.org/search.php',
      formSelector: 'form[action*="search.php?do=process"]',
      fields: ($) => ({
        s: $('input[name="s"]').first().attr('value') || '',
        securitytoken: $('input[name="securitytoken"]').first().attr('value') || 'guest',
        do: 'process',
        searchthreadid: '',
        query,
        titleonly: '1',
        searchuser: '',
        exactname: '1',
        replylimit: '0',
        showposts: '0',
        childforums: '1',
        dosearch: 'Search Now'
      })
    },
  };
  const definition = definitions[sourceId];
  if (!definition) throw new Error('Formulaire de forum non configure');
  const initialPage = await fetchPage(definition.formUrl, { timeout: options.timeout || 14000 });
  if (initialPage.statusCode >= 400) throw Object.assign(new Error(`HTTP ${initialPage.statusCode}`), { status: initialPage.statusCode });
  const $ = cheerio.load(initialPage.html || '');
  const form = $(definition.formSelector).first();
  if (!form.length) throw new Error('Formulaire de recherche public introuvable');
  const action = absolutize(form.attr('action'), initialPage.finalUrl);
  if (!action || !hostMatchesSource(action, sourceId)) throw new Error('Action de formulaire hors source');
  return postPublicForm(action, definition.fields($), initialPage, options);
}

function firstSrcFromSrcset(srcset) {
  const candidates = String(srcset || '')
    .split(',')
    .map(part => {
      const [url, descriptor] = part.trim().split(/\s+/, 2);
      const width = Number(String(descriptor || '').replace(/[^\d.]/g, '')) || 0;
      return { url, width };
    })
    .filter(item => item.url);
  candidates.sort((a, b) => b.width - a.width);
  return candidates[0]?.url || '';
}

function mediaUrlQualityScore(value) {
  return (looksLikeImage(value) || looksLikeVideo(value) ? 4 : 0) +
    (/original|full|large|master|source|1080|2160|4k/i.test(value) ? 3 : 0) +
    (/thumb|small|tiny|preview|placeholder|blank|sprite|logo|avatar/i.test(value) ? -3 : 0);
}

function bestMediaCandidate(values = []) {
  const candidates = values
    .flatMap(value => String(value || '').includes(',') ? [firstSrcFromSrcset(value), value] : [value])
    .map(value => String(value || '').trim())
    .filter(Boolean)
    .filter(value => !/^data:/i.test(value))
    .sort((a, b) => {
      const aScore = mediaUrlQualityScore(a);
      const bScore = mediaUrlQualityScore(b);
      return bScore - aScore;
    });
  return candidates[0] || '';
}

function unwrapSearchResultUrl(candidate, baseUrl) {
  const absolute = absolutize(candidate, baseUrl);
  if (!absolute) return '';
  try {
    const parsed = new URL(absolute);
    const direct = parsed.searchParams.get('uddg') || parsed.searchParams.get('q') || parsed.searchParams.get('url');
    if (direct && /^https?:\/\//i.test(direct)) return direct;
    const bing = parsed.searchParams.get('u');
    if (bing?.startsWith('a1')) {
      const decoded = Buffer.from(bing.slice(2), 'base64').toString('utf8');
      if (/^https?:\/\//i.test(decoded)) return decoded;
    }
  } catch {
    return absolute;
  }
  return absolute;
}

function pageMatchesAdapter(url, sourceId) {
  const adapter = SOURCE_CRAWL_ADAPTERS[sourceId];
  if (!adapter || !hostMatchesSource(url, sourceId)) return false;
  return !adapter.pagePatterns?.length || adapter.pagePatterns.some(pattern => pattern.test(new URL(url).pathname + new URL(url).search));
}

function isProfileLikeSourcePage(rawUrl, sourceId) {
  try {
    if (!hostMatchesSource(rawUrl, sourceId)) return false;
    const pathname = new URL(rawUrl).pathname;
    if (SOURCE_CRAWL_ADAPTERS[sourceId]?.publicProfileOnly) return !/^\/?$/.test(pathname);
    return /\/(?:users?|profiles?|models?|pornstars?|performers?|creators?|channels?|actress|babe|girls?|tags?|porn-maker|m)\/[^/]+/i.test(pathname) ||
      (sourceId === 'freeones' && /\/html\/[^/]+/i.test(pathname));
  } catch {
    return false;
  }
}

function absolutize(candidate, baseUrl) {
  if (!candidate) return '';
  try {
    const cleaned = String(candidate).replace(/\\u002F/g, '/').replace(/&amp;/g, '&').trim();
    return new URL(cleaned, baseUrl).toString();
  } catch {
    return '';
  }
}

function looksLikeImage(url) {
  return /\.(jpg|jpeg|png|gif|webp|avif)(?:[?#].*)?$/i.test(url) || /\/(thumb|thumbnail|image|media|photos?)\//i.test(url);
}

function looksLikeVideo(url) {
  return /\.(mp4|webm|m3u8|mov)(?:[?#].*)?$/i.test(url) || /\/(video|videos|watch|embed|clip|shorts)\//i.test(url);
}

function isLikelyUiAsset(url, title = '', width = 0, height = 0) {
  const value = `${url} ${title}`.toLowerCase();
  if (/\.(?:svg|ico)(?:[?#]|$)/i.test(url)) return true;
  if (/\/(?:rsrc\.php|sa\/simg)\//i.test(value)) return true;
  if (/image\.php\?[^#]*\bu=\d+/i.test(value)) return true;
  if (/\/(?:images?\/(?:misc|badges?|buttons?|statusicon|smilies?|ranks?|avatars?)|styles?\/[^/]+\/images?|themes?\/[^/]+\/(?:images?|assets?))\//i.test(value)) return true;
  if (/(?:^|[\/_-])(logo|favicon|sprite|placeholder|blank|loading|tracking|pixel|badge|button|icon|icons|bell|alert|notification|search|background|bg|header|footer|android-chrome|apple-touch|mstile|twitter-card)(?:[\/_\-.]|$)/i.test(value)) return true;
  if (/^(search|menu|close|fermer|english|photos?|videos?|people|personnes|groups?|groupes)$/i.test(String(title || '').trim())) return true;
  const numericWidth = Number(width) || 0;
  const numericHeight = Number(height) || 0;
  return Boolean(numericWidth && numericHeight && (numericWidth < 120 || numericHeight < 90));
}

function adapterAllowsMediaUrl(sourceId, rawUrl) {
  const adapter = SOURCE_CRAWL_ADAPTERS[sourceId];
  const value = String(rawUrl || '');
  if (!value) return false;
  if (adapter?.assetExcludes?.some(pattern => pattern.test(value))) return false;
  if (adapter?.assetPatterns?.length) return adapter.assetPatterns.some(pattern => pattern.test(value));
  return true;
}

function isPrivateIp(address) {
  if (!address) return true;
  const normalized = String(address).toLowerCase().split('%')[0];
  if (normalized === '::' || normalized === '::1' || normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe80:')) return true;
  if (normalized.startsWith('::ffff:')) return isPrivateIp(normalized.slice(7));
  if (net.isIP(normalized) === 4) {
    const parts = normalized.split('.').map(Number);
    return parts[0] === 10 ||
      parts[0] === 127 ||
      (parts[0] === 169 && parts[1] === 254) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168) ||
      (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) ||
      (parts[0] === 192 && parts[1] === 0 && parts[2] === 0) ||
      (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19)) ||
      parts[0] === 0 || parts[0] >= 224;
  }
  return false;
}

function safeDnsLookup(hostname, options, callback) {
  dnsModule.lookup(hostname, options, (error, address, family) => {
    if (error) return callback(error);
    const addresses = Array.isArray(address) ? address.map(entry => entry.address) : [address];
    if (addresses.some(isPrivateIp)) return callback(new Error('Resolution privee bloquee'));
    return callback(null, address, family);
  });
}

async function validatePublicMediaUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    throw new Error('URL invalide');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('URL http(s) requise');
  if (parsed.username || parsed.password) throw new Error('Identifiants dans URL interdits');
  if (parsed.port && !['80', '443'].includes(parsed.port)) throw new Error('Port non autorise');
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.local')) throw new Error('Hote local bloque');
  if (net.isIP(hostname) && isPrivateIp(hostname)) throw new Error('Adresse privee bloquee');
  const addresses = await dns.lookup(hostname, { all: true });
  if (addresses.some(entry => isPrivateIp(entry.address))) throw new Error('Resolution privee bloquee');
  return parsed.toString();
}

function extractImagesFromHtml(html, baseUrl, query, sourceId, limit = 35, options = {}) {
  const $ = cheerio.load(html || '');
  const rows = [];
  const trustedDetailPage = Boolean(options.trustedContext);
  $('img').each((_, el) => {
    const linkedHref = $(el).closest('a[href]').attr('href');
    const linkedImage = absolutize(linkedHref, baseUrl);
    const declaredBestCandidate = bestMediaCandidate([
      $(el).attr('data-full'),
      $(el).attr('data-full-image'),
      $(el).attr('data-fullsrc'),
      $(el).attr('data-file'),
      $(el).attr('data-large'),
      $(el).attr('data-src'),
      $(el).attr('data-original'),
      $(el).attr('data-original-src'),
      $(el).attr('data-lazy-src'),
      $(el).attr('srcset'),
      $(el).attr('data-srcset'),
      /\.(?:jpg|jpeg|png|gif|webp|avif)(?:[?#]|$)/i.test(linkedImage) ? linkedHref : ''
    ]);
    const previewCandidate = bestMediaCandidate([
      $(el).attr('data-thumb'),
      $(el).attr('data-thumbnail'),
      $(el).attr('src')
    ]);
    const src = bestMediaCandidate([declaredBestCandidate, previewCandidate]);
    if (!src) return;
    const url = absolutize(src, baseUrl);
    const thumbnail = absolutize(previewCandidate, baseUrl) || url;
    if (!/^https?:\/\//.test(url)) return;
    const title = $(el).attr('alt') || $(el).attr('title') || `${sourceLabel(sourceId)} image`;
    const width = Number($(el).attr('width') || $(el).attr('data-width')) || 0;
    const height = Number($(el).attr('height') || $(el).attr('data-height')) || 0;
    const card = $(el).closest('article, li, figure, [class*="item"], [class*="card"], [class*="thumb"], [class*="result"]');
    const context = [title, card.text()].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    if (isLikelyUiAsset(url, title, width, height)) return;
    if (!trustedDetailPage && !textMatchesQuery(context, query) && !textMatchesQuery(url, query)) return;
    rows.push(enrichMedia({
      url,
      thumbnail,
      title,
      link: baseUrl,
      width,
      height,
      trustedContext: trustedDetailPage,
      bestDeclared: Boolean(declaredBestCandidate)
    }, query, sourceId, 'image'));
  });
  $('meta[property="og:image"], meta[name="twitter:image"], link[rel="image_src"], video[poster], source[srcset]').each((_, el) => {
    const src = bestMediaCandidate([$(el).attr('content'), $(el).attr('href'), $(el).attr('poster'), $(el).attr('srcset')]);
    const url = absolutize(src, baseUrl);
    const title = $('title').text().trim() || `${sourceLabel(sourceId)} image`;
    if (/^https?:\/\//.test(url) && !isLikelyUiAsset(url, title) && (trustedDetailPage || textMatchesQuery(title, query) || textMatchesQuery(url, query))) {
      rows.push(enrichMedia({ url, thumbnail: url, title, link: baseUrl, trustedContext: trustedDetailPage }, query, sourceId, 'image'));
    }
  });
  if (trustedDetailPage && options.scanEmbeddedUrls !== false) {
    const imageRegex = /https?:\\?\/\\?\/[^"'<>\\\s]+?\.(?:jpg|jpeg|png|gif|webp|avif)(?:\?[^"'<>\\\s]*)?/gi;
    for (const match of String(html || '').matchAll(imageRegex)) {
      const url = absolutize(match[0].replace(/\\\//g, '/'), baseUrl);
      if (/^https?:\/\//.test(url) && !isLikelyUiAsset(url)) {
        rows.push(enrichMedia({ url, thumbnail: url, title: $('title').text().trim() || `${sourceLabel(sourceId)} image`, link: baseUrl, trustedContext: true }, query, sourceId, 'image'));
      }
    }
  }
  return dedupeBy(rows, item => item.url).slice(0, limit);
}

function isLikelyFileHosterUrl(rawUrl) {
  try {
    const host = new URL(String(rawUrl || '')).hostname.replace(/^www\./, '').toLowerCase();
    return ['k2s.cc', 'keep2share.cc', 'filejoker.net', 'tezfiles.com', 'rapidgator.net', 'rg.to', 'nitroflare.com', 'alfafile.net', 'turbobit.net', 'uploaded.net', 'ddownload.com', 'katfile.com', 'mexa.sh', 'fikper.com'].some(domain => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

function extractLinksAsVideos(html, baseUrl, query, sourceId, limit = 20, options = {}) {
  const $ = cheerio.load(html || '');
  const rows = [];
  const trustedDetailPage = Boolean(options.trustedContext);
  const pageOgThumbnail = absolutize($('meta[property="og:image"]').attr('content'), baseUrl);
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    const text = $(el).text().trim();
    const hrefPath = String(href || '').split(/[?#]/, 1)[0];
    if (!href || !/(?:^|\/)(?:watch|video|videos|v|embed|clip|clips|shorts)(?:\/|$)|\/video-[^/]+|\.(?:mp4|webm|m3u8|mov)$/i.test(hrefPath)) return;
    let url;
    try {
      url = new URL(href, baseUrl).toString();
    } catch {
      return;
    }
    if (isLikelyUiAsset(url, text) || isLikelyFileHosterUrl(url)) return;
    const card = $(el).closest('article, li, figure, [class*="item"], [class*="card"], [class*="thumb"], [class*="result"]');
    const context = [text, card.text(), url].filter(Boolean).join(' ').replace(/\s+/g, ' ');
    if (!textMatchesQuery(context, query)) return;
    const posterElement = card.find('img').first();
    const thumbnail = absolutize(bestMediaCandidate([posterElement.attr('data-src'), posterElement.attr('srcset'), posterElement.attr('src')]), baseUrl) || pageOgThumbnail;
    rows.push(enrichMedia({ url, link: url, thumbnail, title: text || `${sourceLabel(sourceId)} video`, duration: 'Ouvrir la source', playback: 'external' }, query, sourceId, 'video'));
  });
  $('video[src], source[src], meta[property="og:video"], meta[property="og:video:url"], meta[name="twitter:player"]').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('content');
    const url = absolutize(src, baseUrl);
    const title = $('title').text().trim() || `${sourceLabel(sourceId)} video`;
    const parentVideo = $(el).is('source') ? $(el).closest('video') : $(el);
    const thumbnail = absolutize(parentVideo.attr('poster') || $('meta[property="og:image"]').attr('content'), baseUrl);
    if (/^https?:\/\//.test(url) && !isLikelyUiAsset(url, title) && !isLikelyFileHosterUrl(url) && (trustedDetailPage || textMatchesQuery(title, query) || textMatchesQuery(url, query))) {
      rows.push(enrichMedia({ url, link: baseUrl, thumbnail, title, duration: 'Media public', trustedContext: trustedDetailPage }, query, sourceId, 'video'));
    }
  });
  const videoRegex = /https?:\\?\/\\?\/[^"'<>\\\s]+?\.(?:mp4|webm|m3u8|mov)(?=[?#"'<>\\\s]|$)(?:\?[^"'<>\\\s]*)?/gi;
  for (const match of String(html || '').matchAll(videoRegex)) {
    const url = absolutize(match[0].replace(/\\\//g, '/'), baseUrl);
    if (/^https?:\/\//.test(url) && !isLikelyUiAsset(url) && !isLikelyFileHosterUrl(url) && (trustedDetailPage || textMatchesQuery(url, query))) {
      rows.push(enrichMedia({ url, link: baseUrl, thumbnail: pageOgThumbnail, title: `${sourceLabel(sourceId)} video`, duration: 'Media public', trustedContext: trustedDetailPage }, query, sourceId, 'video'));
    }
  }
  return dedupeBy(rows, item => item.url).slice(0, limit);
}

function extractStructuredMedia(html, baseUrl, query, sourceId) {
  const $ = cheerio.load(html || '');
  const images = [];
  const videos = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const raw = JSON.parse($(el).text());
      const queue = Array.isArray(raw) ? [...raw] : [raw];
      while (queue.length) {
        const node = queue.shift();
        if (!node || typeof node !== 'object') continue;
        if (Array.isArray(node['@graph'])) queue.push(...node['@graph']);
        const title = node.name || node.headline || $('title').text().trim() || `${sourceLabel(sourceId)} media`;
        const thumbnail = absolutize(Array.isArray(node.thumbnailUrl) ? node.thumbnailUrl[0] : node.thumbnailUrl, baseUrl);
        const imageUrl = absolutize(typeof node.image === 'object' ? (node.image.contentUrl || node.image.url) : (Array.isArray(node.image) ? node.image[0] : node.image), baseUrl);
        const videoUrl = absolutize(node.contentUrl || node.embedUrl, baseUrl);
        const type = String(node['@type'] || '').toLowerCase();
        if (imageUrl && (type.includes('image') || !videoUrl)) {
          images.push(enrichMedia({ url: imageUrl, thumbnail: thumbnail || imageUrl, link: baseUrl, title, width: node.width, height: node.height }, query, sourceId, 'image'));
        }
        if (videoUrl && (type.includes('video') || looksLikeVideo(videoUrl))) {
          videos.push(enrichMedia({ url: videoUrl, thumbnail, link: baseUrl, title, duration: node.duration || 'Media public' }, query, sourceId, 'video'));
        }
      }
    } catch {
      // Invalid JSON-LD is common on legacy pages; HTML extraction remains available.
    }
  });
  return { images, videos };
}

function extractAdapterPageLinks(html, baseUrl, query, sourceId, limit = 20, options = {}) {
  const $ = cheerio.load(html || '');
  const rows = [];
  const needle = normalizeSearchTerm(query);
  $('a[href]').each((_, el) => {
    const rawHref = $(el).attr('href');
    let url = unwrapSearchResultUrl(rawHref, baseUrl);
    if (sourceId === 'phunforum' && /^\/?threads\//i.test(String(rawHref || ''))) {
      url = new URL(`/${String(rawHref).replace(/^\/+/, '')}`, new URL(baseUrl).origin).toString();
    }
    if (!pageMatchesAdapter(url, sourceId)) return;
    const card = $(el).closest('article, li, figure, [class*="item"], [class*="card"], [class*="thumb"], [class*="result"]');
    const context = [$(el).attr('title'), $(el).text(), card.text(), url].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    const matchesQuery = !needle || textMatchesQuery(context, needle);
    if (needle && !options.trustedSearchResults && !matchesQuery) return;
    const nestedImage = $(el).find('img').first();
    const image = nestedImage.length ? nestedImage : card.find('img').first();
    const thumbnail = absolutize(bestMediaCandidate([
      image.attr('data-full'), image.attr('data-large'), image.attr('data-src'), image.attr('data-original'),
      image.attr('data-lazy-src'), image.attr('srcset'), image.attr('data-srcset'), image.attr('src')
    ]), baseUrl);
    rows.push({
      url,
      title: ($(el).attr('title') || $(el).text() || card.text()).replace(/\s+/g, ' ').trim(),
      thumbnail,
      trustedContext: Boolean(options.trustedSearchResults || matchesQuery)
    });
  });
  return dedupeBy(rows, item => item.url).slice(0, limit);
}

function extractMediaFromSourcePage(html, pageUrl, query, sourceId, pageMeta = {}) {
  const $ = cheerio.load(html || '');
  const titleCandidates = [
    $('meta[property="og:title"]').attr('content'),
    $('h1').first().text().replace(/\s+/g, ' ').trim(),
    pageMeta.title,
    $('title').text().trim()
  ].filter(Boolean);
  const pageTitle = titleCandidates.find(value => textMatchesQuery(value, query)) || titleCandidates[0] || `${sourceLabel(sourceId)} media`;
  const adapter = SOURCE_CRAWL_ADAPTERS[sourceId];
  const trustedPage = Boolean(pageMeta.trustedContext) || isTrustedIdentityResultPage(pageUrl, pageTitle, query);
  const pageRelevant = adapter?.publicProfileOnly ? trustedPage : (trustedPage || textMatchesQuery(`${pageTitle} ${pageUrl}`, query));
  if (!pageRelevant) return { images: [], videos: [] };
  const poster = absolutize(bestMediaCandidate([
    $('meta[property="og:image"]').attr('content'),
    $('meta[name="twitter:image"]').attr('content'),
    $('video[poster]').first().attr('poster'),
    pageMeta.thumbnail
  ]), pageUrl);
  const structured = extractStructuredMedia(html, pageUrl, query, sourceId);
  const rawImages = extractImagesFromHtml(html, pageUrl, query, sourceId, 80, { trustedContext: pageRelevant })
    .filter(item => adapterAllowsMediaUrl(sourceId, item.url))
    .filter(item => !/\/(?:logo|icon|avatar|sprite|favicon)[^/]*\.(?:png|jpe?g|webp|gif)/i.test(item.url))
    .filter(item => !/\.(?:svg|ico)(?:[?#]|$)/i.test(item.url))
    .filter(item => {
      try {
        const basename = decodeURIComponent(new URL(item.url).pathname.split('/').at(-1) || '').replace(/\.[a-z0-9]{2,5}$/i, '');
        const brandKeys = [sourceId, sourceLabel(sourceId), ...sourceDomains(sourceId).map(domain => domain.split('.')[0])].map(compactSearchTerm);
        return !brandKeys.includes(compactSearchTerm(basename));
      } catch {
        return true;
      }
    });
  const rawVideos = extractLinksAsVideos(html, pageUrl, query, sourceId, 50, { trustedContext: pageRelevant })
    .filter(item => /\.(?:mp4|webm|m3u8|mov)(?:[?#]|$)/i.test(item.url) || /\/(?:embed|player)\//i.test(item.url))
    .filter(item => !/\/manifest\.(?:mp4|webm)(?:[?#]|$)/i.test(String(item.url || '')));
  const rescore = (item, kind, thumbnail) => {
    const candidate = { ...item, title: pageTitle, link: pageUrl, thumbnail, trustedContext: pageRelevant };
    delete candidate.confidenceScore;
    delete candidate.confidenceLabel;
    delete candidate.matchReasons;
    return enrichMedia(candidate, query, sourceId, kind);
  };
  const images = rawImages.map(item => rescore(item, 'image', item.thumbnail || poster || item.url));
  const videos = rawVideos.map(item => rescore(item, 'video', item.thumbnail || poster || pageMeta.thumbnail));
  const structuredImages = structured.images
    .filter(item => adapterAllowsMediaUrl(sourceId, item.url))
    .map(item => rescore(item, 'image', item.thumbnail || poster || item.url));
  const structuredVideos = structured.videos.map(item => rescore(item, 'video', item.thumbnail || poster || pageMeta.thumbnail));
  const adapterImages = adapter?.media.includes('image') ? [...structuredImages, ...images] : [];
  let adapterVideos = adapter?.media.includes('video') ? dedupeBy([...structuredVideos, ...videos], item => item.url) : [];
  if (adapter?.media.length === 1 && adapter.media[0] === 'video' && adapterVideos.length > 1) {
    adapterVideos = adapterVideos
      .sort((a, b) => {
        const previewPenalty = value => /\/(?:tmb|thumbs?|previews?|trailers?|samples?)\//i.test(String(value?.url || '')) ? 1 : 0;
        return previewPenalty(a) - previewPenalty(b) || mediaUrlQualityScore(b.url) - mediaUrlQualityScore(a.url);
      })
      .slice(0, 1)
      .map(item => ({
        ...item,
        playback: /\/(?:tmb|thumbs?|previews?|trailers?|samples?)\//i.test(String(item.url || '')) ? 'preview' : item.playback
      }));
  }
  const videoOrientedPage = adapter?.media.length === 1 || /\b(?:video|videos|clip|clips|watch)\b/i.test(`${pageTitle} ${pageMeta.title || ''} ${pageUrl}`);
  if (adapter?.media.includes('video') && adapterVideos.length === 0 && videoOrientedPage && poster && pageMatchesAdapter(pageUrl, sourceId) && pageRelevant) {
    adapterVideos.push(enrichMedia({
      url: pageUrl,
      link: pageUrl,
      thumbnail: poster,
      title: pageTitle,
      duration: 'Ouvrir la source',
      playback: 'external',
      trustedContext: true
    }, query, sourceId, 'video'));
  }
  return {
    images: dedupeBy(adapterImages, item => item.url),
    videos: dedupeBy(adapterVideos, item => item.url)
  };
}

function extractSearchResultPages(html, baseUrl, query, sourceId, limit = 20) {
  const $ = cheerio.load(html || '');
  const rows = [];
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    const url = unwrapSearchResultUrl(href, baseUrl);
    if (!/^https?:\/\//.test(url)) return;
    if (!hostMatchesSource(url, sourceId)) return;
    let pathname = '';
    try { pathname = decodeURIComponent(new URL(url).pathname); } catch { return; }
    if (/\/(?:accounts?|legal|about|directory|challenge|explore)(?:\/|$)/i.test(pathname)) return;
    if (!textMatchesQuery(text, query) && !textMatchesQuery(pathname, query)) return;
    const type = looksLikeVideo(url) ? 'video' : 'page';
    rows.push(enrichMedia({ url, link: url, title: text || `${sourceLabel(sourceId)} page publique`, thumbnail: '' }, query, sourceId, type));
  });
  return dedupeBy(rows, item => item.url).slice(0, limit);
}

function extractPublicAccountLinks(html, baseUrl, currentSourceId, limit = 20) {
  const $ = cheerio.load(html || '');
  const accounts = [];
  $('a[href]').each((_, element) => {
    const url = unwrapSearchResultUrl($(element).attr('href'), baseUrl);
    if (!/^https?:\/\//i.test(url)) return;
    const targetSourceId = SOURCE_IDS.find(sourceId => sourceId !== currentSourceId && hostMatchesSource(url, sourceId));
    const targetSource = SOURCE_META[targetSourceId];
    if (!targetSource || !['social', 'identity', 'nsfw'].includes(targetSource.category)) return;
    try {
      const parsed = new URL(url);
      const pathname = decodeURIComponent(parsed.pathname);
      if (/^\/?$/.test(pathname) || /\/(?:search|results?|explore|legal|about|login|signup)(?:\/|$)/i.test(pathname)) return;
      const profileLike = isProfileLikeSourcePage(url, targetSourceId) ||
        /\/(?:add\/|@)[a-z0-9._-]+\/?$/i.test(pathname) ||
        (/^\/@?[a-z0-9._-]+\/?$/i.test(pathname) && ['social', 'identity'].includes(targetSource.category));
      if (profileLike) accounts.push(url);
    } catch {
      // Ignore malformed links embedded by third-party widgets.
    }
  });
  return uniq(accounts).slice(0, limit);
}

function sourceSearchUrls(sourceId, query, options = {}) {
  const catalog = CATALOG_APIS.get(sourceId);
  if (catalog) return [catalog.searchUrl(query)];
  const encoded = encodeURIComponent(query);
  const username = /^@?[a-z0-9._-]+$/i.test(query) ? encodeURIComponent(query.replace(/^@/, '')) : '';
  const slugWords = String(query || '').trim().split(/\s+/).filter(Boolean);
  const dashSlug = encodeURIComponent(slugWords.join('-').toLowerCase());
  const wikiSlug = encodeURIComponent(slugWords.map(word => `${word.charAt(0).toUpperCase()}${word.slice(1)}`).join('_'));
  const safe = options.safe !== false;
  const searxngValue = String(connectionValue('searxng', 'instance', 'SEARXNG_INSTANCE') || '').replace(/\/+$/, '');
  const searxngBase = searxngValue ? (/^https?:\/\//i.test(searxngValue) ? searxngValue : `https://${searxngValue}`) : '';
  const direct = {
    duckduckgo: `https://duckduckgo.com/html/?q=${encoded}`,
    bing: `https://www.bing.com/images/search?q=${encoded}&adlt=${safe ? 'strict' : 'off'}`,
    google: `https://www.google.com/search?tbm=isch&q=${encoded}&safe=${safe ? 'active' : 'off'}`,
    brave: `https://search.brave.com/images?q=${encoded}`,
    flickr: `https://www.flickr.com/search/?text=${encoded}`,
    wikimedia: `https://commons.wikimedia.org/w/index.php?search=${encoded}&title=Special:MediaSearch&type=image`,
    youtube: `https://www.youtube.com/results?search_query=${encoded}`,
    reddit: `https://www.reddit.com/search/?q=${encoded}&type=media`,
    vimeo: `https://vimeo.com/search?q=${encoded}`,
    dailymotion: `https://www.dailymotion.com/search/${encoded}/videos`,
    wikidata: `https://www.wikidata.org/w/index.php?search=${encoded}`,
    tmdb: `https://www.themoviedb.org/search/person?query=${encoded}`,
    openverse: `https://openverse.org/search/image?q=${encoded}`,
    internetarchive: `https://archive.org/search?query=${encoded}`,
    arquivo: `https://arquivo.pt/imagesearch?q=${encoded}`,
    imgur: `https://imgur.com/search?q=${encoded}`,
    peertube: `https://peertube.tv/search?search=${encoded}`,
    commoncrawl: 'https://index.commoncrawl.org/',
    searxng: searxngBase
      ? `${searxngBase}/search?q=${encoded}`
      : 'https://docs.searxng.org/dev/search_api.html',
    odysee: `https://odysee.com/$/search?q=${encoded}`,
    gdelt: `https://api.gdeltproject.org/api/v2/doc/doc?query=${encoded}&mode=ArtList&format=json`,
    podcastindex: `https://podcastindex.org/search?q=${encoded}`,
    pexels: `https://www.pexels.com/search/${encoded}/`,
    giphy: `https://giphy.com/search/${encoded}`,
    bluesky: `https://bsky.app/search?q=${encoded}`,
    mastodon: `https://mastodon.social/search?q=${encoded}`,
    lemmy: `https://lemmy.world/search?q=${encoded}`,
    pixelfed: username ? `https://pixelfed.social/${username}` : `https://pixelfed.social/discover/tags/${encoded}`,
    tumblr: `https://www.tumblr.com/search/${encoded}`,
    twitch: username ? `https://www.twitch.tv/${username}/clips` : `https://www.twitch.tv/search?term=${encoded}`,
    github: `https://github.com/search?q=${encoded}&type=users`,
    musicbrainz: `https://musicbrainz.org/search?query=${encoded}&type=artist&method=indexed`,
    linktree: username ? `https://linktr.ee/${username}` : 'https://linktr.ee/',
    beacons: username ? `https://beacons.ai/${username}` : 'https://beacons.ai/',
    allmylinks: username ? `https://allmylinks.com/${username}` : 'https://allmylinks.com/',
    carrd: username ? `https://${username}.carrd.co/` : 'https://carrd.co/',
    telegram: username ? `https://t.me/s/${username}` : 'https://t.me/',
    instagram: username ? `https://www.instagram.com/${username}/` : 'https://www.instagram.com/',
    facebook: `https://www.facebook.com/search/top?q=${encoded}`,
    tiktok: `https://www.tiktok.com/search?q=${encoded}`,
    x: `https://x.com/search?q=${encoded}&src=typed_query`,
    pinterest: `https://www.pinterest.com/search/pins/?q=${encoded}`,
    snapchat: username ? `https://www.snapchat.com/@${username}` : 'https://www.snapchat.com/',
    threads: username ? `https://www.threads.net/@${username}` : `https://www.threads.net/search?q=${encoded}`,
    freeones: `https://www.freeones.com/search?q=${encoded}`,
    freeonesforum: `https://www.freeones.com/forums/search/?q=${encoded}`,
    babesource: `https://www.babesource.com/search?q=${encoded}`,
    erome: `https://fr.erome.com/search?q=${encoded}`,
    redgifs: `https://www.redgifs.com/browse?query=${encoded}`,
    imagebam: `https://www.imagebam.com/search/${encoded}`,
    imagefap: `https://www.imagefap.com/search/${encoded}`,
    pornpics: `https://www.pornpics.com/?q=${encoded}`,
    babepedia: `https://www.babepedia.com/search/${encoded}`,
    camwhores: `https://www.camwhores.tv/tags/${encoded}/`,
    pornzog: `https://pornzog.com/search/${encoded}`,
    onlyfans: username ? `https://onlyfans.com/${username}` : `https://onlyfans.com/`,
    fansly: username ? `https://fansly.com/${username}` : `https://fansly.com/`,
    mym: username ? `https://mym.fans/${username}` : `https://mym.fans/`,
    xhamster: `https://xhamster.com/search/${encoded}`,
    xvideos: `https://www.xvideos.com/?k=${encoded}`,
    spankbang: `https://spankbang.com/s/${encoded}/`,
    pornhub: `https://www.pornhub.com/video/search?search=${encoded}`,
    youporn: `https://www.youporn.com/search/?query=${encoded}`,
    tube8: `https://www.tube8.com/search.html?q=${encoded}`,
    tnaflix: `https://www.tnaflix.com/search?what=${encoded}`,
    motherless: `https://motherless.com/term/${encoded}`,
    eporner: `https://www.eporner.com/search/${encoded}/`,
    xnxx: `https://www.xnxx.com/search/${encoded}/0`,
    hqporner: `https://hqporner.com/?q=${encoded}`,
    nuvid: `https://www.nuvid.com/search/videos/${encoded}`,
    drtuber: `https://www.drtuber.com/search/videos/${encoded}`,
    pornone: `https://pornone.com/search/?q=${encoded}`,
    youjizz: `https://www.youjizz.com/search/${encoded}-1.html`,
    phunforum: `https://forum.phun.org/search/search?keywords=${encoded}&title_only=1`,
    planetsuzy: `https://www.planetsuzy.org/search.php?query=${encoded}`,
    bellazon: `https://www.bellazon.com/main/search/?q=${encoded}&type=forums_topic&quick=1`,
    stashdb: `https://stashdb.org/search?query=${encoded}`,
    iafd: `https://www.iafd.com/results.asp?searchtype=comprehensive&searchstring=${encoded}`,
    adultdatabase: `https://adultdatabase.com/search?q=${encoded}`,
    theporndb: `https://theporndb.net/search?q=${encoded}`,
    coomer: `https://site1.coomer.com.co/artists?q=${encoded}`,
    fancentro: username ? `https://fancentro.com/${username}` : `https://fancentro.com/search?q=${encoded}`,
    loyalfans: username ? `https://www.loyalfans.com/${username}` : `https://www.loyalfans.com/search?q=${encoded}`,
    manyvids: `https://www.manyvids.com/Search/${encoded}/`,
    clips4sale: `https://www.clips4sale.com/clips/search/${encoded}`,
    lpsg: `https://www.lpsg.com/search/?q=${encoded}&t=post`,
    adultdvdtalk: `https://forum.adultdvdtalk.com/search?q=${encoded}`,
    fanvue: username ? [`https://www.fanvue.com/${username}`, `https://www.fanvue.com/search?q=${encoded}`] : `https://www.fanvue.com/search?q=${encoded}`,
    chaturbate: username ? [`https://chaturbate.com/${username}/`, `https://chaturbate.com/tags/${encoded}/`] : `https://chaturbate.com/tags/${encoded}/`,
    stripchat: username ? [`https://stripchat.com/${username}`, `https://stripchat.com/search?query=${encoded}`] : `https://stripchat.com/search?query=${encoded}`,
    camsoda: username ? [`https://www.camsoda.com/${username}`, `https://www.camsoda.com/search?query=${encoded}`] : `https://www.camsoda.com/search?query=${encoded}`,
    livejasmin: username ? [`https://www.livejasmin.com/en/chat/${username}`, `https://www.livejasmin.com/en/search?query=${encoded}`] : `https://www.livejasmin.com/en/search?query=${encoded}`,
    indexxx: `https://www.indexxx.com/m/${dashSlug}/`,
    boobpedia: `https://www.boobpedia.com/boobs/${wikiSlug}`,
    gelbooru: `https://gelbooru.com/index.php?page=post&s=list&tags=${encoded}`,
    danbooru: `https://danbooru.donmai.us/posts?tags=${encoded}`,
    wikipedia: `https://en.wikipedia.org/w/index.php?search=${encoded}`,
    tvmaze: `https://www.tvmaze.com/search?q=${encoded}`,
    openlibrary: `https://openlibrary.org/search/authors?q=${encoded}`,
    nasalibrary: `https://images.nasa.gov/search?q=${encoded}`,
    loc: `https://www.loc.gov/photos/?q=${encoded}`,
    metmuseum: `https://www.metmuseum.org/art/collection/search?q=${encoded}`,
    safebooru: `https://safebooru.org/index.php?page=post&s=list&tags=${encoded}`,
    yandere: `https://yande.re/post?tags=${encoded}`,
    konachan: `https://konachan.com/post?tags=${encoded}`,
    yandex: `https://yandex.com/images/search?text=${encoded}&family=${safe ? 'yes' : 'no'}`,
    bingvideos: `https://www.bing.com/videos/search?q=${encoded}&adlt=${safe ? 'strict' : 'off'}`,
    civitai: `https://civitai.com/search/models?query=${encoded}`,
    redtube: `https://www.redtube.com/?search=${encoded}`,
    e621: `https://e621.net/posts?tags=${encoded}`,
    porntrex: `https://www.porntrex.com/search/${dashSlug}/`,
    clevelandart: `https://www.clevelandart.org/art/collection/search?search=${encoded}`,
    vam: `https://collections.vam.ac.uk/search/?q=${encoded}`,
    itunes: `https://music.apple.com/search?term=${encoded}`,
    deezer: `https://www.deezer.com/search/${encoded}`,
    inaturalist: `https://www.inaturalist.org/observations?q=${encoded}`,
    derpibooru: `https://derpibooru.org/search?q=${encoded}`,
    kitsu: `https://kitsu.app/explore/anime?text=${encoded}`,
    anilist: `https://anilist.co/search/staff?search=${encoded}`,
    gbif: `https://www.gbif.org/occurrence/search?q=${encoded}`,
    spaceflightnews: `https://spaceflightnewsapi.net/`
  };
  const configuredDirect = direct[sourceId] || `https://${sourceDomain(sourceId)}/search/${encoded}`;
  const urls = Array.isArray(configuredDirect) ? [...configuredDirect] : [configuredDirect];
  if (NSFW_SOURCES.has(sourceId) || ['social', 'identity'].includes(SOURCE_META[sourceId]?.category) || sourceId === 'vimeo') {
    const domain = sourceDomain(sourceId);
    urls.push(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(`${query} site:${domain}`)}`);
    urls.push(`https://www.bing.com/search?q=${encodeURIComponent(`${query} site:${domain}`)}`);
    if (connectionValue('brave', 'apiKey', 'BRAVE_API_KEY')) {
      urls.push(`https://search.brave.com/search?q=${encodeURIComponent(`${query} site:${domain}`)}`);
    }
  }
  return uniq(urls);
}

function parseEpornerApiResults(payload, query, limit = 20) {
  const rows = Array.isArray(payload?.videos) ? payload.videos : [];
  const videos = rows.flatMap(entry => {
    const title = String(entry?.title || '').trim();
    const description = String(entry?.keywords || '').trim();
    const pageUrl = String(entry?.url || '').trim();
    if (!pageUrl || !textMatchesQuery(`${title} ${description} ${pageUrl}`, query)) return [];
    const thumbnails = [entry?.default_thumb, ...(Array.isArray(entry?.thumbs) ? entry.thumbs : [])]
      .filter(thumb => thumb?.src)
      .sort((a, b) => (Number(b.width) * Number(b.height)) - (Number(a.width) * Number(a.height)));
    const bestThumb = thumbnails[0] || {};
    return [enrichMedia({
      url: pageUrl,
      link: pageUrl,
      embedUrl: entry?.embed || '',
      thumbnail: bestThumb.src || '',
      title: title || 'Eporner video',
      description,
      duration: formatDuration(entry?.length_sec),
      width: Number(bestThumb.width) || 0,
      height: Number(bestThumb.height) || 0,
      playback: entry?.embed ? 'embed' : 'external',
      providerVideoId: entry?.id || '',
      apiAdapter: 'eporner-v2'
    }, query, 'eporner', 'video')];
  });
  return dedupeBestMedia(videos).slice(0, Math.max(1, Math.min(Number(limit) || 20, 40)));
}

async function scrapeEpornerApi(query, options = {}) {
  const limit = Math.max(1, Math.min(Number(options.videoLimit) || 20, 40));
  const params = new URLSearchParams({
    query,
    per_page: String(limit),
    page: '1',
    thumbsize: 'big',
    order: 'latest',
    lq: '1',
    format: 'json'
  });
  const endpoint = `https://www.eporner.com/api/v2/video/search/?${params}`;
  const payload = await fetchText(endpoint, { timeout: options.timeout || 14000 });
  const parsed = typeof payload === 'string' ? JSON.parse(payload) : payload;
  return {
    endpoint,
    totalAvailable: Number(parsed?.total_count) || 0,
    videos: parseEpornerApiResults(parsed, query, limit)
  };
}

async function scrapeNsfwSource(sourceId, query, options = {}) {
  const adapter = SOURCE_CRAWL_ADAPTERS[sourceId];
  const images = [];
  const videos = [];
  const discoveredPages = [];
  const accountLinks = [];
  const transportIdentityAliases = [];
  const notes = [];
  let searchUrls = sourceSearchUrls(sourceId, query, options);
  let directReachable = false;
  let fallbackReachable = false;
  let successfulRequests = 0;
  let blockedResponses = 0;
  let rateLimitedResponses = 0;

  if (adapter.transport === 'public-forum-form') {
    try {
      const forumPage = await fetchPublicForumSearchPage(sourceId, query, options);
      notes.push(`${new URL(forumPage.finalUrl).hostname}: formulaire public HTTP ${forumPage.statusCode}`);
      if (forumPage.statusCode === 429) rateLimitedResponses += 1;
      if ([401, 403, 451].includes(forumPage.statusCode)) blockedResponses += 1;
      if (forumPage.statusCode < 400) {
        successfulRequests += 1;
        directReachable = true;
        discoveredPages.push(...extractAdapterPageLinks(forumPage.html, forumPage.finalUrl, query, sourceId, 24));
      }
    } catch (error) {
      notes.push(`formulaire public: ${error.code || error.message}`);
      if (error.status === 429) rateLimitedResponses += 1;
      if ([401, 403, 451].includes(error.status)) blockedResponses += 1;
    }
    searchUrls = searchUrls.slice(1);
  }

  if (adapter.transport === 'eporner-api-v2') {
    try {
      const apiResult = await scrapeEpornerApi(query, options);
      if (apiResult.videos.length) {
        return {
          images: [],
          videos: apiResult.videos,
          status: {
            success: true,
            available: true,
            directReachable: true,
            fallbackUsed: false,
            adapter: 'eporner-api-v2',
            note: `${apiResult.videos.length} videos via API publique Eporner (${apiResult.totalAvailable} correspondances annoncees)`,
            imagesCount: 0,
            videosCount: apiResult.videos.length,
            pagesDiscovered: apiResult.videos.length,
            pagesCrawled: 0,
            pages: apiResult.videos.map(item => item.link).slice(0, 10),
            accounts: [],
            zeroReason: ''
          }
        };
      }
      notes.push(`api.eporner.com: 0 resultat sur ${apiResult.totalAvailable}`);
      directReachable = true;
      successfulRequests += 1;
    } catch (error) {
      notes.push(`api.eporner.com: ${error.code || error.message}`);
      if (error.status === 429) rateLimitedResponses += 1;
      if ([401, 403, 451].includes(error.status)) blockedResponses += 1;
    }
  }

  if (adapter.transport === 'redgifs-api-v2') {
    try {
      const apiResult = await runRedgifsApi(query, options, {
        fetchText,
        enrichMedia,
        dedupeBestMedia,
        formatDuration
      });
      if (apiResult.videos.length) {
        return {
          images: [],
          videos: apiResult.videos,
          status: {
            success: true,
            available: true,
            directReachable: true,
            fallbackUsed: false,
            adapter: 'redgifs-api-v2',
            note: `${apiResult.videos.length} videos via API publique RedGIFs (${apiResult.totalAvailable} correspondances annoncees)`,
            imagesCount: 0,
            videosCount: apiResult.videos.length,
            pagesDiscovered: apiResult.videos.length,
            pagesCrawled: 0,
            pages: apiResult.videos.map(item => item.link).slice(0, 10),
            accounts: apiResult.accounts || [],
            identityAliases: apiResult.aliases || [],
            zeroReason: ''
          }
        };
      }
      notes.push(`api.redgifs.com: 0 resultat correspondant`);
      directReachable = true;
      successfulRequests += 1;
    } catch (error) {
      notes.push(`api.redgifs.com: ${error.code || error.message}`);
      if (error.status === 429) rateLimitedResponses += 1;
      if ([401, 403, 451].includes(error.status)) blockedResponses += 1;
    }
  }

  if (adapter.transport === 'coomer-profile-api-v1') {
    try {
      const apiResult = await resolveCoomerPublicProfile(query, options, { fetchText });
      successfulRequests += apiResult.successfulRequests;
      blockedResponses += apiResult.blockedResponses;
      rateLimitedResponses += apiResult.rateLimitedResponses;
      directReachable = apiResult.successfulRequests > 0;
      discoveredPages.push(...apiResult.identity.accounts.map(url => ({ url, title: `${sourceLabel(sourceId)} ${query}` })));
      accountLinks.push(...apiResult.identity.accounts);
      transportIdentityAliases.push(...apiResult.identity.aliases);
      notes.push(...apiResult.notes.map(note => `api Coomer: ${note}`));
    } catch (error) {
      notes.push(`api Coomer: ${error.status ? `HTTP ${error.status}` : error.message}`);
      if (error.status === 429) rateLimitedResponses += 1;
      if ([401, 403, 451].includes(error.status)) blockedResponses += 1;
    }
    searchUrls = searchUrls.slice(1);
  }

  for (const searchUrl of searchUrls) {
    try {
      const page = await fetchPage(searchUrl, { timeout: options.timeout || 14000 });
      const searchHost = new URL(searchUrl).hostname;
      notes.push(`${searchHost}: HTTP ${page.statusCode}`);
      if (page.statusCode === 429) rateLimitedResponses += 1;
      if ([401, 403, 451].includes(page.statusCode)) blockedResponses += 1;
      if (page.statusCode >= 400) continue;
      successfulRequests += 1;
      const directTransport = hostMatchesSource(page.finalUrl, sourceId);
      if (directTransport) directReachable = true;
      else fallbackReachable = true;

      const pageLinks = extractAdapterPageLinks(page.html, page.finalUrl, query, sourceId, 24, {
        trustedSearchResults: directTransport && Boolean(adapter.trustSearchResults)
      });
      discoveredPages.push(...pageLinks);

      if (pageMatchesAdapter(page.finalUrl, sourceId)) {
        if (isProfileLikeSourcePage(page.finalUrl, sourceId)) accountLinks.push(page.finalUrl);
        const directMedia = extractMediaFromSourcePage(page.html, page.finalUrl, query, sourceId, {
          title: `${sourceLabel(sourceId)} recherche ${query}`
        });
        images.push(...directMedia.images);
        videos.push(...directMedia.videos);
        accountLinks.push(...extractPublicAccountLinks(page.html, page.finalUrl, sourceId));
      }
    } catch (error) {
      notes.push(`${new URL(searchUrl).hostname}: ${error.code || error.message}`);
      if (error.status === 429) rateLimitedResponses += 1;
      if ([401, 403, 451].includes(error.status)) blockedResponses += 1;
    }
  }

  const rankedPages = dedupeBy(discoveredPages, item => item.url)
    .sort((left, right) => {
      const leftMatch = textMatchesQuery(`${left.title || ''} ${left.url || ''}`, query) ? 1 : 0;
      const rightMatch = textMatchesQuery(`${right.title || ''} ${right.url || ''}`, query) ? 1 : 0;
      return rightMatch - leftMatch;
    });
  const uniquePages = rankedPages.slice(0, adapter.crawlLimit || 6);
  let crawled = 0;
  for (const pageMeta of uniquePages) {
    try {
      const page = await fetchPage(pageMeta.url, { timeout: options.timeout || 14000 });
      if (page.statusCode >= 400 || !hostMatchesSource(page.finalUrl, sourceId)) {
        notes.push(`detail ${new URL(pageMeta.url).hostname}: HTTP ${page.statusCode}`);
        continue;
      }
      const media = extractMediaFromSourcePage(page.html, page.finalUrl, query, sourceId, pageMeta);
      if (isProfileLikeSourcePage(page.finalUrl, sourceId)) accountLinks.push(page.finalUrl);
      images.push(...media.images);
      videos.push(...media.videos);
      accountLinks.push(...extractPublicAccountLinks(page.html, page.finalUrl, sourceId));
      crawled += 1;
    } catch (error) {
      notes.push(`detail: ${error.message}`);
    }
  }

  let indexedFallbackCount = 0;
  if (images.length + videos.length === 0 && (!directReachable || uniquePages.length === 0)) {
    try {
      const indexed = await scrapeIndexedMediaFallback(sourceId, query, options);
      images.push(...indexed.images);
      videos.push(...indexed.videos);
      if (indexed.accounts?.length) accountLinks.push(...indexed.accounts);
      indexedFallbackCount = indexed.images.length + indexed.videos.length;
      fallbackReachable = fallbackReachable || indexed.httpStatus < 400;
      const engineLabel = indexed.enginesUsed?.length ? indexed.enginesUsed.join('+') : 'bing.com/images';
      notes.push(`${engineLabel}: HTTP ${indexed.httpStatus}; ${indexedFallbackCount} media indexe`);
    } catch (error) {
      notes.push(`bing.com/images: ${error.code || error.message}`);
    }
  }

  const imageLimit = options.imageLimit || 35;
  const videoLimit = options.videoLimit || 20;
  const uniqueImages = dedupeBestMedia(images).slice(0, imageLimit);
  const uniqueVideos = dedupeBestMedia(videos).slice(0, videoLimit);
  const total = uniqueImages.length + uniqueVideos.length;
  const accounts = uniq([
    ...uniquePages.filter(item => isProfileLikeSourcePage(item.url, sourceId)).map(item => item.url),
    ...accountLinks
  ]).slice(0, 20);
  const inferredIdentityAliases = inferProfileIdentityAliases(query, [...uniqueImages, ...uniqueVideos], accounts);
  const identityAliases = adapter.transport === 'coomer-profile-api-v1'
    ? mergeIdentityEvidence(query, transportIdentityAliases, {})
    : inferredIdentityAliases;
  const zeroReason = total
    ? ''
    : (adapter.transport === 'coomer-profile-api-v1' && accounts.length
        ? 'identity_metadata_only'
    : (uniquePages.length
        ? 'detail_pages_without_public_media'
        : (rateLimitedResponses
            ? 'rate_limited'
            : (blockedResponses && !directReachable
                ? 'access_blocked'
                : (!successfulRequests ? 'source_unreachable' : 'no_matching_public_pages')))));
  const profileNote = adapter.publicProfileOnly ? '; profils publics uniquement' : '';
  return {
    images: uniqueImages,
    videos: uniqueVideos,
    status: {
      success: successfulRequests > 0,
      available: successfulRequests > 0,
      directReachable,
      fallbackUsed: indexedFallbackCount > 0 || (!directReachable && fallbackReachable),
      adapter: adapter.transport || 'source-crawl',
      note: `${uniquePages.length} pages correspondantes; ${crawled} ouvertes; ${notes.join('; ')}${profileNote}`,
      imagesCount: uniqueImages.length,
      videosCount: uniqueVideos.length,
      pagesDiscovered: uniquePages.length,
      pagesCrawled: crawled,
      attemptedUrls: searchUrls.length + (adapter.transport === 'public-forum-form' ? 1 : 0),
      blockedResponses,
      rateLimitedResponses,
      indexedFallbackCount,
      pages: uniquePages.map(item => item.url).slice(0, 10),
      accounts,
      identityAliases,
      zeroReason
    }
  };
}

function cleanupConnectionSessions() {
  const cutoff = Date.now() - SESSION_CONNECTION_TTL_MS;
  [...SESSION_CONNECTIONS.entries()].forEach(([sessionId, session]) => {
    if (Number(session.updatedAt || 0) < cutoff) SESSION_CONNECTIONS.delete(sessionId);
  });
  if (SESSION_CONNECTIONS.size <= MAX_CONNECTION_SESSIONS) return;
  [...SESSION_CONNECTIONS.entries()]
    .sort((left, right) => Number(left[1].updatedAt || 0) - Number(right[1].updatedAt || 0))
    .slice(0, SESSION_CONNECTIONS.size - MAX_CONNECTION_SESSIONS)
    .forEach(([sessionId]) => SESSION_CONNECTIONS.delete(sessionId));
}

function currentConnectionSession(create = false) {
  cleanupConnectionSessions();
  const sessionId = SESSION_CONTEXT.getStore()?.sessionId;
  if (!sessionId) return null;
  let session = SESSION_CONNECTIONS.get(sessionId);
  if (!session && create) {
    session = { updatedAt: Date.now(), providers: new Map() };
    SESSION_CONNECTIONS.set(sessionId, session);
  }
  if (session) session.updatedAt = Date.now();
  return session;
}

function connectionValue(provider, field, envName, fallback = '') {
  return currentConnectionSession()?.providers.get(provider)?.[field] || process.env[envName] || fallback;
}

function buildGoogleCseUrl(query, options = {}, apiKey = '', cx = DEFAULT_GOOGLE_CX) {
  const params = new URLSearchParams({
    searchType: 'image',
    num: String(Math.max(1, Math.min(Number(options.imageLimit) || 10, 10))),
    q: String(query || '').trim(),
    key: String(apiKey || '').trim(),
    cx: String(cx || DEFAULT_GOOGLE_CX).trim(),
    safe: options.safe === false ? 'off' : 'active'
  });
  return `https://www.googleapis.com/customsearch/v1?${params.toString()}`;
}

function formatDuration(seconds) {
  const total = Number(seconds) || 0;
  if (!total) return 'Duree inconnue';
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(Math.floor(total % 60)).padStart(2, '0')}`;
}

function parseBingImageResults(html, query, limit = 35) {
  const $ = cheerio.load(html || '');
  const rows = [];
  $('[m]').each((_, element) => {
    let raw;
    try { raw = JSON.parse($(element).attr('m')); } catch { return; }
    const url = raw.murl || raw.imgurl;
    const link = raw.purl || raw.surl;
    const thumbnail = raw.turl || url;
    const title = raw.t || raw.title || $(element).attr('aria-label') || '';
    if (!url || !link || !textMatchesQuery(`${title} ${link} ${url}`, query)) return;
    if (isLikelyUiAsset(url, title)) return;
    rows.push(enrichMedia({ url, thumbnail, link, title: title || query, width: raw.w, height: raw.h, bestDeclared: true }, query, 'bing', 'image'));
  });
  return dedupeBy(rows, item => item.url).slice(0, limit);
}

function bingAsyncImageUrl(query, options = {}, limit = 35) {
  const count = Math.max(1, Math.min(Number(limit) || 35, 35));
  const params = new URLSearchParams({
    q: String(query || '').trim(),
    first: '0',
    count: String(count),
    relp: String(count),
    scenario: 'ImageBasicHover',
    datsrc: 'N_I',
    layout: 'RowBased_Landscape',
    mmasync: '1',
    SFX: '1',
    adlt: options.safe === false ? 'off' : 'strict'
  });
  return `https://www.bing.com/images/async?${params.toString()}`;
}

async function fetchBingImageSearch(fetchQuery, matchQuery, options = {}, limit = 35) {
  const primary = await fetchPage(sourceSearchUrls('bing', fetchQuery, options)[0], {
    timeout: Math.min(Number(options.timeout) || 12000, 15000)
  });
  let images = parseBingImageResults(primary.html, matchQuery, limit);
  let asyncStatus = 0;
  let asyncUsed = false;
  if (!images.length) {
    try {
      const asyncPage = await fetchPage(bingAsyncImageUrl(fetchQuery, options, limit), {
        timeout: Math.min(Number(options.timeout) || 12000, 15000),
        headers: { referer: primary.finalUrl }
      });
      asyncStatus = asyncPage.statusCode;
      images = parseBingImageResults(asyncPage.html, matchQuery, limit);
      asyncUsed = images.length > 0;
    } catch {
      // The regular HTML and web-result fallbacks remain available.
    }
  }
  return { images, statusCode: primary.statusCode, asyncStatus, asyncUsed };
}

async function scrapeIndexedMediaFallback(sourceId, query, options = {}) {
  const adapter = SOURCE_CRAWL_ADAPTERS[sourceId];
  const sourceMeta = SOURCE_META[sourceId];
  const supportsVideo = Boolean(adapter?.media?.includes('video') || sourceMeta?.supports?.includes('video'));
  const supportsImage = Boolean(!adapter?.media?.length || adapter.media.includes('image') || sourceMeta?.supports?.includes('image'));
  const domain = sourceDomain(sourceId);
  const limit = Math.max(1, Math.min(Number(options.imageLimit || 5), 10));
  const videoLimit = Math.max(1, Math.min(Number(options.videoLimit || 5), 10));
  const scopedQuery = `${query} site:${domain}`;
  const images = [];
  const videos = [];
  const accounts = [];
  let httpStatus = 200;
  let asyncUsed = false;
  const enginesUsed = [];

  try {
    const search = await fetchBingImageSearch(scopedQuery, query, options, limit * 3);
    httpStatus = search.statusCode;
    asyncUsed = search.asyncUsed;
    if (search.statusCode < 400) {
      const rows = search.images.filter(item => hostMatchesSource(item.link, sourceId));
      if (rows.length) enginesUsed.push('bing-images');
      for (const row of rows) {
        const videoPage = supportsVideo && (!supportsImage || looksLikeVideo(row.link));
        if (videoPage) {
          videos.push(enrichMedia({
            url: row.link,
            link: row.link,
            thumbnail: row.thumbnail || row.url,
            title: row.title,
            duration: 'Ouvrir la source',
            playback: 'external',
            indexedFallback: true
          }, query, sourceId, 'video'));
        } else {
          images.push(enrichMedia({
            url: row.url,
            link: row.link,
            thumbnail: row.thumbnail || row.url,
            title: row.title,
            width: row.width,
            height: row.height,
            indexedFallback: true
          }, query, sourceId, 'image'));
        }
      }
    }
  } catch {
    // Continue with secondary engines below.
  }

  if (supportsVideo && videos.length < videoLimit) {
    try {
      const vidSearch = await fetchBingVideoSearch(scopedQuery, query, options, videoLimit * 3, fetchPage);
      const matchedVideos = (vidSearch.media || []).filter(item => hostMatchesSource(item.url, sourceId));
      if (matchedVideos.length) enginesUsed.push('bing-videos');
      for (const item of matchedVideos) {
        if (item.accountUrl) accounts.push(item.accountUrl);
        videos.push(enrichMedia({ ...item, indexedFallback: true }, query, sourceId, 'video'));
      }
    } catch {
      // Optional secondary video engine.
    }
  }

  if (supportsImage && images.length === 0) {
    try {
      const yandexSearch = await fetchYandexImageSearch(scopedQuery, query, options, limit * 2, fetchPage);
      const matchedImages = (yandexSearch.media || []).filter(item => hostMatchesSource(item.link, sourceId));
      if (matchedImages.length) enginesUsed.push('yandex-images');
      for (const item of matchedImages) {
        images.push(enrichMedia({ ...item, indexedFallback: true }, query, sourceId, 'image'));
      }
    } catch {
      // Optional secondary image engine.
    }
  }

  return {
    images: dedupeBestMedia(images).slice(0, limit),
    videos: dedupeBestMedia(videos).slice(0, videoLimit),
    accounts: uniq(accounts),
    enginesUsed,
    httpStatus,
    asyncUsed
  };
}

function parseYoutubeResults(html, query, limit = 20) {
  const rows = [];
  const seen = new Set();
  const idRegex = /"videoId":"([A-Za-z0-9_-]{11})"/g;
  for (const match of String(html || '').matchAll(idRegex)) {
    const id = match[1];
    if (seen.has(id)) continue;
    const context = String(html).slice(match.index, match.index + 1800);
    const titleMatch = context.match(/"title":\{"runs":\[\{"text":"((?:\\.|[^"\\])+)"/);
    let title = '';
    try { title = titleMatch ? JSON.parse(`"${titleMatch[1]}"`) : ''; } catch { title = ''; }
    if (!title || !textMatchesQuery(title, query)) continue;
    seen.add(id);
    const link = `https://www.youtube.com/watch?v=${id}`;
    rows.push(enrichMedia({
      url: link,
      link,
      embedUrl: `https://www.youtube.com/embed/${id}`,
      thumbnail: `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`,
      title,
      duration: 'YouTube'
    }, query, 'youtube', 'video'));
    if (rows.length >= limit) break;
  }
  return rows;
}

function parseDuckDuckGoWebResults(html, query, limit = 8) {
  const $ = cheerio.load(html || '');
  const rows = [];
  $('.result, .web-result').each((_, element) => {
    const anchor = $(element).find('a.result__a, a[href]').first();
    const url = unwrapSearchResultUrl(anchor.attr('href'), 'https://html.duckduckgo.com/html/');
    const title = anchor.text().replace(/\s+/g, ' ').trim();
    const snippet = $(element).find('.result__snippet').text().replace(/\s+/g, ' ').trim();
    const image = $(element).find('img').first();
    const thumbnail = absolutize(bestMediaCandidate([image.attr('data-src'), image.attr('src')]), 'https://html.duckduckgo.com/html/');
    if (!/^https?:\/\//i.test(url) || isSearchPageUrl(url)) return;
    if (!textMatchesQuery(`${title} ${snippet} ${url}`, query)) return;
    rows.push({ url, title: title || query, snippet, thumbnail: looksLikeImage(thumbnail) && !isLikelyUiAsset(thumbnail) ? thumbnail : '' });
  });
  return dedupeBy(rows, row => row.url).slice(0, limit);
}

function parseBingWebResults(html, query, limit = 8) {
  const $ = cheerio.load(html || '');
  const rows = [];
  $('.b_algo, .b_ans').each((_, element) => {
    const anchor = $(element).find('h2 a[href], a[href]').first();
    const url = unwrapSearchResultUrl(anchor.attr('href'), 'https://www.bing.com/search');
    const title = anchor.text().replace(/\s+/g, ' ').trim();
    const snippet = $(element).find('.b_caption p, p').first().text().replace(/\s+/g, ' ').trim();
    const image = $(element).find('img').first();
    const thumbnail = absolutize(bestMediaCandidate([image.attr('data-src'), image.attr('src')]), 'https://www.bing.com/search');
    if (!/^https?:\/\//i.test(url) || isSearchPageUrl(url)) return;
    if (!textMatchesQuery(`${title} ${snippet} ${url}`, query)) return;
    rows.push({ url, title: title || query, snippet, thumbnail: looksLikeImage(thumbnail) && !isLikelyUiAsset(thumbnail) ? thumbnail : '' });
  });
  return dedupeBy(rows, row => row.url).slice(0, limit);
}

function discoveredVideoPageCandidates(pages, query, sourceId) {
  return (pages || []).filter(result => looksLikeVideo(result.url)).map(result => enrichMedia({
    url: result.url,
    link: result.url,
    thumbnail: result.thumbnail || '',
    title: result.title || query,
    description: result.snippet || '',
    duration: 'Ouvrir la source',
    playback: 'external'
  }, query, sourceId, 'video'));
}

function isTrustedIdentityResultPage(rawUrl, pageTitle, query) {
  const queryKey = compactSearchTerm(query);
  if (!queryKey) return false;
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const lastSegment = compactSearchTerm(segments.at(-1) || '');
    const identityPath = /\/(?:tags?|users?|profiles?|models?|creators?|channels?|members?)(?:\/|$)/i.test(parsed.pathname);
    const exactProfilePath = segments.length === 1 && lastSegment === queryKey;
    const queryInPath = compactSearchTerm(parsed.pathname).includes(queryKey);
    const queryInTitle = compactSearchTerm(pageTitle).includes(queryKey);
    return (identityPath && queryInPath) || (exactProfilePath && queryInTitle);
  } catch {
    return false;
  }
}

async function crawlWebResultPages(pages, query, sourceId, options = {}) {
  const imageLimit = options.imageLimit || 35;
  const videoLimit = options.videoLimit || 20;
  const images = [];
  const videos = [];
  let crawled = 0;
  for (const result of pages) {
    try {
      const page = await fetchPage(result.url, { timeout: Math.min(Number(options.timeout) || 12000, 15000) });
      if (page.statusCode >= 400 || isSearchPageUrl(page.finalUrl)) continue;
      const $ = cheerio.load(page.html || '');
      const pageTitle = $('title').text().replace(/\s+/g, ' ').trim();
      if (!textMatchesQuery(`${result.title} ${result.snippet} ${pageTitle} ${page.finalUrl}`, query)) continue;
      const trustedIdentityPage = isTrustedIdentityResultPage(page.finalUrl, pageTitle, query);
      images.push(...extractImagesFromHtml(page.html, page.finalUrl, query, sourceId, imageLimit, { trustedContext: trustedIdentityPage, scanEmbeddedUrls: false }));
      videos.push(...extractLinksAsVideos(page.html, page.finalUrl, query, sourceId, videoLimit, { trustedContext: trustedIdentityPage }));
      if (looksLikeVideo(page.finalUrl)) {
        const poster = absolutize(bestMediaCandidate([
          $('meta[property="og:image"]').attr('content'),
          $('meta[name="twitter:image"]').attr('content'),
          $('video[poster]').first().attr('poster')
        ]), page.finalUrl);
        videos.push(enrichMedia({
          url: page.finalUrl,
          link: page.finalUrl,
          thumbnail: looksLikeImage(poster) ? poster : '',
          title: result.title || pageTitle || query,
          duration: 'Ouvrir la source'
        }, query, sourceId, 'video'));
      }
      crawled += 1;
    } catch {
      // A single blocked result must not suppress the other public pages.
    }
  }
  return {
    images: dedupeBestMedia(images).slice(0, imageLimit),
    videos: dedupeBestMedia(videos).slice(0, videoLimit),
    pagesDiscovered: pages.length,
    pagesCrawled: crawled
  };
}

async function scrapeDuckDuckGoHtmlFallback(query, options = {}) {
  const htmlSearch = await fetchPage(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    timeout: Math.min(Number(options.timeout) || 12000, 15000)
  });
  const pages = parseDuckDuckGoWebResults(htmlSearch.html, query, options.riskMode === 'cautious' ? 3 : 5);
  const crawled = await crawlWebResultPages(pages, query, 'duckduckgo', options);
  crawled.videos = dedupeBestMedia([...crawled.videos, ...discoveredVideoPageCandidates(pages, query, 'duckduckgo')]).slice(0, options.videoLimit || 20);
  return { ...crawled, httpStatus: htmlSearch.statusCode, pageSamples: pages.slice(0, 5).map(page => page.url) };
}

async function scrapeBingHtmlFallback(query, options = {}) {
  const safe = options.safe !== false;
  const htmlSearch = await fetchPage(`https://www.bing.com/search?q=${encodeURIComponent(query)}&adlt=${safe ? 'strict' : 'off'}`, {
    timeout: Math.min(Number(options.timeout) || 12000, 15000)
  });
  const pages = parseBingWebResults(htmlSearch.html, query, options.riskMode === 'cautious' ? 3 : 5);
  const crawled = await crawlWebResultPages(pages, query, 'bing', options);
  crawled.videos = dedupeBestMedia([...crawled.videos, ...discoveredVideoPageCandidates(pages, query, 'bing')]).slice(0, options.videoLimit || 20);
  return { ...crawled, httpStatus: htmlSearch.statusCode, pageSamples: pages.slice(0, 5).map(page => page.url) };
}

async function discoverArchivePages(query, limit = 4) {
  const pages = [];
  try {
    const bing = await fetchPage(`https://www.bing.com/search?q=${encodeURIComponent(query)}&adlt=off`, { timeout: 10000 });
    pages.push(...parseBingWebResults(bing.html, query, limit));
  } catch {
    // The DuckDuckGo fallback below can still discover archive candidates.
  }
  if (pages.length < limit) {
    try {
      const duck = await fetchPage(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, { timeout: 10000 });
      pages.push(...parseDuckDuckGoWebResults(duck.html, query, limit));
    } catch {
      // Return the candidates already discovered by Bing.
    }
  }
  return dedupeBy(pages.filter(page => isSafeHttpUrl(page.url) && !isSearchPageUrl(page.url)), page => page.url).slice(0, limit);
}

function extractArchivedMedia(html, pageUrl, query, sourceId) {
  const $ = cheerio.load(html || '');
  const pageTitle = $('meta[property="og:title"]').attr('content') || $('title').text().replace(/\s+/g, ' ').trim();
  const trustedContext = isTrustedIdentityResultPage(pageUrl, pageTitle, query);
  return {
    images: extractImagesFromHtml(html, pageUrl, query, sourceId, 24, { trustedContext, scanEmbeddedUrls: false }),
    videos: extractLinksAsVideos(html, pageUrl, query, sourceId, 12, { trustedContext })
  };
}

async function scrapeDedicatedPublicSource(sourceId, query, options = {}) {
  const imageLimit = options.imageLimit || 35;
  const videoLimit = options.videoLimit || 20;
  if (sourceId === 'telegram' && normalizeTelegramUsername(query)) {
    const telegram = await runTelegramPublicAdapter(query, {
      ...options,
      imageLimit,
      videoLimit
    }, { fetchText });
    const images = telegram.images.map(item => enrichMedia(item, query, 'telegram', 'image'));
    const videos = telegram.videos.map(item => enrichMedia(item, query, 'telegram', 'video'));
    return {
      images: dedupeBestMedia(images).slice(0, imageLimit),
      videos: dedupeBestMedia(videos).slice(0, videoLimit),
      status: {
        ...telegram.status,
        imagesCount: images.length,
        videosCount: videos.length
      }
    };
  }
  const catalogSource = CATALOG_APIS.get(sourceId);
  const runCatalog = catalogSource?.run || runPublicCatalogSource;
  const catalog = await runCatalog(sourceId, query, options, {
    userAgent: PUBLIC_REQUEST_HEADERS['user-agent'],
    fetchText,
    postJson,
    fetchPage,
    enrichMedia,
    dedupeBestMedia,
    formatDuration,
    imageLimit,
    videoLimit
  });
  if (catalog) return catalog;
  const discovery = await runDiscoverySource(sourceId, query, options, {
    fetchText,
    postJson,
    fetchBinaryRange,
    discoverArchivePages,
    extractArchivedMedia,
    enrichMedia,
    dedupeBestMedia,
    connectionValue,
    formatDuration,
    sha1: value => crypto.createHash('sha1').update(String(value)).digest('hex'),
    userAgent: PUBLIC_REQUEST_HEADERS['user-agent'],
    imageLimit,
    videoLimit
  });
  if (discovery) return discovery;
  const extended = await runExtendedApiSource(sourceId, query, options, {
    fetchText,
    enrichMedia,
    dedupeBestMedia,
    connectionValue,
    formatDuration,
    imageLimit,
    videoLimit
  });
  if (extended) return extended;

  if (sourceId === 'wayback') return scrapeWaybackSource(query, options);

  if (sourceId === 'duckduckgo') {
    let rawResults = [];
    let imageApiNote = '';
    try {
      const landing = await fetchPage(`https://duckduckgo.com/?q=${encodeURIComponent(query)}`);
      const token = landing.html.match(/vqd=["']?([\d-]+)/i)?.[1] || landing.html.match(/vqd%3D([\d-]+)/i)?.[1];
      if (token) {
        const data = await fetchText(`https://duckduckgo.com/i.js?l=fr-fr&o=json&q=${encodeURIComponent(query)}&vqd=${encodeURIComponent(token)}&f=,,,,,&p=${options.safe === false ? '-1' : '1'}`, {
          headers: { referer: `https://duckduckgo.com/?q=${encodeURIComponent(query)}`, accept: 'application/json' }
        });
        rawResults = Array.isArray(data?.results) ? data.results : [];
      } else {
        imageApiNote = `jeton image indisponible (HTTP ${landing.statusCode})`;
      }
    } catch (error) {
      imageApiNote = `endpoint image indisponible (${error.code || error.message})`;
    }
    const images = rawResults.slice(0, imageLimit).map(row => enrichMedia({
      url: row.image,
      thumbnail: row.thumbnail || row.image,
      link: row.url,
      title: row.title,
      width: row.width,
      height: row.height,
      description: row.title
    }, query, 'duckduckgo', 'image')).filter(item => item.url && !isLikelyUiAsset(item.url, item.title, item.width, item.height));
    let fallback = { images: [], videos: [], pagesDiscovered: 0, pagesCrawled: 0 };
    if (!images.length) {
      try {
        fallback = await scrapeDuckDuckGoHtmlFallback(query, options);
      } catch (error) {
        imageApiNote = [imageApiNote, `fallback HTML indisponible (${error.code || error.message})`].filter(Boolean).join('; ');
      }
    }
    const combinedImages = dedupeBestMedia([...images, ...fallback.images]).slice(0, imageLimit);
    const combinedVideos = dedupeBestMedia(fallback.videos).slice(0, videoLimit);
    const total = combinedImages.length + combinedVideos.length;
    return {
      images: combinedImages,
      videos: combinedVideos,
      status: {
        success: true,
        adapter: fallback.pagesDiscovered ? 'duckduckgo-images+html-fallback' : 'duckduckgo-images',
        imagesCount: combinedImages.length,
        videosCount: combinedVideos.length,
        rawCount: rawResults.length,
        filteredCount: Math.max(0, Math.min(rawResults.length, imageLimit) - images.length),
        pagesDiscovered: fallback.pagesDiscovered,
        pagesCrawled: fallback.pagesCrawled,
        discoveredPageSamples: fallback.pageSamples || [],
        accounts: fallback.pageSamples || [],
        note: ['Endpoint public DuckDuckGo Images', fallback.pagesDiscovered ? `${fallback.pagesDiscovered} pages web, ${fallback.pagesCrawled} ouvertes` : '', imageApiNote].filter(Boolean).join('; '),
        zeroReason: total ? '' : (rawResults.length ? 'results_filtered_by_relevance' : (fallback.pagesDiscovered ? 'public_pages_without_matching_media' : 'no_upstream_results'))
      }
    };
  }

  if (sourceId === 'reddit') {
    try {
      const data = await fetchText(`https://www.reddit.com/search.json?q=${encodeURIComponent(query)}&limit=${Math.min(imageLimit + videoLimit, 50)}&raw_json=1`, { headers: { accept: 'application/json' } });
      const images = [];
      const videos = [];
      for (const child of data?.data?.children || []) {
        const row = child?.data || {};
        if (!textMatchesQuery(`${row.title} ${row.author} ${row.subreddit_name_prefixed}`, query)) continue;
        const link = row.permalink ? `https://www.reddit.com${row.permalink}` : row.url;
        const preview = row.preview?.images?.[0]?.source?.url?.replace(/&amp;/g, '&') || row.thumbnail;
        const videoUrl = row.secure_media?.reddit_video?.fallback_url || row.media?.reddit_video?.fallback_url;
        if (videoUrl) videos.push(enrichMedia({ url: videoUrl, thumbnail: preview, link, title: row.title, accountUrl: row.author ? `https://www.reddit.com/user/${row.author}` : '', duration: formatDuration(row.secure_media?.reddit_video?.duration) }, query, 'reddit', 'video'));
        else if (preview && /^https?:/i.test(preview)) images.push(enrichMedia({ url: preview, thumbnail: preview, link, title: row.title, accountUrl: row.author ? `https://www.reddit.com/user/${row.author}` : '' }, query, 'reddit', 'image'));
      }
      return { images: images.slice(0, imageLimit), videos: videos.slice(0, videoLimit), status: { success: true, available: true, directReachable: true, fallbackUsed: false, adapter: 'reddit-json', imagesCount: images.length, videosCount: videos.length, note: 'Recherche JSON publique Reddit', zeroReason: images.length + videos.length ? '' : 'no_matching_public_media' } };
    } catch (error) {
      let indexed = { images: [], videos: [], httpStatus: 0 };
      try { indexed = await scrapeIndexedMediaFallback('reddit', query, options); } catch { /* Status below keeps the Reddit error. */ }
      const total = indexed.images.length + indexed.videos.length;
      return {
        images: indexed.images,
        videos: indexed.videos,
        status: {
          success: total > 0,
          available: total > 0,
          directReachable: false,
          fallbackUsed: total > 0,
          adapter: 'reddit-json+bing-images-fallback',
          imagesCount: indexed.images.length,
          videosCount: indexed.videos.length,
          indexedFallbackCount: total,
          note: `Reddit JSON indisponible (${error.message}); Bing Images HTTP ${indexed.httpStatus || 0}`,
          zeroReason: total ? '' : ([401, 403, 451].includes(error.status) ? 'access_blocked' : 'source_unreachable')
        }
      };
    }
  }

  if (sourceId === 'wikimedia') {
    const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrnamespace=6&gsrlimit=${imageLimit}&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=1200&format=json&origin=*`;
    const data = await fetchText(url);
    const images = Object.values(data?.query?.pages || {}).map(page => {
      const info = page.imageinfo?.[0] || {};
      return enrichMedia({ url: info.url, thumbnail: info.thumburl || info.url, link: info.descriptionurl, title: page.title?.replace(/^File:/i, ''), width: info.width, height: info.height, description: page.title, originalConfirmed: true }, query, 'wikimedia', 'image');
    }).filter(item => item.url);
    return { images, videos: [], status: { success: true, adapter: 'wikimedia-api', imagesCount: images.length, videosCount: 0, note: 'API Wikimedia Commons' } };
  }

  if (sourceId === 'flickr') {
    const apiKey = connectionValue('flickr', 'apiKey', 'FLICKR_API_KEY');
    const url = apiKey
      ? `https://www.flickr.com/services/rest/?method=flickr.photos.search&api_key=${encodeURIComponent(apiKey)}&text=${encodeURIComponent(query)}&per_page=${imageLimit}&extras=url_o,url_k,url_h,url_l,url_c,owner_name,description&format=json&nojsoncallback=1`
      : `https://www.flickr.com/services/feeds/photos_public.gne?tags=${encodeURIComponent(query)}&tagmode=all&format=json&nojsoncallback=1`;
    const data = await fetchText(url);
    const rawRows = apiKey ? (data?.photos?.photo || []) : (data?.items || []);
    const images = rawRows.map(row => {
      const original = row.url_o || row.url_k || row.url_h || row.url_l || row.url_c || row.media?.m;
      const link = row.link || (row.id ? `https://www.flickr.com/photos/${row.owner}/${row.id}` : '');
      const title = row.title || row.ownername || '';
      return enrichMedia({ url: original, thumbnail: original, link, title, description: row.description?._content || row.tags, bestDeclared: true }, query, 'flickr', 'image');
    }).filter(item => item.url);
    return { images, videos: [], status: { success: true, adapter: apiKey ? 'flickr-api' : 'flickr-public-feed', imagesCount: images.length, videosCount: 0, note: apiKey ? 'API Flickr configuree' : 'Flux public Flickr' } };
  }

  if (sourceId === 'dailymotion') {
    const url = `https://api.dailymotion.com/videos?search=${encodeURIComponent(query)}&fields=id,title,thumbnail_720_url,url,duration&limit=${videoLimit}`;
    const data = await fetchText(url);
    const videos = (data?.list || []).map(row => enrichMedia({ url: row.url, link: row.url, thumbnail: row.thumbnail_720_url, title: row.title, duration: formatDuration(row.duration) }, query, 'dailymotion', 'video')).filter(item => item.url);
    return { images: [], videos, status: { success: true, adapter: 'dailymotion-api', imagesCount: 0, videosCount: videos.length, note: 'API publique Dailymotion' } };
  }

  if (sourceId === 'youtube') {
    const apiKey = connectionValue('youtube', 'apiKey', 'YOUTUBE_API_KEY');
    if (apiKey) {
      const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=${videoLimit}&q=${encodeURIComponent(query)}&key=${encodeURIComponent(apiKey)}`;
      const data = await fetchText(url);
      const videos = (data?.items || []).map(row => {
        const id = row.id?.videoId;
        const link = `https://www.youtube.com/watch?v=${id}`;
        return enrichMedia({ url: link, link, embedUrl: `https://www.youtube.com/embed/${id}`, thumbnail: row.snippet?.thumbnails?.high?.url, title: row.snippet?.title, description: row.snippet?.description, duration: 'YouTube' }, query, 'youtube', 'video');
      }).filter(item => item.url);
      return { images: [], videos, status: { success: true, adapter: 'youtube-api', imagesCount: 0, videosCount: videos.length, note: 'YouTube Data API' } };
    }
    const page = await fetchPage(sourceSearchUrls('youtube', query, options)[0]);
    const videos = parseYoutubeResults(page.html, query, videoLimit);
    return { images: [], videos, status: { success: page.statusCode < 400, adapter: 'youtube-public', imagesCount: 0, videosCount: videos.length, note: `Page publique YouTube HTTP ${page.statusCode}`, zeroReason: videos.length ? '' : 'no_matching_public_media' } };
  }

  if (sourceId === 'bing') {
    const [search, videoSearch] = await Promise.all([
      fetchBingImageSearch(query, query, options, imageLimit),
      options.mediaKind === 'photos'
        ? Promise.resolve({ media: [], accounts: [], pageSamples: [], statusCode: 200 })
        : fetchBingVideoSearch(query, query, options, videoLimit, fetchPage).catch(() => ({ media: [], accounts: [], pageSamples: [], statusCode: 0 }))
    ]);
    const images = search.images;
    const directVideos = (videoSearch.media || []).map(item => enrichMedia(item, query, 'bing', 'video'));
    let fallback = { images: [], videos: [], pagesDiscovered: 0, pagesCrawled: 0 };
    if (!images.length && !directVideos.length) {
      try { fallback = await scrapeBingHtmlFallback(query, options); } catch { /* Diagnostic below remains explicit. */ }
    }
    const combinedImages = dedupeBestMedia([...images, ...fallback.images]).slice(0, imageLimit);
    const combinedVideos = dedupeBestMedia([...directVideos, ...fallback.videos]).slice(0, videoLimit);
    const total = combinedImages.length + combinedVideos.length;
    return {
      images: combinedImages,
      videos: combinedVideos,
      status: {
        success: search.statusCode < 400 || directVideos.length > 0,
        adapter: directVideos.length ? 'bing-images+videos' : (search.asyncUsed ? 'bing-images-async' : (fallback.pagesDiscovered ? 'bing-images+web-fallback' : 'bing-images')),
        imagesCount: combinedImages.length,
        videosCount: combinedVideos.length,
        pagesDiscovered: fallback.pagesDiscovered,
        pagesCrawled: fallback.pagesCrawled,
        discoveredPageSamples: fallback.pageSamples || [],
        accounts: uniq([...(videoSearch.accounts || []), ...(fallback.pageSamples || [])]).slice(0, 20),
        note: [`Bing Images HTTP ${search.statusCode}`, directVideos.length ? `Bing Videos: ${directVideos.length}` : '', search.asyncStatus ? `chargement async HTTP ${search.asyncStatus}` : '', fallback.pagesDiscovered ? `${fallback.pagesDiscovered} pages web, ${fallback.pagesCrawled} ouvertes` : ''].filter(Boolean).join('; '),
        zeroReason: total ? '' : (fallback.pagesDiscovered ? 'public_pages_without_matching_media' : 'no_matching_public_media')
      }
    };
  }

  if (sourceId === 'google') {
    const apiKey = connectionValue('google', 'apiKey', 'GOOGLE_API_KEY');
    const cx = connectionValue('google', 'cx', 'GOOGLE_CX', DEFAULT_GOOGLE_CX);
    if (!apiKey) return { images: [], videos: [], status: { success: false, skipped: true, adapter: 'google-cse', imagesCount: 0, videosCount: 0, zeroReason: 'missing_credentials', note: 'Cle Google API requise; moteur CX deja preconfigure dans Connexions API' } };
    const data = await fetchText(buildGoogleCseUrl(query, { ...options, imageLimit }, apiKey, cx));
    const images = (data?.items || []).map(row => enrichMedia({ url: row.link, thumbnail: row.image?.thumbnailLink || row.link, link: row.image?.contextLink, title: row.title, width: row.image?.width, height: row.image?.height, description: row.snippet, bestDeclared: true }, query, 'google', 'image')).filter(item => item.url);
    return { images, videos: [], status: { success: true, adapter: 'google-cse', imagesCount: images.length, videosCount: 0, engineCx: cx, note: `Google Programmable Search API; SafeSearch ${options.safe === false ? 'inactif' : 'actif'}` } };
  }

  if (sourceId === 'brave') {
    const apiKey = connectionValue('brave', 'apiKey', 'BRAVE_API_KEY');
    if (!apiKey) return { images: [], videos: [], status: { success: false, skipped: true, adapter: 'brave-api', imagesCount: 0, videosCount: 0, zeroReason: 'missing_credentials', note: 'Cle Brave Search API requise' } };
    const data = await fetchText(`https://api.search.brave.com/res/v1/images/search?q=${encodeURIComponent(query)}&count=${Math.min(imageLimit, 20)}`, { headers: { 'X-Subscription-Token': apiKey, accept: 'application/json' } });
    const images = (data?.results || []).map(row => enrichMedia({ url: row.properties?.url || row.url, thumbnail: row.thumbnail?.src, link: row.source, title: row.title, width: row.properties?.width, height: row.properties?.height, bestDeclared: true }, query, 'brave', 'image')).filter(item => item.url);
    return { images, videos: [], status: { success: true, adapter: 'brave-api', imagesCount: images.length, videosCount: 0, note: 'Brave Search API' } };
  }

  return null;
}

async function scrapeGenericSource(sourceId, query, options = {}) {
  const dedicated = await scrapeDedicatedPublicSource(sourceId, query, options);
  if (dedicated) return dedicated;
  const images = [];
  const videos = [];
  const pages = [];
  const accountLinks = [];
  const notes = [];
  const urls = sourceSearchUrls(sourceId, query, options);
  let directReachable = false;
  let fallbackReachable = false;
  let successfulRequests = 0;
  let blockedResponses = 0;
  let rateLimitedResponses = 0;
  for (const [urlIndex, url] of urls.entries()) {
    try {
      const page = await fetchPage(url, { timeout: options.timeout || 14000 });
      notes.push(`${new URL(url).hostname}: HTTP ${page.statusCode}`);
      if (page.statusCode === 429) rateLimitedResponses += 1;
      if ([401, 403, 451].includes(page.statusCode)) blockedResponses += 1;
      if (page.statusCode >= 400) continue;
      successfulRequests += 1;
      if (urlIndex === 0) directReachable = true;
      else fallbackReachable = true;
      const $ = cheerio.load(page.html || '');
      const pageTitle = $('meta[property="og:title"]').attr('content') || $('title').text().replace(/\s+/g, ' ').trim();
      const trustedContext = hostMatchesSource(page.finalUrl, sourceId) && isTrustedIdentityResultPage(page.finalUrl, pageTitle, query);
      const isDirectSourcePage = hostMatchesSource(page.finalUrl, sourceId);
      if (isDirectSourcePage && isProfileLikeSourcePage(page.finalUrl, sourceId)) accountLinks.push(page.finalUrl);
      const pageImages = isDirectSourcePage
        ? extractImagesFromHtml(page.html, page.finalUrl, query, sourceId, options.imageLimit || 35, { trustedContext, scanEmbeddedUrls: false })
        : [];
      const pageVideos = isDirectSourcePage
        ? extractLinksAsVideos(page.html, page.finalUrl, query, sourceId, options.videoLimit || 20, { trustedContext })
        : [];
      const pageLinks = extractSearchResultPages(page.html, page.finalUrl, query, sourceId, 20);
      images.push(...pageImages);
      videos.push(...pageVideos);
      pages.push(...pageLinks);
      if (isDirectSourcePage) accountLinks.push(...extractPublicAccountLinks(page.html, page.finalUrl, sourceId));
      if (images.length + videos.length >= 8 && !NSFW_SOURCES.has(sourceId)) break;
    } catch (error) {
      notes.push(`${new URL(url).hostname}: ${error.code || error.message}`);
      if (error.status === 429) rateLimitedResponses += 1;
      if ([401, 403, 451].includes(error.status)) blockedResponses += 1;
    }
  }
  const uniquePages = dedupeBy(pages, item => item.url).slice(0, 6);
  const crawled = uniquePages.length
    ? await crawlWebResultPages(uniquePages, query, sourceId, options)
    : { images: [], videos: [], pagesDiscovered: 0, pagesCrawled: 0 };
  images.push(...crawled.images);
  videos.push(...crawled.videos, ...discoveredVideoPageCandidates(uniquePages, query, sourceId));
  let indexedFallbackCount = 0;
  if (images.length + videos.length < 3 && (['social', 'identity'].includes(SOURCE_META[sourceId]?.category) || sourceId === 'vimeo')) {
    try {
      const indexed = await scrapeIndexedMediaFallback(sourceId, query, options);
      images.push(...indexed.images);
      videos.push(...indexed.videos);
      if (indexed.accounts?.length) accountLinks.push(...indexed.accounts);
      indexedFallbackCount = indexed.images.length + indexed.videos.length;
      fallbackReachable = fallbackReachable || indexed.httpStatus < 400;
      const engineLabel = indexed.enginesUsed?.length ? indexed.enginesUsed.join('+') : 'bing.com/images';
      notes.push(`${engineLabel}: HTTP ${indexed.httpStatus}; ${indexedFallbackCount} media indexe`);
    } catch (error) {
      notes.push(`bing.com/images: ${error.code || error.message}`);
    }
  }
  const uniqueImages = dedupeBestMedia(images).slice(0, options.imageLimit || 35);
  const uniqueVideos = dedupeBestMedia(videos).slice(0, options.videoLimit || 20);
  const total = uniqueImages.length + uniqueVideos.length;
  const accounts = uniq([
    ...uniquePages.filter(item => isProfileLikeSourcePage(item.url, sourceId)).map(item => item.url),
    ...accountLinks
  ]).slice(0, 20);
  const identityAliases = inferProfileIdentityAliases(query, [...uniqueImages, ...uniqueVideos], accounts);
  const note = uniqueImages.length + uniqueVideos.length
    ? `scan public; ${notes.join('; ')}`
    : `0 media public extractible; ${notes.join('; ')}; site possiblement JS, login ou anti-bot`;
  return { images: uniqueImages, videos: uniqueVideos, status: {
    success: total > 0 || successfulRequests > 0,
    available: successfulRequests > 0 || total > 0,
    directReachable,
    fallbackUsed: indexedFallbackCount > 0 || (!directReachable && fallbackReachable),
    adapter: SOURCE_META[sourceId]?.adapter || 'generic-public',
    note,
    imagesCount: uniqueImages.length,
    videosCount: uniqueVideos.length,
    pagesDiscovered: crawled.pagesDiscovered,
    pagesCrawled: crawled.pagesCrawled,
    blockedResponses,
    rateLimitedResponses,
    indexedFallbackCount,
    accounts,
    identityAliases,
    pageSamples: uniquePages.map(page => ({ url: page.url, title: page.title })).slice(0, 6),
    zeroReason: total
      ? ''
      : (!successfulRequests
          ? (rateLimitedResponses ? 'rate_limited' : (blockedResponses ? 'access_blocked' : 'source_unreachable'))
          : 'no_public_media_extracted')
  } };
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const queue = [...items.entries()];
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length || 1)) }, async () => {
    while (queue.length) {
      const [index, item] = queue.shift();
      await mapper(item, index);
    }
  });
  await Promise.all(workers);
}

function searchModeThreshold(mode = 'smart') {
  return mode === 'broad' ? 20 : (mode === 'strict' ? 70 : 50);
}

function filterBySearchMode(items, mode = 'smart') {
  const threshold = searchModeThreshold(mode);
  return (items || []).filter(item => Number(item.confidenceScore || 0) >= threshold);
}

function filterByMediaMetadata(items, options = {}) {
  return (items || []).filter(item => {
    const width = Number(item.width) || 0;
    const height = Number(item.height) || 0;
    const largestSide = Math.max(width, height);
    if (options.size === 'Small' && largestSide && largestSide > 640) return false;
    if (options.size === 'Medium' && largestSide && (largestSide < 640 || largestSide > 1600)) return false;
    if (options.size === 'Large' && largestSide && largestSide < 1200) return false;
    if (options.size === 'Wallpaper' && width && height && (width < 1600 || width <= height)) return false;
    if (options.type === 'gif' && !/\.gif(?:[?#]|$)/i.test(item.url || '')) return false;
    if (options.type === 'photo' && /\.gif(?:[?#]|$)/i.test(item.url || '')) return false;
    return true;
  });
}

function inferProfileIdentityAliases(query, media = [], accountUrls = []) {
  const queryKey = compactSearchTerm(query);
  const candidates = [];
  const add = (value, kind, confidence, evidence) => {
    const cleaned = repairMojibake(String(value || '')).replace(/^@+/, '').trim();
    if (!/^[a-z0-9._-]{2,32}$/i.test(cleaned)) return;
    if (kind === 'display_name' && compactSearchTerm(cleaned) === queryKey) return;
    candidates.push({ value: kind === 'username' ? `@${cleaned}` : cleaned, kind, confidence, evidence: [evidence] });
  };
  for (const item of media) {
    const title = repairMojibake(String(item.title || '')).trim();
    const leading = title.match(/^([a-z0-9._-]{2,32})(?=\s|\(|\||-|$)/i)?.[1];
    const leadingKey = compactSearchTerm(leading);
    if (leading && leadingKey !== queryKey && (leadingKey.includes(queryKey) || queryKey.includes(leadingKey))) {
      add(leading, 'display_name', 84, item.link || item.url);
    }
  }
  for (const accountUrl of accountUrls) {
    try {
      const parsed = new URL(accountUrl);
      const segments = parsed.pathname.split('/').filter(Boolean).map(value => decodeURIComponent(value).replace(/^@/, ''));
      const candidate = ['user', 'users', 'profile', 'profiles', 'add', 'channel', 'channels'].includes((segments[0] || '').toLowerCase())
        ? segments[1]
        : segments[0];
      add(candidate, 'username', 78, accountUrl);
    } catch {
      // Keep only parseable public profile links.
    }
  }
  return dedupeBy(candidates, candidate => `${candidate.kind}:${normalizeSearchTerm(candidate.value)}`).slice(0, 20);
}

function discoverAliases(query, images = [], videos = [], status = {}) {
  const queryKey = compactSearchTerm(query);
  const aliases = new Map();
  const directProfileSources = new Set([
    'instagram', 'facebook', 'tiktok', 'x', 'pinterest', 'snapchat', 'threads', 'telegram', 'bluesky', 'mastodon', 'tumblr', 'twitch',
    'lemmy', 'pixelfed', 'github', 'linktree', 'beacons', 'allmylinks', 'carrd', 'onlyfans', 'fansly', 'mym',
    'fancentro', 'loyalfans', 'fanvue', 'chaturbate', 'stripchat', 'camsoda', 'livejasmin', 'indexxx', 'boobpedia',
    'manyvids', 'clips4sale'
  ]);
  const nestedProfilePrefixes = new Set(['user', 'users', 'u', 'profile', 'profiles', 'channel', 'channels', 'c', 's']);
  const nonProfileSegments = new Set([
    'search', 'results', 'watch', 'video', 'videos', 'embed', 'threads', 'thread', 'topic', 'main',
    'showthread.php', 'p', 'pin', 'reel', 'reels', 'stories', 'explore', 'status', 'photo', 'photos',
    'media', 'groups', 'r', 'home', 'hashtag', 'accounts', 'legal', 'about', 'directory', 'challenge'
  ]);
  const genericLabels = new Set([
    'photo', 'photos', 'video', 'videos', 'media', 'profile', 'profil', 'search', 'result', 'results',
    'instagram', 'facebook', 'tiktok', 'twitter', 'onlyfans', 'fansly', 'reddit', 'pinterest', 'youtube'
  ]);
  const addAlias = (rawValue, kind, sourceId, evidence, confidence) => {
    let value = repairMojibake(String(rawValue || ''))
      .replace(/\s+/g, ' ')
      .replace(/^[\s|\-:]+|[\s|\-:]+$/g, '')
      .trim();
    if (kind === 'username') value = `@${value.replace(/^@+/, '')}`;
    const normalized = normalizeSearchTerm(value.replace(/^@/, ''));
    if (!value || value.length < 2 || value.length > 72 || genericLabels.has(normalized)) return;
    if (!/[a-z0-9]/i.test(value) || /https?:\/\//i.test(value)) return;
    if (kind === 'username' && compactSearchTerm(value) === queryKey) return;
    const key = `${kind}:${normalized}`;
    const current = aliases.get(key) || { value, kind, count: 0, sources: [], evidence: [], confidence: 0 };
    current.count += 1;
    current.confidence = Math.max(current.confidence, confidence);
    current.sources = uniq([...current.sources, sourceId]).slice(0, 8);
    current.evidence = uniq([...current.evidence, evidence]).slice(0, 4);
    aliases.set(key, current);
  };
  const addProfileAlias = (rawUrl, sourceId, evidence, explicitAccountUrl = false) => {
    try {
      const parsed = new URL(String(rawUrl || ''));
      const segments = parsed.pathname.split('/').filter(Boolean);
      const first = decodeURIComponent(segments[0] || '').replace(/^@/, '');
      const candidate = nestedProfilePrefixes.has(first.toLowerCase()) && segments[1]
        ? decodeURIComponent(segments[1]).replace(/^@/, '')
        : first;
      if (candidate && !nonProfileSegments.has(candidate.toLowerCase()) && /^[a-z0-9._-]{2,32}$/i.test(candidate)) {
        addAlias(`@${candidate}`, 'username', sourceId, evidence || rawUrl, explicitAccountUrl ? 88 : 82);
      }
    } catch {
      // Some candidates have no usable public profile URL.
    }
  };

  [...images, ...videos].forEach(item => {
    const sourceId = item.sourceId || normalizeSearchTerm(item.source || 'source');
    const title = String(item.title || '').replace(/\s+/g, ' ').trim();
    const context = `${title} ${item.description || ''} ${item.link || ''} ${item.accountUrl || ''}`;
    if (!textMatchesQuery(context, query)) return;

    const pairedIdentity = title.match(/^(.{2,60}?)\s*\(@([a-z0-9._-]{2,32})\)/i);
    if (pairedIdentity) {
      addAlias(pairedIdentity[1], 'display_name', sourceId, title, compactSearchTerm(pairedIdentity[2]) === queryKey ? 98 : 90);
      addAlias(`@${pairedIdentity[2]}`, 'username', sourceId, title, 94);
    }

    for (const match of context.matchAll(/(?:^|\s)@([a-z0-9._-]{2,32})\b/gi)) {
      addAlias(`@${match[1]}`, 'username', sourceId, title || item.link || item.url, 86);
    }

    const explicitAccountUrl = String(item.accountUrl || '').trim();
    const profileUrl = explicitAccountUrl || (directProfileSources.has(sourceId) ? item.link : '');
    addProfileAlias(profileUrl, sourceId, profileUrl, Boolean(explicitAccountUrl));
  });

  Object.entries(status || {}).forEach(([sourceId, sourceStatus]) => {
    (sourceStatus.pageSamples || []).forEach(sample => {
      const page = typeof sample === 'string' ? { url: sample, title: '' } : sample;
      const title = repairMojibake(String(page.title || '')).replace(/\s+/g, ' ').trim();
      let pathname = '';
      try { pathname = decodeURIComponent(new URL(String(page.url || '')).pathname); } catch { pathname = ''; }
      if (!textMatchesQuery(title, query) && !textMatchesQuery(pathname, query)) return;
      const context = `${title} ${pathname}`;
      const pairedIdentity = title.match(/^(.{2,60}?)\s*\(@([a-z0-9._-]{2,32})\)/i);
      if (pairedIdentity) {
        addAlias(pairedIdentity[1], 'display_name', sourceId, title, compactSearchTerm(pairedIdentity[2]) === queryKey ? 98 : 90);
        addAlias(`@${pairedIdentity[2]}`, 'username', sourceId, title, 94);
      }
      for (const match of context.matchAll(/(?:^|\s)@([a-z0-9._-]{2,32})\b/gi)) {
        addAlias(`@${match[1]}`, 'username', sourceId, title || page.url, 86);
      }
      if (directProfileSources.has(sourceId)) addProfileAlias(page.url, sourceId, title || page.url);
    });
    (sourceStatus.accounts || []).forEach(accountUrl => {
      if (compactSearchTerm(accountUrl).includes(queryKey)) addProfileAlias(accountUrl, sourceId, accountUrl, true);
    });
  });

  return mergeIdentityEvidence(query, [...aliases.values()], status).slice(0, 40);
}

function sourceHealthFromStatus(sourceId, sourceStatus) {
  const total = Number(sourceStatus.imagesCount || 0) + Number(sourceStatus.videosCount || 0);
  let state = 'empty';
  if (sourceStatus.skipped) {
    state = sourceStatus.zeroReason === 'missing_credentials'
      ? 'configuration_required'
      : (sourceStatus.error === 'bloque par SafeSearch' ? 'safe_search_blocked' : 'skipped');
  }
  else if (!sourceStatus.success) state = sourceStatus.zeroReason || 'error';
  else if (total && (sourceStatus.fallbackUsed || sourceStatus.directReachable === false)) state = 'degraded';
  else if (total) state = 'operational';
  return {
    sourceId,
    state,
    lastTest: new Date().toISOString(),
    ...sourceStatus
  };
}

async function scrapeImageSearchWithFallback(query, sources, options = {}) {
  const images = [];
  const videos = [];
  const status = {};
  const safe = options.safe !== false;
  const selected = uniq(String(sources || 'duckduckgo').split(',')).filter(Boolean).slice(0, SOURCE_IDS.length);
  const concurrency = options.riskMode === 'balanced' ? 3 : 1;

  await mapWithConcurrency(selected, concurrency, async (sourceId, index) => {
    if (index && options.riskMode !== 'balanced') await new Promise(resolve => setTimeout(resolve, 400));
    if (!SOURCE_META[sourceId]) {
      status[sourceId] = { success: false, error: 'source inconnue', imagesCount: 0, videosCount: 0 };
      return;
    }
    if (safe && NSFW_SOURCES.has(sourceId)) {
      status[sourceId] = { success: false, skipped: true, error: 'bloque par SafeSearch', imagesCount: 0, videosCount: 0 };
      return;
    }
    const startedAt = Date.now();
    try {
      const result = SOURCE_CRAWL_ADAPTERS[sourceId]
        ? await scrapeNsfwSource(sourceId, query, options)
        : await scrapeGenericSource(sourceId, query, options);
      images.push(...result.images);
      videos.push(...result.videos);
      status[sourceId] = result.status;
      status[sourceId].elapsedMs = Date.now() - startedAt;
    } catch (error) {
      const errStatus = { success: false, error: error.message, imagesCount: 0, videosCount: 0, zeroReason: error.status === 429 ? 'rate_limited' : 'request_failed' };
      status[sourceId] = errStatus;
      status[sourceId].elapsedMs = Date.now() - startedAt;
    }
  });

  const matchMode = ['strict', 'smart', 'broad'].includes(options.matchMode) ? options.matchMode : 'smart';
  const relevanceImages = filterBySearchMode(images, matchMode);
  const relevantImages = filterByMediaMetadata(relevanceImages, options);
  const relevantVideos = filterBySearchMode(videos, matchMode);

  Object.entries(status).forEach(([sourceId, sourceStatus]) => {
    const rawImagesCount = images.filter(item => item.sourceId === sourceId).length;
    const rawVideosCount = videos.filter(item => item.sourceId === sourceId).length;
    const retainedImagesCount = relevantImages.filter(item => item.sourceId === sourceId).length;
    const retainedVideosCount = relevantVideos.filter(item => item.sourceId === sourceId).length;
    const filteredByRelevance = Math.max(0, rawImagesCount + rawVideosCount - retainedImagesCount - retainedVideosCount);
    status[sourceId] = {
      ...sourceStatus,
      rawImagesCount,
      rawVideosCount,
      imagesCount: retainedImagesCount,
      videosCount: retainedVideosCount,
      filteredByRelevance,
      zeroReason: retainedImagesCount + retainedVideosCount === 0 && filteredByRelevance > 0
        ? 'results_filtered_by_relevance'
        : sourceStatus.zeroReason
    };
  });

  mutateStore(store => {
    store.sourceDiagnostics = store.sourceDiagnostics || {};
    Object.entries(status).forEach(([sourceId, sourceStatus]) => {
      const health = sourceHealthFromStatus(sourceId, sourceStatus);
      storeSourceCheck(store, health, sourceStatus.elapsedMs);
    });
  });

  const uniqueRelevantImages = dedupeBestMedia(relevantImages);
  const uniqueRelevantVideos = dedupeBestMedia(relevantVideos);
  return {
    success: true,
    query,
    images: uniqueRelevantImages,
    videos: uniqueRelevantVideos,
    aliases: discoverAliases(query, uniqueRelevantImages, uniqueRelevantVideos, status),
    status,
    filterDiagnostics: {
      mode: matchMode,
      threshold: searchModeThreshold(matchMode),
      rawImages: images.length,
      rawVideos: videos.length,
      retainedImages: uniqueRelevantImages.length,
      retainedVideos: uniqueRelevantVideos.length,
      rejectedByRelevance: Math.max(0, images.length + videos.length - relevanceImages.length - relevantVideos.length),
      rejectedByMediaFilters: Math.max(0, relevanceImages.length - relevantImages.length)
    }
  };
}

function serializeRows(rows, format = 'json') {
  const safeRows = Array.isArray(rows) ? rows : [];
  if (format === 'csv') {
    const keys = uniq(safeRows.flatMap(row => Object.keys(row || {}))).slice(0, 40);
    const escapeCsv = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
    return [keys.join(','), ...safeRows.map(row => keys.map(key => escapeCsv(typeof row[key] === 'object' ? JSON.stringify(row[key]) : row[key])).join(','))].join('\n');
  }
  if (format === 'markdown') {
    return safeRows.map(row => `- ${row.title || row.name || row.displayName || row.id || 'item'}${row.url ? ` - ${row.url}` : ''}`).join('\n') || '- Aucun resultat';
  }
  return JSON.stringify(safeRows, null, 2);
}

function sendExport(res, name, rows, format = 'json') {
  const ext = format === 'markdown' ? 'md' : format;
  const contentType = format === 'csv' ? 'text/csv' : (format === 'markdown' ? 'text/markdown' : 'application/json');
  res.setHeader('content-type', `${contentType}; charset=utf-8`);
  res.setHeader('content-disposition', `attachment; filename="${name}.${ext}"`);
  res.send(serializeRows(rows, format));
}

const ALIAS_CANDIDATE_STATUSES = new Set(['to_review', 'probable', 'confirmed', 'rejected', 'merged']);

function normalizeAliasCandidate(raw = {}, context = {}) {
  const kind = raw.kind === 'username' ? 'username' : 'display_name';
  const cleanValue = kind === 'username'
    ? `@${String(raw.value || raw.alias || '').replace(/^@+/, '').trim()}`
    : String(raw.value || raw.alias || '').trim();
  const normalizedValue = normalizeIdentityValue(cleanValue.replace(/^@/, ''));
  if (!normalizedValue || normalizedValue.length < 2) return null;
  const fallbackStatus = ALIAS_CANDIDATE_STATUSES.has(context.status) ? context.status : 'to_review';
  const status = ALIAS_CANDIDATE_STATUSES.has(raw.status) ? raw.status : fallbackStatus;
  const numericConfidence = Number(raw.confidence || 0);
  const confidence = Number.isFinite(numericConfidence) ? Math.max(0, Math.min(100, numericConfidence)) : 0;
  const sources = Array.isArray(raw.sources) ? raw.sources : [];
  const evidence = Array.isArray(raw.evidence) ? raw.evidence : [];
  return {
    value: cleanValue,
    normalizedValue,
    kind,
    status,
    confidence,
    query: String(raw.query || context.query || '').trim(),
    personId: String(raw.personId || context.personId || '').trim() || null,
    sources: uniq([...sources, raw.sourceId].filter(Boolean).map(String)).slice(0, 12),
    evidence: uniq([...evidence, raw.url].filter(Boolean).map(String)).slice(0, 12)
  };
}

function aliasCandidateKey(candidate = {}) {
  const scope = candidate.personId
    ? `person:${candidate.personId}`
    : `query:${normalizeIdentityValue(candidate.query)}`;
  return `${scope}:${candidate.kind || 'display_name'}:${candidate.normalizedValue || normalizeIdentityValue(candidate.value)}`;
}

function upsertAliasCandidates(store, rows = [], context = {}) {
  const existingMap = new Map((store.aliasCandidates || []).map(candidate => [aliasCandidateKey(candidate), candidate]));
  const touched = [];
  rows.forEach(raw => {
    const incoming = normalizeAliasCandidate(raw, context);
    if (!incoming) return;
    const key = aliasCandidateKey(incoming);
    const existing = existingMap.get(key);
    const now = new Date().toISOString();
    const candidate = {
      ...(existing || {}),
      ...incoming,
      id: existing?.id || makeId('alias'),
      status: raw.status && ALIAS_CANDIDATE_STATUSES.has(raw.status)
        ? raw.status
        : (existing?.status || incoming.status),
      confidence: Math.max(Number(existing?.confidence || 0), incoming.confidence),
      sources: uniq([...(existing?.sources || []), ...incoming.sources]).slice(0, 12),
      evidence: uniq([...(existing?.evidence || []), ...incoming.evidence]).slice(0, 12),
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };
    existingMap.set(key, candidate);
    touched.push(candidate);
  });
  store.aliasCandidates = [...existingMap.values()]
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    .slice(0, 2000);
  return touched;
}

function syncAliasCandidateToPerson(store, candidate) {
  if (!candidate?.personId) return null;
  let updatedPerson = null;
  store.persons = (store.persons || []).map(person => {
    if (person.id !== candidate.personId) return person;
    const normalized = candidate.normalizedValue || normalizeIdentityValue(String(candidate.value || '').replace(/^@/, ''));
    let aliases = [...(person.aliases || [])];
    let usernames = [...(person.usernames || [])];
    const shouldAttach = ['confirmed', 'merged'].includes(candidate.status);
    if (candidate.kind === 'username') {
      usernames = usernames.filter(value => normalizeIdentityValue(String(value).replace(/^@/, '')) !== normalized);
      if (shouldAttach) usernames.push(String(candidate.value).replace(/^@/, ''));
    } else {
      aliases = aliases.filter(value => normalizeIdentityValue(value) !== normalized);
      if (shouldAttach) aliases.push(candidate.value);
    }
    const evidenceMap = new Map((person.aliasEvidence || []).map(row => [
      `${row.kind || 'display_name'}:${row.normalizedValue || normalizeIdentityValue(String(row.value || '').replace(/^@/, ''))}`,
      row
    ]));
    evidenceMap.set(`${candidate.kind}:${normalized}`, { ...candidate });
    updatedPerson = {
      ...person,
      aliases: uniq(aliases),
      usernames: uniq(usernames),
      aliasEvidence: [...evidenceMap.values()],
      updatedAt: new Date().toISOString()
    };
    return updatedPerson;
  });
  return updatedPerson;
}

function removeAliasCandidateFromPerson(store, candidate) {
  if (!candidate?.personId) return null;
  const normalized = candidate.normalizedValue || normalizeIdentityValue(String(candidate.value || '').replace(/^@/, ''));
  let updatedPerson = null;
  store.persons = (store.persons || []).map(person => {
    if (person.id !== candidate.personId) return person;
    updatedPerson = {
      ...person,
      aliases: candidate.kind === 'username'
        ? [...(person.aliases || [])]
        : (person.aliases || []).filter(value => normalizeIdentityValue(value) !== normalized),
      usernames: candidate.kind === 'username'
        ? (person.usernames || []).filter(value => normalizeIdentityValue(String(value).replace(/^@/, '')) !== normalized)
        : [...(person.usernames || [])],
      aliasEvidence: (person.aliasEvidence || []).filter(row => {
        const rowKind = row.kind === 'username' ? 'username' : 'display_name';
        const rowValue = row.normalizedValue || normalizeIdentityValue(String(row.value || '').replace(/^@/, ''));
        return rowKind !== candidate.kind || rowValue !== normalized;
      }),
      updatedAt: new Date().toISOString()
    };
    return updatedPerson;
  });
  return updatedPerson;
}

const PERSON_TYPES = new Set(['public_figure', 'creator', 'artist', 'journalist', 'athlete', 'consented_person', 'unknown_public']);
const PERSON_DEPTHS = new Set(['quick', 'normal', 'deep', 'archive']);
const PERSON_STATUSES = new Set(['to_review', 'probable', 'confirmed', 'false_positive', 'excluded', 'saved']);

function boundedString(value, maxLength = 200) {
  return String(value == null ? '' : value).trim().slice(0, maxLength);
}

function boundedStringList(value, maxItems = 50, maxLength = 120) {
  if (!Array.isArray(value)) return [];
  return uniq(value.filter(item => ['string', 'number'].includes(typeof item)).map(item => boundedString(item, maxLength))).slice(0, maxItems);
}

function normalizePersonDepth(value) {
  return normalizePlannedPersonDepth(value);
}

function normalizePersonBirthYear(value) {
  if (value == null || value === '') return null;
  const year = Number(value);
  return Number.isInteger(year) && year >= 1900 && year <= new Date().getFullYear() ? year : null;
}

function isPersonMinorOrAgeAmbiguous(person = {}) {
  const birthYear = normalizePersonBirthYear(person.birthYear);
  if (!birthYear) return false;
  return birthYear >= new Date().getFullYear() - 18;
}

function normalizePublicAccount(value = {}, existing = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const url = boundedString(value.url == null ? existing.url : value.url, 1000);
  const username = boundedString(value.username == null ? existing.username : value.username, 120).replace(/^@+/, '');
  const platform = boundedString(value.platform == null ? existing.platform : value.platform, 80).toLowerCase();
  if (!url && !username) return null;
  if (url && !isSafeHttpUrl(url)) return null;
  return {
    id: existing.id || boundedString(value.id, 120) || makeId('account'),
    platform,
    username,
    url,
    status: ['confirmed', 'to_review', 'rejected'].includes(value.status || existing.status)
      ? (value.status || existing.status)
      : 'confirmed',
    createdAt: existing.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

function normalizePublicAccounts(value, existing = []) {
  if (!Array.isArray(value)) return [];
  const rows = value.map((account, index) => normalizePublicAccount(account, existing[index] || {})).filter(Boolean);
  return dedupeBy(rows, account => normalizeSearchTerm(account.url || `${account.platform}:${account.username}`)).slice(0, 50);
}

function validatePersonPayload(input = {}, current = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Profil invalide' };
  const listFields = ['aliases', 'usernames', 'aliasEvidence', 'accounts', 'discoveredAccounts', 'positiveKeywords', 'excludeKeywords'];
  const invalidListField = listFields.find(field => Object.prototype.hasOwnProperty.call(input, field) && !Array.isArray(input[field]));
  if (invalidListField) return { error: `${invalidListField} doit etre un tableau` };
  const booleanFields = ['publicOnly', 'safeMode', 'adultConfirmed'];
  const invalidBooleanField = booleanFields.find(field => Object.prototype.hasOwnProperty.call(input, field) && typeof input[field] !== 'boolean');
  if (invalidBooleanField) return { error: `${invalidBooleanField} doit etre un booleen` };
  if (Object.prototype.hasOwnProperty.call(input, 'type') && !PERSON_TYPES.has(input.type)) return { error: 'Type de personne invalide' };
  if (Object.prototype.hasOwnProperty.call(input, 'name') && typeof input.name !== 'string') return { error: 'Nom invalide' };
  if (Object.prototype.hasOwnProperty.call(input, 'displayName') && typeof input.displayName !== 'string') return { error: 'Nom affiche invalide' };
  const merged = current ? { ...current, ...input } : input;
  const name = boundedString(merged.name || merged.displayName, 160);
  const displayName = boundedString(merged.displayName || merged.name, 160);
  const type = PERSON_TYPES.has(merged.type) ? merged.type : (current?.type || 'unknown_public');
  const birthYear = normalizePersonBirthYear(merged.birthYear);
  const accounts = normalizePublicAccounts(merged.accounts, current?.accounts || []);
  if (!name || !displayName) return { error: 'Nom requis' };
  if (merged.birthYear != null && merged.birthYear !== '' && birthYear == null) return { error: 'Annee de naissance invalide' };
  if (Object.prototype.hasOwnProperty.call(input, 'accounts') && accounts.length !== input.accounts.length) {
    return { error: 'Compte public invalide ou duplique' };
  }
  if (merged.publicOnly === false || merged.safeMode === false) return { error: 'Person Finder exige publicOnly et safeMode actifs' };
  if (merged.adultConfirmed === true && isPersonMinorOrAgeAmbiguous({ birthYear })) {
    return { error: 'Le mode NSFW est interdit pour une personne mineure ou dont la majorite est ambigue', code: 'minor_or_age_ambiguous' };
  }
  return {
    value: {
      name,
      displayName,
      type,
      aliases: boundedStringList(merged.aliases, 80, 160),
      usernames: boundedStringList(merged.usernames, 80, 120).map(username => username.replace(/^@+/, '')),
      aliasEvidence: Array.isArray(merged.aliasEvidence) ? merged.aliasEvidence.filter(row => row && typeof row === 'object').slice(0, 100) : [],
      accounts,
      discoveredAccounts: Array.isArray(merged.discoveredAccounts)
        ? merged.discoveredAccounts.filter(row => row && typeof row === 'object').slice(0, 100)
        : (current?.discoveredAccounts || []),
      positiveKeywords: boundedStringList(merged.positiveKeywords, 50, 120),
      excludeKeywords: boundedStringList(merged.excludeKeywords, 50, 120),
      publicOnly: true,
      safeMode: true,
      adultConfirmed: merged.adultConfirmed === true,
      birthYear,
      notes: boundedString(merged.notes, 5000),
      consentMode: boundedString(merged.consentMode || 'public_or_consented', 80) || 'public_or_consented'
    }
  };
}

function personSourcesForDepth(depth = 'normal', requestedSources = '') {
  return plannedPersonSourcesForDepth(depth, requestedSources, SOURCE_META);
}

function buildPersonQueries(person, depth = 'normal') {
  return buildPersonSearchPlan(person, {
    depth,
    sourceIds: personSourcesForDepth(depth),
    sourceMeta: SOURCE_META
  }).queries;
}

function scorePersonMedia(person, item) {
  const rawText = [item?.title, item?.description, item?.accountUrl, item?.url, isSearchPageUrl(item?.link) ? '' : item?.link].filter(Boolean).join(' ');
  const text = normalizeSearchTerm(rawText);
  const confirmedAccounts = normalizePublicAccounts(person.accounts || []).filter(account => account.status === 'confirmed');
  const identities = uniq([
    person.displayName,
    person.name,
    ...(person.aliases || []),
    ...(person.usernames || []),
    ...confirmedAccounts.flatMap(account => [account.username, account.url])
  ]).map(normalizeSearchTerm).filter(Boolean);
  const positives = uniq(person.positiveKeywords || []).map(normalizeSearchTerm).filter(Boolean);
  const negatives = uniq(person.excludeKeywords || []).map(normalizeSearchTerm).filter(Boolean);
  const evidence = [];
  let score = Number.isFinite(Number(item.confidenceScore)) ? Number(item.confidenceScore) : 20;
  const identity = identities.find(term => term && text.includes(term));
  if (identity) {
    score = Math.max(score, 88);
    evidence.push(`identite retrouvee: ${identity}`);
  } else {
    score = Math.min(score, 55);
    evidence.push('identite non confirmee');
  }
  const positiveHits = positives.filter(term => term && text.includes(term));
  if (positiveHits.length) {
    score += Math.min(10, positiveHits.length * 3);
    evidence.push(`contexte associe: ${positiveHits.slice(0, 3).join(', ')}`);
  }
  negatives.forEach(term => {
    if (term && text.includes(term)) {
      score -= 35;
      evidence.push(`mot exclu: ${term}`);
    }
  });
  const expectedBirthYear = normalizePersonBirthYear(person.birthYear);
  const birthClaim = rawText.match(/\b(?:born|birth|naissance|nee?|né(?:e)?)\D{0,20}(19\d{2}|20\d{2})\b/i);
  if (expectedBirthYear && birthClaim) {
    const claimedBirthYear = Number(birthClaim[1]);
    if (claimedBirthYear === expectedBirthYear) {
      score += 8;
      evidence.push(`annee de naissance coherente: ${expectedBirthYear}`);
    } else {
      score -= 55;
      evidence.push(`annee de naissance contradictoire: ${claimedBirthYear}`);
    }
  }
  const accountMatch = confirmedAccounts.find(account => {
    const username = normalizeSearchTerm(account.username);
    const url = normalizeSearchTerm(account.url);
    return (username && text.includes(username)) || (url && text.includes(url));
  });
  if (accountMatch) {
    score = Math.max(score, 94);
    evidence.push(`compte public confirme: ${accountMatch.platform || accountMatch.username || accountMatch.url}`);
  }
  score = Math.max(0, Math.min(100, score));
  return { score, evidence, suggestedStatus: score >= 75 ? 'probable' : 'to_review' };
}

function personRuleMatches(rule, link) {
  const needle = normalizeSearchTerm(rule?.value);
  if (!needle) return false;
  const media = link?.media || link || {};
  const fields = {
    keyword: [media.title, media.description, media.url, media.link, link.query, link.evidence].flat().filter(Boolean).join(' '),
    domain: [media.url, media.link, media.accountUrl].filter(Boolean).map(value => {
      try {
        return new URL(value).hostname;
      } catch {
        return '';
      }
    }).join(' '),
    source: [media.source, media.sourceId, media.sourceLabel].filter(Boolean).join(' '),
    url: [media.url, media.link, media.thumbnail, media.accountUrl].filter(Boolean).join(' '),
    title: [media.title, media.description].filter(Boolean).join(' '),
    query: link?.query || '',
    identity: [media.accountUrl, media.title, ...(link?.evidence || [])].filter(Boolean).join(' '),
    custom: JSON.stringify(link || {})
  };
  return normalizeSearchTerm(fields[rule?.type] || fields.keyword).includes(needle);
}

function applyPersonRules(store, personId, link) {
  const matchedRules = (store.personValidationRules || [])
    .filter(rule => rule.personId === personId && personRuleMatches(rule, link))
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  let status = link.status || 'to_review';
  let personScore = Number.isFinite(Number(link.personScore)) ? Number(link.personScore) : 0;
  matchedRules.forEach(rule => {
    if (rule.action === 'exclude') status = 'excluded';
    if (rule.action === 'false_positive') status = 'false_positive';
    if (rule.action === 'confirm') status = 'confirmed';
    if (rule.action === 'probable') status = 'probable';
    if (rule.action === 'review') status = 'to_review';
    if (rule.action === 'boost') personScore = Math.min(100, personScore + Math.max(1, Math.min(30, Number(rule.boost || 10))));
  });
  return {
    ...link,
    status,
    personScore,
    matchedRules: matchedRules.map(rule => rule.id),
    matchedRuleActions: matchedRules.map(rule => rule.action)
  };
}

function publicOnlyPersonGuard(person = {}) {
  const minorOrAgeAmbiguous = isPersonMinorOrAgeAmbiguous(person);
  const adultConfirmed = person.adultConfirmed === true && !minorOrAgeAmbiguous;
  return {
    publicOnly: person.publicOnly !== false,
    consentMode: person.consentMode || 'public_or_consented',
    safeMode: person.safeMode !== false,
    adultConfirmed,
    minorOrAgeAmbiguous,
    nsfwAllowed: adultConfirmed && person.publicOnly !== false && person.safeMode !== false && !minorOrAgeAmbiguous,
    blocked: ['private_accounts', 'login_bypass', 'private_address', 'private_phone', 'live_location', 'minors']
  };
}

function buildPersonTimeline(store, personId) {
  const person = (store.persons || []).find(item => item.id === personId);
  if (!person) return null;
  const events = [{
    id: `${person.id}:created`,
    type: 'profile_created',
    date: person.createdAt,
    title: `Profil cree: ${person.displayName || person.name}`,
    details: { personId: person.id, personType: person.type }
  }];
  if (person.updatedAt && person.updatedAt !== person.createdAt) {
    events.push({
      id: `${person.id}:updated`,
      type: 'profile_updated',
      date: person.updatedAt,
      title: 'Profil mis a jour',
      details: { personId: person.id }
    });
  }
  const evidenceRows = new Map((person.aliasEvidence || []).map(row => [
    `${row.kind || 'display_name'}:${normalizeIdentityValue(row.value)}`,
    row
  ]));
  [...(person.aliases || []), ...(person.usernames || [])].forEach(value => {
    const kind = (person.usernames || []).includes(value) ? 'username' : 'display_name';
    const evidence = evidenceRows.get(`${kind}:${normalizeIdentityValue(String(value).replace(/^@/, ''))}`);
    events.push({
      id: `${person.id}:alias:${kind}:${stableHash(value)}`,
      type: 'alias_added',
      date: evidence?.updatedAt || evidence?.createdAt || person.createdAt,
      title: `${kind === 'username' ? 'Username' : 'Alias'}: ${value}`,
      status: evidence?.status || 'confirmed',
      details: evidence || { value, kind }
    });
  });
  [...(person.accounts || []), ...(person.discoveredAccounts || [])].forEach(account => {
    events.push({
      id: `${person.id}:account:${account.id || stableHash(account)}`,
      type: 'account_added',
      date: account.updatedAt || account.createdAt || person.createdAt,
      title: `Compte public: ${account.platform || account.username || account.url}`,
      status: account.status || 'confirmed',
      source: account.platform || '',
      details: account
    });
  });
  (store.personMediaLinks || []).filter(link => link.personId === person.id).forEach(link => {
    events.push({
      id: `${link.id}:discovered`,
      type: 'media_discovered',
      date: link.createdAt,
      title: link.media?.title || 'Media trouve',
      status: link.status,
      mediaType: link.mediaType,
      source: link.media?.source || link.media?.sourceId || '',
      details: { linkId: link.id, query: link.query, evidence: link.evidence || [] }
    });
    if (link.validatedAt) {
      events.push({
        id: `${link.id}:validated`,
        type: 'media_validated',
        date: link.validatedAt,
        title: `Validation: ${link.media?.title || 'Media'}`,
        status: link.status,
        mediaType: link.mediaType,
        source: link.media?.source || link.media?.sourceId || '',
        details: { linkId: link.id, note: link.validationNote || '' }
      });
    }
  });
  (store.personSearchRuns || []).filter(run => run.personId === person.id).forEach(run => {
    events.push({
      id: `${run.id}:finished`,
      type: 'search_completed',
      date: run.finishedAt || run.startedAt,
      title: `Recherche ${run.depth || 'normal'}: ${Number(run.created || 0)} media(s) lie(s)`,
      status: run.failures?.length ? 'partial' : 'completed',
      details: {
        runId: run.id,
        sources: run.sources || [],
        queries: run.queries || [],
        created: run.created || 0,
        failures: run.failures || []
      }
    });
  });
  (store.personValidationRules || []).filter(rule => rule.personId === person.id).forEach(rule => {
    events.push({
      id: `${rule.id}:created`,
      type: 'rule_created',
      date: rule.createdAt,
      title: `Regle ${rule.type}: ${rule.value}`,
      status: rule.action,
      details: rule
    });
  });
  return events
    .filter(event => event.date)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

function filterPersonTimeline(events, query = {}) {
  let filtered = [...(events || [])];
  if (query.type && query.type !== 'all') filtered = filtered.filter(event => event.type === query.type);
  if (query.status && query.status !== 'all') filtered = filtered.filter(event => event.status === query.status);
  if (query.source && query.source !== 'all') filtered = filtered.filter(event => normalizeSearchTerm(event.source) === normalizeSearchTerm(query.source));
  if (query.mediaType && query.mediaType !== 'all') filtered = filtered.filter(event => event.mediaType === query.mediaType);
  if (query.from) filtered = filtered.filter(event => String(event.date) >= String(query.from));
  if (query.to) filtered = filtered.filter(event => String(event.date) <= String(query.to));
  if (query.q) {
    const needle = normalizeSearchTerm(query.q);
    filtered = filtered.filter(event => normalizeSearchTerm(JSON.stringify(event)).includes(needle));
  }
  if (query.sort === 'oldest') filtered.reverse();
  return filtered;
}

const DEFAULT_IDENTITY_SOURCES = ['wikidata', 'wikipedia', 'tvmaze', 'openlibrary', 'github', 'musicbrainz', 'bluesky', 'mastodon', 'linktree', 'beacons', 'allmylinks', 'carrd'];

async function resolveIdentityProfile(person, options = {}) {
  const guard = publicOnlyPersonGuard(person);
  if (options.includeNsfw === true && !guard.nsfwAllowed) {
    const error = new Error(guard.minorOrAgeAmbiguous ? 'NSFW interdit pour un age mineur ou ambigu' : 'Confirmation 18+ requise');
    error.code = guard.minorOrAgeAmbiguous ? 'minor_or_age_ambiguous' : 'adult_confirmation_required';
    throw error;
  }
  const defaults = options.includeNsfw === true ? [...DEFAULT_IDENTITY_SOURCES, 'stashdb', 'iafd', 'theporndb'] : DEFAULT_IDENTITY_SOURCES;
  const requested = uniq(String(options.sources || defaults.join(',')).split(',')).filter(source => SOURCE_META[source]);
  const selected = requested.filter(source => !NSFW_SOURCES.has(source) || (options.includeNsfw === true && person.adultConfirmed === true));
  const payload = await scrapeImageSearchWithFallback(person.displayName || person.name, selected.join(','), {
    safe: !selected.some(source => NSFW_SOURCES.has(source)),
    adultConfirmed: person.adultConfirmed === true,
    matchMode: 'smart',
    riskMode: 'cautious',
    imageLimit: 12,
    videoLimit: 8,
    identityContext: {
      birthYear: person.birthYear,
      type: person.type,
      positiveKeywords: person.positiveKeywords || [],
      excludeKeywords: person.excludeKeywords || []
    }
  });
  const accounts = uniq(Object.values(payload.status || {}).flatMap(status => status.accounts || []));
  const updated = applyIdentityEvidenceToPerson(person, payload.aliases || [], accounts);
  let candidates = [];
  mutateStore(store => {
    store.persons = store.persons.map(row => row.id === person.id ? updated : row);
    candidates = upsertAliasCandidates(store, payload.aliases || [], {
      personId: person.id,
      query: person.displayName || person.name,
      status: 'probable'
    });
  });
  return { person: updated, aliases: payload.aliases || [], candidates, accounts, status: payload.status, media: { images: payload.images, videos: payload.videos } };
}

app.get('/api/health', (req, res) => {
  const scope = currentStoreScope();
  const store = readStore();
  const remoteStatus = REMOTE_STORE.status(scope.id);
  res.json({
    ok: true,
    app: 'MediaGatherer',
    version: APP_VERSION,
    security: {
      writeTokenConfigured: Boolean(process.env.APP_WRITE_TOKEN),
      writeMode: process.env.APP_WRITE_TOKEN ? 'token-protected' : (process.env.VERCEL ? 'isolated-browser-session' : 'local-single-user'),
      connectionCredentials: 'isolated-session-memory',
      connectionSessionTtlMs: SESSION_CONNECTION_TTL_MS,
      dataSessionTtlMs: DATA_SESSION_TTL_MS,
      proxyMaxBytes: MAX_PROXY_BYTES
    },
    storage: {
      mode: REMOTE_STORE.enabled ? 'upstash-redis-rest' : 'json',
      persistent: REMOTE_STORE.enabled ? remoteStatus.state !== 'error' : !IS_VOLATILE_STORAGE,
      scope: scope.type === 'session' ? 'isolated-browser-session' : 'global-single-user',
      warning: remoteStatus.state === 'error' ? 'Redis est indisponible. Les modifications distantes sont suspendues.' : IS_VOLATILE_STORAGE && !REMOTE_STORE.enabled ? 'Stockage Vercel temporaire et isole par navigateur; configurez KV_REST_API_URL et KV_REST_API_TOKEN pour le rendre durable.' : null,
      remote: {
        ...remoteStatus,
        key: scope.type === 'session' ? `${process.env.MEDIAGATHERER_REMOTE_KEY || 'mediagatherer:store'}:session:<isolated>` : remoteStatus.key,
        scope: scope.type
      },
      historyCount: store.history.length,
      collectionCount: store.collection.length,
      personCount: store.persons.length,
      personMediaCount: store.personMediaLinks.length,
      aliasCandidateCount: store.aliasCandidates.length,
      cacheEntries: Object.keys(store.cache || {}).length
    },
    sourceRegistry: {
      total: Object.keys(SOURCE_META).length,
      nsfw: Object.values(SOURCE_META).filter(source => source.nsfw).length,
      identity: Object.values(SOURCE_META).filter(source => source.category === 'identity' || source.purpose === 'identity').length,
      adapters: Object.keys(SOURCE_META).length - Object.values(SOURCE_META).filter(source => !source.adapter).length
    },
    modules: {
      mediaFinder: true,
      personFinder: true,
      aliasWorkflow: true,
      collection: true,
      exports: true,
      cache: true,
      queue: 'cooperative-step-worker',
      connections: 'isolated-session-or-environment',
      desktop: 'node-standalone-build'
    }
  });
});

app.get('/api/storage/status', (req, res) => {
  const scope = currentStoreScope();
  const store = readStore();
  const remoteStatus = REMOTE_STORE.status(scope.id);
  res.json({ mode: REMOTE_STORE.enabled ? 'upstash-redis-rest' : 'json', persistent: REMOTE_STORE.enabled ? remoteStatus.state !== 'error' : !IS_VOLATILE_STORAGE, volatile: IS_VOLATILE_STORAGE && !REMOTE_STORE.enabled, scope: scope.type === 'session' ? 'isolated-browser-session' : 'global-single-user', remote: {
    ...remoteStatus,
    key: scope.type === 'session' ? `${process.env.MEDIAGATHERER_REMOTE_KEY || 'mediagatherer:store'}:session:<isolated>` : remoteStatus.key,
    scope: scope.type
  }, path: process.env.VERCEL ? null : storePathForScope(scope), exportDir: process.env.VERCEL ? null : EXPORT_DIR, counts: {
    history: store.history.length,
    collection: store.collection.length,
    persons: store.persons.length,
    personMediaLinks: store.personMediaLinks.length,
    aliasCandidates: store.aliasCandidates.length
  } });
});

function searchSourceIds(value = 'duckduckgo') {
  return uniq(String(value).split(',')).filter(source => Object.hasOwn(SOURCE_META, source));
}

app.get('/api/search', searchLimiter, async (req, res) => {
  const query = String(req.query.q || '').trim();
  if (!query) return res.status(400).json({ error: 'Parametre q requis' });
  if (query.length > 160) return res.status(400).json({ error: 'Requete trop longue' });
  const selectedSourceIds = searchSourceIds(req.query.sources);
  if (!selectedSourceIds.length) return res.status(400).json({ error: 'Sélectionnez une source valide.' });
  const sources = selectedSourceIds.join(',');
  const safeRequested = String(req.query.safe || 'true') !== 'false';
  const adultGuard = adultSearchGuard({ safe: safeRequested, selectedSources: selectedSourceIds, nsfwSources: NSFW_SOURCES, adultConfirmed: String(req.query.adultConfirmed || 'false') === 'true' });
  if (!adultGuard.allowed) return res.status(403).json({ error: adultGuard.reason, code: 'adult_confirmation_required' });
  const options = {
    safe: safeRequested,
    adultConfirmed: adultGuard.adultConfirmed,
    mediaKind: req.query.media || 'both',
    matchMode: ['strict', 'smart', 'broad'].includes(req.query.mode) ? req.query.mode : 'smart',
    riskMode: req.query.risk === 'balanced' ? 'balanced' : 'cautious',
    size: ['Small', 'Medium', 'Large', 'Wallpaper'].includes(req.query.size) ? req.query.size : '',
    type: ['photo', 'gif'].includes(req.query.type) ? req.query.type : ''
  };
  const cacheKey = stableHash({ version: CACHE_SCHEMA_VERSION, query, sources, ...options });
  const recordHistory = req.query.record !== 'false';
  const store = readStore();
  const cached = store.cache?.[cacheKey];
  const allSuccessful = result => sources.split(',').every(id => result?.status?.[id]?.success === true && !result.status[id].skipped);
  if (!req.query.fresh && allSuccessful(cached?.payload) && Date.now() - cached.createdAt < CACHE_TTL_MS) {
    let historyEntry = null;
    if (recordHistory) {
      historyEntry = { id: makeId('hist'), query, sources: sources.split(','), createdAt: new Date().toISOString(), imagesCount: cached.payload.images.length, videosCount: cached.payload.videos.length, options, cached: true };
      mutateStore(latestStore => {
        latestStore.history.unshift(historyEntry);
        latestStore.history = latestStore.history.slice(0, 200);
      });
    }
    return res.json({ ...cached.payload, cached: true, historyEntry });
  }
  const payload = await scrapeImageSearchWithFallback(query, sources, options);
  if (req.query.fresh && cached?.payload && Date.now() - cached.createdAt < CACHE_TTL_MS) {
    payload.images = dedupeBestMedia([...(cached.payload.images || []), ...(payload.images || [])]);
    payload.videos = dedupeBestMedia([...(cached.payload.videos || []), ...(payload.videos || [])]);
    payload.aliases = dedupeBy([...(cached.payload.aliases || []), ...(payload.aliases || [])], alias => `${alias.kind || 'alias'}:${normalizeSearchTerm(alias.value)}`);
    Object.entries(payload.status || {}).forEach(([sourceId, sourceStatus]) => {
      const imagesCount = payload.images.filter(item => item.sourceId === sourceId).length;
      const videosCount = payload.videos.filter(item => item.sourceId === sourceId).length;
      payload.status[sourceId] = {
        ...sourceStatus,
        imagesCount,
        videosCount,
        cacheCarryForward: true,
        note: [sourceStatus.note, 'resultats precedents conserves pendant le refresh'].filter(Boolean).join('; ')
      };
    });
    payload.cacheCarryForward = true;
  }
  filterMediaKind(payload, options.mediaKind);
  let historyEntry = null;
  mutateStore(latestStore => {
    // A temporary outage or missing API key must never be replayed as a 24-hour empty result.
    if (allSuccessful(payload)) latestStore.cache[cacheKey] = { key: cacheKey, createdAt: Date.now(), query, sources, options, payload };
    if (recordHistory) {
      historyEntry = { id: makeId('hist'), query, sources: sources.split(','), createdAt: new Date().toISOString(), imagesCount: payload.images.length, videosCount: payload.videos.length, options };
      latestStore.history.unshift(historyEntry);
      latestStore.history = latestStore.history.slice(0, 200);
    }
  });
  res.json({ ...payload, historyEntry });
});

const WAYBACK_BLOCKED_DOMAINS = [
  'bing.com', 'duckduckgo.com', 'google.com', 'search.brave.com', 'youtube.com', 'flickr.com',
  'wikimedia.org', 'mediawiki.org', 'gstatic.com', 'googleusercontent.com', 'archive.org'
];

function normalizeWaybackHost(value) {
  try {
    const candidate = /^https?:\/\//i.test(String(value || '')) ? String(value) : `https://${String(value || '')}`;
    const host = new URL(candidate).hostname.replace(/^www\./, '').toLowerCase();
    if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(host)) return null;
    if (WAYBACK_BLOCKED_DOMAINS.some(domain => host === domain || host.endsWith(`.${domain}`))) return null;
    return host;
  } catch {
    return null;
  }
}

function collectSourceStatusUrls(status = {}) {
  const values = [];
  Object.values(status || {}).forEach(sourceStatus => {
    ['accounts', 'discoveredPageSamples', 'pageSamples', 'pages'].forEach(key => {
      (Array.isArray(sourceStatus?.[key]) ? sourceStatus[key] : []).forEach(entry => {
        const url = typeof entry === 'string' ? entry : entry?.url;
        if (url) values.push(url);
      });
    });
  });
  return uniq(values);
}

function isRelevantWaybackDomain(host, query) {
  const hostKey = compactSearchTerm(host);
  const queryKey = compactSearchTerm(query);
  if (!hostKey || !queryKey) return false;
  if (hostKey.includes(queryKey)) return true;
  const tokens = searchTokens(query).map(compactSearchTerm).filter(token => token.length >= 3);
  return tokens.length > 1 && tokens.every(token => hostKey.includes(token));
}

function guessWaybackDomains(query) {
  const raw = normalizeSearchTerm(query).replace(/^@/, '');
  if (!raw || /\s/.test(raw) || !/^[a-z0-9._-]{3,40}$/i.test(raw)) return [];
  const slug = compactSearchTerm(raw);
  if (slug.length < 3) return [];
  return [
    `${slug}.com`,
    `${slug}.tumblr.com`,
    `the${slug}.weebly.com`,
    `${slug}.weebly.com`,
    `${slug}.net`,
    `${slug}.org`,
    `${slug}.wordpress.com`,
    `${slug}.blogspot.com`
  ];
}

function buildWaybackCdxUrls(domain, limit = 1000) {
  const common = {
    output: 'json',
    fl: 'original,timestamp,mimetype',
    collapse: 'urlkey',
    limit: String(limit)
  };
  const build = (url, matchType = '') => {
    const params = new URLSearchParams({ url, ...common });
    if (matchType) params.set('matchType', matchType);
    params.append('filter', 'statuscode:200');
    return `https://web.archive.org/cdx/search/cdx?${params.toString()}`;
  };
  return [
    build(domain, 'domain'),
    build(`${domain}/*`),
    build(`*.${domain}/*`)
  ];
}

function normalizeWaybackCdxPayload(payload) {
  if (Array.isArray(payload)) return payload;
  if (typeof payload !== 'string') return null;
  try {
    const parsed = JSON.parse(payload);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function waybackMediaFromRows(rows, domain, query, limits = {}) {
  const images = [];
  const videos = [];
  const imageLimit = Number.isFinite(limits.imageLimit) ? limits.imageLimit : 5;
  const videoLimit = Number.isFinite(limits.videoLimit) ? limits.videoLimit : 5;
  let filteredUiAssets = 0;
  for (const row of (Array.isArray(rows) ? rows.slice(1) : [])) {
    const [original, timestamp, mimetype = ''] = row || [];
    if (!original || !timestamp) continue;
    const isImage = String(mimetype).startsWith('image');
    const isVideo = String(mimetype).startsWith('video');
    if (!isImage && !isVideo) continue;
    if (isImage && isLikelyUiAsset(original, original)) {
      filteredUiAssets += 1;
      continue;
    }
    const archived = `https://web.archive.org/web/${timestamp}if_/${original}`;
    const item = enrichMedia({
      url: archived,
      thumbnail: isImage ? archived : '',
      link: `https://web.archive.org/web/${timestamp}/${original}`,
      title: original,
      trustedContext: true,
      archivedDomain: domain
    }, query, 'wayback', isVideo ? 'video' : 'image');
    if (isVideo && videos.length < videoLimit) videos.push(item);
    if (isImage && images.length < imageLimit) images.push(item);
    if (images.length >= imageLimit && videos.length >= videoLimit) break;
  }
  return { images, videos, filteredUiAssets };
}

async function scrapeWaybackSource(query, options = {}) {
  const imageLimit = options.imageLimit || 5;
  const videoLimit = options.videoLimit || 5;
  const timeout = Math.max(4000, Math.min(Number(options.timeout) || 9000, 10000));
  const notes = [];
  const attempts = [];
  let officialDomains = [];
  let hostLookupSucceeded = false;
  try {
    const hostData = await fetchText(`https://web.archive.org/__wb/search/host?q=${encodeURIComponent(query)}`, { timeout });
    hostLookupSucceeded = true;
    officialDomains = (hostData?.hosts || [])
      .map(host => normalizeWaybackHost(host.display_name || host.host || host.url))
      .filter(host => host && isRelevantWaybackDomain(host, query));
    notes.push(`${officialDomains.length} domaine(s) via la recherche officielle Wayback`);
  } catch (error) {
    notes.push(`recherche de domaines: ${error.message}`);
  }

  const domains = uniq([...officialDomains, ...guessWaybackDomains(query)]).slice(0, 4);
  const images = [];
  const videos = [];
  let successfulCdx = 0;
  let filteredUiAssets = 0;
  for (const domain of domains) {
    let rows = null;
    for (const candidateUrl of buildWaybackCdxUrls(domain, 250).slice(0, 2)) {
      try {
        const payload = await fetchText(candidateUrl, { timeout });
        rows = normalizeWaybackCdxPayload(payload);
        attempts.push({ domain, success: Boolean(rows), rows: rows?.length || 0 });
        if (rows) break;
      } catch (error) {
        attempts.push({ domain, success: false, error: error.message });
      }
    }
    if (!rows) continue;
    successfulCdx += 1;
    const parsed = waybackMediaFromRows(rows, domain, query, {
      imageLimit: Math.max(0, imageLimit - images.length),
      videoLimit: Math.max(0, videoLimit - videos.length)
    });
    images.push(...parsed.images);
    videos.push(...parsed.videos);
    filteredUiAssets += parsed.filteredUiAssets;
    if (images.length >= imageLimit && videos.length >= videoLimit) break;
  }
  const uniqueImages = dedupeBestMedia(images).slice(0, imageLimit);
  const uniqueVideos = dedupeBestMedia(videos).slice(0, videoLimit);
  const total = uniqueImages.length + uniqueVideos.length;
  const reachable = hostLookupSucceeded || successfulCdx > 0;
  const rateLimitedResponses = attempts.filter(attempt => /HTTP 429/i.test(attempt.error || '')).length;
  return {
    images: uniqueImages,
    videos: uniqueVideos,
    status: {
      success: reachable,
      available: reachable,
      directReachable: reachable,
      fallbackUsed: officialDomains.length === 0 && domains.length > 0,
      adapter: 'wayback-host-search+cdx',
      imagesCount: uniqueImages.length,
      videosCount: uniqueVideos.length,
      pagesDiscovered: domains.length,
      pagesCrawled: successfulCdx,
      accounts: domains.map(domain => `https://${domain}/`),
      pageSamples: domains.map(domain => ({ url: `https://${domain}/`, title: domain })),
      filteredUiAssets,
      rateLimitedResponses,
      attempts,
      note: `${notes.join('; ')}; ${successfulCdx}/${domains.length} domaine(s) interroge(s) via CDX`,
      zeroReason: total ? '' : (rateLimitedResponses && successfulCdx === 0 ? 'rate_limited' : (reachable ? 'no_archived_public_media' : 'source_unreachable'))
    }
  };
}

app.get('/api/wayback/hosts', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json({ domains: [] });
  const safeRequested = String(req.query.safe || 'true') !== 'false';
  const adultConfirmed = String(req.query.adultConfirmed || 'false') === 'true';
  if (!safeRequested && !adultConfirmed) {
    return res.status(403).json({ error: 'Confirmation 18+ requise pour la decouverte Wayback NSFW', code: 'adult_confirmation_required' });
  }

  let officialDomains = [];
  let officialError = '';
  try {
    const hostData = await fetchText(`https://web.archive.org/__wb/search/host?q=${encodeURIComponent(q)}`, { timeout: 6000 });
    officialDomains = (hostData?.hosts || [])
      .map(host => normalizeWaybackHost(host.display_name || host.host || host.url))
      .filter(host => host && isRelevantWaybackDomain(host, q));
  } catch (error) {
    officialError = error.message;
  }

  let engineDomains = [];
  let statusUrls = [];
  if (!officialDomains.length) {
    const result = await scrapeImageSearchWithFallback(q, 'duckduckgo,bing', {
      safe: safeRequested,
      adultConfirmed,
      matchMode: 'smart',
      riskMode: 'balanced',
      imageLimit: 12,
      videoLimit: 6,
      timeout: 8000
    });
    statusUrls = collectSourceStatusUrls(result.status);
    engineDomains = [...result.images, ...result.videos]
      .map(item => item.link || item.url)
      .concat(statusUrls)
      .map(normalizeWaybackHost)
      .filter(host => host && isRelevantWaybackDomain(host, q));
  }
  const guessedDomains = guessWaybackDomains(q);
  const domains = uniq([...officialDomains, ...engineDomains, ...guessedDomains])
    .slice(0, 12);
  res.json({
    query: q,
    domains,
    diagnostics: {
      officialWaybackHosts: officialDomains.length,
      engineCandidates: engineDomains.length,
      statusUrlsConsidered: statusUrls.length,
      guessedCandidates: guessedDomains.length,
      engineFallbackUsed: officialDomains.length === 0,
      officialError: officialError || null
    }
  });
});

app.get('/api/wayback/cdx', async (req, res) => {
  const domain = String(req.query.domain || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
  if (!domain) return res.status(400).json({ error: 'domain requis' });
  if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(domain)) return res.status(400).json({ error: 'domain invalide' });
  try {
    const candidateUrls = buildWaybackCdxUrls(domain, 1000);
    const attempts = [];
    let rows = null;
    let selectedUrl = '';
    for (let index = 0; index < candidateUrls.length; index += 1) {
      const candidateUrl = candidateUrls[index];
      try {
        const payload = await fetchText(candidateUrl, { timeout: index === 0 ? 18000 : 30000 });
        const normalized = normalizeWaybackCdxPayload(payload);
        attempts.push({ mode: index === 0 ? 'domain' : 'wildcard', success: Boolean(normalized), rows: normalized?.length || 0 });
        if (normalized) {
          rows = normalized;
          selectedUrl = candidateUrl;
          break;
        }
      } catch (error) {
        attempts.push({ mode: index === 0 ? 'domain' : 'wildcard', success: false, error: error.message });
      }
    }
    if (!rows) throw new Error(attempts.at(-1)?.error || 'Reponse CDX invalide');
    const parsed = Array.isArray(rows) ? rows.slice(1) : [];
    const images = [];
    const videos = [];
    let filteredUiAssets = 0;
    parsed.forEach(row => {
      const original = row[0];
      const timestamp = row[1];
      const mimetype = row[2] || '';
      if (!original || !timestamp) return;
      if (mimetype.startsWith('image') && isLikelyUiAsset(original, original)) {
        filteredUiAssets += 1;
        return;
      }
      const archived = `https://web.archive.org/web/${timestamp}if_/${original}`;
      const item = enrichMedia({ url: archived, thumbnail: archived, link: `https://web.archive.org/web/${timestamp}/${original}`, title: original, trustedContext: true, archivedDomain: domain }, req.query.q || domain, 'wayback', mimetype.startsWith('video') ? 'video' : 'image');
      if (mimetype.startsWith('video')) videos.push(item); else if (mimetype.startsWith('image')) images.push(item);
    });
    const uniqueImages = dedupeBestMedia(images).slice(0, 1000);
    const uniqueVideos = dedupeBestMedia(videos).slice(0, 250);
    res.json({
      success: true,
      domain,
      images: uniqueImages,
      videos: uniqueVideos,
      diagnostics: {
        rowsReceived: parsed.length,
        snapshotCount: new Set(parsed.map(row => row?.[1]).filter(Boolean)).size,
        filteredUiAssets,
        nameFilterApplied: false,
        truncated: images.length > uniqueImages.length || videos.length > uniqueVideos.length,
        queryMode: selectedUrl.includes('matchType=domain') ? 'domain' : 'wildcard-fallback',
        attempts
      }
    });
  } catch (error) {
    const status = /(URL|bloqu|interdit|local|privee|Port)/i.test(error.message) ? 400 : 502;
    res.status(status).json({ success: false, error: error.message, images: [], videos: [] });
  }
});

async function searchArchiveOrg(req, res) {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json({ images: [], videos: [] });
  try {
    const url = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(q)}+AND+(mediatype:image+OR+mediatype:movies)&fl[]=identifier,title,mediatype&rows=50&output=json`;
    const data = await fetchText(url, { timeout: 15000 });
    const docs = data?.response?.docs || [];
    const images = [];
    const videos = [];
    docs.forEach(doc => {
      const thumb = `https://archive.org/services/img/${doc.identifier}`;
      const item = enrichMedia({ url: doc.mediatype === 'movies' ? `https://archive.org/details/${doc.identifier}` : thumb, thumbnail: thumb, link: `https://archive.org/details/${doc.identifier}`, title: doc.title || doc.identifier }, q, 'wayback', doc.mediatype === 'movies' ? 'video' : 'image');
      if (doc.mediatype === 'movies') videos.push(item); else images.push(item);
    });
    res.json({ success: true, source: 'archive.org', images, videos });
  } catch (error) {
    res.status(502).json({ success: false, error: error.message, images: [], videos: [] });
  }
}
app.get('/api/archive/search', searchArchiveOrg);
app.get('/api/wayback/archive', (req, res) => {
  res.setHeader('deprecation', 'true');
  return searchArchiveOrg(req, res);
});

app.get('/api/account/scrape', searchLimiter, async (req, res) => {
  const requestedUrl = String(req.query.url || '');
  try {
    const url = await validatePublicMediaUrl(requestedUrl);
    const requestedSource = SOURCE_IDS.find(id => hostMatchesSource(url, id));
    const accountGuard = adultSearchGuard({ safe: String(req.query.safe || 'true') !== 'false', selectedSources: requestedSource ? [requestedSource] : [], nsfwSources: NSFW_SOURCES, adultConfirmed: String(req.query.adultConfirmed || 'false') === 'true' });
    if (!accountGuard.allowed) return res.status(403).json({ error: accountGuard.reason, code: 'adult_confirmation_required' });
    const page = await fetchPage(url, { timeout: 15000 });
    const query = String(req.query.q || '').trim();
    const accountMode = req.query.accountMode === 'strict' ? 'strict' : 'complete';
    const sourceId = SOURCE_IDS.find(id => hostMatchesSource(page.finalUrl, id)) || 'account';
    const extractionQuery = accountMode === 'strict' ? query : '';
    const rescore = item => {
      const candidate = { ...item, trustedContext: accountMode === 'complete', link: page.finalUrl };
      delete candidate.confidenceScore;
      delete candidate.confidenceLabel;
      delete candidate.matchReasons;
      return enrichMedia(candidate, query || new URL(page.finalUrl).hostname, sourceId, inferMediaType(candidate));
    };
    let images = extractImagesFromHtml(page.html, page.finalUrl, extractionQuery, sourceId, 120).map(rescore);
    let videos = extractLinksAsVideos(page.html, page.finalUrl, extractionQuery, sourceId, 80).map(rescore);
    if (accountMode === 'strict') {
      images = filterBySearchMode(images, 'strict');
      videos = filterBySearchMode(videos, 'strict');
    }
    const payload = {
      success: true,
      images,
      videos,
      status: { [sourceId]: { success: true, adapter: 'public-account', imagesCount: images.length, videosCount: videos.length, note: `page publique scannee en mode ${accountMode}` } }
    };
    filterMediaKind(payload, req.query.media || 'both');
    res.json(payload);
  } catch (error) {
    const status = /(URL|bloqu|interdit|local|privee|Port)/i.test(error.message) ? 400 : 502;
    res.status(status).json({ success: false, error: error.message, images: [], videos: [] });
  }
});

app.get('/api/proxy', proxyLimiter, async (req, res) => {
  try {
    const resume = resumeHeaders(req.headers, MAX_PROXY_BYTES);
    if (!resume) return res.status(416).json({ error: 'Plage d’octets invalide' });
    const upstream = await requestPublicUrl(req.query.url, {
      responseType: 'stream',
      timeout: 18000,
      redirectLimit: 3,
      maxContentLength: MAX_PROXY_BYTES,
      maxBodyLength: MAX_PROXY_BYTES,
      headers: {
        ...resume,
        accept: 'image/avif,image/webp,image/apng,image/*,video/*,*/*;q=0.8'
      }
    });
    if (upstream.status >= 400) {
      upstream.data.destroy();
      return res.status(upstream.status).json({ error: `Media distant HTTP ${upstream.status}` });
    }
    const contentType = String(upstream.headers['content-type'] || 'application/octet-stream').toLowerCase();
    const requestedUrl = String(req.query.url || '');
    const octetStreamLooksLikeMedia = contentType === 'application/octet-stream' && /\.(?:avif|gif|jpe?g|png|webp|bmp|mp4|m4v|mov|webm|ogv)(?:[?#]|$)/i.test(requestedUrl);
    if (!/^(image|video)\//.test(contentType) && !octetStreamLooksLikeMedia) {
      upstream.data.destroy();
      return res.status(415).json({ error: 'Type media non supporte' });
    }
    const { error, headers, maxBytes } = rangeResponse(resume, upstream, MAX_PROXY_BYTES);
    if (error) {
      upstream.data.destroy();
      return res.status(error).json({ error: error === 413 ? 'Média trop volumineux' : 'Plage distante incohérente' });
    }
    res.status(upstream.status).set(headers);
    res.on('close', () => upstream.data.destroy());
    let bytes = 0;
    res.setHeader('content-type', contentType);
    res.setHeader('cache-control', upstream.status === 206 ? 'private, no-store' : 'private, max-age=86400');
    upstream.data.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        upstream.data.destroy();
        res.destroy(new Error('Media trop volumineux'));
      }
    });
    upstream.data.on('error', error => {
      res.destroy(error);
    });
    upstream.data.pipe(res);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

const CONNECTION_PROVIDERS = {
  youtube: { label: 'YouTube Data API', env: ['YOUTUBE_API_KEY'], unlocks: 'Recherchez des vidéos publiques via l’API officielle de YouTube.', fields: [{ name: 'apiKey', label: 'Clé API', type: 'password', required: true }] },
  flickr: { label: 'Flickr API', env: ['FLICKR_API_KEY'], unlocks: 'Recherchez des photos publiques via l’API officielle de Flickr.', fields: [{ name: 'apiKey', label: 'Clé API', type: 'password', required: true }] },
  google: { label: 'Google Programmable Search', env: ['GOOGLE_API_KEY'], unlocks: 'Recherchez des images avec le moteur Google préconfiguré ou indiquez votre propre identifiant CX.', fields: [{ name: 'apiKey', label: 'Clé API', type: 'password', required: true }, { name: 'cx', label: 'Identifiant du moteur (CX)', type: 'text', required: false, defaultValue: DEFAULT_GOOGLE_CX }] },
  brave: { label: 'Brave Search API', env: ['BRAVE_API_KEY'], unlocks: 'Recherchez des images via l’API officielle de Brave.', fields: [{ name: 'apiKey', label: 'Clé API', type: 'password', required: true }] },
  tmdb: { label: 'TMDB API', env: ['TMDB_API_KEY'], unlocks: 'Consultez les noms, portraits et profils publics de TMDB.', fields: [{ name: 'apiKey', label: 'Clé API', type: 'password', required: true }] },
  imgur: { label: 'Imgur API', env: ['IMGUR_CLIENT_ID'], unlocks: 'Parcourez les galeries publiques d’Imgur.', fields: [{ name: 'clientId', label: 'Identifiant client', type: 'password', required: true }] },
  tumblr: { label: 'Tumblr API', env: ['TUMBLR_API_KEY'], unlocks: 'Trouvez des publications et des médias publics sur Tumblr.', fields: [{ name: 'apiKey', label: 'Clé API', type: 'password', required: true }] },
  twitch: { label: 'Twitch Helix', env: ['TWITCH_CLIENT_ID', 'TWITCH_CLIENT_SECRET'], unlocks: 'Recherchez des comptes et des clips publics avec votre application Twitch.', fields: [{ name: 'clientId', label: 'Identifiant client', type: 'password', required: true }, { name: 'clientSecret', label: 'Secret client', type: 'password', required: true }] },
  mastodon: { label: 'Mastodon', env: ['MASTODON_ACCESS_TOKEN'], unlocks: 'Recherchez des comptes et des médias publics sur votre instance Mastodon.', fields: [{ name: 'instance', label: 'Instance', type: 'text', required: true }, { name: 'accessToken', label: 'Jeton d’accès personnel', type: 'password', required: false }] },
  peertube: { label: 'PeerTube', env: ['PEERTUBE_INSTANCE'], unlocks: 'Trouvez des vidéos sur votre instance PeerTube.', fields: [{ name: 'instance', label: 'Instance', type: 'text', required: true }] },
  searxng: { label: 'SearXNG', env: ['SEARXNG_INSTANCE'], unlocks: 'Recherchez des images et des vidéos via une instance SearXNG proposant le format JSON.', fields: [{ name: 'instance', label: 'Instance SearXNG', type: 'text', required: true }] },
  lemmy: { label: 'Lemmy', env: ['LEMMY_INSTANCE'], unlocks: 'Parcourez les publications, comptes et médias publics du réseau Lemmy.', fields: [{ name: 'instance', label: 'Instance', type: 'text', required: false, defaultValue: 'https://lemmy.world' }, { name: 'accessToken', label: 'Jeton d’accès personnel', type: 'password', required: false }] },
  pixelfed: { label: 'Pixelfed', env: ['PIXELFED_INSTANCE'], unlocks: 'Explorez les profils et les photos publiques du réseau Pixelfed.', fields: [{ name: 'instance', label: 'Instance', type: 'text', required: false, defaultValue: 'https://pixelfed.social' }, { name: 'accessToken', label: 'Jeton d’accès personnel', type: 'password', required: false }] },
  github: { label: 'GitHub', env: ['GITHUB_TOKEN'], unlocks: 'Profitez de quotas étendus pour les profils, avatars et alias publics.', fields: [{ name: 'token', label: 'Jeton d’accès personnel', type: 'password', required: false }] },
  podcastindex: { label: 'Podcast Index', env: ['PODCAST_INDEX_API_KEY', 'PODCAST_INDEX_API_SECRET'], unlocks: 'Recherchez des podcasts et leurs illustrations publiques.', fields: [{ name: 'apiKey', label: 'Clé API', type: 'password', required: true }, { name: 'apiSecret', label: 'Clé secrète', type: 'password', required: true }] },
  pexels: { label: 'Pexels API', env: ['PEXELS_API_KEY'], unlocks: 'Explorez les photos et vidéos Pexels en haute résolution.', fields: [{ name: 'apiKey', label: 'Clé API', type: 'password', required: true }] },
  giphy: { label: 'GIPHY API', env: ['GIPHY_API_KEY'], unlocks: 'Recherchez des GIF et des images animées publiques.', fields: [{ name: 'apiKey', label: 'Clé API', type: 'password', required: true }] },
  gelbooru: { label: 'Gelbooru DAPI', env: ['GELBOORU_API_KEY', 'GELBOORU_USER_ID'], unlocks: 'Utilisez vos quotas DAPI pour les illustrations réservées aux adultes.', fields: [{ name: 'apiKey', label: 'Clé API', type: 'password', required: false }, { name: 'userId', label: 'Identifiant utilisateur', type: 'password', required: false }] },
  danbooru: { label: 'Danbooru API', env: ['DANBOORU_LOGIN', 'DANBOORU_API_KEY'], unlocks: 'Utilisez vos quotas personnels pour les illustrations réservées aux adultes.', fields: [{ name: 'login', label: 'Nom d’utilisateur', type: 'text', required: false }, { name: 'apiKey', label: 'Clé API', type: 'password', required: false }] },
  stashdb: { label: 'StashDB GraphQL', env: ['STASHDB_API_KEY'], unlocks: 'Consultez les métadonnées et les alias avec votre propre clé StashDB.', fields: [{ name: 'apiKey', label: 'Clé API personnelle', type: 'password', required: true }] },
  telegram: { label: 'Telegram MTProto (optionnel)', env: [], unlocks: 'Les canaux Web publics sont accessibles sans connexion. Les sessions MTProto ne sont pas prises en charge.', fields: [], available: false }
};

function providerConfigured(id, definition) {
  if (currentConnectionSession()?.providers.has(id)) return true;
  return definition.env.length > 0 && definition.env.every(name => Boolean(process.env[name]));
}

app.get('/api/connections/providers', (req, res) => {
  res.json({ providers: Object.entries(CONNECTION_PROVIDERS).map(([id, definition]) => ({
    id,
    label: definition.label,
    configured: providerConfigured(id, definition),
    available: definition.available !== false,
    storage: currentConnectionSession()?.providers.has(id) ? 'isolated-session-memory' : (providerConfigured(id, definition) ? 'environment' : 'none'),
    sessionWritable: true,
    unlocks: definition.unlocks,
    fields: definition.fields
  })) });
});

app.post('/api/connections/:id', (req, res) => {
  const definition = CONNECTION_PROVIDERS[req.params.id];
  if (!definition) return res.status(404).json({ error: 'Fournisseur inconnu' });
  if (definition.available === false) return res.status(501).json({ error: definition.unlocks });
  const credentials = {};
  for (const field of definition.fields) {
    const value = String(req.body?.[field.name] || '').trim();
    if (field.required && !value) return res.status(400).json({ error: `${field.label} requis` });
    credentials[field.name] = value || field.defaultValue || '';
  }
  currentConnectionSession(true).providers.set(req.params.id, credentials);
  return res.json({ ok: true, provider: req.params.id, storage: 'isolated-session-memory', note: 'Identifiants isoles par session navigateur et conserves uniquement en memoire pendant deux heures.' });
});

app.post('/api/connections/:id/test', async (req, res) => {
  const id = req.params.id;
  const definition = CONNECTION_PROVIDERS[id];
  if (!definition) return res.status(404).json({ error: 'Fournisseur inconnu' });
  if (definition.available === false) return res.status(501).json({ error: definition.unlocks });
  if (!providerConfigured(id, definition)) return res.status(400).json({ error: 'Configuration absente' });
  try {
    if (id === 'youtube') await fetchText(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=1&q=test&key=${encodeURIComponent(connectionValue('youtube', 'apiKey', 'YOUTUBE_API_KEY'))}`);
    if (id === 'flickr') await fetchText(`https://www.flickr.com/services/rest/?method=flickr.test.echo&api_key=${encodeURIComponent(connectionValue('flickr', 'apiKey', 'FLICKR_API_KEY'))}&format=json&nojsoncallback=1`);
    if (id === 'google') await fetchText(buildGoogleCseUrl('test', { imageLimit: 1, safe: true }, connectionValue('google', 'apiKey', 'GOOGLE_API_KEY'), connectionValue('google', 'cx', 'GOOGLE_CX', DEFAULT_GOOGLE_CX)));
    if (id === 'brave') await fetchText('https://api.search.brave.com/res/v1/images/search?q=test&count=1', { headers: { 'X-Subscription-Token': connectionValue('brave', 'apiKey', 'BRAVE_API_KEY'), accept: 'application/json' } });
    if (id === 'tmdb') await fetchText(`https://api.themoviedb.org/3/search/person?api_key=${encodeURIComponent(connectionValue('tmdb', 'apiKey', 'TMDB_API_KEY'))}&query=test&page=1`);
    if (id === 'imgur') await fetchText('https://api.imgur.com/3/gallery/search/time/all/0?q=test', { headers: { authorization: `Client-ID ${connectionValue('imgur', 'clientId', 'IMGUR_CLIENT_ID')}`, accept: 'application/json' } });
    if (id === 'tumblr') await fetchText(`https://api.tumblr.com/v2/tagged?tag=test&limit=1&api_key=${encodeURIComponent(connectionValue('tumblr', 'apiKey', 'TUMBLR_API_KEY'))}`);
    if (id === 'mastodon') {
      const instanceValue = connectionValue('mastodon', 'instance', 'MASTODON_INSTANCE') || 'mastodon.social';
      const instance = /^https?:\/\//i.test(instanceValue) ? instanceValue.replace(/\/+$/, '') : `https://${instanceValue.replace(/\/+$/, '')}`;
      await fetchText(`${instance}/api/v2/instance`, { headers: connectionValue('mastodon', 'accessToken', 'MASTODON_ACCESS_TOKEN') ? { authorization: `Bearer ${connectionValue('mastodon', 'accessToken', 'MASTODON_ACCESS_TOKEN')}` } : undefined });
    }
    if (id === 'peertube') {
      const instanceValue = connectionValue('peertube', 'instance', 'PEERTUBE_INSTANCE') || 'https://peertube.tv';
      const instance = /^https?:\/\//i.test(instanceValue) ? instanceValue.replace(/\/+$/, '') : `https://${instanceValue.replace(/\/+$/, '')}`;
      await fetchText(`${instance}/api/v1/config`);
    }
    if (id === 'searxng') {
      const instanceValue = connectionValue('searxng', 'instance', 'SEARXNG_INSTANCE');
      const instance = /^https?:\/\//i.test(instanceValue) ? instanceValue.replace(/\/+$/, '') : `https://${instanceValue.replace(/\/+$/, '')}`;
      const payload = await fetchText(`${instance}/search?q=test&format=json`, { headers: { accept: 'application/json' } });
      if (typeof payload === 'string') throw new Error('Sortie JSON SearXNG desactivee');
    }
    if (id === 'lemmy') {
      const value = connectionValue('lemmy', 'instance', 'LEMMY_INSTANCE') || 'https://lemmy.world';
      const instance = /^https?:\/\//i.test(value) ? value.replace(/\/+$/, '') : `https://${value.replace(/\/+$/, '')}`;
      await fetchText(`${instance}/api/v3/site`, { headers: connectionValue('lemmy', 'accessToken', 'LEMMY_ACCESS_TOKEN') ? { authorization: `Bearer ${connectionValue('lemmy', 'accessToken', 'LEMMY_ACCESS_TOKEN')}` } : undefined });
    }
    if (id === 'pixelfed') {
      const value = connectionValue('pixelfed', 'instance', 'PIXELFED_INSTANCE') || 'https://pixelfed.social';
      const instance = /^https?:\/\//i.test(value) ? value.replace(/\/+$/, '') : `https://${value.replace(/\/+$/, '')}`;
      await fetchText(`${instance}/api/v1/instance`, { headers: connectionValue('pixelfed', 'accessToken', 'PIXELFED_ACCESS_TOKEN') ? { authorization: `Bearer ${connectionValue('pixelfed', 'accessToken', 'PIXELFED_ACCESS_TOKEN')}` } : undefined });
    }
    if (id === 'github') {
      const token = connectionValue('github', 'token', 'GITHUB_TOKEN');
      await fetchText('https://api.github.com/users/octocat', { headers: { accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) } });
    }
    if (id === 'podcastindex') {
      const apiKey = connectionValue('podcastindex', 'apiKey', 'PODCAST_INDEX_API_KEY');
      const apiSecret = connectionValue('podcastindex', 'apiSecret', 'PODCAST_INDEX_API_SECRET');
      const authDate = String(Math.floor(Date.now() / 1000));
      await fetchText('https://api.podcastindex.org/api/1.0/search/byterm?q=test&max=1', { headers: { 'X-Auth-Date': authDate, 'X-Auth-Key': apiKey, Authorization: crypto.createHash('sha1').update(`${apiKey}${apiSecret}${authDate}`).digest('hex'), 'User-Agent': PUBLIC_REQUEST_HEADERS['user-agent'] } });
    }
    if (id === 'pexels') await fetchText('https://api.pexels.com/v1/curated?per_page=1', { headers: { authorization: connectionValue('pexels', 'apiKey', 'PEXELS_API_KEY') } });
    if (id === 'giphy') await fetchText(`https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(connectionValue('giphy', 'apiKey', 'GIPHY_API_KEY'))}&q=test&limit=1`);
    if (id === 'gelbooru') {
      const params = new URLSearchParams({ page: 'dapi', s: 'post', q: 'index', json: '1', tags: 'test', limit: '1' });
      const apiKey = connectionValue('gelbooru', 'apiKey', 'GELBOORU_API_KEY');
      const userId = connectionValue('gelbooru', 'userId', 'GELBOORU_USER_ID');
      if (apiKey) params.set('api_key', apiKey);
      if (userId) params.set('user_id', userId);
      await fetchText(`https://gelbooru.com/index.php?${params}`);
    }
    if (id === 'danbooru') {
      const params = new URLSearchParams({ tags: 'test', limit: '1' });
      const login = connectionValue('danbooru', 'login', 'DANBOORU_LOGIN');
      const apiKey = connectionValue('danbooru', 'apiKey', 'DANBOORU_API_KEY');
      if (login) params.set('login', login);
      if (apiKey) params.set('api_key', apiKey);
      await fetchText(`https://danbooru.donmai.us/posts.json?${params}`);
    }
    if (id === 'twitch') {
      const tokenResponse = await fetch(`https://id.twitch.tv/oauth2/token?client_id=${encodeURIComponent(connectionValue('twitch', 'clientId', 'TWITCH_CLIENT_ID'))}&client_secret=${encodeURIComponent(connectionValue('twitch', 'clientSecret', 'TWITCH_CLIENT_SECRET'))}&grant_type=client_credentials`, { method: 'POST' });
      if (!tokenResponse.ok) throw new Error(`Twitch OAuth HTTP ${tokenResponse.status}`);
    }
    if (id === 'stashdb') {
      const graphResponse = await fetch('https://stashdb.org/graphql', { method: 'POST', headers: { 'content-type': 'application/json', apikey: connectionValue('stashdb', 'apiKey', 'STASHDB_API_KEY') }, body: JSON.stringify({ query: 'query { __typename }' }) });
      if (!graphResponse.ok) throw new Error(`StashDB HTTP ${graphResponse.status}`);
    }
    return res.json({ ok: true, provider: id, testedAt: new Date().toISOString() });
  } catch (error) {
    return res.status(error.status || 502).json({ ok: false, provider: id, error: error.message });
  }
});

app.delete('/api/connections/:id', (req, res) => {
  if (!CONNECTION_PROVIDERS[req.params.id]) return res.status(404).json({ error: 'Fournisseur inconnu' });
  const removed = currentConnectionSession()?.providers.delete(req.params.id) || false;
  return res.json({ ok: true, removed, provider: req.params.id });
});

app.get('/api/safety/policy', (req, res) => {
  res.json({
    publicOnly: true,
    allowed: ['contenus publics', 'APIs officielles', 'pages archivees publiques', 'profils fournis avec consentement'],
    blocked: ['contournement login', 'paywall prive', 'adresses privees', 'telephone prive', 'localisation temps reel', 'mineurs']
  });
});

app.get('/api/identity/resolve', searchLimiter, async (req, res) => {
  const query = String(req.query.q || '').trim();
  if (!query) return res.status(400).json({ error: 'Parametre q requis' });
  const selected = uniq(String(req.query.sources || DEFAULT_IDENTITY_SOURCES.join(',')).split(',')).filter(source => SOURCE_META[source]);
  const safe = !selected.some(source => NSFW_SOURCES.has(source));
  const guard = adultSearchGuard({ safe, selectedSources: selected, nsfwSources: NSFW_SOURCES, adultConfirmed: String(req.query.adultConfirmed || 'false') === 'true' });
  if (!guard.allowed) return res.status(403).json({ error: guard.reason, code: 'adult_confirmation_required' });
  const payload = await scrapeImageSearchWithFallback(query, selected.join(','), { safe, adultConfirmed: guard.adultConfirmed, matchMode: 'smart', riskMode: 'cautious', imageLimit: 16, videoLimit: 8 });
  const accounts = uniq(Object.values(payload.status || {}).flatMap(status => status.accounts || []));
  return res.json({ query, sources: selected, aliases: payload.aliases || [], accounts, evidence: payload.status, images: payload.images, videos: payload.videos });
});

app.get('/api/history', (req, res) => res.json({ items: readStore().history }));
app.post('/api/history', (req, res) => {
  const store = readStore();
  const query = String(req.body.query || '').trim();
  if (!query) return res.status(400).json({ error: 'Requete requise' });
  const item = { ...req.body, id: makeId('hist'), query, createdAt: new Date().toISOString() };
  store.history.unshift(item);
  writeStore(store);
  res.json(item);
});
app.delete('/api/history', (req, res) => { const store = readStore(); store.history = []; writeStore(store); res.json({ ok: true }); });
app.delete('/api/history/:id', (req, res) => {
  const exists = readStore().history.some(item => item.id === req.params.id);
  if (!exists) return res.status(404).json({ error: 'Historique introuvable' });
  mutateStore(store => { store.history = store.history.filter(item => item.id !== req.params.id); });
  return res.json({ ok: true });
});

app.get('/api/collection', (req, res) => {
  const rows = readStore().collection.filter(item => {
    if (req.query.q && !mediaText(item).includes(String(req.query.q).toLowerCase())) return false;
    if (req.query.type && req.query.type !== 'all' && inferMediaType(item) !== req.query.type) return false;
    if (req.query.status && req.query.status !== 'all' && item.status !== req.query.status) return false;
    return true;
  });
  res.json({ items: rows });
});
app.get('/api/collection/stats', (req, res) => {
  const rows = readStore().collection;
  res.json({ total: rows.length, images: rows.filter(item => inferMediaType(item) === 'image').length, videos: rows.filter(item => inferMediaType(item) === 'video').length });
});
app.get('/api/collection/options', (req, res) => res.json({ statuses: ['saved', 'favorite', 'to_review', 'ignored'], types: ['image', 'video', 'page'] }));
app.post('/api/collection', (req, res) => {
  if (!req.body?.url && !req.body?.link) return res.status(400).json({ error: 'URL media requise' });
  if (!isSafeHttpUrl(req.body.url || req.body.link)) return res.status(400).json({ error: 'URL media HTTP(S) invalide' });
  const key = req.body.visualSignature || req.body.url || req.body.link;
  const existing = readStore().collection.find(row => (row.visualSignature || row.url || row.link) === key);
  if (existing) {
    const item = { ...existing, ...req.body, id: existing.id, createdAt: existing.createdAt, status: req.body.status || existing.status || 'favorite', updatedAt: new Date().toISOString() };
    mutateStore(store => { store.collection = store.collection.map(row => row.id === existing.id ? item : row); });
    return res.json(item);
  }
  const item = { ...req.body, id: makeId('col'), status: req.body.status || 'favorite', createdAt: new Date().toISOString() };
  mutateStore(store => store.collection.unshift(item));
  res.json(item);
});
app.patch('/api/collection/:id', (req, res) => {
  if (!readStore().collection.some(item => item.id === req.params.id)) return res.status(404).json({ error: 'Element introuvable' });
  let updated;
  mutateStore(store => {
    store.collection = store.collection.map(item => {
      if (item.id !== req.params.id) return item;
      updated = { ...item, ...req.body, id: item.id, createdAt: item.createdAt, updatedAt: new Date().toISOString() };
      return updated;
    });
  });
  res.json(updated);
});
app.post('/api/collection/bulk-update', (req, res) => {
  const ids = new Set(req.body.ids || []);
  if (ids.size === 0 || !req.body.patch || typeof req.body.patch !== 'object') return res.status(400).json({ error: 'IDs et patch requis' });
  const store = readStore();
  let updated = 0;
  store.collection = store.collection.map(item => {
    if (!ids.has(item.id)) return item;
    updated += 1;
    return { ...item, ...req.body.patch, updatedAt: new Date().toISOString() };
  });
  writeStore(store);
  res.json({ ok: true, updated });
});
app.delete('/api/collection', (req, res) => { const store = readStore(); store.collection = []; writeStore(store); res.json({ ok: true }); });
app.delete('/api/collection/:id', (req, res) => {
  if (!readStore().collection.some(item => item.id === req.params.id)) return res.status(404).json({ error: 'Element introuvable' });
  mutateStore(store => { store.collection = store.collection.filter(item => item.id !== req.params.id); });
  return res.json({ ok: true });
});

app.use('/api/monitors', createMonitorRouter({
  storeScope: currentStoreScope,
  readStore,
  mutateStore,
  makeId,
  sourceMeta: SOURCE_META,
  nsfwSources: NSFW_SOURCES,
  adultSearchGuard,
  scrape: scrapeImageSearchWithFallback
}));

app.get('/api/sources', (req, res) => res.json({
  sources: Object.values(SOURCE_META).map(source => {
    const { authRequired, configured } = sourceAdapterContract(source);
    return { ...source, authRequired, configured, canary: sourceCanary(source), newCatalog: CATALOG_APIS.has(source.id) };
  })
}));
app.get('/api/sources/diagnostics', (req, res) => {
  const diagnostics = readStore().sourceDiagnostics || {};
  res.json({ sources: Object.values(SOURCE_META).map(source => ({
    ...source,
    canary: sourceCanary(source),
    state: diagnostics[source.id]?.state || 'untested',
    lastTest: diagnostics[source.id]?.lastTest || null,
    diagnostics: diagnostics[source.id] || null,
    runtime: diagnostics[source.id]?.runtime || null
  })) });
});
app.get('/api/sources/health', (req, res) => {
  const diagnostics = readStore().sourceDiagnostics || {};
  const health = {};
  Object.values(SOURCE_META).forEach(source => {
    const stored = diagnostics[source.id];
    const runtime = stored?.runtime;
    health[source.id] = {
      state: stored?.state || 'untested',
      avgMs: runtime?.avgMs ?? null,
      calls: runtime?.calls || 0,
      successes: runtime?.successes || 0,
      hits: runtime?.hits || 0,
      successRate: runtime?.successRate ?? null,
      hitRate: runtime?.hitRate ?? null,
      lastCheckedAt: stored?.lastTest || null,
      lastError: stored?.error || stored?.zeroReason || ''
    };
  });
  res.json({ ok: true, count: Object.keys(health).length, cacheEntries: PUBLIC_GET_CACHE.size, health });
});

function sourceAdapterContract(source) {
  const crawlAdapter = SOURCE_CRAWL_ADAPTERS[source.id];
  const dedicatedAdapters = new Set([
    ...CATALOG_APIS.keys(),
    'duckduckgo', 'bing', 'google', 'brave', 'flickr', 'wikimedia', 'youtube', 'reddit', 'wayback', 'dailymotion',
    'telegram',
    'wikidata', 'tmdb', 'openverse', 'internetarchive', 'arquivo', 'imgur', 'peertube', 'bluesky', 'mastodon',
    'tumblr', 'twitch', 'stashdb', 'commoncrawl', 'searxng', 'lemmy', 'github', 'odysee', 'musicbrainz',
    'gdelt', 'podcastindex', 'pixelfed', 'pexels', 'giphy', 'gelbooru', 'danbooru',
    'wikipedia', 'tvmaze', 'openlibrary', 'nasalibrary', 'loc', 'metmuseum', 'safebooru', 'yandere', 'konachan',
    'yandex', 'bingvideos', 'civitai', 'redtube', 'e621',
    'clevelandart', 'vam', 'itunes', 'deezer', 'inaturalist', 'derpibooru', 'kitsu', 'anilist', 'gbif', 'spaceflightnews'
  ]);
  const provider = CONNECTION_PROVIDERS[source.id];
  const optionalAuth = /optional/i.test(source.auth || '');
  const authRequired = source.auth !== 'none' && !optionalAuth;
  const configured = provider ? providerConfigured(source.id, provider) : !authRequired;
  const mode = crawlAdapter?.transport || source.adapter || (crawlAdapter ? 'source-crawl' : 'public-html-or-api');
  let availability = 'public-html-or-api';
  if (source.id === 'wayback') availability = 'frontend-streaming-with-server-cdx';
  else if (authRequired) availability = configured ? 'official-api-configured' : 'official-api-configuration-required';
  else if (optionalAuth) availability = configured ? 'official-api-configured-with-public-fallback' : 'public-fallback-available';
  else if (crawlAdapter?.transport === 'eporner-api-v2' || crawlAdapter?.transport === 'redgifs-api-v2') availability = 'official-public-api-with-html-fallback';
  else if (crawlAdapter?.transport === 'coomer-profile-api-v1') availability = 'public-identity-metadata-only';
  else if (source.id === 'telegram') availability = 'bounded-public-channel-web';
  else if (crawlAdapter?.transport === 'public-forum-form') availability = 'public-form-with-search-engine-fallbacks';
  else if (crawlAdapter) availability = 'direct-html-with-search-engine-fallbacks';
  else if (/api|feed|images|cse|json/i.test(mode)) availability = 'public-api-or-dedicated-adapter';

  const fallbacks = [];
  if (source.id === 'duckduckgo') fallbacks.push('duckduckgo-html');
  if (source.id === 'bing') fallbacks.push('bing-web');
  if (source.id === 'wayback') fallbacks.push('wayback-host-search', 'cdx-domain', 'cdx-wildcard', 'archive-org');
  if (optionalAuth) fallbacks.push(source.id === 'youtube' ? 'public-page' : 'public-feed');
  if (crawlAdapter || ['social', 'identity'].includes(source.category)) {
    fallbacks.push('direct', 'duckduckgo-site', 'bing-site', 'bing-images-domain');
    if (connectionValue('brave', 'apiKey', 'BRAVE_API_KEY')) fallbacks.push('brave-site');
  }
  return {
    id: source.id,
    label: source.label,
    category: source.category,
    subtype: source.subtype,
    purpose: source.purpose,
    auth: source.auth,
    authRequired,
    configured,
    providerAvailable: provider ? provider.available !== false : null,
    supports: source.supports,
    mode,
    implementation: crawlAdapter ? 'source-crawl-adapter' : (dedicatedAdapters.has(source.id) ? 'dedicated-adapter' : 'generic-public-adapter'),
    domains: crawlAdapter?.domains || [sourceDomain(source.id)],
    crawlLimit: crawlAdapter?.crawlLimit || 0,
    publicProfileOnly: Boolean(crawlAdapter?.publicProfileOnly),
    availability,
    fallbacks: uniq(fallbacks),
    canary: sourceCanary(source),
    testEndpoint: `/api/sources/${source.id}/test`
  };
}

app.get('/api/sources/adapters', (req, res) => res.json({
  adapters: Object.values(SOURCE_META).map(sourceAdapterContract)
}));
app.get('/api/sources/:id/test', probeLimiter, async (req, res) => {
  const sourceId = String(req.params.id || '').toLowerCase();
  if (!Object.hasOwn(SOURCE_META, sourceId)) return res.status(404).json({ error: 'source inconnue' });
  const canary = sourceCanary(SOURCE_META[sourceId]);
  const query = String(req.query.q || canary?.query || '').trim();
  if (!query || query.length > 160) return res.status(400).json({ error: 'Terme de test requis, 160 caractères maximum.' });
  if (SOURCE_META[sourceId].nsfw && String(req.query.safe || 'true') !== 'false') {
    return res.status(400).json({ error: 'safe=false requis pour tester une source NSFW publique' });
  }
  if (SOURCE_META[sourceId].nsfw && String(req.query.adultConfirmed || 'false') !== 'true') {
    return res.status(403).json({ error: 'Confirmation 18+ requise', code: 'adult_confirmation_required' });
  }
  const startedAt = Date.now();
  try {
    const requestedTimeout = Number(req.query.timeout) || 9000;
    const testOptions = {
      imageLimit: 5,
      videoLimit: 5,
      safe: String(req.query.safe || 'true') !== 'false',
      adultConfirmed: String(req.query.adultConfirmed || 'false') === 'true',
      matchMode: ['strict', 'smart', 'broad'].includes(req.query.mode) ? req.query.mode : 'smart',
      riskMode: 'cautious',
      timeout: Math.max(4000, Math.min(requestedTimeout, 15000))
    };
    const result = SOURCE_CRAWL_ADAPTERS[sourceId]
      ? await scrapeNsfwSource(sourceId, query, testOptions)
      : await scrapeGenericSource(sourceId, query, testOptions);
    const retainedImages = filterBySearchMode(result.images, testOptions.matchMode);
    const retainedVideos = filterBySearchMode(result.videos, testOptions.matchMode);
    const retainedStatus = {
      ...result.status,
      rawImagesCount: result.images.length,
      rawVideosCount: result.videos.length,
      rejectedByRelevance: result.images.length + result.videos.length - retainedImages.length - retainedVideos.length,
      imagesCount: retainedImages.length,
      videosCount: retainedVideos.length
    };
    const health = sourceHealthFromStatus(sourceId, retainedStatus);
    const runtime = mutateStore(store => {
      store.sourceDiagnostics = store.sourceDiagnostics || {};
      return storeSourceCheck(store, health, Date.now() - startedAt);
    });
    res.json({
      runtime,
      source: SOURCE_META[sourceId],
      query,
      canary,
      status: retainedStatus,
      samples: [...retainedImages, ...retainedVideos].slice(0, 10).map(item => ({
        type: item.type,
        title: item.title,
        description: item.description,
        url: item.url,
        thumbnail: item.thumbnail,
        link: item.link,
        sourceId: item.sourceId,
        matchReasons: item.matchReasons,
        confidenceScore: item.confidenceScore
      }))
    });
  } catch (error) {
    const health = sourceHealthFromStatus(sourceId, { success: false, error: error.message, imagesCount: 0, videosCount: 0, zeroReason: error.status === 429 ? 'rate_limited' : 'request_failed' });
    const runtime = mutateStore(store => {
      store.sourceDiagnostics = store.sourceDiagnostics || {};
      return storeSourceCheck(store, health, Date.now() - startedAt);
    });
    res.status(502).json({ error: error.message, sourceId, runtime });
  }
});

app.get('/api/cache/status', (req, res) => {
  const cache = readStore().cache || {};
  res.json({ entries: Object.keys(cache).length, ttlMs: CACHE_TTL_MS });
});
app.get('/api/cache/entries', (req, res) => res.json({ entries: Object.values(readStore().cache || {}) }));
app.post('/api/cache/prune', (req, res) => {
  const store = readStore();
  const before = Object.keys(store.cache || {}).length;
  store.cache = Object.fromEntries(Object.entries(store.cache || {}).filter(([, value]) => Date.now() - value.createdAt < CACHE_TTL_MS));
  writeStore(store);
  res.json({ ok: true, removed: before - Object.keys(store.cache).length });
});
app.delete('/api/cache', (req, res) => { const store = readStore(); store.cache = {}; writeStore(store); res.json({ ok: true }); });

app.get('/api/queue/status', (req, res) => {
  const queue = readStore().queue || [];
  res.json({ total: queue.length, pending: queue.filter(job => job.status === 'pending').length, running: queue.filter(job => job.status === 'running').length, done: queue.filter(job => job.status === 'done').length });
});
function parseSearchBatch(body) {
  const input = body?.queries ?? (body?.query ? [body.query] : []);
  if (!Array.isArray(input) || input.some(query => typeof query !== 'string' || query.trim().length > 160)) {
    return { error: 'Chaque requête doit contenir au maximum 160 caractères.' };
  }
  const queries = uniq(input);
  if (queries.length > 20) return { error: 'Un lot accepte au maximum 20 requêtes.' };
  if (!queries.length) return { error: 'Au moins une requête est requise.' };
  const sources = searchSourceIds(body?.sources);
  if (!sources.length) return { error: 'Sélectionnez une source valide.' };
  return { queries, sources };
}

app.get('/api/queue/jobs', (req, res) => res.json({ jobs: readStore().queue || [] }));
app.post('/api/queue/jobs', (req, res) => {
  const { queries, sources: jobSources, error } = parseSearchBatch(req.body);
  if (error) return res.status(400).json({ error });
  const safe = req.body?.safe !== false;
  const adultGuard = adultSearchGuard({ safe, selectedSources: jobSources, nsfwSources: NSFW_SOURCES, adultConfirmed: req.body?.adultConfirmed === true });
  if (!adultGuard.allowed) return res.status(403).json({ error: adultGuard.reason, code: 'adult_confirmation_required' });
  const job = {
    id: makeId('job'),
    status: 'pending',
    createdAt: new Date().toISOString(),
    queries,
    sources: jobSources.join(','),
    size: ['Small', 'Medium', 'Large', 'Wallpaper'].includes(req.body?.size) ? req.body.size : '',
    type: ['photo', 'gif'].includes(req.body?.type) ? req.body.type : '',
    safe,
    adultConfirmed: adultGuard.adultConfirmed,
    media: req.body?.media || 'both',
    mode: req.body?.mode || 'strict',
    completed: 0,
    total: queries.length,
    results: [],
    errors: []
  };
  mutateStore(store => store.queue.unshift(job));
  res.json(job);
});

const queueSteps = new Set();

async function processQueueJob(jobId, maxItems = 1) {
  let job = readStore().queue.find(item => item.id === jobId);
  if (!job) throw Object.assign(new Error('Job introuvable'), { status: 404 });
  const stepLimit = Math.max(1, Math.min(5, Number(maxItems) || 1));
  mutateStore(store => {
    store.queue = store.queue.map(item => item.id === jobId ? { ...item, status: 'running', startedAt: item.startedAt || new Date().toISOString(), updatedAt: new Date().toISOString() } : item);
  });
  let processed = 0;
  for (let index = Number(job.completed || 0); index < job.queries.length; index += 1) {
    job = readStore().queue.find(item => item.id === jobId);
    if (!job || ['paused', 'cancelled'].includes(job.status)) break;
    const query = job.queries[index];
    try {
      const payload = await scrapeImageSearchWithFallback(query, job.sources, { safe: job.safe, adultConfirmed: job.adultConfirmed === true, mediaKind: job.media, matchMode: job.mode, size: job.size, type: job.type, riskMode: 'cautious' });
      const statuses = Object.values(payload.status || {});
      if (statuses.length && statuses.every(status => !status.success)) {
        throw new Error(statuses[0].error || statuses[0].note || 'Toutes les sources sont indisponibles.');
      }
      filterMediaKind(payload, job.media);
      mutateStore(store => {
        store.queue = store.queue.map(item => item.id === jobId ? {
          ...item,
          completed: index + 1,
          results: [...(item.results || []), { query, imagesCount: payload.images.length, videosCount: payload.videos.length }],
          updatedAt: new Date().toISOString()
        } : item);
      });
    } catch (error) {
      mutateStore(store => {
        store.queue = store.queue.map(item => item.id === jobId ? {
          ...item,
          completed: index + 1,
          errors: [...(item.errors || []), { query, error: error.message }],
          updatedAt: new Date().toISOString()
        } : item);
      });
    }
    processed += 1;
    if (processed >= stepLimit) break;
  }
  mutateStore(store => {
    store.queue = store.queue.map(item => {
      if (item.id !== jobId || item.status !== 'running') return item;
      const done = Number(item.completed || 0) >= Number(item.total || item.queries?.length || 0);
      return {
        ...item,
        status: done ? 'done' : 'running',
        finishedAt: done ? new Date().toISOString() : item.finishedAt,
        updatedAt: new Date().toISOString()
      };
    });
  });
  return readStore().queue.find(item => item.id === jobId);
}

app.post('/api/queue/jobs/:id/:action', async (req, res) => {
  const allowedActions = new Set(['start', 'pause', 'resume', 'cancel', 'retry-errors']);
  if (!allowedActions.has(req.params.action)) return res.status(400).json({ error: 'Action inconnue' });
  const existing = readStore().queue.find(job => job.id === req.params.id);
  if (!existing) return res.status(404).json({ error: 'Job introuvable' });
  if (['start', 'resume', 'retry-errors'].includes(req.params.action)) {
    const key = currentStoreScope().id + ':' + existing.id;
    if (queueSteps.has(key)) {
      return res.status(409).json({ code: 'job_busy', error: 'Ce lot est déjà en cours de traitement.' });
    }
    if (existing.status === 'cancelled' || (existing.status === 'done' && req.params.action !== 'retry-errors')) {
      return res.json({ ok: true, job: existing });
    }
    if (req.params.action === 'retry-errors') {
      if (existing.status !== 'done') return res.status(409).json({ error: 'Terminez le lot avant de relancer les erreurs.' });
      const failedQueries = uniq((existing.errors || []).map(error => error.query));
      if (!failedQueries.length) return res.json({ ok: true, job: existing, note: 'Aucune erreur a relancer' });
      mutateStore(store => {
        store.queue = store.queue.map(job => job.id === req.params.id ? {
          ...job,
          retryOf: job.retryOf || job.id,
          queries: failedQueries,
          total: failedQueries.length,
          completed: 0,
          errors: [],
          status: 'pending',
          updatedAt: new Date().toISOString()
        } : job);
      });
    }
    queueSteps.add(key);
    try {
      const job = await processQueueJob(req.params.id, req.body?.maxItems || 1);
      if (!job) return res.status(404).json({ error: 'Lot supprimé.' });
      return res.json({ ok: true, job });
    } catch (error) {
      return res.status(error.status || 500).json({ error: error.message });
    } finally {
      queueSteps.delete(key);
    }
  }
  if (['done', 'cancelled'].includes(existing.status)) return res.json({ ok: true, job: existing });
  const targetStatus = req.params.action === 'pause' ? 'paused' : 'cancelled';
  mutateStore(store => {
    store.queue = store.queue.map(job => job.id === req.params.id ? { ...job, status: targetStatus, updatedAt: new Date().toISOString() } : job);
  });
  return res.json({ ok: true, job: readStore().queue.find(job => job.id === req.params.id) });
});
app.delete('/api/queue/jobs/:id', (req, res) => {
  const before = readStore().queue.length;
  mutateStore(store => { store.queue = store.queue.filter(job => job.id !== req.params.id); });
  if (readStore().queue.length === before) return res.status(404).json({ error: 'Job introuvable' });
  return res.json({ ok: true });
});

app.post('/api/imports/batch', (req, res) => {
  const text = String(req.body.text || '');
  const queries = uniq(text.split(/\r?\n|,|;/).map(line => line.trim())).slice(0, 500);
  res.json({ queries, count: queries.length });
});
app.post('/api/search/batch', searchLimiter, async (req, res) => {
  const { queries, sources: selectedSourceIds, error } = parseSearchBatch(req.body);
  if (error) return res.status(400).json({ error });
  if (req.body.dryRun) return res.json({ dryRun: true, queries });
  const safe = req.body.safe !== false;
  const adultGuard = adultSearchGuard({ safe, selectedSources: selectedSourceIds, nsfwSources: NSFW_SOURCES, adultConfirmed: req.body.adultConfirmed === true });
  if (!adultGuard.allowed) return res.status(403).json({ error: adultGuard.reason, code: 'adult_confirmation_required' });
  const results = [];
  for (const query of queries) {
    results.push(await scrapeImageSearchWithFallback(query, selectedSourceIds.join(','), { safe, adultConfirmed: adultGuard.adultConfirmed }));
  }
  res.json({ results });
});

app.get('/api/dashboard/overview', (req, res) => {
  const store = readStore();
  res.json({
    history: store.history.length,
    collection: store.collection.length,
    sources: Object.keys(SOURCE_META).length,
    cache: Object.keys(store.cache || {}).length,
    queue: store.queue.length,
    persons: store.persons.length,
    personMedia: store.personMediaLinks.length,
    aliasCandidates: store.aliasCandidates.length
  });
});
app.get('/api/dashboard', (req, res) => res.redirect('/api/dashboard/overview'));
app.post('/api/dashboard/results-snapshot', (req, res) => {
  const store = readStore();
  const snapshot = { ...req.body, id: makeId('snap'), createdAt: new Date().toISOString() };
  store.resultSnapshots.unshift(snapshot);
  writeStore(store);
  res.json(snapshot);
});

app.get('/api/franchises', (req, res) => {
  const rows = readStore().collection;
  const groups = {};
  rows.forEach(item => {
    const tag = (item.tags || []).find(value => /^franchise:/i.test(value)) || 'franchise:Non classe';
    const name = tag.replace(/^franchise:/i, '');
    groups[name] = groups[name] || { slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, count: 0 };
    groups[name].count += 1;
  });
  res.json({ franchises: Object.values(groups) });
});
app.get('/api/franchises/:slug/timeline', (req, res) => res.json({ slug: req.params.slug, events: readStore().collection.map(item => ({ id: item.id, title: item.title, date: item.createdAt, type: inferMediaType(item) })) }));

app.get('/api/aliases/options', (req, res) => res.json({
  statuses: [...ALIAS_CANDIDATE_STATUSES],
  kinds: ['display_name', 'username']
}));
app.get('/api/aliases/candidates', (req, res) => {
  const query = normalizeIdentityValue(req.query.query || '');
  const personId = String(req.query.personId || '').trim();
  const status = String(req.query.status || '').trim();
  const candidates = (readStore().aliasCandidates || [])
    .filter(candidate => !query || normalizeIdentityValue(candidate.query) === query)
    .filter(candidate => !personId || candidate.personId === personId)
    .filter(candidate => !status || candidate.status === status)
    .sort((a, b) => Number(b.confidence || 0) - Number(a.confidence || 0) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  res.json({ candidates });
});
app.post('/api/aliases/candidates/bulk', (req, res) => {
  const rows = Array.isArray(req.body?.candidates) ? req.body.candidates.slice(0, 100) : [];
  if (!rows.length) return res.status(400).json({ error: 'Candidats alias requis' });
  const personId = String(req.body.personId || '').trim();
  const store = readStore();
  if (personId && !store.persons.some(person => person.id === personId)) return res.status(404).json({ error: 'Profil introuvable' });
  const candidates = upsertAliasCandidates(store, rows, {
    query: req.body.query,
    personId,
    status: req.body.status || 'to_review'
  });
  candidates.forEach(candidate => {
    if (['confirmed', 'merged', 'rejected'].includes(candidate.status)) syncAliasCandidateToPerson(store, candidate);
  });
  writeStore(store);
  res.json({ candidates });
});
app.post('/api/aliases/candidates', (req, res) => {
  const store = readStore();
  const personId = String(req.body.personId || '').trim();
  if (personId && !store.persons.some(person => person.id === personId)) return res.status(404).json({ error: 'Profil introuvable' });
  const [candidate] = upsertAliasCandidates(store, [req.body], {
    query: req.body.query,
    personId,
    status: req.body.status || 'to_review'
  });
  if (!candidate) return res.status(400).json({ error: 'Alias invalide' });
  if (['confirmed', 'merged', 'rejected'].includes(candidate.status)) syncAliasCandidateToPerson(store, candidate);
  writeStore(store);
  res.json(candidate);
});
app.patch('/api/aliases/candidates/:id', (req, res) => {
  const store = readStore();
  const index = (store.aliasCandidates || []).findIndex(candidate => candidate.id === req.params.id);
  if (index < 0) return res.status(404).json({ error: 'Candidat alias introuvable' });
  const current = store.aliasCandidates[index];
  const status = req.body.status == null ? current.status : String(req.body.status);
  if (!ALIAS_CANDIDATE_STATUSES.has(status)) return res.status(400).json({ error: 'Statut alias invalide' });
  const personId = req.body.personId == null ? current.personId : String(req.body.personId || '').trim() || null;
  if (personId && !store.persons.some(person => person.id === personId)) return res.status(404).json({ error: 'Profil introuvable' });
  const updated = {
    ...current,
    status,
    personId,
    note: req.body.note == null ? current.note : String(req.body.note || ''),
    updatedAt: new Date().toISOString()
  };
  if (current.personId && current.personId !== updated.personId) removeAliasCandidateFromPerson(store, current);
  store.aliasCandidates[index] = updated;
  syncAliasCandidateToPerson(store, updated);
  writeStore(store);
  res.json(updated);
});
app.delete('/api/aliases/candidates/:id', (req, res) => {
  const store = readStore();
  const candidate = (store.aliasCandidates || []).find(row => row.id === req.params.id);
  if (!candidate) return res.status(404).json({ error: 'Candidat alias introuvable' });
  store.aliasCandidates = store.aliasCandidates.filter(row => row.id !== req.params.id);
  removeAliasCandidateFromPerson(store, candidate);
  writeStore(store);
  res.json({ ok: true });
});

app.get('/api/persons/options', (req, res) => res.json({ types: [...PERSON_TYPES], statuses: [...PERSON_STATUSES], depths: [...PERSON_DEPTHS] }));
app.get('/api/persons/stats', (req, res) => {
  const store = readStore();
  res.json({ persons: store.persons.length, mediaLinks: store.personMediaLinks.length, rules: store.personValidationRules.length, aliasCandidates: store.aliasCandidates.length });
});
app.get('/api/persons/search/depths', (req, res) => res.json({
  depths: [...PERSON_DEPTHS].map(depth => ({
    id: depth,
    maxQueries: { quick: 8, normal: 20, deep: 32, archive: 40 }[depth],
    sources: personSourcesForDepth(depth)
  }))
}));
app.get('/api/persons', (req, res) => res.json({ persons: readStore().persons }));
app.post('/api/persons', (req, res) => {
  const store = readStore();
  const validation = validatePersonPayload(req.body);
  if (validation.error) return res.status(400).json({ error: validation.error, code: validation.code });
  const now = new Date().toISOString();
  const person = {
    ...validation.value,
    id: makeId('person'),
    createdAt: now,
    updatedAt: now
  };
  store.persons.unshift(person);
  writeStore(store);
  res.json(person);
});
app.get('/api/persons/:id', (req, res) => {
  const person = readStore().persons.find(item => item.id === req.params.id);
  if (!person) return res.status(404).json({ error: 'Profil introuvable' });
  res.json({ ...person, guard: publicOnlyPersonGuard(person) });
});
app.patch('/api/persons/:id', (req, res) => {
  const current = readStore().persons.find(person => person.id === req.params.id);
  if (!current) return res.status(404).json({ error: 'Profil introuvable' });
  const allowedFields = new Set([
    'name', 'displayName', 'type', 'aliases', 'usernames', 'aliasEvidence', 'accounts', 'discoveredAccounts',
    'positiveKeywords', 'excludeKeywords', 'publicOnly', 'safeMode', 'adultConfirmed', 'birthYear', 'notes', 'consentMode'
  ]);
  const patch = Object.fromEntries(Object.entries(req.body || {}).filter(([key]) => allowedFields.has(key)));
  const validation = validatePersonPayload(patch, current);
  if (validation.error) return res.status(400).json({ error: validation.error, code: validation.code });
  let updated;
  mutateStore(store => {
    store.persons = store.persons.map(person => {
      if (person.id !== req.params.id) return person;
      updated = {
        ...person,
        ...validation.value,
        id: person.id,
        createdAt: person.createdAt,
        updatedAt: new Date().toISOString()
      };
      return updated;
    });
  });
  res.json(updated);
});
app.delete('/api/persons/:id', (req, res) => {
  if (!readStore().persons.some(person => person.id === req.params.id)) return res.status(404).json({ error: 'Profil introuvable' });
  const store = readStore();
  store.persons = store.persons.filter(person => person.id !== req.params.id);
  store.personMediaLinks = store.personMediaLinks.filter(link => link.personId !== req.params.id);
  store.personSearchRuns = (store.personSearchRuns || []).filter(run => run.personId !== req.params.id);
  store.personValidationRules = store.personValidationRules.filter(rule => rule.personId !== req.params.id);
  store.aliasCandidates = store.aliasCandidates.filter(candidate => candidate.personId !== req.params.id);
  writeStore(store);
  res.json({ ok: true });
});
app.post('/api/persons/:id/aliases', (req, res) => {
  const store = readStore();
  const person = store.persons.find(row => row.id === req.params.id);
  if (!person) return res.status(404).json({ error: 'Profil introuvable' });
  if (!String(req.body.alias || '').trim()) return res.status(400).json({ error: 'Alias requis' });
  const structured = req.body.kind || req.body.status || req.body.confidence || req.body.sources || req.body.evidence;
  const [candidate] = upsertAliasCandidates(store, [{ ...req.body, value: req.body.alias, personId: req.params.id }], {
    personId: req.params.id,
    query: req.body.query || person.displayName || person.name,
    status: structured ? (req.body.status || 'to_review') : 'confirmed'
  });
  if (!candidate) return res.status(400).json({ error: 'Alias invalide' });
  syncAliasCandidateToPerson(store, candidate);
  writeStore(store);
  res.json({ ok: true, candidate, person: store.persons.find(row => row.id === req.params.id) });
});
app.post('/api/persons/:id/accounts', (req, res) => {
  const store = readStore();
  const person = store.persons.find(row => row.id === req.params.id);
  if (!person) return res.status(404).json({ error: 'Profil introuvable' });
  const account = normalizePublicAccount(req.body);
  if (!account) return res.status(400).json({ error: 'Compte public ou URL HTTP(S) valide requis' });
  const key = normalizeSearchTerm(account.url || `${account.platform}:${account.username}`);
  if ((person.accounts || []).some(row => normalizeSearchTerm(row.url || `${row.platform}:${row.username}`) === key)) {
    return res.status(409).json({ error: 'Compte public deja present' });
  }
  store.persons = store.persons.map(row => row.id === req.params.id
    ? { ...row, accounts: [...(row.accounts || []), account], updatedAt: new Date().toISOString() }
    : row);
  writeStore(store);
  res.json({ ok: true, account });
});
app.patch('/api/persons/:id/accounts/:accountId', (req, res) => {
  const store = readStore();
  const person = store.persons.find(row => row.id === req.params.id);
  if (!person) return res.status(404).json({ error: 'Profil introuvable' });
  const current = (person.accounts || []).find(account => account.id === req.params.accountId);
  if (!current) return res.status(404).json({ error: 'Compte public introuvable' });
  const account = normalizePublicAccount(req.body, current);
  if (!account) return res.status(400).json({ error: 'Compte public ou URL HTTP(S) valide requis' });
  const key = normalizeSearchTerm(account.url || `${account.platform}:${account.username}`);
  if ((person.accounts || []).some(row => row.id !== current.id && normalizeSearchTerm(row.url || `${row.platform}:${row.username}`) === key)) {
    return res.status(409).json({ error: 'Compte public deja present' });
  }
  store.persons = store.persons.map(row => row.id === req.params.id
    ? { ...row, accounts: (row.accounts || []).map(item => item.id === current.id ? account : item), updatedAt: new Date().toISOString() }
    : row);
  writeStore(store);
  res.json({ ok: true, account });
});
app.delete('/api/persons/:id/accounts/:accountId', (req, res) => {
  const store = readStore();
  const person = store.persons.find(row => row.id === req.params.id);
  if (!person) return res.status(404).json({ error: 'Profil introuvable' });
  if (!(person.accounts || []).some(account => account.id === req.params.accountId)) return res.status(404).json({ error: 'Compte public introuvable' });
  store.persons = store.persons.map(row => row.id === req.params.id
    ? { ...row, accounts: (row.accounts || []).filter(account => account.id !== req.params.accountId), updatedAt: new Date().toISOString() }
    : row);
  writeStore(store);
  res.json({ ok: true });
});
app.get('/api/persons/:id/queries', (req, res) => {
  const person = readStore().persons.find(item => item.id === req.params.id);
  if (!person) return res.status(404).json({ error: 'Profil introuvable' });
  const depth = normalizePersonDepth(req.query.depth);
  const sources = personSourcesForDepth(depth, req.query.sources);
  const plan = buildPersonSearchPlan(person, {
    depth,
    sourceIds: sources,
    sourceMeta: SOURCE_META,
    maxQueries: req.query.maxQueries
  });
  res.json({ ...plan, guard: publicOnlyPersonGuard(person) });
});
app.post('/api/persons/:id/identity/resolve', async (req, res) => {
  const person = readStore().persons.find(item => item.id === req.params.id);
  if (!person) return res.status(404).json({ error: 'Profil introuvable' });
  if (person.publicOnly === false || person.safeMode === false) return res.status(400).json({ error: 'Person Finder exige publicOnly et safeMode actifs' });
  const guard = publicOnlyPersonGuard(person);
  if (req.body.includeNsfw === true && !guard.nsfwAllowed) {
    return res.status(403).json({
      error: guard.minorOrAgeAmbiguous ? 'NSFW interdit pour un age mineur ou ambigu' : 'Confirmation 18+ requise sur la fiche personne',
      code: guard.minorOrAgeAmbiguous ? 'minor_or_age_ambiguous' : 'adult_confirmation_required'
    });
  }
  try {
    const result = await resolveIdentityProfile(person, { includeNsfw: req.body.includeNsfw === true, sources: req.body.sources });
    return res.json(result);
  } catch (error) {
    return res.status(502).json({ error: error.message, code: error.code || 'identity_resolution_failed' });
  }
});
app.get('/api/persons/:id/search-plan', (req, res) => {
  const person = readStore().persons.find(item => item.id === req.params.id);
  if (!person) return res.status(404).json({ error: 'Profil introuvable' });
  const depth = normalizePersonDepth(req.query.depth);
  const sources = personSourcesForDepth(depth, req.query.sources);
  const plan = buildPersonSearchPlan(person, {
    depth,
    sourceIds: sources,
    sourceMeta: SOURCE_META,
    maxQueries: req.query.maxQueries
  });
  res.json({ ...plan, guard: publicOnlyPersonGuard(person) });
});
app.get('/api/persons/:id/search-runs', (req, res) => {
  const store = readStore();
  if (!store.persons.some(item => item.id === req.params.id)) return res.status(404).json({ error: 'Profil introuvable' });
  const runs = (store.personSearchRuns || []).filter(run => run.personId === req.params.id);
  res.json({ runs, latest: runs[0] || null });
});
app.get('/api/persons/:id/search-coverage', (req, res) => {
  const store = readStore();
  if (!store.persons.some(item => item.id === req.params.id)) return res.status(404).json({ error: 'Profil introuvable' });
  const latest = (store.personSearchRuns || []).find(run => run.personId === req.params.id) || null;
  res.json({ personId: req.params.id, latest, coverage: latest?.coverage || [], sources: latest?.sourceCoverage || [] });
});
app.post('/api/persons/:id/search', searchLimiter, async (req, res) => {
  let person = readStore().persons.find(item => item.id === req.params.id);
  if (!person) return res.status(404).json({ error: 'Profil introuvable' });
  if (person.publicOnly === false || person.safeMode === false) return res.status(400).json({ error: 'Person Finder exige publicOnly et safeMode actifs' });
  const depth = normalizePersonDepth(req.body.depth);
  const selectedSourceIds = personSourcesForDepth(depth, req.body.sources);
  const safe = !selectedSourceIds.some(source => NSFW_SOURCES.has(source));
  if (!safe && isPersonMinorOrAgeAmbiguous(person)) {
    return res.status(403).json({ error: 'NSFW interdit pour un age mineur ou ambigu', code: 'minor_or_age_ambiguous' });
  }
  const adultGuard = adultSearchGuard({ safe, selectedSources: selectedSourceIds, nsfwSources: NSFW_SOURCES, adultConfirmed: person.adultConfirmed === true && req.body.adultConfirmed === true });
  if (!adultGuard.allowed) return res.status(403).json({ error: adultGuard.reason, code: 'adult_confirmation_required' });
  let identityResolution = null;
  let identityResolutionError = null;
  if (req.body.resolveIdentity !== false) {
    try {
      identityResolution = await resolveIdentityProfile(person, { includeNsfw: adultGuard.wantsNsfw, sources: req.body.identitySources });
      person = identityResolution.person;
    } catch (error) {
      identityResolutionError = error.message;
    }
  }
  const maxQueries = Math.max(1, Math.min(40, Number(req.body.maxQueries) || { quick: 8, normal: 20, deep: 32, archive: 40 }[depth]));
  const minScore = Math.max(0, Math.min(100, Number(req.body.minScore) || 30));
  const plan = buildPersonSearchPlan(person, {
    depth,
    sourceIds: selectedSourceIds,
    sourceMeta: SOURCE_META,
    maxQueries
  });
  if (req.body.dryRun) return res.json({ dryRun: true, ...plan, guard: publicOnlyPersonGuard(person) });
  const startedAt = new Date().toISOString();
  const execution = await executePersonSearchPlan({
    plan,
    runTask: task => scrapeImageSearchWithFallback(task.query, task.sourceIds.join(','), {
        safe,
        adultConfirmed: adultGuard.adultConfirmed,
        matchMode: 'strict',
        riskMode: 'cautious'
      }),
    mapItems: (items, task) => {
      const currentStore = readStore();
      return items.flatMap(item => {
        const score = scorePersonMedia(person, item);
        if (score.score < minScore) return [];
        return [applyPersonRules(currentStore, person.id, {
          id: makeId('pmedia'),
          personId: person.id,
          media: item,
          mediaType: inferMediaType(item),
          status: score.suggestedStatus,
          personScore: score.score,
          evidence: score.evidence,
          query: task.query,
          depth,
          searchTaskId: task.id,
          identityId: task.identityId,
          identityKind: task.identityKind,
          identityValue: task.identityValue,
          createdAt: new Date().toISOString()
        })];
      });
    },
    onLinks: queryLinks => {
      mutateStore(store => {
        store.personMediaLinks = dedupeBy([...queryLinks, ...store.personMediaLinks], link => `${link.personId}:${link.media?.visualSignature || link.media?.url || link.media?.link}`);
      });
    }
  });
  const uniqueCreated = dedupeBy(execution.links, link => `${link.personId}:${link.media?.visualSignature || link.media?.url || link.media?.link}`);
  const finishedAt = new Date().toISOString();
  const run = {
    id: makeId('psearch'),
    personId: person.id,
    depth,
    sources: selectedSourceIds,
    queries: plan.queries,
    tasks: plan.tasks.map(task => ({
      id: task.id,
      identityId: task.identityId,
      identityKind: task.identityKind,
      identityValue: task.identityValue,
      query: task.query,
      sourceIds: task.sourceIds,
      reason: task.reason,
      strategy: task.strategy
    })),
    coverage: execution.coverage.slice(0, 1000),
    sourceCoverage: execution.sourceCoverage,
    executions: execution.executions,
    created: uniqueCreated.length,
    failures: execution.failures,
    startedAt,
    finishedAt
  };
  mutateStore(store => {
    store.personSearchRuns = [run, ...(store.personSearchRuns || []).filter(item => item.id !== run.id)].slice(0, 100);
  });
  res.json({
    personId: person.id,
    depth,
    sources: selectedSourceIds,
    queries: plan.queries,
    tasks: plan.tasks,
    coverage: execution.coverage,
    sourceCoverage: execution.sourceCoverage,
    completedQueries: execution.completedTasks,
    failedQueries: execution.failedTasks,
    failures: execution.failures,
    created: uniqueCreated.length,
    links: uniqueCreated,
    run,
    identityResolution,
    identityResolutionError
  });
});
app.get('/api/persons/:id/media', (req, res) => {
  const store = readStore();
  if (!store.persons.some(person => person.id === req.params.id)) return res.status(404).json({ error: 'Profil introuvable' });
  return res.json({ links: store.personMediaLinks.filter(link => link.personId === req.params.id) });
});
app.post('/api/persons/:id/media', (req, res) => {
  if (!readStore().persons.some(person => person.id === req.params.id)) return res.status(404).json({ error: 'Profil introuvable' });
  const mediaUrl = req.body?.media?.url || req.body?.url || req.body?.media?.link || req.body?.link;
  if (mediaUrl && !isSafeHttpUrl(mediaUrl)) return res.status(400).json({ error: 'URL media HTTP(S) invalide' });
  const store = readStore();
  const link = { ...req.body, id: makeId('pmedia'), personId: req.params.id, status: 'to_review', createdAt: new Date().toISOString() };
  store.personMediaLinks.unshift(link);
  writeStore(store);
  res.json(link);
});
app.patch('/api/persons/:id/media/:linkId', (req, res) => {
  const store = readStore();
  const current = store.personMediaLinks.find(link => link.id === req.params.linkId && link.personId === req.params.id);
  if (!current) return res.status(404).json({ error: 'Media introuvable' });
  const allowedFields = new Set(['status', 'validationNote', 'personScore', 'evidence', 'mediaType']);
  const patch = Object.fromEntries(Object.entries(req.body || {}).filter(([key]) => allowedFields.has(key)));
  if (patch.status && !PERSON_STATUSES.has(patch.status)) return res.status(400).json({ error: 'Statut invalide' });
  if (patch.personScore != null) patch.personScore = Math.max(0, Math.min(100, Number(patch.personScore) || 0));
  if (patch.validationNote != null) patch.validationNote = boundedString(patch.validationNote, 2000);
  if (patch.evidence != null) patch.evidence = boundedStringList(patch.evidence, 50, 500);
  store.personMediaLinks = store.personMediaLinks.map(link => link.id === req.params.linkId && link.personId === req.params.id
    ? { ...link, ...patch, id: link.id, personId: link.personId, createdAt: link.createdAt, updatedAt: new Date().toISOString() }
    : link);
  writeStore(store);
  res.json({ ok: true, link: store.personMediaLinks.find(link => link.id === req.params.linkId) });
});
app.post('/api/persons/:id/media/:linkId/validate', (req, res) => {
  if (!readStore().personMediaLinks.some(link => link.id === req.params.linkId && link.personId === req.params.id)) return res.status(404).json({ error: 'Media introuvable' });
  if (!PERSON_STATUSES.has(req.body.status)) return res.status(400).json({ error: 'Statut invalide' });
  const store = readStore();
  store.personMediaLinks = store.personMediaLinks.map(link => link.id === req.params.linkId && link.personId === req.params.id
    ? { ...link, status: req.body.status || 'to_review', validationNote: boundedString(req.body.note, 2000), validatedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
    : link);
  writeStore(store);
  res.json({ ok: true });
});
app.get('/api/persons/:id/media/:linkId/analyze', (req, res) => {
  const store = readStore();
  const person = store.persons.find(item => item.id === req.params.id);
  const link = store.personMediaLinks.find(item => item.id === req.params.linkId && item.personId === req.params.id);
  if (!person || !link) return res.status(404).json({ error: 'Introuvable' });
  res.json({
    ...scorePersonMedia(person, link.media || link),
    applicableRules: (store.personValidationRules || []).filter(rule => rule.personId === person.id && personRuleMatches(rule, link))
  });
});
app.get('/api/persons/gallery/options', (req, res) => res.json({ types: ['image', 'video', 'page'], statuses: ['to_review', 'probable', 'confirmed', 'false_positive', 'excluded', 'saved'] }));
app.get('/api/persons/:id/gallery', (req, res) => {
  const store = readStore();
  if (!store.persons.some(person => person.id === req.params.id)) return res.status(404).json({ error: 'Profil introuvable' });
  let links = store.personMediaLinks.filter(link => link.personId === req.params.id);
  if (req.query.status && req.query.status !== 'all') links = links.filter(link => link.status === req.query.status);
  if (req.query.type && req.query.type !== 'all') links = links.filter(link => link.mediaType === req.query.type);
  if (req.query.q) links = links.filter(link => mediaText(link.media).includes(String(req.query.q).toLowerCase()));
  if (req.query.source && req.query.source !== 'all') links = links.filter(link => normalizeSearchTerm(link.media?.source || link.media?.sourceId) === normalizeSearchTerm(req.query.source));
  if (req.query.minScore) links = links.filter(link => Number(link.personScore || 0) >= Number(req.query.minScore));
  if (req.query.thumbnail === 'true') links = links.filter(link => Boolean(link.media?.thumbnail || (link.mediaType === 'image' && link.media?.url)));
  const sort = req.query.sort || 'newest';
  links.sort((a, b) => {
    if (sort === 'oldest') return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    if (sort === 'score') return Number(b.personScore || 0) - Number(a.personScore || 0);
    if (sort === 'source') return String(a.media?.source || '').localeCompare(String(b.media?.source || ''));
    if (sort === 'title') return String(a.media?.title || '').localeCompare(String(b.media?.title || ''));
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
  res.json({ links, total: links.length });
});
app.get('/api/persons/:id/gallery/stats', (req, res) => {
  const store = readStore();
  if (!store.persons.some(person => person.id === req.params.id)) return res.status(404).json({ error: 'Profil introuvable' });
  const links = store.personMediaLinks.filter(link => link.personId === req.params.id);
  res.json({ total: links.length, toReview: links.filter(link => link.status === 'to_review').length, probable: links.filter(link => link.status === 'probable').length, confirmed: links.filter(link => link.status === 'confirmed').length, falsePositive: links.filter(link => link.status === 'false_positive').length });
});
app.get('/api/persons/:id/graph', (req, res) => {
  const store = readStore();
  const person = store.persons.find(item => item.id === req.params.id);
  if (!person) return res.status(404).json({ error: 'Profil introuvable' });
  res.json(buildPersonGraph({
    person,
    aliasCandidates: store.aliasCandidates,
    mediaLinks: store.personMediaLinks,
    searchRuns: store.personSearchRuns,
    validationRules: store.personValidationRules
  }));
});
app.get('/api/persons/:id/report', (req, res) => {
  const store = readStore();
  const person = store.persons.find(item => item.id === req.params.id);
  if (!person) return res.status(404).json({ error: 'Profil introuvable' });
  const payloadInput = {
    person,
    aliasCandidates: store.aliasCandidates,
    mediaLinks: store.personMediaLinks,
    searchRuns: store.personSearchRuns,
    validationRules: store.personValidationRules
  };
  const report = buildPersonPublicReport(payloadInput);
  if (String(req.query.format || '').toLowerCase() === 'html') {
    const graph = buildPersonGraph(payloadInput);
    const timeline = buildPersonTimeline(store, req.params.id) || [];
    const html = renderPersonReportHtml({ report, graph, timeline });
    const slug = String(person.displayName || person.name || person.id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'dossier';
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (String(req.query.download || '') === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="mediagatherer-dossier-${slug}.html"`);
    }
    return res.send(html);
  }
  res.json(report);
});
app.get('/api/persons/:id/media/:linkId/details', (req, res) => {
  const link = readStore().personMediaLinks.find(item => item.id === req.params.linkId && item.personId === req.params.id);
  if (!link) return res.status(404).json({ error: 'Media introuvable' });
  res.json({ link, proof: { query: link.query, evidence: link.evidence || [], source: link.media?.source, url: link.media?.link || link.media?.url } });
});
app.get('/api/persons/timeline/options', (req, res) => res.json({
  eventTypes: ['profile_created', 'profile_updated', 'alias_added', 'account_added', 'search_completed', 'media_discovered', 'media_validated', 'rule_created'],
  sorts: ['newest', 'oldest']
}));
app.get('/api/persons/:id/timeline', (req, res) => {
  const store = readStore();
  const events = buildPersonTimeline(store, req.params.id);
  if (!events) return res.status(404).json({ error: 'Profil introuvable' });
  res.json({ events: filterPersonTimeline(events, req.query), total: events.length });
});
app.get('/api/persons/:id/timeline/stats', (req, res) => {
  const store = readStore();
  const events = buildPersonTimeline(store, req.params.id);
  if (!events) return res.status(404).json({ error: 'Profil introuvable' });
  res.json({
    events: events.length,
    media: events.filter(event => event.type === 'media_discovered').length,
    validated: events.filter(event => event.type === 'media_validated').length,
    aliases: events.filter(event => event.type === 'alias_added').length,
    accounts: events.filter(event => event.type === 'account_added').length,
    rules: events.filter(event => event.type === 'rule_created').length
  });
});
app.get('/api/persons/:id/timeline/:eventId', (req, res) => {
  const events = buildPersonTimeline(readStore(), req.params.id);
  if (!events) return res.status(404).json({ error: 'Profil introuvable' });
  const event = events.find(item => item.id === req.params.eventId);
  if (!event) return res.status(404).json({ error: 'Evenement introuvable' });
  res.json(event);
});
app.get('/api/persons/:id/validation/rules', (req, res) => {
  const store = readStore();
  if (!store.persons.some(person => person.id === req.params.id)) return res.status(404).json({ error: 'Profil introuvable' });
  return res.json({ rules: store.personValidationRules.filter(rule => rule.personId === req.params.id) });
});
app.post('/api/persons/:id/validation/rules', (req, res) => {
  const store = readStore();
  if (!store.persons.some(person => person.id === req.params.id)) return res.status(404).json({ error: 'Profil introuvable' });
  const allowedTypes = new Set(['keyword', 'domain', 'source', 'url', 'title', 'query', 'identity', 'custom']);
  const allowedActions = new Set(['exclude', 'false_positive', 'review', 'probable', 'confirm', 'boost']);
  const value = String(req.body.value || '').trim();
  if (!value) return res.status(400).json({ error: 'Valeur de regle requise' });
  if (!allowedTypes.has(req.body.type || 'keyword') || !allowedActions.has(req.body.action || 'exclude')) return res.status(400).json({ error: 'Regle invalide' });
  const rule = {
    id: makeId('rule'),
    personId: req.params.id,
    type: req.body.type || 'keyword',
    action: req.body.action || 'exclude',
    value: value.slice(0, 500),
    boost: req.body.action === 'boost' ? Math.max(1, Math.min(30, Number(req.body.boost || 10))) : undefined,
    createdAt: new Date().toISOString()
  };
  store.personValidationRules.unshift(rule);
  writeStore(store);
  res.json(rule);
});
app.delete('/api/persons/:id/validation/rules/:ruleId', (req, res) => {
  const store = readStore();
  const exists = store.personValidationRules.some(rule => rule.id === req.params.ruleId && rule.personId === req.params.id);
  if (!exists) return res.status(404).json({ error: 'Regle introuvable' });
  store.personValidationRules = store.personValidationRules.filter(rule => rule.id !== req.params.ruleId || rule.personId !== req.params.id);
  writeStore(store);
  res.json({ ok: true });
});
app.post('/api/persons/:id/validation/apply-rules', (req, res) => {
  const store = readStore();
  if (!store.persons.some(person => person.id === req.params.id)) return res.status(404).json({ error: 'Profil introuvable' });
  let updated = 0;
  store.personMediaLinks = store.personMediaLinks.map(link => {
    if (link.personId !== req.params.id) return link;
    const next = applyPersonRules(store, req.params.id, link);
    if (next.status !== link.status) updated += 1;
    return next;
  });
  if (!req.body.dryRun) writeStore(store);
  res.json({ ok: true, updated, dryRun: Boolean(req.body.dryRun) });
});

app.get('/api/exports/formats', (req, res) => res.json({ formats: ['json', 'csv', 'markdown'] }));
app.post('/api/exports/results', (req, res) => sendExport(res, 'results', [...(req.body.images || []), ...(req.body.videos || [])], req.query.format || req.body.format || 'json'));
app.get('/api/exports/collection', (req, res) => sendExport(res, 'collection', readStore().collection, req.query.format || 'json'));
app.get('/api/exports/history', (req, res) => sendExport(res, 'history', readStore().history, req.query.format || 'json'));
app.get('/api/exports/persons', (req, res) => sendExport(res, 'persons', readStore().persons, req.query.format || 'json'));
app.get('/api/exports/aliases', (req, res) => sendExport(res, 'aliases', readStore().aliasCandidates, req.query.format || 'json'));
app.get('/api/exports/person-gallery', (req, res) => sendExport(res, 'person-gallery', readStore().personMediaLinks.filter(link => !req.query.personId || link.personId === req.query.personId), req.query.format || 'json'));
app.get('/api/exports/person-timeline', (req, res) => {
  if (!req.query.personId) return res.status(400).json({ error: 'personId requis' });
  const events = buildPersonTimeline(readStore(), String(req.query.personId));
  if (!events) return res.status(404).json({ error: 'Profil introuvable' });
  return sendExport(res, 'person-timeline', events, req.query.format || 'json');
});
app.get('/api/exports/person-report', (req, res) => {
  const store = readStore();
  const person = store.persons.find(item => item.id === String(req.query.personId || ''));
  if (!person) return res.status(404).json({ error: 'Profil introuvable' });
  const report = buildPersonPublicReport({
    person,
    aliasCandidates: store.aliasCandidates,
    mediaLinks: store.personMediaLinks,
    searchRuns: store.personSearchRuns,
    validationRules: store.personValidationRules
  });
  return sendExport(res, 'person-report', [report], req.query.format || 'json');
});
app.get('/api/exports/franchises', (req, res) => sendExport(res, 'franchises', readStore().collection, req.query.format || 'json'));

function desktopDiagnostics() {
  const requiredAssets = ['public/index.html', 'public/css/style.css', 'public/js/app.js', 'public/vendor/lucide.min.js', 'public/vendor/jszip.min.js', 'public/vendor/FileSaver.min.js'];
  const assets = requiredAssets.map(relativePath => ({ relativePath, exists: fs.existsSync(path.join(__dirname, relativePath)) }));
  const executablePath = process.pkg
    ? process.execPath
    : path.join(__dirname, ['dist', 'MediaGatherer.exe'].join(path.sep));
  let windowsExecutable = false;
  if (fs.existsSync(executablePath)) {
    const header = fs.readFileSync(executablePath).subarray(0, 2).toString('ascii');
    windowsExecutable = header === 'MZ';
  }
  return {
    assets,
    assetsReady: assets.every(asset => asset.exists),
    windowsExecutable,
    target: 'node24-win-x64'
  };
}

app.get('/api/desktop/status', (req, res) => {
  const diagnostics = desktopDiagnostics();
  res.json({
    ready: diagnostics.assetsReady && !process.env.VERCEL,
    mode: process.env.VERCEL ? 'web-serverless' : 'node-standalone',
    persistentStorage: !IS_VOLATILE_STORAGE,
    windowsExecutable: diagnostics.windowsExecutable,
    exportDir: process.env.VERCEL ? null : EXPORT_DIR
  });
});
app.get('/api/desktop/qa', (req, res) => {
  const diagnostics = desktopDiagnostics();
  res.status(diagnostics.assetsReady ? 200 : 503).json({ ok: diagnostics.assetsReady, ...diagnostics });
});
app.get('/api/desktop/windows', (req, res) => {
  const diagnostics = desktopDiagnostics();
  res.json({ target: diagnostics.target, executable: diagnostics.windowsExecutable, command: 'npm run build:exe' });
});
app.post('/api/desktop/export', (req, res) => {
  if (process.env.VERCEL) return res.status(501).json({ error: 'Export vers un dossier local indisponible sur Vercel' });
  ensureLocalDirs();
  const file = path.join(EXPORT_DIR, `export-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify(req.body || {}, null, 2), 'utf8');
  res.json({ ok: true, file });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Route API introuvable' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = error.status || (error.message === 'Origine CORS non autorisee' ? 403 : 500);
  if (status >= 500) console.error('[API]', error);
  return res.status(status).json({ error: status >= 500 ? 'Erreur interne' : error.message });
});

app.locals.testables = {
  normalizeSearchTerm,
  repairMojibake,
  evaluateMediaMatch,
  enrichMedia,
  canonicalMediaKey,
  dedupeBestMedia,
  isPrivateIp,
  validatePublicMediaUrl,
  isLikelyUiAsset,
  extractImagesFromHtml,
  extractLinksAsVideos,
  extractAdapterPageLinks,
  extractSearchResultPages,
  extractPublicAccountLinks,
  extractMediaFromSourcePage,
  parseDuckDuckGoWebResults,
  parseBingWebResults,
  bingAsyncImageUrl,
  parseEpornerApiResults,
  sourceSearchUrls,
  pageMatchesAdapter,
  isProfileLikeSourcePage,
  discoveredVideoPageCandidates,
  isTrustedIdentityResultPage,
  discoverAliases,
  inferProfileIdentityAliases,
  mergeIdentityEvidence,
  applyIdentityEvidenceToPerson,
  searchModeThreshold,
  filterBySearchMode,
  collectSourceStatusUrls,
  guessWaybackDomains,
  buildWaybackCdxUrls,
  normalizeWaybackCdxPayload,
  buildPersonQueries,
  scorePersonMedia,
  validatePersonPayload,
  isPersonMinorOrAgeAmbiguous,
  personRuleMatches,
  applyPersonRules,
  buildPersonTimeline,
  filterPersonTimeline,
  adultSearchGuard,
  hammingDistance,
  textMatchesAllQueryTokens,
  parseBlueskyResults,
  parseTumblrResults,
  parseImgurResults,
  parsePeerTubeResults,
  parseArquivoResults,
  parseOpenverseResults,
  parseSearxngResults,
  parseLemmyResults,
  parseGithubUsers,
  parseOdyseeClaims,
  parseGdeltArticles,
  parsePodcastFeeds,
  parsePexelsResults,
  parseGiphyResults,
  parseGelbooruPosts,
  parseDanbooruPosts,
  parseWikipediaResults,
  parseTvmazePeople,
  parseOpenLibraryAuthors,
  parseNasaLibraryResults,
  parseLocResults,
  parseMetMuseumObject,
  parseSafebooruPosts,
  parseMoebooruPosts,
  parseRedgifsApiResults,
  parseYandexImageResults,
  parseBingVideoResults,
  parseCivitaiResults,
  parseRedtubeApiResults,
  parseE621Posts,
  parseClevelandArtResults,
  parseVamResults,
  parseItunesResults,
  parseDeezerArtists,
  parseInaturalistObservations,
  parseDerpibooruImages,
  parseKitsuResults,
  parseAnilistResults,
  parseGbifResults,
  parseSpaceflightNewsResults,
  renderPersonReportHtml,
  findSimilarByHash,
  isLikelyFileHosterUrl,
  coomerProfileMatches,
  decodeWarcHtml,
  selectWikidataEntity,
  selectTmdbPerson,
  buildGoogleCseUrl,
  desktopDiagnostics
};

if (require.main === module) {
  app.listen(PORT, () => {
    ensureLocalDirs();
    console.log(`MediaGatherer local: http://localhost:${PORT}`);
  });
}

module.exports = app;
