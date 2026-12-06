/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// BIBLIOTHÈQUE JEUX DE RÔLE / PLATEAUX (table `tabletop_games`) — même
// pattern que les modules disques (vinyls), BD (comics), jeux vidéo
// (video_games) et livres & magazines (books_magazines) :
//   - UNE SEULE TABLE pour les deux types, distingués par `entry_type`
//     ('boardgame' | 'rpg') ;
//   - champ « Nom » selon le type : système JDR / univers (rpg) OU
//     auteur / designer (boardgame) — colonne system_or_designer ;
//   - métadonnées communes : éditeur, année de sortie, genre / mécanique,
//     format, collection, statut, état, notes ;
//   - contraintes de jeu : joueurs min/max, durée de partie, âge minimum ;
//   - couvertures stockées LOCALEMENT dans <uploads>/tabletop/ (upload
//     multipart champ « cover » OU URL distante téléchargée, conversion
//     WebP incluse) ;
//   - date d'ajout métier `added_date` (défaut = jour de la création) ;
//   - suggestions (menus déroulants du formulaire) : valeurs dédupliquées +
//     triées des systèmes/designers, éditeurs, genres/mécaniques, formats,
//     collections, statuts et états déjà présents dans la collection courante ;
//   - partage granulaire public via users.share_tabletop (vue
//     public_tabletop_games).
// ------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const env = require('../config/env');
const { query } = require('../config/db');
const { canEditItem, canConsult } = require('../middlewares/auth');
const { convertFileToWebP, imageQualityInfoFromFile, resolveSharpenOption } = require('../utils/imageProcessor');
// Service GÉNÉRIQUE de nettoyage des fichiers d'image uploadés (suppression
// physique + orphan check) — partagé par toutes les entités.
// deleteOrphanedUpload : image du DOSSIER PARENT partagée entre TOUS les
// enfants du même parent_name (tous users) — retirée du volume seulement si
// plus AUCUNE ligne ne la référence (même pattern que movies_series).
const { deleteLocalUploadFile, deleteOrphanedUpload } = require('../utils/imageCleanupService');

// Sous-dossier des couvertures jeux de rôle / plateaux dans le volume de uploads.
const TABLETOP_UPLOAD_SUBDIR = 'tabletop';

/** Chemin local « /uploads/tabletop/<fichier> » (couverture d'un jeu). */
function isLocalTabletopPath(value) {
  return (
    typeof value === 'string' &&
    value.startsWith(`/uploads/${TABLETOP_UPLOAD_SUBDIR}/`)
  );
}

/**
 * Normalise un chemin de couverture stocké en base.
 * Répare les formats legacy écrits par d'anciennes versions :
 *  - "/tabletop/<fichier>" -> "/uploads/tabletop/<fichier>" ;
 *  - une URL complète servie par ce site (http://…/uploads/tabletop/…)
 *    -> chemin local.
 * Les chemins déjà valides et les vraies URL distantes sont inchangés.
 */
function normalizeStoredCoverPath(value) {
  const raw = String(value || '').trim();
  if (/^https?:\/\//i.test(raw)) {
    // URL complète servie PAR CE SITE (http://…/uploads/tabletop/…) : on ne
    // garde que le chemin local. ⚠ On retire l'origine UNIQUEMENT si le CHEMIN
    // de l'URL commence par "/uploads/" — une vraie URL distante dont le chemin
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
  // Emblème par défaut local (img/no_jdr.jpg) : servie statiquement par le front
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
 * Entier positif borné (joueurs min/max, durée de partie en minutes, âge
 * minimum) : valeur conservée si dans la plage, toute autre -> null.
 */
function parsePositiveInt(value, max = 999) {
  const n = Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isInteger(n) && n > 0 && n <= max ? n : null;
}

// Types d'entrée valides de la collection (colonne entry_type, CHECK en base).
const ENTRY_TYPES = ['boardgame', 'rpg'];

/**
 * Passage de la ligne SQL (snake_case) au DTO consommé par le frontend.
 * Exporté tel quel : le registre dashboard (MEDIA_SOURCES, clé « boardGames »)
 * s'y branche directement (cf. controllers/dashboardController.js).
 */
function toTabletopDto(row) {
  return {
    id: row.id,
    userId: row.user_id,
    // Normalise les chemins legacy pour que l'image soit servie par le volume
    // statique /uploads.
    coverUrl: normalizeStoredCoverPath(row.cover_url),
    // Type d'entrée : 'boardgame' (jeu de plateau) ou 'rpg' (jeu de rôle).
    entryType: row.entry_type || 'boardgame',
    title: row.title,
    // Système JDR / univers (rpg) OU auteur / designer (boardgame).
    systemOrDesigner: row.system_or_designer || null,
    publisher: row.publisher || null,
    releaseYear: row.release_year != null ? Number(row.release_year) : null,
    playersMin: row.players_min != null ? Number(row.players_min) : null,
    playersMax: row.players_max != null ? Number(row.players_max) : null,
    playtimeMinutes: row.playtime_minutes != null ? Number(row.playtime_minutes) : null,
    minAge: row.min_age != null ? Number(row.min_age) : null,
    // Genre (rpg) OU mécanique (boardgame).
    genreMechanic: row.genre_mechanic || null,
    // « Format » : clé normalisée indépendante de la langue (null si menu
    // vide) — le frontend traduit l'affichage.
    format: row.format || null,
    collection: row.collection || null,
    status: row.status || null,
    condition: row.condition || null,
    // Provenance de la fiche (manuel / bgg…) + identifiant externe générique.
    source: row.source || null,
    externalId: row.external_id || null,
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
    //                   null -> repli propre img/no_jdr.jpg).
    // ------------------------------------------------------------
    isSuite: Boolean(row.is_suite),
    parentName: row.parent_name || null,
    parentImage: row.parent_image || null,
  };
}

/**
 * Valide les champs d'un jeu de rôle / plateau. Retourne { error } ou { values }.
 */
function cleanTabletop(body) {
  const title = String(body.title || '').trim();
  if (!title) {
    return { error: 'Le champ Titre est obligatoire.' };
  }
  // Type d'entrée : valeur connue conservée, toute autre -> 'boardgame' (défaut).
  const entryTypeRaw = String(body.entry_type ?? body.entryType ?? 'boardgame')
    .trim()
    .toLowerCase();
  const values = {
    title,
    entryType: ENTRY_TYPES.includes(entryTypeRaw) ? entryTypeRaw : 'boardgame',
    systemOrDesigner: body.system_or_designer || body.systemOrDesigner
      ? String(body.system_or_designer || body.systemOrDesigner).trim()
      : null,
    publisher: body.publisher ? String(body.publisher).trim() : null,
    releaseYear: parseReleaseYear(body.release_year ?? body.releaseYear),
    playersMin: parsePositiveInt(body.players_min ?? body.playersMin, 99),
    playersMax: parsePositiveInt(body.players_max ?? body.playersMax, 99),
    playtimeMinutes: parsePositiveInt(body.playtime_minutes ?? body.playtimeMinutes, 10000),
    minAge: parsePositiveInt(body.min_age ?? body.minAge, 120),
    genreMechanic: body.genre_mechanic || body.genreMechanic
      ? String(body.genre_mechanic || body.genreMechanic).trim()
      : null,
    format: body.format ? String(body.format).trim() : null,
    collection: body.collection ? String(body.collection).trim() : null,
    status: body.status ? String(body.status).trim() : null,
    condition: body.condition ? String(body.condition).trim() : null,
    source: body.source ? String(body.source).trim() : null,
    externalId: body.external_id || body.externalId
      ? String(body.external_id || body.externalId).trim()
      : null,
    notes: body.notes ? String(body.notes).trim() : null,
    // « Date d'ajout » (AAAA-MM-JJ) : null -> le SQL insère CURRENT_DATE.
    addedDate: parseDateValue(body.added_date || body.addedDate),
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
 * Détermine la couverture du JEU DE RÔLE / PLATEAU :
 * - fichier téléversé (field "cover")        -> /uploads/tabletop/<fichier>
 * - field "coverRemoteUrl" (http...)         -> téléchargement et stockage local
 * - field "coverRemoteUrl" = chemin LOCAL identique à la couverture courante
 *   (aucune nouvelle couverture demandée)    -> undefined : on conserve celle d'avant
 * - field "coverRemoteUrl" = AUTRE chemin LOCAL inconnu (≠ couverture courante,
 *   non http/https — ex. un repli générique poussé en guise de « valeur
 *   courante ») -> null : ce n'est NI une couverture NI une URL à télécharger ;
 *   l'appelant conserve alors la couverture d'avant (jamais cette valeur,
 *   jamais null — d'où l'ancienne « image qui disparaît après enregistrement »)
 * - rien (null/absent)                        -> undefined : on conserve celle
 *   d'avant (jamais null par défaillance)
 *
 * @returns {Promise<string|null|undefined>}
 *   - chemin "/uploads/tabletop/<fichier>" (nouvelle couverture)
 *   - null       (aucune couverture — création sans couverture, ou échec
 *                 du téléchargement d'une URL distante)
 *   - undefined  (aucune modification demandée : on garde celle d'avant)
 * @param {object} [metaOut] objet optionnel rempli avec `{ width, height,
 *   isLowRes }` (dimensions natives de la NOUVELLE couverture ; null si aucune
 *   nouvelle couverture ou image illisible par sharp).
 */
async function resolveTabletopCover(req, existingCover = null, metaOut) {
  if (metaOut && typeof metaOut === 'object') {
    metaOut.width = null;
    metaOut.height = null;
    metaOut.isLowRes = false;
  }
  // ⚠ « fields() » : req.files est un OBJET { champ: [fichier…] } — jamais
  // une liste (uploadedFilesOf gère les deux formes).
  const coverFile = uploadedFileOf(req, 'cover');
  if (coverFile) {
    // Multer route vers uploads/tabletop/ (voir middlewares/upload.js) : on
    // retourne le chemin d'accès HTTP exact "/uploads/tabletop/<fichier>".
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
    return rel ? `/uploads/${rel}` : `/uploads/${TABLETOP_UPLOAD_SUBDIR}/${path.basename(coverFile.path)}`;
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
      return await downloadCoverImageToDir(remoteUrl, TABLETOP_UPLOAD_SUBDIR, '.jpg', metaOut);
    } catch (err) {
      console.warn(`[tabletop] Téléchargement de la couverture impossible (${err.message}) : on conserve la couverture d'avant.`);
      return null;
    }
  }
  // Chemin LOCAL (/uploads/… ou /img/…) : exploité uniquement s'il EST la
  // couverture en base ; toute autre valeur locale (notamment un repli
  // générique poussé avec un état obsolète) n'est ni couverture à écrire, ni
  // URL à télécharger :
  //   - identique à la couverture courante -> « sans changement » : undefined ;
  //   - autre valeur inconnue -> null : l'appelant de mise à jour retombe sur
  //     la couverture d'avant (jamais cette valeur, jamais null).
  return remoteUrl === normalizeStoredCoverPath(existingCover || null) ? undefined : null;
}

/**
 * Supprime le fichier local de couverture s'il existe.
 * Gère les chemins "/uploads/tabletop/<fichier>" (nouveaux) et les anciens
 * "/uploads/<fichier>" stockés avant le sous-dossier "tabletop/". Délégation
 * au service GÉNÉRIQUE de nettoyage (imageCleanupService.deleteLocalUploadFile,
 * legacySubdir « tabletop ») — même sémantique que pour les autres entités.
 */
function removeLocalCover(coverUrl) {
  const raw = normalizeStoredCoverPath(coverUrl);
  if (!isLocalTabletopPath(raw) && !(typeof raw === 'string' && raw.startsWith('/uploads/'))) return;
  deleteLocalUploadFile(raw, TABLETOP_UPLOAD_SUBDIR);
}

// ------------------------------------------------------------
// IMAGE DU DOSSIER PARENT (colonne parent_image — même hiérarchie que
// disques-sous-artiste et tomes-sous-série BD, mais par NOM de dossier porté
// directement sur tabletop_games.parent_name, sans entité séparée) :
//   - champ multipart « parentImage »  -> /uploads/tabletop/<fichier> (WebP) ;
//   - champ « parentRemoteUrl » http(s) -> téléchargement + stockage local
//     (repli PROPRE sur l'URL distante si le téléchargement échoue) ;
//   - rien                             -> undefined : on conserve celle d'avant.
// L'image est PARTAGÉE entre toutes les lignes du même dossier parent (tous
// users) : une modification se propage à TOUS les enfants du dossier (cf.
// propagateParentImage, même pattern que syncArtistEntity des disques).
// ------------------------------------------------------------

/** Détermine l'image du DOSSIER PARENT (sémantique identique à resolveTabletopCover). */
async function resolveParentImage(req, existingImage = null) {
  const file = uploadedFileOf(req, 'parentImage');
  if (file) {
    // Multer route vers uploads/tabletop/ (le champ « parentImage » n'a pas de
    // destination dédiée — même volume que les couvertures JDR / plateaux).
    // ⚙ CONVERSION WEBP : même pipeline que la couverture (qualité 85, max
    // 1000×1000 px) — seul le format compressé reste sur le volume.
    file.path = await convertFileToWebP(file.path, { sharpen: resolveSharpenOption(req.body.sharpen) });
    const rel = path.relative(env.uploadDir, file.path).split(path.sep).join('/');
    return rel ? `/uploads/${rel}` : `/uploads/${TABLETOP_UPLOAD_SUBDIR}/${path.basename(file.path)}`;
  }
  const remoteUrl = normalizeStoredCoverPath(req.body.parentRemoteUrl);
  if (!remoteUrl) {
    return undefined; // pas de nouvelle image demandée
  }
  if (/^https?:\/\//i.test(remoteUrl)) {
    try {
      const { downloadCoverImageToDir } = require('../utils/musicBrainzClient');
      const localPath = await downloadCoverImageToDir(remoteUrl, TABLETOP_UPLOAD_SUBDIR, '.jpg');
      console.log(`[tabletop] Image du dossier parent téléchargée localement : ${localPath}`);
      return localPath;
    } catch (err) {
      console.warn(`[tabletop] Téléchargement de l'image du dossier parent impossible (${err.message}) : repli sur l'URL distante ${remoteUrl}`);
      return remoteUrl;
    }
  }
  // Chemin LOCAL : exploité uniquement s'il EST l'image courante ; toute autre
  // valeur locale (repli générique poussé avec un état obsolète) -> null.
  return remoteUrl === normalizeStoredCoverPath(existingImage || null) ? undefined : null;
}

/**
 * Propage l'image du DOSSIER PARENT à TOUTES les lignes partageant le même
 * parent_name ET le même type d'entrée (tous users) — même pattern que
 * syncArtistEntity des disques : l'image est GLOBALE au dossier, une
 * modification redéfinit LA PHOTO DU DOSSIER pour toute la base. La ligne
 * courante (insérée / mise à jour AVANT cet appel) est couverte par le même
 * UPDATE (réécriture idempotente). Les anciens fichiers LOCAUX devenus
 * orphelins sont retirés du volume seulement si plus AUCUNE ligne ne les
 * référence (orphan check complet).
 * SÉPARATION STRICTE JDR / PLATEAU : le dossier est borné par entry_type —
 * un JDR et un jeu de plateau portant le même nom de dossier forment deux
 * dossiers DISTINCTS, leurs images ne se propagent jamais l'une à l'autre.
 */
async function propagateParentImage(parentName, parentImage, entryType) {
  const name = String(parentName || '').trim();
  if (!name || !parentImage) return;
  const type = entryType === 'rpg' ? 'rpg' : 'boardgame';
  const oldFiles = await query(
    `SELECT DISTINCT parent_image AS img FROM tabletop_games
     WHERE parent_image ~ '^/uploads/' AND btrim(parent_name) = $1 AND entry_type = $2`,
    [name, type]
  );
  await query(
    'UPDATE tabletop_games SET parent_image = $3 WHERE btrim(parent_name) = $1 AND entry_type = $2',
    [name, type, parentImage]
  );
  for (const r of oldFiles.rows) {
    if (!r.img || r.img === parentImage) continue;
    await deleteOrphanedUpload(r.img, 'tabletop_games', 'parent_image');
  }
}

/**
 * SUPPRESSION de l'image du DOSSIER PARENT pour TOUTES les lignes partageant le
 * même parent_name ET le même type d'entrée (tous users) — même sémantique
 * GLOBALE que syncArtistEntity : l'image appartient au dossier, pas à une
 * ligne ; la retirer la retire pour tout le dossier. Les anciens fichiers
 * LOCAUX devenus orphelins sont retirés du volume seulement si plus AUCUNE
 * ligne ne les référence (orphan check complet). Borné par entry_type : un
 * dossier JDR et un dossier plateau homonymes restent totalement isolés.
 */
async function clearParentImageGlobally(parentName, entryType) {
  const name = String(parentName || '').trim();
  if (!name) return;
  const type = entryType === 'rpg' ? 'rpg' : 'boardgame';
  const oldFiles = await query(
    `SELECT DISTINCT parent_image AS img FROM tabletop_games
     WHERE parent_image ~ '^/uploads/' AND btrim(parent_name) = $1 AND entry_type = $2`,
    [name, type]
  );
  await query(
    'UPDATE tabletop_games SET parent_image = NULL WHERE btrim(parent_name) = $1 AND entry_type = $2',
    [name, type]
  );
  for (const r of oldFiles.rows) {
    if (!r.img) continue;
    await deleteOrphanedUpload(r.img, 'tabletop_games', 'parent_image');
  }
}

/**
 * Nettoyage des anciens fichiers LOCAUX d'un dossier parent après un
 * changement d'image ou de nom de dossier : un fichier n'est retiré du volume
 * que si plus AUCUNE ligne ne le référence (orphan check complet). Non bloquant.
 * Borné par entry_type (le type d'entrée des lignes du dossier concerné).
 */
async function cleanupParentImageOrphans(parentName, currentImage, entryType) {
  const name = String(parentName || '').trim();
  if (!name) return;
  const type = entryType === 'rpg' ? 'rpg' : 'boardgame';
  try {
    const oldFiles = await query(
      `SELECT DISTINCT parent_image AS img FROM tabletop_games
       WHERE parent_image ~ '^/uploads/' AND btrim(parent_name) = $1 AND entry_type = $2`,
      [name, type]
    );
    for (const r of oldFiles.rows) {
      if (!r.img || r.img === currentImage) continue;
      await deleteOrphanedUpload(r.img, 'tabletop_games', 'parent_image');
    }
  } catch (err) {
    console.warn(`[tabletop] Orphan check image du dossier parent impossible (${name}) :`, err.message);
  }
}

/**
 * Valeurs distinctes + triées d'une colonne de la collection courante
 * (menus déroulants du formulaire « Ajouter / modifier un jeu de rôle ou
 * plateau »). `entryType` borne la recherche à un type d'entrée (utile pour
 * system_or_designer : sémantique différente selon le type).
 */
async function distinctValuesOf(column, userId, entryType = null) {
  let sql = `SELECT DISTINCT btrim(${column}) AS value FROM tabletop_games WHERE user_id = $1 AND ${column} IS NOT NULL AND btrim(${column}) <> ''`;
  const params = [userId];
  if (entryType) {
    params.push(entryType);
    sql += ` AND entry_type = $${params.length}`;
  }
  const { rows } = await query(sql, params);
  return rows.map((r) => r.value).sort((a, b) => a.localeCompare(b, 'fr'));
}

// ------------------------------------------------------------
// GET /api/tabletop — collection jeux de rôle / plateaux de l'utilisateur
// courant
// ?q= recherche sur titre, système/designer, éditeur, genre/mécanique
// ?type= filtre par type d'entrée ('boardgame' | 'rpg')
// ------------------------------------------------------------
async function listMyTabletops(req, res, next) {
  try {
    const q = String(req.query.q || '').trim();
    const type = String(req.query.type || '').trim().toLowerCase();
    let sql = 'SELECT * FROM tabletop_games WHERE user_id = $1';
    const params = [req.user.id];
    if (ENTRY_TYPES.includes(type)) {
      params.push(type);
      sql += ` AND entry_type = $${params.length}`;
    }
    if (q) {
      params.push(`%${q}%`);
      sql += ` AND (title ILIKE $${params.length} OR system_or_designer ILIKE $${params.length}
                     OR publisher ILIKE $${params.length}
                     OR genre_mechanic ILIKE $${params.length})`;
    }
    sql += ' ORDER BY created_at DESC';
    const { rows } = await query(sql, params);
    return res.json({ tabletops: rows.map(toTabletopDto), total: rows.length });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// GET /api/tabletop/user/:userId — collection jeux de rôle / plateaux d'un
// UTILISATEUR DONNÉ. Propriétaire ou admin uniquement (l'admin gère toutes
// les collections), ou destinataire d'un partage de bibliothèque « tabletop ».
// ------------------------------------------------------------
async function listTabletopsByUser(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    // Accès : propriétaire / admin (canEditItem) OU destinataire d'un partage
    // de bibliothèque « tabletop » (accès en consultation, cf. library_shares).
    if (!canEditItem(req.user, userId) && !(await canConsult(req.user, userId, 'tabletop'))) {
      return res.status(403).json({ error: 'Accès réservé au propriétaire, à un administrateur ou à un utilisateur autorisé en consultation.' });
    }
    const q = String(req.query.q || '').trim();
    const type = String(req.query.type || '').trim().toLowerCase();
    let sql = 'SELECT * FROM tabletop_games WHERE user_id = $1';
    const params = [userId];
    if (ENTRY_TYPES.includes(type)) {
      params.push(type);
      sql += ` AND entry_type = $${params.length}`;
    }
    if (q) {
      params.push(`%${q}%`);
      sql += ` AND (title ILIKE $${params.length} OR system_or_designer ILIKE $${params.length}
                     OR publisher ILIKE $${params.length}
                     OR genre_mechanic ILIKE $${params.length})`;
    }
    sql += ' ORDER BY created_at DESC';
    const { rows } = await query(sql, params);
    const { rows: ownerRows } = await query(
      'SELECT id, login, first_name, last_name FROM users WHERE id = $1',
      [userId]
    );
    const owner = ownerRows[0] || { id: userId, login: '—', firstName: '', lastName: '' };
    return res.json({
      tabletops: rows.map(toTabletopDto),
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
// GET /api/tabletop/public/user/:userId — jeux de rôle / plateaux d'une
// collection publique (visible uniquement si l'utilisateur a activé la
// visibilité publique ET le partage granulaire share_tabletop)
// ------------------------------------------------------------
async function listPublicTabletopsByUser(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    const { rows } = await query(
      'SELECT id, first_name, last_name, is_public, share_tabletop FROM users WHERE id = $1',
      [userId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Utilisateur introuvable.' });
    }
    if (!rows[0].is_public) {
      return res.status(403).json({ error: 'Cette collection est privée.' });
    }
    // Partage granulaire : l'utilisateur peut partager ses disques / BD ET
    // masquer ses jeux de rôle / plateaux — la page publique ne doit alors
    // renvoyer qu'un [] neutre (les appels se font en parallèle sans savoir
    // ce que chaque user partage).
    if (rows[0].share_tabletop === false) {
      return res.json({
        owner: { firstName: rows[0].first_name, lastName: rows[0].last_name },
        tabletops: [],
        total: 0,
      });
    }

    const result = await query(
      'SELECT * FROM tabletop_games WHERE user_id = $1 ORDER BY created_at DESC',
      [userId]
    );
    return res.json({
      owner: { firstName: rows[0].first_name, lastName: rows[0].last_name },
      tabletops: result.rows.map(toTabletopDto),
      total: result.rows.length,
    });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// GET /api/tabletop/suggestions — valeurs dédupliquées + triées des menus
// déroulants du formulaire (systèmes JDR, designers, éditeurs,
// genres/mécaniques, formats, collections, statuts, états) déjà présents dans
// la collection courante. Les systèmes sont bornés aux entrées 'rpg' et les
// designers aux entrées 'boardgame' (même colonne system_or_designer,
// sémantique différente selon le type). DOIT rester déclaré AVANT « /:id »
// (cf. routes).
// ------------------------------------------------------------
async function listTabletopSuggestions(req, res, next) {
  try {
    const [systems, designers, publishers, genres, formats, collections, statuses, conditions, parentFoldersRpg, parentFoldersBoardgame] = await Promise.all([
      distinctValuesOf('system_or_designer', req.user.id, 'rpg'),
      distinctValuesOf('system_or_designer', req.user.id, 'boardgame'),
      distinctValuesOf('publisher', req.user.id),
      distinctValuesOf('genre_mechanic', req.user.id),
      distinctValuesOf('format', req.user.id),
      distinctValuesOf('collection', req.user.id),
      distinctValuesOf('status', req.user.id),
      distinctValuesOf('condition', req.user.id),
      // DOSSIERS PARENTS existants de CETTE bibliothèque (tabletop_games),
      // cloisonnés par TYPE d'entrée : un dossier JDR ne doit jamais apparaître
      // dans la liste des plateaux (et inversement) — même nom saisi = deux
      // dossiers distincts (cf. groupTabletopsByParent, clé préfixée).
      distinctValuesOf('parent_name', req.user.id, 'rpg'),
      distinctValuesOf('parent_name', req.user.id, 'boardgame'),
    ]);
    return res.json({
      systems,
      designers,
      publishers,
      genres,
      formats,
      collections,
      statuses,
      conditions,
      parentFoldersRpg,
      parentFoldersBoardgame,
    });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// GET /api/tabletop/:id — détail d'un jeu de rôle / plateau (propriétaire ou
// admin)
// ------------------------------------------------------------
async function getTabletop(req, res, next) {
  try {
    const id = Number(req.params.id);
    // Récupération par id d'abord (sans filtre propriétaire) : le contrôle
    // d'accès est ensuite explicite — un DESTINATAIRE d'un partage « tabletop »
    // doit pouvoir ouvrir l'élément d'un autre utilisateur (accès en
    // consultation).
    const { rows } = await query('SELECT * FROM tabletop_games WHERE id = $1', [id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Jeu de rôle / plateau introuvable.' });
    }
    // Lecture : propriétaire / admin OU destinataire d'un partage « tabletop »
    // (accès en consultation). L'écriture (PUT/DELETE) reste réservée au
    // propriétaire / admin (canEditItem).
    if (!canEditItem(req.user, rows[0].user_id) && !(await canConsult(req.user, rows[0].user_id, 'tabletop'))) {
      return res.status(403).json({ error: 'Seul le propriétaire, un administrateur ou un utilisateur autorisé en consultation peut consulter cet élément.' });
    }
    return res.json({ tabletop: toTabletopDto(rows[0]) });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// POST /api/tabletop — création (couverture en multipart ou URL distante)
// ------------------------------------------------------------
async function createTabletop(req, res, next) {
  try {
    const { error, values } = cleanTabletop(req.body);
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
    let coverUrl = (await resolveTabletopCover(req, null, coverMeta)) ?? null;
    // Repli PROPRE : aucune couverture trouvée/fournie -> emblème local par
    // défaut img/no_jdr.jpg (servi statiquement par le front, même mécanisme que
    // img/no_group.jpg des disques / img/no_title.jpg de la BD). Le chemin est
    // stocké en base (colonne nullable) — jamais un simple placeholder CSS.
    if (!coverUrl) coverUrl = '/img/no_jdr.jpg';

    // ------------------------------------------------------------
    // REGROUPEMENT PARENT / ENFANT (même hiérarchie que disques-sous-artiste
    // et tomes-sous-série BD, mais par NOM de dossier porté sur la ligne) :
    //   - « Suite… » OUI -> enfant du dossier parent_name (saisi) ;
    //   - « Suite… » NON -> jeu autonome (pas de dossier parent).
    // L'image du dossier parent : upload manuel « parentImage » / URL distante,
    // sinon NULL (repli propre img/no_jdr.jpg à l'affichage).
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
      `INSERT INTO tabletop_games (user_id, cover_url, entry_type, title,
                                   system_or_designer, publisher, release_year,
                                   players_min, players_max, playtime_minutes,
                                   min_age, genre_mechanic, format, collection,
                                   status, condition, source, external_id, notes,
                                   added_date, is_suite, parent_name, parent_image)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
               $15, $16, $17, $18, $19, COALESCE($20, CURRENT_DATE),
               $21, $22, $23)
       RETURNING *`,
      [
        req.user.id,
        coverUrl,
        values.entryType,
        values.title,
        values.systemOrDesigner,
        values.publisher,
        values.releaseYear,
        values.playersMin,
        values.playersMax,
        values.playtimeMinutes,
        values.minAge,
        values.genreMechanic,
        values.format,
        values.collection,
        values.status,
        values.condition,
        values.source,
        values.externalId,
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
    // dossier (tous users, MÊME type d'entrée — JDR / plateau isolés) — même
    // pattern que syncArtistEntity des disques.
    if (parentName && parentImage) {
      await propagateParentImage(parentName, parentImage, values.entryType);
    }
    // Dimensions natives + basse résolution de la couverture stockée.
    return res.status(201).json({
      tabletop: toTabletopDto(rows[0]),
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
// PUT /api/tabletop/:id — modification (couverture remplaçable)
// ------------------------------------------------------------
async function updateTabletop(req, res, next) {
  try {
    const id = Number(req.params.id);
    let checkSql = 'SELECT * FROM tabletop_games WHERE id = $1';
    const checkParams = [id];
    if (req.user.role !== 'admin') {
      checkSql += ' AND user_id = $2';
      checkParams.push(req.user.id);
    }
    const { rows } = await query(checkSql, checkParams);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Jeu de rôle / plateau introuvable.' });
    }
    const existing = rows[0];

    const { error, values } = cleanTabletop({
      ...req.body,
      title: req.body.title || existing.title,
      entry_type: req.body.entry_type ?? req.body.entryType ?? existing.entry_type,
    });
    if (error) return res.status(400).json({ error });

    // ------------------------------------------------------------
    // SUPPRESSION EXPLICITE de la couverture (bouton « Retirer le fichier » du
    // formulaire « Modifier le jeu de rôle / plateau ») — drapeau booléen
    // envoyé par le frontend (FormData ou JSON, "true"/true) : PRIME sur toute
    // autre donnée de la requête (fichier « cover », URL distante, chemin local
    // repassé tel quel) : sans cette garde, le COALESCE de l'UPDATE ci-dessous
    // — ou le repli « conserve l'image courante » via coverRemoteUrl —
    // réexposerait l'image que l'utilisateur vient de retirer.
    // ------------------------------------------------------------
    const wantRemoveCover = asBoolean(req.body.remove_cover ?? req.body.removeCover);

    let coverUrl = existing.cover_url;
    // Dimensions natives + basse résolution de la NOUVELLE couverture (remises
    // par resolveTabletopCover via l'objet metaOut ; null si aucune nouvelle
    // couverture — l'ancienne est conservée).
    const coverMeta = {};
    if (wantRemoveCover) {
      // SUPPRESSION EXPLICITE de la couverture : NULL forcé sur cover_url.
      // Un fichier « cover » fourni malgré le drapeau est retiré du volume,
      // et l'ancienne couverture locale est nettoyée (chemin par ligne — jamais
      // partagé avec une autre ligne).
      const upFiles = uploadedFilesOf(req);
      const rejectedCover = upFiles.find((f) => f.fieldname === 'cover');
      if (rejectedCover) {
        try { fs.rmSync(rejectedCover.path, { force: true }); } catch {}
      }
      if (existing.cover_url) removeLocalCover(existing.cover_url);
      coverUrl = null;
    } else {
      const newCover = await resolveTabletopCover(req, existing.cover_url, coverMeta);
      if (newCover !== undefined) {
        // Nouvelle couverture demandée (upload multipart ou URL distante).
        // newCover vaut le chemin stocké final ("/uploads/tabletop/…" ou null —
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
    // sinon NULL (repli propre img/no_jdr.jpg à l'affichage). SUPPRESSION
    // EXPLICITE via le drapeau « remove_parent_image » (PRIME sur toute autre
    // donnée).
    // ------------------------------------------------------------
    const isSuite = values.isSuite;
    let parentName = null;
    if (isSuite) {
      parentName = values.parentName || null;
    }
    // Le dossier change de nom (ou disparaît) : l'ancien dossier est nettoyé
    // (borné au type d'entrée de la ligne — JDR / plateau isolés).
    const oldParentName = String(existing.parent_name || '').trim();
    if (oldParentName && (!parentName || parentName !== oldParentName)) {
      await cleanupParentImageOrphans(oldParentName, null, existing.entry_type);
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
        await clearParentImageGlobally(parentName, values.entryType);
      } else {
        const resolved = await resolveParentImage(req, existing.parent_image || null);
        if (resolved !== undefined) {
          parentImage = resolved ?? null;
          if (parentImage && parentImage !== existing.parent_image) {
            // Nouvelle image du dossier : propagation à TOUS les enfants du
            // même dossier (tous users, MÊME type d'entrée — JDR / plateau
            // isolés) — même pattern que syncArtistEntity.
            await propagateParentImage(parentName, parentImage, values.entryType);
          }
        }
      }
    } else if (existing.parent_image && oldParentName) {
      // Le jeu redevient autonome (pas de dossier) : nettoyage orphelin de
      // l'ancien dossier (l'image reste sur les autres enfants s'il y en a).
      await cleanupParentImageOrphans(oldParentName, null, existing.entry_type);
    }

    const updated = await query(
      `UPDATE tabletop_games SET cover_url=$1, entry_type=$2, title=$3,
                                 system_or_designer=$4, publisher=$5,
                                 release_year=$6, players_min=$7,
                                 players_max=$8, playtime_minutes=$9,
                                 min_age=$10, genre_mechanic=$11, format=$12,
                                 collection=$13, status=$14, condition=$15,
                                 source=$16, external_id=$17, notes=$18,
                                 added_date=COALESCE($19, added_date),
                                 is_suite=$20, parent_name=$21, parent_image=$22
        WHERE id=$23 RETURNING *`,
      [
        coverUrl,
        values.entryType,
        values.title,
        values.systemOrDesigner,
        values.publisher,
        values.releaseYear,
        // Joueurs min/max / durée / âge : écrits EXPLICITEMENT (pas de
        // COALESCE) — le champ vide DOIT pouvoir remettre la colonne à NULL.
        values.playersMin,
        values.playersMax,
        values.playtimeMinutes,
        values.minAge,
        values.genreMechanic,
        // « Format » / « Collection » / « Statut » / « État » : écrits
        // EXPLICITEMENT (pas de COALESCE) — le menu vide (placeholder) DOIT
        // pouvoir remettre la colonne à NULL.
        values.format,
        values.collection,
        values.status,
        values.condition,
        values.source,
        values.externalId,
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
    return res.json({ tabletop: toTabletopDto(updated.rows[0]), imageQuality });
  } catch (err) {
    uploadedFilesOf(req).forEach((f) => {
      if (f && f.path) { try { fs.rmSync(f.path, { force: true }); } catch {} }
    });
    return next(err);
  }
}

// ------------------------------------------------------------
// DELETE /api/tabletop/:id — suppression + nettoyage de la couverture locale
// ------------------------------------------------------------
async function deleteTabletop(req, res, next) {
  try {
    const id = Number(req.params.id);
    let checkSql = 'SELECT * FROM tabletop_games WHERE id = $1';
    const checkParams = [id];
    if (req.user.role !== 'admin') {
      checkSql += ' AND user_id = $2';
      checkParams.push(req.user.id);
    }
    const { rows } = await query(checkSql, checkParams);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Jeu de rôle / plateau introuvable.' });
    }

    const game = rows[0];
    await query('DELETE FROM tabletop_games WHERE id = $1', [id]);
    // Normalise d'abord : les lignes legacy ("//tabletop/…" sans préfixe)
    // restent reconnues comme fichiers locaux et sont nettoyées.
    const storedCover = normalizeStoredCoverPath(game.cover_url);
    if (isLocalTabletopPath(storedCover) || (typeof storedCover === 'string' && storedCover.startsWith('/uploads/'))) {
      removeLocalCover(storedCover);
    }
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listMyTabletops,
  listTabletopsByUser,
  listPublicTabletopsByUser,
  listTabletopSuggestions,
  getTabletop,
  createTabletop,
  updateTabletop,
  deleteTabletop,
  toTabletopDto,
};
