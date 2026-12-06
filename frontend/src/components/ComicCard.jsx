/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen } from 'lucide-react'
import { GRID_SIZES, CARD_HOVER_GLOW, coverAspect } from './cards.js'
import { releaseYear } from './listData.js'
import CategoryFallback from './CategoryFallback.jsx'
import { useGridImage } from '../utils/gridImageConverter.js'

/**
 * Carte d'une bande dessinée (vue grille).
 *  - `view`   : 'card' | 'jukebox' (format carte à jouer)
 *  - `size`   : 'md' (collections) | 'sm' (dashboard, images réduites)
 *  - `showTitle` / `showYear` / `showBadges` : options de la grille
 *    (defaults true) — badges d'information = tags genre/éditeur + badges
 *    « Édition spéciale » / « Dédicacé ».
 *  - `imageType` : 'main' | 'banner' | 'logo' | 'thumbnails' — type d'image
 *    de la grille ; banner/logo/thumbnails sont dérivés côté client par le
 *    convertisseur Canvas (utils/gridImageConverter.js), repli sur la
 *    couverture principale en cas d'échec.
 *  - `showAddedDate` : mode Dashboard « Derniers ajouts » — aucun badge en
 *    haut-gauche (badge d'année / « Ajouté en 20… » retiré), pied de carte =
 *    date de sortie sous le badge de genre. Dans les collections rien ne
 *    change : année de sortie en haut-gauche, rien en bas.
 * `comic` suit le DTO backend : { id, coverUrl, title, series, tomeNumber,
 * authors, publisher, releaseDate, genre, condition, isSpecialEdition,
 * isSigned, addedDate, owner }
 */
function ComicCard({
  comic,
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
  // coverAltComic, collectionOf, releasedOn, volumeBadge, specialEdition,
  // signed) — pas de clé neuve.
  const { t } = useTranslation()
  const s = GRID_SIZES[size] || GRID_SIZES[compact ? 'sm' : 'md']
  // Type d'image de la grille : 'main' → couverture directe ; banner/logo/
  // thumbnails → convertisseur Canvas (repli non bloquant sur la couverture).
  const src = useGridImage(imageType, comic)
  // Disposition des dates — sur le Dashboard (« Derniers ajouts »,
  // `showAddedDate`) : AUCUN badge superposé en HAUT-GAUCHE de la couverture
  // (le badge d'ajout « Ajouté en 20… » a été retiré) ; pied de carte → DATE
  // DE SORTIE (dto.releaseDate) sous le badge de genre. Hors dashboard rien
  // ne change (année de sortie en haut-gauche, rien en bas).
  const year = releaseYear(comic)
  // Badge haut-gauche : année de sortie uniquement hors dashboard ; sur le
  // Dashboard, badge = NOM DE SÉRIE (mockup : « TUNIQUES BLEUES ») — la série
  // n'est plus perdue sur la tuile (elle n'a pas de ligne dédiée au repos).
  const topLeft = showAddedDate ? null : (showYear ? year : null)
  const dashBadge = showAddedDate ? (comic.series || null) : null
  const topBadge = topLeft || dashBadge
  const jukebox = view === 'jukebox'

  return (
    <article
      data-card="comic"
      aria-label={onClick ? t('collection.viewSheet', { title: comic.title }) : undefined}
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
              onClick(comic)
            }
          : undefined
      }
    >
      {/* Vignette : cadre PORTRAIT 3:4 (coverAspect('comic')) — l'image remplit
          PLEIN CADRE en object-cover, cadrée par le HAUT (object-top) : bord à
          bord, sans bandes noires latérales ; le surplus est rogné en BAS pour
          ne jamais couper le titre de l'album ni les personnages en haut/centre
          de la couverture. */}
      <div
        className={`relative overflow-hidden bg-gradient-to-br from-night-800 to-night-900 ${coverAspect('comic', size)}`}
      >
        {src ? (
          <img
            src={src}
            alt={t('collection.coverAltComic', { title: comic.title })}
            loading="lazy"
            className="w-full h-full object-cover object-top select-none transition duration-500 group-hover:scale-[1.04]"
            onError={(e) => {
              e.currentTarget.style.visibility = 'hidden'
            }}
          />
        ) : showAddedDate ? (
          // Dashboard (mockup) : icône livre centrée + « No cover » traduit —
          // à la place de la lettrine d'origine (collections inchangées).
          <CategoryFallback icon={<BookOpen size={24} />} labelKey="comicForm.noCover" />
        ) : (
          <FallbackCover title={comic.title} />
        )}

        {/* Chips haut : année de sortie + édition spéciale / dédicacé (gauche) +
            collection (droite). Sur le Dashboard (`showAddedDate`), badge
            haut-gauche = NOM DE SÉRIE (mockup : « TUNIQUES BLEUES ») ; ailleurs,
            l'année de sortie. */}
        {topBadge || (!showAddedDate && showBadges && (comic.isSpecialEdition || comic.isSigned)) || comic.owner ? (
          <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-2.5">
            <div className="flex max-w-[75%] flex-col items-start gap-1.5">
              {topBadge && (
                <span
                  className={`badge max-w-full truncate border backdrop-blur ${dashBadge ? 'border-gold-500/40 bg-night-950/80 font-bold uppercase tracking-wider text-gold-300' : 'border-night-600 bg-night-950/70 text-slate-200'}`}
                  title={topBadge}
                >
                  {topBadge}
                </span>
              )}
              {!showAddedDate && showBadges && comic.isSpecialEdition && (
                <span className="badge border border-gold-400/60 bg-gold-500/90 font-bold text-night-950">
                  {t('collection.specialEdition')}
                </span>
              )}
              {/* « Livre dédicacé » : badge distinct de l'édition spéciale */}
              {!showAddedDate && showBadges && comic.isSigned && (
                <span className="badge border border-orange-400/70 bg-orange-500/90 font-bold text-night-950">
                  {t('collection.signed')}
                </span>
              )}
            </div>
            {comic.owner && (
              <span className="badge border border-gold-500/30 bg-gold-500/15 text-gold-300 backdrop-blur">
                {t('collection.collectionOf', { name: comic.owner.lastName })}
              </span>
            )}
          </div>
        ) : null}

        {/* Format carte à jouer : titre en bandeau bas sur la couverture.
            Ordre vertical strict (comme le corps de carte) : série sur sa
            ligne, tome sur SA PROPRE ligne (collection.volumeBadge — même clé
            que liste / modale détail), puis titre — jamais « Série · Tome N »
            fusionné en une seule ligne tronquée. */}
        {jukebox && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-night-950/95 via-night-950/60 to-transparent px-3 pb-3 pt-10">
            {comic.series && (
              <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-gold-400/90">
                {comic.series}
              </p>
            )}
            {comic.tomeNumber && (
              <p className="truncate text-[11px] font-semibold text-gold-400/90">
                {t('collection.volumeBadge', { number: comic.tomeNumber })}
              </p>
            )}
            {showTitle ? (
              <h3 className="line-clamp-1 font-extrabold leading-tight text-white" title={comic.title}>
                {comic.title}
              </h3>
            ) : null}
          </div>
        )}
      </div>

      {/* Corps de la carte — ordre vertical strict des métadonnées sous
          l'image (Dashboard « Derniers ajouts » + bibliothèque « Mes BD ») :
            1. Nom de la série (majuscules, accent or) — sur sa propre ligne,
               jamais fusionné au tome (plus de troncature du tome sur les
               séries longues) ;
            2. Tome (« Tome N » via collection.volumeBadge) — sur SA PROPRE
               ligne, juste sous le nom de série ;
            3. Titre de l'album (gras / principal) ;
            4. Métadonnées secondaires : auteur, badges (genre / éditeur),
               date de sortie (« Sorti le … »).
          Album sans série ni tome → aucune ligne vide, aucun séparateur « · »
          orphelin (chaque bloc est conditionné sur sa donnée). */}
      {!jukebox && (
        <div className={`flex flex-1 flex-col ${s.body}`}>
          {/* Dashboard (mockup) : TITRE EN 1RE POSITION + ligne secondaire
              discrète « Auteur · Tome N » — la série et le tome ne sont plus
              sur leurs propres lignes au-dessus du titre. Collections : ordre
              d'origine inchangé (série, tome, titre, auteur). */}
          {!showAddedDate && comic.series && (
            <p
              className={`truncate font-semibold uppercase tracking-wider text-gold-400/90 ${s.subtitle}`}
              title={comic.series}
            >
              {comic.series}
            </p>
          )}
          {!showAddedDate && comic.tomeNumber && (
            <p
              className={`font-semibold text-gold-400/90 ${s.subtitle}`}
              title={t('collection.volumeBadge', { number: comic.tomeNumber })}
            >
              {t('collection.volumeBadge', { number: comic.tomeNumber })}
            </p>
          )}
          {showTitle && (
            <h3 className={`font-bold leading-snug text-white ${s.title}`} title={comic.title}>
              {comic.title}
            </h3>
          )}
          {(comic.authors || (showAddedDate && comic.tomeNumber)) && (
            // Ligne secondaire discrète (mockup) : « Raoul Cauvin · T.25 » sur le
            // Dashboard ; auteur seul ailleurs (le tome reste au-dessus du titre).
            <p
              className={`text-slate-400 ${s.subtitle}`}
              title={
                showAddedDate && comic.tomeNumber
                  ? [comic.authors, t('collection.volumeBadge', { number: comic.tomeNumber })].filter(Boolean).join(' · ')
                  : comic.authors
              }
            >
              {showAddedDate && comic.tomeNumber
                ? [comic.authors, t('collection.volumeBadge', { number: comic.tomeNumber })].filter(Boolean).join(' · ')
                : comic.authors}
            </p>
          )}

          {/* Pastilles genre/éditeur : collections uniquement — sur le Dashboard
              (« Derniers ajouts », `showAddedDate`) la densité est allégée à
              3 éléments au repos (image, titre, ligne secondaire) sans
              pastilles superflues ni ligne de date en pied. */}
          {!showAddedDate && showBadges && (comic.genre || comic.publisher) && (
            <div className="mt-0.5 flex flex-wrap gap-1.5">
              {comic.genre && <Tag className={s.badge}>{comic.genre}</Tag>}
              {comic.publisher && size === 'md' && <Tag muted className={s.badge}>{comic.publisher}</Tag>}
            </div>
          )}

          {actions && <div className="mt-3 border-t border-night-600/50 pt-3">{actions}</div>}
        </div>
      )}
    </article>
  )
}

export default memo(ComicCard)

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

export function FallbackCover({ title }) {
  const initial = (title || '?').trim().charAt(0).toUpperCase() || '?'
  return (
    <div className="grid h-full w-full place-items-center bg-gradient-to-br from-night-800 to-night-900">
      <div className="grid h-20 w-14 place-items-center rounded-md border-4 border-night-600 bg-night-700 shadow-inner sm:h-24 sm:w-[68px]">
        <span className="text-2xl font-extrabold text-gold-400">{initial}</span>
      </div>
    </div>
  )
}
