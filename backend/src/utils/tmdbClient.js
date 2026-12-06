/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// Client TMDb (The Movie Database) — recherche / détails de FILMS et de
// SÉRIES TV (https://www.themoviedb.org/documentation/api).
//
//   GET /search/movie?query=<terme>&page_size=<n>
//   GET /search/tv?query=<terme>&page_size=<n>
//   GET /movie/<id>?append_to_response=credits
//   GET /tv/<id>?append_to_response=credits
//
// Authentification : clé API v3 (TMDB_API_KEY, gratuite —
// https://www.themoviedb.org/settings/api) OU jeton d'accès en lecture
// TMDB_READ_ACCESS_TOKEN (API v4, prioritaire s'il est renseigné). SANS clé,
// le service est DÉSACTIVÉ proprement : TmdbError 503 avec un message
// explicite (jamais d'erreur fatale — même pattern que rawgClient).
//
// Affiches haute résolution servies depuis https://image.tmdb.org/t/p/w500…
//
// FORMAT NORMALISÉ renvoyé :
//   { title, entry_type: 'movie' | 'series', director_or_creator, release_year,
//     runtime_minutes, seasons_count, genre, cover_url, external_id (tmdb_id),
//     imdb_id, source: 'tmdb' }
// ------------------------------------------------------------
const env = require('../config/env');
const { createTtlCache } = require('./imageProcessor');

const TMDB_BASE = env.tmdb.apiUrl;
const TMDB_IMAGE_BASE = env.tmdb.imageBaseUrl;
const USER_AGENT = env.tmdb.userAgent;

/**
 * Erreur de l'intégration TMDb.
 * Transporte un statut HTTP à renvoyer au client.
 */
class TmdbError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'TmdbError';
    this.status = status;
  }
}

/**
 * Clé effective : le jeton d'accès en lecture (API v4) est prioritaire s'il
 * est renseigné, sinon la clé API v3. Renvoie null si aucune des deux n'est
 * valide (absente ou valeur d'exemple du .env.example).
 */
function tmdbKey() {
  const token = String(env.tmdb.readAccessToken || '').trim();
  if (token && !token.includes('votre-')) return token;
  const raw = String(env.tmdb.apiKey || '').trim();
  if (!raw || raw.includes('votre-cle')) return null;
  return raw;
}

/**
 * Le service TMDb n'est « configuré » que si `TMDB_API_KEY` ou
 * `TMDB_READ_ACCESS_TOKEN` est renseignée (et non la valeur d'exemple).
 */
function isConfigured() {
  return tmdbKey() !== null;
}

// Cache in-memory (TTL 10 min) des réponses JSON TMDb : placé AU-DESSUS des
// appels réseau — une réponse déjà en cache ne consomme AUCUN quota. Seules
// les réponses RÉUSSIES sont mémorisées (même pattern que rawgClient).
const TMDB_JSON_CACHE = createTtlCache({ ttlMs: 10 * 60 * 1000, maxSize: 500 });

/**
 * Requête GET JSON vers l'API TMDb (clé passée en paramètre `api_key`).
 * @param {string} pathAndQuery chemin relatif + query string (ex. « /search/movie?query=… »).
 * @throws {TmdbError} 401/403 (clé invalide), 404 (fiche inconnue),
 *   502 (autre échec en amont), 503 (non configurée).
 */
async function getJSON(pathAndQuery) {
  const key = tmdbKey();
  if (!key) {
    throw new TmdbError(
      "L'intégration TMDb n'est pas configurée (TMDB_API_KEY ou TMDB_READ_ACCESS_TOKEN manquante dans .env — clé gratuite : https://www.themoviedb.org/settings/api).",
      503
    );
  }
  const url = `${TMDB_BASE}${pathAndQuery}`;
  const cached = TMDB_JSON_CACHE.get(url);
  if (cached !== undefined) return cached;
  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new TmdbError(`Impossible de joindre l'API TMDb (${err.message}).`, 502);
  }
  if (response.status === 401 || response.status === 403) {
    try { await response.body?.cancel(); } catch {}
    throw new TmdbError(
      'Clé TMDb invalide ou expirée : régénérez-la sur https://www.themoviedb.org/settings/api.',
      401
    );
  }
  if (response.status === 404) {
    try { await response.body?.cancel(); } catch {}
    throw new TmdbError('Fiche TMDb introuvable (HTTP 404).', 404);
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch {}
    throw new TmdbError(`Erreur TMDb HTTP ${response.status}.`, 502);
  }
  const data = await response.json();
  TMDB_JSON_CACHE.set(url, data);
  return data;
}

/**
 * URL d'affiche haute résolution (w780 — la plus grande taille standard TMDb,
 * 780×1170 px) depuis le chemin TMDb (`poster_path`), ou null si absente /
 * « /n/a ». w780 est préféré à w500 : les affiches sont affichées en grand
 * (modale de détail, tuiles) et une source plus dense évite la pixelisation.
 */
function posterUrl(path) {
  if (typeof path !== 'string' || !path || path === '/n/a') return null;
  return `${TMDB_IMAGE_BASE}/w780${path}`;
}

/** Noms propres d'une liste de personnes TMDb (`{ name, … }`), bornés. */
function personNames(list, max = 3) {
  if (!Array.isArray(list)) return null;
  const names = list
    .map((p) => (p && typeof p.name === 'string' ? p.name.trim() : ''))
    .filter(Boolean);
  return names.length > 0 ? names.slice(0, max).join(', ') : null;
}

/** Noms de genres TMDb (`{ id, name }`), bornés. */
function genreNames(list, max = 3) {
  if (!Array.isArray(list)) return null;
  const names = list
    .map((g) => (g && typeof g.name === 'string' ? g.name.trim() : ''))
    .filter(Boolean);
  return names.length > 0 ? names.slice(0, max).join(', ') : null;
}

/** Année (entier) extraite d'une date ISO TMDb (« 2019-02-28 »), ou null. */
function yearOf(dateStr) {
  const s = String(dateStr || '');
  return /^\d{4}/.test(s) ? Number(s.slice(0, 4)) : null;
}

/**
 * Recherche de FILMS par mots-clés :
 *   GET /search/movie?query=<terme>&page_size=<n>
 * Les résultats de recherche ne portent PAS réalisateurs / genres / durée —
 * à compléter via getMovieDetails(id) (détails + crédits).
 * @returns {Promise<Array<object>} fiches normalisées (source « tmdb »).
 * @throws {TmdbError} 400 (requête vide), 401/502/503 selon l'échec.
 */
async function searchByKeyword(term, type = 'movie', limit = 10) {
  const q = String(term || '').replace(/\s+/g, ' ').trim();
  if (!q) throw new TmdbError('Requête TMDb vide : un terme de recherche est requis.', 400);
  const kind = type === 'series' ? 'tv' : 'movie';
  const pageSize = Math.min(Math.max(Number(limit) || 10, 1), 25);
  const data = await getJSON(`/search/${kind}?query=${encodeURIComponent(q)}&page_size=${pageSize}`);
  const results = Array.isArray(data.results) ? data.results : [];
  return results
    .map((r) => {
      if (!r || typeof r !== 'object' || !r.id) return null;
      const isTv = kind === 'tv';
      return {
        title: String(isTv ? (r.name || r.original_name) : (r.title || r.original_title) || '').trim() || null,
        entry_type: isTv ? 'series' : 'movie',
        // Non fournis dans les résultats de recherche : complétés par
        // getMovieDetails / getTvDetails (détails + crédits).
        director_or_creator: null,
        release_year: yearOf(isTv ? r.first_air_date : r.release_date),
        runtime_minutes: null,
        seasons_count: isTv && Number.isInteger(r.number_of_seasons) && r.number_of_seasons > 0 ? r.number_of_seasons : null,
        genre: null,
        // Synopsis (overview TMDb) — pré-remplit le champ « Résumé » du formulaire.
        synopsis: String(r.overview || '').replace(/\s+/g, ' ').trim() || null,
        cover_url: posterUrl(r.poster_path),
        external_id: String(r.id),
        imdb_id: r.imdb_id || null,
        source: 'tmdb',
      };
    })
    .filter((r) => r && r.title);
}

/**
 * Détails d'un FILM + crédits (réalisateur) :
 *   GET /movie/<id>?append_to_response=credits
 * @returns {Promise<object|null>} fiche normalisée enrichie, ou null si inconnue.
 */
async function getMovieDetails(id) {
  const movieId = Number.parseInt(String(id || '').trim(), 10);
  if (!Number.isInteger(movieId) || movieId <= 0) {
    throw new TmdbError('Identifiant TMDb film invalide.', 400);
  }
  const data = await getJSON(`/movie/${movieId}?append_to_response=credits`);
  if (!data || typeof data !== 'object' || !data.id) return null;
  const credits = data.credits && typeof data.credits === 'object' ? data.credits : {};
  const directors = Array.isArray(credits.crew)
    ? credits.crew.filter((c) => c && String(c.job || '') === 'Director')
    : [];
  return {
    title: String(data.title || data.original_title || '').trim() || null,
    entry_type: 'movie',
    director_or_creator: personNames(directors),
    release_year: yearOf(data.release_date),
    runtime_minutes: Number.isFinite(data.runtime) && data.runtime > 0 ? Math.round(data.runtime) : null,
    seasons_count: null,
    genre: genreNames(data.genres),
    // Synopsis (overview TMDb) — pré-remplit le champ « Résumé » du formulaire.
    synopsis: String(data.overview || '').replace(/\s+/g, ' ').trim() || null,
    cover_url: posterUrl(data.poster_path),
    external_id: String(data.id),
    imdb_id: data.imdb_id || null,
    source: 'tmdb',
  };
}

/**
 * Détails d'une SÉRIE + crédits (créateurs) :
 *   GET /tv/<id>?append_to_response=credits
 * Les créateurs proviennent du champ dédié `created_by` (repli : crew avec le
 * job « Creator »).
 * @returns {Promise<object|null>} fiche normalisée enrichie, ou null si inconnue.
 */
async function getTvDetails(id) {
  const tvId = Number.parseInt(String(id || '').trim(), 10);
  if (!Number.isInteger(tvId) || tvId <= 0) {
    throw new TmdbError('Identifiant TMDb série invalide.', 400);
  }
  const data = await getJSON(`/tv/${tvId}?append_to_response=credits`);
  if (!data || typeof data !== 'object' || !data.id) return null;
  const credits = data.credits && typeof data.credits === 'object' ? data.credits : {};
  let creators = Array.isArray(data.created_by) ? data.created_by : [];
  if (creators.length === 0 && Array.isArray(credits.crew)) {
    creators = credits.crew.filter((c) => c && /^(Creator|Executive Producer)$/i.test(String(c.job || '')));
  }
  const episodeRuntime = Array.isArray(data.episode_run_time) ? data.episode_run_time[0] : null;
  return {
    title: String(data.name || data.original_name || '').trim() || null,
    entry_type: 'series',
    director_or_creator: personNames(creators),
    release_year: yearOf(data.first_air_date),
    // Durée MOYENNE d'un épisode (convention de la table movies_series).
    runtime_minutes: Number.isFinite(episodeRuntime) && episodeRuntime > 0 ? Math.round(episodeRuntime) : null,
    seasons_count: Number.isInteger(data.number_of_seasons) && data.number_of_seasons > 0 ? data.number_of_seasons : null,
    genre: genreNames(data.genres),
    // Synopsis (overview TMDb) — pré-remplit le champ « Résumé » du formulaire.
    synopsis: String(data.overview || '').replace(/\s+/g, ' ').trim() || null,
    cover_url: posterUrl(data.poster_path),
    external_id: String(data.id),
    imdb_id: data.imdb_id || null,
    source: 'tmdb',
  };
}

module.exports = {
  TmdbError,
  isConfigured,
  searchByKeyword,
  getMovieDetails,
  getTvDetails,
  posterUrl,
};
