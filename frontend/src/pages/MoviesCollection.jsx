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
import MovieCard from '../components/MovieCard.jsx'
import GroupCard from '../components/GroupCard.jsx'
import GroupedItemList from '../components/GroupedItemList.jsx'
import { EmptyState } from '../components/VinylCard.jsx'
import ItemDetailModal from '../components/ItemDetailModal.jsx'
import ItemList from '../components/ItemList.jsx'
import ViewToolbar from '../components/ViewToolbar.jsx'
import CollectionSearch from '../components/CollectionSearch.jsx'
import CollectionCounter from '../components/CollectionCounter.jsx'
import AlphabetFilterBar, { letterOf, LEADING_SELECT_ACCENT_CLS } from '../components/AlphabetFilterBar.jsx'
import { groupMoviesByParent } from '../components/collection.js'
import { useDisplay, DisplayProvider, DISPLAY_SCOPES } from '../services/display.jsx'
import { PencilIcon, TrashIcon } from '../components/icons.jsx'

/**
 * Bibliothèque « Films / Séries » (collection Médiathèques) :
 *  - vue GRILLE (tuiles MovieCard, affiche portrait 2:3) ou LISTE
 *    (lignes ItemList type="movie") ;
 *  - recherche instantanée (debounce 200 ms, ?q= côté backend) ;
 *  - barre alphabétique (#, A–Z) + filtre principal « Type d'entrée »
 *    (Tous / Films / Filmologies / Séries) — même modèle que les pages BD / Disques ;
 *  - sélection multiple (cases à cocher) + suppression groupée ;
 *  - modale de détail (ItemDetailModal type="movie") au clic sur une carte.
 */
export default function MoviesCollection() {
  /* Scope d'affichage DÉDIÉ films / séries (clé « geek0thek_display_movies ») :
     le mode grille/liste et les options de cette page sont totalement
     INDÉPENDANTS de ceux des autres collections. */
  return (
    <DisplayProvider scope={DISPLAY_SCOPES.movies}>
      <MoviesView />
    </DisplayProvider>
  )
}

// Options de tri (valeur = clé de comparaison, libellé i18n movieForm.sort.*).
const SORT_OPTIONS = [
  { value: 'added-desc', labelKey: 'movieForm.sortAddedDesc' },
  { value: 'title-asc', labelKey: 'movieForm.sortTitleAsc' },
  { value: 'year-desc', labelKey: 'movieForm.sortYearDesc' },
  { value: 'year-asc', labelKey: 'movieForm.sortYearAsc' },
]

function MoviesView() {
  const location = useLocation()
  const navigate = useNavigate()
  const { settings } = useDisplay()
  const { t } = useTranslation()

  const [movies, setMovies] = useState([])
  // true dès que la PREMIÈRE charge des données est terminée (succès ou échec) :
  // le garde « groupe disparu » ci-dessous ne doit JAMAIS s'exécuter pendant le
  // chargement initial — sinon, au retour d'un formulaire avec openGroup restauré
  // (dossier parent en cours de visualisation), la liste vide transitoire ferait
  // basculer la page vers la vue générale AVANT l'arrivée des données.
  const [hasLoaded, setHasLoaded] = useState(false)
  // Recherche instantanée : restaurée depuis location.state au remontage.
  const [q, setQ] = useState(() => location.state?.q || '')
  // Filtres (valeurs exactes de la collection ; '' = tous).
  // fType : MODE D'AFFICHAGE du dropdown « Affichage » (à gauche de la barre
  // alphabétique) — '' = Tous, 'movies' = Films autonomes, 'filmologies' =
  // dossiers de collections de films, 'series' = dossiers de séries.
  const [fType, setFType] = useState('')
  const [fGenre, setFGenre] = useState('')
  const [fFormat, setFFormat] = useState('')
  const [fCollection, setFCollection] = useState('')
  const [fStatus, setFStatus] = useState('')
  const [fSource, setFSource] = useState('')
  // Filtre alphabétique : lettre active ('A'…'Z', '#' ou null) — appliqué
  // côté client sur le TITRE de la fiche (letterOf), comme les pages BD / Disques.
  const [letter, setLetter] = useState(null)
  // Clé du DOSSIER PARENT ouvert au niveau 2, null pour la vue principale (niveau 1).
  const [openGroup, setOpenGroup] = useState(() => location.state?.openGroup || null)
  // Tri (défaut : plus récents d'abord).
  const [sortBy, setSortBy] = useState('added-desc')
  const [loadError, setLoadError] = useState('')
  const [detailMovie, setDetailMovie] = useState(null)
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
      const { movies: data } = await api.movies.mine(q)
      setMovies(data)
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
  // regroupement groupMoviesByParent ci-dessous :
  //   ''           = Tous : dossiers de séries + dossiers de collections de
  //                  films (filmologies) + films uniques, comme aujourd'hui ;
  //   'movies'     = Films : UNIQUEMENT les films uniques non regroupés en
  //                  collection (« Suite… » NON — ex. Interstellar) ;
  //   'filmologies'= Filmologies : UNIQUEMENT les films regroupés en dossier
  //                  de collection (« Suite… » OUI — ex. stttt) ;
  //   'series'     = Séries : UNIQUEMENT les dossiers de séries (ex. CHiPs,
  //                  Magnum P.I.).
  const filtered = useMemo(() => {
    let list = movies.filter(
      (m) =>
        (!fType ||
          (fType === 'movies' && m.entryType === 'movie' && !m.isSuite) ||
          (fType === 'filmologies' && m.entryType === 'movie' && m.isSuite) ||
          (fType === 'series' && m.entryType === 'series')) &&
        (!fGenre || m.genre === fGenre) &&
        (!fFormat || m.format === fFormat) &&
        (!fCollection || m.collection === fCollection) &&
        (!fStatus || m.status === fStatus) &&
        (!fSource || m.source === fSource)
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
  }, [movies, fType, fGenre, fFormat, fCollection, fStatus, fSource, sortBy])

  // ------- REGROUPEMENT PARENT / ENFANT (dossier parent) — même modèle que
  //   « Mes BD » (séries) et « Mes Disques » (artistes) : niveau 1 = une tuile
  //   par DOSSIER PARENT, niveau 2 = les films/séries de ce dossier. -------
  // Groupes calculés sur `filtered` (recherche + filtres type/genre/…). Les
  // séries sont TOUJOURS regroupées (dossier = titre) ; les films « Suite… » OUI
  // sous leur parentName ; les films autonomes (« Suite… » NON) ne forment PLUS
  // de dossier : ils restent à plat, affichés directement au niveau racine.
  const { groups, standalone } = useMemo(() => groupMoviesByParent(filtered), [filtered])
  // Dossier ouvert au niveau 2 (null = vue principale niveau 1).
  const currentGroup = openGroup ? groups.find((g) => g.key === openGroup) : null
  useEffect(() => {
    // hasLoaded : jamais de bascule pendant le chargement initial (cf. ci-dessus).
    if (hasLoaded && openGroup && !groups.some((g) => g.key === openGroup)) setOpenGroup(null)
  }, [groups, openGroup, hasLoaded])
  // Filtre alphabétique (#, A–Z) : dossiers dont la lettre du NOM correspond à
  // `letter` (accents normalisés). null = tous les dossiers. Les films autonomes
  // sont filtrés sur leur TITRE (même convention que la recherche).
  const filteredGroups = useMemo(
    () => (letter ? groups.filter((g) => letterOf(g.name) === letter) : groups),
    [groups, letter]
  )
  const standaloneItems = useMemo(
    () => (letter ? standalone.filter((m) => letterOf(m.title) === letter) : standalone),
    [standalone, letter]
  )

  // « Vignettes » (OPTIONS D'AFFICHAGE → TYPE D'IMAGE) : sélectionnable UNIQUEMENT
  // si la bibliothèque contient au moins un dossier parent / regroupement NON
  // VIDE (dossier avec ≥ 1 film/série) — sinon l'option est grisée/désactivée et
  // repliée proprement sur « Principal » (cf. ViewToolbar).
  const hasParentGroups = useMemo(
    () => groups.some((g) => Array.isArray(g.items) && g.items.length > 0),
    [groups]
  )

  // Éléments AFFICHÉS selon le mode courant :
  //   - recherche en cours (q)      -> liste à plat de tous les résultats ;
  //   - dossier ouvert (niveau 2)   -> les films/séries de ce dossier ;
  //   - vue principale (niveau 1)   -> l'union des dossiers filtrés + les films
  //     autonomes affichés directement au niveau racine.
  const displayedItems = useMemo(() => {
    if (q) return filtered
    if (currentGroup) return currentGroup.items
    return [...filteredGroups.flatMap((g) => g.items), ...standaloneItems]
  }, [q, filtered, currentGroup, filteredGroups, standaloneItems])

  // Décompte par SOUS-TYPE (films / séries) pour le badge de l'en-tête :
  // calculé sur `displayedItems` (recherche + filtres + lettre + dossier).
  const typeCounts = useMemo(
    () => ({
      films: displayedItems.filter((m) => m.entryType === 'movie').length,
      series: displayedItems.filter((m) => m.entryType === 'series').length,
    }),
    [displayedItems]
  )

  const hasFilters = Boolean(fType || fGenre || fFormat || fCollection || fStatus || fSource || letter)
  const resetFilters = () => {
    setFType(''); setFGenre(''); setFFormat(''); setFCollection('')
    setFStatus(''); setFSource(''); setLetter(null)
  }

  const removeOne = async (movie) => {
    try {
      await api.movies.remove(movie.id)
      setConfirmDelete(null)
      setToast({ key: 'common.retiredMovie', params: { title: movie.title } })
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

  const goEdit = useCallback((movie) => {
    setDetailMovie(null)
    navigate(`/films-series/${movie.id}`, { state: { from: { path: '/films-series', view: viewRef.current } } })
  }, [navigate])

  /** Pré-remplit le formulaire de création avec le DOSSIER PARENT du groupe :
      « Suite… » OUI + nom du dossier (films) ; les séries sont regroupées
      automatiquement sous leur titre. Retourne à la vue principale (niveau 1). */
  const addForGroup = useCallback((group) => {
    if (!group || group.isUnlabeled) return
    const params = new URLSearchParams({ prefill: '1', parentName: group.name })
    setOpenGroup(null)
    navigate(`/films-series/nouveau?${params.toString()}`, { state: { from: { path: '/films-series', view: viewRef.current } } })
  }, [navigate])

  // ------- Vue pilotée par les préférences d'affichage (grille / liste) -------
  const isList = settings.view === 'list'
  // Mode « carte à jouer » (settings.jukebox) : même rendu que BD / Disques —
  // encadrement doré accentué + métadonnées superposées, appliqué aux entités
  // solo (MovieCard) ET aux tuiles de dossiers parents (GroupCard).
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
    (value, m) => (value === 'edit' ? goEdit(m) : setConfirmDelete(m)),
    [goEdit]
  )
  const openDetail = useCallback((m) => setDetailMovie(m), [])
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
  // `<span>` en gras) ; l'affiche locale n'est mentionnée que si /uploads/.
  const movieDeleteParts = confirmDelete
    ? t('collection.deleteMovieBodyParts', {
        title: confirmDelete.title,
        directorOrCreator: confirmDelete.directorOrCreator ? String(confirmDelete.directorOrCreator) : '',
        returnObjects: true,
      }) || []
    : []
  const movieDeleteHasLocalCover = confirmDelete
    ? String(confirmDelete.coverUrl || '').startsWith('/uploads/')
    : false

  const gridActions = (m) => (
    <div className="flex min-w-0 gap-2">
      <button className="btn-ghost min-w-0 flex-1 !py-1.5" onClick={() => goEdit(m)}>{t('common.edit')}</button>
      <button
        className="btn-danger shrink-0 !py-1.5"
        onClick={() => setConfirmDelete(m)}
        disabled={confirmDelete?.id === m.id}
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
          {/* Nomenclature officielle (i18n navbar.myMovies) : « Mes Films / Séries ». */}
          <h1 className="cb-page-title text-2xl md:text-3xl font-extrabold text-white">{t('navbar.myMovies')}</h1>
        </div>
        {/* Barre d'actions : compteur → recherche → vue → ajout, hauteurs uniformes (h-12). */}
        <div className="cb-actions flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 sm:gap-3">
          <CollectionCounter type="movies" items={displayedItems.length} counts={typeCounts} />
          <CollectionSearch value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('collection.searchMoviesPlaceholder')} />
          {/* dataReady : tant que la première charge n'est pas terminée, le repli
              « Vignettes → Principal » est suspendu (cf. ViewToolbar) — la
              préférence sauvegardée n'est jamais écrasée par la liste vide
              transitoire du chargement initial. */}
          <ViewToolbar hasParentGroups={hasParentGroups} dataReady={hasLoaded} />
          <button type="button" className="btn-primary !h-12" onClick={() => navigate('/films-series/nouveau', { state: { from: { path: '/films-series', view: viewRef.current } } })}>{t('dashboard.addMovie')}</button>
        </div>
      </header>

      {/* Barre de filtre alphabétique (#, A–Z) + dropdown « Affichage » à GAUCHE
          (Tous / Films / Filmologies / Séries) — MÊME modèle que les pages BD /
          Disques. Le <select> est DÉMARCÉ visuellement du reste de la barre
          (bordure 2px accentuée + fond teinté aux couleurs du thème actif, cf.
          LEADING_SELECT_ACCENT_CLS) sans changer sa hauteur ni son alignement.
          Visible UNIQUEMENT sur la vue principale (niveau 1) hors recherche : le
          dropdown décale les lettres vers la droite et filtre la liste ; les lettres
          portent sur le NOM du DOSSIER PARENT (niveau 1). */}
      {!q && !currentGroup && movies.length > 0 && (
        <AlphabetFilterBar
          labels={[...groups.map((g) => g.name), ...standalone.map((m) => m.title)]}
          value={letter}
          onChange={setLetter}
          leading={
            <select
              className={LEADING_SELECT_ACCENT_CLS}
              value={fType}
              onChange={(e) => setFType(e.target.value)}
              aria-label={t('movieForm.viewModeField')}
            >
              <option value="" disabled>{t('movieForm.viewModeHeader')}</option>
              <option value="">{t('movieForm.viewAll')}</option>
              <option value="movies">{t('movieForm.viewMovies')}</option>
              <option value="filmologies">{t('movieForm.viewFilmologies')}</option>
              <option value="series">{t('movieForm.viewSeries')}</option>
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
      ) : movies.length === 0 ? (
        // ------- Collection vide (aucun film / aucune série en base) -------
        <div className="grid grid-cols-1 gap-4">
          <EmptyState
            title={t('collection.emptyMovieTitle')}
            subtitle={t('collection.emptyMovieSubtitle')}
            action={
              <button type="button" className="btn-primary" onClick={() => navigate('/films-series/nouveau', { state: { from: { path: '/films-series', view: viewRef.current } } })}>{t('dashboard.addMovie')}</button>
            }
          />
        </div>
      ) : q ? (
        // ------- Recherche en cours : liste à plat de tous les résultats -------
        isList ? (
          <ItemList
            type="movie"
            items={filtered}
            actions={listActions}
            onAction={onAction}
            onDetail={openDetail}
            showTitle={settings.showTitle}
            showYear={settings.showYear}
            showBadges={settings.showBadges}
          />
        ) : (
          <div className={gridCls}>
            {filtered.map((m) => (
              <MovieCard key={m.id} movie={m} onClick={() => setDetailMovie(m)} actions={gridActions(m)} {...cardProps} />
            ))}
          </div>
        )
      ) : currentGroup ? (
        // ------- Niveau 2 : films / séries du DOSSIER PARENT ouvert -------
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button className="btn-ghost btn-back-glow" onClick={() => setOpenGroup(null)}>{t('collection.allParents')}</button>
              <div>
                {/* Nom du dossier parent + compteur films/séries. */}
                <h2 className="cb-group-title text-xl font-extrabold text-white" title={currentGroup.name}>
                  {currentGroup.name}
                </h2>
                <p className="text-sm text-slate-400">
                  {currentGroup.hasSeries
                    ? t('collection.episodesCount', { count: currentGroup.episodeCount ?? currentGroup.items.length })
                    : t('collection.filmsCount', { count: currentGroup.items.length })}
                </p>
              </div>
            </div>
            {/* « + Ajouter dans ce dossier » : pré-remplit le formulaire avec le
                nom du dossier parent (films « Suite… » OUI / séries auto). */}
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
                subtitle={t('collection.emptyParentSubtitle', { name: currentGroup.name })}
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
              type="movie"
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
              {currentGroup.items.map((m) => (
                <MovieCard key={m.id} movie={m} onClick={() => setDetailMovie(m)} actions={gridActions(m)} {...cardProps} />
              ))}
            </div>
          )}
        </div>
      ) : filteredGroups.length === 0 && standaloneItems.length === 0 ? (
        // ------- Niveau 1 : aucun dossier ni film autonome ne correspond au filtre lettre -------
        <div className="grid grid-cols-1 gap-4">
          <EmptyState
            title={t('collection.noResults')}
            subtitle={t('collection.noLetterMatch', { letter })}
            action={<button className="btn-ghost" onClick={() => setLetter(null)}>{t('collection.resetFilter')}</button>}
          />
        </div>
      ) : isList ? (
        // ------- Niveau 1 : accordéons par DOSSIER PARENT + films autonomes à plat -------
        <div className="space-y-4">
          <GroupedItemList
            type="movie"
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
              type="movie"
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
        // ------- Niveau 1 : tuiles par DOSSIER PARENT + films autonomes à plat -------
        <div className={gridCls}>
          {filteredGroups.map((g) => (
            <GroupCard
              key={g.key}
              variant="movie"
              name={g.name}
              count={g.items.length}
              coverUrl={g.coverUrl}
              // Éléments du dossier (films / épisodes) : alimente le collage
              // « Vignettes » (max 4 affiches tirées au hasard, grille 2×2).
              children={g.items}
              parentImage={g.parentImage}
              hasSeries={g.hasSeries}
              episodeCount={g.episodeCount}
              view={cardView}
              imageType={settings.imageType}
              showTitle={settings.showTitle}
              onClick={() => setOpenGroup(g.key)}
            />
          ))}
          {standaloneItems.map((m) => (
            <MovieCard key={m.id} movie={m} onClick={() => setDetailMovie(m)} actions={gridActions(m)} {...cardProps} />
          ))}
        </div>
      )}

      <ItemDetailModal
        type="movie"
        item={detailMovie}
        onClose={() => setDetailMovie(null)}
        onEdit={(m) => { setDetailMovie(null); goEdit(m) }}
      />

      {confirmDelete && (
        <div className="fixed inset-0 z-50 grid place-items-center p-4 bg-slate-900/40 backdrop-blur-sm">
          {/* role=dialog + aria-modal : semantic modal + hook du liseré tricolore
              du thème Comic Books ([data-theme='comic-books'] .card[role=dialog]). */}
          <div role="dialog" aria-modal="true" className="card w-full max-w-md p-6">
            <h2 className="text-lg font-bold text-white text-center">{t('collection.deleteMovieTitle')}</h2>
            <p className="mt-2 text-sm text-slate-400">
              {movieDeleteParts[0]}<span className="font-semibold text-white">{movieDeleteParts[1]}</span>{movieDeleteParts[2] || ''}{confirmDelete.directorOrCreator ? (movieDeleteParts[3] || '') : ''}{movieDeleteHasLocalCover ? (movieDeleteParts[4] || '') : ''}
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
