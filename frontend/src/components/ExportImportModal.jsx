/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../services/api.js'

/**
 * Boîte de dialogue « Exporter / Importer » (menu déroulant de l'avatar) :
 * sauvegarde & migration de la bibliothèque de l'utilisateur connecté, avec
 * DEUX formats et QUATRE onglets :
 *
 *  - ONGLET « Export JSON » — téléchargement d'une sauvegarde COMPLÈTE &
 *    RELATIONNELLE (GET /api/export/json -> Blob JSON) : disques, BD, artistes
 *    et séries avec leurs liens, pour une restauration fidèle.
 *  - ONGLET « Export CSV » — téléchargement d'une archive ZIP de fichiers CSV
 *    (GET /api/export/csv -> Blob ZIP : vinyls.csv, comics.csv, artists.csv,
 *    series.csv) pour manipulation dans Excel / Google Sheets / LibreOffice.
 *  - ONGLET « Import JSON » — sélection d'un fichier JSON exporté depuis
 *    Geek0thek, parsé côté client puis envoyé à POST /api/import/json.
 *  - ONGLET « Import CSV » — sélection d'UN fichier CSV (l'un des quatre de
 *    l'archive ZIP), parsé côté client (RFC 4180), puis ASSOCIATION des
 *    colonnes du fichier aux champs attendus (selects) avant envoi à
 *    POST /api/import/csv. Les en-têtes d'export sont identiques aux cibles
 *    de mapping : un fichier non modifié se pré-remplit automatiquement.
 *
 * Règles affichées : l'import est un AJOUT (jamais de mise à jour ni de
 * suppression) ; les doublons bloquants (code-barres / ISBN) sont sautés et
 * comptés dans le résultat.
 */

// Cibles du mapping d'import CSV par entité — clés IDENTIQUES aux en-têtes
// des fichiers CSV exportés (cf. backend/src/controllers/exportController.js),
// ce qui rend le cycle export -> édition -> import réversible sans re-mapping.
const TARGET_FIELDS = {
  vinyls: [
    { key: 'artist', required: true },
    { key: 'title', required: true },
    { key: 'genre' },
    { key: 'label' },
    { key: 'release_date' },
    { key: 'barcode' },
    { key: 'acquired_date' },
    { key: 'track_count' },
    { key: 'tracklist' },
    { key: 'disc_type' },
    { key: 'is_special_edition' },
    { key: 'is_picture_disc' },
    { key: 'discs_count' },
    { key: 'color' },
    { key: 'notes' },
  ],
  comics: [
    { key: 'title', required: true },
    { key: 'series' },
    { key: 'tome_number' },
    { key: 'authors', required: true },
    { key: 'illustrators' },
    { key: 'publisher', required: true },
    { key: 'release_date' },
    { key: 'genre' },
    { key: 'isbn' },
    { key: 'added_date' },
    { key: 'is_special_edition' },
    { key: 'is_signed' },
    { key: 'synopsis' },
  ],
  games: [
    { key: 'title', required: true },
    { key: 'platform' },
    { key: 'developer' },
    { key: 'publisher' },
    { key: 'release_year' },
    { key: 'genre' },
    { key: 'format' },
    { key: 'collection' },
    { key: 'status' },
    { key: 'condition' },
    { key: 'pegi' },
    { key: 'source' },
    { key: 'external_id' },
    { key: 'steam_appid' },
    { key: 'igdb_id' },
    { key: 'barcode' },
    { key: 'added_date' },
    { key: 'notes' },
  ],
  books: [
    { key: 'title', required: true },
    { key: 'entry_type' },
    { key: 'series_or_magazine' },
    { key: 'issue_number' },
    { key: 'periodicity' },
    { key: 'publication_date' },
    { key: 'release_year' },
    { key: 'author_or_publisher' },
    { key: 'isbn_issn' },
    { key: 'genre' },
    { key: 'format' },
    { key: 'collection' },
    { key: 'status' },
    { key: 'condition' },
    { key: 'added_date' },
    { key: 'notes' },
  ],
  tabletop: [
    { key: 'title', required: true },
    { key: 'entry_type' },
    { key: 'system_or_designer' },
    { key: 'publisher' },
    { key: 'release_year' },
    { key: 'players_min' },
    { key: 'players_max' },
    { key: 'playtime_minutes' },
    { key: 'min_age' },
    { key: 'genre_mechanic' },
    { key: 'format' },
    { key: 'collection' },
    { key: 'status' },
    { key: 'condition' },
    { key: 'source' },
    { key: 'external_id' },
    { key: 'added_date' },
    { key: 'notes' },
  ],
  movies: [
    { key: 'title', required: true },
    { key: 'entry_type' },
    { key: 'original_title' },
    { key: 'director_or_creator' },
    { key: 'release_year' },
    { key: 'runtime_minutes' },
    { key: 'seasons_count' },
    { key: 'genre' },
    { key: 'format' },
    { key: 'collection' },
    { key: 'status' },
    { key: 'condition' },
    { key: 'imdb_id' },
    { key: 'tmdb_id' },
    { key: 'tvmaze_id' },
    { key: 'source' },
    { key: 'external_id' },
    { key: 'added_date' },
    { key: 'notes' },
  ],
  artists: [
    { key: 'name', required: true },
    { key: 'image_url' },
    { key: 'genre' },
  ],
  series: [
    { key: 'name', required: true },
    { key: 'image_url' },
  ],
}

const ENTITY_KEYS = ['vinyls', 'comics', 'games', 'books', 'tabletop', 'movies', 'artists', 'series']

/**
 * Parseur CSV RFC 4180 minimaliste (côté client) : champs entre guillemets,
 * guillemets échappés (« "" »), séparateur virgule, fins de ligne CRLF / LF /
 * CR, BOM éventuel. Renvoie { headers: string[], rows: string[][] } (les
 * lignes sont alignées sur les en-têtes ; cellules manquantes = '').
 */
function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1) // BOM UTF-8
  const rows = []
  let row = []
  let cell = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++ } else inQuotes = false
      } else cell += ch
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      cell = ''
      rows.push(row)
      row = []
    } else cell += ch
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row) }
  const nonEmpty = rows.filter((r) => r.some((c) => String(c).trim() !== ''))
  if (nonEmpty.length === 0) return { headers: [], rows: [] }
  const headers = nonEmpty[0].map((h) => String(h).trim())
  const dataRows = nonEmpty.slice(1).map((r) => headers.map((_, idx) => String(r[idx] ?? '')))
  return { headers, rows: dataRows }
}

/** Téléchargement d'un Blob côté client (a[download] + URL révoquée). */
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const dateStamp = () => new Date().toISOString().slice(0, 10)

export default function ExportImportModal({ open, onClose }) {
  const { t } = useTranslation()

  // ---- onglet actif : 'export-json' (défaut) | 'export-csv' | 'import-json' | 'import-csv'
  const [tab, setTab] = useState('export-json')

  // ---- exports -------------------------------------------------------------
  const [exporting, setExporting] = useState(false)

  // ---- import JSON ----------------------------------------------------------
  const jsonInputRef = useRef(null)
  const [jsonDoc, setJsonDoc] = useState(null) // document parsé (objet)
  const [jsonFileName, setJsonFileName] = useState('')
  const [importingJson, setImportingJson] = useState(false)

  // ---- import CSV -----------------------------------------------------------
  const csvInputRef = useRef(null)
  const [csvFileName, setCsvFileName] = useState('')
  const [entityType, setEntityType] = useState('vinyls') // type de données du fichier
  const [csvData, setCsvData] = useState(null) // { headers, rows } parsé
  // mapping : cible (clé TARGET_FIELDS) -> nom d'en-tête du fichier ('' = ignorée)
  const [mapping, setMapping] = useState({})
  const [importingCsv, setImportingCsv] = useState(false)

  // ---- état partagé ---------------------------------------------------------
  const [error, setError] = useState('')
  const [result, setResult] = useState(null) // compteurs d'import { vinyls, comics, artists, series, skipped }

  if (!open) return null

  const close = () => {
    setTab('export-json')
    setExporting(false)
    setJsonDoc(null)
    setJsonFileName('')
    setImportingJson(false)
    setCsvFileName('')
    setEntityType('vinyls')
    setCsvData(null)
    setMapping({})
    setImportingCsv(false)
    setError('')
    setResult(null)
    onClose()
  }

  // Changement d'onglet : on réinitialise l'erreur et le résultat (les fichiers
  // déjà chargés sont conservés : basculer ne refait pas la lecture).
  const switchTab = (next) => {
    if (next === tab) return
    setTab(next)
    setError('')
    setResult(null)
  }

  // ----- EXPORTS --------------------------------------------------------------

  const doExportJson = async () => {
    if (exporting) return
    setError('')
    setExporting(true)
    try {
      const blob = await api.exportImport.exportJson()
      downloadBlob(blob, `geek0thek-library-${dateStamp()}.json`)
    } catch (err) {
      setError(err.message)
    } finally {
      setExporting(false)
    }
  }

  const doExportCsv = async () => {
    if (exporting) return
    setError('')
    setExporting(true)
    try {
      const blob = await api.exportImport.exportCsv()
      downloadBlob(blob, `geek0thek-library-${dateStamp()}.zip`)
    } catch (err) {
      setError(err.message)
    } finally {
      setExporting(false)
    }
  }

  // ----- IMPORT JSON ----------------------------------------------------------

  const onJsonFilePicked = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = '' // permet de re-sélectionner le même fichier
    if (!file) return
    setError('')
    setResult(null)
    try {
      const doc = JSON.parse(await file.text())
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error()
      setJsonDoc(doc)
      setJsonFileName(file.name)
    } catch {
      setJsonDoc(null)
      setJsonFileName('')
      setError(t('exportModal.errorInvalidJson'))
    }
  }

  const doImportJson = async () => {
    if (importingJson) return
    if (!jsonDoc) {
      setError(t('exportModal.errorNoFile'))
      return
    }
    setError('')
    setResult(null)
    setImportingJson(true)
    try {
      const res = await api.exportImport.importJson(jsonDoc)
      setResult(res)
    } catch (err) {
      setError(err.message)
    } finally {
      setImportingJson(false)
    }
  }

  // ----- IMPORT CSV -----------------------------------------------------------

  // Lecture + parsing du fichier CSV choisi, puis PRÉ-REMPLISSAGE du mapping :
  // chaque cible dont le nom d'en-tête existe (insensible à la casse) est
  // associée automatiquement — un fichier exporté non modifié est donc prêt à
  // importer sans aucune manipulation.
  const onCsvFilePicked = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setError('')
    setResult(null)
    try {
      const parsed = parseCsv(await file.text())
      setCsvData(parsed)
      setCsvFileName(file.name)
      const lower = new Map(parsed.headers.map((h, i) => [h.toLowerCase(), i]))
      const auto = {}
      for (const f of TARGET_FIELDS[entityType]) {
        const idx = lower.get(f.key.toLowerCase())
        if (idx != null) auto[f.key] = parsed.headers[idx]
      }
      setMapping(auto)
    } catch {
      setCsvData(null)
      setCsvFileName('')
      setError(t('exportModal.errorEmptyCsv'))
    }
  }

  // Changement du type de données : on re-parsé le fichier déjà chargé (le cas
  // échéant) avec les cibles du nouveau type — le mapping est reconstruit.
  const changeEntityType = (next) => {
    setEntityType(next)
    setError('')
    setResult(null)
    if (!csvData) return
    const lower = new Map(csvData.headers.map((h, i) => [h.toLowerCase(), i]))
    const auto = {}
    for (const f of TARGET_FIELDS[next]) {
      const idx = lower.get(f.key.toLowerCase())
      if (idx != null) auto[f.key] = csvData.headers[idx]
    }
    setMapping(auto)
  }

  const setMapped = (targetKey, headerName) => {
    setMapping((m) => ({ ...m, [targetKey]: headerName }))
    setError('')
  }

  // Lignes prêtes à envoyer : chaque ligne CSV devient un objet dont les clés
  // sont les CIBLES du mapping (les valeurs viennent des colonnes associées).
  const buildCsvPayload = () => {
    const fields = TARGET_FIELDS[entityType]
    const rows = csvData.rows.map((r) => {
      const obj = {}
      for (const f of fields) {
        const src = mapping[f.key]
        if (!src) continue
        const idx = csvData.headers.indexOf(src)
        if (idx >= 0) obj[f.key] = r[idx]
      }
      return obj
    })
    return { [entityType]: rows }
  }

  const doImportCsv = async () => {
    if (importingCsv) return
    if (!csvData || csvData.rows.length === 0) {
      setError(t('exportModal.errorEmptyCsv'))
      return
    }
    for (const f of TARGET_FIELDS[entityType]) {
      if (f.required && !mapping[f.key]) {
        setError(t('exportModal.errorMissingRequired'))
        return
      }
    }
    setError('')
    setResult(null)
    setImportingCsv(true)
    try {
      const res = await api.exportImport.importCsv(buildCsvPayload())
      setResult(res)
    } catch (err) {
      setError(err.message)
    } finally {
      setImportingCsv(false)
    }
  }

  // Aperçu : colonnes MAPPÉES (dans l'ordre des cibles) + 5 premières lignes.
  const mappedFields = csvData
    ? TARGET_FIELDS[entityType].filter((f) => mapping[f.key])
    : []
  const anyBusy = exporting || importingJson || importingCsv

  // Onglets : l'onglet ACTIF porte un fond CLAIR / ACCENTUÉ vif + texte ENCRE
  // foncé (contraste élevé) — jamais de fond sombre sur texte clair, quel que
  // soit le thème actif. Les couleurs sont des hex OPAQUES en !important :
  // elles écrasent à la fois les utilitaires Tailwind du JSX et les règles
  // non-couchées des thèmes (src/themes/*.css, importés après index.css).
  const tabBtnCls = (active) =>
    `px-3 py-2 text-xs sm:text-sm font-bold rounded-t-lg transition-colors ${
      active
        ? '!bg-[#f8fafc] !text-[#0f172a] border border-b-0 !border-[#0f172a]/40'
        : 'text-slate-400 hover:text-white border border-transparent border-b-0'
    }`

  return (
    <div
      className="fixed inset-0 z-[60] grid place-items-center p-4 bg-black/80"
      onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}
    >
      {/* Carte OPAQUE : fond opaque dédié à la modale (variable --export-modal-bg,
          100 % opaque dans les 6 thèmes — cf. src/themes/*.css) + suppression du
          backdrop-blur de la classe .card — AUCUN contenu d'arrière-plan ne
          filtre à travers la modale, sur les 4 thèmes (Geek0thek, Bandes
          dessinées, Disquaires, Néon). Le voile bg-black/80 (z-[60], au-dessus
          du header sticky z-40) assombrit proprement la page derrière sans flou. */}
      <div role="dialog" aria-modal="true" className="card export-import-modal !bg-[var(--export-modal-bg)] !backdrop-blur-none w-full max-w-2xl p-6 shadow-2xl shadow-black/50 flex flex-col max-h-[90vh]">
        <div className="flex items-start justify-between gap-4 mb-4">
          <div>
            <h2 className="text-lg font-extrabold text-white">{t('exportModal.title')}</h2>
          </div>
          <button onClick={close} className="btn-ghost !p-1.5" aria-label={t('common.close')}>✕</button>
        </div>

        {/* Onglets : Export JSON | Export CSV | Import JSON | Import CSV */}
        <div className="flex flex-wrap gap-1 border-b border-night-600/60 mb-4" role="tablist" aria-label={t('exportModal.title')}>
          <button type="button" role="tab" aria-selected={tab === 'export-json'} className={tabBtnCls(tab === 'export-json')} onClick={() => switchTab('export-json')}>
            {t('exportModal.tabExportJson')}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'export-csv'} className={tabBtnCls(tab === 'export-csv')} onClick={() => switchTab('export-csv')}>
            {t('exportModal.tabExportCsv')}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'import-json'} className={tabBtnCls(tab === 'import-json')} onClick={() => switchTab('import-json')}>
            {t('exportModal.tabImportJson')}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'import-csv'} className={tabBtnCls(tab === 'import-csv')} onClick={() => switchTab('import-csv')}>
            {t('exportModal.tabImportCsv')}
          </button>
        </div>

        <div className="overflow-y-auto min-h-0">
          {/* ------------------------------ EXPORT JSON ----------------------- */}
          {tab === 'export-json' && (
            <div className="space-y-4">
              <p className="text-sm text-slate-300">{t('exportModal.exportJsonDesc')}</p>
              <button className="btn-primary" onClick={doExportJson} disabled={anyBusy}>
                {exporting ? t('exportModal.exporting') : t('exportModal.downloadJsonBtn')}
              </button>
            </div>
          )}

          {/* ------------------------------ EXPORT CSV ------------------------ */}
          {tab === 'export-csv' && (
            <div className="space-y-4">
              <p className="text-sm text-slate-300">{t('exportModal.exportCsvDesc')}</p>
              <button className="btn-primary" onClick={doExportCsv} disabled={anyBusy}>
                {exporting ? t('exportModal.exporting') : t('exportModal.downloadCsvBtn')}
              </button>
            </div>
          )}

          {/* ------------------------------ IMPORT JSON ----------------------- */}
          {tab === 'import-json' && (
            <div className="space-y-4">
              <p className="text-sm text-slate-300">{t('exportModal.importJsonDesc')}</p>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-slate-400">{t('exportModal.jsonFileLabel')}</span>
                <input ref={jsonInputRef} type="file" accept=".json,application/json" className="hidden" onChange={onJsonFilePicked} />
                <button type="button" className="btn-ghost" onClick={() => jsonInputRef.current?.click()} disabled={anyBusy}>
                  {t('exportModal.chooseFileBtn')}
                </button>
                {jsonFileName && (
                  <span className="text-xs font-mono text-gold-300 truncate max-w-52">{jsonFileName}</span>
                )}
              </div>
              <button className="btn-primary" onClick={doImportJson} disabled={anyBusy || !jsonDoc}>
                {importingJson ? t('exportModal.importing') : t('exportModal.importBtn')}
              </button>
            </div>
          )}

          {/* ------------------------------ IMPORT CSV ------------------------ */}
          {tab === 'import-csv' && (
            <div className="space-y-4">
              <p className="text-sm text-slate-300">{t('exportModal.importCsvDesc')}</p>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-slate-400">{t('exportModal.csvFileLabel')}</span>
                <input ref={csvInputRef} type="file" accept=".csv,text/csv" className="hidden" onChange={onCsvFilePicked} />
                <button type="button" className="btn-ghost" onClick={() => csvInputRef.current?.click()} disabled={anyBusy}>
                  {t('exportModal.chooseFileBtn')}
                </button>
                {csvFileName && (
                  <span className="text-xs font-mono text-gold-300 truncate max-w-52">{csvFileName}</span>
                )}
              </div>

              {/* Type de données du fichier choisi (un des 4 fichiers de l'archive ZIP) */}
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="export-csv-entity" className="text-sm text-slate-400">
                  {t('exportModal.fileTypeLabel')}
                </label>
                <select
                  id="export-csv-entity"
                  className="input !w-auto"
                  value={entityType}
                  onChange={(e) => changeEntityType(e.target.value)}
                  disabled={anyBusy}
                >
                  {ENTITY_KEYS.map((k) => (
                    <option key={k} value={k}>{t(`exportModal.type${k[0].toUpperCase()}${k.slice(1)}`)}</option>
                  ))}
                </select>
              </div>

              {/* Mapping des colonnes : une ligne par CIBLE, select = colonne du fichier */}
              {csvData && csvData.headers.length > 0 && (
                <div className="space-y-3">
                  <p className="text-xs text-slate-500">{t('exportModal.rowsDetected', { count: csvData.rows.length })}</p>
                  <div>
                    <p className="text-sm font-bold text-white mb-2">{t('exportModal.mappingTitle')}</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5">
                      {TARGET_FIELDS[entityType].map((f) => (
                        <label key={f.key} className="flex items-center justify-between gap-2 text-xs">
                          <span className={`truncate ${f.required ? 'text-white font-semibold' : 'text-slate-400'}`}>
                            {f.key}
                            {f.required && <span className="text-gold-400"> {t('exportModal.requiredMark')}</span>}
                          </span>
                          <select
                            className="input !w-auto !py-1 !text-xs max-w-36"
                            value={mapping[f.key] || ''}
                            onChange={(e) => setMapped(f.key, e.target.value)}
                            disabled={anyBusy}
                          >
                            <option value="">{t('exportModal.ignoreOption')}</option>
                            {csvData.headers.map((h) => (
                              <option key={h} value={h}>{h}</option>
                            ))}
                          </select>
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Aperçu : colonnes mappées + 5 premières lignes */}
                  {mappedFields.length > 0 && csvData.rows.length > 0 && (
                    <div>
                      <p className="text-sm font-bold text-white mb-2">{t('exportModal.previewTitle')}</p>
                      <div className="overflow-x-auto border border-night-600/60 rounded-lg">
                        <table className="w-full text-[11px]">
                          <thead>
                            <tr className="bg-night-800/70 text-left">
                              {mappedFields.map((f) => (
                                <th key={f.key} className="px-2 py-1.5 font-semibold text-slate-300 whitespace-nowrap">{f.key}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {csvData.rows.slice(0, 5).map((r, i) => (
                              <tr key={i} className="border-t border-night-700/40">
                                {mappedFields.map((f) => {
                                  const idx = csvData.headers.indexOf(mapping[f.key])
                                  return (
                                    <td key={f.key} className="px-2 py-1 text-slate-400 max-w-40 truncate" title={idx >= 0 ? r[idx] : ''}>
                                      {idx >= 0 ? r[idx] : ''}
                                    </td>
                                  )
                                })}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <button className="btn-primary" onClick={doImportCsv} disabled={anyBusy || !csvData || csvData.rows.length === 0}>
                {importingCsv ? t('exportModal.importing') : t('exportModal.importBtn')}
              </button>
            </div>
          )}

          {/* Erreur (tous onglets) */}
          {error && (
            <p className="mt-4 text-sm text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
              {error}
            </p>
          )}

          {/* Résultat d'import : compteurs (tous onglets) */}
          {result && !error && (
            <div className="mt-4 text-sm bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2 space-y-0.5">
              <p className="font-bold text-emerald-300">{t('exportModal.resultTitle')}</p>
              {result.vinyls > 0 && <p className="text-slate-300">{t('exportModal.resultVinyls', { count: result.vinyls })}</p>}
              {result.comics > 0 && <p className="text-slate-300">{t('exportModal.resultComics', { count: result.comics })}</p>}
              {result.games > 0 && <p className="text-slate-300">{t('exportModal.resultGames', { count: result.games })}</p>}
              {result.books > 0 && <p className="text-slate-300">{t('exportModal.resultBooks', { count: result.books })}</p>}
              {result.tabletop > 0 && <p className="text-slate-300">{t('exportModal.resultTabletop', { count: result.tabletop })}</p>}
              {result.movies > 0 && <p className="text-slate-300">{t('exportModal.resultMovies', { count: result.movies })}</p>}
              {result.artists > 0 && <p className="text-slate-300">{t('exportModal.resultArtists', { count: result.artists })}</p>}
              {result.series > 0 && <p className="text-slate-300">{t('exportModal.resultSeries', { count: result.series })}</p>}
              {result.skipped > 0 && <p className="text-amber-300">{t('exportModal.resultSkipped', { count: result.skipped })}</p>}
            </div>
          )}
        </div>

        <div className="mt-6 flex justify-end">
          <button className="btn-ghost" onClick={close}>{t('common.cancel')}</button>
        </div>
      </div>
    </div>
  )
}
