/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
/**
 * Utilitaires de regroupement des collections :
 * - BD    : groupées par « Série » (les albums sans série forment « Hors série »)
 * - Disques : groupés par « Artiste » (« Divers » pour les artistes vides)
 *
 * Chaque groupe exposé contient :
 *  - key       : identifiant stable (clé React)
 *  - name      : nom affiché sur la tuile
 *  - items     : éléments triés (tome, puis date de sortie)
 *  - coverUrl  : première image disponible du groupe (tuile niveau 1)
 */

export const NO_SERIES_KEY = '__no_series__'
export const NO_SERIES_LABEL = 'Hors série'
export const NO_ARTIST_KEY = '__no_artist__'
export const NO_ARTIST_LABEL = 'Divers'
// Regroupement FILMS & SÉRIES (dossier parent) : clé / libellé du groupe sans
// nom de dossier (repli — ne devrait pas se produire : les séries tombent sur
// leur titre, les films « Suite… » OUI exigent un nom de dossier).
export const NO_PARENT_KEY = '__no_parent__'
export const NO_PARENT_LABEL = 'Hors dossier'

/* IMAGE DE DOSSIER PARENT — JDR / PLATEAUX (tabletop_games.parent_image) :
   repli propre porté par l'affichage quand aucune image n'est téléversée
   (upload manuel « parentImage » uniquement, pas d'auto-import) : la tuile de
   dossier retombe sur l'emblème local img/no_jdr.jpg. */
export const DEFAULT_TABLETOP_PARENT_IMAGE = '/img/no_jdr.jpg'

/* IMAGE DE DOSSIER PARENT — JEUX VIDÉO (video_games.parent_image) : repli
   propre porté par l'affichage quand aucune image n'est téléversée (upload
   manuel « parentImage » uniquement, pas d'auto-import) : la tuile de dossier
   retombe sur l'emblème local img/no_jv.jpg. */
export const DEFAULT_GAME_PARENT_IMAGE = '/img/no_jv.jpg'

/* IMAGE DE SÉRIE — chemin local de repli porté par le backend (repli propre
   en cas d'échec de la récupération Open Library / Google Books ou upload
   manuel « seriesImage », cf. seriesService.js) : à traiter comme « absence »
   d'image dédiée, la tuile de série retombe alors sur la première couverture
   du groupe (couverture d'ALBUM — `cover_url` reste toujours inchangée). */
export const DEFAULT_SERIES_IMAGE = '/img/no_title.jpg'

/** Normalise un libellé de groupe (minuscules, apostrophes normalisées). */
export function groupKeyOf(name, fallbackKey) {
  const clean = String(name || '').trim().toLowerCase().replace(/['’]/g, "'")
  return clean || fallbackKey
}

/**
 * Tri « numérique d'abord, alphabétique ensuite » :
 * Tome 2 passe devant « 2.5 », qui passe devant « Saga complète ».
 */
export function sortTomeValues(values) {
  const parse = (v) => {
    const m = String(v).match(/(\d+(?:[.,]\d+)?)/)
    return m ? Number(m[1].replace(',', '.')) : null
  }
  return [...values].sort((a, b) => {
    const na = parse(a)
    const nb = parse(b)
    if (na !== null && nb !== null && na !== nb) return na - nb
    if (na !== null) return -1
    if (nb !== null) return 1
    return String(a).localeCompare(String(b), 'fr')
  })
}

function byReleaseDesc(a, b) {
  const da = a.releaseDate ? String(a.releaseDate).slice(0, 10) : '0000'
  const db = b.releaseDate ? String(b.releaseDate).slice(0, 10) : '0000'
  return db.localeCompare(da)
}

function byReleaseAsc(a, b) {
  const da = a.releaseDate ? String(a.releaseDate).slice(0, 10) : '0000'
  const db = b.releaseDate ? String(b.releaseDate).slice(0, 10) : '0000'
  return da.localeCompare(db)
}

/* Tri des DISQUES par date de sortie CROISSANTE (plus ancien d'abord) :
   - normalisation du type (number / string / null) : les 10 premiers
     caractères de la date ISO « AAAA-MM-JJ » se comparent correctement en
     lexicographique, quelle que soit la longueur réelle de la valeur ;
   - dates manquantes (null / vide / non datée) placées à la FIN, de manière
     stable ;
   - tie-breaker déterministe pour les dates identiques : titre (fr), puis id. */
function byVinylReleaseAsc(a, b) {
  const rawA = a.releaseDate != null ? String(a.releaseDate).trim() : ''
  const rawB = b.releaseDate != null ? String(b.releaseDate).trim() : ''
  const da = /^\d{4}-\d{2}-\d{2}/.test(rawA) ? rawA.slice(0, 10) : null
  const db = /^\d{4}-\d{2}-\d{2}/.test(rawB) ? rawB.slice(0, 10) : null
  if (da !== null && db !== null) {
    return da.localeCompare(db) || String(a.title || '').localeCompare(String(b.title || ''), 'fr') || (a.id - b.id)
  }
  if (da === null && db === null) {
    return String(a.title || '').localeCompare(String(b.title || ''), 'fr') || (a.id - b.id)
  }
  return da === null ? 1 : -1
}

/* Normalise un chemin d'image pour COMPARAISON (miroir de normalizeStoredCoverPath
   du backend) : détache le préfixe d'origine (https://site/…) et force le préfixe
   « /uploads/ » sur les chemins locaux legacy (« /comics/… » -> « /uploads/comics/… »).
   Sert à la détection de contamination croisée série/couverture ci-dessous. */
function canonicalImagePath(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  let p = raw.replace(/^https?:\/\/[^/]+/i, '')
  if (p.startsWith('/uploads/')) return p
  if (p.startsWith('/')) {
    const rel = p.slice(1).split('/').filter(Boolean).join('/')
    return rel ? `/uploads/${rel}` : p
  }
  return p
}

/* Image / logo DÉDIÉ à une SÉRIE : 1re image « seriesImage » NON par défaut
   trouvée parmi les tomes du groupe (les tomes partagent la même image de
   série — comics.series_image portée par le backend). null si aucun tome ne
   porte une vraie image dédiée -> la tuile retombe sur la première couverture.
   GARDE CROISÉE : une ligne legacy peut porter en series_image la couverture
   d'UN AUTRE tome (la garde DTO par ligne ne compare qu'à SA PROPRE cover_url,
   donc cette valeur traverse l'API) ; elle est traitée ici comme « absence » —
   jamais une jaquette de tome sur la tuile de série. */
function seriesImageOf(items) {
  const covers = new Set(
    items.map((i) => canonicalImagePath(i.coverUrl)).filter(Boolean)
  )
  const withImage = items.find((i) => {
    const raw = String(i.seriesImageUrl || '').trim()
    if (!raw || raw === DEFAULT_SERIES_IMAGE) return false
    // Contamination croisée : cette « image de série » est en réalité la
    // couverture d'un tome du groupe -> absence (repli img/no_title.jpg).
    if (covers.has(canonicalImagePath(raw))) return false
    return true
  })
  return withImage ? withImage.seriesImageUrl : null
}

/** Regroupe une liste de BD par série (tomes triés par numéro, puis date). */
export function groupComicsBySeries(comics) {
  const map = new Map()
  for (const comic of comics) {
    const key = groupKeyOf(comic.series, NO_SERIES_KEY)
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(comic)
  }

  const groups = []
  for (const [key, items] of map) {
    // Tomes numérotés d'abord (ordre numérique, ex. 2 avant « 2.5 »),
    // puis les albums sans tome, chacun par date de sortie croissante.
    const tomes = items.filter((i) => i.tomeNumber)
    const sansTome = items.filter((i) => !i.tomeNumber)
    tomes.sort((a, b) => {
      if (String(a.tomeNumber).trim() === String(b.tomeNumber).trim()) {
        return byReleaseAsc(a, b) || (a.id - b.id)
      }
      const first = sortTomeValues([a.tomeNumber, b.tomeNumber])[0]
      return a.tomeNumber === first ? -1 : 1
    })
    sansTome.sort((a, b) => byReleaseAsc(a, b) || (a.id - b.id))
    const sorted = [...tomes, ...sansTome]

    const withCover = sorted.find((i) => i.coverUrl)
    // TOTAL D'ALBUMS de la série (series.total_albums porté par le backend —
    // saisi MANUELLEMENT dans le formulaire « Ajouter / modifier une BD »,
    // menu 1–99) : null si jamais renseigné -> l'affichage retombe sur le
    // simple compteur « X albums » possédés.
    const totalAlbums = key === NO_SERIES_KEY ? null : (sorted[0]?.totalAlbums ?? null)
    groups.push({
      key,
      name: items.find((i) => i.series)?.series.trim() || NO_SERIES_LABEL,
      items: sorted,
      // Couverture d'ALBUM (première image disponible) — visuelle des tomes
      // individuels : inchangée.
      coverUrl: withCover ? withCover.coverUrl : null,
      // Image / logo DÉDIÉ à la SÉRIE (colonne comics.series_image portée par
      // le backend — Open Library / Google Books ou upload manuel « seriesImage ») :
      // utilisée UNIQUEMENT sur la tuile de série de la grille « Mes BD ».
      // Le repli propre img/no_title.jpg est traité comme une absence.
      seriesImage: key === NO_SERIES_KEY ? null : seriesImageOf(sorted),
      isUnlabeled: key === NO_SERIES_KEY,
      // Total publié (null = jamais compté) + tomes possédés dans cette
      // collection — sous-titre « X albums sur Y albums » de la série.
      totalAlbums,
      ownedCount: sorted.length,
    })
  }

  // Groupes nommés d'abord (A→Z), « Hors série » en dernier.
  groups.sort((a, b) => {
    if (a.isUnlabeled !== b.isUnlabeled) return a.isUnlabeled ? 1 : -1
    return a.name.localeCompare(b.name, 'fr')
  })
  return groups
}

/* IMAGE D'ARTISTE — chemin local de repli porté par le backend (repli propre
   en cas d'échec de la récupération automatique) : à traiter comme « absence »
   de photo d'artiste, la tuile de groupe retombe alors sur son fond dédié. */
export const DEFAULT_ARTIST_IMAGE = '/img/no_group.jpg'

/* Photo / logo d'ARTISTE d'un groupe : première image NON par défaut trouvée
   parmi les disques du groupe (les disques partagent l'image de leur artiste).
   null si aucun disque ne porte une vraie photo -> la tuile affiche son fond. */
function artistImageOf(items) {
  const withImage = items.find(
    (i) => i.artistImage && String(i.artistImage).trim() !== DEFAULT_ARTIST_IMAGE
  )
  return withImage ? withImage.artistImage : null
}

/** Regroupe une liste de disques par artiste (disques triés par date de
 *    sortie CROISSANTE — plus ancien d'abord, cf. byVinylReleaseAsc). */
export function groupVinylsByArtist(vinyls) {
  const map = new Map()
  for (const vinyl of vinyls) {
    const key = groupKeyOf(vinyl.artist, NO_ARTIST_KEY)
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(vinyl)
  }

  const groups = []
  for (const [key, items] of map) {
    items.sort(byVinylReleaseAsc)
    const withCover = items.find((i) => i.coverUrl)
    groups.push({
      key,
      name: items.find((i) => i.artist)?.artist.trim() || NO_ARTIST_LABEL,
      items,
      coverUrl: withCover ? withCover.coverUrl : null,
      // Photo / logo d'ARTISTE (grille « Mes Disques » uniquement — les
      // jaquettes des disques individuels restent sur coverUrl).
      artistImage: key === NO_ARTIST_KEY ? null : artistImageOf(items),
      isUnlabeled: key === NO_ARTIST_KEY,
    })
  }

  // Groupes nommés d'abord (A→Z), « Divers » en dernier.
  groups.sort((a, b) => {
    if (a.isUnlabeled !== b.isUnlabeled) return a.isUnlabeled ? 1 : -1
    return a.name.localeCompare(b.name, 'fr')
  })
  return groups
}

/* Tri films / séries : année de sortie décroissante (les plus récents d'abord),
   puis date d'ajout décroissante, puis id (stabilité). Les films/séries portent
   `releaseYear` (nombre) — pas de releaseDate. */
function byMovieYearDesc(a, b) {
  const ya = Number(a.releaseYear || 0)
  const yb = Number(b.releaseYear || 0)
  if (ya !== yb) return yb - ya
  const da = String(a.addedDate || '').localeCompare(String(b.addedDate || ''))
  return da !== 0 ? -da : (a.id > b.id ? 1 : -1)
}

/* Image du DOSSIER PARENT d'un groupe films/séries : première image « parentImage »
   NON par défaut trouvée parmi les éléments du groupe (ils partagent la même image
   de dossier — movies_series.parent_image portée par le backend : upload manuel ou
   auto-import TMDb pour les séries). null si aucun élément ne porte une vraie image
   -> la tuile retombe sur l'emblème local img/no_group.jpg. */
function parentImageOf(items) {
  const withImage = items.find(
    (i) => i.parentImage && String(i.parentImage).trim() !== DEFAULT_ARTIST_IMAGE
  )
  return withImage ? withImage.parentImage : null
}

/**
 * Regroupe une liste de films / séries par DOSSIER PARENT (même hiérarchie que
 * disques-sous-artiste et tomes-sous-série BD, mais par NOM de dossier porté sur
 * la ligne — movies_series.parent_name) :
 *   - SÉRIE                -> TOUJOURS regroupée (dossier = parentName || titre) ;
 *   - FILM « Suite… » OUI  -> regroupé sous son parentName ;
 *   - FILM « Suite… » NON  -> AUTONOME : retourné à plat dans `standalone` et
 *     affiché DIRECTEMENT au niveau racine de la bibliothèque (aucune tuile
 *     dossier, plus de repli « Hors dossier »).
 * Retourne { groups, standalone } : les groupes triés A→Z portent
 * { key, name, items, coverUrl, parentImage, episodeCount, hasSeries } ;
 * `standalone` contient les films autonomes (NON), triés comme les autres.
 */
export function groupMoviesByParent(movies) {
  const map = new Map()
  const standalone = []
  for (const m of movies) {
    const isSeries = m.entryType === 'series'
    // Une série est TOUJOURS regroupée ; un film l'est seulement si « Suite… » OUI.
    // Les films autonomes (NON) ne forment PLUS de dossier : ils restent à plat,
    // affichés directement au niveau racine (pas de tuile « Hors dossier »).
    if (isSeries || m.isSuite) {
      const name = String(m.parentName || (isSeries ? m.title : '')).trim()
      const key = groupKeyOf(name)
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(m)
    } else {
      standalone.push(m)
    }
  }
  const groups = []
  for (const [key, items] of map) {
    items.sort(byMovieYearDesc)
    const withCover = items.find((i) => i.coverUrl)
    // Nom du DOSSIER : parentName partagé par tous les éléments du groupe ; repli
    // sur le titre pour une série legacy sans parent_name.
    const name =
      items.find((i) => i.parentName)?.parentName.trim() ||
      items.find((i) => i.entryType === 'series')?.title?.trim() ||
      key
    // Compteur DIFFÉRENCIÉ de la tuile du dossier parent :
    //  - dossier contenant une SÉRIE -> nombre d'ÉPISODES (episodesCount, saisi
    //    dans le formulaire ; repli sur le nombre de lignes si jamais renseigné) ;
    //  - dossier de FILMS (« Suite… » OUI) -> nombre de FILMS (items.length).
    const hasSeries = items.some((i) => i.entryType === 'series')
    const episodeCount = hasSeries
      ? items.reduce(
          (sum, i) => sum + (Number(i.episodesCount) > 0 ? Number(i.episodesCount) : 1),
          0
        )
      : null
    groups.push({
      key,
      name,
      items,
      // Couverture d'AFFICHE (première image disponible) — visuelle des éléments
      // individuels : inchangée.
      coverUrl: withCover ? withCover.coverUrl : null,
      // Image / logo DÉDIÉ au DOSSIER PARENT (movies_series.parent_image — upload
      // manuel ou auto-import TMDb pour les séries) : utilisée UNIQUEMENT sur la
      // tuile de groupe. Le repli propre img/no_group.jpg est traité comme absence.
      parentImage: parentImageOf(items),
      episodeCount,
      hasSeries,
    })
  }
  // Groupes nommés d'abord (A→Z).
  groups.sort((a, b) => a.name.localeCompare(b.name, 'fr'))
  standalone.sort(byMovieYearDesc)
  return { groups, standalone }
}

/**
 * Libellé du compteur DIFFÉRENCIÉ d'un DOSSIER PARENT livres / magazines
 * (source unique reprise par GroupCard / GroupedItemList / en-tête niveau 2) :
 *   - dossier de MAGAZINES -> « X magazine(s) » (collection.magazineCount) ;
 *   - dossier de LIVRES    -> « X livre(s) » (collection.bookCount) ;
 *   - dossier mixte        -> « X livre / magazine » (collection.booksCount).
 * Renvoie { key, count } : clé i18n (singulier/pluriel géré par _one/_other) +
 * nombre à interpoler.
 */
export function bookGroupCountLabel(bookCount, magazineCount) {
  if (magazineCount > 0 && bookCount === 0) {
    return { key: 'collection.magazineCount', count: magazineCount }
  }
  if (bookCount > 0 && magazineCount === 0) {
    return { key: 'collection.bookCount', count: bookCount }
  }
  return { key: 'collection.booksCount', count: bookCount + magazineCount }
}

/**
 * Regroupe une liste de livres / magazines par DOSSIER PARENT (même hiérarchie
 * que films-sous-dossier, disques-sous-artiste et tomes-sous-série BD, mais par
 * NOM de dossier porté sur la ligne — books_magazines.parent_name) :
 *   - MAGAZINE             -> TOUJOURS regroupé (dossier = parentName ||
 *     nom du magazine `seriesOrMagazine` || titre) ;
 *   - LIVRE « Suite… » OUI -> regroupé sous son parentName (repli sur le titre
 *     si jamais de nom saisi — le livre forme alors son propre dossier) ;
 *   - LIVRE « Suite… » NON -> AUTONOME : retourné à plat dans `standalone` et
 *     affiché DIRECTEMENT au niveau racine de la bibliothèque (aucune tuile
 *     dossier, plus de repli « Hors dossier »).
 * Retourne { groups, standalone } : les groupes triés A→Z portent
 * { key, name, items, coverUrl, parentImage, isUnlabeled, bookCount,
 * magazineCount, countLabelKey, countLabelCount } ; `standalone` contient les
 * livres autonomes (NON), triés comme les autres.
 */
export function groupBooksByParent(books) {
  const map = new Map()
  const standalone = []
  for (const b of books) {
    const isMagazine = b.entryType === 'magazine'
    // Un magazine est TOUJOURS regroupé ; un livre l'est seulement si
    // « Suite… » OUI. Les livres autonomes (NON) ne forment PLUS de dossier :
    // ils restent à plat, affichés directement au niveau racine (pas de tuile
    // « Hors dossier »).
    if (isMagazine || b.isSuite) {
      const name = String(
        b.parentName || (isMagazine ? b.seriesOrMagazine || b.title : b.title)
      ).trim()
      const key = groupKeyOf(name, NO_PARENT_KEY)
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(b)
    } else {
      standalone.push(b)
    }
  }

  const groups = []
  for (const [key, items] of map) {
    items.sort(byMovieYearDesc)
    const withCover = items.find((i) => i.coverUrl)
    // Nom du DOSSIER : parentName partagé par tous les éléments du groupe ;
    // repli sur le nom du magazine (seriesOrMagazine) puis le titre pour un
    // magazine legacy sans parent_name, puis le titre du livre (un livre
    // « Suite… » OUI sans nom de dossier explicite forme son propre dossier).
    const name =
      items.find((i) => i.parentName)?.parentName.trim() ||
      items.find((i) => i.entryType === 'magazine')?.seriesOrMagazine?.trim() ||
      items[0]?.title?.trim() ||
      key
    // Compteur DIFFÉRENCIÉ de la tuile du dossier parent : nombre de LIVRES et
    // de MAGAZINES (numéros) présents dans le dossier. Le libellé adapté au type
    // de contenu (clé i18n + nombre) est pré-calculé ici — source unique reprise
    // par GroupCard / GroupedItemList / en-tête niveau 2 :
    //   - dossier de MAGAZINES -> « X magazine(s) » (collection.magazineCount) ;
    //   - dossier de LIVRES    -> « X livre(s) » (collection.bookCount) ;
    //   - dossier mixte        -> « X livre / magazine » (collection.booksCount).
    const bookCount = items.filter((i) => i.entryType !== 'magazine').length
    const magazineCount = items.length - bookCount
    const { key: countLabelKey, count: countLabelCount } = bookGroupCountLabel(bookCount, magazineCount)
    groups.push({
      key,
      name,
      items,
      // Couverture d'AFFICHE (première image disponible) — visuelle des éléments
      // individuels : inchangée.
      coverUrl: withCover ? withCover.coverUrl : null,
      // Image / logo DÉDIÉ au DOSSIER PARENT (books_magazines.parent_image —
      // upload manuel ou auto-import Internet Archive / Open Library pour les
      // magazines) : utilisée UNIQUEMENT sur la tuile de groupe. Le repli propre
      // img/no_title.jpg est traité comme absence.
      parentImage: parentImageOf(items),
      isUnlabeled: false,
      bookCount,
      magazineCount,
      countLabelKey,
      countLabelCount,
    })
  }

  // Groupes nommés d'abord (A→Z).
  groups.sort((a, b) => a.name.localeCompare(b.name, 'fr'))
  standalone.sort(byMovieYearDesc)
  return { groups, standalone }
}

/**
 * Regroupe une liste de jeux de rôle / plateau par DOSSIER PARENT (même
 * hiérarchie que films-sous-dossier, disques-sous-artiste et tomes-sous-série
 * BD, mais par NOM de dossier porté sur la ligne — tabletop_games.parent_name) :
 *   - JDR / PLATEAU « Suite… » OUI -> regroupé sous son parentName ;
 *   - JDR / PLATEAU « Suite… » NON -> AUTONOME : retourné à plat dans
 *     `standalone` et affiché DIRECTEMENT au niveau racine de la bibliothèque
 *     (aucune tuile dossier, plus de repli « Hors dossier »).
 * SÉPARATION STRICTE JDR / PLATEAU : la clé de regroupement est préfixée par le
 * TYPE d'entrée (`ttrpg:` pour les jeux de rôle, `boardgame:` pour les jeux de
 * plateau) — un JDR et un jeu de plateau portant le MÊME nom de dossier ne
 * forment JAMAIS le même dossier parent (deux tuiles distinctes).
 * Retourne { groups, standalone } : les groupes triés A→Z portent
 * { key, name, items, coverUrl, parentImage, isUnlabeled, entryType,
 * countLabelKey, countLabelCount } ; `standalone` contient les jeux autonomes
 * (NON), triés comme les autres.
 */
export function groupTabletopsByParent(tabletops) {
  const map = new Map()
  const standalone = []
  for (const g of tabletops) {
    // Un jeu est regroupé seulement si « Suite… » OUI. Les jeux autonomes
    // (NON) ne forment PLUS de dossier : ils restent à plat, affichés
    // directement au niveau racine (pas de tuile « Hors dossier »).
    if (g.isSuite) {
      const name = String(g.parentName || '').trim()
      // Namespace par TYPE d'entrée : `ttrpg:<nom>` (JDR) vs `boardgame:<nom>`
      // (plateau) — même nom saisi -> deux dossiers distincts, jamais mélangés.
      const typePrefix = g.entryType === 'rpg' ? 'ttrpg:' : 'boardgame:'
      const key = `${typePrefix}${groupKeyOf(name, NO_PARENT_KEY)}`
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(g)
    } else {
      standalone.push(g)
    }
  }

  const groups = []
  for (const [key, items] of map) {
    items.sort(byMovieYearDesc)
    const withCover = items.find((i) => i.coverUrl)
    // Nom du DOSSIER : parentName partagé par tous les éléments du groupe.
    const name = items.find((i) => i.parentName)?.parentName.trim() || key
    // TYPE d'entrée du dossier (tous les éléments partagent le même type —
    // garanti par la clé préfixée ci-dessus) : pilote le compteur adapté.
    const entryType = items[0]?.entryType === 'rpg' ? 'rpg' : 'boardgame'
    // Compteur ADAPTÉ au type de jeu du dossier (singulier/pluriel géré par
    // i18next _one/_other) :
    //   - dossier JDR      -> « X jeu(x) de rôle » (collection.rpgCount) ;
    //   - dossier PLATEAU  -> « X jeu(x) de plateau » (collection.boardgameCount).
    const countLabelKey = entryType === 'rpg' ? 'collection.rpgCount' : 'collection.boardgameCount'
    groups.push({
      key,
      name,
      items,
      // Couverture d'AFFICHE (première image disponible) — visuelle des éléments
      // individuels : inchangée.
      coverUrl: withCover ? withCover.coverUrl : null,
      // Image / logo DÉDIÉ au DOSSIER PARENT (tabletop_games.parent_image —
      // upload manuel « parentImage » uniquement) : utilisée UNIQUEMENT sur la
      // tuile de groupe. Le repli propre img/no_jdr.jpg est traité comme absence.
      parentImage: parentImageOf(items),
      isUnlabeled: false,
      entryType,
      countLabelKey,
      countLabelCount: items.length,
    })
  }

  // Groupes nommés d'abord (A→Z).
  groups.sort((a, b) => a.name.localeCompare(b.name, 'fr'))
  standalone.sort(byMovieYearDesc)
  return { groups, standalone }
}

/**
 * Regroupe une liste de jeux vidéo par DOSSIER PARENT (même hiérarchie que
 * films-sous-dossier, disques-sous-artiste et tomes-sous-série BD, mais par
 * NOM de dossier porté sur la ligne — video_games.parent_name) :
 *   - JEU « Suite… » OUI -> regroupé sous son parentName (repli sur le titre
 *     si jamais de nom saisi — le jeu forme alors son propre dossier) ;
 *   - JEU « Suite… » NON -> AUTONOME : retourné à plat dans `standalone` et
 *     affiché DIRECTEMENT au niveau racine de la bibliothèque (aucune tuile
 *     dossier, plus de repli « Hors dossier »).
 * Retourne { groups, standalone } : les groupes triés A→Z portent
 * { key, name, items, coverUrl, parentImage, isUnlabeled } ; `standalone`
 * contient les jeux autonomes (NON), triés comme les autres.
 */
export function groupGamesByParent(games) {
  const map = new Map()
  const standalone = []
  for (const g of games) {
    // Un jeu est regroupé seulement si « Suite… » OUI. Les jeux autonomes
    // (NON) ne forment PLUS de dossier : ils restent à plat, affichés
    // directement au niveau racine (pas de tuile « Hors dossier »).
    if (g.isSuite) {
      const name = String(g.parentName || g.title || '').trim()
      const key = groupKeyOf(name, NO_PARENT_KEY)
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(g)
    } else {
      standalone.push(g)
    }
  }

  const groups = []
  for (const [key, items] of map) {
    items.sort(byMovieYearDesc)
    const withCover = items.find((i) => i.coverUrl)
    // Nom du DOSSIER : parentName partagé par tous les éléments du groupe ;
    // repli sur le titre (un jeu « Suite… » OUI sans nom de dossier explicite
    // forme son propre dossier).
    const name =
      items.find((i) => i.parentName)?.parentName.trim() ||
      items[0]?.title?.trim() ||
      key
    groups.push({
      key,
      name,
      items,
      // Couverture d'AFFICHE (première image disponible) — visuelle des éléments
      // individuels : inchangée.
      coverUrl: withCover ? withCover.coverUrl : null,
      // Image / logo DÉDIÉ au DOSSIER PARENT (video_games.parent_image — upload
      // manuel « parentImage » uniquement) : utilisée UNIQUEMENT sur la tuile de
      // groupe. Le repli propre img/no_jv.jpg est traité comme absence.
      parentImage: parentImageOf(items),
      isUnlabeled: false,
    })
  }

  // Groupes nommés d'abord (A→Z).
  groups.sort((a, b) => a.name.localeCompare(b.name, 'fr'))
  standalone.sort(byMovieYearDesc)
  return { groups, standalone }
}

/**
 * Image d'un GROUPE niveau 1 (tuile de grille GroupCard / ligne d'accordéon
 * GroupedItemList) — helper partagé par les deux vues.
 * `type` : 'artist' (disques) | 'series' (BD) | 'tabletop' (JDR / plateau)
 *          | 'game' (jeux vidéo).
 *
 * RÈGLE STRICTE (dissociation totale) : si l'image dédiée (`artistImage` /
 * `seriesImage`) est vide, null, non définie — OU porte l'emblème par défaut
 * du backend (img/no_group.jpg / img/no_title.jpg, reconnu à sa FIN de nom
 * quel que soit l'origine préfixée) — retourne IMPÉRATIVEMENT l'image de
 * secours LOCALE correspondante. Elle ne retomme JAMAIS sur la couverture
 * d'un album individuel (`coverUrl`) ni sur la jaquette d'un tome.
 */
export function resolveGroupImage(type, dedicated) {
  const fallbackImage =
    type === 'artist'
      ? DEFAULT_ARTIST_IMAGE
      : type === 'tabletop'
        ? DEFAULT_TABLETOP_PARENT_IMAGE
        : type === 'game'
          ? DEFAULT_GAME_PARENT_IMAGE
          : DEFAULT_SERIES_IMAGE
  if (typeof dedicated !== 'string' || !dedicated.trim()) return fallbackImage
  const emblem = fallbackImage.slice(fallbackImage.lastIndexOf('/') + 1)
  // Compare la FIN de chemin (préfixe d'origine mis à part) pour couvrir
  // aussi le repli retourné AVEC son préfixe d'origine (https://site/…/no_*.jpg).
  const localPath = dedicated.replace(/^https?:\/\/[^/]+/i, '')
  return localPath.endsWith(emblem) ? fallbackImage : dedicated
}
