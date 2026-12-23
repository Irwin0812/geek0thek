/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
/**
 * IMPERSONATION — REGISTRE MULTI-ONGLETS (continuité F5 / nouvel onglet,
 * arrêt automatique à la fermeture du navigateur).
 *
 * Mécanisme partagé entre tous les onglets de la même origine :
 *
 *   - localStorage `geek0thek_imp_tabs` : registre des onglets ACTIFS qui
 *     portent l'impersonation — { [tabId]: { ts } }. localStorage est PARTAGÉ
 *     entre onglets (contrairement à sessionStorage) : c'est le seul support
 *     qui permet à un onglet de savoir que les autres sont encore ouverts.
 *     Le registre ne compte QUE les tabId actifs de CETTE origine : toute
 *     entrée plus ancienne que STALE_MS (onglet mort — crash sans pagehide,
 *     fermeture sans nettoyage) est purgée à chaque lecture/écriture, un
 *     onglet mort ne peut donc JAMAIS empêcher le beacon ULTIME.
 *   - `BroadcastChannel('geek0thek-imp')` : notification instantanée entre
 *     onglets (un onglet vient de se fermer / l'impersonation a été quittée).
 *   - `tabId` unique par onglet : sessionStorage (survit au refresh F5 du
 *     même onglet, absent dans un nouvel onglet, détruit à la fermeture) —
 *     c'est aussi l'identifiant transmis au backend (impersonation_sessions.
 *     tab_id) pour cibler la clôture.
 *
 * Règles :
 *   - F5 / refresh : le même tabId ré-enregistre son heartbeat au chargement
 *     → l'impersonation RESTE ACTIVE. Le beacon de fermeture éventuel est
 *     absorbé côté serveur par la fenêtre de grâce `ending_at` (3 s) : le
 *     takeover/heartbeat du document rechargé l'annule avant expiration.
 *   - Nouvel onglet sur la même origine : il détecte l'impersonation active
 *     (JWT localStorage + registre) et prend la main (reprise du tabId en base
 *     via POST /admin/stop-impersonate/takeover) → l'impersonation RESTE
 *     ACTIVE.
 *   - Fermeture d'un onglet : `pagehide` (!persisted) / `beforeunload` retire
 *     son tabId du registre et envoie le beacon POST /stop-impersonate/end
 *     (sendBeacon, repli fetch keepalive). Le backend ne clôture QUE la
 *     session dont tab_id correspond à l'onglet qui s'est fermé — un onglet
 *     qui ne porte plus la session ne déclenche AUCUNE clôture. La fenêtre de
 *     grâce serveur (ending_at = +3 s) absorbe un F5 ou l'ouverture d'un
 *     nouvel onglet : si un heartbeat/takeover arrive dans la fenêtre, la
 *     fermeture est annulée.
 *   - Crash navigateur (aucun pagehide possible) : plus aucun heartbeat —
 *     le backend expire la session via le lease `expires_at` (90 s).
 */

const REGISTRY_KEY = 'geek0thek_imp_tabs'
const TAB_ID_KEY = 'geek0thek_tab_id'
// Période du heartbeat local + backend (renouvellement du lease serveur de
// 90 s) : 30 s, bien en dessous.
const HEARTBEAT_MS = 30000
// Présence plus ancienne que cela dans le registre = onglet considéré mort
// (crash sans pagehide) : 2 périodes de heartbeat.
const STALE_MS = 60000

let channel = null
let heartbeatTimer = null
let active = false

/**
 * Identifiant unique d'ONGLET (sessionStorage — par onglet, pas par
 * navigateur) : conservé lors d'un RELOAD du même onglet (F5), absent dans un
 * NOUVEL onglet, détruit à la fermeture.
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

function readRegistry() {
  try {
    const raw = localStorage.getItem(REGISTRY_KEY)
    const obj = raw ? JSON.parse(raw) : {}
    if (!obj || typeof obj !== 'object') return {}
    // Le registre ne compte que les tabId ACTIFS de cette origine : une
    // entrée plus ancienne que STALE_MS (onglet mort — crash sans pagehide,
    // fermeture sans nettoyage) est purgée immédiatement. Un onglet mort ne
    // peut donc jamais bloquer le beacon ULTIME du dernier onglet vivant.
    const now = Date.now()
    let dirty = false
    for (const id of Object.keys(obj)) {
      const entry = obj[id]
      if (!entry || typeof entry.ts !== 'number' || now - entry.ts > STALE_MS) {
        delete obj[id]
        dirty = true
      }
    }
    if (dirty) writeRegistry(obj)
    return obj
  } catch {
    return {}
  }
}

function writeRegistry(reg) {
  try {
    localStorage.setItem(REGISTRY_KEY, JSON.stringify(reg))
  } catch { /* stockage plein / indisponible — sans effet */ }
}

function getChannel() {
  if (channel) return channel
  try {
    channel = new BroadcastChannel('geek0thek-imp')
  } catch {
    channel = null
  }
  return channel
}

function postMessage(msg) {
  const ch = getChannel()
  if (!ch) return
  try {
    ch.postMessage(msg)
  } catch { /* canal fermé — sans effet */ }
}

/**
 * Enregistre CET onglet dans le registre actif (heartbeat local) : appelé au
 * chargement / F5 et périodiquement. `ts` = horodatage de dernière présence.
 */
function heartbeatLocal() {
  const tabId = getTabId()
  if (!tabId) return
  const reg = readRegistry()
  reg[tabId] = { ts: Date.now() }
  writeRegistry(reg)
}

/**
 * Retire CET onglet du registre actif (fermeture réelle).
 */
function unregisterLocal() {
  const tabId = getTabId()
  if (!tabId) return
  const reg = readRegistry()
  if (!(tabId in reg)) return
  delete reg[tabId]
  writeRegistry(reg)
}

/**
 * Onglets actifs du registre, en excluant le tabId courant. Une présence plus
 * ancienne que STALE_MS est considérée morte (crash sans pagehide).
 */
function otherActiveTabs(excludeTabId) {
  const now = Date.now()
  const reg = readRegistry()
  return Object.keys(reg).filter((id) => {
    if (id === excludeTabId) return false
    const entry = reg[id]
    return entry && typeof entry.ts === 'number' && now - entry.ts <= STALE_MS
  })
}

function getTokenSafe() {
  try {
    return localStorage.getItem('geek0thek_token')
  } catch {
    return null
  }
}

/**
 * BEACON DE FERMETURE — envoyé quand l'onglet disparaît VRAIMENT (pagehide
 * !persisted / beforeunload). `last=true` : le backend pose la fenêtre de
 * grâce `ending_at = now() + 3 s` au lieu de clôturer immédiatement — un F5
 * (document rechargé) ou un nouvel onglet qui prend la main annule la
 * fermeture dans la fenêtre (takeover/heartbeat). Le beacon ne peut pas porter
 * d'en-têtes : le JWT est transmis dans le body JSON ({ token, tabId }) — le
 * backend le remonte dans l'en-tête Authorization via liftTokenFromBody.
 */
function sendEndBeacon(token) {
  const tabId = getTabId()
  const url = '/api/admin/stop-impersonate/end'
  const body = new Blob([JSON.stringify({ token, tabId, last: true })], { type: 'application/json' })
  if (typeof navigator.sendBeacon === 'function' && navigator.sendBeacon(url, body)) {
    return
  }
  // Repli : fetch keepalive (survit à la fermeture de l'onglet).
  fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, tabId, last: true }),
    keepalive: true,
  }).catch(() => {})
}

/**
 * HEBARTBEAT BACKEND — renouvelle le lease d'impersonation (expires_at) et
 * ANNULE toute fermeture en attente (ending_at = NULL) : c'est ce qui absorbe
 * un F5 (le beacon du document précédent arrive parfois après) et la reprise
 * de main d'un nouvel onglet. fetch keepalive : survit à un F5 en cours.
 * Silencieux en cas d'échec (réseau coupé) : le lease expirera alors côté
 * serveur, ce qui est le comportement attendu.
 */
function heartbeatBackend(token) {
  const tabId = getTabId()
  fetch('/api/admin/stop-impersonate/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, tabId }),
    keepalive: true,
  }).catch(() => {})
}

/**
 * REPRISE DE MAIN — appelé quand un onglet DÉCOUVRE une impersonation active
 * qu'il ne porte pas encore en base (nouvel onglet sur la même origine : le
 * JWT d'impersonation est partagé via localStorage, mais le tabId de la
 * session d'impersonation en base est celui du 1er onglet) ou quand il devient
 * le DERNIER survivant après la fermeture d'un autre onglet. Le backend
 * ré-associe la session au tabId courant (POST /admin/stop-impersonate/
 * takeover) + annule toute fermeture en attente : la fermeture ULTIME (le
 * beacon du dernier onglet qui disparaît) ciblera bien la session. Silencieux
 * en cas d'échec.
 */
export function takeoverImpersonation(token) {
  const tabId = getTabId()
  if (!tabId || !token) return
  fetch('/api/admin/stop-impersonate/takeover', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, tabId }),
    keepalive: true,
  }).catch(() => {})
}

/**
 * DÉMARRAGE DU SUIVI MULTI-ONGLETS — appelé par App.jsx dès que la session
 * courante porte l'impersonation (claim `impersonatedBy` du JWT) :
 *   - enregistre le tabId courant dans le registre (survit au F5) ;
 *   - lance le heartbeat local périodique + le heartbeat backend (lease) ;
 *   - écoute BroadcastChannel : un autre onglet vient de se fermer et plus
 *     aucun ne répond → reprise de main (le beacon ULTIME devra cibler CET
 *     onglet) ; l'impersonation a été quittée (« Quitter ») → arrêt du suivi.
 * `token` : JWT d'impersonation courant.
 */
export function startImpersonationTracking(token) {
  if (active) return
  active = true
  const tabId = getTabId()
  if (!tabId) return

  // Présence immédiate dans le registre (F5 : ré-enregistrement du même
  // tabId — l'impersonation reste active, aucun beacon de fermeture).
  heartbeatLocal()
  // SIGNAL DE REPRISE : un F5 / reload ré-enregistre immédiatement son tabId
  // et annonce sa présence aux autres onglets de cette origine (Broadcast-
  // Channel) : ils savent que l'impersonation est toujours portée — aucun
  // d'eux ne doit déclencher la fermeture ULTIME pour un onglet qui revient.
  postMessage({ type: 'tab-resumed', tabId })
  heartbeatBackend(token)
  // Reprise de main immédiate : si la session en base porte encore le tabId
  // d'un onglet disparu (F5 après crash partiel, nouvel onglet…), on
  // ré-associe la session à CET onglet et on annule toute fermeture en
  // attente (fenêtre de grâce).
  takeoverImpersonation(token)

  const ch = getChannel()
  if (ch) {
    ch.onmessage = (event) => {
      const msg = event.data || {}
      if (msg.type === 'tab-resumed') {
        // Un autre onglet de cette origine vient de (re)charger (F5 / nouvel
        // onglet) et ré-enregistre son tabId : l'impersonation est toujours
        // portée — on rafraîchit SA présence dans le registre (réparation si
        // son écriture a échoué) pour que le décompte des onglets actifs
        // reste exact. Ne se déclenche jamais sur un onglet en cours de
        // fermeture (active = false).
        if (active && msg.tabId) {
          const reg = readRegistry()
          reg[msg.tabId] = { ts: Date.now() }
          writeRegistry(reg)
        }
      } else if (msg.type === 'tab-left') {
        // Un autre onglet vient de disparaître : si plus aucun onglet actif ne
        // répond, CET onglet devient le porteur de la session en base — sans
        // cela, le beacon ULTIME (le nôtre) ne ciblerait plus la session.
        if (otherActiveTabs(getTabId()).length === 0) {
          heartbeatLocal()
          takeoverImpersonation(getTokenSafe())
        }
      } else if (msg.type === 'quit') {
        // Bouton « Quitter » dans un autre onglet : l'impersonation est
        // terminée partout (le JWT normal est partagé via localStorage) — on
        // arrête le suivi local (heartbeat, registre).
        clearImpersonationTracking()
      }
    }
  }

  heartbeatTimer = setInterval(() => {
    heartbeatLocal()
    heartbeatBackend(getTokenSafe())
  }, HEARTBEAT_MS)
}

/**
 * ARRÊT DU SUIVI — appelé sur `pagehide` (!persisted) / `beforeunload` quand
 * l'onglet disparaît VRAIMENT (fermeture d'onglet ou du navigateur). Un F5 ne
 * passe PAS par ici de façon durable : le document rechargé ré-enregistre le
 * même tabId et son takeover/heartbeat annule la fermeture en attente côté
 * serveur (fenêtre de grâce ending_at = 3 s).
 *
 * Séquence :
 *   1. retrait du tabId courant du registre + notification BroadcastChannel ;
 *   2. si d'autres onglets actifs répondent : RIEN (ils continuent de porter
 *      l'impersonation — et le beacon, même envoyé, ne ciblerait pas la
 *      session dont le tab_id est celui d'un autre onglet) ;
 *   3. sinon : beacon POST /stop-impersonate/end (sendBeacon / keepalive,
 *      last=true) — le backend pose la fenêtre de grâce et clôture si aucun
 *      heartbeat/takeover n'arrive dans les 3 s.
 */
export function stopImpersonationTracking() {
  if (!active) return
  active = false
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }
  const tabId = getTabId()
  if (!tabId) return

  unregisterLocal()
  postMessage({ type: 'tab-left', tabId })

  if (otherActiveTabs(getTabId()).length === 0) {
    const token = getTokenSafe()
    if (token) sendEndBeacon(token)
  }
}

/**
 * PURGE COMPLÈTE — bouton « Quitter » ou purge du JWT par App.jsx : le beacon
 * de fermeture ne doit plus partir pour cette impersonation (le backend a déjà
 * clôturé la session). Arrête les timers, purge TOUT le registre (l'impersona-
 * tion est terminée pour TOUS les onglets — le JWT normal est partagé via
 * localStorage) et notifie les autres onglets (« quit »).
 */
export function clearImpersonationTracking() {
  active = false
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }
  try {
    localStorage.removeItem(REGISTRY_KEY)
  } catch { /* stockage indisponible — sans effet */ }
  postMessage({ type: 'quit' })
}
