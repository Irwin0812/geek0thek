/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { Clapperboard } from 'lucide-react'
import { GRID_SIZES, CARD_HOVER_GLOW, coverAspect } from './cards.js'
import { FallbackCover } from './ComicCard.jsx'
import CategoryFallback from './CategoryFallback.jsx'
import CoverImage from './CoverImage.jsx'
import { useGridImage } from '../utils/gridImageConverter.js'

/**
 * Carte d'un film / d'une série (vue grille).
 *  - `view`   : 'card' | 'jukebox' (format carte à jouer)
 *  - `size`   : 'md' (collections) | 'sm' (dashboard, images réduites)
 *  - `showTitle` / `showYear` / `showBadges` : options de la grille
 *    (defaults true) — badges d'information = tag GENRE uniquement (la
 *    pastille « Format » est masquée sur les tuiles, tous thèmes).
 *  - `imageType` : 'main' | 'banner' | 'logo' | 'thumbnails' — type d'image
 *    de la grille ; banner/logo/thumbnails sont dérivés côté client par le
 *    convertisseur Canvas (utils/gridImageConverter.js), repli sur l'affiche
 *    principale en cas d'échec.
 *  - `showAddedDate` : mode Dashboard « Derniers ajouts » — aucun badge en
 *    haut-gauche (badge d'année retiré), pied de carte = date d'ajout sous le
 *    badge de genre. Dans les collections rien ne change : année de sortie en
 *    haut-gauche, rien en bas.
 *  - Type d'entrée (« Film » / « Série ») : affiché SOUS le genre dans la
 *    zone d'informations (même pillule que le badge de genre), plus en
 *    superposition sur l'affiche.
 * `movie` suit le DTO backend : { id, coverUrl, entryType ('movie'|'series'),
 * title, originalTitle, directorOrCreator, releaseYear, runtimeMinutes,
 * seasonsCount, genre, format, collection, status, condition, imdbId, tmdbId,
 * tvmazeId, source, externalId, notes, addedDate, createdAt }
 *
 * AFFICHE PORTRAIT 3:4 : les affiches de films / séries partagent désormais le
 * cadre PORTRAIT 3:4 des albums BD (coverAspect('movie') → comicAspect, comme
 * « Mes BD ») — même cadrage object-cover object-top pour éviter le rognage des
 * visages/titres en haut de l'affiche. En taille sm (dashboard), le cadre reste
 * paysage 4:3 plafonné à min-h-40 comme les autres tuiles du dashboard (l'image
 * remplit le cadre en object-cover, bord à bord, sans bandes noires latérales).
 */
function MovieCard({
  movie,
  view = 'card',
  size = 'md',
  compact = false, // compat (dashboard legacy) → taille réduite
  showTitle = true,
  showYear = true,
  showBadges = true,
  imageType = 'main',
  showAddedDate = false,
  actions = null,
  onClick = null,
}) {
  const { t } = useTranslation()
  const s = GRID_SIZES[size] || GRID_SIZES[compact ? 'sm' : 'md']
  // Mode « carte à jouer » (settings.jukebox) : même rendu que ComicCard /
  // BookCard — encadrement doré accentué, ratio 5:7, métadonnées superposées
  // en bandeau bas sur l'affiche, corps de carte masqué.
  const jukebox = view === 'jukebox'
  // Type d'image de la grille : 'main' → affiche directe ; banner/logo/
  // thumbnails → convertisseur Canvas (repli non bloquant sur l'affiche).
  const src = useGridImage(imageType, movie)
  // Année de sortie : le DTO film / série porte `releaseYear` (nombre).
  const year = movie.releaseYear ? String(movie.releaseYear) : null
  // Badge haut-gauche : année de sortie uniquement hors dashboard ; sur le
  // Dashboard, badge de CATÉGORIE (mockup) « FILM » / « SÉRIE » selon le type
  // d'entrée (libellé traduit movieForm.typeMovie / typeSeries, 6 langues).
  const topLeft = showAddedDate ? null : (showYear ? year : null)
  const dashBadge = showAddedDate
    ? (movie.entryType === 'series' ? t('movieForm.typeSeries') : movie.entryType === 'movie' ? t('movieForm.typeMovie') : null)
    : null
  const topBadge = topLeft || dashBadge
  // Ratio du cadre par type/taille (cards.js) : portrait 2:3 en md, paysage
  // 4:3 en sm (dashboard « Derniers ajouts » — affiches en key art).
  const frameAspect = coverAspect('movie', size)
  // Libellé du type d'entrée : « Film » / « Série » — i18n movieForm.typeMovie
  // / typeSeries. Affiché SOUS le genre dans la zone d'informations (même
  // pillule que le badge de genre). Entrée sans type connu → aucun libellé
  // (pas de ligne vide / séparateur orphelin).
  const entryLabel = movie.entryType === 'series' ? t('movieForm.typeSeries') : movie.entryType === 'movie' ? t('movieForm.typeMovie') : null
  // Ligne secondaire discrète du Dashboard (mockup) : « Réalisateur · Année » —
  // même pattern que les autres catégories ; durée/saisons en repli si le
  // réalisateur et l'année sont absents. Collections : ordre d'origine inchangé.
  const dashSecondary = showAddedDate
    ? ([movie.directorOrCreator, year].filter(Boolean).join(' · ') || null)
    : null

  return (
    <article
      data-card="movie"
      aria-label={onClick ? t('collection.viewSheet', { title: movie.title }) : undefined}
      className={`group relative flex flex-col overflow-hidden transition duration-200 ${
        jukebox
          ? 'rounded-lg border-2 border-gold-500/60 bg-night-900 shadow-lg shadow-gold-500/10 outline outline-1 outline-gold-500/25 '
          : `card ${
              // Tuiles du Dashboard « Derniers ajouts » (mode `showAddedDate`) :
              // bordure subtile au repos + SURVOL FLUIDE — légère translation vers
              // le haut, liseré accent du thème (var(--accent-strong)) et ombre
              // portée douce. Hors dashboard (grilles des collections), rien ne change.
              showAddedDate ? `border-white/[0.07] ${CARD_HOVER_GLOW}` : ''
            }`}
      }${onClick ? 'cursor-pointer' : ''} ${jukebox ? 'aspect-[5/7]' : ''}`}
      onClick={
        onClick
          ? (e) => {
              // Garde : les boutons internes (Modifier / Supprimer) ne doivent
              // PAS ouvrir la modale de détail — même pattern que ComicCard.
              if (e.target.closest('a,button,input,select,textarea')) return
              onClick(movie)
            }
          : undefined
      }
    >
      {/* Vignette : cadre PORTRAIT 3:4 (affiche de film / série — même ratio que
          les albums BD) — l'image remplit PLEIN CADRE en object-cover, cadrée par
          le HAUT (object-top) : bord à bord, sans bandes noires latérales ; le
          surplus est rogné en BAS pour ne jamais couper le haut de l'affiche. */}
      <div className={`relative overflow-hidden bg-gradient-to-br from-night-800 to-night-900 ${frameAspect}`}>
        {/* Lettrine UNIQUEMENT si aucune image n'existe en base : une image
            présente (URL valide) ne retombe jamais sur l'initiale — si son
            chargement échoue, CoverImage se retire proprement (état React,
            jamais un style inline qui survivrait à un re-rendu). */}
        {src ? (
          <CoverImage
            src={src}
            alt={t('collection.coverAltMovie', { title: movie.title })}
            className="w-full h-full object-cover object-top select-none transition duration-500 group-hover:scale-[1.04]"
          />
        ) : showAddedDate ? (
          // Dashboard (mockup) : icône claquette centrée + « No cover » traduit —
          // à la place de la lettrine d'origine (collections inchangées).
          <CategoryFallback icon={<Clapperboard size={24} />} labelKey="movieForm.noCover" />
        ) : (
          <FallbackCover title={movie.title} />
        )}

        {/* Chip haut-gauche : année de sortie (hors dashboard) OU badge de
            CATÉGORIE du Dashboard (mockup : « FILM » / « SÉRIE »). */}
        {topBadge && (
          <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-2.5">
            <span className={`badge border backdrop-blur ${dashBadge ? 'border-gold-500/40 bg-night-950/80 font-bold uppercase tracking-wider text-gold-300' : 'border-night-600 bg-night-950/70 text-slate-200'}`}>
              {topBadge}
            </span>
          </div>
        )}

        {/* Format carte à jouer : métadonnées superposées en bandeau bas sur
            l'affiche (même rendu que ComicCard / BookCard) — réalisateur /
            créateur, type d'entrée (« Film » / « Série »), puis titre. */}
        {jukebox && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-night-950/95 via-night-950/60 to-transparent px-3 pb-3 pt-10">
            {(movie.directorOrCreator || entryLabel) && (
              <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-gold-400/90">
                {[movie.directorOrCreator, entryLabel].filter(Boolean).join(' · ')}
              </p>
            )}
            {showTitle ? (
              <h3 className="line-clamp-1 font-extrabold leading-tight text-white" title={movie.title}>
                {movie.title}
              </h3>
            ) : null}
          </div>
        )}
      </div>

      {/* Corps de la carte — masqué en mode carte à jouer (métadonnées
          superposées sur l'affiche, comme ComicCard / BookCard). */}
      {!jukebox && (
      <div className={`flex flex-1 flex-col ${s.body}`}>
        {/* Réalisateur / créateur : en taille `sm` (dashboard « Derniers
            ajouts »), la ligne est masquée — densité allégée à 3 éléments au
            repos (image, titre, durée/saisons) + date d'ajout en pied. */}
        {size === 'md' && movie.directorOrCreator && (
          <p
            className={`truncate font-semibold uppercase tracking-wider text-gold-400/90 ${s.subtitle}`}
            title={movie.directorOrCreator}
          >
            {movie.directorOrCreator}
          </p>
        )}
        {showTitle && (
          <h3 className={`font-bold leading-snug text-white ${s.title}`} title={movie.title}>
            {movie.title}
          </h3>
        )}
        {/* Ligne secondaire discrète (mockup) : « Réalisateur · Année » sur le
            Dashboard ; durée (films) ou saisons (séries) ailleurs — collections
            inchangées. */}
        {dashSecondary ? (
          <p className={`text-slate-400 ${s.subtitle}`} title={dashSecondary}>
            {dashSecondary}
          </p>
        ) : (movie.runtimeMinutes || movie.seasonsCount) && (
          <p className={`text-slate-400 ${s.subtitle}`}>
            {movie.entryType === 'series' && movie.seasonsCount
              ? t('collection.seasonsBadge', { count: movie.seasonsCount })
              : movie.runtimeMinutes
                ? `${movie.runtimeMinutes} min`
                : null}
          </p>
        )}

        {/* Type d'entrée EN PREMIÈRE position (pillule « Film » / « Série »),
            puis genre SOUS le type (même pillule que le badge de genre :
            bordure fine, fond discret, coins arrondis). La pastille « Format »
            est MASQUÉE sur les tuiles films & séries (tous thèmes) — seul le
            tag GENRE reste affiché. Entrée sans genre : le type reste au même
            emplacement logique, sans ligne vide ni séparateur orphelin. En
            taille `sm` (dashboard « Derniers ajouts »), le bloc est masqué :
            densité allégée à 3 éléments au repos. */}
        {size === 'md' && showBadges && (movie.genre || entryLabel) && (
          <div className="mt-0.5 flex flex-col gap-1">
            {entryLabel && (
              <div className="flex flex-wrap gap-1.5">
                <Tag className={s.badge} title={entryLabel}>{entryLabel}</Tag>
              </div>
            )}
            {movie.genre && (
              <div className="flex flex-wrap gap-1.5">
                <Tag className={s.badge}>{movie.genre}</Tag>
              </div>
            )}
          </div>
        )}

        {/* Pas de ligne « Ajouté le … » ni de pastilles superflues au repos
            sur les tuiles du Dashboard (« Derniers ajouts ») : 3 éléments
            clés uniquement (image, titre, ligne secondaire). */}

        {actions && <div className="mt-3 border-t border-night-600/50 pt-3">{actions}</div>}
      </div>
      )}
    </article>
  )
}

export default memo(MovieCard)

function Tag({ children, muted = false, className = '', title = null }) {
  return (
    <span
      className={`badge ${className} ${
        muted
          ? 'bg-night-700/70 text-slate-400'
          : 'bg-gold-500/10 text-gold-300 border border-gold-500/20'
      }`}
      title={title || undefined}
    >
      {children}
    </span>
  )
}
