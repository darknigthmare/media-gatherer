// Use a small FR/EN vocabulary to prime the English sentence encoder.
// Keep proper names and unknown words intact for the providers.
(function (root) {
  const clean = value => String(value || '').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/['’]/g,' ').replace(/[^\p{L}\d]+/gu,' ').trim();
  const topics = [
    ['montagne alpes sommet massif alpin montagneux montagneuse', 'mountain', 'Alpes enneigées|Sommets au lever du soleil|Randonnée dans les Dolomites|Reflets sur un lac alpin'],
    ['mer ocean plage vague eau litoral littoral marin cote bord rivage turquoise', 'ocean', 'Côte sauvage|Vagues en vue aérienne|Plages au coucher du soleil|Fonds marins'],
    ['foret arbre bois jungle vegetation', 'forest', 'Forêt dans la brume|Sentier en automne|Forêt tropicale|Canopée vue du ciel'],
    ['ville rue urbain urbaine paris tokyo londres', 'city', 'Paris de nuit|Tokyo sous la pluie|Architecture de rue|Ville en vue aérienne'],
    ['architecture batiment immeuble monument maison', 'architecture', 'Architecture minimaliste|Façades historiques|Intérieurs modernes|Escaliers en spirale'],
    ['portrait visage personne gens sourire femme homme', 'portrait', 'Portrait en lumière naturelle|Portrait noir et blanc|Portrait en studio|Photographie de rue'],
    ['etoile galaxie univers espace spatial nasa fusee nebuleuse astronomie planete', 'space', 'Voie lactée|Apollo 11|Nébuleuse d’Orion|Télescope James Webb'],
    ['auto voiture vehicule automobile bolide', 'car', 'Voiture de collection|Rallye en montagne|Voiture de sport|Automobile vintage'],
    ['faune animal animaux felin sauvage oiseau chat chien', 'wildlife', 'Félins sauvages|Oiseaux en vol|Faune des Alpes|Animaux de la savane'],
    ['peinture tableau art musee peintre monet', 'art', 'Peinture impressionniste|Claude Monet|Art abstrait|Estampes japonaises'],
    ['jeu jeux anime manga animation', 'animation', 'Animation japonaise|Décors de jeux vidéo|Personnages de manga|Bandes-annonces'],
    ['histoire ancien ancienne archive historique carte', 'history', 'Archives photographiques|Cartes anciennes|Affiches historiques|Films d’archives']
  ];
  const translations = {
    montagne:'mountain', sommet:'peak', alpes:'alps', alpin:'alpine', foret:'forest', arbre:'tree', bois:'woodland', brume:'mist', brouillard:'fog', brumeux:'misty',
    lac:'lake', riviere:'river', cascade:'waterfall', mer:'sea', ocean:'ocean', vague:'wave', eau:'water', plage:'beach', sable:'sand', phare:'lighthouse', ile:'island',
    paysage:'landscape', nature:'nature', desert:'desert', neige:'snow', enneige:'snowy', enneigee:'snowy', ciel:'sky', nuage:'cloud', pluie:'rain', orage:'storm',
    soleil:'sun', aube:'sunrise', aurore:'dawn', nuit:'night', nocturne:'night', soir:'evening', matin:'morning', lumiere:'light', ombre:'shadow', fleur:'flower', jardin:'garden',
    automne:'autumn', printemps:'spring', ete:'summer', hiver:'winter', rouge:'red', bleu:'blue', bleue:'blue', vert:'green', verte:'green', blanc:'white', noir:'black', dore:'golden', doree:'golden',
    ville:'city', rue:'street', urbain:'urban', urbaine:'urban', japon:'japan', italie:'italy', france:'france', maison:'house', batiment:'building', pont:'bridge', chateau:'castle',
    voiture:'car', auto:'car', velo:'bicycle', train:'train', avion:'airplane', route:'road', voyage:'travel', randonnee:'hiking',
    femme:'woman', homme:'man', visage:'face', sourire:'smile', enfant:'child', personne:'person', animal:'animal', animaux:'wildlife', sauvage:'wild', felin:'feline',
    chat:'cat', chien:'dog', oiseau:'bird', cheval:'horse', poisson:'fish', papillon:'butterfly', sous:'under', espace:'space', etoile:'star', etoilee:'starry', galaxie:'galaxy', lune:'moon', planete:'planet',
    fusee:'rocket', musee:'museum', peinture:'painting', tableau:'painting', histoire:'history', historique:'historical', carte:'map', ancien:'old', ancienne:'old',
    reflet:'reflection', aerienne:'aerial', aerien:'aerial', sans:'without', coucher:'sunset', lever:'sunrise', fond:'background', minimaliste:'minimalist', abstrait:'abstract'
  };
  const omit = new Set(('le la les un une des du de dans sur avec au aux cet cette et qui il elle ou l d a en par pour moi je j me m tu veux voudrais aimerais cherche recherche trouver trouve montre montrer affiche voir peux peut on s il te plait aux est sont font image images photo photos photographie photographies video videos illustration illustrations representant montrant ou voit grand grande magnifique beau belle').split(' '));
  const singular = word => word.length > 3 && word.endsWith('s') ? word.slice(0,-1) : word;
  function interpret(text) {
    const normalized = clean(text).replace(/coucher (du |de )?soleil/g,'sunset').replace(/lever (du |de )?soleil/g,'sunrise').replace(/voie lactee/g,'milky way').replace(/noir et blanc/g,'monochrome');
    const words = normalized.split(' ').filter(token => token && !omit.has(token));
    const key = words.map(word => translations[word] || translations[singular(word)] || word);
    const web = [...new Set(key)].slice(0,8).join(' ').slice(0,160) || text.trim();
    return { web, normalized, vector: web + ' ' + words.join(' ') };
  }
  function suggest(input, history = [], kind = 'both') {
    const raw = String(input).trim().replace(/\s+/g,' ');
    const term = clean(raw);
    if (!term) return [];
    const words = term.split(' ').map(singular);
    const suggestions = new Map();
    function add(label, reason) {
      const key = clean(label);
      if (!key || key === term || suggestions.has(key) || label.length > 160 || /[\u0000-\u001f]/.test(label)) return;
      suggestions.set(key, { label, reason });
    }
    for (const item of history) {
      if (item?.options?.safeSearch !== true || item.options.adultConfirmed || typeof item.query !== 'string') continue;
      if (clean(item.query).startsWith(term)) add(item.query, 'Historique');
      if (suggestions.size >= 3) break;
    }
    const group = topics.find(([keys,en]) => [...keys.split(' '),en].some(key => words.some(word => word === key || word.length >= 3 && key.startsWith(word))));
    const endings = kind === 'videos'
      ? ['en mouvement', 'en 4K', 'au ralenti', 'en accéléré', 'documentaire', 'en vue aérienne', 'en animation', 'en caméra embarquée', 'film d’archives', 'reportage', 'en plan large']
      : ['en haute résolution', 'en noir et blanc', 'en gros plan', 'en lumière naturelle', 'vue panoramique', 'en illustration', 'en fond d’écran', 'en peinture', 'archives', 'en format vertical', 'style vintage'];
    const base = raw.slice(0,131).trimEnd();
    if (group && words.length === 1 && kind !== 'videos') {
      const prefix = group[0].split(' ').find(key => key.startsWith(words[0])) || group[1];
      const related = group[2].split('|');
      for (const label of related) {
        if (clean(label).includes(words[0])) add(label,'Inspiration');
      }
      if (prefix === group[0].split(' ')[0] || prefix === group[1]) {
        for (const label of related) add(label,'Même thème');
      }
    }
    for (const ending of endings) add(base + ' ' + ending, 'Préciser');
    return [...suggestions.values()].slice(0,10);
  }
  const api = { interpret, suggest };
  if (typeof module !== 'undefined') module.exports = api;
  else root.MediaIntent = api;
})(globalThis);
