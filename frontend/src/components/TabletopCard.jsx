/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { Dices } from 'lucide-react'
import { GRID_SIZES, CARD_HOVER_GLOW, coverAspect } from './cards.js'
import { FallbackCover } from './ComicCard.jsx'
import CategoryFallback from './CategoryFallback.jsx'
import { useGridImage } from '../utils/gridImageConverter.js'

/**
 * Carte d'un jeu de RÔLE / PLATEAU (vue grille).
 *  - `view`   : 'card' | 'jukebox' (format carte à jouer)
 *  - `size`   : 'md' (collections) | 'sm' (dashboard, images réduites)
 *  - `showTitle` / `showYear` / `showBadges` : options de la grille
 *    (defaults true) — badges d'information = tags genre-mécanique/format.
 *  - `imageType` : 'main' | 'banner' | 'logo' | 'thumbnails' — type d'image
 *    de la grille ; banner/logo/thumbnails sont dérivés côté client par le
 *    convertisseur Canvas (utils/gridImageConverter.js), repli sur la
 *    jaquette principale en cas d'échec.
 *  - `showAddedDate` : mode Dashboard « Derniers ajouts » — aucun badge en
 *    haut-gauche (badge d'année retiré), pied de carte = date d'ajout sous le
 *    badge de genre. Dans les collections rien ne change : année de sortie en
 *    haut-gauche, rien en bas.
  *  - Type d'entrée (« Jeu de plateau » / « Jeu de rôle ») : affiché SOUS le
  *    genre dans la zone d'informations (même pillule que le badge de genre),
  *    plus en superposition sur l'illustration (sauf mode carte à jouer, qui
  *    n'a pas de corps de carte).
 * `item` suit le DTO backend : { id, coverUrl, entryType ('boardgame'|'rpg'),
 * title, systemOrDesigner, publisher, releaseYear, playersMin, playersMax,
 * playtimeMinutes, minAge, genreMechanic, format, collection, status,
 * condition, source, externalId, notes, addedDate, createdAt }
 */
function TabletopCard({
  item,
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
  // Type d'image de la grille : 'main' → jaquette directe ; banner/logo/
  // thumbnails → convertisseur Canvas (repli non bloquant sur la jaquette).
  const src = useGridImage(imageType, item)
  // Année de sortie : le DTO porte `releaseYear` (nombre, pas de releaseDate).
  const year = item.releaseYear ? String(item.releaseYear) : null
  // Badge haut-gauche : année de sortie uniquement hors dashboard ; sur le
  // Dashboard aucun badge d'année n'est affiché en haut-gauche (aligné cartes Disques/BD).
  const topLeft = showAddedDate ? null : (showYear ? year : null)
  // Badge de CATÉGORIE (mockup) en haut-gauche du Dashboard : « PLATEAU » /
  // « JDR » selon le type d'entrée (termes courts universels, cf. mockup).
  const dashBadge = showAddedDate
    ? (item.entryType === 'boardgame' ? 'PLATEAU' : item.entryType === 'rpg' ? 'JDR' : null)
    : null
  const topBadge = topLeft || dashBadge
  const jukebox = view === 'jukebox'
  // Libellé du type d'entrée : « Jeu de plateau » / « Jeu de rôle » — i18n
  // tabletopForm.typeBoardgame / typeRpg. Affiché SOUS le genre dans la zone
  // d'informations (même pillule que le badge de genre) ; en mode carte à
  // jouer (pas de corps de carte), il reste en superposition haut-droite.
  // Entrée sans type connu → aucun libellé (pas de ligne vide / séparateur).
  const entryLabel = item.entryType === 'rpg' ? t('tabletopForm.typeRpg') : item.entryType === 'boardgame' ? t('tabletopForm.typeBoardgame') : null
  // Ligne secondaire discrète du Dashboard (mockup) : « Jeu de plateau · John
  // Lang » — type d'entrée + système/éditeur. Collections : ordre d'origine
  // inchangé (système au-dessus du titre, éditeur en dessous).
  // ⚠ L'ÉDITEUR (publisher) n'est plus affiché sur les tuiles (masqué à la
  // demande) — la ligne secondaire ne porte que le type d'entrée + système.
  const dashSecondary = showAddedDate
    ? ([entryLabel, item.systemOrDesigner].filter(Boolean).join(' · ') || null)
    : null

  return (
    <article
      data-card="tabletop"
      aria-label={onClick ? t('collection.viewSheet', { title: item.title }) : undefined}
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
              onClick(item)
            }
          : undefined
      }
    >
      {/* Vignette : cadre carré (comme les jaquettes de jeux vidéo) — l'image
          remplit PLEIN CADRE en object-cover, cadrée par le HAUT (object-top) :
          bord à bord, sans bandes noires latérales ; le surplus est rogné en
          BAS pour ne jamais couper le haut de la jaquette. */}
      <div
        className={`relative overflow-hidden bg-gradient-to-br from-night-800 to-night-900 ${coverAspect('tabletop', size)}`}
      >
        {src ? (
          <img
            src={src}
            alt={t('collection.coverAltTabletop', { title: item.title })}
            loading="lazy"
            className="w-full h-full object-cover object-top select-none transition duration-500 group-hover:scale-[1.04]"
            onError={(e) => {
              e.currentTarget.style.visibility = 'hidden'
            }}
          />
        ) : showAddedDate ? (
          // Dashboard (mockup) : icône dé/cube centrée + « No cover » traduit —
          // à la place de la lettrine d'origine (collections inchangées).
          <CategoryFallback icon={<Dices size={24} />} labelKey="tabletopForm.noCover" />
        ) : (
          <FallbackCover title={item.title} />
        )}

        {/* Chips haut : année de sortie (gauche, hors dashboard) OU badge de
            CATÉGORIE du Dashboard (mockup : « PLATEAU » / « JDR »). Le type
            d'entrée n'est plus superposé ici (il est passé sous le genre dans la
            zone d'informations) — sauf en mode carte à jouer, qui n'a pas de
            corps de carte : il reste alors en haut-droite. */}
        {(topBadge || (jukebox && entryLabel)) && (
          <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-2.5">
            <div className="flex flex-col items-start gap-1.5">
              {topBadge && (
                <span className={`badge border backdrop-blur ${dashBadge ? 'border-gold-500/40 bg-night-950/80 font-bold uppercase tracking-wider text-gold-300' : 'border-night-600 bg-night-950/70 text-slate-200'}`}>
                  {topBadge}
                </span>
              )}
            </div>
            {jukebox && entryLabel && (
              <span className="badge max-w-[60%] truncate border border-gold-500/30 bg-gold-500/15 text-gold-300 backdrop-blur" title={entryLabel}>
                {entryLabel}
              </span>
            )}
          </div>
        )}

        {/* Format carte à jouer : titre en bandeau bas sur la couverture */}
        {jukebox && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-night-950/95 via-night-950/60 to-transparent px-3 pb-3 pt-10">
            {(item.systemOrDesigner || item.genreMechanic) && (
              <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-gold-400/90">
                {[item.systemOrDesigner, item.genreMechanic].filter(Boolean).join(' · ')}
              </p>
            )}
            {showTitle ? (
              <h3 className="line-clamp-1 font-extrabold leading-tight text-white" title={item.title}>
                {item.title}
              </h3>
            ) : null}
          </div>
        )}
      </div>

      {/* Corps de la carte */}
      {!jukebox && (
        <div className={`flex flex-1 flex-col ${s.body}`}>
          {/* Dashboard (mockup) : TITRE EN 1RE POSITION + ligne secondaire
              discrète « Jeu de plateau · John Lang » — le système/éditeur n'est
              plus sur sa propre ligne au-dessus du titre. Collections : ordre
              d'origine inchangé (système, titre, éditeur). */}
          {!showAddedDate && item.systemOrDesigner && (
            <p
              className={`truncate font-semibold uppercase tracking-wider text-gold-400/90 ${s.subtitle}`}
              title={item.systemOrDesigner}
            >
              {item.systemOrDesigner}
            </p>
          )}
          {showTitle && (
            <h3 className={`font-bold leading-snug text-white ${s.title}`} title={item.title}>
              {item.title}
            </h3>
          )}
          {/* ⚠ L'ÉDITEUR (publisher) n'est plus affiché sur les tuiles (masqué à
              la demande) — seule la ligne secondaire du Dashboard reste visible. */}
          {dashSecondary && (
            // Ligne secondaire discrète (mockup) : « Jeu de plateau · John Lang »
            // sur le Dashboard (type d'entrée + système, sans éditeur).
            <p
              className={`text-slate-400 ${s.subtitle}`}
              title={dashSecondary}
            >
              {dashSecondary}
            </p>
          )}

          {/* Genre, puis type d'entrée DIRECTEMENT SOUS le genre (même pillule
              que le badge de genre : bordure fine, fond discret, coins
              arrondis). ⚠ Le badge « Format » n'est plus affiché sur les tuiles
              (masqué à la demande) — seul le genre + le type d'entrée restent.
              Le bloc n'est rendu que si au moins un des deux est présent — pas
              de ligne vide ni séparateur orphelin sur les entrées sans genre ni
              type. En taille `sm` (dashboard « Derniers ajouts »), le bloc est
              masqué : densité allégée à 3 éléments au repos (image, titre,
              ligne secondaire) + date d'ajout en pied. */}
          {size === 'md' && showBadges && (item.genreMechanic || entryLabel) && (
            <div className="mt-0.5 flex flex-col gap-1">
              {item.genreMechanic && (
                <div className="flex flex-wrap gap-1.5">
                  <Tag className={s.badge}>{item.genreMechanic}</Tag>
                </div>
              )}
              {entryLabel && (
                <div className="flex flex-wrap gap-1.5">
                  <Tag className={s.badge} title={entryLabel}>{entryLabel}</Tag>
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

export default memo(TabletopCard)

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
