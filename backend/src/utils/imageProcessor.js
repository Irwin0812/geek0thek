/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
/**
 * imageProcessor.js — Conversion WebP des jaquettes / images + cache in-memory TTL
 * ================================================================
 * Centralise :
 *   1. La conversion des images (jaquettes, couvertures BD, photos d'artistes,
 *      logos de séries, avatars) en WebP via `sharp` :
 *        - qualité 85 % (compromis taille / fidélité, sans artefacts visibles) ;
 *        - redimensionnement max 1000×1000 px (seulement si l'image est plus
 *          grande — jamais d'upscaling) ;
 *        - fermeture propre du flux sharp (pas de fuite mémoire).
 *   2. Un cache in-memory à TTL (Time-To-Live) pour limiter les appels API
 *      répétés vers MusicBrainz, Discogs, Last.fm, Google Books et Open Library.
 *
 * Le cache est volontairement SIMPLE (Map + horodatage) : pas de LRU complexe,
 * pas de persistance — un redémarrage du conteneur le vide naturellement.
 * La taille maximale est bornée pour éviter une croissance illimitée en RAM.
 */

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

// ------------------------------------------------------------
// Conversion WebP
// ------------------------------------------------------------

/** Qualité WebP cible : >= 85 % — encodage propre, sans artefacts visibles. */
const WEBP_QUALITY = 85;

/** Taille maximale (côté le plus long) en pixels. */
const MAX_DIMENSION = 1000;

/**
 * Seuil de netteté : variance du Laplacien calculée sur une grille 256×256 en
 * niveaux de gris (même métrique que le frontend, utils/imageQuality.js).
 * En dessous de cette valeur, l'image est considérée « molle » / floue et
 * bénéficie d'un sharpening doux ; au-dessus, elle est laissée telle quelle
 * (jamais de sur-accentuation systématique sur les images déjà nettes).
 */
const SHARPEN_THRESHOLD = 100;

/** Paramètres du sharpening doux appliqué CONDITIONNELLEMENT :
 *  sigma 0.7 / m1 0.5 / m2 1.2 — accentuation légère sans halos, qui ne
 *  dégrade pas une image déjà nette (m2 borné bas). */
const SHARPEN_PARAMS = { sigma: 0.7, m1: 0.5, m2: 1.2 };

/**
 * Seuil de basse résolution pour les couvertures affichées en grand :
 * si la largeur OU la hauteur est inférieure à 500 px, l'image sera
 * pixelisée à l'affichage (jamais d'upscaling — cf. withoutEnlargement).
 */
const LOW_RES_MIN_SIDE = 500;

/**
 * Calcule la variance du Laplacien (score rapide de netteté) sur une grille
 * 256×256 en niveaux de gris. Valeur faible = image molle / floue ; valeur
 * élevée = contours nets.
 * @param {Buffer} buffer image source
 * @returns {Promise<number>} variance du Laplacien (0 si l'image est illisible)
 */
async function laplacianVariance(buffer) {
  const SIZE = 256;
  let raw;
  try {
    ({ data: raw } = await sharp(buffer, { animated: false })
      .resize(SIZE, SIZE, { fit: 'cover' })
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true }));
  } catch {
    return 0;
  }
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = 1; y < SIZE - 1; y += 1) {
    const row = y * SIZE;
    for (let x = 1; x < SIZE - 1; x += 1) {
      const i = row + x;
      // Noyau Laplacien 3×3 : [0,1,0 / 1,-4,1 / 0,1,0]
      const lap = raw[i - 1] + raw[i + 1] + raw[i - SIZE] + raw[i + SIZE] - 4 * raw[i];
      sum += lap;
      sumSq += lap * lap;
      count += 1;
    }
  }
  const mean = sum / count;
  return sumSq / count - mean * mean;
}

/**
 * Mesure les dimensions NATIVES d'une image (Buffer) et détecte la basse
 * résolution : `isLowRes` est vrai si la largeur OU la hauteur est inférieure
 * à LOW_RES_MIN_SIDE (500 px) — une couverture affichée en grand serait alors
 * pixelisée (le pipeline n'upscale jamais).
 * NON-BLOQUANT : toute image illisible résout avec null.
 * @param {Buffer} buffer image source
 * @returns {Promise<{width: number, height: number, isLowRes: boolean}|null>}
 */
async function imageQualityInfo(buffer) {
  try {
    const meta = await sharp(buffer, { animated: false }).metadata();
    if (!meta || !meta.width || !meta.height) return null;
    return {
      width: meta.width,
      height: meta.height,
      isLowRes: meta.width < LOW_RES_MIN_SIDE || meta.height < LOW_RES_MIN_SIDE,
    };
  } catch {
    return null;
  }
}

/**
 * Mesure les dimensions natives + basse résolution d'un FICHIER image sur
 * disque (version fichier de imageQualityInfo — pour les uploads multer après
 * conversion WebP). NON-BLOQUANT : null si le fichier est absent/illisible.
 * @param {string} filePath chemin absolu du fichier image
 * @returns {Promise<{width: number, height: number, isLowRes: boolean}|null>}
 */
async function imageQualityInfoFromFile(filePath) {
  try {
    const buffer = fs.readFileSync(filePath);
    return await imageQualityInfo(buffer);
  } catch {
    return null;
  }
}

/**
 * Convertit un Buffer d'image en WebP (qualité 85, max 1000×1000 px).
 * Si l'image est déjà WebP et ≤ 1000 px, elle est renvoyée telle quelle
 * (pas de re-compression inutile) — sauf si un sharpening est demandé.
 *
 * NETTETÉ CONDITIONNELLE : `sharpen` pilote l'application d'un
 * `sharpen({ sigma: 0.7, m1: 0.5, m2: 1.2 })` doux :
 *  - `'auto'` (défaut) : détection serveur — le sharpening n'est appliqué que
 *    si la variance du Laplacien est sous SHARPEN_THRESHOLD (image molle /
 *    floue / redimensionnée à la baisse). Les images déjà nettes ne sont
 *    JAMAIS re-traitées.
 *  - `true` : forcé (choix explicite de l'utilisateur via le formulaire).
 *  - `false` : jamais.
 *
 * @param {Buffer} buffer image source (JPG, PNG, WebP, GIF)
 * @param {{sharpen?: 'auto'|boolean}} [options]
 * @returns {Promise<Buffer>} image WebP encodée
 * @throws {Error} si l'image est illisible par sharp.
 */
async function convertToWebP(buffer, { sharpen = 'auto' } = {}) {
  if (!buffer || buffer.length === 0) {
    throw new Error('imageProcessor : buffer vide ou absent.');
  }

  // Détection rapide : si c'est déjà du WebP de petite taille, on évite
  // la re-compression (gain de CPU, zéro perte de qualité).
  let alreadySmallWebp = false;
  try {
    const meta = await sharp(buffer, { animated: false }).metadata();
    alreadySmallWebp = Boolean(
      meta.format === 'webp' && meta.width <= MAX_DIMENSION && meta.height <= MAX_DIMENSION
    );
  } catch {
    // metadata() peut échouer sur des images exotiques : on continue
    // avec la conversion complète ci-dessous.
  }

  // Décision de netteté (avant tout court-circuit) :
  //  - forcé par l'utilisateur -> toujours ;
  //  - 'auto' -> uniquement si l'image est détectée molle/floue ;
  //  - false  -> jamais.
  let doSharpen = false;
  if (sharpen === true) {
    doSharpen = true;
  } else if (sharpen === 'auto') {
    try {
      doSharpen = (await laplacianVariance(buffer)) < SHARPEN_THRESHOLD;
    } catch {
      doSharpen = false; // métrique indisponible -> on ne traite pas
    }
  }

  if (alreadySmallWebp && !doSharpen) {
    return buffer;
  }

  try {
    let pipeline = sharp(buffer, { animated: false })
      .resize(MAX_DIMENSION, MAX_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true, // jamais d'upscaling d'une petite image
      });
    if (doSharpen) {
      pipeline = pipeline.sharpen(SHARPEN_PARAMS);
    }
    const output = await pipeline.webp({ quality: WEBP_QUALITY }).toBuffer();
    // sharp() est un objet stream-like : on s'assure qu'il est bien clos.
    // (toBuffer() consomme le flux ; close() est idempotent.)
    try { await pipeline.close(); } catch {}
    return output;
  } catch (err) {
    throw new Error(`imageProcessor : conversion WebP impossible (${err.message}).`);
  }
}

/**
 * Normalise le drapeau « sharpen » porté par le body multipart du frontend
 * (chaîne "true" / "false") en option pour convertToWebP() :
 *  - "true"    -> true  (accentuation demandée explicitement) ;
 *  - sinon     -> 'auto' (détection serveur : sharpening uniquement si l'image
 *    est molle — comportement par défaut, sans action du client).
 * @param {string|undefined} value valeur de req.body (ex. "true")
 * @returns {'auto'|true}
 */
function resolveSharpenOption(value) {
  return value === 'true' ? true : 'auto';
}

/**
 * Convertit un FICHIER sur disque en WebP, supprime l'original et renvoie
 * le nouveau chemin (extension .webp). Utilisé pour les uploads multer.
 * @param {string} filePath chemin absolu du fichier source (déposé par multer)
 * @param {{sharpen?: 'auto'|boolean}} [options] option de netteté conditionnelle
 *   (cf. convertToWebP) — 'auto' par défaut : sharpening doux uniquement si
 *   l'image est détectée molle/floue.
 * @returns {Promise<string>} nouveau chemin absolu (…​.webp), ou le chemin
 *   d'origine si la conversion échoue (repli : on garde l'image source).
 */
async function convertFileToWebP(filePath, options) {
  try {
    const buffer = fs.readFileSync(filePath);
    const webpBuffer = await convertToWebP(buffer, options);
    const webpPath = filePath.replace(/\.[^.]+$/, '.webp');
    fs.writeFileSync(webpPath, webpBuffer);
    // Supprime l'original (seul le format compressé est conservé).
    if (webpPath !== filePath) {
      try { fs.unlinkSync(filePath); } catch {}
    }
    return webpPath;
  } catch (err) {
    // Repli : la conversion a échoué (image corrompue, format exotique…) —
    // on conserve l'original pour ne pas perdre l'image de l'utilisateur.
    console.warn(`[imageProcessor] Conversion WebP échouée pour ${path.basename(filePath)} : ${err.message}`);
    return filePath;
  }
}

// ------------------------------------------------------------
// Cache in-memory à TTL (Time-To-Live)
// ------------------------------------------------------------

/**
 * Fabrique un cache in-memory simple avec expiration par TTL.
 * - `ttlMs` : durée de vie d'une entrée (par défaut 10 min).
 * - `maxSize` : nombre maximal d'entrées (par défaut 500) — au-delà, les
 *   entrées les plus anciennes sont évacuées (évite la croissance illimitée).
 *
 * @returns {{get: Function, set: Function, delete: Function, clear: Function}}
 */
function createTtlCache({ ttlMs = 10 * 60 * 1000, maxSize = 500 } = {}) {
  const store = new Map();

  /** Évacue les entrées expirées (appelé paresseusement à chaque get/set). */
  function purgeExpired() {
    const now = Date.now();
    for (const [key, entry] of store) {
      if (now >= entry.expires) {
        store.delete(key);
      }
    }
  }

  return {
    /**
     * Récupère une valeur du cache.
     * @returns {*} la valeur en cache, ou undefined si absente / expirée.
     */
    get(key) {
      const entry = store.get(key);
      if (!entry) return undefined;
      if (Date.now() >= entry.expires) {
        store.delete(key);
        return undefined;
      }
      return entry.value;
    },

    /**
     * Stocke une valeur dans le cache.
     * @param {string} key clé (généralement l'URL de la requête API).
     * @param {*} value valeur à mémoriser (JSON parsé, etc.).
     */
    set(key, value) {
      // Purge paresseuse : on nettoie les entrées expirées avant d'insérer.
      if (store.size >= maxSize) purgeExpired();
      // Si le cache est toujours plein après purge, on retire la plus ancienne.
      if (store.size >= maxSize) {
        const oldest = store.keys().next().value;
        if (oldest !== undefined) store.delete(oldest);
      }
      store.set(key, { value, expires: Date.now() + ttlMs });
    },

    /** Supprime une entrée spécifique. */
    delete(key) {
      store.delete(key);
    },

    /** Vide entièrement le cache (utile en cas de changement de config). */
    clear() {
      store.clear();
    },
  };
}

module.exports = {
  convertToWebP,
  convertFileToWebP,
  createTtlCache,
  laplacianVariance,
  imageQualityInfo,
  imageQualityInfoFromFile,
  resolveSharpenOption,
  WEBP_QUALITY,
  MAX_DIMENSION,
  SHARPEN_THRESHOLD,
  LOW_RES_MIN_SIDE,
};
