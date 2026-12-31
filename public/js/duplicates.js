/* Local visual matching: multiscale binary features, geometric consensus and pixel verification. */
(function (scope) {
  'use strict';
  function createEngine() {
    const pairs = [];
    let seed = 0x5f3759df;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 0) / 4294967296; };
    for (let i = 0; i < 256; i++) pairs.push(Array.from({ length: 4 }, () => Math.round((random() + random() - 1) * 14)));
    const cosines = Array.from({ length: 8 }, (_, k) => Float32Array.from({ length: 32 }, (_, x) => Math.cos(Math.PI * (x + .5) * k / 32)));
    function popcount(value) { value -= (value >>> 1) & 0x55555555; value = (value & 0x33333333) + ((value >>> 2) & 0x33333333); return (((value + (value >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; }
    function distance(a, b) { let total = 0; for (let i = 0; i < a.length; i++) total += popcount(a[i] ^ b[i]); return total; }
    function sample(data, width, height, x, y, channels = 1, channel = 0) {
      x = Math.max(0, Math.min(width - 1, x)); y = Math.max(0, Math.min(height - 1, y));
      const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1), fx = x - x0, fy = y - y0;
      return (data[(y0 * width + x0) * channels + channel] * (1 - fx) + data[(y0 * width + x1) * channels + channel] * fx) * (1 - fy)
        + (data[(y1 * width + x0) * channels + channel] * (1 - fx) + data[(y1 * width + x1) * channels + channel] * fx) * fy;
    }
    function resize(data, width, height, targetWidth, targetHeight, channels = 1) {
      const output = new Float32Array(targetWidth * targetHeight * channels);
      for (let y = 0; y < targetHeight; y++) for (let x = 0; x < targetWidth; x++) for (let c = 0; c < channels; c++) output[(y * targetWidth + x) * channels + c] = sample(data, width, height, (x + .5) * width / targetWidth - .5, (y + .5) * height / targetHeight - .5, channels, c);
      return output;
    }
    function blur(data, width, height, channels = 1) {
      const output = new Float32Array(data.length);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < channels; c++) {
        let sum = 0, weight = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const w = (dx ? 1 : 2) * (dy ? 1 : 2); sum += data[(Math.max(0, Math.min(height - 1, y + dy)) * width + Math.max(0, Math.min(width - 1, x + dx))) * channels + c] * w; weight += w; }
        output[(y * width + x) * channels + c] = sum / weight;
      }
      return output;
    }
    function corners(gray, width, height, scale) {
      const dx = new Float32Array(gray.length), dy = new Float32Array(gray.length);
      for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) { const p = y * width + x; dx[p] = gray[p + 1] - gray[p - 1]; dy[p] = gray[p + width] - gray[p - width]; }
      const candidates = [];
      for (let y = 17; y < height - 17; y += 2) for (let x = 17; x < width - 17; x += 2) {
        let xx = 0, yy = 0, xy = 0;
        for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const p = (y + j) * width + x + i; xx += dx[p] * dx[p]; yy += dy[p] * dy[p]; xy += dx[p] * dy[p]; }
        const score = xx * yy - xy * xy - .04 * (xx + yy) ** 2;
        if (score > 100000) candidates.push({ x, y, score });
      }
      candidates.sort((a, b) => b.score - a.score);
      const mask = new Uint8Array(gray.length), cells = new Uint8Array(16), features = [];
      for (const point of candidates) {
        const cell = Math.min(3, Math.floor(point.y / height * 4)) * 4 + Math.min(3, Math.floor(point.x / width * 4));
        if (mask[point.y * width + point.x] || cells[cell] >= 6) continue;
        const bits = new Uint32Array(8);
        pairs.forEach((pair, i) => { if (gray[(point.y + pair[1]) * width + point.x + pair[0]] > gray[(point.y + pair[3]) * width + point.x + pair[2]]) bits[i >>> 5] |= 1 << (i & 31); });
        features.push({ x: (point.x + .5) / width, y: (point.y + .5) / height, bits, scale });
        cells[cell]++;
        for (let y = point.y - 6; y <= point.y + 6; y++) for (let x = point.x - 6; x <= point.x + 6; x++) mask[y * width + x] = 1;
        if (features.length >= 64) break;
      }
      return features;
    }
    function describe(image) {
      const { width, height } = image;
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 8 || height < 8 || width * height > 400000 || image.data?.length !== width * height * 4) throw new Error('Image non analysable');
      const gray = new Float32Array(width * height), rgb = new Float32Array(width * height * 3);
      for (let i = 0; i < gray.length; i++) { const alpha = image.data[i * 4 + 3] / 255; for (let c = 0; c < 3; c++) rgb[i * 3 + c] = image.data[i * 4 + c] * alpha + 255 * (1 - alpha); gray[i] = rgb[i * 3] * .299 + rgb[i * 3 + 1] * .587 + rgb[i * 3 + 2] * .114; }
      const tiny = resize(gray, width, height, 32, 32), horizontal = new Float32Array(32 * 8), coefficients = [];
      for (let y = 0; y < 32; y++) for (let k = 0; k < 8; k++) { let sum = 0; for (let x = 0; x < 32; x++) sum += tiny[y * 32 + x] * cosines[k][x]; horizontal[y * 8 + k] = sum; }
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { let sum = 0; for (let j = 0; j < 32; j++) sum += horizontal[j * 8 + x] * cosines[y][j]; coefficients.push(sum); }
      const median = coefficients.slice(1).sort((a, b) => a - b)[31], hash = new Uint32Array(2);
      for (let i = 1; i < 64; i++) if (coefficients[i] > median) hash[i >>> 5] |= 1 << (i & 31);
      const features = [];
      for (const scale of [1, .8, .64, .512]) {
        const w = Math.round(width * scale), h = Math.round(height * scale);
        if (Math.min(w, h) < 44) break;
        features.push(...corners(blur(resize(gray, width, height, w, h), w, h), w, h, scale));
      }
      return { hash, features, sample: blur(resize(rgb, width, height, 64, 64, 3), 64, 64, 3), aspect: width / height };
    }
    function featureIndex(features) {
      const index = new Map();
      features.forEach((feature, i) => { for (let band = 0; band < 8; band++) { const key = band * 4096 + (feature.bits[band] & 4095); if (!index.has(key)) index.set(key, []); index.get(key).push(i); } });
      return index;
    }
    function matches(a, b) {
      const index = featureIndex(b.features), claims = new Map();
      a.features.forEach(point => {
        const candidates = new Set();
        for (let band = 0; band < 8; band++) for (const i of index.get(band * 4096 + (point.bits[band] & 4095)) || []) candidates.add(i);
        let best = 257, second = 257, chosen = -1;
        for (const i of candidates) { const d = distance(point.bits, b.features[i].bits); if (d < best) { second = best; best = d; chosen = i; } else if (d < second) second = d; }
        if (best > 76 || (best >= second * .88 && best > 30)) return;
        if (!claims.has(chosen) || claims.get(chosen).distance > best) claims.set(chosen, { a: point, b: b.features[chosen], distance: best });
      });
      return [...claims.values()].sort((a, b) => a.distance - b.distance);
    }
    function inliers(rows, model) {
      const output = [];
      for (const row of rows) {
        if (Math.abs(model.sx * row.a.x + model.tx - row.b.x) > .022 || Math.abs(model.sy * row.a.y + model.ty - row.b.y) > .022) continue;
        if (output.some(other => (Math.hypot(row.a.x - other.a.x, row.a.y - other.a.y) < .025 || Math.hypot(row.b.x - other.b.x, row.b.y - other.b.y) < .025))) continue;
        output.push(row);
      }
      return output;
    }
    function fit(rows) {
      const model = {};
      for (const [axis, scale, translate] of [['x', 'sx', 'tx'], ['y', 'sy', 'ty']]) {
        let a = 0, b = 0, aa = 0, ab = 0;
        for (const row of rows) { a += row.a[axis]; b += row.b[axis]; aa += row.a[axis] ** 2; ab += row.a[axis] * row.b[axis]; }
        const variance = rows.length * aa - a * a;
        if (variance < .001) return null;
        model[scale] = (rows.length * ab - a * b) / variance; model[translate] = (b - model[scale] * a) / rows.length;
      }
      return model;
    }
    function coverage(rows, side) {
      const xs = rows.map(row => row[side].x), ys = rows.map(row => row[side].y);
      return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
    }
    function verify(a, b, model) {
      const left = Math.max(0, -model.tx / model.sx), right = Math.min(1, (1 - model.tx) / model.sx), top = Math.max(0, -model.ty / model.sy), bottom = Math.min(1, (1 - model.ty) / model.sy);
      const overlap = Math.max(0, right - left) * Math.max(0, bottom - top);
      if (overlap < .12 || overlap * model.sx * model.sy < .12) return { correlation: 0, error: 1 };
      let sumA = 0, sumB = 0, aa = 0, bb = 0, ab = 0, error = 0, bad = 0, count = 0;
      for (let y = 0; y < 24; y++) for (let x = 0; x < 24; x++) {
        const ax = left + (x + .5) / 24 * (right - left), ay = top + (y + .5) / 24 * (bottom - top);
        let ga = 0, gb = 0, pixelError = 0;
        for (let c = 0; c < 3; c++) { const pa = sample(a.sample, 64, 64, ax * 64 - .5, ay * 64 - .5, 3, c), pb = sample(b.sample, 64, 64, (model.sx * ax + model.tx) * 64 - .5, (model.sy * ay + model.ty) * 64 - .5, 3, c); pixelError += Math.abs(pa - pb) / (3 * 255); const weight = [.299, .587, .114][c]; ga += pa * weight; gb += pb * weight; }
        error += pixelError; if (pixelError > .12) bad++;
        sumA += ga; sumB += gb; aa += ga * ga; bb += gb * gb; ab += ga * gb; count++;
      }
      const varianceA = aa - sumA * sumA / count, varianceB = bb - sumB * sumB / count;
      const correlation = varianceA < 1 || varianceB < 1 ? (error / count < .006 ? 1 : 0) : (ab - sumA * sumB / count) / Math.sqrt(varianceA * varianceB);
      return { correlation, error: error / count, badFraction: bad / count, overlap };
    }
    function compare(a, b, reverse = true) {
      const miss = result => reverse ? compare(b, a, false) : result;
      const hashDistance = distance(a.hash, b.hash);
      if (hashDistance <= 9 && Math.abs(Math.log(a.aspect / b.aspect)) < .035) {
        const pixels = verify(a, b, { sx: 1, sy: 1, tx: 0, ty: 0 });
        if (pixels.correlation >= .965 && pixels.error <= .055 && pixels.badFraction <= .08) return { matched: true, kind: 'recompression', confidence: .99 - hashDistance / 640, hashDistance, ...pixels };
      }
      const rows = matches(a, b);
      if (rows.length < 6) return miss({ matched: false, hashDistance, matches: rows.length });
      let best = [], model = null, trials = 0;
      const limit = Math.min(rows.length, 45);
      for (let i = 0; i < limit; i++) for (let j = i + 1; j < limit && trials < 700; j++) {
        if (Math.abs(rows[i].a.x - rows[j].a.x) < .06 || Math.abs(rows[i].a.y - rows[j].a.y) < .06) continue;
        trials++;
        const candidate = fit([rows[i], rows[j]]);
        if (!candidate || candidate.sx < .2 || candidate.sy < .2 || candidate.sx > 5 || candidate.sy > 5) continue;
        const consistent = inliers(rows, candidate);
        if (consistent.length > best.length) { best = consistent; model = candidate; }
      }
      if (best.length < 6 || best.length / rows.length < .2 || Math.min(coverage(best, 'a'), coverage(best, 'b')) < .015 || Math.max(coverage(best, 'a'), coverage(best, 'b')) < .14) return miss({ matched: false, hashDistance, matches: rows.length, inliers: best.length });
      model = fit(best) || model;
      const pixels = verify(a, b, model);
      const matched = pixels.correlation >= .87 && pixels.error <= .1 && pixels.badFraction <= .12;
      const result = { matched, kind: 'crop', confidence: matched ? Math.min(.99, .87 + best.length / 300 + pixels.correlation / 50) : 0, hashDistance, matches: rows.length, inliers: best.length, model, ...pixels };
      return matched ? result : miss(result);
    }
    function group(entries) {
      const ids = entries.map(entry => entry.id), parent = ids.map((_, i) => i), evidence = [];
      const find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
      const candidates = new Set(), buckets = new Map();
      const add = (a, b) => { if (a !== b) candidates.add(Math.min(a, b) * entries.length + Math.max(a, b)); };
      entries.forEach((entry, i) => {
        const keys = new Set();
        for (const feature of entry.descriptor.features) for (let band = 0; band < 8; band++) keys.add(band * 4096 + (feature.bits[band] & 4095));
        const votes = new Map();
        for (const key of keys) { const bucket = buckets.get(key) || []; if (bucket.length < 40) for (const other of bucket) votes.set(other, (votes.get(other) || 0) + 1); bucket.push(i); buckets.set(key, bucket); }
        [...votes].sort((a, b) => b[1] - a[1]).slice(0, 20).forEach(([other, count]) => { if (count >= 2) add(i, other); });
        for (let j = 0; j < i; j++) if (entries.length <= 16 || distance(entry.descriptor.hash, entries[j].descriptor.hash) <= 9) add(i, j);
      });
      for (const pair of candidates) {
        const a = Math.floor(pair / entries.length), b = pair % entries.length;
        if (find(a) === find(b)) continue;
        const match = compare(entries[a].descriptor, entries[b].descriptor);
        if (match.matched) { parent[find(b)] = find(a); evidence.push({ a: ids[a], b: ids[b], kind: match.kind, confidence: match.confidence }); }
      }
      const groups = new Map();
      ids.forEach((id, i) => { const root = find(i); if (!groups.has(root)) groups.set(root, []); groups.get(root).push(id); });
      return { groups: [...groups.values()].filter(group => group.length > 1), evidence, comparisons: candidates.size };
    }
    return { describe, compare, group };
  }
  const engine = createEngine();
  if (typeof module !== 'undefined' && module.exports) { module.exports = engine; return; }
  if (typeof document === 'undefined') {
    const records = new Map();
    scope.onmessage = event => {
      const { request, type, id, image, ids } = event.data;
      try {
        if (type === 'describe') { records.set(id, engine.describe({ ...image, data: new Uint8ClampedArray(image.data) })); scope.postMessage({ request, result: true }); }
        else if (type === 'group') { const entries = ids.filter(id => records.has(id)).map(id => ({ id, descriptor: records.get(id) })); scope.postMessage({ request, result: engine.group(entries) }); }
        else if (type === 'retain') { const keep = new Set(ids); for (const key of records.keys()) if (!keep.has(key)) records.delete(key); scope.postMessage({ request, result: true }); }
      } catch (error) { scope.postMessage({ request, error: error.message }); }
    };
    return;
  }
  const scriptUrl = document.currentScript?.src || new URL('js/duplicates.js', location.href).href;
  const state = { groups: [], evidence: [], enabled: true, restored: new Set(), leaders: new Map(), loaded: new Map(), fallback: new Map(), items: [], generation: 0, signature: '', limit: 240, progress: 0, busy: false, failed: 0, modalIndex: 0 };
  const pending = new Map();
  let worker = null, sequence = 0, timer, controller, toolbar, dialog, lastTrigger;
  try {
    worker = new Worker(scriptUrl);
    worker.onmessage = event => { const task = pending.get(event.data.request); if (!task) return; pending.delete(event.data.request); event.data.error ? task.reject(new Error(event.data.error)) : task.resolve(event.data.result); };
    worker.onerror = event => { event.preventDefault(); for (const task of pending.values()) task.reject(new Error('Analyse en arrière-plan indisponible')); pending.clear(); worker?.terminate(); worker = null; state.loaded.clear(); state.signature = ''; setTimeout(refresh, 0); };
  } catch { worker = null; }
  function call(type, data) {
    if (worker) return new Promise((resolve, reject) => { const request = ++sequence; pending.set(request, { resolve, reject }); const transfer = type === 'describe' ? [data.image.data] : []; worker.postMessage({ request, type, ...data }, transfer); });
    return new Promise((resolve, reject) => setTimeout(() => { try {
      if (type === 'describe') { state.fallback.set(data.id, engine.describe({ ...data.image, data: new Uint8ClampedArray(data.image.data) })); resolve(true); }
      else if (type === 'retain') { for (const id of state.fallback.keys()) if (!data.ids.includes(id)) state.fallback.delete(id); resolve(true); }
      else resolve(engine.group(data.ids.filter(id => state.fallback.has(id)).map(id => ({ id, descriptor: state.fallback.get(id) }))));
    } catch (error) { reject(error); } }, 0));
  }
  function idOf(item) { return String(item?.url || item?.thumbnail || item?.link || ''); }
  function safeImage(value) {
    try { const url = new URL(String(value || ''), location.href); return ['http:', 'https:'].includes(url.protocol) || (url.protocol === 'blob:' && url.origin === location.origin) || /^data:image\/(?:png|jpeg|webp);base64,/i.test(url.href) ? url.href : ''; } catch { return ''; }
  }
  function imageRoute(value) {
    const url = new URL(value, location.href);
    return url.origin === location.origin || url.protocol === 'blob:' || url.protocol === 'data:' ? url.href : `${typeof API_BASE === 'string' ? API_BASE : ''}/api/proxy?url=${encodeURIComponent(url.href)}`;
  }
  function icon(name) { return `<i data-lucide="${name}" aria-hidden="true"></i>`; }
  function html(text) { return String(text ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])); }
  function preserve(items) {
    const exact = new Map();
    for (const item of items || []) {
      if (!item) continue;
      const id = idOf(item); if (!id) continue;
      const previous = exact.get(id);
      if (!previous) { exact.set(id, item); continue; }
      const rank = media => (Number(media.width) || 0) * (Number(media.height) || 0) + (media.originalConfirmed ? 50000000 : 0);
      const best = rank(item) > rank(previous) ? item : previous;
      exact.set(id, { ...best, alsoFoundOn: [...new Set([previous.sourceId || previous.source, ...(previous.alsoFoundOn || []), item.sourceId || item.source, ...(item.alsoFoundOn || [])].filter(Boolean))] });
    }
    return [...exact.values()];
  }
  function visibleItems() { try { return typeof filteredImages !== 'undefined' && Array.isArray(filteredImages) ? filteredImages : []; } catch { return []; } }
  function groupKey(group) { return [...group].sort().join('\n'); }
  function activeGroups() {
    const present = new Set(state.items.map(idOf));
    return state.groups.map(group => group.filter(id => present.has(id))).filter(group => group.length > 1 && !state.restored.has(groupKey(group)));
  }
  function leader(group) {
    const key = groupKey(group), selected = state.leaders.get(key);
    if (selected && group.includes(selected)) return selected;
    const lookup = new Map(state.items.map(item => [idOf(item), item]));
    return [...group].sort((a, b) => {
      const rank = id => { const item = lookup.get(id) || {}, natural = state.loaded.get(id); return (Number(item.width) || natural?.width || 0) * (Number(item.height) || natural?.height || 0) + (item.originalConfirmed || item.qualityState === 'original_confirmed' ? 100000000 : 0) - (item.qualityState === 'thumbnail_only' ? 10000000 : 0); };
      return rank(b) - rank(a);
    })[0];
  }
  function mount() {
    if (toolbar?.isConnected) return true;
    const grid = document.getElementById('images-grid'); if (!grid) return false;
    toolbar = document.createElement('section'); toolbar.className = 'duplicates-toolbar'; toolbar.setAttribute('aria-label', 'Doublons visuels');
    toolbar.innerHTML = `<div class="duplicates-summary">${icon('scan-eye')}<div><strong>Doublons visuels</strong><p id="duplicates-status" role="status" aria-live="polite" aria-atomic="true">Analyse locale des photos</p></div></div><div class="duplicates-actions"><label><input id="duplicates-toggle" type="checkbox" checked><span>Regrouper</span></label><button type="button" id="duplicates-browse">Voir les variantes</button><button type="button" id="duplicates-more" hidden>Analyser la suite</button><button type="button" id="duplicates-retry" hidden>Réessayer</button></div>`;
    const region = grid.closest('.images-zone'); (region || grid.parentNode).insertBefore(toolbar, region?.querySelector('.zone-content-scroll') || grid);
    new MutationObserver(refresh).observe(grid, { childList: true });
    toolbar.querySelector('#duplicates-toggle').addEventListener('change', event => { state.enabled = event.target.checked; apply(); });
    toolbar.querySelector('#duplicates-browse').addEventListener('click', event => openGroup(0, event.currentTarget));
    toolbar.querySelector('#duplicates-more').addEventListener('click', () => { state.limit += 240; state.signature = ''; refresh(); });
    toolbar.querySelector('#duplicates-retry').addEventListener('click', () => { for (const [id, row] of state.loaded) if (!row.ok) state.loaded.delete(id); state.signature = ''; refresh(); });
    dialog = document.createElement('dialog'); dialog.className = 'duplicates-dialog'; dialog.setAttribute('aria-labelledby', 'duplicates-title'); document.body.appendChild(dialog);
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => {
      const fallback = toolbar.querySelector('#duplicates-browse');
      if (lastTrigger?.isConnected) lastTrigger.focus();
      else (fallback.disabled ? toolbar.querySelector('#duplicates-toggle') : fallback).focus();
    });
    scope.lucide?.createIcons(); return true;
  }
  function apply() {
    if (!mount()) return;
    const grid = document.getElementById('images-grid'), cards = [...grid.querySelectorAll(':scope > .media-card')], lookup = new Map(state.items.map((item, index) => [idOf(item), { item, card: cards[index] }]));
    cards.forEach(card => { card.removeAttribute('data-duplicate-hidden'); card.querySelectorAll('.duplicates-variants').forEach(button => button.remove()); });
    const groups = activeGroups();
    let hidden = 0;
    groups.forEach((group, index) => {
      const winner = leader(group), card = lookup.get(winner)?.card;
      if (state.enabled) for (const id of group) if (id !== winner && lookup.get(id)?.card) { lookup.get(id).card.setAttribute('data-duplicate-hidden', ''); hidden++; }
      if (card) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'duplicates-variants'; button.innerHTML = `${icon('layers')}<span>${group.length} variantes</span>`; button.setAttribute('aria-label', `Consulter les ${group.length} variantes de ${lookup.get(winner).item.title || 'cette photo'}`);
        button.addEventListener('click', event => { event.stopPropagation(); openGroup(index, button); }); button.addEventListener('keydown', event => event.stopPropagation());
        (card.querySelector('.media-card-details') || card).appendChild(button);
      }
    });
    toolbar.hidden = state.items.length < 2;
    toolbar.querySelector('#duplicates-toggle').checked = state.enabled;
    const status = toolbar.querySelector('#duplicates-status');
    const target = Math.min(state.items.length, state.limit);
    status.textContent = state.busy ? `Analyse de ${state.progress} / ${target} photos…` : `${groups.length} groupe${groups.length > 1 ? 's' : ''} · ${state.enabled ? `${hidden} variante${hidden > 1 ? 's regroupées' : ' regroupée'}` : 'Originaux affichés'}${state.failed ? ` · ${state.failed} photo${state.failed > 1 ? 's non analysées' : ' non analysée'}` : ''}${state.items.length > state.limit ? ` · ${target} / ${state.items.length} photos examinées` : ''}`;
    status.title = 'Comparaison locale des aperçus : recompression et recadrage. Tous les originaux et leurs sources sont conservés, y compris dans les exports.';
    toolbar.setAttribute('aria-busy', String(state.busy));
    toolbar.querySelector('#duplicates-browse').disabled = !groups.length;
    toolbar.querySelector('#duplicates-more').hidden = state.items.length <= state.limit || state.busy;
    toolbar.querySelector('#duplicates-retry').hidden = !state.failed || state.busy;
    scope.lucide?.createIcons();
  }
  function openGroup(index, trigger) {
    const groups = activeGroups(); if (!groups.length) return;
    state.modalIndex = Math.max(0, Math.min(groups.length - 1, index)); lastTrigger = trigger || lastTrigger;
    const group = groups[state.modalIndex], best = leader(group), lookup = new Map(state.items.map(item => [idOf(item), item]));
    const match = state.evidence.filter(row => group.includes(row.a) && group.includes(row.b));
    const crops = match.some(row => row.kind === 'crop');
    dialog.innerHTML = `<header><div><span class="duplicates-eyebrow">GROUPE ${state.modalIndex + 1} / ${groups.length}</span><h2 id="duplicates-title">Les versions d’une même photo</h2><p>${crops ? 'Recadrage ou recompression détecté.' : 'Versions visuellement identiques détectées.'} Choisissez la version affichée. Les originaux restent intacts.</p></div><button type="button" data-close aria-label="Fermer les variantes">${icon('x')}</button></header><div class="duplicates-variant-grid">${group.map((id, i) => { const item = lookup.get(id), preview = safeImage(item.thumbnail || item.url), url = safeImage(item.url || item.link); return `<article class="duplicates-variant ${id === best ? 'selected' : ''}">${preview ? `<img src="${html(imageRoute(preview))}" alt="${html(item.title || 'Variante de la photo')}" loading="lazy">` : '<div class="duplicates-preview-unavailable">Aperçu indisponible</div>'}<div><strong>${html(item.source || item.sourceId || 'Source')}</strong><span>${Number(item.width) > 0 ? `${Number(item.width)} × ${Number(item.height)} px` : 'Dimensions non confirmées'}${id === best ? ' · Version affichée' : ''}</span><p>${html(item.title || 'Sans titre')}</p><div class="duplicates-variant-actions"><button type="button" data-choose="${i}" ${id === best ? 'disabled' : ''}>${icon('check')}${id === best ? 'Sélectionnée' : 'Afficher cette version'}</button>${url ? `<a href="${html(url)}" target="_blank" rel="noopener noreferrer" aria-label="Ouvrir cette version dans un nouvel onglet">${icon('external-link')}</a>` : ''}</div></div></article>`; }).join('')}</div><footer><div><button type="button" data-previous ${state.modalIndex ? '' : 'disabled'}>${icon('chevron-left')}Précédent</button><button type="button" data-next ${state.modalIndex === groups.length - 1 ? 'disabled' : ''}>Suivant${icon('chevron-right')}</button></div><button type="button" data-ungroup>${icon('undo-2')}Rétablir les originaux de ce groupe</button></footer>`;
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
    dialog.querySelector('[data-previous]').onclick = () => openGroup(state.modalIndex - 1);
    dialog.querySelector('[data-next]').onclick = () => openGroup(state.modalIndex + 1);
    dialog.querySelector('[data-ungroup]').onclick = () => { state.restored.add(groupKey(group)); dialog.close(); apply(); };
    dialog.querySelectorAll('[data-choose]').forEach(button => button.onclick = () => { state.leaders.set(groupKey(group), group[Number(button.dataset.choose)]); apply(); openGroup(state.modalIndex); });
    if (!dialog.open) dialog.showModal();
    scope.lucide?.createIcons();
  }
  async function describeItem(item, signal) {
    const id = idOf(item), preview = safeImage(item.thumbnail || item.url);
    if (!preview) throw new Error('URL non analysable');
    const cached = state.loaded.get(id); if (cached?.preview === preview) return cached.ok;
    const requestSignal = typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function' ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : signal;
    const response = await fetch(imageRoute(preview), { signal: requestSignal }); if (!response.ok) throw new Error(`Image HTTP ${response.status}`);
    const blob = await response.blob(); if (blob.size > 32 * 1024 * 1024) throw new Error('Image trop volumineuse');
    const bitmap = await createImageBitmap(blob);
    try {
      if (signal.aborted) throw new DOMException('Analyse remplacée', 'AbortError');
      const ratio = Math.min(1, 320 / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(8, Math.round(bitmap.width * ratio)), height = Math.max(8, Math.round(bitmap.height * ratio));
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true }); context.drawImage(bitmap, 0, 0, width, height);
      const pixels = context.getImageData(0, 0, width, height);
      await call('describe', { id, image: { width, height, data: pixels.data.buffer } });
      state.loaded.set(id, { preview, ok: true, width: bitmap.width, height: bitmap.height });
      return true;
    } finally { bitmap.close(); }
  }
  async function analyze(generation) {
    controller?.abort(); controller = new AbortController(); const { signal } = controller;
    const items = state.items.slice(0, state.limit); state.busy = true; state.progress = 0; state.failed = 0; apply();
    let cursor = 0;
    try {
      await Promise.all(Array.from({ length: Math.min(2, items.length) }, async () => {
        while (cursor < items.length && !signal.aborted) {
          const item = items[cursor++];
          try { if (!await describeItem(item, signal)) state.failed++; }
          catch (error) { if (signal.aborted || generation !== state.generation) return; state.loaded.set(idOf(item), { preview: safeImage(item.thumbnail || item.url), ok: false }); state.failed++; }
          if (generation !== state.generation) return;
          state.progress++; if (state.progress % 8 === 0 || state.progress === items.length) apply();
        }
      }));
      if (signal.aborted || generation !== state.generation) return;
      const ids = items.map(idOf);
      const result = await call('group', { ids });
      if (signal.aborted || generation !== state.generation) return;
      state.groups = result.groups; state.evidence = result.evidence;
      await call('retain', { ids });
      for (const id of state.loaded.keys()) if (!ids.includes(id)) state.loaded.delete(id);
    } catch {
      if (generation === state.generation) state.failed = Math.max(1, items.length - state.progress);
    } finally { if (generation === state.generation) { state.busy = false; apply(); } }
  }
  function refresh() {
    state.items = visibleItems(); if (!mount()) return;
    apply();
    const signature = state.items.slice(0, state.limit).map(item => `${idOf(item)}\t${item.thumbnail || ''}`).join('\n') + `|${state.limit}`;
    if (signature === state.signature) return;
    if (dialog?.open) dialog.close();
    state.signature = signature; state.generation++; controller?.abort(); clearTimeout(timer);
    const generation = state.generation;
    timer = setTimeout(() => { if (generation === state.generation) void analyze(generation); }, 200);
  }
  scope.MediaDuplicates = { engine, preserve, refresh, getStatus: () => ({ busy: state.busy, progress: state.progress, failed: state.failed, groups: activeGroups().map(group => [...group]), enabled: state.enabled }), restoreOriginals: () => { state.enabled = false; if (toolbar) toolbar.querySelector('#duplicates-toggle').checked = false; apply(); } };
  refresh();
})(globalThis);
