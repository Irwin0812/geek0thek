/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// IMPORT de bibliothèques (JSON + CSV) pour le compte courant :
//   POST /api/import/json -> restauration d'une sauvegarde JSON complète &
//        relationnelle (exportée par GET /api/export/json) : disques, BD, jeux
//        vidéo, livres & magazines, jeux de rôle / plateaux et entités
//        artistes/séries sont réinsérés SANS id d'origine — les liens
//        artist_id / series_id sont reconstruits par déduplication sur le nom
//        normalisé de l'entité (mêmes clés que les services artistService /
//        seriesService).
//   POST /api/import/csv  -> import de lignes CSV (exportées / éditées dans
//        Excel, Google Sheets ou LibreOffice Calc) : le frontend envoie les
//        lignes déjà mappées sur les cibles attendues (artist, title, …) ;
//        mêmes règles d'insertion que l'import JSON.
//
// Règles communes :
//   - INSERTION uniquement (jamais de mise à jour ni de suppression des
//     éléments existants) — un import est un AJOUT à la collection ;
//   - les doublons bloquants (code-barres / ISBN uniques) sont sautés et
//     comptés, jamais bloquants pour le reste du fichier ;
//   - les images distantes (http/https) sont téléchargées dans le volume de
//     uploads (jaquettes -> vinyls/, couvertures -> comics/, photos d'artistes
//     -> artists/, logos de séries -> series/) ; un échec de téléchargement ne
//     bloque jamais l'insertion (repli propre, même pattern que la création
//     manuelle) ; les chemins locaux (/uploads/…, /img/…) sont conservés tels
//     quels ;
//   - le tout s'exécute dans UNE SEULE TRANSACTION : soit tout est inséré,
//     soit rien (aucun état intermédiaire observable).
// ------------------------------------------------------------

const { pool } = require('../config/db');
const { downloadCoverImageToDir, normalizeArtistName } = require('../utils/musicBrainzClient');
const { normalizeSeriesName } = require('../utils/seriesService');
// Clés normalisées + normaliseur des champs « Format » / « Collection » (BD) :
// réutilisés pour ne stocker que des clés valides en base.
const { COMIC_FORMAT_KEYS, COMIC_COLLECTION_KEYS, normalizeComicChoice } = require('./comicController');

// ------------------------------------------------------------
// Normalisation des valeurs entrantes (JSON ou CSV — les cellules CSV arrivent
// en chaînes : mêmes helpers pour les deux formats).
// ------------------------------------------------------------

/** Date entrante (YYYY-MM-DD, ISO complet ou année seule) -> « YYYY-MM-DD » ou null. */
function parseDate(value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  const m = s.match(/^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?/);
  if (!m) return null;
  const year = Number(m[1]);
  if (year < 1000 || year > 9999) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${m[1]}-${m[2] ? pad(Number(m[2])) : '01'}-${m[3] ? pad(Number(m[3])) : '01'}`;
}

/** Booléen entrant (true/false, « oui »/« non », 1/0) -> booléen. */
function parseBool(value) {
  if (typeof value === 'boolean') return value;
  const s = String(value ?? '').trim().toLowerCase();
  return ['true', '1', 'oui', 'yes', 'y'].includes(s);
}

/** Entier borné (défaut si absent / invalide). */
function parseIntClamped(value, min, max, fallback) {
  const n = Number.parseInt(String(value ?? '').trim(), 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Chaîne propre : null si vide. */
function clean(value) {
  const s = String(value ?? '').trim();
  return s === '' ? null : s;
}

/**
 * Résout une image d'import vers un chemin stockable :
 *   - URL distante (http/https) -> téléchargée dans <uploads>/<subDir>/
 *     (conversion WebP incluse, cf. downloadCoverImageToDir) ;
 *   - chemin local (/uploads/…, /img/…) -> conservé tel quel (le fichier peut
 *     être absent sur ce serveur : l'affichage retombe alors sur le repli
 *     propre du frontend — jamais bloquant) ;
 *   - échec de téléchargement -> null (l'insertion continue, repli propre).
 */
async function resolveImportImage(value, subDir) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) {
    try {
      return await downloadCoverImageToDir(s, subDir);
    } catch (err) {
      console.warn(`[import] Téléchargement d'image impossible (${subDir}) :`, err.message);
      return null;
    }
  }
  if (s.startsWith('/')) return s;
  return null;
}

// ------------------------------------------------------------
// Entités artistes / séries (dédupliquées par nom normalisé — mêmes clés que
// les services artistService / seriesService, donc un import rattache les
// éléments aux entités EXISTANTES de la collection courante).
// ------------------------------------------------------------

/**
 * Garantit l'entité ARTISTE dans la transaction courante :
 *  - entité existante (même nom normalisé) -> réutilisée ; son image n'est
 *    remplacée QUE si elle n'en porte pas encore (un import ne doit jamais
 *    écraser une photo déjà choisie manuellement) ;
 *  - sinon -> INSERT.
 * `genre` : genre musical porté par l'import (ligne artiste explicite ou
 * disque importé) — écrit sur l'entité UNIQUEMENT si elle n'en porte pas
 * encore (jamais d'écrasement d'un genre déjà défini manuellement) : c'est la
 * source du pré-remplissage / de l'édition du style musical après import.
 * @returns {Promise<number|null>} nouvel id d'entité (null si nom vide).
 */
async function ensureArtistInTx(client, name, imageUrl = null, genre = null) {
  const norm = normalizeArtistName(name);
  if (!norm) return null;
  const g = String(genre || '').trim() || null;
  const found = await client.query('SELECT id, image_url, genre FROM artists WHERE norm_name = $1', [norm]);
  if (found.rows[0]) {
    const row = found.rows[0];
    if (imageUrl && !row.image_url) {
      await client.query('UPDATE artists SET image_url = $1, updated_at = now() WHERE id = $2', [imageUrl, row.id]);
    }
    if (g && !row.genre) {
      await client.query('UPDATE artists SET genre = $1, updated_at = now() WHERE id = $2', [g, row.id]);
    }
    return Number(row.id);
  }
  const inserted = await client.query(
    'INSERT INTO artists (name, norm_name, image_url, genre) VALUES ($1, $2, $3, $4) RETURNING id',
    [String(name).trim(), norm, imageUrl || null, g]
  );
  return Number(inserted.rows[0].id);
}

/** Même sémantique pour l'entité SÉRIE (cf. ensureArtistInTx). */
async function ensureSeriesInTx(client, name, imageUrl = null) {
  const norm = normalizeSeriesName(name);
  if (!norm) return null;
  const found = await client.query('SELECT id, image_url FROM series WHERE norm_name = $1', [norm]);
  if (found.rows[0]) {
    const row = found.rows[0];
    if (imageUrl && !row.image_url) {
      await client.query('UPDATE series SET image_url = $1, updated_at = now() WHERE id = $2', [imageUrl, row.id]);
    }
    return Number(row.id);
  }
  const inserted = await client.query(
    'INSERT INTO series (name, norm_name, image_url) VALUES ($1, $2, $3) RETURNING id',
    [String(name).trim(), norm, imageUrl || null]
  );
  return Number(inserted.rows[0].id);
}

// ------------------------------------------------------------
// Normalisation des lignes d'éléments (disques / BD) — communes aux imports
// JSON et CSV. Renvoie null si la ligne est invalide (champs requis absents).
// ------------------------------------------------------------

/** Ligne disque -> valeurs SQL prêtes à l'insertion (ou null si invalide). */
async function normalizeVinylInput(o) {
  const artist = String(o.artist ?? '').trim();
  const title = String(o.title ?? '').trim();
  if (!artist || !title) return null;

  // Jaquette : URL distante téléchargée localement ; chemin local conservé ;
  // colonne NOT NULL -> repli propre img/no_group.jpg si aucune valeur.
  let coverUrl = await resolveImportImage(o.cover_url ?? o.coverUrl, 'vinyls');
  if (!coverUrl) coverUrl = '/img/no_group.jpg';

  const artistImage = await resolveImportImage(o.artist_image ?? o.artistImage, 'artists');

  return {
    coverUrl,
    artist,
    title,
    trackCount: parseIntClamped(o.track_count ?? o.trackCount, 0, 1000, 0),
    tracklist: clean(o.tracklist),
    genre: clean(o.genre),
    label: clean(o.label),
    releaseDate: parseDate(o.release_date ?? o.releaseDate),
    barcode: clean(o.barcode),
    mbid: clean(o.mbid),
    discogsReleaseId: o.discogs_release_id != null && String(o.discogs_release_id).trim() !== ''
      ? Number.parseInt(String(o.discogs_release_id), 10) || null
      : null,
    discogsUrl: clean(o.discogs_url ?? o.discogsUrl),
    lastfmUrl: clean(o.lastfm_url ?? o.lastfmUrl),
    artistImage,
    acquiredDate: parseDate(o.acquired_date ?? o.addedDate ?? o.acquiredDate),
    notes: clean(o.notes),
    discType: clean(o.disc_type ?? o.discType) || 'Vinyle',
    isSpecialEdition: parseBool(o.is_special_edition ?? o.isSpecialEdition),
    pictureDisc: parseBool(o.is_picture_disc ?? o.pictureDisc),
    discsCount: parseIntClamped(o.discs_count ?? o.discsCount, 1, 5, 1),
    color: clean(o.color) || 'Noir',
  };
}

/** Ligne jeu vidéo -> valeurs SQL prêtes à l'insertion (ou null si invalide). */
async function normalizeGameInput(o) {
  const title = String(o.title ?? '').trim();
  if (!title) return null;

  // Couverture : URL distante téléchargée localement ; chemin local conservé ;
  // colonne NULLABLE -> repli propre img/no_jv.jpg si aucune valeur (même
  // mécanisme que img/no_group.jpg des disques ci-dessus).
  let coverUrl = await resolveImportImage(o.cover_url ?? o.coverUrl, 'games');
  if (!coverUrl) coverUrl = '/img/no_jv.jpg';

  // Année de sortie : entier 4 chiffres conservé, toute autre valeur -> null.
  const releaseYear = Number.parseInt(String(o.release_year ?? o.releaseYear ?? '').trim(), 10);
  // PEGI : valeur connue (3/7/12/16/18) conservée, toute autre -> null.
  const pegi = [3, 7, 12, 16, 18].includes(Number.parseInt(String(o.pegi ?? '').trim(), 10))
    ? Number.parseInt(String(o.pegi), 10)
    : null;
  // Identifiants externes numériques (Steam AppID / IGDB id).
  const parseExternalId = (v) => {
    const n = Number.parseInt(String(v ?? '').trim(), 10);
    return Number.isInteger(n) && n > 0 ? n : null;
  };

  return {
    coverUrl,
    title,
    platform: clean(o.platform),
    developer: clean(o.developer),
    publisher: clean(o.publisher),
    releaseYear: Number.isInteger(releaseYear) && releaseYear >= 1000 && releaseYear <= 9999 ? releaseYear : null,
    genre: clean(o.genre),
    format: clean(o.format),
    collection: clean(o.collection),
    status: clean(o.status),
    condition: clean(o.condition),
    pegi,
    source: clean(o.source),
    externalId: clean(o.external_id ?? o.externalId),
    steamAppid: parseExternalId(o.steam_appid ?? o.steamAppid),
    igdbId: parseExternalId(o.igdb_id ?? o.igdbId),
    // Code-barres (EAN/UPC) du jeu physique : chiffres uniquement (8 à 14
    // attendus, même règle que le lookup disques) ; toute autre valeur -> null.
    barcode: (() => {
      const digits = String(o.barcode ?? '').replace(/[^0-9]/g, '');
      return /^\d{8,14}$/.test(digits) ? digits : null;
    })(),
    notes: clean(o.notes),
    addedDate: parseDate(o.added_date ?? o.addedDate),
  };
}

/** Ligne livre / magazine -> valeurs SQL prêtes à l'insertion (ou null si invalide). */
async function normalizeBookInput(o) {
  const title = String(o.title ?? '').trim();
  if (!title) return null;

  // Couverture : URL distante téléchargée localement ; chemin local conservé ;
  // colonne NULLABLE -> repli propre img/no_title.jpg si aucune valeur (emblème
  // réutilisé depuis la BD, même mécanisme que img/no_group.jpg des disques).
  let coverUrl = await resolveImportImage(o.cover_url ?? o.coverUrl, 'books');
  if (!coverUrl) coverUrl = '/img/no_title.jpg';

  // Type d'entrée : valeur connue conservée, toute autre -> 'book' (défaut).
  const entryTypeRaw = String(o.entry_type ?? o.entryType ?? 'book').trim().toLowerCase();
  const entryType = ['book', 'magazine'].includes(entryTypeRaw) ? entryTypeRaw : 'book';

  // ISBN (livre) / ISSN (magazine) : chiffres + X final toléré (ISBN-10),
  // toute autre valeur -> null.
  const isbnIssn = (() => {
    const s = String(o.isbn_issn ?? o.isbnIssn ?? '').replace(/[^0-9Xx]/g, '').trim();
    return s || null;
  })();

  // Année de parution : entier 4 chiffres conservé, toute autre valeur -> null.
  const releaseYear = Number.parseInt(String(o.release_year ?? o.releaseYear ?? '').trim(), 10);

  return {
    coverUrl,
    entryType,
    title,
    seriesOrMagazine: clean(o.series_or_magazine ?? o.seriesOrMagazine),
    issueNumber: clean(o.issue_number ?? o.issueNumber),
    periodicity: clean(o.periodicity),
    publicationDate: parseDate(o.publication_date ?? o.publicationDate),
    releaseYear: Number.isInteger(releaseYear) && releaseYear >= 1000 && releaseYear <= 9999 ? releaseYear : null,
    authorOrPublisher: clean(o.author_or_publisher ?? o.authorOrPublisher),
    isbnIssn,
    genre: clean(o.genre),
    format: clean(o.format),
    collection: clean(o.collection),
    status: clean(o.status),
    condition: clean(o.condition),
    notes: clean(o.notes),
    addedDate: parseDate(o.added_date ?? o.addedDate),
  };
}

/** Ligne jeu de rôle / plateau -> valeurs SQL prêtes à l'insertion (ou null si invalide). */
async function normalizeTabletopInput(o) {
  const title = String(o.title ?? '').trim();
  if (!title) return null;

  // Couverture : URL distante téléchargée localement ; chemin local conservé ;
  // colonne NULLABLE -> repli propre img/no_jdr.jpg si aucune valeur (même
  // mécanisme que img/no_group.jpg des disques ci-dessus).
  let coverUrl = await resolveImportImage(o.cover_url ?? o.coverUrl, 'tabletop');
  if (!coverUrl) coverUrl = '/img/no_jdr.jpg';

  // Type d'entrée : valeur connue conservée, toute autre -> 'boardgame' (défaut).
  const entryTypeRaw = String(o.entry_type ?? o.entryType ?? 'boardgame').trim().toLowerCase();
  const entryType = ['boardgame', 'rpg'].includes(entryTypeRaw) ? entryTypeRaw : 'boardgame';

  // Année de sortie : entier 4 chiffres conservé, toute autre valeur -> null.
  const releaseYear = Number.parseInt(String(o.release_year ?? o.releaseYear ?? '').trim(), 10);

  // Contraintes de jeu : entiers positifs bornés (null si absents / invalides).
  const parsePositiveInt = (v, max) => {
    const n = Number.parseInt(String(v ?? '').trim(), 10);
    return Number.isInteger(n) && n > 0 && n <= max ? n : null;
  };

  return {
    coverUrl,
    entryType,
    title,
    systemOrDesigner: clean(o.system_or_designer ?? o.systemOrDesigner),
    publisher: clean(o.publisher),
    releaseYear: Number.isInteger(releaseYear) && releaseYear >= 1000 && releaseYear <= 9999 ? releaseYear : null,
    playersMin: parsePositiveInt(o.players_min ?? o.playersMin, 99),
    playersMax: parsePositiveInt(o.players_max ?? o.playersMax, 99),
    playtimeMinutes: parsePositiveInt(o.playtime_minutes ?? o.playtimeMinutes, 10000),
    minAge: parsePositiveInt(o.min_age ?? o.minAge, 120),
    genreMechanic: clean(o.genre_mechanic ?? o.genreMechanic),
    format: clean(o.format),
    collection: clean(o.collection),
    status: clean(o.status),
    condition: clean(o.condition),
    source: clean(o.source),
    externalId: clean(o.external_id ?? o.externalId),
    notes: clean(o.notes),
    addedDate: parseDate(o.added_date ?? o.addedDate),
  };
}

/** Ligne film / série -> valeurs SQL prêtes à l'insertion (ou null si invalide). */
async function normalizeMovieInput(o) {
  const title = String(o.title ?? '').trim();
  if (!title) return null;

  // Couverture : URL distante téléchargée localement ; chemin local conservé ;
  // colonne NULLABLE -> repli propre img/no_movie.jpg si aucune valeur (même
  // mécanisme que img/no_group.jpg des disques ci-dessus).
  let coverUrl = await resolveImportImage(o.cover_url ?? o.coverUrl, 'movies');
  if (!coverUrl) coverUrl = '/img/no_movie.jpg';

  // Type d'entrée : valeur connue conservée, toute autre -> 'movie' (défaut).
  const entryTypeRaw = String(o.entry_type ?? o.entryType ?? 'movie').trim().toLowerCase();
  const entryType = ['movie', 'series'].includes(entryTypeRaw) ? entryTypeRaw : 'movie';

  // Année de sortie : entier 4 chiffres conservé, toute autre valeur -> null.
  const releaseYear = Number.parseInt(String(o.release_year ?? o.releaseYear ?? '').trim(), 10);

  // Entiers positifs bornés (durée en minutes / nombre de saisons) : null si
  // absents / invalides.
  const parsePositiveInt = (v, max) => {
    const n = Number.parseInt(String(v ?? '').trim(), 10);
    return Number.isInteger(n) && n > 0 && n <= max ? n : null;
  };

  // Identifiants numériques d'un catalogue externe (TMDB / TVmaze).
  const parsePositiveId = (v) => {
    const n = Number.parseInt(String(v ?? '').trim(), 10);
    return Number.isInteger(n) && n > 0 ? n : null;
  };

  // Identifiant IMDB : format « tt + chiffres » conservé, toute autre -> null.
  const imdbId = (() => {
    const s = String(o.imdb_id ?? o.imdbId ?? '').trim().toLowerCase();
    return /^tt\d{4,12}$/.test(s) ? s : null;
  })();

  return {
    coverUrl,
    entryType,
    title,
    originalTitle: clean(o.original_title ?? o.originalTitle),
    directorOrCreator: clean(o.director_or_creator ?? o.directorOrCreator),
    releaseYear: Number.isInteger(releaseYear) && releaseYear >= 1000 && releaseYear <= 9999 ? releaseYear : null,
    runtimeMinutes: parsePositiveInt(o.runtime_minutes ?? o.runtimeMinutes, 10000),
    seasonsCount: parsePositiveInt(o.seasons_count ?? o.seasonsCount, 200),
    genre: clean(o.genre),
    format: clean(o.format),
    collection: clean(o.collection),
    status: clean(o.status),
    condition: clean(o.condition),
    imdbId,
    tmdbId: parsePositiveId(o.tmdb_id ?? o.tmdbId),
    tvmazeId: parsePositiveId(o.tvmaze_id ?? o.tvmazeId),
    source: clean(o.source),
    externalId: clean(o.external_id ?? o.externalId),
    notes: clean(o.notes),
    addedDate: parseDate(o.added_date ?? o.addedDate),
  };
}

/** Ligne BD -> valeurs SQL prêtes à l'insertion (ou null si invalide). */
async function normalizeComicInput(o) {
  const title = String(o.title ?? '').trim();
  const authors = String(o.authors ?? '').trim();
  const publisher = String(o.publisher ?? '').trim();
  if (!title || !authors || !publisher) return null;

  // Couverture : URL distante téléchargée localement ; chemin local conservé ;
  // colonne NULLABLE -> null si aucune valeur (repli propre img/no_title.jpg
  // côté affichage).
  const coverUrl = await resolveImportImage(o.cover_url ?? o.coverUrl, 'comics');
  const seriesImage = await resolveImportImage(o.series_image ?? o.seriesImage, 'series');

  return {
    coverUrl,
    title,
    series: clean(o.series),
    tomeNumber: clean(o.tome_number ?? o.tomeNumber),
    authors,
    illustrators: clean(o.illustrators),
    publisher,
    // comics.release_date est VARCHAR(50) (date libre « 1985 », « 12/1985 »…) :
    // valeur conservée telle quelle (pas de parseDate).
    releaseDate: clean(o.release_date ?? o.releaseDate),
    genre: clean(o.genre),
    isbn: clean(o.isbn),
    // « Format » / « Collection » : clés normalisées indépendantes de la
    // langue (null si absentes ou inconnues — colonnes nullable).
    format: normalizeComicChoice(o.format, COMIC_FORMAT_KEYS),
    collection: normalizeComicChoice(o.collection, COMIC_COLLECTION_KEYS),
    synopsis: clean(o.synopsis),
    seriesImage,
    isSpecialEdition: parseBool(o.is_special_edition ?? o.isSpecialEdition),
    isSigned: parseBool(o.is_signed ?? o.isSigned),
    addedDate: parseDate(o.added_date ?? o.addedDate),
  };
}

// ------------------------------------------------------------
// Insertion (dans la transaction courante) — les conflits d'unicité
// (barcode / isbn) sont Sautés et comptés, jamais bloquants.
// ------------------------------------------------------------

async function insertVinylInTx(client, userId, values, artistId) {
  try {
    const res = await client.query(
      `INSERT INTO vinyls (
         user_id, cover_url, artist, title, track_count, tracklist, genre, label,
         release_date, barcode, mbid, discogs_release_id, discogs_url, lastfm_url,
         artist_id, artist_image, acquired_date, notes,
         disc_type, is_special_edition, is_picture_disc, discs_count, color
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
         $15, $16, COALESCE($17, CURRENT_DATE), $18,
         $19, $20, $21, $22, $23
       ) RETURNING id`,
      [
        userId, values.coverUrl, values.artist, values.title, values.trackCount,
        values.tracklist, values.genre, values.label, values.releaseDate,
        values.barcode, values.mbid, values.discogsReleaseId, values.discogsUrl,
        values.lastfmUrl, artistId, values.artistImage, values.acquiredDate,
        values.notes, values.discType, values.isSpecialEdition, values.pictureDisc,
        values.discsCount, values.color,
      ]
    );
    return Number(res.rows[0].id);
  } catch (err) {
    if (err.code === '23505') return null; // code-barres déjà présent : ligne sautée
    throw err;
  }
}

async function insertComicInTx(client, userId, values, seriesId) {
  try {
    const res = await client.query(
      `INSERT INTO comics (
         user_id, cover_url, title, series, tome_number, authors, illustrators,
         publisher, release_date, genre, isbn, format, collection, synopsis,
         is_special_edition, is_signed, added_date, series_id, series_image
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
         $15, $16, COALESCE($17, CURRENT_DATE), $18, $19
       ) RETURNING id`,
      [
        userId, values.coverUrl, values.title, values.series, values.tomeNumber,
        values.authors, values.illustrators, values.publisher, values.releaseDate,
        values.genre, values.isbn, values.format, values.collection, values.synopsis,
        values.isSpecialEdition, values.isSigned, values.addedDate, seriesId, values.seriesImage,
      ]
    );
    return Number(res.rows[0].id);
  } catch (err) {
    if (err.code === '23505') return null; // ISBN déjà présent : ligne sautée
    throw err;
  }
}

async function insertBookInTx(client, userId, values) {
  try {
    const res = await client.query(
      `INSERT INTO books_magazines (
         user_id, cover_url, entry_type, title, series_or_magazine, issue_number,
         periodicity, publication_date, release_year, author_or_publisher,
         isbn_issn, genre, format, collection, status, condition, notes, added_date
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
         $16, $17, COALESCE($18, CURRENT_DATE)
       ) RETURNING id`,
      [
        userId, values.coverUrl, values.entryType, values.title,
        values.seriesOrMagazine, values.issueNumber, values.periodicity,
        values.publicationDate, values.releaseYear, values.authorOrPublisher,
        values.isbnIssn, values.genre, values.format, values.collection,
        values.status, values.condition, values.notes, values.addedDate,
      ]
    );
    return Number(res.rows[0].id);
  } catch (err) {
    if (err.code === '23505') return null; // ISBN/ISSN déjà présent : ligne sautée
    throw err;
  }
}

async function insertTabletopInTx(client, userId, values) {
  const res = await client.query(
    `INSERT INTO tabletop_games (
       user_id, cover_url, entry_type, title, system_or_designer, publisher,
       release_year, players_min, players_max, playtime_minutes, min_age,
       genre_mechanic, format, collection, status, condition, source,
       external_id, notes, added_date
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
       $16, $17, $18, $19, COALESCE($20, CURRENT_DATE)
     ) RETURNING id`,
    [
      userId, values.coverUrl, values.entryType, values.title,
      values.systemOrDesigner, values.publisher, values.releaseYear,
      values.playersMin, values.playersMax, values.playtimeMinutes,
      values.minAge, values.genreMechanic, values.format, values.collection,
      values.status, values.condition, values.source, values.externalId,
      values.notes, values.addedDate,
    ]
  );
  return Number(res.rows[0].id);
}

async function insertMovieInTx(client, userId, values) {
  const res = await client.query(
    `INSERT INTO movies_series (
       user_id, cover_url, entry_type, title, original_title,
       director_or_creator, release_year, runtime_minutes, seasons_count,
       genre, format, collection, status, condition, imdb_id, tmdb_id,
       tvmaze_id, source, external_id, notes, added_date
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
       $16, $17, $18, $19, $20, COALESCE($21, CURRENT_DATE)
     ) RETURNING id`,
    [
      userId, values.coverUrl, values.entryType, values.title,
      values.originalTitle, values.directorOrCreator, values.releaseYear,
      values.runtimeMinutes, values.seasonsCount, values.genre, values.format,
      values.collection, values.status, values.condition, values.imdbId,
      values.tmdbId, values.tvmazeId, values.source, values.externalId,
      values.notes, values.addedDate,
    ]
  );
  return Number(res.rows[0].id);
}

async function insertGameInTx(client, userId, values) {
  const res = await client.query(
    `INSERT INTO video_games (
       user_id, cover_url, title, platform, developer, publisher, release_year,
       genre, format, collection, status, condition, pegi, source, external_id,
       steam_appid, igdb_id, barcode, notes, added_date
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
       $16, $17, $18, $19, COALESCE($20, CURRENT_DATE)
     ) RETURNING id`,
    [
      userId, values.coverUrl, values.title, values.platform, values.developer,
      values.publisher, values.releaseYear, values.genre, values.format,
      values.collection, values.status, values.condition, values.pegi,
      values.source, values.externalId, values.steamAppid, values.igdbId,
      values.barcode, values.notes, values.addedDate,
    ]
  );
  return Number(res.rows[0].id);
}

// ------------------------------------------------------------
// Cœur de l'import — commun aux formats JSON et CSV.
//   input = { vinyls: [...], comics: [...], artists: [...], series: [...] }
//   (lignes brutes : objets JSON d'export OU lignes CSV mappées par le
//    frontend sur les mêmes clés).
// ------------------------------------------------------------
async function runImport(userId, input) {
  const artistRows = Array.isArray(input.artists) ? input.artists : [];
  const seriesRows = Array.isArray(input.series) ? input.series : [];
  const vinylRows = Array.isArray(input.vinyls) ? input.vinyls : [];
  const comicRows = Array.isArray(input.comics) ? input.comics : [];
  const gameRows = Array.isArray(input.games) ? input.games : [];
  const bookRows = Array.isArray(input.books) ? input.books : [];
  const tabletopRows = Array.isArray(input.tabletop) ? input.tabletop : [];
  const movieRows = Array.isArray(input.movies) ? input.movies : [];

  if (artistRows.length + seriesRows.length + vinylRows.length + comicRows.length + gameRows.length + bookRows.length + tabletopRows.length + movieRows.length === 0) {
    const err = new Error('Aucun élément à importer dans le fichier.');
    err.status = 400;
    throw err;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1) Entités artistes / séries explicites (fichiers artists.csv / series.csv
    //    ou tableaux d'export JSON) : créées AVANT les éléments pour que les
    //    insertions ci-dessous les retrouvent par nom normalisé.
    let artistsCreated = 0;
    for (const row of artistRows) {
      const name = String(row.name ?? '').trim();
      if (!name) continue;
      const imageUrl = await resolveImportImage(row.image_url ?? row.imageUrl, 'artists');
      const before = await client.query('SELECT id FROM artists WHERE norm_name = $1', [normalizeArtistName(name)]);
      const id = await ensureArtistInTx(client, name, imageUrl, clean(row.genre));
      if (id != null && before.rows.length === 0) artistsCreated++;
    }

    let seriesCreated = 0;
    for (const row of seriesRows) {
      const name = String(row.name ?? '').trim();
      if (!name) continue;
      const imageUrl = await resolveImportImage(row.image_url ?? row.imageUrl, 'series');
      const before = await client.query('SELECT id FROM series WHERE norm_name = $1', [normalizeSeriesName(name)]);
      const id = await ensureSeriesInTx(client, name, imageUrl);
      if (id != null && before.rows.length === 0) seriesCreated++;
    }

    // 2) Disques : entité artiste rattachée par nom normalisé (déduplication),
    //    insertion, conflits de code-barres sautés.
    let vinylsImported = 0;
    let vinylsSkipped = 0;
    for (const row of vinylRows) {
      const values = await normalizeVinylInput(row);
      if (!values) {
        vinylsSkipped++;
        continue;
      }
      // Entité artiste rattachée par nom normalisé + genre de l'album porté
      // sur l'entité si absente (édition / propagation du style musical après
      // import — cf. drapeau propagate_genre de PUT /api/vinyls/:id).
      const artistId = await ensureArtistInTx(client, values.artist, values.artistImage, values.genre);
      const id = await insertVinylInTx(client, userId, values, artistId);
      if (id != null) vinylsImported++;
      else vinylsSkipped++;
    }

    // 3) BD : entité série rattachée par nom normalisé, insertion, conflits
    //    d'ISBN sautés.
    let comicsImported = 0;
    let comicsSkipped = 0;
    for (const row of comicRows) {
      const values = await normalizeComicInput(row);
      if (!values) {
        comicsSkipped++;
        continue;
      }
      const seriesId = values.series ? await ensureSeriesInTx(client, values.series, values.seriesImage) : null;
      const id = await insertComicInTx(client, userId, values, seriesId);
      if (id != null) comicsImported++;
      else comicsSkipped++;
    }

    // 4) Jeux vidéo : insertion simple (aucune entité à rattacher, aucun
    //    champ d'unicité bloquant).
    let gamesImported = 0;
    let gamesSkipped = 0;
    for (const row of gameRows) {
      const values = await normalizeGameInput(row);
      if (!values) {
        gamesSkipped++;
        continue;
      }
      const id = await insertGameInTx(client, userId, values);
      if (id != null) gamesImported++;
      else gamesSkipped++;
    }

    // 5) Livres & magazines : insertion simple (aucune entité à rattacher ;
    //    conflits d'ISBN/ISSN sautés).
    let booksImported = 0;
    let booksSkipped = 0;
    for (const row of bookRows) {
      const values = await normalizeBookInput(row);
      if (!values) {
        booksSkipped++;
        continue;
      }
      const id = await insertBookInTx(client, userId, values);
      if (id != null) booksImported++;
      else booksSkipped++;
    }

    // 6) Jeux de rôle / plateaux : insertion simple (aucune entité à
    //    rattacher, aucun champ d'unicité bloquant).
    let tabletopImported = 0;
    let tabletopSkipped = 0;
    for (const row of tabletopRows) {
      const values = await normalizeTabletopInput(row);
      if (!values) {
        tabletopSkipped++;
        continue;
      }
      const id = await insertTabletopInTx(client, userId, values);
      if (id != null) tabletopImported++;
      else tabletopSkipped++;
    }

    // 7) Films & séries : insertion simple (aucune entité à rattacher, aucun
    //    champ d'unicité bloquant).
    let moviesImported = 0;
    let moviesSkipped = 0;
    for (const row of movieRows) {
      const values = await normalizeMovieInput(row);
      if (!values) {
        moviesSkipped++;
        continue;
      }
      const id = await insertMovieInTx(client, userId, values);
      if (id != null) moviesImported++;
      else moviesSkipped++;
    }

    await client.query('COMMIT');
    return {
      vinyls: vinylsImported,
      comics: comicsImported,
      games: gamesImported,
      books: booksImported,
      tabletop: tabletopImported,
      movies: moviesImported,
      artists: artistsCreated,
      series: seriesCreated,
      skipped: vinylsSkipped + comicsSkipped + gamesSkipped + booksSkipped + tabletopSkipped + moviesSkipped,
    };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* déjà annulé */ }
    throw err;
  } finally {
    client.release();
  }
}

/** POST /api/import/json — restauration d'une sauvegarde JSON complète. */
async function importJson(req, res) {
  const doc = req.body;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return res.status(400).json({ error: 'Fichier JSON invalide (objet attendu).' });
  }
  const input = {
    vinyls: Array.isArray(doc.vinyls) ? doc.vinyls : [],
    comics: Array.isArray(doc.comics) ? doc.comics : [],
    games: Array.isArray(doc.games) ? doc.games : [],
    books: Array.isArray(doc.books) ? doc.books : [],
    tabletop: Array.isArray(doc.tabletop) ? doc.tabletop : [],
    movies: Array.isArray(doc.movies) ? doc.movies : [],
    artists: Array.isArray(doc.artists) ? doc.artists : [],
    series: Array.isArray(doc.series) ? doc.series : [],
  };
  try {
    const counts = await runImport(req.user.id, input);
    return res.json({ success: true, ...counts });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[import/json]', err);
    return res.status(500).json({ error: 'Import impossible : erreur serveur.' });
  }
}

/** POST /api/import/csv — import de lignes CSV (mappées par le frontend). */
async function importCsv(req, res) {
  const doc = req.body;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return res.status(400).json({ error: 'Corps de requête invalide (objet attendu).' });
  }
  const input = {
    vinyls: Array.isArray(doc.vinyls) ? doc.vinyls : [],
    comics: Array.isArray(doc.comics) ? doc.comics : [],
    games: Array.isArray(doc.games) ? doc.games : [],
    books: Array.isArray(doc.books) ? doc.books : [],
    tabletop: Array.isArray(doc.tabletop) ? doc.tabletop : [],
    movies: Array.isArray(doc.movies) ? doc.movies : [],
    artists: Array.isArray(doc.artists) ? doc.artists : [],
    series: Array.isArray(doc.series) ? doc.series : [],
  };
  try {
    const counts = await runImport(req.user.id, input);
    return res.json({ success: true, ...counts });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[import/csv]', err);
    return res.status(500).json({ error: 'Import impossible : erreur serveur.' });
  }
}

module.exports = { importJson, importCsv };
