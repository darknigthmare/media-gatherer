// ----------------------------------------------------
// STATE VARIABLES
// ----------------------------------------------------
function readLocalArray(keys) {
  for (const key of keys) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      if (Array.isArray(value)) return value;
    } catch {
      localStorage.removeItem(key);
    }
  }
  return [];
}

function normalizeSearchTerm(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
}

let allImages = [];
let allVideos = [];
let filteredImages = [];
let filteredVideos = [];
let favorites = readLocalArray(['mediagatherer_favorites', 'aerogatherer_favorites']);
let showingFavorites = false;
let currentVideoIndex = -1;
let lastLightboxTrigger = null;
let lastVideoModalTrigger = null;
let currentSearchQuery = '';
let detectedAccounts = [];
let lastSearchConfig = null;
let activeSearchController = null;
let activeSearchToken = 0;
let refreshSearchController = null;
let refreshTimerId = null;
let refreshInProgress = false;
let refreshCycleCount = 0;
let searchHistory = readLocalArray(['mediagatherer_history', 'aerogatherer_history']);
let savedMonitors = readLocalArray(['mediagatherer_monitors', 'aerogatherer_monitors']);
let monitorSchedulerTimer = null;
let monitorSchedulerRunning = false;
let batchQueue = [];
let activeBatchJobId = null;
let activeBatchJob = null;
let batchLoopActive = false;
let batchPaused = false;
let batchCancelled = false;
let currentAliases = [];
let selectedAliasCandidate = null;
let aliasActionFeedback = null;
let aliasCandidatePersistTimer = null;
const pendingAliasCandidates = new Map();
const rejectedAliasKeys = new Set(readLocalArray(['mediagatherer_alias_rejections']));
let sourceDiagnostics = {};
let runtimePersistentStorage = false;
let runtimeStatusResolved = false;
let runtimeStatusPromise = null;
const perceptualHashCache = new Map();
const searchConfigGuards = new WeakMap();
let perceptualPassRunning = false;
const API_BASE = window.location.protocol === 'file:' ? 'http://127.0.0.1:3000' : '';
let sourceCatalog = [];
let sourceCatalogById = new Map();
const SEARCH_SNAPSHOT_DB = 'mediagatherer-search-cache-v1';
const SEARCH_SNAPSHOT_STORE = 'snapshots';
const SEARCH_SNAPSHOT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
let searchSnapshotWriteTimer = null;

function searchSnapshotKey(config = {}) {
  const sources = [...(config.checkedSources || [])].map(String).sort();
  return JSON.stringify({
    query: normalizeSearchTerm(config.query),
    ...(config.semantic ? { semantic: true } : {}),
    sources,
    safe: config.safeSearch !== false,
    adult: config.adultConfirmed === true,
    media: config.mediaKind || 'both',
    account: config.accountMode || 'complete',
    size: config.sizeVal || '',
    type: config.typeVal || ''
  });
}

function openSearchSnapshotDb() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('IndexedDB indisponible'));
    const request = window.indexedDB.open(SEARCH_SNAPSHOT_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SEARCH_SNAPSHOT_STORE)) {
        db.createObjectStore(SEARCH_SNAPSHOT_STORE, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Ouverture IndexedDB impossible'));
  });
}

async function readSearchSnapshot(config) {
  let db;
  try {
    db = await openSearchSnapshotDb();
    const key = searchSnapshotKey(config);
    const snapshot = await new Promise((resolve, reject) => {
      const request = db.transaction(SEARCH_SNAPSHOT_STORE, 'readonly').objectStore(SEARCH_SNAPSHOT_STORE).get(key);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
    if (snapshot && Date.now() - Number(snapshot.updatedAt || 0) > SEARCH_SNAPSHOT_TTL_MS) return null;
    return snapshot;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

async function writeSearchSnapshot(snapshot) {
  let db;
  try {
    db = await openSearchSnapshotDb();
    await new Promise((resolve, reject) => {
      const request = db.transaction(SEARCH_SNAPSHOT_STORE, 'readwrite').objectStore(SEARCH_SNAPSHOT_STORE).put(snapshot);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

function filterSnapshotItems(items, matchMode) {
  const threshold = matchMode === 'broad' ? 20 : (matchMode === 'strict' ? 70 : 50);
  return (items || []).filter(item => Number(item.confidenceScore || item.relevanceScore || 0) >= threshold);
}

async function persistCurrentSearchSnapshot(config = lastSearchConfig) {
  if (!config?.query) return false;
  const snapshotConfig = { ...config, checkedSources: [...(config.checkedSources || [])] };
  const currentImages = [...allImages];
  const currentVideos = [...allVideos];
  const aliases = [...currentAliases];
  const previous = await readSearchSnapshot(snapshotConfig);
  const images = dedupeMedia([...(previous?.images || []), ...currentImages])
    .sort((a, b) => Number(b.relevanceScore || b.confidenceScore || 0) - Number(a.relevanceScore || a.confidenceScore || 0))
    .slice(0, 2500);
  const videos = dedupeMedia([...(previous?.videos || []), ...currentVideos])
    .sort((a, b) => Number(b.relevanceScore || b.confidenceScore || 0) - Number(a.relevanceScore || a.confidenceScore || 0))
    .slice(0, 750);
  return writeSearchSnapshot({
    key: searchSnapshotKey(snapshotConfig),
    updatedAt: Date.now(),
    query: snapshotConfig.query,
    images,
    videos,
    aliases: aliases.slice(0, 100)
  });
}

function scheduleSearchSnapshotSave(delay = 700) {
  if (!lastSearchConfig?.query) return;
  clearTimeout(searchSnapshotWriteTimer);
  searchSnapshotWriteTimer = setTimeout(() => {
    searchSnapshotWriteTimer = null;
    void persistCurrentSearchSnapshot();
  }, delay);
}

async function restoreSearchSnapshot(config, options = {}) {
  const isActive = options.isActive || searchConfigGuards.get(config);
  const snapshot = await readSearchSnapshot(config);
  if (isActive && !isActive()) return { images: 0, videos: 0 };
  if (!snapshot) return { images: 0, videos: 0 };
  let images = filterSnapshotItems(snapshot.images, config.matchMode || 'smart');
  let videos = filterSnapshotItems(snapshot.videos, config.matchMode || 'smart');
  if (config.mediaKind === 'photos') videos = [];
  if (config.mediaKind === 'videos') images = [];
  if (!images.length && !videos.length) return { images: 0, videos: 0 };
  if (isActive && !isActive()) return { images: 0, videos: 0 };
  mergeSearchData({ images, videos, aliases: snapshot.aliases || [], restoredSnapshot: true }, { skipSnapshot: true });
  return { images: images.length, videos: videos.length, updatedAt: snapshot.updatedAt };
}

const SOURCE_GROUPS = {
  normal: {
    title: 'Moteurs et catalogues',
    icon: 'image'
  },
  social: {
    title: 'Réseaux sociaux',
    icon: 'share-2'
  },
  identity: {
    title: 'Identité et alias',
    icon: 'contact'
  },
  nsfw: {
    title: 'Sources NSFW',
    icon: 'badge-alert'
  }
};

function getSourceGroup(source) {
  return sourceCatalogById.get(String(source || '').toLowerCase())?.category || 'normal';
}

// ----------------------------------------------------
// DOM ELEMENTS
// ----------------------------------------------------
const searchForm = document.getElementById('search-form');
const searchInput = document.getElementById('search-input');
const btnSearchSubmit = document.getElementById('btn-search-submit');
const btnCancelSearch = document.getElementById('btn-cancel-search');
const statusConsoleWrapper = document.getElementById('status-console-wrapper');
const runtimeStatus = document.getElementById('runtime-status');
const statusConsole = document.getElementById('status-console');
const btnClearConsole = document.getElementById('btn-clear-console');

const statsBar = document.getElementById('stats-bar');
const countImages = document.getElementById('count-images');
const countVideos = document.getElementById('count-videos');
const filterInput = document.getElementById('filter-input');
const safeSearchToggle = document.getElementById('safe-search-toggle');
const adultConfirmedToggle = document.getElementById('adult-confirmed-toggle');
const safetyRiskMode = document.getElementById('safety-risk-mode');
const searchMatchMode = document.getElementById('search-match-mode');
const accountScrapeMode = document.getElementById('account-scrape-mode');
const mediaKindMode = document.getElementById('media-kind-mode');
const btnNsfwPreset = document.getElementById('btn-nsfw-preset');
const nsfwModeNote = document.getElementById('nsfw-mode-note');

const btnToggleFav = document.getElementById('btn-toggle-fav');
const btnDownloadZip = document.getElementById('btn-download-zip');
const btnExportJson = document.getElementById('btn-export-json');
const exportFormat = document.getElementById('export-format');
const autoRefreshInterval = document.getElementById('auto-refresh-interval');
const btnAutoRefresh = document.getElementById('btn-auto-refresh');
const statsDashboard = document.getElementById('stats-dashboard');
const statsBreakdownBars = document.getElementById('stats-breakdown-bars');
const btnResetSourceFilter = document.getElementById('btn-reset-source-filter');
const sourceCatalogSearch = document.getElementById('source-catalog-search');
const waybackExplorer = document.getElementById('wayback-explorer');
const waybackExplorerSummary = document.getElementById('wayback-explorer-summary');
const waybackDomainPills = document.getElementById('wayback-domain-pills');
const waybackYearPills = document.getElementById('wayback-year-pills');
const reverseDropZone = document.getElementById('reverse-drop-zone');
const reverseFileInput = document.getElementById('reverse-file-input');
const reverseLocalResult = document.getElementById('reverse-local-result');
const reverseLocalPreview = document.getElementById('reverse-local-preview');
const reverseLocalMeta = document.getElementById('reverse-local-meta');
const reverseLocalMatches = document.getElementById('reverse-local-matches');
let selectedSourceFilters = new Set();
let discoveredWaybackDomains = [];
let selectedWaybackDomain = 'all';
let selectedWaybackYear = 'all';
const accountsDashboard = document.getElementById('accounts-dashboard');
const accountsList = document.getElementById('accounts-list');
const insightsDashboard = document.getElementById('insights-dashboard');
const confidenceSummary = document.getElementById('confidence-summary');
const aliasList = document.getElementById('alias-list');
const aliasActionPanel = document.getElementById('alias-action-panel');
const sourceDiagnosticList = document.getElementById('source-diagnostic-list');
const sourceDiagnosticFilter = document.getElementById('source-diagnostic-filter');
const sourceDiagnosticSummary = document.getElementById('source-diagnostic-summary');
const sourceBreakdownSummary = document.getElementById('source-breakdown-summary');
const batchInput = document.getElementById('batch-input');
const batchList = document.getElementById('batch-list');
const batchCount = document.getElementById('batch-count');
const btnBatchLoad = document.getElementById('btn-batch-load');
const btnBatchRun = document.getElementById('btn-batch-run');
const btnBatchPause = document.getElementById('btn-batch-pause');
const btnBatchResume = document.getElementById('btn-batch-resume');
const btnBatchCancel = document.getElementById('btn-batch-cancel');
const btnBatchClear = document.getElementById('btn-batch-clear');
const historyList = document.getElementById('history-list');
const historyCount = document.getElementById('history-count');
const btnHistoryClear = document.getElementById('btn-history-clear');
const monitorList = document.getElementById('monitor-list');
const monitorCount = document.getElementById('monitor-count');
const btnMonitorSave = document.getElementById('btn-monitor-save');
const btnMonitorRun = document.getElementById('btn-monitor-run');
const btnMonitorClear = document.getElementById('btn-monitor-clear');
const appTabs = document.querySelectorAll('.app-tab');
const connectionsSection = document.getElementById('connections-section');
const connectionsGrid = document.getElementById('connections-grid');
const writeSessionForm = document.getElementById('write-session-form');
const writeSessionToken = document.getElementById('write-session-token');
const writeSessionConfigured = document.getElementById('write-session-configured');
const writeSessionState = document.getElementById('write-session-state');
const writeSessionMessage = document.getElementById('write-session-message');
const btnWriteSessionUnlock = document.getElementById('btn-write-session-unlock');
const btnWriteSessionLock = document.getElementById('btn-write-session-lock');
const reverseSection = document.getElementById('reverse-section');
const reverseImageUrl = document.getElementById('reverse-image-url');
const btnReverseGoogle = document.getElementById('btn-reverse-google');
const btnReverseBing = document.getElementById('btn-reverse-bing');
const btnReverseYandex = document.getElementById('btn-reverse-yandex');
const btnReverseTinEye = document.getElementById('btn-reverse-tineye');
const personSection = document.getElementById('person-section');
const personForm = document.getElementById('person-form');
const personFormTitle = document.getElementById('person-form-title');
const btnPersonSave = document.getElementById('btn-person-save');
const btnPersonCancelEdit = document.getElementById('btn-person-cancel-edit');
const personName = document.getElementById('person-name');
const personType = document.getElementById('person-type');
const personBirthYear = document.getElementById('person-birth-year');
const personAliases = document.getElementById('person-aliases');
const personUsernames = document.getElementById('person-usernames');
const personAccounts = document.getElementById('person-accounts');
const personPositive = document.getElementById('person-positive');
const personExclude = document.getElementById('person-exclude');
const personNotes = document.getElementById('person-notes');
const personPublicOnly = document.getElementById('person-public-only');
const personSafeMode = document.getElementById('person-safe-mode');
const personAdultConfirmed = document.getElementById('person-adult-confirmed');
const personList = document.getElementById('person-list');
const personDetail = document.getElementById('person-detail');
const personAliasDrawer = document.getElementById('person-alias-drawer');
const personAliasSummary = document.getElementById('person-alias-summary');
const personAliasCandidates = document.getElementById('person-alias-candidates');
const personDepth = document.getElementById('person-depth');
const personMaxQueries = document.getElementById('person-max-queries');
const personMinScore = document.getElementById('person-min-score');
const personIncludeNsfw = document.getElementById('person-include-nsfw');
const btnPersonRefresh = document.getElementById('btn-person-refresh');
const btnPersonPlan = document.getElementById('btn-person-plan');
const btnPersonResolve = document.getElementById('btn-person-resolve');
const btnPersonSearch = document.getElementById('btn-person-search');
const btnPersonReport = document.getElementById('btn-person-report');
const btnPersonReportHtml = document.getElementById('btn-person-report-html');
const btnPersonGraph = document.getElementById('btn-person-graph');
const personQueryPlan = document.getElementById('person-query-plan');
const personMediaList = document.getElementById('person-media-list');
const btnPersonGalleryExport = document.getElementById('btn-person-gallery-export');
const personGalleryQuery = document.getElementById('person-gallery-query');
const personGalleryType = document.getElementById('person-gallery-type');
const personGalleryStatus = document.getElementById('person-gallery-status');
const personGallerySort = document.getElementById('person-gallery-sort');
const personMediaDetailsDrawer = document.getElementById('person-media-details-drawer');
const personMediaDetailsSummary = document.getElementById('person-media-details-summary');
const personMediaDetails = document.getElementById('person-media-details');
const personAnalysisDrawer = document.getElementById('person-analysis-drawer');
const personAnalysisSummary = document.getElementById('person-analysis-summary');
const personAnalysisContent = document.getElementById('person-analysis-content');
const personTimelineList = document.getElementById('person-timeline-list');
const personRuleForm = document.getElementById('person-rule-form');
const personRuleValue = document.getElementById('person-rule-value');
const personRuleType = document.getElementById('person-rule-type');
const personRuleAction = document.getElementById('person-rule-action');
const personRuleList = document.getElementById('person-rule-list');

let personProfiles = readLocalArray(['mediagatherer_persons']);
let selectedPersonId = null;
let editingPersonId = null;
let activePersonAliasCandidates = [];
let activePersonGalleryLinks = [];
let personSearchGalleryTimer = null;

function updatePersonActions() {
  const disabled = !selectedPersonId;
  if (btnPersonPlan) btnPersonPlan.disabled = disabled;
  if (btnPersonResolve) btnPersonResolve.disabled = disabled;
  if (btnPersonSearch) btnPersonSearch.disabled = disabled;
  if (btnPersonReport) btnPersonReport.disabled = disabled;
  if (btnPersonReportHtml) btnPersonReportHtml.disabled = disabled;
  if (btnPersonGraph) btnPersonGraph.disabled = disabled;
  if (btnPersonGalleryExport) btnPersonGalleryExport.disabled = disabled;
  const selected = personProfiles.find(person => person.id === selectedPersonId);
  if (personIncludeNsfw) {
    personIncludeNsfw.disabled = disabled || selected?.adultConfirmed !== true;
    if (personIncludeNsfw.disabled) personIncludeNsfw.checked = false;
  }
  if (personRuleForm) personRuleForm.querySelectorAll('input, select, button').forEach(control => { control.disabled = disabled; });
}

const imagesGrid = document.getElementById('images-grid');
const videosGrid = document.getElementById('videos-grid');
const badgeImagesCount = document.getElementById('badge-images-count');
const badgeVideosCount = document.getElementById('badge-videos-count');

// Lightbox Modal
const lightbox = document.getElementById('lightbox');
const lightboxImg = document.getElementById('lightbox-img');
const lightboxTitle = document.getElementById('lightbox-title');
const lightboxSource = document.getElementById('lightbox-source');
const lightboxResolutionWrapper = document.getElementById('lightbox-resolution-wrapper');
const lightboxResolution = document.getElementById('lightbox-resolution');
const lightboxBtnDownload = document.getElementById('lightbox-btn-download');
const lightboxBtnCopy = document.getElementById('lightbox-btn-copy');
const lightboxBtnSource = document.getElementById('lightbox-btn-source');
const lightboxBtnReverse = document.getElementById('lightbox-btn-reverse');
const lightboxClose = document.getElementById('lightbox-close');

// Video Modal
const videoModal = document.getElementById('video-modal');
const videoModalClose = document.getElementById('video-modal-close');
const videoPlayerContainer = document.getElementById('video-player-container');
const videoTitle = document.getElementById('video-title');
const videoSource = document.getElementById('video-source');
const videoDuration = document.getElementById('video-duration');
const videoBtnLink = document.getElementById('video-btn-link');

// ----------------------------------------------------
// CONSOLE LOGGING HELPER
// ----------------------------------------------------
function addConsoleLog(message, type = 'info') {
  const timestamp = new Date().toLocaleTimeString();
  
  const logLine = document.createElement('div');
  logLine.className = `console-line ${type}`;
  
  const timeSpan = document.createElement('span');
  timeSpan.className = 'console-line timestamp';
  timeSpan.textContent = `[${timestamp}]`;
  
  const textSpan = document.createElement('span');
  textSpan.textContent = message;
  
  logLine.appendChild(timeSpan);
  logLine.appendChild(textSpan);
  
  statusConsole.appendChild(logLine);
  statusConsole.scrollTop = statusConsole.scrollHeight;
}

async function loadRuntimeStatus() {
  try {
    const response = await fetch(`${API_BASE}/api/health`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const persistent = data.storage?.persistent !== false;
    runtimePersistentStorage = persistent;
    if (runtimeStatus) {
      runtimeStatus.classList.remove('error');
      runtimeStatus.classList.toggle('warning', !persistent);
      runtimeStatus.querySelector('span:last-child').textContent = persistent
        ? 'Stockage durable actif'
        : data.storage?.remote?.state === 'error' ? 'Redis indisponible' : 'Stockage Vercel temporaire';
      runtimeStatus.title = data.storage?.warning || 'API et stockage disponibles';
    }
    return persistent;
  } catch (error) {
    runtimePersistentStorage = false;
    if (runtimeStatus) {
      runtimeStatus.classList.add('error');
      runtimeStatus.querySelector('span:last-child').textContent = 'Serveur indisponible';
      runtimeStatus.title = error.message;
    }
    return false;
  } finally {
    runtimeStatusResolved = true;
  }
}

function ensureRuntimeStatus() {
  if (!runtimeStatusPromise) runtimeStatusPromise = loadRuntimeStatus();
  return runtimeStatusPromise;
}

btnClearConsole.addEventListener('click', () => {
  statusConsole.innerHTML = '';
  addConsoleLog('Journal d\'aspiration réinitialisé.', 'info');
});

// ----------------------------------------------------
// APP TABS & API CONNECTIONS
// ----------------------------------------------------
function setActiveTab(tabName) {
  document.body.dataset.view = tabName;
  const flows = ['batch', 'history', 'monitors'];
  document.querySelectorAll('.workflow-drawer').forEach(drawer => {
    drawer.hidden = drawer.id !== tabName + '-view';
    drawer.open = !drawer.hidden;
  });
  appTabs.forEach(tab => {
    const isActive = tab.dataset.tab === tabName;
    tab.classList.toggle('active', isActive);
    tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
    tab.tabIndex = isActive ? 0 : -1;
  });

  document.querySelectorAll('.workspace-section').forEach(section => {
    const visible = section.matches('.workflow-dashboard') ? flows.includes(tabName)
      : tabName === 'search' || (tabName === 'favorites' && section.matches('#stats-bar, #results-heading, #gallery-results, #stats-dashboard'));
    section.classList.toggle('tab-hidden', !visible);
  });
  document.querySelectorAll('[data-app-view]').forEach(section => {
    const isActive = section.dataset.appView === tabName;
    section.classList.toggle('hidden', !isActive);
    section.setAttribute('aria-hidden', isActive ? 'false' : 'true');
  });

  if (tabName !== 'search') stopAutoRefresh();
  if (showingFavorites !== (tabName === 'favorites')) setShowingFavorites(tabName === 'favorites', { log: false });
  if (location.hash.slice(1) !== tabName && (location.hash || tabName !== 'search')) {
    history.pushState(null, '', '#' + tabName);
  }
  window.syncExplorer?.();
  window.syncLibrary?.();
  window.scrollTo(0, 0);
}

appTabs.forEach(tab => {
  tab.addEventListener('click', async () => {
    setActiveTab(tab.dataset.tab);
    if (tab.dataset.tab === 'connections') await loadConnections();
    if (tab.dataset.tab === 'persons') {
      await ensureRuntimeStatus();
      await loadPersons();
    }
  });
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const tabs = [...appTabs];
    const current = tabs.indexOf(tab);
    const targetIndex = event.key === 'Home' ? 0 : (event.key === 'End' ? tabs.length - 1 : (current + (['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1) + tabs.length) % tabs.length);
    tabs[targetIndex].focus();
    tabs[targetIndex].click();
  });
});

let currentWriteSessionStatus = { configured: false, unlocked: false };
let writeSessionStatusKnown = false;
let writeSessionBusy = false;

function setWriteSessionMessage(message = '', type = 'info') {
  if (!writeSessionMessage) return;
  writeSessionMessage.className = `connection-message write-session-message ${type}`;
  writeSessionMessage.textContent = message;
  writeSessionMessage.setAttribute('role', type === 'error' ? 'alert' : 'status');
}

function renderWriteSessionStatus() {
  const configured = Boolean(currentWriteSessionStatus.configured);
  const unlocked = Boolean(currentWriteSessionStatus.unlocked);

  if (writeSessionConfigured) {
    writeSessionConfigured.textContent = writeSessionStatusKnown
      ? (configured ? 'Configuré' : 'Non configuré')
      : 'État indisponible';
    writeSessionConfigured.className = `connection-state ${writeSessionStatusKnown && configured ? 'ok' : 'warning'}`;
  }
  if (writeSessionState) {
    writeSessionState.textContent = writeSessionStatusKnown
      ? (unlocked ? 'Déverrouillé' : 'Verrouillé')
      : 'État inconnu';
    writeSessionState.className = `connection-state ${writeSessionStatusKnown && unlocked ? 'ok' : 'warning'}`;
  }

  const canUnlock = writeSessionStatusKnown && configured && !unlocked;
  const canLock = writeSessionStatusKnown && configured && unlocked;
  if (writeSessionToken) writeSessionToken.disabled = writeSessionBusy || !canUnlock;
  if (btnWriteSessionUnlock) btnWriteSessionUnlock.disabled = writeSessionBusy || !canUnlock;
  if (btnWriteSessionLock) btnWriteSessionLock.disabled = writeSessionBusy || !canLock;
}

function setWriteSessionBusy(busy) {
  writeSessionBusy = Boolean(busy);
  writeSessionForm?.setAttribute('aria-busy', writeSessionBusy ? 'true' : 'false');
  writeSessionForm?.classList.toggle('is-busy', writeSessionBusy);
  renderWriteSessionStatus();
}

async function loadWriteSessionStatus() {
  if (!writeSessionForm) return;
  setWriteSessionBusy(true);
  setWriteSessionMessage();
  try {
    const response = await fetch(`${API_BASE}/api/session/status`, {
      credentials: 'same-origin'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    currentWriteSessionStatus = {
      configured: Boolean(data.configured),
      unlocked: Boolean(data.unlocked)
    };
    writeSessionStatusKnown = true;
  } catch (error) {
    writeSessionStatusKnown = false;
    setWriteSessionMessage(`État des écritures indisponible : ${error.message}`, 'error');
  } finally {
    setWriteSessionBusy(false);
  }
}

async function unlockWriteSession() {
  if (!writeSessionForm || !writeSessionToken || writeSessionBusy) return;
  if (!writeSessionForm.reportValidity()) return;
  const token = writeSessionToken.value;
  setWriteSessionBusy(true);
  setWriteSessionMessage();
  try {
    const response = await fetch(`${API_BASE}/api/session/unlock`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    currentWriteSessionStatus = {
      configured: Boolean(data.configured),
      unlocked: Boolean(data.unlocked)
    };
    writeSessionStatusKnown = true;
    setWriteSessionMessage('Écritures déverrouillées pour cette session.', 'success');
  } catch (error) {
    setWriteSessionMessage(error.message || 'Déverrouillage impossible.', 'error');
  } finally {
    writeSessionToken.value = '';
    setWriteSessionBusy(false);
  }
}

async function lockWriteSession() {
  if (!writeSessionForm || writeSessionBusy) return;
  setWriteSessionBusy(true);
  setWriteSessionMessage();
  try {
    const response = await fetch(`${API_BASE}/api/session/lock`, {
      method: 'DELETE',
      credentials: 'same-origin'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    currentWriteSessionStatus = {
      configured: Boolean(data.configured),
      unlocked: Boolean(data.unlocked)
    };
    writeSessionStatusKnown = true;
    setWriteSessionMessage('Écritures verrouillées pour cette session.', 'success');
  } catch (error) {
    setWriteSessionMessage(error.message || 'Verrouillage impossible.', 'error');
  } finally {
    if (writeSessionToken) writeSessionToken.value = '';
    setWriteSessionBusy(false);
  }
}

writeSessionForm?.addEventListener('submit', event => {
  event.preventDefault();
  void unlockWriteSession();
});
btnWriteSessionLock?.addEventListener('click', () => {
  void lockWriteSession();
});

const providerSearch = document.getElementById('provider-search');
const providerFilter = document.getElementById('provider-filter');
const providerCount = document.getElementById('provider-count');
const providersEmpty = document.getElementById('providers-empty');

function filterConnections() {
  const query = normalizeSearchTerm(providerSearch.value);
  const cards = connectionsGrid.querySelectorAll('.connection-card');
  if (!cards.length) return;
  let visible = 0;
  cards.forEach(card => {
    const matches = (providerFilter.value === 'all' || card.dataset.state === providerFilter.value)
      && card.dataset.search.includes(query);
    card.classList.toggle('hidden', !matches);
    if (matches) visible += 1;
  });
  providerCount.textContent = `${visible} sur ${cards.length} fournisseurs`;
  providersEmpty.classList.toggle('hidden', visible !== 0);
}

providerSearch.addEventListener('input', filterConnections);
providerFilter.addEventListener('change', filterConnections);
document.getElementById('provider-reset').addEventListener('click', () => {
  providerFilter.value = 'all';
  providerSearch.value = '';
  filterConnections();
  providerSearch.focus();
});

async function fetchProviders() {
  const response = await fetch(`${API_BASE}/api/connections/providers`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  return data.providers || [];
}

async function loadConnections() {
  if (connectionsGrid.getAttribute('aria-busy') === 'true') return;
  connectionsGrid.setAttribute('aria-busy', 'true');
  providersEmpty.classList.add('hidden');
  providerCount.textContent = '';
  connectionsGrid.innerHTML = '<div class="connection-loading" role="status">Chargement des connexions…</div>';
  try {
    const [providers] = await Promise.all([fetchProviders(), loadWriteSessionStatus()]);
    renderConnections(providers);
  } catch {
    connectionsGrid.innerHTML = '<div class="connection-error" role="alert">La liste des fournisseurs est indisponible. <button class="btn btn-secondary btn-small" type="button">Réessayer</button></div>';
    connectionsGrid.querySelector('button').addEventListener('click', loadConnections);
  } finally {
    connectionsGrid.setAttribute('aria-busy', 'false');
  }
}

function updateProviderState(card, configured, storage, available = true) {
  const source = sourceCatalogById.get(card.dataset.provider);
  if (source) {
    source.configured = configured;
    document.getElementById('src-' + source.id)?.closest('.source-chip')?.classList.toggle('needs-config', source.authRequired && !configured);
  }
  const state = card.querySelector('.connection-state');
  card.dataset.configured = String(configured);
  card.dataset.state = !available ? 'unavailable' : (configured ? 'configured' : 'idle');
  card.classList.toggle('configured', configured);
  state.className = `connection-state ${configured ? 'ok' : (available ? 'idle' : 'warning')}`;
  state.textContent = !available ? 'Indisponible' : (configured ? 'Configuré' : 'À configurer');
  const clear = card.querySelector('[data-action="clear"]');
  if (clear) clear.classList.toggle('hidden', storage !== 'isolated-session-memory');
  const note = card.querySelector('.provider-note');
  if (note) note.textContent = storage === 'environment'
    ? 'Le serveur fournit les identifiants. Vous pouvez les remplacer pour votre session.'
    : 'Tester enregistre aussi les champs renseignés pour cette session.';
}

function renderConnections(providers) {
  connectionsGrid.replaceChildren();
  if (!providers.length) {
    connectionsGrid.textContent = 'Aucun fournisseur disponible.';
    return;
  }
  providers.forEach(provider => {
    const card = document.createElement('form');
    card.className = 'connection-card';
    card.dataset.provider = provider.id;
    const label = provider.label;
    const description = provider.unlocks || '';
    card.dataset.search = normalizeSearchTerm([label, provider.id, description].join(' '));
    const fieldsHtml = (provider.fields || []).map(field => {
      const presetValue = field.type === 'password' ? '' : String(field.defaultValue || '');
      const requiredAttributes = field.required ? ' required aria-required="true"' : '';
      return `
        <label class="connection-field">
          <span>${escapeHtml(field.label)}${field.required ? '' : ' (facultatif)'}</span>
          <input type="${field.type === 'password' ? 'password' : 'text'}" name="${escapeHtml(field.name)}" value="${escapeHtml(presetValue)}" data-preset="${escapeHtml(presetValue)}" spellcheck="false" autocomplete="off"${requiredAttributes}>
        </label>
      `;
    }).join('');

    card.innerHTML = `
      <details>
        <summary class="connection-card-header">
          <span class="provider-emblem" aria-hidden="true">${escapeHtml(label[0])}</span>
          <strong>${escapeHtml(label)}</strong>
          <span class="connection-state"></span>
          <i data-lucide="chevron-down"></i>
        </summary>
        <div class="provider-details">
          <p>${escapeHtml(description)}</p>
          ${provider.available === false ? '' : `
          <div class="connection-fields">${fieldsHtml}</div>
          <p class="provider-note"></p>
          <div class="connection-actions">
            <button type="submit" class="btn btn-primary btn-small"><i data-lucide="save"></i><span>Enregistrer</span></button>
            <button type="button" class="btn btn-secondary btn-small" data-action="test"><i data-lucide="plug-zap"></i><span>Tester</span></button>
            <button type="button" class="btn btn-secondary btn-small" data-action="clear"><i data-lucide="x"></i><span>Effacer</span></button>
          </div>
          <div class="connection-message" role="status"></div>`}
        </div>
      </details>
    `;
    updateProviderState(card, provider.configured, provider.storage, provider.available);
    card.addEventListener('submit', event => {
      event.preventDefault();
      if (provider.available !== false) void saveConnection(provider.id, card);
    });
    card.querySelector('[data-action="test"]')?.addEventListener('click', () => testConnection(provider.id, card));
    card.querySelector('[data-action="clear"]')?.addEventListener('click', () => clearConnection(provider.id, card));
    connectionsGrid.appendChild(card);
  });
  filterConnections();
  lucide.createIcons();
}

function readConnectionForm(card) {
  const credentials = {};
  card.querySelectorAll('input[name]').forEach(input => {
    if (input.value.trim()) credentials[input.name] = input.value.trim();
  });
  return credentials;
}

function setConnectionMessage(card, message, type = 'info') {
  const messageEl = card.querySelector('.connection-message');
  if (!messageEl) return;
  messageEl.className = `connection-message ${type}`;
  messageEl.textContent = message;
}

function setProviderBusy(card, busy) {
  card.setAttribute('aria-busy', String(busy));
  card.querySelectorAll('button, input').forEach(control => { control.disabled = busy; });
  if (busy) setConnectionMessage(card, 'Connexion en cours…');
  else if (card.isConnected) {
    // Conserver le retour de l’action à l’écran quand le fournisseur change de catégorie.
    if (!card.classList.contains('hidden') && providerFilter.value !== 'all'
        && providerFilter.value !== card.dataset.state) providerFilter.value = 'all';
    filterConnections();
  }
}

async function saveConnection(provider, card) {
  if (!card.reportValidity()) return;
  setProviderBusy(card, true);
  try {
    await storeConnectionValues(provider, card);
    setConnectionMessage(card, 'Identifiants enregistrés pour cette session.', 'success');
  } catch (error) {
    setConnectionMessage(card, error.message, 'error');
  } finally {
    setProviderBusy(card, false);
  }
}

async function storeConnectionValues(provider, card) {
  const response = await fetch(`${API_BASE}/api/connections/${encodeURIComponent(provider)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(readConnectionForm(card))
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${response.status}`);
  card.reset();
  updateProviderState(card, true, data.storage);
}

async function testConnection(provider, card) {
  const inputs = [...card.querySelectorAll('input[name]')];
  const hasEditedValues = inputs.some(input => input.value.trim() !== input.dataset.preset);
  const needsSave = hasEditedValues || card.dataset.configured !== 'true';
  if (needsSave && !card.reportValidity()) return;
  const credentials = needsSave ? readConnectionForm(card) : {};
  setProviderBusy(card, true);
  try {
    if (needsSave) await storeConnectionValues(provider, card);
    const response = await fetch(`${API_BASE}/api/connections/${encodeURIComponent(provider)}/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials)
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || data.message || `HTTP ${response.status}`);
    setConnectionMessage(card, 'Test réussi. Le fournisseur a répondu.', 'success');
  } catch (error) {
    setConnectionMessage(card, `Échec du test. ${error.message}`, 'error');
  } finally {
    setProviderBusy(card, false);
  }
}

async function clearConnection(provider, card) {
  setProviderBusy(card, true);
  try {
    const response = await fetch(`${API_BASE}/api/connections/${encodeURIComponent(provider)}`, { method: 'DELETE' });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${response.status}`);
    card.reset();
    // Une configuration serveur peut prendre le relais après la suppression.
    const current = (await fetchProviders()).find(item => item.id === provider);
    updateProviderState(card, Boolean(current?.configured), current?.storage);
    setConnectionMessage(card, 'Identifiants de session effacés.', 'success');
  } catch (error) {
    setConnectionMessage(card, error.message, 'error');
  } finally {
    setProviderBusy(card, false);
  }
}

function getReverseUrl(engine, imageUrl) {
  const encoded = encodeURIComponent(imageUrl);
  if (engine === 'google') return `https://lens.google.com/uploadbyurl?url=${encoded}`;
  if (engine === 'bing') return `https://www.bing.com/images/search?view=detailv2&iss=sbi&form=SBIHMP&sbisrc=UrlPaste&q=imgurl:${encoded}`;
  if (engine === 'yandex') return `https://yandex.com/images/search?rpt=imageview&url=${encoded}`;
  if (engine === 'tineye') return `https://tineye.com/search?url=${encoded}`;
  return imageUrl;
}

const reverseUrlStatus = document.getElementById('reverse-url-status');
const reverseLocalStatus = document.getElementById('reverse-local-status');

function clearReverseUrlError() {
  reverseUrlStatus.textContent = '';
  reverseImageUrl.removeAttribute('aria-invalid');
}

function openReverseSearch(engine) {
  const url = safeHttpUrl(reverseImageUrl.value);
  const target = url ? new URL(url) : null;
  if (!target || target.username || target.password || target.origin === location.origin) {
    reverseUrlStatus.textContent = 'Saisissez un lien public HTTP ou HTTPS sans identifiants.';
    reverseImageUrl.setAttribute('aria-invalid', 'true');
    reverseImageUrl.focus();
    return;
  }
  clearReverseUrlError();
  window.open(getReverseUrl(engine, url), '_blank', 'noopener,noreferrer');
}

function prepareReverseSearch(imageUrl) {
  clearReverseUrlError();
  reverseImageUrl.value = imageUrl || '';
  closeLightbox(false);
  setActiveTab('reverse');
  reverseImageUrl.focus();
}

reverseImageUrl.addEventListener('input', clearReverseUrlError);
if (btnReverseGoogle) btnReverseGoogle.addEventListener('click', () => openReverseSearch('google'));
if (btnReverseBing) btnReverseBing.addEventListener('click', () => openReverseSearch('bing'));
if (btnReverseYandex) btnReverseYandex.addEventListener('click', () => openReverseSearch('yandex'));
if (btnReverseTinEye) btnReverseTinEye.addEventListener('click', () => openReverseSearch('tineye'));

function readBasicJpegExif(arrayBuffer) {
  const meta = {};
  try {
    const view = new DataView(arrayBuffer);
    if (view.byteLength < 12 || view.getUint16(0, false) !== 0xFFD8) return meta;
    let offset = 2;
    while (offset + 4 < view.byteLength) {
      const marker = view.getUint16(offset, false);
      offset += 2;
      if (marker === 0xFFE1) {
        const size = view.getUint16(offset, false);
        if (offset + 8 > view.byteLength) break;
        const header = String.fromCharCode(
          view.getUint8(offset + 2), view.getUint8(offset + 3),
          view.getUint8(offset + 4), view.getUint8(offset + 5)
        );
        if (header !== 'Exif') break;
        const tiffStart = offset + 8;
        const little = view.getUint16(tiffStart, false) === 0x4949;
        const ifdOffset = view.getUint32(tiffStart + 4, little);
        const dirStart = tiffStart + ifdOffset;
        if (dirStart + 2 > view.byteLength) break;
        const entries = view.getUint16(dirStart, little);
        const readAscii = (valOffset, count) => {
          const start = tiffStart + valOffset;
          if (start < 0 || start + count > view.byteLength) return '';
          let str = '';
          for (let i = 0; i < count; i += 1) {
            const ch = view.getUint8(start + i);
            if (ch === 0) break;
            str += String.fromCharCode(ch);
          }
          return str.trim();
        };
        for (let i = 0; i < entries; i += 1) {
          const entry = dirStart + 2 + i * 12;
          if (entry + 12 > view.byteLength) break;
          const tag = view.getUint16(entry, little);
          const count = view.getUint32(entry + 4, little);
          const valOffset = view.getUint32(entry + 8, little);
          if (tag === 0x010F && count > 1 && count < 80) meta.make = readAscii(valOffset, count);
          if (tag === 0x0110 && count > 1 && count < 80) meta.model = readAscii(valOffset, count);
          if (tag === 0x0132 && count > 1 && count < 40) meta.dateTime = readAscii(valOffset, count);
          if (tag === 0x0112) meta.orientation = view.getUint16(entry + 8, little);
        }
        break;
      } else if ((marker & 0xFF00) !== 0xFF00) {
        break;
      } else {
        const len = view.getUint16(offset, false);
        if (len < 2) break;
        offset += len;
      }
    }
  } catch {
    return meta;
  }
  return meta;
}

async function computeBlobDHash(blob) {
  const bitmap = await createImageBitmap(blob);
  const width = bitmap.width;
  const height = bitmap.height;
  const canvas = document.createElement('canvas');
  canvas.width = 9;
  canvas.height = 8;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0, 9, 8);
  bitmap.close();
  const pixels = context.getImageData(0, 0, 9, 8).data;
  let hash = 0n;
  for (let row = 0; row < 8; row += 1) {
    for (let column = 0; column < 8; column += 1) {
      const offset = (row * 9 + column) * 4;
      const nextOffset = offset + 4;
      const lum = pixels[offset] * 0.299 + pixels[offset + 1] * 0.587 + pixels[offset + 2] * 0.114;
      const nextLum = pixels[nextOffset] * 0.299 + pixels[nextOffset + 1] * 0.587 + pixels[nextOffset + 2] * 0.114;
      hash = (hash << 1n) | (lum > nextLum ? 1n : 0n);
    }
  }
  return { hash: hash.toString(16).padStart(16, '0'), width, height };
}

let reverseAnalysisId = 0;

function resetReverseAnalysis() {
  reverseAnalysisId += 1;
  reverseFileInput.value = '';
  reverseLocalResult.classList.add('hidden');
  reverseLocalPreview.removeAttribute('src');
  document.getElementById('reverse-local-name').textContent = '';
  reverseLocalMeta.replaceChildren();
  reverseLocalMatches.replaceChildren();
  reverseLocalStatus.textContent = '';
  reverseLocalStatus.classList.remove('error');
}

function showReverseMatches(hash) {
  const candidates = [...allImages, ...favorites].filter(item =>
    !isVideoMediaItem(item) && /^[a-f0-9]{16}$/i.test(item.perceptualHash || '') && safeHttpUrl(item.url || item.link)
  );
  const pool = dedupeMedia(candidates);
  const matches = pool
    .map(item => ({ item, distance: perceptualHammingDistance(hash, item.perceptualHash) }))
    .filter(({ distance }) => distance <= 12)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 8);

  if (!matches.length) {
    reverseLocalMatches.textContent = pool.length
      ? `Aucune correspondance parmi les images comparées (${pool.length}).`
      : 'Aucune image avec empreinte disponible. Lancez une recherche de photos pour alimenter la comparaison.';
    return;
  }
  reverseLocalMatches.innerHTML = matches.map(({ item, distance }) => {
    const href = safeHttpUrl(item.url || item.link);
    const thumb = safeHttpUrl(item.thumbnail || item.url);
    const similarity = Math.round(((64 - distance) / 64) * 100);
    return `<a class="reverse-match-card" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">
      ${thumb ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
      <span><strong>${similarity} % de similitude</strong><br>${escapeHtml((item.title || item.source || 'Média').slice(0, 42))}</span>
    </a>`;
  }).join('');
}

async function analyzeLocalReverseFile(file) {
  resetReverseAnalysis();
  const id = reverseAnalysisId;
  if (!file?.type.startsWith('image/')) {
    reverseLocalStatus.classList.add('error');
    reverseLocalStatus.textContent = 'Ce fichier n’est pas une image. Essayez un fichier JPG, PNG ou WebP.';
    return;
  }
  reverseLocalStatus.textContent = 'Analyse de l’image en cours…';
  try {
    const [buffer, info] = await Promise.all([file.slice(0, 262144).arrayBuffer(), computeBlobDHash(file)]);
    if (id !== reverseAnalysisId) return;
    const exif = readBasicJpegExif(buffer);
    const objUrl = URL.createObjectURL(file);
    try {
      reverseLocalPreview.src = objUrl;
      await reverseLocalPreview.decode();
    } finally {
      URL.revokeObjectURL(objUrl);
    }
    if (id !== reverseAnalysisId) return;
    const properties = [
      ['Dimensions', `${info.width} × ${info.height} px`],
      ['Taille', `${(file.size / 1024).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Ko`],
      ['Empreinte dHash', info.hash],
      ['Appareil', [exif.make, exif.model].filter(Boolean).join(' ')],
      ['Date EXIF', exif.dateTime]
    ];
    document.getElementById('reverse-local-name').textContent = file.name || 'Image collée';
    reverseLocalMeta.innerHTML = properties.filter(([, value]) => value)
      .map(([label, value]) => `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`).join('');
    showReverseMatches(info.hash);
    reverseLocalResult.classList.remove('hidden');
    reverseLocalStatus.textContent = 'Analyse terminée. Résultats ci-dessous.';
    reverseLocalResult.scrollIntoView({ block: 'nearest' });
  } catch {
    if (id !== reverseAnalysisId) return;
    reverseLocalStatus.classList.add('error');
    reverseLocalStatus.textContent = 'Image illisible. Essayez une autre image au format JPG, PNG ou WebP.';
  }
}

document.getElementById('reverse-local-clear').addEventListener('click', () => {
  resetReverseAnalysis();
  reverseDropZone.focus();
});
reverseDropZone.addEventListener('click', () => reverseFileInput.click());
reverseDropZone.addEventListener('dragover', event => {
  event.preventDefault();
  reverseDropZone.classList.add('drag-over');
});
reverseDropZone.addEventListener('dragleave', () => reverseDropZone.classList.remove('drag-over'));
reverseDropZone.addEventListener('drop', event => {
  event.preventDefault();
  reverseDropZone.classList.remove('drag-over');
  void analyzeLocalReverseFile(event.dataTransfer?.files?.[0]);
});
reverseFileInput.addEventListener('change', () => {
  const file = reverseFileInput.files?.[0];
  if (file) void analyzeLocalReverseFile(file);
});
document.addEventListener('paste', event => {
  if (!reverseSection.getClientRects().length || event.defaultPrevented) return;
  const image = [...(event.clipboardData?.files || [])].find(file => file.type.startsWith('image/'));
  if (!image) return;
  event.preventDefault();
  void analyzeLocalReverseFile(image);
});

// ----------------------------------------------------
// PERSON FINDER
// ----------------------------------------------------
function splitPersonLines(value) {
  return [...new Set(String(value || '').split(/\r?\n|,|;/).map(item => item.trim()).filter(Boolean))];
}

const personFilter = document.getElementById('person-filter');
const personFormError = document.getElementById('person-form-error');
const personNotice = document.getElementById('person-notice');
const personMain = personSection.querySelector('.person-main');
const btnPersonNew = document.getElementById('btn-person-new');
const personAdvanced = document.getElementById('person-advanced');
const personPlanDrawer = document.getElementById('person-plan-drawer');
const personTypes = new Map([...personType.options].map(option => [option.value, option.text]));
let personEditorOpen = false;
let personFormChanged = false;
personBirthYear.max = String(new Date().getFullYear());
personFilter.addEventListener('input', renderPersonList);
personForm.addEventListener('input', () => {
  personFormChanged = true;
  personFormError.textContent = '';
});
personBirthYear.addEventListener('invalid', () => { personAdvanced.open = true; });
btnPersonNew.addEventListener('click', startNewPersonProfile);

function showPersonEditor(open) {
  personEditorOpen = open;
  const showForm = open || !selectedPersonId;
  personForm.classList.toggle('hidden', !showForm);
  btnPersonNew.classList.toggle('hidden', showForm);
  btnPersonCancelEdit.classList.toggle('hidden', !selectedPersonId);
  personMain.classList.toggle('hidden', showForm);
}

function startNewPersonProfile() {
  resetPersonFormMode();
  showPersonEditor(true);
  personName.focus();
}

function readPersonForm() {
  return {
    name: personName?.value.trim() || '',
    displayName: personName?.value.trim() || '',
    type: personType?.value || 'creator',
    birthYear: personBirthYear?.value ? Number(personBirthYear.value) : null,
    aliases: splitPersonLines(personAliases?.value),
    usernames: splitPersonLines(personUsernames?.value),
    accounts: splitPersonLines(personAccounts?.value).map(url => ({ url })),
    positiveKeywords: splitPersonLines(personPositive?.value),
    excludeKeywords: splitPersonLines(personExclude?.value),
    notes: personNotes?.value || '',
    publicOnly: personPublicOnly ? personPublicOnly.checked : true,
    safeMode: personSafeMode ? personSafeMode.checked : true,
    adultConfirmed: personAdultConfirmed ? personAdultConfirmed.checked : false
  };
}

function personProfileKey(person = {}) {
  return String(person.id || `name:${normalizeSearchTerm(person.displayName || person.name)}`);
}

function mergePersonProfileFallback(serverProfiles = [], fallbackProfiles = []) {
  const merged = new Map();
  fallbackProfiles.forEach(person => merged.set(personProfileKey(person), person));
  serverProfiles.forEach(person => {
    const key = personProfileKey(person);
    merged.set(key, { ...(merged.get(key) || {}), ...person });
  });
  return [...merged.values()].slice(0, 100);
}

function resetPersonFormMode() {
  editingPersonId = null;
  personFormChanged = false;
  personFormError.textContent = '';
  personNotice.textContent = '';
  personAdvanced.open = false;
  personForm?.reset();
  if (personPublicOnly) personPublicOnly.checked = true;
  if (personSafeMode) personSafeMode.checked = true;
  if (personAdultConfirmed) personAdultConfirmed.checked = false;
  if (personFormTitle) personFormTitle.textContent = 'Nouveau profil';
  const saveLabel = btnPersonSave?.querySelector('span');
  if (saveLabel) saveLabel.textContent = 'Créer le profil';
  showPersonEditor(false);
}

function editPersonProfile(person) {
  if (!person || !personForm) return;
  editingPersonId = person.id;
  personName.value = person.displayName || person.name || '';
  personType.value = person.type || 'creator';
  personBirthYear.value = person.birthYear || '';
  personAliases.value = (person.aliases || []).join('\n');
  personUsernames.value = (person.usernames || []).join('\n');
  personAccounts.value = (person.accounts || []).map(account => typeof account === 'string' ? account : account.url).filter(Boolean).join('\n');
  personPositive.value = (person.positiveKeywords || []).join('\n');
  personExclude.value = (person.excludeKeywords || []).join('\n');
  personNotes.value = person.notes || '';
  personPublicOnly.checked = person.publicOnly !== false;
  personSafeMode.checked = person.safeMode !== false;
  personAdultConfirmed.checked = person.adultConfirmed === true;
  if (personFormTitle) personFormTitle.textContent = `Modifier ${person.displayName || person.name}`;
  const saveLabel = btnPersonSave?.querySelector('span');
  if (saveLabel) saveLabel.textContent = 'Enregistrer les modifications';
  personAdvanced.open = Boolean(person.birthYear || person.notes || person.adultConfirmed || person.positiveKeywords?.length || person.excludeKeywords?.length);
  showPersonEditor(true);
  personForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
  personName.focus();
}

function renderPersonList() {
  if (!personList) return;
  const filter = normalizeSearchTerm(personFilter.value).replace(/^@/, '');
  const visible = personProfiles.filter(person =>
    [person.displayName, person.name, ...(person.aliases || []), ...(person.usernames || [])]
      .some(value => normalizeSearchTerm(value).includes(filter)));
  document.getElementById('person-count').textContent = filter ? `${visible.length}/${personProfiles.length}` : personProfiles.length;
  personFilter.closest('label').classList.toggle('hidden', !personProfiles.length);
  if (!personProfiles.length) {
    personList.innerHTML = `
      <div class="person-onboarding">
        <div class="person-illustration"><i data-lucide="contact"></i></div>
        <strong>Votre premier profil</strong>
        <p>Un nom suffit pour commencer. Ajoutez ensuite des alias et vérifiez les médias trouvés.</p>
      </div>`;
    lucide.createIcons();
    return;
  }
  if (!visible.length) {
    personList.innerHTML = '<p class="person-empty">Aucun profil ne correspond à ce filtre.</p>';
    return;
  }
  personList.innerHTML = visible.map(person => `
    <button class="person-card ${person.id === selectedPersonId ? 'active' : ''}" data-person-id="${escapeHtml(person.id)}" aria-current="${person.id === selectedPersonId}" type="button">
      <span class="person-monogram" aria-hidden="true">${escapeHtml((person.displayName || person.name).split(/\s+/).slice(0, 2).map(word => word[0]).join('').toLocaleUpperCase())}</span>
      <span><strong>${escapeHtml(person.displayName || person.name)}</strong>
      <small>${escapeHtml(personTypes.get(person.type) || 'Profil public')}</small></span>
    </button>
  `).join('');
  personList.querySelectorAll('[data-person-id]').forEach(button => {
    button.addEventListener('click', () => {
      if (personFormChanged && !window.confirm('Abandonner les modifications en cours ?')) return;
      resetPersonFormMode();
      void selectPerson(button.dataset.personId);
      personDetail.focus();
    });
  });
}

async function loadPersons() {
  if (!personList) return;
  if (!runtimeStatusResolved) await ensureRuntimeStatus();
  const fallbackProfiles = [...personProfiles];
  personList.innerHTML = '<div class="person-empty">Chargement...</div>';
  try {
    const response = await fetch(`${API_BASE}/api/persons`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const serverProfiles = data.persons || [];
    personProfiles = runtimePersistentStorage
      ? serverProfiles
      : mergePersonProfileFallback(serverProfiles, fallbackProfiles);
    localStorage.setItem('mediagatherer_persons', JSON.stringify(personProfiles));
    if (selectedPersonId && !personProfiles.some(person => person.id === selectedPersonId)) selectedPersonId = null;
    if (!selectedPersonId && personProfiles[0]) selectedPersonId = personProfiles[0].id;
    showPersonEditor(personEditorOpen || personFormChanged);
    updatePersonActions();
    renderPersonList();
    if (selectedPersonId) await selectPerson(selectedPersonId, false);
  } catch (error) {
    personProfiles = fallbackProfiles;
    renderPersonList();
    personNotice.textContent = `Impossible d’actualiser les profils. ${error.message}`;
    addConsoleLog(`[PERSON] Chargement impossible, profils locaux conservés : ${error.message}`, 'warning');
  } finally {
    updatePersonActions();
  }
}

function renderPersonDetail(person) {
  if (!personDetail) return;
  const searchableAliases = [
    ...(person.aliases || []).map(value => ({ value, kind: 'display_name' })),
    ...(person.usernames || []).map(value => ({ value: `@${String(value).replace(/^@/, '')}`, kind: 'username' }))
  ];
  const publicAccounts = (person.accounts || []).map(account => typeof account === 'string' ? { url: account } : account).filter(Boolean);
  personDetail.classList.remove('empty');
  personDetail.innerHTML = `
    <div class="person-detail-head">
      <div>
        <h4>${escapeHtml(person.displayName || person.name)}</h4>
        <p>${escapeHtml(personTypes.get(person.type) || 'Profil public')} · ${searchableAliases.length} alias · ${publicAccounts.length} compte${publicAccounts.length > 1 ? 's' : ''}</p>
      </div>
      <div class="person-detail-actions">
        <span class="person-safe-badge">${person.publicOnly !== false && person.safeMode !== false ? 'Sources publiques' : 'Profil bloqué'}</span>
        ${person.adultConfirmed ? '<span class="person-safe-badge person-adult-badge">18+ confirmé</span>' : ''}
        <button type="button" class="btn btn-secondary btn-small" data-person-edit="${escapeHtml(person.id)}"><i data-lucide="pencil"></i><span>Modifier</span></button>
        <button type="button" class="btn btn-danger btn-small" data-person-delete="${escapeHtml(person.id)}"><i data-lucide="trash-2"></i><span>Supprimer</span></button>
      </div>
    </div>
    <div class="person-chip-row">
      ${searchableAliases.map((alias, index) => `<button type="button" class="person-alias-chip" data-person-detail-alias="${index}" title="Rechercher cet alias dans l’onglet Explorer">${escapeHtml(alias.value)}</button>`).join('')}
    </div>
    <div class="person-account-list">
      ${publicAccounts.map(account => {
        const url = safeHttpUrl(account.url || '');
        const label = account.username ? `@${account.username}` : (account.platform || account.url || 'Compte public');
        return `<div class="person-account-row">
          ${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}<i data-lucide="external-link"></i></a>` : `<span>${escapeHtml(label)}</span>`}
          ${account.id ? `<button type="button" class="icon-btn" data-person-account-delete="${escapeHtml(account.id)}" title="Supprimer ce compte" aria-label="Supprimer le compte ${escapeHtml(label)}"><i data-lucide="trash-2"></i></button>` : ''}
        </div>`;
      }).join('')}
    </div>
    ${person.notes ? `<p class="person-note">${escapeHtml(person.notes)}</p>` : ''}
  `;
  personDetail.querySelector('[data-person-edit]')?.addEventListener('click', () => editPersonProfile(person));
  personDetail.querySelector('[data-person-delete]')?.addEventListener('click', () => deletePersonProfile(person.id));
  personDetail.querySelectorAll('[data-person-detail-alias]').forEach(button => {
    button.addEventListener('click', () => searchPersonAliasCandidate(searchableAliases[Number(button.dataset.personDetailAlias)]));
  });
  personDetail.querySelectorAll('[data-person-account-delete]').forEach(button => {
    button.addEventListener('click', () => deletePersonAccount(person.id, button.dataset.personAccountDelete));
  });
  lucide.createIcons();
}

async function deletePersonAccount(personId, accountId) {
  if (!personId || !accountId) return;
  try {
    const response = await fetch(`${API_BASE}/api/persons/${encodeURIComponent(personId)}/accounts/${encodeURIComponent(accountId)}`, { method: 'DELETE' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    addConsoleLog('[PERSON] Compte public supprimé.', 'success');
    await loadPersons();
  } catch (error) {
    addConsoleLog(`[PERSON] Suppression du compte impossible : ${error.message}`, 'error');
  }
}

function renderPersonAliasCandidates(candidates = []) {
  if (!personAliasDrawer || !personAliasCandidates || !personAliasSummary) return;
  activePersonAliasCandidates = [...candidates].sort((a, b) => {
    const statusOrder = { to_review: 0, probable: 1, confirmed: 2, merged: 3, rejected: 4 };
    return (statusOrder[a.status] ?? 5) - (statusOrder[b.status] ?? 5) || Number(b.confidence || 0) - Number(a.confidence || 0);
  });
  if (!selectedPersonId) {
    personAliasDrawer.classList.add('hidden');
    personAliasCandidates.innerHTML = '';
    personAliasSummary.textContent = '0 candidat';
    return;
  }
  personAliasDrawer.classList.toggle('hidden', !activePersonAliasCandidates.length);
  const pendingCount = activePersonAliasCandidates.filter(candidate => ['to_review', 'probable'].includes(candidate.status)).length;
  personAliasSummary.textContent = `${pendingCount} sur ${activePersonAliasCandidates.length}`;
  personAliasCandidates.innerHTML = activePersonAliasCandidates.length
    ? activePersonAliasCandidates.map(candidate => `
      <div class="person-alias-row" data-person-alias-id="${escapeHtml(candidate.id)}">
        <div class="person-alias-main">
          <strong>${escapeHtml(candidate.value)}</strong>
          <small><span class="alias-status-${escapeHtml(candidate.status || 'to_review')}">${escapeHtml(aliasStatusLabel(candidate.status))}</span> · confiance ${Number(candidate.confidence || 0)}% · ${(candidate.sources || []).length} source(s)</small>
          ${(candidate.evidence || []).length ? `<details class="alias-evidence"><summary>Voir les preuves</summary><div class="alias-evidence-list">${aliasEvidenceHtml(candidate)}</div></details>` : ''}
        </div>
        <div class="person-alias-actions">
          <button type="button" class="btn btn-secondary btn-small" data-person-alias-search title="Rechercher cet alias"><i data-lucide="search"></i><span>Rechercher</span></button>
          ${candidate.status !== 'confirmed' ? '<button type="button" class="btn btn-secondary btn-small" data-person-alias-status="confirmed"><i data-lucide="check"></i><span>Confirmer</span></button>' : ''}
          ${candidate.status !== 'rejected' ? '<button type="button" class="btn btn-secondary btn-small" data-person-alias-status="rejected"><i data-lucide="ban"></i><span>Rejeter</span></button>' : ''}
          <button type="button" class="icon-btn" data-person-alias-delete title="Supprimer ce candidat" aria-label="Supprimer ${escapeHtml(candidate.value)}"><i data-lucide="trash-2"></i></button>
        </div>
      </div>
    `).join('')
    : '<div class="person-empty">Aucun alias candidat pour cette fiche.</div>';
  personAliasCandidates.querySelectorAll('[data-person-alias-id]').forEach(row => {
    const candidate = activePersonAliasCandidates.find(item => item.id === row.dataset.personAliasId);
    row.querySelector('[data-person-alias-search]')?.addEventListener('click', () => searchPersonAliasCandidate(candidate));
    row.querySelectorAll('[data-person-alias-status]').forEach(button => {
      button.addEventListener('click', () => updatePersonAliasCandidate(candidate.id, button.dataset.personAliasStatus));
    });
    row.querySelector('[data-person-alias-delete]')?.addEventListener('click', () => deletePersonAliasCandidate(candidate.id));
  });
  lucide.createIcons();
}

async function updatePersonAliasCandidate(candidateId, status) {
  if (!candidateId || !selectedPersonId) return;
  const row = personAliasCandidates?.querySelector(`[data-person-alias-id="${CSS.escape(candidateId)}"]`);
  row?.querySelectorAll('button').forEach(button => { button.disabled = true; });
  try {
    const response = await fetch(`${API_BASE}/api/aliases/candidates/${encodeURIComponent(candidateId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, personId: selectedPersonId })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    addConsoleLog(`[ALIAS] ${data.value} : ${aliasStatusLabel(data.status)}.`, 'success');
    await selectPerson(selectedPersonId, false);
  } catch (error) {
    addConsoleLog(`[ALIAS] Validation impossible : ${error.message}`, 'error');
  } finally {
    row?.querySelectorAll('button').forEach(button => { button.disabled = false; });
  }
}

async function deletePersonAliasCandidate(candidateId) {
  if (!candidateId || !selectedPersonId) return;
  try {
    const response = await fetch(`${API_BASE}/api/aliases/candidates/${encodeURIComponent(candidateId)}`, { method: 'DELETE' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    addConsoleLog('[ALIAS] Candidat supprime de la fiche personne.', 'success');
    await selectPerson(selectedPersonId, false);
  } catch (error) {
    addConsoleLog(`[ALIAS] Suppression impossible : ${error.message}`, 'error');
  }
}

function searchPersonAliasCandidate(candidate) {
  if (!candidate?.value) return;
  setActiveTab('search');
  searchInput.value = candidate.value;
  searchForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
  addConsoleLog(`[ALIAS] Recherche lancee depuis Person Finder : ${candidate.value}`, 'info');
  searchForm.requestSubmit();
}

function renderPersonPlan(plan) {
  if (!personQueryPlan) return;
  const queries = Array.isArray(plan) ? plan : (plan?.queries || []);
  const sources = Array.isArray(plan?.sources) ? plan.sources : [];
  const coverage = Array.isArray(plan?.coverage) ? plan.coverage : [];
  const coverageByIdentity = coverage.reduce((map, row) => {
    if (!map.has(row.identityId)) map.set(row.identityId, []);
    map.get(row.identityId).push(row);
    return map;
  }, new Map());
  const stateLabel = {
    planned: 'Planifiée',
    interrogated: 'Interrogée',
    skipped: 'Ignorée',
    error: 'Erreur'
  };
  personQueryPlan.innerHTML = `
    <div class="person-query-summary">
      ${sources.length ? `<span class="person-query-source-summary">${sources.length} sources · ${coverage.filter(row => row.state === 'interrogated').length} couples interrogés · ${coverage.reduce((sum, row) => sum + Number(row.results || 0), 0)} résultats</span>` : ''}
      <div class="person-query-chips">${queries.map(query => `<span class="person-query-chip">${escapeHtml(query)}</span>`).join('') || '<span class="person-empty">Aucune requête générée.</span>'}</div>
    </div>
    ${coverage.length ? `
      <details class="person-coverage-drawer" open>
        <summary><span><i data-lucide="scan-search"></i> Couverture réelle des identités</span><span>${coverage.length} couples identité/source</span></summary>
        <div class="person-coverage-scroll">
          ${[...coverageByIdentity.entries()].map(([, rows]) => {
            const first = rows[0] || {};
            const resultCount = rows.reduce((sum, row) => sum + Number(row.results || 0), 0);
            return `
              <section class="person-coverage-identity">
                <header><strong>${escapeHtml(first.identityValue || 'Identité')}</strong><span>${escapeHtml(first.identityLabel || first.identityKind || '')} · ${resultCount} résultat${resultCount > 1 ? 's' : ''}</span></header>
                <div class="person-coverage-sources">
                  ${rows.map(row => `
                    <span class="person-coverage-source state-${escapeHtml(row.state || 'planned')}" title="${escapeHtml(row.reason || '')}">
                      <i data-lucide="${row.state === 'error' ? 'circle-alert' : (row.state === 'skipped' ? 'circle-minus' : (row.state === 'interrogated' ? 'circle-check' : 'clock-3'))}"></i>
                      ${escapeHtml(row.sourceLabel || row.sourceId)}
                      <small>${escapeHtml(stateLabel[row.state] || row.state || 'Planifiée')}${row.results ? ` · ${Number(row.results)}` : ''}</small>
                    </span>
                  `).join('')}
                </div>
              </section>
            `;
          }).join('')}
        </div>
      </details>
    ` : ''}
  `;
  lucide.createIcons();
}

function renderPersonMedia(links) {
  if (!personMediaList) return;
  activePersonGalleryLinks = [...(links || [])];
  document.getElementById('person-media-count').textContent = activePersonGalleryLinks.length;
  if (!links.length) {
    const filtered = personGalleryQuery.value.trim() || personGalleryType.value !== 'all' || personGalleryStatus.value !== 'all';
    personMediaList.innerHTML = filtered
      ? '<div class="person-empty">Aucun média ne correspond aux filtres.</div>'
      : '<div class="person-empty">Aucun média associé. Lancez une recherche pour alimenter la galerie.</div>';
    return;
  }
  personMediaList.innerHTML = links.map(link => {
    const media = link.media || {};
    const preview = safeHttpUrl(media.thumbnail || (link.mediaType === 'image' ? media.url : '') || '');
    const sourceUrl = safeHttpUrl(media.link || media.url || '');
    return `
      <article class="person-media-row" data-person-media-id="${escapeHtml(link.id)}">
        ${preview
          ? `<img src="${escapeHtml(preview)}" loading="lazy" referrerpolicy="no-referrer" alt="${escapeHtml(media.title || 'Aperçu média')}">`
          : `<div class="person-media-placeholder" aria-label="${link.mediaType === 'video' ? 'Vidéo sans miniature' : 'Média sans miniature'}"><i data-lucide="${link.mediaType === 'video' ? 'video' : 'file'}"></i></div>`}
        <div class="person-media-main">
          <strong>${escapeHtml(media.title || 'Média sans titre')}</strong>
          <span>${escapeHtml(media.source || '')} · Score de correspondance ${Number(link.personScore ?? media.confidenceScore ?? 0)} %</span>
          <small>${escapeHtml((link.evidence || media.matchReasons || []).slice(0, 3).join(' · '))}</small>
        </div>
        <div class="person-media-actions">
          <label class="sr-only" for="person-media-status-${escapeHtml(link.id)}">Statut de validation</label>
          <select id="person-media-status-${escapeHtml(link.id)}" data-person-status="${escapeHtml(link.id)}">
            ${[
              ['to_review', 'À vérifier'],
              ['probable', 'Probable'],
              ['confirmed', 'Confirmé'],
              ['saved', 'Sauvegardé'],
              ['false_positive', 'Faux positif'],
              ['excluded', 'Exclu']
            ].map(([value, label]) => `<option value="${value}" ${link.status === value ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
          <button data-person-details="${escapeHtml(link.id)}" class="icon-btn" type="button" title="Voir les preuves" aria-label="Voir les preuves"><i data-lucide="badge-check"></i></button>
          ${sourceUrl ? `<a href="${escapeHtml(sourceUrl)}" class="icon-btn" target="_blank" rel="noopener noreferrer" title="Ouvrir la source" aria-label="Ouvrir la source"><i data-lucide="external-link"></i></a>` : ''}
        </div>
      </article>
    `;
  }).join('');
  personMediaList.querySelectorAll('[data-person-status]').forEach(select => {
    select.addEventListener('change', () => validatePersonMedia(select.dataset.personStatus, select.value));
  });
  personMediaList.querySelectorAll('[data-person-details]').forEach(button => {
    button.addEventListener('click', () => showPersonMediaDetails(button.dataset.personDetails));
  });
  lucide.createIcons();
}

function personGalleryUrl(personId = selectedPersonId) {
  const params = new URLSearchParams();
  if (personGalleryQuery?.value.trim()) params.set('q', personGalleryQuery.value.trim());
  if (personGalleryType?.value && personGalleryType.value !== 'all') params.set('type', personGalleryType.value);
  if (personGalleryStatus?.value && personGalleryStatus.value !== 'all') params.set('status', personGalleryStatus.value);
  if (personGallerySort?.value) params.set('sort', personGallerySort.value);
  return `${API_BASE}/api/persons/${encodeURIComponent(personId)}/gallery?${params}`;
}

async function loadPersonGallery(personId = selectedPersonId, options = {}) {
  if (!personId) return [];
  try {
    const response = await fetch(personGalleryUrl(personId));
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (personId === selectedPersonId) renderPersonMedia(data.links || []);
    return data.links || [];
  } catch (error) {
    if (!options.silent) addConsoleLog(`[PERSON] Galerie impossible à charger : ${error.message}`, 'error');
    return [];
  }
}

async function showPersonMediaDetails(linkId) {
  if (!selectedPersonId || !linkId || !personMediaDetailsDrawer || !personMediaDetails) return;
  personMediaDetailsDrawer.classList.remove('hidden');
  personMediaDetailsDrawer.open = true;
  personMediaDetailsSummary.textContent = 'Chargement...';
  personMediaDetails.innerHTML = '<div class="person-empty">Chargement des preuves...</div>';
  personMediaDetailsDrawer.scrollIntoView({ block: 'nearest' });
  try {
    const response = await fetch(`${API_BASE}/api/persons/${encodeURIComponent(selectedPersonId)}/media/${encodeURIComponent(linkId)}/details`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    const link = data.link || {};
    const media = link.media || {};
    const sourceUrl = safeHttpUrl(data.proof?.url || media.link || media.url || '');
    personMediaDetailsSummary.textContent = media.source || link.status || '';
    personMediaDetails.innerHTML = `
      <div class="person-proof-grid">
        <div><span>Titre</span><strong>${escapeHtml(media.title || 'Sans titre')}</strong></div>
        <div><span>Statut</span><strong>${escapeHtml(link.status || 'to_review')}</strong></div>
        <div><span>Score personne</span><strong>${Number(link.personScore || 0)}%</strong></div>
        <div><span>Identité utilisée</span><strong>${escapeHtml(link.identityValue || link.identityKind || 'Non renseignée')}</strong></div>
        <div><span>Requête</span><strong>${escapeHtml(data.proof?.query || link.query || 'Non renseignée')}</strong></div>
        <div><span>Qualité média</span><strong>${escapeHtml(media.qualityStateLabel || media.qualityLabel || 'Qualité non vérifiée')}</strong></div>
      </div>
      <div class="person-proof-list">
        ${(data.proof?.evidence || link.evidence || []).map(reason => `<span><i data-lucide="check"></i>${escapeHtml(reason)}</span>`).join('') || '<span>Aucune preuve textuelle enregistrée.</span>'}
      </div>
      ${sourceUrl ? `<a class="btn btn-secondary" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer"><i data-lucide="external-link"></i><span>Ouvrir la source publique</span></a>` : ''}
    `;
    lucide.createIcons();
  } catch (error) {
    personMediaDetailsSummary.textContent = 'Erreur';
    personMediaDetails.innerHTML = `<div class="person-empty">${escapeHtml(error.message)}</div>`;
  }
}

function renderPersonRelations(nodes, edges) {
  const nodeLabels = new Map(nodes.map(node => [node.id, node.label]));
  const nodeTypes = { person: 'Profil', alias: 'Alias', account: 'Comptes', media: 'Médias', source: 'Sources', query: 'Requêtes', rule: 'Règles' };
  const relations = {
    has_alias: 'Alias', has_account: 'Compte', identifies_account: 'Identifiant de', uses_rule: 'Règle',
    has_media: 'Média', published_media: 'A publié', from_source: 'Source', found_by_query: 'Trouvé via',
    searched_with: 'Recherche', matched_rule: 'Correspond à', evaluated_by_rule: 'Évaluée par'
  };
  const counts = new Map();
  for (const { type } of nodes) counts.set(type, (counts.get(type) || 0) + 1);
  const types = [...new Set(edges.map(edge => edge.type))];
  personAnalysisSummary.textContent = `${nodes.length} éléments · ${edges.length} relations`;
  personAnalysisContent.innerHTML = `
    <div class="person-graph-summary">${[...counts].map(([type, count]) => `<span><strong>${count}</strong>${escapeHtml(nodeTypes[type] || type)}</span>`).join('')}</div>
    ${types.length > 1 ? `<select aria-label="Filtrer les relations">
      <option value="">Toutes les relations</option>
      ${types.map(type => `<option value="${escapeHtml(type)}">${escapeHtml(relations[type] || type)}</option>`).join('')}
    </select>` : ''}
    <div class="person-relation-list"></div>
    <button class="btn btn-secondary btn-small" type="button">Voir plus de relations</button>
  `;
  const list = personAnalysisContent.querySelector('.person-relation-list');
  const filter = personAnalysisContent.querySelector('select');
  const more = personAnalysisContent.querySelector('button');
  let visible = edges;
  function appendRows() {
    const offset = list.childElementCount;
    const rows = visible.slice(offset, offset + 60);
    list.insertAdjacentHTML('beforeend', rows.map(edge => `
      <div class="person-link">
        <strong>${escapeHtml(nodeLabels.get(edge.from) || 'Élément sans titre')}</strong>
        <span>${escapeHtml(relations[edge.type] || edge.type)}</span>
        <strong>${escapeHtml(nodeLabels.get(edge.to) || 'Élément sans titre')}</strong>
      </div>`).join('') || '<span>Aucune relation publique.</span>');
    more.classList.toggle('hidden', list.childElementCount >= visible.length);
  }
  filter?.addEventListener('change', () => {
    visible = filter.value ? edges.filter(edge => edge.type === filter.value) : edges;
    list.replaceChildren();
    appendRows();
    list.scrollTop = 0;
  });
  more.addEventListener('click', () => {
    const next = list.childElementCount;
    appendRows();
    list.children[next]?.scrollIntoView({ block: 'nearest' });
  });
  appendRows();
}

async function showPersonAnalysis(kind) {
  if (!selectedPersonId || !personAnalysisDrawer || !personAnalysisContent) return;
  personAnalysisDrawer.classList.remove('hidden');
  personAnalysisDrawer.open = true;
  personAnalysisSummary.textContent = 'Chargement...';
  personAnalysisContent.innerHTML = '<div class="person-empty">Analyse en cours...</div>';
  personAnalysisDrawer.scrollIntoView({ block: 'nearest' });
  try {
    const response = await fetch(`${API_BASE}/api/persons/${encodeURIComponent(selectedPersonId)}/${kind}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (kind === 'report') {
      const stats = data.stats || {};
      personAnalysisSummary.textContent = `${stats.media?.validated || 0}/${stats.media?.total || 0} médias validés`;
      personAnalysisContent.innerHTML = `
        <div class="person-proof-grid">
          <div><span>Médias</span><strong>${Number(stats.media?.total || 0)}</strong></div>
          <div><span>Validés</span><strong>${Number(stats.media?.validated || 0)}</strong></div>
          <div><span>À vérifier</span><strong>${Number(stats.media?.needsReview || 0)}</strong></div>
          <div><span>Alias confirmés</span><strong>${Number(stats.aliases?.confirmed || 0)}</strong></div>
          <div><span>Comptes confirmés</span><strong>${Number(stats.accounts?.confirmed || 0)}</strong></div>
          <div><span>Sources</span><strong>${Number(stats.sources?.length || 0)}</strong></div>
          <div><span>Recherches</span><strong>${Number(stats.searches?.runs || 0)}</strong></div>
          <div><span>Couples interrogés</span><strong>${Number(stats.searches?.coverage?.interrogated || 0)}</strong></div>
        </div>
        <div class="person-source-report">${(stats.sources || []).map(source => `<span>${escapeHtml(source.label || source.id)} · ${Number(source.validated || 0)}/${Number(source.total || 0)}</span>`).join('') || '<span>Aucune source.</span>'}</div>
        <a class="btn btn-secondary" href="${API_BASE}/api/exports/person-report?personId=${encodeURIComponent(selectedPersonId)}&format=json"><i data-lucide="download"></i><span>Exporter le rapport JSON</span></a>
      `;
    } else {
      renderPersonRelations(data.nodes || [], data.edges || []);
    }
    lucide.createIcons();
  } catch (error) {
    personAnalysisSummary.textContent = 'Erreur';
    personAnalysisContent.innerHTML = `<div class="person-empty">${escapeHtml(error.message)}</div>`;
  }
}

function renderPersonTimeline(events) {
  if (!personTimelineList) return;
  personTimelineList.innerHTML = (events || []).map(event => `
    <div class="person-timeline-item">
      <span>${escapeHtml(new Date(event.date || Date.now()).toLocaleDateString())}</span>
      <strong>${escapeHtml(event.title || event.type)}</strong>
      <small>${escapeHtml(event.status || event.type || '')}</small>
    </div>
  `).join('') || '<div class="person-empty">Aucun événement pour ce profil.</div>';
}

function renderPersonRules(rules) {
  if (!personRuleList) return;
  personRuleList.innerHTML = (rules || []).map(rule => `
    <div class="person-rule-row">
      <span>${escapeHtml(rule.value)} · ${escapeHtml([...personRuleAction.options].find(option => option.value === rule.action)?.text || rule.action)}</span>
      <button data-rule-delete="${escapeHtml(rule.id)}" class="btn btn-secondary btn-small" type="button" aria-label="Supprimer la règle"><i data-lucide="trash-2"></i></button>
    </div>
  `).join('') || '<div class="person-empty">Aucune règle de validation.</div>';
  personRuleList.querySelectorAll('[data-rule-delete]').forEach(button => {
    button.addEventListener('click', () => deletePersonRule(button.dataset.ruleDelete));
  });
  lucide.createIcons();
}

async function selectPerson(id, rerenderList = true) {
  if (!id) return;
  const changed = personDetail.dataset.profile !== id;
  if (changed) {
    personDetail.dataset.profile = id;
    personMediaDetailsDrawer.classList.add('hidden');
    personAnalysisDrawer.classList.add('hidden');
    personAliasDrawer.open = false;
    personPlanDrawer.open = false;
    personQueryPlan.replaceChildren();
    personAliasDrawer.classList.add('hidden');
    personRuleValue.value = '';
    personTimelineList.replaceChildren();
    personRuleList.replaceChildren();
    personMediaList.replaceChildren();
    personGalleryQuery.value = '';
    personGalleryStatus.value = personGalleryType.value = 'all';
    personIncludeNsfw.checked = false;
    document.getElementById('person-media-count').textContent = '';
  }
  selectedPersonId = id;
  updatePersonActions();
  if (rerenderList) renderPersonList();
  const localPerson = personProfiles.find(person => person.id === id);
  if (localPerson) renderPersonDetail(localPerson);
  personSection?.setAttribute('aria-busy', 'true');
  try {
    const planParams = new URLSearchParams({
      depth: personDepth?.value || 'normal',
      maxQueries: String(Math.max(1, Math.min(40, Number(personMaxQueries?.value || 10))))
    });
    const [personRes, planRes, coverageRes, galleryRes, timelineRes, rulesRes, aliasesRes] = await Promise.all([
      fetch(`${API_BASE}/api/persons/${encodeURIComponent(id)}`),
      fetch(`${API_BASE}/api/persons/${encodeURIComponent(id)}/search-plan?${planParams}`),
      fetch(`${API_BASE}/api/persons/${encodeURIComponent(id)}/search-coverage`),
      fetch(personGalleryUrl(id)),
      fetch(`${API_BASE}/api/persons/${encodeURIComponent(id)}/timeline`),
      fetch(`${API_BASE}/api/persons/${encodeURIComponent(id)}/validation/rules`),
      fetch(`${API_BASE}/api/aliases/candidates?personId=${encodeURIComponent(id)}`)
    ]);
    if (selectedPersonId !== id) return;
    if (personRes.ok) {
      const latestPerson = await personRes.json();
      personProfiles = personProfiles.map(person => person.id === latestPerson.id ? latestPerson : person);
      localStorage.setItem('mediagatherer_persons', JSON.stringify(personProfiles));
      renderPersonList();
      renderPersonDetail(latestPerson);
    }
    if (planRes.ok) {
      const plan = await planRes.json();
      const latestCoverage = coverageRes.ok ? await coverageRes.json() : {};
      const sameDepth = latestCoverage.latest?.depth === plan.depth;
      renderPersonPlan(sameDepth ? { ...plan, coverage: latestCoverage.coverage || [] } : plan);
    }
    if (galleryRes.ok) renderPersonMedia((await galleryRes.json()).links || []);
    if (timelineRes.ok) renderPersonTimeline((await timelineRes.json()).events || []);
    if (rulesRes.ok) renderPersonRules((await rulesRes.json()).rules || []);
    if (aliasesRes.ok) renderPersonAliasCandidates((await aliasesRes.json()).candidates || []);
  } catch (error) {
    personNotice.textContent = `Certains éléments du profil sont indisponibles. ${error.message}`;
    addConsoleLog(`[PERSON] Impossible de charger tous les détails : ${error.message}`, 'error');
  } finally {
    personSection?.removeAttribute('aria-busy');
    updatePersonActions();
  }
}

async function savePersonProfile(event) {
  event.preventDefault();
  const payload = readPersonForm();
  if (!payload.name) {
    personFormError.textContent = 'Saisissez un nom ou un pseudo public.';
    personName.focus();
    return;
  }
  if (payload.adultConfirmed && payload.birthYear && payload.birthYear >= new Date().getFullYear() - 18) {
    personAdvanced.open = true;
    personFormError.textContent = 'Cette année de naissance ne permet pas de confirmer la majorité. Décochez la confirmation.';
    personAdultConfirmed.focus();
    return;
  }
  if (!payload.publicOnly || !payload.safeMode) {
    alert('Public only et Safe mode sont obligatoires pour toute fiche Person Finder.');
    (!payload.publicOnly ? personPublicOnly : personSafeMode)?.focus();
    return;
  }
  const targetId = editingPersonId;
  const method = targetId ? 'PATCH' : 'POST';
  const endpoint = targetId
    ? `${API_BASE}/api/persons/${encodeURIComponent(targetId)}`
    : `${API_BASE}/api/persons`;
  if (btnPersonSave) btnPersonSave.disabled = true;
  personForm?.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch(endpoint, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    const person = data;
    personProfiles = [person, ...personProfiles.filter(item => item.id !== person.id)].slice(0, 100);
    localStorage.setItem('mediagatherer_persons', JSON.stringify(personProfiles));
    selectedPersonId = person.id;
    personFilter.value = '';
    resetPersonFormMode();
    renderPersonList();
    renderPersonDetail(person);
    personDetail.focus();
    personNotice.textContent = `Profil ${targetId ? 'mis à jour' : 'créé'}.`;
    addConsoleLog(`[PERSON] Profil ${targetId ? 'modifié' : 'créé'} : ${person.displayName || person.name}.`, 'success');
    await loadPersons();
  } catch (error) {
    addConsoleLog(`[PERSON] Enregistrement impossible : ${error.message}`, 'error');
    personFormError.textContent = `Enregistrement impossible. ${error.message}`;
  } finally {
    personForm?.removeAttribute('aria-busy');
    if (btnPersonSave) btnPersonSave.disabled = false;
  }
}

async function deletePersonProfile(id) {
  const person = personProfiles.find(item => item.id === id);
  if (!person || !window.confirm(`Supprimer le profil ${person.displayName || person.name} et ses liens associés ?`)) return;
  personSection?.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch(`${API_BASE}/api/persons/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!response.ok && response.status !== 404) throw new Error(`HTTP ${response.status}`);
    personProfiles = personProfiles.filter(item => item.id !== id);
    localStorage.setItem('mediagatherer_persons', JSON.stringify(personProfiles));
    selectedPersonId = personProfiles[0]?.id || null;
    resetPersonFormMode();
    personFilter.value = '';
    personNotice.textContent = 'Profil supprimé.';
    updatePersonActions();
    renderPersonList();
    if (selectedPersonId) await selectPerson(selectedPersonId, false);
    else if (personDetail) {
      personDetail.className = 'person-detail empty';
      personDetail.textContent = '';
      renderPersonMedia([]);
      renderPersonAliasCandidates([]);
      renderPersonTimeline([]);
      renderPersonRules([]);
    }
  } catch (error) {
    personNotice.textContent = `Suppression impossible. ${error.message}`;
    addConsoleLog(`[PERSON] Suppression serveur impossible : ${error.message}`, 'warning');
  } finally {
    personSection?.removeAttribute('aria-busy');
  }
}

async function previewPersonPlan() {
  if (!selectedPersonId || !personMaxQueries.reportValidity()) return;
  const personId = selectedPersonId;
  try {
    const params = new URLSearchParams({
      depth: personDepth?.value || 'normal',
      maxQueries: String(Math.max(1, Math.min(40, Number(personMaxQueries?.value || 10))))
    });
    const response = await fetch(`${API_BASE}/api/persons/${encodeURIComponent(selectedPersonId)}/search-plan?${params}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (personId !== selectedPersonId) return;
    renderPersonPlan(data);
    personPlanDrawer.open = true;
  } catch (error) {
    personNotice.textContent = `Plan indisponible. ${error.message}`;
    addConsoleLog(`[PERSON] Plan impossible à charger : ${error.message}`, 'error');
  }
}

async function resolvePersonIdentity() {
  if (!selectedPersonId) return;
  const selected = personProfiles.find(person => person.id === selectedPersonId);
  if (selected?.publicOnly === false || selected?.safeMode === false) {
    alert('Modifiez cette fiche pour activer Public only et Safe mode avant la résolution.');
    editPersonProfile(selected);
    return;
  }
  const includeNsfw = Boolean(personIncludeNsfw?.checked);
  if (includeNsfw && selected?.adultConfirmed !== true) {
    alert('Confirmez d abord que la fiche concerne une personne adulte.');
    return;
  }
  if (btnPersonResolve) btnPersonResolve.disabled = true;
  try {
    const response = await fetch(`${API_BASE}/api/persons/${encodeURIComponent(selectedPersonId)}/identity/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ includeNsfw })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    addConsoleLog(`[IDENTITE] ${data.aliases?.length || 0} alias et ${data.accounts?.length || 0} comptes publics vérifiés.`, 'success');
    await loadPersons();
  } catch (error) {
    alert(error.message);
  } finally {
    updatePersonActions();
  }
}

async function runPersonSearch() {
  if (!selectedPersonId || !personMaxQueries.reportValidity() || !personMinScore.reportValidity()) return;
  const profileId = selectedPersonId;
  const selected = personProfiles.find(person => person.id === selectedPersonId);
  if (selected?.publicOnly === false || selected?.safeMode === false) {
    alert('Modifiez cette fiche pour activer Public only et Safe mode avant toute recherche.');
    editPersonProfile(selected);
    return;
  }
  const includeNsfw = Boolean(personIncludeNsfw?.checked);
  if (includeNsfw && selected?.adultConfirmed !== true) {
    alert('La confirmation adulte est requise sur cette fiche.');
    return;
  }
  const birthYear = Number(selected?.birthYear || 0);
  if (includeNsfw && birthYear && birthYear >= new Date().getFullYear() - 18) {
    alert('Les sources 18+ sont interdites lorsque la majorité est impossible à confirmer avec l’année renseignée.');
    return;
  }
  if (personSearchGalleryTimer) {
    personNotice.textContent = 'Une recherche est déjà en cours. Attendez la fin de la recherche pour en lancer une autre.';
    return;
  }
  personNotice.textContent = `Recherche en cours pour ${selected?.displayName || selected?.name}…`;
  const minScore = Number(personMinScore.value);
  const maxQueries = Number(personMaxQueries.value);
  personSearchGalleryTimer = setInterval(() => {
    if (profileId === selectedPersonId) void loadPersonGallery(profileId, { silent: true });
  }, 1500);
  const depth = personDepth?.value || 'normal';
  const adultSources = ['stashdb', 'iafd', 'babepedia', 'erome', 'redgifs', 'redtube', 'eporner', 'porntrex', 'phunforum', 'planetsuzy', 'bellazon'];
  if (['deep', 'archive'].includes(depth)) adultSources.push('fanvue', 'indexxx', 'boobpedia', 'chaturbate', 'stripchat', 'camsoda', 'livejasmin');
  const identitySources = ['wikidata', 'wikipedia', 'tvmaze', 'openlibrary', 'github', 'musicbrainz', 'bluesky', 'mastodon', 'linktree', 'beacons', 'allmylinks', 'carrd'];
  if (includeNsfw) identitySources.push('stashdb', 'iafd', 'theporndb', 'fanvue', 'indexxx', 'boobpedia');
  if (btnPersonSearch) btnPersonSearch.disabled = true;
  personSection?.setAttribute('aria-busy', 'true');
  try {
    const planParams = new URLSearchParams({
      depth,
      maxQueries: String(maxQueries)
    });
    const planResponse = await fetch(`${API_BASE}/api/persons/${encodeURIComponent(profileId)}/search-plan?${planParams}`);
    const plan = await planResponse.json().catch(() => ({}));
    if (!planResponse.ok) throw new Error(plan.error || `HTTP ${planResponse.status}`);
    const sources = [...new Set([...(plan.sources || []), ...(includeNsfw ? adultSources : [])])];
    if (profileId === selectedPersonId) renderPersonPlan({ ...plan, sources });
    const response = await fetch(`${API_BASE}/api/persons/${encodeURIComponent(profileId)}/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        depth,
        maxQueries,
        minScore,
        sources: sources.join(','),
        identitySources: identitySources.join(','),
        adultConfirmed: includeNsfw && selected?.adultConfirmed === true,
        resolveIdentity: true
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Recherche Person Finder impossible.');
    if (profileId !== selectedPersonId) return;
    personNotice.textContent = `Recherche terminée. ${data.created || 0} nouveaux médias · ${data.completedQueries || 0} requêtes terminées · ${data.failedQueries || 0} échecs.`;
    renderPersonPlan(data.run || data);
    addConsoleLog(`[PERSON] ${data.created || 0} médias liés; ${data.completedQueries || 0}/${data.queries?.length || 0} requêtes terminées${data.failedQueries ? `; ${data.failedQueries} échec(s)` : ''}.`, data.failedQueries ? 'warning' : 'success');
    await selectPerson(selectedPersonId);
  } catch (error) {
    addConsoleLog(`[PERSON] Recherche impossible : ${error.message}`, 'error');
    if (profileId === selectedPersonId) personNotice.textContent = `Recherche impossible. ${error.message}`;
  } finally {
    clearInterval(personSearchGalleryTimer);
    personSearchGalleryTimer = null;
    personSection?.removeAttribute('aria-busy');
    updatePersonActions();
  }
}

async function validatePersonMedia(linkId, status) {
  if (!selectedPersonId) return;
  personSection?.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch(`${API_BASE}/api/persons/${encodeURIComponent(selectedPersonId)}/media/${encodeURIComponent(linkId)}/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    await selectPerson(selectedPersonId);
  } catch (error) {
    addConsoleLog(`[PERSON] Validation média impossible : ${error.message}`, 'error');
  } finally {
    personSection?.removeAttribute('aria-busy');
    updatePersonActions();
  }
}

async function savePersonRule(event) {
  event.preventDefault();
  if (!selectedPersonId || !personRuleValue?.value.trim()) return;
  personRuleForm?.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch(`${API_BASE}/api/persons/${encodeURIComponent(selectedPersonId)}/validation/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        value: personRuleValue.value.trim(),
        type: personRuleType?.value || 'keyword',
        action: personRuleAction?.value || 'exclude'
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    personRuleValue.value = '';
    await selectPerson(selectedPersonId);
  } catch (error) {
    addConsoleLog(`[PERSON] Règle non enregistrée : ${error.message}`, 'error');
  } finally {
    personRuleForm?.removeAttribute('aria-busy');
    updatePersonActions();
  }
}

async function deletePersonRule(ruleId) {
  if (!selectedPersonId) return;
  personRuleForm?.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch(`${API_BASE}/api/persons/${encodeURIComponent(selectedPersonId)}/validation/rules/${encodeURIComponent(ruleId)}`, { method: 'DELETE' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    await selectPerson(selectedPersonId);
  } catch (error) {
    addConsoleLog(`[PERSON] Suppression de règle impossible : ${error.message}`, 'error');
  } finally {
    personRuleForm?.removeAttribute('aria-busy');
    updatePersonActions();
  }
}

if (personForm) personForm.addEventListener('submit', savePersonProfile);
if (btnPersonCancelEdit) btnPersonCancelEdit.addEventListener('click', resetPersonFormMode);
if (btnPersonRefresh) btnPersonRefresh.addEventListener('click', loadPersons);
if (btnPersonPlan) btnPersonPlan.addEventListener('click', previewPersonPlan);
if (btnPersonResolve) btnPersonResolve.addEventListener('click', resolvePersonIdentity);
if (btnPersonSearch) btnPersonSearch.addEventListener('click', runPersonSearch);
if (btnPersonReport) btnPersonReport.addEventListener('click', () => showPersonAnalysis('report'));
if (btnPersonReportHtml) btnPersonReportHtml.addEventListener('click', () => {
  if (!selectedPersonId) return;
  window.open(`${API_BASE}/api/persons/${encodeURIComponent(selectedPersonId)}/report?format=html`, '_blank', 'noopener,noreferrer');
});
if (btnPersonGraph) btnPersonGraph.addEventListener('click', () => showPersonAnalysis('graph'));
if (btnPersonGalleryExport) btnPersonGalleryExport.addEventListener('click', () => {
  if (selectedPersonId) window.location.assign(`${API_BASE}/api/exports/person-gallery?personId=${encodeURIComponent(selectedPersonId)}&format=json`);
});
if (personDepth) personDepth.addEventListener('change', previewPersonPlan);
if (personRuleForm) personRuleForm.addEventListener('submit', savePersonRule);
let personGalleryFilterTimer = null;
[personGalleryQuery, personGalleryType, personGalleryStatus, personGallerySort].forEach(control => {
  if (!control) return;
  control.addEventListener(control === personGalleryQuery ? 'input' : 'change', () => {
    clearTimeout(personGalleryFilterTimer);
    personGalleryFilterTimer = setTimeout(() => void loadPersonGallery(), control === personGalleryQuery ? 250 : 0);
  });
});

function createSearchAbortError() {
  return new DOMException('Recherche annulée', 'AbortError');
}

function isSearchAbort(error, signal) {
  return signal?.aborted === true || error?.name === 'AbortError';
}

function isActiveSearch(token, signal) {
  return token === activeSearchToken && signal?.aborted !== true;
}

function assertActiveSearch(token, signal) {
  if (!isActiveSearch(token, signal)) throw createSearchAbortError();
}

function setSearchRunningState(running) {
  window.syncExplorer?.();
  searchForm?.setAttribute('aria-busy', running ? 'true' : 'false');
  btnCancelSearch?.classList.toggle('hidden', !running);
  if (btnSearchSubmit) btnSearchSubmit.title = running ? 'Annuler la recherche active ou lancer une nouvelle recherche' : 'Lancer la recherche';
}

function beginSearchSession() {
  activeSearchController?.abort();
  refreshSearchController?.abort();
  refreshSearchController = null;
  const controller = new AbortController();
  const token = activeSearchToken + 1;
  activeSearchToken = token;
  activeSearchController = controller;
  setSearchRunningState(true);
  return { controller, token };
}

function cancelActiveSearch() {
  const hadActiveSearch = Boolean(activeSearchController && !activeSearchController.signal.aborted);
  activeSearchToken += 1;
  activeSearchController?.abort();
  refreshSearchController?.abort();
  activeSearchController = null;
  refreshSearchController = null;
  setSearchRunningState(false);
  document.querySelectorAll('.source-status-dot.loading').forEach(dot => {
    dot.className = 'source-status-dot idle';
    dot.title = 'Recherche annulée';
  });
  if (hadActiveSearch) {
    document.body.dataset.cancelled = 'true';
    addConsoleLog('Recherche annulée. Les résultats déjà reçus sont conservés.', 'warning');
    applyFilters();
  }
}

function abortableDelay(delay, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(createSearchAbortError());
    const handleAbort = () => {
      clearTimeout(timeoutId);
      reject(createSearchAbortError());
    };
    const timeoutId = setTimeout(() => {
      signal?.removeEventListener('abort', handleAbort);
      resolve();
    }, delay);
    signal?.addEventListener('abort', handleAbort, { once: true });
  });
}

if (btnCancelSearch) btnCancelSearch.addEventListener('click', cancelActiveSearch);

function getCurrentSearchConfig() {
  const checkedSources = [];
  document.querySelectorAll('.sources-list input[type="checkbox"]').forEach(cb => {
    if (cb.checked) checkedSources.push(cb.value);
  });

  return {
    query: searchInput.value.trim(),
    semantic: window.MediaAssistant?.enabled() || false,
    checkedSources,
    safeSearch: safeSearchToggle ? safeSearchToggle.checked : true,
    adultConfirmed: adultConfirmedToggle ? adultConfirmedToggle.checked : false,
    riskMode: safetyRiskMode ? safetyRiskMode.value : 'cautious',
    matchMode: searchMatchMode ? searchMatchMode.value : 'smart',
    exactMode: searchMatchMode ? searchMatchMode.value === 'strict' : false,
    accountMode: accountScrapeMode ? accountScrapeMode.value : 'complete',
    mediaKind: mediaKindMode ? mediaKindMode.value : 'both',
    sizeVal: document.getElementById('filter-size').value,
    typeVal: document.getElementById('filter-type').value,
    colorVal: ''
  };
}

function buildSearchUrl(config, sources) {
  const freshParams = config.fresh ? `&fresh=true&since=${encodeURIComponent(config.since || '')}` : '';
  const terms = config.semantic && !config.exactMode ? MediaIntent.interpret(config.query).web : config.query;
  return `${API_BASE}/api/search?q=${encodeURIComponent(terms)}&sources=${encodeURIComponent(sources)}&safe=${config.safeSearch}&adultConfirmed=${config.adultConfirmed === true}&risk=${encodeURIComponent(config.riskMode)}&exact=${config.exactMode ? 'true' : 'false'}&mode=${encodeURIComponent(config.matchMode || (config.exactMode ? 'strict' : 'smart'))}&accountMode=${encodeURIComponent(config.accountMode || 'complete')}&media=${encodeURIComponent(config.mediaKind || 'both')}&record=false${freshParams}&size=${config.sizeVal}&type=${config.typeVal}&color=${config.colorVal}`;
}

function updateAutoRefreshButton(active) {
  if (!btnAutoRefresh) return;
  btnAutoRefresh.classList.toggle('active', active);
  btnAutoRefresh.innerHTML = active
    ? '<i data-lucide="pause"></i><span>Suspendre</span>'
    : '<i data-lucide="refresh-cw"></i><span>Activer</span>';
  lucide.createIcons();
}

function stopAutoRefresh() {
  if (refreshTimerId) {
    clearInterval(refreshTimerId);
    refreshTimerId = null;
  }
  updateAutoRefreshButton(false);
}

function startAutoRefresh(options = {}) {
  if (!lastSearchConfig || !lastSearchConfig.query) {
    alert('Lancez une recherche avant dactiver le refresh.');
    return;
  }

  const intervalSeconds = Number(autoRefreshInterval?.value || 0);
  if (!intervalSeconds) {
    window.showNotice?.('Choisissez un intervalle d’actualisation.');
    autoRefreshInterval.focus();
    stopAutoRefresh();
    return;
  }

  if (!options.keepRefresh) stopAutoRefresh();
  refreshCycleCount = 0;
  refreshTimerId = setInterval(() => runRefreshSearch(), intervalSeconds * 1000);
  updateAutoRefreshButton(true);
  addConsoleLog(`[REFRESH] Surveillance active toutes les ${intervalSeconds}s.`, 'info');
}

async function runRefreshSearch() {
  if (!lastSearchConfig || refreshInProgress || activeSearchController) return;
  refreshInProgress = true;
  const refreshController = new AbortController();
  refreshSearchController = refreshController;
  const refreshToken = activeSearchToken;
  const { signal } = refreshController;
  refreshCycleCount += 1;

  const beforeImages = allImages.length;
  const beforeVideos = allVideos.length;
  const refreshStartedAt = new Date().toISOString();
  const config = { ...lastSearchConfig, fresh: true, since: lastSearchConfig.lastRefreshAt || lastSearchConfig.startedAt || '' };
  const queryWayback = config.checkedSources.includes('wayback');
  const serverSources = config.checkedSources.filter(src => src !== 'wayback');

  try {
    addConsoleLog(`[REFRESH] Cycle ${refreshCycleCount} sur "${config.query}"...`, 'info');
    for (const source of serverSources) {
      try {
        assertActiveSearch(refreshToken, signal);
        const response = await fetch(buildSearchUrl(config, source), { signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        assertActiveSearch(refreshToken, signal);
        mergeSearchData(data);
        if (data.status?.[source]) logSourceStatus(source, data.status[source]);
      } catch (error) {
        if (isSearchAbort(error, signal)) throw error;
        addConsoleLog(`[REFRESH:${source.toUpperCase()}] ${error.message}`, 'warning');
      }
    }

    if (queryWayback && refreshCycleCount % 3 === 0) {
      addConsoleLog('[REFRESH:WAYBACK] Scan Wayback espacé pour limiter les appels.', 'info');
      const hostResponse = await fetch(`${API_BASE}/api/wayback/hosts?q=${encodeURIComponent(config.query)}&risk=${encodeURIComponent(config.riskMode)}&safe=${config.safeSearch}&adultConfirmed=${config.adultConfirmed === true}`, { signal });
      const hostData = hostResponse.ok ? await hostResponse.json() : { domains: [] };
      const extractedDomains = extractTargetDomains((hostData.domains || []).map(domain => ({ url: `https://${domain}/` })), config.query);
      const waybackData = await fetchWaybackMachineCDX(config.query, extractedDomains, (partialData) => {
        if (isActiveSearch(refreshToken, signal)) mergeSearchData(partialData);
      }, signal);
      assertActiveSearch(refreshToken, signal);
      mergeSearchData(waybackData);
    }

    const addedImages = allImages.length - beforeImages;
    const addedVideos = allVideos.length - beforeVideos;
    addConsoleLog(`[REFRESH] Fin du cycle : +${Math.max(addedImages, 0)} photos, +${Math.max(addedVideos, 0)} vidéos.`, addedImages || addedVideos ? 'success' : 'info');
  } catch (error) {
    if (!isSearchAbort(error, signal)) addConsoleLog(`[REFRESH] Erreur : ${error.message}`, 'error');
  } finally {
    if (isActiveSearch(refreshToken, signal) && lastSearchConfig?.query === config.query) {
      lastSearchConfig.lastRefreshAt = refreshStartedAt;
      await persistCurrentSearchSnapshot();
    }
    if (refreshSearchController === refreshController) refreshSearchController = null;
    refreshInProgress = false;
  }
}

// ----------------------------------------------------
// UTILITY EMPTY STATE / LOADING RENDERERS
// ----------------------------------------------------
function renderLoading() {
  const imgLoadingHTML = `
    <div class="loader-spinner">
      <div class="spinner"></div>
      <p>Recherche de photos en cours...</p>
    </div>
  `;
  const vidLoadingHTML = `
    <div class="loader-spinner">
      <div class="spinner"></div>
      <p>Recherche de vidéos en cours...</p>
    </div>
  `;
  
  imagesGrid.innerHTML = imgLoadingHTML;
  videosGrid.innerHTML = vidLoadingHTML;
}

function renderEmptyState(gridEl, type = 'media') {
  const icon = type === 'video' ? 'video-off' : 'image-down';
  let title = 'Aucun résultat Web';
  let desc = 'Essayez un autre mot-clé ou élargissez votre sélection de sources.';
  if (showingFavorites && !favorites.length) {
    title = 'Aucun favori pour le moment';
    desc = 'Utilisez le cœur sur un média pour le retrouver ici.';
  } else if (showingFavorites || allImages.length || allVideos.length) {
    title = 'Aucun média pour ces filtres';
    desc = 'Modifiez le texte ou la source dans la barre de filtres.';
  } else if (activeSearchController) {
    title = 'Recherche en cours…';
    desc = 'Les résultats apparaîtront ici au fil des réponses.';
  } else if (document.body.dataset.cancelled) {
    title = 'Recherche annulée';
    desc = 'Vous pouvez la relancer avec les mêmes paramètres.';
  } else if (lastSearchConfig?.checkedSources?.every(source => sourceDiagnostics[source]?.success === false)) {
    title = 'Sources indisponibles';
    desc = 'Consultez le journal pour connaître les erreurs ou choisissez d’autres sources.';
  }

  gridEl.innerHTML = `
    <div class="empty-state animate-fadeIn">
      <i data-lucide="${icon}" class="empty-icon"></i>
      <h3>${title}</h3>
      <p>${desc}</p>
    </div>
  `;
  lucide.createIcons();
}

function clientVisualQualityRank(media = {}) {
  const pixels = Math.min((Number(media.width) || 0) * (Number(media.height) || 0), 100000000);
  const stateBonus = media.originalConfirmed === true || media.qualityState === 'original_confirmed'
    ? 50000000
    : (media.bestDeclared === true || media.qualityState === 'best_declared' ? 20000000 : 0);
  const thumbPenalty = media.qualityState === 'thumbnail_only' ? -10000000 : 0;
  return pixels + stateBonus + thumbPenalty;
}

function mergeClientDuplicateMeta(winner, loser) {
  const sources = [
    ...(Array.isArray(winner.alsoFoundOn) ? winner.alsoFoundOn : []),
    winner.sourceId || winner.source,
    ...(Array.isArray(loser.alsoFoundOn) ? loser.alsoFoundOn : []),
    loser.sourceId || loser.source
  ].map(s => String(s || '').trim()).filter(Boolean);
  return {
    ...winner,
    alsoFoundOn: [...new Set(sources)],
    duplicateCount: (Number(winner.duplicateCount) || 1) + (Number(loser.duplicateCount) || 1)
  };
}

function dedupeMedia(items) {
  if (window.MediaDuplicates?.preserve) return window.MediaDuplicates.preserve(items);
  const exactMap = new Map();
  (items || []).forEach(item => {
    const key = item && (item.visualSignature || item.url || item.thumbnail || item.link);
    if (!key) return;
    const prev = exactMap.get(key);
    if (!prev) {
      exactMap.set(key, item);
    } else if (clientVisualQualityRank(item) > clientVisualQualityRank(prev)) {
      exactMap.set(key, mergeClientDuplicateMeta(item, prev));
    } else {
      exactMap.set(key, mergeClientDuplicateMeta(prev, item));
    }
  });
  const kept = [];
  exactMap.forEach(item => {
    const duplicateIndex = item.perceptualHash
      ? kept.findIndex(candidate => candidate.perceptualHash && perceptualHammingDistance(item.perceptualHash, candidate.perceptualHash) <= 6)
      : -1;
    if (duplicateIndex === -1) {
      kept.push(item);
      return;
    }
    const current = kept[duplicateIndex];
    kept[duplicateIndex] = clientVisualQualityRank(item) > clientVisualQualityRank(current)
      ? mergeClientDuplicateMeta(item, current)
      : mergeClientDuplicateMeta(current, item);
  });
  return kept;
}

function perceptualHammingDistance(left, right) {
  if (!/^[a-f0-9]{16}$/i.test(left || '') || !/^[a-f0-9]{16}$/i.test(right || '')) return Number.POSITIVE_INFINITY;
  let distance = 0;
  for (let index = 0; index < 16; index += 1) {
    let value = parseInt(left[index], 16) ^ parseInt(right[index], 16);
    while (value) {
      distance += value & 1;
      value >>= 1;
    }
  }
  return distance;
}

function mediaDownloadUrl(url) {
  const mediaUrl = new URL(url);
  if (mediaUrl.origin === location.origin && mediaUrl.pathname.startsWith('/gallery/')) return mediaUrl.href;
  return `${API_BASE}/api/proxy?url=${encodeURIComponent(url)}`;
}

async function computeImageDHash(url) {
  if (perceptualHashCache.has(url)) return perceptualHashCache.get(url);
  try {
    const response = await fetch(mediaDownloadUrl(url));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { hash: value } = await computeBlobDHash(await response.blob());
    perceptualHashCache.set(url, value);
    return value;
  } catch {
    perceptualHashCache.set(url, '');
    return '';
  }
}

async function enrichPerceptualHashes() {
  if (window.MediaDuplicates) { window.MediaDuplicates.refresh(); return; }
  if (perceptualPassRunning) return;
  const candidates = allImages.filter(item => !item.perceptualHash && safeHttpUrl(item.url || item.thumbnail)).slice(0, 60);
  if (!candidates.length) return;
  perceptualPassRunning = true;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(3, candidates.length) }, async () => {
    while (cursor < candidates.length) {
      const item = candidates[cursor];
      cursor += 1;
      item.perceptualHash = await computeImageDHash(item.url || item.thumbnail);
    }
  });
  await Promise.allSettled(workers);
  perceptualPassRunning = false;
  allImages = dedupeMedia(allImages);
  applyFilters();
}

function normalizeForScore(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function scoreMediaItem(item) {
  const needle = normalizeForScore(currentSearchQuery);
  const account = item.accountUrl || '';
  const haystack = normalizeForScore([item.title, item.url, item.thumbnail, item.link, account].filter(Boolean).join(' '));
  if (item.confidenceScore) return item.confidenceScore;
  if (!needle) return item.relevanceScore || 0;
  if (normalizeForScore(account).includes(needle)) return 100;
  if (haystack.includes(needle)) return 80;
  if (account) return 60;
  if ((item.source || '').toLowerCase() === 'wayback') return 50;
  return 20;
}

const MEDIA_QUALITY_LABELS = {
  original_confirmed: 'Original confirmé',
  best_declared: 'Meilleure version déclarée',
  thumbnail_only: 'Miniature seulement',
  unverified: 'Qualité non vérifiée'
};

function clientThumbnailUrl(value) {
  return /(?:^|[\/_.-])(?:thumb|thumbnail|tmb|preview|poster|small|medium|avatar)(?:[\/_.?=-]|$)/i.test(String(value || ''));
}

function inferClientMediaQuality(item) {
  if (item.qualityState && MEDIA_QUALITY_LABELS[item.qualityState]) return item;
  const url = String(item.url || '');
  const thumbnail = String(item.thumbnail || '');
  let qualityState = 'unverified';
  if (item.originalConfirmed === true && url) qualityState = 'original_confirmed';
  else if (item.bestDeclared === true || (url && thumbnail && url !== thumbnail && !clientThumbnailUrl(url))) qualityState = 'best_declared';
  else if (thumbnail || clientThumbnailUrl(url)) qualityState = 'thumbnail_only';
  return {
    ...item,
    qualityState,
    qualityStateLabel: MEDIA_QUALITY_LABELS[qualityState]
  };
}

function qualityStateText(item) {
  return item?.qualityStateLabel || MEDIA_QUALITY_LABELS[item?.qualityState] || item?.qualityLabel || MEDIA_QUALITY_LABELS.unverified;
}

function trackRenderedImageQuality(imageElement, item, loadedUrl, card = null) {
  if (!imageElement || !item || imageElement.dataset.qualityTracked === '1') return;
  imageElement.dataset.qualityTracked = '1';
  const update = () => {
    const width = Number(imageElement.naturalWidth || 0);
    const height = Number(imageElement.naturalHeight || 0);
    if (!width || !height) return;
    const mainLoaded = Boolean(item.url && loadedUrl === item.url && imageElement.dataset.proxyRetried !== '1');
    item.previewWidth = width;
    item.previewHeight = height;
    item.qualityVerified = true;
    item.qualityVerifiedAt = new Date().toISOString();
    if (mainLoaded) {
      item.width = width;
      item.height = height;
      item.qualityLabel = `${width}x${height}`;
    }
    if (item.originalConfirmed === true && mainLoaded) {
      item.qualityState = 'original_confirmed';
      item.qualityStateLabel = MEDIA_QUALITY_LABELS.original_confirmed;
      item.qualityReason = `Fichier original chargé en ${width}x${height}.`;
    } else if (mainLoaded && !clientThumbnailUrl(item.url)) {
      item.qualityState = 'best_declared';
      item.qualityStateLabel = MEDIA_QUALITY_LABELS.best_declared;
      item.qualityReason = `Variante principale chargée et mesurée en ${width}x${height}.`;
    } else if (!item.qualityState || item.qualityState === 'unverified') {
      item.qualityState = 'thumbnail_only';
      item.qualityStateLabel = MEDIA_QUALITY_LABELS.thumbnail_only;
      item.qualityReason = `Aperçu chargé en ${width}x${height}; le fichier principal reste à confirmer.`;
    }
    const submeta = card?.querySelector('.media-card-submeta');
    if (submeta) {
      const reasons = (item.matchReasons || []).slice(0, 2).join(' · ');
      const crossBadge = submeta.querySelector('.cross-source-badge');
      submeta.textContent = `${qualityStateText(item)}${item.qualityLabel ? ` · ${item.qualityLabel}` : ''}${reasons ? ` · ${reasons}` : ''}`;
      if (crossBadge) submeta.append(crossBadge);
    }
    scheduleSearchSnapshotSave(500);
  };
  imageElement.addEventListener('load', update);
  if (imageElement.complete) queueMicrotask(update);
}

function prepareMediaItems(items) {
  return (items || []).map(item => inferClientMediaQuality({
    ...item,
    relevanceScore: item.relevanceScore || scoreMediaItem(item),
    confidenceScore: item.confidenceScore || scoreMediaItem(item),
    confidenceLabel: item.confidenceLabel || (scoreMediaItem(item) >= 90 ? 'haute' : (scoreMediaItem(item) >= 70 ? 'moyenne' : 'faible')),
    matchReasons: item.matchReasons || ['analyse locale']
  }));
}

function confidenceClass(item) {
  const score = Number(item?.confidenceScore || item?.relevanceScore || 0);
  if (score >= 80) return 'high';
  if (score >= 55) return 'medium';
  return 'low';
}

function confidenceText(item) {
  const score = Number(item?.confidenceScore || item?.relevanceScore || 0);
  return `${score || '?'} · ${item?.confidenceLabel || confidenceClass(item)}`;
}

function updateSourceDiagnostics(data) {
  Object.entries(data.status || {}).forEach(([source, status]) => {
    sourceDiagnostics[source] = {
      success: Boolean(status.success),
      skipped: Boolean(status.skipped),
      adapter: status.adapter || '',
      note: status.note || status.error || '',
      zeroReason: status.zeroReason || '',
      imagesCount: status.imagesCount || 0,
      videosCount: status.videosCount || 0,
      pagesDiscovered: status.pagesDiscovered || 0,
      pagesCrawled: status.pagesCrawled || 0,
      directReachable: status.directReachable !== false,
      fallbackUsed: Boolean(status.fallbackUsed),
      available: status.available !== false,
      updatedAt: new Date().toISOString()
    };
  });
}

function recordSourceFetchError(source, error) {
  sourceDiagnostics[source] = {
    success: false,
    skipped: false,
    adapter: '',
    note: error?.message || String(error || 'Erreur réseau'),
    zeroReason: 'fetch-error',
    imagesCount: 0,
    videosCount: 0,
    pagesDiscovered: 0,
    pagesCrawled: 0,
    directReachable: false,
    fallbackUsed: false,
    available: false,
    fetchError: true,
    updatedAt: new Date().toISOString()
  };
  renderInsights();
}

function normalizeAliasKey(value) {
  return normalizeSearchTerm(String(value || '').replace(/^@/, '')).replace(/[^a-z0-9]+/g, '');
}

function aliasCandidateLocalKey(candidate = {}, query = '') {
  candidate = candidate || {};
  const scope = normalizeAliasKey(candidate.query || query || currentSearchQuery || searchInput?.value || 'global');
  const kind = candidate.kind === 'username' ? 'username' : 'display_name';
  return `${scope}:${kind}:${normalizeAliasKey(candidate.value)}`;
}

function aliasStatusLabel(status) {
  return {
    to_review: 'A verifier',
    probable: 'Probable',
    confirmed: 'Confirme',
    rejected: 'Rejete',
    merged: 'Fusionne'
  }[status] || 'A verifier';
}

function aliasEvidenceHtml(candidate) {
  const evidence = [...new Set(candidate?.evidence || [])].slice(0, 8);
  if (!evidence.length) return '<span>Aucune preuve detaillee disponible.</span>';
  return evidence.map(item => {
    const url = safeHttpUrl(item);
    return url
      ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`
      : `<span>${escapeHtml(item)}</span>`;
  }).join('');
}

function mergePersistedAliasCandidates(candidates = []) {
  const persisted = new Map(candidates.map(candidate => [aliasCandidateLocalKey(candidate, candidate.query), candidate]));
  candidates.filter(candidate => candidate.status === 'rejected').forEach(candidate => {
    rejectedAliasKeys.add(aliasCandidateLocalKey(candidate, candidate.query));
  });
  localStorage.setItem('mediagatherer_alias_rejections', JSON.stringify([...rejectedAliasKeys]));
  currentAliases = currentAliases.map(alias => {
    const candidate = persisted.get(aliasCandidateLocalKey(alias, alias.query));
    return candidate ? { ...alias, ...candidate } : alias;
  }).filter(alias => alias.status !== 'rejected' && !rejectedAliasKeys.has(aliasCandidateLocalKey(alias, alias.query)));
  if (selectedAliasCandidate) {
    selectedAliasCandidate = currentAliases.find(alias => aliasCandidateLocalKey(alias, alias.query) === aliasCandidateLocalKey(selectedAliasCandidate, selectedAliasCandidate.query)) || null;
  }
}

function scheduleAliasCandidatePersistence(candidates = [], query = '') {
  candidates.forEach(candidate => {
    const row = { ...candidate, query: candidate.query || query || currentSearchQuery };
    if (!row.value || row.status === 'rejected') return;
    pendingAliasCandidates.set(aliasCandidateLocalKey(row, row.query), row);
  });
  clearTimeout(aliasCandidatePersistTimer);
  aliasCandidatePersistTimer = setTimeout(async () => {
    const rows = [...pendingAliasCandidates.values()];
    pendingAliasCandidates.clear();
    aliasCandidatePersistTimer = null;
    if (!rows.length) return;
    try {
      const response = await fetch(`${API_BASE}/api/aliases/candidates/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: query || currentSearchQuery, candidates: rows })
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      mergePersistedAliasCandidates(data.candidates || []);
      renderInsights();
    } catch (error) {
      addConsoleLog(`[ALIAS] Sauvegarde differee impossible : ${error.message}`, 'warning');
    }
  }, 450);
}

function setAliasActionStatus(message, type = 'info') {
  aliasActionFeedback = message ? { message, type } : null;
  const status = aliasActionPanel?.querySelector('[data-alias-action-status]');
  if (!status) return;
  status.textContent = message;
  status.className = `alias-action-status ${type}`;
}

function selectAliasCandidate(candidate) {
  const changed = aliasCandidateLocalKey(candidate, candidate?.query) !== aliasCandidateLocalKey(selectedAliasCandidate, selectedAliasCandidate?.query);
  if (changed) aliasActionFeedback = null;
  selectedAliasCandidate = candidate || null;
  renderInsights();
  if (selectedAliasCandidate) {
    aliasActionPanel?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    addConsoleLog(`[ALIAS] ${selectedAliasCandidate.value} selectionne.`, 'info');
  }
}

async function persistAliasCandidateStatus(candidate, status, extra = {}) {
  const request = candidate.id
    ? fetch(`${API_BASE}/api/aliases/candidates/${encodeURIComponent(candidate.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, ...extra })
      })
    : fetch(`${API_BASE}/api/aliases/candidates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...candidate, query: candidate.query || currentSearchQuery, status, ...extra })
      });
  const response = await request;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  mergePersistedAliasCandidates([data]);
  return data;
}

async function launchAliasSearch(candidate, append = false) {
  if (!candidate?.value) return;
  const parentQuery = currentSearchQuery || searchInput.value.trim();
  setActiveTab('search');
  searchInput.value = candidate.value;
  if (!append) {
    addConsoleLog(`[ALIAS] Nouvelle recherche : ${candidate.value}`, 'info');
    searchForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
    searchForm.requestSubmit();
    return;
  }
  setAliasActionStatus(`Recherche de ${candidate.value} en cours...`);
  aliasActionPanel?.querySelectorAll('button, select').forEach(control => { control.disabled = true; });
  try {
    await runSearchWithCurrentControls({ append: true, aliasOf: parentQuery });
    try {
      const persisted = await persistAliasCandidateStatus(candidate, 'merged');
      selectedAliasCandidate = persisted;
      renderInsights();
    } catch (error) {
      addConsoleLog(`[ALIAS] Fusion effectuee, statut non sauvegarde : ${error.message}`, 'warning');
    }
    setAliasActionStatus(`Resultats de ${candidate.value} ajoutes a ${parentQuery}.`, 'success');
    addConsoleLog(`[ALIAS] Resultats de ${candidate.value} fusionnes.`, 'success');
  } finally {
    aliasActionPanel?.querySelectorAll('button, select').forEach(control => { control.disabled = false; });
  }
}

function prefillPersonFromAlias(candidate) {
  setActiveTab('persons');
  startNewPersonProfile();
  if (personName && !personName.value) personName.value = currentSearchQuery || candidate.value;
  const target = candidate.kind === 'username' ? personUsernames : personAliases;
  if (target) {
    const values = splitPersonLines(target.value);
    const cleanValue = candidate.kind === 'username' ? candidate.value.replace(/^@/, '') : candidate.value;
    target.value = [...new Set([...values, cleanValue])].join('\n');
  }
  personForm?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  target?.focus();
  addConsoleLog(`[ALIAS] ${candidate.value} prepare dans une nouvelle fiche Person Finder.`, 'success');
}

async function addAliasCandidateToPerson(candidate) {
  if (!candidate?.value) return;
  const select = aliasActionPanel?.querySelector('[data-alias-person-select]');
  const personId = select?.value || selectedPersonId || '';
  if (!personId) {
    prefillPersonFromAlias(candidate);
    return;
  }
  setAliasActionStatus('Ajout a Person Finder...');
  try {
    const response = await fetch(`${API_BASE}/api/persons/${encodeURIComponent(personId)}/aliases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        alias: candidate.value,
        kind: candidate.kind,
        status: 'to_review',
        confidence: candidate.confidence,
        sources: candidate.sources,
        evidence: candidate.evidence,
        query: candidate.query || currentSearchQuery
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (data.person) {
      personProfiles = personProfiles.map(person => person.id === data.person.id ? data.person : person);
      localStorage.setItem('mediagatherer_persons', JSON.stringify(personProfiles));
    }
    setAliasActionStatus(`${candidate.value} ajoute comme candidat a verifier.`, 'success');
    addConsoleLog(`[ALIAS] ${candidate.value} envoye vers Person Finder.`, 'success');
  } catch (error) {
    setAliasActionStatus(`Ajout impossible : ${error.message}`, 'error');
  }
}

async function rejectAliasCandidate(candidate) {
  if (!candidate?.value) return;
  try {
    await persistAliasCandidateStatus(candidate, 'rejected');
  } catch (error) {
    addConsoleLog(`[ALIAS] Rejet conserve localement : ${error.message}`, 'warning');
  }
  const key = aliasCandidateLocalKey(candidate, candidate.query);
  rejectedAliasKeys.add(key);
  localStorage.setItem('mediagatherer_alias_rejections', JSON.stringify([...rejectedAliasKeys]));
  currentAliases = currentAliases.filter(alias => aliasCandidateLocalKey(alias, alias.query) !== key);
  selectedAliasCandidate = null;
  renderInsights();
  addConsoleLog(`[ALIAS] ${candidate.value} rejete pour cette recherche.`, 'success');
}

function renderAliasActionPanel() {
  if (!aliasActionPanel) return;
  const candidate = selectedAliasCandidate;
  if (!candidate) {
    aliasActionPanel.classList.add('hidden');
    aliasActionPanel.innerHTML = '';
    return;
  }
  const personOptions = personProfiles.map(person => `<option value="${escapeHtml(person.id)}" ${person.id === selectedPersonId ? 'selected' : ''}>${escapeHtml(person.displayName || person.name)}</option>`).join('');
  aliasActionPanel.innerHTML = `
    <div class="alias-action-head">
      <div>
        <strong>${escapeHtml(candidate.value)}</strong>
        <div class="alias-action-meta">${escapeHtml(candidate.kind === 'username' ? 'Username public' : 'Nom public')} · confiance ${Number(candidate.confidence || 0)}% · ${escapeHtml(aliasStatusLabel(candidate.status))}</div>
      </div>
      <button type="button" class="icon-btn" data-alias-close aria-label="Fermer les actions alias" title="Fermer"><i data-lucide="x"></i></button>
    </div>
    <div class="alias-action-buttons">
      <button type="button" class="btn btn-primary btn-small" data-alias-search><i data-lucide="search"></i><span>Rechercher</span></button>
      <button type="button" class="btn btn-secondary btn-small" data-alias-append><i data-lucide="list-plus"></i><span>Ajouter aux resultats</span></button>
      <button type="button" class="btn btn-secondary btn-small" data-alias-reject><i data-lucide="ban"></i><span>Rejeter</span></button>
    </div>
    <div class="alias-person-action">
      ${personOptions ? `<select data-alias-person-select aria-label="Fiche Person Finder cible">${personOptions}</select>` : '<span class="alias-action-meta">Aucune fiche Person Finder.</span>'}
      <button type="button" class="btn btn-secondary btn-small" data-alias-person><i data-lucide="user-plus"></i><span>${personOptions ? 'Ajouter a Person Finder' : 'Preparer une fiche'}</span></button>
    </div>
    <details class="alias-evidence">
      <summary><i data-lucide="file-search"></i><span>Preuves et sources (${(candidate.evidence || []).length})</span></summary>
      <div class="alias-evidence-list">${aliasEvidenceHtml(candidate)}</div>
    </details>
    <div class="alias-action-status ${escapeHtml(aliasActionFeedback?.type || 'info')}" data-alias-action-status>${escapeHtml(aliasActionFeedback?.message || '')}</div>
  `;
  aliasActionPanel.classList.remove('hidden');
  aliasActionPanel.querySelector('[data-alias-close]')?.addEventListener('click', () => selectAliasCandidate(null));
  aliasActionPanel.querySelector('[data-alias-search]')?.addEventListener('click', () => launchAliasSearch(candidate, false));
  aliasActionPanel.querySelector('[data-alias-append]')?.addEventListener('click', () => launchAliasSearch(candidate, true));
  aliasActionPanel.querySelector('[data-alias-person]')?.addEventListener('click', () => addAliasCandidateToPerson(candidate));
  aliasActionPanel.querySelector('[data-alias-reject]')?.addEventListener('click', () => rejectAliasCandidate(candidate));
  lucide.createIcons();
}

function updateAliases(data, options = {}) {
  const map = new Map(currentAliases.map(alias => [`${alias.kind === 'username' ? 'username' : 'display_name'}:${normalizeAliasKey(alias.value)}`, alias]));
  (data.aliases || []).forEach(alias => {
    const normalizedValue = normalizeAliasKey(alias.value);
    if (!normalizedValue) return;
    const key = `${alias.kind === 'username' ? 'username' : 'display_name'}:${normalizedValue}`;
    const query = alias.query || data.query || currentSearchQuery || searchInput?.value || '';
    if (rejectedAliasKeys.has(aliasCandidateLocalKey(alias, query))) return;
    const existing = map.get(key) || { value: alias.value, kind: alias.kind || 'display_name', count: 0, sources: [], evidence: [], confidence: 0, query };
    existing.sources = [...new Set([...(existing.sources || []), ...(alias.sources || [])])].slice(0, 6);
    existing.evidence = [...new Set([...(existing.evidence || []), ...(alias.evidence || [])])].slice(0, 4);
    existing.confidence = Math.max(existing.confidence || 0, alias.confidence || 0);
    existing.count = Math.max(existing.count || 0, alias.count || 1, existing.sources.length, existing.evidence.length);
    existing.id = alias.id || existing.id;
    existing.status = alias.status || existing.status || 'to_review';
    existing.personId = alias.personId || existing.personId || null;
    existing.query = query;
    existing.kind = alias.kind === 'username' ? 'username' : 'display_name';
    map.set(key, existing);
  });
  currentAliases = [...map.values()].sort((a, b) => (b.confidence || 0) - (a.confidence || 0) || b.count - a.count).slice(0, 24);
  if (!options.skipPersist && data.aliases?.length) scheduleAliasCandidatePersistence(data.aliases, data.query || currentSearchQuery);
}

function diagnosticState(item) {
  const total = Number(item.imagesCount || 0) + Number(item.videosCount || 0);
  if (total > 0) return 'results';
  if (!item.success && !item.skipped) return 'errors';
  return 'attention';
}

function sourceDisplayName(source) {
  const chip = document.getElementById(`src-${source}`)?.closest('.source-chip');
  return chip ? chip.textContent.replace('(18+)', '').replace(/\s+/g, ' ').trim() : source;
}

function renderSourceDiagnostics() {
  if (!sourceDiagnosticList) return;
  const allEntries = Object.entries(sourceDiagnostics);
  const selectedFilter = sourceDiagnosticFilter?.value || 'all';
  const entries = allEntries
    .filter(([, item]) => selectedFilter === 'all' || diagnosticState(item) === selectedFilter)
    .sort(([, a], [, b]) => {
      const order = { errors: 0, attention: 1, results: 2 };
      return order[diagnosticState(a)] - order[diagnosticState(b)];
    });
  const resultCount = allEntries.filter(([, item]) => diagnosticState(item) === 'results').length;
  const issueCount = allEntries.length - resultCount;
  if (sourceDiagnosticSummary) {
    sourceDiagnosticSummary.textContent = `${allEntries.length} testée${allEntries.length > 1 ? 's' : ''} · ${resultCount} avec médias · ${issueCount} à vérifier`;
  }
  sourceDiagnosticList.innerHTML = entries.length
    ? entries.map(([source, item]) => {
      const state = diagnosticState(item);
      const stateClass = state === 'results' ? (item.fallbackUsed ? 'warning' : 'ok') : (state === 'errors' ? 'fail' : 'warning');
      const statusText = item.skipped ? 'Configuration ou SafeSearch requis' : (item.note || item.zeroReason || (state === 'results' ? 'Médias publics extraits' : 'Aucun média public correspondant'));
      return `
        <div class="diagnostic-row ${stateClass} ${getSourceGroup(source) === 'nsfw' ? 'source-group-nsfw' : ''}" data-diagnostic-state="${state}">
          <div class="diagnostic-row-main">
            <strong>${escapeHtml(sourceDisplayName(source))}</strong>
            <span>${item.imagesCount || 0} photos · ${item.videosCount || 0} vidéos</span>
          </div>
          ${item.adapter ? `<small>${escapeHtml(item.adapter)} · ${item.pagesCrawled}/${item.pagesDiscovered} pages ouvertes${item.fallbackUsed ? ' · repli actif' : ''}</small>` : ''}
          <small>${escapeHtml(statusText)}</small>
        </div>`;
    }).join('')
    : `<div class="muted-line">${allEntries.length ? 'Aucune source dans ce filtre.' : 'Aucun diagnostic encore disponible.'}</div>`;
}

function renderInsights() {
  if (!insightsDashboard) return;
  const media = [...allImages, ...allVideos];
  const total = media.length;
  if (!total && currentAliases.length === 0 && Object.keys(sourceDiagnostics).length === 0) {
    insightsDashboard.classList.add('hidden');
    return;
  }

  const buckets = {
    haute: media.filter(item => confidenceClass(item) === 'high').length,
    moyenne: media.filter(item => confidenceClass(item) === 'medium').length,
    faible: media.filter(item => confidenceClass(item) === 'low').length
  };

  if (confidenceSummary) {
    confidenceSummary.innerHTML = Object.entries(buckets).map(([label, count]) => `
      <div class="insight-row confidence-${label}">
        <span>${label}</span>
        <strong>${count}</strong>
      </div>
    `).join('');
  }

  if (aliasList) {
    aliasList.innerHTML = currentAliases.length
      ? currentAliases.map((alias, index) => `
        <button type="button" class="alias-chip ${alias === selectedAliasCandidate || aliasCandidateLocalKey(alias, alias.query) === aliasCandidateLocalKey(selectedAliasCandidate, selectedAliasCandidate?.query) ? 'active' : ''}" data-alias-index="${index}" aria-pressed="${alias === selectedAliasCandidate ? 'true' : 'false'}">
          ${escapeHtml(alias.value)}
          <span>${Number(alias.confidence || 0)}% · ${(alias.sources || []).length || alias.count} src</span>
        </button>
      `).join('')
      : '<div class="muted-line">Aucun alias inféré pour le moment.</div>';
    aliasList.querySelectorAll('[data-alias-index]').forEach(btn => {
      btn.addEventListener('click', () => selectAliasCandidate(currentAliases[Number(btn.dataset.aliasIndex)]));
    });
  }

  renderAliasActionPanel();

  renderSourceDiagnostics();

  insightsDashboard.classList.remove('hidden');
  lucide.createIcons();
}

if (sourceDiagnosticFilter) sourceDiagnosticFilter.addEventListener('change', renderSourceDiagnostics);

const workflowPendingMonitors = new Set();
const workflowPendingHistory = new Set();
let workflowHistoryLoading = false;
let workflowMonitorLoading = false;
let workflowMonitorBulk = false;
let workflowMonitorSaving = false;
let workflowBatchStarting = false;
let workflowBatchActionPending = false;
let workflowVisibilityListener = null;
let workflowBatchRestoring = false;

function workflowFeedback(area, message = '', tone = 'info') {
  const node = document.getElementById(`${area}-feedback`);
  if (!node) return;
  node.textContent = message;
  node.dataset.tone = tone;
}

function workflowStore(key, value, area) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch { workflowFeedback(area, 'La copie sur cet appareil ne peut pas être mise à jour. Vérifiez le stockage du navigateur.', 'warning'); }
}

async function workflowRequest(url, options = {}) {
  const response = await fetch(`${API_BASE}${url}`, options);
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const hint = response.status === 401 || response.status === 403
      ? ' Vérifiez les autorisations dans Connexions.' : '';
    throw Object.assign(new Error(`${data?.error || `Erreur HTTP ${response.status}`}${hint}`), { status: response.status });
  }
  if (!data || typeof data !== 'object') throw new Error('Réponse serveur invalide. Réessayez dans quelques instants.');
  return data;
}

function workflowDate(value, fallback = 'Date inconnue') {
  const date = new Date(value || '');
  return Number.isFinite(date.getTime()) ? date.toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : fallback;
}

function workflowEmpty(icon, title, description) {
  return `<div class="workflow-empty"><div class="workflow-empty-icon"><i data-lucide="${icon}"></i></div><strong>${escapeHtml(title)}</strong><p>${escapeHtml(description)}</p></div>`;
}

function workflowSearchConfig(item = {}) {
  const config = item.config || item.options || {};
  return {
    ...config,
    query: item.query || config.query || '',
    checkedSources: Array.isArray(config.checkedSources) ? config.checkedSources : (Array.isArray(item.sources) ? item.sources : String(item.sources || '').split(',').filter(Boolean)),
    safeSearch: typeof config.safeSearch === 'boolean' ? config.safeSearch : config.safe !== false,
    adultConfirmed: config.adultConfirmed === true
  };
}

function workflowSourceLabels(item) {
  return workflowSearchConfig(item).checkedSources.map(id => sourceCatalogById.get(id)?.label || id);
}

function launchWorkflowSearch(item) {
  window.setActiveTab?.('search');
  restoreSearchConfig(workflowSearchConfig(item));
  searchInput.focus();
  searchForm.requestSubmit();
}

function mergeHistoryEntries(...lists) {
  const timestamp = item => Date.parse(item.createdAt || item.at || '') || 0;
  const signature = item => {
    const config = workflowSearchConfig(item);
    return JSON.stringify([normalizeSearchTerm(item.query), [...config.checkedSources].sort(), config.safeSearch, config.mediaKind || 'both']);
  };
  const merged = lists.flat().filter(item => item && typeof item.query === 'string' && item.query.trim())
    .sort((a, b) => timestamp(b) - timestamp(a));
  const rows = [];
  for (const item of merged) {
    const duplicateIndex = rows.findIndex(existing => (existing.id && item.id && existing.id === item.id) || (
      signature(existing) === signature(item) && timestamp(item) > 0 && Math.abs(timestamp(existing) - timestamp(item)) < 30000
    ));
    if (duplicateIndex === -1) rows.push(item);
    else {
      const current = rows[duplicateIndex];
      const total = row => Number(row.imagesCount ?? row.images ?? 0) + Number(row.videosCount ?? row.videos ?? 0);
      if ((current.localOnly && !item.localOnly) || (current.localOnly === item.localOnly && total(item) > total(current))) rows[duplicateIndex] = item;
    }
  }
  return rows.sort((a, b) => timestamp(b) - timestamp(a)).slice(0, 200);
}

async function recordCompletedSearch(config = lastSearchConfig, counts = {}, signal = null) {
  const fallback = {
    id: `local-${Date.now()}`,
    query: config?.query || currentSearchQuery,
    sources: config?.checkedSources || [],
    imagesCount: Number(counts.imagesCount ?? allImages.length),
    videosCount: Number(counts.videosCount ?? allVideos.length),
    options: config,
    createdAt: new Date().toISOString(),
    localOnly: true
  };
  let item = fallback;
  try {
    item = await workflowRequest('/api/history', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...fallback, id: undefined, localOnly: undefined }), signal
    });
  } catch (error) {
    if (signal?.aborted) throw createSearchAbortError();
    workflowFeedback('history', 'Recherche conservée sur cet appareil. La synchronisation serveur a échoué.', 'warning');
  }
  searchHistory = mergeHistoryEntries([item], searchHistory);
  workflowStore('mediagatherer_history', searchHistory, 'history');
  renderHistory();
}

async function refreshSearchHistory() {
  if (workflowHistoryLoading || workflowPendingHistory.size) return;
  workflowHistoryLoading = true;
  const initialIds = new Set(searchHistory.map(item => item.id));
  renderHistory();
  document.getElementById('btn-history-refresh')?.setAttribute('disabled', '');
  historyList?.setAttribute('aria-busy', 'true');
  try {
    await ensureRuntimeStatus();
    const data = await workflowRequest('/api/history');
    if (!Array.isArray(data.items)) throw new Error('Historique reçu invalide.');
    const serverIds = new Set(data.items.map(item => item.id));
    const localItems = searchHistory.filter(item => item.localOnly || !item.id || (!serverIds.has(item.id) && (!runtimePersistentStorage || !initialIds.has(item.id))))
      .map(item => !item.id || (!runtimePersistentStorage && !serverIds.has(item.id)) ? { ...item, localOnly: true } : item);
    searchHistory = mergeHistoryEntries(data.items, localItems);
    workflowFeedback('history');
    workflowStore('mediagatherer_history', searchHistory, 'history');
  } catch (error) {
    workflowFeedback('history', `Synchronisation impossible. La copie de cet appareil reste disponible. ${error.message}`, 'warning');
  } finally {
    workflowHistoryLoading = false;
    historyList?.removeAttribute('aria-busy');
    document.getElementById('btn-history-refresh')?.removeAttribute('disabled');
    renderHistory();
  }
}

function renderHistory() {
  if (!historyList) return;
  const query = normalizeSearchTerm(document.getElementById('history-query')?.value || '');
  const period = document.getElementById('history-period')?.value || 'all';
  const sort = document.getElementById('history-sort')?.value || 'recent';
  const timestamp = item => Date.parse(item.createdAt || item.at || '') || 0;
  const total = item => Number(item.imagesCount ?? item.images ?? 0) + Number(item.videosCount ?? item.videos ?? 0);
  const filtered = searchHistory.filter(item => (!query || normalizeSearchTerm(`${item.query} ${workflowSourceLabels(item).join(' ')}`).includes(query)) &&
    (period === 'all' || timestamp(item) >= Date.now() - Number(period) * 86400000))
    .sort((a, b) => sort === 'results' ? total(b) - total(a) : sort === 'oldest' ? timestamp(a) - timestamp(b) : timestamp(b) - timestamp(a));
  if (historyCount) historyCount.textContent = `${searchHistory.length} recherche${searchHistory.length > 1 ? 's' : ''}`;
  if (btnHistoryClear) btnHistoryClear.disabled = !searchHistory.length || workflowPendingHistory.size > 0 || workflowHistoryLoading;
  const count = document.getElementById('history-filter-count');
  if (count) count.textContent = `${filtered.length} recherche${filtered.length > 1 ? 's' : ''}${filtered.length !== searchHistory.length ? ` sur ${searchHistory.length}` : ''}`;
  document.getElementById('btn-history-reset')?.classList.toggle('hidden', !query && period === 'all' && sort === 'recent');
  historyList.innerHTML = filtered.length ? filtered.map(item => {
    const index = searchHistory.indexOf(item);
    const busy = workflowPendingHistory.has(item.id);
    const locked = busy || workflowHistoryLoading || workflowPendingHistory.has('all');
    const labels = workflowSourceLabels(item);
    return `<article class="workflow-row history-row">
      <div class="workflow-row-icon"><i data-lucide="search"></i></div>
      <div class="workflow-row-main"><strong>${escapeHtml(item.query)}</strong><span>${escapeHtml(workflowDate(item.createdAt || item.at))}${item.localOnly ? ' · Sur cet appareil' : ''}</span><div class="workflow-tags">${labels.slice(0, 3).map(label => `<span class="workflow-tag">${escapeHtml(label)}</span>`).join('')}${labels.length > 3 ? `<span class="workflow-tag">+${labels.length - 3}</span>` : ''}</div></div>
      <div class="history-metrics"><strong>${Number(item.imagesCount ?? item.images ?? 0)}<span>photos</span></strong><strong>${Number(item.videosCount ?? item.videos ?? 0)}<span>vidéos</span></strong></div>
      <div class="workflow-row-actions"><button type="button" class="btn btn-secondary btn-small" data-history-run="${index}"><i data-lucide="rotate-cw"></i><span>Relancer</span></button><button type="button" class="icon-btn" data-history-delete="${index}" aria-label="Supprimer la recherche ${escapeHtml(item.query)}" title="Supprimer cette recherche" ${locked ? 'disabled' : ''}><i data-lucide="${busy ? 'loader-2' : 'trash-2'}"></i></button></div>
    </article>`;
  }).join('') : workflowEmpty(searchHistory.length ? 'search-x' : 'history', searchHistory.length ? 'Aucune recherche correspondante' : 'Votre prochaine recherche commence ici', searchHistory.length ? 'Essayez un autre terme ou élargissez la période.' : 'Vos recherches terminées apparaîtront ici. Vous pourrez les retrouver et les relancer en un clic.');
  historyList.querySelectorAll('[data-history-run]').forEach(button => button.addEventListener('click', () => launchWorkflowSearch(searchHistory[Number(button.dataset.historyRun)])));
  historyList.querySelectorAll('[data-history-delete]').forEach(button => button.addEventListener('click', () => void deleteHistoryEntry(searchHistory[Number(button.dataset.historyDelete)])));
  lucide.createIcons();
}

async function deleteHistoryEntry(item) {
  if (!item || workflowPendingHistory.has(item.id) || workflowHistoryLoading || workflowPendingHistory.has('all')) return;
  workflowPendingHistory.add(item.id);
  renderHistory();
  try {
    if (!item.localOnly && item.id) {
      try { await workflowRequest(`/api/history/${encodeURIComponent(item.id)}`, { method: 'DELETE' }); }
      catch (error) { if (error.status !== 404) throw error; }
    }
    searchHistory = searchHistory.filter(row => row !== item);
    workflowFeedback('history', 'La recherche a été supprimée.', 'success');
    workflowStore('mediagatherer_history', searchHistory, 'history');
  } catch (error) {
    workflowFeedback('history', `Suppression impossible. ${error.message}`, 'error');
  } finally { workflowPendingHistory.delete(item.id); renderHistory(); }
}

function restoreSearchConfig(config = {}) {
  searchInput.value = config.query || '';
  window.MediaAssistant?.setMode(Boolean(config.semantic));
  if (safeSearchToggle) safeSearchToggle.checked = config.safeSearch !== false;
  if (adultConfirmedToggle) adultConfirmedToggle.checked = config.adultConfirmed === true;
  if (safetyRiskMode) safetyRiskMode.value = config.riskMode || 'cautious';
  if (searchMatchMode) searchMatchMode.value = config.matchMode || (config.exactMode === true ? 'strict' : 'smart');
  if (accountScrapeMode) accountScrapeMode.value = config.accountMode || 'complete';
  if (mediaKindMode) mediaKindMode.value = config.mediaKind || 'both';
  for (const [id, value] of [['filter-size', config.sizeVal], ['filter-type', config.typeVal]]) {
    const field = document.getElementById(id);
    if (field) field.value = value || '';
  }
  document.querySelectorAll('.sources-list input[type="checkbox"]').forEach(cb => {
    cb.checked = (config.checkedSources?.length ? config.checkedSources : ['duckduckgo']).includes(cb.value);
  });
  setNsfwVisibility();
  updateSourceDrawerCounts();
}

function persistBatchQueue() {
  workflowStore('mediagatherer_batch', { version: 1, queue: batchQueue, job: activeBatchJob, id: activeBatchJobId }, 'batch');
}

async function restoreBatchQueue() {
  let snapshot;
  try { snapshot = JSON.parse(localStorage.getItem('mediagatherer_batch') || 'null'); } catch { return; }
  if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.queue)) return;
  batchQueue = snapshot.queue.filter(item => typeof item?.query === 'string' && item.query.trim() && item.query.length <= 160).slice(0, 20);
  activeBatchJob = snapshot.job && Array.isArray(snapshot.job.queries) ? snapshot.job : null;
  activeBatchJobId = typeof snapshot.id === 'string' && activeBatchJob ? snapshot.id : null;
  batchPaused = Boolean(activeBatchJobId);
  workflowBatchRestoring = Boolean(activeBatchJobId);
  renderBatchQueue();
  if (!activeBatchJobId) return;
  try {
    await ensureRuntimeStatus();
    const data = await workflowRequest('/api/queue/jobs');
    if (!Array.isArray(data.jobs)) throw new Error('État des lots reçu invalide.');
    const job = data.jobs.find(item => item.id === activeBatchJobId);
    if (job) {
      syncBatchQueueFromJob(job);
      if (['done', 'cancelled'].includes(job.status)) { activeBatchJobId = null; batchPaused = false; }
      workflowFeedback('batch', activeBatchJobId ? 'Votre lot a été retrouvé. Reprenez-le lorsque vous êtes prêt.' : 'Le dernier état de votre lot a été restauré.');
    } else {
      activeBatchJobId = null; batchPaused = false;
      activeBatchJob = { ...activeBatchJob, status: 'interrupted' };
      workflowFeedback('batch', 'Le serveur ne conserve plus ce lot. Le progrès confirmé reste sauvegardé sur cet appareil. Relancer traitera uniquement les requêtes restantes.', 'warning');
    }
  } catch (error) {
    workflowFeedback('batch', `Votre lot est conservé sur cet appareil. Vérification serveur impossible : ${error.message}`, 'warning');
  } finally { workflowBatchRestoring = false; renderBatchQueue(); }
}

function batchJobActive() {
  return Boolean(activeBatchJobId) && !['done', 'cancelled'].includes(activeBatchJob?.status);
}

function addBatchQueries() {
  if (batchJobActive() || workflowBatchStarting) return;
  const terms = (batchInput?.value || '').split(/\r?\n/).map(term => term.trim()).filter(Boolean);
  if (!terms.length) { workflowFeedback('batch', 'Saisissez au moins une requête avant de l’ajouter à la file.', 'warning'); batchInput?.focus(); return; }
  if (terms.some(term => term.length > 160)) { workflowFeedback('batch', 'Une requête dépasse 160 caractères. Raccourcissez-la avant de continuer.', 'error'); batchInput?.focus(); return; }
  const known = new Set(batchQueue.map(item => normalizeSearchTerm(item.query)));
  const unique = terms.filter(term => { const key = normalizeSearchTerm(term); if (known.has(key)) return false; known.add(key); return true; });
  if (batchQueue.length + unique.length > 20) { workflowFeedback('batch', `La file accepte 20 requêtes. Il reste ${20 - batchQueue.length} place${20 - batchQueue.length > 1 ? 's' : ''} ; réduisez votre liste.`, 'warning'); return; }
  batchQueue.push(...unique.map(query => ({ query, status: 'En attente', state: 'pending' })));
  activeBatchJob = null;
  if (batchInput) batchInput.value = '';
  workflowFeedback('batch', unique.length ? `${unique.length} requête${unique.length > 1 ? 's ajoutées' : ' ajoutée'} à la file.${terms.length > unique.length ? ' Les doublons ont été ignorés.' : ''}` : 'Ces requêtes figurent déjà dans la file.', unique.length ? 'success' : 'info');
  renderBatchQueue();
}

function renderBatchQueue() {
  persistBatchQueue();
  if (!batchList) return;
  const active = batchJobActive() || workflowBatchStarting;
  if (batchCount) batchCount.textContent = `${batchQueue.length} requête${batchQueue.length > 1 ? 's' : ''}`;
  const summary = document.getElementById('batch-queue-summary');
  if (summary) summary.textContent = batchQueue.length ? `${batchQueue.length} / 20 requêtes` : 'Prête à être remplie';
  const progress = document.getElementById('batch-progress');
  document.getElementById('batch-progress-wrap')?.classList.toggle('hidden', !activeBatchJob);
  if (progress) { progress.max = Number(activeBatchJob?.total) || 1; progress.value = Number(activeBatchJob?.completed) || 0; }
  const progressCount = document.getElementById('batch-progress-count');
  if (progressCount) progressCount.textContent = `${Number(activeBatchJob?.completed) || 0} / ${Number(activeBatchJob?.total) || batchQueue.length}`;
  const progressLabel = document.getElementById('batch-progress-label');
  if (progressLabel) progressLabel.textContent = batchPaused ? 'Lot en pause' : activeBatchJob?.status === 'done' ? 'Traitement terminé' : activeBatchJob?.status === 'cancelled' ? 'Lot arrêté' : activeBatchJob?.status === 'interrupted' ? 'Progression conservée sur cet appareil' : 'Traitement en cours';
  batchList.innerHTML = batchQueue.length ? batchQueue.map((item, index) => `<div class="workflow-row batch-row" data-state="${escapeHtml(item.state || 'pending')}"><span class="batch-position">${String(index + 1).padStart(2, '0')}</span><div class="workflow-row-main"><strong>${escapeHtml(item.query)}</strong><span>${escapeHtml(item.status || 'En attente')}</span></div>${item.state === 'done' ? `<button type="button" class="icon-btn" data-batch-search="${index}" aria-label="Ouvrir la recherche ${escapeHtml(item.query)}" title="Rechercher dans l’onglet Explorer"><i data-lucide="arrow-up-right"></i></button>` : ''}<button type="button" class="icon-btn" data-batch-remove="${index}" aria-label="Retirer ${escapeHtml(item.query)} de la file" title="Retirer de la file" ${active ? 'disabled' : ''}><i data-lucide="x"></i></button></div>`).join('')
    : workflowEmpty('list-plus', 'Votre file est vide', 'Ajoutez quelques requêtes pour lancer votre premier lot.');
  batchList.querySelectorAll('[data-batch-remove]').forEach(button => button.addEventListener('click', () => { if (batchJobActive() || workflowBatchStarting) return; batchQueue.splice(Number(button.dataset.batchRemove), 1); activeBatchJob = null; renderBatchQueue(); }));
  batchList.querySelectorAll('[data-batch-search]').forEach(button => button.addEventListener('click', () => launchWorkflowSearch({ query: batchQueue[Number(button.dataset.batchSearch)].query, config: activeBatchJob?.searchConfig || getCurrentSearchConfig() })));
  updateBatchControls();
  lucide.createIcons();
}

function updateBatchControls() {
  const active = batchJobActive();
  btnBatchRun?.classList.toggle('hidden', active);
  btnBatchPause?.classList.toggle('hidden', !active || batchPaused);
  btnBatchResume?.classList.toggle('hidden', !active || !batchPaused);
  btnBatchCancel?.classList.toggle('hidden', !active);
  if (btnBatchRun) btnBatchRun.disabled = !batchQueue.length || workflowBatchStarting || workflowBatchRestoring;
  if (btnBatchLoad) btnBatchLoad.disabled = active || workflowBatchStarting || workflowBatchRestoring;
  if (batchInput) batchInput.disabled = active || workflowBatchStarting || workflowBatchRestoring;
  if (btnBatchClear) btnBatchClear.disabled = active || workflowBatchStarting || workflowBatchRestoring || !batchQueue.length;
  if (btnBatchPause) btnBatchPause.disabled = workflowBatchActionPending;
  if (btnBatchResume) btnBatchResume.disabled = workflowBatchActionPending || batchLoopActive || workflowBatchRestoring;
  if (btnBatchCancel) btnBatchCancel.disabled = workflowBatchActionPending;
}

function syncBatchQueueFromJob(job) {
  if (!job || !Array.isArray(job.queries)) throw new Error('État du lot invalide.');
  if (job.id === activeBatchJob?.id && Number(job.completed || 0) < Number(activeBatchJob.completed || 0)) {
    job = { ...activeBatchJob, status: ['paused', 'cancelled'].includes(job.status) ? job.status : activeBatchJob.status };
  }
  activeBatchJob = { ...job, searchConfig: activeBatchJob?.searchConfig };
  const results = job.results || [];
  const errors = job.errors || [];
  batchQueue.forEach(item => {
    const index = job.queries.indexOf(item.query);
    if (index === -1) return;
    const result = [...results].reverse().find(entry => entry.query === item.query);
    const error = [...errors].reverse().find(entry => entry.query === item.query);
    if (result) { item.state = 'done'; item.status = `${result.imagesCount} photo${result.imagesCount > 1 ? 's' : ''} · ${result.videosCount} vidéo${result.videosCount > 1 ? 's' : ''}`; }
    else if (error) { item.state = 'error'; item.status = `Échec : ${error.error}`; }
    else if (index < Number(job.completed || 0)) { item.state = 'done'; item.status = 'Terminée'; }
    else { item.state = job.status === 'cancelled' ? 'cancelled' : 'pending'; item.status = job.status === 'paused' || batchPaused ? 'En pause' : job.status === 'cancelled' ? 'Annulée' : 'En attente'; }
  });
  renderBatchQueue();
}

async function continueBatchJob(initialAction = 'resume') {
  if (!activeBatchJobId || batchLoopActive || batchPaused || batchCancelled) return;
  batchLoopActive = true;
  updateBatchControls();
  let action = initialAction;
  try {
    while (activeBatchJobId && !batchPaused && !batchCancelled) {
      const current = batchQueue.find(item => item.query === activeBatchJob?.queries?.[Number(activeBatchJob?.completed || 0)]);
      if (current) { current.state = 'running'; current.status = 'Recherche en cours…'; renderBatchQueue(); }
      const data = await workflowRequest(`/api/queue/jobs/${encodeURIComponent(activeBatchJobId)}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ maxItems: 1 }) });
      syncBatchQueueFromJob(data.job);
      if (['done', 'cancelled', 'paused'].includes(data.job.status)) break;
      action = 'resume';
      await new Promise(resolve => setTimeout(resolve, 120));
    }
    if (activeBatchJob?.status === 'done') {
      const failures = activeBatchJob.errors?.length || 0;
      workflowFeedback('batch', `Lot terminé : ${activeBatchJob.completed} requête${activeBatchJob.completed > 1 ? 's' : ''} traitée${activeBatchJob.completed > 1 ? 's' : ''}.${failures ? ` ${failures} en échec ; consultez les détails dans la file.` : ''}`, failures ? 'warning' : 'success');
      void refreshSearchHistory();
    }
  } catch (error) {
    batchPaused = true;
    if (error.status === 404) { activeBatchJobId = null; activeBatchJob = { ...activeBatchJob, status: 'interrupted' }; batchPaused = false; }
    const current = batchQueue.find(item => item.state === 'running');
    if (current) { current.state = 'error'; current.status = 'Traitement interrompu'; }
    workflowFeedback('batch', `Le traitement est interrompu. ${error.message} ${activeBatchJobId ? 'Reprenez le lot pour réessayer.' : 'Relancez le lot pour réessayer.'}`, 'error');
    addConsoleLog(`[BATCH] Traitement interrompu : ${error.message}`, 'error');
  } finally {
    batchLoopActive = false;
    if (['done', 'cancelled'].includes(activeBatchJob?.status)) {
      activeBatchJobId = null; batchPaused = false; batchCancelled = false;
    }
    renderBatchQueue();
  }
}

async function runBatchQueue() {
  if (!batchQueue.length || batchJobActive() || workflowBatchStarting || workflowBatchRestoring) return;
  const queries = (activeBatchJob?.status === 'interrupted' ? batchQueue.filter(item => item.state !== 'done') : batchQueue).map(item => item.query);
  if (!queries.length) { workflowFeedback('batch', 'Toutes les requêtes de ce lot ont déjà été traitées.', 'success'); return; }
  const config = activeBatchJob?.status === 'interrupted' && activeBatchJob.searchConfig ? activeBatchJob.searchConfig : getCurrentSearchConfig();
  const sources = config.checkedSources.filter(source => source !== 'wayback');
  if (!sources.length) { workflowFeedback('batch', 'Sélectionnez au moins une source autre que Wayback dans l’onglet Explorer.', 'warning'); return; }
  if ((!config.safeSearch || sources.some(source => getSourceGroup(source) === 'nsfw')) && !config.adultConfirmed) { workflowFeedback('batch', 'Confirmez votre majorité dans l’onglet Explorer avant d’utiliser les sources 18+.', 'warning'); return; }
  workflowBatchStarting = true;
  workflowFeedback('batch', 'Création du lot…');
  updateBatchControls();
  try {
    const job = await workflowRequest('/api/queue/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ queries, sources: sources.join(','), safe: config.safeSearch, adultConfirmed: config.adultConfirmed === true, media: config.mediaKind, mode: config.matchMode, size: config.sizeVal, type: config.typeVal }) });
    if (!job.id || !Array.isArray(job.queries)) throw new Error('Le serveur n’a pas créé le lot.');
    activeBatchJobId = job.id; activeBatchJob = { ...job, searchConfig: config }; batchPaused = false; batchCancelled = false;
    syncBatchQueueFromJob(job);
    workflowFeedback('batch', 'Le lot est en cours. Vous pouvez le mettre en pause à tout moment.');
    await continueBatchJob('start');
  } catch (error) { workflowFeedback('batch', `Impossible de lancer le lot. ${error.message}`, 'error'); }
  finally { workflowBatchStarting = false; renderBatchQueue(); }
}

async function setBatchJobAction(action) {
  if (!activeBatchJobId || workflowBatchActionPending) return;
  if (action === 'resume') { batchPaused = false; workflowFeedback('batch', 'Reprise du traitement…'); await continueBatchJob('resume'); return; }
  workflowBatchActionPending = true;
  if (action === 'pause') batchPaused = true;
  if (action === 'cancel') batchCancelled = true;
  updateBatchControls();
  try {
    const data = await workflowRequest(`/api/queue/jobs/${encodeURIComponent(activeBatchJobId)}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    syncBatchQueueFromJob(data.job);
    workflowFeedback('batch', action === 'pause' ? 'Le lot est en pause. La requête déjà envoyée peut encore se terminer.' : 'Le lot est arrêté. Les requêtes déjà traitées restent indiquées dans la file.', 'info');
    if (action === 'cancel') activeBatchJobId = null;
  } catch (error) {
    workflowFeedback('batch', `Action impossible. ${error.message}`, 'error');
    if (action === 'cancel') { batchCancelled = false; batchPaused = true; }
  } finally { workflowBatchActionPending = false; renderBatchQueue(); }
}

async function saveMonitor() {
  if (workflowMonitorSaving || workflowMonitorLoading || workflowMonitorBulk || workflowPendingMonitors.size) return;
  if (!lastSearchConfig?.query) { workflowFeedback('monitor', 'Lancez d’abord une recherche dans l’onglet Explorer, puis revenez créer votre veille.', 'warning'); return; }
  const existing = savedMonitors.find(item => item.query === lastSearchConfig.query);
  if (existing && !window.confirm(`Mettre à jour la veille « ${existing.query} » avec les résultats et paramètres actuels ?`)) return;
  if (!existing && savedMonitors.length >= 50) { workflowFeedback('monitor', 'La limite de 50 veilles est atteinte. Supprimez une veille avant d’en créer une autre.', 'warning'); return; }
  workflowMonitorSaving = true;
  btnMonitorSave.disabled = true;
  workflowFeedback('monitor', 'Enregistrement de la veille…');
  try {
    const monitor = { query: lastSearchConfig.query, config: lastSearchConfig, lastRunAt: new Date().toISOString(), lastImages: allImages.length, lastVideos: allVideos.length, enabled: existing ? existing.enabled : true, intervalMinutes: existing?.intervalMinutes || Number(document.getElementById('monitor-default-interval')?.value || 60), newOnly: existing?.newOnly !== false, baselineItems: [...allImages, ...allVideos].slice(0, 1000).map(item => ({ type: item.type, visualSignature: item.visualSignature, url: item.url, link: item.link, thumbnail: item.thumbnail })) };
    const saved = await workflowRequest('/api/monitors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(monitor) });
    if (!saved.id) throw new Error('La veille reçue est invalide.');
    savedMonitors = [saved, ...savedMonitors.filter(item => item.id !== saved.id)].slice(0, 50);
    workflowFeedback('monitor', `Veille « ${saved.query} » ${existing ? 'mise à jour' : 'créée'}.`, 'success');
    workflowStore('mediagatherer_monitors', savedMonitors, 'monitor');
    renderMonitors();
  } catch (error) { workflowFeedback('monitor', `Enregistrement impossible. ${error.message}`, 'error'); }
  finally { workflowMonitorSaving = false; btnMonitorSave.disabled = false; }
}

async function loadMonitors() {
  if (workflowMonitorLoading || workflowMonitorSaving || workflowMonitorBulk || workflowPendingMonitors.size) return;
  workflowMonitorLoading = true;
  renderMonitors();
  document.getElementById('btn-monitor-refresh')?.setAttribute('disabled', '');
  monitorList?.setAttribute('aria-busy', 'true');
  try {
    await ensureRuntimeStatus();
    const data = await workflowRequest('/api/monitors');
    if (!Array.isArray(data.items)) throw new Error('Liste des veilles reçue invalide.');
    const missingLocal = runtimePersistentStorage ? [] : savedMonitors.filter(item => !data.items.some(server => server.id === item.id || server.query === item.query))
      .map(item => ({ ...item, localOnly: true }));
    savedMonitors = [...data.items, ...missingLocal].slice(0, 50);
    workflowFeedback('monitor', missingLocal.length ? 'Le stockage serveur est temporaire. Certaines veilles restent sur cet appareil : restaurez-les pour reprendre leurs vérifications.' : '', missingLocal.length ? 'warning' : 'info');
    workflowStore('mediagatherer_monitors', savedMonitors, 'monitor');
  } catch (error) { workflowFeedback('monitor', `Synchronisation impossible. La dernière copie reste visible. ${error.message}`, 'warning'); }
  finally { workflowMonitorLoading = false; monitorList?.removeAttribute('aria-busy'); document.getElementById('btn-monitor-refresh')?.removeAttribute('disabled'); renderMonitors(); }
}

async function restoreSavedMonitor(id) {
  const item = savedMonitors.find(monitor => monitor.id === id && monitor.localOnly);
  if (!item || workflowPendingMonitors.has(id)) return;
  workflowPendingMonitors.add(id); renderMonitors();
  try {
    const saved = await workflowRequest('/api/monitors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      query: item.query, config: item.config, enabled: item.enabled, intervalMinutes: item.intervalMinutes, newOnly: item.newOnly,
      lastRunAt: item.lastRunAt, lastImages: item.lastImages, lastVideos: item.lastVideos,
      baselineItems: (item.lastMediaKeys || []).map(visualSignature => ({ visualSignature }))
    }) });
    if (!saved.id) throw new Error('La veille reçue est invalide.');
    savedMonitors = [saved, ...savedMonitors.filter(monitor => monitor.id !== id && monitor.id !== saved.id)];
    workflowFeedback('monitor', `Veille « ${saved.query} » restaurée sur le serveur.`, 'success');
    workflowStore('mediagatherer_monitors', savedMonitors, 'monitor');
  } catch (error) { workflowFeedback('monitor', `Restauration impossible. ${error.message}`, 'error'); }
  finally { workflowPendingMonitors.delete(id); renderMonitors(); }
}

function renderMonitors() {
  if (!monitorList) return;
  const query = normalizeSearchTerm(document.getElementById('monitor-query')?.value || '');
  const status = document.getElementById('monitor-status')?.value || 'all';
  const newCount = item => Number(item.newImages || 0) + Number(item.newVideos || 0);
  const filtered = savedMonitors.filter(item => normalizeSearchTerm(item.query).includes(query) && (status === 'all' || (status === 'enabled' && item.enabled && !item.localOnly) || (status === 'paused' && (!item.enabled || item.localOnly)) || (status === 'new' && newCount(item) > 0) || (status === 'error' && item.lastError)));
  if (monitorCount) monitorCount.textContent = `${savedMonitors.length} veille${savedMonitors.length > 1 ? 's' : ''}`;
  const active = savedMonitors.filter(item => item.enabled && !item.localOnly).length;
  const locked = workflowMonitorLoading || workflowMonitorBulk;
  if (btnMonitorSave) btnMonitorSave.disabled = locked || workflowMonitorSaving || workflowPendingMonitors.size > 0;
  document.getElementById('btn-monitor-refresh')?.toggleAttribute('disabled', locked || workflowMonitorSaving || workflowPendingMonitors.size > 0);
  const activeCount = document.getElementById('monitor-active-count');
  if (activeCount) activeCount.textContent = `${active} active${active > 1 ? 's' : ''} · ${savedMonitors.length - active} en pause${filtered.length !== savedMonitors.length ? ` · ${filtered.length} affichée(s)` : ''}`;
  if (btnMonitorRun) btnMonitorRun.disabled = !savedMonitors.some(item => !item.localOnly) || locked || workflowPendingMonitors.size > 0;
  if (btnMonitorClear) btnMonitorClear.disabled = !savedMonitors.length || locked || workflowPendingMonitors.size > 0;
  monitorList.innerHTML = filtered.length ? filtered.map(item => {
    const busy = workflowPendingMonitors.has(item.id);
    const badge = busy ? 'En cours…' : item.localOnly ? 'À restaurer' : item.lastError ? 'À vérifier' : item.enabled ? 'Active' : 'En pause';
    return `<article class="workflow-row monitor-row" aria-busy="${busy}" data-state="${item.localOnly ? 'local' : item.lastError ? 'error' : item.enabled ? 'enabled' : 'paused'}">
      <div class="workflow-row-icon"><i data-lucide="${busy ? 'loader-2' : 'radar'}"></i></div>
      <div class="monitor-main workflow-row-main"><div class="monitor-title"><strong>${escapeHtml(item.query)}</strong><span class="workflow-status">${badge}</span></div><span>${Number(item.lastImages || 0)} photos · ${Number(item.lastVideos || 0)} vidéos · ${escapeHtml(workflowDate(item.lastRunAt, 'Pas encore vérifiée'))}</span><small class="${item.lastError ? 'monitor-error' : 'monitor-diff'}">${item.localOnly ? 'Conservée sur cet appareil. Restaurez-la pour reprendre les vérifications.' : item.lastError ? escapeHtml(item.lastError) : `${newCount(item)} nouveau${newCount(item) > 1 ? 'x' : ''} média${newCount(item) > 1 ? 's' : ''}${item.enabled && item.nextRunAt ? ` · Prochaine vérification : ${escapeHtml(workflowDate(item.nextRunAt))}` : ' · Vérification automatique en pause'}`}</small>
      ${(item.lastNewItems || []).length ? `<div class="monitor-new-list">${item.lastNewItems.slice(0, 4).map(media => { const url = safeHttpUrl(media.link || media.url || ''); return url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"><i data-lucide="arrow-up-right"></i>${escapeHtml(media.title || media.sourceId || 'Nouveau média')}</a>` : ''; }).join('')}</div>` : ''}</div>
      <div class="monitor-controls"><label class="monitor-toggle"><input type="checkbox" data-monitor-enabled="${escapeHtml(item.id)}" ${item.enabled ? 'checked' : ''} ${busy || locked || item.localOnly ? 'disabled' : ''}><span>Automatique</span></label><label class="sr-only" for="monitor-interval-${escapeHtml(item.id)}">Fréquence de la veille ${escapeHtml(item.query)}</label><select id="monitor-interval-${escapeHtml(item.id)}" data-monitor-interval="${escapeHtml(item.id)}" ${busy || locked || item.localOnly ? 'disabled' : ''}>${[[15, '15 min'], [30, '30 min'], [60, '1 heure'], [180, '3 heures'], [360, '6 heures'], [720, '12 heures'], [1440, '1 jour'], [10080, '1 semaine']].map(([minutes, label]) => `<option value="${minutes}" ${Number(item.intervalMinutes || 60) === minutes ? 'selected' : ''}>${label}</option>`).join('')}</select><div class="workflow-row-actions"><button type="button" class="icon-btn" data-monitor-search="${escapeHtml(item.id)}" title="Ouvrir la recherche" aria-label="Ouvrir la recherche ${escapeHtml(item.query)}"><i data-lucide="arrow-up-right"></i></button>${item.localOnly ? `<button type="button" class="btn btn-secondary btn-small" data-monitor-restore="${escapeHtml(item.id)}" ${busy || locked ? 'disabled' : ''}><i data-lucide="rotate-ccw"></i><span>Restaurer</span></button>` : `<button type="button" class="icon-btn" data-monitor-run="${escapeHtml(item.id)}" title="Vérifier maintenant" aria-label="Vérifier la veille ${escapeHtml(item.query)}" ${busy || locked ? 'disabled' : ''}><i data-lucide="${busy ? 'loader-2' : 'refresh-cw'}"></i></button>`}<button type="button" class="icon-btn" data-monitor-delete="${escapeHtml(item.id)}" title="Supprimer la veille" aria-label="Supprimer la veille ${escapeHtml(item.query)}" ${busy || locked ? 'disabled' : ''}><i data-lucide="trash-2"></i></button></div></div>
    </article>`;
  }).join('') : workflowEmpty(savedMonitors.length ? 'search-x' : 'radar', savedMonitors.length ? 'Aucune veille correspondante' : 'Ne passez plus à côté des nouveautés', savedMonitors.length ? 'Modifiez le terme ou le statut pour retrouver vos veilles.' : 'Lancez une recherche dans l’onglet Explorer, puis sauvegardez-la ici pour suivre ses nouveaux résultats.');
  monitorList.querySelectorAll('[data-monitor-restore]').forEach(button => button.addEventListener('click', () => void restoreSavedMonitor(button.dataset.monitorRestore)));
  monitorList.querySelectorAll('[data-monitor-search]').forEach(button => button.addEventListener('click', () => launchWorkflowSearch(savedMonitors.find(item => item.id === button.dataset.monitorSearch))));
  monitorList.querySelectorAll('[data-monitor-run]').forEach(button => button.addEventListener('click', () => void runSavedMonitor(button.dataset.monitorRun, { manual: true })));
  monitorList.querySelectorAll('[data-monitor-enabled]').forEach(input => input.addEventListener('change', () => void patchSavedMonitor(input.dataset.monitorEnabled, { enabled: input.checked })));
  monitorList.querySelectorAll('[data-monitor-interval]').forEach(select => select.addEventListener('change', () => void patchSavedMonitor(select.dataset.monitorInterval, { intervalMinutes: Number(select.value) })));
  monitorList.querySelectorAll('[data-monitor-delete]').forEach(button => button.addEventListener('click', () => void deleteSavedMonitor(button.dataset.monitorDelete)));
  lucide.createIcons();
}

async function patchSavedMonitor(id, patch) {
  if (workflowPendingMonitors.has(id) || workflowMonitorLoading || workflowMonitorBulk) return;
  workflowPendingMonitors.add(id); renderMonitors();
  try {
    const data = await workflowRequest(`/api/monitors/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
    if (!data.id) throw new Error('La veille reçue est invalide.');
    savedMonitors = savedMonitors.map(item => item.id === id ? data : item);
    workflowFeedback('monitor', 'Les paramètres de la veille ont été enregistrés.', 'success');
    workflowStore('mediagatherer_monitors', savedMonitors, 'monitor');
  } catch (error) { workflowFeedback('monitor', `Mise à jour impossible. ${error.message}`, 'error'); }
  finally { workflowPendingMonitors.delete(id); renderMonitors(); }
}

async function deleteSavedMonitor(id) {
  const monitor = savedMonitors.find(item => item.id === id);
  if (!monitor || workflowPendingMonitors.has(id) || workflowMonitorLoading || workflowMonitorBulk || !window.confirm(`Supprimer la veille « ${monitor.query} » ?`)) return;
  workflowPendingMonitors.add(id); renderMonitors();
  try {
    if (!monitor.localOnly) await workflowRequest(`/api/monitors/${encodeURIComponent(id)}`, { method: 'DELETE' });
    savedMonitors = savedMonitors.filter(item => item.id !== id);
    workflowFeedback('monitor', 'La veille a été supprimée.', 'success');
    workflowStore('mediagatherer_monitors', savedMonitors, 'monitor');
  } catch (error) { workflowFeedback('monitor', `Suppression impossible. ${error.message}`, 'error'); }
  finally { workflowPendingMonitors.delete(id); renderMonitors(); }
}

async function runSavedMonitor(id, options = {}) {
  const monitor = savedMonitors.find(item => item.id === id);
  if (!monitor || monitor.localOnly || workflowPendingMonitors.has(id) || workflowMonitorLoading) return null;
  workflowPendingMonitors.add(id); renderMonitors();
  if (options.manual) workflowFeedback('monitor', `Vérification de « ${monitor.query} »…`);
  try {
    const response = await fetch(`${API_BASE}/api/monitors/${encodeURIComponent(id)}/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const data = await response.json().catch(() => ({}));
    if (data.monitor) { savedMonitors = savedMonitors.map(item => item.id === id ? data.monitor : item); workflowStore('mediagatherer_monitors', savedMonitors, 'monitor'); }
    if (!response.ok) throw new Error(data.error || `Erreur HTTP ${response.status}`);
    if (!data.monitor?.id) throw new Error('Résultat de vérification invalide.');
    const count = Number(data.monitor.newImages || 0) + Number(data.monitor.newVideos || 0);
    if (options.manual) workflowFeedback('monitor', `« ${monitor.query} » : ${count ? `${count} nouveau${count > 1 ? 'x' : ''} média${count > 1 ? 's' : ''} détecté${count > 1 ? 's' : ''}.` : 'aucune nouveauté depuis la dernière vérification.'}`, 'success');
    return data.monitor;
  } catch (error) {
    workflowFeedback('monitor', `Vérification de « ${monitor.query} » impossible. ${error.message}`, 'error');
    addConsoleLog(`[VEILLE] Vérification impossible : ${error.message}`, 'error');
    return null;
  } finally { workflowPendingMonitors.delete(id); renderMonitors(); }
}

async function checkDueMonitors() {
  if (monitorSchedulerRunning || document.hidden || navigator.onLine === false || workflowPendingMonitors.size || workflowMonitorBulk || workflowMonitorLoading || workflowMonitorSaving) return;
  monitorSchedulerRunning = true;
  try {
    const data = await workflowRequest('/api/monitors?due=true');
    const dueItems = Array.isArray(data.items) ? data.items : [];
    if (dueItems[0]) await runSavedMonitor(dueItems[0].id);
  } catch {
    // The scheduler resumes automatically when the local API is reachable again.
  } finally { monitorSchedulerRunning = false; }
}

function startMonitorScheduler() {
  if (monitorSchedulerTimer) clearInterval(monitorSchedulerTimer);
  monitorSchedulerTimer = setInterval(() => void checkDueMonitors(), 30000);
  if (workflowVisibilityListener) document.removeEventListener('visibilitychange', workflowVisibilityListener);
  workflowVisibilityListener = () => { if (!document.hidden) void checkDueMonitors(); };
  document.addEventListener('visibilitychange', workflowVisibilityListener);
  void checkDueMonitors();
}

function attachImageProxyFallback(imgElement, originalUrl) {
  if (!imgElement || !originalUrl) return;
  imgElement.referrerPolicy = 'no-referrer';
  imgElement.addEventListener('error', () => {
    if (imgElement.dataset.proxyRetried === '1') return;
    imgElement.dataset.proxyRetried = '1';
    imgElement.src = `${API_BASE}/api/proxy?url=${encodeURIComponent(originalUrl)}`;
  });
}

function mergeSearchData(data, options = {}) {
  updateSourceDiagnostics(data);
  updateAliases(data);
  allImages = dedupeMedia([...allImages, ...prepareMediaItems(data.images || [])]).sort((a, b) => (b.relevanceScore || 0) - (a.relevanceScore || 0));
  allVideos = dedupeMedia([...allVideos, ...prepareMediaItems(data.videos || [])]).sort((a, b) => (b.relevanceScore || 0) - (a.relevanceScore || 0));
  statsBar.classList.remove('hidden');
  registerDetectedAccounts(data);
  renderInsights();
  applyFilters();
  logFilterDiagnostics(data);
  void enrichPerceptualHashes();
  if (!options.skipSnapshot) scheduleSearchSnapshotSave();
}

function logFilterDiagnostics(data) {
  const diagnostics = data?.filterDiagnostics;
  if (!diagnostics) return;
  const rejected = Number(diagnostics.rejectedByRelevance || 0);
  const mediaFiltered = Number(diagnostics.rejectedByMediaFilters || 0);
  if (!rejected && !mediaFiltered) return;
  addConsoleLog(
    `[FILTRE] ${diagnostics.mode} (${diagnostics.threshold}%): ${diagnostics.retainedImages || 0} photos et ${diagnostics.retainedVideos || 0} vidéos retenues; ${rejected} hors pertinence${mediaFiltered ? `; ${mediaFiltered} hors filtres média` : ''}.`,
    'info'
  );
}

function logSourceStatus(source, status) {
  const sourceName = source.toUpperCase();
  const isZero = (Number(status.imagesCount || 0) + Number(status.videosCount || 0)) === 0;
  const accountsCount = Array.isArray(status.accounts) ? status.accounts.length : 0;
  const accountsSuffix = accountsCount ? ` ${accountsCount} page${accountsCount > 1 ? 's' : ''} ou compte${accountsCount > 1 ? 's' : ''} public${accountsCount > 1 ? 's' : ''} détecté${accountsCount > 1 ? 's' : ''}.` : '';
  if (status.success) {
    updateSourceStatusDot(source, isZero ? 'warning' : 'success');
    const noteSuffix = status.note ? ` - ${status.note}` : '';
    const logType = isZero ? 'warning' : 'success';
    addConsoleLog(`[${sourceName}] ${isZero ? 'Aucun média direct' : 'Succès'} : ${status.imagesCount || 0} photos, ${status.videosCount || 0} vidéos trouvées.${accountsSuffix}${noteSuffix}`, logType);
  } else {
    updateSourceStatusDot(source, 'error');
    addConsoleLog(`[${sourceName}] ${status.skipped ? 'Ignoré' : 'Échec'} : ${status.error || 'source indisponible'}`, status.skipped ? 'warning' : 'error');
  }
}

function extractMediaAccount(item) {
  if (item.accountUrl) return item.accountUrl;
  const candidate = item.link || item.url || '';
  if (!candidate) return '';
  try {
    const parsed = new URL(candidate);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('web.archive.org')) {
      const match = parsed.pathname.match(/^\/web\/\d+(?:id_)?\/(https?:\/\/[^/]+)/i);
      return match ? match[1] : '';
    }
    const accountHosts = ['t.me', 'telegram.me', 'x.com', 'twitter.com', 'tumblr.com', 'erome.com', 'redgifs.com', 'flickr.com', 'reddit.com', 'instagram.com', 'tiktok.com', 'onlyfans.com', 'fansly.com', 'mym.fans', 'github.com', 'lemmy.world', 'pixelfed.social', 'odysee.com', 'fanvue.com', 'chaturbate.com', 'stripchat.com', 'camsoda.com', 'livejasmin.com', 'indexxx.com', 'boobpedia.com'];
    const normalizedHost = host.replace(/^www\./, '');
    if (!accountHosts.some(accountHost => normalizedHost === accountHost || normalizedHost.endsWith(`.${accountHost}`))) return '';
    const firstSegment = parsed.pathname.split('/').filter(Boolean)[0];
    if (!firstSegment || ['search', 'results', 'watch', 'video', 'videos', 'embed'].includes(firstSegment.toLowerCase()) || /^(?:video|watch|embed|hdporn)(?:[-_]|$)/i.test(firstSegment)) return '';
    return `${parsed.protocol}//${parsed.hostname}/${firstSegment}`;
  } catch (error) {
    return '';
  }
}

function classifyDetectedTarget(url) {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch (error) {
    return { type: 'domain', canScrape: true };
  }

  const cdnHosts = ['ytimg.com', 'twimg.com', 'fbcdn.net', 'redd.it', 'redditmedia.com', 'staticflickr.com', 'duckduckgo.com', 'bing.com'];
  if (cdnHosts.some(cdn => host === cdn || host.endsWith(`.${cdn}`))) {
    return { type: 'cdn', canScrape: false };
  }

  const accountHosts = ['t.me', 'telegram.me', 'x.com', 'twitter.com', 'tumblr.com', 'erome.com', 'redgifs.com', 'flickr.com', 'reddit.com', 'babepedia.com', 'camwhores.tv', 'pornzog.com', 'onlyfans.com', 'fansly.com', 'mym.fans', 'pornhub.com', 'youporn.com', 'tube8.com', 'tnaflix.com', 'motherless.com', 'eporner.com', 'xnxx.com', 'hqporner.com', 'nuvid.com', 'drtuber.com', 'pornone.com', 'youjizz.com', 'github.com', 'lemmy.world', 'pixelfed.social', 'odysee.com', 'fanvue.com', 'chaturbate.com', 'stripchat.com', 'camsoda.com', 'livejasmin.com', 'indexxx.com', 'boobpedia.com'];
  if (accountHosts.some(accountHost => host === accountHost || host.endsWith(`.${accountHost}`))) {
    return { type: 'account', canScrape: true };
  }

  return { type: 'domain', canScrape: true };
}

function registerDetectedAccounts(data) {
  const media = [...(data.images || []), ...(data.videos || [])];
  const explicitAccounts = data.accounts || Object.values(data.status || {}).flatMap(status => status.accounts || []);
  const candidates = [...explicitAccounts, ...media.map(extractMediaAccount)].filter(Boolean);

  candidates.forEach(url => {
    const targetMeta = classifyDetectedTarget(url);
    const existing = detectedAccounts.find(account => account.url === url);
    const count = media.filter(item => extractMediaAccount(item) === url || item.accountUrl === url).length;
    if (existing) {
      existing.count = Math.max(existing.count || 0, count);
    } else {
      detectedAccounts.push({ url, count, lastScraped: false, loading: false, ...targetMeta });
    }
  });

  detectedAccounts = detectedAccounts
    .filter((account, idx, arr) => arr.findIndex(other => other.url === account.url) === idx)
    .slice(0, 30);
  renderAccountsDashboard();
}

function renderAccountsDashboard() {
  if (!accountsDashboard || !accountsList) return;
  if (detectedAccounts.length === 0) {
    accountsDashboard.classList.add('hidden');
    return;
  }

  accountsList.innerHTML = '';
  detectedAccounts.forEach(account => {
    const row = document.createElement('div');
    row.className = 'account-row';
    row.innerHTML = `
      <div class="account-main">
        <span class="account-url" title="${escapeHtml(account.url)}">${escapeHtml(account.url)}</span>
        <span class="account-count">${account.type || 'domain'} · ${account.count || 0} médias liés</span>
      </div>
      <div class="account-actions">
        <a href="${escapeHtml(safeHttpUrl(account.url))}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-small" title="Ouvrir" aria-label="Ouvrir le compte public">
          <i data-lucide="external-link"></i>
        </a>
        <button class="btn btn-primary btn-small" data-account-url="${escapeHtml(account.url)}" ${account.loading || account.canScrape === false ? 'disabled' : ''}>
          <i data-lucide="${account.loading ? 'loader-2' : 'download'}"></i>
          <span>${account.canScrape === false ? 'CDN ignoré' : (account.loading ? 'Recherche...' : 'Aspirer')}</span>
        </button>
      </div>
    `;

    row.querySelector('button[data-account-url]').addEventListener('click', () => scrapeDetectedAccount(account.url));
    accountsList.appendChild(row);
  });

  accountsDashboard.classList.remove('hidden');
  lucide.createIcons();
}

async function scrapeDetectedAccount(accountUrl) {
  const account = detectedAccounts.find(item => item.url === accountUrl);
  if (account) {
    account.loading = true;
    renderAccountsDashboard();
  }

  try {
    addConsoleLog(`[COMPTE] Aspiration ciblée : ${accountUrl}`, 'info');
    const safeSearch = safeSearchToggle ? safeSearchToggle.checked : true;
    const riskMode = safetyRiskMode ? safetyRiskMode.value : 'cautious';
    const accountMode = accountScrapeMode ? accountScrapeMode.value : 'complete';
    const mediaKind = mediaKindMode ? mediaKindMode.value : 'both';
    const response = await fetch(`${API_BASE}/api/account/scrape?url=${encodeURIComponent(accountUrl)}&q=${encodeURIComponent(currentSearchQuery)}&safe=${safeSearch}&adultConfirmed=${adultConfirmedToggle?.checked === true}&risk=${encodeURIComponent(riskMode)}&accountMode=${encodeURIComponent(accountMode)}&media=${encodeURIComponent(mediaKind)}`);
    if (!response.ok) throw new Error(`Erreur serveur (${response.status})`);
    const data = await response.json();
    mergeSearchData(data);
    addConsoleLog(`[COMPTE] ${accountUrl} : ${(data.images || []).length} photos, ${(data.videos || []).length} vidéos ajoutées.`, 'success');
  } catch (error) {
    addConsoleLog(`[COMPTE] Échec sur ${accountUrl} : ${error.message}`, 'error');
  } finally {
    if (account) {
      account.loading = false;
      account.lastScraped = true;
      renderAccountsDashboard();
    }
  }
}

// Helper: Extract target domains containing the query from returned search results
function extractTargetDomains(mediaList, query) {
  const domains = new Set();
  const blockedHosts = [
    'duckduckgo.com',
    'bing.com',
    'mm.bing.net',
    'google.com',
    'gstatic.com',
    'googleusercontent.com',
    'search.brave.com',
    'web.archive.org',
    'archive.org',
    'upload.wikimedia.org',
    'wikimedia.org',
    'mediawiki.org',
    'staticflickr.com',
    'flickr.com',
    'redditmedia.com',
    'redd.it',
    'ytimg.com',
    'youtube.com',
    'pinimg.com',
    'fbcdn.net',
    'twimg.com'
  ];
  
  mediaList.forEach(item => {
    [item.link, item.url].forEach(urlStr => {
      if (!urlStr) return;
      try {
        const url = new URL(urlStr);
        const host = url.hostname.toLowerCase();
        if (!host || blockedHosts.some(blocked => host.includes(blocked))) return;
        domains.add(host);
      } catch (e) {
        // Ignore URL parsing errors
      }
    });
  });
  
  return Array.from(domains).slice(0, 10);
}

// Fetch Wayback Machine CDX files directly from browser (bypasses sandbox firewall)
async function fetchWaybackMachineCDX(query, extractedDomains = [], onPartial = null, signal = null) {
  const domainsToQuery = [...new Set(extractedDomains)].slice(0, 12);

  if (domainsToQuery.length > 0) {
    addConsoleLog(`[WAYBACK] Domaines ciblés : ${domainsToQuery.join(', ')}`, 'info');
  } else {
    addConsoleLog('[WAYBACK] Aucun domaine fiable détecté : recherche dans les collections Archive.org uniquement.', 'info');
  }
  const domainResults = [];
  for (let i = 0; i < domainsToQuery.length; i += 2) {
    if (signal?.aborted) throw createSearchAbortError();
    const batch = domainsToQuery.slice(i, i + 2);
    const batchResults = await Promise.all(batch.map(domain => fetchWaybackDomainCDX(domain, query, signal)));
    domainResults.push(...batchResults);
    if (onPartial) {
      const partialImages = dedupeMedia(batchResults.flatMap(result => result.images));
      const partialVideos = dedupeMedia(batchResults.flatMap(result => result.videos));
      if (partialImages.length || partialVideos.length) {
        onPartial({ images: partialImages, videos: partialVideos });
      }
    }
  }
  const archiveResults = await fetchWaybackArchiveSearch(query, signal);
  const images = dedupeMedia([...domainResults.flatMap(result => result.images), ...archiveResults.images]);
  const videos = dedupeMedia([...domainResults.flatMap(result => result.videos), ...archiveResults.videos]);
  const scannedDomains = domainResults.filter(result => result.scanned).length;

  return { images, videos, success: scannedDomains > 0 || images.length > 0 || videos.length > 0, scannedDomains, domains: domainsToQuery };
}

async function fetchWaybackJson(url, timeoutMs = 8000, parentSignal = null) {
  if (parentSignal?.aborted) throw createSearchAbortError();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const relayAbort = () => controller.abort();
  parentSignal?.addEventListener('abort', relayAbort, { once: true });
  try {
    const targetUrl = url.startsWith('/api/') ? `${API_BASE}${url}` : url;
    const response = await fetch(targetUrl, { signal: controller.signal });
    if (!response.ok) return null;
    return await response.json();
  } catch (error) {
    if (parentSignal?.aborted) throw createSearchAbortError();
    return null;
  } finally {
    clearTimeout(timeoutId);
    parentSignal?.removeEventListener('abort', relayAbort);
  }
}

function buildWaybackRows(data, domain, type) {
  if (!Array.isArray(data) || data.length <= 1) return [];
  return data.slice(1).map(row => {
    const [original, timestamp, mimetype] = row;
    if (!original || !timestamp) return null;
    const archiveUrl = `https://web.archive.org/web/${timestamp}id_/${original}`;
    let filename = original.substring(original.lastIndexOf('/') + 1);
    if (filename.includes('?')) filename = filename.substring(0, filename.indexOf('?'));
    if (!filename) filename = `${domain} snapshot`;
    const dateStr = new Date(timestamp.substring(0,4) + '-' + timestamp.substring(4,6) + '-' + timestamp.substring(6,8)).toLocaleDateString();
    const title = `${filename} (${domain}, ${dateStr})`;

    if (type === 'video') {
      return {
        title,
        url: archiveUrl,
        embedUrl: '',
        thumbnail: '',
        duration: mimetype || 'Archive',
        source: 'Wayback',
        trustedContext: true,
        confidenceScore: 68,
        confidenceLabel: 'moyenne',
        confidenceReason: 'Média extrait d’un snapshot du domaine validé'
      };
    }

    return {
      url: archiveUrl,
      thumbnail: archiveUrl,
      title,
      source: 'Wayback',
      width: null,
      height: null,
      link: `https://web.archive.org/web/${timestamp}/${original}`,
      trustedContext: true,
      confidenceScore: 68,
      confidenceLabel: 'moyenne',
      confidenceReason: 'Média extrait d’un snapshot du domaine validé'
    };
  }).filter(Boolean);
}

async function discoverWaybackHostsFrontend(query, riskMode, parentSignal = null) {
  const safeSearch = safeSearchToggle ? safeSearchToggle.checked : true;
  const adultConfirmed = adultConfirmedToggle?.checked === true;
  if (parentSignal?.aborted) throw createSearchAbortError();
  try {
    // Try browser-direct first
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);
    const relayAbort = () => controller.abort();
    parentSignal?.addEventListener('abort', relayAbort, { once: true });
    addConsoleLog(`[WAYBACK] Recherche directe d'archives pour "${query}"...`, 'info');
    try {
      const res = await fetch(`https://web.archive.org/__wb/search/host?q=${encodeURIComponent(query)}`, { signal: controller.signal });
      if (res.ok) {
        const data = await res.json();
        const hosts = data?.hosts || [];
        const domains = hosts.map(host => {
          const domain = String(host.display_name || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
          return (domain && domain.includes('.')) ? domain : null;
        }).filter(Boolean);
        if (domains.length > 0) {
          const uniqueDomains = [...new Set(domains)].slice(0, 10);
          addConsoleLog(`[WAYBACK] Domaines découverts (Direct) : ${uniqueDomains.join(', ')}`, 'success');
          return uniqueDomains;
        }
      }
    } finally {
      clearTimeout(timeoutId);
      parentSignal?.removeEventListener('abort', relayAbort);
    }
  } catch (err) {
    if (parentSignal?.aborted) throw createSearchAbortError();
    console.log("Direct browser host search failed/CORS restricted, falling back to server...", err.message);
  }
  
  // Fallback to server endpoint
  try {
    addConsoleLog(`[WAYBACK] Recherche d'archives via le serveur...`, 'info');
    const res = await fetch(`${API_BASE}/api/wayback/hosts?q=${encodeURIComponent(query)}&risk=${encodeURIComponent(riskMode)}&safe=${safeSearch}&adultConfirmed=${adultConfirmed}`, { signal: parentSignal });
    if (res.ok) {
      const data = await res.json();
      return data.domains || [];
    }
  } catch (err) {
    if (parentSignal?.aborted) throw createSearchAbortError();
    console.warn("Server host search failed:", err.message);
  }
  return [];
}

async function fetchWaybackDomainCDX(domain, query, signal = null) {
  const result = { domain, images: [], videos: [], scanned: false };
  const riskMode = safetyRiskMode ? safetyRiskMode.value : 'cautious';
  
  // 1. Try browser-direct first (bypasses sandbox firewall)
  try {
    addConsoleLog(`[WAYBACK] Scan direct de *.${domain}...`, 'info');
    const makeUrl = (target, mediaType, limit) => {
      const params = new URLSearchParams({
        url: target,
        matchType: 'domain',
        output: 'json',
        fl: 'original,timestamp,mimetype',
        collapse: 'urlkey',
        limit: String(limit)
      });
      params.append('filter', 'statuscode:200');
      params.append('filter', `mimetype:${mediaType}/.*`);
      return `https://web.archive.org/cdx/search/cdx?${params.toString()}`;
    };
    const baseDomain = domain.replace(/^www\./, '');
    const target = baseDomain;
    const imgUrl = makeUrl(target, 'image', 1000);
    const vidUrl = makeUrl(target, 'video', 250);
    
    const [imgData, vidData] = await Promise.all([
      fetchWaybackJson(imgUrl, 15000, signal),
      fetchWaybackJson(vidUrl, 15000, signal)
    ]);
    
    const parsedImages = buildWaybackRows(imgData, domain, 'image');
    const parsedVideos = buildWaybackRows(vidData, domain, 'video');
    
    if (parsedImages.length > 0 || parsedVideos.length > 0) {
      result.images.push(...parsedImages);
      result.videos.push(...parsedVideos);
      result.scanned = true;
      addConsoleLog(`[WAYBACK] Scan direct réussi pour ${domain} : ${parsedImages.length} images, ${parsedVideos.length} vidéos.`, 'success');
      return result;
    }
  } catch (err) {
    if (signal?.aborted) throw createSearchAbortError();
    console.log(`Direct browser CDX fetch failed for ${domain}, trying server fallback...`, err.message);
  }
  
  // 2. Fallback to server endpoint
  try {
    addConsoleLog(`[WAYBACK] Scan via serveur pour ${domain}...`, 'info');
    const data = await fetchWaybackJson(`/api/wayback/cdx?domain=${encodeURIComponent(domain)}&q=${encodeURIComponent(query)}&risk=${encodeURIComponent(riskMode)}`, 35000, signal);
    if (data) {
      result.images.push(...(data.images || []));
      result.videos.push(...(data.videos || []));
      result.scanned = true;
      addConsoleLog(`[WAYBACK] Scan serveur réussi pour ${domain} : ${result.images.length} images, ${result.videos.length} vidéos.`, 'success');
    }
  } catch (error) {
    if (signal?.aborted) throw createSearchAbortError();
    console.error(`Wayback CDX failed for ${domain} via both browser and server:`, error.message);
  }
  
  return result;
}

async function fetchWaybackArchiveSearch(query, signal = null) {
  const result = { images: [], videos: [] };
  const riskMode = safetyRiskMode ? safetyRiskMode.value : 'cautious';
  addConsoleLog(`[WAYBACK] Recherche collections Archive.org pour "${query}"...`, 'info');
  
  // 1. Try browser-direct first
  try {
    const searchUrl = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(query)}+AND+(mediatype:image+OR+mediatype:movies)&fl[]=identifier,title,mediatype,mimetype&rows=50&output=json`;
    const data = await fetchWaybackJson(searchUrl, 10000, signal);
    const docs = data?.response?.docs || [];
    docs.forEach(doc => {
      if (!doc.identifier) return;
      const title = doc.title || 'Média Wayback';
      const thumbnail = `https://archive.org/services/img/${doc.identifier}`;
      if (doc.mediatype === 'movies') {
        result.videos.push({
          title,
          url: `https://archive.org/details/${doc.identifier}`,
          embedUrl: `https://archive.org/embed/${doc.identifier}`,
          thumbnail,
          duration: 'Archive',
          source: 'Wayback'
        });
      } else {
        result.images.push({
          url: thumbnail,
          thumbnail,
          title,
          source: 'Wayback',
          width: null,
          height: null,
          link: `https://archive.org/details/${doc.identifier}`
        });
      }
    });
    if (result.images.length > 0 || result.videos.length > 0) {
      addConsoleLog(`[WAYBACK] Recherche collections directe réussie : ${result.images.length + result.videos.length} médias trouvés.`, 'success');
      return result;
    }
  } catch (err) {
    if (signal?.aborted) throw createSearchAbortError();
    console.log("Direct archive.org collection search failed, trying server fallback...", err.message);
  }
  
  // 2. Fallback to server endpoint
  try {
    const data = await fetchWaybackJson(`/api/archive/search?q=${encodeURIComponent(query)}&risk=${encodeURIComponent(riskMode)}`, 12000, signal);
    if (data) {
      result.images.push(...(data.images || []));
      result.videos.push(...(data.videos || []));
    }
  } catch (err) {
    if (signal?.aborted) throw createSearchAbortError();
    console.warn("Server archive collection search failed:", err.message);
  }
  return result;
}

// ----------------------------------------------------
// SEARCH FORM SUBMISSION
// ----------------------------------------------------
function sourcesForRetry() {
  return (lastSearchConfig?.checkedSources || []).filter(id => !sourceDiagnostics[id]?.success);
}

async function runSearchWithCurrentControls(options = {}) {
  const config = getCurrentSearchConfig();
  const { query, safeSearch, adultConfirmed, riskMode, matchMode, accountMode, mediaKind, sizeVal, typeVal } = config;
  if (!query) { searchInput.value = ''; searchInput.reportValidity(); return; }
  const retry = options.retryFailed === true;
  if (retry && (!lastSearchConfig || searchSnapshotKey(config) !== searchSnapshotKey(lastSearchConfig)
    || query !== lastSearchConfig.query || matchMode !== lastSearchConfig.matchMode)) {
    window.showNotice?.('Les paramètres ont changé. Lancez une nouvelle recherche.');
    return;
  }
  const appendResults = options.append === true;
  const parentQuery = String(options.aliasOf || currentSearchQuery || query).trim();
  const parentSearchConfig = appendResults && lastSearchConfig
    ? { ...lastSearchConfig, query: parentQuery }
    : null;
  const checkedSources = retry ? sourcesForRetry() : config.checkedSources;
  if (checkedSources.length === 0) {
    document.getElementById('sources-panel').showModal();
    document.getElementById('selection-total').textContent = 'Sélectionnez au moins une source.';
    return;
  }
  
  const queryWayback = checkedSources.includes('wayback');
  const serverSources = checkedSources.filter(src => src !== 'wayback');
  
  const requestsAdultSources = !safeSearch || checkedSources.some(source => getSourceGroup(source) === 'nsfw');
  if (requestsAdultSources && !adultConfirmed) {
    alert('Confirmez que vous avez 18 ans avant d utiliser les sources NSFW publiques.');
    adultConfirmedToggle?.focus();
    return;
  }
  stopAutoRefresh();
  const { controller, token } = beginSearchSession();
  const { signal } = controller;
  currentSearchQuery = query;
  const searchConfig = { ...config, startedAt: new Date().toISOString(), lastRefreshAt: '' };
  if (retry) searchConfig.fresh = true;
  if (appendResults) {
    searchConfig.append = true;
    searchConfig.parentQuery = parentQuery;
  }
  searchConfigGuards.set(searchConfig, () => isActiveSearch(token, signal));
  lastSearchConfig = searchConfig;
  document.body.dataset.results = 'true';
  delete document.body.dataset.cancelled;
  
  statusConsoleWrapper.classList.remove('hidden');
  addConsoleLog(`Initialisation de la recherche pour : "${query}"`, 'info');
  addConsoleLog(`Sources sélectionnées : ${checkedSources.join(', ')}`, 'info');
  addConsoleLog(`Filtre adulte (SafeSearch) : ${safeSearch ? 'ACTIVÉ' : 'DÉSACTIVÉ'}`, 'info');
  if (!safeSearch) addConsoleLog('Confirmation 18+ : validée pour cette installation.', 'warning');
  addConsoleLog(`Mode anti-ban : ${riskMode === 'balanced' ? 'Equilibre' : 'Prudent'}`, 'info');
  addConsoleLog(`Pertinence : ${matchMode} ; comptes : ${accountMode === 'strict' ? 'strict terme' : 'compte complet'}`, 'info');
  addConsoleLog(`Médias : ${mediaKind === 'photos' ? 'photos seulement' : (mediaKind === 'videos' ? 'vidéos seulement' : 'photos + vidéos')}`, 'info');
  if (sizeVal || typeVal) {
    addConsoleLog(`Filtres média actifs : taille="${sizeVal || 'toutes'}", type="${typeVal || 'tous'}"`, 'info');
  }
  if (appendResults) addConsoleLog(`[ALIAS] Fusion des resultats de "${query}" avec "${parentQuery}".`, 'info');
  else if (!retry || (!allImages.length && !allVideos.length)) renderLoading();

  if (!retry) resetAllStatusDots();
  checkedSources.forEach(src => {
    if (retry) delete sourceDiagnostics[src];
    updateSourceStatusDot(src, 'loading');
  });
  if (retry) renderInsights();
  
  // Reset counts only for a replacement search. Alias merge keeps the current workspace.
  if (!appendResults && !retry) {
    setShowingFavorites(false, { log: false, render: false });
    allImages = [];
    allVideos = [];
    filteredImages = [];
    filteredVideos = [];
    detectedAccounts = [];
    currentAliases = [];
    selectedAliasCandidate = null;
    sourceDiagnostics = {};
    if (accountsDashboard) accountsDashboard.classList.add('hidden');
    if (insightsDashboard) insightsDashboard.classList.add('hidden');
    if (aliasActionPanel) aliasActionPanel.classList.add('hidden');
    if (accountsList) accountsList.innerHTML = '';
    badgeImagesCount.textContent = '0';
    badgeVideosCount.textContent = '0';
    statsBar.classList.add('hidden');
    filterInput.value = '';
    document.getElementById('source-filter').value = 'all';
    selectedSourceFilters.clear();
    discoveredWaybackDomains = [];
    selectedWaybackDomain = 'all';
    selectedWaybackYear = 'all';
  }

  window.syncExplorer?.();
  const serverData = { images: retry ? [...allImages] : [], videos: retry ? [...allVideos] : [], status: {} };
  let waybackData = { images: [], videos: [], success: false };
  let domainSeedData = serverData;
  
  try {
    const restoredSnapshot = retry ? {} : await restoreSearchSnapshot(lastSearchConfig);
    assertActiveSearch(token, signal);
    if (restoredSnapshot.images || restoredSnapshot.videos) {
      addConsoleLog(`[CACHE LOCAL] ${restoredSnapshot.images} photos et ${restoredSnapshot.videos} vidéos restaurées pendant la recherche des nouveautés.`, 'success');
    }

    const sourceQueue = [...serverSources];
    const runServerSource = async (source) => {
      try {
        assertActiveSearch(token, signal);
        const response = await fetch(buildSearchUrl(searchConfig, source), { signal });
        if (!response.ok) {
          throw new Error(`Erreur serveur (${response.status})`);
        }
        const data = await response.json();
        assertActiveSearch(token, signal);
        serverData.images.push(...(data.images || []));
        serverData.videos.push(...(data.videos || []));
        Object.assign(serverData.status, data.status || {});
        domainSeedData = serverData;
        mergeSearchData(data);

        if (data.status?.[source]) {
          logSourceStatus(source, data.status[source]);
        } else {
          const missingStatusError = new Error('Aucun statut retourné');
          recordSourceFetchError(source, missingStatusError);
          logSourceStatus(source, { success: false, error: missingStatusError.message });
        }
      } catch (sourceError) {
        if (isSearchAbort(sourceError, signal)) throw sourceError;
        recordSourceFetchError(source, sourceError);
        window.syncExplorer?.();
        logSourceStatus(source, { success: false, error: sourceError.message });
      }
    };
    const workerCount = Math.min(sourceQueue.length, riskMode === 'balanced' ? 3 : 1);
    const serverTasks = Array.from({ length: workerCount }, async () => {
      while (sourceQueue.length > 0) {
        assertActiveSearch(token, signal);
        const source = sourceQueue.shift();
        await runServerSource(source);
        if (riskMode !== 'balanced' && sourceQueue.length > 0) {
          await abortableDelay(500, signal);
        }
      }
    });

    // Catch worker rejections even if Wayback discovery is cancelled first.
    const serverCompletion = Promise.allSettled(serverTasks);
    let waybackHostDomains = [];
    if (queryWayback) {
      waybackHostDomains = await discoverWaybackHostsFrontend(query, riskMode, signal);
      assertActiveSearch(token, signal);
    }

    if (queryWayback && serverTasks.length > 0) {
      await Promise.race([
        serverCompletion,
        abortableDelay(2500, signal)
      ]);
      assertActiveSearch(token, signal);
    }

    if (queryWayback && !retry && (domainSeedData.images.length + domainSeedData.videos.length === 0)) {
      addConsoleLog('[WAYBACK] Découverte de domaines complémentaires...', 'info');
      const seedResponse = await fetch(buildSearchUrl(searchConfig, 'duckduckgo,wikimedia'), { signal });
      if (seedResponse.ok) {
        domainSeedData = await seedResponse.json();
      }
      assertActiveSearch(token, signal);
    }
    
    // 2. Fetch Wayback Machine CDX in frontend
    if (queryWayback) {
      // Attempt CDX snapshots for every concrete source domain already found.
      const extractedDomains = dedupeMedia([
        ...waybackHostDomains.map(domain => ({ url: `https://${domain}/` })),
        ...(domainSeedData.images || []),
        ...(domainSeedData.videos || [])
      ]).length > 0
        ? extractTargetDomains([
            ...waybackHostDomains.map(domain => ({ url: `https://${domain}/` })),
            ...(domainSeedData.images || []),
            ...(domainSeedData.videos || [])
          ], query)
        : [];
      discoveredWaybackDomains = [...new Set([...discoveredWaybackDomains, ...extractedDomains])].slice(0, 12);
      waybackData = await fetchWaybackMachineCDX(query, extractedDomains, (partialData) => {
        if (isActiveSearch(token, signal)) mergeSearchData(partialData);
      }, signal);
      assertActiveSearch(token, signal);
      mergeSearchData(waybackData);
      renderWaybackExplorer();
    }

    await serverCompletion;
    assertActiveSearch(token, signal);
    addConsoleLog('=== BILAN DE LA RECHERCHE ===', 'info');
    
    if (queryWayback) {
      if (waybackData.success) {
        updateSourceStatusDot('wayback', 'success');
        updateSourceDiagnostics({ status: { wayback: {
          success: true,
          adapter: 'wayback-cdx',
          imagesCount: waybackData.images.length,
          videosCount: waybackData.videos.length,
          pagesDiscovered: waybackData.domains?.length || 0,
          pagesCrawled: waybackData.scannedDomains || 0
        } } });
        addConsoleLog(`[WAYBACK] Succès : ${waybackData.images.length} photos, ${waybackData.videos.length} vidéos trouvées.`, 'success');
      } else {
        updateSourceStatusDot('wayback', 'error');
        recordSourceFetchError('wayback', new Error('Échec de la récupération CDX'));
        addConsoleLog(`[WAYBACK] Échec de la récupération CDX.`, 'error');
      }
    }

    if (allImages.length === 0 && allVideos.length === 0) {
      statsBar.classList.remove('hidden');
      renderMedia();
    }

    assertActiveSearch(token, signal);
    renderInsights();
    addConsoleLog(`Recherche terminée. Total: ${allImages.length} photos, ${allVideos.length} vidéos.`, 'success');
    await persistCurrentSearchSnapshot(searchConfig);
    assertActiveSearch(token, signal);
    await recordCompletedSearch(searchConfig, {
      imagesCount: allImages.length,
      videosCount: allVideos.length
    }, signal);
    assertActiveSearch(token, signal);
    await refreshSearchHistory();
    assertActiveSearch(token, signal);
  } catch (error) {
    if (isSearchAbort(error, signal)) return;
    const networkHint = error instanceof TypeError || /NetworkError|Failed to fetch|fetch resource/i.test(error.message || '')
      ? ' Vérifiez votre connexion et la disponibilité du serveur.'
      : '';
    addConsoleLog(`Erreur lors de la recherche : ${error.message}.${networkHint}`, 'error');
    checkedSources.forEach(src => {
      if (!sourceDiagnostics[src]) {
        recordSourceFetchError(src, error);
        updateSourceStatusDot(src, 'error');
      }
    });
    if (!appendResults && allImages.length === 0 && allVideos.length === 0) {
      imagesGrid.innerHTML = '';
      videosGrid.innerHTML = '';
      renderEmptyState(imagesGrid, 'image');
      renderEmptyState(videosGrid, 'video');
    } else {
      applyFilters();
    }
  } finally {
    const supersededByNewSearch = Boolean(activeSearchController && activeSearchController !== controller);
    if (appendResults && !supersededByNewSearch) {
      currentSearchQuery = parentQuery;
      searchInput.value = parentQuery;
      if (parentSearchConfig) lastSearchConfig = parentSearchConfig;
      scheduleSearchSnapshotSave(0);
      renderInsights();
    }
    if (activeSearchController === controller) {
      activeSearchController = null;
      setSearchRunningState(false);
      if (searchConfig.semantic) applyFilters();
      else if (!filteredImages.length || !filteredVideos.length) renderMedia();
    }
  }
}

searchForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  await runSearchWithCurrentControls();
});

// ----------------------------------------------------
// RENDERING MEDIA CARDS
// ----------------------------------------------------
function renderMedia() {
  // Update stats counts
  countImages.textContent = filteredImages.length;
  countVideos.textContent = filteredVideos.length;
  badgeImagesCount.textContent = filteredImages.length;
  badgeVideosCount.textContent = filteredVideos.length;
  
  // 1. Photos Grid
  if (filteredImages.length === 0) {
    renderEmptyState(imagesGrid, 'image');
  } else {
    imagesGrid.innerHTML = '';
    filteredImages.forEach(img => {
      const isFav = favorites.some(fav => fav.url === img.url);
      const previewUrl = safeHttpUrl(img.thumbnail || img.url);
      const sourceText = String(img.source || 'Source');
      const previewMarkup = previewUrl
        ? `<img src="${escapeHtml(previewUrl)}" alt="${escapeHtml(img.title)}" loading="lazy" referrerpolicy="no-referrer">`
        : '<div class="media-placeholder" aria-hidden="true"><i data-lucide="image-off"></i></div>';
      const card = document.createElement('div');
      card.className = 'media-card';
      card.innerHTML = `
        <span class="source-badge ${safeCssToken(sourceText)}">${escapeHtml(sourceText)}</span>
        <span class="confidence-badge confidence-${confidenceClass(img)}" title="${escapeHtml((img.matchReasons || []).join(' · '))}">${escapeHtml(confidenceText(img))}</span>
        <button class="card-fav-btn ${isFav ? 'active' : ''}" title="${isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}">
          <i data-lucide="heart"></i>
        </button>
        <div class="media-card-img-wrapper">
          ${previewMarkup}
          <div class="card-overlay">
            <button class="overlay-btn" tabindex="-1" aria-hidden="true"><i data-lucide="eye"></i></button>
          </div>
        </div>
        <div class="media-card-details">
          <span class="media-card-title" title="${escapeHtml(img.title)}">${escapeHtml(img.title)}</span>
          <span class="media-card-submeta">${escapeHtml(qualityStateText(img))}${img.qualityLabel ? ` · ${escapeHtml(img.qualityLabel)}` : ''}${Array.isArray(img.alsoFoundOn) && img.alsoFoundOn.length > 1 ? `<span class="cross-source-badge" title="Également trouvé sur : ${escapeHtml(img.alsoFoundOn.join(', '))}">+${img.alsoFoundOn.length - 1} sources</span>` : ''} · ${escapeHtml((img.matchReasons || []).slice(0, 2).join(' · '))}</span>
        </div>
      `;
      
      // Toggle favorite click event
      const favBtn = card.querySelector('.card-fav-btn');
      card.toggleAttribute('data-local', img.sourceId === 'selection');
      favBtn.dataset.url = img.url;
      favBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleFavorite(img, favBtn);
      });

      if (previewUrl) {
        const imageElement = card.querySelector('img');
        attachImageProxyFallback(imageElement, previewUrl);
        trackRenderedImageQuality(imageElement, img, previewUrl, card);
      }
      
      // Click event opens Lightbox
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.addEventListener('click', () => openLightbox(img, card));
      card.addEventListener('keydown', event => { if (event.target !== card) return; if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openLightbox(img, card); } });
      imagesGrid.appendChild(card);
    });
  }
  
  // 2. Videos Grid
  if (filteredVideos.length === 0) {
    renderEmptyState(videosGrid, 'video');
  } else {
    videosGrid.innerHTML = '';
    filteredVideos.forEach(vid => {
      const isFav = favorites.some(fav => fav.url === vid.url);
      const previewUrl = safeHttpUrl(vid.thumbnail || '');
      const sourceText = String(vid.source || 'Source');
      const previewMarkup = previewUrl
        ? `<img src="${escapeHtml(previewUrl)}" alt="${escapeHtml(vid.title)}" loading="lazy" referrerpolicy="no-referrer">`
        : '<div class="media-placeholder" aria-hidden="true"><i data-lucide="video"></i></div>';
      const card = document.createElement('div');
      card.className = 'media-card';
      card.innerHTML = `
        <span class="source-badge ${safeCssToken(sourceText)}">${escapeHtml(sourceText)}</span>
        <span class="confidence-badge confidence-${confidenceClass(vid)}" title="${escapeHtml((vid.matchReasons || []).join(' · '))}">${escapeHtml(confidenceText(vid))}</span>
        <span class="duration-badge"><i data-lucide="play"></i> ${escapeHtml(vid.duration || 'Ouvrir la source')}</span>
        <button class="card-fav-btn ${isFav ? 'active' : ''}" title="${isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}">
          <i data-lucide="heart"></i>
        </button>
        <div class="media-card-img-wrapper">
          ${previewMarkup}
          <div class="card-overlay">
            <button class="overlay-btn" tabindex="-1" aria-hidden="true"><i data-lucide="play"></i></button>
          </div>
        </div>
        <div class="media-card-details">
          <span class="media-card-title" title="${escapeHtml(vid.title)}">${escapeHtml(vid.title)}</span>
          <span class="media-card-submeta">${escapeHtml(qualityStateText(vid))} · ${escapeHtml((vid.matchReasons || []).slice(0, 2).join(' · ') || 'Analyse locale')}</span>
        </div>
      `;
      
      // Toggle favorite click event
      const favBtn = card.querySelector('.card-fav-btn');
      favBtn.dataset.url = vid.url;
      favBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleFavorite(vid, favBtn);
      });

      if (previewUrl) attachImageProxyFallback(card.querySelector('img'), previewUrl);
      
      // Click event opens Video Modal
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.addEventListener('click', () => openVideoModal(vid, card));
      card.addEventListener('keydown', event => { if (event.target !== card) return; if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openVideoModal(vid, card); } });
      videosGrid.appendChild(card);
    });
  }
  
  // Re-generate Lucide icons for injected items
  lucide.createIcons();
  
  // Update stats breakdown dashboard
  updateStatsDashboard();
  window.syncExplorer?.();
  window.syncLibrary?.();
  window.MediaDuplicates?.refresh();
}

// Helper: Escape HTML to prevent XSS
function escapeHtml(text) {
  if (text === undefined || text === null) return '';
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function safeHttpUrl(value) {
  try {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const url = new URL(raw);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function safeCssToken(value) {
  return String(value || 'source').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'source';
}

function mediaSourceId(item) {
  if (item?.sourceId) return String(item.sourceId).toLowerCase();
  const normalized = normalizeForScore(item?.source);
  return sourceCatalog.find(source => normalizeForScore(source.id) === normalized || normalizeForScore(source.label) === normalized)?.id || normalized;
}

// ----------------------------------------------------
// LIVE FILTERING LOGIC
// ----------------------------------------------------
// Combined Filter Logic (Text Search + Dedicated Source Dropdown)
function isVideoMediaItem(item = {}) {
  return String(item.type || '').toLowerCase() === 'video'
    || Boolean(item.duration || item.embedUrl || item.playback);
}

function currentFilterBase() {
  if (!showingFavorites) return { images: allImages, videos: allVideos };
  return {
    images: favorites.filter(item => !isVideoMediaItem(item)),
    videos: favorites.filter(item => isVideoMediaItem(item))
  };
}

function extractWaybackYear(item) {
  const match = String(item?.url || item?.link || '').match(/web\.archive\.org\/web\/(\d{4})\d{4,10}/i);
  return match ? match[1] : '';
}

function extractWaybackDomain(item) {
  if (item?.archivedDomain) return String(item.archivedDomain).toLowerCase();
  const match = String(item?.url || item?.link || '').match(/web\.archive\.org\/web\/\d+[a-z_]*\/https?:\/\/([^/?#]+)/i);
  return match ? match[1].replace(/^www\./i, '').toLowerCase() : '';
}

function renderWaybackExplorer() {
  if (!waybackExplorer || !waybackDomainPills || !waybackYearPills) return;
  const base = currentFilterBase();
  const waybackItems = [...base.images, ...base.videos].filter(item => mediaSourceId(item) === 'wayback');
  const domainCounts = new Map();
  discoveredWaybackDomains.forEach(domain => {
    const clean = String(domain || '').replace(/^www\./i, '').toLowerCase();
    if (clean) domainCounts.set(clean, 0);
  });
  const yearCounts = new Map();
  waybackItems.forEach(item => {
    const dom = extractWaybackDomain(item);
    if (dom) domainCounts.set(dom, (domainCounts.get(dom) || 0) + 1);
    const year = extractWaybackYear(item);
    if (year) yearCounts.set(year, (yearCounts.get(year) || 0) + 1);
  });

  if (domainCounts.size === 0 && yearCounts.size === 0) {
    waybackExplorer.classList.add('hidden');
    return;
  }

  waybackExplorer.classList.remove('hidden');
  if (waybackExplorerSummary) {
    waybackExplorerSummary.textContent = `${domainCounts.size} domaine(s) · ${waybackItems.length} médias archivés`;
  }

  waybackDomainPills.innerHTML = '';
  const allDomBtn = document.createElement('button');
  allDomBtn.type = 'button';
  allDomBtn.className = `wayback-pill${selectedWaybackDomain === 'all' ? ' active' : ''}`;
  allDomBtn.textContent = `Tous (${waybackItems.length})`;
  allDomBtn.addEventListener('click', () => {
    selectedWaybackDomain = 'all';
    applyFilters();
  });
  waybackDomainPills.appendChild(allDomBtn);

  [...domainCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .forEach(([domain, count]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `wayback-pill${selectedWaybackDomain === domain ? ' active' : ''}`;
      btn.textContent = count > 0 ? `${domain} (${count})` : `${domain} (scanner)`;
      btn.title = count > 0 ? `Filtrer sur ${domain}` : `Scanner les snapshots Wayback de ${domain}`;
      btn.addEventListener('click', async () => {
        if (count === 0) {
          btn.disabled = true;
          btn.textContent = `${domain} (scan...)`;
          const res = await fetchWaybackDomainCDX(domain, currentSearchQuery || domain);
          if (res.images.length || res.videos.length) {
            mergeSearchData(res);
          }
          selectedWaybackDomain = domain;
          applyFilters();
        } else {
          selectedWaybackDomain = selectedWaybackDomain === domain ? 'all' : domain;
          applyFilters();
        }
      });
      waybackDomainPills.appendChild(btn);
    });

  waybackYearPills.innerHTML = '';
  const allYearBtn = document.createElement('button');
  allYearBtn.type = 'button';
  allYearBtn.className = `wayback-pill${selectedWaybackYear === 'all' ? ' active' : ''}`;
  allYearBtn.textContent = 'Toutes les années';
  allYearBtn.addEventListener('click', () => {
    selectedWaybackYear = 'all';
    applyFilters();
  });
  waybackYearPills.appendChild(allYearBtn);

  [...yearCounts.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .forEach(([year, count]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `wayback-pill${selectedWaybackYear === year ? ' active' : ''}`;
      btn.textContent = `${year} (${count})`;
      btn.addEventListener('click', () => {
        selectedWaybackYear = selectedWaybackYear === year ? 'all' : year;
        applyFilters();
      });
      waybackYearPills.appendChild(btn);
    });
}

function applyFilters() {
  const textTerm = normalizeSearchTerm(filterInput.value);
  const sourceTerm = document.getElementById('source-filter').value.toLowerCase().trim();
  const base = currentFilterBase();
  const hasMultiSourceFilter = selectedSourceFilters.size > 0;
  const matchesActiveFilters = item => {
    const searchableText = normalizeSearchTerm(`${item.title || ''} ${item.source || ''} ${item.topics || ''}`);
    const matchesText = !textTerm || searchableText.includes(textTerm);
    const itemSource = mediaSourceId(item);
    const matchesSource = hasMultiSourceFilter
      ? selectedSourceFilters.has(itemSource)
      : (sourceTerm === 'all' || mediaSourceId(item) === sourceTerm);
    const matchesWaybackDom = selectedWaybackDomain === 'all'
      || (itemSource === 'wayback' && extractWaybackDomain(item) === selectedWaybackDomain);
    const matchesWaybackYr = selectedWaybackYear === 'all'
      || (itemSource === 'wayback' && extractWaybackYear(item) === selectedWaybackYear);
    return matchesText && matchesSource && matchesWaybackDom && matchesWaybackYr;
  };

  filteredImages = base.images.filter(matchesActiveFilters);
  filteredVideos = base.videos.filter(matchesActiveFilters);

  window.MediaAssistant?.rank(lastSearchConfig, filteredImages, filteredVideos);
  const sortBy = document.getElementById('sort-media').value;
  const compare = {
    confidence: (a, b) => (b.confidenceScore || b.relevanceScore || 0) - (a.confidenceScore || a.relevanceScore || 0),
    resolution: (a, b) => (b.width * b.height || 0) - (a.width * a.height || 0),
    title: (a, b) => String(a.title || '').localeCompare(b.title || '', 'fr', { numeric: true, sensitivity: 'base' }),
    source: (a, b) => String(a.source || '').localeCompare(b.source || '', 'fr')
  }[sortBy];
  if (compare) {
    filteredImages.sort(compare);
    filteredVideos.sort(compare);
  }

  renderMedia();
  renderWaybackExplorer();
}

filterInput.addEventListener('input', applyFilters);
document.getElementById('sort-media').addEventListener('change', applyFilters);
document.getElementById('source-filter').addEventListener('change', () => {
  selectedSourceFilters.clear();
  const val = document.getElementById('source-filter').value.toLowerCase().trim();
  if (val && val !== 'all') selectedSourceFilters.add(val);
  applyFilters();
});
if (btnResetSourceFilter) {
  btnResetSourceFilter.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    selectedSourceFilters.clear();
    const sourceSelect = document.getElementById('source-filter');
    if (sourceSelect) sourceSelect.value = 'all';
    applyFilters();
  });
}

// ----------------------------------------------------
// LIGHTBOX MODAL OPERATION
// ----------------------------------------------------
function isOpenModal(modal) {
  return Boolean(modal && !modal.classList.contains('hidden'));
}

function validModalTrigger(trigger, modal) {
  return trigger instanceof HTMLElement && trigger.isConnected && !modal?.contains(trigger);
}

function restoreModalFocus(trigger) {
  if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
}

function openLightbox(img, trigger = document.activeElement) {
  const imageUrl = safeHttpUrl(img.url);
  if (!imageUrl) return;
  window.setupPhotoViewer?.(img, trigger);
  if (validModalTrigger(trigger, lightbox)) lastLightboxTrigger = trigger;
  const feedback = document.getElementById('lightbox-status');
  feedback.textContent = '';
  const fallback = safeHttpUrl(img.thumbnail);
  let thumbnailOnly = false;
  let triedProxy = false;
  lightboxImg.onerror = () => {
    if (!triedProxy && new URL(imageUrl).origin !== location.origin) {
      triedProxy = true;
      lightboxImg.src = mediaDownloadUrl(imageUrl);
    } else if (!thumbnailOnly && fallback && fallback !== imageUrl) {
      thumbnailOnly = true;
      feedback.textContent = 'Aperçu uniquement. L’image en pleine taille est indisponible.';
      lightboxImg.src = fallback;
    } else {
      feedback.textContent = 'Image indisponible. Consultez la page de la source.';
      lightboxImg.hidden = true;
    }
  };
  lightboxImg.hidden = false;
  lightboxImg.onload = () => {
    if (thumbnailOnly) return;
    const width = Number(lightboxImg.naturalWidth || 0);
    const height = Number(lightboxImg.naturalHeight || 0);
    if (!width || !height) return;
    img.width = width;
    img.height = height;
    img.qualityVerified = true;
    img.qualityVerifiedAt = new Date().toISOString();
    img.qualityLabel = `${width}x${height}`;
    img.qualityState = img.originalConfirmed === true
      ? 'original_confirmed'
      : (clientThumbnailUrl(imageUrl) ? 'thumbnail_only' : 'best_declared');
    img.qualityStateLabel = MEDIA_QUALITY_LABELS[img.qualityState];
    img.qualityReason = `${img.originalConfirmed === true ? 'Original' : (img.qualityState === 'thumbnail_only' ? 'Aperçu' : 'Variante principale')} chargé et mesuré en ${width}x${height}.`;
    lightboxResolutionWrapper.style.display = 'inline-flex';
    lightboxResolution.textContent = `${width} x ${height} · ${qualityStateText(img)}`;
    scheduleSearchSnapshotSave(500);
  };
  lightboxImg.src = imageUrl;
  const accessibleTitle = img.title || 'Image sans titre';
  lightboxTitle.textContent = accessibleTitle;
  lightboxImg.alt = accessibleTitle;
  lightboxSource.textContent = img.source;
  
  if (img.width && img.height) {
    lightboxResolutionWrapper.style.display = 'inline-flex';
    lightboxResolution.textContent = `${img.width} x ${img.height} · ${qualityStateText(img)}`;
  } else {
    lightboxResolutionWrapper.style.display = 'none';
  }
  
  lightboxBtnDownload.href = imageUrl;
  lightboxBtnDownload.removeAttribute('aria-busy');
  lightboxBtnDownload.onclick = async event => {
    if (new URL(imageUrl).origin === location.origin) return;
    event.preventDefault();
    if (lightboxBtnDownload.hasAttribute('aria-busy')) return;
    lightboxBtnDownload.setAttribute('aria-busy', 'true');
    try {
      const response = await fetch(mediaDownloadUrl(imageUrl));
      const blob = await response.blob();
      if (!response.ok || !blob.size || !/^(image\/|application\/octet-stream)/i.test(blob.type)) throw new Error('Image indisponible');
      const format = /^image\/(jpe?g|png|gif|webp|avif|bmp|tiff)$/i.exec(blob.type)?.[1] || 'bin';
      const name = accessibleTitle.replace(/[^\p{L}\p{N} _-]/gu, '_').slice(0, 100);
      saveAs(blob, name + '.' + format);
    } catch {
      window.showNotice?.('Téléchargement impossible. Consultez la source du média.');
    } finally {
      if (lightboxBtnDownload.href === imageUrl) lightboxBtnDownload.removeAttribute('aria-busy');
    }
  };
  
  // Setup copy to clipboard
  lightboxBtnCopy.onclick = (e) => {
    e.preventDefault();
    Promise.resolve().then(() => navigator.clipboard.writeText(imageUrl)).then(() => {
      const originalText = lightboxBtnCopy.innerHTML;
      lightboxBtnCopy.innerHTML = '<i data-lucide="check"></i> Copié !';
      lucide.createIcons();
      setTimeout(() => {
        lightboxBtnCopy.innerHTML = originalText;
        lucide.createIcons();
      }, 1500);
    }).catch(err => {
      window.prompt('Copiez le lien de l’image', imageUrl);
    });
  };
  
  const sourceUrl = safeHttpUrl(img.link);
  if (sourceUrl) {
    lightboxBtnSource.style.display = 'inline-flex';
    lightboxBtnSource.href = sourceUrl;
  } else {
    lightboxBtnSource.style.display = 'none';
  }
  if (lightboxBtnReverse) {
    lightboxBtnReverse.hidden = new URL(imageUrl).origin === location.origin;
    lightboxBtnReverse.onclick = () => prepareReverseSearch(imageUrl);
  }
  
  lightbox.classList.remove('hidden');
  lightbox.focus();
}

function closeLightbox(restoreFocus = true) {
  if (!isOpenModal(lightbox)) return false;
  lightbox.classList.add('hidden');
  lightboxImg.onload = null;
  lightboxImg.onerror = null;
  lightboxImg.removeAttribute('src');
  lightboxImg.alt = 'Aperçu de l\'image sélectionnée';
  const trigger = lastLightboxTrigger;
  lastLightboxTrigger = null;
  if (restoreFocus) restoreModalFocus(trigger);
  return true;
}

lightboxClose.addEventListener('click', closeLightbox);

// Close Lightbox clicking background
lightbox.addEventListener('click', (e) => {
  if (e.target === lightbox) closeLightbox();
});

// ----------------------------------------------------
// VIDEO MODAL OPERATION
// ----------------------------------------------------
function openVideoModal(vid, trigger = document.activeElement) {
  const videoUrl = safeHttpUrl(vid.url);
  const candidateEmbedUrl = safeHttpUrl(vid.embedUrl);
  const trustedEmbedDomains = ['youtube.com', 'youtube-nocookie.com', 'vimeo.com', 'dailymotion.com', 'redgifs.com', 'eporner.com', 'redtube.com'];
  let embedUrl = '';
  try {
    const hostname = new URL(candidateEmbedUrl).hostname.replace(/^www\./, '');
    if (trustedEmbedDomains.some(domain => hostname === domain || hostname.endsWith(`.${domain}`))) embedUrl = candidateEmbedUrl;
  } catch {}
  const sourcePageUrl = safeHttpUrl(vid.link) || videoUrl;
  const directVideo = /\.(?:mp4|webm|m3u8|mov)(?:[?#]|$)/i.test(videoUrl);
  const externalPlayback = vid.playback === 'external' || (videoUrl && !directVideo && !embedUrl);
  if (validModalTrigger(trigger, videoModal)) lastVideoModalTrigger = trigger;
  videoTitle.textContent = vid.title || 'Sans titre';
  videoSource.textContent = vid.source;
  videoDuration.textContent = vid.duration || 'Inconnue';
  videoBtnLink.hidden = !sourcePageUrl;
  videoBtnLink.href = sourcePageUrl || '#';
  
  videoPlayerContainer.innerHTML = '';
  
  if (embedUrl) {
    // Iframe embed (e.g. YouTube)
    const iframe = document.createElement('iframe');
    const separator = embedUrl.includes('?') ? '&' : '?';
    iframe.src = `${embedUrl}${separator}autoplay=1`;
    iframe.title = `Lecture vidéo : ${vid.title || 'vidéo sans titre'}`;
    iframe.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture";
    iframe.sandbox = 'allow-scripts allow-same-origin allow-presentation';
    iframe.allowFullscreen = true;
    videoPlayerContainer.appendChild(iframe);
  } else if (videoUrl && !externalPlayback) {
    // HTML5 Direct Video player (e.g. Reddit mp4 fallback)
    const video = document.createElement('video');
    video.src = videoUrl;
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true;
    video.onerror = () => {
      if (!video.isConnected) return;
      const message = document.createElement('p');
      message.className = 'external-video-state';
      message.textContent = 'Lecture intégrée indisponible. Ouvrez la vidéo sur la plateforme.';
      video.replaceWith(message);
    };
    videoPlayerContainer.appendChild(video);
  } else if (sourcePageUrl) {
    videoPlayerContainer.innerHTML = `
      <div class="external-video-state">
        <i data-lucide="external-link"></i>
        <p>Lecture disponible sur la page publique de la source.</p>
      </div>
    `;
    lucide.createIcons();
  } else {
    videoPlayerContainer.innerHTML = `
      <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;color:var(--text-muted);">
        <i data-lucide="video-off" style="width:3rem;height:3rem;margin-bottom:1rem;"></i>
        <p>Impossible de lire cette vidéo directement.</p>
      </div>
    `;
    lucide.createIcons();
  }
  
  // Playlist navigation controls
  currentVideoIndex = filteredVideos.findIndex(v => v.url === vid.url);
  const btnPrev = document.getElementById('video-btn-prev');
  const btnNext = document.getElementById('video-btn-next');
  
  if (currentVideoIndex <= 0) {
    btnPrev.classList.add('disabled');
    btnPrev.disabled = true;
  } else {
    btnPrev.classList.remove('disabled');
    btnPrev.disabled = false;
  }
  
  if (currentVideoIndex === -1 || currentVideoIndex >= filteredVideos.length - 1) {
    btnNext.classList.add('disabled');
    btnNext.disabled = true;
  } else {
    btnNext.classList.remove('disabled');
    btnNext.disabled = false;
  }
  
  btnPrev.onclick = (e) => {
    e.stopPropagation();
    if (currentVideoIndex > 0) {
      openVideoModal(filteredVideos[currentVideoIndex - 1], lastVideoModalTrigger);
    }
  };
  
  btnNext.onclick = (e) => {
    e.stopPropagation();
    if (currentVideoIndex < filteredVideos.length - 1) {
      openVideoModal(filteredVideos[currentVideoIndex + 1], lastVideoModalTrigger);
    }
  };
  
  videoModal.classList.remove('hidden');
  videoModal.focus();
}

function closeVideoModal(restoreFocus = true) {
  if (!isOpenModal(videoModal)) return false;
  videoModal.classList.add('hidden');
  videoPlayerContainer.innerHTML = ''; // Stop video and audio instantly
  const trigger = lastVideoModalTrigger;
  lastVideoModalTrigger = null;
  if (restoreFocus) restoreModalFocus(trigger);
  return true;
}

videoModalClose.addEventListener('click', closeVideoModal);

// Close Video Modal clicking background
videoModal.addEventListener('click', (e) => {
  if (e.target === videoModal) closeVideoModal();
});

// ----------------------------------------------------
// KEYBOARD CONTROLS (ESCAPE KEY)
// ----------------------------------------------------
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (isOpenModal(videoModal)) closeVideoModal();
  else if (isOpenModal(lightbox)) closeLightbox();
});

// ----------------------------------------------------
// FAVORITES OPERATIONS
// ----------------------------------------------------
async function loadCollection() {
  try {
    const response = await fetch(`${API_BASE}/api/collection`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const serverItems = (await response.json()).items || [];
    const localItems = [...favorites];
    favorites = [...serverItems, ...localItems].filter((item, index, rows) => index === rows.findIndex(candidate => (candidate.visualSignature && candidate.visualSignature === item.visualSignature) || candidate.url === item.url));
    const serverKeys = new Set(serverItems.map(item => item.visualSignature || item.url));
    for (const item of localItems.slice(0, 100)) {
      if (serverKeys.has(item.visualSignature || item.url)) continue;
      const migrated = await fetch(`${API_BASE}/api/collection`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...item, id: undefined, localOnly: undefined, status: 'favorite' }) });
      if (migrated.ok) {
        const saved = await migrated.json();
        favorites = favorites.map(candidate => candidate.url === item.url ? saved : candidate);
      }
    }
    localStorage.setItem('mediagatherer_favorites', JSON.stringify(favorites));
  } catch {
    // Keep offline favorites when the local API is unavailable.
  }
  applyFilters();
}

const pendingFavorites = new Set();

async function toggleFavorite(item, btnEl) {
  if (pendingFavorites.has(item.url)) return;
  pendingFavorites.add(item.url);
  btnEl.disabled = true;
  const existing = favorites.find(fav => fav.url === item.url);
  let notice = existing ? 'Retiré des favoris' : 'Ajouté aux favoris';
  try {
    if (existing) {
      if (existing.id && !existing.localOnly) {
        const response = await fetch(`${API_BASE}/api/collection/${encodeURIComponent(existing.id)}`, { method: 'DELETE' });
        if (!response.ok && response.status !== 404) throw new Error(`HTTP ${response.status}`);
      }
      favorites = favorites.filter(fav => fav.url !== item.url);
    } else {
      if (item.sourceId === 'selection' && !item.perceptualHash) {
        item.perceptualHash = await computeImageDHash(item.url);
      }
      try {
        const response = await fetch(`${API_BASE}/api/collection`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...item, status: 'favorite' })
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        favorites.unshift(await response.json());
      } catch {
        favorites.unshift({ ...item, id: `local-${Date.now()}`, status: 'favorite', localOnly: true });
        notice = 'Favori enregistré sur cet appareil uniquement';
      }
    }
    try {
      localStorage.setItem('mediagatherer_favorites', JSON.stringify(favorites));
    } catch {
      notice = 'Stockage du navigateur indisponible. Copie locale non enregistrée.';
    }
    if (showingFavorites) applyFilters();
    window.syncExplorer?.();
    window.syncLibrary?.(existing ? item.url : null);
    window.showNotice?.(notice);
  } catch (error) {
    window.showNotice?.('Suppression impossible. Votre favori est conservé.');
    addConsoleLog(`Suppression du favori impossible : ${error.message}`, 'error');
  } finally {
    pendingFavorites.delete(item.url);
    btnEl.disabled = false;
  }
}

function setShowingFavorites(showFavorites, options = {}) {
  showingFavorites = Boolean(showFavorites);
  if (showingFavorites || options.log === false) {
    filterInput.value = '';
    selectedSourceFilters.clear();
    document.getElementById('source-filter').value = 'all';
    selectedWaybackYear = 'all';
    selectedWaybackDomain = 'all';
  }
  if (showingFavorites) {
    btnToggleFav.classList.add('active');
    btnToggleFav.innerHTML = '<i data-lucide="heart-off"></i> <span>Résultats</span>';
    statsBar.classList.remove('hidden');
    if (options.log !== false) addConsoleLog('Affichage de votre collection de favoris avec les filtres actifs.', 'info');
  } else {
    btnToggleFav.classList.remove('active');
    btnToggleFav.innerHTML = '<i data-lucide="heart"></i> <span>Mes Favoris</span>';
    if (options.log !== false) addConsoleLog('Retour aux résultats de recherche avec les filtres actifs.', 'info');
  }
  if (options.render !== false) applyFilters();
  lucide.createIcons();
}

btnToggleFav.addEventListener('click', () => {
  setShowingFavorites(!showingFavorites);
  setActiveTab(showingFavorites ? 'favorites' : 'search');
});

// ----------------------------------------------------
// STATISTICS DASHBOARD
// ----------------------------------------------------
function updateStatsDashboard() {
  const textTerm = normalizeSearchTerm(filterInput.value);
  const base = currentFilterBase();
  const availableSources = new Set([...base.images, ...base.videos].map(mediaSourceId));
  for (const option of document.getElementById('source-filter').options) {
    option.hidden = option.value !== 'all' && !availableSources.has(option.value) && !option.selected;
  }
  const matchesTextOnly = item => {
    if (!textTerm) return true;
    const searchableText = normalizeSearchTerm(`${item.title || ''} ${item.source || ''} ${item.topics || ''}`);
    return searchableText.includes(textTerm);
  };
  const preSourceMedia = [
    ...base.images.filter(matchesTextOnly),
    ...base.videos.filter(matchesTextOnly)
  ];
  const totalCount = preSourceMedia.length;
  if (totalCount === 0) {
    statsDashboard.classList.add('hidden');
    if (sourceBreakdownSummary) sourceBreakdownSummary.textContent = '0 source active';
    return;
  }

  // Preserve open/closed state of existing breakdown group drawers across re-renders
  const previousDrawerState = {};
  statsBreakdownBars.querySelectorAll('details.stats-drawer[data-source-group]').forEach(el => {
    previousDrawerState[el.dataset.sourceGroup] = el.open;
  });

  // Count media by source from pre-source-filter results so unselected sources remain visible & greyed out with real counts
  const sourceCounts = {};

  // Initialize checked sources with 0 so they always show up in the dashboard
  if (!showingFavorites) {
    for (const id of lastSearchConfig?.checkedSources || getCurrentSearchConfig().checkedSources) sourceCounts[id] = 0;
  }

  preSourceMedia.forEach(item => {
    const src = mediaSourceId(item);
    sourceCounts[src] = (sourceCounts[src] || 0) + 1;
  });

  // Render source progress bars
  statsBreakdownBars.innerHTML = '';
  const sourceSelect = document.getElementById('source-filter');
  const currentFilter = (sourceSelect?.value || 'all').toLowerCase().trim();
  const activeFilters = selectedSourceFilters.size > 0
    ? new Set(selectedSourceFilters)
    : (currentFilter && currentFilter !== 'all' ? new Set([currentFilter]) : new Set());

  if (activeFilters.size > 0) {
    statsBreakdownBars.classList.add('has-active-filter');
    btnResetSourceFilter?.classList.remove('hidden');
  } else {
    statsBreakdownBars.classList.remove('has-active-filter');
    btnResetSourceFilter?.classList.add('hidden');
  }

  const groupedSources = Object.fromEntries(Object.keys(SOURCE_GROUPS).map(group => [group, []]));

  Object.keys(sourceCounts).forEach(source => {
    groupedSources[getSourceGroup(source)].push(source);
  });

  if (sourceBreakdownSummary) {
    const activeLabels = [...activeFilters].map(id => sourceCatalogById.get(id)?.label || id);
    const activeSuffix = activeLabels.length
      ? ` · filtre : ${activeLabels.slice(0, 3).join(', ')}${activeLabels.length > 3 ? ` +${activeLabels.length - 3}` : ''}`
      : '';
    const sourceCount = Object.keys(sourceCounts).length;
    sourceBreakdownSummary.textContent = `${sourceCount} source${sourceCount > 1 ? 's' : ''} · ${totalCount} média${totalCount > 1 ? 's' : ''}${activeSuffix}`;
  }

  Object.entries(SOURCE_GROUPS).forEach(([groupKey, config]) => {
    const sources = (groupedSources[groupKey] || []).sort((a, b) => (sourceCounts[b] || 0) - (sourceCounts[a] || 0) || a.localeCompare(b));
    if (sources.length === 0) return;

    const groupMediaTotal = sources.reduce((sum, source) => sum + (sourceCounts[source] || 0), 0);
    const containsActiveFilter = sources.some(src => activeFilters.has(src));
    const drawer = document.createElement('details');
    drawer.className = `stats-drawer stats-drawer-${groupKey}`;
    drawer.dataset.sourceGroup = groupKey;
    drawer.open = containsActiveFilter
      ? true
      : (Object.prototype.hasOwnProperty.call(previousDrawerState, groupKey)
        ? previousDrawerState[groupKey]
        : (groupKey !== 'nsfw' || groupMediaTotal > 0));
    drawer.innerHTML = `
      <summary class="stats-drawer-summary">
        <span>
          <i data-lucide="${config.icon}"></i>
          ${config.title}
        </span>
        <span>${groupMediaTotal} médias</span>
      </summary>
      <div class="stats-drawer-body"></div>
    `;
    const body = drawer.querySelector('.stats-drawer-body');

    sources.forEach(source => {
      const count = sourceCounts[source];
      const percent = totalCount > 0 ? Math.round((count / totalCount) * 100) : 0;
      const isActive = activeFilters.has(source);
      const displayLabel = sourceCatalogById.get(source)?.label || source;

      const barContainer = document.createElement('div');
      barContainer.className = `stat-bar-container ${safeCssToken(source)} source-group-${groupKey}${isActive ? ' active' : ''}`;
      barContainer.dataset.sourceId = source;
      barContainer.setAttribute('role', 'button');
      barContainer.setAttribute('tabindex', '0');
      barContainer.setAttribute('aria-pressed', String(isActive));
      barContainer.innerHTML = `
        <div class="stat-bar-label">
          <span class="source-name">${escapeHtml(displayLabel)}</span>
          <span class="source-percent">${count} médias (${percent}%)</span>
        </div>
        <div class="stat-bar-bg">
          <div class="stat-bar-fill ${safeCssToken(source)}" style="width: ${percent}%;"></div>
        </div>
      `;

      // Clicking toggles filtering by this source (Ctrl/Cmd+Click multi-selects) while keeping all panels visible
      const toggleSourcePanel = (multiSelect = false) => {
        if (!sourceSelect) return;
        const ensureOption = id => {
          if (![...sourceSelect.options].some(opt => opt.value === id)) {
            const option = document.createElement('option');
            option.value = id;
            option.textContent = sourceCatalogById.get(id)?.label || id;
            sourceSelect.appendChild(option);
          }
        };
        if (multiSelect) {
          if (selectedSourceFilters.size === 0 && currentFilter && currentFilter !== 'all') {
            selectedSourceFilters.add(currentFilter);
          }
          if (selectedSourceFilters.has(source)) {
            selectedSourceFilters.delete(source);
          } else {
            selectedSourceFilters.add(source);
          }
          if (selectedSourceFilters.size === 1) {
            const only = [...selectedSourceFilters][0];
            ensureOption(only);
            sourceSelect.value = only;
          } else {
            sourceSelect.value = 'all';
          }
        } else if (activeFilters.size === 1 && activeFilters.has(source)) {
          selectedSourceFilters.clear();
          sourceSelect.value = 'all';
        } else {
          selectedSourceFilters.clear();
          selectedSourceFilters.add(source);
          ensureOption(source);
          sourceSelect.value = source;
        }
        applyFilters();
      };
      barContainer.addEventListener('click', event => toggleSourcePanel(Boolean(event.ctrlKey || event.metaKey)));
      barContainer.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          toggleSourcePanel(Boolean(event.ctrlKey || event.metaKey));
        }
      });

      body.appendChild(barContainer);
    });

    statsBreakdownBars.appendChild(drawer);
  });

  statsDashboard.classList.remove('hidden');
  lucide.createIcons();
}

// ----------------------------------------------------
// BULK ZIP DOWNLOAD
// ----------------------------------------------------
btnDownloadZip.addEventListener('click', async () => {
  if (filteredImages.length === 0) {
    alert("Aucune photo disponible à télécharger.");
    return;
  }

  const originalBtnText = btnDownloadZip.innerHTML;
  btnDownloadZip.disabled = true;
  const zipImages = [...filteredImages];
  const total = zipImages.length;
  const updateProgress = (done) => {
    btnDownloadZip.innerHTML = `<span class="loader-spinner" style="padding:0;display:inline-block;vertical-align:middle;margin-right:0.5rem;"><span class="spinner" style="width:1rem;height:1rem;border-width:2px;margin:0;"></span></span> ZIP ${done}/${total}...`;
  };
  updateProgress(0);
  addConsoleLog(`Démarrage du téléchargement ZIP parallèle (x4) pour ${total} images...`, 'info');

  const zip = new JSZip();
  const folder = zip.folder('mediagatherer_photos');
  const manifest = {
    generatedAt: new Date().toISOString(),
    query: showingFavorites ? '' : currentSearchQuery || '',
    totalRequested: total,
    downloaded: [],
    failed: [],
    filteredVideos: filteredVideos.map(v => ({ title: v.title || '', source: v.source || '', url: v.url || '', duration: v.duration || '' }))
  };

  let completed = 0;
  let cursor = 0;
  const concurrency = Math.min(4, total);

  const worker = async () => {
    while (cursor < total) {
      const i = cursor;
      cursor += 1;
      const img = zipImages[i];
      const fileUrl = img.url;
      const srcSlug = safeCssToken(mediaSourceId(img) || 'media').slice(0, 20);
      const titleSlug = (img.title ? img.title.replace(/[^a-z0-9]/gi, '_').toLowerCase() : 'photo').slice(0, 32) || 'photo';
      const matchExt = String(fileUrl || '').match(/\.(jpg|jpeg|png|gif|webp|avif)(?:[?#]|$)/i);
      const ext = matchExt ? matchExt[1].toLowerCase() : 'jpg';
      const fileName = `${srcSlug}_${String(i + 1).padStart(3, '0')}_${titleSlug}.${ext}`;

      try {
        const res = await fetch(mediaDownloadUrl(fileUrl));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        folder.file(fileName, blob);
        manifest.downloaded.push({
          fileName,
          source: img.source || '',
          url: fileUrl,
          title: img.title || '',
          width: img.width || null,
          height: img.height || null,
          qualityState: img.qualityState || ''
        });
      } catch (err) {
        manifest.failed.push({ url: fileUrl, source: img.source || '', title: img.title || '', error: err.message });
      } finally {
        completed += 1;
        updateProgress(completed);
        if (completed % 5 === 0 || completed === total) {
          addConsoleLog(`ZIP : ${completed}/${total} traité(s) (${manifest.downloaded.length} OK, ${manifest.failed.length} échec(s))`, 'info');
        }
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));

  if (manifest.downloaded.length > 0) {
    try {
      const content = await zip.generateAsync({ type: 'blob' });
      const zipSlug = (manifest.query || 'photos').replace(/[^a-z0-9]+/gi, '_').toLowerCase().slice(0, 32) || 'photos';
      saveAs(content, `mediagatherer_${zipSlug}.zip`);
      window.showNotice?.(`Archive prête · ${manifest.downloaded.length} sur ${total} images`);
      addConsoleLog(`ZIP généré : ${manifest.downloaded.length} images + manifest.json (${manifest.failed.length} échecs).`, 'success');
    } catch (err) {
      window.showNotice?.('La création de l’archive a échoué.');
      addConsoleLog(`Erreur de génération ZIP : ${err.message}`, 'error');
    }
  } else {
    addConsoleLog(`Échec : aucune image n'a pu être récupérée pour le ZIP.`, 'error');
    alert("Impossible de générer le ZIP : toutes les images ont échoué au téléchargement.");
  }

  btnDownloadZip.disabled = false;
  btnDownloadZip.innerHTML = originalBtnText;
});

if (btnExportJson) {
  btnExportJson.addEventListener('click', async () => {
    const format = exportFormat?.value || 'json';
    const query = showingFavorites ? '' : currentSearchQuery;
    const exportImages = filteredImages.map(item => ({ ...item, type: 'image', query }));
    const exportVideos = filteredVideos.map(item => ({ ...item, type: 'video', query }));
    const safeName = (showingFavorites ? 'favoris' : query || 'recherche').replace(/[^a-z0-9]+/gi, '_').toLowerCase();
    const extension = format === 'markdown' ? 'md' : format;
    btnExportJson.disabled = true;
    try {
      const response = await fetch(`${API_BASE}/api/exports/results?format=${encodeURIComponent(format)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ images: exportImages, videos: exportVideos })
      });
      if (!response.ok) throw new Error(`serveur ${response.status}`);
      saveAs(await response.blob(), `mediagatherer_${safeName}.${extension}`);
      addConsoleLog(`Export ${format.toUpperCase()} filtré : ${exportImages.length} photos et ${exportVideos.length} vidéos.`, 'success');
    } catch (error) {
      if (format !== 'json') {
        window.showNotice?.('Export indisponible. Vérifiez la connexion au serveur.');
        addConsoleLog(`Export ${format.toUpperCase()} indisponible sans le serveur : ${error.message}`, 'error');
        return;
      }
      const payload = { query, generatedAt: new Date().toISOString(), images: exportImages, videos: exportVideos, accounts: showingFavorites ? [] : detectedAccounts };
      saveAs(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), `mediagatherer_${safeName}.json`);
      addConsoleLog('Export JSON local généré en mode de secours.', 'info');
    } finally {
      btnExportJson.disabled = false;
    }
  });
}

if (btnAutoRefresh) {
  btnAutoRefresh.addEventListener('click', () => {
    if (refreshTimerId) {
      stopAutoRefresh();
      addConsoleLog('[REFRESH] Surveillance mise en pause.', 'info');
    } else {
      startAutoRefresh();
    }
  });
}

if (autoRefreshInterval) {
  autoRefreshInterval.addEventListener('change', () => {
    if (refreshTimerId) startAutoRefresh();
  });
}

if (btnBatchLoad) btnBatchLoad.addEventListener('click', addBatchQueries);
if (btnBatchRun) btnBatchRun.addEventListener('click', () => void runBatchQueue());
if (btnBatchPause) btnBatchPause.addEventListener('click', () => void setBatchJobAction('pause'));
if (btnBatchResume) btnBatchResume.addEventListener('click', () => void setBatchJobAction('resume'));
if (btnBatchCancel) btnBatchCancel.addEventListener('click', () => void setBatchJobAction('cancel'));
if (btnBatchClear) btnBatchClear.addEventListener('click', () => {
  if (batchJobActive() || workflowBatchStarting) return;
  batchQueue = []; activeBatchJob = null;
  workflowFeedback('batch', 'La file a été vidée.');
  renderBatchQueue();
});
updateBatchControls();

for (const id of ['history-query', 'history-period', 'history-sort']) {
  const field = document.getElementById(id);
  field?.addEventListener(field.type === 'search' ? 'input' : 'change', renderHistory);
}
document.getElementById('btn-history-reset')?.addEventListener('click', () => {
  document.getElementById('history-query').value = '';
  document.getElementById('history-period').value = 'all';
  document.getElementById('history-sort').value = 'recent';
  renderHistory();
  document.getElementById('history-query').focus();
});
document.getElementById('btn-history-refresh')?.addEventListener('click', () => void refreshSearchHistory());
if (btnHistoryClear) btnHistoryClear.addEventListener('click', async () => {
  if (!searchHistory.length || workflowPendingHistory.size || workflowHistoryLoading || !window.confirm('Effacer tout l’historique ? Cette action est définitive.')) return;
  workflowPendingHistory.add('all'); renderHistory();
  try {
    await workflowRequest('/api/history', { method: 'DELETE' });
    searchHistory = [];
    try { localStorage.removeItem('mediagatherer_history'); localStorage.removeItem('aerogatherer_history'); } catch {}
    workflowFeedback('history', 'L’historique a été effacé.', 'success');
  } catch (error) { workflowFeedback('history', `Impossible d’effacer l’historique. ${error.message}`, 'error'); }
  finally { workflowPendingHistory.delete('all'); renderHistory(); }
});

for (const id of ['monitor-query', 'monitor-status']) {
  const field = document.getElementById(id);
  field?.addEventListener(field.type === 'search' ? 'input' : 'change', renderMonitors);
}
document.getElementById('btn-monitor-refresh')?.addEventListener('click', () => void loadMonitors());
if (btnMonitorSave) btnMonitorSave.addEventListener('click', saveMonitor);
if (btnMonitorRun) btnMonitorRun.addEventListener('click', async () => {
  if (workflowMonitorBulk || workflowPendingMonitors.size || workflowMonitorLoading) return;
  workflowMonitorBulk = true; renderMonitors();
  let completed = 0;
  const ids = savedMonitors.filter(item => !item.localOnly).map(item => item.id);
  try {
    for (const id of ids) {
      if (await runSavedMonitor(id, { manual: true })) completed += 1;
    }
    workflowFeedback('monitor', `${completed} veille${completed > 1 ? 's vérifiées' : ' vérifiée'} sur ${ids.length}.${completed < ids.length ? ' Certaines vérifications ont échoué.' : ''}`, completed === ids.length ? 'success' : 'warning');
  } finally { workflowMonitorBulk = false; renderMonitors(); }
});
if (btnMonitorClear) btnMonitorClear.addEventListener('click', async () => {
  if (!savedMonitors.length || workflowPendingMonitors.size || workflowMonitorBulk || workflowMonitorLoading || !window.confirm('Supprimer toutes les veilles ? Cette action est définitive.')) return;
  workflowMonitorBulk = true; renderMonitors();
  try {
    await workflowRequest('/api/monitors', { method: 'DELETE' });
    savedMonitors = [];
    try { localStorage.removeItem('mediagatherer_monitors'); localStorage.removeItem('aerogatherer_monitors'); } catch {}
    workflowFeedback('monitor', 'Toutes les veilles ont été supprimées.', 'success');
  } catch (error) { workflowFeedback('monitor', `Impossible de supprimer les veilles. ${error.message}`, 'error'); }
  finally { workflowMonitorBulk = false; renderMonitors(); }
});

void restoreBatchQueue();
renderBatchQueue();
refreshSearchHistory();
void loadMonitors().then(startMonitorScheduler);
loadCollection();
updatePersonActions();
async function initializeRuntimeAndPersons() {
  await ensureRuntimeStatus();
  await loadPersons();
}
void initializeRuntimeAndPersons();
lucide.createIcons();

// ----------------------------------------------------
// UI STATUS DOTS & ADULT SOURCES & GRID SELECTOR INITIALIZATION
// ----------------------------------------------------
function createSourceDrawer(groupKey, config, chips) {
  const drawer = document.createElement('details');
  drawer.className = `source-drawer source-drawer-${groupKey}`;
  drawer.dataset.sourceGroup = groupKey;
  drawer.open = groupKey !== 'nsfw';

  const summary = document.createElement('summary');
  summary.className = 'source-drawer-summary';
  summary.innerHTML = `
    <span class="drawer-title">
      <i data-lucide="${config.icon}"></i>
      <span>${config.title}</span>
      <span class="drawer-count" data-drawer-count="${groupKey}">0/0</span>
    </span>
    <span class="drawer-actions">
      <button type="button" class="drawer-action" data-drawer-select="${groupKey}">Tout</button>
      <button type="button" class="drawer-action" data-drawer-clear="${groupKey}">Aucun</button>
    </span>
  `;

  const body = document.createElement('div');
  body.className = 'source-drawer-body';
  chips.forEach(chip => {
    chip.classList.add(`source-group-${groupKey}`);
    chip.dataset.sourceGroup = groupKey;
    body.appendChild(chip);
  });

  drawer.appendChild(summary);
  drawer.appendChild(body);
  return drawer;
}

function updateSourceDrawerCounts() {
  const term = normalizeSearchTerm(sourceCatalogSearch.value);
  const scope = document.getElementById('source-scope').value;
  const visibleSources = [];
  const selectedOnly = document.querySelector('[data-preset="selected"]').getAttribute('aria-pressed') === 'true';
  let total = 0;
  let shown = 0;
  document.querySelectorAll('.source-drawer').forEach(drawer => {
    let count = 0;
    let visible = 0;
    drawer.querySelectorAll('.source-chip').forEach(chip => {
      const input = chip.querySelector('input');
      const source = sourceCatalogById.get(input.value);
      const matchesScope = scope === 'all' || source.supports.includes(scope)
        || (scope === 'new' && source.newCatalog)
        || (scope === 'collections' && source.channel === 'collection')
        || (scope === 'direct' && source.channel !== 'collection')
        || (scope === 'free' && !source.authRequired)
        || (scope === 'missing' && source.authRequired && !source.configured)
        || (scope === 'error' && chip.querySelector('.source-status-dot.error'));
      const hidden = !matchesScope || (safeSearchToggle.checked && source.nsfw)
        || (selectedOnly && !input.checked) || !normalizeSearchTerm([input.value, source.label, source.provider, source.collectionId].join(' ')).includes(term);
      chip.classList.toggle('hidden', hidden);
      if (input.checked) total++;
      if (hidden) return;
      visible++;
      visibleSources.push(source);
      if (input.checked) count++;
    });
    shown += visible;
    drawer.hidden = !visible;
    if (visible && (term || selectedOnly || scope !== 'all')) drawer.open = true;
    drawer.querySelector('[data-drawer-count]').textContent = count + '/' + visible;
  });
  window.updateTestChoices?.(visibleSources);
  window.sourceChecks?.show(visibleSources);
  document.getElementById('active-source-count').textContent = total;
  document.getElementById('selection-total').textContent = total + (total > 1 ? ' sources sélectionnées' : ' source sélectionnée');
  document.getElementById('catalog-empty').hidden = !sourceCatalog.length || shown > 0;
  document.getElementById('safety-label').textContent = safeSearchToggle.checked ? 'SafeSearch actif' : 'SafeSearch désactivé';
  const filters = [...document.querySelectorAll('#filters-panel select')].filter(s => s.value !== (s.querySelector('[selected]') || s.options[0]).value);
  const badge = document.getElementById('active-filter-count');
  badge.hidden = !filters.length;
  badge.textContent = filters.length;
}

function sourceIconFor(source) {
  if (source.subtype === 'forum') return 'messages-square';
  if (source.subtype === 'archive') return 'archive';
  if (source.purpose === 'identity') return 'contact';
  if (source.supports?.length === 1 && source.supports[0] === 'video') return 'video';
  if (source.category === 'social') return 'share-2';
  if (source.nsfw) return 'badge-alert';
  return 'image';
}

function createSourceChip(source) {
  const chip = document.createElement('label');
  chip.className = `source-chip${source.nsfw ? ' adult-source hidden' : ''}`;
  chip.htmlFor = `src-${source.id}`;
  if (source.channel === 'collection') chip.classList.add('fund-chip');
  chip.classList.toggle('needs-config', source.authRequired && !source.configured);
  chip.title = [source.channel === 'collection' ? source.provider + ' · ' + source.collectionId : source.label, source.supports.map(kind => ({ image: 'photos', video: 'vidéos', page: 'pages' })[kind]).join(', '),
    source.authRequired ? 'Configuration requise dans Connexions API' : 'Sans clé obligatoire'].join(' · ');
  chip.innerHTML = `
    <input type="checkbox" id="src-${escapeHtml(source.id)}" value="${escapeHtml(source.id)}"${source.defaultSelected ? ' checked' : ''}>
    <span class="chip-custom">
      <span class="source-status-dot idle" id="dot-${escapeHtml(source.id)}"></span>
      <i data-lucide="${sourceIconFor(source)}" class="chip-icon"></i>
      <span>${escapeHtml(source.label)}${source.nsfw ? ' (18+)' : ''}</span>
      ${source.authRequired ? '<i data-lucide="key-round" class="config-key" aria-label="À configurer"></i>' : ''}
    </span>
  `;
  return chip;
}

function populateSourceFilter() {
  const select = document.getElementById('source-filter');
  if (!select) return;
  const selected = select.value || 'all';
  select.innerHTML = '<option value="all">Toutes les sources</option><option value="selection">Sélection locale</option>' + sourceCatalog
    .map(source => `<option value="${escapeHtml(source.id)}">${escapeHtml(source.label)}</option>`)
    .join('');
  select.value = sourceCatalogById.has(selected) ? selected : 'all';
}

async function initializeSourceDrawers() {
  const sourcesList = document.querySelector('.sources-list');
  if (!sourcesList || sourcesList.dataset.grouped === 'true') return;

  try {
    const response = await fetch(`${API_BASE}/api/sources`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    sourceCatalog = Array.isArray(payload.sources) ? payload.sources : [];
  } catch (error) {
    sourcesList.innerHTML = '<p>Catalogue indisponible. Vérifiez la connexion au serveur.</p><button class="btn btn-secondary">Réessayer</button>';
    sourcesList.querySelector('button').onclick = () => initializeSourceDrawers().then(setNsfwVisibility);
    addConsoleLog(`[SOURCES] Catalogue serveur indisponible : ${error.message}`, 'warning');
    return;
  }

  sourceCatalogById = new Map(sourceCatalog.map(source => [source.id, source]));
  const groupedChips = Object.fromEntries(Object.keys(SOURCE_GROUPS).map(group => [group, []]));
  sourceCatalog.forEach(source => {
    const group = SOURCE_GROUPS[source.category] ? source.category : (source.nsfw ? 'nsfw' : 'normal');
    groupedChips[group].push(createSourceChip(source));
  });

  sourcesList.innerHTML = '';
  Object.entries(SOURCE_GROUPS).forEach(([groupKey, config]) => {
    sourcesList.appendChild(createSourceDrawer(groupKey, config, groupedChips[groupKey] || []));
  });

  sourcesList.addEventListener('click', event => {
    const selectGroup = event.target.closest('[data-drawer-select]')?.dataset.drawerSelect;
    const clearGroup = event.target.closest('[data-drawer-clear]')?.dataset.drawerClear;
    const targetGroup = selectGroup || clearGroup;
    if (!targetGroup) return;

    event.preventDefault();
    const drawer = sourcesList.querySelector(`.source-drawer[data-source-group="${targetGroup}"]`);
    const shouldCheck = Boolean(selectGroup);
    drawer?.querySelectorAll('.source-chip:not(.hidden) input[type="checkbox"]').forEach(input => {
      input.checked = shouldCheck;
    });
    updateSourceDrawerCounts();
  });

  window.restoreRememberedSources?.();
  sourcesList.addEventListener('change', updateSourceDrawerCounts);
  sourcesList.dataset.grouped = 'true';
  populateSourceFilter();
  updateSourceDrawerCounts();
  lucide.createIcons();

  sourceCatalogSearch.addEventListener('input', updateSourceDrawerCounts);
  document.querySelectorAll('[data-total]').forEach(label => { label.textContent = sourceCatalog.length; });
  void refreshSourceHealthBadges();
}

async function refreshSourceHealthBadges() {
  try {
    const res = await fetch(`${API_BASE}/api/sources/health`);
    if (!res.ok) return;
    const payload = await res.json();
    const health = payload?.health || {};
    window.sourceChecks?.update(health);
    Object.entries(health).forEach(([id, info]) => {
      const dot = document.getElementById(`dot-${id}`);
      if (!dot || !info) return;
      if (info.state && info.state !== 'untested' && dot.classList.contains('idle')) {
        const color = ['healthy', 'operational'].includes(info.state) ? 'success' : ['empty', 'degraded', 'skipped', 'configuration_required'].includes(info.state) ? 'warning' : 'error';
        updateSourceStatusDot(id, color);
        const latency = info.avgMs != null ? ` (${info.avgMs} ms)` : '';
        dot.title = `Santé : ${info.state}${latency}${info.lastError ? ` · ${info.lastError}` : ''}`;
      }
    });
  } catch {
    // non-fatal
  }
}

function updateSourceStatusDot(source, state) {
  const dot = document.getElementById(`dot-${source}`);
  if (dot) {
    dot.className = `source-status-dot ${state}`;
    if (state === 'idle') dot.title = "En attente";
    else if (state === 'loading') dot.title = "Aspiration en cours...";
    else if (state === 'success') dot.title = "Aspiration réussie !";
    else if (state === 'warning') dot.title = "Source joignable, mais aucun média public extrait";
    else if (state === 'error') dot.title = "Échec ou indisponible";
  }
}

function resetAllStatusDots() {
  const checkboxes = document.querySelectorAll('.sources-list input[type="checkbox"]');
  checkboxes.forEach(cb => {
    updateSourceStatusDot(cb.value, 'idle');
  });
}

function setNsfwVisibility() {
  let safeEnabled = safeSearchToggle ? safeSearchToggle.checked : true;
  if (!safeEnabled && adultConfirmedToggle?.checked !== true) {
    safeSearchToggle.checked = true;
    safeEnabled = true;
  }
  const adultChips = document.querySelectorAll('.source-chip.adult-source');
  const nsfwDrawer = document.querySelector('.source-drawer-nsfw');
  adultChips.forEach(chip => {
    if (safeEnabled) {
      chip.classList.add('hidden');
      const cb = chip.querySelector('input[type="checkbox"]');
      if (cb) cb.checked = false;
    } else {
      chip.classList.remove('hidden');
    }
  });
  if (nsfwDrawer) {
    nsfwDrawer.classList.toggle('hidden', safeEnabled);
    if (!safeEnabled) nsfwDrawer.open = true;
  }
  if (nsfwModeNote) {
    nsfwModeNote.textContent = safeEnabled
      ? 'SafeSearch actif : les sources NSFW sont masquées et désélectionnées.'
      : 'Mode NSFW actif : seules les sources publiques sont interrogées, sans contournement de login/paywall.';
    nsfwModeNote.classList.toggle('active', !safeEnabled);
  }
  updateSourceDrawerCounts();
}

function activateNsfwPreset() {
  if (adultConfirmedToggle?.checked !== true) {
    alert('Confirmez que vous avez 18 ans avant d activer le mode NSFW public.');
    adultConfirmedToggle?.focus();
    return;
  }
  if (safeSearchToggle) safeSearchToggle.checked = false;
  if (searchMatchMode) searchMatchMode.value = 'smart';
  if (mediaKindMode) mediaKindMode.value = 'both';
  setNsfwVisibility();
  const preferred = new Set(['erome', 'redgifs', 'redtube', 'porntrex', 'e621', 'imagebam', 'imagefap', 'pornpics', 'babepedia', 'camwhores', 'pornzog', 'xhamster', 'xvideos', 'spankbang', 'pornhub', 'youporn', 'tube8', 'tnaflix', 'motherless', 'eporner', 'xnxx', 'hqporner', 'nuvid', 'drtuber', 'pornone', 'youjizz', 'phunforum', 'planetsuzy', 'bellazon', 'fanvue', 'chaturbate', 'stripchat', 'camsoda', 'livejasmin', 'indexxx', 'boobpedia', 'gelbooru', 'danbooru', 'yandere', 'konachan']);
  document.querySelectorAll('.sources-list input[type="checkbox"]').forEach(input => {
    if (getSourceGroup(input.value) === 'nsfw') input.checked = preferred.has(input.value);
  });
  updateSourceDrawerCounts();
  addConsoleLog('[NSFW] Mode public activé : SafeSearch désactivé, sources adultes publiques sélectionnées.', 'warning');
}
if (adultConfirmedToggle) {
  adultConfirmedToggle.checked = localStorage.getItem('mediagatherer_adult_confirmed') === 'true';
  adultConfirmedToggle.addEventListener('change', () => {
    localStorage.setItem('mediagatherer_adult_confirmed', String(adultConfirmedToggle.checked));
    if (!adultConfirmedToggle.checked && safeSearchToggle) safeSearchToggle.checked = true;
    setNsfwVisibility();
  });
}
if (safeSearchToggle) safeSearchToggle.addEventListener('change', () => {
  if (!safeSearchToggle.checked && adultConfirmedToggle?.checked !== true) {
    safeSearchToggle.checked = true;
    alert('La confirmation 18+ est requise pour désactiver SafeSearch.');
    adultConfirmedToggle?.focus();
  }
  setNsfwVisibility();
});
if (btnNsfwPreset) btnNsfwPreset.addEventListener('click', activateNsfwPreset);
initializeSourceDrawers().then(setNsfwVisibility);

// Grid layout size selector
const layoutButtons = document.querySelectorAll('.btn-layout');
layoutButtons.forEach(btn => {
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    layoutButtons.forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    
    const size = btn.getAttribute('data-size');
    imagesGrid.className = `media-grid grid-${size}`;
    videosGrid.className = `media-grid grid-${size}`;
  });
});

