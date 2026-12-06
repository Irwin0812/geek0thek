/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { api } from '../services/api.js'
import GameCard from '../components/GameCard.jsx'
import GroupCard from '../components/GroupCard.jsx'
import GroupedItemList from '../components/GroupedItemList.jsx'
import { EmptyState } from '../components/VinylCard.jsx'
import ItemDetailModal from '../components/ItemDetailModal.jsx'
import ItemList from '../components/ItemList.jsx'
import ViewToolbar from '../components/ViewToolbar.jsx'
import CollectionSearch from '../components/CollectionSearch.jsx'
import CollectionCounter from '../components/CollectionCounter.jsx'
import AlphabetFilterBar, { letterOf, LEADING_SELECT_ACCENT_CLS } from '../components/AlphabetFilterBar.jsx'
import { groupGamesByParent } from '../components/collection.js'
import { useDisplay, DisplayProvider, DISPLAY_SCOPES } from '../services/display.jsx'
import { PencilIcon, TrashIcon } from '../components/icons.jsx'

/**
 * Collection « Jeux vidéo » :
 *  - vue GRILLE (tuiles GameCard) ou LISTE (lignes ItemList type="game") ;
 *  - recherche instantanée (debounce 200 ms, ?q= côté backend) ;
 *  - barre alphabétique (#, A–Z) + dropdown « Affichage » à GAUCHE
 *    (Tous / Jeux vidéo / Suites) — même modèle que la page Films / Séries ;
 *  - sélection multiple (cases à cocher) + suppression groupée ;
 *  - modale de détail (ItemDetailModal type="game") au clic sur une carte.
 */
export default function Games() {
  /* Scope d'affichage DÉDIÉ jeux vidéo (clé « geek0thek_display_games ») :
     le mode grille/liste et les options de cette page sont totalement
     INDÉPENDANTS de ceux des autres collections. */
  return (
    <DisplayProvider scope={DISPLAY_SCOPES.games}>
      <GamesView />
    </DisplayProvider>
  )
}

// Options de tri (valeur = clé de comparaison, libellé i18n gameForm.sort.*).
const SORT_OPTIONS = [
  { value: 'added-desc', labelKey: 'gameForm.sortAddedDesc' },
  { value: 'title-asc', labelKey: 'gameForm.sortTitleAsc' },
  { value: 'year-desc', labelKey: 'gameForm.sortYearDesc' },
  { value: 'year-asc', labelKey: 'gameForm.sortYearAsc' },
]

function GamesView() {
  const location = useLocation()
  const navigate = useNavigate()
  const { settings } = useDisplay()
  const { t } = useTranslation()

  const [games, setGames] = useState([])
  // Recherche instantanée : restaurée depuis location.state au remontage.
  const [q, setQ] = useState(() => location.state?.q || '')
  // Filtres (valeurs exactes de la collection ; '' = tous).
  // fType : MODE D'AFFICHAGE du dropdown « Affichage » (à gauche de la barre
  // alphabétique) — '' = Tous, 'games' = jeux vidéo autonomes (« Suite… » NON),
  // 'suites' = jeux regroupés en dossier parent (« Suite… » OUI).
  const [fType, setFType] = useState('')
  const [fGenre, setFGenre] = useState('')
  const [fFormat, setFFormat] = useState('')
  const [fCollection, setFCollection] = useState('')
  const [fStatus, setFStatus] = useState('')
  const [fSource, setFSource] = useState('')
  // Filtre alphabétique : lettre active ('A'…'Z', '#' ou null) — appliqué
  // côté client sur le TITRE de la fiche (letterOf), comme les pages BD / Disques.
  const [letter, setLetter] = useState(null)
  // true dès que la PREMIÈRE charge des données est terminée (succès ou échec) :
  // le garde « groupe disparu » ci-dessous ne doit JAMAIS s'exécuter pendant le
  // chargement initial — sinon, au retour d'un formulaire avec openGroup restauré
  // (dossier parent en cours de visualisation), la liste vide transitoire ferait
  // basculer la page vers la vue générale AVANT l'arrivée des données.
  const [hasLoaded, setHasLoaded] = useState(false)
  // Clé du DOSSIER PARENT ouvert au niveau 2, null pour la vue principale (niveau 1).
  const [openGroup, setOpenGroup] = useState(() => location.state?.openGroup || null)
  // Tri (défaut : plus récents d'abord).
  const [sortBy, setSortBy] = useState('added-desc')
  const [loadError, setLoadError] = useState('')
  const [detailGame, setDetailGame] = useState(null)
  const [confirmDelete, setConfirmDelete] = useState(null)
  // Toast structural { key, params } → traduit en langue courante via t().
  const [toast, setToast] = useState(null)

  useEffect(() => {
    if (location.state?.toastKey) {
      setToast({ key: location.state.toastKey, params: location.state.title ? { title: location.state.title } : null })
      const timer = setTimeout(() => setToast(null), 4000)
      return () => clearTimeout(timer)
    }
  }, [location.state])

  const load = useCallback(async () => {
    setLoadError('')
    try {
      const { games: data } = await api.games.mine(q)
      setGames(data)
    } catch (err) {
      setLoadError(err.message)
    } finally {
      // Fin de la première charge : le garde « groupe disparu » peut s'activer.
      setHasLoaded(true)
    }
  }, [q])

  // Recherche instantanée : debounce 200 ms (même contrat que « Mes BD »).
  useEffect(() => {
    const timer = setTimeout(() => load(), 200)
    return () => clearTimeout(timer)
  }, [load])

  // Filtres + tri appliqués (la recherche ?q= est déjà filtrée côté backend).
  // Le filtre alphabétique porte sur le TITRE de la fiche (letterOf, accents
  // normalisés) — MÊME convention que les pages BD / Disques. La barre
  // alphabétique est calculée sur `filtered` (tous filtres SAUF la lettre) :
  // le dropdown « Affichage » décale donc aussi les lettres disponibles.
  // MODES D'AFFICHAGE du dropdown (fType) — même sémantique que le
  // regroupement groupGamesByParent ci-dessous :
  //   ''       = Tous : dossiers parents (« Suite… » OUI) + jeux vidéo
  //              autonomes (« Suite… » NON), comme aujourd'hui ;
  //   'games'  = Jeux vidéo : UNIQUEMENT les jeux autonomes non regroupés en
  //              dossier parent (« Suite… » NON) ;
  //   'suites' = Suites : UNIQUEMENT les jeux regroupés en dossier parent
  //              (« Suite… » OUI).
  const filtered = useMemo(() => {
    let list = games.filter(
      (g) =>
        (!fType ||
          (fType === 'games' && !g.isSuite) ||
          (fType === 'suites' && g.isSuite)) &&
        (!fGenre || g.genre === fGenre) &&
        (!fFormat || g.format === fFormat) &&
        (!fCollection || g.collection === fCollection) &&
        (!fStatus || g.status === fStatus) &&
        (!fSource || g.source === fSource)
    )
    const byTitle = (a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'fr')
    const byYear = (a, b) => Number(b.releaseYear || 0) - Number(a.releaseYear || 0)
    const byAdded = (a, b) =>
      String(b.addedDate || '').localeCompare(String(a.addedDate || '')) ||
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    switch (sortBy) {
      case 'title-asc': list = [...list].sort(byTitle); break
      case 'year-desc': list = [...list].sort((a, b) => byYear(a, b) || byAdded(a, b)); break
      case 'year-asc': list = [...list].sort((a, b) => -byYear(a, b) || byAdded(a, b)); break
      default: list = [...list].sort(byAdded)
    }
    return list
  }, [games, fType, fGenre, fFormat, fCollection, fStatus, fSource, sortBy])

  // ------- REGROUPEMENT PARENT / ENFANT (dossier parent) — même modèle que
  //   « Mes BD » (séries), « Mes Disques » (artistes) et « Mes Films / Séries » :
  //   niveau 1 = une tuile par DOSSIER PARENT, niveau 2 = les jeux de ce dossier. -------
  // Groupes calculés sur `filtered` (recherche + filtres plateforme/genre/…). Les
  // jeux « Suite… » OUI sont regroupés sous leur parentName ; les jeux autonomes
  // (« Suite… » NON) ne forment PLUS de dossier : ils restent à plat, affichés
  // directement au niveau racine (pas de tuile « Hors dossier »).
  const { groups, standalone } = useMemo(() => groupGamesByParent(filtered), [filtered])
  // Dossier ouvert au niveau 2 (null = vue principale niveau 1).
  const currentGroup = openGroup ? groups.find((g) => g.key === openGroup) : null
  useEffect(() => {
    // hasLoaded : jamais de bascule pendant le chargement initial (cf. ci-dessus).
    if (hasLoaded && openGroup && !groups.some((g) => g.key === openGroup)) setOpenGroup(null)
  }, [groups, openGroup, hasLoaded])
  // Filtre alphabétique (#, A–Z) : dossiers dont la lettre du NOM correspond à
  // `letter` (accents normalisés). null = tous les dossiers. Les jeux autonomes
  // sont filtrés sur leur TITRE (même convention que la recherche).
  const filteredGroups = useMemo(
    () => (letter ? groups.filter((g) => letterOf(g.name) === letter) : groups),
    [groups, letter]
  )
  const standaloneItems = useMemo(
    () => (letter ? standalone.filter((g) => letterOf(g.title) === letter) : standalone),
    [standalone, letter]
  )

  // « Vignettes » (OPTIONS D'AFFICHAGE → TYPE D'IMAGE) : sélectionnable UNIQUEMENT
  // si la bibliothèque contient au moins un dossier parent / regroupement NON
  // VIDE (dossier avec ≥ 1 jeu) — sinon l'option est grisée/désactivée et repliée
  // proprement sur « Principal » (cf. ViewToolbar).
  const hasParentGroups = useMemo(
    () => groups.some((g) => Array.isArray(g.items) && g.items.length > 0),
    [groups]
  )

  // Éléments AFFICHÉS selon le mode courant :
  //   - recherche en cours (q)      -> liste à plat de tous les résultats ;
  //   - dossier ouvert (niveau 2)   -> les jeux de ce dossier ;
  //   - vue principale (niveau 1)   -> l'union des dossiers filtrés + les jeux
  //     autonomes affichés directement au niveau racine.
  const visible = useMemo(() => {
    if (q) return filtered
    if (currentGroup) return currentGroup.items
    return [...filteredGroups.flatMap((g) => g.items), ...standaloneItems]
  }, [q, filtered, currentGroup, filteredGroups, standaloneItems])

  const hasFilters = Boolean(fType || fGenre || fFormat || fCollection || fStatus || fSource || letter)
  const resetFilters = () => {
    setFType(''); setFGenre(''); setFFormat(''); setFCollection('')
    setFStatus(''); setFSource(''); setLetter(null)
  }

  const removeOne = async (game) => {
    try {
      await api.games.remove(game.id)
      setConfirmDelete(null)
      setToast({ key: 'common.retiredGame', params: { title: game.title } })
      setTimeout(() => setToast(null), 3500)
      load()
    } catch (err) {
      alert(err.message)
    }
  }

  // Sous-état de VUE courant (recherche + filtres + tri + dossier ouvert) :
  // transmis au formulaire via location.state.from pour un retour PRÉCIS à la
  // même vue après enregistrement ou annulation. Porté par une REF (toujours à
  // jour) afin que les callbacks STABILISÉS lisent la vue du moment au clic.
  const viewRef = useRef({ q, openGroup, letter, filters: { fType, fGenre, fFormat, fCollection, fStatus, fSource }, sortBy })
  viewRef.current = { q, openGroup, letter, filters: { fType, fGenre, fFormat, fCollection, fStatus, fSource }, sortBy }

  const goEdit = useCallback((game) => {
    setDetailGame(null)
    navigate(`/jeux-video/${game.id}`, { state: { from: { path: '/jeux-video', view: viewRef.current } } })
  }, [navigate])

  /** Pré-remplit le formulaire de création avec le DOSSIER PARENT du groupe :
      « Suite… » OUI + nom du dossier. Retourne à la vue principale (niveau 1). */
  const addForGroup = useCallback((group) => {
    if (!group || group.isUnlabeled) return
    const params = new URLSearchParams({ prefill: '1', parentName: group.name })
    setOpenGroup(null)
    navigate(`/jeux-video/nouveau?${params.toString()}`, { state: { from: { path: '/jeux-video', view: viewRef.current } } })
  }, [navigate])

  // ------- Vue pilotée par les préférences d'affichage (grille / liste) -------
  const isList = settings.view === 'list'
  const cardView = settings.jukebox ? 'jukebox' : 'card'
  // ⚙ OPTIMISATION LISTE/GRILLE : props STABILISÉES (useMemo / useCallback)
  // pour que le React.memo des lignes et des cartes fonctionne.
  const listActions = useMemo(
    () => [
      { value: 'edit', label: t('common.edit'), icon: <PencilIcon size={15} /> },
      { value: 'remove', label: t('common.delete'), icon: <TrashIcon size={15} />, danger: true },
    ],
    [t]
  )
  const onAction = useCallback(
    (value, g) => (value === 'edit' ? goEdit(g) : setConfirmDelete(g)),
    [goEdit]
  )
  const openDetail = useCallback((g) => setDetailGame(g), [])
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

  // Modale de suppression : fragments traduits (titre isolé dans [1] pour
  // `<span>` en gras) ; la jaquette locale n'est mentionnée que si /uploads/.
  const gameDeleteParts = confirmDelete
    ? t('collection.deleteGameBodyParts', {
        title: confirmDelete.title,
        developer: confirmDelete.developer ? String(confirmDelete.developer) : '',
        returnObjects: true,
      }) || []
    : []
  const gameDeleteHasLocalCover = confirmDelete
    ? String(confirmDelete.coverUrl || '').startsWith('/uploads/')
    : false

  const gridActions = (g) => (
    <div className="flex min-w-0 gap-2">
      <button className="btn-ghost min-w-0 flex-1 !py-1.5" onClick={() => goEdit(g)}>{t('common.edit')}</button>
      <button
        className="btn-danger shrink-0 !py-1.5"
        onClick={() => setConfirmDelete(g)}
        disabled={confirmDelete?.id === g.id}
      >
        {t('common.delete')}
      </button>
    </div>
  )

  return (
    // `lib-coll` : ancre CSS du thème « Médiathèque » (src/themes/library.css,
    // bloc « PAGES DE COLLECTIONS ») — harmonise grilles / listes / boutons
    // d'action de cette page à la charte chaude. Inerte sous les autres thèmes.
    <div className="lib-coll max-w-7xl mx-auto px-4 py-8 space-y-6">
      <header className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          {/* Nomenclature officielle (i18n navbar.myGames) : « Mes Jeux vidéo ». */}
          <h1 className="cb-page-title text-2xl md:text-3xl font-extrabold text-white">{t('navbar.myGames')}</h1>
        </div>
        {/* Barre d'actions : recherche → vue → ajout, hauteurs uniformes (h-12). */}
        <div className="cb-actions flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 sm:gap-3">
          <CollectionCounter type="games" items={visible.length} />
          <CollectionSearch value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('collection.searchGamesPlaceholder')} />
          {/* dataReady : tant que la première charge n'est pas terminée, le repli
              « Vignettes → Principal » est suspendu (cf. ViewToolbar) — la
              préférence sauvegardée n'est jamais écrasée par la liste vide
              transitoire du chargement initial. */}
          <ViewToolbar hasParentGroups={hasParentGroups} dataReady={hasLoaded} />
          <button type="button" className="btn-primary !h-12" onClick={() => navigate('/jeux-video/nouveau', { state: { from: { path: '/jeux-video', view: viewRef.current } } })}>{t('dashboard.addGame')}</button>
        </div>
      </header>

      {/* Barre de filtre alphabétique (#, A–Z) + dropdown « Affichage » à GAUCHE
          (Tous / Jeux vidéo / Suites) — MÊME modèle que la page Films / Séries.
          Le <select> est DÉMARCÉ visuellement du reste de la barre (bordure 2px
          accentuée + fond teinté aux couleurs du thème actif, cf.
          LEADING_SELECT_ACCENT_CLS) sans changer sa hauteur ni son alignement.
          Visible UNIQUEMENT sur la vue principale (niveau 1) hors recherche : le
          dropdown décale les lettres vers la droite et filtre la liste ; les
          lettres portent sur le NOM du DOSSIER PARENT (niveau 1). */}
      {!q && !currentGroup && games.length > 0 && (
        <AlphabetFilterBar
          labels={[...groups.map((g) => g.name), ...standalone.map((g) => g.title)]}
          value={letter}
          onChange={setLetter}
          leading={
            <select
              className={LEADING_SELECT_ACCENT_CLS}
              value={fType}
              onChange={(e) => setFType(e.target.value)}
              aria-label={t('gameForm.viewModeField')}
            >
              <option value="" disabled>{t('gameForm.viewModeHeader')}</option>
              <option value="">{t('gameForm.viewAll')}</option>
              <option value="games">{t('gameForm.viewGames')}</option>
              <option value="suites">{t('gameForm.viewSuites')}</option>
            </select>
          }
        />
      )}

      {toast && (
        <p className="text-sm text-amber-800 bg-amber-100 border border-amber-500/30 rounded-lg px-3 py-2">
          {t(toast.key, toast.params ?? {})}
        </p>
      )}

      {loadError ? (
        <p className="text-sm text-rose-600">{loadError}</p>
      ) : games.length === 0 ? (
        // ------- Collection vide (aucun jeu en base) -------
        <div className="grid grid-cols-1 gap-4">
          <EmptyState
            title={t('collection.emptyGameTitle')}
            subtitle={t('collection.emptyGameSubtitle')}
            action={
              <button type="button" className="btn-primary" onClick={() => navigate('/jeux-video/nouveau', { state: { from: { path: '/jeux-video', view: viewRef.current } } })}>{t('dashboard.addGame')}</button>
            }
          />
        </div>
      ) : q && visible.length === 0 ? (
        // ------- Recherche / filtres sans résultat -------
        <div className="grid grid-cols-1 gap-4">
          <EmptyState
            title={t('collection.noResults')}
            subtitle={t('collection.noGameMatch', { q: q || '…' })}
            action={<button className="btn-ghost" onClick={() => { setQ(''); resetFilters() }}>{t('collection.resetSearch')}</button>}
          />
        </div>
      ) : q ? (
        // ------- Recherche en cours : liste à plat de tous les résultats -------
        isList ? (
          <ItemList
            type="game"
            items={visible}
            actions={listActions}
            onAction={onAction}
            onDetail={openDetail}
            showTitle={settings.showTitle}
            showYear={settings.showYear}
            showBadges={settings.showBadges}
          />
        ) : (
          <div className={gridCls}>
            {visible.map((g) => (
              <GameCard key={g.id} game={g} onClick={() => setDetailGame(g)} actions={gridActions(g)} {...cardProps} />
            ))}
          </div>
        )
      ) : currentGroup ? (
        // ------- Niveau 2 : jeux du DOSSIER PARENT ouvert -------
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button className="btn-ghost btn-back-glow" onClick={() => setOpenGroup(null)}>{t('collection.allParents')}</button>
              <div>
                {/* Nom du dossier parent + compteur de jeux. */}
                <h2 className="cb-group-title text-xl font-extrabold text-white" title={currentGroup.name}>
                  {currentGroup.name}
                </h2>
                <p className="text-sm text-slate-400">
                  {t('collection.gamesCount', { count: currentGroup.items.length })}
                </p>
              </div>
            </div>
            {/* « + Ajouter dans ce dossier » : pré-remplit le formulaire avec le
                nom du dossier parent (« Suite… » OUI). */}
            {!currentGroup.isUnlabeled && (
              <button className="btn-ghost" onClick={() => addForGroup(currentGroup)}>
                {t('collection.addInParent')}
              </button>
            )}
          </div>

          {currentGroup.items.length === 0 ? (
            <div className="grid grid-cols-1 gap-4">
              <EmptyState
                title={t('collection.emptyParentTitle')}
                subtitle={t('collection.emptyGameParentSubtitle', { name: currentGroup.name })}
                action={
                  !currentGroup.isUnlabeled ? (
                    <button className="btn-primary" onClick={() => addForGroup(currentGroup)}>
                      {t('collection.addInParent')}
                    </button>
                  ) : null
                }
              />
            </div>
          ) : isList ? (
            <ItemList
              type="game"
              items={currentGroup.items}
              actions={listActions}
              onAction={onAction}
              onDetail={openDetail}
              showTitle={settings.showTitle}
              showYear={settings.showYear}
              showBadges={settings.showBadges}
            />
          ) : (
            <div className={gridCls}>
              {currentGroup.items.map((g) => (
                <GameCard key={g.id} game={g} onClick={() => setDetailGame(g)} actions={gridActions(g)} {...cardProps} />
              ))}
            </div>
          )}
        </div>
      ) : filteredGroups.length === 0 && standaloneItems.length === 0 ? (
        // ------- Niveau 1 : aucun dossier ni jeu autonome ne correspond au filtre lettre -------
        <div className="grid grid-cols-1 gap-4">
          <EmptyState
            title={t('collection.noResults')}
            subtitle={letter ? t('collection.noLetterMatch', { letter }) : t('collection.noGameMatch', { q: '…' })}
            action={<button className="btn-ghost" onClick={() => { setQ(''); resetFilters() }}>{t('collection.resetFilter')}</button>}
          />
        </div>
      ) : isList ? (
        // ------- Niveau 1 : accordéons par DOSSIER PARENT + jeux autonomes à plat (vue liste) -------
        <div className="space-y-4">
          <GroupedItemList
            type="game"
            groups={filteredGroups}
            actions={listActions}
            onAction={onAction}
            onDetail={openDetail}
            showTitle={settings.showTitle}
            showYear={settings.showYear}
            showBadges={settings.showBadges}
          />
          {standaloneItems.length > 0 && (
            <ItemList
              type="game"
              items={standaloneItems}
              actions={listActions}
              onAction={onAction}
              onDetail={openDetail}
              showTitle={settings.showTitle}
              showYear={settings.showYear}
              showBadges={settings.showBadges}
            />
          )}
        </div>
      ) : (
        // ------- Niveau 1 : tuiles par DOSSIER PARENT + jeux autonomes à plat (vue grille) -------
        <div className={gridCls}>
          {filteredGroups.map((g) => (
            <GroupCard
              key={g.key}
              variant="game"
              name={g.name}
              count={g.items.length}
              coverUrl={g.coverUrl}
              // Éléments du dossier (jeux) : alimente le collage « Vignettes »
              // (max 4 jaquettes tirées au hasard, grille 2×2).
              children={g.items}
              parentImage={g.parentImage}
              isUnlabeled={g.isUnlabeled}
              view={cardView}
              imageType={settings.imageType}
              showTitle={settings.showTitle}
              onClick={() => setOpenGroup(g.key)}
            />
          ))}
          {standaloneItems.map((g) => (
            <GameCard key={g.id} game={g} onClick={() => setDetailGame(g)} actions={gridActions(g)} {...cardProps} />
          ))}
        </div>
      )}

      <ItemDetailModal
        type="game"
        item={detailGame}
        onClose={() => setDetailGame(null)}
        onEdit={(g) => { setDetailGame(null); goEdit(g) }}
      />

      {confirmDelete && (
        <div className="fixed inset-0 z-50 grid place-items-center p-4 bg-slate-900/40 backdrop-blur-sm">
          {/* role=dialog + aria-modal : semantic modal + hook du liseré tricolore
              du thème Comic Books ([data-theme='comic-books'] .card[role=dialog]). */}
          <div role="dialog" aria-modal="true" className="card w-full max-w-md p-6">
            <h2 className="text-lg font-bold text-white text-center">{t('collection.deleteGameTitle')}</h2>
            <p className="mt-2 text-sm text-slate-400">
              {gameDeleteParts[0]}<span className="font-semibold text-white">{gameDeleteParts[1]}</span>{gameDeleteParts[2] || ''}{confirmDelete.developer ? (gameDeleteParts[3] || '') : ''}{gameDeleteHasLocalCover ? (gameDeleteParts[4] || '') : ''}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button className="btn-ghost" onClick={() => setConfirmDelete(null)}>{t('common.cancel')}</button>
              <button
                className="btn-danger"
                disabled={confirmDelete.deleting}
                onClick={() => removeOne(confirmDelete)}
              >
                {t('common.confirmDelete')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
