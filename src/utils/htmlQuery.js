const { parse } = require('node-html-parser');

function uniqueNodes(nodes = []) {
  const seen = new Set();
  const out = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    out.push(node);
  }
  return out;
}

function safeQueryAll(node, selector) {
  if (!node || typeof node.querySelectorAll !== 'function' || !selector) return [];
  try {
    return node.querySelectorAll(selector);
  } catch {
    return [];
  }
}

function safeMatches(node, selector) {
  if (!node || typeof node.matches !== 'function' || !selector) return false;
  try {
    return Boolean(node.matches(selector));
  } catch {
    return false;
  }
}

function safeClosest(node, selector) {
  if (!node || !selector) return null;
  if (typeof node.closest === 'function') {
    try {
      return node.closest(selector) || null;
    } catch {
      return null;
    }
  }
  let current = node;
  while (current) {
    if (safeMatches(current, selector)) return current;
    current = current.parentNode || null;
  }
  return null;
}

class HtmlCollection {
  constructor(nodes = []) {
    this._nodes = uniqueNodes(nodes);
  }

  get length() {
    return this._nodes.length;
  }

  toArray() {
    return [...this._nodes];
  }

  get(index) {
    if (index === undefined) return [...this._nodes];
    const idx = index < 0 ? this._nodes.length + index : index;
    return this._nodes[idx];
  }

  first() {
    return new HtmlCollection(this._nodes.length ? [this._nodes[0]] : []);
  }

  eq(index) {
    const node = this.get(index);
    return new HtmlCollection(node ? [node] : []);
  }

  attr(name) {
    const first = this._nodes[0];
    if (!first || typeof first.getAttribute !== 'function') return undefined;
    const value = first.getAttribute(name);
    return value === undefined ? undefined : value;
  }

  text() {
    if (!this._nodes.length) return '';
    return this._nodes.map(node => String(node?.text ?? node?.textContent ?? '')).join('');
  }

  html() {
    const first = this._nodes[0];
    return first ? String(first.innerHTML ?? '') : null;
  }

  find(selector) {
    const found = [];
    for (const node of this._nodes) {
      found.push(...safeQueryAll(node, selector));
    }
    return new HtmlCollection(found);
  }

  parent() {
    return new HtmlCollection(this._nodes.map(node => node?.parentNode).filter(Boolean));
  }

  closest(selector) {
    const found = [];
    for (const node of this._nodes) {
      const match = safeClosest(node, selector);
      if (match) found.push(match);
    }
    return new HtmlCollection(found);
  }

  is(selector) {
    if (typeof selector === 'function') {
      return this._nodes.some((node, index) => Boolean(selector.call(node, index, node)));
    }
    return this._nodes.some(node => safeMatches(node, selector));
  }

  filter(selector) {
    if (typeof selector === 'function') {
      return new HtmlCollection(this._nodes.filter((node, index) => Boolean(selector.call(node, index, node))));
    }
    return new HtmlCollection(this._nodes.filter(node => safeMatches(node, selector)));
  }

  each(callback) {
    for (let index = 0; index < this._nodes.length; index += 1) {
      const node = this._nodes[index];
      if (callback.call(node, index, node) === false) break;
    }
    return this;
  }

  map(callback) {
    const values = [];
    for (let index = 0; index < this._nodes.length; index += 1) {
      const result = callback.call(this._nodes[index], index, this._nodes[index]);
      if (result !== null && result !== undefined) values.push(result);
    }
    return {
      get: () => values,
      toArray: () => values
    };
  }
}

function load(html = '') {
  const root = parse(String(html || ''), {
    comment: false,
    blockTextElements: {
      script: true,
      noscript: true,
      style: true,
      pre: true
    }
  });

  const $ = function select(target) {
    if (!target) return new HtmlCollection([]);
    if (target instanceof HtmlCollection) return target;
    if (typeof target === 'string') return new HtmlCollection(safeQueryAll(root, target));
    if (Array.isArray(target)) return new HtmlCollection(target);
    if (typeof target === 'object') return new HtmlCollection([target]);
    return new HtmlCollection([]);
  };

  $.root = () => new HtmlCollection([root]);
  $.html = () => root.toString();
  return $;
}

module.exports = {
  load
};
