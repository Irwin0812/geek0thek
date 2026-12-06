/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// BIBLIOTHÈQUE FILMS & SÉRIES (table `movies_series`) — même pattern que les
// modules disques (vinyls), BD (comics), jeux vidéo (video_games) et livres &
// magazines (books_magazines) :
//   - UNE SEULE TABLE pour les deux types, distingués par `entry_type`
//     ('movie' | 'series') ;
//   - métadonnées communes : titre, titre original, réalisateur / créateur,
//     année de sortie, durée (minutes), genre, format, collection, statut,
//     état, notes ;
//   - métadonnées SÉRIES : nombre de saisons (seasons_count) ;
//   - identifiants externes des catalogues de référence : imdb_id, tmdb_id,
//     tvmaze_id (+ source / external_id génériques) ;
//   - couvertures stockées LOCALEMENT dans <uploads>/movies/ (upload multipart
//     champ « cover » OU URL distante téléchargée, conversion WebP incluse) ;
//   - date d'ajout métier `added_date` (défaut = jour de la création) ;
//   - suggestions (menus déroulants du formulaire) : valeurs dédupliquées +
//     triées des réalisateurs/créateurs, genres, formats, collections, statuts
//     et états déjà présents dans la collection courante ;
//   - partage granulaire public via users.share_movies (vue
//     public_movies_series).
// ------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const env = require('../config/env');
const { query } = require('../config/db');
const { canEditItem, canConsult } = require('../middlewares/auth');
const { convertFileToWebP, imageQualityInfoFromFile, resolveSharpenOption } = require('../utils/imageProcessor');
// Service GÉNÉRIQUE de nettoyage des fichiers d'image uploadés (suppression
// physique + orphan check) — partagé par toutes les entités.
const { deleteLocalUploadFile, deleteOrphanedUpload } = require('../utils/imageCleanupService');

// Sous-dossier des couvertures films & séries dans le volume de uploads.
const MOVIES_UPLOAD_SUBDIR = 'movies';

/** Chemin local « /uploads/movies/<fichier> » (couverture d'un film/série). */
function isLocalMoviePath(value) {
  return (
    typeof value === 'string' &&
    value.startsWith(`/uploads/${MOVIES_UPLOAD_SUBDIR}/`)
  );
}

/**
 * Normalise un chemin de couverture stocké en base.
 * Répare les formats legacy écrits par d'anciennes versions :
 *  - "/movies/<fichier>" -> "/uploads/movies/<fichier>" ;
 *  - une URL complète servie par ce site (http://…/uploads/movies/…)
 *    -> chemin local.
 * Les chemins déjà valides et les vraies URL distantes sont inchangés.
 */
function normalizeStoredCoverPath(value) {
  const raw = String(value || '').trim();
  if (/^https?:\/\//i.test(raw)) {
    // URL complète servie PAR CE SITE (http://…/uploads/movies/…) : on ne garde
    // que le chemin local. ⚠ On retire l'origine UNIQUEMENT si le CHEMIN de
    // l'URL commence par "/uploads/" — une vraie URL distante dont le chemin
    // CONTIENT "/uploads/" (ex. https://static.tvmaze.com/uploads/images/…jpg)
    // est conservée telle quelle pour être téléchargée. L'ancien
    // indexOf('/uploads/') la tronquait en faux chemin local
    // ("/uploads/images/…") : plus reconnue comme URL http(s), elle retombait
    // sur « chemin inconnu » -> null, et l'affiche importée était perdue au
    // profit de la lettrine.
    // Le sous-dossier DOIT être un dossier de uploads CONNU de l'application :
    // une URL tierce dont le chemin contient "/uploads/" mais un AUTRE
    // sous-dossier (ex. TVmaze https://static.tvmaze.com/uploads/images/…jpg)
    // n'est PAS notre site et est conservée telle quelle pour téléchargement.
    const m = raw.match(/^https?:\/\/[^\/]+(\/uploads\/(?:movies|vinyls|comics|artists|series|games|books|tabletop|avatars)\/.*)$/i);
    if (m) return m[1];
    return raw;
  }
  if (!raw || raw.startsWith('/uploads/')) return raw;
  // Emblème par défaut local (img/no_movie.jpg) : servie statiquement par le
  // front (dist/img), JAMAIS stockée dans le volume de uploads — on la conserve
  // telle quelle (le repli legacy ci-dessous la tronquerait en "/uploads/img/…").
  if (raw.startsWith('/img/')) return raw;
  if (raw.startsWith('/')) {
    const rel = raw.slice(1).split('/').filter(Boolean).join('/');
    return rel ? `/uploads/${rel}` : raw;
  }
  return raw;
}

/**
 * Lecture d'un booléen POSTé : JSON (true/false) ou formulaire/multipart
 * (chaînes "true"/"false"). Toutes les autres valeurs -> false.
 */
function asBoolean(value) {
  return value === true || String(value).toLowerCase() === 'true';
}

/**
 * Date métier envoyée par le frontend (input type="date") :
 * extrait le AAAA-MM-JJ strict, tolère une date ISO complète.
 * Renvoie null si absente / invalide.
 */
function parseDateValue(value) {
  const s = String(value || '').trim();
  if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`;
}

/**
 * Année de sortie envoyée par le frontend : entier 4 chiffres conservé,
 * toute autre valeur (vide, hors plage, non numérique) -> null.
 */
function parseReleaseYear(value) {
  const n = Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isInteger(n) && n >= 1000 && n <= 9999 ? n : null;
}

/**
 * Identifiant numérique d'un catalogue externe (TMDB / TVmaze) : entier
 * positif conservé, toute autre valeur -> null.
 */
function parsePositiveId(value) {
  const n = Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Identifiant IMDB : format « tt + chiffres » (ex. « tt0133093 ») conservé,
 * toute autre valeur -> null.
 */
function parseImdbId(value) {
  const s = String(value ?? '').trim().toLowerCase();
  return /^tt\d{4,12}$/.test(s) ? s : null;
}

/**
 * Entier positif borné (durée en minutes / nombre de saisons) : valeur
 * conservée, toute autre -> null.
 */
function parsePositiveInt(value, max) {
  const n = Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isInteger(n) && n > 0 && n <= max ? n : null;
}

// Types d'entrée valides de la collection (colonne entry_type, CHECK en base).
const ENTRY_TYPES = ['movie', 'series'];

/**
 * Passage de la ligne SQL (snake_case) au DTO consommé par le frontend.
 * Exporté tel quel : le registre dashboard (MEDIA_SOURCES, clé « movies »)
 * s'y branche directement (cf. controllers/dashboardController.js).
 */
function toMovieSeriesDto(row) {
  return {
    id: row.id,
    userId: row.user_id,
    // Normalise les chemins legacy pour que l'image soit servie par le volume
    // statique /uploads.
    coverUrl: normalizeStoredCoverPath(row.cover_url),
    // Type d'entrée : 'movie' (film) ou 'series' (série TV).
    entryType: row.entry_type || 'movie',
    // Titre du film OU titre de la série.
    title: row.title,
    // Titre original (langue d'origine de l'œuvre) ou null.
    originalTitle: row.original_title || null,
    // Réalisateur (film) OU créateur / showrunner (série).
    directorOrCreator: row.director_or_creator || null,
    // Année de sortie seule (menu déroulant du formulaire) ou null.
    releaseYear: row.release_year != null ? Number(row.release_year) : null,
    // Durée (minutes) : film = durée totale ; série = durée moyenne d'un
    // épisode — null si non renseignée.
    runtimeMinutes: row.runtime_minutes != null ? Number(row.runtime_minutes) : null,
    // Nombre de saisons (série uniquement) — null pour un film.
    seasonsCount: row.seasons_count != null ? Number(row.seasons_count) : null,
    // Nombre d'épisodes (série uniquement) — null pour un film ou si jamais
    // renseigné. Sert au compteur « X Episodes » de la tuile du dossier parent.
    episodesCount: row.episodes_count != null ? Number(row.episodes_count) : null,
    genre: row.genre || null,
    // « Format » : clé normalisée indépendante de la langue (null si menu
    // vide) — le frontend traduit l'affichage.
    format: row.format || null,
    collection: row.collection || null,
    status: row.status || null,
    condition: row.condition || null,
    // Identifiants externes des catalogues de référence (recherche /
    // pré-remplissage).
    imdbId: row.imdb_id || null,
    tmdbId: row.tmdb_id != null ? Number(row.tmdb_id) : null,
    tvmazeId: row.tvmaze_id != null ? Number(row.tvmaze_id) : null,
    // Provenance de la fiche (manuel / imdb / tmdb…) + identifiant externe
    // générique.
    source: row.source || null,
    externalId: row.external_id || null,
    notes: row.notes || null,
    // Date d'ajout à la collection (DATE métier, jamais l'horodatage technique).
    addedDate: row.added_date,
    createdAt: row.created_at,
    // Regroupement parent / enfant (même hiérarchie que disques-sous-artiste
    // et tomes-sous-série BD) : « Suite… » OUI/NON (films), nom du DOSSIER
    // PARENT (clé de regroupement niveau 1) et image / logo du dossier parent.
    isSuite: Boolean(row.is_suite),
    parentName: row.parent_name || null,
    parentImage: row.parent_image || null,
  };
}

/**
 * Valide les champs d'un film / série. Retourne { error } ou { values }.
 */
function cleanMovieSeries(body) {
  const title = String(body.title || '').trim();
  if (!title) {
    return { error: 'Le champ Titre est obligatoire.' };
  }
  // Type d'entrée : valeur connue conservée, toute autre -> 'movie' (défaut).
  const entryTypeRaw = String(body.entry_type ?? body.entryType ?? 'movie')
    .trim()
    .toLowerCase();
  const values = {
    title,
    entryType: ENTRY_TYPES.includes(entryTypeRaw) ? entryTypeRaw : 'movie',
    originalTitle: body.original_title || body.originalTitle
      ? String(body.original_title || body.originalTitle).trim()
      : null,
    directorOrCreator: body.director_or_creator || body.directorOrCreator
      ? String(body.director_or_creator || body.directorOrCreator).trim()
      : null,
    releaseYear: parseReleaseYear(body.release_year ?? body.releaseYear),
    runtimeMinutes: parsePositiveInt(body.runtime_minutes ?? body.runtimeMinutes, 10000),
    seasonsCount: parsePositiveInt(body.seasons_count ?? body.seasonsCount, 200),
    // Nombre d'épisodes (série uniquement) : entier positif ≤ 100000 ou null.
    episodesCount: parsePositiveInt(body.episodes_count ?? body.episodesCount, 100000),
    genre: body.genre ? String(body.genre).trim() : null,
    format: body.format ? String(body.format).trim() : null,
    collection: body.collection ? String(body.collection).trim() : null,
    status: body.status ? String(body.status).trim() : null,
    condition: body.condition ? String(body.condition).trim() : null,
    imdbId: parseImdbId(body.imdb_id ?? body.imdbId),
    tmdbId: parsePositiveId(body.tmdb_id ?? body.tmdbId),
    tvmazeId: parsePositiveId(body.tvmaze_id ?? body.tvmazeId),
    source: body.source ? String(body.source).trim() : null,
    externalId: body.external_id || body.externalId
      ? String(body.external_id || body.externalId).trim()
      : null,
    notes: body.notes ? String(body.notes).trim() : null,
    // « Date d'ajout » (AAAA-MM-JJ) : null -> le SQL insère CURRENT_DATE.
    addedDate: parseDateValue(body.added_date || body.addedDate),
    // Regroupement parent / enfant (même hiérarchie que disques-sous-artiste
    // et tomes-sous-série BD) : « Suite… » OUI/NON (films — NON = film autonome,
    // pas de dossier parent ; OUI = enfant du dossier parent_name). Les SÉRIES
    // sont regroupées AUTOMATIQUEMENT (le contrôleur force is_suite=true et
    // parent_name = titre si vide) — pas de drapeau côté formulaire.
    isSuite: asBoolean(body.is_suite ?? body.isSuite),
    parentName: body.parent_name || body.parentName
      ? String(body.parent_name || body.parentName).trim()
      : null,
  };
  return { values };
}

/**
 * Liste TOUS les fichiers reçus sur la route, quelle que soit leur forme
 * dans `req.files`. Multer « fields() » stocke les fichiers sous forme
 * d'OBJET { champ: [fichier…] } : une lecture `Array.isArray(req.files)` y
 * renvoie donc [] et le fichier uploadé serait ignoré.
 */
function uploadedFilesOf(req) {
  const files = req && req.files;
  if (files == null) return [];
  if (Array.isArray(files)) return files.filter(Boolean);
  if (typeof files === 'object') {
    const out = [];
    Object.keys(files).forEach((key) => {
      const v = files[key];
      if (v == null) return;
      if (Array.isArray(v)) v.forEach((f) => f && out.push(f));
      else if (typeof v === 'object') out.push(v);
    });
    return out;
  }
  return [files];
}

/** Renvoie le fichier du champ « fieldname » reçu par multer (ou null). */
function uploadedFileOf(req, fieldname) {
  return uploadedFilesOf(req).find((f) => f && f.fieldname === fieldname) || null;
}

/**
 * Détermine la couverture du FILM / SÉRIE :
 * - fichier téléversé (field "cover")        -> /uploads/movies/<fichier>
 * - field "coverRemoteUrl" (http...)         -> téléchargement et stockage local ;
 *   en cas d'échec du téléchargement, l'URL distante est conservée telle quelle
 *   comme repli PROPRE (jamais null pour une URL distante valide — l'image est
 *   alors affichée via le proxy d'image même origine /api/image-proxy)
 * - field "coverRemoteUrl" = chemin LOCAL identique à la couverture courante
 *   (aucune nouvelle couverture demandée)    -> undefined : on conserve celle d'avant
 * - field "coverRemoteUrl" = AUTRE chemin LOCAL inconnu (≠ couverture courante,
 *   non http/https — ex. un repli générique poussé en guise de « valeur
 *   courante ») -> null : ce n'est NI une jaquette NI une URL à télécharger ;
 *   l'appelant conserve alors la couverture d'avant (jamais cette valeur,
 *   jamais null — d'où l'ancienne « image qui disparaît après enregistrement »)
 * - rien (null/absent)                        -> undefined : on conserve celle
 *   d'avant (jamais null par défaillance)
 *
 * @returns {Promise<string|null|undefined>}
 *   - chemin "/uploads/movies/<fichier>" (nouvelle couverture)
 *   - URL distante http(s) (repli PROPRE si le téléchargement local a échoué —
 *     l'image reste affichable via le proxy même origine /api/image-proxy ;
 *     jamais null pour une URL distante valide)
 *   - null       (aucune couverture — création sans couverture)
 *   - undefined  (aucune modification demandée : on garde celle d'avant)
 * @param {object} [metaOut] objet optionnel rempli avec `{ width, height,
 *   isLowRes }` (dimensions natives de la NOUVELLE couverture ; null si aucune
 *   nouvelle couverture ou image illisible par sharp — repli URL distante :
 *   dimensions non mesurées localement).
 */
async function resolveMovieCover(req, existingCover = null, metaOut) {
  if (metaOut && typeof metaOut === 'object') {
    metaOut.width = null;
    metaOut.height = null;
    metaOut.isLowRes = false;
  }
  // ⚠ « fields() » : req.files est un OBJET { champ: [fichier…] } — jamais
  // une liste (uploadedFilesOf gère les deux formes).
  const coverFile = uploadedFileOf(req, 'cover');
  if (coverFile) {
    // Multer route vers uploads/movies/ (voir middlewares/upload.js) : on
    // retourne le chemin d'accès HTTP exact "/uploads/movies/<fichier>".
    // ⚙ CONVERSION WEBP : le fichier est converti en WebP (qualité 85, max
    // 1000×1000 px) avant stockage — seul le format compressé reste sur le
    // volume. En cas d'échec de conversion, convertFileToWebP renvoie le
    // chemin d'origine (repli : l'image n'est jamais perdue). On MUTER
    // coverFile.path pour que TOUS les nettoyages en aval suppriment bien le
    // bon fichier.
    // ⚙ NETTETÉ CONDITIONNELLE : sharpening doux uniquement si l'image est
    // détectée molle/floue ('auto') ou si le formulaire l'a demandé ("true").
    coverFile.path = await convertFileToWebP(coverFile.path, { sharpen: resolveSharpenOption(req.body.sharpen) });
    const rel = path.relative(env.uploadDir, coverFile.path).split(path.sep).join('/');
    // Dimensions natives + basse résolution (mesurées sur le fichier converti).
    const quality = await imageQualityInfoFromFile(coverFile.path);
    if (metaOut && typeof metaOut === 'object') {
      metaOut.width = quality ? quality.width : null;
      metaOut.height = quality ? quality.height : null;
      metaOut.isLowRes = Boolean(quality && quality.isLowRes);
    }
    return rel ? `/uploads/${rel}` : `/uploads/${MOVIES_UPLOAD_SUBDIR}/${path.basename(coverFile.path)}`;
  }
  const remoteUrl = normalizeStoredCoverPath(req.body.coverRemoteUrl);
  if (!remoteUrl) {
    return undefined; // pas de nouvelle couverture demandée
  }
  if (/^https?:\/\//i.test(remoteUrl)) {
    // URL distante http/https : téléchargement + stockage local (dimensions
    // natives remises via metaOut). En cas d'échec, repli PROPRE sur l'URL
    // distante elle-même (jamais null pour une URL valide — sinon l'affiche
    // importée serait perdue au profit de la lettrine) : le front la sert via
    // le proxy même origine /api/image-proxy.
    try {
      const { downloadCoverImageToDir } = require('../utils/musicBrainzClient');
      const localPath = await downloadCoverImageToDir(remoteUrl, MOVIES_UPLOAD_SUBDIR, '.jpg', metaOut);
      console.log(`[films] Couverture téléchargée localement : ${localPath}`);
      return localPath;
    } catch (err) {
      console.warn(`[films] Téléchargement de la couverture impossible (${err.message}) : repli sur l'URL distante ${remoteUrl}`);
      return remoteUrl;
    }
  }
  // Chemin LOCAL (/uploads/… ou /img/…) : exploité uniquement s'il EST la
  // couverture en base ; toute autre valeur locale (notamment un repli
  // générique poussé avec un état obsolète) n'est ni jaquette à écrire, ni
  // URL à télécharger :
  //   - identique à la couverture courante -> « sans changement » : undefined ;
  //   - autre valeur inconnue -> null : l'appelant de mise à jour retombe sur
  //     la couverture d'avant (jamais cette valeur, jamais null).
  return remoteUrl === normalizeStoredCoverPath(existingCover || null) ? undefined : null;
}

// ------------------------------------------------------------
// IMAGE DU DOSSIER PARENT (regroupement parent / enfant — même hiérarchie que
// disques-sous-artiste et tomes-sous-série BD, mais par NOM de dossier porté
// directement sur movies_series.parent_name, sans entité séparée) :
//   - champ multipart « parentImage »  -> /uploads/movies/<fichier> (WebP) ;
//   - champ « parentRemoteUrl » http(s) -> téléchargement + stockage local
//     (repli PROPRE sur l'URL distante si le téléchargement échoue) ;
//   - rien                             -> undefined : on conserve celle d'avant.
// L'image est PARTAGÉE entre toutes les lignes du même dossier parent (tous
// users) : une modification se propage à TOUS les enfants du dossier (cf.
// propagateParentImage, même pattern que syncArtistEntity des disques).
// ------------------------------------------------------------

/** Détermine l'image du DOSSIER PARENT (sémantique identique à resolveMovieCover). */
async function resolveParentImage(req, existingImage = null) {
  const file = uploadedFileOf(req, 'parentImage');
  if (file) {
    // Multer route vers uploads/movies/ (le champ « parentImage » n'a pas de
    // destination dédiée — même volume que les couvertures films & séries).
    // ⚙ CONVERSION WEBP : même pipeline que la couverture (qualité 85, max
    // 1000×1000 px) — seul le format compressé reste sur le volume.
    file.path = await convertFileToWebP(file.path, { sharpen: resolveSharpenOption(req.body.sharpen) });
    const rel = path.relative(env.uploadDir, file.path).split(path.sep).join('/');
    return rel ? `/uploads/${rel}` : `/uploads/${MOVIES_UPLOAD_SUBDIR}/${path.basename(file.path)}`;
  }
  const remoteUrl = normalizeStoredCoverPath(req.body.parentRemoteUrl);
  if (!remoteUrl) {
    return undefined; // pas de nouvelle image demandée
  }
  if (/^https?:\/\//i.test(remoteUrl)) {
    try {
      const { downloadCoverImageToDir } = require('../utils/musicBrainzClient');
      const localPath = await downloadCoverImageToDir(remoteUrl, MOVIES_UPLOAD_SUBDIR, '.jpg');
      console.log(`[films] Image du dossier parent téléchargée localement : ${localPath}`);
      return localPath;
    } catch (err) {
      console.warn(`[films] Téléchargement de l'image du dossier parent impossible (${err.message}) : repli sur l'URL distante ${remoteUrl}`);
      return remoteUrl;
    }
  }
  // Chemin LOCAL : exploité uniquement s'il EST l'image courante ; toute autre
  // valeur locale (repli générique poussé avec un état obsolète) -> null.
  return remoteUrl === normalizeStoredCoverPath(existingImage || null) ? undefined : null;
}

/**
 * AUTO-IMPORT de l'image du dossier parent pour une SÉRIE (règle métier : les
 * séries sont regroupées AUTOMATIQUEMENT, image importée automatiquement si
 * disponible — même pattern que l'auto-récupération des images de série BD).
 * Source : affiche TMDb de la fiche (tmdb_id) téléchargée localement. Non
 * bloquant : toute panne (TMDb non configurée, id absent, téléchargement
 * impossible…) est absorbée — le dossier retombe sur l'emblème par défaut
 * img/no_group.jpg à l'affichage.
 */
async function autoFetchParentImage(entryType, tmdbId) {
  if (entryType !== 'series' || !tmdbId) return null;
  try {
    const tmdb = require('../utils/tmdbClient');
    if (!tmdb.isConfigured()) return null;
    const details = await tmdb.getTvDetails(tmdbId);
    const poster = details && details.cover_url;
    if (!poster) return null;
    const { downloadCoverImageToDir } = require('../utils/musicBrainzClient');
    const localPath = await downloadCoverImageToDir(poster, MOVIES_UPLOAD_SUBDIR, '.jpg');
    console.log(`[films] Image du dossier parent importée automatiquement (TMDb) : ${localPath}`);
    return localPath;
  } catch (err) {
    console.warn(`[films] Auto-import de l'image du dossier parent impossible (${err.message}) : repli sur l'emblème par défaut.`);
    return null;
  }
}

/**
 * Propage l'image du DOSSIER PARENT à TOUTES les lignes partageant le même
 * parent_name (tous users) — même pattern que syncArtistEntity des disques :
 * l'image est GLOBALE au dossier, une modification redéfinit LA PHOTO DU
 * DOSSIER pour toute la base. La ligne courante (insérée / mise à jour AVANT
 * cet appel) est couverte par le même UPDATE (réécriture idempotente). Les
 * anciens fichiers LOCAUX devenus orphelins sont retirés du volume seulement
 * si plus AUCUNE ligne ne les référence (orphan check complet).
 */
async function propagateParentImage(parentName, parentImage) {
  const name = String(parentName || '').trim();
  if (!name || !parentImage) return;
  const oldFiles = await query(
    `SELECT DISTINCT parent_image AS img FROM movies_series
     WHERE parent_image ~ '^/uploads/' AND btrim(parent_name) = $1`,
    [name]
  );
  await query(
    'UPDATE movies_series SET parent_image = $2 WHERE btrim(parent_name) = $1',
    [name, parentImage]
  );
  for (const r of oldFiles.rows) {
    if (!r.img || r.img === parentImage) continue;
    await deleteOrphanedUpload(r.img, 'movies_series', 'parent_image');
  }
}

/**
 * SUPPRESSION de l'image du DOSSIER PARENT pour TOUTES les lignes partageant le
 * même parent_name (tous users) — même sémantique GLOBALE que syncArtistEntity :
 * l'image appartient au dossier, pas à une ligne ; la retirer la retire pour
 * tout le dossier. Les anciens fichiers LOCAUX devenus orphelins sont retirés du
 * volume seulement si plus AUCUNE ligne ne les référence (orphan check complet).
 */
async function clearParentImageGlobally(parentName) {
  const name = String(parentName || '').trim();
  if (!name) return;
  const oldFiles = await query(
    `SELECT DISTINCT parent_image AS img FROM movies_series
     WHERE parent_image ~ '^/uploads/' AND btrim(parent_name) = $1`,
    [name]
  );
  await query(
    'UPDATE movies_series SET parent_image = NULL WHERE btrim(parent_name) = $1',
    [name]
  );
  for (const r of oldFiles.rows) {
    if (!r.img) continue;
    await deleteOrphanedUpload(r.img, 'movies_series', 'parent_image');
  }
}

/**
 * Nettoyage des anciens fichiers LOCAUX d'un dossier parent après un
 * changement d'image ou de nom de dossier : un fichier n'est retiré du volume
 * que si plus AUCUNE ligne ne le référence (orphan check complet). Non bloquant.
 */
async function cleanupParentImageOrphans(parentName, currentImage) {
  const name = String(parentName || '').trim();
  if (!name) return;
  try {
    const oldFiles = await query(
      `SELECT DISTINCT parent_image AS img FROM movies_series
       WHERE parent_image ~ '^/uploads/' AND btrim(parent_name) = $1`,
      [name]
    );
    for (const r of oldFiles.rows) {
      if (!r.img || r.img === currentImage) continue;
      await deleteOrphanedUpload(r.img, 'movies_series', 'parent_image');
    }
  } catch (err) {
    console.warn(`[films] Orphan check image du dossier parent impossible (${name}) :`, err.message);
  }
}

/**
 * Supprime le fichier local de couverture s'il existe.
 * Gère les chemins "/uploads/movies/<fichier>" (nouveaux) et les anciens
 * "/uploads/<fichier>" stockés avant le sous-dossier "movies/". Délégation au
 * service GÉNÉRIQUE de nettoyage (imageCleanupService.deleteLocalUploadFile,
 * legacySubdir « movies ») — même sémantique que pour les autres entités.
 */
function removeLocalCover(coverUrl) {
  const raw = normalizeStoredCoverPath(coverUrl);
  if (!isLocalMoviePath(raw) && !(typeof raw === 'string' && raw.startsWith('/uploads/'))) return;
  deleteLocalUploadFile(raw, MOVIES_UPLOAD_SUBDIR);
}

/**
 * Valeurs distinctes + triées d'une colonne de la collection courante
 * (menus déroulants du formulaire « Ajouter / modifier un film ou série »).
 */
async function distinctValuesOf(column, userId, entryType = null) {
  let sql = `SELECT DISTINCT btrim(${column}) AS value FROM movies_series WHERE user_id = $1 AND ${column} IS NOT NULL AND btrim(${column}) <> ''`;
  const params = [userId];
  if (entryType) {
    params.push(entryType);
    sql += ` AND entry_type = $${params.length}`;
  }
  const { rows } = await query(sql, params);
  return rows.map((r) => r.value).sort((a, b) => a.localeCompare(b, 'fr'));
}

// ------------------------------------------------------------
// GET /api/movies — collection films & séries de l'utilisateur courant
// ?q= recherche sur titre, titre original, réalisateur/créateur, genre,
//     identifiants externes (IMDB / TMDB / TVmaze)
// ?type= filtre par type d'entrée ('movie' | 'series')
// ------------------------------------------------------------
async function listMyMovies(req, res, next) {
  try {
    const q = String(req.query.q || '').trim();
    const type = String(req.query.type || '').trim().toLowerCase();
    let sql = 'SELECT * FROM movies_series WHERE user_id = $1';
    const params = [req.user.id];
    if (ENTRY_TYPES.includes(type)) {
      params.push(type);
      sql += ` AND entry_type = $${params.length}`;
    }
    if (q) {
      params.push(`%${q}%`);
      sql += ` AND (title ILIKE $${params.length} OR original_title ILIKE $${params.length}
                      OR director_or_creator ILIKE $${params.length}
                      OR genre ILIKE $${params.length}
                      OR imdb_id ILIKE $${params.length}
                      OR tmdb_id ILIKE $${params.length}
                      OR tvmaze_id ILIKE $${params.length})`;
    }
    sql += ' ORDER BY created_at DESC';
    const { rows } = await query(sql, params);
    return res.json({ movies: rows.map(toMovieSeriesDto), total: rows.length });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// GET /api/movies/user/:userId — collection films & séries d'un UTILISATEUR
// DONNÉ. Propriétaire ou admin uniquement (l'admin gère toutes les
// collections), ou destinataire d'un partage de bibliothèque « movies ».
// ------------------------------------------------------------
async function listMoviesByUser(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    // Accès : propriétaire / admin (canEditItem) OU destinataire d'un partage
    // de bibliothèque « movies » (accès en consultation, cf. library_shares).
    if (!canEditItem(req.user, userId) && !(await canConsult(req.user, userId, 'movies'))) {
      return res.status(403).json({ error: 'Accès réservé au propriétaire, à un administrateur ou à un utilisateur autorisé en consultation.' });
    }
    const q = String(req.query.q || '').trim();
    const type = String(req.query.type || '').trim().toLowerCase();
    let sql = 'SELECT * FROM movies_series WHERE user_id = $1';
    const params = [userId];
    if (ENTRY_TYPES.includes(type)) {
      params.push(type);
      sql += ` AND entry_type = $${params.length}`;
    }
    if (q) {
      params.push(`%${q}%`);
      sql += ` AND (title ILIKE $${params.length} OR original_title ILIKE $${params.length}
                      OR director_or_creator ILIKE $${params.length}
                      OR genre ILIKE $${params.length}
                      OR imdb_id ILIKE $${params.length}
                      OR tmdb_id ILIKE $${params.length}
                      OR tvmaze_id ILIKE $${params.length})`;
    }
    sql += ' ORDER BY created_at DESC';
    const { rows } = await query(sql, params);
    const { rows: ownerRows } = await query(
      'SELECT id, login, first_name, last_name FROM users WHERE id = $1',
      [userId]
    );
    const owner = ownerRows[0] || { id: userId, login: '—', firstName: '', lastName: '' };
    return res.json({
      movies: rows.map(toMovieSeriesDto),
      total: rows.length,
      owner: {
        id: owner.id,
        login: owner.login,
        firstName: owner.firstName,
        lastName: owner.lastName,
      },
    });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// GET /api/movies/public/user/:userId — films & séries d'une collection
// publique (visible uniquement si l'utilisateur a activé la visibilité
// publique ET le partage granulaire share_movies)
// ------------------------------------------------------------
async function listPublicMoviesByUser(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    const { rows } = await query(
      'SELECT id, first_name, last_name, is_public, share_movies FROM users WHERE id = $1',
      [userId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Utilisateur introuvable.' });
    }
    if (!rows[0].is_public) {
      return res.status(403).json({ error: 'Cette collection est privée.' });
    }
    // Partage granulaire : l'utilisateur peut partager ses disques / BD ET
    // masquer ses films & séries — la page publique ne doit alors renvoyer
    // qu'un [] neutre (les appels se font en parallèle sans savoir ce que
    // chaque user partage).
    if (rows[0].share_movies === false) {
      return res.json({
        owner: { firstName: rows[0].first_name, lastName: rows[0].last_name },
        movies: [],
        total: 0,
      });
    }

    const result = await query(
      'SELECT * FROM movies_series WHERE user_id = $1 ORDER BY created_at DESC',
      [userId]
    );
    return res.json({
      owner: { firstName: rows[0].first_name, lastName: rows[0].last_name },
      movies: result.rows.map(toMovieSeriesDto),
      total: result.rows.length,
    });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// GET /api/movies/suggestions — valeurs dédupliquées + triées des menus
// déroulants du formulaire (réalisateurs/créateurs, genres, formats,
// collections, statuts, états) déjà présents dans la collection courante.
// Les réalisateurs sont bornés aux entrées 'movie' et les créateurs aux
// entrées 'series' (même colonne director_or_creator, sémantique différente
// selon le type). DOIT rester déclaré AVANT « /:id » (cf. routes).
// ------------------------------------------------------------
async function listMovieSuggestions(req, res, next) {
  try {
    const [directors, creators, genres, formats, collections, statuses, conditions, parentFolders] = await Promise.all([
      distinctValuesOf('director_or_creator', req.user.id, 'movie'),
      distinctValuesOf('director_or_creator', req.user.id, 'series'),
      distinctValuesOf('genre', req.user.id),
      distinctValuesOf('format', req.user.id),
      distinctValuesOf('collection', req.user.id),
      distinctValuesOf('status', req.user.id),
      distinctValuesOf('condition', req.user.id),
      // DOSSIERS PARENTS existants de CETTE bibliothèque (movies_series) :
      // alimentent le menu déroulant saisissable « Nom du dossier parent » —
      // cloisonnement strict par bibliothèque (jamais d'autres tables). Pas de
      // filtre entry_type : le regroupement est par NOM de dossier uniquement
      // (cf. groupMoviesByParent) — un film « Suite… » OUI peut rejoindre un
      // dossier de série (dossier = titre de la série, parent_name forcé).
      distinctValuesOf('parent_name', req.user.id),
    ]);
    return res.json({
      directors,
      creators,
      genres,
      formats,
      collections,
      statuses,
      conditions,
      parentFolders,
    });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// GET /api/movies/:id — détail d'un film / série (propriétaire ou admin)
// ------------------------------------------------------------
async function getMovie(req, res, next) {
  try {
    const id = Number(req.params.id);
    // Récupération par id d'abord (sans filtre propriétaire) : le contrôle
    // d'accès est ensuite explicite — un DESTINATAIRE d'un partage « movies »
    // doit pouvoir ouvrir l'élément d'un autre utilisateur (accès en
    // consultation).
    const { rows } = await query('SELECT * FROM movies_series WHERE id = $1', [id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Film / série introuvable.' });
    }
    // Lecture : propriétaire / admin OU destinataire d'un partage « movies »
    // (accès en consultation). L'écriture (PUT/DELETE) reste réservée au
    // propriétaire / admin (canEditItem).
    if (!canEditItem(req.user, rows[0].user_id) && !(await canConsult(req.user, rows[0].user_id, 'movies'))) {
      return res.status(403).json({ error: 'Seul le propriétaire, un administrateur ou un utilisateur autorisé en consultation peut consulter cet élément.' });
    }
    return res.json({ movie: toMovieSeriesDto(rows[0]) });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// POST /api/movies — création (couverture en multipart ou URL distante)
// ------------------------------------------------------------
async function createMovie(req, res, next) {
  try {
    const { error, values } = cleanMovieSeries(req.body);
    if (error) {
      // Échec de validation AVANT toute écriture : les fichiers uploadés sont
      // retirés du volume (jamais d'orphelin).
      uploadedFilesOf(req).forEach((f) => {
        if (f && f.path) { try { fs.rmSync(f.path, { force: true }); } catch {} }
      });
      return res.status(400).json({ error });
    }

    // undefined (pas de champ couverture) devient null : colonne nullable,
    // jamais un paramètre SQL indéfini. Dimensions natives + basse résolution
    // remises via l'objet metaOut (exposées dans la réponse API — alerte non
    // bloquante front).
    const coverMeta = {};
    let coverUrl = (await resolveMovieCover(req, null, coverMeta)) ?? null;
    // Repli PROPRE : aucune couverture trouvée/fournie -> emblème local par
    // défaut img/no_movie.jpg (servi statiquement par le front, même mécanisme
    // que img/no_group.jpg des disques / img/no_title.jpg de la BD). Le chemin
    // est stocké en base (colonne nullable) — jamais un simple placeholder CSS.
    if (!coverUrl) coverUrl = '/img/no_movie.jpg';
    console.log(`[films] Création « ${values.title} » — couverture stockée : ${coverUrl || '(aucune)'}`);

    // ------------------------------------------------------------
    // REGROUPEMENT PARENT / ENFANT (même hiérarchie que disques-sous-artiste
    // et tomes-sous-série BD, mais par NOM de dossier porté sur la ligne) :
    //   - FILM « Suite… » OUI  -> enfant du dossier parent_name (saisi) ;
    //   - FILM « Suite… » NON  -> film autonome (pas de dossier parent) ;
    //   - SÉRIE                -> regroupée AUTOMATIQUEMENT : pas de drapeau,
    //     le dossier parent est le TITRE de la série si aucun nom n'est fourni.
    // L'image du dossier parent : upload manuel « parentImage » / URL distante,
    // sinon AUTO-IMPORT TMDb pour les séries (affiche de la fiche), sinon NULL
    // (repli propre img/no_group.jpg à l'affichage).
    // ------------------------------------------------------------
    const isSeries = values.entryType === 'series';
    const isSuite = isSeries ? true : values.isSuite;
    let parentName = null;
    if (isSuite) {
      parentName = values.parentName || (isSeries ? values.title : null);
    }
    let parentImage = null;
    if (parentName) {
      const resolved = await resolveParentImage(req, null);
      if (resolved !== undefined) {
        parentImage = resolved ?? null;
      } else if (isSeries) {
        // SÉRIE sans image fournie : AUTO-IMPORT de l'affiche TMDb (non bloquant).
        parentImage = await autoFetchParentImage(values.entryType, values.tmdbId);
      }
    }

    // ⚠ added_date : NOT NULL DEFAULT CURRENT_DATE. Un paramètre NULL envoyé
    // EXPLICITEMENT l'emporte sur le DEFAULT de la colonne -> « null value in
    // column "added_date" violates not-null constraint ». On applique donc la
    // COALESCE dans le SQL lui-même : valeur fournie -> conservée, sinon
    // CURRENT_DATE.
    const { rows } = await query(
      `INSERT INTO movies_series (user_id, cover_url, entry_type, title,
                                  original_title, director_or_creator,
                                  release_year, runtime_minutes, seasons_count,
                                  genre, format, collection, status, condition,
                                  imdb_id, tmdb_id, tvmaze_id, source,
                                  external_id, notes, added_date,
                                  is_suite, parent_name, parent_image, episodes_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
               $15, $16, $17, $18, $19, $20, COALESCE($21, CURRENT_DATE),
               $22, $23, $24, $25)
       RETURNING *`,
      [
        req.user.id,
        coverUrl,
        values.entryType,
        values.title,
        values.originalTitle,
        values.directorOrCreator,
        values.releaseYear,
        values.runtimeMinutes,
        values.seasonsCount,
        values.genre,
        values.format,
        values.collection,
        values.status,
        values.condition,
        values.imdbId,
        values.tmdbId,
        values.tvmazeId,
        values.source,
        values.externalId,
        values.notes,
        // « Date d'ajout » : null si le formulaire n'en fournit pas ->
        // la colonne prend CURRENT_DATE (défaut d'aujourd'hui).
        values.addedDate || null,
        isSuite,
        parentName,
        parentImage,
        values.episodesCount,
      ]
    );
    // Propagation de l'image du dossier parent à TOUS les enfants du même
    // dossier (tous users) — même pattern que syncArtistEntity des disques.
    if (parentName && parentImage) {
      await propagateParentImage(parentName, parentImage);
    }
    // Dimensions natives + basse résolution de la couverture stockée.
    return res.status(201).json({
      movie: toMovieSeriesDto(rows[0]),
      imageQuality: { width: coverMeta.width ?? null, height: coverMeta.height ?? null, isLowRes: Boolean(coverMeta.isLowRes) },
    });
  } catch (err) {
    // Nettoie les fichiers téléversés si l'insertion échoue.
    uploadedFilesOf(req).forEach((f) => {
      if (f && f.path) { try { fs.rmSync(f.path, { force: true }); } catch {} }
    });
    return next(err);
  }
}

// ------------------------------------------------------------
// PUT /api/movies/:id — modification (couverture remplaçable)
// ------------------------------------------------------------
async function updateMovie(req, res, next) {
  try {
    const id = Number(req.params.id);
    let checkSql = 'SELECT * FROM movies_series WHERE id = $1';
    const checkParams = [id];
    if (req.user.role !== 'admin') {
      checkSql += ' AND user_id = $2';
      checkParams.push(req.user.id);
    }
    const { rows } = await query(checkSql, checkParams);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Film / série introuvable.' });
    }
    const existing = rows[0];

    const { error, values } = cleanMovieSeries({
      ...req.body,
      title: req.body.title || existing.title,
      entry_type: req.body.entry_type ?? req.body.entryType ?? existing.entry_type,
    });
    if (error) return res.status(400).json({ error });

    // ------------------------------------------------------------
    // SUPPRESSION EXPLICITE de la couverture (bouton « Retirer le fichier » du
    // formulaire « Modifier le film / la série ») — drapeau booléen envoyé
    // par le frontend (FormData ou JSON, "true"/true) : PRIME sur toute autre
    // donnée de la requête (fichier « cover », URL distante, chemin local
    // repassé tel quel) : sans cette garde, le COALESCE de l'UPDATE ci-dessous
    // — ou le repli « conserve l'image courante » via coverRemoteUrl —
    // réexposerait l'image que l'utilisateur vient de retirer.
    // ------------------------------------------------------------
    const wantRemoveCover = asBoolean(req.body.remove_cover ?? req.body.removeCover);

    let coverUrl = existing.cover_url;
    // Dimensions natives + basse résolution de la NOUVELLE couverture (remises
    // par resolveMovieCover via l'objet metaOut ; null si aucune nouvelle
    // couverture — l'ancienne est conservée).
    const coverMeta = {};
    if (wantRemoveCover) {
      // SUPPRESSION EXPLICITE de la couverture : NULL forcé sur cover_url.
      // Un fichier « cover » fourni malgré le drapeau est retiré du volume,
      // et l'ancienne jaquette locale est nettoyée (chemin par ligne — jamais
      // partagé avec une autre ligne).
      const upFiles = uploadedFilesOf(req);
      const rejectedCover = upFiles.find((f) => f.fieldname === 'cover');
      if (rejectedCover) {
        try { fs.rmSync(rejectedCover.path, { force: true }); } catch {}
      }
      if (existing.cover_url) removeLocalCover(existing.cover_url);
      coverUrl = null;
    } else {
      const newCover = await resolveMovieCover(req, existing.cover_url, coverMeta);
      if (newCover !== undefined) {
        // Nouvelle couverture demandée (upload multipart, URL distante — dont
        // le repli PROPRE sur l'URL distante elle-même si le téléchargement
        // local a échoué). newCover vaut le chemin stocké final
        // ("/uploads/movies/…" ou une URL distante http(s)) ; null uniquement
        // pour un chemin local inconnu, auquel cas on conserve la couverture
        // existante.
        if (newCover === null && existing.cover_url) {
          coverUrl = existing.cover_url;
        } else {
          coverUrl = newCover ?? null;
          // Supprime l'ancienne couverture LOCALE si le nouveau chemin stocké
          // diffère (chaque upload / téléchargement génère un nom aléatoire).
          // Une URL distante en repli ne possède aucun fichier local : rien à
          // retirer, mais l'ancienne jaquette locale devient orpheline — on la
          // nettoie (jamais partagée avec une autre ligne).
          if (coverUrl !== existing.cover_url) {
            removeLocalCover(existing.cover_url);
          }
        }
      }
    }

    // ------------------------------------------------------------
    // REGROUPEMENT PARENT / ENFANT (même hiérarchie que disques-sous-artiste
    // et tomes-sous-série BD, mais par NOM de dossier porté sur la ligne) :
    //   - FILM « Suite… » OUI  -> enfant du dossier parent_name (saisi) ;
    //   - FILM « Suite… » NON  -> film autonome (pas de dossier parent) ;
    //   - SÉRIE                -> regroupée AUTOMATIQUEMENT : pas de drapeau,
    //     le dossier parent est le TITRE de la série si aucun nom n'est fourni.
    // L'image du dossier parent : upload manuel « parentImage » / URL distante,
    // sinon AUTO-IMPORT TMDb pour les séries (affiche de la fiche), sinon NULL
    // (repli propre img/no_group.jpg à l'affichage). SUPPRESSION EXPLICITE via
    // le drapeau « remove_parent_image » (PRIME sur toute autre donnée).
    // ------------------------------------------------------------
    const isSeries = values.entryType === 'series';
    const isSuite = isSeries ? true : values.isSuite;
    let parentName = null;
    if (isSuite) {
      parentName = values.parentName || (isSeries ? values.title : null);
    }
    // Le dossier change de nom (ou disparaît) : l'ancien dossier est nettoyé.
    const oldParentName = String(existing.parent_name || '').trim();
    if (oldParentName && (!parentName || parentName !== oldParentName)) {
      await cleanupParentImageOrphans(oldParentName, null);
    }

    const wantRemoveParentImage = asBoolean(req.body.remove_parent_image ?? req.body.removeParentImage);
    let parentImage = existing.parent_image || null;
    if (parentName) {
      if (wantRemoveParentImage) {
        // SUPPRESSION EXPLICITE de l'image du dossier : NULL forcé pour TOUTES
        // les lignes du dossier (image GLOBALE — même sémantique que la photo
        // d'artiste). Un fichier « parentImage » fourni malgré le drapeau est
        // retiré du volume.
        const rejectedParent = uploadedFilesOf(req).find((f) => f.fieldname === 'parentImage');
        if (rejectedParent) {
          try { fs.rmSync(rejectedParent.path, { force: true }); } catch {}
        }
        parentImage = null;
        await clearParentImageGlobally(parentName);
      } else {
        const resolved = await resolveParentImage(req, existing.parent_image || null);
        if (resolved !== undefined) {
          parentImage = resolved ?? null;
          if (parentImage && parentImage !== existing.parent_image) {
            // Nouvelle image du dossier : propagation à TOUS les enfants du
            // même dossier (tous users) — même pattern que syncArtistEntity.
            await propagateParentImage(parentName, parentImage);
          }
        } else if (isSeries && !existing.parent_image) {
          // SÉRIE sans image : AUTO-IMPORT de l'affiche TMDb (non bloquant).
          const auto = await autoFetchParentImage(values.entryType, values.tmdbId);
          if (auto) {
            parentImage = auto;
            await propagateParentImage(parentName, auto);
          }
        }
      }
    } else if (existing.parent_image && oldParentName) {
      // Le film redevient autonome (pas de dossier) : nettoyage orphelin de
      // l'ancien dossier (l'image reste sur les autres enfants s'il y en a).
      await cleanupParentImageOrphans(oldParentName, null);
    }

    const updated = await query(
      `UPDATE movies_series SET cover_url=$1, entry_type=$2, title=$3,
                                original_title=$4, director_or_creator=$5,
                                release_year=$6, runtime_minutes=$7,
                                seasons_count=$8, genre=$9, format=$10,
                                collection=$11, status=$12, condition=$13,
                                imdb_id=$14, tmdb_id=$15, tvmaze_id=$16,
                                source=$17, external_id=$18, notes=$19,
                                added_date=COALESCE($20, added_date),
                                is_suite=$21, parent_name=$22, parent_image=$23, episodes_count=$24
         WHERE id=$25 RETURNING *`,
      [
        coverUrl,
        values.entryType,
        values.title,
        values.originalTitle,
        values.directorOrCreator,
        values.releaseYear,
        values.runtimeMinutes,
        values.seasonsCount,
        values.genre,
        // « Format » / « Collection » / « Statut » / « État » : écrits
        // EXPLICITEMENT (pas de COALESCE) — le menu vide (placeholder) DOIT
        // pouvoir remettre la colonne à NULL.
        values.format,
        values.collection,
        values.status,
        values.condition,
        // Identifiants externes : écrits EXPLICITEMENT (le champ vide DOIT
        // pouvoir remettre la colonne à NULL).
        values.imdbId,
        values.tmdbId,
        values.tvmazeId,
        values.source,
        values.externalId,
        values.notes,
        // « Date d'ajout » : null -> on conserve la date existante en base.
        values.addedDate || null,
        isSuite,
        parentName,
        parentImage,
        values.episodesCount,
        id,
      ]
    );

    // Dimensions natives + basse résolution de la NOUVELLE couverture (null si
    // aucune nouvelle couverture n'a été fournie — l'ancienne est conservée ;
    // aussi null pour un repli URL distante dont les dimensions ne sont pas
    // mesurées localement).
    const imageQuality = coverUrl && String(coverUrl) !== String(existing.cover_url || '')
      && coverMeta.width != null && coverMeta.height != null
      ? { width: coverMeta.width, height: coverMeta.height, isLowRes: Boolean(coverMeta.isLowRes) }
      : null;
    return res.json({ movie: toMovieSeriesDto(updated.rows[0]), imageQuality });
  } catch (err) {
    uploadedFilesOf(req).forEach((f) => {
      if (f && f.path) { try { fs.rmSync(f.path, { force: true }); } catch {} }
    });
    return next(err);
  }
}

// ------------------------------------------------------------
// DELETE /api/movies/:id — suppression + nettoyage de la couverture locale
// ------------------------------------------------------------
async function deleteMovie(req, res, next) {
  try {
    const id = Number(req.params.id);
    let checkSql = 'SELECT * FROM movies_series WHERE id = $1';
    const checkParams = [id];
    if (req.user.role !== 'admin') {
      checkSql += ' AND user_id = $2';
      checkParams.push(req.user.id);
    }
    const { rows } = await query(checkSql, checkParams);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Film / série introuvable.' });
    }

    const movie = rows[0];
    await query('DELETE FROM movies_series WHERE id = $1', [id]);
    // Normalise d'abord : les lignes legacy ("//movies/…" sans préfixe)
    // restent reconnues comme fichiers locaux et sont nettoyées.
    const storedCover = normalizeStoredCoverPath(movie.cover_url);
    if (isLocalMoviePath(storedCover) || (typeof storedCover === 'string' && storedCover.startsWith('/uploads/'))) {
      removeLocalCover(storedCover);
    }
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listMyMovies,
  listMoviesByUser,
  listPublicMoviesByUser,
  listMovieSuggestions,
  getMovie,
  createMovie,
  updateMovie,
  deleteMovie,
  toMovieSeriesDto,
};
