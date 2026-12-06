/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// Client RAWG API — recherche / détails de jeux vidéo
// (https://rawg.io/apidocs). Exige une clé gratuite (RAWG_API_KEY,
// https://rawg.io/auth). SANS clé, le service est DÉSACTIVÉ proprement :
// RawgError 503 avec un message explicite (jamais d'erreur fatale).
// ------------------------------------------------------------
const env = require('../config/env');
const { createTtlCache } = require('./imageProcessor');

const RAWG_BASE = env.rawg.apiUrl;
const RAWG_KEY = env.rawg.apiKey;
const USER_AGENT = env.rawg.userAgent;

/**
 * Erreur de l'intégration RAWG.
 * Transport un statut HTTP à renvoyer au client.
 */
class RawgError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'RawgError';
    this.status = status;
  }
}

/**
 * Le service RAWG n'est « configuré » que si `RAWG_API_KEY` est renseignée
 * (et non la valeur d'exemple du .env.example).
 */
function isConfigured() {
  return typeof RAWG_KEY === 'string'
    && RAWG_KEY.trim().length > 0
    && !RAWG_KEY.includes('votre-cle');
}

// Cache in-memory (TTL 10 min) des réponses JSON RAWG : placé AU-DESSUS des
// appels réseau — une réponse déjà en cache ne consomme AUCUN quota. Seules
// les réponses RÉUSSIES sont mémorisées (même pattern que discogsClient).
const RAWG_JSON_CACHE = createTtlCache({ ttlMs: 10 * 60 * 1000, maxSize: 500 });

/**
 * Requête GET JSON vers l'API RAWG (clé passée en paramètre `key`).
 * @throws {RawgError} 401/403 (clé invalide), 502 (autre échec en amont).
 */
async function getJSON(url) {
  if (!isConfigured()) {
    throw new RawgError(
      "L'intégration RAWG n'est pas configurée (RAWG_API_KEY manquante dans .env — clé gratuite : https://rawg.io/auth).",
      503
    );
  }
  const cached = RAWG_JSON_CACHE.get(url);
  if (cached !== undefined) return cached;
  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new RawgError(`Impossible de joindre l'API RAWG (${err.message}).`, 502);
  }
  if (response.status === 401 || response.status === 403) {
    try { await response.body?.cancel(); } catch {}
    throw new RawgError(
      'Clé RAWG invalide ou expirée : régénérez-la (https://rawg.io/auth).',
      401
    );
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch {}
    throw new RawgError(`Erreur RAWG HTTP ${response.status}.`, 502);
  }
  const data = await response.json();
  RAWG_JSON_CACHE.set(url, data);
  return data;
}

/** Nom d'un développeur RAWG (formes `{ id, name }` ou imbriquées). */
function developerName(d) {
  if (!d || typeof d !== 'object') return '';
  return String(d.name || (d.developer && d.developer.name) || '').trim();
}

/**
 * Convertit une fiche RAWG en enregistrement NORMALISÉ :
 * { title, cover_url, platform, genre, developer, publisher, release_year,
 *   description, barcode, external_id, source: 'rawg' }.
 */
function toNormalized(g) {
  if (!g || typeof g !== 'object') return null;
  const platforms = Array.isArray(g.platforms) ? g.platforms : [];
  const genres = Array.isArray(g.genres) ? g.genres : [];
  const developers = Array.isArray(g.developers) ? g.developers : [];
  const publishers = Array.isArray(g.publishers) ? g.publishers : [];
  const released = String(g.released || '');
  return {
    title: String(g.name || '').trim() || null,
    // Jaquette / visuel principal de la fiche RAWG.
    cover_url: typeof g.background_image === 'string' && g.background_image ? g.background_image : null,
    platform: platforms.map((p) => (p && p.platform ? String(p.platform.name || '').trim() : '')).filter(Boolean).slice(0, 4).join(', ') || null,
    genre: genres.map((x) => String(x.name || '').trim()).filter(Boolean).slice(0, 3).join(', ') || null,
    developer: developers.map(developerName).filter(Boolean).slice(0, 3).join(', ') || null,
    publisher: publishers.map((p) => {
      if (!p || typeof p !== 'object') return '';
      return String(p.name || (p.publisher && p.publisher.name) || '').trim();
    }).filter(Boolean).slice(0, 3).join(', ') || null,
    release_year: /^\d{4}/.test(released) ? Number(released.slice(0, 4)) : null,
    // Synopsis (description RAWG, HTML nettoyée) — pré-remplit le champ « Résumé ».
    description: String(g.description_raw || g.description || '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || null,
    barcode: null,
    external_id: g.id != null ? String(g.id) : null,
    source: 'rawg',
  };
}

/**
 * Recherche de jeux par MOTS-CLÉS :
 *   GET /games?key=<clé>&search=<terme>&page_size=<n>
 * @returns {Promise<Array<object>} fiches normalisées (source « rawg »).
 * @throws {RawgError} 400 (requête vide), 401/502/503 selon l'échec.
 */
async function searchByKeyword(term, limit = 20) {
  const q = String(term || '').replace(/\s+/g, ' ').trim();
  if (!q) throw new RawgError('Requête RAWG vide : un terme de recherche est requis.', 400);
  const pageSize = Math.min(Math.max(Number(limit) || 20, 1), 20);
  const url = `${RAWG_BASE}/games?key=${encodeURIComponent(RAWG_KEY.trim())}`
    + `&search=${encodeURIComponent(q)}&page_size=${pageSize}`;
  const data = await getJSON(url);
  return (Array.isArray(data.results) ? data.results : [])
    .map(toNormalized)
    .filter((r) => r && r.title);
}

/**
 * Détails d'une fiche RAWG par identifiant :
 *   GET /games/<id>?key=<clé>
 * @returns {Promise<object|null>} fiche normalisée enrichie (description),
 *   ou null si inconnue.
 */
async function getGameDetails(id) {
  const gameId = Number.parseInt(String(id || '').trim(), 10);
  if (!Number.isInteger(gameId) || gameId <= 0) {
    throw new RawgError('Identifiant RAWG invalide.', 400);
  }
  const url = `${RAWG_BASE}/games/${gameId}?key=${encodeURIComponent(RAWG_KEY.trim())}`;
  const data = await getJSON(url);
  if (!data || typeof data !== 'object' || !data.name) return null;
  const record = toNormalized(data);
  // Résumé de la fiche (description HTML nettoyée — texte seul).
  record.description = String(data.description_raw || data.description || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || null;
  return record;
}

module.exports = {
  RawgError,
  isConfigured,
  searchByKeyword,
  getGameDetails,
};
