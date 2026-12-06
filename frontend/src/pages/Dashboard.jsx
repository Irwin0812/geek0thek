/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  ArrowRight, BookOpen, ChevronDown, Clapperboard, Dices, Disc3, Gamepad2, Library, Lock, Plus,
} from 'lucide-react'

import { api } from '../services/api.js'
import { useAuth } from '../App.jsx'
import { useDisplay } from '../services/display.jsx'
// Thème « Comic Books » : les titres de page (accueil + « Derniers ajouts »)
// passent en typographie BANGERS / Impact + halo « case de BD » (white stroke,
// ombre dure). Aucune autre section du dashboard n'est modifiée ici.
import DashboardDivider from '../components/DashboardDivider.jsx'
import VinylCard from '../components/VinylCard.jsx'
import ComicCard from '../components/ComicCard.jsx'
import GameCard from '../components/GameCard.jsx'
import BookCard from '../components/BookCard.jsx'
import TabletopCard from '../components/TabletopCard.jsx'
import MovieCard from '../components/MovieCard.jsx'
import ItemDetailModal from '../components/ItemDetailModal.jsx'
import { addedDateValue } from '../components/cards.js'
import { useAppliedTheme, useDismiss, useHoverClose } from '../components/hooks.js'

export default function Dashboard() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const { t } = useTranslation()
  const { settings } = useDisplay()
  // Thème appliqué actuellement — sert UNIQUEMENT à habiller les TITRES du
  // dashboard sous le thème « Comic Books » (typo Bangers / Impact + halo
  // « case de BD », cf. .font-comic-title dans src/themes/comic-books.css).
  // La structure, les tuiles et le reste de la page ne sont pas modifiés ici.
  // ⚠️ RÉACTIF (useAppliedTheme) : une lecture statique getAppliedTheme() figeait
  // la valeur au premier rendu — le message de bienvenue (« Bonjour, xxx »)
  // conservait alors son ancienne police après un changement de thème et ne se
  // corrigeait qu'au F5. L'observer suit data-theme sur <html> → re-rendu
  // instantané dès la bascule (Navbar.handleThemeChange / App.switchTheme).
  const comicTheme = useAppliedTheme() === 'comic-books'
  // Thème « Médiathèque » (lumineux) : les tuiles du dashboard conservent leur
  // STRUCTURE et leur FOND d'origine (photos + voiles sombres / verre dépoli) —
  // seule la COULEUR DU TEXTE est ré-ancrée à l'encre chaude du thème pour une
  // lisibilité parfaite sur ces fonds (cf. bloc « TUILES DU DASHBOARD » de
  // src/themes/library.css). Le lettrage des titres suit la charte du thème
  // (Futura, cf. .comic-greeting / .cb-page-title) — inerte ailleurs.
  const libraryTheme = useAppliedTheme() === 'library'
  const [vinyls, setVinyls] = useState([])
  const [comics, setComics] = useState([])
  const [games, setGames] = useState([])
  const [books, setBooks] = useState([])
  const [tabletops, setTabletops] = useState([])
  const [movies, setMovies] = useState([])
  const [detailVinyl, setDetailVinyl] = useState(null)
  const [detailComic, setDetailComic] = useState(null)
  const [detailGame, setDetailGame] = useState(null)
  const [detailBook, setDetailBook] = useState(null)
  const [detailTabletop, setDetailTabletop] = useState(null)
  const [detailMovie, setDetailMovie] = useState(null)
  const [loadError, setLoadError] = useState('')
  // Toast structural { key, params } → `t(key, params)` : émis par les
  // formulaires (AddVinyl / AddComic) au retour depuis le dashboard après
  // enregistrement (location.state.toastKey + title). Auto-masqué après 4 s.
  const [toast, setToast] = useState(null)

  const load = async () => {
    try {
      // « Derniers ajouts » par type (grilles de cartes) + alimente la grille
      // BENTO (compteurs Disques / BD / Jeux vidéo / Jeux de Rôle-Plateau / Films-Séries).
      const [v, c, g, b, tt, mv] = await Promise.all([api.vinyls.mine(), api.comics.mine(), api.games.mine(), api.books.mine(), api.tabletop.mine(), api.movies.mine()])
      setVinyls(v.vinyls)
      setComics(c.comics)
      setGames(g.games)
      setBooks(b.books)
      setTabletops(tt.tabletops)
      setMovies(mv.movies)
    } catch (err) {
      setLoadError(err.message)
    }
  }
  useEffect(() => { load() }, [])

  // Toast de confirmation au retour d'un formulaire (enregistrement depuis le
  // dashboard) : même contrat que Collection / ComicCollection — lit
  // location.state.toastKey + title, auto-masqué après 4 s.
  useEffect(() => {
    if (location.state?.toastKey) {
      setToast({ key: location.state.toastKey, params: location.state.title ? { title: location.state.title } : null })
      const timer = setTimeout(() => setToast(null), 4000)
      return () => clearTimeout(timer)
    }
  }, [location.state])

  /**
   * « Derniers ajouts » : tri chronologique STRICT sur la date d'ajout métier
   * (vinyls.acquired_date / comics.added_date) — plus récent à GAUCHE, plus
   * ancien à droite. Second passage : les éléments sans date d'ajout valide
   * (lignes pré-migration) tombent sur created_at (ISO UTC, comparaison
   * lexicographique) pour un rendu stable et déterminant.
   */
  const byAddedDate = (list) =>
    [...list].sort(
      (a, b) =>
        addedDateValue(b.addedDate) - addedDateValue(a.addedDate) ||
        String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    )
  const latestVinyls = useMemo(() => byAddedDate(vinyls), [vinyls])
  const latestComics = useMemo(() => byAddedDate(comics), [comics])
  const latestGames = useMemo(() => byAddedDate(games), [games])
  const latestBooks = useMemo(() => byAddedDate(books), [books])
  const latestTabletops = useMemo(() => byAddedDate(tabletops), [tabletops])
  const latestMovies = useMemo(() => byAddedDate(movies), [movies])

  const stats = useMemo(() => ({
    total: vinyls.length,
    comics: { total: comics.length },
    games: { total: games.length },
    books: { total: books.length },
    boardGames: { total: tabletops.length },
    // FILMS / SÉRIES : branché sur la collection réelle (GET /api/movies) —
    // films + séries confondus (une seule table, colonne entry_type).
    movies: { total: movies.length },
  }), [vinyls, comics, games, books, tabletops, movies])

  /**
   * « Derniers ajouts » — RENDU ADAPTATIF D'UNE CATÉGORIE (grille par rangée) :
   *  - ≥ 4 éléments : rangée PLEINE LARGEUR (lg:col-span-full), grille 4 colonnes
   *    desktop (sm : 2 colonnes) ;
   *  - 1 à 3 éléments : la carte ghost « + Ajouter » comble le dernier slot
   *    libre de la rangée pleine largeur ;
   *  - 0 élément : bandeau compact horizontal (~h-20) avec bouton d'ajout rapide.
   * Habillages de thème conservés (lettrage Bangers sous Comic Books, FUTURA
   * sous Médiathèque, d'origine ailleurs) — mêmes classes que les anciens
   * sous-titres de section.
   */
  const renderLatestSection = ({ titleKey, collectionPath, addPath, addLabelKey, emptyTitleKey, emptySubtitleKey, icon, items, count, renderCard }) => {
    // `lib-dash-subtitle` (thème Geek0thek) : ancre CSS des SOUS-TITRES de
    // section « Derniers ajouts » — ombre portée sombre + halo doré subtil
    // (cf. themes/dark.css, bloc scellé en fin de fichier). Inerte ailleurs.
    const h3Class = comicTheme
      ? 'font-bold uppercase tracking-wide text-xl [color:var(--text-primary)]'
      : libraryTheme
        ? 'cb-page-title font-bold text-xl'
        : 'lib-dash-subtitle font-bold text-slate-200'
    const viewAllClass = comicTheme ? 'cb-view-all text-sm font-bold hover:underline' : 'text-sm text-gold-400 hover:text-gold-300'
    // Ouverture DIRECTE du formulaire d'ajout pré-ciblé sur la catégorie —
    // state.from = dashboard : retour au tableau de bord + toast après
    // enregistrement (même contrat que les boutons d'origine).
    const goAdd = () => navigate(addPath, { state: { from: { path: '/' } } })
    // Chaque section occupe sa propre rangée PLEINE LARGEUR (lg:col-span-full) +
    // grille 4 colonnes (grid-cols-1 sm:grid-cols-2 lg:grid-cols-4) : c'est la
    // condition pour qu'un DashboardDivider (pleine largeur) puisse se placer
    // ENTRE chaque section sans trou ni séparateur orphelin. La ghost card
    // « + Ajouter » comble le dernier slot libre (1 à 3 éléments). 0 élément :
    // le bandeau vide occupe TOUTE la largeur — jamais une petite boîte étriquée.
    return (
      <div className="lg:col-span-full">
        <div className="flex items-center justify-between mb-3">
          <h3 className={h3Class}>{t(titleKey)}</h3>
          <Link to={collectionPath} className={viewAllClass}>
            {t('common.viewAll')}
          </Link>
        </div>
        {count === 0 ? (
          <EmptyBanner
            icon={icon}
            title={t(emptyTitleKey)}
            subtitle={emptySubtitleKey ? t(emptySubtitleKey) : null}
            onAdd={goAdd}
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {items.slice(0, 4).map(renderCard)}
            {count < 4 && <GhostAddCard label={t(addLabelKey)} onAdd={goAdd} />}
          </div>
        )}
      </div>
    )
  }

  return (
    // BENTO RIGIDE (2 colonnes Gauche / Droite) : section haute = grid
    // lg:grid-cols-3 — la colonne gauche (lg:col-span-2, flex-col) empile les 2
    // bannières DISQUES / BANDES DESSINÉES en flex-1 ; la colonne droite
    // (lg:col-span-1, flex-col) empile les 3 tuiles « À venir » en flex-1. Les 2
    // colonnes de la grille s'étirent à la même hauteur et TOUT l'espace libre est
    // absorbé par les enfants flex-1 de chaque colonne → ZÉRO trou.
    // `lib-dash` : ancre CSS du thème « Médiathèque » (src/themes/library.css,
    // bloc « TUILES DU DASHBOARD ») — ré-ancrage des couleurs de texte des tuiles
    // à l'encre chaude du thème. Inerte sous les autres thèmes.
    <div className="lib-dash max-w-7xl mx-auto p-6 space-y-6">
      {toast && (
        <p className="text-sm text-amber-800 bg-amber-100 border border-amber-500/30 rounded-lg px-3 py-2">
          {t(toast.key, toast.params ?? {})}
        </p>
      )}

      {/* Modale de détail (clic sur carte) */}
      <ItemDetailModal type="vinyl" item={detailVinyl} onClose={() => setDetailVinyl(null)} onEdit={(v) => { setDetailVinyl(null); navigate(`/vinyles/${v.id}`, { state: { from: { path: '/' } } }) }} />
      <ItemDetailModal type="comic" item={detailComic} onClose={() => setDetailComic(null)} onEdit={(c) => { setDetailComic(null); navigate(`/comics/${c.id}`, { state: { from: { path: '/' } } }) }} />
      <ItemDetailModal type="game" item={detailGame} onClose={() => setDetailGame(null)} onEdit={(g) => { setDetailGame(null); navigate(`/jeux-video/${g.id}`, { state: { from: { path: '/' } } }) }} />
      <ItemDetailModal type="book" item={detailBook} onClose={() => setDetailBook(null)} onEdit={(b) => { setDetailBook(null); navigate(`/livres-magazines/${b.id}`, { state: { from: { path: '/' } } }) }} />
      <ItemDetailModal type="tabletop" item={detailTabletop} onClose={() => setDetailTabletop(null)} onEdit={(g) => { setDetailTabletop(null); navigate(`/jeux-plateau-jdr/${g.id}`, { state: { from: { path: '/' } } }) }} />
      <ItemDetailModal type="movie" item={detailMovie} onClose={() => setDetailMovie(null)} onEdit={(m) => { setDetailMovie(null); navigate(`/films-series/${m.id}`, { state: { from: { path: '/' } } }) }} />

      {/* En-tête : même structure que les barres d'actions des collections —
          cb-actions (thème Comic Books : CARTOUCHE noir franc #191105 liseré or
          + ombre décalée cyan derrière la barre, cf. themes/comic-books.css) pour
          que le bouton « AJOUTER UN MÉDIA » n'affiche JAMAIS son style bleu
          d'origine sur la photo bg_comics.jpg ; inerte sous les autres thèmes. */}
      <section>
        <div className="cb-actions flex flex-col md:flex-row md:items-center justify-between gap-4">
          {/* Message de bienvenue (« Bonjour, xxx ») : même police stylisée que les
              sections de l'application (ex. « Mes Disques ») — comics US (Bangers),
              majuscules avec contour/ombre portée :
                - thème « Comic Books » → .font-comic-title (case de BD, contraste
                  maximal sur bg_comics.jpg) ;
                - les autres thèmes (« Geek0thek » et suivants) → .comic-greeting
                  (index.css), lettrage identique aux titres principaux. */}
          {/* NOM SURLIGNÉ (mockup) : le prénom est affiché en COULEUR ACCENT du
              thème actif — Geek0thek = or/ambre (var(--accent-soft) = gold-300),
              autres thèmes = leur propre accent (Médiathèque, Disquaire, Néon,
              BD, Comic Books). Couleur UNIQUEMENT : la police stylisée du thème
              (.comic-greeting / .font-comic-title) reste inchangée. */}
          {(() => {
            const tpl = t('dashboard.greeting') // « Bonjour, {{name}} » (6 langues)
            const idx = tpl.indexOf('{{name}}')
            return (
              <h1 className={comicTheme ? 'font-comic-title text-3xl tracking-wide md:text-5xl' : 'comic-greeting text-2xl md:text-3xl'}>
                {idx >= 0 ? (
                  <>
                    {tpl.slice(0, idx)}
                    <span style={{ color: 'var(--accent-soft)' }}>{user.firstName}</span>
                    {tpl.slice(idx + '{{name}}'.length)}
                  </>
                ) : tpl}
              </h1>
            )
          })()}
          {/* Bouton unique « Ajouter un média » (menu déroulant, cf. doc bas de page). */}
          <AddMediaDropdown />
        </div>
      </section>

      {/* ================= SECTION HAUTE : GRILLE RIGIDE 2 COLONNES (Gauche / Droite) ============
          grid grid-cols-1 lg:grid-cols-3 + gap-6, les deux colonnes-sœurs de la grille
          s'étirent à TOUTE LA HAUTEUR de la section (alignements flexibles), et tous
          leurs enfants sont flex-1 : tout l'espace restant est absorbé par les cartes
          de chaque colonne → il n'est pas possible techniquement d'avoir un « trou »
          blanc au milieu.

          COLONNE GAUCHE (lg:col-span-2, pile flex-col gap-6) :
            1. RANGÉE SCINDÉE DISQUES (photo bg_tuile_disques.jpg, accents ambre) /
               JEUX VIDÉO (photo bg_tuile_jv.jpg, accents violet), côte à côte en grille
               2 colonnes — contenu ancré à gauche : icône + label CAPITALES + chiffre
               gras, actions rapides « Ajouter » / « Tout voir » à droite ;
            2. BANNIÈRE BANDES DESSINÉES (id. photo bg_tuile_bd.jpg, accents teal).
          COLONNE DROITE (lg:col-span-1, pile flex-col gap-4) : les 3 tuiles empilées
          (photos bg_tuile_movie / _livreszines / _jdr.jpg) : Films-Séries (accents
          bleu) / Livres-Magazines (accents rose) / Jeux de Rôle-Plateau (thème blanc
          lumineux). Chaque tuile est flex-1, elles remplissent la colonne entière.

           les 4 cartes secondaires (Artistes / Genres / Auteurs BD / Séries BD) ont été retirées du dashboard). */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* COLONNE GAUCHE — les 2 colonnes sur 3 (lg:col-span-2) : pile VERTICALE
            d'une rangée scindée DISQUES / JEUX VIDÉO (grille 2 colonnes, chacune
            flex-1) + bannière BANDES DESSINÉES (flex-1) — tout absorbe la hauteur. */}
        <div className="flex flex-col gap-6 lg:col-span-2">
          {/* 1. RANGÉE SCINDÉE : DISQUES (gauche) + JEUX VIDÉO (droite), côte à
              côte sur la largeur de la colonne gauche (grid 2 colonnes, gap-4). */}
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-2">
            {/* 1a. Carte DISQUES (bannière horizontale compacte, photo dédiée + overlay). */}
            <PrimaryStatCard
              to="/collection"
              icon={<Disc3 size={26} />}
              label={t('dashboard.stats.vinyls')}
              value={stats.total}
              bgImage="/img/bg_tuile_disques.jpg"
              glow="bg-amber-500/40"
              frame="border-amber-500/30 hover:border-amber-400/60"
              chip="border-amber-500/40 text-amber-300"
              numberClass="text-white [text-shadow:0_2px_18px_rgba(245,158,11,0.45)]"
            />
            {/* 1b. Carte JEUX VIDÉO (photo dédiée bg_tuile_jv.jpg + overlay sombre) :
                icône manette dans le chip encadré, compteur réel, actions « Ajouter un
                jeu » + « Tout voir ». Accents VIOLET (domaine jeux vidéo, distinct des
                accents ambre Disques, teal BD, bleu Films/Séries, rose Livres et
                émeraude JDR/plateau). */}
            <PrimaryStatCard
              to="/jeux-video"
              icon={<Gamepad2 size={26} />}
              label={t('dashboard.stats.videoGames')}
              value={stats.games.total}
              bgImage="/img/bg_tuile_jv.jpg"
              glow="bg-violet-500/40"
              frame="border-violet-500/30 hover:border-violet-400/60"
              chip="border-violet-500/40 text-violet-300"
              numberClass="text-white [text-shadow:0_2px_18px_rgba(139,92,246,0.45)]"
              addTo="/jeux-video/nouveau"
              tone="violet"
              addLabel="dashboard.addGame"
            />
          </div>
          {/* 2. Carte BANDES DESSINÉES (bannière horizontale compacte, photo dédiée + overlay). */}
          <PrimaryStatCard
            className="flex-1"
            to="/comics"
            icon={<BookOpen size={26} />}
            label={t('dashboard.stats.comics')}
            value={stats.comics.total}
            bgImage="/img/bg_tuile_bd.jpg"
            glow="bg-teal-500/40"
            frame="border-teal-500/30 hover:border-teal-400/60"
            chip="border-teal-500/40 text-teal-300"
            numberClass="text-white [text-shadow:0_2px_18px_rgba(45,212,191,0.45)]"
          />
        </div>

        {/* COLONNE DROITE — 1 colonne sur 3 : tuile FILMS / SÉRIES (collection ouverte :
            vrai compteur + actions rapides, même gabarit bannière que Disques / BD)
            + pile des 2 tuiles restantes. Chaque enfant est flex-1 → elles remplissent
            toute la hauteur de la colonne. */}
        <div className="flex flex-col gap-4">
          {/* Tuile FILMS / SÉRIES : collection ouverte — compteur réel + « Ajouter un
              film / série » / « Tout voir ». Accents BLEU (domaine cinéma/séries,
              distinct des accents ambre Disques, teal BD, violet Jeux vidéo, rose
              Livres et émeraude JDR/plateau). */}
          <PrimaryStatCard
            className="flex-1"
            to="/films-series"
            icon={<Clapperboard size={26} />}
            label={t('dashboard.stats.movies')}
            value={stats.movies.total}
            bgImage="/img/bg_tuile_movie.jpg"
            glow="bg-blue-500/40"
            frame="border-blue-500/30 hover:border-blue-400/60"
            chip="border-blue-500/40 text-blue-300"
            numberClass="text-white [text-shadow:0_2px_18px_rgba(59,130,246,0.45)]"
            addTo="/films-series/nouveau"
            tone="blue"
            addLabel="dashboard.addMovie"
          />
          {/* Tuile LIVRES / MAGAZINES : collection ouverte — compteur réel +
              « Ajouter un livre » / « Tout voir ». Accents rose (domaine
              livres/magazines, distinct des accents ambre Disques, teal BD et
              violet Jeux vidéo). */}
          <PrimaryStatCard
            className="flex-1"
            to="/livres-magazines"
            icon={<Library size={26} />}
            label={t('dashboard.stats.books')}
            value={stats.books.total}
            bgImage="/img/bg_tuile_livreszines.jpg"
            glow="bg-rose-500/40"
            frame="border-rose-500/30 hover:border-rose-400/60"
            chip="border-rose-500/40 text-rose-300"
            numberClass="text-white [text-shadow:0_2px_18px_rgba(244,63,94,0.45)]"
            addTo="/livres-magazines/nouveau"
            tone="rose"
            addLabel="dashboard.addBook"
          />
          {/* Tuile JEUX DE RÔLE / PLATEAU : collection ouverte — compteur réel +
              « Ajouter un JDR / plateau » (libellé raccourci, cf. i18n) /
              « Tout voir ». Thème BLANC LUMINEUX : bordure/encadrement blanc,
              icône/accent blanc, bouton d'ajout assorti (tone white) et HALO
              LUMINEUX BLANC doux au repos (opacity-40) qui s'intensifie au
              survol (opacity-80) — distinct des accents ambre Disques, teal BD,
              violet Jeux vidéo, rose Livres et bleu Films/Séries. */}
          <PrimaryStatCard
            className="flex-1"
            to="/jeux-plateau-jdr"
            icon={<Dices size={26} />}
            label={t('dashboard.stats.boardGames')}
            value={stats.boardGames.total}
            bgImage="/img/bg_tuile_jdr.jpg"
            glow="bg-white/50"
            frame="border-white/70 hover:border-white shadow-[0_0_24px_rgba(255,255,255,0.30)] hover:shadow-[0_0_36px_rgba(255,255,255,0.50)]"
            chip="border-white/70 text-white"
            numberClass="text-white [text-shadow:0_2px_18px_rgba(255,255,255,0.55)]"
            addTo="/jeux-plateau-jdr/nouveau"
            tone="white"
            addLabel="dashboard.addBoardGame"
          />
        </div>
      </div>

      {/* Séparateur design : transition tuiles du dashboard → « Derniers ajouts ». */}
      <DashboardDivider />

      {/* ============ DERNIERS AJOUTS (thème Comic Books : titres en lettrage « case BD ») ============
          Tuiles : les cartes passent automatiquement en PAPIER BLANC FRANC
          (src/themes/comic-books.css : --card-bg / --bg-elevated = #ffffff, fond de
          vignette encre) — structure identique, fond + texte adaptés à bg_comics.jpg.
          Thème « Médiathèque » : fond des tuiles CONSERVÉ (papier clair du thème),
          textes ré-ancrés à l'encre chaude par library.css (bloc « TUILES DU DASHBOARD »). */}
      <section>
        {/* Titre de section : lettrage Bangers blanc + liseré/ombre noire
            (cf. .font-comic-title du thème Comic Books) ; sous « Médiathèque »,
            lettrage FUTURA de la charte (cf. .cb-page-title de library.css —
            brun profond + ombrage blanc doux, comme l'en-tête de bienvenue) ;
            d'origine ailleurs. */}
        <h2 className={
          comicTheme
            ? 'font-comic-title mb-6 text-3xl tracking-wide md:text-4xl'
            : libraryTheme
              ? 'cb-page-title mb-4 text-lg font-bold uppercase tracking-wider'
              // lib-dash-subtitle (thème Geek0thek) : ombre portée sombre + halo
              // doré subtil (cf. themes/dark.css, bloc scellé en fin de fichier).
              : 'lib-dash-subtitle mb-4 text-lg font-bold uppercase tracking-wider text-white'
        }>
          {t('dashboard.latestAdds')}
        </h2>
        {/* GRILLE : les 6 catégories sont des enfants d'une même grille
            lg:grid-cols-4 — chaque section occupe sa propre rangée PLEINE
            LARGEUR (lg:col-span-full, grille 4 colonnes), séparée des autres
            par un DashboardDivider (pleine largeur) ; la ghost card « + Ajouter »
            comble le dernier slot libre (1 à 3 éléments) ; 0 élément = bandeau
            compact horizontal (~h-20). Jamais de séparateur orphelin en fin de
            liste ni avant/après une section vide. */}
        {loadError ? (
          <p className={`text-sm ${comicTheme ? 'dashboard-load-error font-bold' : 'text-rose-400'}`}>{loadError}</p>
        ) : (
          <div className="grid grid-cols-1 gap-x-6 gap-y-8 lg:grid-cols-4">
            {/* Disques */}
            {renderLatestSection({
              titleKey: 'dashboard.vinylsSection',
              collectionPath: '/collection',
              addPath: '/vinyles/nouveau',
              addLabelKey: 'dashboard.addVinyl',
              emptyTitleKey: 'dashboard.emptyVinylTitle',
              emptySubtitleKey: 'dashboard.emptyVinylSubtitle',
              icon: <Disc3 size={20} />,
              items: latestVinyls,
              count: vinyls.length,
              renderCard: (v) => (
                <VinylCard
                  key={v.id}
                  vinyl={v}
                  size="sm"
                  view={settings.jukebox ? 'jukebox' : 'card'}
                  showTitle={settings.showTitle}
                  showYear={settings.showYear}
                  showBadges={settings.showBadges}
                  imageType={settings.imageType}
                  showAddedDate
                  onClick={() => setDetailVinyl(v)}
                />
              ),
            })}

            {/* Séparateur design entre sections de bibliothèque (pleine largeur). */}
            <DashboardDivider className="lg:col-span-full" />

            {/* BDs */}
            {renderLatestSection({
              titleKey: 'dashboard.comicsSection',
              collectionPath: '/comics',
              addPath: '/comics/nouveau',
              addLabelKey: 'dashboard.addComic',
              emptyTitleKey: 'dashboard.emptyComicTitle',
              emptySubtitleKey: 'dashboard.emptyComicSubtitle',
              icon: <BookOpen size={20} />,
              items: latestComics,
              count: comics.length,
              renderCard: (c) => (
                <ComicCard
                  key={c.id}
                  comic={c}
                  size="sm"
                  view={settings.jukebox ? 'jukebox' : 'card'}
                  showTitle={settings.showTitle}
                  showYear={settings.showYear}
                  showBadges={settings.showBadges}
                  imageType={settings.imageType}
                  showAddedDate
                  onClick={() => setDetailComic(c)}
                />
              ),
            })}

            {/* Séparateur design entre sections de bibliothèque (pleine largeur). */}
            <DashboardDivider className="lg:col-span-full" />

            {/* Jeux vidéo — rangée PLEINE LARGEUR : grille 4 colonnes
                (grid-cols-1 sm:grid-cols-2 lg:grid-cols-4), même avec 1 à 3
                éléments ; ghost card « + Ajouter » dans le dernier slot libre. */}
            {renderLatestSection({
              titleKey: 'dashboard.gamesSection',
              collectionPath: '/jeux-video',
              addPath: '/jeux-video/nouveau',
              addLabelKey: 'dashboard.addGame',
              emptyTitleKey: 'dashboard.emptyGameTitle',
              emptySubtitleKey: 'dashboard.emptyGameSubtitle',
              icon: <Gamepad2 size={20} />,
              items: latestGames,
              count: games.length,
              renderCard: (g) => (
                <GameCard
                  key={g.id}
                  game={g}
                  size="sm"
                  view={settings.jukebox ? 'jukebox' : 'card'}
                  showTitle={settings.showTitle}
                  showYear={settings.showYear}
                  showBadges={settings.showBadges}
                  imageType={settings.imageType}
                  showAddedDate
                  onClick={() => setDetailGame(g)}
                />
              ),
            })}

            {/* Séparateur design entre sections de bibliothèque (pleine largeur). */}
            <DashboardDivider className="lg:col-span-full" />

            {/* Livres / Magazines — rangée PLEINE LARGEUR : grille 4 colonnes
                (grid-cols-1 sm:grid-cols-2 lg:grid-cols-4), même avec 1 à 3
                éléments ; ghost card « + Ajouter un livre » en pointillés dans
                le dernier slot libre. */}
            {renderLatestSection({
              titleKey: 'dashboard.booksSection',
              collectionPath: '/livres-magazines',
              addPath: '/livres-magazines/nouveau',
              addLabelKey: 'dashboard.addBook',
              emptyTitleKey: 'dashboard.emptyBookTitle',
              emptySubtitleKey: 'dashboard.emptyBookSubtitle',
              icon: <Library size={20} />,
              items: latestBooks,
              count: books.length,
              renderCard: (b) => (
                <BookCard
                  key={b.id}
                  book={b}
                  size="sm"
                  view={settings.jukebox ? 'jukebox' : 'card'}
                  showTitle={settings.showTitle}
                  showYear={settings.showYear}
                  showBadges={settings.showBadges}
                  imageType={settings.imageType}
                  showAddedDate
                  onClick={() => setDetailBook(b)}
                />
              ),
            })}

            {/* Séparateur design entre sections de bibliothèque (pleine largeur). */}
            <DashboardDivider className="lg:col-span-full" />

            {/* Jeux de Rôle / Plateau — rangée PLEINE LARGEUR : grille 4 colonnes
                (grid-cols-1 sm:grid-cols-2 lg:grid-cols-4), même avec 1 à 3
                éléments ; ghost card « + Ajouter un jeu » en pointillés dans le
                dernier slot libre. */}
            {renderLatestSection({
              titleKey: 'dashboard.boardGamesSection',
              collectionPath: '/jeux-plateau-jdr',
              addPath: '/jeux-plateau-jdr/nouveau',
              addLabelKey: 'dashboard.addBoardGame',
              emptyTitleKey: 'dashboard.emptyBoardGameTitle',
              emptySubtitleKey: 'dashboard.emptyBoardGameSubtitle',
              icon: <Dices size={20} />,
              items: latestTabletops,
              count: tabletops.length,
              renderCard: (g) => (
                <TabletopCard
                  key={g.id}
                  item={g}
                  size="sm"
                  view={settings.jukebox ? 'jukebox' : 'card'}
                  showTitle={settings.showTitle}
                  showYear={settings.showYear}
                  showBadges={settings.showBadges}
                  imageType={settings.imageType}
                  showAddedDate
                  onClick={() => setDetailTabletop(g)}
                />
              ),
            })}

            {/* Séparateur design entre sections de bibliothèque (pleine largeur). */}
            <DashboardDivider className="lg:col-span-full" />

            {/* Films / Séries */}
            {renderLatestSection({
              titleKey: 'dashboard.moviesSection',
              collectionPath: '/films-series',
              addPath: '/films-series/nouveau',
              addLabelKey: 'dashboard.addMovie',
              emptyTitleKey: 'dashboard.emptyMovieTitle',
              emptySubtitleKey: 'dashboard.emptyMovieSubtitle',
              icon: <Clapperboard size={20} />,
              items: latestMovies,
              count: movies.length,
              renderCard: (m) => (
                <MovieCard
                  key={m.id}
                  movie={m}
                  size="sm"
                  showTitle={settings.showTitle}
                  showYear={settings.showYear}
                  showBadges={settings.showBadges}
                  imageType={settings.imageType}
                  showAddedDate
                  onClick={() => setDetailMovie(m)}
                />
              ),
            })}
          </div>
        )}
      </section>
    </div>
  )
}

/**
 * CARTE GHOST « + Ajouter » des grilles « Derniers ajouts » : UNE seule carte
 * en pointillés par section, dans le dernier slot libre (catégories 1–3
 * éléments). Fond sombre translucide adapté au thème actif (variables CSS du
 * thème — --bg-elevated / --text-muted / --accent-strong), icône « + » centrée
 * + libellé court traduit (6 langues, clés dashboard.add* existantes).
 * Ouverture DIRECTE du formulaire d'ajout pré-ciblé sur la catégorie.
 * Mise en lumière subtile au survol : liseré accent du thème + fond légèrement
 * plus dense — jamais de style bleu d'origine.
 */
function GhostAddCard({ label, onAdd }) {
  return (
    <button
      type="button"
      onClick={onAdd}
      aria-label={label}
      className="recent-card group flex min-h-40 w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-3 transition-all duration-200 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--accent-strong)_60%,transparent)]"
      style={{
        borderColor: 'color-mix(in srgb, var(--text-muted) 35%, transparent)',
        backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 45%, transparent)',
        color: 'var(--text-muted)',
      }}
      onMouseEnter={(e) => {
        // Mockup ghost-card:hover — fond accent-soft + texte primaire (couleur du
        // thème actif uniquement, jamais de style bleu d'origine). Le CONTOUR
        // accent au survol est porté par la règle partagée `.recent-card:hover`
        // (src/recent-card-hover.css) — même contrat que les cartes de la grille.
        e.currentTarget.style.backgroundColor = 'color-mix(in srgb, var(--accent-soft) 14%, transparent)'
        e.currentTarget.style.color = 'var(--text-primary)'
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.backgroundColor = 'color-mix(in srgb, var(--bg-elevated) 45%, transparent)'
        e.currentTarget.style.color = 'var(--text-muted)'
      }}
    >
      <span className="grid h-10 w-10 place-items-center rounded-full border transition-transform duration-300 group-hover:scale-110" style={{ borderColor: 'color-mix(in srgb, var(--text-muted) 40%, transparent)' }}>
        <Plus size={18} strokeWidth={2.5} aria-hidden="true" />
      </span>
      <span className="px-2 text-center text-xs font-semibold leading-snug">{label}</span>
    </button>
  )
}

/**
 * BANDEAU COMPACT « catégorie vide » des grilles « Derniers ajouts » (mockup) :
 * icône de la catégorie dans un chip encadré + titre de la collection + badge
 * « 0 élément » + texte d'ajout rapide court, bouton « + Ajouter » à droite.
 * Bordure en pointillés + fond translucide adaptés au thème actif (variables CSS
 * du thème) ; le bouton reprend l'accent du thème (var(--accent-soft) /
 * var(--accent-border) / var(--accent-text)) — jamais de style bleu d'origine.
 */
function EmptyBanner({ icon, title, subtitle, onAdd }) {
  const { t } = useTranslation()
  return (
    <div
      className="flex min-h-[80px] w-full flex-col items-start justify-between gap-3 rounded-2xl border-2 border-dashed px-4 py-3.5 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_0_18px_-2px_color-mix(in_srgb,var(--accent-strong)_45%,transparent)] sm:flex-row sm:items-center sm:gap-3.5 sm:px-5"
      style={{
        borderColor: 'color-mix(in srgb, var(--text-muted) 30%, transparent)',
        backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 40%, transparent)',
      }}
      onMouseEnter={(e) => {
        // Contour + lueur accent du thème ACTIF au survol (jamais figé en jaune) :
        // même contrat que les cartes / ghost cards des grilles « Derniers ajouts ».
        e.currentTarget.style.borderColor = 'color-mix(in srgb, var(--accent-strong) 70%, transparent)'
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = 'color-mix(in srgb, var(--text-muted) 30%, transparent)'
      }}
    >
      <div className="flex min-w-0 items-center gap-3">
        {/* Icône de la catégorie dans un chip encadré (accent du thème). */}
        <span
          className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border"
          style={{
            borderColor: 'color-mix(in srgb, var(--text-muted) 25%, transparent)',
            backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 60%, transparent)',
            color: 'var(--accent-soft)',
          }}
        >
          {icon}
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-sm font-bold" style={{ color: 'var(--text-primary)' }}>{title}</h3>
            {/* Badge « 0 élément » (i18n dashboard.emptyBadge, 6 langues). */}
            <span
              className="shrink-0 rounded px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--text-muted) 12%, transparent)',
                color: 'var(--text-muted)',
              }}
            >
              {t('dashboard.emptyBadge')}
            </span>
          </div>
          {/* Texte d'ajout rapide (sous-titre de la catégorie vide) : affiché
              ENTIÈREMENT, sans troncature — le bandeau occupe toute la largeur
              de la section (lg:col-span-full), il y a toujours assez de place. */}
          {subtitle && (
            <p className="mt-0.5 text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>{subtitle}</p>
          )}
        </div>
      </div>
      {/* Bouton d'ajout rapide : accent du thème actif (couleur uniquement). */}
      <button
        type="button"
        onClick={onAdd}
        className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-all hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--accent-strong)_60%,transparent)]"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--accent-soft) 18%, transparent)',
          borderColor: 'color-mix(in srgb, var(--accent-strong) 45%, transparent)',
          color: 'var(--accent-soft)',
        }}
      >
        <Plus size={14} strokeWidth={2.2} aria-hidden="true" />
        {t('dashboard.quickAdd')}
      </button>
    </div>
  )
}

/**
 * BENTO — CARTE PRINCIPALE (BANNIÈRE HORIZONTALE COMPACTE) : Disques / Bandes
 * dessinées, empilées en FLEX-COL (chacune `flex-1`) dans la COLUMNNE GAUCHE de la
 * section haute (lg:col-span-2). La pile s'équilibre verticalement : chaque
 * bannière grandit jusqu'à ce que la colonne gauche égale la hauteur de la colonne
 * droite (3 tuiles « À venir » flex-1) — et aucun espace ne peut rester vide car
 * tout le surplus est absorbé par flex-1. Photo dédiée plein cadre + overlay sombre
 * en dégradé, icône contextuelle lucide dans un chip
 * glassmorphism, stat (label CAPITALES ESPACÉES + chiffre font-black 3xl→4xl)
 * ancrée à gauche, ACTIONS RAPIDES (« Ajouter », « Tout voir ») ancrées à droite —
 * contenu aligné verticalement sur UNE ligne pour le gabarit bannière.
 * Survol : translation fluide hover:-translate-y-1 + HALO GLOW coloré (prop `glow`,
 * blur-2xl déporté hors du cadre, 0 → 75 % d'opacité) + shadow-xl. Architecture à
 * deux niveaux : le wrapper OUTER porte la translation / ombre / halo (sans
 * overflow-hidden — le halo doit déborder) ; la carte INNER (overflow-hidden
 * rounded-2xl) contient photo, overlay et contenu.
 */
function PrimaryStatCard({ to, icon, label, value, bgImage, glow, frame, chip, numberClass, addTo, tone, addLabel, className = '' }) {
  const { t } = useTranslation()
  // Bouton d'ajout rapide : props explicites (addTo / tone / addLabel) pour les
  // collections futures ; par défaut on reproduit EXACTEMENT le comportement
  // historique des deux tuiles d'origine (Disques → vinyles, BD → comics).
  const addPath = addTo ?? (to === '/collection' ? '/vinyles/nouveau' : '/comics/nouveau')
  const addTone = tone ?? (frame.includes('amber') ? 'amber' : 'teal')
  const addKey = addLabel ?? (to === '/collection' ? 'dashboard.addVinyl' : 'dashboard.addComic')
  return (
    <div className={`group relative min-h-0 rounded-2xl transition-all duration-300 ease-out hover:-translate-y-1 hover:shadow-xl hover:shadow-black/50 ${className}`}>
      {/* Halo lumineux : première couche peinte → derrière la carte ; déborde
          de 12 px (-inset-3), flou blur-2xl, couleur du domaine `glow`. */}
      <span aria-hidden="true" className={`pointer-events-none absolute -inset-3 rounded-[26px] opacity-0 blur-2xl transition-opacity duration-500 group-hover:opacity-75 ${glow}`} />
      {/* BANNIÈRE : h-full + min-h de repli (mobile, pile de cartes) ; en desktop
          le wrapper flex-1 de la colonne gauche s'étire et c'est lui qui fixe
          la hauteur (min-h-0 sur le wrapper → pas de min-content bloquant). */}
      <div className={`relative flex h-full min-h-[150px] flex-wrap items-center gap-y-2 overflow-hidden rounded-2xl border bg-night-950/50 px-6 transition-colors duration-300 ${frame}`}>
        {/* PHOTO DE FOND dédiée à la tuile (servie statiquement par public/img)
            + VEILLE SOMBRE : gradient slate-950/95 → night-950/40, plus dense
            en bas où vivent le label et les actions ; fade léger au survol
            (la photo « respire » sous la main, le texte reste lisible). */}
        <img src={bgImage} alt="" aria-hidden="true" loading="lazy" className="pointer-events-none absolute inset-0 h-full w-full object-cover transition-transform duration-700 group-hover:scale-[1.04]" />
        <span aria-hidden="true" className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-slate-950/95 via-night-950/75 to-night-950/35 transition-opacity duration-500 group-hover:opacity-80" />

        {/* Gauche : icône (chip verre) + stat, alignées en UNE ligne (bannière). */}
        <div className="relative flex min-w-0 shrink-0 items-center gap-3 sm:gap-4">
          <span className={`hidden h-12 w-12 shrink-0 items-center justify-center rounded-xl border bg-night-950/60 shadow-lg shadow-black/40 backdrop-blur-md sm:flex ${chip}`}>
            {icon}
          </span>
          {/* Statistique : label CAPITALES ESPACÉES + CHIFFRE gras, ancrés à gauche ;
              chiffre = lien direct vers la collection. */}
          <Link to={to} aria-label={`${label} — ${value}`} className="group/num min-w-0">
            <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-slate-200 drop-shadow-sm">{label}</p>
            <p className={`mt-1 text-3xl font-black leading-none tracking-tight transition-colors duration-300 sm:text-4xl group-hover/num:brightness-125 ${numberClass}`}>
              {value}
            </p>
          </Link>
        </div>

        {/* ACTIONS RAPIDES : bouton d'ajout (accent du domaine) + lien direct —
            ancrées à droite de la bannière (au lieu du bas dans le format carré). */}
        <span className="relative ml-auto flex shrink-0 flex-col items-end gap-1.5 sm:flex-row sm:items-center sm:gap-2">
          <QuickAction to={addPath} tone={addTone} state={{ from: { path: '/' } }}>
            <Plus size={14} strokeWidth={2.75} aria-hidden="true" />
            {t(addKey)}
          </QuickAction>
          <QuickAction to={to} tone="neutral">
            {t('common.viewAll')}
            <ArrowRight size={14} strokeWidth={2.5} aria-hidden="true" />
          </QuickAction>
        </span>
      </div>
    </div>
  )
}

/**
 * BOUTON D'ACTION RAPIDE des tuiles principales (pill compacte) : variante
 * `tone` = accent du domaine (ambre musique / teal littérature) ou NEUTRE pour
 * le lien « Tout voir ». Focus clavier visible ; stopPropagation inutile —
 * boutons et liens principaux sont des FRÈRES au DOM, pas imbriqués.
 */
function QuickAction({ to, tone = 'neutral', state, children }) {
  // Idem AddMediaDropdown : lecture locale RÉACTIVE du thème (la variable de
  // scope de Dashboard() n'est pas accessible ici — ancien ReferenceError).
  const comicTheme = useAppliedTheme() === 'comic-books'
  /* Surcharges inline : sous le thème « Comic Books » (photo jaune bg_comics.jpg),
     les pills translucides d'origine (bg-*-500/15 + texte clair) disparaissent sur la
     photo. Elles reprennent donc la charte UNIQUE des boutons d'action : JAUNE vif /
     or (bg-amber-400) + ENCRE NOIRE (text-slate-950) + liseré net — exactement la
     même couleur que les .btn-primary scellées dans themes/comic-books.css, quelle
     que soit la tuile. Autres thèmes : tons translucides du domaine d'origine
     (ambre musique / teal littérature / neutre). */
  const tones = comicTheme
    ? {
        amber: 'border-slate-950 bg-amber-400 text-slate-950 hover:bg-yellow-400',
        teal: 'border-slate-950 bg-amber-400 text-slate-950 hover:bg-yellow-400',
        rose: 'border-slate-950 bg-amber-400 text-slate-950 hover:bg-yellow-400',
        emerald: 'border-slate-950 bg-amber-400 text-slate-950 hover:bg-yellow-400',
        blue: 'border-slate-950 bg-amber-400 text-slate-950 hover:bg-yellow-400',
        white: 'border-slate-950 bg-amber-400 text-slate-950 hover:bg-yellow-400',
        neutral: 'border-slate-950 bg-amber-400 text-slate-950 hover:bg-yellow-400',
      }
    : {
        amber: 'border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25 hover:text-amber-100 focus-visible:ring-amber-500/60',
        teal: 'border-teal-500/40 bg-teal-500/15 text-teal-200 hover:bg-teal-500/25 hover:text-teal-100 focus-visible:ring-teal-500/60',
        violet: 'border-violet-500/40 bg-violet-500/15 text-violet-200 hover:bg-violet-500/25 hover:text-violet-100 focus-visible:ring-violet-500/60',
        rose: 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25 hover:text-rose-100 focus-visible:ring-rose-500/60',
        emerald: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25 hover:text-emerald-100 focus-visible:ring-emerald-500/60',
        blue: 'border-blue-500/40 bg-blue-500/15 text-blue-200 hover:bg-blue-500/25 hover:text-blue-100 focus-visible:ring-blue-500/60',
        // BLANC LUMINEUX (tuile JEUX DE RÔLE / PLATEAU) : bordure + halo blanc net,
        // fond translucide sombre pour la lisibilité du lettrage blanc au repos.
        white: 'border-white/70 bg-night-950/40 text-white shadow-[0_0_14px_rgba(255,255,255,0.35)] hover:bg-white/15 hover:shadow-[0_0_22px_rgba(255,255,255,0.55)] focus-visible:ring-white/70',
        neutral: 'border-white/10 bg-night-950/60 text-slate-300 hover:bg-night-800/80 hover:text-white focus-visible:ring-gold-500/60',
      }
  return (
    <Link
      to={to}
      state={state}
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider shadow-sm shadow-black/40 backdrop-blur-md transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 ${tones[tone]}`}
    >
      {children}
    </Link>
  )
}

/**
 * BOUTON UNIQUE « Ajouter un média » (header du tableau de bord).
 * FUSIONNE les anciens boutons séparés « Ajouter un disque » /
 * « Ajouter une BD » en un seul déclencheur + menu déroulant, prêt à
 * accueillir les futures collections sans toucher au layout :
 *   - Disque            -> /vinyles/nouveau  (actif)
 *   - BD                -> /comics/nouveau   (actif)
 *   - Livre             -> à venir           (grisé jusqu'à l'ouverture)
 *   - Jeu de Rôle/Plateaux -> à venir        (idem)
 *   - Jeu vidéo         -> à venir           (idem)
 * Les types non prêts sont grisés + badge « à venir » : structure anticipée,
 * désactivés tant que le routeur n'expose pas leurs pages. Fermeture au clic
 * extérieur / touche Échap via `useDismiss`. Icônes LUCIDE (Plus / ChevronDown)
 * — le chevron pivote à l'ouverture ; le panneau porte z-50 impératif (sort du
 * stacking context des tuiles du dashboard, cf. ancien doc).
 */
function AddMediaDropdown() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  // Clic extérieur / Échap (useDismiss) + SURVOL STABLE (useHoverClose) :
  // fermeture différée de 200 ms, annulée dès que la souris ré-entre dans la
  // zone bouton + panneau — les micro-mouvements du trajet bouton → menu ne
  // referment plus le menu, et un vrai retrait le ferme proprement (plus de
  // menu « collé ouvert » non plus).
  const ref = useDismiss(open, () => setOpen(false))
  const hover = useHoverClose(() => setOpen(false))
  // CORRECTION CRITIQUE : `comicTheme` n'existait que dans le scope de
  // Dashboard() — cette fonction (frère au DOM) la référençait → ReferenceError
  // à l'ouverture du menu = DÉMONTAGE TOTAL de la page React : c'est ce bug qui
  // a fait « disparaître » le bouton AJOUTER UN MÉDIA + les tuiles au dernier
  // correctif. On lit ici directement l'état réel du thème (attribut data-theme,
  // source de vérité — services/theme.js), même pattern que Dashboard().
  // Lecture RÉACTIVE (useAppliedTheme) : le lettrage du menu suit la bascule
  // de thème sans F5 (idem message de bienvenue).
  const comicTheme = useAppliedTheme() === 'comic-books'
  // Thème « Médiathèque » : les options ACTIVES du menu (actuelles et futures)
  // passent en ORANGE de la charte (#FF6B35, texte + icône) pour un contraste
  // parfait sur le papier clair du panneau ; les options « PROCHAINEMENT »
  // conservent leur style grisé/verrouillé d'origine. Inerte ailleurs.
  const libraryTheme = useAppliedTheme() === 'library'

  const options = [
    { to: '/vinyles/nouveau', label: t('dashboard.addMedia.vinyl'), enabled: true },
    { to: '/comics/nouveau', label: t('dashboard.addMedia.comic'), enabled: true },
    { to: '/livres-magazines/nouveau', label: t('dashboard.addMedia.book'), enabled: true },
    { to: '/jeux-plateau-jdr/nouveau', label: t('dashboard.addMedia.boardGame'), enabled: true },
    { to: '/jeux-video/nouveau', label: t('dashboard.addMedia.videoGame'), enabled: true },
    { to: '/films-series/nouveau', label: t('dashboard.addMedia.movie'), enabled: true },
  ]

  const pick = (opt) => {
    setOpen(false) // ferme AVANT la navigation (re-rendu / démontage propres)
    // Origine = dashboard : le formulaire y retourne après enregistrement/annulation.
    if (opt.enabled) navigate(opt.to, { state: { from: { path: '/' } } })
  }

  return (
    /* Zone de survol COMBINÉE (bouton + panneau flottant) : useHoverClose y
       gère l'ouverture/fermeture au survol avec un délai de 200 ms annulé à la
       ré-entrée — au lieu d'un onMouseLeave brut, le menu ne se fermait plus au
       moindre micro-mouvement entre le bouton et le panneau ; au lieu du
       simple clic-extérieur, il se referme aussi dès le vrai départ de la souris. */
    <div
      className="relative"
      ref={ref}
      onMouseEnter={hover.onMouseEnter}
      onMouseLeave={hover.onMouseLeave}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={!options.some((o) => o.enabled)}
        className={`btn-primary ${open ? 'ring-2 ring-gold-500/40' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Plus size={15} strokeWidth={2.75} aria-hidden="true" />
        {t('dashboard.addMedia.title')}
        <ChevronDown
          size={14}
          aria-hidden="true"
          className={`text-xs leading-none transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {/* Panneau : avant:absolute -top-1.5 h-1.5 = pont transparent comblant la
          marge mt-1.5, le passage vertical bouton → panneau reste CONTINU dans
          la zone de survol (avec le délai useHoverClose, aucun clignotement). */}
      {open && (
        <div
          role="menu"
          aria-label={t('dashboard.addMedia.title')}
          className="absolute right-0 top-full z-50 mt-1.5 w-72 max-w-[calc(100vw-2rem)] card !p-1.5 shadow-2xl shadow-black/50 before:absolute before:-top-1.5 before:left-0 before:h-1.5 before:w-full before:content-['']"
        >
          {options.map((opt) => (
            <button
              key={opt.to}
              type="button"
              role="menuitem"
              disabled={!opt.enabled}
              onClick={() => pick(opt)}
              title={opt.enabled ? undefined : t('dashboard.soonTitle')}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium transition ${
                opt.enabled
                  ? comicTheme
                    // Menu déroulant sur PAPIER (thème Comic Books) : encre du
                    // thème + survol jaune « splash » — jamais de slate clair.
                    ? 'text-[#191105] hover:bg-[#efe19a]/70'
                    : libraryTheme
                      // Thème « Médiathèque » : options ACTIVES en ORANGE de la
                      // charte (#FF6B35) — texte + icône (cf. TypeIcon) — pour
                      // un contraste parfait sur le papier clair du panneau ;
                      // survol = voile orange doux. S'applique automatiquement à
                      // TOUTES les options actives (actuelles et futures).
                      ? 'text-[#FF6B35] hover:bg-[#FF6B35]/10'
                      : 'text-slate-200 hover:bg-night-700/60 hover:text-white'
                  : 'cursor-not-allowed text-slate-500 hover:bg-transparent'
              }`}
            >
              {/* Icône Lucide par type + libellé + badge « prochainement ». */}
              <TypeIcon opt={opt} libraryTheme={libraryTheme} />
              <span className="truncate">{opt.label}</span>
              {!opt.enabled && (
                <span className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-300 bg-slate-200 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-black shadow-sm">
                  <Lock size={9} aria-hidden="true" />
                  {t('dashboard.soonTitle')}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Icône contextuelle Lucide par type de média dans le menu d'ajout. */
function TypeIcon({ opt, libraryTheme = false }) {
  const cls = 'shrink-0'
  // Thème « Médiathèque » : icônes des options ACTIVES en ORANGE de la charte
  // (#FF6B35) — même couleur que le texte (cf. AddMediaDropdown). Les options
  // « PROCHAINEMENT » conservent leur gris d'origine (hérité du bouton).
  const orange = libraryTheme && opt.enabled ? 'text-[#FF6B35]' : ''
  if (opt.to === '/vinyles/nouveau') return <Disc3 size={15} className={`${cls} ${orange || 'text-gold-400'}`} aria-hidden="true" />
  if (opt.to === '/comics/nouveau') return <BookOpen size={15} className={`${cls} ${orange || 'text-teal-400'}`} aria-hidden="true" />
  if (opt.to.startsWith('/livres')) return <Library size={15} className={`${cls} ${orange || 'text-rose-400'}`} aria-hidden="true" />
  if (opt.to.startsWith('/jeux-plateau-jdr')) return <Dices size={15} className={`${cls} ${orange || 'text-emerald-400'}`} aria-hidden="true" />
  if (opt.to.startsWith('/films-series')) return <Clapperboard size={15} className={`${cls} ${orange || 'text-blue-400'}`} aria-hidden="true" />
  return <Gamepad2 size={15} className={`${cls}`} aria-hidden="true" />
}


