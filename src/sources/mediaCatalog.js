const sources = [
  {
    id: 'jikan', label: 'Jikan · Anime', domain: 'api.jikan.moe', subtype: 'anime',
    query: 'Naruto', supports: ['image', 'video', 'page'],
    searchUrl: query => `https://api.jikan.moe/v4/anime?${new URLSearchParams({ q: query, sfw: 'true', limit: '25' })}`
  },
  {
    id: 'cheapshark', label: 'CheapShark', domain: 'www.cheapshark.com', subtype: 'games',
    query: 'Portal', supports: ['image', 'page'],
    searchUrl: query => `https://www.cheapshark.com/api/1.0/games?${new URLSearchParams({ title: query, limit: '30' })}`
  },
  {
    id: 'freetogame', label: 'FreeToGame', domain: 'www.freetogame.com', subtype: 'games',
    query: 'Warframe', supports: ['image', 'page'],
    // The games endpoint serves a complete catalogue. Filter its titles locally.
    searchUrl: () => 'https://www.freetogame.com/api/games'
  },
  {
    id: 'pokemontcg', label: 'Pokémon TCG', domain: 'api.pokemontcg.io', subtype: 'cards',
    query: 'Pikachu', supports: ['image', 'page'],
    searchUrl: query => {
      const name = query.replace(/["\\]/g, ' ');
      const params = new URLSearchParams({ q: `name:"${name}"`, pageSize: '30' });
      return `https://api.pokemontcg.io/v2/cards?${params}`;
    }
  },
  {
    id: 'disney', label: 'Disney API', domain: 'api.disneyapi.dev', subtype: 'characters',
    query: 'Mickey Mouse', supports: ['image', 'page'],
    searchUrl: query => `https://api.disneyapi.dev/character?${new URLSearchParams({ name: query })}`
  }
];

function trustedUrl(value, domains) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
    return domains.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`)) ? url.href : '';
  } catch {
    return '';
  }
}

function normalize(value) {
  return String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function parseEntry(id, row) {
  switch (id) {
    case 'jikan': {
      if (/^R(?:x|\+)/i.test(row.rating) || row.type === 'Music'
          || row.explicit_genres?.length || !/^\d+$/.test(row.mal_id)) return null;
      const poster = row.images?.jpg || row.images?.webp || {};
      const trailer = row.trailer?.youtube_id;
      return {
        title: row.title || row.title_english, aliases: [row.title_english, row.title_japanese],
        link: `https://myanimelist.net/anime/${row.mal_id}`,
        image: trustedUrl(poster.large_image_url || poster.image_url, ['myanimelist.net']),
        thumbnail: trustedUrl(poster.image_url, ['myanimelist.net']),
        trailer: /^[\w-]{11}$/.test(trailer) ? trailer : '',
        description: [row.type, row.year].filter(Boolean).join(' · ')
      };
    }
    case 'cheapshark':
      if (!/^\d+$/.test(row.gameID)) return null;
      return {
        title: row.external,
        link: /^\d+$/.test(row.steamAppID)
          ? `https://store.steampowered.com/app/${row.steamAppID}/`
          : `https://www.cheapshark.com/api/1.0/games?id=${row.gameID}`,
        image: trustedUrl(row.thumb, ['steamstatic.com', 'steamcdn-a.akamaihd.net', 'epicgames.com', 'cheapshark.com', 'gog-statics.com'])
      };
    case 'freetogame':
      return {
        title: row.title, description: [row.genre, row.platform, row.publisher].filter(Boolean).join(' · '),
        link: trustedUrl(row.freetogame_profile_url, ['freetogame.com']),
        image: trustedUrl(row.thumbnail, ['freetogame.com'])
      };
    case 'pokemontcg':
      if (!/^[\w-]+$/.test(row.id || '')) return null;
      return {
        title: row.name, description: [row.set?.name, row.artist].filter(Boolean).join(' · '),
        link: trustedUrl(row.tcgplayer?.url, ['tcgplayer.com']) || `https://api.pokemontcg.io/v2/cards/${row.id}`,
        image: trustedUrl(row.images?.large || row.images?.small, ['images.pokemontcg.io']),
        thumbnail: trustedUrl(row.images?.small, ['images.pokemontcg.io'])
      };
    case 'disney':
      return {
        title: row.name, description: Array.isArray(row.films) ? row.films.slice(0, 3).join(' · ') : '',
        link: trustedUrl(row.sourceUrl, ['disney.fandom.com']) || trustedUrl(row.url, ['api.disneyapi.dev']),
        image: trustedUrl(row.imageUrl, ['static.wikia.nocookie.net', 'static.wikia.com'])
      };
  }
}

async function runSource(id, query, options = {}, deps = {}) {
  const source = sources.find(entry => entry.id === id);
  if (!source) return null;
  const terms = normalize(query).split(' ').filter(Boolean);
  const items = [];
  if (terms.length && (options.mediaKind !== 'videos' || source.supports.includes('video'))) {
    const payload = await deps.fetchText(source.searchUrl(query.trim()), {
      timeout: Math.min(Number(options.timeout) || 12000, 12000),
      headers: { accept: 'application/json', 'user-agent': deps.userAgent || 'MediaGatherer (https://github.com/darknigthmare/media-gatherer)' }
    });
    let rows = id === 'cheapshark' || id === 'freetogame' ? payload : payload?.data;
    if (id === 'disney' && rows?.name) rows = [rows];
    if (!Array.isArray(rows)) throw new Error(`Réponse inattendue de ${source.label}`);
    for (const row of rows) {
      const entry = row && parseEntry(id, row);
      if (typeof entry?.title !== 'string' || !entry.title.trim() || !entry.link) continue;
      const names = [entry.title, ...(entry.aliases || [])].map(normalize);
      if (!names.some(name => terms.every(word => name.includes(word)))) continue;
      const { title, link, description = '', image, thumbnail, trailer } = entry;
      const common = { title, link, description: description.slice(0, 400), trustedContext: true };
      if (image && options.mediaKind !== 'videos') {
        items.push({ ...common, type: 'image', url: image, thumbnail: thumbnail || image, bestDeclared: Boolean(thumbnail && image !== thumbnail) });
      }
      if (trailer && options.mediaKind !== 'photos') {
        items.push({
          ...common, type: 'video', title: `${title} · Bande-annonce`,
          url: `https://www.youtube.com/watch?v=${trailer}`, playback: 'embed',
          embedUrl: `https://www.youtube.com/embed/${trailer}`,
          thumbnail: thumbnail || image || `https://i.ytimg.com/vi/${trailer}/hqdefault.jpg`
        });
      }
    }
  }
  const collect = (kind, limit) => deps.dedupeBestMedia(items.filter(item => item.type === kind)
    .map(item => deps.enrichMedia(item, query, id, kind))).slice(0, Math.max(0, limit));
  const images = collect('image', options.imageLimit ?? 35);
  const videos = collect('video', options.videoLimit ?? 20);
  const pages = new Map([...images, ...videos].map(({ link, title }) => [link, { url: link, title }]));
  return {
    images, videos,
    status: {
      adapter: `${id}-api`, success: true, available: true, skipped: false,
      accounts: [], identityAliases: [], pagesDiscovered: 0, pagesCrawled: 0,
      directReachable: true, fallbackUsed: false,
      imagesCount: images.length, videosCount: videos.length,
      zeroReason: pages.size ? '' : 'no_matching_public_media',
      pageSamples: [...pages.values()], note: `API publique ${source.label}`
    }
  };
}

module.exports = { sources, runSource };
