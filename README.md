# MediaGatherer

MediaGatherer est une application locale Node.js/Express pour rechercher, trier et enregistrer des médias publics. L’interface en français s’adapte aux ordinateurs et aux téléphones.

- **Explorer** permet de choisir les sources, le type de média et les filtres. Les réponses arrivent progressivement. Le journal et les diagnostics indiquent les erreurs par source.
- **Person Finder** regroupe les profils publics ou consentis, les alias, les comptes, les preuves, la chronologie, le graphe et les rapports.
- **Recherche inversée** compare une image aux résultats et favoris qui disposent d’une empreinte visuelle. L’analyse d’un fichier reste dans le navigateur. La recherche Web utilise une URL publique transmise au moteur choisi.
- **Recherche par lots** gère une file de 20 requêtes avec pause, reprise et annulation.
- **Favoris**, **Historique** et **Veilles** permettent de conserver des médias, de relancer des recherches et de surveiller les nouveautés. Les vérifications automatiques nécessitent une connexion et un onglet visible.
- **Connexions API** permet de renseigner et tester des identifiants personnels pour les services qui en demandent.

Le catalogue compte 206 entrées. Il regroupe 134 sources directes (48 généralistes, 15 sociales, 14 consacrées à l’identité et 57 réservées aux adultes) et 72 fonds spécialisés. SafeSearch est actif par défaut. Les sources réservées aux adultes exigent une confirmation de majorité. L’application ne contourne ni authentification, ni accès privé, ni abonnement.

La galerie **À découvrir** contient 12 images générées par IA livrées avec l’application. Les correspondances locales apparaissent séparément, sans modifier les compteurs Web. Les sources distantes dépendent de l’accès réseau, des quotas et, selon le service, de la présence d’une clé API.

Dans la visionneuse, utilisez les flèches pour naviguer et Échap pour fermer. La touche `/` place le curseur dans la recherche et `?` ouvre l’aide. Sur téléphone, le bouton **Actions** regroupe les téléchargements, les exports et l’actualisation.

## Rechercher par description

Saisissez quelques mots pour afficher dix suggestions locales. Parcourez-les avec ↑ et ↓, validez avec Entrée ou fermez avec Échap. Les requêtes récentes ne sont suggérées que si elles ont été enregistrées avec SafeSearch actif et sans confirmation adulte.

Activez **Recherche IA** et essayez « Je cherche des photos de montagnes dans la brume ». Un vocabulaire français et anglais extrait les termes destinés aux fournisseurs. Le mode strict conserve la requête exacte. Le modèle neuronal Ternlight Mini calcule sur votre appareil la proximité entre la description et les métadonnées des résultats. Il compare les textes, sans analyser les pixels. Le choix d’un tri explicite prend le dessus. Le premier usage télécharge environ 7,6 Mo depuis le serveur de l’application. Le modèle est optimisé pour l’anglais, les descriptions atypiques ou peu renseignées peuvent être moins bien classées.

**Doublons visuels** compare les images disponibles et regroupe les photos proches, même recadrées ou recompressées. Examinez les variantes avant de sélectionner la meilleure. Vous pouvez réafficher tous les originaux reçus. Les groupes sont indicatifs et une image inaccessible peut échapper à la comparaison. L’analyse démarre par 240 photos.

## Classer et télécharger

Dans **Collections**, classez vos favoris par dossiers et étiquettes. Créez des dossiers automatiques en définissant une règle. Exportez votre classement avant de changer de navigateur. Les dossiers, les règles et les étiquettes sont propres à ce navigateur.

Dans **Téléchargements**, sélectionnez des photos de la galerie ou des favoris. Depuis les résultats, utilisez **Ajouter à la file**. Les transferts peuvent être suspendus puis repris. La reprise au même octet nécessite une source compatible avec les requêtes HTTP Range et un validateur de version. Les autres fichiers reprennent au début. Le proxy accepte 32 Mio par média au maximum, le fournisseur et la plateforme d’hébergement peuvent imposer des limites inférieures. Les transferts utilisent IndexedDB, dans la limite de l’espace du navigateur.

**Apparence et appli** propose les modes clair, sombre ou système et quatre couleurs. Sur HTTPS ou localhost, installez l’application depuis un navigateur compatible. Après la première visite, la galerie et les ressources statiques sont disponibles hors connexion. Le modèle local est conservé après sa première utilisation. Le service worker ignore les appels API et les images distantes. Pour une nouvelle livraison, incrémentez la version du cache SHELL dans `public/sw.js`, et celle de MODEL si le moteur change.

## Choisir et tester les sources

Dans **Sources**, utilisez **Nouveautés** pour afficher les 12 nouvelles sources directes et les 72 fonds. Le filtre **Fonds spécialisés** limite la vue à 28 collections de la Library of Congress, 15 d’Internet Archive, 11 centres de la NASA et 18 dépôts de fichiers locaux de Wikipédia. Ces fonds utilisent quatre services communs, avec des filtres propres à chaque collection. Les ensembles du menu **Par thème** remplacent la sélection courante. Vous pouvez ajuster les cases, puis cocher **Mémoriser hors 18+** pour conserver vos choix sur cet appareil.

| Domaine | Nouvelles sources |
| --- | --- |
| Arts, photographie et patrimoine | Gallica (BnF), Art Institute of Chicago, Wellcome Collection, Finna, Museums Victoria |
| Livres et produits | Project Gutenberg via Gutendex, Open Food Facts |
| Jeux et animation | Jikan, CheapShark, FreeToGame, Pokémon TCG, Disney API |

Les nouvelles sources utilisent des API publiques sans clé obligatoire. Leur disponibilité peut varier selon le réseau, les quotas et les règles de chaque fournisseur. Dans **Tester une source**, choisissez le service et lancez la requête indiquée. Une réponse vide est distinguée d’une erreur réseau. Le bouton **Réessayer** relance uniquement les sources en échec ou interrompues, avec les paramètres de la recherche affichée.

Dans **Fiabilité des sources**, les tests portent sur les entrées visibles et configurées. Pour limiter le nombre de requêtes, choisissez d’abord un thème ou un filtre. Le taux de réponse inclut les recherches vides. Le taux de médias mesure les essais ayant rendu au moins un média. Les essais ignorés et les configurations manquantes sont exclus. Un test individuel et une recherche alimentent tous les deux les statistiques de votre espace. Export CSV disponible.

Les résultats se trient par pertinence, résolution, titre ou source. Le ZIP contient les photos filtrées et un manifeste. Pour exporter les métadonnées des photos et vidéos, choisissez JSON, CSV ou Markdown. Un lien public ne constitue pas une autorisation de réutilisation.

Sur Vercel, sans stockage durable, les données du serveur peuvent disparaître. Le navigateur conserve l’historique, les lots et une copie des veilles. Si une veille disparaît du serveur, utilisez **Restaurer**. Pour un lot interrompu, la reprise concerne les requêtes restantes. Le verrou contre les traitements simultanés est local à chaque processus serveur.

## Démarrage local

Node.js 24 est recommandé.

```powershell
npm ci
npm start
```

Ouvrir ensuite [http://localhost:3000](http://localhost:3000).

## Verification

```powershell
npm run qa
npm run test:e2e:browser
npm audit
npm run audit:source-contracts
npm run audit:sources -- --base http://127.0.0.1:3000
```

Les tests Node et la compilation Windows fonctionnent sans navigateur. La commande `npm run test:e2e:browser` exécute les parcours de l’application et les tests de doublons avec Chrome, Chromium ou Edge. Si nécessaire, indiquez le chemin du navigateur dans `CHROME_BIN`. Pour ne tester que les transformations d’images, utilisez `npm run test:duplicates`.

L’audit utilise par défaut les sources accessibles avec SafeSearch. Les tests réservés aux adultes nécessitent une confirmation explicite de majorité.

`npm run qa` verifie la syntaxe du serveur et du frontend, puis execute les tests Node des contrats API/DOM, des icones, de la pertinence, des alias, du dedoublonnage, des exports et de la protection SSRF.

## Executable Windows

```powershell
npm run build:exe
```

Le binaire autonome est cree dans `dist/MediaGatherer.exe`. Au premier lancement, les donnees sont creees dans `dist/data/`, a cote du binaire. Le fichier EXE n'est pas versionne dans Git : il est destine aux releases GitHub.

La signature Authenticode est disponible avec `npm run sign:exe` lorsqu'un certificat PFX valide est fourni. Voir [docs/WINDOWS_SIGNING.md](docs/WINDOWS_SIGNING.md). Aucun certificat auto-signe n'est cree en fallback.

## Configuration

Copier les valeurs utiles de `.env.example` dans `.env` :

- `PORT` : port local, `3000` par defaut.
- `MEDIAGATHERER_DATA_DIR` : dossier de stockage local personnalise.
- `MEDIAGATHERER_SESSION_TTL_DAYS` : retention d'une session de donnees Vercel, `30` jours par defaut et `365` maximum.
- `CORS_ORIGINS` : origines navigateur autorisees, separees par des virgules.
- `APP_WRITE_TOKEN` : protection facultative des routes de modification. Sur une instance partagee, le jeton se saisit dans l'onglet Connexions et devient un cookie `HttpOnly` de deux heures; il n'est ni conserve ni exporte.
- `GOOGLE_API_KEY` : cle requise pour Google Programmable Search. `GOOGLE_CX` est facultatif et remplace le moteur public preconfigure `155c4d451e53743c2`.
- `BRAVE_API_KEY`, `FLICKR_API_KEY`, `YOUTUBE_API_KEY` : APIs officielles correspondantes.
- `TMDB_API_KEY`, `IMGUR_CLIENT_ID`, `TUMBLR_API_KEY` : metadonnees et medias publics correspondants.
- `TWITCH_CLIENT_ID` et `TWITCH_CLIENT_SECRET` : app auth Twitch Helix pour les clips publics.
- `MASTODON_INSTANCE` et `MASTODON_ACCESS_TOKEN` : instance et jeton personnel facultatif pour la resolution distante.
- `PEERTUBE_INSTANCE` : instance PeerTube interrogee.
- `SEARXNG_INSTANCE` : URL d'une instance personnelle/autorisant la sortie JSON.
- `LEMMY_INSTANCE` et `LEMMY_ACCESS_TOKEN` : instance Lemmy et jeton personnel facultatif.
- `PIXELFED_INSTANCE` et `PIXELFED_ACCESS_TOKEN` : instance Pixelfed et jeton personnel facultatif.
- `GITHUB_TOKEN` : jeton personnel facultatif, utile pour augmenter le quota de recherche d'utilisateurs publics.
- `PODCAST_INDEX_API_KEY` et `PODCAST_INDEX_API_SECRET` : identifiants officiels Podcast Index.
- `PEXELS_API_KEY` et `GIPHY_API_KEY` : cles officielles pour leurs recherches photo/video/GIF.
- `GELBOORU_API_KEY`, `GELBOORU_USER_ID`, `DANBOORU_LOGIN` et `DANBOORU_API_KEY` : identifiants personnels facultatifs pour les quotas des API booru.
- `STASHDB_API_KEY` : votre cle personnelle StashDB; aucune cle partagee n'est fournie.
- `KV_REST_API_URL` et `KV_REST_API_TOKEN` : stockage Upstash Redis REST durable sur Vercel.

Les identifiants saisis dans l'onglet Connexions sont isoles par session navigateur, expires apres deux heures, restent uniquement en memoire serveur et ne sont pas exportes.

## Recherche et diagnostics

- Les resultats arrivent source par source pendant que la recherche continue.
- Les modes `strict`, `smart` et `broad` controlent la preuve textuelle exigee; `smart` est le mode par defaut afin de conserver les medias d'un compte public valide.
- Une page de compte publique validee peut etre extraite entierement sans imposer le nom dans chaque media.
- Wayback decouvre d'abord les domaines via la recherche officielle, complete les usernames avec des domaines personnels probables, puis lit les medias CDX avec `matchType=domain`, sans filtre de nom.
- Chaque source expose un statut, le nombre brut, le nombre retenu, les pages ouvertes et une raison explicite en cas de zero.
- `/api/sources/adapters` indique le transport reel, l'authentification, l'etat de configuration, les domaines, les fallbacks et le canari public de chaque source.
- L'audit live verifie aussi la pertinence des echantillons, les miniatures manquantes et les faux positifs, au lieu de se limiter au code HTTP.
- L'audit live choisit le canari adapte a chaque transport : username brut pour Telegram/GitHub, domaine pour les archives, nom public pour les bases d'identite et terme media pour les moteurs.
- Le navigateur conserve pendant 30 jours les resultats par requete, selection de sources et niveau adulte; une relance ou un refresh les restaure avant d'ajouter les nouveautes.
- Les diagnostics et la longue liste NSFW sont des tiroirs a hauteur bornee avec defilement interne.
- Les sources NSFW distinguent acces direct, fallback moteur, blocage, limitation de debit et indisponibilite reseau.
- Phun Forum, PlanetSuzy et Bellazon utilisent leur recherche publique avant les fallbacks moteurs.
- Eporner utilise son API publique en priorite, puis repasse sur la recherche HTML et les moteurs publics si elle ne repond pas.
- La meilleure URL connue est conservee lors du dedoublonnage ; la qualite distingue `Original confirme`, `Meilleure version declaree`, `Miniature seulement` et `Qualite non verifiee`.
- Les dimensions sont confirmees progressivement lorsque le navigateur charge vraiment le fichier principal, sans retarder les resultats.
- Les alias ne sont proposes qu'avec une preuve de profil ou de nom public ; les liens sortants des hubs publics restent des candidats a verifier et les chemins techniques de forum sont exclus.
- Un alias trouve ouvre un panneau d'actions : rechercher, fusionner ses medias avec les resultats visibles, l'envoyer vers une fiche Person Finder ou le rejeter. La confiance, les sources et les preuves restent attachees au candidat.
- Person Finder separe les alias a verifier, confirmes et rejetes. Un alias confirme devient un terme de recherche direct; un rejet n'est pas reintroduit silencieusement par la resolution d'identite suivante.
- La resolution d'identite croise Wikidata, les reseaux publics et les hubs de liens avant la recherche Person Finder.
- Person Finder distribue equitablement le budget de requetes entre le nom, les alias, les usernames et les comptes confirmes. Telegram ne recoit qu'un username brut; les archives privilegient les URLs/domaines de comptes confirmes.
- Chaque recherche Person Finder conserve les couples identite/source planifies, interroges, ignores ou en erreur et leur nombre de resultats.
- Les resultats Person Finder sont conserves requete par requete et apparaissent dans la galerie pendant que la recherche continue.
- La galerie Person Finder est filtree et defilable, avec statut, ouverture de source et tiroir de preuves.
- Le graphe relationnel et le rapport n'exposent que les alias, comptes, medias et preuves publics.
- Coomer interroge uniquement un profil exact et remonte ses metadonnees d'identite; ses publications et medias ne sont pas reextraits.
- Telegram accepte un username exact, parcourt au maximum 40 messages de `t.me/s/<username>` et conserve les images, videos, miniatures et URLs de preuve du canal public correspondant.
- Les empreintes dHash sont calculees apres affichage via le proxy local, sans retarder l'arrivee progressive des resultats.
- Une veille sauvegardee peut etre activee toutes les 15 minutes a une semaine. Le planificateur tourne uniquement tant que l'application locale ou l'EXE reste ouvert, execute une seule veille due a la fois et expose seulement les nouveaux medias depuis le dernier baseline.

## Stockage

En local et dans l'EXE, l'historique, la collection, les profils, les couvertures Person Finder, le cache, la queue et les veilles sont durables dans `data/mediagatherer.store.json`. Les collections sont bornees afin d'eviter une croissance illimitee.

Sur Vercel, chaque navigateur recoit un identifiant `HttpOnly` et un magasin distinct. Le stockage fichier reste temporaire, mais aucune collection, fiche personne ou historique n'est partage avec une autre session. Si `KV_REST_API_URL` et `KV_REST_API_TOKEN` sont configures, chaque session est hydratee et repliquee dans sa propre cle Upstash Redis REST avec la retention configuree. Sans ces variables, l'interface indique le mode volatil isole.

## Securite et limites

- URLs publiques HTTP(S) uniquement, ports 80/443, redirections revalidees.
- Blocage des IP locales/privees et de leur resolution DNS.
- CORS restreint, CSP/Helmet, limites de debit et tailles de reponse bornees.
- Ecritures Vercel isolees par cookie navigateur `HttpOnly` et `SameSite=Strict`; identifiants API limites a deux heures en memoire.
- Proxy media limite a 32 Mio et flux binaires generiques refuses sans extension media.
- Person Finder interdit l'adresse privee, le telephone prive et la localisation temps reel.
- Les recherches NSFW sont bloquees sans confirmation 18+; Person Finder les interdit aussi lorsqu'une annee de naissance rend la majorite impossible a confirmer.
- Les sites qui exigent JavaScript, une connexion, une region autorisee ou qui bloquent les robots peuvent rester indisponibles. Le diagnostic doit alors l'indiquer, sans simuler de resultat.

Voir aussi [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), [docs/WINDOWS_SIGNING.md](docs/WINDOWS_SIGNING.md), [docs/AUDIT_1.8.0_2026-07-26.md](docs/AUDIT_1.8.0_2026-07-26.md), [docs/AUDIT_COMPLEMENT_1.7.1_2026-07-26.md](docs/AUDIT_COMPLEMENT_1.7.1_2026-07-26.md), [docs/audits/2026-07-26/telegram-public.md](docs/audits/2026-07-26/telegram-public.md), [docs/audits/2026-07-26/sources-live-complete.md](docs/audits/2026-07-26/sources-live-complete.md), [docs/MEDIA_FINDER_NSFW_AUDIT.md](docs/MEDIA_FINDER_NSFW_AUDIT.md) et [docs/NSFW_SOURCE_MATRIX_2026-07-14.md](docs/NSFW_SOURCE_MATRIX_2026-07-14.md).
