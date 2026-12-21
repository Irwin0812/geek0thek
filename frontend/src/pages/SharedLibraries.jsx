/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { api } from '../services/api.js'
import { useAuth } from '../App.jsx'
import Avatar from '../components/Avatar.jsx'
import { usePortalMenu } from '../components/hooks.js'

// ------------------------------------------------------------
// BIBLIOTHÈQUES PARTAGÉES — gestion des autorisations d'accès en
// consultation (lecture seule) à SA collection pour les autres
// utilisateurs enregistrés de l'application.
//
//   - liste des AUTRES utilisateurs (GET /api/users/all, tout compte
//     authentifié — pas besoin d'être admin),
//   - PARTAGE GRANULAIRE MULTI-BIBLIOTHÈQUES : pour chaque membre, une
//     multi-sélection des 6 bibliothèques + un interrupteur « Accès en
//     consultation ». L'ensemble des scopes est enregistré ATOMIQUEMENT via
//     PUT /api/users/library-shares/:recipientId (réconciliation idempotente).
//   - section « Collections partagées avec moi » : accès reçus des autres
//     utilisateurs, avec une pastille par bibliothèque réellement partagée.
//
// RÈGLES D'INTERRUPTEUR :
//   1. Activer « autorisé » SANS rien de coché → cocher AUTOMATIQUEMENT toutes
//      les bibliothèques puis enregistrer (partage des 6).
//   2. Déjà autorisé et l'utilisateur DÉCOCHE TOUT (sélection vide) → revenir
//      AUTOMATIQUEMENT à « non autorisé » (révocation totale).
//   3. Changement de sélection PENDANT que c'est autorisé → enregistrer UNIQUE-
//      MENT les bibliothèques cochées.
//   4. Désactiver l'interrupteur → révocation totale.
//
// RÉTROCOMPATIBILITÉ : un partage existant en scope « all » est affiché comme
// « toutes les bibliothèques cochées » ; toute modification le remplace par les
// scopes spécifiques choisis (le backend réconcilie).
//
// Le contrôle d'accès est appliqué côté backend (canConsult de
// middlewares/auth.js) sur les routes de lecture des collections : un
// destinataire d'un partage peut consulter les bibliothèques accordées du
// propriétaire, sans jamais pouvoir les modifier.
// ------------------------------------------------------------

// Les 6 bibliothèques de l'application, dans l'ordre canonique d'affichage
// (onglets / badges). Chaque clé correspond au scope backend (cf. SHARE_SCOPES
// de userController.js) et à la clé i18n `sharedLibraries.scope_<clé>`.
const LIBRARY_SCOPES = ['vinyls', 'comics', 'books', 'movies', 'games', 'tabletop']

export default function SharedLibraries() {
  // COMPTES INVITÉS (guest_readonly) : page d'ARRIVÉE des invités — seule la
  // section « Collections partagées avec moi » est affichée ; la gestion des
  // partages sortants (tableau des membres + ajout d'invité) est masquée.
  const { user: me, isGuest } = useAuth()
  const { t } = useTranslation()
  const [users, setUsers] = useState([])
  const [shares, setShares] = useState({ sharedWith: [], sharedWithMe: [] })
  const [loadError, setLoadError] = useState('')
  const [busyId, setBusyId] = useState(null) // id utilisateur en cours de bascule
  const [openMenuId, setOpenMenuId] = useState(null) // id du membre dont le menu est ouvert
  const [toast, setToast] = useState(null) // { key, params } → traduit via t()

  // Menu déroulant des bibliothèques partagées par un PROPRIÉTAIRE dans la
  // section « Collections partagées avec moi » : PORTALÉ dans <body> (fixed +
  // z-[9999]) — même schéma que le menu multi-bibliothèques ci-dessus, pour ne
  // jamais être coupé par l'overflow du conteneur ni confiné par le contexte
  // d'empilement de la `.card`. `openKey` = id du propriétaire dont le menu est
  // ouvert (au plus un à la fois).
  const receivedMenu = usePortalMenu(256) // w-64 = 16rem

  const flash = (key, params = null) => {
    setToast({ key, params })
    setTimeout(() => setToast(null), 3500)
  }

  const load = async () => {
    try {
      const [{ users: members }, shareData] = await Promise.all([
        api.users.all(),
        api.libraryShares.list(),
      ])
      setUsers(members)
      setShares(shareData)
    } catch (err) {
      setLoadError(err.message)
    }
  }
  useEffect(() => { load() }, [])

  // Accès accordés par le compte courant, indexés par id du destinataire :
  // chaque entrée est un ENSEMBLE de scopes cochés. Un partage en scope « all »
  // équivaut aux 6 bibliothèques ; sinon ce sont les scopes spécifiques.
  const grantedByRecipient = useMemo(() => {
    const map = new Map()
    for (const share of shares.sharedWith || []) {
      const id = share.user && share.user.id
      if (!id) continue
      if (!map.has(id)) map.set(id, new Set())
      const set = map.get(id)
      if (share.scope === 'all') {
        LIBRARY_SCOPES.forEach((s) => set.add(s))
      } else if (LIBRARY_SCOPES.includes(share.scope)) {
        set.add(share.scope)
      }
    }
    return map
  }, [shares])

  const checkedFor = (u) => grantedByRecipient.get(u.id) || new Set()

  // COMPTES INVITÉS (guest_readonly) : destinataires créés depuis un partage à
  // une adresse e-mail EXTERNE. Ils n'apparaissent PAS dans GET /users/all
  // (exclus côté backend) — on les extrait des partages accordés (user.role =
  // 'guest_readonly') pour les lister dans le tableau avec le badge
  // « Lecture seule ». Un invité révoqué (dernier partage retiré) est supprimé
  // EN ENTIER côté backend (partages, codes OTP, compte) et disparaît ici.
  const guestRecipients = useMemo(() => {
    const map = new Map()
    for (const share of shares.sharedWith || []) {
      const u = share.user
      if (!u || u.role !== 'guest_readonly') continue
      if (!map.has(u.id)) map.set(u.id, u)
    }
    return [...map.values()].sort((a, b) =>
      String(a.lastName || '').localeCompare(String(b.lastName || ''))
    )
  }, [shares])

  // Membres de l'application (tous sauf moi) — déclaré AVANT allRecipients
  // (TDZ : un `const` utilisé avant sa déclaration lève ReferenceError au
  // runtime, minifié « Cannot access 'W' before initialization »).
  const others = users.filter((u) => u.id !== me.id)

  // Tableau « Accès accordés » : les membres de l'application + les comptes
  // invités (guest_readonly). L'interrupteur / la multi-sélection fonctionnent
  // identiquement pour les deux (PUT /library-shares/:recipientId) ; la
  // révocation totale d'un invité déclenche le nettoyage complet du compte.
  const allRecipients = [...others, ...guestRecipients]

  // Formulaire d'ajout MANUEL d'un invité (e-mail externe) : reste disponible
  // après chaque ajout (on peut inviter plusieurs adresses).
  const [guestForm, setGuestForm] = useState({ email: '', name: '' })
  const [guestScopes, setGuestScopes] = useState(new Set())
  const [guestBusy, setGuestBusy] = useState(false)
  const [guestError, setGuestError] = useState('')

  const toggleGuestScope = (scope) => {
    setGuestScopes((prev) => {
      const next = new Set(prev)
      if (next.has(scope)) next.delete(scope)
      else next.add(scope)
      return next
    })
  }

  // « Accès en consultation » : crée le compte invité guest_readonly (si
  // l'adresse est externe) + pose les partages + e-mail d'invitation.
  const addGuest = async (e) => {
    e.preventDefault()
    if (guestBusy) return
    setGuestError('')
    const email = guestForm.email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setGuestError(t('sharedLibraries.guestInvalidEmail'))
      return
    }
    const scopes = LIBRARY_SCOPES.filter((s) => guestScopes.has(s))
    if (scopes.length === 0) {
      setGuestError(t('sharedLibraries.guestNoLibrary'))
      return
    }
    setGuestBusy(true)
    try {
      await api.libraryShares.createGuest({ email, name: guestForm.name.trim(), scopes })
      await load()
      flash('sharedLibraries.guestInvited', { name: `${guestForm.name.trim()} (${email})` })
      // Le bloc reste disponible : on vide le formulaire pour inviter une
      // autre adresse (les bibliothèques cochées sont conservées).
      setGuestForm({ email: '', name: '' })
    } catch (err) {
      setGuestError(err.message)
    } finally {
      setGuestBusy(false)
    }
  }

  // Accès REÇUS, regroupés par PROPRIÉTAIRE : une seule ligne par émetteur dans
  // « Collections partagées avec moi » (plus une ligne dupliquée par
  // bibliothèque partagée). Chaque entrée porte l'ensemble des scopes réellement
  // partagés (« all » → les 6) — le menu déroulant de la ligne liste ces
  // bibliothèques pour choisir laquelle consulter.
  const receivedByOwner = useMemo(() => {
    const map = new Map()
    for (const share of shares.sharedWithMe || []) {
      const owner = share.user
      if (!owner || !owner.id) continue
      if (!map.has(owner.id)) map.set(owner.id, { owner, scopes: new Set() })
      const entry = map.get(owner.id)
      if (share.scope === 'all') {
        LIBRARY_SCOPES.forEach((s) => entry.scopes.add(s))
      } else if (LIBRARY_SCOPES.includes(share.scope)) {
        entry.scopes.add(share.scope)
      }
    }
    return [...map.values()].sort((a, b) =>
      String(a.owner.login || '').localeCompare(String(b.owner.login || ''))
    )
  }, [shares])

  // Enregistre ATOMIQUEMENT l'ensemble des scopes d'un destinataire via PUT,
  // puis resynchronise l'état réel depuis l'API. `scopes` est le tableau des
  // bibliothèques à ACCORDER ([] = révocation totale).
  const applyScopes = async (target, scopes) => {
    if (!target || target.id === me.id || busyId !== null) return
    // État AVANT modification : un partage déjà actif (au moins une
    // bibliothèque cochée) → la sauvegarde est une MISE À JOUR du partage
    // existant (pas d'e-mail envoyé par le backend) ; sinon c'est une
    // activation initiale (le backend notifie le destinataire par e-mail).
    const wasGranted = checkedFor(target).size > 0
    setBusyId(target.id)
    try {
      await api.libraryShares.set(target.id, { scopes })
      await load()
      flash(
        scopes.length === 0 ? 'sharedLibraries.revoked'
          : wasGranted ? 'sharedLibraries.updated'
          : 'sharedLibraries.granted',
        { name: `${target.firstName} ${target.lastName}`.trim() }
      )
    } catch (err) {
      // Échec (réseau / 403…) : resynchronise l'état réel depuis l'API.
      setLoadError('')
      load()
      flash('sharedLibraries.error', { message: err.message })
    } finally {
      setBusyId(null)
    }
  }

  // Bascule de l'interrupteur « Accès en consultation ».
  const onToggle = (target) => {
    const checked = checkedFor(target)
    if (checked.size > 0) {
      // RETRAIT : révocation totale (toutes les bibliothèques).
      applyScopes(target, [])
    } else {
      // AUTORISATION : si rien n'est coché → cocher AUTOMATIQUEMENT toutes les
      // bibliothèques par défaut, puis enregistrer. (Règle 1.)
      const toSave = checked.size > 0 ? [...checked] : LIBRARY_SCOPES
      applyScopes(target, toSave)
    }
  }

  // Changement d'une bibliothèque dans la multi-sélection (uniquement pertinent
  // quand l'accès est déjà accordé). Si la sélection devient VIDE → révocation
  // automatique (retour à « non autorisé »). (Règles 2 & 3.)
  const onScopeToggle = (target, scope) => {
    const checked = checkedFor(target)
    if (checked.size === 0) return // pas encore autorisé : la sélection est inactive
    const next = new Set(checked)
    if (next.has(scope)) next.delete(scope)
    else next.add(scope)
    applyScopes(target, LIBRARY_SCOPES.filter((s) => next.has(s)))
  }

  /* ------------------------------------------------------------------
     CORRECTION STRUCTURELLE DU MENU MULTI-BIBLIOTHÈQUES (superposition
     z-index / overflow). Le menu n'est PLUS un enfant absolu de la cellule
     du tableau : il est PORTALÉ dans <body> et positionné en `fixed` +
     `z-[9999]` (même schéma que le panneau ⚙ de ViewToolbar.jsx).

     Pourquoi le simple `absolute z-20` ne suffisait pas :
       - La section du tableau porte `overflow-x-auto` → tout descendant
         positionné absolu est CLIPÉ par ce conteneur : les 6 bibliothèques
         du menu étaient coupées (seules les premières lignes, Disques / BD,
         restaient visibles) et le menu ne pouvait jamais dépasser la
         bordure de la carte.
       - La `.card` porte `backdrop-blur` → contexte d'empilement qui
         confine le z-index du menu : il passait derrière les lignes du
         tableau peintes après lui, quel que soit le z-index.

     Le portail + `position: fixed` sort le menu de TOUS les contextes
     d'empilement ET de tout `overflow` (hidden/clip/auto) des conteneurs
     parents : il plane au-dessus du tableau sans être coupé, et l'ouverture
     / la sélection ne modifient plus AUCUNE ligne du tableau (ni le layout,
     ni l'état de l'interrupteur « Accès en consultation »).
     ------------------------------------------------------------------ */
  // triggerRef : conteneur du bouton de la ligne dont le menu est ouvert —
  //              sert à ancrer le menu ET à détecter le « clic extérieur ».
  const triggerRef = useRef(null)
  // panelRef   : racine du menu PORTALÉ dans <body> (2e racine du test de
  //              clic extérieur).
  const panelRef = useRef(null)
  // Position viewport (px) du menu, recalculée à l'ouverture puis au
  // scroll / resize pour rester collé au bouton déclencheur.
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0 })

  /** Recalcule la position du menu à partir du rectangle du bouton : aligné
      à gauche sous le bouton (équivalent `left-0 mt-1`), replié vers le haut
      si le bas de l'écran est trop proche, et borné aux marges du viewport. */
  const computeMenuPos = () => {
    const btn = triggerRef.current
    if (!btn) return
    const r = btn.getBoundingClientRect()
    const panel = panelRef.current
    const panelW = panel ? panel.offsetWidth : 224 // w-56 = 14rem
    const panelH = panel ? panel.offsetHeight : 0
    const gap = 4 // équivalent de l'ancien `mt-1`
    const margin = 12
    let left = r.left
    if (left < margin) left = margin
    const maxLeft = window.innerWidth - panelW - margin
    if (left > maxLeft) left = Math.max(margin, maxLeft)
    let top = r.bottom + gap
    if (panelH && top + panelH > window.innerHeight - margin) {
      top = Math.max(margin, r.top - panelH - gap)
    }
    setMenuPos({ top, left })
  }

  // Recalcule dès que le menu est monté dans le DOM (portail), puis suit le
  // scroll (capture : aussi les conteneurs imbriqués) et le resize.
  useLayoutEffect(() => {
    if (!openMenuId) return
    computeMenuPos()
    const onReflow = () => computeMenuPos()
    window.addEventListener('scroll', onReflow, true)
    window.addEventListener('resize', onReflow)
    return () => {
      window.removeEventListener('scroll', onReflow, true)
      window.removeEventListener('resize', onReflow)
    }
  }, [openMenuId])

  // Fermeture au clic extérieur / touche Échap. Le menu étant PORTALÉ dans
  // <body>, le « clic extérieur » est testé contre DEUX racines : le bouton
  // déclencheur (triggerRef) ET le menu (panelRef).
  useEffect(() => {
    if (!openMenuId) return
    const onPointer = (e) => {
      const inTrigger = triggerRef.current && triggerRef.current.contains(e.target)
      const inPanel = panelRef.current && panelRef.current.contains(e.target)
      if (!inTrigger && !inPanel) setOpenMenuId(null)
    }
    const onKey = (e) => {
      if (e.key === 'Escape') setOpenMenuId(null)
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [openMenuId])

  return (
    // `lib-shared` : ancre CSS du thème « Médiathèque » (src/themes/library.css,
    // bloc « Accès accordés à ma collection ») — inerte sous les autres thèmes.
    <div className="lib-shared max-w-5xl mx-auto px-4 py-8 space-y-6">
      <header>
        {/* cb-page-title : lettrage « case de BD » sous le thème Comic Books. */}
        <h1 className="cb-page-title text-2xl font-extrabold text-white">{t('sharedLibraries.title')}</h1>
      </header>

      {toast && (
        <p className="text-sm text-gold-300 bg-gold-500/10 border border-gold-500/30 rounded-lg px-3 py-2">
          {t(toast.key, toast.params ?? {})}
        </p>
      )}

      {/* --- Accès accordés : les autres utilisateurs de l'application ---
          COMPTES INVITÉS (guest_readonly) : MASQUÉ — un invité ne gère aucun
          partage sortant ; seule la section « Collections partagées avec moi »
          (ci-dessous) lui est visible. */}
      {!isGuest && (
      <section className="card overflow-x-auto">
        <div className="px-4 pt-4">
          <h2 className="font-bold text-white">{t('sharedLibraries.grantedTitle')}</h2>
          <p className="mt-1 text-xs text-slate-500">{t('sharedLibraries.grantedHint')}</p>
        </div>

        {loadError ? (
          <p className="px-4 py-4 text-sm text-rose-400">{loadError}</p>
        ) : allRecipients.length === 0 ? (
          <p className="px-4 py-6 text-sm text-slate-500">{t('sharedLibraries.noOtherUsers')}</p>
        ) : (
          <table className="w-full text-sm min-w-[640px]">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wider text-slate-500 border-b border-night-600/60">
                <th className="px-4 py-3 whitespace-nowrap">{t('sharedLibraries.colMember')}</th>
                <th className="px-4 py-3 whitespace-nowrap">{t('sharedLibraries.colLogin')}</th>
                <th className="px-4 py-3 whitespace-nowrap">{t('sharedLibraries.colLibraries')}</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">{t('sharedLibraries.colAccess')}</th>
              </tr>
            </thead>
            <tbody>
              {allRecipients.map((u) => {
                const checked = checkedFor(u)
                const granted = checked.size > 0
                const busy = busyId === u.id
                const menuOpen = openMenuId === u.id
                const isGuest = u.role === 'guest_readonly'
                return (
                  <tr key={u.id} className="border-b border-night-700/50 hover:bg-night-700/20">
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-3">
                        <Avatar user={u} size={36} />
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-100">{u.firstName} {u.lastName}</span>
                            {/* Badge « Lecture seule » : compte INVITÉ (guest_readonly)
                                créé depuis un partage à une adresse e-mail externe —
                                aucun mot de passe, connexion par code OTP uniquement. */}
                            {isGuest && (
                              <span className="badge shrink-0 rounded-full border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-300">
                                {t('sharedLibraries.guestBadge')}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500">{u.email}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-300 whitespace-nowrap">{u.login}</td>
                    {/* Multi-sélection des bibliothèques : inactive tant que l'accès
                        n'est pas accordé ; active (et enregistrée à chaque change-
                        ment) dès qu'il l'est. Le menu reste ouvert pour cocher
                        plusieurs bibliothèques ; un clic extérieur le referme. */}
                    <td className="px-4 py-3">
                      {/* `ref` posé uniquement sur la ligne dont le menu est ouvert :
                          ancre du menu PORTALÉ (position) + racine du clic extérieur. */}
                      <div className="relative inline-block" ref={menuOpen ? triggerRef : null}>
                        <button
                          type="button"
                          disabled={!granted || busy}
                          aria-haspopup="listbox"
                          aria-expanded={menuOpen}
                          aria-label={`${t('sharedLibraries.selectLibraries')} — ${u.firstName} ${u.lastName}`}
                          onClick={() => setOpenMenuId(menuOpen ? null : u.id)}
                          className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400/70 ${
                            granted
                              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20'
                              : 'cursor-not-allowed border-night-600/60 bg-night-700/30 text-slate-500'
                          }`}
                        >
                          <span className="whitespace-nowrap">
                            {granted
                              ? (checked.size === LIBRARY_SCOPES.length
                                ? t('sharedLibraries.allSelected')
                                : checked.size)
                              : t('sharedLibraries.none')}
                          </span>
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                            className={`h-3.5 w-3.5 transition-transform ${menuOpen ? 'rotate-180' : ''}`}>
                            <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        </button>

                        {/* Menu multi-bibliothèques PORTALÉ dans <body> : `fixed` +
                            `z-[9999]` le sort de l'`overflow-x-auto` de la section du
                            tableau (qui CLIPAIT les 6 bibliothèques) et du contexte
                            d'empilement de la `.card` — il plane au-dessus du tableau
                            sans être coupé, et son ouverture / sa sélection ne modifient
                            plus le layout des lignes ni l'interrupteur d'accès. */}
                        {menuOpen && createPortal(
                          <ul
                            ref={panelRef}
                            role="listbox"
                            aria-multiselectable="true"
                            style={{ top: menuPos.top, left: menuPos.left }}
                            className="fixed z-[9999] w-56 rounded-lg border border-night-500 bg-night-800 py-1 shadow-xl shadow-black/50"
                          >
                            {LIBRARY_SCOPES.map((scope) => (
                              <li key={scope} role="option" aria-selected={checked.has(scope)}>
                                <label className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-sm text-slate-200 hover:bg-night-700/60">
                                  <input
                                    type="checkbox"
                                    className="h-4 w-4 accent-emerald-500"
                                    checked={checked.has(scope)}
                                    disabled={busy}
                                    onChange={() => onScopeToggle(u, scope)}
                                  />
                                  <span className="flex-1">{t(`sharedLibraries.scope_${scope}`)}</span>
                                </label>
                              </li>
                            ))}
                          </ul>,
                          document.body
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {/* Interrupteur d'autorisation (lecture seule) : actif = accès
                          accordé. Le backend applique le contrôle via canConsult sur
                          les routes de lecture des collections. */}
                      <div className="flex items-center justify-end gap-2">
                        <span className={`text-xs ${granted ? 'text-emerald-300' : 'text-slate-500'}`}>
                          {t(granted ? 'sharedLibraries.accessGranted' : 'sharedLibraries.accessDenied')}
                        </span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={granted}
                          aria-label={`${t('sharedLibraries.toggleLabel')} — ${u.firstName} ${u.lastName}`}
                          disabled={busy}
                          onClick={() => onToggle(u)}
                          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400/70 disabled:opacity-50 ${
                            granted ? 'bg-emerald-500' : 'bg-night-600'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-200 ${
                              granted ? 'translate-x-6' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}

        {/* --- Ajout MANUEL d'un invité (e-mail EXTERNE) — COMPTES INVITÉS
            LECTURE SEULE (guest_readonly). Le bloc reste disponible après
            chaque ajout : on peut inviter plusieurs adresses. Le compte est
            créé automatiquement côté backend + e-mail d'invitation (connexion
            par code OTP à 8 chiffres, section « Se connecter (Consultation
            uniquement) » de /login). */}
        <div className="border-t border-night-700/60 px-4 py-4">
          <h3 className="text-sm font-bold text-slate-200">{t('sharedLibraries.guestAddTitle')}</h3>
          <p className="mt-1 text-xs text-slate-500">{t('sharedLibraries.guestAddHint')}</p>

          <form onSubmit={addGuest} className="mt-3 grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="guestEmail" className="label">{t('sharedLibraries.guestEmail')}</label>
              <input
                id="guestEmail"
                type="email"
                className="input"
                autoComplete="off"
                placeholder="ami@exemple.fr"
                value={guestForm.email}
                onChange={(e) => setGuestForm({ ...guestForm, email: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="guestName" className="label">{t('sharedLibraries.guestName')}</label>
              <input
                id="guestName"
                className="input"
                autoComplete="off"
                placeholder={t('sharedLibraries.guestNamePlaceholder')}
                value={guestForm.name}
                onChange={(e) => setGuestForm({ ...guestForm, name: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <span className="label">{t('sharedLibraries.guestLibraries')}</span>
              <div className="flex flex-wrap gap-2">
                {LIBRARY_SCOPES.map((scope) => (
                  <label key={scope} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition-colors ${
                    guestScopes.has(scope)
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                      : 'border-night-600/60 bg-night-700/30 text-slate-400 hover:border-night-500'
                  }`}>
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-emerald-500"
                      checked={guestScopes.has(scope)}
                      onChange={() => toggleGuestScope(scope)}
                    />
                    {t(`sharedLibraries.scope_${scope}`)}
                  </label>
                ))}
              </div>
            </div>
            {guestError && (
              <p className="text-sm text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2 sm:col-span-2">
                {guestError}
              </p>
            )}
            <div className="sm:col-span-2">
              <button type="submit" className="btn-primary" disabled={guestBusy}>
                {guestBusy ? t('sharedLibraries.guestAddBusy') : t('sharedLibraries.guestAddButton')}
              </button>
            </div>
          </form>
        </div>
      </section>
      )}

      {/* --- Collections partagées avec moi (accès reçus) ---
          UNE SEULE LIGNE PAR PROPRIÉTAIRE : les partages reçus sont regroupés
          par émetteur (plus une ligne dupliquée par bibliothèque partagée). La
          ligne porte le compte de l'émetteur + un MENU DÉROULANT listant ses
          bibliothèques réellement partagées (« all » → les 6) pour choisir
          laquelle consulter ; chaque entrée navigue vers /shared/:ownerId?lib=
          <scope> (la vue partagée ouvre directement sur cet onglet). */}
      <section className="card p-4">
        <h2 className="font-bold text-white">{t('sharedLibraries.receivedTitle')}</h2>

        {receivedByOwner.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">{t('sharedLibraries.noReceived')}</p>
        ) : (
          <ul className="mt-3 divide-y divide-night-700/50">
            {receivedByOwner.map(({ owner, scopes }) => {
              // Bibliothèques RÉELLEMENT partagées par cet émetteur, dans l'ordre
              // canonique d'affichage (onglets / badges).
              const scopeList = LIBRARY_SCOPES.filter((s) => scopes.has(s))
              const menuOpen = receivedMenu.openKey === owner.id
              return (
                <li key={owner.id} className="py-2.5">
                  <div className="flex items-center gap-3">
                    {/* Carte de l'émetteur cliquable (avatar + nom) : accès direct
                        à sa collection partagée (/shared/:ownerUserId), consultée
                        sous l'identité de l'utilisateur connecté (jamais celle de
                        l'émetteur). */}
                    <Link
                      to={`/shared/${owner.id}`}
                      className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-1 -mx-2 transition-colors hover:bg-night-700/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400/70"
                      title={t('sharedLibraries.openShared', { name: `${owner.firstName} ${owner.lastName}`.trim() })}
                    >
                      <Avatar user={owner} size={32} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold text-slate-100 hover:text-gold-200">
                          {owner.firstName} {owner.lastName}
                        </div>
                        <div className="text-xs text-slate-500">{owner.login}</div>
                      </div>
                    </Link>
                    {/* Compteur des bibliothèques partagées par cet émetteur. */}
                    <span className="hidden sm:inline shrink-0 badge bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      {t('sharedLibraries.librariesCount', { count: scopeList.length })}
                    </span>
                    {/* Déclencheur du menu déroulant des bibliothèques partagées.
                        `ref` posé uniquement sur la ligne dont le menu est ouvert :
                        ancre du menu PORTALÉ (position) + racine du clic extérieur. */}
                    <div className="relative inline-block shrink-0" ref={menuOpen ? receivedMenu.triggerRef : null}>
                      <button
                        type="button"
                        aria-haspopup="listbox"
                        aria-expanded={menuOpen}
                        aria-label={`${t('sharedLibraries.selectLibrary')} — ${owner.firstName} ${owner.lastName}`}
                        onClick={() => receivedMenu.toggle(owner.id)}
                        className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-sm text-emerald-200 transition-colors hover:bg-emerald-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-gold-400/70"
                      >
                        <span className="whitespace-nowrap">{t('sharedLibraries.selectLibrary')}</span>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                          className={`h-3.5 w-3.5 transition-transform ${menuOpen ? 'rotate-180' : ''}`}>
                          <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </button>

                      {/* Menu des bibliothèques partagées PORTALÉ dans <body> :
                          `fixed` + `z-[9999]` le sort de tout `overflow` et du
                          contexte d'empilement de la `.card` — il plane au-dessus
                          de la liste sans être coupé. Première entrée : accès
                          direct à la collection partagée (premier onglet) ; puis
                          une entrée par bibliothèque réellement partagée, qui
                          ouvre la vue partagée directement sur cet onglet
                          (?lib=<scope>). */}
                      {menuOpen && createPortal(
                        <ul
                          ref={receivedMenu.panelRef}
                          role="listbox"
                          aria-label={`${t('sharedLibraries.selectLibrary')} — ${owner.firstName} ${owner.lastName}`}
                          style={{ top: receivedMenu.pos.top, left: receivedMenu.pos.left }}
                          className="fixed z-[9999] w-64 rounded-lg border border-night-500 bg-night-800 py-1 shadow-xl shadow-black/50"
                        >
                          <li role="option">
                            <Link
                              to={`/shared/${owner.id}`}
                              onClick={() => receivedMenu.close()}
                              className="flex w-full items-center gap-2 px-3 py-2 text-sm font-semibold text-gold-200 hover:bg-night-700/60"
                            >
                              {t('sharedLibraries.openCollection')}
                            </Link>
                          </li>
                          <li className="my-1 border-t border-night-600/60" aria-hidden="true" />
                          {scopeList.map((scope) => (
                            <li key={scope} role="option">
                              <Link
                                to={`/shared/${owner.id}?lib=${scope}`}
                                onClick={() => receivedMenu.close()}
                                className="flex w-full items-center gap-2 px-3 py-1.5 text-sm text-slate-200 hover:bg-night-700/60"
                              >
                                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
                                {t(`sharedLibraries.scope_${scope}`)}
                              </Link>
                            </li>
                          ))}
                        </ul>,
                        document.body
                      )}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
