/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// RECHERCHE / IMPORT de jeux de RÔLE et de PLATEAU via les APIs BGG XML API2
// (jeux de plateau + JDR) et The BGDB (jeux de société).
//
// Toutes les sources sont OPTIONNELLES : sans clé configurée, la source est
// signalée « unconfigured » dans la réponse (jamais d'erreur fatale — le
// reste des sources configurées répond normalement).
//
// FORMAT NORMALISÉ commun à toutes les sources :
//   { title, entry_type: 'boardgame'|'rpg', system_or_designer, publisher,
//     release_year, players_min, players_max, playtime_minutes, genre,
//     description, cover_url, external_id, source: 'bgg' | 'thebgdb' }
// ------------------------------------------------------------
const { BggError, isConfigured: bggConfigured, searchByKeyword: bggSearch, getThing: bggGetThing } = require('../utils/bggClient');
const { TheBgdbError, isConfigured: thebgdbConfigured, hasToken: thebgdbHasToken, searchByKeyword: thebgdbSearch, getGame: thebgdbGetGame } = require('../utils/thebgdbClient');

// ------------------------------------------------------------
// Helpers de normalisation / nettoyage
// ------------------------------------------------------------

/** Chaîne propre : null si vide. */
function clean(value) {
  const s = String(value ?? '').trim();
  return s === '' ? null : s;
}

/**
 * Déduplique les fiches par TITRE normalisé (mots triés, sans articles) :
 * le même jeu référencé par plusieurs sources ne doit apparaître qu'une fois
 * (la première source dans l'ordre de priorité gagne — BGG > The BGDB).
 */
function dedupeByTitle(records) {
  const key = (t) => String(t || '').toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !['the', 'a', 'an', 'le', 'la', 'les', 'de', 'des', 'du', 'l'].includes(w))
    .sort()
    .join(' ');
  const seen = new Set();
  const out = [];
  for (const r of records) {
    if (!r || !r.title) continue;
    const k = key(r.title);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

/**
 * Statut d'une source pour la réponse : 'ok' (configurée + requête réussie),
 * 'unconfigured' (clé absente) ou 'error: <message>' (échec en amont).
 */
function sourceStatus(configured, err) {
  if (!configured) return 'unconfigured';
  if (err) return `error: ${err.message}`;
  return 'ok';
}

// ------------------------------------------------------------
// Recherche croisée multi-sources (BGG / The BGDB)
// ------------------------------------------------------------

/**
 * Lance en PARALLÈLE la recherche sur toutes les sources configurées et
 * fusionne les résultats normalisés (dédupliqués par titre). Une source en
 * échec ne bloque JAMAIS les autres (Promise.allSettled).
 * @returns {Promise<{ records: Array, sources: Object }>}
 */
async function crossSearch(term, limit = 10, wantedSources = null) {
  const q = String(term || '').replace(/\s+/g, ' ').trim();
  const maxLimit = Math.min(Math.max(Number(limit) || 10, 1), 25);

  // Chaque source : fonction de recherche + drapeau « configurée ». Seules les
  // sources COCHÉES côté frontend (`wantedSources`, null = toutes) ET configurées
  // sont EXÉCUTÉES ; les autres (BGG grisée / décochée, etc.) sont ignorées
  // proprement (statut « skipped » / « unconfigured », jamais d'erreur fatale).
  const jobs = [
    { key: 'bgg', configured: bggConfigured(), run: () => bggSearch(q, maxLimit) },
    { key: 'thebgdb', configured: thebgdbConfigured(), run: () => thebgdbSearch(q, maxLimit) },
  ];

  // Une source est « active » (interrogée) seulement si elle est configurée ET
  // cochée côté frontend. Les sources décochées / non configurées ne sont JAMAIS
  // interrogées : la recherche globale n'est ni bloquée ni annulée par elles.
  const isActive = (job) => job.configured && (!wantedSources || wantedSources.has(job.key));

  const settled = await Promise.allSettled(
    jobs.map((j) => (isActive(j) ? j.run() : Promise.reject(new Error('ignorée'))))
  );

  const records = [];
  const sources = {};
  jobs.forEach((job, i) => {
    if (!job.configured) {
      sources[job.key] = 'unconfigured';
      return;
    }
    if (!isActive(job)) {
      // Source configurée mais décochée côté frontend : ignorée proprement.
      sources[job.key] = 'skipped';
      return;
    }
    const result = settled[i];
    if (result.status === 'fulfilled') {
      sources[job.key] = 'ok';
      records.push(...(result.value || []));
    } else {
      const err = result.reason;
      // Erreur « attendue » d'une source ignorée (défensive).
      if (err && /ignorée/.test(err.message)) {
        sources[job.key] = 'skipped';
        return;
      }
      // Une source en échec ne doit JAMAIS faire échouer la recherche globale :
      // on logge proprement côté serveur et on continue avec les autres sources.
      console.warn(`[tabletop/search] Source « ${job.key} » en échec : ${err ? err.message : 'inconnue'}`);
      sources[job.key] = `error: ${err ? err.message : 'inconnue'}`;
    }
  });

  // Ordre de priorité de fusion : BGG (plateaux + JDR) > The BGDB (plateaux).
  const priority = { bgg: 0, thebgdb: 1 };
  records.sort((a, b) => (priority[a.source] ?? 9) - (priority[b.source] ?? 9));
  return { records: dedupeByTitle(records), sources };
}

// ------------------------------------------------------------
// GET /api/tabletop/search/status — état de configuration des sources
// ------------------------------------------------------------
function searchStatus(req, res) {
  return res.json({
    success: true,
    sources: {
      bgg: bggConfigured(),
      thebgdb: thebgdbConfigured(),
      // Le jeton The BGDB est OPTIONNEL (lecture publique sans clé) : il
      // relève simplement les limites de débit.
      thebgdb_token: thebgdbHasToken(),
    },
  });
}

// ------------------------------------------------------------
// GET /api/tabletop/search?q=<mots-clés>&sources=bgg,thebgdb&limit=<n>
// Recherche par MOTS-CLÉS sur les sources configurées (toutes par défaut).
// Renvoie { success: true, data: [fiches normalisées], sources: {…} }.
// ------------------------------------------------------------
async function searchTabletops(req, res, next) {
  try {
    const q = String(req.query.q ?? '').replace(/\s+/g, ' ').trim();
    if (!q) {
      return res.status(400).json({ error: "Paramètre « q » requis : titre ou mots-clés du jeu à retrouver." });
    }
    if (q.length > 200) {
      return res.status(400).json({ error: 'Requête trop longue (200 caractères maximum).' });
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 25);

    // Filtre optionnel sur les sources : ?sources=bgg,thebgdb. Présence du
    // paramètre = uniquement celles cochées (une liste VIDE = aucune source) ;
    // absence = toutes. Seules les sources COCHÉES ET configurées sont exécutées.
    const hasSourcesParam = req.query.sources !== undefined;
    const wantedSources = String(req.query.sources || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const allowed = new Set(['bgg', 'thebgdb']);
    // Set des sources COCHÉES (null = toutes) : seules celles-ci sont exécutées.
    const filtered = hasSourcesParam ? new Set(wantedSources.filter((s) => allowed.has(s))) : null;

    console.log(`[tabletop/search] q=${encodeURIComponent(q)} limit=${limit} sources=${filtered ? [...filtered].join(',') : 'toutes'}`);

    // Seules les sources cochées ET configurées sont interrogées (les autres
    // sont ignorées proprement) ; la borne finale plafonne la liste.
    const { records, sources } = await crossSearch(q, limit, filtered);
    let data = records;
    data = data.slice(0, limit);

    console.log(`[tabletop/search] Résultat final : ${data.length} fiche(s). Sources : ${JSON.stringify(sources)}.`);
    return res.json({ success: true, data, sources });
  } catch (err) {
    if (err instanceof BggError || err instanceof TheBgdbError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('[tabletop/search]', err);
    return res.status(502).json({ error: 'Recherche de jeux de rôle / plateaux indisponible (BGG / The BGDB). Vérifiez la connexion internet du serveur.' });
  }
}

// ------------------------------------------------------------
// GET /api/tabletop/search/lookup/:id?source=bgg|thebgdb
// Détails d'une fiche par identifiant EXTERNE (import) : BGG thing id ou
// The BGDB id/slug. Renvoie la fiche normalisée ENRICHIE (description).
// ------------------------------------------------------------
async function lookupTabletop(req, res, next) {
  try {
    const source = clean(req.query.source)?.toLowerCase() || 'bgg';
    const id = String(req.params.id || '').trim();
    if (!id) {
      return res.status(400).json({ error: "Paramètre « id » requis : identifiant externe du jeu (BGG ou The BGDB)." });
    }

    console.log(`[tabletop/lookup] source=${source} id=${encodeURIComponent(id)}`);

    let record = null;
    if (source === 'bgg') {
      if (!bggConfigured()) {
        return res.status(503).json({ error: "L'intégration BGG n'est pas configurée (BGG_API_TOKEN manquant dans .env)." });
      }
      record = await bggGetThing(id);
    } else if (source === 'thebgdb') {
      record = await thebgdbGetGame(id);
    } else {
      return res.status(400).json({ error: "Source inconnue : « source » doit être « bgg » ou « thebgdb »." });
    }

    if (!record) {
      return res.status(404).json({ code: 'tabletop-lookup-not-found', error: `Aucun jeu trouvé pour l'identifiant ${id} (source ${source}).` });
    }

    console.log(`[tabletop/lookup] Fiche trouvée : « ${record.title} » (${record.source}).`);
    return res.json({ success: true, data: record, sources: { [source]: 'ok' } });
  } catch (err) {
    if (err instanceof BggError || err instanceof TheBgdbError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('[tabletop/lookup]', err);
    return res.status(502).json({ error: 'Recherche de détails indisponible (BGG / The BGDB). Vérifiez la connexion internet du serveur.' });
  }
}

module.exports = {
  searchStatus,
  searchTabletops,
  lookupTabletop,
};
