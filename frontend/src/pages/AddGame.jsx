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
import GameSearchModal from '../components/GameSearchModal.jsx'
import ParentFolderCombobox from '../components/ParentFolderCombobox.jsx'
import { analyzeImageFile } from '../utils/imageQuality.js'
import ImageQualityNotice from '../components/ImageQualityNotice.jsx'

// « DATE D'AJOUT » du jour (temps local), format AAAA-MM-JJ strict :
// sert de valeur par défaut au champ lors de la création d'un nouveau jeu.
function todayIso() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// Classification PEGI (menu déroulant du formulaire) : valeurs fixes validées
// par le backend (PEGI_VALUES = [3, 7, 12, 16, 18]) ; '' = « non classé ».
const PEGI_OPTIONS = [3, 7, 12, 16, 18]

const EMPTY = {
  title: '',
  platform: '',
  developer: '',
  publisher: '',
  releaseYear: '',
  genre: '',
  format: '',
  collection: '',
  pegi: '',
  externalId: '',
  steamAppid: '',
  igdbId: '',
  barcode: '',
  notes: '',
  addedDate: todayIso(),
  // REGROUPEMENT PARENT / ENFANT (dossier parent — même hiérarchie que
  // disques-sous-artiste et tomes-sous-série BD) : « Suite… » NON par défaut
  // (jeu autonome, pas de dossier parent).
  isSuite: false,
  parentName: '',
}

// Menus déroulants FIXES « GENRE », « FORMAT » et « COLLECTION » : options
// fermées, « Vide » sélectionné par défaut. La valeur stockée en base est le
// LIBELLÉ FRANÇAIS (colonnes libres, sans validation de clé côté backend) ;
// l'affichage du menu est traduit via i18n (gameForm.*).
const GAME_GENRE_OPTIONS = [
  'Action', 'Plateforme', 'Combat', 'Beat them all', 'Tir', 'FPS', 'TPS',
  "Shoot 'em up", 'Battle royale', 'Aventure', 'Action-aventure',
  'Point-and-click', 'Visual novel', 'Survival horror', 'Infiltration',
  'Jeu de rôle / RPG', 'Action-RPG', 'JRPG', 'MMORPG', 'Tactical-RPG',
  "Hack'n'slash", 'Roguelike / Roguelite', 'Stratégie',
  'Stratégie en temps réel / STR', 'Stratégie au tour par tour', '4X',
  'Tower defense', 'MOBA', 'Simulation', 'Gestion',
  'City-builder / Construction', 'Simulation de vie', 'Simulation réaliste',
  'Réflexion / Puzzle', 'Course', 'Course arcade', 'Simulation automobile',
  'Sport', 'Rythme et musique', 'Party game', 'Jeux de société',
  'Bac à sable / Sandbox', 'Survie',
]
const GAME_FORMAT_OPTIONS = [
  'Boites', 'Cartouche', 'CD', 'DVD', 'Disquette', 'K7', 'Dématérialisé',
]
const GAME_COLLECTION_OPTIONS = [
  'Edition Collector', 'Coffret', 'Edition Spéciale', 'Edition Ultimate',
]
// Menu déroulant FIXE « PLATEFORME » : liste STRICTE, « Vide » sélectionné par
// défaut. La valeur stockée en base est le LIBELLÉ FRANÇAIS ; l'affichage du
// menu est traduit via i18n (gameForm.platforms.*).
const GAME_PLATFORM_OPTIONS = [
  'PC (Windows, macOS, Linux)',
  'PlayStation (PS1, PS2, PS3, PS4, PS5)',
  'PlayStation Portable (PSP, PS Vita)',
  'Xbox (Xbox, Xbox 360, Xbox One, Xbox Series X/S)',
  'Nintendo (NES, SNES, N64, GameCube, Wii, Wii U, Switch, Switch 2)',
  'Nintendo Portable (Game Boy, Game Boy Color, Game Boy Advance, DS, 3DS)',
  'Sega (Master System, Mega Drive, Saturn, Dreamcast, Game Gear)',
  'Atari (2600, 5200, 7800, Lynx, Jaguar)',
  'Neo Geo (AES, MVS, Pocket)',
  'PC Engine / TurboGrafx-16',
  'Mobile (iOS, Android)',
  'Réalité virtuelle (Meta Quest, PlayStation VR, Valve Index, HTC Vive)',
  'Cloud Gaming (GeForce Now, Xbox Cloud Gaming, Amazon Luna)',
  'Arcade',
  'Consoles rétro / Mini (Analogue Pocket, Evercade, etc.)',
]

// Clé i18n d'une option : MÊME algorithme que la génération des fichiers de
// traduction (NFD → accents retirés → minuscules → [^a-z0-9]+ → « _ » →
// « _ » extrêmes retirés). Ex. « Jeu de rôle / RPG » → jeu_de_role_rpg.
function slugKey(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
}

// Garantit qu'une valeur chargée (édition) correspond bien à une option du
// menu : les valeurs connues sont conservées, toute autre valeur (vide, NULL,
// ancienne saisie libre…) retombe sur '' (placeholder vide — jamais de valeur
// inventée).
function normalizeGameChoice(value, options) {
  const s = String(value || '').trim()
  return options.includes(s) ? s : ''
}

// Normalise une valeur « image » pour l'affichage (<img src>) — délégué au
// helper centralisé services/imageUrl.js :
//  - un chemin local (ex. "/uploads/games/cover-xxx.webp") est renvoyé RELATIF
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

/* Emblème par défaut des jeux vidéo sans couverture (repli propre servi en
   statique, même visuel que sur les tuiles « Mes Jeux vidéo ») — stocké en base
   par le backend quand aucune jaquette n'est trouvée/fournie. */
const IMG_NO_JV = '/img/no_jv.jpg'

export default function AddGame() {
  const { id } = useParams()
  const isEdit = Boolean(id)
  const navigate = useNavigate()
  const location = useLocation()
  // Vue d'ORIGINE capturée à l'ouverture du formulaire : émise par la page
  // source via location.state.from ({ path, view }) — destination du retour
  // après ENREGISTREMENT et ANNULATION. null si ouvert directement (URL/reload).
  const [origin] = useState(() => location.state?.from || null)
  const { t } = useTranslation()

  // Options « Genre » / « Format » / « Collection » : libellé traduit (i18n
  // gameForm.*), la valeur stockée en base reste le libellé français
  // (indépendant de la langue d'affichage).
  const genreOptions = useMemo(
    () => GAME_GENRE_OPTIONS.map((value) => ({ value, label: t(`gameForm.genres.${slugKey(value)}`) })),
    [t]
  )
  const formatOptions = useMemo(
    () => GAME_FORMAT_OPTIONS.map((value) => ({ value, label: t(`gameForm.formats.${slugKey(value)}`) })),
    [t]
  )
  const collectionOptions = useMemo(
    () => GAME_COLLECTION_OPTIONS.map((value) => ({ value, label: t(`gameForm.collections.${slugKey(value)}`) })),
    [t]
  )
  // Options « Plateforme » FIXES : liste stricte (gameForm.platforms.*) ; la
  // valeur stockée en base reste le libellé français.
  const platformOptions = useMemo(
    () => GAME_PLATFORM_OPTIONS.map((value) => ({ value, label: t(`gameForm.platforms.${slugKey(value)}`) })),
    [t]
  )

  // PRÉ-REMPLISSAGE depuis la collection (« + Ajouter dans ce dossier ») :
  // ?parentName=<nom> -> « Suite… » OUI + nom du dossier parent pré-rempli.
  const prefillParent = useMemo(() => {
    const params = new URLSearchParams(location.search)
    if (params.get('prefill') !== '1') return null
    const parentName = String(params.get('parentName') || '').trim()
    return parentName ? { isSuite: true, parentName } : null
  }, [location.search])
  const [form, setForm] = useState(() => (prefillParent ? { ...EMPTY, ...prefillParent } : EMPTY))
  const [file, setFile] = useState(null)
  // URL distante SAISIE pour la jaquette (Steam / IGDB / Open-Source-Games…) :
  // alternative au téléversement de fichier — le backend la télécharge dans
  // ./uploads/games au moment de l'enregistrement.
  const [remoteUrl, setRemoteUrl] = useState('')
  const [existingCover, setExistingCover] = useState('')
  // QUALITÉ / NETTETÉ de la jaquette sélectionnée (analyse Canvas non bloquante) :
  // alerte basse résolution / flou + option « Accentuer légèrement la netteté »
  // (envoyée au backend comme champ `sharpen` -> sharpening doux conditionnel).
  const [coverAnalysis, setCoverAnalysis] = useState(null)
  const [coverSharpen, setCoverSharpen] = useState(false)
  const [loading, setLoading] = useState(isEdit)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notFound, setNotFound] = useState(false)
  // Modale de recherche multi-sources (RAWG / Steam / IGDB / Open-Source-Games).
  const [searchOpen, setSearchOpen] = useState(false)
  const fileInput = useRef(null)
  // SUPPRESSION EXPLICITE (« Retirer le fichier ») : true uniquement quand
  // l'utilisateur a retiré la JAQUETTE COURANTE en base (cover_url). Le
  // payload enverra alors `remove_cover` = "true" et le backend ÉCRASERA la
  // colonne par NULL — jamais un repli sur l'ancienne image.
  const [removeCover, setRemoveCover] = useState(false)
  // IMAGE DU DOSSIER PARENT (regroupement parent / enfant — même hiérarchie que
  // disques-sous-artiste et tomes-sous-série BD) : fichier téléversé (champ
  // « parentImage »), image courante en base + drapeau de suppression explicite.
  const [parentFile, setParentFile] = useState(null)
  const [existingParentImage, setExistingParentImage] = useState('')
  const [removeParentImage, setRemoveParentImage] = useState(false)
  const parentFileInput = useRef(null)
  // DOSSIERS PARENTS EXISTANTS de CETTE bibliothèque (video_games) : alimentent
  // le menu déroulant SAISSISSABLE « Nom du dossier parent » (choisir une
  // option existante OU saisir un nouveau nom librement). Cloisonnement strict
  // par bibliothèque : la liste vient UNIQUEMENT de /api/games/suggestions —
  // jamais des autres bibliothèques.
  const [parentFolderOptions, setParentFolderOptions] = useState([])
  useEffect(() => {
    let cancelled = false
    api.games
      .suggestions()
      .then((data) => {
        if (cancelled) return
        setParentFolderOptions(data.parentFolders || [])
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  // Chargement en mode édition (GET /api/games/:id → { game }).
  useEffect(() => {
    if (!isEdit) return
    const gameId = id
    let cancelled = false
    api.games
      .get(gameId)
      .then((data) => {
        if (cancelled) return
        const g = data.game
        setForm({
          title: g.title || '',
          // Menu « Plateforme » FIXE : valeur connue conservée, sinon
          // placeholder vide (jamais de valeur inventée — anciennes saisies
          // libres perdues).
          platform: normalizeGameChoice(g.platform, GAME_PLATFORM_OPTIONS),
          developer: g.developer || '',
          publisher: g.publisher || '',
          // Année de sortie : nombre dans le DTO → chaîne pour l'input number.
          releaseYear: g.releaseYear ? String(g.releaseYear) : '',
          // Menus « Genre » / « Format » / « Collection » FIXES : valeur connue
          // conservée, sinon placeholder vide (jamais de valeur inventée —
          // anciennes saisies libres perdues).
          genre: normalizeGameChoice(g.genre, GAME_GENRE_OPTIONS),
          format: normalizeGameChoice(g.format, GAME_FORMAT_OPTIONS),
          collection: normalizeGameChoice(g.collection, GAME_COLLECTION_OPTIONS),
          pegi: g.pegi != null ? String(g.pegi) : '',
          externalId: g.externalId || '',
          steamAppid: g.steamAppid != null ? String(g.steamAppid) : '',
          igdbId: g.igdbId != null ? String(g.igdbId) : '',
          barcode: g.barcode || '',
          notes: g.notes || '',
          // DATE D'AJOUT : remplie par le backend à la création, modifiable ici.
          addedDate: g.addedDate ? String(g.addedDate).slice(0, 10) : todayIso(),
          // REGROUPEMENT PARENT / ENFANT (dossier parent) : « Suite… » OUI/NON
          // + nom du dossier parent (jamais de valeur inventée — repli NON si
          // aucune donnée en base).
          isSuite: Boolean(g.isSuite),
          parentName: g.parentName || '',
        })
        setExistingCover(toDisplayCover(g.coverUrl))
        setExistingParentImage(toDisplayCover(g.parentImage))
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

  // Aperçu de la jaquette :
  //  - fichier sélectionné   -> objet URL local (File)
  //  - URL distante saisie   -> telle quelle (doit être http/https)
  //  - jeu existant          -> URL normalisée toDisplayCover, mise à jour
  //    après chaque enregistrement via result.game.coverUrl
  const preview = useMemo(() => {
    if (file) return URL.createObjectURL(file)
    // Suppression EXPLICITE armée : l'aperçu retombe immédiatement sur le
    // placeholder « Aucune jaquette » — jamais de repli sur une URL ou la
    // valeur en base (cover_url -> NULL au submit via remove_cover=true).
    if (!removeCover && remoteUrl) return /^https?:\/\//.test(remoteUrl) ? toDisplayImageUrl(remoteUrl) : null
    if (isEdit && !removeCover && existingCover) return toDisplayCover(existingCover)
    // Aucune jaquette sélectionnée : l'emblème par défaut img/no_jv.jpg
    // s'affiche IMMÉDIATEMENT — exactement le visuel stocké en base par le
    // backend (repli propre, jamais un simple placeholder CSS).
    return IMG_NO_JV
  }, [file, remoteUrl, existingCover, removeCover, isEdit])

  // Aperçu de l'IMAGE DU DOSSIER PARENT :
  //  - fichier sélectionné   -> objet URL local (File)
  //  - jeu existant          -> URL normalisée toDisplayCover (image en base)
  const parentPreview = useMemo(() => {
    if (parentFile) return URL.createObjectURL(parentFile)
    if (!removeParentImage && existingParentImage) return toDisplayCover(existingParentImage)
    return null
  }, [parentFile, existingParentImage, removeParentImage])

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }))

  // SUPPRESSION EXPLICITE de la jaquette (« Retirer le fichier ») :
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

  // SUPPRESSION EXPLICITE de l'image du DOSSIER PARENT (« Retirer le fichier ») :
  // retire le fichier éventuellement choisi + ré-initialise l'input DOM, bascule
  // immédiatement l'aperçu sur « aucune image » et arme le drapeau
  // remove_parent_image envoyé au backend (parent_image -> NULL pour tout le
  // dossier — image GLOBALE).
  const handleRemoveParentImage = () => {
    setParentFile(null)
    if (parentFileInput.current) parentFileInput.current.value = ''
    if (isEdit && existingParentImage) {
      setExistingParentImage('')
      setRemoveParentImage(true)
    }
  }

  // Pré-remplissage depuis la modale de recherche (fiche normalisée :
  // { title, cover_url, platform, genre, developer, publisher, release_year,
  //   description, barcode, external_id, source }). Les valeurs vides sont
  // ignorées afin de ne pas écraser une saisie déjà présente. La jaquette
  // distante est portée par `remoteUrl` : le backend la télécharge et la
  // stocke localement au moment de l'enregistrement.
  const handlePrefill = (record) => {
    const clean = (v) => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim())
    setForm((f) => ({
      ...f,
      title: clean(record.title) || f.title,
      // Menu « Plateforme » FIXE : une plateforme importée hors liste n'est
      // pas retenue (jamais de valeur inventée dans le <select>).
      platform: normalizeGameChoice(clean(record.platform), GAME_PLATFORM_OPTIONS) || f.platform,
      // Menu « Genre » FIXE : un genre importé hors liste n'est pas retenu
      // (jamais de valeur inventée dans le <select>).
      genre: normalizeGameChoice(clean(record.genre), GAME_GENRE_OPTIONS) || f.genre,
      developer: clean(record.developer) || f.developer,
      publisher: clean(record.publisher) || f.publisher,
      releaseYear: record.release_year ? String(record.release_year) : f.releaseYear,
      barcode: clean(record.barcode) || f.barcode,
      externalId: clean(record.external_id) || f.externalId,
      // Synopsis / description fourni par la source (RAWG / IGDB / Steam /
      // Open-Source-Games) : pré-remplit le champ « Résumé » — jamais
      // d'écrasement d'une saisie manuelle déjà présente, et champ laissé
      // vide si absent.
      notes: clean(record.description) || f.notes,
    }))
    const cover = clean(record.cover_url)
    if (cover) setRemoteUrl(cover)
  }

  // ANALYSE QUALITÉ / NETTETÉ de la jaquette sélectionnée : non bloquante — à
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
      setError(t('gameForm.errorRequired'))
      return
    }
    setSaving(true)
    try {
      let result
      // Champs du payload (snake_case, contrat cleanGame du backend) :
      //  - release_year : entier 4 chiffres ou null ;
      //  - pegi         : 3/7/12/16/18 ou null ;
      //  - barcode      : 8–14 chiffres ou null (le backend nettoie) ;
      //  - added_date   : AAAA-MM-JJ ou null (défaut = aujourd'hui).
      const fields = {
        title: form.title,
        platform: form.platform || null,
        developer: form.developer || null,
        publisher: form.publisher || null,
        release_year: form.releaseYear ? Number(form.releaseYear) : null,
        // Menus « Genre » / « Format » / « Collection » FIXES : libellé français
        // stocké (ou null si vide).
        genre: form.genre || null,
        format: form.format || null,
        collection: form.collection || null,
        pegi: form.pegi ? Number(form.pegi) : null,
        external_id: form.externalId || null,
        steam_appid: form.steamAppid ? Number(form.steamAppid) : null,
        igdb_id: form.igdbId ? Number(form.igdbId) : null,
        barcode: form.barcode || null,
        notes: form.notes || null,
        // DATE D'AJOUT : remplie à la création (défaut = aujourd'hui),
        // modifiable dans le formulaire.
        added_date: form.addedDate || null,
        // NETTETÉ CONDITIONNELLE : « Accentuer légèrement la netteté » activée
        // sur la jaquette -> le backend applique un sharpening doux (sharp) ;
        // sinon null -> 'auto' (détection serveur).
        sharpen: file && coverSharpen ? 'true' : null,
        // Regroupement parent / enfant (même hiérarchie que disques-sous-artiste
        // et tomes-sous-série BD) : « Suite… » OUI/NON + nom du dossier parent.
        is_suite: Boolean(form.isSuite),
        parent_name: form.parentName || null,
      }
      if (file || parentFile) {
        // JAQUETTE EN FICHIER : payload multipart (multer, champ « cover »).
        const fd = new FormData()
        if (removeCover) {
          // SUPPRESSION EXPLICITE de la jaquette (bouton « Retirer le fichier ») :
          // drapeau de purge — le backend ÉCRASE la colonne cover_url par NULL ;
          // aucun chemin n'est resubmis.
          fd.append('remove_cover', 'true')
        } else if (file) {
          fd.append('cover', file)
        } else if (isEdit && storedLocalPath(existingCover)) {
          // Pas de nouvelle jaquette mais payload multipart : la jaquette
          // courante est reprise via coverRemoteUrl, UNIQUEMENT si elle EST un
          // chemin local stocké (/uploads/…) — le backend détecte « sans
          // changement » et conserve EXACTEMENT la colonne cover_url en base.
          fd.append('coverRemoteUrl', storedLocalPath(existingCover))
        }
        // IMAGE DU DOSSIER PARENT (colonne parent_image) : même contrat que
        // la jaquette — suppression explicite / fichier / chemin local stocké.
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
        result = isEdit ? await api.games.update(id, fd) : await api.games.create(fd)
      } else {
        const payload = {
          ...fields,
          // SUPPRESSION EXPLICITE de la jaquette (bouton « Retirer le fichier ») :
          // drapeau de purge — le backend ÉCRASE cover_url par NULL. Jamais de
          // repli sur un chemin ci-dessous quand la suppression est armée.
          remove_cover: removeCover ? true : undefined,
          // JAQUETTE (colonne cover_url) : URL distante SAISIE prioritaire ;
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
        result = isEdit ? await api.games.update(id, payload) : await api.games.create(payload)
      }
      // Met à jour le state de la jaquette avec l'URL définitive renvoyée par
      // le backend (chemin local "/uploads/games/…" ou URL distante), pour que
      // l'aperçu suive exactement le fichier stocké.
      if (isEdit && result.game?.coverUrl) {
        setExistingCover(toDisplayCover(result.game.coverUrl))
      }
      // Image du dossier parent : même resynchronisation (l'aperçu suit le
      // fichier stocké).
      if (isEdit && result.game) {
        setExistingParentImage(toDisplayCover(result.game.parentImage))
        setRemoveParentImage(false)
      }
      // DOSSIER PARENT ENREGISTRÉ (« Suite… » OUI + nom renseigné) : le nom est
      // stocké en base (video_games.parent_name) — il sera remis dans la liste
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
      // avec le toast de confirmation ; repli /jeux-video si aucune origine.
      navigate(origin?.path || '/jeux-video', { state: { toastKey: isEdit ? 'collection.updatedGame' : 'collection.addedGame', title: isEdit ? undefined : result.game.title, ...(origin?.view || {}) } })
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return <div className="max-w-3xl mx-auto px-4 py-10 text-slate-400">{t('gameForm.loading')}</div>
  }
  if (notFound) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-10">
        <p className="text-rose-400">{t('gameForm.notFound')}</p>
        <a href="/jeux-video" className="btn-ghost inline-block">{t('gameForm.backToGames')}</a>
      </div>
    )
  }

  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h1 className="cb-page-title text-2xl font-extrabold">
          {isEdit ? t('gameForm.pageTitleEdit') : t('gameForm.pageTitleNew')}
        </h1>
        {/* Recherche multi-sources (RAWG / Steam / IGDB / Open-Source-Games) :
            pré-remplit le formulaire à partir d'une fiche trouvée. */}
        {!isEdit && (
          <button className="btn-ghost" onClick={() => setSearchOpen(true)}>{t('gameForm.searchBtn')}</button>
        )}
      </header>

      {error && (
        <p className="text-sm text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      <form onSubmit={submit} className="card p-6 space-y-6">
        {/* Jaquette */}
        <fieldset className="space-y-3">
          <legend className="label !mb-0">{t('gameForm.coverSection')}</legend>
          <div className="flex gap-4 items-start">
            <div className="w-32 h-32 shrink-0 rounded-lg overflow-hidden bg-night-900 border border-night-600 grid place-items-center">
              {preview ? (
                <img src={preview} alt={t('gameForm.coverAlt')} className="w-full h-full object-cover" />
              ) : (
                // Placeholder « Aucune jaquette » harmonisé sur --text-faint.
                <span className="text-xs text-slate-400 text-center px-2">{t('gameForm.noCover')}</span>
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
                      // Nouvelle jaquette sélectionnée (ou annulée) : la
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
                  placeholder={t('gameForm.remoteUrlPlaceholder')}
                  value={remoteUrl}
                  onChange={(e) => {
                    setRemoteUrl(e.target.value)
                    // Une URL est (re)saisie : la suppression explicite demandée
                    // avant devient caduque.
                    if (e.target.value.trim()) setRemoveCover(false)
                  }}
                />
              </div>
              {/* « Retirer le fichier » — SUPPRESSION EXPLICITE de la jaquette :
                  retire le fichier éventuellement choisi + ré-initialise l'input
                  DOM, bascule immédiatement l'aperçu sur « Aucune jaquette » et
                  arme le drapeau remove_cover envoyé au backend (colonne
                  cover_url -> NULL). Visible seulement si un fichier, une URL ou
                  la jaquette en base est à retirer. */}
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
          <Field label={t('gameForm.titleField')}>
            <input className="input" value={form.title} onChange={set('title')} placeholder="Elden Ring" required />
          </Field>
          {/* Plateforme : menu déroulant FIXE — liste STRICTE, « Vide » par
              défaut (colonne NULL si rien choisi) ; libellé traduit via i18n. */}
          <Field label={t('gameForm.platformField')}>
            <select className="input" value={form.platform} onChange={set('platform')}>
              <option value="">{t('common.emptyOption')}</option>
              {platformOptions.map(({ value, label }) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </Field>
          {/* Développeur : champ texte LIBRE — pas de menu déroulant (pas de
              liste stricte pour ce champ) ; saisie manuelle toujours possible. */}
          <Field label={t('gameForm.developerField')}>
            <input className="input" value={form.developer} onChange={set('developer')} placeholder="FromSoftware" />
          </Field>
          {/* Éditeur : champ texte LIBRE — pas de menu déroulant (pas de liste
              stricte pour ce champ) ; saisie manuelle toujours possible. */}
          <Field label={t('gameForm.publisherField')}>
            <input className="input" value={form.publisher} onChange={set('publisher')} placeholder="Bandai Namco" />
          </Field>
          <Field label={t('gameForm.releaseYearField')}>
            <input
              className="input"
              type="number"
              inputMode="numeric"
              min={1000}
              max={9999}
              value={form.releaseYear}
              onChange={(e) => setForm((f) => ({ ...f, releaseYear: e.target.value.replace(/[^0-9]/g, '').slice(0, 4) }))}
              placeholder="2024"
            />
          </Field>
          {/* Genre : menu déroulant FIXE (options fermées, « Vide » par défaut
              — colonne NULL si rien choisi) ; libellé traduit via i18n. */}
          <Field label={t('gameForm.genreField')}>
            <select className="input" value={form.genre} onChange={set('genre')}>
              <option value="">{t('common.emptyOption')}</option>
              {genreOptions.map(({ value, label }) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </Field>
          {/* Format : menu déroulant FIXE (options fermées, « Vide » par
              défaut) ; libellé traduit via i18n. */}
          <Field label={t('gameForm.formatField')}>
            <select className="input" value={form.format} onChange={set('format')}>
              <option value="">{t('common.emptyOption')}</option>
              {formatOptions.map(({ value, label }) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </Field>
          {/* Collection : menu déroulant FIXE (options fermées, « Vide » par
              défaut) ; libellé traduit via i18n. */}
          <Field label={t('gameForm.collectionField')}>
            <select className="input" value={form.collection} onChange={set('collection')}>
              <option value="">{t('common.emptyOption')}</option>
              {collectionOptions.map(({ value, label }) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </Field>
          {/* PEGI (menu déroulant) : valeurs fixes validées par le backend ;
              placeholder vide = « non classé » (colonne NULL). */}
          <Field label={t('gameForm.pegiField')}>
            <select className="input" value={form.pegi} onChange={set('pegi')}>
              <option value="">{t('gameForm.selectPlaceholder')}</option>
              {PEGI_OPTIONS.map((p) => (
                <option key={p} value={p}>{`PEGI ${p}`}</option>
              ))}
            </select>
          </Field>
          {/* Code-barres (EAN/UPC) du jeu physique : chiffres uniquement,
              8 à 14 attendus (même règle que le lookup disques). */}
          <Field label={t('gameForm.barcodeField')}>
            <input
              className="input font-mono"
              value={form.barcode}
              onChange={(e) => setForm((f) => ({ ...f, barcode: e.target.value.replace(/[^0-9]/g, '').slice(0, 14) }))}
              placeholder="5713757…"
            />
          </Field>
          {/* DATE D'AJOUT : remplie à la création (défaut = date du jour),
              modifiable. Stockée en base dans video_games.added_date (DATE). */}
          <Field label={t('gameForm.addedDateField')}>
            <input className="input" type="date" value={form.addedDate} onChange={set('addedDate')} />
          </Field>
        </div>

        {/* REGROUPEMENT PARENT / ENFANT (même hiérarchie que disques-sous-artiste
            et tomes-sous-série BD) : menu « Suite… » NON (défaut, jeu autonome) /
            OUI ; si OUI, le jeu est un ENFANT du dossier parent (nom saisi) +
            image du dossier parent (upload / changement). Repli propre
            img/no_jv.jpg quand aucune image. */}
        <fieldset className="space-y-3 rounded-lg border border-night-600/60 bg-night-900/40 p-4">
          <legend className="label !mb-0 px-1">{t('gameForm.groupingSection')}</legend>

          {/* Menu « Suite… » NON / OUI (NON = jeu autonome, pas de dossier). */}
          <Field label={t('gameForm.suiteField')}>
            <div className="flex gap-1 rounded-lg border border-night-600 p-1 bg-night-900/60">
              <button
                type="button"
                onClick={() => setForm((f) => ({ ...f, isSuite: false }))}
                aria-pressed={!form.isSuite}
                className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition ${
                  !form.isSuite ? 'bg-gold-500/90 text-night-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                {t('gameForm.suiteNo')}
              </button>
              <button
                type="button"
                onClick={() => setForm((f) => ({ ...f, isSuite: true }))}
                aria-pressed={form.isSuite}
                className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition ${
                  form.isSuite ? 'bg-gold-500/90 text-night-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                {t('gameForm.suiteYes')}
              </button>
            </div>
          </Field>

          {/* Nom du DOSSIER PARENT : menu déroulant SAISSISSABLE pour un jeu
              « Suite… » OUI — choisir un dossier parent EXISTANT de cette
              bibliothèque (liste cloisonnée /api/games/suggestions) OU saisir
              un nouveau nom librement ; après enregistrement validé, le nom
              saisi est ajouté à la liste (sans doublon, tri propre). */}
          {form.isSuite && (
            <Field label={t('gameForm.parentNameField')}>
              <ParentFolderCombobox
                value={form.parentName}
                onChange={(v) => setForm((f) => ({ ...f, parentName: v }))}
                options={parentFolderOptions}
                placeholder={t('gameForm.parentNamePlaceholder')}
              />
            </Field>
          )}

          {/* IMAGE DU DOSSIER PARENT (upload / changement) : visible pour un jeu
              « Suite… » OUI. Repli propre img/no_jv.jpg quand aucune image. */}
          {form.isSuite ? (
            <div className="flex gap-4 items-start">
              <div className="w-20 h-28 shrink-0 rounded-lg overflow-hidden bg-night-900 border border-night-600 grid place-items-center">
                {parentPreview ? (
                  <img src={parentPreview} alt={t('gameForm.parentImageAlt')} className="w-full h-full object-cover" />
                ) : null}
              </div>
              <div className="flex-1 space-y-2">
                <label className="label !mb-0">{t('gameForm.parentImageField')}</label>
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

        <Field label={t('gameForm.notesField')}>
          <textarea
            className="input min-h-[90px]"
            value={form.notes}
            onChange={set('notes')}
            placeholder={t('gameForm.notesPlaceholder')}
          />
        </Field>

        <div className="flex flex-wrap gap-2 pt-2 border-t border-night-600/50">
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? t('common.saving') : isEdit ? t('gameForm.saveChanges') : t('common.addCollection')}
          </button>
          <button type="button" className="btn-ghost" onClick={() => navigate(origin?.path || '/jeux-video', { state: { ...(origin?.view || {}) } })}>{t('common.cancel')}</button>
        </div>
      </form>

      {/* Modale de recherche multi-sources (RAWG / Steam / IGDB / Open-Source-Games) :
          un clic sur une fiche pré-remplit le formulaire puis la ferme. */}
      <GameSearchModal open={searchOpen} onClose={() => setSearchOpen(false)} onPrefill={handlePrefill} />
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
