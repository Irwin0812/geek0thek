/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// Client IGDB API (https://api.igdb.com/v4) — recherche / détails de jeux
// vidéo. L'API IGDB exige un jeton OAuth2 TWITCH :
//   1. Application Twitch (https://dev.twitch.tv/console/apps) avec la
//      redirect URI http://localhost (aucun flux navigateur n'est utilisé ici) ;
//   2. Échange client_credentials : POST https://id.twitch.tv/oauth2/token
//      (grant_type=client_credentials, client_id + client_secret) ;
//   3. Le jeton (valable ~1 heure) est MIS EN CACHE MÉMOIRE jusqu'à son
//      expiration (moins de marge de sécurité de 60 s) puis réutilisé pour
//      toutes les requêtes IGDB (en-tête Authorization: Bearer <jeton>).
// SANS TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET, le service est DÉSACTIVÉ
// proprement : IgdbError 503 avec un message explicite (jamais d'erreur
// fatale).
// ------------------------------------------------------------
const env = require('../config/env');

const IGDB_BASE = env.igdb.apiUrl;
const TWITCH_TOKEN_URL = env.twitch.tokenUrl;
const TWITCH_CLIENT_ID = env.twitch.clientId;
const TWITCH_CLIENT_SECRET = env.twitch.clientSecret;
const USER_AGENT = env.igdb.userAgent;

/**
 * Erreur de l'intégration IGDB.
 * Transport un statut HTTP à renvoyer au client.
 */
class IgdbError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'IgdbError';
    this.status = status;
  }
}

/**
 * Le service IGDB n'est « configuré » que si les identifiants Twitch sont
 * renseignés (et non les valeurs d'exemple du .env.example — vides ou
 * commençant par « votre- »). Sans identifiants VALIDES, la source est
 * ignorée proprement (« unconfigured ») : aucun appel OAuth2 invalide n'est
 * tenté, ce qui ne ralentit ni n'échoue jamais la recherche globale.
 */
function isConfigured() {
  const idOk = typeof TWITCH_CLIENT_ID === 'string'
    && TWITCH_CLIENT_ID.trim().length > 0
    && !TWITCH_CLIENT_ID.trim().startsWith('votre-');
  const secretOk = typeof TWITCH_CLIENT_SECRET === 'string'
    && TWITCH_CLIENT_SECRET.trim().length > 0
    && !TWITCH_CLIENT_SECRET.trim().startsWith('votre-');
  return idOk && secretOk;
}

// ------------------------------------------------------------
// Jeton OAuth2 Twitch — cache mémoire jusqu'à expiration.
// Le jeton client_credentials Twitch est valable ~1 heure (expires_in) : on le
// conserve en mémoire et on ne le renouvelle QUE s'il expire (marge de 60 s).
// ------------------------------------------------------------
let cachedToken = null; // { accessToken, expiresAt }

/**
 * Renvoie un jeton Twitch valide (cache mémoire jusqu'à expiration).
 * @throws {IgdbError} 503 (identifiants absents), 401/502 (échec d'échange).
 */
async function getAccessToken() {
  if (!isConfigured()) {
    throw new IgdbError(
      "L'intégration IGDB n'est pas configurée (TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET manquants dans .env — application Twitch gratuite : https://dev.twitch.tv/console/apps).",
      503
    );
  }
  // Jeton encore valide (marge de sécurité 60 s) -> réutilisé tel quel.
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60 * 1000) {
    return cachedToken.accessToken;
  }
  let response;
  try {
    response = await fetch(TWITCH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        client_id: TWITCH_CLIENT_ID.trim(),
        client_secret: TWITCH_CLIENT_SECRET.trim(),
        grant_type: 'client_credentials',
      }).toString(),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new IgdbError(`Impossible de joindre l'API Twitch pour le jeton IGDB (${err.message}).`, 502);
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch {}
    const status = response.status === 401 || response.status === 403 ? 401 : 502;
    throw new IgdbError(
      `Échec de l'obtention du jeton Twitch/IGDB (HTTP ${response.status}) : vérifiez TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET.`,
      status
    );
  }
  const data = await response.json();
  if (!data || typeof data.access_token !== 'string') {
    throw new IgdbError('Réponse Twitch inattendue (access_token absent).', 502);
  }
  // expires_in est en secondes (Twitch renvoie ~3600) : cache mémoire jusqu'à
  // expiration, avec une marge de sécurité de 60 s.
  const expiresIn = Number(data.expires_in) > 0 ? Number(data.expires_in) : 3600;
  cachedToken = { accessToken: data.access_token, expiresAt: Date.now() + expiresIn * 1000 };
  return cachedToken.accessToken;
}

/**
 * Requête POST JSON vers l'API IGDB (jeton Bearer en mémoire).
 * @throws {IgdbError} 401 (jeton invalide), 502 (autre échec en amont).
 */
async function postIGDB(endpoint, body) {
  const token = await getAccessToken();
  let response;
  try {
    response = await fetch(`${IGDB_BASE}/${endpoint}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'text/plain',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: String(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new IgdbError(`Impossible de joindre l'API IGDB (${err.message}).`, 502);
  }
  if (response.status === 401 || response.status === 403) {
    try { await response.body?.cancel(); } catch {}
    // Jeton invalide / périmé : on purge le cache pour forcer un nouvel échange.
    cachedToken = null;
    throw new IgdbError(
      'Jeton Twitch/IGDB invalide ou expiré : vérifiez TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET.',
      401
    );
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch {}
    throw new IgdbError(`Erreur IGDB HTTP ${response.status}.`, 502);
  }
  return response.json();
}

/** Nom d'une société IGDB (`involved_companies[].company.name`). */
function companyName(ic) {
  if (!ic || typeof ic !== 'object') return '';
  return String((ic.company && ic.company.name) || '').trim();
}

/**
 * Convertit une fiche IGDB en enregistrement NORMALISÉ :
 * { title, cover_url, platform, genre, developer, publisher, release_year,
 *   description, barcode, external_id, source: 'igdb' }.
 */
function toNormalized(g) {
  if (!g || typeof g !== 'object') return null;
  // Jaquette : `cover.image_url` (IGDB préfixe « https://images.igdb.com/igdb/image/upload/t_…/ »).
  let cover = '';
  if (g.cover && typeof g.cover.image_url === 'string' && g.cover.image_url) {
    cover = g.cover.image_url.startsWith('http')
      ? g.cover.image_url
      : `https://images.igdb.com/igdb/image/upload/${g.cover.image_url}`;
  }
  const platforms = Array.isArray(g.platforms) ? g.platforms : [];
  const genres = Array.isArray(g.genres) ? g.genres : [];
  // Développeurs / éditeurs : `involved_companies` (company + developer/publisher booléens).
  const companies = Array.isArray(g.involved_companies) ? g.involved_companies : [];
  const developers = companies.filter((ic) => ic && ic.developer).map(companyName).filter(Boolean);
  const publishers = companies.filter((ic) => ic && ic.publisher).map(companyName).filter(Boolean);
  // Date de sortie (epoch secondes) -> année.
  let releaseYear = null;
  if (typeof g.first_release_date === 'number' && g.first_release_date > 0) {
    const y = new Date(g.first_release_date * 1000).getUTCFullYear();
    if (y >= 1970 && y <= 2100) releaseYear = y;
  }
  return {
    title: String(g.name || '').trim() || null,
    cover_url: cover || null,
    platform: platforms.map((p) => String(p.name || '').trim()).filter(Boolean).slice(0, 4).join(', ') || null,
    genre: genres.map((x) => String(x.name || '').trim()).filter(Boolean).slice(0, 3).join(', ') || null,
    developer: developers.slice(0, 3).join(', ') || null,
    publisher: publishers.slice(0, 3).join(', ') || null,
    release_year: releaseYear,
    // Synopsis (summary IGDB, HTML nettoyée) — pré-remplit le champ « Résumé ».
    description: String(g.summary || '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || null,
    barcode: null,
    external_id: g.id != null ? String(g.id) : null,
    source: 'igdb',
  };
}

/**
 * Recherche de jeux par MOTS-CLÉS (requête IGDB « search ») :
 *   POST /games  body: search "<terme>"; fields …; limit <n>;
 * @returns {Promise<Array<object>} fiches normalisées (source « igdb »).
 * @throws {IgdbError} 400 (requête vide), 401/502/503 selon l'échec.
 */
async function searchByKeyword(term, limit = 20) {
  const q = String(term || '').replace(/\s+/g, ' ').trim();
  if (!q) throw new IgdbError('Requête IGDB vide : un terme de recherche est requis.', 400);
  const maxLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);
  // Échappement des guillemets dans le terme (syntaxe de requête IGDB).
  const escaped = q.replace(/"/g, '\\"');
  // `summary` demandé dès la recherche : le synopsis pré-remplit le champ
  // « Résumé » du formulaire sans appel de détails supplémentaire.
  const fields = 'id,name,cover,platforms,genres,involved_companies,first_release_date,summary';
  const body = `search "${escaped}"; fields ${fields}; limit ${maxLimit};`;
  const rows = await postIGDB('games', body);
  return (Array.isArray(rows) ? rows : [])
    .map(toNormalized)
    .filter((r) => r && r.title);
}

/**
 * Détails d'une fiche IGDB par identifiant :
 *   POST /games  body: where id = <id>; fields …;
 * @returns {Promise<object|null>} fiche normalisée enrichie (summary),
 *   ou null si inconnue.
 */
async function getGameDetails(id) {
  const gameId = Number.parseInt(String(id || '').trim(), 10);
  if (!Number.isInteger(gameId) || gameId <= 0) {
    throw new IgdbError('Identifiant IGDB invalide.', 400);
  }
  const fields = 'id,name,cover,platforms,genres,involved_companies,first_release_date,summary';
  const body = `where id = ${gameId}; fields ${fields};`;
  const rows = await postIGDB('games', body);
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const record = toNormalized(rows[0]);
  // Résumé de la fiche (summary HTML nettoyé — texte seul).
  record.summary = String(rows[0].summary || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || null;
  return record;
}

module.exports = {
  IgdbError,
  isConfigured,
  searchByKeyword,
  getGameDetails,
};
