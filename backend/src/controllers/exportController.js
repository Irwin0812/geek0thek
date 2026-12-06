/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// EXPORT de la bibliothèque de l'utilisateur connecté :
//   GET /api/export/json -> sauvegarde COMPLÈTE & RELATIONNELLE (fichier JSON
//        structuré : métadonnées + disques + BD + jeux vidéo + livres &
//        magazines + jeux de rôle / plateaux + films & séries + entités
//        artistes/séries, avec
//        les liens artist_id / series_id conservés pour une restauration
//        fidèle — migration de collection ou sauvegarde).
//   GET /api/export/csv  -> archive ZIP de fichiers CSV (un par table :
//        vinyls.csv, comics.csv, games.csv, books.csv, tabletop.csv,
//        movies.csv, artists.csv, series.csv) pour manipulation
//        dans Excel / Google Sheets / LibreOffice Calc. Les en-têtes des
//        colonnes sont identiques aux cibles du mapping d'import CSV
//        (POST /api/import/csv), ce qui rend le cycle export -> édition ->
//        import réversible sans re-mapping.
// ------------------------------------------------------------

const { query } = require('../config/db');
const { toCsv, zipStore } = require('../utils/exportUtils');

/** Date PostgreSQL (objet JS Date) -> chaîne « YYYY-MM-DD » (null si invalide). */
function isoDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/** Normalise une valeur de colonne : null si vide, sinon chaîne. */
function clean(value) {
  const s = String(value ?? '').trim();
  return s === '' ? null : s;
}

/**
 * Charge l'intégralité de la collection de l'utilisateur (disques + BD +
 * jeux vidéo + entités artistes/séries qui leur sont rattachées). Les entités
 * ne sont exportées QUE si au moins un élément les référence (pas d'entités
 * orphelines dans la sauvegarde).
 */
async function loadLibrary(userId) {
  const [vinylsRes, comicsRes, gamesRes, booksRes, tabletopRes, moviesRes] = await Promise.all([
    query('SELECT * FROM vinyls WHERE user_id = $1 ORDER BY id', [userId]),
    query('SELECT * FROM comics WHERE user_id = $1 ORDER BY id', [userId]),
    query('SELECT * FROM video_games WHERE user_id = $1 ORDER BY id', [userId]),
    query('SELECT * FROM books_magazines WHERE user_id = $1 ORDER BY id', [userId]),
    query('SELECT * FROM tabletop_games WHERE user_id = $1 ORDER BY id', [userId]),
    query('SELECT * FROM movies_series WHERE user_id = $1 ORDER BY id', [userId]),
  ]);

  const artistIds = new Set();
  const seriesIds = new Set();
  for (const v of vinylsRes.rows) {
    if (v.artist_id != null) artistIds.add(Number(v.artist_id));
  }
  for (const c of comicsRes.rows) {
    if (c.series_id != null) seriesIds.add(Number(c.series_id));
  }

  let artists = [];
  let series = [];
  if (artistIds.size > 0) {
    const res = await query(
      `SELECT id, name, image_url, genre FROM artists WHERE id = ANY($1::bigint[]) ORDER BY id`,
      [[...artistIds]]
    );
    artists = res.rows;
  }
  if (seriesIds.size > 0) {
    const res = await query(
      `SELECT id, name, image_url FROM series WHERE id = ANY($1::bigint[]) ORDER BY id`,
      [[...seriesIds]]
    );
    series = res.rows;
  }

  return { vinyls: vinylsRes.rows, comics: comicsRes.rows, games: gamesRes.rows, books: booksRes.rows, tabletop: tabletopRes.rows, movies: moviesRes.rows, artists, series };
}

/**
 * Construit le document JSON d'export (complet & relationnel).
 * Les id d'entités (artist_id / series_id) sont conservés : l'import JSON les
 * réutilise via une table de correspondance ancien -> nouvel id.
 */
function buildJsonExport(userId, lib) {
  return {
    app: 'geek0thek',
    format: 'library-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    owner: { id: Number(userId) },
    counts: {
      vinyls: lib.vinyls.length,
      comics: lib.comics.length,
      games: lib.games.length,
      books: lib.books.length,
      tabletop: lib.tabletop.length,
      movies: lib.movies.length,
      artists: lib.artists.length,
      series: lib.series.length,
    },
    artists: lib.artists.map((a) => ({
      id: Number(a.id),
      name: a.name,
      imageUrl: clean(a.image_url),
      genre: clean(a.genre),
    })),
    series: lib.series.map((s) => ({
      id: Number(s.id),
      name: s.name,
      imageUrl: clean(s.image_url),
    })),
    vinyls: lib.vinyls.map((v) => ({
      id: Number(v.id),
      coverUrl: clean(v.cover_url),
      artist: v.artist,
      artistId: v.artist_id != null ? Number(v.artist_id) : null,
      artistImage: clean(v.artist_image),
      title: v.title,
      trackCount: Number(v.track_count) || 0,
      tracklist: clean(v.tracklist),
      genre: clean(v.genre),
      label: clean(v.label),
      releaseDate: isoDate(v.release_date),
      barcode: clean(v.barcode),
      mbid: clean(v.mbid),
      discogsReleaseId: v.discogs_release_id != null ? Number(v.discogs_release_id) : null,
      discogsUrl: clean(v.discogs_url),
      lastfmUrl: clean(v.lastfm_url),
      addedDate: isoDate(v.acquired_date),
      notes: clean(v.notes),
      discType: v.disc_type || 'Vinyle',
      isSpecialEdition: Boolean(v.is_special_edition),
      pictureDisc: Boolean(v.is_picture_disc),
      discsCount: Math.min(5, Math.max(1, Number(v.discs_count) || 1)),
      color: v.color || 'Noir',
    })),
    comics: lib.comics.map((c) => ({
      id: Number(c.id),
      coverUrl: clean(c.cover_url),
      title: c.title,
      series: clean(c.series),
      seriesId: c.series_id != null ? Number(c.series_id) : null,
      seriesImage: clean(c.series_image),
      tomeNumber: clean(c.tome_number),
      authors: c.authors,
      illustrators: clean(c.illustrators),
      publisher: c.publisher,
      releaseDate: clean(c.release_date),
      genre: clean(c.genre),
      isbn: clean(c.isbn),
      // « Format » / « Collection » : clés normalisées indépendantes de la
      // langue (null si menu vide) — l'affichage est traduit côté frontend.
      format: clean(c.format),
      collection: clean(c.collection),
      synopsis: clean(c.synopsis),
      condition: clean(c.condition),
      isSpecialEdition: Boolean(c.is_special_edition),
      isSigned: Boolean(c.is_signed),
      addedDate: isoDate(c.added_date),
    })),
    games: lib.games.map((g) => ({
      id: Number(g.id),
      coverUrl: clean(g.cover_url),
      title: g.title,
      platform: clean(g.platform),
      developer: clean(g.developer),
      publisher: clean(g.publisher),
      releaseYear: g.release_year != null ? Number(g.release_year) : null,
      genre: clean(g.genre),
      format: clean(g.format),
      collection: clean(g.collection),
      status: clean(g.status),
      condition: clean(g.condition),
      pegi: g.pegi != null ? Number(g.pegi) : null,
      source: clean(g.source),
      externalId: clean(g.external_id),
      steamAppid: g.steam_appid != null ? Number(g.steam_appid) : null,
      igdbId: g.igdb_id != null ? Number(g.igdb_id) : null,
      barcode: clean(g.barcode),
      notes: clean(g.notes),
      addedDate: isoDate(g.added_date),
    })),
    books: lib.books.map((b) => ({
      id: Number(b.id),
      coverUrl: clean(b.cover_url),
      entryType: b.entry_type || 'book',
      title: b.title,
      seriesOrMagazine: clean(b.series_or_magazine),
      issueNumber: clean(b.issue_number),
      periodicity: clean(b.periodicity),
      publicationDate: isoDate(b.publication_date),
      releaseYear: b.release_year != null ? Number(b.release_year) : null,
      authorOrPublisher: clean(b.author_or_publisher),
      isbnIssn: clean(b.isbn_issn),
      genre: clean(b.genre),
      format: clean(b.format),
      collection: clean(b.collection),
      status: clean(b.status),
      condition: clean(b.condition),
      notes: clean(b.notes),
      addedDate: isoDate(b.added_date),
    })),
    tabletop: lib.tabletop.map((t) => ({
      id: Number(t.id),
      coverUrl: clean(t.cover_url),
      entryType: t.entry_type || 'boardgame',
      title: t.title,
      systemOrDesigner: clean(t.system_or_designer),
      publisher: clean(t.publisher),
      releaseYear: t.release_year != null ? Number(t.release_year) : null,
      playersMin: t.players_min != null ? Number(t.players_min) : null,
      playersMax: t.players_max != null ? Number(t.players_max) : null,
      playtimeMinutes: t.playtime_minutes != null ? Number(t.playtime_minutes) : null,
      minAge: t.min_age != null ? Number(t.min_age) : null,
      genreMechanic: clean(t.genre_mechanic),
      format: clean(t.format),
      collection: clean(t.collection),
      status: clean(t.status),
      condition: clean(t.condition),
      source: clean(t.source),
      externalId: clean(t.external_id),
      notes: clean(t.notes),
      addedDate: isoDate(t.added_date),
    })),
    movies: lib.movies.map((m) => ({
      id: Number(m.id),
      coverUrl: clean(m.cover_url),
      entryType: m.entry_type || 'movie',
      title: m.title,
      originalTitle: clean(m.original_title),
      directorOrCreator: clean(m.director_or_creator),
      releaseYear: m.release_year != null ? Number(m.release_year) : null,
      runtimeMinutes: m.runtime_minutes != null ? Number(m.runtime_minutes) : null,
      seasonsCount: m.seasons_count != null ? Number(m.seasons_count) : null,
      genre: clean(m.genre),
      format: clean(m.format),
      collection: clean(m.collection),
      status: clean(m.status),
      condition: clean(m.condition),
      imdbId: clean(m.imdb_id),
      tmdbId: m.tmdb_id != null ? Number(m.tmdb_id) : null,
      tvmazeId: m.tvmaze_id != null ? Number(m.tvmaze_id) : null,
      source: clean(m.source),
      externalId: clean(m.external_id),
      notes: clean(m.notes),
      addedDate: isoDate(m.added_date),
    })),
  };
}

/** Colonnes CSV des disques (clés = cibles du mapping d'import CSV). */
const VINYL_CSV_COLUMNS = [
  { key: 'artist', header: 'artist' },
  { key: 'title', header: 'title' },
  { key: 'genre', header: 'genre' },
  { key: 'label', header: 'label' },
  { key: 'releaseDate', header: 'release_date' },
  { key: 'barcode', header: 'barcode' },
  { key: 'addedDate', header: 'acquired_date' },
  { key: 'trackCount', header: 'track_count' },
  { key: 'tracklist', header: 'tracklist' },
  { key: 'discType', header: 'disc_type' },
  { key: 'isSpecialEdition', header: 'is_special_edition' },
  { key: 'pictureDisc', header: 'is_picture_disc' },
  { key: 'discsCount', header: 'discs_count' },
  { key: 'color', header: 'color' },
  { key: 'notes', header: 'notes' },
];

/** Colonnes CSV des BD (clés = cibles du mapping d'import CSV). */
const COMIC_CSV_COLUMNS = [
  { key: 'title', header: 'title' },
  { key: 'series', header: 'series' },
  { key: 'tomeNumber', header: 'tome_number' },
  { key: 'authors', header: 'authors' },
  { key: 'illustrators', header: 'illustrators' },
  { key: 'publisher', header: 'publisher' },
  { key: 'releaseDate', header: 'release_date' },
  { key: 'genre', header: 'genre' },
  { key: 'isbn', header: 'isbn' },
  { key: 'format', header: 'format' },
  { key: 'collection', header: 'collection' },
  { key: 'addedDate', header: 'added_date' },
  { key: 'isSpecialEdition', header: 'is_special_edition' },
  { key: 'isSigned', header: 'is_signed' },
  { key: 'synopsis', header: 'synopsis' },
];

/** Colonnes CSV des jeux vidéo (clés = cibles du mapping d'import CSV). */
const GAME_CSV_COLUMNS = [
  { key: 'title', header: 'title' },
  { key: 'platform', header: 'platform' },
  { key: 'developer', header: 'developer' },
  { key: 'publisher', header: 'publisher' },
  { key: 'releaseYear', header: 'release_year' },
  { key: 'genre', header: 'genre' },
  { key: 'format', header: 'format' },
  { key: 'collection', header: 'collection' },
  { key: 'status', header: 'status' },
  { key: 'condition', header: 'condition' },
  { key: 'pegi', header: 'pegi' },
  { key: 'source', header: 'source' },
  { key: 'externalId', header: 'external_id' },
  { key: 'steamAppid', header: 'steam_appid' },
  { key: 'igdbId', header: 'igdb_id' },
  { key: 'barcode', header: 'barcode' },
  { key: 'addedDate', header: 'added_date' },
  { key: 'notes', header: 'notes' },
];

/** Colonnes CSV des livres & magazines (clés = cibles du mapping d'import CSV). */
const BOOK_CSV_COLUMNS = [
  { key: 'title', header: 'title' },
  { key: 'entryType', header: 'entry_type' },
  { key: 'seriesOrMagazine', header: 'series_or_magazine' },
  { key: 'issueNumber', header: 'issue_number' },
  { key: 'periodicity', header: 'periodicity' },
  { key: 'publicationDate', header: 'publication_date' },
  { key: 'releaseYear', header: 'release_year' },
  { key: 'authorOrPublisher', header: 'author_or_publisher' },
  { key: 'isbnIssn', header: 'isbn_issn' },
  { key: 'genre', header: 'genre' },
  { key: 'format', header: 'format' },
  { key: 'collection', header: 'collection' },
  { key: 'status', header: 'status' },
  { key: 'condition', header: 'condition' },
  { key: 'addedDate', header: 'added_date' },
  { key: 'notes', header: 'notes' },
];

/** Colonnes CSV des jeux de rôle / plateaux (clés = cibles du mapping d'import CSV). */
const TABLETOP_CSV_COLUMNS = [
  { key: 'title', header: 'title' },
  { key: 'entryType', header: 'entry_type' },
  { key: 'systemOrDesigner', header: 'system_or_designer' },
  { key: 'publisher', header: 'publisher' },
  { key: 'releaseYear', header: 'release_year' },
  { key: 'playersMin', header: 'players_min' },
  { key: 'playersMax', header: 'players_max' },
  { key: 'playtimeMinutes', header: 'playtime_minutes' },
  { key: 'minAge', header: 'min_age' },
  { key: 'genreMechanic', header: 'genre_mechanic' },
  { key: 'format', header: 'format' },
  { key: 'collection', header: 'collection' },
  { key: 'status', header: 'status' },
  { key: 'condition', header: 'condition' },
  { key: 'source', header: 'source' },
  { key: 'externalId', header: 'external_id' },
  { key: 'addedDate', header: 'added_date' },
  { key: 'notes', header: 'notes' },
];

/** Colonnes CSV des films & séries (clés = cibles du mapping d'import CSV). */
const MOVIE_CSV_COLUMNS = [
  { key: 'title', header: 'title' },
  { key: 'entryType', header: 'entry_type' },
  { key: 'originalTitle', header: 'original_title' },
  { key: 'directorOrCreator', header: 'director_or_creator' },
  { key: 'releaseYear', header: 'release_year' },
  { key: 'runtimeMinutes', header: 'runtime_minutes' },
  { key: 'seasonsCount', header: 'seasons_count' },
  { key: 'genre', header: 'genre' },
  { key: 'format', header: 'format' },
  { key: 'collection', header: 'collection' },
  { key: 'status', header: 'status' },
  { key: 'condition', header: 'condition' },
  { key: 'imdbId', header: 'imdb_id' },
  { key: 'tmdbId', header: 'tmdb_id' },
  { key: 'tvmazeId', header: 'tvmaze_id' },
  { key: 'source', header: 'source' },
  { key: 'externalId', header: 'external_id' },
  { key: 'addedDate', header: 'added_date' },
  { key: 'notes', header: 'notes' },
];

/** Colonnes CSV des entités artistes (image_url = cible du mapping d'import). */
const ARTIST_CSV_COLUMNS = [
  { key: 'name', header: 'name' },
  { key: 'imageUrl', header: 'image_url' },
  { key: 'genre', header: 'genre' },
];

/** Colonnes CSV des entités séries (image_url = cible du mapping d'import). */
const SERIES_CSV_COLUMNS = [
  { key: 'name', header: 'name' },
  { key: 'imageUrl', header: 'image_url' },
];

function vinylCsvRow(v) {
  return {
    artist: v.artist,
    title: v.title,
    genre: clean(v.genre),
    label: clean(v.label),
    releaseDate: isoDate(v.release_date),
    barcode: clean(v.barcode),
    addedDate: isoDate(v.acquired_date),
    trackCount: Number(v.track_count) || 0,
    tracklist: clean(v.tracklist),
    discType: v.disc_type || 'Vinyle',
    isSpecialEdition: Boolean(v.is_special_edition),
    pictureDisc: Boolean(v.is_picture_disc),
    discsCount: Math.min(5, Math.max(1, Number(v.discs_count) || 1)),
    color: v.color || 'Noir',
    notes: clean(v.notes),
  };
}

function comicCsvRow(c) {
  return {
    title: c.title,
    series: clean(c.series),
    tomeNumber: clean(c.tome_number),
    authors: c.authors,
    illustrators: clean(c.illustrators),
    publisher: c.publisher,
    releaseDate: clean(c.release_date),
    genre: clean(c.genre),
    isbn: clean(c.isbn),
    format: clean(c.format),
    collection: clean(c.collection),
    addedDate: isoDate(c.added_date),
    isSpecialEdition: Boolean(c.is_special_edition),
    isSigned: Boolean(c.is_signed),
    synopsis: clean(c.synopsis),
  };
}

function gameCsvRow(g) {
  return {
    title: g.title,
    platform: clean(g.platform),
    developer: clean(g.developer),
    publisher: clean(g.publisher),
    releaseYear: g.release_year != null ? Number(g.release_year) : null,
    genre: clean(g.genre),
    format: clean(g.format),
    collection: clean(g.collection),
    status: clean(g.status),
    condition: clean(g.condition),
    pegi: g.pegi != null ? Number(g.pegi) : null,
    source: clean(g.source),
    externalId: clean(g.external_id),
    steamAppid: g.steam_appid != null ? Number(g.steam_appid) : null,
    igdbId: g.igdb_id != null ? Number(g.igdb_id) : null,
    barcode: clean(g.barcode),
    addedDate: isoDate(g.added_date),
    notes: clean(g.notes),
  };
}

function bookCsvRow(b) {
  return {
    title: b.title,
    entryType: b.entry_type || 'book',
    seriesOrMagazine: clean(b.series_or_magazine),
    issueNumber: clean(b.issue_number),
    periodicity: clean(b.periodicity),
    publicationDate: isoDate(b.publication_date),
    releaseYear: b.release_year != null ? Number(b.release_year) : null,
    authorOrPublisher: clean(b.author_or_publisher),
    isbnIssn: clean(b.isbn_issn),
    genre: clean(b.genre),
    format: clean(b.format),
    collection: clean(b.collection),
    status: clean(b.status),
    condition: clean(b.condition),
    addedDate: isoDate(b.added_date),
    notes: clean(b.notes),
  };
}

function tabletopCsvRow(t) {
  return {
    title: t.title,
    entryType: t.entry_type || 'boardgame',
    systemOrDesigner: clean(t.system_or_designer),
    publisher: clean(t.publisher),
    releaseYear: t.release_year != null ? Number(t.release_year) : null,
    playersMin: t.players_min != null ? Number(t.players_min) : null,
    playersMax: t.players_max != null ? Number(t.players_max) : null,
    playtimeMinutes: t.playtime_minutes != null ? Number(t.playtime_minutes) : null,
    minAge: t.min_age != null ? Number(t.min_age) : null,
    genreMechanic: clean(t.genre_mechanic),
    format: clean(t.format),
    collection: clean(t.collection),
    status: clean(t.status),
    condition: clean(t.condition),
    source: clean(t.source),
    externalId: clean(t.external_id),
    addedDate: isoDate(t.added_date),
    notes: clean(t.notes),
  };
}

function movieCsvRow(m) {
  return {
    title: m.title,
    entryType: m.entry_type || 'movie',
    originalTitle: clean(m.original_title),
    directorOrCreator: clean(m.director_or_creator),
    releaseYear: m.release_year != null ? Number(m.release_year) : null,
    runtimeMinutes: m.runtime_minutes != null ? Number(m.runtime_minutes) : null,
    seasonsCount: m.seasons_count != null ? Number(m.seasons_count) : null,
    genre: clean(m.genre),
    format: clean(m.format),
    collection: clean(m.collection),
    status: clean(m.status),
    condition: clean(m.condition),
    imdbId: clean(m.imdb_id),
    tmdbId: m.tmdb_id != null ? Number(m.tmdb_id) : null,
    tvmazeId: m.tvmaze_id != null ? Number(m.tvmaze_id) : null,
    source: clean(m.source),
    externalId: clean(m.external_id),
    addedDate: isoDate(m.added_date),
    notes: clean(m.notes),
  };
}

/** GET /api/export/json — sauvegarde complète & relationnelle (JSON). */
async function exportJson(req, res) {
  const lib = await loadLibrary(req.user.id);
  const doc = buildJsonExport(req.user.id, lib);
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="geek0thek-library-${stamp}.json"`);
  return res.json(doc);
}

/** GET /api/export/csv — archive ZIP de fichiers CSV (tableurs). */
async function exportCsv(req, res) {
  const lib = await loadLibrary(req.user.id);
  const files = [
    { name: 'vinyls.csv', data: Buffer.from(toCsv(lib.vinyls.map(vinylCsvRow), VINYL_CSV_COLUMNS), 'utf8') },
    { name: 'comics.csv', data: Buffer.from(toCsv(lib.comics.map(comicCsvRow), COMIC_CSV_COLUMNS), 'utf8') },
    { name: 'games.csv', data: Buffer.from(toCsv(lib.games.map(gameCsvRow), GAME_CSV_COLUMNS), 'utf8') },
    { name: 'books.csv', data: Buffer.from(toCsv(lib.books.map(bookCsvRow), BOOK_CSV_COLUMNS), 'utf8') },
    { name: 'tabletop.csv', data: Buffer.from(toCsv(lib.tabletop.map(tabletopCsvRow), TABLETOP_CSV_COLUMNS), 'utf8') },
    { name: 'movies.csv', data: Buffer.from(toCsv(lib.movies.map(movieCsvRow), MOVIE_CSV_COLUMNS), 'utf8') },
    { name: 'artists.csv', data: Buffer.from(toCsv(lib.artists.map((a) => ({ name: a.name, imageUrl: clean(a.image_url), genre: clean(a.genre) })), ARTIST_CSV_COLUMNS), 'utf8') },
    { name: 'series.csv', data: Buffer.from(toCsv(lib.series.map((s) => ({ name: s.name, imageUrl: clean(s.image_url) })), SERIES_CSV_COLUMNS), 'utf8') },
  ];
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="geek0thek-library-${stamp}.zip"`);
  return res.send(zipStore(files));
}

module.exports = { exportJson, exportCsv };
