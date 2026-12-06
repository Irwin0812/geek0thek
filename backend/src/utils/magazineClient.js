/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// RECHERCHE MAGAZINES / NUMÉROS — Internet Archive + Open Library + OpenAlex
//
// Sert le module « Livres & Magazines » (table books_magazines, entry_type =
// 'magazine') : l'utilisateur saisit un NOM DE MAGAZINE (ex. « Sciences et
// Vie »), éventuellement un NUMÉRO (issue), une ANNÉE et/ou un ISSN, et le
// client interroge EN PARALLÈLE trois sources publiques, toutes NON BLOQUANTES
// (Promise.allSettled — un échec d'une source ne fait jamais échouer les deux
// autres) :
//
//   1) INTERNET ARCHIVE (/advancedsearch.php) : index de documents numérisés —
//      les vieux numéros de magazines y sont souvent scannés (titre, année,
//      éditeur, couverture via /services/img/<identifier>) ;
//   2) OPEN LIBRARY (/search.json) : index bibliographique — works périodiques
//      avec ISSN, éditeurs, année de première parution et jaquette (cover_i) ;
//   3) OPENALEX (/sources) : métadonnées de REVUE (titre officiel, ISSN,
//      éditeur) — utilisé UNIQUEMENT en repli quand aucune source n'a trouvé
//      de NUMÉRO précis (pas de couverture ni de numéro : la fiche reste
//      pré-remplissable manuellement).
//
// Contrat NON BLOQUANT (important) : searchMagazine ne JAMAIS throw — chaque
// source absorbe ses propres erreurs HTTP/réseau (warning tracé + []), et la
// fonction renvoie TOUJOURS { results, manual } :
//   - results : liste de fiches normalisées (éventuellement VIDE) ;
//   - manual  : pré-remplissage manuel GARANTI (titre magazine + numéro +
//               année + ISSN tels que saisis) — même pour un vieux numéro
//               introuvable (ex. « Sciences et Vie » n°4 sans couverture),
//               l'utilisateur peut importer la fiche en quelques secondes.
//
// Aucune dépendance npm : fetch global (Node >= 18) + AbortSignal.timeout,
// User-Agent identifiable réutilisé depuis env.books.userAgent.
// ------------------------------------------------------------
const env = require('../config/env');

const USER_AGENT = env.books.userAgent;
const IA_BASE_URL = 'https://archive.org';
const OL_BASE_URL = 'https://openlibrary.org';
const OPENALEX_BASE_URL = 'https://api.openalex.org';
const TIMEOUT_MS = 15000;

// ------------------------------------------------------------
// Petits utilitaires locaux (mêmes conventions que isbnClient.js)
// ------------------------------------------------------------

/** Texte nettoyé : espaces multiples réduits, bords coupés. */
function text(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/** Tronque une valeur texte à une longueur donnée (sécurise les colonnes). */
function clip(value, length) {
  const s = text(value);
  if (s.length <= length) return s;
  return `${s.slice(0, length - 1).trimEnd()}…`;
}

/**
 * Première valeur exploitable d'un champ qui peut être scalaire OU tableau
 * (Internet Archive renvoie souvent des arrays : title, creator, publisher…).
 */
function firstOf(value) {
  if (Array.isArray(value)) {
    for (const v of value) {
      const t = text(v);
      if (t) return t;
    }
    return '';
  }
  return text(value);
}

/**
 * Extrait une année (entier 4 chiffres, 1000-2999) d'une valeur brute :
 * « 1980 », « 1980-1985 » (plage Internet Archive), « 1980/03 »… -> 1980.
 */
function pickYear(raw) {
  const m = String(raw ?? '').match(/\b(1[0-9]{3}|20\d{2})\b/);
  return m ? Number(m[1]) : null;
}

/**
 * Extrait le NUMÉRO d'un magazine d'un titre de document :
 * « Sciences et Vie n° 4 » -> « 4 », « … numéro 12 » -> « 12 »,
 * « … No. 7 » -> « 7 ». null si aucun numéro plausible dans le titre.
 */
function extractIssueNumber(title) {
  const s = String(title || '');
  const patterns = [
    /n[°ºo]\s*\.?\s*(\d{1,4})/i,   // « n° 4 », « N°4 », « no. 7 »
    /numéro\s*\.?\s*(\d{1,4})/i,   // « numéro 12 »
    /\bno\.?\s*(\d{1,4})\b/i,      // « No. 7 » (EN)
    /\bissue\s*\.?\s*(\d{1,4})\b/i,// « issue 3 » (EN)
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) return m[1];
  }
  return null;
}

// ------------------------------------------------------------
// Source 1 — INTERNET ARCHIVE (/advancedsearch.php)
//
// Index de documents numérisés : les vieux numéros de magazines y sont
// souvent scannés. Requête construite en AND des termes saisis (nom du
// magazine entre guillemets, numéro, année) — plus de termes, plus la
// recherche est précise ; sans numéro/année elle reste large (le frontend
// laisse l'utilisateur choisir). La couverture est servie par le endpoint
// public /services/img/<identifier> (image de couverture du document).
// NON BLOQUANT : toute erreur HTTP/réseau est absorbée (null) ou tracée ([]).
// ------------------------------------------------------------
async function fetchFromInternetArchive(magazine, issue, year) {
  const terms = [];
  if (magazine) terms.push(`"${magazine}"`);
  if (issue) terms.push(issue);
  if (year) terms.push(String(year));
  if (terms.length === 0) return [];

  const params = new URLSearchParams();
  params.set('q', terms.join(' AND '));
  // Champs demandés (fl[]) : bornent le payload sans sacrifier de donnée utile.
  for (const field of ['identifier', 'title', 'creator', 'publisher', 'year', 'cover_i', 'issn']) {
    params.append('fl[]', field);
  }
  params.set('rows', '10');
  params.set('output', 'json');
  const url = `${IA_BASE_URL}/advancedsearch.php?${params.toString()}`;

  console.log(`[magazine] Internet Archive (advancedsearch) : GET ${url} (User-Agent: "${USER_AGENT}")`);
  let response;
  try {
    response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const cause = (err && err.cause && (err.cause.code || err.cause.message)) || 'cause inconnue';
    console.warn(`[magazine] Internet Archive — échec HTTP/réseau : ${err.message} (${cause})`);
    return null; // absorbé : la source ne bloque jamais les autres
  }
  if (!response.ok) {
    console.warn(`[magazine] Internet Archive — HTTP ${response.status}, abandon propre.`);
    return [];
  }
  const data = await response.json().catch((parseErr) => {
    console.warn(`[magazine] Internet Archive — corps illisible (${parseErr.message})`);
    return null;
  });
  const docs = data && data.response && Array.isArray(data.response.docs) ? data.response.docs : [];
  console.log(
    `[magazine] Internet Archive — numFound=${data && data.response ? data.response.numFound ?? '?' : '?'} → ${docs.length} doc(s)`
  );
  return docs.map((d) => toMagazinePrefillFromIa(d, magazine)).filter(Boolean);
}

/**
 * Mapping d'UN DOCUMENT Internet Archive vers une fiche magazine normalisée.
 * Chaque champ est optionnel (les notices IA sont hétérogènes) : sans titre ET
 * sans nom de magazine fourni -> null (doc inutilisable).
 */
function toMagazinePrefillFromIa(doc, magazineName) {
  if (!doc || typeof doc !== 'object') return null;
  const title = firstOf(doc.title);
  if (!title && !magazineName) return null;
  const year = pickYear(doc.year);
  return {
    title: clip(title || magazineName, 512),
    magazine: magazineName ? clip(magazineName, 512) : null,
    issue_number: extractIssueNumber(title) || null,
    year,
    // « publisher » absent sur beaucoup de notices IA -> repli « creator ».
    publisher: clip(firstOf(doc.publisher) || firstOf(doc.creator), 512) || null,
    issn: firstOf(doc.issn) || null,
    // Couverture du document via l'endpoint public IA (null si pas d'identifier).
    cover_url: doc.identifier ? `${IA_BASE_URL}/services/img/${doc.identifier}` : null,
    source: 'internet_archive',
  };
}

// ------------------------------------------------------------
// Source 2 — OPEN LIBRARY (/search.json)
//
// Index bibliographique : les périodiques y sont indexés en « works » avec
// ISSN, éditeurs, année de première parution et jaquette (cover_i ->
// covers.openlibrary.org). Quand un ISSN est fourni, il RESTREINT la recherche
// (paramètre dédié `issn=`) ; sinon le nom du magazine seul suffit.
// NON BLOQUANT : idem Internet Archive (null = échec absorbé, [] = aucun doc).
// ------------------------------------------------------------
async function fetchFromOpenLibrary(magazine, issn) {
  if (!magazine && !issn) return [];

  const params = new URLSearchParams();
  if (magazine) params.set('q', magazine);
  if (issn) params.set('issn', issn);
  params.set('limit', '10');
  params.set('fields', 'key,title,publisher,first_publish_year,cover_i,issn');
  const url = `${OL_BASE_URL}/search.json?${params.toString()}`;

  console.log(`[magazine] Open Library (/search.json) : GET ${url} (User-Agent: "${USER_AGENT}")`);
  let response;
  try {
    response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const cause = (err && err.cause && (err.cause.code || err.cause.message)) || 'cause inconnue';
    console.warn(`[magazine] Open Library — échec HTTP/réseau : ${err.message} (${cause})`);
    return null; // absorbé
  }
  if (!response.ok) {
    console.warn(`[magazine] Open Library — HTTP ${response.status}, abandon propre.`);
    return [];
  }
  const data = await response.json().catch((parseErr) => {
    console.warn(`[magazine] Open Library — corps illisible (${parseErr.message})`);
    return null;
  });
  const docs = data && Array.isArray(data.docs) ? data.docs : [];
  console.log(
    `[magazine] Open Library — numFound=${data ? data.numFound ?? '?' : '?'} → ${docs.length} doc(s)`
  );
  return docs.map((d) => toMagazinePrefillFromOl(d, magazine)).filter(Boolean);
}

/**
 * Mapping d'UN DOCUMENT Open Library (work périodique) vers une fiche
 * magazine normalisée. Sans titre ET sans nom de magazine fourni -> null.
 */
function toMagazinePrefillFromOl(doc, magazineName) {
  if (!doc || typeof doc !== 'object') return null;
  const title = text(doc.title);
  if (!title && !magazineName) return null;
  const year = pickYear(doc.first_publish_year);
  const publishers = (Array.isArray(doc.publisher) ? doc.publisher : [doc.publisher])
    .map((p) => text(p))
    .filter(Boolean)
    .join(', ');
  const issnList = Array.isArray(doc.issn) ? doc.issn : [doc.issn];
  const issn = issnList.map((i) => text(i)).find(Boolean) || null;
  return {
    title: clip(title || magazineName, 512),
    magazine: magazineName ? clip(magazineName, 512) : null,
    // Le numéro n'est pas un champ structuré OL : extrait du titre si présent.
    issue_number: extractIssueNumber(title) || null,
    year,
    publisher: clip(publishers, 512) || null,
    issn,
    cover_url: Number(doc.cover_i) ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg` : null,
    source: 'open_library',
  };
}

// ------------------------------------------------------------
// Source 3 — OPENALEX (/sources) — repli MÉTADONNÉES DE REVUE
//
// Quand Internet Archive ET Open Library ne trouvent AUCUN numéro précis
// (cas fréquent pour les vieux numéros), OpenAlex fournit au moins la fiche
// de la REVUE : titre officiel, ISSN, éditeur. Aucune couverture ni numéro —
// la fiche sert de base au pré-remplissage manuel. Interrogation par ISSN
// (filter=issn:…) quand fourni, sinon recherche textuelle par nom.
// NON BLOQUANT : idem les deux autres sources.
// ------------------------------------------------------------
async function fetchFromOpenAlex(magazine, issn) {
  if (!magazine && !issn) return [];

  let url;
  if (issn) {
    const clean = issn.replace(/[^0-9xX]/g, '');
    url = `${OPENALEX_BASE_URL}/sources?filter=issn:${clean}&per-page=5`;
  } else {
    url = `${OPENALEX_BASE_URL}/sources?search=${encodeURIComponent(magazine)}&per-page=5`;
  }

  console.log(`[magazine] OpenAlex (/sources) : GET ${url} (User-Agent: "${USER_AGENT}")`);
  let response;
  try {
    response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const cause = (err && err.cause && (err.cause.code || err.cause.message)) || 'cause inconnue';
    console.warn(`[magazine] OpenAlex — échec HTTP/réseau : ${err.message} (${cause})`);
    return null; // absorbé
  }
  if (!response.ok) {
    console.warn(`[magazine] OpenAlex — HTTP ${response.status}, abandon propre.`);
    return [];
  }
  const data = await response.json().catch((parseErr) => {
    console.warn(`[magazine] OpenAlex — corps illisible (${parseErr.message})`);
    return null;
  });
  const sources = data && Array.isArray(data.results) ? data.results : [];
  console.log(`[magazine] OpenAlex — count=${data ? data.count ?? '?' : '?'} → ${sources.length} source(s)`);
  return sources.map((s) => toMagazinePrefillFromOpenAlex(s, magazine)).filter(Boolean);
}

/**
 * Mapping d'UN « source » OpenAlex (revue) vers une fiche magazine normalisée.
 * Pas de couverture ni de numéro : c'est un repli MÉTADONNÉES (titre officiel,
 * ISSN, éditeur) — le pré-remplissage manuel complète le reste.
 */
function toMagazinePrefillFromOpenAlex(source, magazineName) {
  if (!source || typeof source !== 'object') return null;
  const title = text(source.display_name);
  if (!title && !magazineName) return null;
  const issnList = Array.isArray(source.issn) ? source.issn : [source.issn];
  const issn = issnList.map((i) => text(i)).find(Boolean) || null;
  return {
    title: clip(title || magazineName, 512),
    magazine: magazineName ? clip(magazineName, 512) : null,
    issue_number: null, // revue, pas de numéro précis
    year: null,         // OpenAlex ne fournit pas d'année de parution ici
    publisher: clip(text(source.publisher), 512) || null,
    issn,
    cover_url: null,    // pas de couverture chez OpenAlex
    source: 'openalex',
  };
}

// ------------------------------------------------------------
// API publique
// ------------------------------------------------------------

/**
 * Recherche un MAGAZINE / NUMÉRO : Internet Archive + Open Library (numéros)
 * en parallèle, OpenAlex (métadonnées de revue) en repli quand aucun numéro
 * précis n'est trouvé. Jamais bloquant : renvoie TOUJOURS { results, manual }.
 *
 * @param {{magazine?: string, issue?: string, year?: number|string|null, issn?: string}} params
 *   - magazine : nom du magazine (ex. « Sciences et Vie ») — requis SAUF si
 *     un ISSN est fourni ;
 *   - issue    : numéro du magazine (ex. « 4 », « HS 12 ») — optionnel ;
 *   - year     : année de parution (4 chiffres) — optionnel ;
 *   - issn     : ISSN (tirets autorisés, nettoyés ici) — optionnel mais
 *     fortement recommandé pour les vieux numéros.
 * @returns {Promise<{results: object[], manual: object}>}
 *   - results : fiches normalisées { title, magazine, issue_number, year,
 *     publisher, issn, cover_url, source } (éventuellement VIDE) ;
 *   - manual  : pré-remplissage manuel garanti (entry_type 'magazine', titre,
 *     série/magazine, numéro, année, ISSN tels que saisis) — permet l'import
 *     rapide même quand aucune source n'a trouvé de couverture.
 */
async function searchMagazine(params = {}) {
  const magazine = text(params.magazine);
  const issue = text(params.issue);
  const issn = text(params.issn).replace(/[^0-9xX]/g, '');
  const year = /^\d{4}$/.test(String(params.year ?? '').trim())
    ? Number(String(params.year).trim())
    : null;

  console.log(
    `[magazine] searchMagazine : magazine=« ${magazine} » issue=« ${issue} » year=${year || '—'} issn=${issn || '—'}`
  );

  // Les trois sources sont interrogées EN PARALLÈLE (Promise.allSettled) —
  // aucune latence additionnelle, et l'échec d'une source n'affecte jamais
  // les deux autres (chaque fetch absorbe déjà ses erreurs internes).
  const [iaRes, olRes, oaRes] = await Promise.allSettled([
    fetchFromInternetArchive(magazine, issue, year),
    fetchFromOpenLibrary(magazine, issn),
    fetchFromOpenAlex(magazine, issn),
  ]);

  const collect = (r) => (r.status === 'fulfilled' && Array.isArray(r.value) ? r.value : []);
  const iaResults = collect(iaRes);
  const olResults = collect(olRes);
  const oaResults = collect(oaRes);

  // FUSION IA + OL (les deux décrivent des NUMÉROS) avec dédoublonnage simple
  // par titre normalisé + année (le même numéro scanné sur IA et indexé sur
  // OL ne doit apparaître qu'une fois — Internet Archive d'abord, sa
  // couverture étant le plus souvent la meilleure).
  const seen = new Set();
  const results = [];
  for (const item of [...iaResults, ...olResults]) {
    const key = `${String(item.title || '').toLowerCase()}|${item.year ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(item);
  }

  // OPENALEX en REPLI : ses fiches sont des métadonnées de REVUE (pas de
  // numéro, pas de couverture) — elles ne servent que si aucune source n'a
  // trouvé de NUMÉRO précis.
  if (results.length === 0) {
    results.push(...oaResults);
  }

  // PRÉ-REMPLISSAGE MANUEL GARANTI : même pour un vieux numéro introuvable
  // (ex. « Sciences et Vie » n°4 sans couverture), l'utilisateur peut importer
  // la fiche en quelques secondes avec le titre + le numéro saisis.
  const manual = {
    entry_type: 'magazine',
    title: magazine || issn,
    series_or_magazine: magazine || null,
    issue_number: issue || null,
    release_year: year,
    isbn_issn: issn || null,
  };

  console.log(
    `[magazine] Résultat final : IA=${iaResults.length}, OL=${olResults.length}, OpenAlex=${oaResults.length} → ${results.length} fiche(s) + pré-remplissage manuel (titre=« ${manual.title} »)`
  );
  return { results, manual };
}

module.exports = { searchMagazine };
