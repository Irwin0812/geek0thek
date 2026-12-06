/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

/**
 * Analyse de la qualité / netteté d'une image CÔTÉ CLIENT (HTML5 Canvas).
 *
 * Utilitaire LÉGER, sans dépendance externe : il charge le fichier sélectionné
 * dans un <canvas> et calcule :
 *  - les dimensions NATIVES (naturalWidth × naturalHeight) ;
 *  - un score rapide de netteté = VARIANCE DU LAPLACIEN sur une grille
 *    256×256 en niveaux de gris (même métrique que le backend,
 *    backend/src/utils/imageProcessor.js).
 *
 * Résultat (jamais bloquant — toute défaillance résout avec null) :
 *  {
 *    width, height,      // dimensions natives en pixels
 *    lowRes,             // true si le côté le plus long < MIN_LONG_SIDE
 *    sharpness,          // variance du Laplacien (0 = très flou)
 *    blurry,             // true si sharpness < SHARPNESS_THRESHOLD
 *    needsSharpen,       // lowRes || blurry -> proposer l'accentuation
 *  }
 *
 * Le canvas reste « propre » : le fichier est chargé via URL.createObjectURL
 * (blob: même origine) — getImageData fonctionne donc sans taint CORS.
 */

/** Côté le plus long minimal attendu (px) : en dessous, alerte basse résolution.
 *  Aligné sur LOW_RES_MIN_SIDE du backend (imageProcessor.js) : les jaquettes
 *  sont affichées en grand (modale de détail), une source < 500 px pixelise. */
export const MIN_LONG_SIDE = 500;

/** Seuil de netteté (variance du Laplacien) : en dessous, l'image est « molle ».
 *  Aligné sur SHARPEN_THRESHOLD du backend pour une détection cohérente. */
export const SHARPNESS_THRESHOLD = 100;

/** Taille de la grille d'analyse (carrée, niveaux de gris). */
const GRID = 256;

/**
 * Charge un fichier image dans un <canvas> et renvoie l'élément Image décodé.
 * @param {File|Blob} file fichier image sélectionné
 * @returns {Promise<HTMLImageElement|null>} image décodée, ou null si échec.
 */
function loadImage(file) {
  return new Promise((resolve) => {
    if (!file) {
      resolve(null);
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

/**
 * Calcule la variance du Laplacien sur une grille GRID×GRID en niveaux de gris.
 * @param {HTMLImageElement} img image source (dimensions natives)
 * @returns {number} variance du Laplacien (0 si le canvas est illisible).
 */
function laplacianVariance(img) {
  const canvas = document.createElement('canvas');
  canvas.width = GRID;
  canvas.height = GRID;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return 0;

  // Recadrage « cover » : remplit la grille sans déformer l'aspect.
  const scale = Math.max(GRID / img.naturalWidth, GRID / img.naturalHeight);
  const dw = img.naturalWidth * scale;
  const dh = img.naturalHeight * scale;
  ctx.drawImage(img, (GRID - dw) / 2, (GRID - dh) / 2, dw, dh);

  let data;
  try {
    data = ctx.getImageData(0, 0, GRID, GRID).data;
  } catch {
    return 0; // canvas contaminé (CORS) — repli silencieux.
  }

  // Niveaux de gris (luminance ITU-R BT.601).
  const gray = new Float32Array(GRID * GRID);
  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }

  // Noyau Laplacien 3×3 : [0,1,0 / 1,-4,1 / 0,1,0].
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = 1; y < GRID - 1; y += 1) {
    const row = y * GRID;
    for (let x = 1; x < GRID - 1; x += 1) {
      const i = row + x;
      const lap = gray[i - 1] + gray[i + 1] + gray[i - GRID] + gray[i + GRID] - 4 * gray[i];
      sum += lap;
      sumSq += lap * lap;
      count += 1;
    }
  }
  const mean = sum / count;
  return sumSq / count - mean * mean;
}

/**
 * Analyse un fichier image sélectionné (dimensions natives + netteté).
 * NON-BLOQUANT : toute défaillance (décodage, canvas) résout avec null.
 * @param {File|Blob|null} file fichier image à analyser
 * @returns {Promise<object|null>} résultat d'analyse, ou null si impossible.
 */
export async function analyzeImageFile(file) {
  if (!file) return null;
  const img = await loadImage(file);
  if (!img || !img.naturalWidth || !img.naturalHeight) return null;

  const width = img.naturalWidth;
  const height = img.naturalHeight;
  const longSide = Math.max(width, height);
  const sharpness = laplacianVariance(img);
  const lowRes = longSide < MIN_LONG_SIDE;
  const blurry = sharpness < SHARPNESS_THRESHOLD;

  return {
    width,
    height,
    lowRes,
    sharpness: Math.round(sharpness),
    blurry,
    needsSharpen: lowRes || blurry,
  };
}
