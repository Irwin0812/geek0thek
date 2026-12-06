/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// BIBLIOTHÈQUE LIVRES & MAGAZINES (table `books_magazines`) — même pattern
// que les modules disques (vinyls), BD (comics) et jeux vidéo (video_games) :
//   - UNE SEULE TABLE pour les deux types, distingués par `entry_type`
//     ('book' | 'magazine') ;
//   - métadonnées communes : titre, série/magazine, auteur/éditeur,
//     ISBN/ISSN, genre, format, collection, statut, état, notes ;
//   - métadonnées MAGAZINES : numéro (issue_number), périodicité, date /
//     année de parution ;
//   - couvertures stockées LOCALEMENT dans <uploads>/books/ (upload multipart
//     champ « cover » OU URL distante téléchargée, conversion WebP incluse) ;
//   - date d'ajout métier `added_date` (défaut = jour de la création) ;
//   - suggestions (menus déroulants du formulaire) : valeurs dédupliquées +
//     triées des magazines/séries, auteurs, éditeurs, genres, formats,
//     collections, statuts et états déjà présents dans la collection courante ;
//   - partage granulaire public via users.share_books (vue
//     public_books_magazines).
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
// Recherche LIVRES : réutilisation du client BD existant (Google Books +
// Open Library en cascade/fusion — cf. utils/isbnClient.js).
const { searchByIsbn, searchByQuery } = require('../utils/isbnClient');
// Recherche MAGAZINES / NUMÉROS : Internet Archive + Open Library + OpenAlex
// (cf. utils/magazineClient.js) — toujours non bloquant (pré-remplissage
// manuel garanti).
const { searchMagazine } = require('../utils/magazineClient');

// Sous-dossier des couvertures livres & magazines dans le volume de uploads.
const BOOKS_UPLOAD_SUBDIR = 'books';

/** Chemin local « /uploads/books/<fichier> » (couverture d'un livre/magazine). */
function isLocalBookPath(value) {
  return (
    typeof value === 'string' &&
    value.startsWith(`/uploads/${BOOKS_UPLOAD_SUBDIR}/`)
  );
}

/**
 * Normalise un chemin de couverture stocké en base.
 * Répare les formats legacy écrits par d'anciennes versions :
 *  - "/books/<fichier>" -> "/uploads/books/<fichier>" ;
 *  - une URL complète servie par ce site (http://…/uploads/books/…)
 *    -> chemin local.
 * Les chemins déjà valides et les vraies URL distantes sont inchangés.
 */
function normalizeStoredCoverPath(value) {
  const raw = String(value || '').trim();
  if (/^https?:\/\//i.test(raw)) {
    // URL complète servie PAR CE SITE (http://…/uploads/books/…) : on ne garde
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
  // Emblème par défaut local (img/no_title.jpg, réutilisé depuis la BD) : servi
  // statiquement par le front (dist/img), JAMAIS stocké dans le volume de
  // uploads — on le conserve tel quel (le repli legacy ci-dessous le tronquerait
  // en "/uploads/img/…").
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
 * Année de parution envoyée par le frontend : entier 4 chiffres conservé,
 * toute autre valeur (vide, hors plage, non numérique) -> null.
 */
function parseReleaseYear(value) {
  const n = Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isInteger(n) && n >= 1000 && n <= 9999 ? n : null;
}

/**
 * ISBN (livre) / ISSN (magazine) : chiffres + X final toléré (ISBN-10),
 * toute autre valeur -> null.
 */
function parseIsbnIssn(value) {
  const s = String(value ?? '').replace(/[^0-9Xx]/g, '').trim();
  return s || null;
}

// Types d'entrée valides de la collection (colonne entry_type, CHECK en base).
const ENTRY_TYPES = ['book', 'magazine'];

/**
 * Passage de la ligne SQL (snake_case) au DTO consommé par le frontend.
 * Exporté tel quel : le registre dashboard (MEDIA_SOURCES, clé « books »)
 * s'y branche directement (cf. controllers/dashboardController.js).
 */
function toBookMagazineDto(row) {
  return {
    id: row.id,
    userId: row.user_id,
    // Normalise les chemins legacy pour que l'image soit servie par le volume
    // statique /uploads.
    coverUrl: normalizeStoredCoverPath(row.cover_url),
    // Type d'entrée : 'book' (livre) ou 'magazine' (numéro de magazine).
    entryType: row.entry_type || 'book',
    // Titre du livre OU titre du numéro de magazine.
    title: row.title,
    // Nom de la série (livre) OU nom du magazine (ex. « Sciences et Vie »).
    seriesOrMagazine: row.series_or_magazine || null,
    // Numéro du magazine (ex. « 4 », « HS 12 ») — null pour un livre.
    issueNumber: row.issue_number || null,
    // Périodicité du magazine (Mensuel, Bimensuel, Trimestriel…) — null pour
    // un livre.
    periodicity: row.periodicity || null,
    // Date de parution complète (AAAA-MM-JJ) ou null.
    publicationDate: row.publication_date || null,
    // Année de parution seule (menu déroulant du formulaire) ou null.
    releaseYear: row.release_year != null ? Number(row.release_year) : null,
    // Auteur (livre) OU éditeur (magazine).
    authorOrPublisher: row.author_or_publisher || null,
    // ISBN (livre) OU ISSN (magazine).
    isbnIssn: row.isbn_issn || null,
    genre: row.genre || null,
    // « Format » : clé normalisée indépendante de la langue (null si menu
    // vide) — le frontend traduit l'affichage.
    format: row.format || null,
    collection: row.collection || null,
    status: row.status || null,
    condition: row.condition || null,
    notes: row.notes || null,
    // Date d'ajout à la collection (DATE métier, jamais l'horodatage technique).
    addedDate: row.added_date,
    createdAt: row.created_at,
    // ------------------------------------------------------------
    // REGROUPEMENT PARENT / ENFANT (dossier parent — même hiérarchie que
    // films-sous-dossier, disques-sous-artiste et tomes-sous-série BD) :
    //   - isSuite     : livres « Suite… » OUI/NON (NON = livre autonome).
    //                   Les MAGAZINES sont regroupés AUTOMATIQUEMENT sous leur
    //                   magazine (pas de drapeau côté frontend).
    //   - parentName  : nom du DOSSIER PARENT (clé de regroupement niveau 1) —
    //                   pour un magazine : nom du magazine, repli sur le titre.
    //   - parentImage : image / logo du DOSSIER PARENT (upload manuel ou
    //                   auto-import Internet Archive / Open Library pour les
    //                   magazines ; null -> repli propre img/no_title.jpg).
    // ------------------------------------------------------------
    isSuite: Boolean(row.is_suite),
    parentName: row.parent_name || null,
    parentImage: row.parent_image || null,
  };
}

/**
 * Valide les champs d'un livre / magazine. Retourne { error } ou { values }.
 */
function cleanBookMagazine(body) {
  const title = String(body.title || '').trim();
  if (!title) {
    return { error: 'Le champ Titre est obligatoire.' };
  }
  // Type d'entrée : valeur connue conservée, toute autre -> 'book' (défaut).
  const entryTypeRaw = String(body.entry_type ?? body.entryType ?? 'book')
    .trim()
    .toLowerCase();
  const values = {
    title,
    entryType: ENTRY_TYPES.includes(entryTypeRaw) ? entryTypeRaw : 'book',
    seriesOrMagazine: body.series_or_magazine || body.seriesOrMagazine
      ? String(body.series_or_magazine || body.seriesOrMagazine).trim()
      : null,
    issueNumber: body.issue_number || body.issueNumber
      ? String(body.issue_number || body.issueNumber).trim()
      : null,
    periodicity: body.periodicity ? String(body.periodicity).trim() : null,
    publicationDate: parseDateValue(
      body.publication_date ?? body.publicationDate
    ),
    releaseYear: parseReleaseYear(body.release_year ?? body.releaseYear),
    authorOrPublisher: body.author_or_publisher || body.authorOrPublisher
      ? String(body.author_or_publisher || body.authorOrPublisher).trim()
      : null,
    isbnIssn: parseIsbnIssn(body.isbn_issn ?? body.isbnIssn),
    genre: body.genre ? String(body.genre).trim() : null,
    format: body.format ? String(body.format).trim() : null,
    collection: body.collection ? String(body.collection).trim() : null,
    status: body.status ? String(body.status).trim() : null,
    condition: body.condition ? String(body.condition).trim() : null,
    notes: body.notes ? String(body.notes).trim() : null,
    // « Date d'ajout » (AAAA-MM-JJ) : null -> le SQL insère CURRENT_DATE.
    addedDate: parseDateValue(body.added_date || body.addedDate),
    // ------------------------------------------------------------
    // REGROUPEMENT PARENT / ENFANT (dossier parent — même hiérarchie que
    // films-sous-dossier, disques-sous-artiste et tomes-sous-série BD) :
    //   - isSuite    : livres « Suite… » OUI/NON (NON = livre autonome, pas de
    //                  dossier parent ; OUI = enfant du dossier parent_name).
    //                  Les MAGAZINES sont regroupés AUTOMATIQUEMENT (le
    //                  contrôleur force is_suite=true et parent_name = nom du
    //                  magazine si vide) — pas de drapeau côté formulaire.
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
 * Détermine la couverture du LIVRE / MAGAZINE :
 * - fichier téléversé (field "cover")        -> /uploads/books/<fichier>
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
 *   - chemin "/uploads/books/<fichier>" (nouvelle couverture)
 *   - null       (aucune couverture — création sans couverture, ou échec
 *                 du téléchargement d'une URL distante)
 *   - undefined  (aucune modification demandée : on garde celle d'avant)
 * @param {object} [metaOut] objet optionnel rempli avec `{ width, height,
 *   isLowRes }` (dimensions natives de la NOUVELLE couverture ; null si aucune
 *   nouvelle couverture ou image illisible par sharp).
 */
async function resolveBookCover(req, existingCover = null, metaOut) {
  if (metaOut && typeof metaOut === 'object') {
    metaOut.width = null;
    metaOut.height = null;
    metaOut.isLowRes = false;
  }
  // ⚠ « fields() » : req.files est un OBJET { champ: [fichier…] } — jamais
  // une liste (uploadedFilesOf gère les deux formes).
  const coverFile = uploadedFileOf(req, 'cover');
  if (coverFile) {
    // Multer route vers uploads/books/ (voir middlewares/upload.js) : on
    // retourne le chemin d'accès HTTP exact "/uploads/books/<fichier>".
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
    return rel ? `/uploads/${rel}` : `/uploads/${BOOKS_UPLOAD_SUBDIR}/${path.basename(coverFile.path)}`;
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
      return await downloadCoverImageToDir(remoteUrl, BOOKS_UPLOAD_SUBDIR, '.jpg', metaOut);
    } catch (err) {
      console.warn(`[livres] Téléchargement de la couverture impossible (${err.message}) : on conserve la couverture d'avant.`);
      return null;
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

/**
 * Supprime le fichier local de couverture s'il existe.
 * Gère les chemins "/uploads/books/<fichier>" (nouveaux) et les anciens
 * "/uploads/<fichier>" stockés avant le sous-dossier "books/". Délégation au
 * service GÉNÉRIQUE de nettoyage (imageCleanupService.deleteLocalUploadFile,
 * legacySubdir « books ») — même sémantique que pour les autres entités.
 */
function removeLocalCover(coverUrl) {
  const raw = normalizeStoredCoverPath(coverUrl);
  if (!isLocalBookPath(raw) && !(typeof raw === 'string' && raw.startsWith('/uploads/'))) return;
  deleteLocalUploadFile(raw, BOOKS_UPLOAD_SUBDIR);
}

// ------------------------------------------------------------
// IMAGE DU DOSSIER PARENT (colonne parent_image — même hiérarchie que
// disques-sous-artiste et tomes-sous-série BD, mais par NOM de dossier porté
// directement sur books_magazines.parent_name, sans entité séparée) :
//   - champ multipart « parentImage »  -> /uploads/books/<fichier> (WebP) ;
//   - champ « parentRemoteUrl » http(s) -> téléchargement + stockage local
//     (repli PROPRE sur l'URL distante si le téléchargement échoue) ;
//   - rien                             -> undefined : on conserve celle d'avant.
// L'image est PARTAGÉE entre toutes les lignes du même dossier parent (tous
// users) : une modification se propage à TOUS les enfants du dossier (cf.
// propagateParentImage, même pattern que syncArtistEntity des disques).
// ------------------------------------------------------------

/** Détermine l'image du DOSSIER PARENT (sémantique identique à resolveBookCover). */
async function resolveParentImage(req, existingImage = null) {
  const file = uploadedFileOf(req, 'parentImage');
  if (file) {
    // Multer route vers uploads/books/ (le champ « parentImage » n'a pas de
    // destination dédiée — même volume que les couvertures livres & magazines).
    // ⚙ CONVERSION WEBP : même pipeline que la couverture (qualité 85, max
    // 1000×1000 px) — seul le format compressé reste sur le volume.
    file.path = await convertFileToWebP(file.path, { sharpen: resolveSharpenOption(req.body.sharpen) });
    const rel = path.relative(env.uploadDir, file.path).split(path.sep).join('/');
    return rel ? `/uploads/${rel}` : `/uploads/${BOOKS_UPLOAD_SUBDIR}/${path.basename(file.path)}`;
  }
  const remoteUrl = normalizeStoredCoverPath(req.body.parentRemoteUrl);
  if (!remoteUrl) {
    return undefined; // pas de nouvelle image demandée
  }
  if (/^https?:\/\//i.test(remoteUrl)) {
    try {
      const { downloadCoverImageToDir } = require('../utils/musicBrainzClient');
      const localPath = await downloadCoverImageToDir(remoteUrl, BOOKS_UPLOAD_SUBDIR, '.jpg');
      console.log(`[livres] Image du dossier parent téléchargée localement : ${localPath}`);
      return localPath;
    } catch (err) {
      console.warn(`[livres] Téléchargement de l'image du dossier parent impossible (${err.message}) : repli sur l'URL distante ${remoteUrl}`);
      return remoteUrl;
    }
  }
  // Chemin LOCAL : exploité uniquement s'il EST l'image courante ; toute autre
  // valeur locale (repli générique poussé avec un état obsolète) -> null.
  return remoteUrl === normalizeStoredCoverPath(existingImage || null) ? undefined : null;
}

/**
 * AUTO-IMPORT de l'image du DOSSIER PARENT pour un MAGAZINE (règle métier : les
 * magazines sont regroupés AUTOMATIQUEMENT sous leur magazine, image importée
 * automatiquement si disponible — même pattern que l'auto-récupération des
 * images de série BD). Source : première couverture trouvée par searchMagazine
 * (Internet Archive /services/img/<id> ou Open Library covers.openlibrary.org)
 * téléchargée localement. Non bloquant : toute panne (source injoignable,
 * aucune couverture, téléchargement impossible…) est absorbée — le dossier
 * retombe sur l'emblème par défaut img/no_title.jpg à l'affichage.
 */
async function autoFetchMagazineParentImage(magazineName, issn) {
  const name = String(magazineName || '').trim();
  if (!name) return null;
  try {
    const { results } = await searchMagazine({ magazine: name, issn: issn || undefined });
    const withCover = (results || []).find((r) => r && r.cover_url);
    if (!withCover) return null;
    const { downloadCoverImageToDir } = require('../utils/musicBrainzClient');
    const localPath = await downloadCoverImageToDir(withCover.cover_url, BOOKS_UPLOAD_SUBDIR, '.jpg');
    console.log(`[livres] Image du dossier parent (magazine « ${name} ») importée automatiquement (${withCover.source}) : ${localPath}`);
    return localPath;
  } catch (err) {
    console.warn(`[livres] Auto-import de l'image du dossier parent impossible (${name}) : ${err.message} — repli sur l'emblème par défaut.`);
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
    `SELECT DISTINCT parent_image AS img FROM books_magazines
     WHERE parent_image ~ '^/uploads/' AND btrim(parent_name) = $1`,
    [name]
  );
  await query(
    'UPDATE books_magazines SET parent_image = $2 WHERE btrim(parent_name) = $1',
    [name, parentImage]
  );
  for (const r of oldFiles.rows) {
    if (!r.img || r.img === parentImage) continue;
    await deleteOrphanedUpload(r.img, 'books_magazines', 'parent_image');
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
    `SELECT DISTINCT parent_image AS img FROM books_magazines
     WHERE parent_image ~ '^/uploads/' AND btrim(parent_name) = $1`,
    [name]
  );
  await query(
    'UPDATE books_magazines SET parent_image = NULL WHERE btrim(parent_name) = $1',
    [name]
  );
  for (const r of oldFiles.rows) {
    if (!r.img) continue;
    await deleteOrphanedUpload(r.img, 'books_magazines', 'parent_image');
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
      `SELECT DISTINCT parent_image AS img FROM books_magazines
       WHERE parent_image ~ '^/uploads/' AND btrim(parent_name) = $1`,
      [name]
    );
    for (const r of oldFiles.rows) {
      if (!r.img || r.img === currentImage) continue;
      await deleteOrphanedUpload(r.img, 'books_magazines', 'parent_image');
    }
  } catch (err) {
    console.warn(`[livres] Orphan check image du dossier parent impossible (${name}) :`, err.message);
  }
}

/**
 * Valeurs distinctes + triées d'une colonne de la collection courante
 * (menus déroulants du formulaire « Ajouter / modifier un livre ou magazine »).
 */
async function distinctValuesOf(column, userId, entryType = null) {
  let sql = `SELECT DISTINCT btrim(${column}) AS value FROM books_magazines WHERE user_id = $1 AND ${column} IS NOT NULL AND btrim(${column}) <> ''`;
  const params = [userId];
  if (entryType) {
    params.push(entryType);
    sql += ` AND entry_type = $${params.length}`;
  }
  const { rows } = await query(sql, params);
  return rows.map((r) => r.value).sort((a, b) => a.localeCompare(b, 'fr'));
}

// ------------------------------------------------------------
// GET /api/books — collection livres & magazines de l'utilisateur courant
// ?q= recherche sur titre, série/magazine, auteur/éditeur, genre, ISBN/ISSN
// ?type= filtre par type d'entrée ('book' | 'magazine')
// ------------------------------------------------------------
async function listMyBooks(req, res, next) {
  try {
    const q = String(req.query.q || '').trim();
    const type = String(req.query.type || '').trim().toLowerCase();
    let sql = 'SELECT * FROM books_magazines WHERE user_id = $1';
    const params = [req.user.id];
    if (ENTRY_TYPES.includes(type)) {
      params.push(type);
      sql += ` AND entry_type = $${params.length}`;
    }
    if (q) {
      params.push(`%${q}%`);
      sql += ` AND (title ILIKE $${params.length} OR series_or_magazine ILIKE $${params.length}
                     OR author_or_publisher ILIKE $${params.length}
                     OR genre ILIKE $${params.length} OR isbn_issn ILIKE $${params.length})`;
    }
    sql += ' ORDER BY created_at DESC';
    const { rows } = await query(sql, params);
    return res.json({ books: rows.map(toBookMagazineDto), total: rows.length });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// GET /api/books/user/:userId — collection livres & magazines d'un UTILISATEUR
// DONNÉ. Propriétaire ou admin uniquement (l'admin gère toutes les
// collections), ou destinataire d'un partage de bibliothèque « books ».
// ------------------------------------------------------------
async function listBooksByUser(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    // Accès : propriétaire / admin (canEditItem) OU destinataire d'un partage
    // de bibliothèque « books » (accès en consultation, cf. library_shares).
    if (!canEditItem(req.user, userId) && !(await canConsult(req.user, userId, 'books'))) {
      return res.status(403).json({ error: 'Accès réservé au propriétaire, à un administrateur ou à un utilisateur autorisé en consultation.' });
    }
    const q = String(req.query.q || '').trim();
    const type = String(req.query.type || '').trim().toLowerCase();
    let sql = 'SELECT * FROM books_magazines WHERE user_id = $1';
    const params = [userId];
    if (ENTRY_TYPES.includes(type)) {
      params.push(type);
      sql += ` AND entry_type = $${params.length}`;
    }
    if (q) {
      params.push(`%${q}%`);
      sql += ` AND (title ILIKE $${params.length} OR series_or_magazine ILIKE $${params.length}
                     OR author_or_publisher ILIKE $${params.length}
                     OR genre ILIKE $${params.length} OR isbn_issn ILIKE $${params.length})`;
    }
    sql += ' ORDER BY created_at DESC';
    const { rows } = await query(sql, params);
    const { rows: ownerRows } = await query(
      'SELECT id, login, first_name, last_name FROM users WHERE id = $1',
      [userId]
    );
    const owner = ownerRows[0] || { id: userId, login: '—', firstName: '', lastName: '' };
    return res.json({
      books: rows.map(toBookMagazineDto),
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
// GET /api/books/public/user/:userId — livres & magazines d'une collection
// publique (visible uniquement si l'utilisateur a activé la visibilité
// publique ET le partage granulaire share_books)
// ------------------------------------------------------------
async function listPublicBooksByUser(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    const { rows } = await query(
      'SELECT id, first_name, last_name, is_public, share_books FROM users WHERE id = $1',
      [userId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Utilisateur introuvable.' });
    }
    if (!rows[0].is_public) {
      return res.status(403).json({ error: 'Cette collection est privée.' });
    }
    // Partage granulaire : l'utilisateur peut partager ses disques / BD ET
    // masquer ses livres & magazines — la page publique ne doit alors renvoyer
    // qu'un [] neutre (les appels se font en parallèle sans savoir ce que
    // chaque user partage).
    if (rows[0].share_books === false) {
      return res.json({
        owner: { firstName: rows[0].first_name, lastName: rows[0].last_name },
        books: [],
        total: 0,
      });
    }

    const result = await query(
      'SELECT * FROM books_magazines WHERE user_id = $1 ORDER BY created_at DESC',
      [userId]
    );
    return res.json({
      owner: { firstName: rows[0].first_name, lastName: rows[0].last_name },
      books: result.rows.map(toBookMagazineDto),
      total: result.rows.length,
    });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// GET /api/books/suggestions — valeurs dédupliquées + triées des menus
// déroulants du formulaire (magazines/séries, auteurs, éditeurs, genres,
// formats, collections, statuts, états) déjà présents dans la collection
// courante. Les auteurs sont bornés aux entrées 'book' et les éditeurs aux
// entrées 'magazine' (même colonne author_or_publisher, sémantique différente
// selon le type). DOIT rester déclaré AVANT « /:id » (cf. routes).
// ------------------------------------------------------------
async function listBookSuggestions(req, res, next) {
  try {
    const [seriesOrMagazines, authors, publishers, genres, formats, collections, statuses, conditions, parentFolders] = await Promise.all([
      distinctValuesOf('series_or_magazine', req.user.id),
      distinctValuesOf('author_or_publisher', req.user.id, 'book'),
      distinctValuesOf('author_or_publisher', req.user.id, 'magazine'),
      distinctValuesOf('genre', req.user.id),
      distinctValuesOf('format', req.user.id),
      distinctValuesOf('collection', req.user.id),
      distinctValuesOf('status', req.user.id),
      distinctValuesOf('condition', req.user.id),
      // DOSSIERS PARENTS existants de CETTE bibliothèque (books_magazines) :
      // alimentent le menu déroulant saisissable « Nom du dossier parent » —
      // cloisonnement strict par bibliothèque (jamais d'autres tables). Pas de
      // filtre entry_type : un dossier peut être MIXTE (livres + magazines, cf.
      // groupBooksByParent) et un livre « Suite… » OUI peut rejoindre n'importe
      // quel dossier existant de la bibliothèque.
      distinctValuesOf('parent_name', req.user.id),
    ]);
    return res.json({
      seriesOrMagazines,
      authors,
      publishers,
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
// GET /api/books/:id — détail d'un livre / magazine (propriétaire ou admin)
// ------------------------------------------------------------
async function getBook(req, res, next) {
  try {
    const id = Number(req.params.id);
    // Récupération par id d'abord (sans filtre propriétaire) : le contrôle
    // d'accès est ensuite explicite — un DESTINATAIRE d'un partage « books »
    // doit pouvoir ouvrir l'élément d'un autre utilisateur (accès en
    // consultation).
    const { rows } = await query('SELECT * FROM books_magazines WHERE id = $1', [id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Livre / magazine introuvable.' });
    }
    // Lecture : propriétaire / admin OU destinataire d'un partage « books »
    // (accès en consultation). L'écriture (PUT/DELETE) reste réservée au
    // propriétaire / admin (canEditItem).
    if (!canEditItem(req.user, rows[0].user_id) && !(await canConsult(req.user, rows[0].user_id, 'books'))) {
      return res.status(403).json({ error: 'Seul le propriétaire, un administrateur ou un utilisateur autorisé en consultation peut consulter cet élément.' });
    }
    return res.json({ book: toBookMagazineDto(rows[0]) });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// POST /api/books — création (couverture en multipart ou URL distante)
// ------------------------------------------------------------
async function createBook(req, res, next) {
  try {
    const { error, values } = cleanBookMagazine(req.body);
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
    let coverUrl = (await resolveBookCover(req, null, coverMeta)) ?? null;
    // Repli PROPRE : aucune couverture trouvée/fournie -> emblème local par
    // défaut img/no_title.jpg (réutilisé depuis la BD, servi statiquement par le
    // front). Le chemin est stocké en base (colonne nullable) — jamais un simple
    // placeholder CSS.
    if (!coverUrl) coverUrl = '/img/no_title.jpg';

    // ------------------------------------------------------------
    // REGROUPEMENT PARENT / ENFANT (même hiérarchie que disques-sous-artiste
    // et tomes-sous-série BD, mais par NOM de dossier porté sur la ligne) :
    //   - LIVRE « Suite… » OUI  -> enfant du dossier parent_name (saisi) ;
    //   - LIVRE « Suite… » NON  -> livre autonome (pas de dossier parent) ;
    //   - MAGAZINE              -> regroupé AUTOMATIQUEMENT : pas de drapeau,
    //     le dossier parent est le NOM DU MAGAZINE (series_or_magazine), repli
    //     sur le titre si vide.
    // L'image du dossier parent : upload manuel « parentImage » / URL distante,
    // sinon AUTO-IMPORT Internet Archive / Open Library pour les magazines
    // (couverture trouvée par searchMagazine), sinon NULL (repli propre
    // img/no_title.jpg à l'affichage).
    // ------------------------------------------------------------
    const isMagazine = values.entryType === 'magazine';
    const isSuite = isMagazine ? true : values.isSuite;
    let parentName = null;
    if (isSuite) {
      parentName = values.parentName || (isMagazine ? (values.seriesOrMagazine || values.title) : null);
    }
    let parentImage = null;
    if (parentName) {
      const resolved = await resolveParentImage(req, null);
      if (resolved !== undefined) {
        parentImage = resolved ?? null;
      } else if (isMagazine) {
        // MAGAZINE sans image fournie : AUTO-IMPORT de la couverture trouvée
        // par searchMagazine (Internet Archive / Open Library — non bloquant).
        parentImage = await autoFetchMagazineParentImage(parentName, values.isbnIssn);
      }
    }

    // ⚠ added_date : NOT NULL DEFAULT CURRENT_DATE. Un paramètre NULL envoyé
    // EXPLICITEMENT l'emporte sur le DEFAULT de la colonne -> « null value in
    // column "added_date" violates not-null constraint ». On applique donc la
    // COALESCE dans le SQL lui-même : valeur fournie -> conservée, sinon
    // CURRENT_DATE.
    const { rows } = await query(
      `INSERT INTO books_magazines (user_id, cover_url, entry_type, title,
                                    series_or_magazine, issue_number, periodicity,
                                    publication_date, release_year,
                                    author_or_publisher, isbn_issn, genre, format,
                                    collection, status, condition, notes, added_date,
                                    is_suite, parent_name, parent_image)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
               $16, $17, COALESCE($18, CURRENT_DATE), $19, $20, $21)
       RETURNING *`,
      [
        req.user.id,
        coverUrl,
        values.entryType,
        values.title,
        values.seriesOrMagazine,
        values.issueNumber,
        values.periodicity,
        values.publicationDate,
        values.releaseYear,
        values.authorOrPublisher,
        values.isbnIssn,
        values.genre,
        values.format,
        values.collection,
        values.status,
        values.condition,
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
      book: toBookMagazineDto(rows[0]),
      imageQuality: { width: coverMeta.width ?? null, height: coverMeta.height ?? null, isLowRes: Boolean(coverMeta.isLowRes) },
    });
  } catch (err) {
    // Conflit d'ISBN/ISSN dans la collection de l'utilisateur : message clair.
    if (err.code === '23505') {
      uploadedFilesOf(req).forEach((f) => {
        if (f && f.path) { try { fs.rmSync(f.path, { force: true }); } catch {} }
      });
      return res.status(409).json({ error: 'Cet ISBN / ISSN est déjà présent dans votre collection.' });
    }
    // Nettoie les fichiers téléversés si l'insertion échoue.
    uploadedFilesOf(req).forEach((f) => {
      if (f && f.path) { try { fs.rmSync(f.path, { force: true }); } catch {} }
    });
    return next(err);
  }
}

// ------------------------------------------------------------
// PUT /api/books/:id — modification (couverture remplaçable)
// ------------------------------------------------------------
async function updateBook(req, res, next) {
  try {
    const id = Number(req.params.id);
    let checkSql = 'SELECT * FROM books_magazines WHERE id = $1';
    const checkParams = [id];
    if (req.user.role !== 'admin') {
      checkSql += ' AND user_id = $2';
      checkParams.push(req.user.id);
    }
    const { rows } = await query(checkSql, checkParams);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Livre / magazine introuvable.' });
    }
    const existing = rows[0];

    const { error, values } = cleanBookMagazine({
      ...req.body,
      title: req.body.title || existing.title,
      entry_type: req.body.entry_type ?? req.body.entryType ?? existing.entry_type,
    });
    if (error) return res.status(400).json({ error });

    // ------------------------------------------------------------
    // SUPPRESSION EXPLICITE de la couverture (bouton « Retirer le fichier » du
    // formulaire « Modifier le livre / magazine ») — drapeau booléen envoyé
    // par le frontend (FormData ou JSON, "true"/true) : PRIME sur toute autre
    // donnée de la requête (fichier « cover », URL distante, chemin local
    // repassé tel quel) : sans cette garde, le COALESCE de l'UPDATE ci-dessous
    // — ou le repli « conserve l'image courante » via coverRemoteUrl —
    // réexposerait l'image que l'utilisateur vient de retirer.
    // ------------------------------------------------------------
    const wantRemoveCover = asBoolean(req.body.remove_cover ?? req.body.removeCover);

    let coverUrl = existing.cover_url;
    // Dimensions natives + basse résolution de la NOUVELLE couverture (remises
    // par resolveBookCover via l'objet metaOut ; null si aucune nouvelle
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
      const newCover = await resolveBookCover(req, existing.cover_url, coverMeta);
      if (newCover !== undefined) {
        // Nouvelle couverture demandée (upload multipart ou URL distante).
        // newCover vaut le chemin stocké final ("/uploads/books/…" ou null —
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
    //   - LIVRE « Suite… » OUI  -> enfant du dossier parent_name (saisi) ;
    //   - LIVRE « Suite… » NON  -> livre autonome (pas de dossier parent) ;
    //   - MAGAZINE              -> regroupé AUTOMATIQUEMENT : pas de drapeau,
    //     le dossier parent est le NOM DU MAGAZINE (series_or_magazine), repli
    //     sur le titre si vide.
    // L'image du dossier parent : upload manuel « parentImage » / URL distante,
    // sinon AUTO-IMPORT Internet Archive / Open Library pour les magazines
    // (couverture trouvée par searchMagazine), sinon NULL (repli propre
    // img/no_title.jpg à l'affichage). SUPPRESSION EXPLICITE via le drapeau
    // « remove_parent_image » (PRIME sur toute autre donnée).
    // ------------------------------------------------------------
    const isMagazine = values.entryType === 'magazine';
    const isSuite = isMagazine ? true : values.isSuite;
    let parentName = null;
    if (isSuite) {
      parentName = values.parentName || (isMagazine ? (values.seriesOrMagazine || values.title) : null);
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
        } else if (isMagazine && !existing.parent_image) {
          // MAGAZINE sans image : AUTO-IMPORT de la couverture trouvée par
          // searchMagazine (Internet Archive / Open Library — non bloquant).
          const auto = await autoFetchMagazineParentImage(parentName, values.isbnIssn);
          if (auto) {
            parentImage = auto;
            await propagateParentImage(parentName, auto);
          }
        }
      }
    } else if (existing.parent_image && oldParentName) {
      // Le livre redevient autonome (pas de dossier) : nettoyage orphelin de
      // l'ancien dossier (l'image reste sur les autres enfants s'il y en a).
      await cleanupParentImageOrphans(oldParentName, null);
    }

    const updated = await query(
      `UPDATE books_magazines SET cover_url=$1, entry_type=$2, title=$3,
                                  series_or_magazine=$4, issue_number=$5,
                                  periodicity=$6, publication_date=$7,
                                  release_year=$8, author_or_publisher=$9,
                                  isbn_issn=$10, genre=$11, format=$12,
                                  collection=$13, status=$14, condition=$15,
                                  notes=$16, added_date=COALESCE($17, added_date),
                                  is_suite=$18, parent_name=$19, parent_image=$20
         WHERE id=$21 RETURNING *`,
      [
        coverUrl,
        values.entryType,
        values.title,
        values.seriesOrMagazine,
        values.issueNumber,
        values.periodicity,
        values.publicationDate,
        values.releaseYear,
        values.authorOrPublisher,
        // ISBN/ISSN : écrit EXPLICITEMENT (le champ vide DOIT pouvoir remettre
        // la colonne à NULL).
        values.isbnIssn,
        values.genre,
        // « Format » / « Collection » / « Statut » / « État » : écrits
        // EXPLICITEMENT (pas de COALESCE) — le menu vide (placeholder) DOIT
        // pouvoir remettre la colonne à NULL.
        values.format,
        values.collection,
        values.status,
        values.condition,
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
    return res.json({ book: toBookMagazineDto(updated.rows[0]), imageQuality });
  } catch (err) {
    // Conflit d'ISBN/ISSN (changement vers un identifiant déjà présent dans la
    // collection de l'utilisateur).
    if (err.code === '23505') {
      uploadedFilesOf(req).forEach((f) => {
        if (f && f.path) { try { fs.rmSync(f.path, { force: true }); } catch {} }
      });
      return res.status(409).json({ error: 'Cet ISBN / ISSN est déjà présent dans votre collection.' });
    }
    uploadedFilesOf(req).forEach((f) => {
      if (f && f.path) { try { fs.rmSync(f.path, { force: true }); } catch {} }
    });
    return next(err);
  }
}

// ------------------------------------------------------------
// DELETE /api/books/:id — suppression + nettoyage de la couverture locale
// ------------------------------------------------------------
async function deleteBook(req, res, next) {
  try {
    const id = Number(req.params.id);
    let checkSql = 'SELECT * FROM books_magazines WHERE id = $1';
    const checkParams = [id];
    if (req.user.role !== 'admin') {
      checkSql += ' AND user_id = $2';
      checkParams.push(req.user.id);
    }
    const { rows } = await query(checkSql, checkParams);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Livre / magazine introuvable.' });
    }

    const book = rows[0];
    await query('DELETE FROM books_magazines WHERE id = $1', [id]);
    // Normalise d'abord : les lignes legacy ("//books/…" sans préfixe)
    // restent reconnues comme fichiers locaux et sont nettoyées.
    const storedCover = normalizeStoredCoverPath(book.cover_url);
    if (isLocalBookPath(storedCover) || (typeof storedCover === 'string' && storedCover.startsWith('/uploads/'))) {
      removeLocalCover(storedCover);
    }
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// RECHERCHE LIVRES — réutilisation des APIs BD existantes (Google Books +
// Open Library en cascade/fusion via isbnClient) : les fiches « ComicPrefill »
// sont normalisées au format livre { title, author, publisher, release_year,
// isbn, cover_url, source } pour le pré-remplissage du formulaire « Ajouter un
// livre ». Mêmes routes que les BD mais sans le vocabulaire BD (série/tome/
// dessinateurs) : un livre n'a qu'un auteur et une année de parution.
// ------------------------------------------------------------

/**
 * Normalise une fiche « ComicPrefill » (isbnClient) au format LIVRE :
 *   { title, author, publisher, release_year, isbn, synopsis, cover_url, source }
 * - author  = auteurs (1er) — les dessinateurs (illustrators) sont ignorés ;
 * - release_year = année extraite de release_date (AAAA-MM-JJ strict) ;
 * - synopsis = résumé nettoyé (description Google Books / notes Open Library),
 *   pré-remplit le champ « Résumé » du formulaire (vide si absent) ;
 * - cover_url = URL distante ou chemin local générique (jamais undefined).
 */
function toBookPrefill(record) {
  if (!record || typeof record !== 'object') return null;
  const text = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
  const releaseDate = text(record.release_date);
  const yearMatch = releaseDate.match(/^(\d{4})/);
  return {
    title: text(record.title),
    author: text(record.authors),
    publisher: text(record.publisher),
    release_year: yearMatch ? Number(yearMatch[1]) : null,
    isbn: String(record.isbn ?? '').replace(/[^0-9xX]/g, ''),
    synopsis: text(record.synopsis) || null,
    cover_url: text(record.cover_image) || null,
    source: text(record.source),
  };
}

// ------------------------------------------------------------
// GET /api/books-magazines/search?isbn=<isbn> — recherche LIVRE par ISBN
// (réutilise searchByIsbn : Google Books d'abord, Open Library en secours).
// Renvoie 200 + { success: true, data } (data = fiche normalisée) ou
// 404 { code: 'book-not-found' } si aucun fournisseur ne trouve la fiche.
// ------------------------------------------------------------
async function searchBookByIsbn(req, res, next) {
  try {
    const isbn = String(req.query.isbn || '').trim();
    if (!isbn) {
      return res.status(400).json({ error: 'Le paramètre « isbn » est requis.' });
    }
    console.log(`[livres] GET /api/books-magazines/search?isbn=${isbn}`);

    const record = await searchByIsbn(isbn);
    if (!record || !record.title) {
      console.log(`[livres] Recherche ISBN ${isbn} : aucun fournisseur ne propose de fiche.`);
      return res.status(404).json({ code: 'book-not-found', error: 'Aucun livre trouvé pour cet ISBN.' });
    }
    const data = toBookPrefill(record);
    console.log(`[livres] Recherche ISBN ${isbn} : livre trouvé (source=${data.source}, titre=« ${data.title} »)`);
    return res.json({ success: true, data });
  } catch (err) {
    if (/ISBN invalide/.test(err.message)) {
      return res.status(400).json({ error: err.message });
    }
    console.error('[livres] searchBookByIsbn', err);
    return res.status(502).json({ error: 'Recherche ISBN indisponible (Google Books / Open Library). Vérifiez la connexion internet du serveur.' });
  }
}

// ------------------------------------------------------------
// GET /api/books-magazines/search?q=<mots-clés>&maxResults=<n> — recherche
// LIVRE TEXTUELLE par mots-clés (titre / auteur) via Google Books + Open
// Library en combiné (réutilise searchByQuery). Renvoie 200 + { success: true,
// data: [fiches normalisées] } — data: [] si aucun résultat (le frontend
// propose alors le pré-remplissage manuel).
// ------------------------------------------------------------
async function searchBooksByText(req, res, next) {
  try {
    const rawQ = String(req.query.q ?? '').replace(/\s+/g, ' ').trim();
    if (!rawQ) {
      return res.status(400).json({ error: "Paramètre « q » requis : titre ou auteur à retrouver." });
    }
    if (rawQ.length > 300) {
      return res.status(400).json({ error: 'Requête trop longue (300 caractères maximum).' });
    }
    const maxResults = Math.min(Math.max(parseInt(req.query.maxResults, 10) || 10, 1), 20);

    console.log(`[livres] GET /api/books-magazines/search?q=${encodeURIComponent(rawQ)} (maxResults=${maxResults})`);

    const records = await searchByQuery(rawQ, maxResults);
    const data = records.map(toBookPrefill).filter(Boolean);
    const bySource = data.reduce((acc, it) => { acc[it.source || '?'] = (acc[it.source || '?'] || 0) + 1; return acc; }, {});
    console.log(`[livres] Recherche texte « ${rawQ} » : ${data.length} fiche(s). Répartition par source : ${JSON.stringify(bySource)}.`);
    return res.json({ success: true, data });
  } catch (err) {
    if (err && err.status) {
      // Erreur explicite du client Google Books (400/403/429… quota).
      return res.status(err.status).json({ error: err.message });
    }
    if (/recherche vide|Requête/i.test(err.message)) {
      return res.status(400).json({ error: err.message });
    }
    console.error('[livres] searchBooksByText', err);
    return res.status(502).json({ error: 'Recherche par mots-clés indisponible (Google Books / Open Library). Vérifiez la connexion internet du serveur.' });
  }
}

// ------------------------------------------------------------
// GET /api/books-magazines/magazine-search?magazine=<nom>&issue=<n°>&year=<AAAA>&issn=<ISSN>
// Recherche MAGAZINE / NUMÉRO via Internet Archive + Open Library (numéros)
// et OpenAlex (métadonnées de revue en repli). TOUJOURS non bloquant : renvoie
// 200 + { success: true, results: [fiches], manual: <pré-remplissage manuel> }
// — même si aucun numéro précis n'est trouvé (ex. « Sciences et Vie » n°4 sans
// couverture), `manual` permet l'import rapide avec le titre + le numéro saisis.
// ------------------------------------------------------------
async function searchMagazineHandler(req, res, next) {
  try {
    const magazine = String(req.query.magazine || '').trim();
    const issue = String(req.query.issue || '').trim();
    const year = req.query.year ? String(req.query.year).trim() : '';
    const issn = String(req.query.issn || '').trim();

    if (!magazine && !issn) {
      return res.status(400).json({ error: "Paramètre « magazine » (nom) ou « issn » requis." });
    }

    console.log(
      `[livres] GET /api/books-magazines/magazine-search?magazine=${encodeURIComponent(magazine)}&issue=${encodeURIComponent(issue)}&year=${year || '—'}&issn=${issn || '—'}`
    );

    const { results, manual } = await searchMagazine({ magazine, issue, year, issn });
    return res.json({ success: true, results, manual });
  } catch (err) {
    // searchMagazine ne JAMAIS throw (chaque source absorbe ses erreurs) —
    // ce catch est une garde-fou défensif.
    console.error('[livres] searchMagazineHandler', err);
    return res.status(502).json({ error: 'Recherche magazine indisponible. Vérifiez la connexion internet du serveur.' });
  }
}

module.exports = {
  listMyBooks,
  listBooksByUser,
  listPublicBooksByUser,
  listBookSuggestions,
  getBook,
  createBook,
  updateBook,
  deleteBook,
  searchBookByIsbn,
  searchBooksByText,
  searchMagazineHandler,
  toBookPrefill,
  toBookMagazineDto,
};
