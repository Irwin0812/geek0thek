/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { api } from '../services/api.js'
import { toDisplayImageUrl } from '../services/imageUrl.js'
import MovieSearchModal from '../components/MovieSearchModal.jsx'
import ParentFolderCombobox from '../components/ParentFolderCombobox.jsx'
import { analyzeImageFile } from '../utils/imageQuality.js'
import ImageQualityNotice from '../components/ImageQualityNotice.jsx'

// « DATE D'AJOUT » du jour (temps local), format AAAA-MM-JJ strict :
// sert de valeur par défaut au champ lors de la création d'un nouveau film /
// d'une nouvelle série.
function todayIso() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const EMPTY = {
  entryType: 'movie', // 'movie' | 'series' — colonne entry_type (CHECK en base)
  title: '',
  originalTitle: '',
  directorOrCreator: '',
  releaseYear: '',
  runtimeMinutes: '',
  seasonsCount: '',
  episodesCount: '',
  genre: '',
  format: '',
  collection: '',
  imdbId: '',
  tmdbId: '',
  tvmazeId: '',
  notes: '',
  addedDate: todayIso(),
  // Regroupement parent / enfant (même hiérarchie que disques-sous-artiste et
  // tomes-sous-série BD) : « Suite… » OUI/NON (films — NON = film autonome, pas
  // de dossier parent ; OUI = enfant du dossier parentName). Les SÉRIES sont
  // regroupées AUTOMATIQUEMENT (pas de drapeau — dossier = titre, forcé backend).
  isSuite: false,
  parentName: '',
}

// Menus déroulants FIXES « FORMAT » et « COLLECTION » (films ET séries) :
// options fermées, « Vide » sélectionné par défaut. La valeur stockée en base
// est le LIBELLÉ FRANÇAIS (colonnes libres, sans validation de clé côté
// backend) ; l'affichage du menu est traduit via i18n (movieForm.*).
const MOVIE_FORMAT_OPTIONS = [
  { value: 'Blu-Ray', key: 'blu_ray' },
  { value: 'DVD', key: 'dvd' },
  { value: 'VHS', key: 'vhs' },
  { value: 'Betamax', key: 'betamax' },
  { value: 'Laser Disc', key: 'laser_disc' },
  { value: 'Divx', key: 'divx' },
  { value: 'Numérique', key: 'numerique' },
]
const MOVIE_COLLECTION_OPTIONS = [
  { value: 'Edition Collector', key: 'edition_collector' },
  { value: 'Coffret', key: 'coffret' },
  { value: 'Edition Spéciale', key: 'edition_speciale' },
]

// Menus déroulants FIXES « GENRE » — liste STRICTE par type d'entrée (films /
// séries), « Vide » sélectionné par défaut. La valeur stockée en base est le
// LIBELLÉ FRANÇAIS ; l'affichage du menu est traduit via i18n
// (movieForm.movieGenres.* / movieForm.seriesGenres.*).
const MOVIE_GENRE_OPTIONS = [
  'Action', 'Aventure', 'Comédie', 'Drame', 'Romance', 'Thriller',
  'Policier / Noir', 'Mystère', 'Science-fiction', 'Fantasy',
  'Horreur / Épouvante', 'Fantastique', 'Historique / Péplum', 'Guerre',
  'Western', 'Musical', 'Biographie (Biopic)', 'Animation', 'Documentaire',
  'Expérimental / Avant-garde',
]
const SERIES_GENRE_OPTIONS = [
  'Action', 'Aventure', 'Comédie', 'Sitcom', 'Drame', 'Romance', 'Thriller',
  'Policier / Crime', 'Mystère', 'Science-fiction', 'Fantasy',
  'Horreur / Épouvante', 'Fantastique', 'Historique', 'Guerre', 'Western',
  'Musical', 'Biographie (Biopic)', 'Animation', 'Anime',
  'Documentaire / Docu-série', 'Téléréalité', 'Talk-show / Divertissement',
  'Mini-série', 'Anthologie', 'Soap opera / Telenovela', 'Médical',
  'Judiciaire', 'Espionnage', 'Super-héros', 'Teen / Jeunesse',
]

// Clé i18n d'une option : MÊME algorithme que la génération des fichiers de
// traduction (NFD → accents retirés → minuscules → [^a-z0-9]+ → « _ » →
// « _ » extrêmes retirés). Ex. « Horreur / Épouvante » → horreur_epouvante.
function slugKey(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
}

// Garantit qu'une valeur chargée (édition) correspond bien à une option du
// menu : les valeurs connues sont conservées, toute autre valeur (vide, NULL,
// ancienne saisie libre…) retombe sur '' (placeholder vide — jamais de valeur
// inventée). Accepte des listes d'objets { value } (Format / Collection) ou
// des listes de chaînes (Genre).
function normalizeMovieChoice(value, options) {
  const s = String(value || '').trim()
  return options.some((o) => (typeof o === 'string' ? o : o.value) === s) ? s : ''
}

// Normalise une valeur « image » pour l'affichage (<img src>) — délégué au
// helper centralisé services/imageUrl.js :
//  - un chemin local (ex. "/uploads/movies/cover-xxx.webp") est renvoyé RELATIF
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
// unique « valeur courante » jamais renvoyée au backend comme coverRemoteUrl.
// Tout ce qui n'est PAS un chemin local stocké (URL distante saisie, vide)
// renvoie '' : le backend applique alors sa propre règle (conservation de la
// valeur en base — jamais d'écrasement par null, jamais de re-téléchargement).
function storedLocalPath(value) {
  const p = imgKey(value)
  return p.startsWith('/uploads/') ? p : ''
}

/* Emblème par défaut des films & séries sans affiche (repli propre servi en
   statique, même visuel que sur les tuiles « Mes Films & Séries ») — stocké en
   base par le backend quand aucune affiche n'est trouvée/fournie. */
const IMG_NO_MOVIE = '/img/no_movie.jpg'

export default function AddMovie() {
  const { id } = useParams()
  const isEdit = Boolean(id)
  const navigate = useNavigate()
  const location = useLocation()
  // Vue d'ORIGINE capturée à l'ouverture du formulaire : émise par la page
  // source via location.state.from ({ path, view }) — destination du retour
  // après ENREGISTREMENT et ANNULATION. null si ouvert directement (URL/reload).
  const [origin] = useState(() => location.state?.from || null)
  const { t } = useTranslation()

  // Options « Format » / « Collection » : libellé traduit (i18n movieForm.*),
  // la valeur stockée en base reste le libellé français (indépendant de la
  // langue d'affichage).
  const formatOptions = useMemo(
    () => MOVIE_FORMAT_OPTIONS.map(({ value, key }) => ({ value, label: t(`movieForm.formats.${key}`) })),
    [t]
  )
  const collectionOptions = useMemo(
    () => MOVIE_COLLECTION_OPTIONS.map(({ value, key }) => ({ value, label: t(`movieForm.collections.${key}`) })),
    [t]
  )
  // PRÉ-REMPLISSAGE depuis la collection (« + Ajouter dans ce dossier ») :
  // ?parentName=<nom> -> « Suite… » OUI + nom du dossier parent pré-rempli.
  // Les séries sont regroupées automatiquement (pas de drapeau côté formulaire).
  const prefillParent = useMemo(() => {
    const params = new URLSearchParams(location.search)
    if (params.get('prefill') !== '1') return null
    const parentName = String(params.get('parentName') || '').trim()
    return parentName ? { isSuite: true, parentName } : null
  }, [location.search])
  const [form, setForm] = useState(() => (prefillParent ? { ...EMPTY, ...prefillParent } : EMPTY))
  // Options « Genre » FIXES : liste stricte selon le type d'entrée courant
  // (films → movieForm.movieGenres.*, séries → movieForm.seriesGenres.*) ; la
  // valeur stockée en base reste le libellé français.
  const genreOptions = useMemo(
    () => (form.entryType === 'series' ? SERIES_GENRE_OPTIONS : MOVIE_GENRE_OPTIONS)
      .map((value) => ({ value, label: t(`movieForm.${form.entryType === 'series' ? 'seriesGenres' : 'movieGenres'}.${slugKey(value)}`) })),
    [t, form.entryType]
  )
  const [file, setFile] = useState(null)
  // URL distante SAISIE pour l'affiche (TMDb / OMDb / TVmaze…) : alternative
  // au téléversement de fichier — le backend la télécharge dans ./uploads/movies
  // au moment de l'enregistrement.
  const [remoteUrl, setRemoteUrl] = useState('')
  const [existingCover, setExistingCover] = useState('')
  // QUALITÉ / NETTETÉ de l'affiche sélectionnée (analyse Canvas non bloquante) :
  // alerte basse résolution / flou + option « Accentuer légèrement la netteté »
  // (envoyée au backend comme champ `sharpen` -> sharpening doux conditionnel).
  const [coverAnalysis, setCoverAnalysis] = useState(null)
  const [coverSharpen, setCoverSharpen] = useState(false)
  const [loading, setLoading] = useState(isEdit)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notFound, setNotFound] = useState(false)
  // Modale de recherche multi-sources (TMDb / OMDb / TVmaze).
  const [searchOpen, setSearchOpen] = useState(false)
  const fileInput = useRef(null)
  // SUPPRESSION EXPLICITE (« Retirer le fichier ») : true uniquement quand
  // l'utilisateur a retiré l'AFFICHE COURANTE en base (cover_url). Le payload
  // enverra alors `remove_cover` = "true" et le backend ÉCRASERA la colonne par
  // NULL — jamais un repli sur l'ancienne image.
  const [removeCover, setRemoveCover] = useState(false)
  // IMAGE DU DOSSIER PARENT (regroupement parent / enfant — même hiérarchie que
  // disques-sous-artiste et tomes-sous-série BD) : fichier téléversé (champ
  // « parentImage »), image courante en base + drapeau de suppression explicite.
  const [parentFile, setParentFile] = useState(null)
  const [existingParentImage, setExistingParentImage] = useState('')
  const [removeParentImage, setRemoveParentImage] = useState(false)
  const parentFileInput = useRef(null)
  // DOSSIERS PARENTS EXISTANTS de CETTE bibliothèque (movies_series) :
  // alimentent le menu déroulant SAISSISSABLE « Nom du dossier parent »
  // (choisir une option existante OU saisir un nouveau nom librement).
  // Cloisonnement strict par bibliothèque : la liste vient UNIQUEMENT de
  // /api/movies/suggestions — jamais des autres bibliothèques. Pas de filtre
  // entry_type : le regroupement est par NOM de dossier uniquement (cf.
  // groupMoviesByParent) — un film « Suite… » OUI peut rejoindre un dossier de
  // série (dossier = titre de la série, parent_name forcé backend).
  const [parentFolderOptions, setParentFolderOptions] = useState([])
  useEffect(() => {
    let cancelled = false
    api.movies
      .suggestions()
      .then((data) => {
        if (cancelled) return
        setParentFolderOptions(data.parentFolders || [])
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  // Chargement en mode édition (GET /api/movies/:id → { movie }).
  useEffect(() => {
    if (!isEdit) return
    const movieId = id
    let cancelled = false
    api.movies
      .get(movieId)
      .then((data) => {
        if (cancelled) return
        const m = data.movie
        setForm({
          entryType: m.entryType === 'series' ? 'series' : 'movie',
          title: m.title || '',
          originalTitle: m.originalTitle || '',
          directorOrCreator: m.directorOrCreator || '',
          // Année de sortie : nombre dans le DTO → chaîne pour l'input number.
          releaseYear: m.releaseYear ? String(m.releaseYear) : '',
          runtimeMinutes: m.runtimeMinutes != null ? String(m.runtimeMinutes) : '',
          seasonsCount: m.seasonsCount != null ? String(m.seasonsCount) : '',
          episodesCount: m.episodesCount != null ? String(m.episodesCount) : '',
          // Menu « Genre » FIXE (liste stricte film / série) : valeur connue
          // conservée, sinon placeholder vide (jamais de valeur inventée —
          // anciennes saisies libres perdues).
          genre: normalizeMovieChoice(m.genre, m.entryType === 'series' ? SERIES_GENRE_OPTIONS : MOVIE_GENRE_OPTIONS),
          // Menus « Format » / « Collection » FIXES : valeur connue conservée,
          // sinon placeholder vide (jamais de valeur inventée — anciennes
          // saisies libres perdues).
          format: normalizeMovieChoice(m.format, MOVIE_FORMAT_OPTIONS),
          collection: normalizeMovieChoice(m.collection, MOVIE_COLLECTION_OPTIONS),
          imdbId: m.imdbId || '',
          tmdbId: m.tmdbId != null ? String(m.tmdbId) : '',
          tvmazeId: m.tvmazeId != null ? String(m.tvmazeId) : '',
          notes: m.notes || '',
          // DATE D'AJOUT : remplie par le backend à la création, modifiable ici.
          addedDate: m.addedDate ? String(m.addedDate).slice(0, 10) : todayIso(),
          // Regroupement parent / enfant : « Suite… » (films) + nom du dossier
          // parent. Les séries sont regroupées automatiquement (pas de drapeau
          // côté formulaire — le backend force is_suite=true et parent_name =
          // titre si vide).
          isSuite: Boolean(m.isSuite),
          parentName: m.parentName || '',
        })
        setExistingCover(toDisplayCover(m.coverUrl))
        // Image du dossier parent courante (aperçu + drapeau de suppression).
        setExistingParentImage(toDisplayCover(m.parentImage))
        // Rechargement = nouvelle session de formulaire : les drapeaux de
        // suppression explicite sont remis à false.
        setRemoveCover(false)
        setRemoveParentImage(false)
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

  // Aperçu de l'affiche :
  //  - fichier sélectionné   -> objet URL local (File)
  //  - URL distante saisie   -> telle quelle (doit être http/https)
  //  - film / série existant -> URL normalisée toDisplayCover, mise à jour
  //    après chaque enregistrement via result.movie.coverUrl
  const preview = useMemo(() => {
    if (file) return URL.createObjectURL(file)
    // Suppression EXPLICITE armée : l'aperçu retombe immédiatement sur le
    // placeholder « Aucune affiche » — jamais de repli sur une URL ou la
    // valeur en base (cover_url -> NULL au submit via remove_cover=true).
    if (!removeCover && remoteUrl) return /^https?:\/\//.test(remoteUrl) ? toDisplayImageUrl(remoteUrl) : null
    if (isEdit && !removeCover && existingCover) return toDisplayCover(existingCover)
    // Aucune affiche sélectionnée : l'emblème par défaut img/no_movie.jpg
    // s'affiche IMMÉDIATEMENT — exactement le visuel stocké en base par le
    // backend (repli propre, jamais un simple placeholder CSS).
    return IMG_NO_MOVIE
  }, [file, remoteUrl, existingCover, removeCover, isEdit])

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }))

  // SUPPRESSION EXPLICITE de l'affiche (« Retirer le fichier ») :
  //  1. l'état du fichier éventuellement choisi est remis à null ET
  //     l'<input type="file"> associé est RÉ-INITIALISÉ (value = '') — sinon
  //        une nouvelle sélection du même fichier ne re-déclencherait pas
  //        onChange ;
  //  2. l'aperçu bascule IMMÉDIATEMENT sur le placeholder de la section ;
  //  3. un DRAPEAU DE SUPPRESSION EXPLICITE est armé pour le submit : le
  //        backend doit alors ÉCRASER la colonne cover_url par NULL (flag
  //        « true » dans le FormData ou le JSON — remove_cover).
  const handleRemoveImage = () => {
    setFile(null)
    if (fileInput.current) fileInput.current.value = ''
    setRemoteUrl('')
    if (isEdit && existingCover) {
      setExistingCover('')
      setRemoveCover(true)
    }
  }

  // Aperçu de l'IMAGE DU DOSSIER PARENT :
  //  - fichier sélectionné   -> objet URL local (File)
  //  - dossier existant      -> image courante en base (parent_image)
  //  - rien                  -> emblème par défaut img/no_group.jpg (repli propre,
  //    même visuel que la tuile de groupe « Mes Films / Séries »).
  const parentPreview = useMemo(() => {
    if (parentFile) return URL.createObjectURL(parentFile)
    if (!removeParentImage && existingParentImage) return toDisplayCover(existingParentImage)
    // Aucune image : l'emblème par défaut img/no_group.jpg s'affiche IMMÉDIATEMENT.
    return '/img/no_group.jpg'
  }, [parentFile, existingParentImage, removeParentImage])

  // SUPPRESSION EXPLICITE de l'image du dossier parent (« Retirer le fichier ») :
  // retire le fichier éventuellement choisi + ré-initialise l'input DOM, bascule
  // immédiatement l'aperçu sur l'emblème par défaut et arme le drapeau
  // remove_parent_image envoyé au backend (parent_image -> NULL pour tout le
  // dossier — image GLOBALE, même sémantique que la photo d'artiste).
  const handleRemoveParentImage = () => {
    setParentFile(null)
    if (parentFileInput.current) parentFileInput.current.value = ''
    if (isEdit && existingParentImage) {
      setExistingParentImage('')
      setRemoveParentImage(true)
    }
  }

  // Pré-remplissage depuis la modale de recherche (fiche normalisée :
  // { title, entry_type, director_or_creator, release_year, runtime_minutes,
  //   seasons_count, genre, synopsis, cover_url, external_id, imdb_id, source }).
  // Les valeurs vides sont ignorées afin de ne pas écraser une saisie déjà
  // présente. L'affiche distante est portée par `remoteUrl` : le backend la
  // télécharge et la stocke localement au moment de l'enregistrement.
  const handlePrefill = (record) => {
    const clean = (v) => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim())
    setForm((f) => ({
      ...f,
      // Type d'entrée de la fiche trouvée (film / série) — le champ toggle est
      // mis à jour pour que les champs conditionnels (durée / saisons) suivent.
      entryType: record.entry_type === 'series' ? 'series' : 'movie',
      title: clean(record.title) || f.title,
      directorOrCreator: clean(record.director_or_creator) || f.directorOrCreator,
      releaseYear: record.release_year ? String(record.release_year) : f.releaseYear,
      runtimeMinutes: record.runtime_minutes != null ? String(record.runtime_minutes) : f.runtimeMinutes,
      seasonsCount: record.seasons_count != null ? String(record.seasons_count) : f.seasonsCount,
      // Menu « Genre » FIXE (liste stricte film / série) : un genre importé
      // hors liste n'est pas retenu (jamais de valeur inventée dans le
      // <select>) — la valeur déjà présente est conservée.
      genre: normalizeMovieChoice(clean(record.genre), record.entry_type === 'series' ? SERIES_GENRE_OPTIONS : MOVIE_GENRE_OPTIONS) || f.genre,
      imdbId: clean(record.imdb_id) || f.imdbId,
      // Synopsis / résumé fourni par la source (TMDb / OMDb / TVmaze) :
      // pré-remplit le champ « Résumé » — jamais d'écrasement d'une saisie
      // manuelle déjà présente, et champ laissé vide si absent.
      notes: clean(record.synopsis) || f.notes,
    }))
    const cover = clean(record.cover_url)
    if (cover) setRemoteUrl(cover)
  }

  // ANALYSE QUALITÉ / NETTETÉ de l'affiche sélectionnée : non bloquante — à
  // chaque nouveau fichier, on calcule dimensions natives + score de netteté
  // (variance du Laplacien). Si un flou / faible détail est détecté, l'option
  // « Accentuer légèrement la netteté » se propose ACTIVÉE ; sinon elle reste
  // décochée (image déjà nette -> jamais de sur-accentuation).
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

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (!form.title.trim()) {
      setError(t('movieForm.errorRequired'))
      return
    }
    setSaving(true)
    try {
      let result
      // Champs du payload (snake_case, contrat cleanMovieSeries du backend —
      // camelCase accepté aussi) :
      //  - entry_type     : 'movie' | 'series' (défaut 'movie') ;
      //  - release_year   : entier 4 chiffres ou null ;
      //  - runtime_minutes: entier positif ≤ 10000 ou null ;
      //  - seasons_count  : entier positif ≤ 200 ou null ;
      //  - imdb_id        : « tt + 4 à 12 chiffres » ou null (parseImdbId) ;
      //  - tmdb_id / tvmaze_id : entiers positifs ou null ;
      //  - added_date     : AAAA-MM-JJ ou null (défaut = aujourd'hui).
      const fields = {
        entry_type: form.entryType,
        title: form.title,
        original_title: form.originalTitle || null,
        director_or_creator: form.directorOrCreator || null,
        release_year: form.releaseYear ? Number(form.releaseYear) : null,
        runtime_minutes: form.runtimeMinutes ? Number(form.runtimeMinutes) : null,
        seasons_count: form.seasonsCount ? Number(form.seasonsCount) : null,
        // Nombre d'épisodes (séries uniquement) : entier positif ≤ 100000 ou null.
        episodes_count: form.episodesCount ? Number(form.episodesCount) : null,
        genre: form.genre || null,
        // Menus « Format » / « Collection » FIXES : libellé français stocké
        // (ou null si vide).
        format: form.format || null,
        collection: form.collection || null,
        imdb_id: form.imdbId || null,
        tmdb_id: form.tmdbId ? Number(form.tmdbId) : null,
        tvmaze_id: form.tvmazeId ? Number(form.tvmazeId) : null,
        notes: form.notes || null,
        // DATE D'AJOUT : remplie à la création (défaut = aujourd'hui),
        // modifiable dans le formulaire.
        added_date: form.addedDate || null,
        // NETTETÉ CONDITIONNELLE : « Accentuer légèrement la netteté » activée
        // sur l'affiche -> le backend applique un sharpening doux (sharp) ;
        // sinon null -> 'auto' (détection serveur).
        sharpen: file && coverSharpen ? 'true' : null,
        // Regroupement parent / enfant (même hiérarchie que disques-sous-artiste
        // et tomes-sous-série BD) : « Suite… » OUI/NON (films) + nom du dossier
        // parent. Les SÉRIES sont regroupées AUTOMATIQUEMENT (le backend force
        // is_suite=true et parent_name = titre si vide) — le drapeau n'est donc
        // envoyé que pour les films ; le nom de dossier est toujours transmis.
        is_suite: form.entryType === 'series' ? true : Boolean(form.isSuite),
        parent_name: form.parentName || null,
      }
      if (file || parentFile) {
        // AFFICHE / IMAGE DU DOSSIER PARENT EN FICHIER : payload multipart
        // (multer, champs « cover » et « parentImage »).
        const fd = new FormData()
        if (removeCover) {
          // SUPPRESSION EXPLICITE de l'affiche (bouton « Retirer le fichier ») :
          // drapeau de purge — le backend ÉCRASE la colonne cover_url par NULL ;
          // aucun chemin n'est resubmis.
          fd.append('remove_cover', 'true')
        } else if (file) {
          fd.append('cover', file)
        } else if (isEdit && storedLocalPath(existingCover)) {
          // Pas de nouvelle affiche mais payload multipart : l'affiche courante
          // est reprise via coverRemoteUrl, UNIQUEMENT si elle EST un chemin
          // local stocké (/uploads/…) — le backend détecte « sans changement »
          // et conserve EXACTEMENT la colonne cover_url en base.
          fd.append('coverRemoteUrl', storedLocalPath(existingCover))
        }
        // IMAGE DU DOSSIER PARENT (colonne parent_image) : même contrat que
        // l'affiche — suppression explicite / fichier / chemin local stocké.
        if (removeParentImage) {
          fd.append('remove_parent_image', 'true')
        } else if (parentFile) {
          fd.append('parentImage', parentFile)
        } else if (isEdit && storedLocalPath(existingParentImage)) {
          fd.append('parentRemoteUrl', storedLocalPath(existingParentImage))
        }
        // On n'envoie que les champs non vides : FormData stringifierait null
        // en "null" (ce qui polluerait les colonnes TEXT).
        Object.entries(fields).forEach(([k, v]) => {
          if (v !== null && v !== '') fd.append(k, v)
        })
        result = isEdit ? await api.movies.update(id, fd) : await api.movies.create(fd)
      } else {
        const payload = {
          ...fields,
          // SUPPRESSION EXPLICITE de l'affiche (bouton « Retirer le fichier ») :
          // drapeau de purge — le backend ÉCRASE cover_url par NULL. Jamais de
          // repli sur un chemin ci-dessous quand la suppression est armée.
          remove_cover: removeCover ? true : undefined,
          // AFFICHE (colonne cover_url) : URL distante SAISIE prioritaire ;
          // sinon (édition) UNIQUEMENT le chemin local stocké en base — jamais
          // un état obsolète. Le backend applique alors la règle « sans
          // changement » : cover_url conservée à l'identique.
          coverRemoteUrl: removeCover
            ? null
            : remoteUrl || ((isEdit && storedLocalPath(existingCover)) || null),
          // IMAGE DU DOSSIER PARENT (colonne parent_image) : pas d'URL distante
          // saisie (upload de fichier uniquement) — (édition) UNIQUEMENT le
          // chemin local stocké en base, ou drapeau de suppression explicite.
          remove_parent_image: removeParentImage ? true : undefined,
          parentRemoteUrl: removeParentImage
            ? null
            : ((isEdit && storedLocalPath(existingParentImage)) || null),
        }
        result = isEdit ? await api.movies.update(id, payload) : await api.movies.create(payload)
      }
      // Met à jour le state de l'affiche avec l'URL définitive renvoyée par le
      // backend (chemin local "/uploads/movies/…" ou URL distante), pour que
      // l'aperçu suive exactement le fichier stocké.
      if (isEdit && result.movie?.coverUrl) {
        setExistingCover(toDisplayCover(result.movie.coverUrl))
      }
      // Image du dossier parent : même resynchronisation (l'aperçu suit le
      // fichier stocké — upload manuel ou auto-import TMDb pour les séries).
      if (isEdit && result.movie) {
        setExistingParentImage(toDisplayCover(result.movie.parentImage))
        setRemoveParentImage(false)
      }
      // DOSSIER PARENT ENREGISTRÉ (« Suite… » OUI + nom renseigné) : le nom est
      // stocké en base (movies_series.parent_name) — il sera remis dans la liste
      // au prochain chargement des suggestions. En mode édition (formulaire
      // restant ouvert), on l'ajoute IMMÉDIATEMENT à la liste déroulante locale
      // (sans doublon, tri propre) : directement sélectionnable sans retaper.
      if (form.isSuite && form.parentName.trim()) {
        const added = form.parentName.trim()
        setParentFolderOptions((prev) =>
          prev.includes(added) ? prev : [...prev, added].sort((a, b) => a.localeCompare(b, 'fr'))
        )
      }
      // Retour à la vue d'ORIGINE (page source + sous-état recherche/filtres)
      // avec le toast de confirmation ; repli /films-series si aucune origine.
      navigate(origin?.path || '/films-series', { state: { toastKey: isEdit ? 'collection.updatedMovie' : 'collection.addedMovie', title: isEdit ? undefined : result.movie.title, ...(origin?.view || {}) } })
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return <div className="max-w-3xl mx-auto px-4 py-10 text-slate-400">{t('movieForm.loading')}</div>
  }
  if (notFound) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-10">
        <p className="text-rose-400">{t('movieForm.notFound')}</p>
        <a href="/films-series" className="btn-ghost inline-block">{t('movieForm.backToMovies')}</a>
      </div>
    )
  }

  const isSeries = form.entryType === 'series'

  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h1 className="cb-page-title text-2xl font-extrabold">
          {isEdit ? t('movieForm.pageTitleEdit') : t('movieForm.pageTitleNew')}
        </h1>
        {/* Recherche multi-sources (TMDb / OMDb / TVmaze) : pré-remplit le
            formulaire à partir d'une fiche trouvée. */}
        {!isEdit && (
          <button className="btn-ghost" onClick={() => setSearchOpen(true)}>{t('movieForm.searchBtn')}</button>
        )}
      </header>

      {error && (
        <p className="text-sm text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      <form onSubmit={submit} className="card p-6 space-y-6">
        {/* Affiche */}
        <fieldset className="space-y-3">
          <legend className="label !mb-0">{t('movieForm.coverSection')}</legend>
          <div className="flex gap-4 items-start">
            <div className="w-28 h-40 shrink-0 rounded-lg overflow-hidden bg-night-900 border border-night-600 grid place-items-center">
              {preview ? (
                <img src={preview} alt={t('movieForm.coverAlt')} className="w-full h-full object-contain" />
              ) : (
                // Placeholder « Aucune affiche » harmonisé sur --text-faint.
                <span className="text-xs text-slate-400 text-center px-2">{t('movieForm.noCover')}</span>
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
                      // Nouvelle affiche sélectionnée (ou annulée) : la
                      // suppression explicite demandée avant est caduque.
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
                  placeholder={t('movieForm.remoteUrlPlaceholder')}
                  value={remoteUrl}
                  onChange={(e) => {
                    setRemoteUrl(e.target.value)
                    // Une URL est (re)saisie : la suppression explicite demandée
                    // avant devient caduque.
                    if (e.target.value.trim()) setRemoveCover(false)
                  }}
                />
              </div>
              {/* « Retirer le fichier » — SUPPRESSION EXPLICITE de l'affiche :
                  retire le fichier éventuellement choisi + ré-initialise l'input
                  DOM, bascule immédiatement l'aperçu sur « Aucune affiche » et
                  arme le drapeau remove_cover envoyé au backend (colonne
                  cover_url -> NULL). Visible seulement si un fichier, une URL ou
                  l'affiche en base est à retirer. */}
              {(file || remoteUrl || (isEdit && existingCover)) && (
                <button
                  type="button"
                  className="text-[11px] text-slate-500 underline decoration-dotted hover:text-slate-300"
                  onClick={handleRemoveImage}
                >
                  {t('common.removeFile')}
                </button>
              )}
            </div>
          </div>
        </fieldset>

        <div className="grid sm:grid-cols-2 gap-4">
          {/* Type d'entrée : FILM ou SÉRIE (colonne entry_type, CHECK en base).
              Bascule segmentée — conditionne les champs Durée / Saisons. */}
          <Field label={t('movieForm.typeField')}>
            <div className="flex gap-1 rounded-lg border border-night-600 p-1 bg-night-900/60">
              <button
                type="button"
                onClick={() => setForm((f) => ({ ...f, entryType: 'movie' }))}
                aria-pressed={!isSeries}
                className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition ${
                  !isSeries ? 'bg-gold-500/90 text-night-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                {t('movieForm.typeMovie')}
              </button>
              <button
                type="button"
                onClick={() => setForm((f) => ({ ...f, entryType: 'series' }))}
                aria-pressed={isSeries}
                className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition ${
                  isSeries ? 'bg-gold-500/90 text-night-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                {t('movieForm.typeSeries')}
              </button>
            </div>
          </Field>
          <Field label={t('movieForm.titleField')}>
            <input className="input" value={form.title} onChange={set('title')} placeholder="Interstellar" required />
          </Field>
          <Field label={t('movieForm.originalTitleField')}>
            <input className="input" value={form.originalTitle} onChange={set('originalTitle')} placeholder="Interstellar (2014)" />
          </Field>
          {/* Réalisateur (films) / Créateur (séries) : champ texte LIBRE — pas
              de menu déroulant (pas de liste stricte pour ces champs) ; saisie
              manuelle toujours possible. */}
          <Field label={isSeries ? t('movieForm.creatorField') : t('movieForm.directorField')}>
            <input className="input" value={form.directorOrCreator} onChange={set('directorOrCreator')} placeholder={isSeries ? 'J. J. Abrams' : 'Christopher Nolan'} />
          </Field>
          <Field label={t('movieForm.releaseYearField')}>
            <input
              className="input"
              type="number"
              inputMode="numeric"
              min={1000}
              max={9999}
              value={form.releaseYear}
              onChange={(e) => setForm((f) => ({ ...f, releaseYear: e.target.value.replace(/[^0-9]/g, '').slice(0, 4) }))}
              placeholder="2014"
            />
          </Field>
          {/* Durée (films) : minutes, entier positif ≤ 10000 (contrat backend). */}
          {!isSeries && (
            <Field label={t('movieForm.runtimeField')}>
              <input
                className="input"
                type="number"
                inputMode="numeric"
                min={1}
                max={10000}
                value={form.runtimeMinutes}
                onChange={(e) => setForm((f) => ({ ...f, runtimeMinutes: e.target.value.replace(/[^0-9]/g, '').slice(0, 5) }))}
                placeholder="169"
              />
            </Field>
          )}
          {/* Saisons (séries) : entier positif ≤ 200 (contrat backend). */}
          {isSeries && (
            <Field label={t('movieForm.seasonsField')}>
              <input
                className="input"
                type="number"
                inputMode="numeric"
                min={1}
                max={200}
                value={form.seasonsCount}
                onChange={(e) => setForm((f) => ({ ...f, seasonsCount: e.target.value.replace(/[^0-9]/g, '').slice(0, 3) }))}
                placeholder="4"
              />
            </Field>
          )}
          {/* Épisodes (séries) : entier positif ≤ 100000 (contrat backend). Sert
              au compteur « X Episodes » de la tuile du dossier parent. */}
          {isSeries && (
            <Field label={t('movieForm.episodesField')}>
              <input
                className="input"
                type="number"
                inputMode="numeric"
                min="1"
                max="100000"
                value={form.episodesCount}
                onChange={(e) => setForm((f) => ({ ...f, episodesCount: e.target.value.replace(/[^0-9]/g, '').slice(0, 5) }))}
                placeholder="120"
              />
            </Field>
          )}
          {/* Genre : menu déroulant FIXE — liste STRICTE selon le type d'entrée
              (films / séries), « Vide » par défaut (colonne NULL si rien
              choisi) ; libellé traduit via i18n. */}
          <Field label={t('movieForm.genreField')}>
            <select className="input" value={form.genre} onChange={set('genre')}>
              <option value="">{t('common.emptyOption')}</option>
              {genreOptions.map(({ value, label }) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </Field>
          {/* Format : menu déroulant FIXE (options fermées, « Vide » par
              défaut — colonne NULL si rien choisi) ; libellé traduit via i18n. */}
          <Field label={t('movieForm.formatField')}>
            <select className="input" value={form.format} onChange={set('format')}>
              <option value="">{t('common.emptyOption')}</option>
              {formatOptions.map(({ value, label }) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </Field>
          {/* Collection : menu déroulant FIXE (options fermées, « Vide » par
              défaut) ; libellé traduit via i18n. */}
          <Field label={t('movieForm.collectionField')}>
            <select className="input" value={form.collection} onChange={set('collection')}>
              <option value="">{t('common.emptyOption')}</option>
              {collectionOptions.map(({ value, label }) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </Field>
          {/* Identifiant IMDb (« tt + chiffres ») : parseImdbId côté backend. */}
          <Field label={t('movieForm.imdbIdField')}>
            <input className="input font-mono" value={form.imdbId} onChange={set('imdbId')} placeholder="tt0133093" />
          </Field>
          {/* Identifiants TMDb / TVmaze : entiers positifs (contrat backend). */}
          <Field label={t('movieForm.tmdbIdField')}>
            <input
              className="input font-mono"
              value={form.tmdbId}
              onChange={(e) => setForm((f) => ({ ...f, tmdbId: e.target.value.replace(/[^0-9]/g, '').slice(0, 12) }))}
              placeholder="157336"
            />
          </Field>
          <Field label={t('movieForm.tvmazeIdField')}>
            <input
              className="input font-mono"
              value={form.tvmazeId}
              onChange={(e) => setForm((f) => ({ ...f, tvmazeId: e.target.value.replace(/[^0-9]/g, '').slice(0, 12) }))}
              placeholder="158"
            />
          </Field>
          {/* DATE D'AJOUT : remplie à la création (défaut = date du jour),
              modifiable. Stockée en base dans movies_series.added_date (DATE). */}
          <Field label={t('movieForm.addedDateField')}>
            <input className="input" type="date" value={form.addedDate} onChange={set('addedDate')} />
          </Field>
        </div>

        {/* REGROUPEMENT PARENT / ENFANT (même hiérarchie que disques-sous-artiste
            et tomes-sous-série BD) :
              - FILM  : menu « Suite… » NON (défaut, film autonome) / OUI ; si OUI,
                        le film est un ENFANT du dossier parent (nom saisi) + image
                        du dossier parent (upload / changement).
              - SÉRIE : regroupée AUTOMATIQUEMENT sous son dossier (titre) — pas de
                        menu « Suite… » ; l'image du dossier est importée
                        automatiquement (TMDb) et reste modifiable. */}
        <fieldset className="space-y-3 rounded-lg border border-night-600/60 bg-night-900/40 p-4">
          <legend className="label !mb-0 px-1">{t('movieForm.groupingSection')}</legend>

          {/* FILM : menu « Suite… » NON / OUI (NON = film autonome, pas de dossier). */}
          {!isSeries && (
            <Field label={t('movieForm.suiteField')}>
              <div className="flex gap-1 rounded-lg border border-night-600 p-1 bg-night-900/60">
                <button
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, isSuite: false }))}
                  aria-pressed={!form.isSuite}
                  className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition ${
                    !form.isSuite ? 'bg-gold-500/90 text-night-950' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {t('movieForm.suiteNo')}
                </button>
                <button
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, isSuite: true }))}
                  aria-pressed={form.isSuite}
                  className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition ${
                    form.isSuite ? 'bg-gold-500/90 text-night-950' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {t('movieForm.suiteYes')}
                </button>
              </div>
            </Field>
          )}

          {/* SÉRIE : regroupement automatique (pas de menu) — le dossier parent est
              le titre de la série ; l'image du dossier est importée automatiquement
              (TMDb) et reste modifiable ci-dessous. */}
          {isSeries && (
            <p className="text-xs text-slate-400">{t('movieForm.seriesAutoGroup')}</p>
          )}

          {/* Nom du DOSSIER PARENT : menu déroulant SAISSISSABLE pour un film
              « Suite… » OUI — choisir un dossier parent EXISTANT de cette
              bibliothèque (liste cloisonnée /api/movies/suggestions) OU saisir
              un nouveau nom librement ; après enregistrement validé, le nom
              saisi est ajouté à la liste (sans doublon, tri propre). Pour une
              série, le dossier est le titre (champ masqué — regroupement auto). */}
          {!isSeries && form.isSuite && (
            <Field label={t('movieForm.parentNameField')}>
              <ParentFolderCombobox
                value={form.parentName}
                onChange={(v) => setForm((f) => ({ ...f, parentName: v }))}
                options={parentFolderOptions}
                placeholder={t('movieForm.parentNamePlaceholder')}
              />
            </Field>
          )}

          {/* IMAGE DU DOSSIER PARENT (upload / changement) : visible pour un film
              « Suite… » OUI et pour toute série (regroupement auto). Repli propre
              img/no_group.jpg quand aucune image. */}
          {(!isSeries && form.isSuite) || isSeries ? (
            <div className="flex gap-4 items-start">
              <div className="w-20 h-28 shrink-0 rounded-lg overflow-hidden bg-night-900 border border-night-600 grid place-items-center">
                {parentPreview ? (
                  <img src={parentPreview} alt={t('movieForm.parentImageAlt')} className="w-full h-full object-cover" />
                ) : null}
              </div>
              <div className="flex-1 space-y-2">
                <label className="label !mb-0">{t('movieForm.parentImageField')}</label>
                <div>
                  <label className="btn-ghost cursor-pointer text-left !justify-start w-full sm:w-auto">
                    {parentFile ? t('common.changeFile') : t('common.uploadFile')}
                    <input
                      ref={parentFileInput}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0] || null
                        setParentFile(f)
                        // Nouvelle image sélectionnée : la suppression explicite
                        // demandée avant est caduque.
                        if (f) setRemoveParentImage(false)
                      }}
                    />
                  </label>
                  {parentFile && <p className="mt-1 text-xs text-slate-500 truncate">{parentFile.name}</p>}
                </div>
                {/* « Retirer le fichier » — SUPPRESSION EXPLICITE de l'image du
                    dossier parent (parent_image -> NULL pour tout le dossier). */}
                {(parentFile || (isEdit && existingParentImage)) && (
                  <button
                    type="button"
                    className="text-[11px] text-slate-500 underline decoration-dotted hover:text-slate-300"
                    onClick={handleRemoveParentImage}
                  >
                    {t('common.removeFile')}
                  </button>
                )}
              </div>
            </div>
          ) : null}
        </fieldset>

        <Field label={t('movieForm.notesField')}>
          <textarea
            className="input min-h-[90px]"
            value={form.notes}
            onChange={set('notes')}
            placeholder={t('movieForm.notesPlaceholder')}
          />
        </Field>

        <div className="flex flex-wrap gap-2 pt-2 border-t border-night-600/50">
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? t('common.saving') : isEdit ? t('movieForm.saveChanges') : t('common.addCollection')}
          </button>
          <button type="button" className="btn-ghost" onClick={() => navigate(origin?.path || '/films-series', { state: { ...(origin?.view || {}) } })}>{t('common.cancel')}</button>
        </div>
      </form>

      {/* Modale de recherche multi-sources (TMDb / OMDb / TVmaze) : un clic sur
          une fiche pré-remplit le formulaire puis la ferme. Le type d'entrée
          courant est transmis pour filtrer les résultats côté backend. */}
      <MovieSearchModal open={searchOpen} onClose={() => setSearchOpen(false)} onPrefill={handlePrefill} entryType={form.entryType} />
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
