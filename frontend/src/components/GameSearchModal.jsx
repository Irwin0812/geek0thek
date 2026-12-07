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
 * Modale de recherche de jeux vidéo par MOTS-CLÉS (formulaire d'ajout).
 *
 * Interroge les sources configurées côté backend — RAWG, STEAM, IGDB et
 * OPEN-SOURCE-GAMES — avec un filtre par source (cases à cocher) :
 *  - `searchStatus` (GET /api/games/search/status) indique quelles sources
 *    sont configurées ; les sources non configurées sont grisées dans le
 *    filtre (mais restent sélectionnables si l'admin les active plus tard).
 *  - `search({ q, limit, sources })` renvoie { success, data: [fiches],
 *    sources } — chaque fiche normalisée : { title, cover_url, platform,
 *    genre, developer, publisher, release_year, barcode, external_id, source }.
 *
 * Chaque résultat porte un BADGE DE SOURCE (RAWG / Steam / IGDB /
 * Open-Source-Games) et un clic sur la fiche PRÉ-REMPLIT le formulaire
 * (onPrefill) puis ferme la modale.
 *
 * GESTION DU FOCUS : après « Rechercher » (et à l'ouverture), le focus retourne
 * IMMÉDIATEMENT dans le champ de recherche avec le curseur en FIN de texte —
 * l'utilisateur peut corriger / élargir sa requête sans recliquer (pas de
 * focus volé par les résultats, pas de curseur au début du champ).
 */

// Sources proposées dans la modale (ordre d'affichage) + libellés.
const SOURCES = [
  { id: 'rawg', label: 'RAWG' },
  { id: 'steam', label: 'Steam' },
  { id: 'igdb', label: 'IGDB' },
  { id: 'open-source-games', label: 'Open-Source-Games' },
]

// Libellé d'une source (badge des résultats) — noms propres, non traduits.
export function sourceLabel(source) {
  const found = SOURCES.find((s) => s.id === source)
  return found ? found.label : String(source || '').replace(/-/g, ' ')
}

// Teinte du badge de source (stable par source, lisible sur tous les thèmes).
const SOURCE_TONES = {
  rawg: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  steam: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
  igdb: 'border-violet-500/40 bg-violet-500/15 text-violet-300',
  'open-source-games': 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
}

export default function GameSearchModal({ open, onClose, onPrefill }) {
  const { t } = useTranslation()
  const [q, setQ] = useState('')
  // Sources sélectionnées (défaut : toutes) — le backend ne consulte que les
  // sources configurées ET sélectionnées.
  const [selected, setSelected] = useState(() => SOURCES.map((s) => s.id))
  const [status, setStatus] = useState(null) // { rawg, steam, steam_library, igdb, 'open-source-games' }
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [results, setResults] = useState(null) // null = pas encore cherché ; [] = aucun résultat
  const [hasSearched, setHasSearched] = useState(false) // une recherche a été soumise (jamais de message « aucun résultat » à vide)
  const inputRef = useRef(null)

  // État de configuration des sources (une seule fois à l'ouverture).
  useEffect(() => {
    if (!open) return undefined
    let cancelled = false
    api.games
      .searchStatus()
      .then((data) => !cancelled && setStatus(data.sources || null))
      .catch(() => {})
    return () => { cancelled = true }
  }, [open])

  // FOCUS À L'OUVERTURE : le champ de recherche reçoit le focus (curseur en fin
  // de texte si une requête précédente est encore affichée).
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

  const runSearch = async (e) => {
    if (e && e.preventDefault) e.preventDefault()
    const query = q.trim()
    if (!query || loading) return
    setError('')
    setLoading(true)
    setResults(null)
    try {
      const data = await api.games.search({ q: query, limit: 20, sources: activeSources })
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

  const pick = (record) => {
    // Pré-remplit le formulaire puis ferme la modale.
    onPrefill?.(record)
    onClose()
  }

  const metaLine = useMemo(
    () => (r) => [r.platform, r.genre, r.developer, r.release_year ? String(r.release_year) : null].filter(Boolean).join(' · '),
    []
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
          <h2 className="text-lg font-extrabold text-white">{t('gameSearch.title')}</h2>
          <button onClick={onClose} className="btn-ghost !p-1.5" aria-label={t('common.close')}>✕</button>
        </div>

        {/* Barre de recherche + filtre par source */}
        <form onSubmit={runSearch} className="mt-4 space-y-3">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">
                <SearchIcon size={16} />
              </span>
              <input
                ref={inputRef}
                className="input !pl-10"
                placeholder={t('gameSearch.placeholder')}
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
              {t('gameSearch.sourcesLabel')}
            </span>
            {SOURCES.map((s) => {
              const configured = status ? Boolean(status[s.id]) : true
              return (
                <label
                  key={s.id}
                  className={`flex items-center gap-1.5 text-sm select-none ${configured ? 'cursor-pointer text-slate-300' : 'cursor-not-allowed text-slate-600'}`}
                  title={configured ? undefined : t('gameSearch.sourceNotConfigured')}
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
        </form>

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
              {t('gameSearch.noResults', { q })}
            </p>
          )}

          {!loading && results !== null && results.length > 0 && (
            <ul className="space-y-2">
              {results.map((r, i) => (
                <li key={`${r.source}-${r.external_id || r.barcode || i}`}>
                  <button
                    type="button"
                    onClick={() => pick(r)}
                    className="group flex w-full items-center gap-3 rounded-lg border border-night-600/60 bg-night-900/40 p-2.5 text-left transition hover:border-gold-500/50 hover:bg-night-700/40"
                  >
                    {/* Miniature */}
                    <div className="h-14 w-14 shrink-0 overflow-hidden rounded-md border border-night-600 bg-night-900">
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
