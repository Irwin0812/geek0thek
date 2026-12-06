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
import ParentFolderCombobox from '../components/ParentFolderCombobox.jsx'
import { analyzeImageFile } from '../utils/imageQuality.js'
import ImageQualityNotice from '../components/ImageQualityNotice.jsx'
import { Search } from 'lucide-react'

// « DATE D'AJOUT » du jour (temps local), format AAAA-MM-JJ strict :
// sert de valeur par défaut au champ lors de la création d'un nouveau livre.
function todayIso() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const EMPTY = {
  entryType: 'book',
  title: '',
  seriesOrMagazine: '',
  issueNumber: '',
  periodicity: '',
  publicationDate: '',
  releaseYear: '',
  authorOrPublisher: '',
  isbnIssn: '',
  genre: '',
  format: '',
  collection: '',
  notes: '',
  addedDate: todayIso(),
  // Regroupement parent / enfant : « Suite… » (livres) + nom du dossier parent.
  // Les magazines sont regroupés automatiquement (pas de drapeau côté formulaire).
  isSuite: false,
  parentName: '',
}

// Menu déroulant « FORMAT » : mêmes options que la BD (Broché / Cartonné /
// Relié / Numérique). La valeur stockée en base est le LIBELLÉ FRANÇAIS
// (colonnes livres/magazines libres, sans validation de clé côté backend) ;
// l'affichage du menu est traduit via i18n (comicForm.formats.*). Chaque option
// porte sa clé i18n normalisée (indépendante de la langue d'affichage).
const BOOK_FORMAT_OPTIONS = [
  { value: 'Broché', key: 'broche' },
  { value: 'Cartonné', key: 'cartonne' },
  { value: 'Relié', key: 'relie' },
  { value: 'Numérique', key: 'numerique' },
]

// Menus déroulants FIXES « GENRE » — liste STRICTE par type d'entrée (livre /
// magazine), « Vide » sélectionné par défaut. La valeur stockée en base est le
// LIBELLÉ FRANÇAIS ; l'affichage du menu est traduit via i18n
// (bookForm.bookGenres.* / bookForm.magazineGenres.*).
const BOOK_GENRE_OPTIONS = [
  'Littérature générale / Contemporaine', 'Roman historique', 'Policier / Polar',
  'Thriller / Suspense', 'Espionnage', 'Science-fiction', 'Fantasy',
  'Fantastique', 'Horreur / Épouvante', 'Romance', 'Comédie / Humour',
  'Aventure', 'Drame psychologique', 'Roman social', 'Roman philosophique',
  "Roman d'apprentissage (Bildungsroman)", 'Autofiction / Autobiographie',
  'Biographie', 'Epistolaire', 'Dystopie / Utopie', 'Steampunk / Cyberpunk',
  'Terroir / Régional', 'Young Adult (YA) / Jeunesse', 'Érotique', 'Classique',
  'Nouvelle (recueil)',
]
const MAGAZINE_GENRE_OPTIONS = [
  'Actualités / Information générale', 'Économie / Finance / Affaires',
  'Politique / Géopolitique', 'Société / Culture générale',
  'Sciences / High-Tech / Informatique', 'Jeux vidéo / Geek / Pop culture',
  'Cinéma / Séries / Musique', 'Littérature / Arts / Design',
  'Histoire / Patrimoine', 'Nature / Environnement / Animaux',
  'Géographie / Voyages / Découverte', 'Sport / Automobile / Moto',
  'Mode / Beauté / Luxe', 'Maison / Décoration / Jardinage',
  'Cuisine / Gastronomie / Œnologie', 'Santé / Bien-être / Psychologie',
  'Parentalité / Famille / Éducation', 'Féminin / Masculin',
  'People / Célébrités', 'Humour / Satire', 'Bricolage / DIY / Loisirs créatifs',
  'Jeunesse / Enfants / Adolescents', 'Télévision / Programmes TV',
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
// inventée).
function normalizeBookFormat(value) {
  const s = String(value || '').trim()
  return BOOK_FORMAT_OPTIONS.some((o) => o.value === s) ? s : ''
}

// Idem pour les menus « Genre » FIXES (listes strictes livre / magazine).
function normalizeBookChoice(value, options) {
  const s = String(value || '').trim()
  return options.includes(s) ? s : ''
}

// Normalise une valeur « image » pour l'affichage (<img src>) — délégué au
// helper centralisé services/imageUrl.js :
//  - un chemin local (ex. "/uploads/books/cover-xxx.webp") est renvoyé RELATIF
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

/* Emblème par défaut des livres & magazines sans couverture (repli propre servi
   en statique, RÉUTILISÉ depuis la BD — même visuel que sur les tuiles « Mes
   Livres ») — stocké en base par le backend quand aucune couverture n'est
   trouvée/fournie. */
const IMG_NO_TITLE = '/img/no_title.jpg'

export default function AddBook() {
  const { id } = useParams()
  const isEdit = Boolean(id)
  const navigate = useNavigate()
  const location = useLocation()
  // Vue d'ORIGINE capturée à l'ouverture du formulaire : émise par la page
  // source via location.state.from ({ path, view }) — destination du retour
  // après ENREGISTREMENT et ANNULATION. null si ouvert directement (URL/reload).
  const [origin] = useState(() => location.state?.from || null)
  const { t } = useTranslation()

  // Options « Format » : libellé traduit (i18n comicForm.formats.*), la valeur
  // stockée en base reste le libellé français (indépendant de la langue).
  const formatOptions = useMemo(
    () => BOOK_FORMAT_OPTIONS.map(({ value, key }) => ({ value, label: t(`comicForm.formats.${key}`) })),
    [t]
  )

  // PRÉ-REMPLISSAGE depuis la collection (« + Ajouter dans ce dossier ») :
  // ?parentName=<nom> -> « Suite… » OUI + nom du dossier parent pré-rempli.
  // Les magazines sont regroupés automatiquement (pas de drapeau côté formulaire).
  const prefillParent = useMemo(() => {
    const params = new URLSearchParams(location.search)
    if (params.get('prefill') !== '1') return null
    const parentName = String(params.get('parentName') || '').trim()
    return parentName ? { isSuite: true, parentName } : null
  }, [location.search])
  const [form, setForm] = useState(() => (prefillParent ? { ...EMPTY, ...prefillParent } : EMPTY))
  const [file, setFile] = useState(null)
  // URL distante SAISIE pour la couverture (Google Books / Open Library /
  // Internet Archive…) : alternative au téléversement de fichier — le backend
  // la télécharge dans ./uploads/books au moment de l'enregistrement.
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
  // Modale de recherche (livres : ISBN / mots-clés — magazines : numéro).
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
  // DOSSIERS PARENTS EXISTANTS de CETTE bibliothèque (books_magazines) :
  // alimentent le menu déroulant SAISSISSABLE « Nom du dossier parent »
  // (choisir une option existante OU saisir un nouveau nom librement).
  // Cloisonnement strict par bibliothèque : la liste vient UNIQUEMENT de
  // /api/books-magazines/suggestions — jamais des autres bibliothèques. Pas de
  // filtre entry_type : un dossier peut être MIXTE (livres + magazines) et un
  // livre « Suite… » OUI peut rejoindre n'importe quel dossier existant.
  const [parentFolderOptions, setParentFolderOptions] = useState([])
  useEffect(() => {
    let cancelled = false
    api.books
      .suggestions()
      .then((data) => {
        if (cancelled) return
        setParentFolderOptions(data.parentFolders || [])
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  const isMagazine = form.entryType === 'magazine'

  // Options « Genre » FIXES : liste stricte selon le type d'entrée courant
  // (livre → bookForm.bookGenres.*, magazine → bookForm.magazineGenres.*) ; la
  // valeur stockée en base reste le libellé français.
  const genreOptions = useMemo(
    () => (isMagazine ? MAGAZINE_GENRE_OPTIONS : BOOK_GENRE_OPTIONS)
      .map((value) => ({ value, label: t(`bookForm.${isMagazine ? 'magazineGenres' : 'bookGenres'}.${slugKey(value)}`) })),
    [t, isMagazine]
  )

  // Chargement en mode édition (GET /api/books-magazines/:id → { book }).
  useEffect(() => {
    if (!isEdit) return
    const bookId = id
    let cancelled = false
    api.books
      .get(bookId)
      .then((data) => {
        if (cancelled) return
        const b = data.book
        setForm({
          entryType: b.entryType === 'magazine' ? 'magazine' : 'book',
          title: b.title || '',
          seriesOrMagazine: b.seriesOrMagazine || '',
          issueNumber: b.issueNumber || '',
          periodicity: b.periodicity || '',
          publicationDate: b.publicationDate ? String(b.publicationDate).slice(0, 10) : '',
          releaseYear: b.releaseYear ? String(b.releaseYear) : '',
          authorOrPublisher: b.authorOrPublisher || '',
          isbnIssn: b.isbnIssn || '',
          // Menu « Genre » FIXE (liste stricte livre / magazine) : valeur connue
          // conservée, sinon placeholder vide (jamais de valeur inventée —
          // anciennes saisies libres perdues).
          genre: normalizeBookChoice(b.genre, b.entryType === 'magazine' ? MAGAZINE_GENRE_OPTIONS : BOOK_GENRE_OPTIONS),
          // Menu « Format » FIXE : valeur connue conservée, sinon placeholder
          // vide (jamais de valeur inventée — anciennes saisies libres perdues).
          format: normalizeBookFormat(b.format),
          collection: b.collection || '',
          notes: b.notes || '',
          // DATE D'AJOUT : remplie par le backend à la création, modifiable ici.
          addedDate: b.addedDate ? String(b.addedDate).slice(0, 10) : todayIso(),
          // Regroupement parent / enfant : « Suite… » (livres) + nom du dossier
          // parent. Les magazines sont regroupés automatiquement (pas de drapeau
          // côté formulaire — le backend force is_suite=true et parent_name =
          // nom du magazine si vide).
          isSuite: Boolean(b.isSuite),
          parentName: b.parentName || '',
        })
        setExistingCover(toDisplayCover(b.coverUrl))
        // Image du dossier parent courante (aperçu + drapeau de suppression).
        setExistingParentImage(toDisplayCover(b.parentImage))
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
  //  - livre existant        -> URL normalisée toDisplayCover, mise à jour
  //    après chaque enregistrement via result.book.coverUrl
  const preview = useMemo(() => {
    if (file) return URL.createObjectURL(file)
    // Suppression EXPLICITE armée : l'aperçu retombe immédiatement sur le
    // placeholder « Aucune couverture » — jamais de repli sur une URL ou la
    // valeur en base (cover_url -> NULL au submit via remove_cover=true).
    if (!removeCover && remoteUrl) return /^https?:\/\//.test(remoteUrl) ? toDisplayImageUrl(remoteUrl) : null
    if (isEdit && !removeCover && existingCover) return toDisplayCover(existingCover)
    // Aucune couverture sélectionnée : l'emblème par défaut img/no_title.jpg
    // s'affiche IMMÉDIATEMENT — exactement le visuel stocké en base par le
    // backend (repli propre, jamais un simple placeholder CSS).
    return IMG_NO_TITLE
  }, [file, remoteUrl, existingCover, removeCover, isEdit])

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }))

  // Bascule Livre / Magazine : le passage à « Livre » vide les champs propres
  // aux magazines (numéro + périodicité) — une fiche livre ne doit pas porter
  // de numéro de magazine résiduel.
  const switchType = (type) => {
    if (type === form.entryType) return
    setForm((f) => ({
      ...f,
      entryType: type,
      ...(type === 'book' ? { issueNumber: '', periodicity: '' } : {}),
    }))
  }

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

  // Aperçu de l'IMAGE DU DOSSIER PARENT :
  //  - fichier sélectionné   -> objet URL local (File)
  //  - dossier existant      -> image courante en base (parent_image)
  //  - rien                  -> emblème par défaut img/no_title.jpg (repli propre,
  //    même visuel que la tuile de groupe « Mes Livres / Magazines »).
  const parentPreview = useMemo(() => {
    if (parentFile) return URL.createObjectURL(parentFile)
    if (!removeParentImage && existingParentImage) return toDisplayCover(existingParentImage)
    // Aucune image : l'emblème par défaut img/no_title.jpg s'affiche IMMÉDIATEMENT.
    return IMG_NO_TITLE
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

  // Pré-remplissage depuis la modale de recherche.
  //  - livre     : fiche normalisée { title, author, publisher, release_year,
  //                isbn, synopsis, cover_url, source } ;
  //  - magazine  : fiche { title, magazine, issue_number, year, publisher,
  //                issn, cover_url, source } OU pré-remplissage manuel garanti
  //                { entry_type, title, series_or_magazine, issue_number,
  //                release_year, isbn_issn }.
  // Les valeurs vides sont ignorées afin de ne pas écraser une saisie déjà
  // présente. La couverture distante est portée par `remoteUrl` : le backend
  // la télécharge et la stocke localement au moment de l'enregistrement.
  const handlePrefill = (record, kind) => {
    const clean = (v) => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim())
    if (kind === 'magazine') {
      // MAGAZINES : comportement inchangé — le synopsis n'est JAMAIS
      // pré-rempli pour un magazine (exclusion explicite de la tâche).
      setForm((f) => ({
        ...f,
        entryType: 'magazine',
        title: clean(record.title) || f.title,
        seriesOrMagazine: clean(record.magazine ?? record.series_or_magazine) || f.seriesOrMagazine,
        issueNumber: clean(record.issue_number ?? record.issueNumber) || f.issueNumber,
        releaseYear: record.year || record.release_year ? String(record.year || record.release_year) : f.releaseYear,
        authorOrPublisher: clean(record.publisher) || f.authorOrPublisher,
        isbnIssn: clean(record.issn ?? record.isbn_issn) || f.isbnIssn,
      }))
    } else {
      setForm((f) => ({
        ...f,
        entryType: 'book',
        title: clean(record.title) || f.title,
        authorOrPublisher: clean(record.author) || clean(record.publisher) || f.authorOrPublisher,
        releaseYear: record.release_year ? String(record.release_year) : f.releaseYear,
        isbnIssn: clean(record.isbn) || f.isbnIssn,
        // Synopsis / résumé fourni par la source (Google Books / Open
        // Library) — LIVRES uniquement : pré-remplit le champ « Résumé »,
        // jamais d'écrasement d'une saisie manuelle déjà présente, et champ
        // laissé vide si absent.
        notes: clean(record.synopsis) || f.notes,
      }))
    }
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
      setError(t('bookForm.errorRequired'))
      return
    }
    setSaving(true)
    try {
      let result
      // Champs du payload (snake_case, contrat cleanBookMagazine du backend) :
      //  - entry_type     : 'book' | 'magazine' ;
      //  - release_year   : entier 4 chiffres ou null ;
      //  - publication_date / added_date : AAAA-MM-JJ ou null ;
      //  - isbn_issn      : chiffres + X final toléré (ISBN-10), nettoyé ici.
      const fields = {
        title: form.title,
        entry_type: form.entryType,
        series_or_magazine: form.seriesOrMagazine || null,
        issue_number: isMagazine ? (form.issueNumber || null) : null,
        periodicity: isMagazine ? (form.periodicity || null) : null,
        publication_date: form.publicationDate || null,
        release_year: form.releaseYear ? Number(form.releaseYear) : null,
        author_or_publisher: form.authorOrPublisher || null,
        isbn_issn: form.isbnIssn.replace(/[^0-9Xx]/g, '') || null,
        genre: form.genre || null,
        // Menu « Format » FIXE : libellé français stocké (ou null si vide).
        format: form.format || null,
        collection: form.collection || null,
        notes: form.notes || null,
        // DATE D'AJOUT : remplie à la création (défaut = aujourd'hui),
        // modifiable dans le formulaire.
        added_date: form.addedDate || null,
        // NETTETÉ CONDITIONNELLE : « Accentuer légèrement la netteté » activée
        // sur la couverture -> le backend applique un sharpening doux (sharp) ;
        // sinon null -> 'auto' (détection serveur).
        sharpen: file && coverSharpen ? 'true' : null,
        // Regroupement parent / enfant (même hiérarchie que disques-sous-artiste
        // et tomes-sous-série BD) : « Suite… » OUI/NON (livres) + nom du dossier
        // parent. Les MAGAZINES sont regroupés AUTOMATIQUEMENT (le backend force
        // is_suite=true et parent_name = nom du magazine si vide) — le drapeau
        // n'est donc envoyé que pour les livres ; le nom de dossier est toujours
        // transmis (null -> repli backend sur series_or_magazine || titre).
        is_suite: isMagazine ? true : Boolean(form.isSuite),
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
        result = isEdit ? await api.books.update(id, fd) : await api.books.create(fd)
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
        result = isEdit ? await api.books.update(id, payload) : await api.books.create(payload)
      }
      // Met à jour le state de la couverture avec l'URL définitive renvoyée par
      // le backend (chemin local "/uploads/books/…" ou URL distante), pour que
      // l'aperçu suive exactement le fichier stocké.
      if (isEdit && result.book?.coverUrl) {
        setExistingCover(toDisplayCover(result.book.coverUrl))
      }
      // Image du dossier parent : même resynchronisation (l'aperçu suit le
      // fichier stocké — upload manuel ou auto-import Internet Archive / Open
      // Library pour les magazines).
      if (isEdit && result.book) {
        setExistingParentImage(toDisplayCover(result.book.parentImage))
        setRemoveParentImage(false)
      }
      // DOSSIER PARENT ENREGISTRÉ (« Suite… » OUI + nom renseigné) : le nom est
      // stocké en base (books_magazines.parent_name) — il sera remis dans la
      // liste au prochain chargement des suggestions. En mode édition
      // (formulaire restant ouvert), on l'ajoute IMMÉDIATEMENT à la liste
      // déroulante locale (sans doublon, tri propre) : directement sélectionnable
      // sans retaper.
      if (form.isSuite && form.parentName.trim()) {
        const added = form.parentName.trim()
        setParentFolderOptions((prev) =>
          prev.includes(added) ? prev : [...prev, added].sort((a, b) => a.localeCompare(b, 'fr'))
        )
      }
      // Retour à la vue d'ORIGINE (page source + sous-état recherche/filtres)
      // avec le toast de confirmation ; repli /livres-magazines si aucune origine.
      navigate(origin?.path || '/livres-magazines', { state: { toastKey: isEdit ? 'collection.updatedBook' : 'collection.addedBook', title: isEdit ? undefined : result.book.title, ...(origin?.view || {}) } })
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return <div className="max-w-3xl mx-auto px-4 py-10 text-slate-400">{t('bookForm.loading')}</div>
  }
  if (notFound) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-10">
        <p className="text-rose-400">{t('bookForm.notFound')}</p>
        <a href="/livres-magazines" className="btn-ghost inline-block">{t('bookForm.backToBooks')}</a>
      </div>
    )
  }

  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h1 className="cb-page-title text-2xl font-extrabold">
          {isEdit ? t('bookForm.pageTitleEdit') : t('bookForm.pageTitleNew')}
        </h1>
        {/* Recherche (livres : ISBN / mots-clés — magazines : numéro) :
            pré-remplit le formulaire à partir d'une fiche trouvée. */}
        {!isEdit && (
          <button className="btn-ghost" onClick={() => setSearchOpen(true)}>{t('bookForm.searchBtn')}</button>
        )}
      </header>

      {error && (
        <p className="text-sm text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      <form onSubmit={submit} className="card p-6 space-y-6">
        {/* Type d'entrée : bascule LIVRE / MAGAZINE (colonne entry_type). */}
        <fieldset className="space-y-3">
          <legend className="label !mb-0">{t('bookForm.typeField')}</legend>
          <div className="inline-flex overflow-hidden rounded-lg border border-night-600" role="group">
            <button
              type="button"
              onClick={() => switchType('book')}
              aria-pressed={!isMagazine}
              className={`px-4 py-2 text-sm font-semibold transition-colors ${!isMagazine ? 'bg-gold-500/20 text-gold-300' : 'text-slate-400 hover:text-white'}`}
            >
              {t('bookForm.typeBook')}
            </button>
            <button
              type="button"
              onClick={() => switchType('magazine')}
              aria-pressed={isMagazine}
              className={`border-l border-night-600 px-4 py-2 text-sm font-semibold transition-colors ${isMagazine ? 'bg-gold-500/20 text-gold-300' : 'text-slate-400 hover:text-white'}`}
            >
              {t('bookForm.typeMagazine')}
            </button>
          </div>
        </fieldset>

        {/* Couverture */}
        <fieldset className="space-y-3">
          <legend className="label !mb-0">{t('bookForm.coverSection')}</legend>
          <div className="flex gap-4 items-start">
            <div className="w-32 h-32 shrink-0 rounded-lg overflow-hidden bg-night-900 border border-night-600 grid place-items-center">
              {preview ? (
                <img src={preview} alt={t('bookForm.coverAlt')} className="w-full h-full object-cover" />
              ) : (
                // Placeholder « Aucune couverture » harmonisé sur --text-faint.
                <span className="text-xs text-slate-400 text-center px-2">{t('bookForm.noCover')}</span>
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
                  placeholder={t('bookForm.remoteUrlPlaceholder')}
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
          {/* TITRE : occupe TOUTE la largeur de la ligne — le champ « Série /
              Magazine » ayant été retiré du formulaire, le titre est rééquilibré
              sur sa propre ligne pour une grille propre (les champs adjacents
              se replacent en paires complètes). */}
          <Field label={t('bookForm.titleField')} className="sm:col-span-2">
            <input className="input" value={form.title} onChange={set('title')} placeholder={isMagazine ? 'Sciences et Vie — n°4' : 'Le Petit Prince'} required />
          </Field>
          {isMagazine && (
            <>
              {/* Numéro du magazine (« 4 », « n°4 », « HS 12 »…) — libre. */}
              <Field label={t('bookForm.issueNumberField')}>
                <input className="input" value={form.issueNumber} onChange={set('issueNumber')} placeholder={t('bookForm.issueNumberPlaceholder')} />
              </Field>
              {/* Périodicité (Mensuel, Bimensuel, Trimestriel…) — libre. */}
              <Field label={t('bookForm.periodicityField')}>
                <input className="input" value={form.periodicity} onChange={set('periodicity')} placeholder={t('bookForm.periodicityPlaceholder')} />
              </Field>
            </>
          )}
          {/* Date de parution complète (AAAA-MM-JJ) — les deux types. */}
          <Field label={t('bookForm.publicationDateField')}>
            <input className="input" type="date" value={form.publicationDate} onChange={set('publicationDate')} />
          </Field>
          <Field label={t('bookForm.releaseYearField')}>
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
          {/* Auteur (livre) / Éditeur (magazine) : champ texte LIBRE — pas de
              menu déroulant (pas de liste stricte pour ces champs) ; saisie
              manuelle toujours possible. */}
          <Field label={t('bookForm.authorOrPublisherField')}>
            <input className="input" value={form.authorOrPublisher} onChange={set('authorOrPublisher')} placeholder={isMagazine ? 'Gallimard' : 'Antoine de Saint-Exupéry'} />
          </Field>
          {/* ISBN (livre) / ISSN (magazine) : chiffres + X final toléré. */}
          <Field label={t('bookForm.isbnIssnField')}>
            <input
              className="input font-mono"
              value={form.isbnIssn}
              onChange={(e) => setForm((f) => ({ ...f, isbnIssn: e.target.value.replace(/[^0-9Xx]/g, '').slice(0, 13) }))}
              placeholder={isMagazine ? 'ISSN — 2126-7657' : 'ISBN — 9782070612764'}
            />
          </Field>
          {/* Genre : menu déroulant FIXE — liste STRICTE selon le type d'entrée
              (livre / magazine), « Vide » par défaut (colonne NULL si rien
              choisi) ; libellé traduit via i18n. */}
          <Field label={t('bookForm.genreField')}>
            <select className="input" value={form.genre} onChange={set('genre')}>
              <option value="">{t('common.emptyOption')}</option>
              {genreOptions.map(({ value, label }) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </Field>
          {/* Format : menu déroulant FIXE (mêmes options que la BD — Broché /
              Cartonné / Relié / Numérique). « Vide » sélectionné par défaut
              (colonne NULL si rien choisi) ; libellé traduit via i18n. */}
          <Field label={t('bookForm.formatField')}>
            <select className="input" value={form.format} onChange={set('format')}>
              <option value="">{t('common.emptyOption')}</option>
              {formatOptions.map(({ value, label }) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </Field>
          {/* Collection : champ texte LIBRE — pas de menu déroulant (pas de
              liste stricte pour ce champ) ; saisie manuelle toujours possible. */}
          <Field label={t('bookForm.collectionField')}>
            <input className="input" value={form.collection} onChange={set('collection')} placeholder={t('bookForm.collectionPlaceholder')} />
          </Field>
          {/* DATE D'AJOUT : remplie à la création (défaut = date du jour),
              modifiable. Stockée en base dans books_magazines.added_date (DATE). */}
          <Field label={t('bookForm.addedDateField')}>
            <input className="input" type="date" value={form.addedDate} onChange={set('addedDate')} />
          </Field>
        </div>

        {/* REGROUPEMENT PARENT / ENFANT (même hiérarchie que disques-sous-artiste
            et tomes-sous-série BD) :
              - LIVRE    : menu « Suite… » NON (défaut, livre autonome) / OUI ; si
                           OUI, le livre est un ENFANT du dossier parent (nom saisi)
                           + image du dossier parent (upload / changement).
              - MAGAZINE : regroupé AUTOMATIQUEMENT sous son dossier (nom du
                           magazine) — pas de menu « Suite… » ; l'image du dossier
                           est importée automatiquement (Internet Archive / Open
                           Library) et reste modifiable. */}
        <fieldset className="space-y-3 rounded-lg border border-night-600/60 bg-night-900/40 p-4">
          <legend className="label !mb-0 px-1">{t('bookForm.groupingSection')}</legend>

          {/* LIVRE : menu « Suite… » NON / OUI (NON = livre autonome, pas de dossier). */}
          {!isMagazine && (
            <Field label={t('bookForm.suiteField')}>
              <div className="flex gap-1 rounded-lg border border-night-600 p-1 bg-night-900/60">
                <button
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, isSuite: false }))}
                  aria-pressed={!form.isSuite}
                  className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition ${
                    !form.isSuite ? 'bg-gold-500/90 text-night-950' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {t('bookForm.suiteNo')}
                </button>
                <button
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, isSuite: true }))}
                  aria-pressed={form.isSuite}
                  className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition ${
                    form.isSuite ? 'bg-gold-500/90 text-night-950' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {t('bookForm.suiteYes')}
                </button>
              </div>
            </Field>
          )}

          {/* MAGAZINE : regroupement automatique (pas de menu) — le dossier parent
              est le nom du magazine ; l'image du dossier est importée
              automatiquement et reste modifiable ci-dessous. */}
          {isMagazine && (
            <p className="text-xs text-slate-400">{t('bookForm.magazineAutoGroup')}</p>
          )}

          {/* Nom du DOSSIER PARENT : menu déroulant SAISSISSABLE pour un livre
              « Suite… » OUI — choisir un dossier parent EXISTANT de cette
              bibliothèque (liste cloisonnée /api/books-magazines/suggestions)
              OU saisir un nouveau nom librement ; après enregistrement validé,
              le nom saisi est ajouté à la liste (sans doublon, tri propre).
              Pour un magazine, le dossier est le nom du magazine (champ masqué
              — regroupement auto). */}
          {!isMagazine && form.isSuite && (
            <Field label={t('bookForm.parentNameField')}>
              <ParentFolderCombobox
                value={form.parentName}
                onChange={(v) => setForm((f) => ({ ...f, parentName: v }))}
                options={parentFolderOptions}
                placeholder={t('bookForm.parentNamePlaceholder')}
              />
            </Field>
          )}

          {/* IMAGE DU DOSSIER PARENT (upload / changement) : visible pour un livre
              « Suite… » OUI et pour tout magazine (regroupement auto). Repli propre
              img/no_title.jpg quand aucune image. */}
          {(!isMagazine && form.isSuite) || isMagazine ? (
            <div className="flex gap-4 items-start">
              <div className="w-20 h-28 shrink-0 rounded-lg overflow-hidden bg-night-900 border border-night-600 grid place-items-center">
                {parentPreview ? (
                  <img src={parentPreview} alt={t('bookForm.parentImageAlt')} className="w-full h-full object-cover" />
                ) : null}
              </div>
              <div className="flex-1 space-y-2">
                <label className="label !mb-0">{t('bookForm.parentImageField')}</label>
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

        <Field label={t('bookForm.notesField')}>
          <textarea
            className="input min-h-[90px]"
            value={form.notes}
            onChange={set('notes')}
            placeholder={t('bookForm.notesPlaceholder')}
          />
        </Field>

        <div className="flex flex-wrap gap-2 pt-2 border-t border-night-600/50">
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? t('common.saving') : isEdit ? t('bookForm.saveChanges') : t('common.addCollection')}
          </button>
          <button type="button" className="btn-ghost" onClick={() => navigate(origin?.path || '/livres-magazines', { state: { ...(origin?.view || {}) } })}>{t('common.cancel')}</button>
        </div>
      </form>

      {/* Modale de recherche (livres : ISBN / mots-clés — magazines : numéro) :
          un clic sur une fiche pré-remplit le formulaire puis la ferme. */}
      <BookSearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onPrefill={handlePrefill}
        entryType={form.entryType}
        initial={{ magazine: form.seriesOrMagazine, issue: form.issueNumber, year: form.releaseYear, issn: form.isbnIssn }}
      />
    </div>
  )
}

/**
 * Modale de recherche du formulaire « Ajouter un livre / magazine ».
 *  - LIVRE     : deux modes — ISBN (fiche unique Google Books / Open Library)
 *                et MOTS-CLÉS (liste de fiches, clic = pré-remplissage) ;
 *  - MAGAZINE  : nom + numéro + année + ISSN → Internet Archive / Open Library /
 *                OpenAlex. TOUJOURS non bloquant : en plus des résultats, une
 *                carte « Pré-remplissage manuel » est proposée (jamais de
 *                recherche qui empêche l'import).
 */
function BookSearchModal({ open, onClose, onPrefill, entryType, initial }) {
  const { t } = useTranslation()
  // TYPE d'entrée recherché : 'book' | 'magazine'. Initialisé depuis la prop
  // `entryType` (le type courant du formulaire) ; le sélecteur de la modale
  // pilote à la fois le MODE de recherche (ISBN/mots-clés vs numéro/ISSN) ET le
  // pré-remplissage (kind) — l'utilisateur peut importer un magazine depuis un
  // formulaire livre sans changer le type du formulaire avant la recherche.
  const [searchType, setSearchType] = useState(entryType === 'magazine' ? 'magazine' : 'book')
  const isMagazine = searchType === 'magazine'
  // Mode livre : 'isbn' | 'query'.
  const [mode, setMode] = useState('isbn')
  const [isbn, setIsbn] = useState('')
  const [query, setQuery] = useState('')
  // Champs magazine (pré-remplis depuis le formulaire à l'ouverture).
  const [magazine, setMagazine] = useState(initial.magazine || '')
  const [issue, setIssue] = useState(initial.issue || '')
  const [year, setYear] = useState(initial.year || '')
  const [issn, setIssn] = useState(initial.issn || '')

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [results, setResults] = useState(null) // null = pas encore cherché
  const [hasSearched, setHasSearched] = useState(false) // une recherche a été soumise (jamais de message « aucun résultat » à vide)
  const [manual, setManual] = useState(null)   // pré-remplissage manuel garanti (magazine)

  useEffect(() => {
    if (!open) return
    setError('')
    setResults(null)
    setHasSearched(false)
    setManual(null)
    setIsbn('')
    setQuery('')
    setMagazine(initial.magazine || '')
    setIssue(initial.issue || '')
    setYear(initial.year || '')
    setIssn(initial.issn || '')
    // À l'ouverture : le type recherché repart du type courant du formulaire.
    setSearchType(entryType === 'magazine' ? 'magazine' : 'book')
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null

  const pick = (record, kind) => {
    onPrefill(record, kind)
    onClose()
  }

  // ISBN : 13 chiffres (ISBN-13) ou 10 caractères (ISBN-10, X final possible).
  const runIsbn = async () => {
    const clean = isbn.replace(/[^0-9Xx]/g, '')
    if (!/^\d{13}$/.test(clean) && !/^\d{9}[\dXx]$/.test(clean)) {
      setError(t('bookSearch.errorInvalidIsbn'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await api.books.search({ isbn: clean })
      // kind = type recherché (le sélecteur Livre/Magazine pilote le pré-remplissage).
      pick(res.data, searchType)
    } catch (err) {
      if (/404|introuvable|not-found/i.test(err.message)) {
        setResults([])
        setHasSearched(true)
        setError(t('bookSearch.isbnNotFound', { isbn: clean }))
      } else {
        setError(err.message)
      }
    } finally {
      setBusy(false)
    }
  }

  const runQuery = async () => {
    if (query.trim().length < 2) {
      setError(t('bookSearch.minCharsError'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await api.books.searchText({ q: query.trim(), maxResults: 10 })
      setResults(res.data || [])
      setHasSearched(true)
    } catch (err) {
      setError(err.message)
      setHasSearched(false)
    } finally {
      setBusy(false)
    }
  }

  const runMagazine = async () => {
    if (!magazine.trim() && !issn.trim()) {
      setError(t('bookSearch.magazineRequired'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await api.books.magazineSearch({
        magazine: magazine.trim(),
        issue: issue.trim(),
        year: year.trim(),
        issn: issn.trim(),
      })
      setResults(res.results || [])
      setHasSearched(true)
      // PRÉ-REMPLISSAGE MANUEL GARANTI : même sans aucun résultat, la fiche
      // peut être importée avec le titre + le numéro saisis (jamais bloquant).
      setManual(res.manual || null)
    } catch (err) {
      setError(err.message)
      setHasSearched(false)
    } finally {
      setBusy(false)
    }
  }

  // CHAMP VIDÉ -> RÉINITIALISATION IMMÉDIATE : dès que l'utilisateur efface
  // entièrement la ligne de recherche, l'état « aucun résultat » / erreur
  // disparaît (jamais de message résiduel sur une requête vide).
  const onQueryChange = (value) => {
    setQuery(value)
    if (value.trim() === '') {
      setHasSearched(false)
      setError('')
      setResults(null)
    }
  }

  const onIsbnChange = (value) => {
    setIsbn(value)
    if (value.trim() === '') {
      setHasSearched(false)
      setError('')
      setResults(null)
    }
  }

  return (
    // MÊME structure de modale que la modale d'import BD (IsbnModal) : overlay
    // bg-night-950/80 + fermeture au clic hors carte, carte max-w-xl p-6.
    <div
      className="fixed inset-0 z-50 grid place-items-center p-4 bg-night-950/80 backdrop-blur-sm"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      {/* role=dialog + aria-modal : semantic modal + hook du liseré tricolore
          du thème Comic Books ([data-theme='comic-books'] .card[role=dialog]). */}
      <div
        role="dialog"
        aria-modal="true"
        className="card w-full max-w-xl p-6 shadow-2xl shadow-black/50 flex flex-col space-y-4 max-h-[90vh] overflow-y-auto"
      >
        {/* En-tête : MÊME présentation de titre que la modale « Importer un Disque »
            (BarcodeModal) — casse normale, text-lg font-extrabold ; la couleur suit
            le thème actif via les règles [data-theme] .card h2 des thèmes. */}
        <div className="flex items-start justify-between gap-4">
          <h2 className="text-lg font-extrabold text-white">
            {isMagazine ? t('bookSearch.titleMagazine') : t('bookSearch.titleBook')}
          </h2>
          <button type="button" className="btn-ghost !p-1.5" onClick={onClose} aria-label={t('common.close')}>✕</button>
        </div>

        {isMagazine ? (
          /* ------- MAGAZINE : nom + numéro + année + ISSN ------- */
          <div className="space-y-3">
            <p className="text-xs text-slate-400">{t('bookSearch.magazineHint')}</p>
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{t('bookSearch.magazineField')}</span>
                <input
                  className="input"
                  value={magazine}
                  onChange={(e) => {
                    // Champ vidé -> l'état « aucun résultat » / erreur disparaît
                    // immédiatement (jamais de message sur une saisie vide).
                    const next = e.target.value
                    setMagazine(next)
                    if (next.trim() === '') {
                      setHasSearched(false)
                      setError('')
                      setResults(null)
                      setManual(null)
                    }
                  }}
                  placeholder="Sciences et Vie"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{t('bookSearch.issueField')}</span>
                <input className="input" value={issue} onChange={(e) => setIssue(e.target.value)} placeholder="4, HS 12…" />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{t('bookSearch.yearField')}</span>
                <input
                  className="input"
                  inputMode="numeric"
                  value={year}
                  onChange={(e) => setYear(e.target.value.replace(/[^0-9]/g, '').slice(0, 4))}
                  placeholder="2024"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{t('bookSearch.issnField')}</span>
                <input
                  className="input font-mono"
                  value={issn}
                  onChange={(e) => setIssn(e.target.value.replace(/[^0-9Xx-]/g, '').slice(0, 13))}
                  placeholder="2126-7657"
                />
              </label>
            </div>
            <button type="button" className="btn-primary w-full" disabled={busy} onClick={runMagazine}>
              {busy ? t('common.searching') : t('bookSearch.searchBtn')}
            </button>
          </div>
        ) : (
          /* ------- LIVRE : onglets ISBN / mots-clés ------- */
          <div className="space-y-3">
            <div className="inline-flex overflow-hidden rounded-lg border border-night-600" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'isbn'}
                onClick={() => { setMode('isbn'); setError(''); setResults(null) }}
                className={`px-3 py-1.5 text-xs font-semibold ${mode === 'isbn' ? 'bg-gold-500/20 text-gold-300' : 'text-slate-400 hover:text-white'}`}
              >
                {t('bookSearch.tabIsbn')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'query'}
                onClick={() => { setMode('query'); setError(''); setResults(null) }}
                className={`border-l border-night-600 px-3 py-1.5 text-xs font-semibold ${mode === 'query' ? 'bg-gold-500/20 text-gold-300' : 'text-slate-400 hover:text-white'}`}
              >
                {t('bookSearch.tabQuery')}
              </button>
            </div>
            {mode === 'isbn' ? (
              <div className="flex gap-2">
                <input
                  className="input font-mono flex-1"
                  value={isbn}
                  onChange={(e) => onIsbnChange(e.target.value)}
                  placeholder={t('bookSearch.isbnPlaceholder')}
                  onKeyDown={(e) => e.key === 'Enter' && runIsbn()}
                />
                <button type="button" className="btn-primary" disabled={busy} onClick={runIsbn}>
                  {busy ? t('common.searching') : t('bookSearch.searchBtn')}
                </button>
              </div>
            ) : (
              <div className="flex gap-2">
                <input
                  className="input flex-1"
                  value={query}
                  onChange={(e) => onQueryChange(e.target.value)}
                  placeholder={t('bookSearch.queryPlaceholder')}
                  onKeyDown={(e) => e.key === 'Enter' && runQuery()}
                />
                <button type="button" className="btn-primary" disabled={busy} onClick={runQuery}>
                  {busy ? t('common.searching') : t('bookSearch.searchBtn')}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Bascule segmentée de TYPE d'entrée (Livre / Magazine) : placée SOUS la
            barre de recherche, IDENTIQUE à celle du formulaire (fond doré subtil +
            texte doré en gras sur l'onglet actif). Pilote le MODE de recherche
            (ISBN/mots-clés vs numéro/ISSN) ET le pré-remplissage (kind) — changer
            de type réinitialise les résultats pour ne jamais mélanger deux modes. */}
        <div className="space-y-1.5">
          <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            {t('bookForm.typeField')}
          </span>
          <div className="inline-flex overflow-hidden rounded-lg border border-night-600" role="group">
            <button
              type="button"
              onClick={() => {
                setSearchType('book')
                setHasSearched(false)
                setError('')
                setResults(null)
                setManual(null)
              }}
              aria-pressed={searchType !== 'magazine'}
              className={`px-4 py-2 text-sm font-semibold transition-colors ${searchType !== 'magazine' ? 'bg-gold-500/20 text-gold-300' : 'text-slate-400 hover:text-white'}`}
            >
              {t('bookForm.typeBook')}
            </button>
            <button
              type="button"
              onClick={() => {
                setSearchType('magazine')
                setHasSearched(false)
                setError('')
                setResults(null)
                setManual(null)
              }}
              aria-pressed={searchType === 'magazine'}
              className={`border-l border-night-600 px-4 py-2 text-sm font-semibold transition-colors ${searchType === 'magazine' ? 'bg-gold-500/20 text-gold-300' : 'text-slate-400 hover:text-white'}`}
            >
              {t('bookForm.typeMagazine')}
            </button>
          </div>
        </div>

        {error && (
          <p className="text-sm text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">{error}</p>
        )}

        {/* PRÉ-REMPLISSAGE MANUEL garanti (magazine) : toujours proposé dès que
            la recherche a tourné — même avec zéro résultat. */}
        {isMagazine && manual && (
          <button
            type="button"
            className="w-full text-left card !bg-night-800/60 p-3 hover:border-gold-500/40 transition-colors"
            onClick={() => pick(manual, 'magazine')}
          >
            <span className="flex items-center gap-2 text-sm font-semibold text-gold-300">
              <Search size={14} aria-hidden="true" />
              {t('bookSearch.manualCard')}
            </span>
            <span className="mt-1 block text-xs text-slate-400">
              {manual.title || '—'}
              {manual.issue_number ? ` · ${t('collection.issueBadge', { number: manual.issue_number })}` : ''}
              {manual.release_year ? ` · ${manual.release_year}` : ''}
            </span>
          </button>
        )}

        {/* Aucun résultat — affiché UNIQUEMENT après une recherche effective
            (hasSearched) et jamais sur un champ vide. MÊME encadré d'alerte
            que la modale « Importer un Disque » (BarcodeModal). */}
        {results !== null && results.length === 0 && hasSearched && !error && (
          <p className="text-sm text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">{t('bookSearch.noResults')}</p>
        )}

        {/* Résultats (livre : liste de fiches — magazine : numéros trouvés). */}
        {results !== null && results.length > 0 && (
          <div className="space-y-2">
            {results.map((r, i) => (
                <button
                  key={i}
                  type="button"
                  className="w-full flex items-center gap-3 text-left card !bg-night-800/60 p-2 hover:border-gold-500/40 transition-colors"
                  onClick={() => pick(r, isMagazine ? 'magazine' : 'book')}
                >
                  {r.cover_url ? (
                    <img src={toDisplayImageUrl(r.cover_url)} alt="" className="h-14 w-10 shrink-0 rounded object-cover border border-night-600" />
                  ) : (
                    <div className="h-14 w-10 shrink-0 rounded bg-night-900 border border-night-600 grid place-items-center text-[10px] text-slate-500">
                      {(r.title || '?').charAt(0).toUpperCase()}
                    </div>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-white">{r.title}</span>
                    <span className="block truncate text-xs text-slate-400">
                      {[
                        isMagazine ? r.magazine : r.author,
                        isMagazine && r.issue_number ? t('collection.issueBadge', { number: r.issue_number }) : null,
                        (isMagazine ? r.year : r.release_year) || null,
                        r.source || null,
                      ].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </button>
              ))}
          </div>
        )}
      </div>
    </div>
  )
}

function Field({ label, children, className = '' }) {
  return (
    <div className={className}>
      <label className="label">{label}</label>
      {children}
    </div>
  )
}
