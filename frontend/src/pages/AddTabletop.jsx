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
import TabletopSearchModal from '../components/TabletopSearchModal.jsx'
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

const EMPTY = {
  title: '',
  entryType: 'boardgame',
  systemOrDesigner: '',
  publisher: '',
  releaseYear: '',
  playersMin: '',
  playersMax: '',
  playtimeMinutes: '',
  minAge: '',
  genreMechanic: '',
  notes: '',
  addedDate: todayIso(),
  // REGROUPEMENT PARENT / ENFANT (dossier parent — même hiérarchie que
  // disques-sous-artiste et tomes-sous-série BD) : « Suite… » NON par défaut
  // (jeu autonome, pas de dossier parent).
  isSuite: false,
  parentName: '',
}

// Menus déroulants FIXES du formulaire JDR / Plateau : options fermées, « Vide »
// sélectionné par défaut. La valeur stockée en base est le LIBELLÉ FRANÇAIS
// (colonnes libres, sans validation de clé côté backend) ; l'affichage du menu
// est traduit via i18n (tabletopForm.*).
//  - SYSTÈME JDR (rpg uniquement) : 41 options.
//  - GENRE JEU DE RÔLE (rpg) / GENRE MÉCANIQUE (boardgame) : le champ
//    « Genre / Mécanique » bascule de l'un à l'autre selon le type d'entrée.
const TT_SYSTEM_OPTIONS = [
  '2d20', 'AD&D (Advanced Dungeons & Dragons 1e / 2e)', 'Age System',
  "Apocalypse World / PbtA (Propulsé par l'Apocalypse)",
  'Basic Roleplaying / BRP',
  'Belonging Outside Belonging / No Dice No Masters',
  'Blades in the Dark / Forged in the Dark (FitD)',
  'Carved from Brindlewood', 'Cortex Prime', 'Cypher System',
  'D&D (OD&D / B/X / BECMI)', 'D&D 3e / 3.5e', 'D&D 4e', 'D&D 5e', 'D100',
  'D20 System', 'D6 System', 'Diceless (Sans dés)',
  'Dungeon Crawl Classics / DCC', 'FATE', 'Fudge', 'Gumshoe', 'GURPS',
  'HERO System', 'Index Card RPG / ICRPG',
  'Into the Odd / Electric Bastionland', 'Knave', 'Lasers & Feelings',
  'Mörk Borg', 'Mutant & Masterminds', 'Old-School Essentials / OSE',
  'One-Roll Engine / ORE', 'OSR (Old-School Renaissance)',
  'Pathfinder / PF2e', 'Rolemaster', 'Savage Worlds', 'Shadowrun',
  'Storyteller / Storytelling System (Monde des Ténèbres)', 'Trophy',
  'Unisystem', 'Year Zero Engine',
]
const TT_RPG_GENRE_OPTIONS = [
  'Anticipation', "Cape et d'épée", 'Contemporain', 'Cozy / Tranche de vie',
  'Cyberpunk', 'Dark fantasy', 'Dieselpunk', 'Dystopie', 'Enquête et policier',
  'Espionnage', 'Fantastique', 'Fantasy', 'Gothique', 'Heroic fantasy',
  'High fantasy', 'Historique', 'Horreur', 'Horreur cosmique / Lovecraftien',
  'Low fantasy', 'Mécha', 'Médiéval fantastique', 'Mythologique',
  'Occulte et ésotérique', 'Onirique', 'Piraterie', 'Post-apocalyptique',
  'Pulp', 'Science-fiction', 'Science-fantasy', 'Solarpunk', 'Space opera',
  'Steampunk', 'Super-héros', 'Sword and sorcery', 'Uchronie',
  'Urban fantasy', 'Western', 'Western spaghetti / Weird West',
  'Wuxia / Arts martiaux', 'Zombies / Survie',
]
const TT_MECHANIC_OPTIONS = [
  'Abstrait', 'Améritrash', 'Assymétrique', 'Bluff et déduction',
  'Commerce et négociation', 'Contrôle de territoire', 'Coopératif',
  'Course', 'Deck-building', 'Déduction sociale / Rôles cachés', 'Draft',
  'Dungeon crawler', 'Enchères', 'Enquête et mystère', 'Escape game',
  "Eurogame / Jeu à l'allemande", 'Exploration / 4X', 'Familial',
  'Gestion de main', 'Gestion de ressources', 'Initié / Expert',
  "Jeu d'ambiance / Party game", 'Jeu de cartes', 'Jeu de combinaisons',
  'Jeu de connaissances / Quiz', 'Jeu de construction / City-builder',
  'Jeu de dés', 'Jeu de figurines', 'Jeu de lettres et mots',
  'Jeu de parcours', 'Jeu de plis', 'Jeu de rôle / JDR', 'Jeu narratif',
  'Legacy', 'Parcours et mouvement', "Placement d'ouvriers",
  'Placement de tuiles', 'Prise de risque / Stop ou encore', 'Programmation',
  'Rapidité et adresse', 'Roll and write / Flip and write',
  'Semi-coopératif', 'Solo', 'Wargame',
]

// Clé i18n d'une option : MÊME algorithme que la génération des fichiers de
// traduction (NFD → accents retirés → minuscules → [^a-z0-9]+ → « _ » →
// « _ » extrêmes retirés). Ex. « Jeu de rôle / JDR » → jeu_de_role_jdr.
function slugKey(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
}

// Garantit qu'une valeur chargée (édition) correspond bien à une option du
// menu : les valeurs connues sont conservées, toute autre valeur (vide, NULL,
// ancienne saisie libre…) retombe sur '' (placeholder vide — jamais de valeur
// inventée).
function normalizeTtChoice(value, options) {
  const s = String(value || '').trim()
  return options.includes(s) ? s : ''
}

// Normalise une valeur « image » pour l'affichage (<img src>) — délégué au
// helper centralisé services/imageUrl.js :
//  - un chemin local (ex. "/uploads/tabletop/cover-xxx.webp") est renvoyé
//    RELATIF (résolu contre l'origine courante — jamais de hôte codé en dur) ;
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

/* Emblème par défaut des jeux de rôle / plateaux sans couverture (repli propre
   servi en statique, même visuel que sur les tuiles « Mes JDR & Plateau ») —
   stocké en base par le backend quand aucune couverture n'est trouvée/fournie. */
const IMG_NO_JDR = '/img/no_jdr.jpg'

export default function AddTabletop() {
  const { id } = useParams()
  const isEdit = Boolean(id)
  const navigate = useNavigate()
  const location = useLocation()
  // Vue d'ORIGINE capturée à l'ouverture du formulaire : émise par la page
  // source via location.state.from ({ path, view }) — destination du retour
  // après ENREGISTREMENT et ANNULATION. null si ouvert directement (URL/reload).
  const [origin] = useState(() => location.state?.from || null)
  const { t } = useTranslation()

  // Options « Système JDR » / « Genre JDR » / « Mécanique » : libellé traduit
  // (i18n tabletopForm.*), la valeur stockée en base reste le libellé français
  // (indépendant de la langue d'affichage).
  const systemOptions = useMemo(
    () => TT_SYSTEM_OPTIONS.map((value) => ({ value, label: t(`tabletopForm.systems.${slugKey(value)}`) })),
    [t]
  )
  const rpgGenreOptions = useMemo(
    () => TT_RPG_GENRE_OPTIONS.map((value) => ({ value, label: t(`tabletopForm.rpgGenres.${slugKey(value)}`) })),
    [t]
  )
  const mechanicOptions = useMemo(
    () => TT_MECHANIC_OPTIONS.map((value) => ({ value, label: t(`tabletopForm.mechanics.${slugKey(value)}`) })),
    [t]
  )

  // PRÉ-REMPLISSAGE depuis la collection (« + Ajouter dans ce dossier ») :
  // ?parentName=<nom> -> « Suite… » OUI + nom du dossier parent pré-rempli ;
  // ?entryType=rpg|boardgame -> type d'entrée du dossier (les dossiers JDR et
  // plateau sont strictement séparés — l'ajout reprend le type du dossier).
  const prefillParent = useMemo(() => {
    const params = new URLSearchParams(location.search)
    if (params.get('prefill') !== '1') return null
    const parentName = String(params.get('parentName') || '').trim()
    if (!parentName) return null
    const entryType = params.get('entryType') === 'rpg' ? 'rpg' : params.get('entryType') === 'boardgame' ? 'boardgame' : null
    return { isSuite: true, parentName, ...(entryType ? { entryType } : {}) }
  }, [location.search])
  const [form, setForm] = useState(() => (prefillParent ? { ...EMPTY, ...prefillParent } : EMPTY))
  const [file, setFile] = useState(null)
  // URL distante SAISIE pour la couverture (BGG / The BGDB…) : alternative au
  // téléversement de fichier — le backend la télécharge dans ./uploads/tabletop
  // au moment de l'enregistrement.
  const [remoteUrl, setRemoteUrl] = useState('')
  const [existingCover, setExistingCover] = useState('')
  // QUALITÉ / NETTETÉ de la couverture sélectionnée (analyse Canvas non bloquante) :
  // alerte basse résolution / flou + option « Accentuer légèrement la netteté »
  // (envoyée au backend comme champ `sharpen` -> sharpening doux conditionnel).
  const [coverAnalysis, setCoverAnalysis] = useState(null)
  const [coverSharpen, setCoverSharpen] = useState(false)
  const [loading, setLoading] = useState(isEdit)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notFound, setNotFound] = useState(false)
  // Modale de recherche multi-sources (BGG / The BGDB).
  const [searchOpen, setSearchOpen] = useState(false)
  const fileInput = useRef(null)
  // SUPPRESSION EXPLICITE (« Retirer le fichier ») : true uniquement quand
  // l'utilisateur a retiré la COUVERTURE COURANTE en base (cover_url). Le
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
  // DOSSIERS PARENTS EXISTANTS de CETTE bibliothèque (tabletop_games),
  // CLOISONNÉS PAR TYPE d'entrée : un dossier JDR ne doit jamais apparaître
  // dans la liste des plateaux (et inversement — même nom saisi = deux
  // dossiers distincts, cf. groupTabletopsByParent). Alimentent le menu
  // déroulant SAISSISSABLE « Nom du dossier parent » (choisir une option
  // existante OU saisir un nouveau nom librement).
  const [parentFoldersRpg, setParentFoldersRpg] = useState([])
  const [parentFoldersBoardgame, setParentFoldersBoardgame] = useState([])
  useEffect(() => {
    let cancelled = false
    api.tabletop
      .suggestions()
      .then((data) => {
        if (cancelled) return
        setParentFoldersRpg(data.parentFoldersRpg || [])
        setParentFoldersBoardgame(data.parentFoldersBoardgame || [])
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])
  // Liste exposée au menu : celle du TYPE d'entrée courant du formulaire.
  const parentFolderOptions = form.entryType === 'rpg' ? parentFoldersRpg : parentFoldersBoardgame

  // Chargement en mode édition (GET /api/tabletop/:id → { tabletop }).
  useEffect(() => {
    if (!isEdit) return
    const itemId = id
    let cancelled = false
    api.tabletop
      .get(itemId)
      .then((data) => {
        if (cancelled) return
        const g = data.tabletop
        const entryType = g.entryType === 'rpg' ? 'rpg' : 'boardgame'
        setForm({
          title: g.title || '',
          entryType,
          // Menu « Système JDR » FIXE (rpg) : valeur connue conservée, sinon
          // placeholder vide. En boardgame le champ reste un texte LIBRE
          // (Auteur / Designer) — aucune normalisation.
          systemOrDesigner: entryType === 'rpg'
            ? normalizeTtChoice(g.systemOrDesigner, TT_SYSTEM_OPTIONS)
            : (g.systemOrDesigner || ''),
          publisher: g.publisher || '',
          // Année de sortie : nombre dans le DTO → chaîne pour l'input number.
          releaseYear: g.releaseYear ? String(g.releaseYear) : '',
          playersMin: g.playersMin != null ? String(g.playersMin) : '',
          playersMax: g.playersMax != null ? String(g.playersMax) : '',
          playtimeMinutes: g.playtimeMinutes != null ? String(g.playtimeMinutes) : '',
          minAge: g.minAge != null ? String(g.minAge) : '',
          // Menu « Genre JDR » (rpg) / « Mécanique » (boardgame) FIXE : valeur
          // connue conservée, sinon placeholder vide (jamais de valeur inventée
          // — anciennes saisies libres perdues).
          genreMechanic: entryType === 'rpg'
            ? normalizeTtChoice(g.genreMechanic, TT_RPG_GENRE_OPTIONS)
            : normalizeTtChoice(g.genreMechanic, TT_MECHANIC_OPTIONS),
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

  // Aperçu de la couverture :
  //  - fichier sélectionné   -> objet URL local (File)
  //  - URL distante saisie   -> telle quelle (doit être http/https)
  //  - jeu existant          -> URL normalisée toDisplayCover, mise à jour
  //    après chaque enregistrement via result.tabletop.coverUrl
  const preview = useMemo(() => {
    if (file) return URL.createObjectURL(file)
    // Suppression EXPLICITE armée : l'aperçu retombe immédiatement sur le
    // placeholder « Aucune couverture » — jamais de repli sur une URL ou la
    // valeur en base (cover_url -> NULL au submit via remove_cover=true).
    if (!removeCover && remoteUrl) return /^https?:\/\//.test(remoteUrl) ? toDisplayImageUrl(remoteUrl) : null
    if (isEdit && !removeCover && existingCover) return toDisplayCover(existingCover)
    // Aucune couverture sélectionnée : l'emblème par défaut img/no_jdr.jpg
    // s'affiche IMMÉDIATEMENT — exactement le visuel stocké en base par le
    // backend (repli propre, jamais un simple placeholder CSS).
    return IMG_NO_JDR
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

  // SUPPRESSION EXPLICITE de la couverture (« Retirer le fichier ») :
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
  // { title, entry_type, system_or_designer, publisher, release_year,
  //   players_min, players_max, playtime_minutes, genre, description,
  //   cover_url, external_id, source }). Les valeurs vides sont ignorées afin
  // de ne pas écraser une saisie déjà présente. La couverture distante est
  // portée par `remoteUrl` : le backend la télécharge et la stocke localement
  // au moment de l'enregistrement.
  const handlePrefill = (record) => {
    const clean = (v) => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim())
    setForm((f) => {
      // Type d'entrée de la fiche trouvée — pilote les menus FIXES ci-dessous.
      const entryType = record.entry_type === 'rpg' ? 'rpg' : record.entry_type === 'boardgame' ? 'boardgame' : f.entryType
      return {
        ...f,
        title: clean(record.title) || f.title,
        entryType,
        // Menu « Système JDR » FIXE (rpg) : un système importé hors liste n'est
        // pas retenu. En boardgame le champ reste libre (Auteur / Designer).
        systemOrDesigner: entryType === 'rpg'
          ? (normalizeTtChoice(clean(record.system_or_designer), TT_SYSTEM_OPTIONS) || f.systemOrDesigner)
          : (clean(record.system_or_designer) || f.systemOrDesigner),
        publisher: clean(record.publisher) || f.publisher,
        releaseYear: record.release_year ? String(record.release_year) : f.releaseYear,
        playersMin: record.players_min != null && record.players_min !== '' ? String(record.players_min) : f.playersMin,
        playersMax: record.players_max != null && record.players_max !== '' ? String(record.players_max) : f.playersMax,
        playtimeMinutes: record.playtime_minutes != null && record.playtime_minutes !== '' ? String(record.playtime_minutes) : f.playtimeMinutes,
        // Menu « Genre JDR » (rpg) / « Mécanique » (boardgame) FIXE : une valeur
        // importée hors liste n'est pas retenue.
        genreMechanic: entryType === 'rpg'
          ? (normalizeTtChoice(clean(record.genre), TT_RPG_GENRE_OPTIONS) || f.genreMechanic)
          : (normalizeTtChoice(clean(record.genre), TT_MECHANIC_OPTIONS) || f.genreMechanic),
        // Synopsis / description fourni par la source (BGG / The BGDB) :
        // pré-remplit le champ « Résumé » — jamais d'écrasement d'une saisie
        // manuelle déjà présente, et champ laissé vide si absent.
        notes: clean(record.description) || f.notes,
      }
    })
    const cover = clean(record.cover_url)
    if (cover) setRemoteUrl(cover)
  }

  // ANALYSE QUALITÉ / NETTETÉ de la couverture sélectionnée : non bloquante — à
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
      setError(t('tabletopForm.errorRequired'))
      return
    }
    setSaving(true)
    try {
      let result
      // Champs du payload (snake_case, contrat cleanTabletop du backend) :
      //  - entry_type     : 'boardgame' | 'rpg' ;
      //  - release_year   : entier 4 chiffres ou null ;
      //  - players_min / players_max / playtime_minutes / min_age : entiers
      //    positifs ou null ;
      //  - added_date     : AAAA-MM-JJ ou null (défaut = aujourd'hui).
      const fields = {
        title: form.title,
        entry_type: form.entryType === 'rpg' ? 'rpg' : 'boardgame',
        system_or_designer: form.systemOrDesigner || null,
        publisher: form.publisher || null,
        release_year: form.releaseYear ? Number(form.releaseYear) : null,
        players_min: form.playersMin ? Number(form.playersMin) : null,
        players_max: form.playersMax ? Number(form.playersMax) : null,
        playtime_minutes: form.playtimeMinutes ? Number(form.playtimeMinutes) : null,
        min_age: form.minAge ? Number(form.minAge) : null,
        // Menu « Genre JDR » (rpg) / « Mécanique » (boardgame) FIXE : libellé
        // français stocké (ou null si vide).
        genre_mechanic: form.genreMechanic || null,
        notes: form.notes || null,
        // DATE D'AJOUT : remplie à la création (défaut = aujourd'hui),
        // modifiable dans le formulaire.
        added_date: form.addedDate || null,
        // NETTETÉ CONDITIONNELLE : « Accentuer légèrement la netteté » activée
        // sur la couverture -> le backend applique un sharpening doux (sharp) ;
        // sinon null -> 'auto' (détection serveur).
        sharpen: file && coverSharpen ? 'true' : null,
        // Regroupement parent / enfant (même hiérarchie que disques-sous-artiste
        // et tomes-sous-série BD) : « Suite… » OUI/NON + nom du dossier parent.
        is_suite: Boolean(form.isSuite),
        parent_name: form.parentName || null,
      }
      if (file || parentFile) {
        // COUVERTURE / IMAGE DU DOSSIER PARENT EN FICHIER : payload multipart
        // (multer, champs « cover » et « parentImage »).
        const fd = new FormData()
        if (removeCover) {
          // SUPPRESSION EXPLICITE de la couverture (bouton « Retirer le fichier ») :
          // drapeau de purge — le backend ÉCRASE la colonne cover_url par NULL ;
          // aucun chemin n'est resubmis.
          fd.append('remove_cover', 'true')
        } else if (file) {
          fd.append('cover', file)
        } else if (isEdit && storedLocalPath(existingCover)) {
          // Pas de nouvelle couverture mais payload multipart : la couverture
          // courante est reprise via coverRemoteUrl, UNIQUEMENT si elle EST un
          // chemin local stocké (/uploads/…) — le backend détecte « sans
          // changement » et conserve EXACTEMENT la colonne cover_url en base.
          fd.append('coverRemoteUrl', storedLocalPath(existingCover))
        }
        // IMAGE DU DOSSIER PARENT (colonne parent_image) : même contrat que
        // la couverture — suppression explicite / fichier / chemin local stocké.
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
        result = isEdit ? await api.tabletop.update(id, fd) : await api.tabletop.create(fd)
      } else {
        const payload = {
          ...fields,
          // SUPPRESSION EXPLICITE de la couverture (bouton « Retirer le fichier ») :
          // drapeau de purge — le backend ÉCRASE cover_url par NULL. Jamais de
          // repli sur un chemin ci-dessous quand la suppression est armée.
          remove_cover: removeCover ? true : undefined,
          // COUVERTURE (colonne cover_url) : URL distante SAISIE prioritaire ;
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
        result = isEdit ? await api.tabletop.update(id, payload) : await api.tabletop.create(payload)
      }
      // Met à jour le state de la couverture avec l'URL définitive renvoyée par
      // le backend (chemin local "/uploads/tabletop/…" ou URL distante), pour
      // que l'aperçu suive exactement le fichier stocké.
      if (isEdit && result.tabletop?.coverUrl) {
        setExistingCover(toDisplayCover(result.tabletop.coverUrl))
      }
      // Image du dossier parent : même resynchronisation (l'aperçu suit le
      // fichier stocké).
      if (isEdit && result.tabletop) {
        setExistingParentImage(toDisplayCover(result.tabletop.parentImage))
        setRemoveParentImage(false)
      }
      // DOSSIER PARENT ENREGISTRÉ (« Suite… » OUI + nom renseigné) : le nom est
      // stocké en base (tabletop_games.parent_name, type d'entrée courant) — il
      // sera remis dans la liste au prochain chargement des suggestions. En mode
      // édition (formulaire restant ouvert), on l'ajoute IMMÉDIATEMENT à la
      // liste du TYPE courant (sans doublon, tri propre) : directement
      // sélectionnable sans retaper — jamais dans la liste de l'autre type.
      if (form.isSuite && form.parentName.trim()) {
        const added = form.parentName.trim()
        const setter = form.entryType === 'rpg' ? setParentFoldersRpg : setParentFoldersBoardgame
        setter((prev) =>
          prev.includes(added) ? prev : [...prev, added].sort((a, b) => a.localeCompare(b, 'fr'))
        )
      }
      // Retour à la vue d'ORIGINE (page source + sous-état recherche/filtres)
      // avec le toast de confirmation ; repli /jeux-plateau-jdr si aucune origine.
      navigate(origin?.path || '/jeux-plateau-jdr', { state: { toastKey: isEdit ? 'collection.updatedTabletop' : 'collection.addedTabletop', title: isEdit ? undefined : result.tabletop.title, ...(origin?.view || {}) } })
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return <div className="max-w-3xl mx-auto px-4 py-10 text-slate-400">{t('tabletopForm.loading')}</div>
  }
  if (notFound) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-10">
        <p className="text-rose-400">{t('tabletopForm.notFound')}</p>
        <a href="/jeux-plateau-jdr" className="btn-ghost inline-block">{t('tabletopForm.backToTabletops')}</a>
      </div>
    )
  }

  // Libellé du champ Système/Designer selon le type d'entrée : « Système JDR »
  // (rpg) ou « Auteur / Designer » (boardgame).
  const isRpg = form.entryType === 'rpg'
  const systemLabel = isRpg ? t('tabletopForm.systemField') : t('tabletopForm.designerField')

  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h1 className="cb-page-title text-2xl font-extrabold">
          {isEdit ? t('tabletopForm.pageTitleEdit') : t('tabletopForm.pageTitleNew')}
        </h1>
        {/* Recherche multi-sources (BGG / The BGDB) : pré-remplit le formulaire
            à partir d'une fiche trouvée. */}
        {!isEdit && (
          <button className="btn-ghost" onClick={() => setSearchOpen(true)}>{t('tabletopForm.searchBtn')}</button>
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
          <legend className="label !mb-0">{t('tabletopForm.coverSection')}</legend>
          <div className="flex gap-4 items-start">
            <div className="w-32 h-32 shrink-0 rounded-lg overflow-hidden bg-night-900 border border-night-600 grid place-items-center">
              {preview ? (
                <img src={preview} alt={t('tabletopForm.coverAlt')} className="w-full h-full object-cover" />
              ) : (
                // Placeholder « Aucune couverture » harmonisé sur --text-faint.
                <span className="text-xs text-slate-400 text-center px-2">{t('tabletopForm.noCover')}</span>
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
                  placeholder={t('tabletopForm.remoteUrlPlaceholder')}
                  value={remoteUrl}
                  onChange={(e) => {
                    setRemoteUrl(e.target.value)
                    // Une URL est (re)saisie : la suppression explicite demandée
                    // avant devient caduque.
                    if (e.target.value.trim()) setRemoveCover(false)
                  }}
                />
              </div>
              {/* « Retirer le fichier » — SUPPRESSION EXPLICITE de la couverture :
                  retire le fichier éventuellement choisi + ré-initialise l'input
                  DOM, bascule immédiatement l'aperçu sur « Aucune couverture » et
                  arme le drapeau remove_cover envoyé au backend (colonne
                  cover_url -> NULL). Visible seulement si un fichier, une URL ou
                  la couverture en base est à retirer. */}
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
          {/* Type d'entrée : « Jeu de plateau » ou « Jeu de rôle » — pilote le
              libellé du champ Système/Designer ci-dessous. */}
          <Field label={t('tabletopForm.typeField')}>
            <select className="input" value={form.entryType} onChange={set('entryType')}>
              <option value="boardgame">{t('tabletopForm.typeBoardgame')}</option>
              <option value="rpg">{t('tabletopForm.typeRpg')}</option>
            </select>
          </Field>
          <Field label={t('tabletopForm.titleField')}>
            <input className="input" value={form.title} onChange={set('title')} placeholder="Catan, Donjons & Dragons…" required />
          </Field>
          {/* Système JDR (rpg) : menu déroulant FIXE — options fermées, « Vide »
              par défaut ; libellé traduit via i18n. Auteur / Designer
              (boardgame) : champ texte LIBRE — pas de menu déroulant (pas de
              liste stricte pour ce champ) ; saisie manuelle toujours possible. */}
          {isRpg ? (
            <Field label={systemLabel}>
              <select className="input" value={form.systemOrDesigner} onChange={set('systemOrDesigner')}>
                <option value="">{t('common.emptyOption')}</option>
                {systemOptions.map(({ value, label }) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </Field>
          ) : (
            <Field label={systemLabel}>
              <input className="input" value={form.systemOrDesigner} onChange={set('systemOrDesigner')} placeholder="Klaus Wagner…" />
            </Field>
          )}
          {/* Éditeur : champ texte LIBRE — pas de menu déroulant (pas de liste
              stricte pour ce champ) ; saisie manuelle toujours possible. */}
          <Field label={t('tabletopForm.publisherField')}>
            <input className="input" value={form.publisher} onChange={set('publisher')} placeholder="Asmodee, Fantasy Flight Games…" />
          </Field>
          <Field label={t('tabletopForm.releaseYearField')}>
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
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('tabletopForm.playersMinField')}>
              <input
                className="input"
                type="number"
                inputMode="numeric"
                min={1}
                max={99}
                value={form.playersMin}
                onChange={(e) => setForm((f) => ({ ...f, playersMin: e.target.value.replace(/[^0-9]/g, '').slice(0, 2) }))}
                placeholder="2"
              />
            </Field>
            <Field label={t('tabletopForm.playersMaxField')}>
              <input
                className="input"
                type="number"
                inputMode="numeric"
                min={1}
                max={99}
                value={form.playersMax}
                onChange={(e) => setForm((f) => ({ ...f, playersMax: e.target.value.replace(/[^0-9]/g, '').slice(0, 2) }))}
                placeholder="4"
              />
            </Field>
          </div>
          <Field label={t('tabletopForm.playtimeField')}>
            <input
              className="input"
              type="number"
              inputMode="numeric"
              min={1}
              value={form.playtimeMinutes}
              onChange={(e) => setForm((f) => ({ ...f, playtimeMinutes: e.target.value.replace(/[^0-9]/g, '').slice(0, 5) }))}
              placeholder="60"
            />
          </Field>
          <Field label={t('tabletopForm.minAgeField')}>
            <input
              className="input"
              type="number"
              inputMode="numeric"
              min={1}
              max={120}
              value={form.minAge}
              onChange={(e) => setForm((f) => ({ ...f, minAge: e.target.value.replace(/[^0-9]/g, '').slice(0, 3) }))}
              placeholder="8"
            />
          </Field>
          {/* Genre JDR (rpg) / Mécanique (boardgame) : menu déroulant FIXE —
              options fermées, « Vide » par défaut ; libellé traduit via i18n. */}
          <Field label={t('tabletopForm.genreMechanicField')}>
            <select className="input" value={form.genreMechanic} onChange={set('genreMechanic')}>
              <option value="">{t('common.emptyOption')}</option>
              {(isRpg ? rpgGenreOptions : mechanicOptions).map(({ value, label }) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </Field>
          {/* DATE D'AJOUT : remplie à la création (défaut = date du jour),
              modifiable. Stockée en base dans tabletop_games.added_date (DATE). */}
          <Field label={t('tabletopForm.addedDateField')}>
            <input className="input" type="date" value={form.addedDate} onChange={set('addedDate')} />
          </Field>
        </div>

        {/* REGROUPEMENT PARENT / ENFANT (même hiérarchie que disques-sous-artiste
            et tomes-sous-série BD) : menu « Suite… » NON (défaut, jeu autonome) /
            OUI ; si OUI, le jeu est un ENFANT du dossier parent (nom saisi) +
            image du dossier parent (upload / changement). Repli propre
            img/no_jdr.jpg quand aucune image. */}
        <fieldset className="space-y-3 rounded-lg border border-night-600/60 bg-night-900/40 p-4">
          <legend className="label !mb-0 px-1">{t('tabletopForm.groupingSection')}</legend>

          {/* Menu « Suite… » NON / OUI (NON = jeu autonome, pas de dossier). */}
          <Field label={t('tabletopForm.suiteField')}>
            <div className="flex gap-1 rounded-lg border border-night-600 p-1 bg-night-900/60">
              <button
                type="button"
                onClick={() => {
                  // Bascule sur NON : le jeu redevient AUTONOME — aucun dossier
                  // parent (ni « Hors dossier ») : le nom de dossier est vidé et
                  // l'image du dossier éventuellement en base est purgée au
                  // submit (remove_parent_image=true).
                  setForm((f) => ({ ...f, isSuite: false, parentName: '' }))
                  if (isEdit && existingParentImage) {
                    setExistingParentImage('')
                    setRemoveParentImage(true)
                  }
                }}
                aria-pressed={!form.isSuite}
                className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition ${
                  !form.isSuite ? 'bg-gold-500/90 text-night-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                {t('tabletopForm.suiteNo')}
              </button>
              <button
                type="button"
                onClick={() => setForm((f) => ({ ...f, isSuite: true }))}
                aria-pressed={form.isSuite}
                className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition ${
                  form.isSuite ? 'bg-gold-500/90 text-night-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                {t('tabletopForm.suiteYes')}
              </button>
            </div>
          </Field>

          {/* Nom du DOSSIER PARENT : menu déroulant SAISSISSABLE pour un jeu
              « Suite… » OUI — choisir un dossier parent EXISTANT de cette
              bibliothèque (liste cloisonnée par type JDR / plateau) OU saisir
              un nouveau nom librement ; après enregistrement validé, le nom
              saisi est ajouté à la liste du type courant (sans doublon, tri
              propre). */}
          {form.isSuite && (
            <Field label={t('tabletopForm.parentNameField')}>
              <ParentFolderCombobox
                value={form.parentName}
                onChange={(v) => setForm((f) => ({ ...f, parentName: v }))}
                options={parentFolderOptions}
                placeholder={t('tabletopForm.parentNamePlaceholder')}
              />
            </Field>
          )}

          {/* IMAGE DU DOSSIER PARENT (upload / changement) : visible pour un jeu
              « Suite… » OUI. Repli propre img/no_jdr.jpg quand aucune image. */}
          {form.isSuite ? (
            <div className="flex gap-4 items-start">
              <div className="w-20 h-28 shrink-0 rounded-lg overflow-hidden bg-night-900 border border-night-600 grid place-items-center">
                {parentPreview ? (
                  <img src={parentPreview} alt={t('tabletopForm.parentImageAlt')} className="w-full h-full object-cover" />
                ) : null}
              </div>
              <div className="flex-1 space-y-2">
                <label className="label !mb-0">{t('tabletopForm.parentImageField')}</label>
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

        <Field label={t('tabletopForm.notesField')}>
          <textarea
            className="input min-h-[90px]"
            value={form.notes}
            onChange={set('notes')}
            placeholder={t('tabletopForm.notesPlaceholder')}
          />
        </Field>

        <div className="flex flex-wrap gap-2 pt-2 border-t border-night-600/50">
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? t('common.saving') : isEdit ? t('tabletopForm.saveChanges') : t('common.addCollection')}
          </button>
          <button type="button" className="btn-ghost" onClick={() => navigate(origin?.path || '/jeux-plateau-jdr', { state: { ...(origin?.view || {}) } })}>{t('common.cancel')}</button>
        </div>
      </form>

      {/* Modale de recherche multi-sources (BGG / The BGDB) : un clic sur une
          fiche pré-remplit le formulaire puis la ferme. */}
      <TabletopSearchModal open={searchOpen} onClose={() => setSearchOpen(false)} onPrefill={handlePrefill} />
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
