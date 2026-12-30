(() => {
  const panel = byId('health-panel');
  const start = byId('health-audit');
  const output = byId('health-summary');
  const rows = byId('health-rows');
  const progress = byId('health-progress');
  const stats = new Map();
  let active, visible = [], note = '';
  const locked = source => source.authRequired && !source.configured;
  const allowed = source => !locked(source) && (!source.nsfw || (!safeSearchToggle.checked && adultConfirmedToggle.checked));
  const pct = number => number == null ? '—' : number + ' %';
  const labels = {
    operational: 'Disponible', healthy: 'Disponible', empty: 'Aucun résultat', degraded: 'Dégradée',
    configuration_required: 'À configurer', request_failed: 'Échec', access_blocked: 'Accès refusé',
    rate_limited: 'Quota atteint', untested: 'Non testée', safe_search_blocked: 'SafeSearch', skipped: 'Ignorée'
  };
  function values(source) {
    const info = stats.get(source.id) || {};
    return [source.label, locked(source) ? 'À configurer' : labels[info.state || 'untested'] || 'Échec',
      info.calls || 0, pct(info.successRate), pct(info.hitRate), info.avgMs == null ? '—' : info.avgMs + ' ms'];
  }
  const titles = ['Source','Dernier test','Essais','Réponses','Médias','Délai moyen'];
  function render() {
    if (!panel.open) return;
    const available = visible.filter(allowed);
    const tested = visible.filter(s => stats.get(s.id)?.calls);
    const total = field => tested.reduce((n, s) => n + (stats.get(s.id)[field] || 0), 0);
    const calls = total('calls');
    const text = calls ? ' · ' + Math.round(100 * total('successes') / calls) + ' % de réponses sur ' + calls + ' essais' : '';
    output.textContent = [note, tested.length + '/' + visible.length + ' testées' + text].filter(Boolean).join(' · ');
    start.disabled = !available.length && !active;
    start.textContent = active ? 'Arrêter le test' : 'Tester les sources visibles (' + available.length + ')';
    const list = [...visible].sort((a,b) => (stats.get(b.id)?.lastCheckedAt || '').localeCompare(stats.get(a.id)?.lastCheckedAt || ''));
    const table = document.createElement('table');
    function row(fields, header = false) {
      const tr = table.insertRow();
      fields.forEach(value => {
        const cell = document.createElement(header ? 'th' : 'td');
        cell.textContent = value;
        tr.append(cell);
      });
      return tr;
    }
    row(titles, true);
    for (const source of list) {
      const tr = row(values(source));
      const info = stats.get(source.id);
      if (info?.lastCheckedAt) tr.title = new Date(info.lastCheckedAt).toLocaleString('fr-FR');
    }
    rows.replaceChildren(table);
  }
  byId('health-export').onclick = () => {
    const field = value => '"' + String(value).replaceAll('"','""') + '"';
    const csv = [[...titles,'Horodatage'], ...visible.map(s => [...values(s),stats.get(s.id)?.lastCheckedAt || ''])]
      .map(row => row.map(field).join(';')).join('\r\n');
    saveAs(new Blob(['\uFEFF',csv], { type: 'text/csv;charset=utf-8' }), 'fiabilite-sources.csv');
  };
  function stop() { active?.abort(); }
  start.onclick = async () => {
    if (active) return stop();
    const queue = visible.filter(allowed);
    active = new AbortController();
    const { signal } = active;
    progress.max = queue.length;
    progress.value = 0;
    progress.hidden = false;
    note = '';
    render();
    let failures = 0;
    try {
      for (const source of queue) {
        if (signal.aborted) break;
        if (!allowed(source)) continue;
        output.textContent = 'Test ' + (progress.value + 1) + '/' + queue.length + ' · ' + source.label;
        updateSourceStatusDot(source.id,'loading');
        try {
          const suffix = source.nsfw ? '?safe=false&adultConfirmed=true' : '';
          const response = await fetch('/api/sources/' + encodeURIComponent(source.id) + '/test' + suffix, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(45000)])
          });
          if (response.status === 429) { note = 'Quota de tests atteint'; updateSourceStatusDot(source.id,'warning'); break; }
          const data = await response.json();
          const info = data.status || {};
          const found = info.imagesCount + info.videosCount > 0;
          const state = !info.success ? (info.zeroReason || 'request_failed') : !found ? 'empty' : info.fallbackUsed ? 'degraded' : 'operational';
          stats.set(source.id, { ...data.runtime, state, lastCheckedAt: new Date().toISOString() });
          updateSourceStatusDot(source.id,!info.success ? 'error' : found ? 'success' : 'warning');
        } catch {
          updateSourceStatusDot(source.id,signal.aborted ? 'idle' : 'error');
          if (signal.aborted) break;
          failures++;
        }
        progress.value++;
        render();
        await new Promise(resolve => setTimeout(resolve, 600));
      }
    } finally {
      if (signal.aborted) note = 'Test interrompu';
      else if (!note) note = failures ? failures + ' tests sans réponse du serveur' : 'Test terminé';
      active = null;
      progress.hidden = true;
      render();
      await refreshSourceHealthBadges();
    }
  };
  panel.ontoggle = () => {
    if (!panel.open) return stop();
    updateSourceDrawerCounts();
    void refreshSourceHealthBadges();
  };
  window.sourceChecks = {
    show(sources) {
      if (active && (visible.length !== sources.length || visible.some((s, i) => sources[i]?.id !== s.id))) stop();
      visible = sources;
      render();
    },
    update(data) {
      for (const [id, info] of Object.entries(data)) stats.set(id,info);
      render();
    },
    stop
  };
})();
