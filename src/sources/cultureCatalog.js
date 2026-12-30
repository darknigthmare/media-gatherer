const { APP_USER_AGENT } = require('./publicCatalogAdapters');

// Public collection APIs. Use only record metadata and the images published by the institution.
const sources = [
  {
    id: 'artic', label: 'Art Institute of Chicago', domain: 'api.artic.edu', subtype: 'archive', query: 'Monet',
    searchUrl: query => 'https://api.artic.edu/api/v1/artworks/search?' + new URLSearchParams({
      q: query, limit: 25, fields: 'id,title,artist_title,date_display,medium_display,image_id,is_public_domain',
      'query[term][is_public_domain]': 'true'
    })
  },
  {
    id: 'wellcome', label: 'Wellcome Collection', domain: 'api.wellcomecollection.org', subtype: 'archive', query: 'anatomy',
    searchUrl: query => 'https://api.wellcomecollection.org/catalogue/v2/works?' + new URLSearchParams({
      query, pageSize: 30, availabilities: 'online'
    })
  },
  {
    id: 'finna', label: 'Finna', domain: 'api.finna.fi', subtype: 'archive', query: 'Helsinki',
    searchUrl: query => 'https://api.finna.fi/v1/search?' + new URLSearchParams({
      lookfor: query, type: 'AllFields', 'filter[]': 'format:"0/Image/"', limit: 30
    })
  },
  {
    id: 'museumsvictoria', label: 'Museums Victoria', domain: 'collections.museumsvictoria.com.au', subtype: 'archive', query: 'Melbourne',
    searchUrl: query => 'https://collections.museumsvictoria.com.au/api/search?' + new URLSearchParams({
      query, hasImages: true, pageSize: 30
    })
  }
].map(source => ({ ...source, supports: ['image', 'page'] }));

function clean(value) {
  return typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : '';
}

function terms(text) {
  return text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) || [];
}

function institutionUrl(value, domains, base) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value, base);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !domains.includes(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
}

function artwork(row) {
  if (row.is_public_domain !== true || !/^\d+$/.test(row.id) || !/^[\da-f-]+$/i.test(row.image_id)) return null;
  const root = `https://www.artic.edu/iiif/2/${row.image_id}/full`;
  return {
    title: clean(row.title), description: [row.artist_title, row.date_display, row.medium_display].map(clean).filter(Boolean).join(' · '),
    url: `${root}/1686,/0/default.jpg`, thumbnail: `${root}/400,/0/default.jpg`,
    link: `https://www.artic.edu/artworks/${row.id}`
  };
}

function work(row) {
  if (!row.id || !/^[\da-z]+$/i.test(row.id)) return null;
  const thumbnail = institutionUrl(row.thumbnail?.url, ['iiif.wellcomecollection.org']);
  if (!thumbnail || !/^\/image\/.+\/default\.jpg$/i.test(thumbnail.pathname)) return null;
  return {
    title: clean(row.title), description: clean(row.description),
    url: thumbnail.href.replace(/\/full\/!?\d+,\d*\/0\/default\.jpg$/, '/full/!1600,1600/0/default.jpg'),
    thumbnail: thumbnail.href, link: `https://wellcomecollection.org/works/${row.id}`
  };
}

function photograph(row) {
  if (!row.id || !Array.isArray(row.images)) return null;
  const cover = institutionUrl(row.images[0], ['www.finna.fi', 'finna.fi', 'api.finna.fi'], 'https://www.finna.fi');
  if (!cover || cover.pathname !== '/Cover/Show' || cover.searchParams.get('id') !== row.id) return null;
  const thumbnail = cover.href;
  cover.searchParams.set('size', 'large');
  return {
    title: clean(row.title), description: [clean(row.nonPresenterAuthors?.[0]?.name), row.year].filter(Boolean).join(' · '),
    url: cover.href, thumbnail, link: `https://www.finna.fi/Record/${encodeURIComponent(row.id)}`
  };
}

function museumRecord(row) {
  const domains = ['collections.museumsvictoria.com.au', 'collections.mvcdn.com.au'];
  const link = institutionUrl(row.url, [domains[0]]);
  if (!link || !Array.isArray(row.media)) return null;
  for (const media of row.media) {
    if (media?.type !== 'image') continue;
    const variants = [media.large, media.medium, media.small, media.thumbnail]
      .map(size => institutionUrl(size?.uri, domains)).filter(Boolean);
    if (variants.length) return {
      title: clean(row.displayTitle || row.title), description: clean(row.summary || media.caption),
      link: link.href, url: variants[0].href, thumbnail: variants.at(-1).href
    };
  }
  return null;
}

const adapters = {
  artic: { rows: data => data?.data, parse: artwork },
  wellcome: { rows: data => data?.results, parse: work },
  finna: { rows: data => data?.records, parse: photograph },
  museumsvictoria: { rows: data => data, parse: museumRecord }
};

async function runSource(id, query, options = {}, deps = {}) {
  const source = sources.find(item => item.id === id);
  if (!source) return null;
  const { rows, parse } = adapters[id];
  const tokens = terms(String(query || ''));
  const items = [];
  if (tokens.length && options.mediaKind !== 'videos') {
    const payload = await deps.fetchText(source.searchUrl(query), {
      timeout: Math.min(Number(options.timeout) || 12000, 12000),
      headers: { accept: 'application/json', 'user-agent': APP_USER_AGENT }
    });
    const records = rows(payload);
    if (!Array.isArray(records)) throw new Error(`Réponse inattendue de ${source.label}`);
    for (const row of records) {
      const item = row && parse(row);
      if (!item?.title) continue;
      const context = terms(`${item.title} ${item.description}`).join(' ');
      if (!tokens.every(token => context.includes(token))) continue;
      items.push(deps.enrichMedia({
        ...item, type: 'image', description: item.description.slice(0, 400), trustedContext: true, bestDeclared: true
      }, query, id, 'image'));
    }
  }
  const images = deps.dedupeBestMedia(items).slice(0, Math.max(0, options.imageLimit ?? 35));
  return {
    images, videos: [],
    status: {
      adapter: `${id}-api`, success: true, available: true, skipped: false,
      imagesCount: images.length, videosCount: 0, note: `API publique ${source.label}`,
      zeroReason: images.length ? '' : 'no_matching_public_media',
      pageSamples: images.map(item => ({ url: item.link, title: item.title })),
      accounts: [], identityAliases: [], pagesDiscovered: 0, pagesCrawled: 0, fallbackUsed: false, directReachable: true
    }
  };
}

module.exports = { sources, runSource };
