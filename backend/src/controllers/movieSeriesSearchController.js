/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// RECHERCHE / IMPORT de FILMS & SÉRIES via les APIs TMDb (The Movie
// Database), OMDb API et TVmaze.
//
// Toutes les sources sont OPTIONNELLES : sans clé configurée, la source est
// signalée « unconfigured » dans la réponse (jamais d'erreur fatale — le
// reste des sources configurées répond normalement). TVmaze est une API
// publique SANS clé : toujours active.
//
// FORMAT NORMALISÉ commun à toutes les sources :
//   { title, entry_type: 'movie' | 'series', director_or_creator, release_year,
//     runtime_minutes, seasons_count, genre, synopsis, cover_url, external_id,
//     imdb_id, source: 'tmdb' | 'omdb' | 'tvmaze' }
// ------------------------------------------------------------
const { TmdbError, isConfigured: tmdbConfigured, searchByKeyword: tmdbSearch, getMovieDetails: tmdbMovieDetails, getTvDetails: tmdbTvDetails } = require('../utils/tmdbClient');
const { OmdbError, isConfigured: omdbConfigured, searchByTitle: omdbSearch, getByImdbId: omdbByImdbId } = require('../utils/omdbClient');
const { TvmazeError, isConfigured: tvmazeConfigured, searchByKeyword: tvmazeSearch, getShowDetails: tvmazeDetails, getSeasonsCount: tvmazeSeasonsCount } = require('../utils/tvmazeClient');

// ------------------------------------------------------------
// Helpers de normalisation / nettoyage
// ------------------------------------------------------------

/** Chaîne propre : null si vide. */
function clean(value) {
  const s = String(value ?? '').trim();
  return s === '' ? null : s;
}

/**
 * Déduplique les fiches par TITRE normalisé (mots triés, sans articles) :
 * le même film / la même série référencé(e) par plusieurs sources ne doit
 * apparaître qu'une fois (la première source dans l'ordre de priorité gagne —
 * TMDb > OMDb > TVmaze).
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

/**
 * Filtre les fiches par TYPE d'entrée éventuel (paramètre `type` de la
 * recherche) : 'movie' ou 'series'.
 */
function filterByType(records, type) {
  const want = String(type || '').trim().toLowerCase();
  if (!want) return records;
  return records.filter((r) => r.entry_type === want);
}

// ------------------------------------------------------------
// Recherche croisée multi-sources (TMDb / OMDb / TVmaze)
// ------------------------------------------------------------

/**
 * Lance en PARALLÈLE la recherche sur toutes les sources configurées et
 * fusionne les résultats normalisés (dédupliqués par titre). Une source en
 * échec ne bloque JAMAIS les autres (Promise.allSettled).
 * @param {string} term terme de recherche (titre / mots-clés).
 * @param {string} type 'movie' | 'series' | '' (tous).
 * @param {number} limit nombre maximal de fiches par source.
 * @returns {Promise<{ records: Array, sources: Object }>}
 */
async function crossSearch(term, type = '', limit = 10, wantedSources = null) {
  const q = String(term || '').replace(/\s+/g, ' ').trim();
  const maxLimit = Math.min(Math.max(Number(limit) || 10, 1), 25);

  // Chaque source : fonction de recherche + drapeau « configurée ». Seules les
  // sources COCHÉES côté frontend (`wantedSources`, null = toutes) ET configurées
  // sont EXÉCUTÉES ; les autres sont ignorées proprement (statut « skipped » /
  // « unconfigured » dans `sources`, jamais d'erreur fatale). TVmaze (API
  // publique) est toujours active mais ne renvoie QUE des séries.
  const jobs = [
    { key: 'tmdb', configured: tmdbConfigured(), run: () => tmdbSearch(q, type || 'movie', maxLimit) },
    { key: 'omdb', configured: omdbConfigured(), run: () => omdbSearch(q, type || 'movie', maxLimit) },
    // TVmaze : séries uniquement — ignorée si la recherche est limitée aux films.
    { key: 'tvmaze', configured: tvmazeConfigured() && type !== 'movie', run: () => tvmazeSearch(q, maxLimit) },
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
      // Une source en échec (ex. OMDb 401 « Invalid API key ») ne doit JAMAIS
      // faire échouer la recherche globale : on logge proprement côté serveur et
      // on continue avec les autres sources (TMDb / TVmaze).
      console.warn(`[movies/search] Source « ${job.key} » en échec : ${err ? err.message : 'inconnue'}`);
      sources[job.key] = `error: ${err ? err.message : 'inconnue'}`;
    }
  });

  // TVmaze : le payload de base ne porte plus `numberOfSeasons` — on complète
  // `seasons_count` via l'endpoint /seasons pour les fiches renvoyées (borné à
  // 10 appels parallèles max, usage raisonnable d'une API publique).
  const tvmazeRecords = records
    .filter((r) => r.source === 'tvmaze' && r.seasons_count == null)
    .slice(0, 10);
  if (tvmazeRecords.length > 0) {
    const counts = await Promise.allSettled(
      tvmazeRecords.map((r) => tvmazeSeasonsCount(r.external_id))
    );
    counts.forEach((res, i) => {
      if (res.status === 'fulfilled' && res.value != null) {
        tvmazeRecords[i].seasons_count = res.value;
      }
    });
  }

  // Ordre de priorité de fusion : TMDb > OMDb > TVmaze.
  const priority = { tmdb: 0, omdb: 1, tvmaze: 2 };
  records.sort((a, b) => (priority[a.source] ?? 9) - (priority[b.source] ?? 9));
  return { records: dedupeByTitle(records), sources };
}

// ------------------------------------------------------------
// GET /api/movies/search/status — état de configuration des sources
// ------------------------------------------------------------
function searchStatus(req, res) {
  return res.json({
    success: true,
    sources: {
      tmdb: tmdbConfigured(),
      omdb: omdbConfigured(),
      tvmaze: tvmazeConfigured(),
    },
  });
}

// ------------------------------------------------------------
// GET /api/movies/search?q=<titre>&type=movie|series&limit=<n>
// Recherche par MOTS-CLÉS sur les sources configurées (toutes par défaut).
// Renvoie { success: true, data: [fiches normalisées], sources: {…} }.
// ------------------------------------------------------------
async function searchMovies(req, res, next) {
  try {
    const q = String(req.query.q ?? '').replace(/\s+/g, ' ').trim();
    if (!q) {
      return res.status(400).json({ error: "Paramètre « q » requis : titre ou mots-clés du film / de la série à retrouver." });
    }
    if (q.length > 200) {
      return res.status(400).json({ error: 'Requête trop longue (200 caractères maximum).' });
    }
    const type = String(req.query.type || '').trim().toLowerCase();
    if (type && !['movie', 'series'].includes(type)) {
      return res.status(400).json({ error: "Paramètre « type » invalide : « movie » ou « series » attendu." });
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 25);

    // Filtre optionnel sur les sources : ?sources=tmdb,omdb,tvmaze. Présence du
    // paramètre = uniquement celles cochées (une liste VIDE = aucune source) ;
    // absence = toutes. Seules les sources COCHÉES ET configurées sont exécutées ;
    // les autres sont ignorées proprement (jamais bloquantes).
    const hasSourcesParam = req.query.sources !== undefined;
    const wantedSources = String(req.query.sources || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const allowed = new Set(['tmdb', 'omdb', 'tvmaze']);
    const filtered = hasSourcesParam ? new Set(wantedSources.filter((s) => allowed.has(s))) : null;

    console.log(`[movies/search] q=${encodeURIComponent(q)} type=${type || 'tous'} limit=${limit} sources=${filtered ? [...filtered].join(',') : 'toutes'}`);

    const { records, sources } = await crossSearch(q, type, limit, filtered);
    let data = filterByType(records, type);
    data = data.slice(0, limit);

    console.log(`[movies/search] Résultat final : ${data.length} fiche(s). Sources : ${JSON.stringify(sources)}.`);
    return res.json({ success: true, data, sources });
  } catch (err) {
    if (err instanceof TmdbError || err instanceof OmdbError || err instanceof TvmazeError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('[movies/search]', err);
    return res.status(502).json({ error: 'Recherche de films / séries indisponible (TMDb / OMDb / TVmaze). Vérifiez la connexion internet du serveur.' });
  }
}

// ------------------------------------------------------------
// GET /api/movies/search/imdb/:imdbId — recherche par IDENTIFIANT IMDB
// (ex. « tt0133093 ») via OMDb (détails complets : acteurs, évaluations).
// Renvoie { success: true, data: fiche normalisée enrichie } ou 404 si inconnue.
// ------------------------------------------------------------
async function searchByImdbId(req, res, next) {
  try {
    const imdbId = String(req.params.imdbId || '').trim().toLowerCase();
    if (!/^tt\d{4,12}$/.test(imdbId)) {
      return res.status(400).json({ error: 'Identifiant IMDb invalide (format « tt + chiffres » attendu, ex. tt0133093).' });
    }

    console.log(`[movies/search/imdb] imdbId=${imdbId}`);

    const record = await omdbByImdbId(imdbId);
    if (!record) {
      return res.status(404).json({ code: 'movie-imdb-not-found', error: `Aucun film / série trouvé pour l'identifiant IMDb ${imdbId}. Vérifiez l'identifiant ou recherchez par titre.` });
    }

    console.log(`[movies/search/imdb] Fiche trouvée : « ${record.title} » (source omdb).`);
    return res.json({ success: true, data: record, sources: { omdb: 'ok' } });
  } catch (err) {
    if (err instanceof OmdbError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('[movies/search/imdb]', err);
    return res.status(502).json({ error: 'Recherche par identifiant IMDb indisponible (OMDb). Vérifiez la connexion internet du serveur.' });
  }
}

// ------------------------------------------------------------
// GET /api/movies/search/details?source=tmdb|omdb|tvmaze&id=<id>
// Détails ENRICHIS d'une fiche par source + identifiant :
//   - tmdb   : id = tmdb_id (détails + crédits — réalisateur / créateurs) ;
//   - omdb   : id = imdb_id (détails complets — acteurs, évaluations) ;
//   - tvmaze : id = tvmaze_id (détails + nombre de saisons).
// Renvoie { success: true, data: fiche normalisée enrichie }.
// ------------------------------------------------------------
async function searchDetails(req, res, next) {
  try {
    const source = String(req.query.source || '').trim().toLowerCase();
    if (!['tmdb', 'omdb', 'tvmaze'].includes(source)) {
      return res.status(400).json({ error: "Paramètre « source » requis : « tmdb », « omdb » ou « tvmaze »." });
    }
    const id = String(req.query.id || '').trim();
    if (!id) {
      return res.status(400).json({ error: 'Paramètre « id » requis (identifiant de la fiche dans la source).' });
    }

    console.log(`[movies/search/details] source=${source} id=${id}`);

    let record = null;
    if (source === 'tmdb') {
      // TMDb : film OU série — on tente les deux (le type n'est pas connu à
      // l'avance). Le premier succès gagne.
      try {
        record = await tmdbMovieDetails(id);
      } catch (err) {
        if (!(err instanceof TmdbError && err.status === 404)) throw err;
      }
      if (!record) record = await tmdbTvDetails(id);
    } else if (source === 'omdb') {
      record = await omdbByImdbId(id);
    } else if (source === 'tvmaze') {
      record = await tvmazeDetails(id);
      // Complète le nombre de saisons si la fiche ne le porte pas.
      if (record && record.seasons_count == null) {
        record.seasons_count = await tvmazeSeasonsCount(id);
      }
    }

    if (!record) {
      return res.status(404).json({ code: 'movie-details-not-found', error: `Aucune fiche trouvée pour ${source} id=${id}. Vérifiez l'identifiant.` });
    }

    console.log(`[movies/search/details] Fiche trouvée : « ${record.title} » (source ${source}).`);
    return res.json({ success: true, data: record, sources: { [source]: 'ok' } });
  } catch (err) {
    if (err instanceof TmdbError || err instanceof OmdbError || err instanceof TvmazeError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('[movies/search/details]', err);
    return res.status(502).json({ error: 'Récupération des détails indisponible (TMDb / OMDb / TVmaze). Vérifiez la connexion internet du serveur.' });
  }
}

module.exports = {
  searchStatus,
  searchMovies,
  searchByImdbId,
  searchDetails,
  // Exportés pour tests / réutilisation.
  crossSearch,
  dedupeByTitle,
};
