/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SearchIcon } from './icons.jsx'
import { api } from '../services/api.js'
import { toDisplayImageUrl } from '../services/imageUrl.js'

/**
 * Modale de recherche de films / séries (formulaire d'ajout).
 *
 * Deux modes de recherche, par ONGLETS :
 *  - MOTS-CLÉS : interroge les sources configurées côté backend — TMDb, OMDb
 *    et TVmaze — avec un filtre par source (cases à cocher) :
 *      - `searchStatus` (GET /api/movies/search/status) indique quelles
 *        sources sont configurées ; les sources non configurées sont grisées
 *        dans le filtre (TVmaze est une API publique, toujours active).
 *      - `search({ q, type, limit, sources })` renvoie { success, data:
 *        [fiches], sources } — chaque fiche normalisée : { title, entry_type,
 *        director_or_creator, release_year, runtime_minutes, seasons_count,
 *        genre, cover_url, external_id, imdb_id, source }.
 *  - IDENTIFIANT IMDB : `imdb(imdbId)` (GET /api/movies/search/imdb/:id) via
 *    OMDb — un seul résultat enrichi (détails complets).
 *
 * Chaque résultat porte un BADGE DE SOURCE (TMDb / OMDb / TVmaze) et un clic
 * sur la fiche PRÉ-REMPLIT le formulaire (onPrefill) puis ferme la modale.
 *
 * GESTION DU FOCUS : après « Rechercher » (et à l'ouverture), le focus retourne
 * IMMÉDIATEMENT dans le champ de recherche avec le curseur en FIN de texte —
 * l'utilisateur peut corriger / élargir sa requête sans recliquer (pas de
 * focus volé par les résultats, pas de curseur au début du champ).
 */

// Sources proposées dans la modale (ordre d'affichage) + libellés.
const SOURCES = [
  { id: 'tmdb', label: 'TMDb' },
  { id: 'omdb', label: 'OMDb' },
  { id: 'tvmaze', label: 'TVmaze' },
]

// Libellé d'une source (badge des résultats) — noms propres, non traduits.
export function sourceLabel(source) {
  const found = SOURCES.find((s) => s.id === source)
  return found ? found.label : String(source || '').replace(/-/g, ' ')
}

// Teinte du badge de source (stable par source, lisible sur tous les thèmes).
const SOURCE_TONES = {
  tmdb: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
  omdb: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  tvmaze: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
}

export default function MovieSearchModal({ open, onClose, onPrefill, entryType = 'movie' }) {
  const { t } = useTranslation()
  // Onglet actif : 'keywords' (mots-clés) | 'imdb' (identifiant IMDb).
  const [tab, setTab] = useState('keywords')
  const [q, setQ] = useState('')
  const [imdbId, setImdbId] = useState('')
  // TYPE d'entrée recherché : 'movie' | 'series'. Initialisé depuis la prop
  // `entryType` (le type courant du formulaire) ; le sélecteur de la modale
  // pilote à la fois la recherche (?type=) ET le pré-remplissage (record.entry_type).
  const [searchType, setSearchType] = useState(entryType === 'series' ? 'series' : 'movie')
  // Sources sélectionnées (défaut : toutes) — le backend ne consulte que les
  // sources configurées ET sélectionnées.
  const [selected, setSelected] = useState(() => SOURCES.map((s) => s.id))
  const [status, setStatus] = useState(null) // { tmdb, omdb, tvmaze }
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [results, setResults] = useState(null) // null = pas encore cherché ; [] = aucun résultat
  const [hasSearched, setHasSearched] = useState(false) // une recherche a été soumise (jamais de message « aucun résultat » à vide)
  const inputRef = useRef(null)

  // État de configuration des sources (une seule fois à l'ouverture).
  useEffect(() => {
    if (!open) return undefined
    let cancelled = false
    api.movies
      .searchStatus()
      .then((data) => !cancelled && setStatus(data.sources || null))
      .catch(() => {})
    return () => { cancelled = true }
  }, [open])

  // À l'ouverture : le type recherché repart du type courant du formulaire.
  useEffect(() => {
    if (!open) return undefined
    setSearchType(entryType === 'series' ? 'series' : 'movie')
  }, [open, entryType])

  // FOCUS À L'OUVERTURE : le champ de l'onglet actif reçoit le focus (curseur
  // en fin de texte si une requête précédente est encore affichée).
  useEffect(() => {
    if (!open) return undefined
    const timer = setTimeout(() => {
      const el = inputRef.current
      if (!el) return
      el.focus()
      const end = el.value.length
      el.setSelectionRange(end, end)
    }, 50)
    return () => clearTimeout(timer)
  }, [open])

  // FOCUS APRÈS « Rechercher » : dès que la recherche se termine (succès ou
  // échec), le focus retourne dans le champ avec le curseur en FIN — l'utilisateur
  // peut immédiatement corriger / élargir sa requête sans recliquer.
  useEffect(() => {
    if (!open || !loading && results === null) return undefined
    const el = inputRef.current
    if (!el) return undefined
    const timer = setTimeout(() => {
      el.focus()
      const end = el.value.length
      el.setSelectionRange(end, end)
    }, 30)
    return () => clearTimeout(timer)
  }, [loading, results, open])

  // Échap ferme la modale.
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const toggleSource = (id) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id]))

  // Seules les sources COCHÉES ET actives (configurées côté backend) sont
  // transmises : les sources grisées / non configurées ne sont JAMAIS envoyées.
  const activeSources = useMemo(
    () => selected.filter((id) => (status ? Boolean(status[id]) : true)),
    [selected, status]
  )

  // Recherche par MOTS-CLÉS (onglet « Mots-clés »).
  const runKeywordSearch = async (e) => {
    if (e && e.preventDefault) e.preventDefault()
    const query = q.trim()
    if (!query || loading) return
    setError('')
    setLoading(true)
    setResults(null)
    try {
      const data = await api.movies.search({ q: query, type: searchType, limit: 20, sources: activeSources })
      setResults(data.data || [])
      setHasSearched(true)
    } catch (err) {
      setError(err.message)
      setResults([])
      setHasSearched(false)
    } finally {
      setLoading(false)
    }
  }

  // Recherche par IDENTIFIANT IMDB (onglet « Identifiant IMDb ») : un seul
  // résultat enrichi via OMDb (404 propre si inconnu).
  const runImdbSearch = async (e) => {
    if (e && e.preventDefault) e.preventDefault()
    const id = imdbId.trim().toLowerCase()
    if (!id || loading) return
    setError('')
    setLoading(true)
    setResults(null)
    try {
      const data = await api.movies.imdb(id)
      setResults(data.data ? [data.data] : [])
      setHasSearched(true)
    } catch (err) {
      setError(err.message)
      setResults([])
      setHasSearched(false)
    } finally {
      setLoading(false)
    }
  }

  // CHAMP VIDÉ -> RÉINITIALISATION IMMÉDIATE : dès que l'utilisateur efface
  // entièrement la ligne de recherche, l'état « aucun résultat » / erreur
  // disparaît (jamais de message résiduel sur une requête vide).
  const onQueryChange = (value) => {
    setQ(value)
    if (value.trim() === '') {
      setHasSearched(false)
      setError('')
      setResults(null)
    }
  }

  const onImdbChange = (value) => {
    setImdbId(value)
    if (value.trim() === '') {
      setHasSearched(false)
      setError('')
      setResults(null)
    }
  }

  const pick = (record) => {
    // Pré-remplit le formulaire puis ferme la modale.
    onPrefill?.(record)
    onClose()
  }

  const metaLine = useMemo(
    () => (r) =>
      [
        r.entry_type === 'series' ? t('movieForm.typeSeries') : t('movieForm.typeMovie'),
        r.director_or_creator,
        r.genre,
        r.release_year ? String(r.release_year) : null,
      ].filter(Boolean).join(' · '),
    [t]
  )

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center p-4 bg-night-950/80 backdrop-blur-sm"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div role="dialog" aria-modal="true" className="card animate-fadein flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden p-5 sm:p-6">
        {/* En-tête : MÊME présentation de titre que la modale « Importer un Disque »
            (BarcodeModal) — casse normale, text-lg font-extrabold ; la couleur suit
            le thème actif via les règles [data-theme] .card h2 des thèmes. */}
        <div className="flex shrink-0 items-start justify-between gap-4 mb-4">
          <h2 className="text-lg font-extrabold text-white">{t('movieSearch.title')}</h2>
          <button onClick={onClose} className="btn-ghost !p-1.5" aria-label={t('common.close')}>✕</button>
        </div>

        {/* Onglets : mots-clés / identifiant IMDb */}
        <div className="mt-4 flex gap-1 border-b border-night-600/40">
          <button
            type="button"
            onClick={() => { setTab('keywords'); setError(''); setResults(null); setHasSearched(false) }}
            className={`rounded-t-md px-3 py-1.5 text-sm font-medium transition ${
              tab === 'keywords' ? 'bg-night-700/60 text-gold-300' : 'text-slate-400 hover:text-white'
            }`}
          >
            {t('movieSearch.tabKeywords')}
          </button>
          <button
            type="button"
            onClick={() => { setTab('imdb'); setError(''); setResults(null); setHasSearched(false) }}
            className={`rounded-t-md px-3 py-1.5 text-sm font-medium transition ${
              tab === 'imdb' ? 'bg-night-700/60 text-gold-300' : 'text-slate-400 hover:text-white'
            }`}
          >
            {t('movieSearch.tabImdb')}
          </button>
        </div>

        {/* Barre de recherche (selon l'onglet) + filtre par source */}
        {tab === 'keywords' ? (
          <form onSubmit={runKeywordSearch} className="mt-4 space-y-3">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">
                  <SearchIcon size={16} />
                </span>
                <input
                  ref={inputRef}
                  className="input !pl-10"
                  placeholder={t('movieSearch.placeholder')}
                  value={q}
                  onChange={(e) => onQueryChange(e.target.value)}
                  minLength={2}
                />
              </div>
              <button type="submit" className="btn-primary shrink-0" disabled={loading || q.trim().length < 2}>
                {loading ? t('common.searching') : t('common.search')}
              </button>
            </div>

            {/* Filtre par source : cases à cocher (toutes cochées par défaut).
                Les sources non configurées côté backend sont grisées. */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {t('movieSearch.sourcesLabel')}
              </span>
              {SOURCES.map((s) => {
                const configured = status ? Boolean(status[s.id]) : true
                return (
                  <label
                    key={s.id}
                    className={`flex items-center gap-1.5 text-sm select-none ${configured ? 'cursor-pointer text-slate-300' : 'cursor-not-allowed text-slate-600'}`}
                    title={configured ? undefined : t('movieSearch.sourceNotConfigured')}
                  >
                    <input
                      type="checkbox"
                      className="accent-gold-500"
                      checked={selected.includes(s.id)}
                      disabled={!configured}
                      onChange={() => toggleSource(s.id)}
                    />
                    {s.label}
                  </label>
                )
              })}
            </div>

            {/* Bascule segmentée de TYPE d'entrée (Film / Série) : placée SOUS la
                ligne des sources, IDENTIQUE à celle du formulaire (pleine largeur,
                onglet actif en pilule dorée pleine). Pilote la recherche
                (?type=movie|series) ET le pré-remplissage (record.entry_type) —
                l'utilisateur peut importer une série depuis un formulaire film sans
                changer le type du formulaire avant la recherche. */}
            <div className="space-y-1.5">
              <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {t('movieForm.typeField')}
              </span>
              <div className="flex gap-1 rounded-lg border border-night-600 p-1 bg-night-900/60">
                <button
                  type="button"
                  onClick={() => setSearchType('movie')}
                  aria-pressed={searchType !== 'series'}
                  className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition ${
                    searchType !== 'series' ? 'bg-gold-500/90 text-night-950' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {t('movieForm.typeMovie')}
                </button>
                <button
                  type="button"
                  onClick={() => setSearchType('series')}
                  aria-pressed={searchType === 'series'}
                  className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition ${
                    searchType === 'series' ? 'bg-gold-500/90 text-night-950' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {t('movieForm.typeSeries')}
                </button>
              </div>
            </div>
          </form>
        ) : (
          <form onSubmit={runImdbSearch} className="mt-4 space-y-3">
            <div className="flex gap-2">
              <input
                ref={inputRef}
                className="input flex-1 font-mono"
                placeholder={t('movieSearch.imdbPlaceholder')}
                value={imdbId}
                onChange={(e) => onImdbChange(e.target.value)}
                minLength={7}
              />
              <button type="submit" className="btn-primary shrink-0" disabled={loading || imdbId.trim().length < 7}>
                {loading ? t('common.searching') : t('common.search')}
              </button>
            </div>
          </form>
        )}

        {/* Corps : résultats / chargement / erreur */}
        <div className="mt-4 min-h-[120px] flex-1 overflow-y-auto pr-1">
          {error && (
            <p className="text-sm text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">{error}</p>
          )}

          {loading && (
            <div className="grid h-full min-h-[120px] place-items-center text-sm text-slate-400">
              {t('common.searching')}
            </div>
          )}

          {/* Aucun résultat — affiché UNIQUEMENT après une recherche effective
              (hasSearched) et jamais sur un champ vide. MÊME encadré d'alerte
              que la modale « Importer un Disque » (BarcodeModal). */}
          {!loading && hasSearched && results !== null && results.length === 0 && !error && (
            <p className="text-sm text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
              {tab === 'imdb' ? t('movieSearch.imdbNotFound', { id: imdbId }) : t('movieSearch.noResults', { q })}
            </p>
          )}

          {!loading && results !== null && results.length > 0 && (
            <ul className="space-y-2">
              {results.map((r, i) => (
                <li key={`${r.source}-${r.imdb_id || r.external_id || i}`}>
                  <button
                    type="button"
                    onClick={() => pick(r)}
                    className="group flex w-full items-center gap-3 rounded-lg border border-night-600/60 bg-night-900/40 p-2.5 text-left transition hover:border-gold-500/50 hover:bg-night-700/40"
                  >
                    {/* Miniature (affiche portrait) */}
                    <div className="h-16 w-12 shrink-0 overflow-hidden rounded-md border border-night-600 bg-night-900">
                      {r.cover_url ? (
                        <img
                          src={toDisplayImageUrl(r.cover_url)}
                          alt=""
                          loading="lazy"
                          className="h-full w-full object-cover"
                          onError={(e) => { e.currentTarget.style.visibility = 'hidden' }}
                        />
                      ) : (
                        <div className="grid h-full w-full place-items-center text-sm font-bold text-gold-400">
                          {(r.title || '?').trim().charAt(0).toUpperCase()}
                        </div>
                      )}
                    </div>

                    {/* Titre + méta */}
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-slate-100" title={r.title}>{r.title}</p>
                      {metaLine(r) && (
                        <p className="truncate text-xs text-slate-500">{metaLine(r)}</p>
                      )}
                    </div>

                    {/* Badge de source */}
                    <span className={`badge shrink-0 border ${SOURCE_TONES[r.source] || 'border-night-500/60 bg-night-700/80 text-slate-300'}`}>
                      {sourceLabel(r.source)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

        </div>
      </div>
    </div>
  )
}
