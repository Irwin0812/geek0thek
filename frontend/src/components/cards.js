/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { toDisplayImageUrl } from '../services/imageUrl.js'

/**
 * Configuration partagée des cartes (vue grille) : dimensions, ratio
 * d'image et typographie selon la taille demandée.
 *
 *  - `md` : pages de collections — cadre carré commun aux jaquettes de disques
 *    et aux vignettes BD ; les couvertures BD / livres / films / JDR-plateau
 *    remplissent PLEIN CADRE en object-cover (bord à bord, sans bandes noires
 *    latérales) comme les tuiles Jeux vidéo / Disques ; la jaquette disque
 *    reste intégrale en object-contain (cf. coverFit).
 *  - `sm` : dashboard (« Derniers ajouts ») — cadre d'image plafonné à ~14rem
 *    de HAUTEUR sur grille Full HD (1920×1080, max-w-7xl : largeur de colonne
 *    ≈ 315px → hauteur imposée 14rem ≈ 224px) : la vignette respecte donc
 *    STRICTEMENT la taille de sa TUILE — jamais plus grande (plus large ni plus
 *    haut que le slot de grille), et sur mobile la largeur reste le maître tout
 *    en plafonnant la hauteur. L'image intérieure remplit le cadre en
 *    object-cover (rognage propre au centre, sans marges sombres latérales).
 */
export const GRID_SIZES = {
  md: {
    vinylAspect: 'aspect-square',
    // Cadre PORTRAIT 3:4 des tuiles d'albums/tomes « Mes BD » : les couvertures
    // de BD sont en 2:3 (≈0,67) — un cadre CARRÉ (1:1) rognait ~25 % de la
    // hauteur (object-top : le bas de la couverture coupé, rendu écrasé). En
    // 3:4 (0,75), l'object-cover ne rogne plus que ~11 % au total : le titre de
    // l'album et les personnages en haut/centre restent visibles, bord à bord,
    // sans bandes noires latérales. Le ratio se rapproche aussi de la carte à
    // jouer (5:7) du mode jukebox. Les livres/magazines gardent leur cadre
    // carré (coverAspect('book') → vinylAspect).
    comicAspect: 'aspect-[3/4]',
    body: 'p-4 gap-1.5',
    title: 'text-base line-clamp-2',
    subtitle: 'text-sm line-clamp-2',
    badge: 'text-xs',
    chip: 'px-2 py-0.5',
  },
  sm: {
    // Derniers ajouts (dashboard) : ratio du cadre d'image PAR TYPE DE MÉDIA —
    //  - Disques            : carré (jaquettes 1:1) ;
    //  - BD & Livres/Mag.   : portrait 2:3 (couvertures intégrales) ;
    //  - Jeux vidéo / JDR-Plateau / Films-Séries : paysage 4:3 (key art,
    //    boîtes de jeux, affiches) — `object-cover` rogne proprement le
    //    surplus au lieu de laisser des marges sombres latérales.
    //  - `overflow-hidden` sur le FRAME (et la carte) : tout débordement est
    //    rogné, strict ;
    //  - `min-h-40` (10rem ≈ 160px) garantit un cadre toujours lisible sur les
    //    écrans intermédiaires sans écraser le contenu de pied de carte.
    vinylAspect: 'aspect-square min-h-40',
    comicAspect: 'aspect-[2/3] min-h-40',
    body: 'p-3 gap-1',
    title: 'text-sm line-clamp-1',
    subtitle: 'text-[11px] line-clamp-1',
    badge: 'text-[10px]',
    chip: 'px-1.5 py-px',
  },
}

/**
 * SURVOL GLOW des tuiles (Dashboard « Derniers ajouts » + grilles de
 * collections) : liseré accent du thème ACTIF (var(--accent-strong)) + légère
 * translation vers le haut + ombre portée douce — même comportement sur les 6
 * catégories (Disques, BD, Jeux vidéo, Livres/Magazines, JDR/Plateau,
 * Films/Séries). La couleur suit l'accent du thème (Geek0thek = or/ambre,
 * autres thèmes = leur propre accent) — jamais de police modifiée.
 *
 * ⚠️ Le CONTOUR + la LUEUR sont portés par la règle CSS partagée
 * `.recent-card:hover` (src/recent-card-hover.css, importée APRÈS tous les
 * thèmes dans main.jsx) et NON par des utilitaires Tailwind : les fichiers
 * src/themes/*.css sont importés SANS @layer — leurs règles non-couchées
 * (ex. [data-theme='comic-books'] .card[data-card]:hover) l'emporteraient sur
 * tout utilitaire hover:border-* / hover:shadow-* de la couche utilities et
 * masqueraient le glow (cas observé sur les cartes Disques). La classe
 * `recent-card` est posée par chaque carte du Dashboard « Derniers ajouts » ;
 * cette constante ne garde que le soulèvement (transform, jamais écrasé par
 * les thèmes).
 */
export const CARD_HOVER_GLOW = 'recent-card hover:-translate-y-0.5'

/** Ratio du cadre d'image d'une carte selon le type et la taille. */
export function coverAspect(type, size = 'md') {
  const s = GRID_SIZES[size] || GRID_SIZES.md
  if (size === 'sm') {
    // Ratios par type de média (dashboard « Derniers ajouts ») :
    // portrait 2:3 pour BD / livres-magazines, paysage 4:3 pour jeux vidéo /
    // JDR-plateau / films-séries, carré pour les disques.
    if (type === 'comic' || type === 'book') return s.comicAspect
    if (type === 'game' || type === 'tabletop' || type === 'movie') return 'aspect-[4/3] min-h-40'
    return s.vinylAspect
  }
  // md (collections) : les tuiles FILMS / SÉRIES partagent désormais le cadre
  // PORTRAIT 3:4 des albums BD (`comicAspect`) — même cadrage object-cover
  // object-top que « Mes BD » pour éviter le rognage des visages/titres en haut
  // de l'affiche. Les autres bibliothèques (disques, livres, jeux, JDR) gardent
  // leur cadre carré (`vinylAspect`).
  return (type === 'comic' || type === 'movie') ? s.comicAspect : s.vinylAspect
}

/**
 * Mode de remplissage de la couverture (encore utilisé par VinylCard) :
 *  - `md` (collections) : `object-contain` — la jaquette disque conserve ses
 *    proportions d'origine, intégrale, sans être rognée ni étirée ; le solde
 *    du cadre est assuré par le fond sombre harmonisé du conteneur (night).
 *  - `sm` (dashboard « Derniers ajouts ») : `object-cover object-top` —
 *    l'image remplit le cadre au ratio du type de média (carré / 2:3 / 4:3) et
 *    le surplus est rogné proprement par le BAS, sans marges sombres
 *    latérales : le HAUT de la jaquette reste visible et non rogné.
 * Les autres tuiles (BD, films/séries, livres/magazines, JDR/plateau) ne
 * passent plus par cette fonction : elles sont en PLEIN CADRE object-cover
 * object-center dans toutes les vues (collections + dashboard), alignées sur
 * les tuiles Jeux vidéo / Disques.
 */
export function coverFit(type, size = 'md') {
  // `sm` = tuiles du Dashboard « Derniers ajouts » : object-cover ancré par le
  // HAUT (object-top) — même contrat que les autres sous-sections de
  // Derniers Ajouts (BD / Jeux vidéo / Livres-Magazines / JDR-Plateau /
  // Films-Séries). `md` = collections : jaquette intégrale en object-contain.
  return size === 'sm' ? 'object-cover object-top' : 'object-contain'
}

/**
 * Résout l'URL d'image d'un élément pour l'affichage (<img src>).
 *
 * Centralisé dans services/imageUrl.js : les chemins LOCAUX (/uploads/…) sont
 * renvoyés RELATIFS (résolus contre l'origine courante — jamais de hôte codé
 * en dur) et les URL DISTANTES (http/https) passent par le proxy d'image du
 * backend (même origine) pour éviter le Mixed Content et les blocages CORS /
 * hotlinking des CDN tiers. Le paramètre `type` est conservé pour la
 * compatibilité des appels existants mais n'influence plus la résolution.
 */
export function resolveCoverUrl(type, coverUrl) {
  return toDisplayImageUrl(coverUrl)
}

/**
 * « Date d'ajout » (YYYY-MM-DD) → timestamp local en millisecondes ;
 * -1 si la valeur est absente ou invalide (tri stable, les éléments sans
 * date tombent tout à gauche du dernier page si aucun autre tri ne s'applique).
 */
export function addedDateValue(value) {
  if (!value) return -1
  const s = String(value).trim().slice(0, 10)
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00`) : new Date(value)
  const t = d.getTime()
  return Number.isNaN(t) ? -1 : t
}
/**
 * Formate une « date d'ajout » (YYYY-MM-DD de vinyls/comics.acquired_date,
 * éventuellement horodatée) en jj/mm/aaaa — temps local. Renvoie null si la
 * valeur est absente ou invalide.
 */
export function addedDateFr(value) {
  if (!value) return null
  const s = String(value).trim()
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s.split(' ')[0])
    ? new Date(`${s.slice(0, 10)}T00:00:00`)
    : new Date(s)
  if (Number.isNaN(d.getTime())) return null
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`
}

/**
 * « Date d'ajout » (YYYY-MM-DD ou horodatée, colonnes added_date /
 * acquired_date) → ANNÉE seule (« 2026 »). Sert aux badges superposés des
 * vignettes du Dashboard : on n'y affiche plus le format jj/mm/aaaa.
 * Renvoie null si la valeur est absente ou invalide.
 */
export function addedYear(value) {
  if (!value) return null
  const s = String(value).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s.split(' ')[0])) return s.slice(0, 4)
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) return null
  return String(d.getFullYear())
}

/**
 * Formate une « date de sortie » (release_date : année seule, AAAA-MM-JJ ou
 * chaîne ISO8601) en jj/mm/aaaa — temps local. Si seule l'année est présente
 * (ou si la chaîne n'est pas parseable comme date complète), renvoie l'année
 * extraite ; null si la valeur est absente / invalide.
 */
export function releaseDateFr(value) {
  const s = String(value ?? '').trim()
  if (!s) return null
  const p = (n) => String(n).padStart(2, '0')
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s.slice(0, 10))
    ? new Date(`${s.slice(0, 10)}T00:00:00`)
    : new Date(s)
  if (!Number.isNaN(d.getTime())) {
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`
  }
  const m = s.match(/(19|20)\d{2}/)
  return m ? m[0] : null
}
