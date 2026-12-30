// Navigation and activity indicators shared with the existing search and collection.
const byId = id => document.getElementById(id);
const discover = byId('discover');
const gallery = byId('discover-grid');
const mobileNav = matchMedia('(max-width: 860px)');
const smallSearch = matchMedia('(max-width: 670px)');
const fullPlaceholder = searchInput.placeholder;
function sizePlaceholder() {
  searchInput.placeholder = smallSearch.matches ? 'Rechercher…' : fullPlaceholder;
}
smallSearch.addEventListener('change', sizePlaceholder);
sizePlaceholder();

function toggleMenu(open) {
  const sidebar = byId('sidebar');
  document.body.classList.toggle('nav-open', open);
  byId('open-nav').setAttribute('aria-expanded', String(open));
  sidebar.inert = mobileNav.matches && !open;
  document.querySelector('.app-container').inert = open;
  document.querySelector('.mobile-top').inert = open;
  if (open) byId('close-nav').focus();
  else if (mobileNav.matches && sidebar.contains(document.activeElement)) byId('open-nav').focus();
}
byId('open-nav').onclick = () => toggleMenu(true);
byId('close-nav').onclick = byId('nav-backdrop').onclick = () => toggleMenu(false);
mobileNav.addEventListener('change', () => toggleMenu(false));
toggleMenu(false);
appTabs.forEach(tab => tab.addEventListener('click', () => toggleMenu(false)));
document.querySelectorAll('[data-go]').forEach(button => {
  button.onclick = () => byId('tab-' + button.dataset.go).click();
});
function followLocation() {
  const tab = [...appTabs].find(t => t.dataset.tab === location.hash.slice(1)) || byId('tab-search');
  tab.click();
}
window.addEventListener('hashchange', followLocation);
document.querySelectorAll('.brand').forEach(brand => {
  brand.onclick = event => {
    event.preventDefault();
    byId('tab-search').click();
    byId('back-discover').click();
  };
});

document.querySelectorAll('[data-panel]').forEach(button => {
  button.onclick = () => {
    toggleMenu(false);
    if (button.dataset.panel === 'sources') updateSourceDrawerCounts();
    byId(button.dataset.panel + '-panel').showModal();
  };
});
document.querySelectorAll('.sheet').forEach(dialog => {
  dialog.onclick = event => {
    if (event.target.closest('[data-close]') || event.target === dialog) dialog.close();
  };
});
byId('filters-panel').onchange = updateSourceDrawerCounts;
byId('reset-filters').onclick = () => {
  byId('filters-panel').querySelectorAll('select').forEach(select => {
    select.value = (select.querySelector('[selected]') || select.options[0]).value;
  });
  safeSearchToggle.checked = true;
  adultConfirmedToggle.checked = false;
  adultConfirmedToggle.dispatchEvent(new Event('change'));
};
const packs = {
  culture: ['gallica', 'artic', 'wellcome', 'finna', 'museumsvictoria', 'metmuseum', 'clevelandart', 'vam'],
  science: ['wikimedia', 'nasalibrary', 'inaturalist', 'gbif', 'spaceflightnews', 'wellcome', 'openfoodfacts'],
  games: ['jikan', 'pokemontcg', 'cheapshark', 'freetogame', 'disney', 'kitsu', 'anilist'],
  video: ['youtube', 'dailymotion', 'bingvideos', 'peertube', 'vimeo', 'internetarchive', 'nasalibrary'],
  reference: ['gallica', 'gutendex', 'openlibrary', 'loc', 'internetarchive', 'wikimedia', 'wikipedia']
};
const rememberSources = byId('remember-sources');
const sourceScope = byId('source-scope');
const probeSelect = byId('test-source-id');
const probeResult = byId('test-source-result');
const probeButton = byId('run-source-test');
const sourceStorageKey = 'mediagatherer_public_sources';
let probeRequest;

function restoreRememberedSources() {
  try {
    const ids = JSON.parse(localStorage.getItem(sourceStorageKey));
    if (!Array.isArray(ids) || !ids.some(id => sourceCatalogById.has(id) && !sourceCatalogById.get(id).nsfw)) return;
    rememberSources.checked = true;
    document.querySelectorAll('.sources-list input').forEach(input => {
      input.checked = ids.includes(input.value) && !sourceCatalogById.get(input.value)?.nsfw;
    });
  } catch {
    rememberSources.checked = false;
  }
}
function resetSourceScope() {
  sourceCatalogSearch.value = '';
  sourceScope.value = 'all';
  document.querySelector('[data-preset="selected"]').setAttribute('aria-pressed', 'false');
}
byId('source-pack').onchange = event => {
  const ids = packs[event.target.value];
  if (!ids) return;
  resetSourceScope();
  document.querySelectorAll('.sources-list input').forEach(input => { input.checked = ids.includes(input.value); });
  document.querySelector('[data-preset="selected"]').setAttribute('aria-pressed', 'true');
  event.target.value = '';
  updateSourceDrawerCounts();
};
sourceScope.onchange = updateSourceDrawerCounts;
byId('sources-panel').onclose = () => {
  probeRequest?.abort();
  window.sourceChecks?.stop();
  byId('catalog-test').open = false;
  resetSourceScope();
  updateSourceDrawerCounts();
  if (!sourceCatalog.length) return;
  const ids = getCurrentSearchConfig().checkedSources.filter(id => !sourceCatalogById.get(id)?.nsfw);
  try {
    if (rememberSources.checked && ids.length) localStorage.setItem(sourceStorageKey, JSON.stringify(ids));
    else {
      localStorage.removeItem(sourceStorageKey);
      rememberSources.checked = false;
    }
  } catch { showNotice('Impossible d’enregistrer la sélection sur cet appareil.'); }
};

function setProbeHint() {
  const source = sourceCatalogById.get(probeSelect.value);
  const missing = source?.authRequired && !source.configured;
  probeButton.disabled = !source || missing || Boolean(probeRequest);
  probeResult.textContent = !source ? 'Aucune source visible avec ces filtres.'
    : missing ? 'Renseignez vos identifiants dans Connexions API.'
    : 'Terme de test proposé par le catalogue · « ' + source.canary.query + ' »';
}
function updateTestChoices(sources) {
  if (!byId('catalog-test').open) return;
  const previous = probeSelect.value;
  probeSelect.replaceChildren(...sources.map(source => new Option(source.label, source.id)));
  if (sources.some(source => source.id === previous)) probeSelect.value = previous;
  if (probeSelect.value !== previous) probeRequest?.abort();
  if (!probeRequest) setProbeHint();
}
byId('catalog-test').ontoggle = event => {
  if (event.target.open) updateSourceDrawerCounts();
  else probeRequest?.abort();
};
probeSelect.onchange = () => { probeRequest?.abort(); setProbeHint(); };
probeButton.onclick = async () => {
  const source = sourceCatalogById.get(probeSelect.value);
  if (!source || probeRequest) return;
  if (source.nsfw && (safeSearchToggle.checked || !adultConfirmedToggle.checked)) return;
  const controller = new AbortController();
  probeRequest = controller;
  probeButton.disabled = true;
  probeResult.textContent = 'Test de ' + source.label + ' en cours…';
  const suffix = source.nsfw ? '?safe=false&adultConfirmed=true' : '';
  try {
    const response = await fetch(API_BASE + '/api/sources/' + encodeURIComponent(source.id) + '/test' + suffix, { signal: controller.signal });
    const data = await response.json();
    if (!response.ok || !data.status?.success) throw new Error(data.error || data.status?.note || 'Service indisponible');
    const count = data.status.imagesCount + data.status.videosCount;
    updateSourceStatusDot(source.id, count ? 'success' : 'warning');
    probeResult.textContent = source.label + ' · « ' + data.query + ' » · ' +
      (count ? count + (count > 1 ? ' médias trouvés' : ' média trouvé') : 'Source joignable, aucun média correspondant.');
  } catch (error) {
    if (controller.signal.aborted) return;
    updateSourceStatusDot(source.id, 'error');
    probeResult.textContent = source.label + ' · ' + error.message;
  } finally {
    probeRequest = null;
    if (!controller.signal.aborted) void refreshSourceHealthBadges();
    if (controller.signal.aborted) setProbeHint();
    else probeButton.disabled = false;
  }
};
if (sourceCatalog.length) {
  restoreRememberedSources();
  updateSourceDrawerCounts();
}


document.querySelectorAll('[data-preset]').forEach(button => {
  button.onclick = () => {
    if (button.dataset.preset === 'selected') {
      button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
    } else {
      resetSourceScope();
      document.querySelectorAll('.sources-list input').forEach(input => {
        input.checked = button.dataset.preset === 'default' && !!sourceCatalogById.get(input.value)?.defaultSelected;
      });
    }
    updateSourceDrawerCounts();
  };
});
byId('toggle-actions').onclick = event => {
  const button = event.currentTarget;
  button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'));
};
byId('open-journal').onclick = event => {
  const open = event.currentTarget.getAttribute('aria-expanded') !== 'true';
  event.currentTarget.setAttribute('aria-expanded', String(open));
  statusConsoleWrapper.classList.remove('hidden');
  statusConsoleWrapper.classList.toggle('expanded', open);
};
byId('retry-failed').onclick = () => runSearchWithCurrentControls({ retryFailed: true });
byId('back-discover').onclick = () => {
  if (activeSearchController) cancelActiveSearch();
  stopAutoRefresh();
  delete document.body.dataset.results;
  searchInput.value = '';
  setActiveTab('search');
  syncExplorer();
};

let noticeTimeout;
function showNotice(message) {
  clearTimeout(noticeTimeout);
  const el = byId('toast');
  el.textContent = message;
  el.hidden = false;
  noticeTimeout = setTimeout(() => { el.hidden = true; }, 2500);
}

function syncExplorer() {
  const results = Boolean(document.body.dataset.results);
  discover.hidden = results || showingFavorites;
  byId('results-heading').hidden = !results && !showingFavorites;
  byId('results-title').textContent = showingFavorites ? 'Mes favoris' : 'Résultats pour « ' + currentSearchQuery + ' »';
  byId('open-journal').hidden = showingFavorites;
  const count = filteredImages.length + filteredVideos.length;
  const selected = lastSearchConfig?.checkedSources || [];
  const checked = selected.filter(source => sourceDiagnostics[source]);
  const failed = checked.filter(source => !sourceDiagnostics[source].success);
  const retry = byId('retry-failed');
  const retryIds = sourcesForRetry();
  retry.hidden = showingFavorites || !results || !!activeSearchController || !retryIds.length;
  retry.querySelector('span').textContent = 'Réessayer (' + retryIds.length + ')';
  retry.title = 'Relancer uniquement les sources sans réponse · ' + retryIds.map(id => sourceCatalogById.get(id)?.label || id).join(', ');
  const summary = [count + (count > 1 ? ' médias' : ' média')];
  if (!showingFavorites && results) {
    if (document.body.dataset.cancelled) summary.unshift('Recherche annulée');
    else if (activeSearchController) summary.unshift('Recherche en cours…');
  }
  byId('watch-search').hidden = showingFavorites || !lastSearchConfig || !!activeSearchController;
  if (showingFavorites || !results || !lastSearchConfig) byId('local-matches').hidden = true;
  else showLocalMatches(lastSearchConfig);
  if (!showingFavorites && !allImages.length && !allVideos.length) statsBar.classList.add('hidden');
  byId('toggle-actions').hidden = !count && showingFavorites && !results;
  byId('btn-download-zip').hidden = !filteredImages.length;
  byId('btn-export-json').closest('.export-control').hidden = !count;
  if (!showingFavorites && selected.length) {
    summary.push(checked.length + '/' + selected.length + (selected.length === 1 ? ' source traitée' : ' sources traitées'));
    if (failed.length) summary.push(failed.length + (failed.length === 1 ? ' indisponible' : ' indisponibles'));
  }
  byId('results-summary').textContent = summary.join(' · ');
  byId('favorite-count').textContent = favorites.length;
  const onlyImages = !filteredVideos.length && (filteredImages.length || showingFavorites || lastSearchConfig?.mediaKind === 'photos');
  const onlyVideos = !filteredImages.length && (filteredVideos.length || (!showingFavorites && lastSearchConfig?.mediaKind === 'videos'));
  document.querySelector('.videos-zone').hidden = !!onlyImages;
  document.querySelector('.images-zone').hidden = !!onlyVideos;
  byId('gallery-results').classList.toggle('single', Boolean(onlyImages || onlyVideos));
  byId('monitor-current').textContent = lastSearchConfig?.query || 'Aucune recherche pour le moment.';
  if (showingFavorites) statsBar.classList.toggle('hidden', !favorites.length);
  syncHearts();
}

// The editorial selection is bundled locally, never counted as a provider response.
const collection = [
  ['one-0', 'Écume turquoise', 'Nature Voyage', 'surf vague océan mer plage sable eau bleu beach sea ocean'],
  ['one-1', 'Lumière dorée', 'Portrait', 'soleil ombre visage femme woman sunlight'],
  ['one-2', 'Courbes de béton', 'Architecture Abstrait', 'escalier ciel bleu béton courbe stairs architecture'],
  ['two-0', 'Matin dans les Alpes', 'Nature Voyage', 'brume forêt montagne bois chalet vert paysage alpes montagne mountains forest green mist landscape'],
  ['one-3', 'Après la pluie, Tokyo', 'Voyage Architecture', 'nuit ville néon rue japon pluie rouge nuit ville city japan night'],
  ['two-1', 'Les dunes de grès', 'Nature Voyage Abstrait', 'désert randonnée paysage sable orange desert dunes'],
  ['two-2', 'Reflets de cobalt', 'Abstrait', 'bleu verre reflets couleur vague texture abstrait blue art'],
  ['one-4', 'La route des cols', 'Voyage Automobile', 'route auto voiture rouge montagne soleil sport car red'],
  ['one-5', 'À pas feutrés', 'Nature Animaux', 'félin léopard animal vert jungle leopard cat'],
  ['two-5', 'Les ruelles de Positano', 'Voyage Architecture', 'mer italie ville fleurs maison plage village italy coast'],
  ['two-3', 'Les marguerites', 'Nature', 'fleurs ciel bleu blanc marguerite printemps flower summer'],
  ['two-4', 'Sous la Voie lactée', 'Nature Voyage', 'étoiles montagne nuit tente galaxie ciel neige espace camping stars space night']
].map(([key, title, topics, keywords]) => ({
  url: new URL('gallery/' + key + '.webp', location.href).href,
  title, topics, keywords, source: 'Sélection locale · IA', sourceId: 'selection', type: 'image',
  originalConfirmed: true, width: 506, height: 506, visualSignature: 'selection-' + key
}));
let topic = 'Tout';
let displayed = [];
let localMatches = [];
let matchedConfig;
function showLocalMatches(config) {
  const panel = byId('local-matches');
  if (matchedConfig !== config) {
    matchedConfig = config;
    const tokens = normalizeSearchTerm(config.query).split(/[^a-z0-9]+/).filter(token => token.length > 2);
    localMatches = config.mediaKind === 'videos' || !tokens.length || config.typeVal === 'gif'
      || ['Medium', 'Large', 'Wallpaper'].includes(config.sizeVal) ? [] : collection.filter(item => {
        const words = normalizeSearchTerm(item.title + ' ' + item.topics + ' ' + item.keywords);
        return tokens.every(token => words.includes(token));
      });
    if (config.mediaKind !== 'videos' && config.typeVal !== 'gif' && !['Medium', 'Large', 'Wallpaper'].includes(config.sizeVal)) {
      localMatches = window.MediaAssistant?.local(config) ?? localMatches;
    }
    const row = byId('local-tiles');
    row.replaceChildren();
    for (const item of localMatches) {
      const button = document.createElement('button');
      button.innerHTML = `<img src="${item.url}" alt=""><span>${item.title}</span>`;
      button.onclick = () => openLightbox(item, button);
      row.append(button);
    }
  }
  panel.hidden = !localMatches.length;
}
let viewerItem;
let viewerItems = [];
const topicBar = document.querySelector('.topics');
for (const name of ['Tout', 'Nature', 'Voyage', 'Architecture', 'Portrait', 'Abstrait', 'Animaux', 'Automobile']) {
  const button = document.createElement('button');
  button.textContent = name;
  button.onclick = () => {
    topic = name;
    renderDiscovery();
  };
  topicBar.append(button);
}

function syncHearts() {
  const urls = new Set(favorites.map(item => item.url));
  gallery.querySelectorAll('.save-photo').forEach((button, index) => {
    const item = displayed[index];
    const saved = urls.has(item.url);
    button.setAttribute('aria-pressed', String(saved));
    button.setAttribute('aria-label', (saved ? 'Retirer des favoris' : 'Ajouter aux favoris') + ' · ' + item.title);
  });
  document.querySelectorAll('#gallery-results .card-fav-btn').forEach(btn => {
    const saved = urls.has(btn.dataset.url);
    btn.title = saved ? 'Retirer des favoris' : 'Ajouter aux favoris';
    btn.classList.toggle('active', saved);
    btn.setAttribute('aria-pressed', String(saved));
  });
  const button = byId('lightbox-favorite');
  const saved = urls.has(viewerItem?.url);
  button.classList.toggle('active', saved);
  button.setAttribute('aria-pressed', String(saved));
  button.querySelector('span').textContent = saved ? 'Retirer des favoris' : 'Ajouter aux favoris';
}

function renderDiscovery() {
  for (const button of topicBar.children) button.setAttribute('aria-pressed', String(topic === button.textContent));
  displayed = collection.filter(item => topic === 'Tout' || item.topics.split(' ').includes(topic));
  gallery.replaceChildren();
  displayed.forEach(item => {
    const tile = document.createElement('article');
    tile.className = 'photo';
    tile.innerHTML = `
      <button class="view-photo" aria-label="Aperçu · ${item.title}">
        <img src="${item.url}" alt="${item.title}" width="506" height="506">
        <span>${item.title}</span>
      </button>
      <button class="save-photo"><i data-lucide="heart"></i></button>
      <a class="save-file" href="${item.url}" download aria-label="Télécharger · ${item.title}"><i data-lucide="download"></i></a>`;
    tile.querySelector('.view-photo').onclick = event => openLightbox(item, event.currentTarget);
    tile.querySelector('.save-photo').onclick = event => toggleFavorite(item, event.currentTarget);
    gallery.append(tile);
  });
  syncHearts();
  lucide.createIcons();
  positionTiles();
}

function positionTiles() {
  if (!gallery.clientWidth) return;
  const styles = getComputedStyle(gallery);
  const tracks = Number(styles.getPropertyValue('--columns'));
  const gap = parseInt(styles.columnGap);
  const columnWidth = (gallery.clientWidth - gap * (tracks - 1)) / tracks;
  const heights = new Array(tracks).fill(0);
  const ratios = [0.86, 1.24, 0.81, 1.11, 1.13, 1.19, 1, 0.85, 1.13, 1.05, 0.96, 1.08];
  for (const [index, tile] of [...gallery.children].entries()) {
    const column = heights.indexOf(Math.min(...heights));
    const aspect = gallery.dataset.layout === 'grid' ? 1 : ratios[index];
    const height = Math.round(columnWidth * aspect);
    tile.style.gridColumn = column + 1;
    tile.style.gridRow = (heights[column] + 1) + ' / span ' + height;
    heights[column] += height + gap;
  }
}
new ResizeObserver(positionTiles).observe(gallery);

byId('shuffle').onclick = () => {
  for (let i = collection.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [collection[i], collection[j]] = [collection[j], collection[i]];
  }
  renderDiscovery();
};
const layoutChoices = document.querySelectorAll('.discovery-layout button');
function chooseLayout(choice) {
  gallery.dataset.layout = choice;
  layoutChoices.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.layout === choice)));
  positionTiles();
}
layoutChoices.forEach(btn => {
  btn.onclick = () => {
    chooseLayout(btn.dataset.layout);
    localStorage.setItem('mediagatherer_layout', btn.dataset.layout);
  };
});

function setupPhotoViewer(item, trigger) {
  if (!isOpenModal(lightbox)) {
    const source = gallery.contains(trigger) ? displayed : byId('local-tiles').contains(trigger) ? localMatches : filteredImages;
    viewerItems = [...source];
  }
  viewerItem = item;
  const index = viewerItems.findIndex(photo => photo.url === item.url);
  byId('prev-image').disabled = index <= 0;
  byId('next-image').disabled = index < 0 || index >= viewerItems.length - 1;
  byId('prev-image').onclick = () => openLightbox(viewerItems[index - 1], trigger);
  byId('next-image').onclick = () => openLightbox(viewerItems[index + 1], trigger);
  byId('lightbox-favorite').onclick = event => toggleFavorite(item, event.currentTarget);
  syncHearts();
}

window.addEventListener('keydown', event => {
  if (event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]')) return;
  if (document.body.classList.contains('nav-open')) {
    if (event.key === 'Escape') toggleMenu(false);
    return;
  }
  const viewer = isOpenModal(lightbox) ? lightbox : isOpenModal(videoModal) ? videoModal : null;
  if (viewer) {
    if (event.key === 'ArrowLeft') byId(viewer === lightbox ? 'prev-image' : 'video-btn-prev').click();
    if (event.key === 'ArrowRight') byId(viewer === lightbox ? 'next-image' : 'video-btn-next').click();
    if (event.key === 'Tab') {
      const nodes = [...viewer.querySelectorAll('button:enabled, a[href]')].filter(el => el.offsetWidth);
      if (event.shiftKey && [viewer, nodes[0]].includes(document.activeElement)) {
        event.preventDefault();
        nodes.at(-1).focus();
      } else if (!event.shiftKey && document.activeElement === nodes.at(-1)) {
        event.preventDefault();
        nodes[0].focus();
      }
    }
    return;
  }
  if (event.target.matches('input,textarea,select,[contenteditable]')) return;
  if (event.key === '/') {
    event.preventDefault();
    setActiveTab('search');
    searchInput.focus();
    searchInput.select();
  }
  if (event.key === '?') byId('help-panel').showModal();
});

renderDiscovery();
chooseLayout(localStorage.getItem('mediagatherer_layout') === 'grid' ? 'grid' : 'mosaic');
followLocation();
