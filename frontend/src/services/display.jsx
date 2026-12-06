/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { createContext, useCallback, useContext, useMemo, useState } from 'react'

/* Clés localStorage SÉPARÉES par section : les préférences d'affichage de
   « Mes disques » (SCOPE_DISKS) et de « Mes BD » (SCOPE_COMICS) sont
   totalement indépendantes — changer le mode grille/liste d'une page ne
   modifie jamais l'autre. L'ancien stockage monolithique (STORAGE_KEY_LEGACY,
   « geek0thek_display ») est migré une fois vers les deux scopes à la
   première visite, puis abandonné (le dashboard force sa grille : il n'a pas
   de scope dédié). */
const STORAGE_KEY_DISKS = 'geek0thek_display_disks'
const STORAGE_KEY_COMICS = 'geek0thek_display_comics'
const STORAGE_KEY_GAMES = 'geek0thek_display_games'
const STORAGE_KEY_BOOKS = 'geek0thek_display_books'
const STORAGE_KEY_TABLETOP = 'geek0thek_display_tabletop'
const STORAGE_KEY_MOVIES = 'geek0thek_display_movies'
const STORAGE_KEY_LEGACY = 'geek0thek_display'

/** Scopes d'affichage reconnus (pages de collection « Mes disques » / « Mes BD » / « Jeux vidéo » / « Livres & magazines » / « Jeux de Rôle / Plateau » / « Films / Séries »). */
export const DISPLAY_SCOPES = Object.freeze({ disks: 'disks', comics: 'comics', games: 'games', books: 'books', tabletop: 'tabletop', movies: 'movies' })

const STORAGES = Object.freeze({
  [DISPLAY_SCOPES.disks]: STORAGE_KEY_DISKS,
  [DISPLAY_SCOPES.comics]: STORAGE_KEY_COMICS,
  [DISPLAY_SCOPES.games]: STORAGE_KEY_GAMES,
  [DISPLAY_SCOPES.books]: STORAGE_KEY_BOOKS,
  [DISPLAY_SCOPES.tabletop]: STORAGE_KEY_TABLETOP,
  [DISPLAY_SCOPES.movies]: STORAGE_KEY_MOVIES,
})

/**
 * Types d'image proposés dans les options de la vue en grille :
 * « Principal » et « Vignettes ». « Bannière » et « Logo » ont été RETIRÉS du
 * menu OPTIONS D'AFFICHAGE (toutes bibliothèques, tous thèmes) ; toute valeur
 * sauvegardée sur l'un de ces deux modes est normalisée vers « Principal »
 * (cf. LOCKED_IMAGE_TYPES / sanitizeImageType). « Vignettes » n'est
 * sélectionnable que si la bibliothèque contient au moins un dossier parent /
 * regroupement NON VIDE (cf. ViewToolbar). Les types dérivés sont produits
 * côté CLIENT par le convertisseur Canvas (utils/gridImageConverter.js) —
 * visuel dédié (banner_url / logo_url / thumbnails) si présent, sinon dérivé
 * de l'image principale (recadrage panoramique, extraction centrée sur fond
 * propre, planche rognée).
 */
export const IMAGE_TYPES = [
  { value: 'main', label: 'Principal' },
  { value: 'thumbnails', label: 'Vignettes' },
]

/** Valeurs d'image RETIRÉES du menu (Bannière / Logo) : toute valeur
 *  sauvegardée ou courante portant l'un de ces deux modes est repliée proprement
 *  sur « Principal » — aucun état orphelin ne doit rester actif. */
export const LOCKED_IMAGE_TYPES = Object.freeze(['banner', 'logo'])

/** Normalise un type d'image : toute valeur retirée du menu (banner / logo)
 *  est repliée proprement sur « Principal » — aucune tuile ne doit rester
 *  bloquée sur un mode désormais indisponible. */
export function sanitizeImageType(value) {
  if (!IMAGE_VALUES.includes(value)) return DEFAULT_DISPLAY.imageType
  return LOCKED_IMAGE_TYPES.includes(value) ? DEFAULT_DISPLAY.imageType : value
}

export const DEFAULT_DISPLAY = Object.freeze({
  view: 'grid',
  imageType: 'main',
  showTitle: true,
  showYear: true,
  showBadges: true,
  jukebox: false,
})

const VIEWS = ['grid', 'list']
const IMAGE_VALUES = IMAGE_TYPES.map((t) => t.value)

/** Normalise une valeur stockée / partiellement fournie. */
function sanitize(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  return {
    view: VIEWS.includes(src.view) ? src.view : DEFAULT_DISPLAY.view,
    // Repli propre : un état sauvegardé sur « Bannière » / « Logo » (modes
    // retirés du menu) est ramené automatiquement sur « Principal ».
    imageType: sanitizeImageType(src.imageType),
    showTitle: typeof src.showTitle === 'boolean' ? src.showTitle : DEFAULT_DISPLAY.showTitle,
    showYear: typeof src.showYear === 'boolean' ? src.showYear : DEFAULT_DISPLAY.showYear,
    showBadges: typeof src.showBadges === 'boolean' ? src.showBadges : DEFAULT_DISPLAY.showBadges,
    jukebox: typeof src.jukebox === 'boolean' ? src.jukebox : DEFAULT_DISPLAY.jukebox,
  }
}

function readStored(storageKey) {
  try {
    return JSON.parse(localStorage.getItem(storageKey))
  } catch {
    return null
  }
}

function persist(settings, storageKey) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(settings))
  } catch {
    /* stockage indisponible : les préférences restent en mémoire */
  }
}

/**
 * Initialise le scope demandé : lit sa propre clé localStorage ; sans
 * donnée, reprend l'ancienne valeur MONOLITHIQUE si elle existe (migration
 * d'un ancien profil : les deux sections héritent alors de la vue unique
 * d'avant), sinon valeurs par défaut.
 */
function loadForScope(scope) {
  const storageKey = STORAGES[scope] || STORAGE_KEY_LEGACY
  return sanitize(readStored(storageKey) ?? readStored(STORAGE_KEY_LEGACY))
}

const DisplayContext = createContext(null)

/**
 * Préférences d'affichage par section (mode grille/liste, type d'image,
 * options de la carte), persistées en localStorage — chaque scope possède sa
 * propre clé :
 *   scope 'disks'  → « geek0thek_display_disks »  (page « Mes disques »)
 *   scope 'comics' → « geek0thek_display_comics » (page « Mes BD »)
 * `scope` par défaut : 'disks' — le dashboard force sa grille (il ne lit que
 * showTitle/showYear/jukebox) et partage donc le scope disques.
 *
 * Changer le mode d'affichage dans une section n'a AUCUN effet sur l'autre :
 * `update({ view: 'list' })` sur le scope 'disks' ne touche jamais la clé
 * « comics » (et inversement).
 */
export function DisplayProvider({ children, scope = DISPLAY_SCOPES.disks }) {
  const storageKey = STORAGES[scope] || STORAGE_KEY_LEGACY
  const [settings, setSettings] = useState(() => loadForScope(scope))

  const update = useCallback(
    (patch) => {
      setSettings((prev) => {
        const next = sanitize({ ...prev, ...patch })
        persist(next, storageKey)
        return next
      })
    },
    [storageKey],
  )

  const reset = useCallback(() => {
    persist({ ...DEFAULT_DISPLAY }, storageKey)
    setSettings({ ...DEFAULT_DISPLAY })
  }, [storageKey])

  const value = useMemo(() => ({ settings, update, reset }), [settings, update, reset])
  return <DisplayContext.Provider value={value}>{children}</DisplayContext.Provider>
}

export function useDisplay() {
  const ctx = useContext(DisplayContext)
  if (!ctx) throw new Error('useDisplay() doit être utilisé à l’intérieur de <DisplayProvider>.')
  return ctx
}
