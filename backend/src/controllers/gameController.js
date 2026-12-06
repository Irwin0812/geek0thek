/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// BIBLIOTHÈQUE JEUX VIDÉO (table `video_games`) — même pattern que les
 // modules disques (vinyls) et BD (comics) :
 //   - couvertures stockées LOCALEMENT dans <uploads>/games/ (upload multipart
 //     champ « cover » OU URL distante téléchargée, conversion WebP incluse) ;
 //   - date d'ajout métier `added_date` (défaut = jour de la création) ;
 //   - suggestions (menus déroulants du formulaire) : valeurs dédupliquées +
 //     triées des plateformes / genres / développeurs / éditeurs / collections
 //     déjà présents dans la collection courante ;
 //   - partage granulaire public via users.share_video_games (vue public_games).
 // ------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const env = require('../config/env');
const { query } = require('../config/db');
const { canEditItem, canConsult } = require('../middlewares/auth');
const { convertFileToWebP, imageQualityInfoFromFile, resolveSharpenOption } = require('../utils/imageProcessor');
// Service GÉNÉRIQUE de nettoyage des fichiers d'image uploadés (suppression
// physique + orphan check) — partagé par toutes les entités (BD, vinyle,
// artiste, avatar, futures collections).
// deleteOrphanedUpload : image du DOSSIER PARENT partagée entre TOUS les jeux
// du même dossier (tous users) — un fichier n'est retiré du volume que si plus
// AUCUNE ligne ne le référence.
const { deleteLocalUploadFile, deleteOrphanedUpload } = require('../utils/imageCleanupService');

// Sous-dossier des couvertures de jeux vidéo dans le volume de uploads.
const GAMES_UPLOAD_SUBDIR = 'games';

/** Chemin local « /uploads/games/<fichier> » (couverture d'un jeu). */
function isLocalGamePath(value) {
  return (
    typeof value === 'string' &&
    value.startsWith(`/uploads/${GAMES_UPLOAD_SUBDIR}/`)
  );
}

/**
 * Normalise un chemin de couverture stocké en base.
 * Répare les formats legacy écrits par d'anciennes versions :
 *  - "/games/<fichier>" -> "/uploads/games/<fichier>" ;
 *  - une URL complète servie par ce site (http://…/uploads/games/…)
 *    -> chemin local.
 * Les chemins déjà valides et les vraies URL distantes sont inchangés.
 */
function normalizeStoredCoverPath(value) {
  const raw = String(value || '').trim();
  if (/^https?:\/\//i.test(raw)) {
    // URL complète servie PAR CE SITE (http://…/uploads/games/…) : on ne garde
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
  // Emblème par défaut local (img/no_jv.jpg) : servie statiquement par le front
  // (dist/img), JAMAIS stockée dans le volume de uploads — on la conserve telle
  // quelle (le repli legacy ci-dessous la tronquerait en "/uploads/img/…").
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
 * « Date d'ajout » envoyée par le frontend (input type="date") :
 * extrait le AAAA-MM-JJ strict, tolère une date ISO complète.
 * Renvoie null si absente / invalide (le créant applique alors défaut = aujourd'hui).
 */
function parseAddedDate(value) {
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
 * Classification PEGI envoyée par le frontend (menu déroulant 3/7/12/16/18,
 * vide = « non classé ») : valeur connue conservée, toute autre -> null.
 */
const PEGI_VALUES = [3, 7, 12, 16, 18];
function parsePegi(value) {
  const n = Number.parseInt(String(value ?? '').trim(), 10);
  return PEGI_VALUES.includes(n) ? n : null;
}

/**
 * Identifiant numérique externe (Steam AppID / IGDB id) : entier positif
 * conservé, toute autre valeur -> null.
 */
function parseExternalId(value) {
  const n = Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Passage de la ligne SQL (snake_case) au DTO consommé par le frontend.
 * Exporté tel quel : le registre dashboard (MEDIA_SOURCES, clé « videoGames »)
 * s'y branche directement (cf. controllers/dashboardController.js).
 */
function toVideoGameDto(row) {
  return {
    id: row.id,
    userId: row.user_id,
    // Normalise les chemins legacy pour que l'image soit servie par le volume
    // statique /uploads.
    coverUrl: normalizeStoredCoverPath(row.cover_url),
    title: row.title,
    platform: row.platform || null,
    developer: row.developer || null,
    publisher: row.publisher || null,
    releaseYear: row.release_year != null ? Number(row.release_year) : null,
    genre: row.genre || null,
    // « Format » / « Collection » : clés normalisées indépendantes de la
    // langue (null si menu vide) — le frontend traduit l'affichage.
    format: row.format || null,
    collection: row.collection || null,
    status: row.status || null,
    condition: row.condition || null,
    pegi: row.pegi != null ? Number(row.pegi) : null,
    source: row.source || null,
    externalId: row.external_id || null,
    steamAppid: row.steam_appid != null ? Number(row.steam_appid) : null,
    igdbId: row.igdb_id != null ? Number(row.igdb_id) : null,
    // Code-barres (EAN/UPC) du jeu physique (recherche / import par scan).
    barcode: row.barcode || null,
    notes: row.notes || null,
    // Date d'ajout à la collection (DATE métier, jamais l'horodatage technique).
    addedDate: row.added_date,
    createdAt: row.created_at,
    // ------------------------------------------------------------
    // REGROUPEMENT PARENT / ENFANT (dossier parent — même hiérarchie que
    // films-sous-dossier, disques-sous-artiste et tomes-sous-série BD) :
    //   - isSuite     : « Suite… » OUI/NON (NON = jeu autonome, pas de dossier).
    //   - parentName  : nom du DOSSIER PARENT (clé de regroupement niveau 1).
    //   - parentImage : image / logo du DOSSIER PARENT (upload manuel ;
    //                   null -> repli propre img/no_jv.jpg).
    // ------------------------------------------------------------
    isSuite: Boolean(row.is_suite),
    parentName: row.parent_name || null,
    parentImage: row.parent_image || null,
  };
}

/**
 * Valide les champs d'un jeu. Retourne { error } ou { values }.
 */
function cleanGame(body) {
  const title = String(body.title || '').trim();
  if (!title) {
    return { error: 'Le champ Titre est obligatoire.' };
  }
  const values = {
    title,
    platform: body.platform ? String(body.platform).trim() : null,
    developer: body.developer ? String(body.developer).trim() : null,
    publisher: body.publisher ? String(body.publisher).trim() : null,
    releaseYear: parseReleaseYear(body.release_year ?? body.releaseYear),
    genre: body.genre ? String(body.genre).trim() : null,
    format: body.format ? String(body.format).trim() : null,
    collection: body.collection ? String(body.collection).trim() : null,
    status: body.status ? String(body.status).trim() : null,
    condition: body.condition ? String(body.condition).trim() : null,
    pegi: parsePegi(body.pegi),
    source: body.source ? String(body.source).trim() : null,
    externalId: body.external_id || body.externalId ? String(body.external_id || body.externalId).trim() : null,
    steamAppid: parseExternalId(body.steam_appid ?? body.steamAppid),
    igdbId: parseExternalId(body.igdb_id ?? body.igdbId),
    // Code-barres (EAN/UPC) du jeu physique : chiffres uniquement (8 à 14
    // attendus, même règle que le lookup disques) ; toute autre valeur -> null.
    barcode: (() => {
      const digits = String(body.barcode ?? '').replace(/[^0-9]/g, '');
      return /^\d{8,14}$/.test(digits) ? digits : null;
    })(),
    notes: body.notes ? String(body.notes).trim() : null,
    // « Date d'ajout » (AAAA-MM-JJ) : null -> le SQL insère CURRENT_DATE.
    addedDate: parseAddedDate(body.added_date || body.addedDate),
    // ------------------------------------------------------------
    // REGROUPEMENT PARENT / ENFANT (dossier parent — même hiérarchie que
    // films-sous-dossier, disques-sous-artiste et tomes-sous-série BD) :
    //   - isSuite    : « Suite… » OUI/NON (NON = jeu autonome, pas de dossier
    //                  parent ; OUI = enfant du dossier parent_name).
    //   - parentName : nom du DOSSIER PARENT (clé de regroupement niveau 1).
    // ------------------------------------------------------------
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
 * renvoie donc [] et le fichier uploadé serait ignoré. Les formes
 * ArrayBuffer / ArrayBufferLegacy sont tolérées par sécurité.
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
 * Détermine la couverture du JEU :
 * - fichier téléversé (field "cover")        -> /uploads/games/<fichier>
 * - field "coverRemoteUrl" (http...)         -> téléchargement et stockage local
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
 *   - chemin "/uploads/games/<fichier>" (nouvelle couverture)
 *   - null       (aucune couverture — création sans couverture, ou échec
 *                 du téléchargement d'une URL distante)
 *   - undefined  (aucune modification demandée : on garde celle d'avant)
 * @param {object} [metaOut] objet optionnel rempli avec `{ width, height,
 *   isLowRes }` (dimensions natives de la NOUVELLE couverture ; null si aucune
 *   nouvelle couverture ou image illisible par sharp).
 */
async function resolveGameCover(req, existingCover = null, metaOut) {
  if (metaOut && typeof metaOut === 'object') {
    metaOut.width = null;
    metaOut.height = null;
    metaOut.isLowRes = false;
  }
  // ⚠ « fields() » : req.files est un OBJET { champ: [fichier…] } — jamais
  // une liste (uploadedFilesOf gère les deux formes).
  const coverFile = uploadedFileOf(req, 'cover');
  if (coverFile) {
    // Multer route vers uploads/games/ (voir middlewares/upload.js) : on
    // retourne le chemin d'accès HTTP exact "/uploads/games/<fichier>".
    // ⚙ CONVERSION WEBP : le fichier est converti en WebP (qualité 85, max
    // 1000×1000 px) avant stockage — seul le format compressé reste sur le
    // volume. En cas d'échec de conversion, convertFileToWebP renvoie le
    // chemin d'origine (repli : l'image n'est jamais perdue). On MUTER
    // coverFile.path pour que TOUS les nettoyages en aval (rmSync(f.path) —
    // rejet, validation 400…) suppriment bien le bon fichier.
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
    return rel ? `/uploads/${rel}` : `/uploads/${GAMES_UPLOAD_SUBDIR}/${path.basename(coverFile.path)}`;
  }
  const remoteUrl = normalizeStoredCoverPath(req.body.coverRemoteUrl);
  if (!remoteUrl) {
    return undefined; // pas de nouvelle couverture demandée
  }
  if (/^https?:\/\//i.test(remoteUrl)) {
    // URL distante http/https : téléchargement + stockage local (dimensions
    // natives remises via metaOut). Un échec renvoie null -> l'appelant
    // CONSERVE la couverture d'avant (aucun rechargement silencieux).
    try {
      const { downloadCoverImageToDir } = require('../utils/musicBrainzClient');
      return await downloadCoverImageToDir(remoteUrl, GAMES_UPLOAD_SUBDIR, '.jpg', metaOut);
    } catch (err) {
      console.warn(`[jeu] Téléchargement de la couverture impossible (${err.message}) : on conserve la couverture d'avant.`);
      return null;
    }
  }
  // Chemin LOCAL (/uploads/… ou /img/…) : exploité uniquement s'il EST la
  // couverture du jeu en base ; toute autre valeur locale (notamment un repli
  // générique poussé avec un état obsolète) n'est ni jaquette à écrire, ni URL
  // à télécharger :
  //   - identique à la couverture courante -> « sans changement » : undefined —
  //     on ne télécharge rien et l'appelant conserve la colonne en base ;
  //   - autre valeur inconnue -> null : l'appelant de mise à jour retombe alors
  //     sur la couverture d'avant (jamais cette valeur, jamais null).
  return remoteUrl === normalizeStoredCoverPath(existingCover || null) ? undefined : null;
}

/**
 * Supprime le fichier local de couverture s'il existe.
 * Gère les chemins "/uploads/games/<fichier>" (nouveaux) et les anciens
 * "/uploads/<fichier>" stockés avant le sous-dossier "games/". Délégation au
 * service GÉNÉRIQUE de nettoyage (imageCleanupService.deleteLocalUploadFile,
 * legacySubdir « games ») — même sémantique que pour les autres entités.
 */
function removeLocalCover(coverUrl) {
  const raw = normalizeStoredCoverPath(coverUrl);
  if (!isLocalGamePath(raw) && !(typeof raw === 'string' && raw.startsWith('/uploads/'))) return;
  deleteLocalUploadFile(raw, GAMES_UPLOAD_SUBDIR);
}

// ------------------------------------------------------------
// IMAGE DU DOSSIER PARENT (colonne parent_image — même hiérarchie que
// disques-sous-artiste et tomes-sous-série BD, mais par NOM de dossier porté
// directement sur video_games.parent_name, sans entité séparée) :
//   - champ multipart « parentImage »  -> /uploads/games/<fichier> (WebP) ;
//   - champ « parentRemoteUrl » http(s) -> téléchargement + stockage local
//     (repli PROPRE sur l'URL distante si le téléchargement échoue) ;
//   - rien                             -> undefined : on conserve celle d'avant.
// L'image est PARTAGÉE entre toutes les lignes du même dossier parent (tous
// users) : une modification se propage à TOUS les enfants du dossier (cf.
// propagateParentImage, même pattern que syncArtistEntity des disques).
// ------------------------------------------------------------

/** Détermine l'image du DOSSIER PARENT (sémantique identique à resolveGameCover). */
async function resolveParentImage(req, existingImage = null) {
  const file = uploadedFileOf(req, 'parentImage');
  if (file) {
    // Multer route vers uploads/games/ (le champ « parentImage » n'a pas de
    // destination dédiée — même volume que les jaquettes de jeux vidéo).
    // ⚙ CONVERSION WEBP : même pipeline que la jaquette (qualité 85, max
    // 1000×1000 px) — seul le format compressé reste sur le volume.
    file.path = await convertFileToWebP(file.path, { sharpen: resolveSharpenOption(req.body.sharpen) });
    const rel = path.relative(env.uploadDir, file.path).split(path.sep).join('/');
    return rel ? `/uploads/${rel}` : `/uploads/${GAMES_UPLOAD_SUBDIR}/${path.basename(file.path)}`;
  }
  const remoteUrl = normalizeStoredCoverPath(req.body.parentRemoteUrl);
  if (!remoteUrl) {
    return undefined; // pas de nouvelle image demandée
  }
  if (/^https?:\/\//i.test(remoteUrl)) {
    try {
      const { downloadCoverImageToDir } = require('../utils/musicBrainzClient');
      const localPath = await downloadCoverImageToDir(remoteUrl, GAMES_UPLOAD_SUBDIR, '.jpg');
      console.log(`[jeu] Image du dossier parent téléchargée localement : ${localPath}`);
      return localPath;
    } catch (err) {
      console.warn(`[jeu] Téléchargement de l'image du dossier parent impossible (${err.message}) : repli sur l'URL distante ${remoteUrl}`);
      return remoteUrl;
    }
  }
  // Chemin LOCAL : exploité uniquement s'il EST l'image courante ; toute autre
  // valeur locale (repli générique poussé avec un état obsolète) -> null.
  return remoteUrl === normalizeStoredCoverPath(existingImage || null) ? undefined : null;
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
    `SELECT DISTINCT parent_image AS img FROM video_games
     WHERE parent_image ~ '^/uploads/' AND btrim(parent_name) = $1`,
    [name]
  );
  await query(
    'UPDATE video_games SET parent_image = $2 WHERE btrim(parent_name) = $1',
    [name, parentImage]
  );
  for (const r of oldFiles.rows) {
    if (!r.img || r.img === parentImage) continue;
    await deleteOrphanedUpload(r.img, 'video_games', 'parent_image');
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
    `SELECT DISTINCT parent_image AS img FROM video_games
     WHERE parent_image ~ '^/uploads/' AND btrim(parent_name) = $1`,
    [name]
  );
  await query(
    'UPDATE video_games SET parent_image = NULL WHERE btrim(parent_name) = $1',
    [name]
  );
  for (const r of oldFiles.rows) {
    if (!r.img) continue;
    await deleteOrphanedUpload(r.img, 'video_games', 'parent_image');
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
      `SELECT DISTINCT parent_image AS img FROM video_games
       WHERE parent_image ~ '^/uploads/' AND btrim(parent_name) = $1`,
      [name]
    );
    for (const r of oldFiles.rows) {
      if (!r.img || r.img === currentImage) continue;
      await deleteOrphanedUpload(r.img, 'video_games', 'parent_image');
    }
  } catch (err) {
    console.warn(`[jeu] Orphan check image du dossier parent impossible (${name}) :`, err.message);
  }
}

/**
 * Valeurs distinctes + triées d'une colonne de la collection courante
 * (menus déroulants du formulaire « Ajouter / modifier un jeu »).
 */
async function distinctValuesOf(column, userId) {
  const { rows } = await query(
    `SELECT DISTINCT btrim(${column}) AS value FROM video_games
      WHERE user_id = $1 AND ${column} IS NOT NULL AND btrim(${column}) <> ''`,
    [userId]
  );
  return rows.map((r) => r.value).sort((a, b) => a.localeCompare(b, 'fr'));
}

// ------------------------------------------------------------
// GET /api/games — collection jeux vidéo de l'utilisateur courant
// ?q= recherche sur titre, plateforme, développeur, éditeur, genre
// ------------------------------------------------------------
async function listMyGames(req, res, next) {
  try {
    const q = String(req.query.q || '').trim();
    let sql = 'SELECT * FROM video_games WHERE user_id = $1';
    const params = [req.user.id];
    if (q) {
      params.push(`%${q}%`);
      sql += ` AND (title ILIKE $2 OR platform ILIKE $2 OR developer ILIKE $2
                    OR publisher ILIKE $2 OR genre ILIKE $2)`;
    }
    sql += ' ORDER BY created_at DESC';
    const { rows } = await query(sql, params);
    return res.json({ games: rows.map(toVideoGameDto), total: rows.length });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// GET /api/games/user/:userId — collection jeux vidéo d'un UTILISATEUR DONNÉ
// Propriétaire ou admin uniquement (l'admin gère toutes les collections).
// ------------------------------------------------------------
async function listGamesByUser(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    // Accès : propriétaire / admin (canEditItem) OU destinataire d'un partage
    // de bibliothèque « games » (accès en consultation, cf. library_shares).
    if (!canEditItem(req.user, userId) && !(await canConsult(req.user, userId, 'games'))) {
      return res.status(403).json({ error: 'Accès réservé au propriétaire, à un administrateur ou à un utilisateur autorisé en consultation.' });
    }
    const q = String(req.query.q || '').trim();
    let sql = 'SELECT * FROM video_games WHERE user_id = $1';
    const params = [userId];
    if (q) {
      params.push(`%${q}%`);
      sql += ` AND (title ILIKE $2 OR platform ILIKE $2 OR developer ILIKE $2
                    OR publisher ILIKE $2 OR genre ILIKE $2)`;
    }
    sql += ' ORDER BY created_at DESC';
    const { rows } = await query(sql, params);
    const { rows: ownerRows } = await query(
      'SELECT id, login, first_name, last_name FROM users WHERE id = $1',
      [userId]
    );
    const owner = ownerRows[0] || { id: userId, login: '—', firstName: '', lastName: '' };
    return res.json({
      games: rows.map(toVideoGameDto),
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
// GET /api/games/public/user/:userId — jeux vidéo d'une collection publique
// (visible uniquement si l'utilisateur a activé la visibilité publique)
// ------------------------------------------------------------
async function listPublicGamesByUser(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    const { rows } = await query(
      'SELECT id, first_name, last_name, is_public, share_video_games FROM users WHERE id = $1',
      [userId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Utilisateur introuvable.' });
    }
    if (!rows[0].is_public) {
      return res.status(403).json({ error: 'Cette collection est privée.' });
    }
    // Partage granulaire : l'utilisateur peut partager ses disques / BD ET
    // masquer ses jeux vidéo — la page publique ne doit alors renvoyer qu'un
    // [] neutre (les appels se font en parallèle sans savoir ce que chaque
    // user partage).
    if (rows[0].share_video_games === false) {
      return res.json({
        owner: { firstName: rows[0].first_name, lastName: rows[0].last_name },
        games: [],
        total: 0,
      });
    }

    const result = await query(
      'SELECT * FROM video_games WHERE user_id = $1 ORDER BY created_at DESC',
      [userId]
    );
    return res.json({
      owner: { firstName: rows[0].first_name, lastName: rows[0].last_name },
      games: result.rows.map(toVideoGameDto),
      total: result.rows.length,
    });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// GET /api/games/suggestions — valeurs dédupliquées + triées des menus
// déroulants du formulaire (plateformes / genres / développeurs / éditeurs /
// collections) déjà présents dans la collection courante.
// DOIT rester déclaré AVANT « /:id » (cf. routes/gameRoutes.js).
// ------------------------------------------------------------
async function listGameSuggestions(req, res, next) {
  try {
    const [platforms, genres, developers, publishers, collections, parentFolders] = await Promise.all([
      distinctValuesOf('platform', req.user.id),
      distinctValuesOf('genre', req.user.id),
      distinctValuesOf('developer', req.user.id),
      distinctValuesOf('publisher', req.user.id),
      distinctValuesOf('collection', req.user.id),
      // DOSSIERS PARENTS existants de CETTE bibliothèque (video_games) :
      // alimentent le menu déroulant saisissable « Nom du dossier parent » —
      // cloisonnement strict par bibliothèque (jamais d'autres tables).
      distinctValuesOf('parent_name', req.user.id),
    ]);
    return res.json({ platforms, genres, developers, publishers, collections, parentFolders });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// GET /api/games/:id — détail d'un jeu (propriétaire ou admin)
// ------------------------------------------------------------
async function getGame(req, res, next) {
  try {
    const id = Number(req.params.id);
    // Récupération par id d'abord (sans filtre propriétaire) : le contrôle
    // d'accès est ensuite explicite — un DESTINATAIRE d'un partage « games »
    // doit pouvoir ouvrir le jeu d'un autre utilisateur (accès en consultation).
    const { rows } = await query('SELECT * FROM video_games WHERE id = $1', [id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Jeu introuvable.' });
    }
    // Lecture : propriétaire / admin OU destinataire d'un partage « games »
    // (accès en consultation). L'écriture (PUT/DELETE) reste réservée au
    // propriétaire / admin (canEditItem).
    if (!canEditItem(req.user, rows[0].user_id) && !(await canConsult(req.user, rows[0].user_id, 'games'))) {
      return res.status(403).json({ error: 'Seul le propriétaire, un administrateur ou un utilisateur autorisé en consultation peut consulter ce jeu.' });
    }
    return res.json({ game: toVideoGameDto(rows[0]) });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// POST /api/games — création (couverture en multipart ou URL distante)
// ------------------------------------------------------------
async function createGame(req, res, next) {
  try {
    const { error, values } = cleanGame(req.body);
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
    let coverUrl = (await resolveGameCover(req, null, coverMeta)) ?? null;
    // Repli PROPRE : aucune couverture trouvée/fournie -> emblème local par
    // défaut img/no_jv.jpg (servi statiquement par le front, même mécanisme que
    // img/no_group.jpg des disques / img/no_title.jpg de la BD). Le chemin est
    // stocké en base (colonne nullable) — jamais un simple placeholder CSS.
    if (!coverUrl) coverUrl = '/img/no_jv.jpg';

    // ------------------------------------------------------------
    // REGROUPEMENT PARENT / ENFANT (même hiérarchie que disques-sous-artiste
    // et tomes-sous-série BD, mais par NOM de dossier porté sur la ligne) :
    //   - « Suite… » OUI -> enfant du dossier parent_name (saisi) ;
    //   - « Suite… » NON -> jeu autonome (pas de dossier parent).
    // L'image du dossier parent : upload manuel « parentImage » / URL distante,
    // sinon NULL (repli propre img/no_jv.jpg à l'affichage).
    // ------------------------------------------------------------
    const isSuite = values.isSuite;
    let parentName = null;
    if (isSuite) {
      parentName = values.parentName || null;
    }
    let parentImage = null;
    if (parentName) {
      const resolved = await resolveParentImage(req, null);
      if (resolved !== undefined) {
        parentImage = resolved ?? null;
      }
    }

    // ⚠ added_date : NOT NULL DEFAULT CURRENT_DATE. Un paramètre NULL envoyé
    // EXPLICITEMENT l'emporte sur le DEFAULT de la colonne -> « null value in
    // column "added_date" violates not-null constraint ». On applique donc la
    // COALESCE dans le SQL lui-même : valeur fournie -> conservée, sinon
    // CURRENT_DATE.
    const { rows } = await query(
      `INSERT INTO video_games (user_id, cover_url, title, platform, developer,
                                publisher, release_year, genre, format, collection,
                                status, condition, pegi, source, external_id,
                                steam_appid, igdb_id, barcode, notes, added_date,
                                is_suite, parent_name, parent_image)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
               $16, $17, $18, $19, COALESCE($20, CURRENT_DATE),
               $21, $22, $23)
       RETURNING *`,
      [
        req.user.id,
        coverUrl,
        values.title,
        values.platform,
        values.developer,
        values.publisher,
        values.releaseYear,
        values.genre,
        values.format,
        values.collection,
        values.status,
        values.condition,
        values.pegi,
        values.source,
        values.externalId,
        values.steamAppid,
        values.igdbId,
        values.barcode,
        values.notes,
        // « Date d'ajout » : null si le formulaire n'en fournit pas ->
        // la colonne prend CURRENT_DATE (défaut d'aujourd'hui).
        values.addedDate || null,
        isSuite,
        parentName,
        parentImage,
      ]
    );
    // Propagation de l'image du dossier parent à TOUS les enfants du même
    // dossier (tous users) — même pattern que syncArtistEntity des disques.
    if (parentName && parentImage) {
      await propagateParentImage(parentName, parentImage);
    }
    // Dimensions natives + basse résolution de la couverture stockée.
    return res.status(201).json({
      game: toVideoGameDto(rows[0]),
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
// PUT /api/games/:id — modification (couverture remplaçable)
// ------------------------------------------------------------
async function updateGame(req, res, next) {
  try {
    const id = Number(req.params.id);
    let checkSql = 'SELECT * FROM video_games WHERE id = $1';
    const checkParams = [id];
    if (req.user.role !== 'admin') {
      checkSql += ' AND user_id = $2';
      checkParams.push(req.user.id);
    }
    const { rows } = await query(checkSql, checkParams);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Jeu introuvable.' });
    }
    const existing = rows[0];

    const { error, values } = cleanGame({
      ...req.body,
      title: req.body.title || existing.title,
    });
    if (error) return res.status(400).json({ error });

    // ------------------------------------------------------------
    // SUPPRESSION EXPLICITE de la couverture (bouton « Retirer le fichier » du
    // formulaire « Modifier le jeu ») — drapeau booléen envoyé par le frontend
    // (FormData ou JSON, "true"/true) : PRIME sur toute autre donnée de la
    // requête (fichier « cover », URL distante, chemin local repassé tel quel) :
    // sans cette garde, le COALESCE de l'UPDATE ci-dessous — ou le repli
    // « conserve l'image courante » via coverRemoteUrl — réexposerait l'image
    // que l'utilisateur vient de retirer.
    // ------------------------------------------------------------
    const wantRemoveCover = asBoolean(req.body.remove_cover ?? req.body.removeCover);

    let coverUrl = existing.cover_url;
    // Dimensions natives + basse résolution de la NOUVELLE couverture (remises
    // par resolveGameCover via l'objet metaOut ; null si aucune nouvelle
    // couverture — l'ancienne est conservée).
    const coverMeta = {};
    if (wantRemoveCover) {
      // SUPPRESSION EXPLICITE de la couverture : NULL forcé sur cover_url.
      // Un fichier « cover » fourni malgré le drapeau est retiré du volume,
      // et l'ancienne jaquette locale est nettoyée (chemin par jeu — jamais
      // partagé avec une autre ligne).
      const upFiles = uploadedFilesOf(req);
      const rejectedCover = upFiles.find((f) => f.fieldname === 'cover');
      if (rejectedCover) {
        try { fs.rmSync(rejectedCover.path, { force: true }); } catch {}
      }
      if (existing.cover_url) removeLocalCover(existing.cover_url);
      coverUrl = null;
    } else {
      const newCover = await resolveGameCover(req, existing.cover_url, coverMeta);
      if (newCover !== undefined) {
        // Nouvelle couverture demandée (upload multipart ou URL distante).
        // newCover vaut le chemin stocké final ("/uploads/games/…" ou null —
        // null uniquement si le téléchargement de l'URL distante a échoué,
        // auquel cas on conserve la couverture existante).
        if (newCover === null && existing.cover_url) {
          coverUrl = existing.cover_url;
        } else {
          coverUrl = newCover ?? null;
          // Supprime l'ancienne couverture locale si le nouveau chemin stocké
          // diffère (chaque upload / téléchargement génère un nom aléatoire).
          if (coverUrl !== existing.cover_url) {
            removeLocalCover(existing.cover_url);
          }
        }
      }
    }

    // ------------------------------------------------------------
    // REGROUPEMENT PARENT / ENFANT (même hiérarchie que disques-sous-artiste
    // et tomes-sous-série BD, mais par NOM de dossier porté sur la ligne) :
    //   - « Suite… » OUI  -> enfant du dossier parent_name (saisi) ;
    //   - « Suite… » NON  -> jeu autonome (pas de dossier parent).
    // L'image du dossier parent : upload manuel « parentImage » / URL distante,
    // sinon NULL (repli propre img/no_jv.jpg à l'affichage). SUPPRESSION
    // EXPLICITE via le drapeau « remove_parent_image » (PRIME sur toute autre
    // donnée).
    // ------------------------------------------------------------
    const isSuite = values.isSuite;
    let parentName = null;
    if (isSuite) {
      parentName = values.parentName || null;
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
        } else if (oldParentName && oldParentName !== parentName) {
          // CHANGEMENT DE DOSSIER sans nouvelle image : l'image de l'ANCIEN
          // dossier ne migre PAS vers le nouveau — l'image est GLOBALE au NOM
          // du dossier (propagation par parent_name). Le nouveau dossier repart
          // donc sans image (repli propre img/no_jv.jpg à l'affichage) ; le
          // même dossier sans changement conserve son image courante.
          parentImage = null;
        }
      }
    } else if (existing.parent_image && oldParentName) {
      // Le jeu redevient autonome (pas de dossier) : nettoyage orphelin de
      // l'ancien dossier (l'image reste sur les autres enfants s'il y en a).
      await cleanupParentImageOrphans(oldParentName, null);
    }

    const updated = await query(
      `UPDATE video_games SET cover_url=$1, title=$2, platform=$3, developer=$4,
                              publisher=$5, release_year=$6, genre=$7, format=$8,
                              collection=$9, status=$10, condition=$11, pegi=$12,
                              source=$13, external_id=$14, steam_appid=$15,
                              igdb_id=$16, barcode=$17, notes=$18,
                              added_date=COALESCE($19, added_date),
                              is_suite=$20, parent_name=$21, parent_image=$22
         WHERE id=$23 RETURNING *`,
      [
        coverUrl,
        values.title,
        values.platform,
        values.developer,
        values.publisher,
        values.releaseYear,
        values.genre,
        // « Format » / « Collection » / « Statut » / « État » / PEGI /
        // identifiants : écrits EXPLICITEMENT (pas de COALESCE) — le menu vide
        // (placeholder) DOIT pouvoir remettre la colonne à NULL.
        values.format,
        values.collection,
        values.status,
        values.condition,
        values.pegi,
        values.source,
        values.externalId,
        values.steamAppid,
        values.igdbId,
        // Code-barres (EAN/UPC) du jeu physique : écrit EXPLICITEMENT (le scan
        // vide DOIT pouvoir remettre la colonne à NULL).
        values.barcode,
        values.notes,
        // « Date d'ajout » : null -> on conserve la date existante en base.
        values.addedDate || null,
        isSuite,
        parentName,
        parentImage,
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
    return res.json({ game: toVideoGameDto(updated.rows[0]), imageQuality });
  } catch (err) {
    uploadedFilesOf(req).forEach((f) => {
      if (f && f.path) { try { fs.rmSync(f.path, { force: true }); } catch {} }
    });
    return next(err);
  }
}

// ------------------------------------------------------------
// DELETE /api/games/:id — suppression + nettoyage de la couverture locale
// ------------------------------------------------------------
async function deleteGame(req, res, next) {
  try {
    const id = Number(req.params.id);
    let checkSql = 'SELECT * FROM video_games WHERE id = $1';
    const checkParams = [id];
    if (req.user.role !== 'admin') {
      checkSql += ' AND user_id = $2';
      checkParams.push(req.user.id);
    }
    const { rows } = await query(checkSql, checkParams);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Jeu introuvable.' });
    }

    const game = rows[0];
    await query('DELETE FROM video_games WHERE id = $1', [id]);
    // Normalise d'abord : les lignes legacy ("//games/…" sans préfixe)
    // restent reconnues comme fichiers locaux et sont nettoyées.
    const storedCover = normalizeStoredCoverPath(game.cover_url);
    if (isLocalGamePath(storedCover) || (typeof storedCover === 'string' && storedCover.startsWith('/uploads/'))) {
      removeLocalCover(storedCover);
    }
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listMyGames,
  listGamesByUser,
  listPublicGamesByUser,
  listGameSuggestions,
  getGame,
  createGame,
  updateGame,
  deleteGame,
  toVideoGameDto,
};
