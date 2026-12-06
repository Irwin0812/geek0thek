/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { Disc3 } from 'lucide-react'
import { GRID_SIZES, CARD_HOVER_GLOW, coverAspect, coverFit } from './cards.js'
import { releaseYear } from './listData.js'
import CoverImage from './CoverImage.jsx'
import CategoryFallback from './CategoryFallback.jsx'
import { useGridImage } from '../utils/gridImageConverter.js'

/**
 * Carte d'un disque (vue grille).
 *
 *  - `view`   : 'card' (default) | 'jukebox' — le format « carte à jouer »
 *    est un rectangle or, titre en bandeau bas sur la jaquette.
 *  - `size`   : 'md' (collections) | 'sm' (dashboard, images réduites)
 *  - `showTitle` / `showYear` / `showBadges` : options de la grille
 *    (defaults true) — badges d'information = tags genre/label + ligne
 *    « N titre(s) ».
 *  - `imageType` : 'main' | 'banner' | 'logo' | 'thumbnails' — type d'image
 *    de la grille ; banner/logo/thumbnails sont dérivés côté client par le
 *    convertisseur Canvas (utils/gridImageConverter.js), repli sur la
 *    jaquette principale en cas d'échec.
 *  - `showAddedDate` : mode Dashboard « Derniers ajouts » — le badge
 *    d'année haut-gauche est remplacé par le NOM DU GROUPE / DE L'ARTISTE
 *    (même style que le badge de série des BD) et la DATE DE SORTIE
 *    (« Sorti le … ») descend en pied de carte, sous le badge de genre.
 *    Dans les collections rien ne change : année de sortie en haut-gauche,
 *    rien en bas.
 */
function VinylCard({
  vinyl,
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
  // COMPOSANT PARTAGÉ (collections + Dashboard « Derniers ajouts ») : un libellé
  // est traduit seulement si la clé EXISTE déjà dans les 6 locales (viewSheet,
  // coverAltVinyl, collectionOf, releasedOn, tracksBadge) — pas de clé neuve
  // « disques » qui y introduirait du vocabulaire de collection.
  const { t } = useTranslation()
  const s = GRID_SIZES[size] || GRID_SIZES[compact ? 'sm' : 'md']
  // Type d'image de la grille : 'main' → jaquette directe ; banner/logo/
  // thumbnails → convertisseur Canvas (repli non bloquant sur la jaquette).
  const src = useGridImage(imageType, vinyl)
  // Disposition des dates — sur le Dashboard (« Derniers ajouts »,
  // `showAddedDate`) :
  //  - badge superposé HAUT-GAUCHE de la jaquette → NOM DU GROUPE / DE
  //    L'ARTISTE (plus de badge d'année « 2021 » ni de date d'ajout) ;
  //  - pied de carte → DATE DE SORTIE (dto.releaseDate), « Sorti le … », sous
  //    le badge de genre.
  // Hors dashboard : rien ne change (année en haut, rien en bas).
  const year = releaseYear(vinyl)
  // Badge haut-gauche : année de sortie uniquement hors dashboard ; sur le
  // Dashboard, badge = NOM DU GROUPE / DE L'ARTISTE (dto.artist).
  const topLeft = showAddedDate ? null : (showYear ? year : null)
  // Badge haut-gauche du Dashboard (« Derniers ajouts ») : NOM DU GROUPE / DE
  // L'ARTISTE (dto.artist — champ artiste du disque), tronqué proprement si
  // long (max-w-[75%] + truncate, même gabarit que le badge de série des BD).
  // Absent si le disque n'a pas d'artiste renseigné.
  const dashBadge = showAddedDate ? (vinyl.artist || null) : null
  const topBadge = topLeft || dashBadge
  const jukebox = view === 'jukebox'

  return (
    <article
      data-card="vinyl"
      aria-label={onClick ? t('collection.viewSheet', { title: vinyl.title }) : undefined}
      className={`group relative flex flex-col overflow-hidden transition duration-200 ${
        jukebox
          ? 'rounded-lg border-2 border-gold-500/60 bg-night-900 shadow-lg shadow-gold-500/10 outline outline-1 outline-gold-500/25 '
          : `card overflow-hidden ${
              // Tuiles du Dashboard « Derniers ajouts » (mode `showAddedDate`) :
              // bordure subtile au repos + SURVOL FLUIDE — légère translation
              // vers le haut, liseré accent du thème (var(--accent-strong)) et
              // ombre portée douce. Hors dashboard (grilles des collections),
              // rien ne change.
              showAddedDate && !jukebox
                ? `border-white/[0.07] ${CARD_HOVER_GLOW}`
                : ''
            }`}
      }${onClick ? 'cursor-pointer' : ''} ${jukebox ? 'aspect-[5/7]' : ''}`}
      onClick={
        onClick
          ? (e) => {
              if (e.target.closest('a,button,input,select,textarea')) return
              onClick(vinyl)
            }
          : undefined
      }
    >
      {/* Jaquette : même intégration que les couvertures de Bandes Dessinées —
          fond sombre harmonisé (dégradé night) derrière la pochette affichée
          INTÉGRALE en object-contain, centrée avec des marges intérieures
          propres ; jamais rognée ni étirée sur toute la largeur de la tuile. */}
      <div
        className={`relative overflow-hidden bg-gradient-to-br from-night-800 to-night-900 ${coverAspect('vinyl', size)}`}
      >
        {/* Lettrine UNIQUEMENT si aucune jaquette n'existe en base : une image
            présente (URL valide) ne retombe jamais sur l'initiale — si son
            chargement échoue, CoverImage se retire proprement (état React,
            jamais un style inline qui survivrait à un re-rendu). */}
        {src ? (
          <CoverImage
            src={src}
            alt={t('collection.coverAltVinyl', { title: vinyl.title, artist: vinyl.artist })}
            className={`h-full w-full ${coverFit('vinyl', size)} select-none transition duration-500 group-hover:scale-[1.04]`}
          />
        ) : showAddedDate ? (
          // Dashboard (mockup) : icône disque centrée + « No cover » traduit —
          // à la place de la lettrine d'origine (collections inchangées).
          <CategoryFallback icon={<Disc3 size={24} />} labelKey="vinylForm.noCover" />
        ) : (
          <FallbackCover artist={vinyl.artist} />
        )}

        {/* Chips haut de jaquette : année de sortie + collection. Sur le
            Dashboard (`showAddedDate`), badge haut-gauche = NOM DU GROUPE /
            DE L'ARTISTE (même style que le badge de série des BD) ; ailleurs,
            l'année de sortie. */}
        {topBadge || vinyl.owner ? (
          <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-2.5">
            {topBadge ? (
              <span
                title={topBadge}
                className={`badge max-w-[75%] truncate border backdrop-blur ${dashBadge ? 'border-gold-500/40 bg-night-950/80 font-bold uppercase tracking-wider text-gold-300' : 'border-night-600 bg-night-950/70 text-slate-200'}`}
              >
                {topBadge}
              </span>
            ) : (
              <span />
            )}
            {vinyl.owner && (
              <span className="badge border border-gold-500/30 bg-gold-500/15 text-gold-300 backdrop-blur">
                {t('collection.collectionOf', { name: vinyl.owner.lastName })}
              </span>
            )}
          </div>
        ) : null}

        {/* Format carte à jouer : titre en bandeau bas sur la jaquette */}
        {jukebox && showTitle && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-night-950/95 via-night-950/60 to-transparent px-3 pb-3 pt-10">
            <h3 className={`font-extrabold text-white leading-tight line-clamp-1`} title={vinyl.title}>
              {vinyl.title}
            </h3>
            {vinyl.artist && (
              <p className={`truncate text-slate-400 ${s.subtitle}`}>{vinyl.artist}</p>
            )}
            {/* « Date de sortie » visible aussi en mode carte à jouer
                (dashboard) : le badge d'année haut-gauche ayant été retiré,
                elle est la seule information de date sur la vignette. */}
          </div>
        )}
      </div>

      {/* Corps de la carte (masqué si carte à jouer : tout est sur la jaquette) */}
      {!jukebox && (
        <div className={`flex flex-1 flex-col ${s.body}`}>
          {showTitle && (
            <>
              <h3
                className={`font-bold text-white leading-snug ${s.title}`}
                title={vinyl.title}
              >
                {vinyl.title}
              </h3>
              {vinyl.artist && (
                // Ligne secondaire discrète (mockup) : « Artiste · Année » sur le
                // Dashboard (ex. « Metallica · 1983 ») ; artiste seul ailleurs.
                <p
                  className={`text-slate-400 ${s.subtitle}`}
                  title={showAddedDate && year ? `${vinyl.artist} · ${year}` : vinyl.artist}
                >
                  {showAddedDate && year ? `${vinyl.artist} · ${year}` : vinyl.artist}
                </p>
              )}
            </>
          )}

          {/* Pastilles genre/label : collections uniquement — sur le Dashboard
              (« Derniers ajouts », `showAddedDate`) la densité est allégée à
              3 éléments au repos (image, titre, ligne secondaire) sans
              pastilles superflues ni ligne de date en pied. */}
          {!showAddedDate && showBadges && (vinyl.genre || vinyl.label) && (
            <div className="mt-0.5 flex flex-wrap gap-1.5">
              {vinyl.genre && <Tag className={s.badge}>{vinyl.genre}</Tag>}
              {vinyl.label && size === 'md' && <Tag muted className={s.badge}>{vinyl.label}</Tag>}
            </div>
          )}

          {!showAddedDate && showBadges && size === 'md' && vinyl.trackCount > 0 && (
            // « N titre(s) » traduit (clé plurielle existante) + suffixe brut
            // « · n° {code-barres} » tel quel (comportement d'origine gardé).
            <p className="mt-1 text-xs text-slate-500">
              {t('collection.tracksBadge', { count: vinyl.trackCount })}
              {vinyl.barcode ? ` · n° ${vinyl.barcode}` : ''}
            </p>
          )}

          {actions && <div className="mt-3 border-t border-night-600/50 pt-3">{actions}</div>}
        </div>
      )}
    </article>
  )
}

export default memo(VinylCard)

function Tag({ children, muted = false, className = '' }) {
  return (
    <span
      className={`badge ${className} ${
        muted
          ? 'bg-night-700/70 text-slate-400'
          : 'bg-gold-500/10 text-gold-300 border border-gold-500/20'
      }`}
    >
      {children}
    </span>
  )
}

export function FallbackCover({ artist }) {
  const initial = (artist || '?').trim().charAt(0).toUpperCase() || '?'
  return (
    <div className="grid h-full w-full place-items-center bg-gradient-to-br from-night-800 to-night-900">
      <div className="relative grid h-20 w-20 place-items-center rounded-full border-4 border-night-600 bg-night-700 sm:h-24 sm:w-24">
        <div className="absolute inset-3 rounded-full border border-night-500/60" />
        <div className="absolute inset-6 rounded-full border border-night-500/40" />
        <span className="text-3xl font-extrabold text-gold-400">{initial}</span>
      </div>
    </div>
  )
}

export function EmptyState({ title, subtitle, action = null }) {
  return (
    <div className="card col-span-full p-10 text-center">
      <div className="mx-auto mb-4 grid h-14 w-14 place-items-center rounded-full border border-night-600 bg-night-800 text-2xl">
        💿
      </div>
      <h3 className="text-lg font-bold text-white">{title}</h3>
      {subtitle && <p className="mx-auto mt-1 max-w-md text-sm text-slate-400">{subtitle}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  )
}
