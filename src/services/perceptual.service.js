function normalizeHash(value) {
  const hash = String(value || '').trim().toLowerCase();
  return /^[a-f0-9]{16}$/.test(hash) ? hash : '';
}

function hammingDistance(left, right) {
  const a = normalizeHash(left);
  const b = normalizeHash(right);
  if (!a || !b) return Number.POSITIVE_INFINITY;
  let distance = 0;
  for (let index = 0; index < a.length; index += 1) {
    let value = parseInt(a[index], 16) ^ parseInt(b[index], 16);
    while (value) {
      distance += value & 1;
      value >>= 1;
    }
  }
  return distance;
}

function visualQualityRank(item = {}) {
  const pixels = Math.min((Number(item.width) || 0) * (Number(item.height) || 0), 100000000);
  const stateBonus = item.originalConfirmed === true || item.qualityState === 'original_confirmed'
    ? 50000000
    : (item.bestDeclared === true || item.qualityState === 'best_declared' ? 20000000 : 0);
  const thumbPenalty = item.qualityState === 'thumbnail_only' ? -10000000 : 0;
  return pixels + stateBonus + thumbPenalty;
}

function mergeVisualDuplicateMetadata(winner, loser) {
  const sources = [
    ...(Array.isArray(winner.alsoFoundOn) ? winner.alsoFoundOn : []),
    winner.sourceId || winner.source,
    ...(Array.isArray(loser.alsoFoundOn) ? loser.alsoFoundOn : []),
    loser.sourceId || loser.source
  ].map(s => String(s || '').trim()).filter(Boolean);
  const uniqueSources = [...new Set(sources)];
  const mergedCount = (Number(winner.duplicateCount) || 1) + (Number(loser.duplicateCount) || 1);
  return {
    ...winner,
    alsoFoundOn: uniqueSources,
    duplicateCount: mergedCount
  };
}

function dedupePerceptual(items = [], maxDistance = 6) {
  const kept = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const hash = normalizeHash(item.perceptualHash);
    const duplicateIndex = hash
      ? kept.findIndex(candidate => hammingDistance(hash, candidate.perceptualHash) <= maxDistance)
      : -1;
    if (duplicateIndex === -1) {
      kept.push(item);
      continue;
    }
    const current = kept[duplicateIndex];
    const pickCandidate = visualQualityRank(item) > visualQualityRank(current);
    kept[duplicateIndex] = pickCandidate
      ? mergeVisualDuplicateMetadata(item, current)
      : mergeVisualDuplicateMetadata(current, item);
  }
  return kept;
}

function findSimilarByHash(targetHash, items = [], maxDistance = 10) {
  const normalizedTarget = normalizeHash(targetHash);
  if (!normalizedTarget) return [];
  return (items || [])
    .map(item => {
      const distance = hammingDistance(normalizedTarget, item?.perceptualHash);
      if (!Number.isFinite(distance) || distance > maxDistance) return null;
      return {
        item,
        distance,
        similarity: Math.max(0, Math.round(((64 - distance) / 64) * 100))
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.distance - b.distance);
}

module.exports = {
  normalizeHash,
  hammingDistance,
  visualQualityRank,
  mergeVisualDuplicateMetadata,
  dedupePerceptual,
  findSimilarByHash
};
