function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(value) {
  try {
    const u = new URL(String(value || '').trim());
    return ['http:', 'https:'].includes(u.protocol) ? u.href : '';
  } catch {
    return '';
  }
}

function renderGraphSvg(graph = {}) {
  const nodes = Array.isArray(graph.nodes) ? graph.nodes.slice(0, 36) : [];
  const edges = Array.isArray(graph.edges) ? graph.edges : [];
  if (!nodes.length) return '<p class="muted">Aucun nœud relationnel disponible.</p>';

  const width = 760;
  const height = 340;
  const cx = width / 2;
  const cy = height / 2;
  const colors = {
    person: '#38bdf8',
    alias: '#a78bfa',
    account: '#34d399',
    source: '#fbbf24',
    media: '#f472b6',
    query: '#94a3b8'
  };

  const positions = new Map();
  const centerNode = nodes.find(n => n.type === 'person') || nodes[0];
  positions.set(centerNode.id, { x: cx, y: cy });
  const others = nodes.filter(n => n.id !== centerNode.id);
  others.forEach((node, idx) => {
    const ring = idx < 12 ? 105 : 155;
    const count = idx < 12 ? Math.min(12, others.length) : Math.max(1, others.length - 12);
    const localIdx = idx < 12 ? idx : idx - 12;
    const angle = (localIdx / count) * Math.PI * 2 - Math.PI / 2;
    positions.set(node.id, {
      x: Math.round(cx + Math.cos(angle) * ring * 1.9),
      y: Math.round(cy + Math.sin(angle) * ring * 0.92)
    });
  });

  const edgeLines = edges.slice(0, 80).map(edge => {
    const a = positions.get(edge.source || edge.from);
    const b = positions.get(edge.target || edge.to);
    if (!a || !b) return '';
    return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#cbd5e1" stroke-width="1.2" opacity="0.7" />`;
  }).join('');

  const nodeCircles = nodes.map(node => {
    const pos = positions.get(node.id);
    if (!pos) return '';
    const fill = colors[node.type] || '#64748b';
    const radius = node.type === 'person' ? 16 : 8;
    const label = esc(String(node.label || node.id).slice(0, 24));
    return `<g><circle cx="${pos.x}" cy="${pos.y}" r="${radius}" fill="${fill}" stroke="#0f172a" stroke-width="1.2" /><text x="${pos.x}" y="${pos.y + radius + 12}" text-anchor="middle" font-size="10" fill="#1e293b">${label}</text></g>`;
  }).join('');

  return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="340" role="img" aria-label="Graphe relationnel public">${edgeLines}${nodeCircles}</svg>`;
}

function renderPersonReportHtml({ report = {}, graph = {}, timeline = [] } = {}) {
  const subject = report.subject || {};
  const stats = report.stats || {};
  const proofs = Array.isArray(report.proofs) ? report.proofs : [];
  const generatedAt = new Date().toISOString();
  const title = `Dossier public — ${subject.displayName || 'Personne publique'}`;

  const aliasChips = (subject.aliases || []).map(a => `<span class="chip">${esc(a.value || a)}</span>`).join('') || '<span class="muted">Aucun alias confirmé</span>';
  const accountRows = (subject.accounts || []).map(acc => {
    const href = safeHref(acc.url);
    return `<li><strong>${esc(acc.platform || 'plateforme')}</strong> : ${href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(href)}</a>` : esc(acc.username || '-')}</li>`;
  }).join('') || '<li class="muted">Aucun compte confirmé</li>';

  const sourceRows = (stats.sources || []).slice(0, 25).map(src => (
    `<tr><td>${esc(src.label || src.id)}</td><td>${Number(src.total || 0)}</td><td>${Number(src.validated || 0)}</td></tr>`
  )).join('') || '<tr><td colspan="3" class="muted">Aucune source enregistrée</td></tr>';

  const proofCards = proofs.slice(0, 40).map(p => {
    const mediaHref = safeHref(p.urls?.media || p.urls?.page);
    const thumbHref = safeHref(p.urls?.thumbnail || p.urls?.media);
    const imgMarkup = p.type === 'image' && thumbHref
      ? `<img src="${esc(thumbHref)}" alt="${esc(p.title || 'Média')}" loading="lazy" referrerpolicy="no-referrer">`
      : `<div class="thumb-placeholder">${esc(p.type || 'média')}</div>`;
    return `<article class="proof-card">
      <div class="thumb">${imgMarkup}</div>
      <div class="proof-body">
        <div class="proof-title">${esc(p.title || 'Sans titre')}</div>
        <div class="proof-meta">${esc(p.source || 'source')} · score ${Number(p.personScore || 0)} · ${esc(p.validationStatus || '')}</div>
        ${mediaHref ? `<a class="proof-link" href="${esc(mediaHref)}" target="_blank" rel="noopener noreferrer">Ouvrir la source publique</a>` : ''}
      </div>
    </article>`;
  }).join('') || '<p class="muted">Aucun média validé dans ce dossier.</p>';

  const timelineItems = (Array.isArray(timeline) ? timeline : []).slice(0, 30).map(ev => (
    `<li><span class="time">${esc(String(ev.timestamp || ev.date || '').slice(0, 19).replace('T', ' '))}</span> <strong>${esc(ev.type || 'événement')}</strong> — ${esc(ev.summary || ev.title || ev.label || '')}</li>`
  )).join('') || '<li class="muted">Aucun événement enregistré.</li>';

  return `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(title)}</title>
  <style>
    :root { color-scheme: light; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    body { margin: 0; padding: 24px; background: #f8fafc; color: #0f172a; line-height: 1.5; }
    .container { max-width: 960px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 28px; box-shadow: 0 4px 16px rgba(15,23,42,.05); }
    header { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; border-bottom: 2px solid #e2e8f0; padding-bottom: 16px; margin-bottom: 20px; }
    h1 { margin: 0 0 6px; font-size: 1.55rem; }
    h2 { margin: 24px 0 10px; font-size: 1.15rem; border-left: 4px solid #0284c7; padding-left: 10px; }
    .badge { display: inline-block; padding: 3px 9px; border-radius: 999px; font-size: 0.78rem; background: #e0f2fe; color: #0369a1; font-weight: 600; }
    .muted { color: #64748b; font-size: 0.9rem; }
    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin: 16px 0; }
    .kpi { background: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; }
    .kpi-value { font-size: 1.4rem; font-weight: 700; color: #0f172a; }
    .kpi-label { font-size: 0.8rem; color: #475569; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip { background: #ede9fe; color: #5b21b6; padding: 3px 10px; border-radius: 999px; font-size: 0.82rem; }
    table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 8px 10px; text-align: left; }
    th { background: #f8fafc; font-weight: 600; }
    .proof-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 12px; }
    .proof-card { border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden; break-inside: avoid; }
    .thumb { height: 130px; background: #f1f5f9; display: flex; align-items: center; justify-content: center; overflow: hidden; }
    .thumb img { width: 100%; height: 100%; object-fit: cover; }
    .thumb-placeholder { font-size: 0.82rem; color: #64748b; text-transform: uppercase; }
    .proof-body { padding: 10px; }
    .proof-title { font-size: 0.88rem; font-weight: 600; margin-bottom: 4px; }
    .proof-meta { font-size: 0.78rem; color: #475569; margin-bottom: 6px; }
    .proof-link { font-size: 0.78rem; color: #0284c7; text-decoration: none; }
    .timeline { list-style: none; padding: 0; margin: 0; }
    .timeline li { padding: 6px 0; border-bottom: 1px dashed #e2e8f0; font-size: 0.88rem; }
    .time { font-family: monospace; color: #64748b; margin-right: 8px; }
    .print-btn { background: #0284c7; color: #fff; border: 0; border-radius: 8px; padding: 8px 14px; cursor: pointer; font-weight: 600; }
    @media print {
      body { background: #fff; padding: 0; }
      .container { border: 0; box-shadow: none; padding: 0; }
      .print-btn { display: none; }
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div>
        <h1>${esc(subject.displayName || 'Personne publique')}</h1>
        <span class="badge">${esc(subject.type || 'public_figure')} · Données publiques uniquement</span>
        <div class="muted" style="margin-top:6px;">Généré par MediaGatherer le ${esc(generatedAt.slice(0, 19).replace('T', ' '))} UTC</div>
      </div>
      <button class="print-btn" onclick="window.print()">Imprimer / PDF</button>
    </header>

    <section class="kpis">
      <div class="kpi"><div class="kpi-value">${Number(stats.media?.validated || 0)}</div><div class="kpi-label">Médias validés / ${Number(stats.media?.total || 0)}</div></div>
      <div class="kpi"><div class="kpi-value">${Number(stats.accounts?.confirmed || 0)}</div><div class="kpi-label">Comptes confirmés</div></div>
      <div class="kpi"><div class="kpi-value">${Number(stats.aliases?.confirmed || 0)}</div><div class="kpi-label">Alias confirmés</div></div>
      <div class="kpi"><div class="kpi-value">${Number(stats.searches?.runs || 0)}</div><div class="kpi-label">Recherches exécutées</div></div>
    </section>

    <h2>Alias & Comptes publics confirmés</h2>
    <div class="chips" style="margin-bottom:10px;">${aliasChips}</div>
    <ul>${accountRows}</ul>

    <h2>Graphe relationnel</h2>
    ${renderGraphSvg(graph)}

    <h2>Répartition par source</h2>
    <table>
      <thead><tr><th>Source</th><th>Total médias</th><th>Validés</th></tr></thead>
      <tbody>${sourceRows}</tbody>
    </table>

    <h2>Galerie de preuves validées (${proofs.length})</h2>
    <div class="proof-grid">${proofCards}</div>

    <h2>Chronologie publique</h2>
    <ul class="timeline">${timelineItems}</ul>
  </div>
</body>
</html>`;
}

module.exports = {
  renderPersonReportHtml
};
