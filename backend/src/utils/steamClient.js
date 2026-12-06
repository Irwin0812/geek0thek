/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// Client Steam — recherche / détails de jeux vidéo + bibliothèque
// (https://partner.steamgames.com/doc/webapi). Exige une clé gratuite
// (STEAM_API_KEY, https://steamcommunity.com/dev/apikey) pour être
// considérée « configurée ». SANS clé, le service est DÉSACTIVÉ proprement :
// SteamError 503 avec un message explicite (jamais d'erreur fatale).
//
// RECHERCHE : l'endpoint officiel du STORE —
//   GET https://store.steampowered.com/api/storesearch/?term=<terme>&l=french&cc=FR
// (public, instantané, renvoie { items: [{ id, name, price }] }) — enrichi
// ensuite en PARALLÈLE via l'endpoint public appdetails du store (jaquette
// header_image, genres, développeurs, éditeurs). L'ancien endpoint
// ISteamApps/SearchForApps (déprécié / lent) n'est plus utilisé.
// NB : appdetails ne renvoie pas la date de sortie — `release_year` reste
// null pour les fiches Steam (les autres sources RAWG/IGDB le fournissent).
//
// STEAM_ID (optionnel) : identifiant Steam64 du compte dont on lit la
// bibliothèque (GET /IPlayerService/GetOwnedGames/v1/ — API partenaire, clé
// requise). Sans STEAM_ID, la bibliothèque n'est pas disponible (message
// clair, non bloquant).
// ------------------------------------------------------------
const env = require('../config/env');
const { createTtlCache } = require('./imageProcessor');

// Deux hôtes Steam distincts :
//  - STEAM_BASE         : API du STORE (storesearch / appdetails — publics) ;
//  - STEAM_PARTNER_BASE : Web API PARTENAIRE (IPlayerService, clé requise).
const STEAM_BASE = env.steam.apiUrl;
const STEAM_PARTNER_BASE = env.steam.partnerApiUrl;
const STEAM_KEY = env.steam.apiKey;
const STEAM_ID = env.steam.steamId;
const USER_AGENT = env.steam.userAgent;

/**
 * Erreur de l'intégration Steam.
 * Transport un statut HTTP à renvoyer au client.
 */
class SteamError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'SteamError';
    this.status = status;
  }
}

/** Le service Steam n'est « configuré » que si `STEAM_API_KEY` est renseignée. */
function isConfigured() {
  return typeof STEAM_KEY === 'string'
    && STEAM_KEY.trim().length > 0
    && !STEAM_KEY.includes('votre-cle');
}

/** La bibliothèque Steam n'est disponible que si `STEAM_ID` est renseignée. */
function isLibraryConfigured() {
  return typeof STEAM_ID === 'string' && /^\d{17}$/.test(STEAM_ID.trim());
}

// Cache in-memory (TTL 10 min) des réponses JSON Steam : placé AU-DESSUS des
// appels réseau — une réponse déjà en cache ne consomme AUCUN quota. Seules
// les réponses RÉUSSIES sont mémorisées (même pattern que discogsClient).
const STEAM_JSON_CACHE = createTtlCache({ ttlMs: 10 * 60 * 1000, maxSize: 500 });

/**
 * Requête GET JSON vers l'API Steam Web (clé passée en paramètre `key`).
 * @throws {SteamError} 401/403 (clé invalide), 502 (autre échec en amont).
 */
async function getJSON(url) {
  if (!isConfigured()) {
    throw new SteamError(
      "L'intégration Steam n'est pas configurée (STEAM_API_KEY manquante dans .env — clé gratuite : https://steamcommunity.com/dev/apikey).",
      503
    );
  }
  const cached = STEAM_JSON_CACHE.get(url);
  if (cached !== undefined) return cached;
  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new SteamError(`Impossible de joindre l'API Steam (${err.message}).`, 502);
  }
  if (response.status === 401 || response.status === 403) {
    try { await response.body?.cancel(); } catch {}
    throw new SteamError(
      'Clé Steam invalide ou expirée : régénérez-la (https://steamcommunity.com/dev/apikey).',
      401
    );
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch {}
    throw new SteamError(`Erreur Steam HTTP ${response.status}.`, 502);
  }
  const data = await response.json();
  STEAM_JSON_CACHE.set(url, data);
  return data;
}

/**
 * Convertit une fiche Steam (résultat de recherche OU GetAppDetails) en
 * enregistrement NORMALISÉ :
 * { title, cover_url, platform, genre, developer, publisher, release_year,
 *   description, barcode, external_id, source: 'steam' }.
 */
function toNormalized(app) {
  if (!app || typeof app !== 'object') return null;
  const name = String(app.name || '').trim();
  // Visuel haute résolution : `header_image` (recherche) ou
  // `data.header_image` (GetAppDetails).
  let cover = '';
  if (typeof app.header_image === 'string') cover = app.header_image;
  else if (app.data && typeof app.data.header_image === 'string') cover = app.data.header_image;
  // GetAppDetails / appdetails : les métadonnées vivent dans `data`.
  const d = app.data || {};
  const genres = Array.isArray(d.genres) ? d.genres : [];
  // developers / publishers : tableau de CHAÎNES (appdetails du store, ex.
  // ["Bethesda Game Studios"]) OU d'objets { name } (GetAppDetails partenaire).
  const toNames = (arr) => (Array.isArray(arr) ? arr : [])
    .map((x) => String(typeof x === 'string' ? x : (x && x.name) || '').trim())
    .filter(Boolean);
  const developers = toNames(d.developers);
  const publishers = toNames(d.publishers);
  // Date de sortie : `release_date` (« 12 déc. 2019 ») — on extrait l'année.
  const releaseDate = String(d.release_date || app.release_date || '');
  const yearMatch = releaseDate.match(/(19|20)\d{2}/);
  return {
    title: name || null,
    cover_url: cover || null,
    platform: 'PC (Steam)',
    genre: genres.map((g) => String(g.description || '').trim()).filter(Boolean).slice(0, 3).join(', ') || null,
    // developers / publishers déjà extraits en chaînes par toNames.
    developer: developers.slice(0, 3).join(', ') || null,
    publisher: publishers.slice(0, 3).join(', ') || null,
    release_year: yearMatch ? Number(yearMatch[0]) : null,
    // Synopsis (description courte Steam) — pré-remplit le champ « Résumé ».
    description: String(d.short_description || d.about_the_game || '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || null,
    barcode: null,
    // AppID : `appid` (GetAppDetails / GetOwnedGames), `steam_appid`
    // (appdetails du store) ou `id` (résultat storesearch).
    external_id: app.appid != null ? String(app.appid)
      : (app.steam_appid != null ? String(app.steam_appid)
        : (app.id != null ? String(app.id) : null)),
    source: 'steam',
  };
}

/**
 * Recherche de jeux par MOTS-CLÉS via l'API officielle du STORE :
 *   GET https://store.steampowered.com/api/storesearch/?term=<terme>&l=french&cc=FR
 * (endpoint public, instantané — renvoie { items: [{ id, name, price }] }).
 * Les résultats sont ensuite ENRICHIS en parallèle via l'endpoint public
 * appdetails (jaquette header_image, genres, développeurs, éditeurs) :
 * un échec d'enrichissement ne fait jamais perdre le résultat de base.
 * @returns {Promise<Array<object>} fiches normalisées (source « steam »).
 * @throws {SteamError} 400 (requête vide), 502/503 selon l'échec.
 */
async function searchByKeyword(term, limit = 20) {
  const q = String(term || '').replace(/\s+/g, ' ').trim();
  if (!q) throw new SteamError('Requête Steam vide : un terme de recherche est requis.', 400);
  const maxTotal = Math.min(Math.max(Number(limit) || 20, 1), 50);
  // Endpoint public du store (pas de clé requise — la clé Steam reste exigée
  // pour que la source soit « configurée » côté /api/games/search/status).
  // `filters=description` : la description courte est demandée dès la
  // recherche — elle pré-remplit le champ « Résumé » du formulaire.
  const url = `${STEAM_BASE}/storesearch/?term=${encodeURIComponent(q)}&l=french&cc=FR&filters=description`;
  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new SteamError(`Impossible de joindre l'API Steam Store Search (${err.message}).`, 502);
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch {}
    throw new SteamError(`Erreur Steam Store Search HTTP ${response.status}.`, 502);
  }
  const data = await response.json();
  const items = (Array.isArray(data.items) ? data.items : [])
    .filter((it) => it && it.id != null)
    .slice(0, maxTotal);
  if (items.length === 0) return [];

  // Enrichissement PARALLÈLE via l'endpoint public appdetails du store :
  // jaquette (header_image) + genres + développeurs/éditeurs. Chaque appel
  // échoue SANS BLOQUER les autres (Promise.allSettled) — le résultat de base
  // (titre + id) est toujours conservé.
  const enriched = await Promise.allSettled(
    items.map(async (it) => {
      try {
        const details = await fetch(
          `${STEAM_BASE}/appdetails?appids=${encodeURIComponent(String(it.id))}&filters=basic,genres,developers,publishers,description&l=french&cc=FR`,
          {
            method: 'GET',
            headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(10000),
          }
        );
        if (!details.ok) return it;
        const d = await details.json();
        const app = d && typeof d === 'object' ? d[String(it.id)] : null;
        // appdetails renvoie { success: false } si l'app est inconnue.
        return (app && app.success !== false) ? { ...it, data: app.data || {} } : it;
      } catch (_) {
        return it;
      }
    })
  );

  return enriched
    .map((r) => (r.status === 'fulfilled' ? r.value : null))
    .filter(Boolean)
    .map(toNormalized)
    .filter((r) => r && r.title);
}

/**
 * Détails d'une fiche Steam par AppID (endpoint public du store) :
 *   GET https://store.steampowered.com/api/appdetails?appids=<appid>&filters=basic,genres,developers,publishers
 * Renvoie { [appid]: { success, data: { name, header_image, genres, … } } }.
 * @returns {Promise<object|null>} fiche normalisée enrichie (description),
 *   ou null si inconnue.
 */
async function getGameDetails(appid) {
  const id = Number.parseInt(String(appid || '').trim(), 10);
  if (!Number.isInteger(id) || id <= 0) {
    throw new SteamError('AppID Steam invalide.', 400);
  }
  const url = `${STEAM_BASE}/appdetails?appids=${id}`
    + `&filters=basic,genres,developers,publishers&l=french&cc=FR`;
  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new SteamError(`Impossible de joindre l'API Steam (${err.message}).`, 502);
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch {}
    throw new SteamError(`Erreur Steam HTTP ${response.status}.`, 502);
  }
  const data = await response.json();
  const app = data && typeof data === 'object' ? data[String(id)] : null;
  if (!app || app.success === false || !app.data) return null;
  const record = toNormalized({ ...app.data, appid: id });
  // Résumé de la fiche (description courte).
  record.description = String(app.data.short_description || app.data.about_the_game || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || null;
  return record;
}

/**
 * Bibliothèque Steam du compte `STEAM_ID` (si configurée) :
 *   GET /IPlayerService/GetOwnedGames/v1/?steamid=<STEAM_ID>&key=<clé>
 * @returns {Promise<Array<object>} fiches normalisées (source « steam »).
 * @throws {SteamError} 503 si STEAM_ID absente, 401/502 selon l'échec.
 */
async function getLibrary() {
  if (!isLibraryConfigured()) {
    throw new SteamError(
      "La bibliothèque Steam n'est pas disponible (STEAM_ID manquante ou invalide dans .env — identifiant Steam64 attendu).",
      503
    );
  }
  const url = `${STEAM_PARTNER_BASE}/IPlayerService/GetOwnedGames/v1/?steamid=${encodeURIComponent(STEAM_ID.trim())}`
    + `&key=${encodeURIComponent(STEAM_KEY.trim())}&includeAppInfo=1`;
  const data = await getJSON(url);
  return (Array.isArray(data.response && data.response.games) ? data.response.games : [])
    .map(toNormalized)
    .filter((r) => r && r.title);
}

module.exports = {
  SteamError,
  isConfigured,
  isLibraryConfigured,
  searchByKeyword,
  getGameDetails,
  getLibrary,
};
