const assert = require('node:assert/strict');

// Run in the browser runner's disposable profile, without contacting any provider.
module.exports = async function checkLibrary(cdp) {
  const result = await cdp.eval(`(async () => {
    const wait = async predicate => {
      for (let i = 0; i < 100; i++) {
        if (predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error('Délai dépassé dans les collections ou la file : ' + String(predicate));
    };
    const item = collection[0];
    const query = selector => document.querySelector(selector);
    if (!favorites.some(row => row.url === item.url)) await toggleFavorite(item, document.createElement('button'));
    byId('tab-collections').click();
    byId('library-query').value = item.title;
    byId('library-query').dispatchEvent(new Event('input'));
    query('.library-edit').click();
    query('.library-dialog [name=tags]').value = 'Test classement';
    query('.library-dialog [name=newFolder]').value = 'Manuel';
    query('.library-dialog [type=submit]').click();
    byId('folder-create').click();
    query('.library-dialog [name=name]').value = 'Automatique';
    const rule = query('.library-dialog [name=rule]');
    rule.value = 'tag';
    rule.dispatchEvent(new Event('change'));
    query('.library-dialog [name=match]').value = 'classement';
    query('.library-dialog [type=submit]').click();
    const counts = [...document.querySelectorAll('#folder-rail b')].slice(-2).map(node => Number(node.textContent));
    const nativeFetch = window.fetch;
    const bytes = new Uint8Array(await (await nativeFetch(item.url)).arrayBuffer());
    const midpoint = Math.floor(bytes.length / 2);
    let offset = '';
    let validator = '';
    try {
      window.fetch = (url, init) => {
        if (String(url) !== item.url || !init?.signal) return nativeFetch(url, init);
        const headers = { 'content-type': 'image/webp', 'etag': '"part-test"' };
        if (init.headers.Range) {
          offset = init.headers.Range;
          validator = init.headers['If-Range'];
          headers['content-range'] = 'bytes ' + midpoint + '-' + (bytes.length - 1) + '/' + bytes.length;
          return Promise.resolve(new Response(bytes.slice(midpoint), { status: 206, headers }));
        }
        headers['content-length'] = String(bytes.length);
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.slice(0, midpoint));
            init.signal.addEventListener('abort', () => controller.error(new DOMException('abort', 'AbortError')));
          }
        });
        return Promise.resolve(new Response(stream, { headers }));
      };
      byId('library-download').click();
      query('.library-dialog [type=submit]').click();
      await wait(() => query('.transfer-row progress')?.value === midpoint);
      byId('queue-pause').click();
      const paused = query('.transfer-row').dataset.state;
      byId('queue-resume').click();
      await wait(() => query('.transfer-row').dataset.state === 'ready');
      const final = query('.transfer-row progress').value;
      const saved = await new Promise(resolve => {
        const open = indexedDB.open('mediagatherer-downloads');
        open.onsuccess = () => {
          const read = open.result.transaction('jobs').objectStore('jobs').getAll();
          read.onsuccess = () => { resolve(read.result.find(row => row.url === item.url)); open.result.close(); };
        };
      });
      const stored = new Uint8Array(await saved.blob.arrayBuffer());
      query('.transfer-row [data-cmd=removed]').click();
      byId('tab-search').click();
      return {counts, paused, offset, validator, midpoint, exact: final === bytes.length && stored.length === bytes.length
        && bytes.every((value, i) => value === stored[i])};
    } finally { window.fetch = nativeFetch; }
  })()`);
  assert.deepEqual(result.counts, [1, 1]);
  assert.equal(result.paused, 'paused');
  assert.equal(result.offset, `bytes=${result.midpoint}-`);
  assert.equal(result.validator, '"part-test"');
  assert.equal(result.exact, true);
  console.log('PASS | Dossiers manuels et automatiques, étiquettes, pause et reprise, octets enregistrés dans IndexedDB');
};
