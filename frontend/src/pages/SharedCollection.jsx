/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { api } from '../services/api.js'
import Avatar from '../components/Avatar.jsx'
import VinylCard, { EmptyState } from '../components/VinylCard.jsx'
import ComicCard from '../components/ComicCard.jsx'
import BookCard from '../components/BookCard.jsx'
import MovieCard from '../components/MovieCard.jsx'
import GameCard from '../components/GameCard.jsx'
import TabletopCard from '../components/TabletopCard.jsx'
import GroupCard from '../components/GroupCard.jsx'
import ItemDetailModal from '../components/ItemDetailModal.jsx'
import ItemList from '../components/ItemList.jsx'
import GroupedItemList from '../components/GroupedItemList.jsx'
import ViewToolbar from '../components/ViewToolbar.jsx'
import CollectionSearch from '../components/CollectionSearch.jsx'
import CollectionCounter from '../components/CollectionCounter.jsx'
import AlphabetFilterBar, { letterOf } from '../components/AlphabetFilterBar.jsx'
import {
  groupVinylsByArtist,
  groupComicsBySeries,
  groupMoviesByParent,
  groupBooksByParent,
  groupGamesByParent,
  groupTabletopsByParent,
} from '../components/collection.js'
import { useDisplay, DisplayProvider, DISPLAY_SCOPES } from '../services/display.jsx'

/**
 * COLLECTION PARTAGÉE — vue EN LECTURE SEULE de la collection d'UN AUTRE
 * utilisateur, cible du lien envoyé par e-mail lors d'un partage de
 * bibliothèque (chemin /shared/:ownerUserId).
 *
 * PARTAGE GRANULAIRE MULTI-BIBLIOTHÈQUES : les onglets affichés correspondent
 * EXACTEMENT aux bibliothèques réellement partagées avec le compte courant
 * (cf. GET /api/users/library-shares -> sharedWithMe) : Disques, BD, Livres /
 * Magazines, Films / Séries, Jeux vidéo, JDR / Jeux de société. Un partage en
 * scope « all » ouvre les 6 onglets ; sinon uniquement les scopes spécifiques.
 *
 * CHARTE VISUELLE : adopte rigoureusement la même structure que les pages
 * personnelles (« Mes Disques », « Mes BD », …) : compteur à gauche de la barre
 * de recherche, bascule Grille / Liste (ViewToolbar), hiérarchisation propre à
 * chaque bibliothèque (Artistes→Albums, Séries→Tomes, Dossiers parents→éléments),
 * tuiles GroupCard niveau 1 et cartes individuelles niveau 2.
 *
 * SÉCURITÉ / ISOLATION DES SESSIONS :
 *  - Le destinataire accède à cette vue sous SA PROPRE identité (celle de sa
 *    session JWT courante) — jamais sous celle de l'émetteur.
 *  - Si le visiteur n'est PAS connecté, la route est protégée (ProtectedRoute).
 *  - LECTURE SEULE STRICTE : aucun bouton de création / modification /
 *    suppression / import n'est affiché. Le backend verrouille par ailleurs
 *    toutes les routes d'écriture pour tout utilisateur qui n'est pas le
 *    propriétaire légitime, ET chaque bibliothèque via canConsult sur
 *    GET /<module>/user/:userId (403 si le scope n'est pas accordé).
 */

// Les 6 bibliothèques, dans l'ordre canonique d'affichage des onglets. Chaque
// clé correspond au scope backend (cf. SHARE_SCOPES de userController.js) et à
// la clé i18n `sharedLibraries.scope_<clé>`.
const LIBRARY_SCOPES = ['vinyls', 'comics', 'books', 'movies', 'games', 'tabletop']

// Configuration par bibliothèque : méthode API (lecture seule par utilisateur),
// fonction de regroupement, type d'élément (modale / listes), composant de carte,
// scope d'affichage (préférences grille/liste) et libellés i18n spécifiques.
const LIBRARY_CONFIG = {
  vinyls: {
    api: (id, q) => api.vinyls.byUser(id, q),
    key: 'vinyls',
    group: (items) => ({ groups: groupVinylsByArtist(items), standalone: [] }),
    itemType: 'vinyl',
    Card: VinylCard,
    cardProp: 'vinyl',
    displayScope: DISPLAY_SCOPES.disks,
    counterType: 'disks',
    emptyTitle: 'collection.emptyVinylTitle',
    noMatch: 'collection.noVinylMatch',
    backLabel: 'collection.allArtists',
  },
  comics: {
    api: (id, q) => api.comics.byUser(id, q),
    key: 'comics',
    group: (items) => ({ groups: groupComicsBySeries(items), standalone: [] }),
    itemType: 'comic',
    Card: ComicCard,
    cardProp: 'comic',
    displayScope: DISPLAY_SCOPES.comics,
    counterType: 'comics',
    emptyTitle: 'collection.emptyComicTitle',
    noMatch: 'collection.noComicMatch',
    backLabel: 'collection.allSeries',
  },
  books: {
    api: (id, q) => api.books.byUser(id, q),
    key: 'books',
    group: groupBooksByParent,
    itemType: 'book',
    Card: BookCard,
    cardProp: 'book',
    displayScope: DISPLAY_SCOPES.books,
    counterType: 'books',
    emptyTitle: 'collection.emptyBookTitle',
    noMatch: 'collection.noBookMatch',
    backLabel: 'collection.allParents',
  },
  movies: {
    api: (id, q) => api.movies.byUser(id, q),
    key: 'movies',
    group: groupMoviesByParent,
    itemType: 'movie',
    Card: MovieCard,
    cardProp: 'movie',
    displayScope: DISPLAY_SCOPES.movies,
    counterType: 'movies',
    emptyTitle: 'collection.emptyMovieTitle',
    noMatch: 'collection.noMovieMatch',
    backLabel: 'collection.allParents',
  },
  games: {
    api: (id, q) => api.games.byUser(id, q),
    key: 'games',
    group: groupGamesByParent,
    itemType: 'game',
    Card: GameCard,
    cardProp: 'game',
    displayScope: DISPLAY_SCOPES.games,
    counterType: 'games',
    emptyTitle: 'collection.emptyGameTitle',
    noMatch: 'collection.noGameMatch',
    backLabel: 'collection.allParents',
  },
  tabletop: {
    api: (id, q) => api.tabletop.byUser(id, q),
    key: 'tabletops',
    group: groupTabletopsByParent,
    itemType: 'tabletop',
    Card: TabletopCard,
    cardProp: 'item',
    displayScope: DISPLAY_SCOPES.tabletop,
    counterType: 'tabletop',
    emptyTitle: 'collection.emptyTabletopTitle',
    noMatch: 'collection.noTabletopMatch',
    backLabel: 'collection.allParents',
  },
}

export default function SharedCollection() {
  const { ownerUserId } = useParams()
  const ownerId = Number(ownerUserId)
  const { t } = useTranslation()

  const [shares, setShares] = useState(null) // { sharedWithMe: [...] } | null (chargement)
  // Onglet initial : paramètre ?lib=<scope> de l'URL — le menu déroulant de la
  // page « Bibliothèques partagées » navigue vers /shared/:ownerId?lib=<scope>
  // pour ouvrir DIRECTEMENT la bibliothèque choisie. Sinon la première
  // bibliothèque. Le scope est validé plus bas contre les onglets réellement
  // disponibles (repli automatique sur le premier onglet s'il n'est pas partagé).
  const [searchParams] = useSearchParams()
  const libParam = searchParams.get('lib')
  const initialTab = LIBRARY_SCOPES.includes(libParam) ? libParam : LIBRARY_SCOPES[0]
  const [activeTab, setActiveTab] = useState(initialTab)
  const [q, setQ] = useState('')
  const [items, setItems] = useState([])
  // CHARGEMENT PROPRE (correction du flash / écran vide / noir) : `itemsLoading`
  // est true PENDANT TOUTE la durée du chargement de la bibliothèque active —
  // initialisé à TRUE au montage pour qu'aucun rendu « collection vide » ne
  // clignote avant les premiers items, et remis à true immédiatement à chaque
  // changement d'onglet / d'émetteur (pas d'affichage transitoire des items de
  // l'ancien onglet pendant le délai anti-rebond). Un SKELETON non destructif
  // est affiché à la place d'un `return null` : le layout, l'en-tête et la
  // navigation sont conservés. (La résolution des partages est couverte par
  // `shares === null`, qui affiche aussi le skeleton.)
  const [itemsLoading, setItemsLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [detail, setDetail] = useState(null) // { type, item }
  // Lettre active du filtre alphabétique (#, A–Z), null = aucun filtre — un état
  // PAR ONGLET (bibliothèque), comme sur les pages personnelles.
  const [letter, setLetter] = useState(null)
  // Clé du groupe ouvert au niveau 2 (null = vue racine) — un état PAR ONGLET.
  const [openGroup, setOpenGroup] = useState(null)

  // Scopes accordés à CE compte pour la collection de cet émetteur :
  // « all » → les 6 bibliothèques ; sinon les scopes spécifiques. Déterminent
  // les onglets disponibles (EXACTEMENT les bibliothèques partagées).
  const scopes = useMemo(() => {
    if (!shares) return null
    const mine = (shares.sharedWithMe || []).filter(
      (share) => share.user && Number(share.user.id) === ownerId
    )
    const set = new Set()
    for (const share of mine) {
      if (share.scope === 'all') {
        LIBRARY_SCOPES.forEach((s) => set.add(s))
      } else if (LIBRARY_SCOPES.includes(share.scope)) {
        set.add(share.scope)
      }
    }
    return set
  }, [shares, ownerId])

  const owner = useMemo(() => {
    if (!shares) return null
    const mine = (shares.sharedWithMe || []).find(
      (share) => share.user && Number(share.user.id) === ownerId
    )
    return mine ? mine.user : null
  }, [shares, ownerId])

  // Onglets disponibles (ordre canonique) : uniquement les scopes effectivement
  // partagés avec ce compte pour cet émetteur.
  const tabs = useMemo(() => {
    if (!scopes) return []
    return LIBRARY_SCOPES.filter((s) => scopes.has(s)).map((key) => ({
      key,
      label: t(`sharedLibraries.scope_${key}`),
    }))
  }, [scopes, t])

  // Onglet actif : si l'onglet courant n'est plus disponible (scope retiré),
  // on retombe sur le premier onglet disponible.
  useEffect(() => {
    if (tabs.length === 0) return
    if (!tabs.some((tab) => tab.key === activeTab)) setActiveTab(tabs[0].key)
  }, [tabs, activeTab])

  // Changement d'onglet : on repart sur une recherche / un filtre vides.
  const switchTab = (key) => {
    if (key === activeTab) return
    setActiveTab(key)
    setQ('')
    setLetter(null)
    setOpenGroup(null)
  }

  // Changement d'ÉMETTEUR (navigation entre collections partagées) : on repart
  // sur l'onglet demandé par l'URL (?lib=) ou le premier, et on vide recherche /
  // filtres / groupe — sans jamais démonter la page (pas de remontage de route).
  // `itemsLoading` est remis à true IMMÉDIATEMENT : le skeleton reste affiché
  // pendant tout le rechargement (aucun flash des items de l'ancienne
  // bibliothèque ni d'écran vide transitoire).
  useEffect(() => {
    setActiveTab(initialTab)
    setQ('')
    setLetter(null)
    setOpenGroup(null)
    setItems([])
    setLoadError('')
    setItemsLoading(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId])

  // Changement d'ONGLET (bibliothèque) : le skeleton est affiché immédiatement
  // (pas d'écran vide ni d'affichage transitoire des items de l'ancien onglet
  // pendant le délai anti-rebond).
  useEffect(() => {
    setItemsLoading(true)
  }, [activeTab])

  // Chargement des partages reçus (détermine les onglets + l'émetteur). Tant que
  // `shares` est null, le rendu affiche le skeleton (pas d'écran vide).
  useEffect(() => {
    let cancelled = false
    api.libraryShares
      .list()
      .then((data) => { if (!cancelled) setShares(data) })
      .catch((err) => { if (!cancelled) setLoadError(err.message) })
    return () => { cancelled = true }
  }, [])

  // Chargement de la collection de l'émetteur (lecture seule) pour l'onglet
  // actif, avec recherche éventuelle. Rechargé à chaque changement d'onglet /
  // de requête (délai anti-rebond). Le backend verrouille le scope via canConsult.
  // `itemsLoading` est tenu à true UNIQUEMENT pendant les chargements
  // STRUCTURELS (changement d'onglet / d'émetteur — gérés par les effets
  // dédiés ci-dessus) : le rendu affiche alors un SKELETON non destructif
  // (layout conservé) au lieu d'un écran vide / noir transitoire. Pendant une
  // simple RECHERCHE, les résultats précédents restent affichés (pas de flash
  // du skeleton à chaque frappe). `loadSeq` écarte les réponses de requêtes
  // surclassées (frappe rapide / changement d'onglet) : seule la réponse la
  // plus récente est appliquée.
  const loadSeq = useRef(0)
  const load = useCallback(async () => {
    if (!scopes || tabs.length === 0) return
    const cfg = LIBRARY_CONFIG[activeTab]
    setLoadError('')
    const seq = ++loadSeq.current
    try {
      const data = await cfg.api(ownerId, q)
      if (seq !== loadSeq.current) return // requête surclassée : réponse écartée.
      setItems(data[cfg.key] || [])
    } catch (err) {
      // 403 : accès retiré ou jamais accordé pour ce scope -> message propre.
      if (seq !== loadSeq.current) return
      setLoadError(err.message)
    } finally {
      if (seq === loadSeq.current) setItemsLoading(false)
    }
  }, [scopes, tabs, activeTab, ownerId, q])

  useEffect(() => {
    const timer = setTimeout(() => load(), 200)
    return () => clearTimeout(timer)
  }, [load])

  const openDetail = useCallback((item, type) => setDetail({ type, item }), [])

  // Regroupement de la bibliothèque active (hiérarchie propre à chaque type).
  const cfg = LIBRARY_CONFIG[activeTab]
  const { groups, standalone } = useMemo(
    () => (cfg ? cfg.group(items) : { groups: [], standalone: [] }),
    [items, cfg]
  )

  // Filtre alphabétique (#, A–Z) : groupes + éléments autonomes dont la lettre
  // du nom correspond à `letter` — accents normalisés. null = tous.
  const filteredGroups = useMemo(
    () => (letter ? groups.filter((g) => letterOf(g.name) === letter) : groups),
    [groups, letter]
  )
  const filteredStandalone = useMemo(
    () => (letter ? standalone.filter((i) => letterOf(i.title) === letter) : standalone),
    [standalone, letter]
  )

  // Compteur de collection (décompte par sous-type pour les bibliothèques mixtes).
  const counterProps = useMemo(() => {
    if (!cfg) return {}
    if (cfg.counterType === 'disks') return { groups: filteredGroups.length, items: items.length }
    if (cfg.counterType === 'comics') return { groups: filteredGroups.length, items: items.length }
    if (cfg.counterType === 'games') return { items: items.length }
    if (cfg.counterType === 'books') {
      return { counts: { books: items.filter((i) => i.entryType !== 'magazine').length, magazines: items.filter((i) => i.entryType === 'magazine').length } }
    }
    if (cfg.counterType === 'movies') {
      return { counts: { films: items.filter((i) => i.entryType !== 'series').length, series: items.filter((i) => i.entryType === 'series').length } }
    }
    // tabletop
    return { counts: { rpgs: items.filter((i) => i.entryType === 'rpg').length, boardgames: items.filter((i) => i.entryType !== 'rpg').length } }
  }, [cfg, items, filteredGroups])

  const hasParentGroups = groups.some((g) => Array.isArray(g.items) && g.items.length > 0)

  return (
    // `lib-coll` : ancre CSS du thème « Médiathèque » — harmonise grilles /
    // listes à la charte chaude (même classe que les pages personnelles).
    <div className="lib-coll max-w-7xl mx-auto px-4 py-8 space-y-6">
      {/* En-tête : émetteur + mention LECTURE SEULE. Pendant le chargement des
          partages (owner non résolu), un titre « Chargement… » est affiché à la
          place d'un nom vide — le layout reste stable (pas de flash). */}
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          {owner ? (
            <Avatar user={owner} size={48} />
          ) : (
            <span className="h-12 w-12 shrink-0 animate-pulse rounded-full bg-night-700/60" aria-hidden="true" />
          )}
          <div>
            {/* cb-page-title : lettrage « case de BD » sous le thème Comic Books. */}
            <h1 className="cb-page-title text-2xl md:text-3xl font-extrabold text-white">
              {owner
                ? t('sharedCollection.title', { name: `${owner.firstName} ${owner.lastName}`.trim() })
                : t('common.loading')}
            </h1>
            <p className="mt-0.5 text-sm text-slate-400">{t('sharedCollection.subtitle')}</p>
          </div>
        </div>
        {/* Badge « Lecture seule » : signale l'absence totale d'actions d'écriture. */}
        <span className="badge bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 self-start sm:self-center">
          {t('sharedCollection.readOnly')}
        </span>
      </header>

      {/* Onglets : uniquement les bibliothèques effectivement partagées. */}
      {shares && tabs.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => switchTab(tab.key)}
              className={`btn-ghost !h-10 ${activeTab === tab.key ? '!bg-gold-500/20 !text-gold-200' : ''}`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      )}

      {loadError ? (
        <p className="text-sm text-rose-400">{loadError}</p>
      ) : shares && tabs.length === 0 ? (
        // Aucun scope partagé avec ce compte pour cet émetteur.
        <EmptyState
          title={t('sharedCollection.noAccessTitle')}
          subtitle={t('sharedCollection.noAccessSubtitle')}
          action={<Link to="/partages" className="btn-primary">{t('sharedLibraries.title')}</Link>}
        />
      ) : shares && cfg && !itemsLoading ? (
        <DisplayProvider scope={cfg.displayScope}>
          <SharedLibraryView
            scope={activeTab}
            items={items}
            groups={filteredGroups}
            standalone={filteredStandalone}
            q={q}
            letter={letter}
            openGroup={openGroup}
            onOpenGroup={setOpenGroup}
            onResetLetter={() => setLetter(null)}
            onDetail={(item) => openDetail(item, cfg.itemType)}
            counterProps={counterProps}
            hasParentGroups={hasParentGroups}
            setQ={setQ}
            setLetter={setLetter}
          />
        </DisplayProvider>
      ) : (
        // CHARGEMENT (partages non résolus OU bibliothèque en cours de
        // chargement) : SKELETON NON DESTRUCTIF — le layout, l'en-tête et la
        // navigation restent affichés ; plus d'écran vide / noir transitoire ni
        // de remontage destructif de la route.
        <SharedLibrarySkeleton />
      )}

      {/* Modale de détail EN LECTURE SEULE : aucun bouton « Modifier » (onEdit absent). */}
      {detail && (
        <ItemDetailModal
          type={detail.type}
          item={detail.item}
          onClose={() => setDetail(null)}
        />
      )}
    </div>
  )
}

/* ═══════════════════════════════════════════════════════════════════════
   VUE GÉNÉRIQUE D'UNE BIBLIOTHÈQUE PARTAGÉE (lecture seule)
   - Recherche en cours : liste à plat de tous les résultats.
   - Niveau 2 : éléments du groupe (artiste / série / dossier) ouvert.
   - Niveau 1 : tuiles GroupCard par groupe + éléments autonomes à plat.
   AUCUN bouton d'écriture — lecture seule stricte.
   ═══════════════════════════════════════════════════════════════════════ */
function SharedLibraryView({
  scope, items, groups, standalone, q, letter, openGroup, onOpenGroup, onResetLetter, onDetail, counterProps, hasParentGroups, setQ, setLetter,
}) {
  const { settings } = useDisplay()
  const { t } = useTranslation()
  const cfg = LIBRARY_CONFIG[scope]
  const { Card, cardProp, itemType } = cfg

  const isList = settings.view === 'list'
  const cardView = settings.jukebox ? 'jukebox' : 'card'
  const cardProps = useMemo(
    () => ({
      view: cardView,
      showTitle: settings.showTitle,
      showYear: settings.showYear,
      showBadges: settings.showBadges,
      imageType: settings.imageType,
    }),
    [cardView, settings.showTitle, settings.showYear, settings.showBadges, settings.imageType]
  )
  const gridCls = 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4'
  const openDetailCb = useCallback((item) => onDetail(item), [onDetail])

  // Groupe ouvert au niveau 2 (null = vue racine).
  const currentGroup = openGroup ? groups.find((g) => g.key === openGroup) : null
  useEffect(() => {
    if (openGroup && !groups.some((g) => g.key === openGroup)) onOpenGroup(null)
  }, [groups, openGroup, onOpenGroup])

  // Libellé du compteur du groupe ouvert (niveau 2).
  const groupCountLabel = useMemo(() => {
    if (!currentGroup) return ''
    const count = currentGroup.items.length
    if (scope === 'vinyls') return t('collection.vinylsCount', { count })
    if (scope === 'comics') return t('collection.albumsCount', { count })
    if (scope === 'games') return t('collection.gamesCount', { count })
    if (scope === 'movies') return t('collection.moviesCount', { count })
    if (scope === 'books' && currentGroup.countLabelKey) return t(currentGroup.countLabelKey, { count: currentGroup.countLabelCount ?? count })
    if (scope === 'tabletop' && currentGroup.countLabelKey) return t(currentGroup.countLabelKey, { count: currentGroup.countLabelCount ?? count })
    return t('collection.moviesCount', { count })
  }, [currentGroup, scope, t])

  // Rendu d'une liste d'éléments (grille de cartes / liste compacte).
  const renderItems = (list) =>
    isList ? (
      <ItemList type={itemType} items={list} actions={[]} onDetail={openDetailCb} showTitle={settings.showTitle} showYear={settings.showYear} showBadges={settings.showBadges} />
    ) : (
      <div className={gridCls}>
        {list.map((item) => (
          <Card key={item.id} {...{ [cardProp]: item }} onClick={() => onDetail(item)} {...cardProps} />
        ))}
      </div>
    )

  return (
    <div className="space-y-6">
      {/* Barre d'actions : compteur → recherche → vue. AUCUN bouton « Ajouter ». */}
      <div className="cb-actions flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 sm:gap-3">
        <CollectionCounter type={cfg.counterType} {...counterProps} />
        <CollectionSearch value={q} onChange={(e) => { setQ(e.target.value); onResetLetter() }} />
        {/* « Vignettes » : activable uniquement si au moins un dossier parent /
            regroupement NON VIDE (groupe avec ≥ 1 élément). */}
        <ViewToolbar hasParentGroups={hasParentGroups} />
      </div>

      {/* Filtre alphabétique (#, A–Z) : visible UNIQUEMENT sur la vue principale
          (niveau 1) hors recherche — mêmes conditions que les pages personnelles. */}
      {!q && !currentGroup && items.length > 0 && (
        <AlphabetFilterBar
          labels={[...groups.map((g) => g.name), ...standalone.map((i) => i.title)]}
          value={letter}
          onChange={setLetter}
        />
      )}

      {q && items.length === 0 ? (
        // ------- Recherche sans résultat -------
        <EmptyState
          title={t('collection.noResults')}
          subtitle={t(cfg.noMatch, { q })}
          action={<button className="btn-ghost" onClick={() => setQ('')}>{t('collection.resetSearch')}</button>}
        />
      ) : !q && items.length === 0 ? (
        // ------- Collection vide (aucun élément en base) -------
        <EmptyState title={t(cfg.emptyTitle)} subtitle={t('sharedCollection.emptySubtitle')} />
      ) : q ? (
        // ------- Recherche en cours : liste à plat de tous les résultats -------
        renderItems(items)
      ) : currentGroup ? (
        // ------- Niveau 2 : éléments du groupe ouvert (lecture seule) -------
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button className="btn-ghost btn-back-glow" onClick={() => onOpenGroup(null)}>
                {t(cfg.backLabel)}
              </button>
              <div>
                {/* cb-group-title : lettrage « case de BD » sous le thème Comic Books. */}
                <h2 className="cb-group-title text-xl font-extrabold text-white" title={currentGroup.name}>
                  {currentGroup.isUnlabeled && scope === 'vinyls' ? t('collection.groupNoArtist') : currentGroup.name}
                </h2>
                <p className="text-sm text-slate-400">{groupCountLabel}</p>
              </div>
            </div>
            {/* AUCUN bouton « Ajouter » — lecture seule stricte. */}
          </div>
          {renderItems(currentGroup.items)}
        </div>
      ) : filteredGroups.length === 0 && standalone.length === 0 ? (
        // ------- Niveau 1 : aucun groupe ni élément autonome ne correspond au filtre lettre -------
        <EmptyState
          title={t('collection.noResults')}
          subtitle={t('collection.noLetterMatch', { letter })}
          action={<button className="btn-ghost" onClick={() => onResetLetter()}>{t('collection.resetFilter')}</button>}
        />
      ) : isList ? (
        // ------- Niveau 1 : accordéons par groupe + éléments autonomes à plat (vue liste) -------
        <div className="space-y-4">
          {groups.length > 0 && (
            <GroupedItemList type={itemType} groups={filteredGroups} actions={[]} onDetail={openDetailCb} showTitle={settings.showTitle} showYear={settings.showYear} showBadges={settings.showBadges} />
          )}
          {standalone.length > 0 && (
            <ItemList type={itemType} items={standalone} actions={[]} onDetail={openDetailCb} showTitle={settings.showTitle} showYear={settings.showYear} showBadges={settings.showBadges} />
          )}
        </div>
      ) : (
        // ------- Niveau 1 : tuiles par groupe + éléments autonomes à plat (vue grille) -------
        <div className={gridCls}>
          {filteredGroups.map((g) => (
            <GroupCard
              key={g.key}
              variant={itemType}
              name={g.name}
              count={g.items.length}
              coverUrl={g.coverUrl}
              children={g.items}
              artistImage={scope === 'vinyls' ? g.artistImage : undefined}
              seriesImage={scope === 'comics' ? g.seriesImage : undefined}
              parentImage={g.parentImage}
              totalAlbums={scope === 'comics' ? g.totalAlbums : undefined}
              isUnlabeled={g.isUnlabeled}
              view={cardView}
              imageType={settings.imageType}
              showTitle={settings.showTitle}
              onClick={() => onOpenGroup(g.key)}
            />
          ))}
          {standalone.map((item) => (
            <Card key={item.id} {...{ [cardProp]: item }} onClick={() => onDetail(item)} {...cardProps} />
          ))}
        </div>
      )}
    </div>
  )
}

/* ═══════════════════════════════════════════════════════════════════════
   SKELETON DE CHARGEMENT (non destructif) — affiché pendant la résolution des
   partages OU le chargement de la bibliothèque active. Il CONSERVE le layout,
   l'en-tête et la navigation (aucun écran vide / noir transitoire, aucun
   remontage destructif de la route) : une barre d'actions fantôme + une grille
   de tuiles pulsées qui se fondent dans la charte des pages collections.
   ═══════════════════════════════════════════════════════════════════════ */
function SharedLibrarySkeleton() {
  const gridCls = 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4'
  return (
    <div className="space-y-6" aria-busy="true">
      {/* Barre d'actions fantôme (compteur / recherche / vue). */}
      <div className="cb-actions flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 sm:gap-3">
        <span className="h-6 w-24 animate-pulse rounded-md bg-night-700/50" aria-hidden="true" />
        <span className="h-9 w-full sm:w-64 animate-pulse rounded-lg bg-night-700/50" aria-hidden="true" />
        <span className="h-9 w-28 animate-pulse rounded-lg bg-night-700/50" aria-hidden="true" />
      </div>
      {/* Grille de tuiles pulsées (même gabarit que les cartes réelles). */}
      <div className={gridCls}>
        {Array.from({ length: 10 }).map((_, i) => (
          <div key={i} className="animate-pulse rounded-xl border border-night-700/50 bg-night-800/40 p-3">
            <div className="mb-3 aspect-square w-full rounded-lg bg-night-700/50" />
            <div className="mb-2 h-3.5 w-3/4 rounded bg-night-700/60" />
            <div className="h-3 w-1/2 rounded bg-night-700/40" />
          </div>
        ))}
      </div>
    </div>
  )
}
