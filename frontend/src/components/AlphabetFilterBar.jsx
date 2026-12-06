/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

/**
 * Barre de filtre alphabétique horizontale (#, A–Z) des pages de collections.
 *
 * - Disposition : UNE ligne horizontale, intégrée directement SOUS le bloc de
 *   recherche / sélection Grille-Liste (cf. pages Collection / ComicCollection).
 * - Boutons : `#` (chiffres + caractères spéciaux) puis A à Z, suivi d'un
 *   bouton de réinitialisation « Tous » qui lève le filtre actif et réaffiche
 *   la vue globale complète.
 * - Normalisation des accents : É/È/Ê → E, À/Â/Ä → A… via NFD + suppression des
 *   diacritiques — « Les Étrangers » correspond donc au bouton E, « À la page »
 *   au bouton A.
 * - Style : piloté par les variables CSS du thème actif (--accent-strong,
 *   --accent-contrast, --ring) ; les thèmes « Médiathèque » et « Comic Books »
 *   scellent leurs propres déclinaisons (cf. themes/library.css,
 *   themes/comic-books.css).
 * - Caractères ACTIFS (qui pointent vers des éléments existants) : posent
 *   l'attribut data-has-matches — la règle générique de src/index.css les
 *   colorise alors en --alphabet-active du thème actif (Médiathèque = orange,
 *   Comic Books = rose flash, futurs thèmes = accent principal var(--accent)).
 *   Le thème « Geek0thek » (dark) est exclu : il intègre déjà sa propre
 *   logique et n'est pas modifié.
 *
 * Props :
 *  - labels    : liste de libellés à filtrer (noms d'artistes / de séries,
 *                ou TITRES des fiches pour les vues à plat Films/Livres/Jeux)
 *  - value     : lettre active ('A'…'Z', '#' ou null)
 *  - onChange  : callback(letterOrNull) — null = filtre levé
 *  - leading   : (optionnel) nœud React rendu à GAUCHE de la barre, avant les
 *                lettres — un <select> de filtre principal (« Type d'entrée »,
 *                « Plateforme »…) qui décale les lettres vers la droite. Les
 *                pages BD / Disques ne le transmettent pas : la barre reste
 *                strictement identique (#, A–Z, Tous).
 */

// Classe du <select> de filtre principal rendu dans le slot `leading` : même
// hauteur (h-8) que les boutons de lettres, bordure / fond / focus alignés sur
// la barre — les thèmes « Médiathèque » / « Comic Books » héritent via les
// variables (--accent-strong, --ring) déjà scellées sur .cb-alphabet.
// Largeur FIXE (w-44) : un <select> natif s'auto-taille sur son option la plus
// longue — le dropdown « Plateforme » des Jeux vidéo (valeurs multi-plateformes
// type « PC, PlayStation 5, Xbox One… ») déborderait et écraserait la rangée de
// lettres. Une largeur homogène aligne aussi tous les dropdowns de tête
// (« Type d'entrée » Livres / Films / JDR-Plateau) sur une même dimension.
// w-44 (176px) : largeur suffisante pour afficher INTÉGRALEMENT le libellé
// « --- AFFICHAGE --- » (w-36 / 144px le tronquait en « --- AFFICHAGE -… »).
// La rangée # A..Z ... Bibliothèque tient toujours sur UNE ligne sans scrollbar
// horizontale (overflow-x-hidden de la barre).
export const LEADING_SELECT_CLS =
  'h-8 w-44 max-w-[11rem] shrink-0 truncate rounded-lg border border-night-600 bg-night-800 px-2 text-xs font-semibold text-slate-100 outline-none transition focus:border-gold-500/60 focus:ring-2 focus:ring-gold-500/20'

// Variante DÉMARCÉE du <select> de tête (dropdown « Affichage » de
// « Mes Films / Séries ») : MÊME hauteur (h-8), MÊME largeur (w-44) et même
// alignement que LEADING_SELECT_CLS — la barre alphabétique ne change ni de
// hauteur ni de rythme. Le démarquage repose UNIQUEMENT sur les variables
// d'accent du thème actif : bordure 2px en --accent-strong, fond teinté
// (color-mix accent 14 % sur transparent) et focus en --ring — chaque thème
// (Geek0thek or, Médiathèque orange, Comic Books jaune, Néon fuchsia…)
// colore donc le dropdown à sa propre couleur sans règle dédiée.
export const LEADING_SELECT_ACCENT_CLS =
  'h-8 w-44 max-w-[11rem] shrink-0 truncate rounded-lg border-2 border-[var(--accent-strong)] bg-[color-mix(in_srgb,var(--accent-strong)_14%,transparent)] px-2 text-xs font-bold text-white outline-none transition focus:border-[var(--accent-strong)] focus:ring-2 focus:ring-[var(--ring)]'

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')

/** Normalise un libellé : minuscules, diacritiques retirés (É → e, À → a…). */
export function normalizeLabel(label) {
  return String(label || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

/**
 * Lettre de la barre correspondant à un libellé :
 *  - '#' si le premier caractère significatif est un chiffre ou un caractère
 *    spécial (ni lettre ni espace) ;
 *  - sinon la première LETTRE du libellé, accent normalisé.
 */
export function letterOf(label) {
  const clean = normalizeLabel(label).replace(/^[^a-z0-9]+/, '')
  if (!clean) return '#'
  return /^[0-9]/.test(clean) ? '#' : clean[0].toUpperCase()
}

/** Compteurs par lettre : { A: 3, B: 1, ... } — les lettres vides sont absentes. */
export function countLetters(labels) {
  const counts = {}
  for (const label of labels || []) {
    const letter = letterOf(label)
    counts[letter] = (counts[letter] || 0) + 1
  }
  return counts
}

export default function AlphabetFilterBar({ labels, value, onChange, leading }) {
  const { t } = useTranslation()
  const counts = useMemo(() => countLetters(labels), [labels])

  const buttonCls = (letter) => {
    const active = value === letter
    const empty = !counts[letter]
    return `h-8 min-w-[2rem] shrink-0 rounded-lg px-1 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${
      active
        ? 'bg-[var(--accent-strong)] text-[var(--accent-contrast)] shadow-[0_8px_16px_-8px_var(--ring)]'
        : empty
          ? 'cursor-default text-slate-500/40'
          : 'text-slate-300 hover:bg-night-700 hover:text-white'
    }`
  }

  const titleFor = (letter) => {
    if (letter === '#') return t('collection.filterNumbers')
    if (!counts[letter]) return t('collection.filterEmpty', { letter })
    return t('collection.filterLetter', { letter, count: counts[letter] })
  }

  return (
    // cb-alphabet : ancre CSS des thèmes « Médiathèque » / « Comic Books ».
    // gap-0.5 + overflow-x-hidden : la rangée « # A..Z … Bibliothèque » tient sur
    // UNE ligne sans scrollbar horizontale (dropdown de tête réduit à w-36).
    <div className="cb-alphabet flex items-center gap-0.5 overflow-x-hidden rounded-xl border border-night-600/70 bg-night-800/70 p-1.5 backdrop-blur" role="group" aria-label={t('collection.filterAlphabet')}>
      {/* Filtre principal (dropdown « Type d'entrée » / « Plateforme ») rendu à
          GAUCHE : les lettres #, A–Z et le bouton « Tous » sont décalés vers la
          droite. Absent sur les pages BD / Disques (pas de prop `leading`). */}
      {leading ? <div className="shrink-0">{leading}</div> : null}
      {['#', ...LETTERS].map((letter) => (
        <button
          key={letter}
          type="button"
          disabled={!counts[letter]}
          aria-pressed={value === letter}
          data-has-matches={counts[letter] ? 'true' : undefined}
          title={titleFor(letter)}
          onClick={() => onChange(value === letter ? null : letter)}
          className={buttonCls(letter)}
        >
          {letter}
        </button>
      ))}
      {/* Bouton de réinitialisation « Bibliothèque » : lève le filtre actif
          (null) et réaffiche la vue globale complète. Mis en évidence quand un
          filtre est actif ; inerte sinon. Le libellé reprend la couleur des
          boutons « Ajouter… » du thème actif (cf. .cb-alphabet-library dans
          src/index.css + scellé Comic Books dans themes/comic-books.css). */}
      <button
        type="button"
        disabled={!value}
        aria-pressed={false}
        title={t('collection.filterAll')}
        onClick={() => onChange(null)}
        className={`cb-alphabet-library h-8 shrink-0 rounded-lg px-2 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${
          value
            ? 'bg-[var(--accent-strong)] text-[var(--accent-contrast)] shadow-[0_8px_16px_-8px_var(--ring)]'
            : 'cursor-default'
        }`}
      >
        {t('collection.filterAll')}
      </button>
    </div>
  )
}
