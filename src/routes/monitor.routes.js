const express = require('express');
const {
  MONITOR_INTERVALS,
  normalizeMonitor,
  monitorMediaKey,
  applyMonitorResults,
  applyMonitorError,
  isMonitorDue
} = require('../services/monitor.service');

function createMonitorRouter(dependencies = {}) {
  const router = express.Router();
  const running = new Set();
  const sourceMeta = dependencies.sourceMeta || {};
  const runKey = id => `${dependencies.storeScope?.().id || 'global'}:${id}`;
  const fingerprint = monitor => JSON.stringify([monitor.query, monitor.config, monitor.lastMediaKeys, monitor.baselineInitialized]);

  function sanitizeSources(config = {}) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) return {};
    if (config.checkedSources != null && !Array.isArray(config.checkedSources)) {
      throw Object.assign(new Error('La liste des sources est invalide'), { status: 400 });
    }
    return {
      ...config,
      ...(Array.isArray(config.checkedSources) ? { checkedSources: config.checkedSources.filter(sourceId => Object.hasOwn(sourceMeta, sourceId)) } : {})
    };
  }

  function commitRun(original, apply) {
    let updated;
    dependencies.mutateStore(store => {
      const latest = store.monitors.find(item => item.id === original.id);
      if (!latest) throw Object.assign(new Error('Veille supprimée pendant la vérification'), { status: 404 });
      if (fingerprint(latest) !== fingerprint(original)) {
        throw Object.assign(new Error('La recherche a changé. Relancez la vérification avec ses nouveaux paramètres.'), { status: 409 });
      }
      updated = apply(latest);
      store.monitors = store.monitors.map(item => item.id === original.id ? updated : item);
    });
    return updated;
  }

  router.get('/', (req, res) => {
    const items = dependencies.readStore().monitors || [];
    res.json({
      items: String(req.query.due || '') === 'true' ? items.filter(item => isMonitorDue(item) && !running.has(runKey(item.id))) : items,
      intervals: MONITOR_INTERVALS,
      scheduler: 'local_while_application_open'
    });
  });

  router.post('/', (req, res) => {
    const query = String(req.body?.query || '').trim();
    if (!query) return res.status(400).json({ error: 'Requete requise' });
    const existing = dependencies.readStore().monitors.find(item => item.query === query) || {};
    const baselineItems = Array.isArray(req.body?.baselineItems) ? req.body.baselineItems : [];
    const monitor = normalizeMonitor({
      ...req.body,
      config: sanitizeSources(req.body?.config),
      lastMediaKeys: baselineItems.map(monitorMediaKey).filter(Boolean)
    }, existing, {
      id: existing.id || dependencies.makeId('monitor'),
      acceptBaseline: true
    });
    if (!monitor) return res.status(400).json({ error: 'Veille invalide' });
    dependencies.mutateStore(store => {
      store.monitors = [monitor, ...(store.monitors || []).filter(item => item.id !== monitor.id)].slice(0, 50);
    });
    return res.json(monitor);
  });

  router.patch('/:id', (req, res) => {
    const current = dependencies.readStore().monitors.find(item => item.id === req.params.id);
    if (!current) return res.status(404).json({ error: 'Veille introuvable' });
    const monitor = normalizeMonitor({
      query: req.body?.query,
      config: req.body?.config ? sanitizeSources(req.body.config) : undefined,
      enabled: req.body?.enabled,
      intervalMinutes: req.body?.intervalMinutes,
      newOnly: req.body?.newOnly
    }, current, { id: current.id });
    if (!monitor) return res.status(400).json({ error: 'Veille invalide' });
    dependencies.mutateStore(store => {
      store.monitors = (store.monitors || []).map(item => item.id === current.id ? monitor : item);
    });
    return res.json(monitor);
  });

  router.post('/:id/run', async (req, res) => {
    const current = dependencies.readStore().monitors.find(item => item.id === req.params.id);
    if (!current) return res.status(404).json({ error: 'Veille introuvable' });
    const key = runKey(current.id);
    if (running.has(key)) return res.status(409).json({ error: 'Cette veille est deja en cours' });
    const config = current.config || {};
    const selectedSources = (config.checkedSources?.length ? config.checkedSources : ['duckduckgo'])
      .filter(sourceId => Object.hasOwn(sourceMeta, sourceId));
    if (!selectedSources.length) return res.status(400).json({ error: 'Aucune source disponible pour cette veille' });
    const safe = config.safeSearch !== false;
    const adultGuard = dependencies.adultSearchGuard({
      safe,
      selectedSources,
      nsfwSources: dependencies.nsfwSources,
      adultConfirmed: config.adultConfirmed === true
    });
    if (!adultGuard.allowed) return res.status(403).json({ error: adultGuard.reason, code: 'adult_confirmation_required' });
    running.add(key);
    try {
      const payload = await dependencies.scrape(current.query, selectedSources.join(','), {
        safe,
        adultConfirmed: adultGuard.adultConfirmed,
        matchMode: config.matchMode || 'smart',
        mediaKind: config.mediaKind,
        size: ['Small', 'Medium', 'Large', 'Wallpaper'].includes(config.sizeVal) ? config.sizeVal : '',
        type: ['photo', 'gif'].includes(config.typeVal) ? config.typeVal : '',
        riskMode: 'cautious'
      });
      const statuses = Object.values(payload.status || {});
      if (statuses.length && statuses.every(status => status.success !== true && (status.success === false || status.error || status.skipped))) {
        throw new Error('Aucune source n’a pu être vérifiée. Le point de départ précédent est conservé.');
      }
      const images = config.mediaKind === 'videos' ? [] : (payload.images || []);
      const videos = config.mediaKind === 'photos' ? [] : (payload.videos || []);
      let result;
      const monitor = commitRun(current, latest => {
        result = applyMonitorResults(latest, images, videos);
        return result.monitor;
      });
      return res.json({
        ok: true,
        monitor,
        newItems: monitor.newOnly ? result.newItems : [...images, ...videos].slice(0, 50),
        status: payload.status || {}
      });
    } catch (error) {
      if (error.status === 404 || error.status === 409) return res.status(error.status).json({ error: error.message });
      let monitor;
      try { monitor = commitRun(current, latest => applyMonitorError(latest, error)); }
      catch (conflict) { return res.status(conflict.status || 500).json({ error: conflict.message }); }
      return res.status(502).json({ error: error.message, monitor });
    } finally {
      running.delete(key);
    }
  });

  router.delete('/', (req, res) => {
    dependencies.mutateStore(store => { store.monitors = []; });
    res.json({ ok: true });
  });

  router.delete('/:id', (req, res) => {
    if (!dependencies.readStore().monitors.some(item => item.id === req.params.id)) {
      return res.status(404).json({ error: 'Veille introuvable' });
    }
    dependencies.mutateStore(store => {
      store.monitors = (store.monitors || []).filter(item => item.id !== req.params.id);
    });
    return res.json({ ok: true });
  });

  return router;
}

module.exports = { createMonitorRouter };
