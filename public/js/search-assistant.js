(() => {
  const box = byId('query-suggestions');
  const mode = byId('semantic-mode');
  const status = byId('semantic-status');
  const input = byId('search-input');
  let active = -1;
  let worker, timer, task, generation = 0;
  let result = null;
  const enabled = () => mode.getAttribute('aria-pressed') === 'true';
  const intent = query => MediaIntent.interpret(query);
  function close() {
    active = -1;
    box.hidden = true;
    input.setAttribute('aria-expanded','false');
    input.removeAttribute('aria-activedescendant');
  }
  function message(text) {
    status.hidden = !text;
    status.textContent = text;
  }
  function hint() {
    if (!enabled()) return message('');
    const query = input.value.trim();
    message(query ? 'Mots-clés proposés aux sources · ' + intent(query).web : 'Décrivez une scène. Le modèle local classe les titres et descriptions. Premier chargement de 7,6 Mo.');
  }
  function choose(index) {
    const option = box.children[index];
    if (!option) return;
    input.value = option.firstChild.textContent;
    input.focus();
    close();
    hint();
    searchForm.requestSubmit();
  }
  function suggest() {
    close();
    hint();
    if (input.disabled || !input.value.trim()) return;
    const values = MediaIntent.suggest(input.value, searchHistory, mediaKindMode.value);
    box.replaceChildren(...values.map(({ label, reason }, index) => {
      const row = document.createElement('div');
      row.id = 'suggest-' + index;
      row.setAttribute('role','option');
      row.setAttribute('aria-selected','false');
      const title = document.createElement('span');
      title.textContent = label;
      const tag = document.createElement('small');
      tag.textContent = reason;
      row.append(title,tag);
      row.onmousedown = e => e.preventDefault();
      row.onclick = () => choose(index);
      return row;
    }));
    box.scrollTop = 0;
    box.hidden = !values.length;
    input.setAttribute('aria-expanded', String(Boolean(values.length)));
  }
  input.addEventListener('input', e => { if (!e.isComposing) suggest(); });
  input.addEventListener('compositionend', suggest);
  input.addEventListener('click', () => { if (box.hidden && input.value.trim()) suggest(); });
  input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) close(); }, 150));
  document.addEventListener('pointerdown', e => { if (!box.contains(e.target) && e.target !== input) close(); });
  searchForm.addEventListener('submit',close, true);
  input.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' && box.hidden) suggest();
    if (box.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(active); return; }
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    const length = box.children.length;
    active = e.key === 'ArrowDown' ? (active + 1) % length : (active <= 0 ? length - 1 : active - 1);
    [...box.children].forEach((el,i) => el.setAttribute('aria-selected', String(i === active)));
    const option = box.children[active];
    input.setAttribute('aria-activedescendant',option.id);
    option.scrollIntoView({ block: 'nearest' });
  });
  function reset() {
    generation++;
    clearTimeout(timer);
    result = task = null;
    if (!enabled()) { worker?.terminate(); worker = null; }
    hint();
  }
  function setMode(value) {
    mode.setAttribute('aria-pressed',String(value));
    reset();
  }
  mode.onclick = () => {
    setMode(!enabled());
    if (document.body.dataset.results) applyFilters();
    input.focus();
  };
  byId('back-discover').addEventListener('click',reset);
  const describe = row => [row.title,row.description,row.keywords,row.topics,row.creator].filter(Boolean).join(' ').slice(0,320);
  function matches(config) { return enabled() && !showingFavorites && config?.query && config.query === lastSearchConfig?.query && document.body.dataset.results; }
  function failed() {
    worker?.terminate();
    worker = null;
    if (enabled()) message('Modèle indisponible sur cet appareil. Les résultats restent accessibles par mots-clés.');
  }
  function receive({ data }) {
    if (!task || data.id !== generation || !matches(task.config)) return;
    if (data.error) return failed();
    const { config, rows } = task;
    result = { key: task.key, query: config.query, scores: new Map(rows.map((item, i) => [item.url, data.scores[i]])) };
    if (input.value.trim() === config.query) message('Classement IA local · ' + rows.length + ' descriptions comparées · ' + intent(config.query).web);
    matchedConfig = null;
    applyFilters();
  }
  function rank(config, images, videos) {
    if (!matches(config)) return;
    const rows = [...images, ...videos, ...collection];
    const key = JSON.stringify([config.query,...rows.map(item => item.url)]);
    if (result?.key !== key && task?.key !== key) {
      const id = ++generation;
      task = { config, key, rows };
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (generation !== id || !matches(config)) return;
        try {
          if (!worker) {
            worker = new Worker('/js/semantic-worker.js');
            worker.onmessage = receive;
            worker.onerror = failed;
          }
          message('Classement des descriptions sur cet appareil…');
          worker.postMessage({ id, query: intent(config.query).vector, rows: rows.map(describe) });
        } catch { failed(); }
      }, 120);
    }
    if (result?.query !== config.query || byId('sort-media').value !== 'default') return;
    const compare = (a,b) => (result.scores.get(b.url) ?? -1) - (result.scores.get(a.url) ?? -1);
    images.sort(compare);
    videos.sort(compare);
  }
  function local(config) {
    if (!matches(config) || result?.query !== config.query) return null;
    const score = item => result.scores.get(item.url) || 0;
    const best = Math.max(...collection.map(score));
    return collection.filter(item => score(item) >= Math.max(.41,best - .12)).sort((a,b) => score(b) - score(a)).slice(0,4);
  }
  window.MediaAssistant = { rank, local, setMode, enabled };
})();
