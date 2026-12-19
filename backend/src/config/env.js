/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const path = require('path');
// Chargement du .env : par défaut il est recherché dans le cwd (backend/ en
// développement local), mais il vit à la RACINE du dépôt (geek0thek/.env) :
// on retente depuis deux chemins connus sans jamais ÉCRASER une variable déjà
// définie (dotenv ne remplace pas l'existant — l'environnement Docker/CI garde
// donc toujours le priorité sur un .env local).
require('dotenv').config();
for (const dir of [path.join(__dirname, '..', '..', '..'), process.cwd()]) {
  try {
    require('dotenv').config({ path: path.join(dir, '.env') });
  } catch (_) {
    /* fichier absent : rien à faire (le fallback sans clé prend le relais) */
  }
}

const toInt = (value, fallback) => {
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: toInt(process.env.PORT, 8080),

  db: {
    host: process.env.DB_HOST || 'localhost',
    port: toInt(process.env.DB_PORT, 5432),
    user: process.env.DB_USER || 'vinyl',
    password: process.env.DB_PASSWORD || 'vinyl',
    database: process.env.DB_NAME || 'geek0thek',
  },

  jwt: {
    secret: process.env.JWT_SECRET || 'dev-secret-a-changer-en-production',
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  },

  // IP / port de la VM cible (accès direct ou reverse proxy externe).
  appHostIp: process.env.APP_HOST_IP || 'your_vm_ip_adress',
  appPort: toInt(process.env.APP_PORT, 80),

  // Origine(s) autorisée(s) pour le CORS : liste explicite via CORS_ORIGIN
  // (séparée par des virgules — domaines / ports de staging ou reverse proxy)
  // + origines dérivées dynamiquement de APP_HOST_IP / APP_PORT (http/https,
  // avec et sans port) pour couvrir tous les accès légitimes à la webapp.
  corsOrigins: (() => {
    const origins = new Set();
    for (const origin of (process.env.CORS_ORIGIN || 'http://your_vm_ip_adress').split(',')) {
      const trimmed = origin.trim();
      if (trimmed) origins.add(trimmed);
    }
    const host = process.env.APP_HOST_IP || 'your_vm_ip_adress';
    for (const protocol of ['http', 'https']) {
      origins.add(`${protocol}://${host}`);
      if (process.env.APP_PORT) origins.add(`${protocol}://${host}:${toInt(process.env.APP_PORT, 80)}`);
    }
    return [...origins];
  })(),

  // URL publique de l'application (liens cliquables des e-mails de
  // notification). Défaut : origine du CORS (reverse proxy / VM cible).
  appUrl: process.env.APP_URL || 'http://your_vm_ip_adress',

  // ------------------------------------------------------------
  // SMTP — service d'envoi d'e-mails (Nodemailer, cf. utils/emailService.js).
  // Chaque utilisateur configure SON serveur SMTP via le .env local :
  //   SMTP_HOST  : hôte du serveur SMTP (ex. mail.igerarts.be)
  //   SMTP_PORT  : port (465 = TLS implicite, 587 = STARTTLS) — défaut 465
  //   SMTP_USER  : identifiant de connexion SMTP
  //   SMTP_PASS  : mot de passe / app password SMTP
  //   SMTP_FROM  : expéditeur « Nom <adresse> » (optionnel, repli SMTP_USER)
  // Si SMTP_HOST / SMTP_USER / SMTP_PASS sont absents, l'envoi d'e-mails est
  // DÉSACTIVÉ proprement (avertissement en console, jamais de crash).
  // ------------------------------------------------------------
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: toInt(process.env.SMTP_PORT, 465),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || '',
    // Force explicite du mode TLS (true = 465 implicite, false = STARTTLS).
    // null = déduit automatiquement à partir du port (défaut).
    secure: process.env.SMTP_SECURE === undefined
      ? null
      : process.env.SMTP_SECURE === 'true',
  },

  // ------------------------------------------------------------
  // Logo des e-mails — en-tête visuel de marque (cf. utils/emailService.js).
  // URL PUBLIQUE ABSOLUE (https://…) sans authentification, servie par le
  // frontend (dossier public/ copié dans dist/ au build, nginx) :
  //   défaut : <APP_URL>/img/logo-email.png
  // Surcharge possible via EMAIL_LOGO_URL (ex. CDN dédié).
  // ------------------------------------------------------------
  emailLogoUrl: process.env.EMAIL_LOGO_URL || '',

  // Stockage local des jaquettes (volume Docker ./uploads -> /app/uploads)
  uploadDir: process.env.UPLOAD_DIR
    ? path.resolve(process.env.UPLOAD_DIR)
    : path.join(__dirname, '..', '..', 'uploads'),
  // Sous-dossier des couvertures de BD
  comicUploadDir: path.join(
    process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(__dirname, '..', '..', 'uploads'),
    'comics'
  ),
  // Sous-dossier des photos / logos d'ARTISTES (entité Artiste — grille « Mes Disques »)
  artistUploadDir: path.join(
    process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(__dirname, '..', '..', 'uploads'),
    'artists'
  ),
  // Sous-dossier des images / logos de SÉRIES (entité Série — tomes BD regroupés
  // par série, image auto Open Library / Google Books ou upload manuel « seriesImage »)
  seriesUploadDir: path.join(
    process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(__dirname, '..', '..', 'uploads'),
    'series'
  ),
  // Sous-dossier des couvertures de JEUX VIDÉO (module /api/games)
  gameUploadDir: path.join(
    process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(__dirname, '..', '..', 'uploads'),
    'games'
  ),
  // Sous-dossier des couvertures de LIVRES & MAGAZINES (module /api/books-magazines)
  bookUploadDir: path.join(
    process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(__dirname, '..', '..', 'uploads'),
    'books'
  ),
  // Sous-dossier des couvertures de JEUX DE RÔLE / PLATEAUX (module /api/tabletop)
  tabletopUploadDir: path.join(
    process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(__dirname, '..', '..', 'uploads'),
    'tabletop'
  ),
  // Sous-dossier des couvertures de FILMS & SÉRIES (module /api/movies)
  movieUploadDir: path.join(
    process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(__dirname, '..', '..', 'uploads'),
    'movies'
  ),
  maxUploadMb: toInt(process.env.MAX_UPLOAD_MB, 10),

  // Quota de STOCKAGE DB par utilisateur (colonne « Volume DB » de la page
  // admin) : valeur PAR DÉFAUT en Mo, appliquée à tout compte dont
  // users.storage_quota_bytes n'est pas définie explicitement. Valeur <= 0
  // -> quota nul : le pourcentage affiché est alors 0 % (jamais de division
  // par zéro — cf. computeStoragePercent).
  userStorageQuotaMb: toInt(process.env.USER_STORAGE_QUOTA_MB, 100),

  // Google Books / Open Library — import de BD par ISBN
  books: {
    userAgent: 'Geek0thek-ComicsApp/1.0 (médiathèque BD, usage personnel)',
  },

  // API Last.fm — PRIORITÉ 1 pour la photo / logo d'artiste des disques.
  // La clé publique suffit (artist.search / artist.getInfo en GET).
  // LASTFM_SHARED_SECRET documente le compte développeur (métadonnées).
  lastfm: {
    apiUrl: process.env.LASTFM_API_URL || 'https://ws.audioscrobbler.com/2.0/',
    apiKey: process.env.LASTFM_API_KEY || '',
    sharedSecret: process.env.LASTFM_SHARED_SECRET || '',
    userAgent: process.env.LASTFM_USER_AGENT || 'Geek0thek/1.0.0 (contact@example.com)',
  },

  // API MusicBrainz (+ Cover Art Archive) — import par code-barres.
  // Aucune clé requise : seul un User-Agent identifiable est attendu.
  musicbrainz: {
    apiUrl: process.env.MUSICBRAINZ_API_URL || 'https://musicbrainz.org',
    coverArtUrl: process.env.COVERART_API_URL || 'https://coverartarchive.org',
    userAgent: process.env.MUSICBRAINZ_USER_AGENT || 'Geek0thek/1.0.0 (contact@example.com)',
  },

  // API Discogs — recherche par code-barres en complément de MusicBrainz.
  // Exige un jeton personnel (https://www.discogs.com/settings/developers)
  // + un User-Agent identifiable. Quota par défaut : 25 requêtes/min.
  discogs: {
    apiUrl: process.env.DISCOGS_API_URL || 'https://api.discogs.com',
    token: process.env.DISCOGS_TOKEN || '',
    userAgent: process.env.DISCOGS_USER_AGENT || 'Geek0thek/1.0.0 (contact@example.com)',
    rateLimitPerMinute: toInt(process.env.DISCOGS_RATE_LIMIT_PER_MINUTE, 25),
  },

  // ------------------------------------------------------------
  // API JEUX VIDÉO — recherche / import de jeux (module /api/games/search) :
  // RAWG, Steam Web API, IGDB (via jeton OAuth2 Twitch) et Open-Source-Games.
  // Toutes les intégrations sont OPTIONNELLES : sans clé, le service
  // correspondant est désactivé proprement (message explicite, jamais de
  // crash — cf. utils/rawgClient.js, steamClient.js, igdbClient.js,
  // openSourceGamesClient.js).
  // ------------------------------------------------------------

  // RAWG API (https://rawg.io/apidocs) — clé gratuite (https://rawg.io/auth).
  rawg: {
    apiUrl: process.env.RAWG_API_URL || 'https://api.rawg.io/api',
    apiKey: process.env.RAWG_API_KEY || '',
    userAgent: process.env.RAWG_USER_AGENT || 'Geek0thek/1.0.0 (contact@example.com)',
  },

  // Steam — deux hôtes distincts :
  //  - apiUrl        : API du STORE (storesearch / appdetails publics) ;
  //  - partnerApiUrl : Web API PARTENAIRE (IPlayerService, clé requise —
  //                    https://partner.steamgames.com/doc/webapi).
  // STEAM_ID (optionnel) : identifiant Steam64 du compte dont on lit la
  // bibliothèque.
  steam: {
    apiUrl: process.env.STEAM_API_URL || 'https://store.steampowered.com/api',
    partnerApiUrl: process.env.STEAM_PARTNER_API_URL || 'https://api.steampowered.com',
    apiKey: process.env.STEAM_API_KEY || '',
    steamId: process.env.STEAM_ID || '',
    userAgent: process.env.STEAM_USER_AGENT || 'Geek0thek/1.0.0 (contact@example.com)',
  },

  // IGDB API (https://api.igdb.com/v4) — exige un jeton OAuth2 TWITCH :
  // application Twitch gratuite (https://dev.twitch.tv/console/apps), le jeton
  // client_credentials est obtenu côté serveur puis mis en cache mémoire
  // jusqu'à expiration (cf. utils/igdbClient.js).
  igdb: {
    apiUrl: process.env.IGDB_API_URL || 'https://api.igdb.com/v4',
    userAgent: process.env.IGDB_USER_AGENT || 'Geek0thek/1.0.0 (contact@example.com)',
  },

  // Identifiants Twitch (jeton OAuth2 client_credentials pour IGDB).
  twitch: {
    tokenUrl: process.env.TWITCH_TOKEN_URL || 'https://id.twitch.tv/oauth2/token',
    clientId: process.env.TWITCH_CLIENT_ID || '',
    clientSecret: process.env.TWITCH_CLIENT_SECRET || '',
  },

  // Open-Source-Games API (https://open-source-games.com/api) — API publique,
  // aucune clé requise (quota 100 req/min).
  openSourceGames: {
    apiUrl: process.env.OPEN_SOURCE_GAMES_API_URL || 'https://open-source-games.com/api',
    userAgent: process.env.OPEN_SOURCE_GAMES_USER_AGENT || 'Geek0thek/1.0.0 (contact@example.com)',
  },

  // ------------------------------------------------------------
  // API JEUX DE RÔLE / PLATEAUX — recherche / import (module
  // /api/tabletop/search) : BGG XML API2 + The BGDB. Toutes les
  // intégrations sont OPTIONNELLES : sans clé, la source est signalée
  // « unconfigured » dans la réponse (jamais d'erreur fatale — cf.
  // utils/bggClient.js et utils/thebgdbClient.js).
  // ------------------------------------------------------------

  // BGG XML API2 (https://boardgamegeek.com/wiki/page/BGG_XML_API2) —
  // recherche / détails de jeux de plateau ET de rôle (thingtypes boardgame
  // + rpgitem). EXIGE un jeton d'application (Bearer) : sans BGG_API_TOKEN,
  // la source est désactivée proprement. Jeton obtenu après enregistrement de
  // l'application sur https://boardgamegeek.com/applications.
  bgg: {
    apiUrl: process.env.BGG_API_URL || 'https://boardgamegeek.com/xmlapi2',
    token: process.env.BGG_API_TOKEN || '',
    userAgent: process.env.BGG_USER_AGENT || 'Geek0thek/1.0.0 (contact@example.com)',
    // Délai minimum entre deux requêtes BGG (BGG recommande ~5 s).
    minIntervalMs: toInt(process.env.BGG_MIN_INTERVAL_MS, 5000),
  },

  // The BGDB (https://thebgdb.org/fr/developers) — API JSON PUBLIQUE de jeux
  // de société : lecture gratuite SANS clé (60 req/min, 2000/jour par adresse).
  // Un jeton gratuit (THEBGDB_API_TOKEN, créé sur la page de compte) relève les
  // limites (90 req/min, 3000/jour) — envoyé en `Authorization: Bearer bgdb_…`.
  thebgdb: {
    apiUrl: process.env.THEBGDB_API_URL || 'https://api.thebgdb.org/v1',
    token: process.env.THEBGDB_API_TOKEN || '',
    userAgent: process.env.THEBGDB_USER_AGENT || 'Geek0thek/1.0.0 (contact@example.com)',
  },

  // ------------------------------------------------------------
  // API FILMS & SÉRIES — recherche / import (module /api/movies/search) :
  // TMDb (The Movie Database), OMDb API et TVmaze. Toutes les intégrations
  // sont OPTIONNELLES : sans clé, la source est signalée « unconfigured »
  // dans la réponse (jamais d'erreur fatale — cf. utils/tmdbClient.js,
  // omdbClient.js, tvmazeClient.js). TVmaze est une API publique SANS clé :
  // toujours active.
  // ------------------------------------------------------------

  // TMDb (https://www.themoviedb.org/documentation/api) — recherche / détails
  // de FILMS et de SÉRIES. Authentification : clé API v3 (TMDB_API_KEY,
  // gratuite — https://www.themoviedb.org/settings/api) OU jeton d'accès en
  // lecture TMDB_READ_ACCESS_TOKEN (API v4, prioritaire s'il est renseigné).
  tmdb: {
    apiUrl: process.env.TMDB_API_URL || 'https://api.themoviedb.org/3',
    imageBaseUrl: process.env.TMDB_IMAGE_BASE_URL || 'https://image.tmdb.org/t/p',
    apiKey: process.env.TMDB_API_KEY || '',
    readAccessToken: process.env.TMDB_READ_ACCESS_TOKEN || '',
    userAgent: process.env.TMDB_USER_AGENT || 'Geek0thek/1.0.0 (contact@example.com)',
  },

  // OMDb API (https://www.omdbapi.com/api) — recherche par titre (s=…) ou par
  // identifiant IMDb (i=…). Exige une clé gratuite (OMDB_API_KEY,
  // https://www.omdbapi.com/apikey.aspx). Quota : 1000 requêtes/jour.
  omdb: {
    apiUrl: process.env.OMDB_API_URL || 'https://www.omdbapi.com',
    apiKey: process.env.OMDB_API_KEY || '',
    userAgent: process.env.OMDB_USER_AGENT || 'Geek0thek/1.0.0 (contact@example.com)',
  },

  // TVmaze (https://www.tvmaze.com/documentation) — API PUBLIQUE de séries TV,
  // aucune clé requise (usage raisonnable attendu : timeout propre + cache
  // in-memory dans le client).
  tvmaze: {
    apiUrl: process.env.TVMAZE_API_URL || 'https://api.tvmaze.com',
    userAgent: process.env.TVMAZE_USER_AGENT || 'Geek0thek/1.0.0 (contact@example.com)',
  },

  // GitHub — indicateur de mise à jour (dépôt vs version déployée).
  // GITHUB_REPO : dépôt de référence (défaut Irwin0812/geek0thek).
  // GITHUB_BRANCH : branche de référence pour la comparaison (défaut « main »)
  // — surchargeable par instance (ex. « demo »).
  // GITHUB_TOKEN : jeton personnel OPTIONNEL — sans lui, l'API publique est
  // utilisée (60 req/h par IP, largement suffisant pour une vérification
  // ponctuelle au chargement de l'app). LOCAL_REPO_DIR : répertoire du dépôt
  // git déployé (monté en lecture seule dans le conteneur backend).
  github: {
    repo: process.env.GITHUB_REPO || 'Irwin0812/geek0thek',
    branch: process.env.GITHUB_BRANCH || 'main',
    token: process.env.GITHUB_TOKEN || '',
    localRepoDir: process.env.LOCAL_REPO_DIR
      ? path.resolve(process.env.LOCAL_REPO_DIR)
      : path.join(__dirname, '..', '..', '..'),
  },
};

module.exports = env;
