/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import i18n from '../i18n/i18n.js'
import { api } from '../services/api.js'
import { toDisplayImageUrl } from '../services/imageUrl.js'
import IsbnModal from '../components/IsbnModal.jsx'
import { analyzeImageFile } from '../utils/imageQuality.js'
import ImageQualityNotice from '../components/ImageQualityNotice.jsx'
import { ChevronDown } from 'lucide-react'

// « DATE D'AJOUT » du jour (temps local), format AAAA-MM-JJ strict :
// sert de valeur par défaut au champ lors de la création d'une nouvelle BD.
function todayIso() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// Valeurs possibles du champ « Genre » (menu déroulant) :
// remplace l'ancienne zone de texte libre.
const GENRE_OPTIONS = ['Bande Dessinée', 'Comics', 'Manga', 'Autres']

// Option sélectionnée par défaut lors de l'ajout / l'initialisation du formulaire.
const DEFAULT_GENRE = 'Bande Dessinée'

// Garantit que le genre chargé (édition) ou pré-rempli (ISBN) correspond bien
// à une option du menu : les valeurs connues sont conservées, tandis que toute
// valeur vide, indéfinie ou inconnue (anciennes saisies libres, NULL en base…)
// retombe sur la valeur par défaut « Bande Dessinée » — jamais sur « Autres ».
function normalizeGenre(value) {
  const s = String(value || '').trim()
  if (!s) return DEFAULT_GENRE
  return GENRE_OPTIONS.includes(s) ? s : DEFAULT_GENRE
}

// Clés normalisées INDÉPENDANTES de la langue des champs « Format » et
// « Collection » (stockées telles quelles en base, colonnes comics.format /
// comics.collection) : l'affichage est traduit via i18n (comicForm.formats.*
// / comicForm.collections.*) selon la langue de l'utilisateur.
const FORMAT_KEYS = ['broche', 'cartonne', 'relie', 'numerique']
const COLLECTION_KEYS = ['coffret', 'integrale']

// Garantit qu'une valeur chargée (édition) correspond bien à une clé du menu :
// les clés connues sont conservées, toute autre valeur (vide, NULL en base…)
// retombe sur '' (placeholder vide — jamais de valeur inventée).
function normalizeFormat(value) {
  const s = String(value || '').trim()
  return FORMAT_KEYS.includes(s) ? s : ''
}

function normalizeCollection(value) {
  const s = String(value || '').trim()
  return COLLECTION_KEYS.includes(s) ? s : ''
}

// TOTAL D'ALBUMS de la série (menu déroulant 1–99 du formulaire, vide = « non
// renseigné ») : plus aucun comptage automatique Open Library / Google Books —
// la valeur est saisie MANUELLEMENT et écrite sur l'entité Série
// (series.total_albums) par le backend. '' = placeholder vide (colonne NULL).
const TOTAL_ALBUMS_OPTIONS = Array.from({ length: 99 }, (_, i) => String(i + 1))

function normalizeTotalAlbums(value) {
  const n = Number.parseInt(String(value ?? '').trim(), 10)
  return Number.isInteger(n) && n >= 1 && n <= 99 ? String(n) : ''
}

const EMPTY = {
  title: '',
  series: '',
  tomeNumber: '',
  totalAlbums: '',
  authors: '',
  illustrators: '',
  publisher: '',
  releaseDate: '',
  genre: DEFAULT_GENRE,
  isbn: '',
  // Menus déroulants « Format » / « Collection » : '' = placeholder vide
  // (colonne NULL en base) — même comportement que le select de couleur vinyle.
  format: '',
  collection: '',
  synopsis: '',
  addedDate: todayIso(),
  isSpecialEdition: false,
  isSigned: false,
}

// Normalise une valeur « image » pour l'affichage (<img src>) — délégué au
// helper centralisé services/imageUrl.js :
//  - un chemin local (ex. "/uploads/comics/cover-xxx.jpg") est renvoyé RELATIF
//    (résolu contre l'origine courante — jamais de hôte codé en dur) ;
//  - une URL distante (http/https) passe par le proxy d'image du backend
//    (MÊME ORIGINE) pour éviter le Mixed Content et les blocages CORS /
//    hotlinking des CDN tiers.
// Renvoie '' (et non null) pour préserver le contrat historique de l'état.
function toDisplayCover(coverUrl) {
  return toDisplayImageUrl(coverUrl) || ''
}

// Clé de comparaison entre deux adresses d'images désignant la MÊME ressource :
// retire le protocole + origine (un chemin stocké sans origine et une URL
// absolue du site doivent être considérés identiques). Vide si aucune valeur.
function imgKey(value) {
  const s = String(value || '').trim()
  if (!s) return ''
  return s.replace(/^https?:\/\/[^/]+/i, '')
}

// Chemin LOCAL STOCKÉ en base (/uploads/…) d'une image portée par le state :
// unique « valeur courante » jamais renvoyée au backend comme coverRemoteUrl /
// seriesImageRemoteUrl. Tout ce qui n'est PAS un chemin local stocké (URL
// distante saisie, emblème par défaut /img/no_title.jpg, vide) renvoie '' :
// le backend applique alors sa propre règle (conservation de la valeur en base
// — jamais d'écrasement par null, jamais de re-téléchargement inutile). C'est
// ce qui garantit l'INDÉPENDANCE TOTALE couverture du tome ↔ image de série :
// aucune des deux colonnes n'est « conservée » via l'autre.
function storedLocalPath(value) {
  const p = imgKey(value)
  return p.startsWith('/uploads/') ? p : ''
}

// DISSOCIATION SÉRIE ↔ TOME — garde stricte du formulaire : indique si une
// valeur « image de série » est EN FAIT la couverture du volume (celle en
// base ou celle soumise). Une telle valeur est INTERDITE à deux endroits :
//  - elle ne pré-remplit JAMAIS l'aperçu du champ « Image de la série »
//    (initialement, à la charge des données, ni après un enregistrement) ;
//  - elle n'est JAMAIS renvoyée au backend comme `seriesImageRemoteUrl` —
//    à défaut d'une vraie image de série, le champ reste VIDE (l'aperçu
//    s'affiche alors sur l'image par défaut img/no_title.jpg).
function sameAsCover(seriesImg, cover) {
  const a = imgKey(seriesImg)
  if (!a) return false
  const b = imgKey(cover)
  return Boolean(b) && a === b
}

/* Emblème par défaut des séries sans image locale (repli propre servie en
   statique, même visuel que sur les tuiles « Mes BD »). */
const IMG_NO_TITLE = '/img/no_title.jpg'

// Garantit un format AAAA-MM-JJ strict exploitable par <input type="date">
// (complète à -01-01 quand la date partielle arrive en AAAA ou AAAA-MM).
function toIsoDate(value) {
  const s = String(value || '').trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const pad = (n) => String(n).padStart(2, '0')
  const m = s.match(/^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/)
  if (m) return `${m[1]}-${m[2] ? pad(Number(m[2])) : '01'}-${m[3] ? pad(Number(m[3])) : '01'}`
  const y = s.match(/\b(\d{4})\b/)
  if (y) return `${y[1]}-01-01`
  return s
}

export default function AddComic() {
  const { id } = useParams()
  const isEdit = Boolean(id)
  const navigate = useNavigate()
  const location = useLocation()
  const [params] = useSearchParams()
  // Vue d'ORIGINE capturée à l'ouverture du formulaire : émise par la page
  // source via location.state.from ({ path, view }) — destination du retour
  // après ENREGISTREMENT et ANNULATION. null si ouvert directement (URL/reload).
  const [origin] = useState(() => location.state?.from || null)
  const { t } = useTranslation()

  // Options « Format » / « Collection » : libellé traduit (i18n). L'ordre des
  // options est FIXE (ordre des clés normalisées — broché/cartonné/relié et
  // coffret/intégrale, alphabétique en français) : la clé stockée en base reste
  // la même quelle que soit la langue d'affichage.
  const formatOptions = useMemo(
    () => FORMAT_KEYS.map((key) => ({ key, label: t(`comicForm.formats.${key}`) })),
    [t]
  )
  const collectionOptions = useMemo(
    () => COLLECTION_KEYS.map((key) => ({ key, label: t(`comicForm.collections.${key}`) })),
    [t]
  )

  const [form, setForm] = useState(EMPTY)
  const [file, setFile] = useState(null)
  // Image / logo de la SÉRIE (colonne comics.series_image) : fichier choisi par
  // l'utilisateur + image courante en base (aperçu en mode édition).
  const [seriesFile, setSeriesFile] = useState(null)
  // URL distante SAISIE pour l'image de la SÉRIE (Google Books, Open Library…) :
  // alternative au téléversement de fichier — le backend la télécharge dans
  // ./uploads/series au moment de l'enregistrement.
  const [seriesRemoteUrl, setSeriesRemoteUrl] = useState('')
  const [remoteUrl, setRemoteUrl] = useState('')
  const [existingCover, setExistingCover] = useState('')
  const [existingSeriesImage, setExistingSeriesImage] = useState('')
  // QUALITÉ / NETTETÉ des images sélectionnées (analyse Canvas non bloquante) :
  // alerte basse résolution / flou + option « Accentuer légèrement la netteté »
  // (envoyée au backend comme champ `sharpen` -> sharpening doux conditionnel).
  const [coverAnalysis, setCoverAnalysis] = useState(null)
  const [coverSharpen, setCoverSharpen] = useState(false)
  const [seriesAnalysis, setSeriesAnalysis] = useState(null)
  const [seriesSharpen, setSeriesSharpen] = useState(false)
  const [loading, setLoading] = useState(isEdit)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notFound, setNotFound] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const fileInput = useRef(null)
  // Référence à l'« <input type="file"> » de l'image de SÉRIE : indispensable pour
  // réinitialiser le contrôle DOM au clic sur « Retirer le fichier » (une
  // nouvelle sélection du même nom doit de nouveau déclencher onChange).
  const seriesFileInput = useRef(null)
  // SUPPRESSION EXPLICITE (« Retirer le fichier ») : true uniquement quand
  // l'utilisateur a retiré l'IMAGE COURANTE en base (couverture cover_url /
  // image de série comics.series_image). Le payload enverra alors
  // `remove_cover` / `remove_series_image` = "true" et le backend ÉCRASERA la
  // colonne par NULL — jamais un repli sur la couverture du tome.
  const [removeCover, setRemoveCover] = useState(false)
  const [removeSeriesImage, setRemoveSeriesImage] = useState(false)

  // Chargement en mode édition
  useEffect(() => {
    if (!isEdit) return
    const comicId = id
    let cancelled = false
    api.comics
      .get(comicId)
      .then((data) => {
        if (cancelled) return
        const c = data.comic
        setForm({
          title: c.title || '',
          series: c.series || '',
          tomeNumber: c.tomeNumber || '',
          // TOTAL D'ALBUMS de la série (saisi manuellement, menu 1–99) : valeur
          // stockée sur l'entité Série (series.total_albums) renvoyée par le
          // backend ; null/absent -> placeholder vide (jamais de pré-sélection).
          totalAlbums: normalizeTotalAlbums(c.totalAlbums),
          authors: c.authors || '',
          illustrators: c.illustrators || '',
          publisher: c.publisher || '',
          releaseDate: c.releaseDate ? String(c.releaseDate).slice(0, 10) : '',
          // Mapping base -> <select> : option connue conservée ; si le genre
          // est vide, indéfini ou inconnu (saisie libre historique), la valeur
          // par défaut « Bande Dessinée » est sélectionnée.
          genre: normalizeGenre(c.genre),
          isbn: c.isbn || '',
          // Menus « Format » / « Collection » : clé normalisée conservée si
          // connue, sinon placeholder vide (jamais de valeur inventée).
          format: normalizeFormat(c.format),
          collection: normalizeCollection(c.collection),
          synopsis: c.synopsis || '',
          // DATE D'AJOUT : remplie par le backend à la création, modifiable ici.
          addedDate: c.addedDate ? String(c.addedDate).slice(0, 10) : todayIso(),
          isSpecialEdition: Boolean(c.isSpecialEdition),
          isSigned: Boolean(c.isSigned),
        })
        // URL d'affichage complète (origine + /uploads/comics/…) : l'aperçu
        // et le proxy statique n'acceptent pas un chemin relatif seul dans
        // tous les contextes (dev proxy, nginx).
        setExistingCover(toDisplayCover(c.coverUrl))
        // Image de série courante en base (chemin stocké tel quel : « /uploads/series/… »)
        // — l'aperçu est passé par toDisplayCover, mais c'est le chemin BRUT que
        // l'on renverra éventuellement au backend (field seriesImageRemoteUrl)
        // pour qu'il reconnaisse qu'il n'y a rien à re-télécharger.
        // DISSOCIATION SÉRIE/TOME : jamais la couverture du TOME (coverUrl)
        // pré-remplit le champ série — si l'API renvoyait malgré tout une
        // valeur identique au cover, elle est IGNOREE et le champ retombe sur
        // l'image par défaut img/no_title.jpg. Jamais de repli automatique sur
        // la couverture du tome dans cet aperçu. L'emblème par défaut lui-même
        // (/img/no_title.jpg) est traité comme une ABSENCE d'image dédiée :
        // le champ n'expose jamais ce repli (il s'affiche déjà tel quel), et
        // il n'est jamais resubmi au backend comme « image courante ».
        const rawSeriesImage = String(c.seriesImageUrl || '').trim()
        setExistingSeriesImage(
          rawSeriesImage &&
            rawSeriesImage.replace(/^https?:\/\/[^/]+/i, '') !== IMG_NO_TITLE &&
            !sameAsCover(rawSeriesImage, c.coverUrl)
            ? rawSeriesImage
            : ''
        )
        // Rechargement = nouvelle session de formulaire : les drapeaux de
        // suppression explicite sont remis à false (leur valeur dépend de
        // l'état courant des champs ci-dessus).
        setRemoveCover(false)
        setRemoveSeriesImage(false)
      })
      .catch((err) => {
        if (!cancelled) {
          if (/introuvable|404/.test(err.message)) setNotFound(true)
          else setError(err.message)
        }
      })
      .finally(() => !cancelled && setLoading(false))
    return () => { cancelled = true }
  }, [id, isEdit])

  // Pré-remplissage depuis l'ISBN (?prefill=1&title=…&…)
  // Tous les champs du payload sont mappés explicitement : même s'il
  // n'y a pas de fichier, la couverture distante (coverRemoteUrl) est
  // récupérée et servira à télécharger le fichier au moment du submit.
  // Le synopsis de série (auto-copie) ne s'applique QUE si l'import ne
  // fournit pas déjà un résumé : voir l'effet `form.series` ci-dessous,
  // déclenché automatiquement par la mise à jour des champs ci-après.
  useEffect(() => {
    if (!params.get('prefill')) return
    const fill = (key) => (params.get(key) !== null ? params.get(key).trim() : '')
    setForm((f) => ({
      ...f,
      title: fill('title') || f.title,
      series: fill('series') || f.series,
      tomeNumber: fill('tomeNumber') || f.tomeNumber,
      authors: fill('authors') || f.authors,
      illustrators: fill('illustrators') || f.illustrators,
      publisher: fill('publisher') || f.publisher,
      releaseDate: toIsoDate(fill('releaseDate')) || f.releaseDate,
      // Menu déroulant : normalise vers une option du menu quand un genre est
      // fourni via les paramètres, sinon conserve la valeur courante.
      genre: fill('genre') ? normalizeGenre(fill('genre')) : f.genre,
      isbn: fill('isbn') || f.isbn,
      synopsis: fill('synopsis') || f.synopsis,
    }))
    const cover = fill('coverRemoteUrl')
    if (cover) setRemoteUrl(cover)
    navigate(isEdit ? `/comics/${id}` : '/comics/nouveau', { replace: true })
  }, [params, navigate, isEdit, id])

  // ----------------------------------------------------------
  // Auto-copie intelligente du synopsis par série (tâche 4) :
  // à chaque changement de champ « Série » (saisie manuelle, menu déroulant
  // ou import ISBN), si une BD DE MA COLLECTION appartenant à cette
  // même série possède déjà un synopsis ET que le champ est vide, le
  // texte est pré-rempli automatiquement. Débouncé (400 ms) pour ne
  // pas faire partir une requête par frappe ; la double garde de
  // l'updater empêche une réponse obsolète d'écraser une saisie
  // manuelle postérieure (la série entre-temps changée, ou un résumé
  // rédigé dans l'intervalle).
  // ----------------------------------------------------------
  useEffect(() => {
    const name = form.series.trim()
    if (!name) return undefined
    let cancelled = false
    const timer = setTimeout(() => {
      api.comics
        .mine(name)
        .then((data) => {
          if (cancelled) return
          // Première BD de la série (requête triée sur created_at DESC)
          // ayant un synopsis renseigné : son texte sert de référence.
          const match = (data.comics || []).find(
            (c) => String(c.series || '').trim().toLowerCase() === name.toLowerCase() && String(c.synopsis || '').trim()
          )
          if (!match) return
          setForm((f) => {
            if (f.series.trim().toLowerCase() !== name.toLowerCase()) return f
            if (String(f.synopsis || '').trim()) return f // champ déjà renseigné
            return { ...f, synopsis: match.synopsis }
          })
        })
        .catch(() => {})
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [form.series])

  // Aperçu de la couverture :
  //  - fichier sélectionné   -> objet URL local (File)
  //  - URL distante saisie   -> telle quelle (doit être http/https)
  //  - BD existante          -> URL normalisée toDisplayCover (chemin local
  //    préfixé par l'origine, http/https conservé), mise à jour après chaque
  //    enregistrement via result.comic.coverUrl
  const preview = useMemo(() => {
    if (file) return URL.createObjectURL(file)
    // Suppression EXPLICITE armée : l'aperçu retombe immédiatement sur le
    // placeholder « Aucune couverture » — jamais de repli sur une URL ou la
    // valeur en base (cover_url -> NULL au submit via remove_cover=true).
    // URL distante saisie (Discogs / Open Library / Last.fm…) : routée via le
    // proxy d'image du backend (MÊME ORIGINE) — jamais l'URL tierce en direct,
    // bloquée en Mixed Content (http:// sur https://) ou par CORS / hotlinking.
    if (!removeCover && remoteUrl) return /^https?:\/\//.test(remoteUrl) ? toDisplayImageUrl(remoteUrl) : null
    if (isEdit && !removeCover && existingCover) return toDisplayCover(existingCover)
    return null
  }, [file, remoteUrl, existingCover, removeCover, isEdit])

  // Aperçu de l'IMAGE DE SÉRIE :
  //  - fichier choisi         -> objet URL local (File) ;
  //  - BD existante           -> image courante normalisée pour l'affichage.
  // SUPPRESSION EXPLICITE armée (« Retirer le fichier ») OU série sans image
  // dédiée en base : l'emblème par défaut img/no_title.jpg s'affiche
  // IMMÉDIATEMENT (exactement le visuel de la tuile « Mes BD »). Jamais, dans
  // aucun état, la jaquette du TOME n'alimente cet aperçu.
  // DISSOCIATION SÉRIE/TOME — dernière ligne de défense côté affichage : si la
  // valeur « image de série » est en réalité la couverture du TOME (état
  // legacy, API non corrigée…), elle n'est JAMAIS affichée ici : l'emblème par
  // défaut s'affiche à la place. Le champ série ne montre que l'image DÉDIÉE
  // stockée en base, jamais la jaquette du volume.
  const seriesPreview = useMemo(() => {
    if (seriesFile) return URL.createObjectURL(seriesFile)
    // URL distante SAISIE : aperçu immédiat via le proxy d'image du backend
    // (MÊME ORIGINE — anti Mixed Content / CORS), jamais l'URL tierce en direct.
    if (!removeSeriesImage && seriesRemoteUrl) return /^https?:\/\//.test(seriesRemoteUrl) ? toDisplayImageUrl(seriesRemoteUrl) : null
    if (isEdit && existingSeriesImage && !removeSeriesImage) {
      return sameAsCover(existingSeriesImage, existingCover) ? IMG_NO_TITLE : toDisplayCover(existingSeriesImage)
    }
    return IMG_NO_TITLE
  }, [seriesFile, seriesRemoteUrl, existingSeriesImage, removeSeriesImage, isEdit, existingCover])

  // ANALYSE QUALITÉ / NETTETÉ des images sélectionnées (couverture + série) :
  // non bloquante — à chaque nouveau fichier, on calcule dimensions natives +
  // score de netteté (variance du Laplacien). Si un flou / faible détail est
  // détecté, l'option « Accentuer légèrement la netteté » se propose ACTIVÉE ;
  // sinon elle reste décochée (image déjà nette -> jamais de sur-accentuation).
  useEffect(() => {
    let cancelled = false
    setCoverAnalysis(null)
    setCoverSharpen(false)
    if (!file) return () => { cancelled = true }
    analyzeImageFile(file).then((a) => {
      if (cancelled) return
      setCoverAnalysis(a)
      setCoverSharpen(Boolean(a && a.needsSharpen))
    })
    return () => { cancelled = true }
  }, [file])

  useEffect(() => {
    let cancelled = false
    setSeriesAnalysis(null)
    setSeriesSharpen(false)
    if (!seriesFile) return () => { cancelled = true }
    analyzeImageFile(seriesFile).then((a) => {
      if (cancelled) return
      setSeriesAnalysis(a)
      setSeriesSharpen(Boolean(a && a.needsSharpen))
    })
    return () => { cancelled = true }
  }, [seriesFile])

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }))

  // ----------------------------------------------------------
  // SUPPRESSION EXPLICITE d'une image (« Retirer le fichier ») :
  //  - field === 'cover'       -> couverture d'album (couverture du TOME) ;
  //  - field === 'seriesImage' -> image / logo de la SÉRIE.
  // Comportement, strictement symétrique pour les deux (la jaquette d'album et
  // l'image de série sont gérées pareillement par le backend) :
  //  1. l'état du fichier éventuellement choisi est remis à null ET
  //     l'<input type="file"> associé est RÉ-INITIALISÉ (value = '') — sinon
  //        une nouvelle sélection du même fichier ne re-déclencherait pas
  //        onChange ;
  //  2. l'aperçu bascule IMMÉDIATEMENT sur le placeholder de la section ;
  //  3. un DRAPEAU DE SUPPRESSION EXPLICITE est armé pour le submit : le
  //        backend doit alors ÉCRASER la colonne par NULL (flag « true » dans
  //        le FormData ou le JSON — remove_cover / remove_series_image), au
  //        lieu de « conserver » la valeur d'avant (repli coverRemoteUrl qui
  //        bloquait la suppression).
  const handleRemoveImage = (field) => {
    if (field === 'cover') {
      // Fichier fraîchement choisi (pas encore enregistré) : retiré de l'état
      // + input DOM ré-initialisé.
      setFile(null)
      if (fileInput.current) fileInput.current.value = ''
      // URL distante saisie : vidée (sinon l'aperçu y retomberait).
      setRemoteUrl('')
      // Image COURANTE en base : suppression explicite -> aperçu « Aucune
      // couverture » + colonne cover_url -> NULL au submit (remove_cover=true).
      if (isEdit && existingCover) {
        setExistingCover('')
        setRemoveCover(true)
      }
    } else if (field === 'seriesImage') {
      // Fichier fraîchement choisi : retiré de l'état + input DOM ré-initialisé.
      setSeriesFile(null)
      if (seriesFileInput.current) seriesFileInput.current.value = ''
      // URL distante saisie : vidée (sinon l'aperçu y retomberait).
      setSeriesRemoteUrl('')
      // Image de série COURANTE en base : suppression explicite -> l'emblème
      // par défaut img/no_title.jpg s'affiche INSTANTANÉMENT dans l'aperçu et
      // la colonne series_image est ÉCRASÉE par NULL au submit (drapeau
      // remove_series_image=true — le backend ne conserve ni l'ancienne image,
      // ni la jaquette du tome). Jamais la jaquette du tome en image de série.
      setExistingSeriesImage('')
      setRemoveSeriesImage(true)
    }
  }

  // Suggestions « Série » : titres UNIQUE déjà présents dans ma collection
  // (chargés à l'ouverture du formulaire). Saisir une série existante
  // déclenche l'auto-copie du synopsis de la série (effet ci-dessus).
  // En mode édition : on exclut la BD courante pour éviter d'afficher
  // son propre titre comme suggestion.
  const [seriesSuggestions, setSeriesSuggestions] = useState([])
  useEffect(() => {
    let cancelled = false
    api.comics
      .mine()
      .then((data) => {
        if (cancelled) return
        const names = new Set()
        ;(data.comics || []).forEach((c) => {
          const s = String(c.series || '').trim()
          if (!s) return
          // Édition : on exclut la BD éditée pour ne pas se suggérer soi-même.
          if (isEdit && c.id === Number(id)) return
          names.add(s.toLowerCase())
        })
        const unique = new Set(
          Array.from(names).map((key) => {
            // Retrouve la version d'origine (casse intacte) de chaque nom.
            const original = (data.comics || []).find((c) => String(c.series || '').trim().toLowerCase() === key)
            return String(original?.series || '').trim()
          })
        )
        setSeriesSuggestions(Array.from(unique).sort((a, b) => a.localeCompare(b, 'fr')))
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [id, isEdit])

  // Menu déroulant CUSTOM du champ « SÉRIE » (remplace le <datalist> natif —
  // bulle flottante décalée + triangle plein blanc) : affiché UNIQUEMENT quand
  // le champ est vide ; s'ouvre au focus / clic, se ferme à la sélection, à la
  // saisie d'un nouveau texte ou au clic extérieur.
  const [seriesMenuOpen, setSeriesMenuOpen] = useState(false)
  const seriesFieldRef = useRef(null)
  useEffect(() => {
    if (!seriesMenuOpen) return undefined
    const onDocMouseDown = (e) => {
      if (seriesFieldRef.current && !seriesFieldRef.current.contains(e.target)) {
        setSeriesMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocMouseDown)
    return () => document.removeEventListener('mousedown', onDocMouseDown)
  }, [seriesMenuOpen])

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (!form.title.trim() || !form.authors.trim() || !form.publisher.trim()) {
      setError(t('comicForm.errorRequired'))
      return
    }
    setSaving(true)
    try {
      let result
      // DEUX fichiers possibles : couverture d'album (champ « cover ») +
      // image / logo de la SÉRIE (champ « seriesImage », déposé dans
      // ./uploads/series par multer) — upload.fields() côté backend.
      // Dès qu'UN des deux est un fichier, le payload devient multipart.
      if (file || seriesFile) {
        const fd = new FormData()
        if (removeCover) {
          // SUPPRESSION EXPLICITE de la couverture (bouton « Retirer le fichier »
          // de la section Couverture) : drapeau de purge — le backend ÉCRASE la
          // colonne cover_url par NULL ; aucun chemin n'est resubmis (sinon
          // resolveComicCover aurait conservé l'ancienne jaquette).
          fd.append('remove_cover', 'true')
        } else if (file) {
          fd.append('cover', file)
        } else if (isEdit && storedLocalPath(existingCover)) {
          // Pas de nouvelle couverture mais image de série en fichier : la
          // couverture courante est reprise via coverRemoteUrl, UNIQUEMENT si
          // elle EST un chemin local stocké (/uploads/…) — jamais l'emblème par
          // défaut ni une URL distante. Le backend détecte alors « sans
          // changement » et conserve EXACTEMENT la colonne cover_url en base
          // (l'image de SÉRIE n'y joue AUCUN rôle — dissociation stricte).
          fd.append('coverRemoteUrl', storedLocalPath(existingCover))
        }
        if (removeSeriesImage) {
          // SUPPRESSION EXPLICITE (bouton « Retirer le fichier ») : drapeau de
          // purge — le backend ÉCRASE la colonne series_image par NULL (purge
          // globale : entité + tous les tomes du même nom ; l'affichage retombe
          // sur l'image de secours locale img/no_title.jpg) au lieu de conserver
          // l'image courante.
          // Cette branche PRIME sur toute re-passage de chemin (jamais la
          // jaquette du tome pour alimenter series_image — dissociation stricte).
          fd.append('remove_series_image', 'true')
        } else if (seriesFile) {
          // Image / logo de la SÉRIE téléversée manuellement : elle remplace
          // l'image de la série (entité + TOUS les tomes du même nom). Son écriture
          // ne touche JAMAIS cover_url (le backend traite les deux colonnes par
          // des branches strictement séparées).
          fd.append('seriesImage', seriesFile)
        } else if (seriesRemoteUrl.trim()) {
          // URL distante SAISIE pour l'image de la série : le backend la
          // télécharge dans ./uploads/series et l'associe à la série (entité +
          // TOUS les tomes du même nom). Ne touche JAMAIS cover_url.
          fd.append('seriesImageRemoteUrl', seriesRemoteUrl.trim())
        } else if (isEdit && storedLocalPath(existingSeriesImage)) {
          // Série existante, aucun nouveau fichier choisi : on renvoie le chemin
          // local STOCKÉ tel quel (/uploads/… uniquement) —
          // resolveComicSeriesImage le reconnaît et ne télécharge rien (l'image
          // courante est conservée). Un état obsolète (emblème/vide/URL distante)
          // n'est pas resubmi : le backend conserve alors la valeur en base.
          fd.append('seriesImageRemoteUrl', storedLocalPath(existingSeriesImage))
        }
        const fields = {
          title: form.title,
          series: form.series || null,
          tome_number: form.tomeNumber || null,
          // TOTAL D'ALBUMS de la série (menu 1–99) : '' (placeholder vide) ->
          // null -> le backend ne réécrit PAS series.total_albums (le total
          // éventuel déjà saisi pour cette série est conservé).
          total_albums: form.totalAlbums || null,
          authors: form.authors,
          illustrators: form.illustrators || null,
          publisher: form.publisher,
          release_date: form.releaseDate || null,
          genre: form.genre || null,
          isbn: form.isbn || null,
          // Menus « Format » / « Collection » : clé normalisée (ou null si
          // placeholder vide — la colonne reste NULL en base).
          format: form.format || null,
          collection: form.collection || null,
          synopsis: form.synopsis || null,
          // DATE D'AJOUT : remplie à la création (défaut = aujourd'hui),
          // modifiable dans le formulaire.
          added_date: form.addedDate || null,
          is_special_edition: String(form.isSpecialEdition),
          // « Livre dédicacé » (booléen)
          is_signed: String(form.isSigned),
          // NETTETÉ CONDITIONNELLE : « Accentuer légèrement la netteté » activée
          // sur au moins une image sélectionnée -> le backend applique un
          // sharpening doux (sharp) ; sinon 'auto' (détection serveur).
          ...(((file && coverSharpen) || (seriesFile && seriesSharpen)) ? { sharpen: 'true' } : {}),
        }
        // On n'envoie que les champs non vides : FormData stringifierait null
        // en "null" (ce qui polluerait les colonnes TEXT) et masquerait les
        // valeurs optionnelles réellement vides. La couverture est portée par
        // le fichier "cover" (multer) dans cette branche ; le body ne précise
        // donc rien (resolveComicCover lit req.files prioritairement).
        Object.entries(fields).forEach(([k, v]) => {
          if (v !== null && v !== '') fd.append(k, v)
        })
        result = isEdit ? await api.comics.update(id, fd) : await api.comics.create(fd)
      } else {
        const payload = {
          title: form.title,
          series: form.series || null,
          tome_number: form.tomeNumber || null,
          // TOTAL D'ALBUMS de la série (menu 1–99) : null (placeholder vide) ->
          // le backend ne réécrit PAS series.total_albums (le total éventuel
          // déjà saisi pour cette série est conservé).
          total_albums: form.totalAlbums || null,
          authors: form.authors,
          illustrators: form.illustrators || null,
          publisher: form.publisher,
          release_date: form.releaseDate || null,
          genre: form.genre || null,
          isbn: form.isbn || null,
          // Menus « Format » / « Collection » : clé normalisée (ou null si
          // placeholder vide — la colonne reste NULL en base).
          format: form.format || null,
          collection: form.collection || null,
          synopsis: form.synopsis || null,
          added_date: form.addedDate || null,
          is_special_edition: form.isSpecialEdition,
          // « Livre dédicacé » (booléen)
          is_signed: form.isSigned,
          // SUPPRESSION EXPLICITE de la couverture (bouton « Retirer le fichier ») :
          // drapeau de purge — le backend ÉCRASE cover_url par NULL. Jamais de
          // repli sur un chemin ci-dessous quand la suppression est armée.
          remove_cover: removeCover ? true : undefined,
          // COUVERTURE DU TOME (colonne cover_url) : URL distante SAISIE prioritaire ;
          // sinon (édition) UNIQUEMENT le chemin local stocké en base — jamais un état
          // obsolète ni l'image de série. Le backend applique alors la règle « sans
          // changement » : cover_url conservée à l'identique. Les deux colonnes ne se
          // servent mutuellement jamais de « valeur courante » (indépendance totale).
          coverRemoteUrl: removeCover
            ? null
            : remoteUrl || ((isEdit && storedLocalPath(existingCover)) || null),
          // IMAGE DE SÉRIE (colonne series_image, mode JSON) : URL distante SAISIE
          // prioritaire (le backend la télécharge dans ./uploads/series) ; sinon, en
          // édition sans nouveau fichier, le chemin local STOCKÉ est repassé tel quel
          // (le backend reconnaît qu'il n'y a rien à télécharger et conserve la valeur
          // en base). SUPPRESSION EXPLICITE armée : le drapeau prime — jamais de
          // repassage du chemin (le backend ÉCRASE series_image par NULL — couverture
          // du tome strictement intacte, dissociation stricte).
          ...(removeSeriesImage
            ? { remove_series_image: true }
            : {
                seriesImageRemoteUrl:
                  seriesRemoteUrl.trim() ||
                  (isEdit ? storedLocalPath(existingSeriesImage) || null : null),
              }),
        }
        result = isEdit ? await api.comics.update(id, payload) : await api.comics.create(payload)
      }
      // Met à jour le state de la couverture avec l'URL définitive renvoyée
      // par le backend (chemin local "/uploads/comics/…" ou URL distante),
      // pour que l'aperçu suive exactement le fichier stocké.
      if (isEdit && result.comic?.coverUrl) {
        setExistingCover(toDisplayCover(result.comic.coverUrl))
      }
      // Image de série définitive renvoyée par le backend (fichier uploadé,
      // image réutilisée, recherche auto, NULL après « Retirer le fichier »
      // ou repli img/no_title.jpg) : l'aperçu du champ « Image de la série »
      // suit l'image réellement stockée.
      // DISSOCIATION SÉRIE/TOME — même garde qu'au chargement : la valeur
      // renvoyée ne doit JAMAIS être la couverture du TOME (coverUrl déjà
      // définitive ici) ; sinon le champ retombe sur l'emblème par défaut.
      // L'emblème lui-même (/img/no_title.jpg) est assimilé à une ABSENCE d'
      // image dédiée : il s'affiche tel quel dans l'aperçu et n'est JAMAIS
      // resubmi au backend comme « image courante ». La valeur existante de la
      // série n'est donc jamais écrasée par la couverture soumise.
      if (isEdit) {
        const returnedSeriesImage = String(result.comic?.seriesImageUrl || '').trim()
        setExistingSeriesImage(
          returnedSeriesImage &&
            returnedSeriesImage.replace(/^https?:\/\/[^/]+/i, '') !== IMG_NO_TITLE &&
            !sameAsCover(returnedSeriesImage, result.comic.coverUrl)
            ? returnedSeriesImage
            : ''
        )
      }
      // Retour à la vue d'ORIGINE (page source + sous-état openGroup/letter/q)
      // avec le toast de confirmation ; repli /comics si aucune origine.
      navigate(origin?.path || '/comics', { state: { toastKey: isEdit ? 'collection.updatedComic' : 'collection.addedComic', title: isEdit ? undefined : result.comic.title, ...(origin?.view || {}) } })
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return <div className="max-w-3xl mx-auto px-4 py-10 text-slate-400">{t('comicForm.loading')}</div>
  }
  if (notFound) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-10">
        <p className="text-rose-400">{t('comicForm.notFound')}</p>
        <a href="/comics" className="btn-ghost inline-block">{t('comicForm.backToComics')}</a>
      </div>
    )
  }

  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          {/* Titre « Nouvelle bande dessinée » / « Modifier la BD » : lettrage COMICS US
              (Bangers, majuscules, blanc + liseré/ombre noire — .comic-page-title dans
              index.css), harmonisé aux titres principaux « MES DISQUES » / « MES BD »
              — identique sous tous les thèmes. */}
          <h1 className="cb-page-title comic-page-title text-2xl font-extrabold">
            {isEdit ? t('comicForm.pageTitleEdit') : t('comicForm.pageTitleNew')}
          </h1>

        </div>
        {!isEdit && (
          <button className="btn-ghost" onClick={() => setModalOpen(true)}>{t('comicForm.importComicBtn')}</button>
        )}
      </header>

      {error && (
        <p className="text-sm text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      <form onSubmit={submit} className="card p-6 space-y-6">
        {/* Couverture */}
        <fieldset className="space-y-3">
          <legend className="label !mb-0">{t('comicForm.coverSection')}</legend>
          <div className="flex gap-4 items-start">
            <div className="w-28 h-40 shrink-0 rounded-lg overflow-hidden bg-night-900 border border-night-600 grid place-items-center">
              {preview ? (
                <img src={preview} alt={t('comicForm.coverAlt')} className="w-full h-full object-cover" />
              ) : (
                // Placeholder « Aucune couverture » harmonisé sur --text-faint (slate-400).
                <span className="text-xs text-slate-400 text-center px-2">{t('comicForm.noCover')}</span>
              )}
            </div>
            <div className="flex-1 space-y-3">
              <div>
                <label className="btn-ghost cursor-pointer text-left !justify-start w-full sm:w-auto">
                  {file ? t('common.changeFile') : t('common.uploadFile')}
                  <input
                    ref={fileInput}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null
                      setFile(f)
                      // Nouvelle couverture sélectionnée (ou annulée) : la
                      // suppression explicite demandeée avant est caduque.
                      if (f) setRemoveCover(false)
                    }}
                  />
                </label>
                {file && <p className="mt-1 text-xs text-slate-500 truncate">{file.name}</p>}
                {/* QUALITÉ / NETTETÉ : alerte non bloquante (basse résolution /
                    flou) + option « Accentuer légèrement la netteté ». */}
                <ImageQualityNotice analysis={coverAnalysis} sharpen={coverSharpen} onSharpenChange={setCoverSharpen} />
              </div>
              <div>
                <label className="label">{t('common.orRemoteUrl')}</label>
                <input
                  className="input"
                  placeholder={t('comicForm.remoteUrlPlaceholder')}
                  value={remoteUrl}
                  onChange={(e) => {
                    setRemoteUrl(e.target.value)
                    // Une URL est (re)saisie : la suppression explicite demandée
                    // avant devient caduque.
                    if (e.target.value.trim()) setRemoveCover(false)
                  }}
                />
              </div>
              {/* « Retirer le fichier » — SUPPRESSION EXPLICITE de la couverture
                  d'album : retire le fichier éventuellement choisi + ré-initialise
                  l'input DOM, bascule immédiatement l'aperçu sur « Aucune
                  couverture » et arme le drapeau remove_cover envoyé au backend
                  (colonne cover_url -> NULL). Visible seulement si un fichier,
                  une URL ou la couverture en base est à retirer. */}
              {(file || remoteUrl || (isEdit && existingCover)) && (
                <button
                  type="button"
                  className="text-[11px] text-slate-500 underline decoration-dotted hover:text-slate-300"
                  onClick={() => handleRemoveImage('cover')}
                >
                  {t('common.removeFile')}
                </button>
              )}
            </div>
          </div>
        </fieldset>

        {/* Image de la SÉRIE (photo / logo) — entité Série. Champ « seriesImage »
            du formulaire : téléversée dans ./uploads/series et partagée entre
            TOUS les tomes du même nom (tous users). Optionnelle : sans visuel
            fourni, l'emblème par défaut img/no_title.jpg s'affiche (aucune
            recherche automatique forcée). N'affecte jamais la couverture
            d'album ci-dessus. */}
        <fieldset className="space-y-3">
          <legend className="label !mb-0">{t('comicForm.seriesImageSection')}</legend>
          <div className="flex gap-4 items-start">
            <div className="w-28 h-20 shrink-0 rounded-lg overflow-hidden bg-night-900 border border-night-600 grid place-items-center">
              {seriesPreview ? (
                <img src={seriesPreview} alt={t('comicForm.seriesImageAlt')} className="w-full h-full object-cover" />
              ) : (
                <span className="text-[11px] text-slate-400 text-center px-2 leading-snug">
                  {t('vinylForm.photoOrLogoOptional')}
                </span>
              )}
            </div>
            <div className="flex-1 space-y-2">
              <div>
                <label className="btn-ghost cursor-pointer text-left !justify-start w-full sm:w-auto">
                  {seriesFile ? t('common.changeFile') : t('comicForm.seriesUpload')}
                  <input
                    ref={seriesFileInput}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null
                      setSeriesFile(f)
                      // Nouvelle image de série sélectionnée : la suppression
                      // explicite demandée avant est caduque.
                      if (f) setRemoveSeriesImage(false)
                    }}
                  />
                </label>
                {seriesFile && <p className="mt-1 text-xs text-slate-500 truncate">{seriesFile.name}</p>}
                {/* QUALITÉ / NETTETÉ : alerte non bloquante (basse résolution /
                    flou) + option « Accentuer légèrement la netteté ». */}
                <ImageQualityNotice analysis={seriesAnalysis} sharpen={seriesSharpen} onSharpenChange={setSeriesSharpen} />
              </div>
              {/* URL distante pour l'image de la SÉRIE (alternative au fichier) :
                  Google Books, Open Library… — le backend la télécharge dans
                  ./uploads/series à l'enregistrement. */}
              <div>
                <label className="label">{t('common.orRemoteUrl')}</label>
                <input
                  className="input"
                  placeholder={t('comicForm.seriesRemoteUrlPlaceholder')}
                  value={seriesRemoteUrl}
                  onChange={(e) => {
                    setSeriesRemoteUrl(e.target.value)
                    // Une URL est (re)saisie : la suppression explicite demandée
                    // avant devient caduque.
                    if (e.target.value.trim()) setRemoveSeriesImage(false)
                  }}
                />
              </div>
              {/* « Retirer le fichier » — SUPPRESSION EXPLICITE de l'image de
                  Série : retire le fichier éventuellement choisi + ré-initialise
                  l'input DOM, bascule immédiatement l'aperçu sur l'image de
                  secours locale img/no_title.jpg (exactement le visuel de la
                  tuile « Mes BD ») et arme le drapeau remove_series_image envoyé
                  au backend (colonne series_image ÉCRASÉE par NULL — jamais
                  l'ancienne image, jamais la jaquette du tome). Visible si un
                  fichier est choisi OU s'il existe une image en base à retirer. */}
              {(seriesFile || seriesRemoteUrl.trim() || (isEdit && existingSeriesImage)) && (
                <button
                  type="button"
                  className="text-[11px] text-slate-500 underline decoration-dotted hover:text-slate-300"
                  onClick={() => handleRemoveImage('seriesImage')}
                >
                  {t('common.removeFile')}
                </button>
              )}
            </div>
          </div>
        </fieldset>

        <div className="grid sm:grid-cols-2 gap-4">
          <Field label={t('comicForm.titleField')}>
            <input className="input" value={form.title} onChange={set('title')} placeholder="Corto Maltese" required />
          </Field>
          <Field label={t('comicForm.seriesField')}>
            {/* Suggestions = séries déjà présentes dans ma collection :
                menu déroulant CUSTOM (remplace le <datalist> natif — bulle
                flottante décalée + triangle plein blanc), calqué sur le style
                des <select> du formulaire. Affiché UNIQUEMENT lorsque le champ
                SÉRIE est VIDE (état initial, ou import qui ne fournit pas de
                série) : dès qu'une valeur est présente (import automatique,
                édition), aucun chevron ni menu — champ texte standard pur.
                La saisie / modification manuelle reste toujours possible. */}
            <div ref={seriesFieldRef} className="relative">
              <input
                className="input"
                value={form.series}
                onChange={(e) => {
                  set('series')(e)
                  // Commencer à taper une nouvelle série ferme immédiatement
                  // le menu et laisse la saisie libre fonctionner normalement.
                  if (seriesMenuOpen) setSeriesMenuOpen(false)
                }}
                onFocus={() => {
                  if (!form.series.trim()) setSeriesMenuOpen(true)
                }}
                placeholder="Corto Maltese"
              />
              {/* Chevron fin « v » — même allure que les <select> GENRE /
                  FORMAT / COLLECTION (lucide ChevronDown, w-4 h-4). */}
              {!form.series.trim() && (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label="Choisir une série"
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  onClick={() => setSeriesMenuOpen((o) => !o)}
                >
                  <ChevronDown className="h-4 w-4" />
                </button>
              )}
              {seriesMenuOpen && (
                <div
                  role="listbox"
                  className="series-dropdown absolute left-0 top-full z-50 mt-0 max-h-60 w-full overflow-y-auto rounded-b-md border"
                >
                  {seriesSuggestions.length === 0 ? (
                    <div className="px-3 py-1.5 text-sm text-slate-500">
                      {t('comicForm.selectPlaceholder')}
                    </div>
                  ) : (
                    seriesSuggestions.map((name) => (
                      <button
                        key={name}
                        type="button"
                        role="option"
                        aria-selected={false}
                        className="series-dropdown-item block w-full px-3 py-1.5 text-left text-sm transition-colors"
                        onClick={() => {
                          setForm((f) => ({ ...f, series: name }))
                          setSeriesMenuOpen(false)
                        }}
                      >
                        {name}
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          </Field>
          {/* « TOME / NUMÉRO » (rétréci) + TOTAL D'ALBUMS de la série : menu
              déroulant 1–99 placé à sa droite, option vide par défaut (aucune
              pré-sélection quand le total n'est pas renseigné). La valeur est
              saisie MANUELLEMENT — plus aucun comptage automatique Open
              Library / Google Books — et écrite sur l'entité Série
              (series.total_albums) par le backend. */}
          <div className="flex gap-2 items-end">
            <Field label={t('comicForm.tomeField')}>
              <input className="input !w-24" value={form.tomeNumber} onChange={set('tomeNumber')} placeholder="1" />
            </Field>
            <Field label={t('comicForm.totalAlbumsField')}>
              <select className="input flex-1" value={form.totalAlbums} onChange={set('totalAlbums')}>
                <option value="">{t('comicForm.selectPlaceholder')}</option>
                {TOTAL_ALBUMS_OPTIONS.map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </Field>
          </div>
          <Field label={t('comicForm.authorsField')}>
            <input className="input" value={form.authors} onChange={set('authors')} placeholder="Hugo Pratt" required />
          </Field>
          <Field label={t('comicForm.illustratorsField')}>
            <input className="input" value={form.illustrators} onChange={set('illustrators')} placeholder="Dessin" />
          </Field>
          <Field label={t('comicForm.publisherField')}>
            <input className="input" value={form.publisher} onChange={set('publisher')} placeholder="Dargaud" required />
          </Field>
          <Field label={t('comicForm.releaseDateField')}>
            <input className="input" type="date" value={form.releaseDate} onChange={set('releaseDate')} />
          </Field>
          {/* Genre : menu déroulant (remplace l'ancien champ texte libre).
              Valeurs fixes, « Bande Dessinée » par défaut à l'initialisation. */}
          <Field label={t('comicForm.genreLabel')}>
            <select className="input" value={form.genre} onChange={set('genre')}>
              {GENRE_OPTIONS.map((option) => {
                // Clé i18n SANS ACCENT (« Bande Dessinée » -> « genres.Bande
                // Dessinee ») : la valeur de l'option conserve son accent
                // d'origine (stockée telle quelle en base, colonne comics.genre).
                const gKey = `comicForm.genres.${option.normalize('NFD').replace(/[\u0300-\u036f]/g, '')}`
                return (
                  <option key={option} value={option}>
                    {i18n.exists(gKey) ? t(gKey) : option}
                  </option>
                )
              })}
            </select>
          </Field>
          <Field label={t('comicForm.isbnField')}>
            <input
              className="input font-mono"
              value={form.isbn}
              onChange={(e) => setForm((f) => ({ ...f, isbn: e.target.value.replace(/[^0-9xX]/g, '') }))}
              placeholder="9782205007664"
            />
          </Field>
          {/* Format (menu déroulant) : clé normalisée indépendante de la langue
              stockée en base (comics.format) ; libellé traduit via i18n.
              Placeholder vide par défaut (colonne NULL si rien choisi). */}
          <Field label={t('comicForm.formatField')}>
            <select className="input" value={form.format} onChange={set('format')}>
              <option value="">{t('comicForm.selectPlaceholder')}</option>
              {formatOptions.map(({ key, label }) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </Field>
          {/* Remplace l'ancien champ « État » : date d'ajout de la BD à la
              collection (défaut = date du jour lors de la création, modifiable).
              Stockée en base dans comics.added_date (DATE). */}
          <Field label={t('comicForm.addedDateField')}>
            <input className="input" type="date" value={form.addedDate} onChange={set('addedDate')} />
          </Field>
          {/* Collection (menu déroulant) : clé normalisée indépendante de la
              langue stockée en base (comics.collection) ; libellé traduit via
              i18n. Placeholder vide par défaut (colonne NULL si rien choisi). */}
          <Field label={t('comicForm.collectionField')}>
            <select className="input" value={form.collection} onChange={set('collection')}>
              <option value="">{t('comicForm.selectPlaceholder')}</option>
              {collectionOptions.map(({ key, label }) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </Field>
        </div>

        <Field label={t('comicForm.synopsisField')}>
          <textarea
            className="input min-h-[90px]"
            value={form.synopsis}
            onChange={set('synopsis')}
            placeholder={t('comicForm.synopsisPlaceholder')}
          />
        </Field>

        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <label className="flex items-center gap-2 cursor-pointer text-sm text-slate-300 select-none">
            <input
              type="checkbox"
              className="accent-gold-500"
              checked={form.isSpecialEdition}
              onChange={(e) => setForm((f) => ({ ...f, isSpecialEdition: e.target.checked }))}
            />
            {t('comicForm.specialEdition')}
          </label>

          {/* "Livre dédicacé" : case booléenne alignée sur la même ligne,
                 poussée tout à droite (flex justify-between). */}
          <label className="flex items-center gap-2 cursor-pointer text-sm text-slate-300 select-none">
            <input
              type="checkbox"
              className="accent-gold-500"
              checked={form.isSigned}
              onChange={(e) => setForm((f) => ({ ...f, isSigned: e.target.checked }))}
            />
            {t('comicForm.signed')}
          </label>
        </div>

        <div className="flex flex-wrap gap-2 pt-2 border-t border-night-600/50">
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? t('common.saving') : isEdit ? t('comicForm.saveChanges') : t('common.addCollection')}
          </button>
          <button type="button" className="btn-ghost" onClick={() => navigate(origin?.path || '/comics', { state: { ...(origin?.view || {}) } })}>{t('common.cancel')}</button>
        </div>
      </form>

      <IsbnModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onPrefill={(payload) => {
          // Mapping exhaustif : chaque champ renvoyé par IsbnModal est
          // appliqué au formulaire. Les valeurs vides sont ignorées afin
          // de ne pas écraser une saisie déjà présente.
          const clean = (v) =>
            (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim())
          const releaseDate = clean(payload.releaseDate)
          setForm((f) => ({
            ...f,
            title: clean(payload.title) || f.title,
            series: clean(payload.series) || f.series,
            tomeNumber: clean(payload.tomeNumber) || f.tomeNumber,
            authors: clean(payload.authors) || f.authors,
            illustrators: clean(payload.illustrators) || f.illustrators,
            publisher: clean(payload.publisher) || f.publisher,
            releaseDate: /^\d{4}-\d{2}-\d{2}$/.test(releaseDate) ? releaseDate : f.releaseDate,
            // Menu déroulant : normalise le genre importé (ISBN) vers une option
            // du menu ; conserve la valeur courante si l'import ne fournit rien.
            genre: clean(payload.genre) ? normalizeGenre(clean(payload.genre)) : f.genre,
            isbn: clean(payload.isbn) || f.isbn,
            // Synopsis : résumé nettoyé fourni par l'API (description Google
            // Books / notes Open Library) — pré-remplit le champ optionnel.
            // S'il est vide mais qu'une BD de la même Série possède déjà un
            // synopsis, celui-ci sera copié automatiquement par l'effet
            // « auto-copie intelligente » ci-dessus (déclenché par form.series).
            synopsis: clean(payload.synopsis) || f.synopsis,
          }))
          // Couverture : URL distante — le backend la télécharge et la
          // stocke localement au moment de l'enregistrement.
          const cover = clean(payload.coverRemoteUrl)
          if (cover) setRemoteUrl(cover)
        }}
      />
    </div>
  )
}

function Field({ label, children }) {
  return (
    <div>
      <label className="label">{label}</label>
      {children}
    </div>
  )
}
