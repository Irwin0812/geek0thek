/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// Client Open-Source-Games API (https://open-source-games.com/api) —
// catalogue de jeux vidéo open source (2000+ jeux). API PUBLIQUE : aucune
// clé requise, quota 100 requêtes/min. Endpoints utilisés :
//   GET /search?q=<terme>          — recherche plein texte (titre/description/topics)
//   GET /games?pageSize=<n>        — catalogue (tri/pagination)
//   GET /games/<slug>              — détail d'un jeu par slug
// ------------------------------------------------------------
const env = require('../config/env');

const OSG_BASE = env.openSourceGames.apiUrl;
const USER_AGENT = env.openSourceGames.userAgent;

/**
 * Erreur de l'intégration Open-Source-Games.
 * Transport un statut HTTP à renvoyer au client.
 */
class OpenSourceGamesError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'OpenSourceGamesError';
    this.status = status;
  }
}

/** Le service est toujours « configuré » (API publique sans clé). */
function isConfigured() {
  return true;
}

/**
 * Requête GET JSON vers l'API Open-Source-Games.
 * @throws {OpenSourceGamesError} 429 (quota), 502 (autre échec en amont).
 */
async function getJSON(url) {
  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new OpenSourceGamesError(`Impossible de joindre l'API Open-Source-Games (${err.message}).`, 502);
  }
  if (response.status === 429) {
    try { await response.body?.cancel(); } catch {}
    throw new OpenSourceGamesError(
      'Quota Open-Source-Games atteint (429) : réessayez dans une minute.',
      429
    );
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch {}
    throw new OpenSourceGamesError(`Erreur Open-Source-Games HTTP ${response.status}.`, 502);
  }
  return response.json();
}

/**
 * Convertit une fiche Open-Source-Games en enregistrement NORMALISÉ :
 * { title, cover_url, platform, genre, developer, publisher, release_year,
 *   description, barcode, external_id, source: 'open-source-games' }.
 */
function toNormalized(g) {
  if (!g || typeof g !== 'object') return null;
  // Visuel : première CAPTURE D'ÉCRAN (screenshotUrls[0]) en PRIORITÉ — c'est
  // l'image la plus GRANDE proposée par l'API (la miniature thumbnailUrl est
  // nettement plus petite et pixelisée à l'affichage) ; repli sur la
  // miniature si aucune capture n'est fournie.
  let cover = '';
  if (Array.isArray(g.screenshotUrls) && typeof g.screenshotUrls[0] === 'string') cover = g.screenshotUrls[0];
  else if (typeof g.thumbnailUrl === 'string' && g.thumbnailUrl) cover = g.thumbnailUrl;
  // Année : date de création du dépôt (createdAt) — les jeux open source n'ont
  // pas de « date de sortie » au sens commercial.
  let releaseYear = null;
  const created = String(g.createdAt || '');
  if (/^\d{4}/.test(created)) {
    const y = Number(created.slice(0, 4));
    if (y >= 1970 && y <= 2100) releaseYear = y;
  }
  return {
    title: String(g.title || '').trim() || null,
    cover_url: cover || null,
    platform: Array.isArray(g.platforms) ? g.platforms.map((p) => String(p).trim()).filter(Boolean).slice(0, 4).join(', ') : null,
    // Genre : `genre` (ex. « board ») ou `category` (ex. « Boardgame »).
    genre: String(g.genre || g.category || '').trim() || null,
    // Jeux open source : pas de développeur / éditeur commercial identifié.
    developer: null,
    publisher: null,
    release_year: releaseYear,
    // Synopsis (description du dépôt) — pré-remplit le champ « Résumé ».
    description: String(g.description || '').replace(/\s+/g, ' ').trim() || null,
    barcode: null,
    external_id: g.slug != null ? String(g.slug) : (g.id != null ? String(g.id) : null),
    source: 'open-source-games',
  };
}

/**
 * Recherche de jeux par MOTS-CLÉS dans le catalogue open source :
 *   GET /search?q=<terme>&pageSize=<n>
 * @returns {Promise<Array<object>} fiches normalisées (source « open-source-games »).
 * @throws {OpenSourceGamesError} 400 (requête vide), 429/502 selon l'échec.
 */
async function searchByKeyword(term, limit = 20) {
  const q = String(term || '').replace(/\s+/g, ' ').trim();
  if (!q) throw new OpenSourceGamesError('Requête Open-Source-Games vide : un terme de recherche est requis.', 400);
  const pageSize = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const url = `${OSG_BASE}/search?q=${encodeURIComponent(q)}&pageSize=${pageSize}`;
  const data = await getJSON(url);
  const results = (data && data.data && Array.isArray(data.data.results)) ? data.data.results : [];
  return results.map(toNormalized).filter((r) => r && r.title);
}

/**
 * Catalogue open source (tri par étoiles décroissant par défaut) :
 *   GET /games?sort=stars&order=desc&pageSize=<n>
 * @returns {Promise<Array<object>} fiches normalisées (source « open-source-games »).
 */
async function listCatalog(limit = 20) {
  const pageSize = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const url = `${OSG_BASE}/games?sort=stars&order=desc&pageSize=${pageSize}`;
  const data = await getJSON(url);
  const games = (data && data.data && Array.isArray(data.data.games)) ? data.data.games : [];
  return games.map(toNormalized).filter((r) => r && r.title);
}

/**
 * Détail d'un jeu open source par slug :
 *   GET /games/<slug>
 * @returns {Promise<object|null>} fiche normalisée enrichie (description),
 *   ou null si inconnue.
 */
async function getGameDetails(slug) {
  const s = String(slug || '').trim();
  if (!s) throw new OpenSourceGamesError('Slug Open-Source-Games invalide.', 400);
  const url = `${OSG_BASE}/games/${encodeURIComponent(s)}`;
  const data = await getJSON(url);
  const g = (data && data.data && data.data.game) ? data.data.game : null;
  if (!g) return null;
  const record = toNormalized(g);
  record.description = String(g.description || '').replace(/\s+/g, ' ').trim() || null;
  return record;
}

module.exports = {
  OpenSourceGamesError,
  isConfigured,
  searchByKeyword,
  listCatalog,
  getGameDetails,
};
