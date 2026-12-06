/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useTranslation } from 'react-i18next'

/**
 * Badge compteur de collection (« X artistes — Y disques » / « X séries BD — Y albums BD ») :
 * positionné à GAUCHE de la barre de recherche, sur une seule ligne (shrink-0 +
 * whitespace-nowrap), hauteur harmonisée h-12 comme le reste de la barre d'actions.
 * Les bibliothèques mixtes affichent un DÉCOMPTE INDIVIDUEL par sous-type
 * (« 3 films / 1 série », « 2 livres / 1 magazine », « 1 jeu de rôle / 2 jeux de plateau »).
 *
 * Le type de collection est EXPLICITE (prop `type`, « disks » ou « comics ») —
 * jamais déduit de la présence d'`items` : la page « Mes BD » transmet bien
 * `items={comics.length}` et un `type` incertain affichait les libellés disques.
 *
 * Typographie imposée :
 *  - thème « Comic Books » → police JAUNE VIF (--cb-yellow) avec OMBRAGE NOIR,
 *    définie à la fin de src/themes/comic-books.css (bloc [data-theme='comic-books']
 *    .collection-badge, !important pour écraser le gris d'origine) ;
 *  - tous les autres thèmes (notamment « Geek0thek ») → police GRIS TRÈS CLAIR,
 *    GRAS (bold), avec OMBRAGE NOIR (halo dur noir multi-directionnel).
 * Les variables (--badge-foreground / --badge-outline / --badge-outline-size)
 * sont définies dans index.css (@layer components → gagne sur les utilitaires
 * Tailwind text-* du JSX lors du tie-break source).
 *
 * `counts` : décompte par SOUS-TYPE pour les bibliothèques mixtes
 * (films/séries, livres/magazines, JDR/plateau) — ex. `{ films: 3, series: 1 }`.
 * Chaque sous-compteur est accordé singulier/pluriel via i18next (_one/_other).
 */
export default function CollectionCounter({ groups, items, counts, type = 'comics' }) {
  const { t } = useTranslation()
  // « Mes Jeux vidéo » : un seul compteur (pas de notion de groupe/série).
  if (type === 'games') {
    return (
      <span className="collection-badge h-12 shrink-0" role="status">
        {t('collection.gamesBadge', { games: items })}
      </span>
    )
  }
  // « Mes Livres / Magazines » : décompte individuel livres / magazines,
  // chacun accordé au singulier/pluriel (i18next _one/_other).
  if (type === 'books') {
    const books = counts?.books ?? 0
    const magazines = counts?.magazines ?? 0
    return (
      <span className="collection-badge h-12 shrink-0 whitespace-nowrap" role="status">
        {t('collection.bookCount', { count: books })} / {t('collection.magazineCount', { count: magazines })}
      </span>
    )
  }
  // « Mes Jeux de Rôle / Plateau » : décompte individuel JDR / plateau,
  // chacun accordé au singulier/pluriel (i18next _one/_other).
  if (type === 'tabletop') {
    const rpgs = counts?.rpgs ?? 0
    const boardgames = counts?.boardgames ?? 0
    return (
      <span className="collection-badge h-12 shrink-0 whitespace-nowrap" role="status">
        {t('collection.rpgCount', { count: rpgs })} / {t('collection.boardgameCount', { count: boardgames })}
      </span>
    )
  }
  // « Mes Films / Séries » : décompte individuel films / séries,
  // chacun accordé au singulier/pluriel (i18next _one/_other).
  if (type === 'movies') {
    const films = counts?.films ?? 0
    const series = counts?.series ?? 0
    return (
      <span className="collection-badge h-12 shrink-0 whitespace-nowrap" role="status">
        {t('collection.movieCount', { count: films })} / {t('collection.seriesCount', { count: series })}
      </span>
    )
  }
  const isDisks = type === 'disks' // « Mes Disques » / « Mes BD »
  const value = t(
    isDisks ? 'collection.collectionBadge' : 'collection.comicBadge',
    isDisks
      ? { artists: groups, vinyls: items }
      : { series: groups, albums: items },
  )
  return (
    <span className="collection-badge h-12 shrink-0" role="status">
      {value}
    </span>
  )
}
