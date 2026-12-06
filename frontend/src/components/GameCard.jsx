/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { Gamepad2 } from 'lucide-react'
import { GRID_SIZES, CARD_HOVER_GLOW, coverAspect } from './cards.js'
import { FallbackCover } from './ComicCard.jsx'
import CategoryFallback from './CategoryFallback.jsx'
import { useGridImage } from '../utils/gridImageConverter.js'

/**
 * Découpe la chaîne de plateformes en valeurs INDIVIDUELLES propres.
 *  - Le découpage se fait UNIQUEMENT sur les virgules HORS parenthèses : les
 *    détails entre « ( » et « ) » contiennent eux-mêmes des virgules
 *    (« PlayStation (PS1, PS2, PS3, PS4, PS5) ») qui ne doivent PAS créer de
 *    nouvelles valeurs.
 *  - Chaque valeur est ensuite nettoyée en ne conservant que le texte AVANT la
 *    première parenthèse « ( » (`.split('(')[0].trim()`).
 * Résultats :
 *   « PC (Windows, macOS, Linux) »            → [« PC »]
 *   « PlayStation (PS1, PS2, PS3, PS4, PS5) » → [« PlayStation »]
 *   « Nintendo (NES, SNES, N64, …, Switch 2) »→ [« Nintendo »]
 *   « Arcade », « PC Engine / TurboGrafx-16 » → inchangés.
 */
function parsePlatforms(raw) {
  const str = String(raw || '').trim()
  if (!str) return []
  // Découpe sur les virgules de NIVEAU 0 (profondeur de parenthèses = 0).
  const values = []
  let depth = 0
  let current = ''
  for (const ch of str) {
    if (ch === '(') depth += 1
    else if (ch === ')') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) {
      values.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  values.push(current)
  // Nettoyage : texte avant la première parenthèse + dédup + suppression vides.
  return Array.from(
    new Set(values.map((v) => v.split('(')[0].trim()).filter(Boolean))
  )
}

/**
 * Carte d'un jeu vidéo (vue grille).
 *  - `view`   : 'card' | 'jukebox' (format carte à jouer)
 *  - `size`   : 'md' (collections) | 'sm' (dashboard, images réduites)
 *  - `showTitle` / `showYear` / `showBadges` : options de la grille
 *    (defaults true) — badges d'information = tags genre/format.
 *  - Pied de carte (vue 'card') : le TITRE est TOUJOURS en 1re position, en
 *    tête du bloc sous l'image (indépendamment des options globales) ; le
 *    DÉVELOPPEUR et l'ÉDITEUR ne sont plus affichés sur les tuiles.
 *    Hiérarchie ensuite : plateforme → genre/format → date d'ajout
 *    (dashboard). Chaque champ est rendu conditionnellement → aucun
 *    séparateur ni ligne vide orpheline si un champ est absent.
 *  - `imageType` : 'main' | 'banner' | 'logo' | 'thumbnails' — type d'image
 *    de la grille ; banner/logo/thumbnails sont dérivés côté client par le
 *    convertisseur Canvas (utils/gridImageConverter.js), repli sur la
 *    jaquette principale en cas d'échec.
 *  - `showAddedDate` : mode Dashboard « Derniers ajouts » — badge GENRE de la
 *    fiche en haut-gauche (quel que soit le support ; premier genre si plusieurs,
 *    tronqué proprement, fallback discret sur la plateforme si genre absent),
 *    pied de carte = date d'ajout sous le
 *    badge de genre. Dans les collections rien ne change : année de sortie en
 *    haut-gauche, rien en bas.
 *  - Plateforme : affichée dans le pied de carte (lisible en entier, libellé
 *    raccourci avant la première parenthèse) — plus de badge plateforme
 *    superposé/tronqué en haut-droite de la jaquette.
 * `game` suit le DTO backend : { id, coverUrl, title, platform, developer,
 * publisher, releaseYear, genre, format, collection, status, condition, pegi,
 * source, externalId, steamAppid, igdbId, barcode, notes, addedDate, createdAt }
 */
function GameCard({
  game,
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
  const src = useGridImage(imageType, game)
  // Année de sortie : le DTO jeu vidéo porte `releaseYear` (nombre, pas de
  // releaseDate) — on lit directement la valeur du DTO.
  const year = game.releaseYear ? String(game.releaseYear) : null
  // Plateforme : champ libre pouvant lister plusieurs valeurs séparées par des
  // virgules (« PC, PS5, Switch ») → parsePlatforms() produit UNE valeur propre
  // par plateforme (découpage hors parenthèses + suppression du détail entre « ( »
  // et « ) ») pour afficher UNE PILLULE par plateforme (mêmes styles que le badge
  // de genre). Ex. « PC (Windows, macOS, Linux) » → pastille « PC ».
  const platforms = parsePlatforms(game.platform)
  // Badge haut-gauche : année de sortie uniquement hors dashboard ; sur le
  // Dashboard aucun badge d'année n'est affiché (aligné cartes Disques/BD).
  const topLeft = showAddedDate ? null : (showYear ? year : null)
  // Badge en haut-gauche du Dashboard : GENRE de la fiche, quelle que soit la
  // plateforme — premier genre si plusieurs sont listés (« RPG, Action » →
  // « RPG »), tronqué proprement si le libellé est long (max-w + truncate,
  // libellé complet au survol via `title`). Fallback DISCRET sur la première
  // plateforme si le genre n'est pas renseigné. Valeur libre de la fiche
  // (pas de clé i18n nécessaire) ; typographie uppercase compacte du badge.
  const dashGenre = game.genre
    ? String(game.genre).split(',').map((v) => v.trim()).filter(Boolean)[0] || null
    : null
  const dashBadge = showAddedDate
    ? (dashGenre || (platforms.length > 0 ? platforms[0] : null))
    : null
  const topBadge = topLeft || dashBadge
  // Ligne secondaire discrète du Dashboard (mockup) : « PC, PS5, Xbox · RPG » /
  // « Commodore / Amiga · 1983 » — plateformes + genre OU année.
  const dashSecondary = showAddedDate
    ? [platforms.join(', '), game.genre || year].filter(Boolean).join(' · ') || null
    : null
  const jukebox = view === 'jukebox'

  return (
    <article
      data-card="game"
      aria-label={onClick ? t('collection.viewSheet', { title: game.title }) : undefined}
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
              onClick(game)
            }
          : undefined
      }
    >
      {/* Vignette : cadre carré (branche « vinyle » de coverAspect) — l'image
          remplit PLEIN CADRE en object-cover, cadrée par le HAUT (object-top) :
          même les visuels horizontaux / bannières (Morrowind, Skyrim, Blue
          Max…) remplissent la zone image sans bandes noires vides ; le surplus
          est rogné en BAS pour ne jamais couper le haut de la jaquette. */}
      <div
        className={`relative overflow-hidden bg-gradient-to-br from-night-800 to-night-900 ${coverAspect('game', size)}`}
      >
        {src ? (
          <img
            src={src}
            alt={t('collection.coverAltGame', { title: game.title })}
            loading="lazy"
            className="w-full h-full object-cover object-top select-none transition duration-500 group-hover:scale-[1.04]"
            onError={(e) => {
              e.currentTarget.style.visibility = 'hidden'
            }}
          />
        ) : showAddedDate ? (
          // Dashboard (mockup) : icône manette centrée + « No cover » traduit —
          // à la place de la lettrine d'origine (collections inchangées).
          <CategoryFallback icon={<Gamepad2 size={24} />} labelKey="gameForm.noCover" />
        ) : (
          <FallbackCover title={game.title} />
        )}

        {/* Chip haut-gauche : année de sortie (hors dashboard) OU badge de
            GENRE du Dashboard (genre de la fiche, quel que soit le support ;
            fallback discret sur la première plateforme si genre absent).
            Tronqué proprement si le libellé est long (max-w + truncate,
            libellé complet au survol). La plateforme n'est PLUS superposée à
            la jaquette (badge tronqué en haut-droite retiré) : elle s'affiche
            désormais dans le pied de carte, lisible en entier. */}
        {topBadge && (
          <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-2.5">
            <span
              title={topBadge}
              className={`badge max-w-[75%] truncate border backdrop-blur ${dashBadge ? 'border-gold-500/40 bg-night-950/80 font-bold uppercase tracking-wider text-gold-300' : 'border-night-600 bg-night-950/70 text-slate-200'}`}
            >
              {topBadge}
            </span>
          </div>
        )}

        {/* Format carte à jouer : titre en bandeau bas sur la couverture */}
        {jukebox && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-night-950/95 via-night-950/60 to-transparent px-3 pb-3 pt-10">
            {(platforms.length > 0 || game.genre) && (
              <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-gold-400/90">
                {[platforms.join(', '), game.genre].filter(Boolean).join(' · ')}
              </p>
            )}
            {showTitle ? (
              <h3 className="line-clamp-1 font-extrabold leading-tight text-white" title={game.title}>
                {game.title}
              </h3>
            ) : null}
          </div>
        )}
      </div>

      {/* Corps de la carte : TITRE TOUJOURS EN 1RE POSITION (tête du bloc sous
          l'image, quel que soit l'état des options globales) ; le développeur
          ET l'éditeur ne sont plus affichés sur les tuiles. Rendu conditionnel
          de chaque champ → aucun séparateur ni ligne vide orpheline si un
          champ est absent. */}
      {!jukebox && (
        <div className={`flex flex-1 flex-col ${s.body}`}>
          <h3 className={`font-bold leading-snug text-white ${s.title}`} title={game.title}>
            {game.title}
          </h3>
          {dashSecondary && (
            // Ligne secondaire discrète (mockup) : « PC, PS5, Xbox · RPG » sur le
            // Dashboard uniquement.
            <p className={`text-slate-400 ${s.subtitle}`} title={dashSecondary}>
              {dashSecondary}
            </p>
          )}
          {/* Plateforme : pillules encadrées aux MÊMES styles que le badge de
              genre (Tag : bordure fine, fond discret, coins arrondis) — une
              pillule par plateforme listée (libellé raccourci avant la
              première parenthèse), wrap propre. Rendu conditionnel → rien
              n'est affiché si la plateforme est absente ou vide. En taille
              `sm` (dashboard « Derniers ajouts »), les pillules sont masquées :
              densité allégée à 3 éléments au repos (image, titre, ligne
              secondaire) + date d'ajout en pied. */}
          {size === 'md' && platforms.length > 0 && (
            <div className="mt-0.5 flex flex-wrap gap-1.5">
              {platforms.map((p) => (
                <Tag key={p} className={s.badge}>{p}</Tag>
              ))}
            </div>
          )}

          {/* GENRE : ligne dédiée juste SOUS la pastille plateforme, affichée
              dès qu'un genre est renseigné sur la fiche (champ `game.genre`,
              valeur libre saisie au formulaire — aucune clé i18n nécessaire,
              compatible avec les 6 langues). MÊME style de badge que la
              plateforme (Tag non atténué : bordure fine or, fond discret,
              coins arrondis) ; le rendu suit les thèmes via la classe `badge`
              partagée. Indépendante du réglage « badges » de l'utilisateur
              (qui ne pilote plus que la pillule format atténuée). */}
          {size === 'md' && (game.genre || (showBadges && game.format)) && (
            <div className="mt-0.5 flex flex-wrap gap-1.5">
              {game.genre && <Tag className={s.badge}>{game.genre}</Tag>}
              {showBadges && game.format && <Tag muted className={s.badge}>{game.format}</Tag>}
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

export default memo(GameCard)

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
