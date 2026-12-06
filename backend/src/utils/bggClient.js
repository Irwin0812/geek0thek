/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// Client BGG XML API2 — recherche / détails de jeux de PLATEAU et de RÔLE
// (https://boardgamegeek.com/wiki/page/BGG_XML_API2).
//
//   GET /xmlapi2/search?query=<terme>&type=boardgame,rpgitem
//   GET /xmlapi2/thing?id=<id>&type=boardgame,rpgitem
//
// BGG EXIGE un jeton d'application (enregistrement gratuit sur
// https://boardgamegeek.com/applications) envoyé en header
// `Authorization: Bearer <jeton>`. SANS jeton, la source est DÉSACTIVÉE
// proprement : BggError 503 avec un message explicite (jamais d'erreur
// fatale — même pattern que rawgClient / discogsClient).
//
// Rate-limiting : BGG met en file les requêtes trop fréquentes (HTTP 202
// « queued ») et renvoie 500/503 « too busy ». Le client gère les deux :
//   - un délai minimum entre deux requêtes (BGG_MIN_INTERVAL_MS, défaut 5 s) ;
//   - une relance automatique sur 202 / 429 / 500 / 503 (jusqu'à 3 essais,
//     en respectant Retry-After si présent).
//
// FORMAT NORMALISÉ renvoyé :
//   { title, entry_type: 'boardgame'|'rpg', system_or_designer, publisher,
//     release_year, players_min, players_max, playtime_minutes, genre,
//     cover_url, external_id, source: 'bgg' }
// ------------------------------------------------------------
const env = require('../config/env');
const { createTtlCache } = require('./imageProcessor');

const BGG_BASE = env.bgg.apiUrl;
const BGG_TOKEN = env.bgg.token;
const USER_AGENT = env.bgg.userAgent;
const MIN_INTERVAL_MS = Math.max(0, env.bgg.minIntervalMs);

/**
 * Erreur de l'intégration BGG.
 * Transporte un statut HTTP à renvoyer au client.
 */
class BggError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'BggError';
    this.status = status;
  }
}

/**
 * La source BGG n'est « configurée » que si `BGG_API_TOKEN` est renseigné
 * (et non la valeur d'exemple du .env.example).
 */
function isConfigured() {
  return typeof BGG_TOKEN === 'string'
    && BGG_TOKEN.trim().length > 0
    && !BGG_TOKEN.includes('votre-jeton');
}

// ------------------------------------------------------------
// Sérialisation des requêtes (délai minimum entre deux appels BGG)
// ------------------------------------------------------------
let lastRequestAt = 0;
let chain = Promise.resolve();

/**
 * Enfile une action APRÈS la précédente (une seule requête BGG à la fois)
 * et attend le délai minimum depuis la dernière requête.
 */
function withBggThrottle(fn) {
  const run = chain.then(async () => {
    const wait = lastRequestAt + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRequestAt = Date.now();
    return fn();
  });
  // La chaîne ne doit jamais se rompre : une erreur d'une requête ne bloque
  // pas les suivantes.
  chain = run.catch(() => {});
  return run;
}

// Cache in-memory (TTL 10 min) des réponses XML BGG : placé AU-DESSUS des
// appels réseau — une réponse déjà en cache ne consomme AUCUN quota. Seules
// les réponses RÉUSSIES sont mémorisées (même pattern que discogsClient).
const BGG_XML_CACHE = createTtlCache({ ttlMs: 10 * 60 * 1000, maxSize: 500 });

/**
 * Requête GET XML vers l'API BGG (jeton en `Authorization: Bearer`).
 * Gère le rate-limiting : relance sur 202 / 429 / 500 / 503 (max 3 essais,
 * délai = Retry-After si présent, sinon 5 s).
 * @returns {Promise<string>} corps XML de la réponse.
 * @throws {BggError} 401 (jeton invalide), 429 (quota épuisé après relances),
 *   502 (autre échec en amont), 503 (non configuré).
 */
async function getXml(url) {
  if (!isConfigured()) {
    throw new BggError(
      "L'intégration BGG n'est pas configurée (BGG_API_TOKEN manquant dans .env — jeton gratuit : https://boardgamegeek.com/applications).",
      503
    );
  }
  const cached = BGG_XML_CACHE.get(url);
  if (cached !== undefined) return cached;

  const MAX_ATTEMPTS = 3;
  let lastError = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let response;
    try {
      response = await withBggThrottle(() => fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${BGG_TOKEN.trim()}`,
          Accept: 'application/xml, text/xml, */*',
          'User-Agent': USER_AGENT,
        },
        signal: AbortSignal.timeout(20000),
      }));
    } catch (err) {
      throw new BggError(`Impossible de joindre l'API BGG (${err.message}).`, 502);
    }

    // 401 : jeton invalide / expiré — inutile de relancer.
    if (response.status === 401) {
      try { await response.body?.cancel(); } catch {}
      throw new BggError(
        'Jeton BGG invalide ou expiré : régénérez-le (https://boardgamegeek.com/applications).',
        401
      );
    }

    // Rate-limiting BGG : 202 (requête mise en file), 429, 500/503 « too busy ».
    if ([202, 429, 500, 503].includes(response.status)) {
      try { await response.body?.cancel(); } catch {}
      lastError = new BggError(
        `BGG met en file les requêtes (HTTP ${response.status}) : trop de trafic sur l'API.`,
        429
      );
      if (attempt >= MAX_ATTEMPTS) break;
      const retryAfter = parseInt(response.headers.get('retry-after'), 10);
      const waitMs = (Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) : 5) * 1000;
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }

    if (!response.ok) {
      try { await response.body?.cancel(); } catch {}
      throw new BggError(`Erreur BGG HTTP ${response.status}.`, 502);
    }

    const xml = await response.text();
    BGG_XML_CACHE.set(url, xml);
    return xml;
  }
  throw lastError || new BggError('BGG indisponible (rate-limiting).', 429);
}

// ------------------------------------------------------------
// Mini-parseur XML (sans dépendance) — suffit à la structure BGG :
// éléments imbriqués, attributs, texte. Gère les entités HTML de base et
// les déclarations <?xml … ?> / commentaires.
// ------------------------------------------------------------

/** Décode les entités HTML courantes d'un texte XML. */
function decodeEntities(text) {
  return String(text ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&');
}

/**
 * Parse un document XML en arbre { name, attributes, children, text }.
 * `children` : liste d'éléments fils ; `text` : texte direct (concatené).
 */
function parseXml(xml) {
  const root = { name: '#root', attributes: {}, children: [], text: '' };
  const stack = [root];
  let i = 0;
  const n = xml.length;

  while (i < n) {
    if (xml[i] === '<') {
      // Déclaration <?…?> ou commentaire <!--…--> : ignorés.
      if (xml.startsWith('<?', i)) {
        const end = xml.indexOf('?>', i);
        i = end === -1 ? n : end + 2;
        continue;
      }
      if (xml.startsWith('<!--', i)) {
        const end = xml.indexOf('-->', i);
        i = end === -1 ? n : end + 3;
        continue;
      }
      // Fin d'élément </name>
      if (xml[i + 1] === '/') {
        const end = xml.indexOf('>', i);
        i = end === -1 ? n : end + 1;
        if (stack.length > 1) stack.pop();
        continue;
      }
      // Élément ouvrant <name attr="v" …> ou auto-fermant <name …/>
      const end = xml.indexOf('>', i);
      if (end === -1) break;
      const tagRaw = xml.slice(i + 1, end).trim();
      const selfClosing = tagRaw.endsWith('/');
      const tagBody = selfClosing ? tagRaw.slice(0, -1).trim() : tagRaw;

      // Séparation nom / attributs.
      const m = tagBody.match(/^([^\s=]+)([\s\S]*)$/);
      const name = m ? m[1] : tagBody;
      let attributes = {};
      if (m && m[2]) {
        const attrRe = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
        let am;
        while ((am = attrRe.exec(m[2])) !== null) {
          attributes[am[1]] = decodeEntities(am[3] !== undefined ? am[3] : am[4]);
        }
      }

      const el = { name, attributes, children: [], text: '' };
      stack[stack.length - 1].children.push(el);
      if (!selfClosing) stack.push(el);
      i = end + 1;
    } else {
      // Texte entre balises.
      const next = xml.indexOf('<', i);
      const chunk = xml.slice(i, next === -1 ? n : next);
      if (chunk.trim() !== '') {
        stack[stack.length - 1].text += decodeEntities(chunk);
      }
      i = next === -1 ? n : next;
    }
  }
  return root;
}

/** Renvoie le premier enfant nommé `name` (ou null). */
function childOf(node, name) {
  if (!node || !Array.isArray(node.children)) return null;
  return node.children.find((c) => c.name === name) || null;
}

/** Renvoie TOUS les enfants nommés `name`. */
function childrenOf(node, name) {
  if (!node || !Array.isArray(node.children)) return [];
  return node.children.filter((c) => c.name === name);
}

/** Texte direct d'un nœud (trimmé), ou null si vide. */
function textOf(node) {
  if (!node) return null;
  const t = String(node.text || '').replace(/\s+/g, ' ').trim();
  return t === '' ? null : t;
}

// ------------------------------------------------------------
// Normalisation d'un élément BGG (boardgame / rpgitem) en fiche unifiée.
// ------------------------------------------------------------

/** Année de sortie : premier <year> trouvé dans <yearpublished>. */
function extractYear(item) {
  const published = childOf(item, 'yearpublished');
  if (published) {
    const yearEl = childOf(published, 'year');
    const y = Number.parseInt(textOf(yearEl), 10);
    if (Number.isInteger(y) && y >= 1000 && y <= 9999) return y;
  }
  // Repli : <year> direct (anciennes structures).
  const yearEl = childOf(item, 'year');
  const y = Number.parseInt(textOf(yearEl), 10);
  if (Number.isInteger(y) && y >= 1000 && y <= 9999) return y;
  return null;
}

/** Joueurs min/max : <minplayers>/<maxplayers> (attribut value). */
function extractPlayers(item) {
  const minEl = childOf(item, 'minplayers');
  const maxEl = childOf(item, 'maxplayers');
  const min = Number.parseInt(minEl ? minEl.attributes.value : '', 10);
  const max = Number.parseInt(maxEl ? maxEl.attributes.value : '', 10);
  return {
    players_min: Number.isInteger(min) && min > 0 ? min : null,
    players_max: Number.isInteger(max) && max > 0 ? max : null,
  };
}

/** Durée de partie (minutes) : <playingtime value="…">. */
function extractPlaytime(item) {
  const el = childOf(item, 'playingtime');
  const v = Number.parseInt(el ? el.attributes.value : '', 10);
  return Number.isInteger(v) && v > 0 ? v : null;
}

/** Âge minimum : <minage value="…">. */
function extractMinAge(item) {
  const el = childOf(item, 'minage');
  const v = Number.parseInt(el ? el.attributes.value : '', 10);
  return Number.isInteger(v) && v > 0 ? v : null;
}

/** Éditeur(s) : <publisher value="…"> (les 3 premiers). */
function extractPublishers(item) {
  return childrenOf(item, 'publisher')
    .map((p) => String(p.attributes.value || '').trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(', ') || null;
}

/** Designer(s) / auteur(s) : <designer value="…"> (les 3 premiers). */
function extractDesigners(item) {
  return childrenOf(item, 'designer')
    .map((d) => String(d.attributes.value || '').trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(', ') || null;
}

/** Catégories : <category value="…"> (les 3 premières). */
function extractCategories(item) {
  return childrenOf(item, 'category')
    .map((c) => String(c.attributes.value || '').trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(', ') || null;
}

/** Mécaniques : <mechanic value="…"> (les 3 premières). */
function extractMechanics(item) {
  return childrenOf(item, 'mechanic')
    .map((m) => String(m.attributes.value || '').trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(', ') || null;
}

/**
 * Convertit un élément BGG (boardgame / rpgitem) en fiche NORMALISÉE.
 * @param {object} item nœud XML parsé (boardgame ou rpgitem).
 * @returns {object|null} fiche normalisée, ou null si pas de titre.
 */
function toNormalized(item) {
  if (!item || typeof item !== 'object') return null;
  const title = textOf(childOf(item, 'title'));
  if (!title) return null;

  // Type d'entrée : rpgitem -> 'rpg', tout le reste (boardgame…) -> 'boardgame'.
  const entryType = item.name === 'rpgitem' ? 'rpg' : 'boardgame';
  const { players_min, players_max } = extractPlayers(item);

  // Genre / mécanique : pour un jeu de plateau on privilégie les MÉCANIQUES,
  // pour un JDR les CATÉGORIES (système / univers). Repli sur l'autre champ.
  const mechanics = extractMechanics(item);
  const categories = extractCategories(item);
  const genre = entryType === 'rpg' ? (categories || mechanics) : (mechanics || categories);

  // Jaquette : <image> (grande) avec repli sur <thumbnail>.
  const coverUrl = textOf(childOf(item, 'image')) || textOf(childOf(item, 'thumbnail'));

  return {
    title,
    entry_type: entryType,
    // Système JDR / univers (rpg) OU auteur / designer (boardgame).
    system_or_designer: extractDesigners(item),
    publisher: extractPublishers(item),
    release_year: extractYear(item),
    players_min,
    players_max,
    playtime_minutes: extractPlaytime(item),
    min_age: extractMinAge(item),
    genre,
    // Synopsis (description BGG, HTML nettoyée) — pré-remplit le champ « Résumé ».
    description: (() => {
      const el = childOf(item, 'description');
      return el
        ? String(el.text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() || null
        : null;
    })(),
    cover_url: coverUrl,
    external_id: item.attributes.id != null ? String(item.attributes.id) : null,
    source: 'bgg',
  };
}

/**
 * Recherche de jeux par MOTS-CLÉS (plateaux + JDR) :
 *   GET /xmlapi2/search?query=<terme>&type=boardgame,rpgitem
 * @returns {Promise<Array<object>>} fiches normalisées (source « bgg »).
 * @throws {BggError} 400 (requête vide), 401/429/502/503 selon l'échec.
 */
async function searchByKeyword(term, limit = 10) {
  const q = String(term || '').replace(/\s+/g, ' ').trim();
  if (!q) throw new BggError('Requête BGG vide : un terme de recherche est requis.', 400);
  const url = `${BGG_BASE}/search?query=${encodeURIComponent(q)}&type=boardgame,rpgitem`;
  const xml = await getXml(url);
  const doc = parseXml(xml);
  // <items><item type="boardgame" id="…"><boardgame>…</boardgame></item></items>
  const container = childOf(doc, 'items') || doc;
  const items = childrenOf(container, 'item');
  const records = [];
  for (const item of items) {
    const boardgame = childOf(item, 'boardgame') || childOf(item, 'rpgitem');
    if (!boardgame) continue;
    // L'élément interne n'a pas toujours l'attribut id : on le complète depuis
    // l'enveloppe <item>.
    if (boardgame.attributes.id == null && item.attributes.id != null) {
      boardgame.attributes.id = item.attributes.id;
    }
    const record = toNormalized(boardgame);
    if (record) records.push(record);
  }
  return records.slice(0, Math.max(1, Number(limit) || 10));
}

/**
 * Détails d'un jeu par identifiant BGG :
 *   GET /xmlapi2/thing?id=<id>&type=boardgame,rpgitem
 * @returns {Promise<object|null>} fiche normalisée enrichie (description),
 *   ou null si inconnu.
 */
async function getThing(id) {
  const thingId = Number.parseInt(String(id || '').trim(), 10);
  if (!Number.isInteger(thingId) || thingId <= 0) {
    throw new BggError('Identifiant BGG invalide.', 400);
  }
  const url = `${BGG_BASE}/thing?id=${thingId}&type=boardgame,rpgitem`;
  const xml = await getXml(url);
  const doc = parseXml(xml);
  // <items><item type="boardgame" id="…"><boardgame>…</boardgame></item></items>
  const container = childOf(doc, 'items') || doc;
  const item = childOf(container, 'item');
  if (!item) return null;
  const boardgame = childOf(item, 'boardgame') || childOf(item, 'rpgitem');
  if (!boardgame) return null;
  if (boardgame.attributes.id == null && item.attributes.id != null) {
    boardgame.attributes.id = item.attributes.id;
  }
  const record = toNormalized(boardgame);
  if (!record) return null;
  // Résumé de la fiche (description HTML nettoyée — texte seul).
  const descriptionEl = childOf(boardgame, 'description');
  record.description = descriptionEl
    ? String(descriptionEl.text || '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim() || null
    : null;
  return record;
}

module.exports = {
  BggError,
  isConfigured,
  searchByKeyword,
  getThing,
};
