/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

/**
 * Convertisseur d'images de grille CÔTÉ CLIENT (HTML5 Canvas).
 *
 * Quand l'option « Type d'image » vaut `banner` ou `logo`, la vignette de
 * chaque carte est produite ici, dans le navigateur :
 *
 *  - `banner`     → recadrage PANORAMIQUE (16:9) centré de l'image source ;
 *  - `logo`       → extraction CENTRÉE (carrée) posée sur un fond propre
 *                   (dégradé sombre harmonisé, comme les cadres des cartes).
 *
 *  - `thumbnails` (« Vignettes ») n'est PAS converti ici : le mode est
 *    RÉSERVÉ aux tuiles de DOSSIERS PARENTS non vides (GroupCard.jsx —
 *    collage de jusqu'à 4 vignettes tirées au sort parmi les éléments du
 *    dossier). Un ÉLÉMENT UNIQUE (film autonome, disque hors artiste, tome
 *    hors série…) conserve TOUJOURS son affichage principal normal : jamais
 *    découpé en planche de vignettes.
 *
 * Règles :
 *  - VISUEL DÉDIÉ prioritaire : si l'élément porte déjà `bannerUrl`,
 *    `logoUrl` ou `thumbnails`/`thumbs`, c'est cette image qui est servie
 *    (résolue via toDisplayImageUrl) — aucun passage par Canvas.
 *  - CACHE en mémoire (Map) par clé `${imageType}:${url}` : chaque image est
 *    convertie UNE seule fois par session ; les cartes re-rendues (filtres,
 *    tri, toggles) réutilisent le dataURL produit.
 *  - `crossOrigin = 'anonymous'` sur toutes les Image() : les URLs servies
 *    sont MÊME ORIGINE (chemins locaux /uploads/… ou proxy /api/image-proxy
 *    via toDisplayImageUrl), donc le Canvas reste « propre » et
 *    toDataURL fonctionne.
 *  - NON-BLOQUANT : toute défaillance (CORS, image absente, décodage)
 *    résout avec null → la carte retombe sur son image principale / son
 *    emblème de repli (comportement d'origine), sans jamais bloquer le rendu.
 */

import { useEffect, useState } from 'react'
import { toDisplayImageUrl } from '../services/imageUrl.js'

/** Cache en mémoire : clé `${imageType}:${urlRésolue}` → dataURL (ou null si
 *  la conversion a échoué — l'échec est mémorisé pour ne pas relancer de
 *  requêtes condamnées à chaque re-rendu). */
const cache = new Map()

/** Promesses en cours : évite de lancer deux conversions identiques en
 *  parallèle (grille de 50 cartes sur la même image). */
const inFlight = new Map()

/** Charge une image dans le DOM avec crossOrigin='anonymous'.
 *  Renvoie l'Image décodée, ou null si elle est introuvable / bloquée. */
function loadImage(url) {
  return new Promise((resolve) => {
    if (!url) {
      resolve(null)
      return
    }
    const img = new Image()
    // MÊME ORIGINE (proxy /api/image-proxy ou chemin local) : 'anonymous'
    // suffit à garder le Canvas exploitable par toDataURL.
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = url
  })
}

/** Crée un canvas de la taille demandée et renvoie { canvas, ctx }. */
function makeCanvas(width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  return { canvas, ctx: canvas.getContext('2d') }
}

/** Fond sombre harmonisé (dégradé night-800 → night-900) — même teinte que
 *  les cadres des cartes (bg-gradient-to-br from-night-800 to-night-900). */
function paintBackdrop(ctx, w, h) {
  const g = ctx.createLinearGradient(0, 0, w, h)
  g.addColorStop(0, '#1e293b') // night-800
  g.addColorStop(1, '#0f172a') // night-900
  ctx.fillStyle = g
  ctx.fillRect(0, 0, w, h)
}

/** Recadrage centré : dessine `img` dans un cadre w×h en rognant au centre
 *  (équivalent CSS object-fit: cover). */
function drawCover(ctx, img, w, h) {
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight)
  const dw = img.naturalWidth * scale
  const dh = img.naturalHeight * scale
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh)
}

/** BANNIÈRE : recadrage panoramique 16:9 centré. */
function toBanner(img) {
  const w = 1024
  const h = Math.round(w * 9 / 16)
  const { canvas, ctx } = makeCanvas(w, h)
  drawCover(ctx, img, w, h)
  return canvas.toDataURL('image/jpeg', 0.85)
}

/** LOGO : extraction centrée carrée (le cœur de la jaquette) posée sur un
 *  fond propre — le dégradé sombre remplit les marges autour du carré. */
function toLogo(img) {
  const w = 512
  const h = 512
  const { canvas, ctx } = makeCanvas(w, h)
  paintBackdrop(ctx, w, h)
  // Carré central de la source (le « logo » d'une jaquette est au centre).
  const side = Math.min(img.naturalWidth, img.naturalHeight)
  const sx = (img.naturalWidth - side) / 2
  const sy = (img.naturalHeight - side) / 2
  ctx.drawImage(img, sx, sy, side, side, 0, 0, w, h)
  return canvas.toDataURL('image/jpeg', 0.85)
}

const CONVERTERS = {
  banner: toBanner,
  logo: toLogo,
}

/**
 * Renvoie la source d'image à afficher pour un type d'image donné.
 *
 * @param {string} imageType 'main' | 'banner' | 'logo' | 'thumbnails'
 * @param {object} item      DTO de l'élément (coverUrl, bannerUrl, logoUrl,
 *                           thumbnails/thumbs…) — les champs dédiés sont
 *                           lus si présents.
 * @returns {Promise<string|null>}
 *   - `main`        → l'image principale résolue (ou null) ;
 *   - visuel dédié  → son URL résolue (jamais de Canvas) ;
 *   - sinon         → dataURL produit par le convertisseur Canvas ;
 *   - échec         → null (la carte retombe sur son image principale /
 *                     son emblème de repli — jamais bloquant).
 */
export async function resolveGridImage(imageType, item = {}) {
  const mainUrl = toDisplayImageUrl(item.coverUrl)
  if (!imageType || imageType === 'main') return mainUrl

  // 1) VISUEL DÉDIÉ prioritaire (si le backend / l'élément en porte un).
  const dedicated =
    imageType === 'banner'
      ? item.bannerUrl || item.banner_url
      : imageType === 'logo'
        ? item.logoUrl || item.logo_url
        : item.thumbnails || item.thumbs
  if (dedicated) {
    const resolved = toDisplayImageUrl(dedicated)
    if (resolved) return resolved
  }

  // 2) Sans image principale : rien à convertir.
  if (!mainUrl) return null

  // 3) CACHE en mémoire (succès ET échecs).
  const key = `${imageType}:${mainUrl}`
  if (cache.has(key)) return cache.get(key)
  if (inFlight.has(key)) return inFlight.get(key)

  const promise = (async () => {
    const img = await loadImage(mainUrl)
    if (!img || !img.naturalWidth) return null
    try {
      return CONVERTERS[imageType](img)
    } catch {
      // Canvas contaminé (CORS) ou décodage impossible : repli silencieux.
      return null
    }
  })()
    .then((dataUrl) => {
      cache.set(key, dataUrl)
      inFlight.delete(key)
      return dataUrl
    })
    .catch(() => {
      cache.set(key, null)
      inFlight.delete(key)
      return null
    })

  inFlight.set(key, promise)
  return promise
}

/**
 * Hook React : source d'image de grille pour un type d'image donné.
 *
 * `imageType === 'main'` (ou absent) → l'image principale résolue
 * SYNCHRONONEMENT (aucun état, aucun re-rendu). Pour banner / logo /
 * thumbnails : premier rendu = image principale (repli immédiat), puis la
 * conversion Canvas (non bloquante) remplace la source dès qu'elle est
 * prête ; en cas d'échec (CORS / image absente), on reste sur l'image
 * principale — jamais de blocage, jamais de flash vide.
 *
 * @returns {string|null} src à passer dans <img src>.
 */
export function useGridImage(imageType, item) {
  const mainUrl = toDisplayImageUrl(item?.coverUrl)
  const [converted, setConverted] = useState(null)

  useEffect(() => {
    if (!imageType || imageType === 'main' || !mainUrl) {
      setConverted(null)
      return undefined
    }
    let alive = true
    resolveGridImage(imageType, item).then((url) => {
      if (alive) setConverted(url)
    })
    return () => {
      alive = false
    }
  }, [imageType, mainUrl, item])

  return converted || mainUrl
}
