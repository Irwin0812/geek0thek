/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// Client OMDb API — recherche / détails de FILMS et de SÉRIES TV
// (https://www.omdbapi.com/api). Exige une clé gratuite (OMDB_API_KEY,
// https://www.omdbapi.com/apikey.aspx). SANS clé, le service est DÉSACTIVÉ
// proprement : OmdbError 503 avec un message explicite (jamais d'erreur
// fatale — même pattern que rawgClient).
//
//   GET /?s=<titre>&type=movie|series&plot=short     (recherche par titre)
//   GET /?i=<imdb_id>&plot=short                     (recherche par identifiant IMDb)
//
// Quota : 1000 requêtes/jour par clé. Au-delà, l'API répond HTTP 200 avec
// `{ "Response": "False", "Error": "Daily Limit was reached…" }` — détecté et
// signalé proprement (OmdbError 429).
//
// FORMAT NORMALISÉ renvoyé :
//   { title, entry_type: 'movie' | 'series', director_or_creator, release_year,
//     runtime_minutes, seasons_count, genre, cover_url, external_id (imdb_id),
//     imdb_id, source: 'omdb' }
// ------------------------------------------------------------
const env = require('../config/env');
const { createTtlCache } = require('./imageProcessor');

const OMDB_BASE = env.omdb.apiUrl;
const OMDB_KEY = env.omdb.apiKey;
const USER_AGENT = env.omdb.userAgent;

/**
 * Erreur de l'intégration OMDb.
 * Transporte un statut HTTP à renvoyer au client.
 */
class OmdbError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'OmdbError';
    this.status = status;
  }
}

/**
 * Le service OMDb n'est « configuré » que si `OMDB_API_KEY` est renseignée
 * (et non la valeur d'exemple du .env.example).
 */
function isConfigured() {
  return typeof OMDB_KEY === 'string'
    && OMDB_KEY.trim().length > 0
    && !OMDB_KEY.includes('votre-cle');
}

// Cache in-memory (TTL 10 min) des réponses JSON OMDb : placé AU-DESSUS des
// appels réseau — une réponse déjà en cache ne consomme AUCUN quota. Seules
// les réponses RÉUSSIES sont mémorisées (même pattern que rawgClient).
const OMDB_JSON_CACHE = createTtlCache({ ttlMs: 10 * 60 * 1000, maxSize: 500 });

/**
 * Requête GET JSON vers l'API OMDb (clé passée en paramètre `apikey`).
 * Gère le quota quotidien : HTTP 200 + `Response: "False"` + message
 * « Daily Limit » -> OmdbError 429 explicite.
 * @param {string} query query string SANS le point d'interrogation (ex. « s=…&type=movie »).
 * @throws {OmdbError} 401/403 (clé invalide), 429 (quota quotidien atteint),
 *   502 (autre échec en amont), 503 (non configurée).
 */
async function getJSON(query) {
  if (!isConfigured()) {
    throw new OmdbError(
      "L'intégration OMDb n'est pas configurée (OMDB_API_KEY manquante dans .env — clé gratuite : https://www.omdbapi.com/apikey.aspx).",
      503
    );
  }
  const url = `${OMDB_BASE}/?${query}&apikey=${encodeURIComponent(OMDB_KEY.trim())}`;
  const cached = OMDB_JSON_CACHE.get(url);
  if (cached !== undefined) return cached;
  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new OmdbError(`Impossible de joindre l'API OMDb (${err.message}).`, 502);
  }
  if (response.status === 401 || response.status === 403) {
    try { await response.body?.cancel(); } catch {}
    throw new OmdbError(
      'Clé OMDb invalide : régénérez-la sur https://www.omdbapi.com/apikey.aspx.',
      401
    );
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch {}
    throw new OmdbError(`Erreur OMDb HTTP ${response.status}.`, 502);
  }
  const data = await response.json();
  // Quota quotidien atteint : l'API répond 200 avec Response « False ».
  if (data && data.Response === 'False') {
    const message = String(data.Error || '');
    if (/daily limit/i.test(message)) {
      throw new OmdbError(
        "Limite quotidienne OMDb atteinte (1000 requêtes/jour) : réessayez demain.",
        429
      );
    }
    // Fiche inconnue (« The specified id does not exist »…) : null propre.
    return data;
  }
  OMDB_JSON_CACHE.set(url, data);
  return data;
}

/**
 * Conversion d'une fiche OMDb (résultat de recherche OU détails) en
 * enregistrement NORMALISÉ.
 */
function toNormalized(o) {
  if (!o || typeof o !== 'object' || !o.Title) return null;
  const type = String(o.Type || '').toLowerCase();
  const entryType = type === 'series' ? 'series' : 'movie';
  // Année : « 2019 » ou plage « 2019–2023 » (séries) -> année de début.
  let releaseYear = null;
  const yearMatch = String(o.Year || '').match(/\d{4}/);
  if (yearMatch) releaseYear = Number(yearMatch[0]);
  // Durée : « 137 min » -> 137 ; « N/A » -> null.
  let runtimeMinutes = null;
  const runtimeMatch = String(o.Runtime || '').match(/\d+/);
  if (runtimeMatch) runtimeMinutes = Number(runtimeMatch[0]);
  // Nombre de saisons : « 5 Seasons » -> 5 ; « N/A » -> null.
  let seasonsCount = null;
  const seasonMatch = String(o.TotalSeasons || '').match(/\d+/);
  if (seasonMatch) seasonsCount = Number(seasonMatch[0]);
  // Affiche : « N/A » -> null.
  const poster = String(o.Poster || '');
  return {
    title: String(o.Title).trim() || null,
    entry_type: entryType,
    // Réalisateur (film) OU créateur (série) — OMDb utilise le même champ.
    director_or_creator: String(o.Director || '').trim() && o.Director !== 'N/A' ? String(o.Director).trim() : null,
    release_year: releaseYear,
    runtime_minutes: runtimeMinutes,
    seasons_count: entryType === 'series' ? seasonsCount : null,
    genre: String(o.Genre || '').trim() && o.Genre !== 'N/A' ? String(o.Genre).trim() : null,
    // Synopsis (plot court) — pré-remplit le champ « Résumé » du formulaire.
    synopsis: String(o.Plot || '').trim() && o.Plot !== 'N/A' ? String(o.Plot).replace(/\s+/g, ' ').trim() : null,
    cover_url: poster && poster !== 'N/A' ? poster : null,
    external_id: o.imdbID || null,
    imdb_id: o.imdbID || null,
    source: 'omdb',
  };
}

/**
 * Recherche par TITRE :
 *   GET /?s=<titre>&type=movie|series&plot=short
 * @returns {Promise<Array<object>} fiches normalisées (source « omdb »).
 * @throws {OmdbError} 400 (requête vide), 401/429/502/503 selon l'échec.
 */
async function searchByTitle(term, type = 'movie', limit = 10) {
  const q = String(term || '').replace(/\s+/g, ' ').trim();
  if (!q) throw new OmdbError('Requête OMDb vide : un titre est requis.', 400);
  const kind = type === 'series' ? 'series' : 'movie';
  const maxLimit = Math.min(Math.max(Number(limit) || 10, 1), 25);
  const data = await getJSON(`s=${encodeURIComponent(q)}&type=${kind}&plot=short`);
  if (!data || data.Response === 'False') return [];
  const results = Array.isArray(data.Search) ? data.Search : [];
  return results
    .map(toNormalized)
    .filter((r) => r && r.title)
    .slice(0, maxLimit);
}

/**
 * Recherche par IDENTIFIANT IMDB (ex. « tt0133093 ») :
 *   GET /?i=<imdb_id>&plot=short
 * @returns {Promise<object|null>} fiche normalisée enrichie (acteurs,
 *   évaluations), ou null si inconnue.
 */
async function getByImdbId(imdbId) {
  const id = String(imdbId || '').trim().toLowerCase();
  if (!/^tt\d{4,12}$/.test(id)) {
    throw new OmdbError('Identifiant IMDb invalide (format « tt + chiffres » attendu).', 400);
  }
  const data = await getJSON(`i=${encodeURIComponent(id)}&plot=short`);
  if (!data || data.Response === 'False') return null;
  const record = toNormalized(data);
  if (!record) return null;
  // Enrichissement (détails complets) : acteurs + évaluations.
  record.actors = String(data.Actors || '').trim() && data.Actors !== 'N/A' ? String(data.Actors).trim() : null;
  record.rating = data.imdbRating && data.imdbRating !== 'N/A' ? String(data.imdbRating) : null;
  return record;
}

module.exports = {
  OmdbError,
  isConfigured,
  searchByTitle,
  getByImdbId,
};
