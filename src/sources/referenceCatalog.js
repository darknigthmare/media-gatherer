const { parse } = require('node-html-parser');

const sources = [
  {
    id: 'gallica', label: 'Gallica · BnF', domain: 'gallica.bnf.fr', subtype: 'archive', query: 'Paris',
    searchUrl: query => 'https://gallica.bnf.fr/SRU?' + new URLSearchParams({
      operation: 'searchRetrieve', version: '1.2', maximumRecords: 25,
      query: 'dc.title all "' + query.replace(/["\\]/g, ' ') + '" and dc.type all "image"'
    })
  },
  {
    id: 'gutendex', label: 'Project Gutenberg · Couvertures', domain: 'gutendex.com', subtype: 'books', query: 'Austen',
    searchUrl: query => 'https://gutendex.com/books/?' + new URLSearchParams({ search: query, copyright: 'false' })
  },
  {
    id: 'openfoodfacts', label: 'Open Food Facts', domain: 'world.openfoodfacts.org', subtype: 'products', query: 'Chocolat',
    searchUrl: query => 'https://world.openfoodfacts.org/cgi/search.pl?' + new URLSearchParams({
      search_terms: query, search_simple: 1, action: 'process', json: 1, page_size: 30,
      fields: 'code,product_name,brands,image_front_url,image_front_small_url'
    })
  }
];

function parseGallica(xml) {
  // Resolve only Gallica ARKs, never third-party Dublin Core identifiers.
  const doc = parse(String(xml || ''));
  if (!doc.querySelector('srw\\:searchretrieveresponse, searchretrieveresponse') ||
      doc.querySelector('diag\\:diagnostic, diagnostic')) throw new Error('Réponse SRU Gallica invalide');
  return doc.querySelectorAll('srw\\:recorddata, recorddata').flatMap(record => {
    const field = name => record.querySelectorAll('dc\\:' + name).map(node => node.text.trim());
    const ark = field('identifier').map(value => value.match(/^(?:https?:\/\/gallica\.bnf\.fr\/)?(ark:\/12148\/[a-z0-9]+)(?:$|[./?#])/i)?.[1]).find(Boolean);
    if (!ark) return [];
    const base = 'https://gallica.bnf.fr/iiif/' + ark + '/f1/full/';
    return [{
      title: field('title')[0], description: [...field('creator'), ...field('date')].join(' · '),
      link: 'https://gallica.bnf.fr/' + ark, url: base + '1200,/0/native.jpg', thumbnail: base + '400,/0/native.jpg'
    }];
  });
}

function parseBooks(books) {
  return books.map(book => {
    const cover = book?.formats?.['image/jpeg'];
    if (!Number.isSafeInteger(book?.id) || book.copyright !== false ||
        !/^https:\/\/(?:www\.)?gutenberg\.org\//i.test(cover)) return null;
    return {
      title: book.title, description: (book.authors || []).map(author => author.name).join(', '),
      link: 'https://www.gutenberg.org/ebooks/' + book.id, url: cover, thumbnail: cover
    };
  });
}

function parseProducts(products) {
  const valid = value => /^https:\/\/images\.openfoodfacts\.org\/images\/products\//.test(value);
  return products.map(product => {
    if (!/^\d{4,24}$/.test(product?.code) || !valid(product.image_front_url)) return null;
    return {
      title: product.product_name, description: product.brands || '',
      link: 'https://world.openfoodfacts.org/product/' + product.code, url: product.image_front_url,
      thumbnail: valid(product.image_front_small_url) ? product.image_front_small_url : product.image_front_url
    };
  });
}

function normalize(text) {
  return String(text || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

async function runSource(id, query, options = {}, deps) {
  const source = sources.find(item => item.id === id);
  if (!source) return null;
  if (options.mediaKind === 'videos') return {
    images: [], videos: [], status: { adapter: id + '-api', success: true, imagesCount: 0, videosCount: 0, zeroReason: 'images_only' }
  };
  const data = await deps.fetchText(source.searchUrl(query), {
    headers: { accept: id === 'gallica' ? 'application/xml, text/xml' : 'application/json' },
    timeout: Math.min(Number(options.timeout) || 12000, 12000)
  });
  let rows;
  if (id === 'gallica') rows = parseGallica(data);
  else if (id === 'gutendex' && Array.isArray(data?.results)) rows = parseBooks(data.results);
  else if (id === 'openfoodfacts' && Array.isArray(data?.products)) rows = parseProducts(data.products);
  else throw new Error('Réponse invalide de ' + source.label);
  const tokens = normalize(query).match(/[\p{L}\d]+/gu) || [];
  const matches = rows.filter(row => {
    if (!row?.title || !tokens.length) return false;
    const text = normalize(row.title + ' ' + row.description);
    return tokens.every(token => text.includes(token));
  });
  const images = deps.dedupeBestMedia(matches.map(row => deps.enrichMedia({ ...row, trustedContext: true, bestDeclared: true }, query, id, 'image')))
    .slice(0, Math.max(0, options.imageLimit ?? 35));
  return {
    images, videos: [],
    status: {
      success: true, adapter: id + '-api', imagesCount: images.length, videosCount: 0,
      note: source.label, zeroReason: images.length ? '' : 'no_matching_public_media',
      pageSamples: images.slice(0, 5).map(row => ({ title: row.title, url: row.link }))
    }
  };
}

module.exports = { sources, runSource };
