/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { Library } from 'lucide-react'
import { GRID_SIZES, CARD_HOVER_GLOW, coverAspect } from './cards.js'
import { releaseYear } from './listData.js'
import { FallbackCover } from './ComicCard.jsx'
import CategoryFallback from './CategoryFallback.jsx'
import { useGridImage } from '../utils/gridImageConverter.js'

/**
 * Carte d'un livre ou d'un magazine (vue grille).
 *  - `view`   : 'card' | 'jukebox' (format carte à jouer)
 *  - `size`   : 'md' (collections) | 'sm' (dashboard, images réduites)
 *  - `showTitle` / `showYear` / `showBadges` : options de la grille
 *    (defaults true) — badge d'information = tag GENRE uniquement (la
 *    pastille « Format » est masquée sur les tuiles, tous thèmes).
 *  - `imageType` : 'main' | 'banner' | 'logo' | 'thumbnails' — type d'image
 *    de la grille ; banner/logo/thumbnails sont dérivés côté client par le
 *    convertisseur Canvas (utils/gridImageConverter.js), repli sur la
 *    couverture principale en cas d'échec.
 *  - `showAddedDate` : mode Dashboard « Derniers ajouts » — badge de
 *    CATÉGORIE en haut-gauche (« LIVRE » / « MAGAZINE », traduit, même style
 *    que le badge de série des BD) à la place du badge d'année retiré, pied de
 *    carte = date de parution sous le badge de genre. Dans les collections
 *    rien ne change : année de parution en haut-gauche, rien en bas.
 *  - Type d'entrée (Livre / Magazine) : affiché SOUS L'AUTEUR dans le corps de
 *    la carte (pillule au style du badge de genre), plus superposé sur
 *    l'image — évite la redondance visuelle. Absent si l'entrée n'a pas de
 *    type (aucune ligne vide ni séparateur orphelin).
 * `book` suit le DTO backend : { id, coverUrl, entryType ('book'|'magazine'),
 * title, seriesOrMagazine, issueNumber, periodicity, publicationDate,
 * releaseYear, authorOrPublisher, isbnIssn, genre, format, collection, status,
 * condition, notes, addedDate, createdAt }
 */
function BookCard({
  book,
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
  // Type d'image de la grille : 'main' → couverture directe ; banner/logo/
  // thumbnails → convertisseur Canvas (repli non bloquant sur la couverture).
  const src = useGridImage(imageType, book)
  // Année de parution : `releaseYear` (nombre) ou déduite de publicationDate.
  const year = releaseYear(book)
  // Badge haut-gauche : année de parution uniquement hors dashboard ; sur le
  // Dashboard, badge = CATÉGORIE (« LIVRE » / « MAGAZINE », aligné Disques/BD).
  const topLeft = showAddedDate ? null : (showYear ? year : null)
  const jukebox = view === 'jukebox'
  const isMagazine = book.entryType === 'magazine'
  // Badge de CATÉGORIE en haut-gauche du Dashboard : type d'entrée TRADUIT
  // (6 langues, clés bookForm.typeBook / typeMagazine existantes) — « LIVRE »
  // pour un livre, « MAGAZINE » pour un magazine. Même style que le badge des
  // BD (ComicCard). Absent si l'entrée n'a pas de type.
  const dashBadge = showAddedDate && book.entryType
    ? t(isMagazine ? 'bookForm.typeMagazine' : 'bookForm.typeBook')
    : null
  const topBadge = topLeft || dashBadge
  // Ligne secondaire discrète du Dashboard (mockup) : « Mohamed BENEUS · N°4 »
  // (magazine : auteur + numéro) / « Stephen Coonts · Roman » (livre : auteur +
  // genre ou type). Collections : auteur seul (inchangé).
  const dashSecondary = showAddedDate
    ? ([
        book.authorOrPublisher,
        book.issueNumber
          ? t('collection.issueBadge', { number: book.issueNumber })
          : book.genre || t(isMagazine ? 'bookForm.typeMagazine' : 'bookForm.typeBook'),
      ].filter(Boolean).join(' · ') || null)
    : null

  return (
    <article
      data-card="book"
      aria-label={onClick ? t('collection.viewSheet', { title: book.title }) : undefined}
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
              onClick(book)
            }
          : undefined
      }
    >
      {/* Vignette : même cadre que les BD — l'image remplit PLEIN CADRE en
          object-cover, cadrée par le HAUT (object-top) : bord à bord, sans
          bandes noires latérales ; le surplus est rogné en BAS pour ne jamais
          couper le haut de la couverture. */}
      <div
        className={`relative overflow-hidden bg-gradient-to-br from-night-800 to-night-900 ${coverAspect('comic', size)}`}
      >
        {src ? (
          <img
            src={src}
            alt={t('collection.coverAltBook', { title: book.title })}
            loading="lazy"
            className="w-full h-full object-cover object-top select-none transition duration-500 group-hover:scale-[1.04]"
            onError={(e) => {
              e.currentTarget.style.visibility = 'hidden'
            }}
          />
        ) : showAddedDate ? (
          // Dashboard (mockup) : icône livre centrée + « No cover » traduit —
          // à la place de la lettrine d'origine (collections inchangées).
          <CategoryFallback icon={<Library size={24} />} labelKey="bookForm.noCover" />
        ) : (
          <FallbackCover title={book.title} />
        )}

        {/* Chip haut-gauche : année de parution (hors dashboard) OU badge de
            CATÉGORIE du Dashboard (« LIVRE » / « MAGAZINE », traduit). Le type
            d'entrée reste affiché SOUS L'AUTEUR dans le corps de la carte
            (voir plus bas). */}
        {topBadge ? (
          <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-2.5">
            <span className={`badge border backdrop-blur ${dashBadge ? 'border-gold-500/40 bg-night-950/80 font-bold uppercase tracking-wider text-gold-300' : 'border-night-600 bg-night-950/70 text-slate-200'}`}>
              {topBadge}
            </span>
          </div>
        ) : null}

        {/* Format carte à jouer : titre en bandeau bas sur la couverture */}
        {jukebox && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-night-950/95 via-night-950/60 to-transparent px-3 pb-3 pt-10">
            {(book.seriesOrMagazine || book.issueNumber) && (
              <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-gold-400/90">
                {book.seriesOrMagazine}
                {book.issueNumber ? ` · ${t('collection.issueBadge', { number: book.issueNumber })}` : ''}
              </p>
            )}
            {showTitle ? (
              <h3 className="line-clamp-1 font-extrabold leading-tight text-white" title={book.title}>
                {book.title}
              </h3>
            ) : null}
            {/* Type d'entrée (Livre / Magazine) sous le titre, même en mode
                carte à jouer (le badge superposé sur l'image ayant été retiré). */}
            {book.entryType && (
              <p className="mt-0.5 truncate text-[10px] font-medium uppercase tracking-wider text-gold-300/80">
                {t(isMagazine ? 'bookForm.typeMagazine' : 'bookForm.typeBook')}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Corps de la carte */}
      {!jukebox && (
        <div className={`flex flex-1 flex-col ${s.body}`}>
          {/* Dashboard (mockup) : TITRE EN 1RE POSITION + ligne secondaire
              discrète « Auteur · N°4 » / « Auteur · Roman » — la série/magazine
              n'est plus sur sa propre ligne au-dessus du titre. Collections :
              ordre d'origine inchangé (série, titre, auteur). */}
          {!showAddedDate && book.seriesOrMagazine && (
            <p
              className={`truncate font-semibold uppercase tracking-wider text-gold-400/90 ${s.subtitle}`}
              title={book.seriesOrMagazine}
            >
              {book.seriesOrMagazine}
              {book.issueNumber ? ` · ${t('collection.issueBadge', { number: book.issueNumber })}` : ''}
            </p>
          )}
          {showTitle && (
            <h3 className={`font-bold leading-snug text-white ${s.title}`} title={book.title}>
              {book.title}
            </h3>
          )}
          {(dashSecondary || book.authorOrPublisher) && (
            // Ligne secondaire discrète (mockup) : « Mohamed BENEUS · N°4 » sur le
            // Dashboard ; auteur seul ailleurs (collections inchangées).
            <p
              className={`text-slate-400 ${s.subtitle}`}
              title={dashSecondary || book.authorOrPublisher}
            >
              {dashSecondary || book.authorOrPublisher}
            </p>
          )}

          {/* Type d'entrée (Livre / Magazine) SOUS L'AUTEUR : pillule au style
              du badge de genre (bordure fine, fond discret, coins arrondis).
              Absent si l'entrée n'a pas de type → aucune ligne vide. En taille
              `sm` (dashboard « Derniers ajouts »), les pillules sont masquées :
              densité allégée à 3 éléments au repos (image, titre, auteur) +
              date de parution en pied. */}
          {size === 'md' && book.entryType && (
            <div className="mt-0.5 flex flex-wrap gap-1.5">
              <Tag className={s.badge}>
                {t(isMagazine ? 'bookForm.typeMagazine' : 'bookForm.typeBook')}
              </Tag>
            </div>
          )}

          {/* Pastille « Format » MASQUÉE sur les tuiles livres & magazines
              (tous thèmes) : seule la pastille GENRE reste affichée. */}
          {size === 'md' && showBadges && book.genre && (
            <div className="mt-0.5 flex flex-wrap gap-1.5">
              <Tag className={s.badge}>{book.genre}</Tag>
            </div>
          )}

          {/* Pas de ligne « Sorti le … » ni de pastilles superflues au repos
              sur les tuiles du Dashboard (« Derniers ajouts ») : 3 éléments
              clés uniquement (image, titre, ligne secondaire). */}

          {actions && <div className="mt-3 border-t border-night-600/50 pt-3">{actions}</div>}
        </div>
      )}
    </article>
  )
}

export default memo(BookCard)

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
