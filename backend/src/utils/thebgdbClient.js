/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// Client The BGDB — recherche / détails de jeux de société
// (https://thebgdb.org/fr/developers, API JSON : https://docs.thebgdb.org).
//
//   GET /v1/search?q=<terme>&type=games&limit=<n>&lang=fr
//   GET /v1/games/<id|slug>?lang=fr
//
// LECTURE GRATUITE SANS CLÉ (60 req/min, 2000/jour par adresse). Un jeton
// gratuit (THEBGDB_API_TOKEN, créé sur la page de compte thebgdb.org) relève
// les limites (90 req/min, 3000/jour) et est envoyé en
// `Authorization: Bearer bgdb_…`. SANS jeton, la source reste ACTIVE (mode
// anonyme) — le jeton n'est donc pas « requis » comme pour BGG.
//
// Rate-limiting : au-delà d'une limite, l'API répond 429 avec un en-tête
// `retry-after` (secondes). Le client attend ce délai et relance une fois ;
// si le refus est `weekly_limit` ou que l'attente dépasse 120 s, il abandonne
// proprement (jamais d'erreur fatale — même pattern que discogsClient).
//
// FORMAT NORMALISÉ renvoyé :
//   { title, entry_type: 'boardgame', system_or_designer, publisher,
//     release_year, players_min, players_max, playtime_minutes, genre,
//     cover_url, external_id, source: 'thebgdb' }
// ------------------------------------------------------------
const env = require('../config/env');
const { createTtlCache } = require('./imageProcessor');

const THEBGDB_BASE = env.thebgdb.apiUrl;
const THEBGDB_TOKEN = env.thebgdb.token;
const USER_AGENT = env.thebgdb.userAgent;

/**
 * Erreur de l'intégration The BGDB.
 * Transporte un statut HTTP à renvoyer au client.
 */
class TheBgdbError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'TheBgdbError';
    this.status = status;
  }
}

/**
 * La source The BGDB est TOUJOURS « configurée » (lecture publique sans clé).
 * Le jeton est optionnel : il relève simplement les limites de débit.
 */
function isConfigured() {
  return true;
}

/** Le jeton gratuit est-il renseigné (et non la valeur d'exemple) ? */
function hasToken() {
  return typeof THEBGDB_TOKEN === 'string'
    && THEBGDB_TOKEN.trim().length > 0
    && !THEBGDB_TOKEN.includes('votre-jeton');
}

// Cache in-memory (TTL 10 min) des réponses JSON The BGDB : placé AU-DESSUS
// des appels réseau — une réponse déjà en cache ne consomme AUCUN quota.
// Seules les réponses RÉUSSIES sont mémorisées (même pattern que discogsClient).
const THEBGDB_JSON_CACHE = createTtlCache({ ttlMs: 10 * 60 * 1000, maxSize: 500 });

/** En-têtes communs (jeton optionnel + User-Agent identifié). */
function buildHeaders() {
  const headers = { Accept: 'application/json', 'User-Agent': USER_AGENT };
  if (hasToken()) headers.Authorization = `Bearer ${THEBGDB_TOKEN.trim()}`;
  return headers;
}

/**
 * Requête GET JSON vers l'API The BGDB. Gère le 429 : attend `retry-after`
 * secondes puis relance UNE fois ; abandonne proprement si le refus est
 * `weekly_limit` ou si l'attente dépasse 120 s.
 * @returns {Promise<object>} JSON de la réponse (enveloppe `{ data, … }`).
 * @throws {TheBgdbError} 401/403 (jeton invalide), 429 (quota épuisé),
 *   502 (autre échec en amont).
 */
async function getJSON(url) {
  const cached = THEBGDB_JSON_CACHE.get(url);
  if (cached !== undefined) return cached;

  for (let attempt = 1; attempt <= 2; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: buildHeaders(),
        signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      throw new TheBgdbError(`Impossible de joindre l'API The BGDB (${err.message}).`, 502);
    }

    if (response.status === 401 || response.status === 403) {
      try { await response.body?.cancel(); } catch {}
      throw new TheBgdbError(
        'Jeton The BGDB invalide : régénérez-le sur la page de compte thebgdb.org.',
        401
      );
    }

    if (response.status === 429) {
      const retryAfter = parseInt(response.headers.get('retry-after'), 10);
      let code = null;
      try {
        const body = await response.json();
        code = body && body.code ? body.code : null;
      } catch {}
      // Refus hebdomadaire ou attente trop longue : inutile de relancer.
      if (code === 'weekly_limit' || (Number.isFinite(retryAfter) && retryAfter > 120)) {
        throw new TheBgdbError(
          'Limite The BGDB atteinte (429) : réessayez plus tard.',
          429
        );
      }
      if (attempt >= 2) {
        throw new TheBgdbError('Débit The BGDB atteint (429) : réessayez dans une minute.', 429);
      }
      const waitMs = (Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 120) : 60) * 1000;
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }

    if (!response.ok) {
      try { await response.body?.cancel(); } catch {}
      throw new TheBgdbError(`Erreur The BGDB HTTP ${response.status}.`, 502);
    }

    const data = await response.json();
    THEBGDB_JSON_CACHE.set(url, data);
    return data;
  }
  throw new TheBgdbError('Débit The BGDB atteint (429) : réessayez dans une minute.', 429);
}

// ------------------------------------------------------------
// Normalisation d'une fiche The BGDB en enregistrement unifié.
// ------------------------------------------------------------

/**
 * Chemin média The BGDB (« /v1/media/… ») -> URL absolue. Les chemins de
 * médias sont relatifs à la RACINE du domaine (et non au préfixe /v1 de
 * l'API) : on les rattache donc à l'origine (host) de THEBGDB_API_URL.
 */
function absoluteMediaUrl(path) {
  const p = String(path || '').trim();
  if (!p) return null;
  if (/^https?:\/\//i.test(p)) return p;
  let origin;
  try {
    origin = new URL(THEBGDB_BASE).origin;
  } catch {
    origin = THEBGDB_BASE.replace(/\/v1\/?$/, '');
  }
  return `${origin}${p.startsWith('/') ? '' : '/'}${p}`;
}

/**
 * Convertit une fiche The BGDB (résumé de recherche OU jeu complet) en
 * enregistrement NORMALISÉ.
 * @param {object} g objet The BGDB (SearchResult ou Game).
 * @returns {object|null} fiche normalisée, ou null si pas de titre.
 */
function toNormalized(g) {
  if (!g || typeof g !== 'object') return null;
  const title = String(g.name || '').trim();
  if (!title) return null;

  const players = g.players && typeof g.players === 'object' ? g.players : {};
  const playtime = g.playtime && typeof g.playtime === 'object' ? g.playtime : {};
  const credits = g.credits && typeof g.credits === 'object' ? g.credits : {};

  // Système / designer : The BGDB ne référence pas les JDR — on prend les
  // designers (les 3 premiers) comme « auteur / designer ».
  const designers = Array.isArray(credits.designers)
    ? credits.designers.map((d) => String(d && d.name || '').trim()).filter(Boolean).slice(0, 3).join(', ')
    : null;

  // Éditeur(s) : originalPublisher (objet { name }) + publishers (les 3 premiers).
  const publisherNames = [];
  if (g.originalPublisher && typeof g.originalPublisher === 'object' && g.originalPublisher.name) {
    publisherNames.push(String(g.originalPublisher.name).trim());
  }
  if (Array.isArray(credits.publishers)) {
    for (const p of credits.publishers) {
      const name = String(p && p.name || '').trim();
      if (name && !publisherNames.includes(name)) publisherNames.push(name);
    }
  }

  // Genre / mécanique : The BGDB renvoie les catégories / mécaniques dans la
  // fiche complète (si présentes) — sinon null (le formulaire le complétera).
  const genre = Array.isArray(g.categories) && g.categories.length > 0
    ? g.categories.map((c) => String(c && c.name || '').trim()).filter(Boolean).slice(0, 3).join(', ')
    : (Array.isArray(g.mechanics) && g.mechanics.length > 0
      ? g.mechanics.map((m) => String(m && m.name || '').trim()).filter(Boolean).slice(0, 3).join(', ')
      : null);

  return {
    title,
    entry_type: 'boardgame',
    system_or_designer: designers || null,
    publisher: publisherNames.slice(0, 3).join(', ') || null,
    release_year: Number.isInteger(g.yearPublished) ? g.yearPublished : null,
    players_min: Number.isInteger(players.min) && players.min > 0 ? players.min : null,
    players_max: Number.isInteger(players.max) && players.max > 0 ? players.max : null,
    playtime_minutes: Number.isInteger(playtime.min) && playtime.min > 0 ? playtime.min : null,
    min_age: Number.isInteger(g.minAge) && g.minAge > 0 ? g.minAge : null,
    genre,
    // Synopsis (description The BGDB) — pré-remplit le champ « Résumé ».
    description: String(g.description || g.summary || '').replace(/\s+/g, ' ').trim() || null,
    // Jaquette : image (grande) avec repli sur thumbnail.
    cover_url: absoluteMediaUrl(g.image || g.thumbnail),
    external_id: g.id != null ? String(g.id) : null,
    source: 'thebgdb',
  };
}

/**
 * Recherche de jeux par MOTS-CLÉS :
 *   GET /v1/search?q=<terme>&type=games&limit=<n>&lang=fr
 * @returns {Promise<Array<object>>} fiches normalisées (source « thebgdb »).
 * @throws {TheBgdbError} 400 (requête vide), 401/429/502 selon l'échec.
 */
async function searchByKeyword(term, limit = 10) {
  const q = String(term || '').replace(/\s+/g, ' ').trim();
  if (!q) throw new TheBgdbError('Requête The BGDB vide : un terme de recherche est requis.', 400);
  const maxLimit = Math.min(Math.max(Number(limit) || 10, 1), 100);
  const url = `${THEBGDB_BASE}/search?q=${encodeURIComponent(q)}&type=games&limit=${maxLimit}&lang=fr`;
  const data = await getJSON(url);
  return (Array.isArray(data.data) ? data.data : [])
    .map(toNormalized)
    .filter((r) => r && r.title);
}

/**
 * Détails d'un jeu par identifiant ou slug :
 *   GET /v1/games/<id|slug>?lang=fr
 * @returns {Promise<object|null>} fiche normalisée enrichie (description),
 *   ou null si inconnu.
 */
async function getGame(idOrSlug) {
  const id = String(idOrSlug || '').trim();
  if (!id) throw new TheBgdbError('Identifiant The BGDB invalide.', 400);
  const url = `${THEBGDB_BASE}/games/${encodeURIComponent(id)}?lang=fr`;
  const data = await getJSON(url);
  if (!data || typeof data !== 'object' || !data.data) return null;
  const record = toNormalized(data.data);
  if (!record) return null;
  // Résumé de la fiche (description nettoyée — texte seul).
  record.description = String(data.data.description || data.data.summary || '')
    .replace(/\s+/g, ' ')
    .trim() || null;
  return record;
}

module.exports = {
  TheBgdbError,
  isConfigured,
  hasToken,
  searchByKeyword,
  getGame,
};
