const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../public/js/duplicates');

function texture(seed = 7) {
  const width = 192, height = 192, data = new Uint8ClampedArray(width * height * 4);
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 0) / 4294967296; };
  const boxes = Array.from({ length: 60 }, () => ({ x: random() * 170, y: random() * 170, w: 8 + random() * 30, h: 8 + random() * 30, color: [random() * 255, random() * 255, random() * 255] }));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = (y * width + x) * 4;
    const box = boxes.findLast(box => x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h);
    for (let c = 0; c < 3; c++) data[offset + c] = box ? box.color[c] : 70 + 35 * c + 20 * Math.sin(x / 16) + 15 * Math.cos(y / 11);
    data[offset + 3] = 255;
  }
  return { width, height, data };
}
function solid(r, g, b, alpha = 255) {
  const data = new Uint8ClampedArray(64 * 64 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([r, g, b, alpha], i);
  return { width: 64, height: 64, data };
}

test('visual descriptors match identical rasters without using titles or source names', () => {
  const image = texture(), before = image.data.slice();
  const descriptor = engine.describe(image);
  assert.ok(descriptor.features.length >= 30);
  assert.equal(engine.compare(descriptor, engine.describe(image)).matched, true);
  assert.deepEqual(image.data, before);
});

test('different scenes and different flat colors stay separate', () => {
  assert.equal(engine.compare(engine.describe(texture(3)), engine.describe(texture(23))).matched, false);
  assert.equal(engine.compare(engine.describe(solid(250, 20, 20)), engine.describe(solid(20, 20, 250))).matched, false);
});

test('transparent and white rasters compare by their visible pixels', () => {
  assert.equal(engine.compare(engine.describe(solid(0, 0, 0, 0)), engine.describe(solid(255, 255, 255))).matched, true);
});

test('a shared background does not hide a significantly different central subject', () => {
  const original = texture(), changed = { ...original, data: original.data.slice() };
  for (let y = 45; y < 145; y++) for (let x = 45; x < 145; x++) changed.data.set([250, 30, 190, 255], (y * changed.width + x) * 4);
  assert.equal(engine.compare(engine.describe(original), engine.describe(changed)).matched, false);
});

test('grouping returns references to all variants and does not modify descriptors or input order', () => {
  const a = engine.describe(texture(7)), b = engine.describe(texture(17));
  const entries = [{ id: 'a', descriptor: a }, { id: 'a-copy', descriptor: a }, { id: 'b', descriptor: b }];
  const before = a.hash.slice();
  const result = engine.group(entries);
  assert.deepEqual(result.groups, [['a', 'a-copy']]);
  assert.deepEqual(entries.map(row => row.id), ['a', 'a-copy', 'b']);
  assert.deepEqual(a.hash, before);
  assert.equal(result.evidence.length, 1);
  assert.deepEqual(engine.group([]).groups, []);
});

test('malformed and oversized raster inputs fail explicitly', () => {
  for (const image of [{ width: 0, height: 0, data: [] }, { width: 1000, height: 1000, data: [] }, { width: 64, height: 64, data: new Uint8ClampedArray(4) }]) assert.throws(() => engine.describe(image), /Image non analysable/);
});
