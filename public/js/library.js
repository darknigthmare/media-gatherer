// Les dossiers sont des vues des favoris, leurs règles suivent les ajouts et retraits.
(() => {
  const view = byId('collections-view');
  const transferView = byId('downloads-view');
  const icon = name => `<i data-lucide="${name}" aria-hidden="true"></i>`;
  const action = (id, name, title, primary = false) => `<button type="button" class="btn ${primary ? 'btn-primary' : 'btn-secondary'}" id="${id}">${icon(name)}${title}</button>`;
  const dialog = document.createElement('dialog');
  dialog.className = 'sheet library-dialog';
  dialog.setAttribute('aria-labelledby', 'library-dialog-title');
  document.body.append(dialog);

  function promptForm(title, content, submitLabel, onSubmit) {
    dialog.innerHTML = `<header><h2 id="library-dialog-title">${escapeHtml(title)}</h2>
      <button type="button" aria-label="Fermer">${icon('x')}</button></header>
      <form class="sheet-content">${content}<p class="library-error" role="alert"></p>
        <footer><button class="btn btn-secondary" type="button">Annuler</button>
        <button class="btn btn-primary" type="submit">${submitLabel}</button></footer>
      </form>`;
    dialog.onclick = event => {
      if (event.target === dialog || event.target.closest('button[type="button"]')) dialog.close();
    };
    dialog.querySelector('form').onsubmit = event => {
      event.preventDefault();
      const error = onSubmit(new FormData(event.currentTarget));
      if (error) dialog.querySelector('.library-error').textContent = error;
      else dialog.close();
    };
    lucide.createIcons();
    dialog.showModal();
  }

  const key = 'mediagatherer_organization_v1';
  let organization;
  try { organization = JSON.parse(localStorage.getItem(key)); } catch {}
  if (!Array.isArray(organization?.folders) || !organization.tags) organization = { folders: [], tags: {} };
  const names = items => [...new Set(items.map(item => String(item).trim().slice(0, 40)).filter(Boolean))].slice(0, 24);
  const tagsFor = item => organization.tags[item.url] || [];
  const titleOf = item => item.title || item.source || 'Sans titre';
  const textOf = item => [titleOf(item), item.topics, item.keywords].filter(Boolean).join(' ');
  const rules = { manual: 'Classement manuel', text: 'Titre ou thème', source: 'Source', tag: 'Étiquette', kind: 'Type de média' };
  const uid = () => crypto.getRandomValues(new Uint32Array(4)).join('-');
  let folder = '';
  let visible = [];
  const current = () => organization.folders.find(group => group.id === folder);
  const sameName = (a, b) => normalizeSearchTerm(a) === normalizeSearchTerm(b);

  function belongs(item, group) {
    if (group.rule === 'manual') return group.urls.includes(item.url);
    const value = { tag: tagsFor(item).join(' '), kind: isVideoMediaItem(item) ? 'Vidéo' : 'Photo', source: item.source, text: textOf(item) };
    return normalizeSearchTerm(value[group.rule]).includes(normalizeSearchTerm(group.match));
  }

  function storeOrganization() {
    try { localStorage.setItem(key, JSON.stringify(organization)); }
    catch { showNotice('Stockage local saturé. Exportez vos collections avant de fermer cette page.'); }
    if (document.body.dataset.view === 'collections') renderLibrary();
  }

  view.innerHTML = `<header class="library-head"><div><h2>Collections</h2>
    <p>Organisez vos favoris. Les dossiers et les étiquettes restent sur cet appareil.</p></div>
    <div class="library-actions">${action('library-import', 'file-up', 'Importer')}${action('library-export', 'file-down', 'Exporter')}
    ${action('folder-create', 'folder-plus', 'Nouveau dossier', true)}</div>
    <input type="file" id="library-file" accept="application/json,.json" hidden></header>
    <div id="folder-rail" class="library-actions" role="group" aria-label="Dossiers"></div>
    <div class="library-head" id="folder-details" hidden><div><h3></h3><p></p></div>
      <div class="library-actions">${action('folder-edit', 'pencil', 'Modifier')}${action('folder-delete', 'trash-2', 'Supprimer')}</div>
    </div>
    <div class="library-actions library-filters">
      <input type="search" aria-label="Rechercher dans les collections" id="library-query" placeholder="Titre, source, étiquette…">
      <select aria-label="Filtrer par étiquette" id="library-tag"></select>
      <select aria-label="Trier la collection" id="library-sort">
        <option value="recent">Plus récents</option><option value="title">Titre A à Z</option>
        <option value="type">Type</option><option value="source">Source</option>
      </select>
      ${action('library-arrange', 'tags', 'Classer la sélection')}
      ${action('library-download', 'download', 'Télécharger')}
    </div>
    <div class="library-selection"><label><input type="checkbox" id="library-all"> Tout sélectionner</label>
      <span id="library-count" role="status"></span></div>
    <div id="library-grid"></div>
    <div id="library-empty" class="library-empty" hidden>${icon('folder-heart')}<h3></h3><p></p>
      ${action('library-visit', 'compass', 'Explorer les médias')}</div>`;

  function chooseFolder(id) {
    folder = id;
    byId('library-query').value = byId('library-tag').value = '';
    renderLibrary();
  }

  function editFolder(group) {
    promptForm(group ? 'Modifier le dossier' : 'Nouveau dossier', `
      <label>Nom du dossier<input name="name" type="text" maxlength="60" required autofocus
        value="${escapeHtml(group?.name || '')}" placeholder="Ex. Inspirations"></label>
      <label>Classement<select name="rule">${Object.entries(rules).map(([id, label]) =>
        `<option value="${id}" ${id === group?.rule ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>Contient<input name="match" type="text" maxlength="80" value="${escapeHtml(group?.match || '')}" placeholder="Ex. nature"></label>
      <label>Média<select name="kind"><option>Photo</option><option ${group?.match === 'Vidéo' ? 'selected' : ''}>Vidéo</option></select></label>
      <p class="rule-help">Ce dossier réunit automatiquement les favoris actuels et futurs qui correspondent à la règle.</p>
    `, group ? 'Enregistrer' : 'Créer le dossier', data => {
      const name = data.get('name').trim();
      const rule = data.get('rule');
      const match = rule === 'kind' ? data.get('kind') : data.get('match').trim();
      if (!name || (rule !== 'manual' && !match)) return 'Précisez le nom et le critère du dossier.';
      if (organization.folders.some(g => g !== group && sameName(g.name, name))) return 'Un dossier porte déjà ce nom.';
      const target = group || { id: uid(), urls: [] };
      Object.assign(target, { name, rule, match });
      if (!group) organization.folders.push(target);
      folder = target.id;
      byId('library-query').value = byId('library-tag').value = '';
      storeOrganization();
    });
    const { rule, match, kind } = dialog.querySelector('form').elements;
    rule.onchange = () => {
      match.parentElement.hidden = ['manual', 'kind'].includes(rule.value);
      kind.parentElement.hidden = rule.value !== 'kind';
      dialog.querySelector('.rule-help').hidden = rule.value === 'manual';
    };
    rule.onchange();
  }

  function organize(items) {
    const single = items.length === 1;
    const manual = organization.folders.filter(group => group.rule === 'manual');
    promptForm(single ? 'Classer le favori' : `Classer ${items.length} favoris`, `
      <label>${single ? 'Étiquettes' : 'Ajouter des étiquettes'}
        <input name="tags" type="text" maxlength="1000" placeholder="Voyage, été, inspiration" value="${single ? escapeHtml(tagsFor(items[0]).join(', ')) : ''}">
      </label>
      <fieldset><legend>Dossiers manuels</legend>${manual.map(group =>
        `<label><input type="checkbox" name="folders" ${items.every(item => belongs(item, group)) ? 'checked' : ''}>${escapeHtml(group.name)}</label>`
      ).join('')}<label>Créer et ajouter à un dossier<input name="newFolder" type="text" maxlength="60" placeholder="Nom du dossier"></label></fieldset>
      <p>Les dossiers automatiques suivent leurs règles. ${single ? '' : 'Les cases laissées indéterminées conservent le classement existant.'}</p>
    `, 'Enregistrer', data => {
      const name = data.get('newFolder').trim();
      if (name && organization.folders.some(g => sameName(g.name, name))) return 'Un dossier porte déjà ce nom.';
      const urls = new Set(items.map(item => item.url));
      if (name) organization.folders.push({ id: uid(), name, rule: 'manual', match: '', urls: [...urls] });
      dialog.querySelectorAll('input[name="folders"]').forEach((input, index) => {
        if (input.indeterminate) return;
        const group = manual[index];
        group.urls = input.checked ? [...new Set([...group.urls, ...urls])] : group.urls.filter(url => !urls.has(url));
      });
      const tags = data.get('tags').split(',');
      items.forEach(item => { organization.tags[item.url] = names([...(single ? [] : tagsFor(item)), ...tags]); });
      storeOrganization();
      showNotice('Classement enregistré');
    });
    dialog.querySelectorAll('input[name="folders"]').forEach((input, index) => {
      input.indeterminate = !input.checked && items.some(item => belongs(item, manual[index]));
    });
  }

  const chosen = () => [...view.querySelectorAll('[data-choice]:checked')].map(input => visible[Number(input.dataset.choice)]);
  const photosToDownload = () => {
    const selected = chosen();
    return (selected.length ? selected : visible).filter(item => !isVideoMediaItem(item));
  };

  function selectionState() {
    const selected = chosen();
    const all = byId('library-all');
    all.disabled = visible.length === 0;
    all.checked = visible.length > 0 && selected.length === visible.length;
    all.indeterminate = selected.length > 0 && !all.checked;
    byId('library-arrange').disabled = !selected.length;
    byId('library-download').disabled = !photosToDownload().length;
    byId('library-count').textContent = `${selected.length} sur ${visible.length} sélectionné${selected.length > 1 ? 's' : ''}`;
  }

  function renderLibrary() {
    const active = current();
    byId('folder-rail').innerHTML = [{ id: '', name: 'Tous les favoris' }, ...organization.folders].map(group => {
      const count = group.id ? favorites.filter(item => belongs(item, group)).length : favorites.length;
      const symbol = !group.id ? 'heart' : group.rule === 'manual' ? 'folder' : 'wand-sparkles';
      return `<button type="button" aria-pressed="${group.id === folder}" data-folder="${escapeHtml(group.id)}">${icon(symbol)}${escapeHtml(group.name)} <b>${count}</b></button>`;
    }).join('');
    byId('folder-details').hidden = !active;
    if (active) {
      byId('folder-details').querySelector('h3').textContent = active.name;
      byId('folder-details').querySelector('p').textContent = active.rule === 'manual' ? 'Classement manuel' : `Automatique · ${rules[active.rule]} · ${active.match}`;
    }
    const tag = byId('library-tag');
    const old = tag.value;
    const tags = [...new Set(favorites.flatMap(tagsFor))].sort((a, b) => a.localeCompare(b, 'fr'));
    tag.replaceChildren(new Option('Toutes les étiquettes', ''), ...tags.map(value => new Option(value, value)));
    if (tags.includes(old)) tag.value = old;
    const needle = normalizeSearchTerm(byId('library-query').value);
    visible = favorites.filter(item => (!active || belongs(item, active)) && (!tag.value || tagsFor(item).includes(tag.value))
      && normalizeSearchTerm([textOf(item), item.source, ...tagsFor(item)].join(' ')).includes(needle));
    const sort = byId('library-sort').value;
    if (sort === 'recent') visible.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    else visible.sort((a, b) => String(a[sort] || '').localeCompare(String(b[sort] || ''), 'fr', { numeric: true }));
    byId('library-grid').innerHTML = visible.map((item, index) => {
      const video = isVideoMediaItem(item);
      const thumb = safeHttpUrl(item.thumbnail || (!video && item.url));
      const title = escapeHtml(titleOf(item));
      return `<article class="library-card">
        <input aria-label="Sélectionner ${title}" type="checkbox" data-choice="${index}">
        <button type="button" class="library-preview" data-open="${index}" aria-label="Ouvrir ${title}">
          ${thumb ? `<img loading="lazy" referrerpolicy="no-referrer" src="${escapeHtml(thumb)}" alt="">` : ''}
          ${video ? icon('circle-play') : ''}
        </button>
        <div><button type="button" data-edit="${index}" class="library-edit">${icon('tags')} Classer</button>
          <strong title="${title}">${title}</strong><small>${escapeHtml(item.source || (video ? 'Vidéo' : 'Photo'))}</small>
          <div class="library-tags">${tagsFor(item).map(tag => `<span>${escapeHtml(tag)}</span>`).join('')}</div>
        </div></article>`;
    }).join('');
    const empty = byId('library-empty');
    empty.hidden = visible.length > 0;
    empty.querySelector('h3').textContent = favorites.length ? 'Aucun favori dans cette sélection' : 'Votre bibliothèque est vide';
    empty.querySelector('p').textContent = !favorites.length ? 'Utilisez le cœur sur une photo ou une vidéo pour la retrouver ici.'
      : active?.rule === 'manual' ? 'Dans Tous les favoris, sélectionnez des médias puis cliquez sur Classer.' : 'Essayez un autre filtre ou modifiez le classement.';
    byId('library-visit').hidden = !!favorites.length;
    selectionState();
    lucide.createIcons();
  }

  byId('folder-create').onclick = () => editFolder();
  byId('folder-rail').onclick = event => {
    const target = event.target.closest('[data-folder]');
    if (target) chooseFolder(target.dataset.folder);
  };
  byId('folder-edit').onclick = () => editFolder(current());
  byId('folder-delete').onclick = () => {
    if (!confirm(`Supprimer le dossier « ${current().name} » ? Les favoris seront conservés.`)) return;
    organization.folders = organization.folders.filter(group => group.id !== folder);
    folder = '';
    storeOrganization();
  };
  byId('library-grid').onclick = event => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.hasAttribute('data-edit')) return organize([visible[Number(target.dataset.edit)]]);
    const item = visible[Number(target.dataset.open)];
    if (isVideoMediaItem(item)) openVideoModal(item, target);
    else openLightbox(item, target);
  };
  byId('library-grid').onchange = selectionState;
  byId('library-all').onchange = event => {
    view.querySelectorAll('[data-choice]').forEach(input => { input.checked = event.target.checked; });
    selectionState();
  };
  byId('library-visit').onclick = () => byId('tab-search').click();
  byId('library-query').oninput = byId('library-tag').onchange = byId('library-sort').onchange = renderLibrary;
  byId('library-arrange').onclick = () => organize(chosen());
  byId('library-download').onclick = () => pickDownloads(photosToDownload());

  byId('library-export').onclick = () => {
    const items = favorites.map(item => ({
      url: item.url, title: titleOf(item), source: item.source, thumbnail: item.thumbnail, link: item.link,
      type: isVideoMediaItem(item) ? 'video' : 'image', tags: tagsFor(item)
    }));
    saveAs(new Blob([JSON.stringify({ version: 1, items, folders: organization.folders }, null, 2)],
      { type: 'application/json' }), 'mediagatherer-collections.json');
  };

  function importUrl(raw) {
    const safe = safeHttpUrl(raw);
    if (!safe) return '';
    const url = new URL(safe);
    const entry = collection.find(item => new URL(item.url).pathname === url.pathname);
    if (entry) return entry.url;
    const host = url.hostname;
    if (url.username || url.password || url.port || !host.includes('.') || host.endsWith('.local')
      || host.endsWith('.localhost') || /^\d+\.\d+\.\d+\.\d+$/.test(host) || url.origin === location.origin) return '';
    return safe;
  }

  byId('library-import').onclick = () => byId('library-file').click();
  byId('library-file').onchange = async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return showNotice('Fichier trop volumineux. Maximum 5 Mio.');
    try {
      const data = JSON.parse(await file.text());
      if (data.version !== 1 || !Array.isArray(data.items) || !Array.isArray(data.folders) || data.items.length > 10000) throw new Error();
      const next = structuredClone(organization);
      const known = new Set(favorites.map(item => item.url));
      const extra = [];
      for (const raw of data.items) {
        const url = importUrl(raw.url);
        if (!url || !Array.isArray(raw.tags) || !['image', 'video'].includes(raw.type)) throw new Error();
        next.tags[url] = names([...(next.tags[url] || []), ...raw.tags]);
        if (known.has(url)) continue;
        const item = collection.find(item => item.url === url);
        extra.push({
          ...(item || { url, title: String(raw.title || '').slice(0, 300), source: String(raw.source || '').slice(0, 100),
            thumbnail: importUrl(raw.thumbnail), link: importUrl(raw.link), type: raw.type }),
          localOnly: true, status: 'favorite'
        });
        known.add(url);
      }
      for (const raw of data.folders) {
        const name = String(raw.name || '').trim().slice(0, 60);
        if (!name || !Object.hasOwn(rules, raw.rule) || !Array.isArray(raw.urls)) throw new Error();
        const match = String(raw.match || '').trim().slice(0, 80);
        if (raw.rule !== 'manual' && !match) throw new Error();
        const urls = raw.urls.map(importUrl).filter(url => known.has(url));
        const other = next.folders.find(group => sameName(group.name, name));
        if (other) {
          if (other.rule === raw.rule && other.match === match) other.urls = [...new Set([...other.urls, ...urls])];
          else return showNotice(`Un dossier « ${name} » a déjà une autre règle. Renommez-le avant l’import.`);
        } else next.folders.push({ id: uid(), name, rule: raw.rule, match, urls });
      }
      if (!confirm(`Fusionner cette sauvegarde avec votre bibliothèque ? ${extra.length} nouveau(x) favori(s). Les aperçus distants pourront être chargés.`)) return;
      favorites = [...extra, ...favorites];
      organization = next;
      folder = '';
      byId('library-query').value = byId('library-tag').value = '';
      storeOrganization();
      try { localStorage.setItem('mediagatherer_favorites', JSON.stringify(favorites)); }
      catch { showNotice('Stockage local saturé. Sauvegardez vos favoris avant de quitter.'); }
      syncExplorer();
      await loadCollection();
    } catch {
      showNotice('Import impossible. Choisissez une sauvegarde JSON valide de vos collections.');
    }
  };
  // Une entrée IndexedDB conserve le fichier (même partiel) avec son validateur HTTP.
  const MAX_COUNT = 100;
  const MAX_FILE = 32 * 1024 * 1024;
  const MAX_BYTES = 160 * 1024 * 1024;
  const states = { waiting: 'En attente', active: 'En cours', paused: 'En pause', ready: 'Prêt', error: 'Échec', cancelled: 'Annulé' };
  const controllers = new Map();
  let database;
  let queue = [];
  let started = false;
  const size = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} Mio` : `${Math.ceil(bytes / 1024)} Kio`;
  const used = () => queue.reduce((sum, item) => sum + item.received, 0);
  const stateIs = (...allowed) => item => allowed.includes(item.state);

  transferView.innerHTML = `<header class="library-head"><div><h2>Téléchargements</h2>
    <p>Préparez vos photos ici, puis enregistrez les fichiers séparément ou en ZIP.</p></div>
    <div class="library-actions">${action('queue-favorites', 'heart', 'Depuis les favoris')}
    ${action('queue-discover', 'image-plus', 'Depuis la galerie', true)}</div></header>
    <p id="transfer-warning" role="status" hidden></p>
    <div class="library-actions transfer-controls">${action('queue-pause', 'pause', 'Tout suspendre')}
      ${action('queue-resume', 'play', 'Tout reprendre')}${action('queue-retry','rotate-cw','Réessayer les échecs')}
      ${action('queue-zip','file-archive','Enregistrer en ZIP')}${action('queue-clean', 'trash-2', 'Nettoyer')}</div>
    <p id="transfer-summary" role="status"></p><div id="transfer-list"></div>
    <div class="library-empty" id="transfer-empty">${icon('download')}<h3>Aucun téléchargement</h3>
      <p>Ajoutez des photos depuis la galerie, les résultats ou vos collections.</p></div>
    <p class="library-footnote">Jusqu’à 100 photos et 160 Mio sur cet appareil, 32 Mio par photo. Gardez cet onglet ouvert pour poursuivre les transferts. Après une interruption, les sources qui ne prennent pas en charge les téléchargements partiels redémarrent à zéro.</p>`;
  const navCount = document.createElement('span');
  navCount.className = 'nav-count';
  byId('tab-downloads').append(navCount);

  function persistenceWarning() {
    const warning = byId('transfer-warning');
    warning.hidden = false;
    warning.textContent = 'Stockage indisponible ou saturé. Enregistrez les fichiers prêts avant de fermer cette page.';
  }

  function persistTransfer(item, remove = false) {
    if (!database) return;
    try {
      const transaction = database.transaction('jobs', 'readwrite');
      const jobs = transaction.objectStore('jobs');
      if (remove) jobs.delete(item.id);
      else jobs.put(item);
      transaction.onabort = persistenceWarning;
    } catch { persistenceWarning(); }
  }

  function restoreTransfers() {
    function finish(saved) {
      if (started) return;
      started = true;
      if (!saved) persistenceWarning();
      queue = (saved || []).sort((a, b) => a.order - b.order);
      for (const item of queue) {
        if (stateIs('active', 'waiting')(item)) item.state = 'paused';
        item.received = item.blob?.size || 0;
      }
      renderTransfers();
    }
    let request;
    try { request = indexedDB.open('mediagatherer-downloads', 1); }
    catch { finish(); return; }
    request.onupgradeneeded = () => request.result.createObjectStore('jobs', { keyPath: 'id' });
    request.onerror = request.onblocked = () => finish();
    request.onsuccess = () => {
      if (started) return request.result.close();
      database = request.result;
      const rows = database.transaction('jobs').objectStore('jobs').getAll();
      rows.onsuccess = () => finish(rows.result);
      rows.onerror = () => finish();
    };
  }

  function filename(item) {
    const name = item.title.replace(/[^\p{L}\p{N} _-]/gu, '_').slice(0, 90).trim() || 'photo';
    return name + '.' + item.type.split('/')[1].replace('jpeg', 'jpg');
  }

  function downloadError(status) {
    return ({ 413: 'Image supérieure à 32 Mio', 429: 'Limite de la source atteinte', 403: 'Accès refusé', 404: 'Image introuvable' })[status] || `Erreur HTTP ${status}`;
  }

  async function transfer(item) {
    const controller = new AbortController();
    controllers.set(item.id, controller);
    item.state = 'active';
    item.error = '';
    persistTransfer(item);
    const signal = controller.signal;
    let lastSaved = item.received;
    try {
      const url = mediaDownloadUrl(item.url);
      const offset = item.blob?.size || 0;
      const resume = offset > 0 && item.validator;
      const headers = resume ? { Range: `bytes=${offset}-`, 'If-Range': item.validator } : {};
      const response = await fetch(url, { signal, headers });
      signal.throwIfAborted();
      if (response.status === 416) {
        item.blob = null;
        item.received = 0;
        throw new Error('Partie indisponible. Réessayez depuis le début.');
      }
      if (!response.ok) throw new Error(downloadError(response.status));
      const etag = response.headers.get('etag');
      const validator = etag && !etag.startsWith('W/') ? etag : response.headers.get('last-modified');
      if (response.status === 206) {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range'));
        if (!resume || !range || +range[1] !== offset || +range[2] + 1 !== +range[3] || (validator && validator !== item.validator)) {
          item.blob = null;
          item.received = 0;
          throw new Error('Partie reçue incohérente. Réessayez.');
        }
        item.total = Number(range[3]);
      } else {
        item.blob = null;
        item.received = 0;
        lastSaved = 0;
        item.total = Number(response.headers.get('content-length')) || 0;
      }
      item.validator = validator || '';
      item.type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (item.type === 'application/octet-stream') {
        const extension = /\.(avif|gif|jpe?g|png|webp|bmp)$/i.exec(new URL(item.url).pathname)?.[1];
        if (extension) item.type = 'image/' + extension.toLowerCase();
      }
      if (!/^image\/(avif|gif|jpe?g|png|webp|bmp|tiff)$/.test(item.type)) throw new Error('Format d’image non pris en charge');
      if (item.total > MAX_FILE) throw new Error(downloadError(413));
      const reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        if (item.received + value.length > MAX_FILE) throw new Error(downloadError(413));
        if (used() + value.length > MAX_BYTES) throw new Error('Stockage plein. Nettoyez les fichiers terminés.');
        item.blob = new Blob(item.blob ? [item.blob, value] : [value], { type: item.type });
        item.received += value.length;
        if (item.received - lastSaved >= 2 * 1024 * 1024) {
          persistTransfer(item);
          lastSaved = item.received;
        }
        paintProgress(item);
      }
      if (!item.received || (item.total && item.received !== item.total)) throw new Error('Fichier incomplet');
      item.total = item.received;
      item.state = 'ready';
    } catch (error) {
      if (!signal.aborted) {
        controller.abort();
        item.state = 'error';
        item.error = error instanceof TypeError ? 'Transfert interrompu. Vérifiez la connexion.' : error.message;
      }
    } finally {
      if (controllers.get(item.id) === controller) {
        controllers.delete(item.id);
        persistTransfer(item);
        processQueue();
      }
    }
  }

  function processQueue() {
    for (const item of queue) {
      if (controllers.size >= 2) break;
      if (item.state === 'waiting') void transfer(item);
    }
    renderTransfers();
  }

  function changeState(items, state) {
    for (const item of items) {
      controllers.get(item.id)?.abort();
      controllers.delete(item.id);
      item.state = state;
      item.error = '';
      if (state === 'cancelled') {
        item.blob = null;
        item.received = item.total = 0;
      }
      persistTransfer(item, state === 'removed');
    }
    queue = queue.filter(item => item.state !== 'removed');
    processQueue();
  }
  function paintProgress(item) {
    const row = byId('transfer-' + item.id);
    if (!row) return;
    const bar = row.querySelector('progress');
    const info = row.querySelector('small');
    if (item.total) {
      bar.max = item.total;
      bar.value = item.received;
    } else if (item.state === 'active') bar.removeAttribute('value');
    else bar.value = 0;
    const percent = item.total ? ` / ${size(item.total)} · ${Math.floor(item.received * 100 / item.total)} %` : '';
    info.textContent = [states[item.state], item.error || (item.received || item.total ? size(item.received) + percent : '')].filter(Boolean).join(' · ');
  }

  function renderTransfers() {
    const ready = queue.filter(stateIs('ready'));
    const count = queue.filter(stateIs('waiting', 'active')).length;
    navCount.hidden = !count;
    navCount.textContent = count;
    byId('transfer-empty').hidden = !!queue.length;
    byId('queue-pause').disabled = !count;
    byId('queue-resume').disabled = !queue.some(stateIs('paused'));
    byId('queue-retry').disabled = !queue.some(stateIs('error'));
    byId('queue-clean').disabled = !queue.some(stateIs('ready', 'cancelled'));
    byId('queue-zip').disabled = !ready.length || !!archiving;
    byId('transfer-summary').textContent = queue.length ? `${ready.length} sur ${queue.length} prêts · ${size(used())} utilisés` : '';
    const button = (cmd, glyph, label) => `<button type="button" class="btn btn-secondary" data-cmd="${cmd}" title="${label}" aria-label="${label}">${icon(glyph)}</button>`;
    byId('transfer-list').innerHTML = queue.map(item => `<article class="transfer-row" id="transfer-${item.id}" data-state="${item.state}">
      ${icon(item.state === 'ready' ? 'circle-check' : item.state === 'error' ? 'circle-alert' : 'file-image')}
      <div><strong>${escapeHtml(item.title)}</strong><small></small>
        <progress aria-label="Progression · ${escapeHtml(item.title)}"></progress></div>
      <div class="library-actions">
      ${item.state === 'ready' ? button('save', 'download', 'Enregistrer la photo') : ''}
      ${stateIs('active', 'waiting')(item) ? button('paused', 'pause', 'Suspendre') : ''}
      ${item.state === 'paused' ? button('waiting', 'play', 'Reprendre') : ''}
      ${stateIs('cancelled', 'error')(item) ? button('waiting', 'rotate-cw', 'Réessayer') : ''}
      ${stateIs('ready', 'cancelled', 'error')(item) ? button('removed', 'trash-2', 'Retirer de la file') : button('cancelled', 'x', 'Annuler le téléchargement')}
      </div></article>`).join('');
    queue.forEach(paintProgress);
    lucide.createIcons();
  }

  let archiving = false;
  byId('queue-zip').onclick = async event => {
    const button = event.currentTarget;
    const label = button.innerHTML;
    const zip = new JSZip();
    queue.filter(stateIs('ready')).forEach((item, index) => zip.file(`${index + 1}_${filename(item)}`, item.blob));
    archiving = true;
    button.disabled = true;
    try {
      const file = await zip.generateAsync({ type: 'blob' }, info => { button.textContent = `Archive · ${Math.floor(info.percent)} %`; });
      saveAs(file, 'mediagatherer-photos.zip');
    } catch {
      showNotice('Archive impossible. Enregistrez les photos séparément.');
    } finally {
      button.innerHTML = label;
      archiving = false;
      renderTransfers();
    }
  };
  byId('transfer-list').onclick = event => {
    const button = event.target.closest('[data-cmd]');
    if (!button) return;
    const item = queue.find(item => 'transfer-' + item.id === button.closest('article').id);
    if (button.dataset.cmd === 'save') saveAs(item.blob, filename(item));
    else changeState([item], button.dataset.cmd);
  };
  byId('queue-pause').onclick = () => changeState(queue.filter(stateIs('active', 'waiting')), 'paused');
  byId('queue-resume').onclick = () => changeState(queue.filter(stateIs('paused')), 'waiting');
  byId('queue-retry').onclick = () => changeState(queue.filter(stateIs('error')), 'waiting');
  byId('queue-clean').onclick = () => {
    if (confirm('Retirer les fichiers prêts et annulés de la file ? Seules leurs copies dans ce navigateur seront supprimées.')) {
      changeState(queue.filter(stateIs('ready', 'cancelled')), 'removed');
    }
  };

  function pickDownloads(photos) {
    if (!started) return showNotice('Restauration des téléchargements en cours…');
    const known = new Set(queue.map(item => item.url));
    const choices = photos.filter(item => safeHttpUrl(item.url) && !known.has(item.url));
    if (!choices.length) return showNotice(photos.length ? 'Ces images sont déjà dans la file.' : 'Aucune photo à ajouter.');
    const capacity = MAX_COUNT - queue.length;
    if (!capacity) return showNotice('File complète. Nettoyez les fichiers terminés.');
    promptForm('Ajouter des photos', `<label class="picker-count"><input type="checkbox" id="download-all"> Tout sélectionner</label>
      <p>${capacity} places disponibles. Les fichiers déjà présents sont exclus.</p>
      <div class="download-picker">${choices.map((item, index) => `<label>
        <input type="checkbox" name="photos" value="${index}" ${index < capacity ? 'checked' : ''}>
        <img src="${escapeHtml(safeHttpUrl(item.thumbnail || item.url))}" referrerpolicy="no-referrer" loading="lazy" alt="">
        <span>${escapeHtml(titleOf(item))}</span></label>`).join('')}</div>`, 'Ajouter à la file', data => {
      const indexes = data.getAll('photos');
      if (!indexes.length || indexes.length > capacity) return `Sélectionnez entre 1 et ${capacity} photos.`;
      for (const index of indexes) {
        const image = choices[index];
        const item = { id: uid(), title: String(titleOf(image)), url: image.url,
          order: (queue.at(-1)?.order || 0) + 1, total: 0, received: 0, state: 'waiting' };
        queue.push(item);
        persistTransfer(item);
      }
      processQueue();
      byId('tab-downloads').click();
    });
    const checkboxes = [...dialog.querySelectorAll('input[name="photos"]')];
    const all = byId('download-all');
    const update = () => {
      const count = checkboxes.filter(input => input.checked).length;
      all.checked = count === checkboxes.length;
      all.indeterminate = count > 0 && !all.checked;
      const button = dialog.querySelector('[type=submit]');
      button.textContent = `Ajouter à la file (${count})`;
      button.disabled = !count || count > capacity;
    };
    all.onchange = () => checkboxes.forEach(input => { input.checked = all.checked; });
    dialog.onchange = update;
    dialog.addEventListener('close', () => { dialog.onchange = null; dialog.replaceChildren(); }, { once: true });
    update();
  }

  byId('queue-discover').onclick = () => pickDownloads(displayed);
  byId('queue-favorites').onclick = () => pickDownloads(favorites.filter(item => !isVideoMediaItem(item)));
  btnDownloadZip.insertAdjacentHTML('beforebegin', action('queue-results', 'list-plus', 'Ajouter à la file'));
  byId('queue-results').onclick = () => pickDownloads(filteredImages);
  window.syncLibrary = removedUrl => {
    byId('queue-results').hidden = !filteredImages.length;
    if (removedUrl) {
      delete organization.tags[removedUrl];
      organization.folders.forEach(group => { group.urls = group.urls.filter(url => url !== removedUrl); });
      storeOrganization();
    } else if (document.body.dataset.view === 'collections') renderLibrary();
  };
  renderTransfers();
  restoreTransfers();
  window.syncLibrary();
})();
