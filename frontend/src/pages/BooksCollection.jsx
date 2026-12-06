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
import BookCard from '../components/BookCard.jsx'
import GroupCard from '../components/GroupCard.jsx'
import GroupedItemList from '../components/GroupedItemList.jsx'
import { EmptyState } from '../components/VinylCard.jsx'
import ItemDetailModal from '../components/ItemDetailModal.jsx'
import ItemList from '../components/ItemList.jsx'
import ViewToolbar from '../components/ViewToolbar.jsx'
import CollectionSearch from '../components/CollectionSearch.jsx'
import CollectionCounter from '../components/CollectionCounter.jsx'
import AlphabetFilterBar, { letterOf, LEADING_SELECT_ACCENT_CLS } from '../components/AlphabetFilterBar.jsx'
import { groupBooksByParent } from '../components/collection.js'
import { useDisplay, DisplayProvider, DISPLAY_SCOPES } from '../services/display.jsx'
import { releaseYear } from '../components/listData.js'
import { PencilIcon, TrashIcon } from '../components/icons.jsx'

/**
 * Collection « Livres / Magazines » :
 *  - vue GRILLE (tuiles BookCard) ou LISTE (lignes ItemList type="book") ;
 *  - recherche instantanée (debounce 200 ms, ?q= côté backend) ;
 *  - barre alphabétique (#, A–Z) + dropdown « Affichage »
 *    (Tous / Livres / Magazines) — même modèle que les pages BD / Disques ;
 *  - sélection multiple (cases à cocher) + suppression groupée ;
 *  - modale de détail (ItemDetailModal type="book") au clic sur une carte.
 */
export default function BooksCollection() {
  /* Scope d'affichage DÉDIÉ livres/magazines (clé « geek0thek_display_books ») :
     le mode grille/liste et les options de cette page sont totalement
     INDÉPENDANTS de ceux des autres collections. */
  return (
    <DisplayProvider scope={DISPLAY_SCOPES.books}>
      <BooksView />
    </DisplayProvider>
  )
}

// Options de tri (valeur = clé de comparaison, libellé i18n bookForm.sort.*).
const SORT_OPTIONS = [
  { value: 'added-desc', labelKey: 'bookForm.sortAddedDesc' },
  { value: 'title-asc', labelKey: 'bookForm.sortTitleAsc' },
  { value: 'year-desc', labelKey: 'bookForm.sortYearDesc' },
  { value: 'year-asc', labelKey: 'bookForm.sortYearAsc' },
]

function BooksView() {
  const location = useLocation()
  const navigate = useNavigate()
  const { settings } = useDisplay()
  const { t } = useTranslation()

  const [books, setBooks] = useState([])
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
  // alphabétique) — '' = Tous, 'book' = Livres (livres autonomes + dossiers de
  // livres), 'magazine' = Magazines (dossiers de magazines). Appliqué côté
  // client sur `entryType` ('book' | 'magazine') ; les autres filtres le sont
  // aussi, la recherche ?q= étant déjà filtrée côté backend.
  const [fType, setFType] = useState('')
  const [fSeries, setFSeries] = useState('')
  const [fFormat, setFFormat] = useState('')
  const [fCollection, setFCollection] = useState('')
  const [fStatus, setFStatus] = useState('')
  // Filtre alphabétique : lettre active ('A'…'Z', '#' ou null) — appliqué
  // côté client sur le NOM du DOSSIER PARENT (letterOf), comme les pages BD / Disques.
  const [letter, setLetter] = useState(null)
  // Clé du DOSSIER PARENT ouvert au niveau 2, null pour la vue principale (niveau 1).
  const [openGroup, setOpenGroup] = useState(() => location.state?.openGroup || null)
  // Tri (défaut : plus récents d'abord).
  const [sortBy, setSortBy] = useState('added-desc')

  const [loadError, setLoadError] = useState('')
  const [detailBook, setDetailBook] = useState(null)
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
      const { books: data } = await api.books.mine(q)
      setBooks(data)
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
  const filtered = useMemo(() => {
    let list = books.filter(
      (b) =>
        (!fType || b.entryType === fType) &&
        (!fSeries || b.seriesOrMagazine === fSeries) &&
        (!fFormat || b.format === fFormat) &&
        (!fCollection || b.collection === fCollection) &&
        (!fStatus || b.status === fStatus)
    )
    const byTitle = (a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'fr')
    const byYear = (a, b) => Number(releaseYear(b)) - Number(releaseYear(a))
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
  }, [books, fType, fSeries, fFormat, fCollection, fStatus, sortBy])

  // ------- REGROUPEMENT PARENT / ENFANT (dossier parent) — même modèle que
  //   « Mes BD » (séries), « Mes Disques » (artistes) et « Mes Films / Séries » :
  //   niveau 1 = une tuile par DOSSIER PARENT, niveau 2 = les livres/magazines
  //   de ce dossier. -------
  // Groupes calculés sur `filtered` (recherche + filtres type/série/…). Les
  // magazines sont TOUJOURS regroupés (dossier = nom du magazine) ; les livres
  // « Suite… » OUI sous leur parentName ; les livres autonomes (« Suite… » NON)
  // ne forment PLUS de dossier : ils restent à plat, affichés directement au
  // niveau racine (pas de tuile « Hors dossier »).
  const { groups, standalone } = useMemo(() => groupBooksByParent(filtered), [filtered])
  // Dossier ouvert au niveau 2 (null = vue principale niveau 1).
  const currentGroup = openGroup ? groups.find((g) => g.key === openGroup) : null
  useEffect(() => {
    // hasLoaded : jamais de bascule pendant le chargement initial (cf. ci-dessus).
    if (hasLoaded && openGroup && !groups.some((g) => g.key === openGroup)) setOpenGroup(null)
  }, [groups, openGroup, hasLoaded])
  // Filtre alphabétique (#, A–Z) : dossiers dont la lettre du NOM correspond à
  // `letter` (accents normalisés). null = tous les dossiers. Les livres autonomes
  // sont filtrés sur leur TITRE (même convention que « Mes Films / Séries »).
  const filteredGroups = useMemo(
    () => (letter ? groups.filter((g) => letterOf(g.name) === letter) : groups),
    [groups, letter]
  )
  const standaloneItems = useMemo(
    () => (letter ? standalone.filter((b) => letterOf(b.title) === letter) : standalone),
    [standalone, letter]
  )

  // « Vignettes » (OPTIONS D'AFFICHAGE → TYPE D'IMAGE) : sélectionnable UNIQUEMENT
  // si la bibliothèque contient au moins un dossier parent / regroupement NON
  // VIDE (dossier avec ≥ 1 livre/magazine) — sinon l'option est grisée/désactivée
  // et repliée proprement sur « Principal » (cf. ViewToolbar).
  const hasParentGroups = useMemo(
    () => groups.some((g) => Array.isArray(g.items) && g.items.length > 0),
    [groups]
  )

  // Éléments AFFICHÉS selon le mode courant :
  //   - recherche en cours (q)      -> liste à plat de tous les résultats ;
  //   - dossier ouvert (niveau 2)   -> les livres/magazines de ce dossier ;
  //   - vue principale (niveau 1)   -> l'union des dossiers filtrés + les livres
  //     autonomes affichés directement au niveau racine.
  const displayedItems = useMemo(() => {
    if (q) return filtered
    if (currentGroup) return currentGroup.items
    return [...filteredGroups.flatMap((g) => g.items), ...standaloneItems]
  }, [q, filtered, currentGroup, filteredGroups, standaloneItems])

  // Décompte par SOUS-TYPE (livres / magazines) pour le badge de l'en-tête :
  // calculé sur `displayedItems` (recherche + filtres + lettre + dossier).
  const typeCounts = useMemo(
    () => ({
      books: displayedItems.filter((b) => b.entryType === 'book').length,
      magazines: displayedItems.filter((b) => b.entryType === 'magazine').length,
    }),
    [displayedItems]
  )

  const hasFilters = Boolean(fType || fSeries || fFormat || fCollection || fStatus || letter)
  const resetFilters = () => {
    setFType(''); setFSeries(''); setFFormat('')
    setFCollection(''); setFStatus(''); setLetter(null)
  }

  const removeOne = async (book) => {
    try {
      await api.books.remove(book.id)
      setConfirmDelete(null)
      setToast({ key: 'common.retiredBook', params: { title: book.title } })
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
  const viewRef = useRef({ q, openGroup, letter, filters: { fType, fSeries, fFormat, fCollection, fStatus }, sortBy })
  viewRef.current = { q, openGroup, letter, filters: { fType, fSeries, fFormat, fCollection, fStatus }, sortBy }

  const goEdit = useCallback((book) => {
    setDetailBook(null)
    navigate(`/livres-magazines/${book.id}`, { state: { from: { path: '/livres-magazines', view: viewRef.current } } })
  }, [navigate])

  /** Pré-remplit le formulaire de création avec le DOSSIER PARENT du groupe :
      « Suite… » OUI + nom du dossier (livres) ; les magazines sont regroupés
      automatiquement sous leur magazine. Retourne à la vue principale (niveau 1). */
  const addForGroup = useCallback((group) => {
    if (!group || group.isUnlabeled) return
    const params = new URLSearchParams({ prefill: '1', parentName: group.name })
    setOpenGroup(null)
    navigate(`/livres-magazines/nouveau?${params.toString()}`, { state: { from: { path: '/livres-magazines', view: viewRef.current } } })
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
    (value, b) => (value === 'edit' ? goEdit(b) : setConfirmDelete(b)),
    [goEdit]
  )
  const openDetail = useCallback((b) => setDetailBook(b), [])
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
  // `<span>` en gras) ; la couverture locale n'est mentionnée que si /uploads/.
  const bookDeleteParts = confirmDelete
    ? t('collection.deleteBookBodyParts', {
        title: confirmDelete.title,
        authorOrPublisher: confirmDelete.authorOrPublisher ? String(confirmDelete.authorOrPublisher) : '',
        returnObjects: true,
      }) || []
    : []
  const bookDeleteHasLocalCover = confirmDelete
    ? String(confirmDelete.coverUrl || '').startsWith('/uploads/')
    : false

  const gridActions = (b) => (
    <div className="flex min-w-0 gap-2">
      <button className="btn-ghost min-w-0 flex-1 !py-1.5" onClick={() => goEdit(b)}>{t('common.edit')}</button>
      <button
        className="btn-danger shrink-0 !py-1.5"
        onClick={() => setConfirmDelete(b)}
        disabled={confirmDelete?.id === b.id}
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
          {/* Nomenclature officielle (i18n navbar.myBooks) : « Mes Livres / Magazines ».
              lib-books-title : ancre CSS du titre sur UNE ligne (src/themes/dark.css,
              thème « Geek0thek ») — inerte sous les autres thèmes. */}
          <h1 className="cb-page-title lib-books-title text-2xl md:text-3xl font-extrabold text-white">{t('navbar.myBooks')}</h1>
        </div>
        {/* Barre d'actions : recherche → vue → ajout, hauteurs uniformes (h-12).
            lib-toolbar-1line : ancre CSS du thème « Disquaire » (src/themes/vinyl.css)
            — force l'alignement linéaire de cette barre sur UNE seule ligne. Inerte
            sous les autres thèmes et les autres bibliothèques. */}
        <div className="cb-actions lib-toolbar-1line flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 sm:gap-3">
          <CollectionCounter type="books" items={displayedItems.length} counts={typeCounts} />
          <CollectionSearch value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('collection.searchBooksPlaceholder')} />
          {/* dataReady : tant que la première charge n'est pas terminée, le repli
              « Vignettes → Principal » est suspendu (cf. ViewToolbar) — la
              préférence sauvegardée n'est jamais écrasée par la liste vide
              transitoire du chargement initial. */}
          <ViewToolbar hasParentGroups={hasParentGroups} dataReady={hasLoaded} />
          <button type="button" className="btn-primary !h-12" onClick={() => navigate('/livres-magazines/nouveau', { state: { from: { path: '/livres-magazines', view: viewRef.current } } })}>{t('dashboard.addBook')}</button>
        </div>
      </header>

      {/* Barre de filtre alphabétique (#, A–Z) + dropdown « Affichage » à GAUCHE
          (Tous / Livres / Magazines) — MÊME modèle que les pages BD / Disques.
          Le <select> est DÉMARCÉ visuellement du reste de la barre (bordure 2px
          accentuée + fond teinté aux couleurs du thème actif, cf.
          LEADING_SELECT_ACCENT_CLS) sans changer sa hauteur ni son alignement.
          Visible UNIQUEMENT sur la vue principale (niveau 1) hors recherche : le
          dropdown décale les lettres vers la droite et filtre la liste ; les lettres
          portent sur le NOM du DOSSIER PARENT (niveau 1). */}
      {!q && !currentGroup && books.length > 0 && (
        <AlphabetFilterBar
          labels={[...groups.map((g) => g.name), ...standalone.map((b) => b.title)]}
          value={letter}
          onChange={setLetter}
          leading={
            <select
              className={LEADING_SELECT_ACCENT_CLS}
              value={fType}
              onChange={(e) => setFType(e.target.value)}
              aria-label={t('bookForm.viewModeField')}
            >
              <option value="" disabled>{t('bookForm.viewModeHeader')}</option>
              <option value="">{t('bookForm.viewAll')}</option>
              <option value="book">{t('bookForm.viewBooks')}</option>
              <option value="magazine">{t('bookForm.viewMagazines')}</option>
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
      ) : books.length === 0 ? (
        // ------- Collection vide (aucun livre / aucun magazine en base) -------
        <div className="grid grid-cols-1 gap-4">
          <EmptyState
            title={t('collection.emptyBookTitle')}
            subtitle={t('collection.emptyBookSubtitle')}
            action={
              <button type="button" className="btn-primary" onClick={() => navigate('/livres-magazines/nouveau', { state: { from: { path: '/livres-magazines', view: viewRef.current } } })}>{t('dashboard.addBook')}</button>
            }
          />
        </div>
      ) : q && filtered.length === 0 ? (
        // ------- Recherche / filtres sans résultat -------
        <div className="grid grid-cols-1 gap-4">
          <EmptyState
            title={t('collection.noResults')}
            subtitle={t('collection.noBookMatch', { q: q || '…' })}
            action={<button className="btn-ghost" onClick={() => { setQ(''); resetFilters() }}>{t('collection.resetSearch')}</button>}
          />
        </div>
      ) : q ? (
        // ------- Recherche en cours : liste à plat de tous les résultats -------
        isList ? (
          <ItemList
            type="book"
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
            {filtered.map((b) => (
              <BookCard key={b.id} book={b} onClick={() => setDetailBook(b)} actions={gridActions(b)} {...cardProps} />
            ))}
          </div>
        )
      ) : currentGroup ? (
        // ------- Niveau 2 : livres / magazines du DOSSIER PARENT ouvert -------
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button className="btn-ghost btn-back-glow" onClick={() => setOpenGroup(null)}>{t('collection.allParents')}</button>
              <div>
                {/* Nom du dossier parent + compteur DIFFÉRENCIÉ (magazines /
                    livres / mixte — pré-calculé par groupBooksByParent). */}
                <h2 className="cb-group-title text-xl font-extrabold text-white" title={currentGroup.name}>
                  {currentGroup.name}
                </h2>
                <p className="text-sm text-slate-400">
                  {t(currentGroup.countLabelKey, { count: currentGroup.countLabelCount })}
                </p>
              </div>
            </div>
            {/* « + Ajouter dans ce dossier » : pré-remplit le formulaire avec le
                nom du dossier parent (livres « Suite… » OUI / magazines auto). */}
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
                subtitle={t('collection.emptyBookParentSubtitle', { name: currentGroup.name })}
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
              type="book"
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
              {currentGroup.items.map((b) => (
                <BookCard key={b.id} book={b} onClick={() => setDetailBook(b)} actions={gridActions(b)} {...cardProps} />
              ))}
            </div>
          )}
        </div>
      ) : filteredGroups.length === 0 && standaloneItems.length === 0 ? (
        // ------- Niveau 1 : aucun dossier ni livre autonome ne correspond au filtre lettre -------
        <div className="grid grid-cols-1 gap-4">
          <EmptyState
            title={t('collection.noResults')}
            subtitle={letter ? t('collection.noLetterMatch', { letter }) : t('collection.noBookMatch', { q: '…' })}
            action={<button className="btn-ghost" onClick={() => { setQ(''); resetFilters() }}>{t('collection.resetFilter')}</button>}
          />
        </div>
      ) : isList ? (
        // ------- Niveau 1 : accordéons par DOSSIER PARENT + livres autonomes à plat -------
        <div className="space-y-4">
          <GroupedItemList
            type="book"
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
              type="book"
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
        // ------- Niveau 1 : tuiles par DOSSIER PARENT + livres autonomes à plat -------
        <div className={gridCls}>
          {filteredGroups.map((g) => (
            <GroupCard
              key={g.key}
              variant="book"
              name={g.name}
              count={g.items.length}
              coverUrl={g.coverUrl}
              // Éléments du dossier (livres / magazines) : alimente le collage
              // « Vignettes » (max 4 couvertures tirées au hasard, grille 2×2).
              children={g.items}
              parentImage={g.parentImage}
              isUnlabeled={g.isUnlabeled}
              bookCount={g.bookCount}
              magazineCount={g.magazineCount}
              view={cardView}
              imageType={settings.imageType}
              showTitle={settings.showTitle}
              onClick={() => setOpenGroup(g.key)}
            />
          ))}
          {standaloneItems.map((b) => (
            <BookCard key={b.id} book={b} onClick={() => setDetailBook(b)} actions={gridActions(b)} {...cardProps} />
          ))}
        </div>
      )}

      <ItemDetailModal
        type="book"
        item={detailBook}
        onClose={() => setDetailBook(null)}
        onEdit={(b) => { setDetailBook(null); goEdit(b) }}
      />

      {confirmDelete && (
        <div className="fixed inset-0 z-50 grid place-items-center p-4 bg-slate-900/40 backdrop-blur-sm">
          {/* role=dialog + aria-modal : semantic modal + hook du liseré tricolore
              du thème Comic Books ([data-theme='comic-books'] .card[role=dialog]). */}
          <div role="dialog" aria-modal="true" className="card w-full max-w-md p-6">
            <h2 className="text-lg font-bold text-white text-center">{t('collection.deleteBookTitle')}</h2>
            <p className="mt-2 text-sm text-slate-400">
              {bookDeleteParts[0]}<span className="font-semibold text-white">{bookDeleteParts[1]}</span>{bookDeleteParts[2] || ''}{confirmDelete.authorOrPublisher ? (bookDeleteParts[3] || '') : ''}{bookDeleteHasLocalCover ? (bookDeleteParts[4] || '') : ''}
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
