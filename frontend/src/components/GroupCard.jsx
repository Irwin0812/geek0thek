/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { memo, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { FallbackCover as ComicFallback } from './ComicCard.jsx'
import { FallbackCover as VinylFallback } from './VinylCard.jsx'
import { coverAspect } from './cards.js'
import { resolveGroupImage, bookGroupCountLabel, DEFAULT_ARTIST_IMAGE, DEFAULT_SERIES_IMAGE, DEFAULT_TABLETOP_PARENT_IMAGE, DEFAULT_GAME_PARENT_IMAGE } from './collection.js'
import { useGridImage } from '../utils/gridImageConverter.js'
import { toDisplayImageUrl } from '../services/imageUrl.js'

/** Nombre MAXIMAL de vignettes du collage « Vignettes » sur une tuile de
 *  dossier parent (grille 2×2). */
const MOSAIC_MAX = 4

/** Échantillonne `n` éléments DISTINCTS au hasard (Fisher-Yates partiel) —
 *  tirage sans doublon, déterministe pour un même `seed`. */
function sampleRandom(items, n, seed) {
  const pool = items.slice()
  let s = seed >>> 0
  const rand = () => {
    // mulberry32 : PRNG rapide et stable (même collage à chaque rendu tant
    // que le contenu du dossier ne change pas).
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const out = []
  for (let i = 0; i < n && pool.length > 0; i += 1) {
    const j = Math.floor(rand() * pool.length)
    out.push(pool.splice(j, 1)[0])
  }
  return out
}

/** Collage « VIGNETTES » d'une tuile de dossier parent : jusqu'à 4 vignettes
 *  (grille 2×2, séparation nette, object-cover) tirées AU HASARD parmi les
 *  images / jaquettes / couvertures / affiches des éléments contenus dans le
 *  dossier (2 éléments → 2 vignettes, 6+ éléments → 4 maximum). Les cellules
 *  sans image disponible restent sur le fond sombre de la tuile. */
function MosaicThumbnails({ items, seed }) {
  const cells = useMemo(() => {
    // Éléments disposant d'une image (jaquette / couverture / affiche) —
    // doublons de source écartés pour ne pas répéter la même image.
    const withImage = []
    const seen = new Set()
    for (const it of items || []) {
      const url = toDisplayImageUrl(it?.coverUrl)
      if (url && !seen.has(url)) {
        seen.add(url)
        withImage.push({ url, title: it?.title || '' })
      }
    }
    // Tirage au sort sans doublon : Math.min(4, items.length) vignettes max.
    const picked = sampleRandom(withImage, Math.min(MOSAIC_MAX, withImage.length), seed)
    return Array.from({ length: MOSAIC_MAX }, (_, i) => picked[i] || null)
  }, [items, seed])

  return (
    <div className="grid h-full w-full grid-cols-2 grid-rows-2 gap-[3px] bg-night-950 p-[3px]" role="img" aria-label={cells.filter(Boolean).map((c) => c.title).filter(Boolean).join(', ')}>
      {cells.map((cell, i) => (
        <div key={i} className="relative min-h-0 min-w-0 overflow-hidden rounded-[3px] bg-gradient-to-br from-night-800 to-night-900">
          {cell && (
            <img
              src={cell.url}
              alt={cell.title || ''}
              loading="lazy"
              className="h-full w-full object-cover select-none"
              onError={(e) => { e.currentTarget.style.visibility = 'hidden' }}
            />
          )}
        </div>
      ))}
    </div>
  )
}

/**
 * Tuile de regroupement (niveau 1) : une série de BD ou un artiste de disques.
 * RÈGLE STRICTE : si l'artiste / la série n'a PAS d'image dédiée, la tuile
 * pointe IMPÉRATIVEMENT vers l'image de secours locale correspondante
 * (img/no_group.jpg pour les artistes / img/no_title.jpg pour les séries) —
 * elle ne retomme JAMAIS sur la couverture d'album / de tome du groupe
 * (`coverUrl`) : la dissociation image dédiée ↔ jaquette/couverture du tome
 * est totale. Un chemin local (/uploads/...) est résolu en URL absolue
 * (les routes du SPA peuvent être profondes, cf. ComicCard).
 *
 * BD : l'image affichée est la série DÉDIÉE (`seriesImage`, colonne
 * comics.series_image portée par le backend — Open Library / Google Books ou
 * upload manuel « seriesImage », repli propre img/no_title.jpg) si présente :
 * elle ne sert QUE sur la tuile de la grille « Mes BD », jamais sur les
 * cartes des tomes individuels (celles-ci restent sur leur couverture
 * d'album `coverUrl`). Sans image dédiée : JAMAIS la couverture d'un tome —
 * l'image de secours locale img/no_title.jpg.
 *
 * DISQUES : l'image affichée est la PHOTO / LOGO d'artiste (`artistImage`,
 * portée par le backend — récupérée automatiquement via MusicBrainz /
 * Cover Art Archive ou téléversée manuellement, repli propre img/no_group.jpg) :
 * elle ne sert QUE dans la grille « Mes Disques », jamais sur les cartes des
 * disques individuels (ceux-ci restent sur leur jaquette d'album `coverUrl`).
 * Sans photo d'artiste : JAMAIS la jaquette d'un album — l'image de secours
 * locale img/no_group.jpg.
 *
 *  - `view` : 'card' | 'jukebox' (format carte à jouer)
 *  - `size` : 'md' | 'sm' (dashboard, image réduite)
 *  - `imageType` : 'main' | 'banner' | 'logo' | 'thumbnails' — type d'image
 *    de la grille ; banner/logo/thumbnails sont dérivés côté client par le
 *    convertisseur Canvas (utils/gridImageConverter.js) à partir de l'image
 *    DÉDIÉE du groupe. Les emblèmes de repli (img/no_group.jpg /
 *    img/no_title.jpg) ne sont JAMAIS convertis — ils restent intacts.
 */
function GroupCard({
  name,
  count,
  coverUrl,
  artistImage = null,
  seriesImage = null,
  parentImage = null,
  variant = 'comic',
  view = 'card',
  size = 'md',
  imageType = 'main',
  showTitle = true,
  showAddedDate = false,
  isUnlabeled = false,
  totalAlbums = null,
  hasSeries = false,
  episodeCount = null,
  bookCount = null,
  magazineCount = null,
  countLabelKey = null,
  countLabelCount = null,
  // ÉLÉMENTS CONTENUS dans le dossier parent (jaquettes / couvertures /
  // affiches) — alimente le collage « Vignettes » (max 4, tirage au sort).
  children = null,
  onClick = null,
  actions = null,
}) {
  const { t } = useTranslation()
  const isVinyl = variant === 'vinyl'
  // DOSSIER PARENT films / séries (variant 'movie') : image dédiée = parentImage,
  // repli propre img/no_group.jpg (même emblème que les artistes — type 'artist').
  const isMovie = variant === 'movie'
  // DOSSIER PARENT livres / magazines (variant 'book') : image dédiée =
  // parentImage (upload manuel ou auto-import Internet Archive / Open Library
  // pour les magazines), repli propre img/no_title.jpg (type 'series').
  const isBook = variant === 'book'
  // DOSSIER PARENT JDR / plateau (variant 'tabletop') : image dédiée =
  // parentImage (upload manuel « parentImage » uniquement), repli propre
  // img/no_jdr.jpg (type 'tabletop').
  const isTabletop = variant === 'tabletop'
  // DOSSIER PARENT jeux vidéo (variant 'game') : image dédiée = parentImage
  // (upload manuel « parentImage » uniquement), repli propre img/no_jv.jpg
  // (type 'game').
  const isGame = variant === 'game'
  // Tuile de SÉRIE BD (« Mes BD ») : bandeau dégradé plus court et plus doux —
  // le visuel de série (personnages, têtes, titre de série) vit en HAUT/MILIEU
  // de l'image ; un dégradé haut (pt-12) masquait la moitié inférieure du
  // cadrage object-top. Le nom + compteur restent lisibles sur le fond sombre.
  const isComic = !isVinyl && !isMovie && !isBook && !isTabletop && !isGame
  // DOSSIER PARENT livres / magazines : compteur DIFFÉRENCIÉ selon le type de
  // contenu du dossier (magazines / livres / mixte) — pré-calculé par
  // bookGroupCountLabel ; repli sur le libellé générique « X livre / magazine »
  // si les décomptes ne sont pas portés (appelants legacy).
  const bookLabel = isBook && bookCount != null && magazineCount != null
    ? bookGroupCountLabel(bookCount, magazineCount)
    : null
  // « Hors série » / « Divers » : le NOM interne (NO_SERIES_LABEL / NO_ARTIST_LABEL)
  // reste inchangé pour la logique (groupement, pré-remplissage) ; seul l'affichage
  // est traduit via `isUnlabeled` (flag posé par groupComicsBySeries /
  // groupVinylsByArtist).
  const displayName = isUnlabeled
    ? t(isMovie || isBook || isTabletop || isGame ? 'collection.groupNoParent' : isVinyl ? 'collection.groupNoArtist' : 'collection.groupNoSeries')
    : name
  const jukebox = view === 'jukebox'
  // Tuiles du Dashboard « Derniers ajouts » (mode `showAddedDate`) : même
  // effet de SURVOL LUMINEUX ARGENTÉ que VinylCard / ComicCard — bordure gris
  // argenté + halo clair subtil. Hors dashboard, rien ne change.
  const silverHover =
    showAddedDate && !jukebox
      ? 'hover:border-slate-300 hover:shadow-[0_0_15px_rgba(203,213,225,0.25)]'
      : ''

  // RÈGLE STRICTE (dissociation stricte) : l'image du groupe est EXCLUSIVEMENT
  // sa photo / logo DÉDIÉ — `artistImage` (disques) ou `seriesImage` (BD).
  // Si cette valeur est vide, null, non définie (ou porte le repli propre
  // no_*.jpg exposé par le backend), la source pointe IMPÉRATIVEMENT vers
  // l'image de secours locale correspondante — elle ne retomme JAMAIS sur la
  // couverture d'ALBUM / de TOME (`coverUrl`) pour la tuile du groupe :
  //  - DISQUES -> img/no_group.jpg (artiste sans photo) ;
  //  - BD      -> img/no_title.jpg (série sans image dédiée).
  // Les cartes des éléments INDIVIDUELS (VinylCard / ComicCard via ItemList)
  // restent sur leur jaquette `coverUrl` — la présente tuile de groupe, elle,
  // n'en adopte jamais une. « Absence » = vide/null/undefined OU emblème par
  // défaut du backend (reconnu même préfixé par l'origine : fin de chemin).
  // FILMS / SÉRIES : l'image du DOSSIER PARENT (parentImage — upload manuel ou
  // auto-import TMDb pour les séries), repli propre img/no_group.jpg (type 'artist').
  // LIVRES / MAGAZINES : l'image du DOSSIER PARENT (parentImage — upload manuel
  // ou auto-import Internet Archive / Open Library pour les magazines), repli
  // propre img/no_title.jpg (type 'series').
  // JEUX VIDÉO : l'image du DOSSIER PARENT (parentImage — upload manuel
  // « parentImage » uniquement), repli propre img/no_jv.jpg (type 'game').
  const dedicatedImage = isMovie || isBook || isTabletop || isGame ? parentImage : isVinyl ? artistImage : seriesImage
  const imageSrc = resolveGroupImage(
    isMovie || isVinyl ? 'artist' : isTabletop ? 'tabletop' : isGame ? 'game' : 'series',
    dedicatedImage
  )
  // `coverUrl` (couverture d'ALBUM / de TOME) est volontairement JAMAIS utilisé
  // ici — aucun fallback vers une jaquette individuelle.
  // Résolution centralisée (services/imageUrl.js) : chemin local relatif
  // (jamais de hôte codé en dur) + URL distante via proxy même origine.
  // Type d'image de la grille : l'image DÉDIÉE du groupe passe par le
  // convertisseur Canvas (banner/logo/thumbnails) ; les emblèmes de repli
  // (img/no_group.jpg / img/no_title.jpg) ne sont JAMAIS convertis — ils
  // restent servis tels quels (`imageType` forcé à 'main').
  // Emblème de repli (img/no_group.jpg / img/no_title.jpg) : jamais converti.
  // Emblème de repli : img/no_group.jpg pour les artistes ET les dossiers parents
  // films/séries ; img/no_title.jpg pour les séries BD ET les dossiers parents
  // livres/magazines ; img/no_jdr.jpg pour les dossiers parents JDR/plateau ;
  // img/no_jv.jpg pour les dossiers parents jeux vidéo.
  const fallbackEmblem = isMovie || isVinyl ? DEFAULT_ARTIST_IMAGE : isTabletop ? DEFAULT_TABLETOP_PARENT_IMAGE : isGame ? DEFAULT_GAME_PARENT_IMAGE : DEFAULT_SERIES_IMAGE
  const hasDedicated = imageSrc !== fallbackEmblem
  const gridItem = useMemo(() => ({ coverUrl: imageSrc }), [imageSrc])
  // Type « Vignettes » sur une tuile de DOSSIER PARENT : collage de jusqu'à
  // 4 vignettes (grille 2×2) tirées au hasard parmi les images des éléments
  // contenus dans le dossier — l'image dédiée du groupe n'est PAS utilisée.
  // RÉSERVÉ aux dossiers parents NON VIDE : un dossier sans aucun élément ne
  // produit JAMAIS de collage (repli sur son image dédiée / emblème de repli,
  // affichage « Principal » normal). Les ÉLÉMENTS UNIQUES (hors dossier
  // parent) ne passent jamais par ce composant — ils conservent leur
  // affichage principal standard (cf. gridImageConverter.js : aucun convertisseur
  // « thumbnails » pour les cartes d'éléments individuels).
  const mosaic = imageType === 'thumbnails' && Array.isArray(children) && children.length > 0
  // Graine STABLE par contenu (jamais de re-tirage à chaque re-rendu) :
  // hash des clés / ids des éléments + nom du dossier.
  const mosaicSeed = useMemo(() => {
    let h = 2166136261
    const str = `${name}|${(children || []).map((c) => c?.id ?? c?.key ?? '').join(',')}`
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    return h >>> 0
  }, [name, children])
  const resolvedCover = useGridImage(mosaic ? 'main' : hasDedicated ? imageType : 'main', gridItem)

  return (
    <article
      data-card="group"
      aria-label={onClick ? t(isMovie ? 'collection.viewGroupMovies' : isBook ? 'collection.viewGroupBooks' : isTabletop ? 'collection.viewGroupTabletops' : isGame ? 'collection.viewGroupGames' : isVinyl ? 'collection.viewGroupVinyls' : 'collection.viewGroupComics', { name: displayName }) : undefined}
      className={`group relative flex flex-col overflow-hidden transition duration-500 ${
        jukebox
          ? 'rounded-lg border-2 border-gold-500/60 bg-night-900 shadow-lg shadow-gold-500/10 outline outline-1 outline-gold-500/25 '
          : `card overflow-hidden ${silverHover}`
      }${onClick ? 'cursor-pointer' : ''} ${jukebox ? 'aspect-[5/7]' : ''}`}
      onClick={
        onClick
          ? (e) => {
              if (e.target.closest('a,button,input,select,textarea')) return
              onClick()
            }
          : undefined
      }
    >
      {/* Cadre : portrait 3:4 pour les BD (comme les tuiles d'albums/tomes),
          carré pour les autres bibliothèques. L'image DÉDIÉE de la série / du
          dossier parent remplit TOUTE la tuile (object-cover, pleine hauteur et
          largeur) : aucune bande noire ni espace vide en marges. Cadrage par le
          HAUT (object-top) pour les 5 bibliothèques ciblées (films/séries, BD,
          livres/magazines, jeux vidéo, JDR/plateau) — le surplus est rogné en
          BAS ; les disques restent centrés (inchangés). */}
      <div
        className={`relative overflow-hidden ${isVinyl ? 'bg-night-900' : 'bg-gradient-to-br from-night-800 to-night-900'} ${coverAspect(isGame ? 'game' : isMovie ? 'movie' : isTabletop ? 'tabletop' : isVinyl ? 'vinyl' : 'comic', size)}`}
      >
        {mosaic ? (
          // COLLAGE « VIGNETTES » : jusqu'à 4 vignettes (grille 2×2,
          // séparation nette, object-cover) tirées au hasard parmi les
          // jaquettes / couvertures / affiches des éléments du dossier.
          <MosaicThumbnails items={children} seed={mosaicSeed} />
        ) : resolvedCover ? (
          // Même zoom fluide au survol que les jaquettes de disques (VinylCard) :
          // transition 500 ms + scale 1.04, confiné dans le cadre par son
          // overflow-hidden — quel que soit le domaine (disques / BD).
          <img
            src={resolvedCover}
            alt={`« ${displayName} »`}
            loading="lazy"
            className={`h-full w-full object-cover ${isVinyl ? 'object-center' : 'object-top'} select-none transition duration-500 group-hover:scale-[1.04]`}
            onError={(e) => {
              e.currentTarget.style.visibility = 'hidden'
            }}
          />
        ) : isVinyl ? (
          <VinylFallback artist={displayName} />
        ) : (
          <ComicFallback title={displayName} />
        )}

        {/* Bandeau dégradé : nom du groupe + nombre d'éléments. SÉRIES BD :
            dégradé plus court (pt-8) et plus doux (via /40) — le visuel de
            série (personnages, têtes, titre) reste visible au-dessus ; les
            autres bibliothèques conservent leur dégradé d'origine (pt-12). */}
        {(showTitle || count != null) && (
          <div className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-night-950/95 to-transparent px-3 pb-3 ${isComic ? 'via-night-950/40 pt-8' : 'via-night-950/60 pt-12'}`}>
            {showTitle && (
              <h3 className={`line-clamp-2 font-extrabold leading-tight text-white ${
                size === 'sm' ? 'text-sm' : 'text-base'
              }`} title={displayName}>
                {displayName}
              </h3>
            )}
            {count != null && (
              <p className={`mt-0.5 font-semibold text-gold-300 ${size === 'sm' ? 'text-[10px]' : 'text-xs'}`}>
                {/* BD : « X albums sur Y albums » quand le TOTAL D'ALBUMS de la
                    série est renseigné (totalAlbums > 0, saisi MANUELLEMENT
                    dans le formulaire — menu 1–99) ; sinon repli sur le simple
                    compteur « X albums » possédés. Disques : inchangé.
                    Composition albumsCount(owned) + seriesTotalOf +
                    albumsCount(total) : le singulier/pluriel de CHAQUE nombre
                    est géré par la clé albumsCount existante (par langue). */}
                {isMovie
                  ? (hasSeries
                    ? t('collection.episodesCount', { count: episodeCount ?? count })
                    : t('collection.filmsCount', { count }))
                  : isBook
                    ? (bookLabel
                      ? t(bookLabel.key, { count: bookLabel.count })
                      : t('collection.booksCount', { count }))
                    : isTabletop
                      ? (countLabelKey
                        ? t(countLabelKey, { count: countLabelCount ?? count })
                        : t('collection.tabletopCount', { count }))
                      : isGame
                        ? t('collection.gamesCount', { count })
                        : isVinyl || !totalAlbums
                          ? t(isVinyl ? 'collection.vinylsCount' : 'collection.albumsCount', { count })
                          : `${t('collection.albumsCount', { count })} ${t('collection.seriesTotalOf')} ${t('collection.albumsCount', { count: totalAlbums })}`}
              </p>
            )}
          </div>
        )}
      </div>

      {actions && <div className="border-t border-night-600/50 p-3">{actions}</div>}
    </article>
  )
}

export default memo(GroupCard)
