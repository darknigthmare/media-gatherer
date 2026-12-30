const { APP_USER_AGENT } = require('./publicCatalogAdapters');

// Each entry selects an existing fund, archive, NASA center or local file repository.
// The scope is a server-side filter in the provider's API, never a keyword added to the user's query.
const libraryOfCongress = [
  ['anseladams', 'ansel-adams-manzanar', 'Ansel Adams à Manzanar', 'Manzanar'],
  ['civilwar', 'civil-war-glass-negatives', 'Guerre de Sécession sur plaques de verre', 'Gettysburg'],
  ['detroit', 'detroit-publishing-company', 'Detroit Publishing Company', 'New York'],
  ['fsa', 'farm-security-administration-office-of-war-information-black-and-white-negatives', 'FSA et OWI en noir et blanc', 'farm'],
  ['matson', 'g-eric-and-edith-matson-photographs', 'G. Eric et Edith Matson', 'Jerusalem'],
  ['highsmith', 'carol-m-highsmith', 'Carol M. Highsmith', 'Texas'],
  ['harrisewing', 'harris-ewing-collection', 'Harris & Ewing', 'Washington'],
  ['nationalphoto', 'national-photo-company-collection', 'National Photo Company', 'baseball'],
  ['panoramas', 'panoramic-photographs', 'Photographies panoramiques', 'city'],
  ['japan', 'japanese-fine-prints', 'Estampes japonaises', 'Fuji'],
  ['wwiposters', 'world-war-i-posters', 'Affiches de la Grande Guerre', 'war'],
  ['wpa', 'works-progress-administration-posters', 'Affiches de la WPA', 'theatre'],
  ['baseball', 'baseball-cards', 'Cartes de baseball', 'Boston'],
  ['sanborn', 'sanborn-maps', 'Atlas d’assurance Sanborn', 'Chicago'],
  ['railroads', 'railroad-maps-1828-to-1900', 'Cartes ferroviaires de 1828 à 1900', 'railroad'],
  ['maps', 'panoramic-maps', 'Cartes panoramiques', 'Pennsylvania'],
  ['habs', 'historic-american-buildings-landscapes-and-engineering-records', 'Architecture et génie civil HABS/HAER', 'bridge'],
  ['prokudin', 'prokudin-gorskii', 'Sergueï Prokoudine-Gorski', 'river'],
  ['photochrom', 'photochrom-prints', 'Tirages photochromes', 'Paris'],
  ['daguerreotypes', 'daguerreotypes', 'Daguerréotypes', 'portrait'],
  ['lincoln', 'abraham-lincoln-papers', 'Archives Abraham Lincoln', 'Lincoln'],
  ['washington', 'george-washington-papers', 'Archives George Washington', 'Washington'],
  ['douglass', 'frederick-douglass-papers', 'Archives Frederick Douglass', 'Douglass'],
  ['bell', 'alexander-graham-bell-papers', 'Archives Alexander Graham Bell', 'telephone'],
  ['roosevelt', 'theodore-roosevelt-papers', 'Archives Theodore Roosevelt', 'Roosevelt'],
  ['jefferson', 'thomas-jefferson-papers', 'Archives Thomas Jefferson', 'Jefferson'],
  ['madison', 'james-madison-papers', 'Archives James Madison', 'Madison'],
  ['franklin', 'benjamin-franklin-papers', 'Archives Benjamin Franklin', 'Franklin']
];

const internetArchive = [
  ['bhl', 'biodiversity', 'Biodiversity Heritage Library', 'birds'],
  ['smithsonian', 'smithsonian', 'Smithsonian Libraries', 'museum'],
  ['getty', 'getty', 'Getty Research Institute', 'art'],
  ['boston', 'bostonpubliclibrary', 'Boston Public Library', 'Boston'],
  ['canada', 'toronto', 'Bibliothèques canadiennes', 'Canada'],
  ['cornell', 'cornell', 'Université Cornell', 'history'],
  ['california', 'university_of_california_libraries', 'Université de Californie', 'California'],
  ['illinois', 'university_of_illinois_urbana-champaign', 'Université de l’Illinois à Urbana-Champaign', 'Illinois'],
  ['duke', 'duke_libraries', 'Université Duke', 'Carolina'],
  ['medical', 'medicalheritagelibrary', 'Medical Heritage Library', 'medicine'],
  ['europe', 'europeanlibraries', 'Bibliothèques européennes', 'Paris'],
  ['prelinger', 'prelinger', 'Prelinger Archives', 'city', 'movies'],
  ['newsreels', 'universal_newsreels', 'Universal Newsreels', 'Washington', 'movies'],
  ['periscope', 'PeriscopeFilm', 'Periscope Film', 'aircraft', 'movies'],
  ['fedflix', 'FedFlix', 'FedFlix', 'space', 'movies']
];

const nasaCenters = [
  ['JPL', 'Jet Propulsion Laboratory', 'Mars'],
  ['JSC', 'Johnson Space Center', 'Apollo'],
  ['KSC', 'Kennedy Space Center', 'launch'],
  ['GSFC', 'Goddard Space Flight Center', 'Hubble'],
  ['MSFC', 'Marshall Space Flight Center', 'Saturn'],
  ['ARC', 'Ames Research Center', 'wind tunnel'],
  ['AFRC', 'Armstrong Flight Research Center', 'aircraft'],
  ['LaRC', 'Langley Research Center', 'aircraft'],
  ['GRC', 'Glenn Research Center', 'engine'],
  ['HQ', 'Quartier général', 'astronaut'],
  ['SSC', 'Stennis Space Center', 'engine']
];

const localWikis = [
  ['en', 'anglais', 'London'], ['fr', 'français', 'Paris'], ['de', 'allemand', 'Berlin'],
  ['it', 'italien', 'Roma'], ['ru', 'russe', 'Москва'], ['pt', 'portugais', 'Brasil'],
  ['ja', 'japonais', '東京'], ['zh', 'chinois', '上海'], ['uk', 'ukrainien', 'Київ'],
  ['tr', 'turc', 'İstanbul'], ['ar', 'arabe', 'القاهرة'], ['ko', 'coréen', '서울'],
  ['el', 'grec', 'Αθήνα'], ['he', 'hébreu', 'ישראל'], ['hu', 'hongrois', 'Budapest'],
  ['ro', 'roumain', 'București'], ['id', 'indonésien', 'Jakarta'], ['vi', 'vietnamien', 'Hà Nội']
];

const images = ['image', 'page'];
const videos = ['video', 'page'];
const both = ['image', 'video', 'page'];
const pageSize = 25;

// Restrict the search expression to text, including non-Latin scripts. No caller-supplied
// Lucene operators, namespace selectors or extra URL parameters can change a collection.
function searchText(value) {
  return (String(value || '').normalize('NFC').match(/[\p{L}\p{M}\p{N}]+/gu) || []).join(' ');
}

function archiveUrl(collection, kind, query) {
  const params = new URLSearchParams({
    q: `collection:"${collection}" AND mediatype:${kind} AND NOT access-restricted-item:true AND "${searchText(query)}"`,
    rows: pageSize, page: 1, output: 'json'
  });
  for (const field of ['identifier', 'title', 'creator', 'collection', 'mediatype', 'subject', 'licenseurl', 'rights', 'access-restricted-item']) {
    params.append('fl[]', field);
  }
  return 'https://archive.org/advancedsearch.php?' + params;
}

const sources = [
  ...libraryOfCongress.map(([key, collectionId, label, query]) => ({
    id: 'loc' + key, label: 'LoC · ' + label, provider: 'Library of Congress', collectionId, query,
    domain: 'www.loc.gov', supports: images,
    searchUrl: term => `https://www.loc.gov/collections/${collectionId}/?` + new URLSearchParams({
      q: term, fo: 'json', at: 'results', c: pageSize, sp: 1
    })
  })),
  ...internetArchive.map(([key, collectionId, label, query, kind = 'texts']) => ({
    id: 'ia' + key, label: 'IA · ' + label + (kind === 'texts' ? ' · Couvertures' : ''),
    provider: 'Internet Archive', collectionId, query, domain: 'archive.org', supports: kind === 'texts' ? images : videos,
    searchUrl: term => archiveUrl(collectionId, kind, term)
  })),
  ...nasaCenters.map(([collectionId, label, query]) => ({
    id: 'nasa' + collectionId.toLowerCase(), label: 'NASA · ' + label, provider: 'NASA', collectionId, query,
    domain: 'images-api.nasa.gov', supports: both,
    searchUrl: (term, kind) => 'https://images-api.nasa.gov/search?' + new URLSearchParams({
      q: term, center: collectionId, media_type: kind === 'photos' ? 'image' : kind === 'videos' ? 'video' : 'image,video',
      page: 1, page_size: pageSize
    })
  })),
  ...localWikis.map(([lang, language, query]) => ({
    id: 'wikilocal' + lang, label: 'Wikipédia · Fichiers locaux · ' + language, provider: 'MediaWiki',
    collectionId: lang, query, domain: lang + '.wikipedia.org', supports: images,
    searchUrl: term => `https://${lang}.wikipedia.org/w/api.php?` + new URLSearchParams({
      action: 'query', generator: 'search', gsrnamespace: 6, gsrsearch: searchText(term), gsrlimit: pageSize,
      prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: 480,
      iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Artist|ImageDescription|UsageTerms',
      format: 'json', formatversion: 2
    })
  }))
].map(source => ({ ...source, channel: 'collection', subtype: 'archive' }));

const byId = new Map(sources.map(source => [source.id, source]));

function clean(value) {
  if (Array.isArray(value)) value = value.filter(item => typeof item === 'string').join(' · ');
  return typeof value === 'string' ? value.replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim() : '';
}

function normalize(value) {
  return searchText(value).toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');
}

function publicLink(value, hosts) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const url = new URL(value.startsWith('//') ? 'https:' + value : value);
    if (!hosts.includes(url.hostname) || url.username || url.password || url.port || !/^https?:$/.test(url.protocol)) return '';
    url.protocol = 'https:';
    url.hash = '';
    return url.href;
  } catch {
    return '';
  }
}

function licenseLink(value) {
  return publicLink(value, ['creativecommons.org', 'www.creativecommons.org', 'rightsstatements.org']);
}

function locRecord(row) {
  const link = publicLink(row.url || row.id, ['www.loc.gov', 'loc.gov']);
  if (!link || row.access_restricted === true || !Array.isArray(row.image_url)) return null;
  const variants = row.image_url.map(value => publicLink(value, ['tile.loc.gov', 'cdn.loc.gov', 'www.loc.gov', 'memory.loc.gov']))
    .filter(url => url && !/\.(?:svg|pdf|tif{1,2})(?:\?|$)/i.test(url));
  if (!variants.length) return null;
  return {
    type: 'image', title: clean(row.title), description: clean(row.description), keywords: clean(row.subject),
    creator: clean(row.contributor), link, url: variants.at(-1), thumbnail: variants[0], bestDeclared: variants.length > 1,
    license: clean(row.rights_advisory || row.item?.rights_advisory)
  };
}

function archiveRecord(row, source) {
  const memberships = Array.isArray(row.collection) ? row.collection : [row.collection];
  if (!memberships.includes(source.collectionId) || String(row['access-restricted-item']).toLowerCase() === 'true') return null;
  if (!/^[a-z0-9][a-z0-9._-]{0,255}$/i.test(row.identifier || '')) return null;
  const movie = row.mediatype === 'movies';
  if (row.mediatype !== (source.supports.includes('video') ? 'movies' : 'texts')) return null;
  const link = 'https://archive.org/details/' + row.identifier;
  const thumbnail = 'https://archive.org/services/img/' + row.identifier;
  const licenseUrl = licenseLink(Array.isArray(row.licenseurl) ? row.licenseurl[0] : row.licenseurl);
  return {
    type: movie ? 'video' : 'image', title: clean(row.title), creator: clean(row.creator), keywords: clean(row.subject),
    description: movie ? 'Film dans le lecteur Internet Archive' : 'Aperçu de la couverture numérisée',
    link, url: movie ? link : thumbnail, thumbnail, ...(movie ? { playback: 'external' } : {}),
    license: clean(row.rights) || licenseUrl, licenseUrl
  };
}

function nasaRecord(row, source) {
  const entry = row.data?.[0];
  if (!entry?.nasa_id || String(entry.center).toLowerCase() !== source.collectionId.toLowerCase()) return null;
  if (!['image', 'video'].includes(entry.media_type) || !Array.isArray(row.links)) return null;
  const asset = rel => publicLink(row.links.find(item => item?.rel === rel)?.href, ['images-assets.nasa.gov']);
  const thumbnail = asset('preview');
  const canonical = asset('canonical');
  const link = 'https://images.nasa.gov/details/' + encodeURIComponent(entry.nasa_id);
  const movie = entry.media_type === 'video';
  if (!thumbnail && (movie || !canonical)) return null;
  return {
    type: entry.media_type, title: clean(entry.title), description: clean(entry.description || entry.description_508),
    keywords: clean(entry.keywords), creator: clean(entry.photographer || entry.secondary_creator),
    url: movie ? link : canonical || thumbnail, link, thumbnail: thumbnail || canonical,
    ...(movie ? { playback: 'external' } : { bestDeclared: Boolean(canonical) }),
    license: 'Conditions NASA et crédits de la notice', licenseUrl: 'https://www.nasa.gov/nasa-brand-center/images-and-media/'
  };
}

function wikiRecord(row, source) {
  const info = row.imageinfo?.[0];
  if (row.ns !== 6 || row.imagerepository !== 'local' || !/^image\/(?:jpeg|png|gif|webp|avif)$/i.test(info?.mime)) return null;
  const prefix = 'https://upload.wikimedia.org/wikipedia/' + source.collectionId + '/';
  const localFile = value => {
    const url = publicLink(value, ['upload.wikimedia.org']);
    return url.startsWith(prefix) ? url : '';
  };
  const url = localFile(info.url);
  const link = publicLink(info.descriptionurl, [source.domain]);
  if (!url || !link) return null;
  const meta = info.extmetadata || {};
  return {
    type: 'image', title: clean(row.title).replace(/^[^:]+:/, '').replace(/_/g, ' '),
    description: clean(meta.ImageDescription?.value), creator: clean(meta.Artist?.value),
    license: clean(meta.LicenseShortName?.value || meta.UsageTerms?.value), licenseUrl: licenseLink(meta.LicenseUrl?.value),
    width: Number(info.width) || 0, height: Number(info.height) || 0,
    url, link, thumbnail: localFile(info.thumburl) || url, originalConfirmed: true
  };
}

const providers = {
  'Library of Congress': { records: data => data?.results, parse: locRecord },
  'Internet Archive': { records: data => data?.response?.docs, parse: archiveRecord },
  NASA: { records: data => data?.collection?.items, parse: nasaRecord },
  MediaWiki: { records: data => data?.query?.pages ?? (data?.batchcomplete && !data.error && !data.query ? [] : null), parse: wikiRecord }
};

async function runSource(id, query, options = {}, deps) {
  const source = byId.get(id);
  if (!source) return null;
  const tokens = normalize(query).split(' ').filter(Boolean);
  const kinds = source.supports.filter(type => type === 'image' ? options.mediaKind !== 'videos' : type === 'video' && options.mediaKind !== 'photos');
  const items = [];
  if (tokens.length && kinds.length) {
    // One bounded page per selection. Never follow pagination URLs supplied in a response.
    const data = await deps.fetchText(source.searchUrl(query, options.mediaKind), {
      headers: { accept: 'application/json', 'user-agent': APP_USER_AGENT },
      timeout: Math.min(12000, Number(options.timeout) || 12000)
    });
    const provider = providers[source.provider];
    const records = provider.records(data);
    if (!Array.isArray(records)) throw new Error('Réponse invalide de ' + source.label);
    for (const row of records.slice(0, pageSize)) {
      const item = row && provider.parse(row, source);
      if (!item?.title || !kinds.includes(item.type)) continue;
      const text = normalize([item.title, item.description, item.creator, item.keywords].filter(Boolean).join(' '));
      if (!tokens.every(token => text.includes(token))) continue;
      const license = (item.license || 'Droits à vérifier sur la notice').slice(0, 240);
      const description = [item.creator, item.description, item.keywords].filter(Boolean).join(' · ').slice(0, 400);
      items.push(deps.enrichMedia({
        ...item, license, description, provider: source.provider, collectionId: source.collectionId, trustedContext: true
      }, query, id, item.type));
    }
  }
  const collect = (type, limit) => deps.dedupeBestMedia(items.filter(item => item.type === type)).slice(0, Math.max(0, limit));
  const images = collect('image', options.imageLimit ?? pageSize);
  const videos = collect('video', options.videoLimit ?? pageSize);
  const total = images.length + videos.length;
  return {
    images, videos,
    status: {
      adapter: id + '-api', success: true, available: true, skipped: !kinds.length,
      imagesCount: images.length, videosCount: videos.length,
      zeroReason: total ? '' : (!kinds.length ? 'unsupported_media_type' : 'no_matching_public_media'),
      note: source.provider + ' · ' + source.collectionId, provider: source.provider, collectionId: source.collectionId,
      pageSamples: [...images, ...videos].slice(0, 5).map(item => ({ title: item.title, url: item.link }))
    }
  };
}

module.exports = { sources, runSource };
