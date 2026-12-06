/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// Client TVmaze — recherche / détails de SÉRIES TV (https://www.tvmaze.com/
// documentation). API PUBLIQUE : aucune clé requise (usage raisonnable
// attendu — timeout propre + cache in-memory pour limiter les appels).
//
//   GET /search/shows?q=<terme>            (recherche de séries)
//   GET /shows/<id>                        (détails d'une série)
//   GET /shows/<id>/seasons                (liste des saisons)
//
// FORMAT NORMALISÉ renvoyé :
//   { title, entry_type: 'series', director_or_creator, release_year,
//     runtime_minutes, seasons_count, genre, cover_url, external_id
//     (tvmaze_id), imdb_id, source: 'tvmaze' }
// ------------------------------------------------------------
const env = require('../config/env');
const { createTtlCache } = require('./imageProcessor');

const TVMAZE_BASE = env.tvmaze.apiUrl;
const USER_AGENT = env.tvmaze.userAgent;

/**
 * Erreur de l'intégration TVmaze.
 * Transporte un statut HTTP à renvoyer au client.
 */
class TvmazeError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'TvmazeError';
    this.status = status;
  }
}

/**
 * La source TVmaze est TOUJOURS « configurée » (API publique sans clé).
 */
function isConfigured() {
  return true;
}

// Cache in-memory (TTL 10 min) des réponses JSON TVmaze : placé AU-DESSUS
// des appels réseau — une réponse déjà en cache ne consomme AUCUN quota.
// Seules les réponses RÉUSSIES sont mémorisées (même pattern que rawgClient).
const TVMAZE_JSON_CACHE = createTtlCache({ ttlMs: 10 * 60 * 1000, maxSize: 500 });

/**
 * Requête GET JSON vers l'API TVmaze.
 * @param {string} pathAndQuery chemin relatif + query string (ex. « /search/shows?q=… »).
 * @throws {TvmazeError} 404 (fiche inconnue), 502 (autre échec en amont).
 */
async function getJSON(pathAndQuery) {
  const url = `${TVMAZE_BASE}${pathAndQuery}`;
  const cached = TVMAZE_JSON_CACHE.get(url);
  if (cached !== undefined) return cached;
  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    throw new TvmazeError(`Impossible de joindre l'API TVmaze (${err.message}).`, 502);
  }
  if (response.status === 404) {
    try { await response.body?.cancel(); } catch {}
    throw new TvmazeError('Série TVmaze introuvable (HTTP 404).', 404);
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch {}
    throw new TvmazeError(`Erreur TVmaze HTTP ${response.status}.`, 502);
  }
  const data = await response.json();
  TVMAZE_JSON_CACHE.set(url, data);
  return data;
}

/**
 * URL d'affiche haute résolution (image.original) depuis une fiche TVmaze,
 * ou null si absente.
 */
function coverUrlOf(show) {
  const image = show && typeof show.image === 'object' ? show.image : null;
  if (!image) return null;
  const url = image.original || image.medium || image.thumbnail || null;
  return typeof url === 'string' && url ? url : null;
}

/** Année (entier) extraite d'une date ISO TVmaze (« 2019-02-28 »), ou null. */
function yearOf(dateStr) {
  const s = String(dateStr || '');
  return /^\d{4}/.test(s) ? Number(s.slice(0, 4)) : null;
}

/**
 * Identifiant IMDb d'une fiche TVmaze : l'API le porte dans `externals.imdb`
 * (repli sur le champ legacy `imdb`).
 */
function imdbIdOf(show) {
  const ext = show && typeof show.externals === 'object' ? show.externals : null;
  const id = (ext && ext.imdb) || show.imdb;
  return id ? String(id) : null;
}

/**
 * Conversion d'une fiche TVmaze (résultat de recherche OU détails) en
 * enregistrement NORMALISÉ.
 */
function toNormalized(show) {
  if (!show || typeof show !== 'object' || !show.id) return null;
  const genres = Array.isArray(show.genres) ? show.genres : [];
  return {
    title: String(show.name || '').trim() || null,
    entry_type: 'series',
    // Créateurs (TVmaze legacy : `createdBy`, chaîne « A, B ») — plus fourni
    // par l'API actuelle ; complété si présent.
    director_or_creator: String(show.createdBy || '').trim() || null,
    release_year: yearOf(show.premiered),
    // Durée moyenne d'un épisode (minutes) — convention de la table movies_series.
    runtime_minutes: Number.isFinite(show.runtime) && show.runtime > 0 ? Math.round(show.runtime) : null,
    // Nombre de saisons : plus fourni dans le payload de base — complété via
    // getSeasonsCount() (endpoint /seasons) lors de la récupération des détails.
    seasons_count: Number.isInteger(show.numberOfSeasons) && show.numberOfSeasons > 0 ? show.numberOfSeasons : null,
    genre: genres.length > 0 ? genres.slice(0, 3).join(', ') : null,
    // Synopsis (summary TVmaze) — pré-remplit le champ « Résumé » du formulaire.
    synopsis: String(show.summary || '').replace(/\s+/g, ' ').trim() || null,
    cover_url: coverUrlOf(show),
    external_id: String(show.id),
    imdb_id: imdbIdOf(show),
    source: 'tvmaze',
  };
}

/**
 * Recherche de SÉRIES par mots-clés :
 *   GET /search/shows?q=<terme>
 * @returns {Promise<Array<object>} fiches normalisées (source « tvmaze »).
 * @throws {TvmazeError} 400 (requête vide), 502 selon l'échec.
 */
async function searchByKeyword(term, limit = 10) {
  const q = String(term || '').replace(/\s+/g, ' ').trim();
  if (!q) throw new TvmazeError('Requête TVmaze vide : un terme de recherche est requis.', 400);
  const maxLimit = Math.min(Math.max(Number(limit) || 10, 1), 25);
  const data = await getJSON(`/search/shows?q=${encodeURIComponent(q)}`);
  const results = Array.isArray(data) ? data : [];
  return results
    .map((r) => (r && r.show ? toNormalized(r.show) : null))
    .filter((r) => r && r.title)
    .slice(0, maxLimit);
}

/**
 * Détails d'une SÉRIE par identifiant TVmaze :
 *   GET /shows/<id>
 * @returns {Promise<object|null>} fiche normalisée enrichie, ou null si inconnue.
 */
async function getShowDetails(id) {
  const showId = Number.parseInt(String(id || '').trim(), 10);
  if (!Number.isInteger(showId) || showId <= 0) {
    throw new TvmazeError('Identifiant TVmaze invalide.', 400);
  }
  const data = await getJSON(`/shows/${showId}`);
  if (!data || typeof data !== 'object' || !data.id) return null;
  return toNormalized(data);
}

/**
 * Nombre de SAISONS d'une série (liste des saisons) :
 *   GET /shows/<id>/seasons
 * Utilisé pour compléter `seasons_count` quand la fiche ne le porte pas.
 * @returns {Promise<number|null>} nombre de saisons, ou null si indisponible.
 */
async function getSeasonsCount(id) {
  const showId = Number.parseInt(String(id || '').trim(), 10);
  if (!Number.isInteger(showId) || showId <= 0) return null;
  try {
    const data = await getJSON(`/shows/${showId}/seasons`);
    return Array.isArray(data) ? data.length : null;
  } catch (err) {
    // Non bloquant : la fiche de base reste exploitable sans le détail.
    if (err instanceof TvmazeError && err.status === 404) return null;
    throw err;
  }
}

module.exports = {
  TvmazeError,
  isConfigured,
  searchByKeyword,
  getShowDetails,
  getSeasonsCount,
};
