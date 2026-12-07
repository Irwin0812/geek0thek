/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// RECHERCHE / IMPORT de jeux vidéo via les APIs RAWG, Steam Web API, IGDB
// (via jeton OAuth2 Twitch) et Open-Source-Games + recherche par CODE-BARRES
// (EAN/UPC) pour les jeux physiques.
//
// Toutes les sources sont OPTIONNELLES : sans clé configurée, la source est
// signalée « unconfigured » dans la réponse (jamais d'erreur fatale — le
// reste des sources configurées répond normalement).
//
// FORMAT NORMALISÉ commun à toutes les sources :
//   { title, cover_url, platform, genre, developer, publisher, release_year,
//     description, barcode, external_id,
//     source: 'rawg' | 'steam' | 'igdb' | 'open-source-games' }
// ------------------------------------------------------------
const { RawgError, isConfigured: rawgConfigured, searchByKeyword: rawgSearch } = require('../utils/rawgClient');
const { SteamError, isConfigured: steamConfigured, isLibraryConfigured: steamLibraryConfigured, searchByKeyword: steamSearch, getLibrary: steamLibrary } = require('../utils/steamClient');
const { IgdbError, isConfigured: igdbConfigured, searchByKeyword: igdbSearch } = require('../utils/igdbClient');
const { OpenSourceGamesError, isConfigured: osgConfigured, searchByKeyword: osgSearch, listCatalog: osgCatalog } = require('../utils/openSourceGamesClient');

// ------------------------------------------------------------
// Helpers de normalisation / nettoyage
// ------------------------------------------------------------

/** Chaîne propre : null si vide. */
function clean(value) {
  const s = String(value ?? '').trim();
  return s === '' ? null : s;
}

/**
 * Extraction / nettoyage du TITRE d'un jeu physique (scan code-barres ou
 * saisie manuelle) : retire les suffixes de plateforme / édition courants sur
 * les boîtiers (« PS4 », « [PC] », « Nintendo Switch Edition »…) et réduit
 * les espaces. Le titre nettoyé sert ensuite à la recherche croisée RAWG /
 * IGDB / Steam (les APIs ne référencent PAS les codes-barres EAN).
 */
function extractGameTitle(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  // Suffixes de plateforme / édition entre parenthèses ou crochets : « (PS4) »,
  // « [PC] », « (Nintendo Switch) »… — retirés s'ils ne sont pas le titre entier.
  s = s.replace(/\s*[\(\[\{]\s*(ps[1-5]|xbox[^)]*|nintendo switch|pc|wii u?|playstation[^)]*|switch|3ds|game cube|dreamcast|seg[^)]*)\s*[\)\]\}]/gi, '');
  // Suffixes « <Plateforme> Edition » / « <Plateforme> Version ».
  s = s.replace(/\s+(ps[1-5]|xbox[^ ]+|nintendo switch|pc|wii u?|playstation[^ ]*|switch)\s+(edition|version|edition|copy)$/i, '');
  // Ponctuation de fin.
  s = s.replace(/[.\s]+$/, '').trim();
  return s || null;
}

/**
 * Filtre les fiches par PLATEFORME éventuelle (paramètre `platform` du scan) :
 * correspondance insensible à la casse / aux accents sur le champ `platform`.
 */
function filterByPlatform(records, platform) {
  const want = String(platform || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  if (!want) return records;
  return records.filter((r) => {
    const have = String(r.platform || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return have.includes(want);
  });
}

/**
 * Déduplique les fiches par TITRE normalisé (mots triés, sans articles) :
 * le même jeu référencé par plusieurs sources ne doit apparaître qu'une fois
 * (la première source dans l'ordre de priorité gagne — RAWG > IGDB > Steam >
 * Open-Source-Games).
 */
function dedupeByTitle(records) {
  const key = (t) => String(t || '').toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !['the', 'a', 'an'].includes(w))
    .sort()
    .join(' ');
  const seen = new Set();
  const out = [];
  for (const r of records) {
    if (!r || !r.title) continue;
    const k = key(r.title);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

/**
 * Statut d'une source pour la réponse : 'ok' (configurée + requête réussie),
 * 'unconfigured' (clé absente) ou 'error: <message>' (échec en amont).
 */
function sourceStatus(configured, err) {
  if (!configured) return 'unconfigured';
  if (err) return `error: ${err.message}`;
  return 'ok';
}

// ------------------------------------------------------------
// Recherche croisée multi-sources (RAWG / IGDB / Steam / Open-Source-Games)
// ------------------------------------------------------------

/**
 * Lance en PARALLÈLE la recherche sur toutes les sources configurées et
 * fusionne les résultats normalisés (dédupliqués par titre). Une source en
 // échec ne bloque JAMAIS les autres (Promise.allSettled).
 * @returns {Promise<{ records: Array, sources: Object }>}
 */
async function crossSearch(term, limit = 10, wantedSources = null) {
  const q = String(term || '').replace(/\s+/g, ' ').trim();
  const maxLimit = Math.min(Math.max(Number(limit) || 10, 1), 25);

  // Chaque source : fonction de recherche + drapeau « configurée ». Seules les
  // sources COCHÉES côté frontend (`wantedSources`, null = toutes) ET configurées
  // sont EXÉCUTÉES ; les autres (IGDB grisée / décochée, etc.) sont ignorées
  // proprement (statut « skipped » / « unconfigured », jamais d'erreur fatale).
  const jobs = [
    { key: 'rawg', configured: rawgConfigured(), run: () => rawgSearch(q, maxLimit) },
    { key: 'igdb', configured: igdbConfigured(), run: () => igdbSearch(q, maxLimit) },
    { key: 'steam', configured: steamConfigured(), run: () => steamSearch(q, maxLimit) },
    { key: 'open-source-games', configured: osgConfigured(), run: () => osgSearch(q, maxLimit) },
  ];

  // Une source est « active » (interrogée) seulement si elle est configurée ET
  // cochée côté frontend. Les sources décochées / non configurées ne sont JAMAIS
  // interrogées : la recherche globale n'est ni bloquée ni annulée par elles.
  const isActive = (job) => job.configured && (!wantedSources || wantedSources.has(job.key));

  const settled = await Promise.allSettled(
    jobs.map((j) => (isActive(j) ? j.run() : Promise.reject(new Error('ignorée'))))
  );

  const records = [];
  const sources = {};
  jobs.forEach((job, i) => {
    if (!job.configured) {
      sources[job.key] = 'unconfigured';
      return;
    }
    if (!isActive(job)) {
      // Source configurée mais décochée côté frontend : ignorée proprement.
      sources[job.key] = 'skipped';
      return;
    }
    const result = settled[i];
    if (result.status === 'fulfilled') {
      sources[job.key] = 'ok';
      records.push(...(result.value || []));
    } else {
      const err = result.reason;
      // Erreur « attendue » d'une source ignorée (défensive).
      if (err && /ignorée/.test(err.message)) {
        sources[job.key] = 'skipped';
        return;
      }
      // Une source en échec ne doit JAMAIS faire échouer la recherche globale :
      // on logge proprement côté serveur et on continue avec les autres sources.
      console.warn(`[games/search] Source « ${job.key} » en échec : ${err ? err.message : 'inconnue'}`);
      sources[job.key] = `error: ${err ? err.message : 'inconnue'}`;
    }
  });

  // Ordre de priorité de fusion : RAWG > IGDB > Steam > Open-Source-Games.
  const priority = { rawg: 0, igdb: 1, steam: 2, 'open-source-games': 3 };
  records.sort((a, b) => (priority[a.source] ?? 9) - (priority[b.source] ?? 9));
  return { records: dedupeByTitle(records), sources };
}

// ------------------------------------------------------------
// GET /api/games/status — état de configuration des sources de recherche
// ------------------------------------------------------------
function searchStatus(req, res) {
  return res.json({
    success: true,
    sources: {
      rawg: rawgConfigured(),
      steam: steamConfigured(),
      steam_library: steamLibraryConfigured(),
      igdb: igdbConfigured(),
      'open-source-games': osgConfigured(),
    },
  });
}

// ------------------------------------------------------------
// GET /api/games/search?q=<mots-clés>&sources=rawg,steam&limit=<n>
// Recherche par MOTS-CLÉS sur les sources configurées (toutes par défaut).
// Renvoie { success: true, data: [fiches normalisées], sources: {…} }.
// ------------------------------------------------------------
async function searchGames(req, res, next) {
  try {
    const q = String(req.query.q ?? '').replace(/\s+/g, ' ').trim();
    if (!q) {
      return res.status(400).json({ error: "Paramètre « q » requis : titre ou mots-clés du jeu à retrouver." });
    }
    if (q.length > 200) {
      return res.status(400).json({ error: 'Requête trop longue (200 caractères maximum).' });
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 25);

    // Filtre optionnel sur les sources : ?sources=rawg,steam. Présence du
    // paramètre = uniquement celles cochées (une liste VIDE = aucune source) ;
    // absence = toutes. Seules les sources COCHÉES ET configurées sont exécutées.
    const hasSourcesParam = req.query.sources !== undefined;
    const wantedSources = String(req.query.sources || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const allowed = new Set(['rawg', 'steam', 'igdb', 'open-source-games']);
    // Set des sources COCHÉES (null = toutes) : seules celles-ci sont exécutées.
    const filtered = hasSourcesParam ? new Set(wantedSources.filter((s) => allowed.has(s))) : null;

    console.log(`[games/search] q=${encodeURIComponent(q)} limit=${limit} sources=${filtered ? [...filtered].join(',') : 'toutes'}`);

    // Seules les sources cochées ET configurées sont interrogées (les autres
    // sont ignorées proprement) ; la borne finale plafonne la liste.
    const { records, sources } = await crossSearch(q, limit, filtered);
    let data = records;
    data = data.slice(0, limit);

    console.log(`[games/search] Résultat final : ${data.length} fiche(s). Sources : ${JSON.stringify(sources)}.`);
    return res.json({ success: true, data, sources });
  } catch (err) {
    if (err instanceof RawgError || err instanceof SteamError || err instanceof IgdbError || err instanceof OpenSourceGamesError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('[games/search]', err);
    return res.status(502).json({ error: 'Recherche de jeux indisponible (RAWG / Steam / IGDB / Open-Source-Games). Vérifiez la connexion internet du serveur.' });
  }
}

// ------------------------------------------------------------
// GET /api/games/search/barcode/:code?title=<titre>&platform=<plateforme>
// Recherche par CODE-BARRES (EAN/UPC, 8 à 14 chiffres) pour les JEUX PHYSIQUES.
//
// Les APIs de jeux (RAWG / IGDB / Steam) ne référencent PAS les codes-barres
// EAN : le flux est donc :
//   1. validation du code (8–14 chiffres — même règle que le lookup disques) ;
//   2. EXTRACTION / NETTOYAGE du titre du jeu physique (paramètre `title`
//      fourni par le scan / la saisie, nettoyé des suffixes de plateforme) ;
//   3. RECHERCHE CROISÉE RAWG / IGDB / Steam (+ Open-Source-Games) sur le
//      titre nettoyé pour enrichir les métadonnées et la jaquette ;
//   4. filtre PLATEFORME éventuel (paramètre `platform`) + rattachement du
//      code-barres à chaque fiche normalisée.
//
// Renvoie { success: true, data: [fiches normalisées avec barcode], sources }.
// ------------------------------------------------------------
async function searchByBarcode(req, res, next) {
  try {
    const rawCode = String(req.params.code || '').replace(/[^0-9]/g, '');
    if (!/^\d{8,14}$/.test(rawCode)) {
      return res.status(400).json({ error: 'Code-barres invalide : 8 à 14 chiffres attendus (EAN/UPC).' });
    }

    // Titre du jeu physique (scan / saisie) — nettoyé des suffixes de
    // plateforme / édition avant la recherche croisée.
    const rawTitle = String(req.query.title || '').trim();
    const title = extractGameTitle(rawTitle);
    const platform = clean(req.query.platform);

    console.log(`[games/barcode] code=${rawCode} title=« ${title || '(absent)'} » platform=${platform || '(aucune)'}`);

    // Sans titre : les APIs de jeux ne référencant pas les EAN, on tente une
    // recherche croisée sur le CODE lui-même (certains catalogues l'indexent)
    // — à défaut, message explicite invitant à fournir le titre.
    const searchTerm = title || rawCode;
    const { records, sources } = await crossSearch(searchTerm, 10);

    let data = filterByPlatform(records, platform);
    // Rattachement du code-barres à chaque fiche (jeu physique identifié).
    data = data.map((r) => ({ ...r, barcode: rawCode }));
    data = data.slice(0, 10);

    if (data.length === 0) {
      const hint = title
        ? `Aucun jeu trouvé pour le code-barres ${rawCode} (titre « ${title} »${platform ? `, plateforme « ${platform} »` : ''}). Vérifiez le titre ou saisissez-le manuellement.`
        : `Aucun jeu trouvé pour le code-barres ${rawCode}. Les APIs de jeux ne référencent pas les EAN : fournissez le titre du jeu physique (paramètre « title ») pour la recherche croisée RAWG / IGDB / Steam.`;
      console.log(`[games/barcode] Résultat final : aucune fiche. Sources : ${JSON.stringify(sources)}.`);
      return res.status(404).json({ code: 'game-barcode-not-found', error: hint, sources });
    }

    console.log(`[games/barcode] Résultat final : ${data.length} fiche(s) pour le code ${rawCode}. Sources : ${JSON.stringify(sources)}.`);
    return res.json({ success: true, data, sources });
  } catch (err) {
    if (err instanceof RawgError || err instanceof SteamError || err instanceof IgdbError || err instanceof OpenSourceGamesError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('[games/barcode]', err);
    return res.status(502).json({ error: 'Recherche par code-barres indisponible (RAWG / Steam / IGDB / Open-Source-Games). Vérifiez la connexion internet du serveur.' });
  }
}

// ------------------------------------------------------------
// GET /api/games/search/steam-library — bibliothèque Steam du compte STEAM_ID
// (si configurée) : liste des jeux possédés, normalisée.
// ------------------------------------------------------------
async function steamLibraryHandler(req, res, next) {
  try {
    if (!steamConfigured()) {
      return res.status(503).json({ error: "L'intégration Steam n'est pas configurée (STEAM_API_KEY manquante dans .env)." });
    }
    if (!steamLibraryConfigured()) {
      return res.status(503).json({ error: "La bibliothèque Steam n'est pas disponible (STEAM_ID manquante ou invalide dans .env — identifiant Steam64 attendu)." });
    }
    const games = await steamLibrary();
    console.log(`[games/steam-library] ${games.length} jeu(x) possédé(s).`);
    return res.json({ success: true, data: games, sources: { steam: 'ok' } });
  } catch (err) {
    if (err instanceof SteamError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('[games/steam-library]', err);
    return res.status(502).json({ error: 'Bibliothèque Steam indisponible. Vérifiez la connexion internet du serveur.' });
  }
}

// ------------------------------------------------------------
// GET /api/games/search/open-source — catalogue open source (tri par étoiles)
// ------------------------------------------------------------
async function openSourceCatalogHandler(req, res, next) {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
    const games = await osgCatalog(limit);
    console.log(`[games/open-source] ${games.length} jeu(x) open source.`);
    return res.json({ success: true, data: games, sources: { 'open-source-games': 'ok' } });
  } catch (err) {
    if (err instanceof OpenSourceGamesError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('[games/open-source]', err);
    return res.status(502).json({ error: 'Catalogue Open-Source-Games indisponible. Vérifiez la connexion internet du serveur.' });
  }
}

module.exports = {
  searchStatus,
  searchGames,
  searchByBarcode,
  steamLibraryHandler,
  openSourceCatalogHandler,
  // Exportés pour tests / réutilisation (extraction de titre physique).
  extractGameTitle,
};
