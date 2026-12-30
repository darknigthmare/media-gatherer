const test = require('node:test');
const assert = require('node:assert/strict');
const { sources, runSource } = require('../src/sources/mediaCatalog');

function fixture(payload, checkUrl = () => {}) {
  return {
    async fetchText(url) {
      checkUrl(new URL(url));
      return payload;
    },
    enrichMedia: (item, query, sourceId, type) => ({ ...item, query, sourceId, type }),
    dedupeBestMedia: items => [...new Map(items.map(item => [item.url, item])).values()]
  };
}

test('Jikan filtre les œuvres adultes et les faux positifs, et construit le lien de la bande-annonce', async () => {
  const anime = {
    mal_id: 20, title: 'Naruto', title_japanese: 'ナルト', rating: 'PG-13 - Teens 13 or older',
    trailer: { youtube_id: 'pQqbQki2WBs' },
    images: { jpg: { large_image_url: 'https://cdn.myanimelist.net/images/anime/13/17405l.jpg' } }
  };
  const deps = fixture({ data: [anime, { ...anime, mal_id: 21, rating: 'Rx - Hentai' },
    { ...anime, mal_id: 22, title_japanese: '無関係', title: 'Other' }] }, url => {
    assert.equal(url.searchParams.get('sfw'), 'true');
    assert.equal(url.searchParams.get('q'), 'ナルト');
  });
  const result = await runSource('jikan', 'ナルト', {}, deps);
  assert.equal(result.images.length, 1);
  assert.equal(result.videos[0].embedUrl, 'https://www.youtube.com/embed/pQqbQki2WBs');
  assert.equal(result.status.pageSamples[0].url, 'https://myanimelist.net/anime/20');
  const posters = await runSource('jikan', 'ナルト', { mediaKind: 'photos' }, deps);
  assert.deepEqual(posters.videos, []);
  const blocked = await runSource('jikan', 'Naruto', {}, fixture({ data: [
    { ...anime, rating: 'R+ - Mild Nudity' },
    { ...anime, explicit_genres: [{ mal_id: 12, name: 'Hentai' }] }
  ] }));
  assert.equal(blocked.status.zeroReason, 'no_matching_public_media');
});

test('CheapShark et FreeToGame limitent les images aux jeux correspondants', async () => {
  const portal = { gameID: '541', steamAppID: '400', external: 'Portal', thumb: 'https://cdn.cloudflare.steamstatic.com/steam/apps/400/capsule_sm_120.jpg' };
  const shark = await runSource('cheapshark', 'Portal', {}, fixture([portal, portal, { ...portal, thumb: 'https://steamstatic.com.invalid/400.jpg' }], url => {
    assert.equal(url.searchParams.get('title'), 'Portal');
  }));
  assert.equal(shark.images.length, 1);
  assert.equal(shark.images[0].link, 'https://store.steampowered.com/app/400/');
  const warframe = { title: 'Warframe', freetogame_profile_url: 'https://www.freetogame.com/warframe', thumbnail: 'https://www.freetogame.com/g/57/thumbnail.jpg' };
  const free = await runSource('freetogame', 'warframe', {}, fixture([
    { ...warframe, title: 'Other title', thumbnail: 'https://www.freetogame.com/g/58/thumbnail.jpg' }, warframe
  ]));
  assert.deepEqual(free.images.map(image => image.title), ['Warframe']);
});

test('Pokémon TCG garde la grande image et sa miniature, borne les résultats et neutralise les guillemets', async () => {
  const card = { id: 'base1-58', name: 'Pikachu', images: {
    large: 'https://images.pokemontcg.io/base1/58_hires.png', small: 'https://images.pokemontcg.io/base1/58.png'
  } };
  const result = await runSource('pokemontcg', 'Pikachu', { imageLimit: 1 }, fixture({ data: [
    card, { ...card, id: 'swsh1-65', images: { small: 'https://images.pokemontcg.io/swsh1/65.png' } }
  ] }));
  assert.equal(result.status.imagesCount, 1);
  assert.equal(result.images[0].url, card.images.large);
  assert.equal(result.images[0].thumbnail, card.images.small);
  const url = new URL(sources.find(item => item.id === 'pokemontcg').searchUrl('name" OR "attack&pageSize=500'));
  assert.equal(url.searchParams.get('pageSize'), '30');
  assert.equal(url.searchParams.get('q').match(/"/g).length, 2);
});

test('Disney accepte objet et liste, refuse les liens hors domaine et signale les erreurs de format', async () => {
  const row = { name: 'Mickey Mouse', films: ['Fantasia'], sourceUrl: 'https://disney.fandom.com/wiki/Mickey_Mouse',
    imageUrl: 'https://static.wikia.nocookie.net/disney/images/mickey.png' };
  for (const data of [row, [row]]) {
    const result = await runSource('disney', 'mickey', {}, fixture({ data }));
    assert.equal(result.images[0].url, row.imageUrl);
    assert.equal(result.status.pageSamples.length, 1);
  }
  const rejected = await runSource('disney', 'mickey', {}, fixture({ data: [
    { ...row, sourceUrl: 'javascript:void(0)' }, { ...row, imageUrl: 'http://localhost/test.png' }
  ] }));
  assert.equal(rejected.images.length, 0);
  await assert.rejects(runSource('disney', 'mickey', {}, fixture({ error: 'invalid' })), /Réponse inattendue/);
  assert.equal(await runSource('unknown', 'mickey'), null);
});
