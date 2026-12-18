/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const TOKEN_KEY = 'geek0thek_token'
const USER_KEY = 'geek0thek_user'
// Identifiant unique d'ONGLET (sessionStorage — par onglet, pas par
// navigateur) : associe l'impersonation à l'onglet qui la porte.
const TAB_ID_KEY = 'geek0thek_tab_id'

export const getToken = () => localStorage.getItem(TOKEN_KEY)
export const getUser = () => {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY))
  } catch {
    return null
  }
}
export const saveSession = ({ token, user }) => {
  if (token) localStorage.setItem(TOKEN_KEY, token)
  if (user) localStorage.setItem(USER_KEY, JSON.stringify(user))
}
export const clearSession = () => {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(USER_KEY)
}

/**
 * IDENTIFIANT UNIQUE D'ONGLET — association de l'impersonation à l'onglet.
 *
 * sessionStorage est par ONGLET (pas par navigateur comme localStorage) :
 *   - conservé lors d'un RELOAD du même onglet (F5 / rechargement) ;
 *   - absent dans un NOUVEL onglet (même si le localStorage — et donc le JWT
 *     d'impersonation — y est partagé) ;
 *   - détruit à la FERMETURE de l'onglet ou du navigateur.
 * C'est exactement la sémantique requise pour distinguer « cet onglet porte
 * l'impersonation » (beacon de fermeture autorisé) d'un simple autre onglet
 * qui partage le JWT (beacon interdit — il ne doit pas couper
 * l'impersonation d'un autre onglet).
 */
export function getTabId() {
  try {
    let id = sessionStorage.getItem(TAB_ID_KEY)
    if (!id) {
      const c = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
      id = c
      sessionStorage.setItem(TAB_ID_KEY, id)
    }
    return id
  } catch {
    // sessionStorage indisponible (navigation privée restrictive…) : pas
    // d'identifiant — le backend replie sur la fermeture par admin + cible.
    return null
  }
}

/**
 * Démarre l'impersonation depuis CET onglet : enregistre l'identifiant
 * d'onglet courant dans sessionStorage (survit au refresh F5 du même onglet,
 * absent dans un nouvel onglet) et le transmet au backend (body tabId) pour
 * qu'il associe la session d'impersonation à CET onglet.
 */
export function markImpersonationTab() {
  return getTabId()
}

/**
 * Purge l'association onglet/impersonation (bouton « Quitter ») : le beacon de
 * fermeture d'onglet ne doit plus partir pour cette impersonation.
 */
export function clearImpersonationTab() {
  try {
    sessionStorage.removeItem(TAB_ID_KEY)
  } catch { /* sessionStorage indisponible — sans effet */ }
}

/**
 * FERMETURE AUTOMATIQUE DE L'IMPERSONATION À LA FERMETURE D'ONGLET / NAVIGATEUR.
 *
 * Le JWT d'impersonation est stocké en localStorage et SURVIT à la fermeture
 * de l'onglet : sans ce mécanisme, un admin qui oublie de quitter
 * l'impersonation resterait « incarné » au prochain chargement de la page.
 *
 * Principe — distinguer un REFRESH d'une FERMETURE :
 *   - Un refresh (F5 / rechargement) ne déclenche JAMAIS ce beacon : le
 *     document est remplacé mais l'onglet reste ouvert, et `pagehide` est
 *     suivi d'un `pageshow` (persisted). L'impersonation RESTE ACTIVE.
 *   - Une fermeture d'onglet ou du navigateur déclenche `pagehide` avec
 *     `document.visibilityState === 'hidden'` : c'est UNIQUEMENT ce cas qui
 *     envoie le beacon POST /api/admin/stop-impersonate/end (sendBeacon,
 *     repli fetch keepalive) — le backend clôture la session d'impersonation
 *     (ended_by = 'tab-close') et le prochain /users/me renverra le profil de
 *     l'admin d'origine (le JWT d'impersonation est alors purgé par App.jsx).
 *
 * Association à l'ONGLET (sessionStorage) :
 *   - L'impersonation est associée à un identifiant unique d'onglet
 *     (getTabId / markImpersonationTab — sessionStorage, par onglet) :
 *     conservé lors d'un reload du même onglet (F5), absent dans un nouvel
 *     onglet, détruit à la fermeture. Le backend l'enregistre en base
 *     (impersonation_sessions.tab_id) au démarrage de l'impersonation.
 *   - Le beacon ne part QUE si CET onglet porte l'association : un autre
 *     onglet qui partage le JWT d'impersonation (localStorage) ne la coupe
 *     JAMAIS en se fermant — et le backend ne clôture que la session dont
 *     tab_id correspond à l'onglet qui s'est fermé.
 *
 * Faux positifs évités :
 *   - Navigation interne (React Router) : aucun `pagehide` — jamais appelé.
 *   - Ouverture d'un lien dans un NOUVEL onglet (target=_blank) : l'onglet
 *     courant reste visible (`visibilityState !== 'hidden') — jamais appelé.
 *   - Plusieurs onglets du navigateur : le JWT est partagé (localStorage)
 *     mais l'association onglet/impersonation est par onglet (sessionStorage)
 *     — la fermeture d'un onglet ne clôture que la session qu'il porte.
 *   - `visibilitychange` seul est insuffisant (onglet masqué ≠ fermé) : on
 *     n'utilise QUE `pagehide` + `visibilityState === 'hidden'`, qui est le
 *     signal fiable de disparition de l'onglet (fermeture, crash navigateur).
 */
/**
 * Décode le payload d'un JWT (base64url → base64 avant atob) : renvoie
 * l'objet de claims ou null si le jeton est illisible. `atob` seul échoue sur
 * les caractères base64url ('-' / '_') — quasi systématique sur un payload
 * contenant « impersonatedBy » — d'où la normalisation préalable.
 */
export function jwtClaims(token) {
  try {
    let b64 = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    while (b64.length % 4) b64 += '='
    return JSON.parse(atob(b64))
  } catch {
    return null
  }
}

export function endImpersonationOnClose() {
  const token = getToken()
  if (!token) return
  // Le beacon ne doit partir QUE si le JWT courant porte la claim
  // `impersonatedBy` (session d'impersonation en cours) — jamais pour une
  // session normale (aucun effet de bord, aucun bruit serveur).
  const claims = jwtClaims(token)
  if (!claims || !claims.impersonatedBy) return

  // ONGLET PORTEUR : le beacon ne doit partir QUE si CET onglet est bien
  // l'onglet qui a démarré l'impersonation (sessionStorage — présent ici car
  // conservé au refresh F5, absent dans un autre onglet). Un autre onglet qui
  // partage le JWT d'impersonation (localStorage) ne porte PAS l'association :
  // sa fermeture ne doit JAMAIS couper l'impersonation de l'autre onglet.
  const tabId = getTabId()
  if (!tabId) return

  const url = '/api/admin/stop-impersonate/end'
  // sendBeacon : conçu pour les fermetures d'onglet (envoi garanti même si la
  // page est déjà en cours de destruction). Il ne peut PAS porter d'en-têtes
  // personnalisés : le JWT est transmis dans le body JSON ({ token, tabId })
  // — le backend le remonte dans l'en-tête Authorization via le middleware
  // liftTokenFromBody (routes/adminRoutes.js) avant `authenticate`, et
  // clôture UNIQUEMENT la session d'impersonation de CET onglet (tab_id).
  const body = new Blob([JSON.stringify({ token, tabId })], { type: 'application/json' })
  if (typeof navigator.sendBeacon === 'function' && navigator.sendBeacon(url, body)) {
    return
  }
  // Repli : fetch keepalive (survit à la fermeture de l'onglet).
  fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, tabId }),
    keepalive: true,
  }).catch(() => {})
}

/**
 * Construit l'Error levée par `request` : le message est celui du backend
 * (data.error) et le champ `code` porte le CODE D'ERREUR stable renvoyé par
 * le backend (ex. 'barcode-not-found', 'isbn-not-found', 'search-unavailable')
 * — les composants frontend le MAPPENT sur des clés i18n (6 langues) au lieu
 * d'afficher un message codé en français tel quel.
 */
function toApiError(data, status) {
  const err = new Error((data && data.error) || `Erreur serveur (${status})`)
  if (data && data.code) err.code = data.code
  return err
}

async function request(path, { method = 'GET', body, isForm = false } = {}) {
  const headers = {}
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`
  let payload
  if (isForm) {
    payload = body
  } else if (body) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }

  const response = await fetch(`/api${path}`, {
    method,
    headers,
    body: payload,
  })

  if (response.status === 401) {
    clearSession()
    // Redirection vers /login avec le paramètre explicite ?expired=true :
    // c'est UNIQUEMENT la présence de ce paramètre qui déclenche l'affichage
    // de l'alerte « Session expirée. » sur la page de connexion (Login.jsx).
    // Sans lui, un simple retour sur /login (déconnexion volontaire, F5…)
    // ne doit afficher AUCUN message d'erreur par défaut.
    if (!window.location.pathname.startsWith('/login')) {
      window.location.assign('/login?expired=true')
    }
    throw new Error('Session expirée.')
  }

  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    // Sécurité à la première connexion : le backend refuse toute API
    // protégée tant que l'onboarding n'est pas validé (drapeau
    // must_change_password) -> redirection vers la page de forçage.
    if (response.status === 403 && data.code === 'must-change-password') {
      if (!window.location.pathname.startsWith('/onboarding')) {
        window.location.assign('/onboarding')
      }
      throw toApiError(data, response.status)
    }
    throw toApiError(data, response.status)
  }
  return data
}

export const api = {
  // --- Version / mise à jour (SHA local embarqué vs dernier commit main) ---
  // Renvoie { status: 'ok' | 'unknown', updateAvailable, localCommit?,
  // remoteCommit? } : le bouton « Mise à jour disponible » s'affiche
  // UNIQUEMENT si updateAvailable est TRUE (le SHA de l'image Docker en cours
  // diffère du dernier commit publié sur main). En cas de doute (SHA local
  // inconnu, API GitHub injoignable, quota atteint…), le backend renvoie
  // updateAvailable: false — jamais de faux positif.
  version: () => request('/version'),

  // --- Auth ---
  // login renvoie :
  //   - sans 2FA : { token, user } (session complète) ;
  //   - avec 2FA activée : { needsTotp: true, tempToken } — il faut alors
  //     appeler verifyTotp({ tempToken, code }) pour obtenir le JWT.
  login: (payload) => request('/auth/login', { method: 'POST', body: payload }),
  me: () => request('/auth/me'),
  // Sécurité à la première connexion : onboarding forcé. Body :
  // { currentPassword, newPassword, login? } -> { token, user }
  // (nouveau JWT + profil mis à jour, drapeau remis à FALSE côté base).
  onboarding: (payload) => request('/auth/onboarding', { method: 'POST', body: payload }),
  // 2FA (Google Authenticator / TOTP) : deuxième étape de la connexion.
  // Body { tempToken, code } -> { token, user }.
  verifyTotp: (payload) => request('/auth/verify-totp', { method: 'POST', body: payload }),
  // « Mot de passe ou identifiant oublié ? » — body { identifier } (login OU
  // e-mail). Réponse GÉNÉRIQUE dans tous les cas (aucune énumération) :
  // si un compte correspond, un e-mail contient l'identifiant + un lien de
  // réinitialisation temporaire (jeton à usage unique, validité 1 h).
  forgotPassword: (identifier) => request('/auth/forgot-password', { method: 'POST', body: { identifier } }),
  // Réinitialisation via le lien de l'e-mail — body { token, newPassword }.
  resetPassword: (payload) => request('/auth/reset-password', { method: 'POST', body: payload }),

  // --- 2FA (Google Authenticator / TOTP) — configuration depuis le profil ---
  totp: {
    // Démarre la configuration : -> { secret, otpauthUri } (clé stockée,
    // 2FA pas encore activée ; l'URI sert à générer le QR code).
    setup: () => request('/users/totp/setup', { method: 'POST' }),
    // Active la 2FA après confirmation d'un code valide : body { code }.
    enable: (code) => request('/users/totp/enable', { method: 'POST', body: { code } }),
    // Désactive la 2FA et efface la clé.
    disable: () => request('/users/totp/disable', { method: 'POST' }),
  },

  // --- Utilisateurs ---
  users: {
    list: () => request('/users'),
    // Membres (tout utilisateur authentifié, pas besoin d'être admin) :
    // comptes actifs + compteurs de collection — alimente la page
    // « Bibliothèques partagées » (choix des destinataires des partages).
    all: () => request('/users/all'),
    me: () => request('/users/me'),
    publicList: () => request('/users/public'),
    // body : objet JSON ou FormData (multipart, avatar en fichier)
    create: (payload) => request('/users', { method: 'POST', body: payload, isForm: payload instanceof FormData }),
    update: (id, payload) => request(`/users/${id}`, { method: 'PUT', body: payload, isForm: payload instanceof FormData }),
    updateMe: (payload) => request('/users/me', { method: 'PUT', body: payload, isForm: payload instanceof FormData }),
    // Langue préférée (endpoint dédié) : body { language: 'fr' | 'en' | ... }
    patchLanguage: (language) => request('/users/profile/language', { method: 'PATCH', body: { language } }),
    // Thème visuel préféré (endpoint dédié) : body
    // { theme: 'dark' | 'library' | 'vinyl' | 'comic' | 'comic-books' | 'neon' }
    // ('pastel', ex-« Pastel », accepté et résolu vers 'neon' — cf. backend)
    patchTheme: (theme) => request('/users/profile/theme', { method: 'PATCH', body: { theme } }),
    // DON / SOUTIEN AU PROJET (PayPal) : enregistre le statut de donateur du
    // compte courant (users.is_donor = TRUE) et déclenche l'e-mail de MERCI.
    // Idempotent : un compte déjà donateur ne reçoit pas un second e-mail.
    // Body { userId } facultatif (admin uniquement, défaut : soi).
    recordDonation: (payload) => request('/users/donation', { method: 'POST', body: payload || {} }),
    remove: (id) => request(`/users/${id}`, { method: 'DELETE' }),
  },

  // --- Impersonation d'utilisateur (admin uniquement) ---
  // Démarre l'impersonation du compte :userId — renvoie { token, user } : le
  // JWT porte la claim `impersonatedBy` (id + login de l'admin d'origine) et
  // sub = id de la CIBLE. Le frontend applique ce jeton à la session
  // (saveSession) puis recharge les collections de la cible.
  admin: {
    // Body { tabId } : identifiant unique d'onglet (sessionStorage) — le
    // backend associe la session d'impersonation à CET onglet (colonne
    // tab_id) pour que le beacon de fermeture ne la clôture QUE depuis ici.
    impersonate: (userId) => request(`/admin/impersonate/${userId}`, { method: 'POST', body: { tabId: getTabId() } }),
    // Met fin à l'impersonation en cours : le backend revérifie que l'admin
    // d'origine existe encore et est toujours admin, puis renvoie { token,
    // user } avec un JWT NORMAL pour cet administrateur. Body { tabId } :
    // clôture de la session d'impersonation de CET onglet (repli admin +
    // cible si session historique sans tab_id).
    stopImpersonate: () => request('/admin/stop-impersonate', { method: 'POST', body: { tabId: getTabId() } }),
  },

  // --- Partage de bibliothèque (accès en consultation, lecture seule) ---
  // GET  -> { sharedWith: [...], sharedWithMe: [...] } : partages donnés par
  //          le compte courant + partages reçus (collections d'autrui).
  // POST -> body { userId, scope: 'vinyls' | 'comics' | 'books' | 'movies' |
  //          'games' | 'tabletop' | 'all' } : ouverture de l'accès à SA
  //          collection pour un autre utilisateur (e-mail n°2).
  // PUT  /:recipientId -> body { scopes: string[], [ownerId] } : définition
  //          ATOMIQUE des scopes d'un destinataire (partage granulaire
  //          multi-bibliothèques) ; [] = révocation totale. Renvoie
  //          { shares: [...] } à jour.
  // DELETE /:id — retrait de l'accès (propriétaire ou admin uniquement).
  libraryShares: {
    list: () => request('/users/library-shares'),
    create: (payload) => request('/users/library-shares', { method: 'POST', body: payload }),
    set: (recipientId, payload) => request(`/users/library-shares/${recipientId}`, { method: 'PUT', body: payload }),
    remove: (id) => request(`/users/library-shares/${id}`, { method: 'DELETE' }),
  },

  // --- Disques ---
  vinyls: {
    mine: (q) => request(`/vinyls${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    byUser: (userId, q) => request(`/vinyls/user/${userId}${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    publicList: (params = {}) => {
      const qs = new URLSearchParams()
      if (params.q) qs.set('q', params.q)
      if (params.genre) qs.set('genre', params.genre)
      if (params.label) qs.set('label', params.label)
      const str = qs.toString()
      return request(`/vinyls/public${str ? `?${str}` : ''}`)
    },
    get: (id) => request(`/vinyls/${id}`),
    // SUGGESTIONS du formulaire d'ajout / édition : listes dédupliquées et
    // triées des artistes/groupes et styles/genres déjà présents dans la
    // collection courante — alimentent les menus déroulants adossés aux champs
    // texte « Artiste / groupe » et « Style / genre musical » (saisie manuelle
    // toujours libre, import automatique non affecté).
    suggestions: () => request('/vinyls/suggestions'),
    // body : FormData (multipart, jaquette en fichier) ou objet JSON (jaquette en URL distante)
    create: (data) => request('/vinyls', { method: 'POST', body: data, isForm: data instanceof FormData }),
    update: (id, data) =>
      request(`/vinyls/${id}`, { method: 'PUT', body: data, isForm: data instanceof FormData }),
    remove: (id) => request(`/vinyls/${id}`, { method: 'DELETE' }),
  },

  // --- MusicBrainz ---
  musicbrainz: {
    status: () => request('/musicbrainz/status'),
    barcode: (code) => request(`/musicbrainz/barcode/${code}`),
    // Recherche TEXTUELLE par mots-clés (EAN/UPC ou « artiste titre ») :
    // CASCADE STRICTE 1. Last.fm (prioritaire, jaquettes) -> 2. Discogs ->
    // 3. MusicBrainz. Renvoie { success, data, providers?, warnings? },
    // data = fiche normalisée (mêmes champs que le scan par code-barres).
    // Mêmes conventions que isbn.search (BD) : ?q=<mots-clés> (cf. GET
    // /api/musicbrainz/keyword?q=…) — la CASCADE est appliquée côté serveur
    // en ordre strict (Last.fm d'abord, jamais en parallèle).
    keyword: (q) => request(`/musicbrainz/keyword?q=${encodeURIComponent(q)}`)
  },

  // --- Discogs (complément de MusicBrainz, recherche par code-barres) ---
  discogs: {
    status: () => request('/discogs/status'),
    barcode: (code) => request(`/discogs/barcode/${code}`)
  },

  // --- BD (comics) ---
  comics: {
    mine: (q) => request(`/comics${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    byUser: (userId, q) => request(`/comics/user/${userId}${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    publicByUser: (userId) => request(`/comics/public/user/${userId}`),
    get: (id) => request(`/comics/${id}`),
    // data : FormData (multipart, couverture en fichier) ou objet JSON (couverture en URL)
    create: (data) => request('/comics', { method: 'POST', body: data, isForm: data instanceof FormData }),
    update: (id, data) =>
      request(`/comics/${id}`, { method: 'PUT', body: data, isForm: data instanceof FormData }),
    remove: (id) => request(`/comics/${id}`, { method: 'DELETE' }),
    // Import PAR CODE-BARRES (ISBN) : Google Books d'abord, Open Library en
    // secours — création DIRECTE de la BD associée à sa SÉRIE (image auto ou
    // repli img/no_title.jpg). data : FormData (optionnel, pour l'image de
    // série manuelle « seriesImage ») ou absent (création simple).
    importByIsbn: (isbn, data) =>
      request(`/comics/import/isbn/${encodeURIComponent(isbn)}`, {
        method: 'POST',
        body: data,
        isForm: data instanceof FormData,
      }),
  },

  // --- Jeux vidéo (video games) ---
  // DTO backend : { id, coverUrl, title, platform, developer, publisher,
  // releaseYear, genre, format, collection, status, condition, pegi, source,
  // externalId, steamAppid, igdbId, barcode, notes, addedDate, createdAt }.
  games: {
    mine: (q) => request(`/games${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    byUser: (userId, q) => request(`/games/user/${userId}${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    get: (id) => request(`/games/${id}`),
    // SUGGESTIONS du formulaire d'ajout / édition : listes dédupliquées et
    // triées des plateformes, genres, développeurs, éditeurs et collections
    // déjà présents dans la collection courante — alimentent les menus
    // déroulants adossés aux champs texte (saisie manuelle toujours libre).
    suggestions: () => request('/games/suggestions'),
    // État de configuration des sources de recherche :
    // { success, sources: { rawg, steam, steam_library, igdb, 'open-source-games' } }.
    searchStatus: () => request('/games/search/status'),
    // Recherche par MOTS-CLÉS sur les sources configurées (toutes par défaut) :
    // ?q=<mots-clés>&limit=<n>&sources=steam,igdb — renvoie { success, data:
    // [fiches normalisées], sources }. Fiche = { title, cover_url, platform,
    // genre, developer, publisher, release_year, barcode, external_id, source }.
    search: ({ q, limit, sources } = {}) => {
      const qs = new URLSearchParams()
      if (q) qs.set('q', q)
      if (limit) qs.set('limit', String(limit))
      // `sources` est TOUJOURS transmis quand il est fourni (même vide) : une
      // liste vide signifie « aucune source cochée » (le backend n'exécute rien),
      // à distinguer de l'absence du paramètre (= toutes les sources).
      if (sources) qs.set('sources', sources.join(','))
      const str = qs.toString()
      return request(`/games/search${str ? `?${str}` : ''}`)
    },
    // Recherche par code-barres (EAN/UPC, 8–14 chiffres).
    barcode: (code) => request(`/games/search/barcode/${code}`),
    // Bibliothèque Steam du compte connecté (si Steam API configurée).
    steamLibrary: () => request('/games/search/steam-library'),
    // Jeux open-source (Open-Source-Games).
    openSource: () => request('/games/search/open-source'),
    // body : FormData (multipart, jaquette en fichier) ou objet JSON (jaquette en URL distante)
    create: (data) => request('/games', { method: 'POST', body: data, isForm: data instanceof FormData }),
    update: (id, data) =>
      request(`/games/${id}`, { method: 'PUT', body: data, isForm: data instanceof FormData }),
    remove: (id) => request(`/games/${id}`, { method: 'DELETE' }),
  },

  // --- Jeux de Rôle / Plateau (tabletop_games) ---
  // UNE SEULE table pour les deux types, distingués par `entryType`
  // ('boardgame' | 'rpg'). DTO backend : { id, coverUrl, entryType, title,
  // systemOrDesigner, publisher, releaseYear, playersMin, playersMax,
  // playtimeMinutes, minAge, genreMechanic, format, collection, status,
  // condition, source, externalId, notes, addedDate, createdAt }.
  tabletop: {
    // Mes jeux de rôle / plateaux : ?q=<texte>&type=boardgame|rpg — renvoie
    // { tabletops, total } (le tableau s'appelle `tabletops` pour les deux types).
    mine: (q, type) => {
      const qs = new URLSearchParams()
      if (q) qs.set('q', q)
      if (type && type !== 'all') qs.set('type', type)
      const str = qs.toString()
      return request(`/tabletop${str ? `?${str}` : ''}`)
    },
    byUser: (userId, q, type) => {
      const qs = new URLSearchParams()
      if (q) qs.set('q', q)
      if (type && type !== 'all') qs.set('type', type)
      const str = qs.toString()
      return request(`/tabletop/user/${userId}${str ? `?${str}` : ''}`)
    },
    get: (id) => request(`/tabletop/${id}`),
    // SUGGESTIONS du formulaire d'ajout / édition : listes dédupliquées et
    // triées des systèmes JDR, designers, éditeurs, genres/mécaniques, formats,
    // collections, statuts et états déjà présents dans la collection courante —
    // alimentent les menus déroulants adossés aux champs texte (saisie manuelle
    // toujours libre). `systems` = rpg uniquement, `designers` = boardgame.
    suggestions: () => request('/tabletop/suggestions'),
    // État de configuration des sources de recherche :
    // { success, sources: { bgg, thebgdb, thebgdb_token } }.
    searchStatus: () => request('/tabletop/search/status'),
    // Recherche par MOTS-CLÉS sur les sources configurées (toutes par défaut) :
    // ?q=<mots-clés>&limit=<n>&sources=bgg,thebgdb — renvoie { success, data:
    // [fiches normalisées], sources }. Fiche = { title, entry_type,
    // system_or_designer, publisher, release_year, players_min, players_max,
    // playtime_minutes, genre, cover_url, external_id, source }.
    search: ({ q, limit, sources } = {}) => {
      const qs = new URLSearchParams()
      if (q) qs.set('q', q)
      if (limit) qs.set('limit', String(limit))
      // `sources` est TOUJOURS transmis quand il est fourni (même vide) : une
      // liste vide signifie « aucune source cochée » (le backend n'exécute rien),
      // à distinguer de l'absence du paramètre (= toutes les sources).
      if (sources) qs.set('sources', sources.join(','))
      const str = qs.toString()
      return request(`/tabletop/search${str ? `?${str}` : ''}`)
    },
    // Détails d'une fiche par identifiant EXTERNE (BGG thing id / The BGDB id).
    lookup: (id, source) =>
      request(`/tabletop/search/lookup/${encodeURIComponent(id)}?source=${encodeURIComponent(source || 'bgg')}`),
    // body : FormData (multipart, couverture en fichier « cover ») ou objet
    // JSON (couverture en URL distante « coverRemoteUrl »).
    create: (data) => request('/tabletop', { method: 'POST', body: data, isForm: data instanceof FormData }),
    update: (id, data) =>
      request(`/tabletop/${id}`, { method: 'PUT', body: data, isForm: data instanceof FormData }),
    remove: (id) => request(`/tabletop/${id}`, { method: 'DELETE' }),
  },

  // --- Livres & magazines (books_magazines) ---
  // UNE SEULE table pour les deux types, distingués par `entryType`
  // ('book' | 'magazine'). DTO backend : { id, coverUrl, entryType, title,
  // seriesOrMagazine, issueNumber, periodicity, publicationDate (AAAA-MM-JJ),
  // releaseYear, authorOrPublisher, isbnIssn, genre, format, collection,
  // status, condition, notes, addedDate, createdAt }.
  books: {
    // Mes livres & magazines : ?q=<texte>&type=book|magazine — renvoie
    // { books, total } (le tableau s'appelle `books` pour les deux types).
    mine: (q, type) => {
      const qs = new URLSearchParams()
      if (q) qs.set('q', q)
      if (type && type !== 'all') qs.set('type', type)
      const str = qs.toString()
      return request(`/books-magazines${str ? `?${str}` : ''}`)
    },
    byUser: (userId, q, type) => {
      const qs = new URLSearchParams()
      if (q) qs.set('q', q)
      if (type && type !== 'all') qs.set('type', type)
      const str = qs.toString()
      return request(`/books-magazines/user/${userId}${str ? `?${str}` : ''}`)
    },
    get: (id) => request(`/books-magazines/${id}`),
    // SUGGESTIONS du formulaire d'ajout / édition : listes dédupliquées et
    // triées des séries/magazines, auteurs (livres), éditeurs (magazines),
    // genres, formats, collections, statuts et états déjà présents dans la
    // collection courante — alimentent les menus déroulants adossés aux
    // champs texte (saisie manuelle toujours libre).
    suggestions: () => request('/books-magazines/suggestions'),
    // Recherche par ISBN (Google Books) : 200 { success, data: fiche } ou
    // 404 { code: 'book-not-found' }. Fiche = { title, author, publisher,
    // release_year, isbn, cover_url, source }.
    search: ({ isbn } = {}) => {
      const qs = new URLSearchParams()
      if (isbn) qs.set('isbn', isbn)
      const str = qs.toString()
      return request(`/books-magazines/search${str ? `?${str}` : ''}`)
    },
    // Recherche TEXTUELLE par mots-clés (titre / auteur / série) : 200
    // { success, data: [fiches normalisées] } (liste éventuellement vide).
    searchText: ({ q, maxResults } = {}) => {
      const qs = new URLSearchParams()
      if (q) qs.set('q', q)
      if (maxResults) qs.set('maxResults', String(maxResults))
      const str = qs.toString()
      return request(`/books-magazines/search${str ? `?${str}` : ''}`)
    },
    // Recherche de MAGAZINE (PressReader / Open Library) : TOUJOURS 200 —
    // { success, results: [fiches], manual: true } garantit le pré-remplissage
    // manuel même sans résultat (jamais bloquant).
    magazineSearch: ({ magazine, issue, year, issn } = {}) => {
      const qs = new URLSearchParams()
      if (magazine) qs.set('magazine', magazine)
      if (issue) qs.set('issue', issue)
      if (year) qs.set('year', String(year))
      if (issn) qs.set('issn', issn)
      const str = qs.toString()
      return request(`/books-magazines/magazine-search${str ? `?${str}` : ''}`)
    },
    // body : FormData (multipart, couverture en fichier « cover ») ou objet
    // JSON (couverture en URL distante « coverRemoteUrl »).
    create: (data) => request('/books-magazines', { method: 'POST', body: data, isForm: data instanceof FormData }),
    update: (id, data) =>
      request(`/books-magazines/${id}`, { method: 'PUT', body: data, isForm: data instanceof FormData }),
    remove: (id) => request(`/books-magazines/${id}`, { method: 'DELETE' }),
  },

  // --- Films & séries (movies_series) ---
  // UNE SEULE table pour les deux types, distingués par `entryType`
  // ('movie' | 'series'). DTO backend : { id, coverUrl, entryType, title,
  // originalTitle, directorOrCreator, releaseYear, runtimeMinutes,
  // seasonsCount, genre, format, collection, status, condition, imdbId,
  // tmdbId, tvmazeId, source, externalId, notes, addedDate, createdAt }.
  movies: {
    // Mes films & séries : ?q=<texte>&type=movie|series — renvoie
    // { movies, total } (le tableau s'appelle `movies` pour les deux types).
    mine: (q, type) => {
      const qs = new URLSearchParams()
      if (q) qs.set('q', q)
      if (type && type !== 'all') qs.set('type', type)
      const str = qs.toString()
      return request(`/movies${str ? `?${str}` : ''}`)
    },
    byUser: (userId, q, type) => {
      const qs = new URLSearchParams()
      if (q) qs.set('q', q)
      if (type && type !== 'all') qs.set('type', type)
      const str = qs.toString()
      return request(`/movies/user/${userId}${str ? `?${str}` : ''}`)
    },
    get: (id) => request(`/movies/${id}`),
    // SUGGESTIONS du formulaire d'ajout / édition : listes dédupliquées et
    // triées des réalisateurs (films), créateurs (séries), genres, formats,
    // collections, statuts et états déjà présents dans la collection courante —
    // alimentent les menus déroulants adossés aux champs texte (saisie manuelle
    // toujours libre). `directors` = movie uniquement, `creators` = series.
    suggestions: () => request('/movies/suggestions'),
    // État de configuration des sources de recherche :
    // { success, sources: { tmdb, omdb, tvmaze } }.
    searchStatus: () => request('/movies/search/status'),
    // Recherche par MOTS-CLÉS sur les sources configurées (toutes par défaut) :
    // ?q=<mots-clés>&type=movie|series&limit=<n>&sources=tmdb,omdb,tvmaze —
    // renvoie { success, data: [fiches normalisées], sources }. Fiche =
    // { title, entry_type, director_or_creator, release_year, runtime_minutes,
    // seasons_count, genre, cover_url, external_id, imdb_id, source }.
    search: ({ q, type, limit, sources } = {}) => {
      const qs = new URLSearchParams()
      if (q) qs.set('q', q)
      if (type && type !== 'all') qs.set('type', type)
      if (limit) qs.set('limit', String(limit))
      // `sources` est TOUJOURS transmis quand il est fourni (même vide) : une
      // liste vide signifie « aucune source cochée » (le backend n'exécute rien),
      // à distinguer de l'absence du paramètre (= toutes les sources).
      if (sources) qs.set('sources', sources.join(','))
      const str = qs.toString()
      return request(`/movies/search${str ? `?${str}` : ''}`)
    },
    // Recherche par IDENTIFIANT IMDB (« tt + chiffres ») via OMDb : 200
    // { success, data: fiche normalisée enrichie } ou 404 { code:
    // 'movie-imdb-not-found' }.
    imdb: (imdbId) => request(`/movies/search/imdb/${encodeURIComponent(imdbId)}`),
    // Détails ENRICHIS d'une fiche par source + identifiant :
    // ?source=tmdb|omdb|tvmaze&id=<id> — tmdb : id = tmdb_id ; omdb : id =
    // imdb_id ; tvmaze : id = tvmaze_id. Renvoie { success, data: fiche }.
    details: ({ source, id } = {}) => {
      const qs = new URLSearchParams()
      if (source) qs.set('source', source)
      if (id) qs.set('id', id)
      const str = qs.toString()
      return request(`/movies/search/details${str ? `?${str}` : ''}`)
    },
    // body : FormData (multipart, affiche en fichier « cover ») ou objet JSON
    // (affiche en URL distante « coverRemoteUrl »). Flag « remove_cover » pour
    // la suppression explicite de l'affiche (colonne cover_url -> NULL).
    create: (data) => request('/movies', { method: 'POST', body: data, isForm: data instanceof FormData }),
    update: (id, data) =>
      request(`/movies/${id}`, { method: 'PUT', body: data, isForm: data instanceof FormData }),
    remove: (id) => request(`/movies/${id}`, { method: 'DELETE' }),
  },

  // --- Tableau de bord (agrégat multimédia) ---
  // « Dernier ajout » GLOBAL : tous les types de médias existant en base
  // (actuellement `vinyls` + `comics`) sont comparés par la date d'ajout
  // métier ; les futures bibliothèques (books / board_games / video_games)
  // seront intégrées par le backend sans changement côté client. Répond :
  // { counts: { vinyls, comics }, lastAdd: null | { id, mediaType, title,
  //   addedDate, item } } — « item » = DTO normalisé du type d'origine.
  dashboard: {
    latest: () => request('/dashboard'),
  },

  // --- ISBN (Google Books / Open Library) ---
  isbn: {
    lookup: (isbn) => request(`/isbn/lookup/${encodeURIComponent(isbn)}`),
    // Recherche TEXTUELLE par mots-clés (titre / auteur / série) : Google Books
    // « q=… » — secours quand l'ISBN / code-barres échoue. Renvoie { data: [...] }
    // (liste éventuellement vide) de fiches normalisées (mêmes champs que lookup).
    search: (q, maxResults = 10) =>
      request(`/isbn/search?q=${encodeURIComponent(q)}&maxResults=${Math.min(Math.max(maxResults, 1), 20)}`),
  },

  // --- Export / Import de bibliothèque (sauvegarde & migration) ---
  // Les exports renvoient des fichiers bruts (JSON ou ZIP de CSV) : on passe
  // par fetch() directement (request() force un response.json()) et on renvoie
  // un Blob prêt à être téléchargé côté client.
  exportImport: {
    // GET /api/export/json -> Blob (document JSON relationnel complet).
    exportJson: async () => {
      const token = getToken()
      const headers = {}
      if (token) headers.Authorization = `Bearer ${token}`
      const response = await fetch('/api/export/json', { headers })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw toApiError(data, response.status)
      }
      return response.blob()
    },
    // GET /api/export/csv -> Blob (archive ZIP de fichiers CSV).
    exportCsv: async () => {
      const token = getToken()
      const headers = {}
      if (token) headers.Authorization = `Bearer ${token}`
      const response = await fetch('/api/export/csv', { headers })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw toApiError(data, response.status)
      }
      return response.blob()
    },
    // POST /api/import/json — body : document JSON exporté (objet).
    // Renvoie { vinyls, comics, artists, series, skipped }.
    importJson: (payload) => request('/import/json', { method: 'POST', body: payload }),
    // POST /api/import/csv — body : { vinyls: [...], comics: [...], artists: [...],
    // series: [...] } (lignes déjà mappées côté client, clés = noms de colonnes).
    importCsv: (payload) => request('/import/csv', { method: 'POST', body: payload }),
  },
}
