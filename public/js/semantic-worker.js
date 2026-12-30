// A dedicated worker keeps vectorisation and sorting off the UI thread.
let encoder;
const vectors = new Map();
async function load() {
  const { default: init, embed } = await import('/model/mini-v1/engine.js');
  const chunks = await Promise.all(['0','1'].map(async part => {
    const response = await fetch('/model/mini-v1/' + part);
    if (!response.ok) throw new Error('Modèle indisponible');
    return response.arrayBuffer();
  }));
  await init({ module_or_path: await new Blob(chunks).arrayBuffer() });
  return embed;
}
let latest = 0;
self.onmessage = async ({ data: { id, query, rows } }) => {
  latest = id;
  try {
    const embed = await (encoder ||= load());
    const vector = text => {
      if (!vectors.has(text)) {
        if (vectors.size >= 1600) vectors.delete(vectors.keys().next().value);
        vectors.set(text, embed(text));
      }
      return vectors.get(text);
    };
    const q = vector(query);
    const scores = [];
    for (let i = 0; i < rows.length; i++) {
      if (latest !== id) return;
      const v = vector(rows[i]);
      let score = 0;
      for (let j = 0; j < q.length; j++) score += q[j] * v[j];
      scores.push(score);
      if (i % 16 === 15) await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (latest === id) self.postMessage({ id, scores });
  } catch {
    encoder = null;
    self.postMessage({ id, error: true });
  }
};
