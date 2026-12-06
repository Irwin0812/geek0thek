/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Search } from 'lucide-react'
import { api } from '../services/api.js'
import Avatar from './Avatar.jsx'
import MaskIcon from './MaskIcon.jsx'

/**
 * Boîte de dialogue « Incarner un utilisateur » (menu déroulant de l'avatar,
 * admin uniquement) : liste TOUS les comptes (GET /api/users — déjà bornée
 * requireAdmin côté backend) avec recherche par IDENTIFIANT (login) ou
 * E-MAIL. Un clic sur un compte démarre l'impersonation :
 * POST /api/admin/impersonate/:userId renvoie { token, user } (JWT pour la
 * cible + claim `impersonatedBy`, profil de la cible enrichi des drapeaux
 * `isImpersonating` / `impersonatedBy`) — onImpersonate applique ce jeton à
 * la session React : la bannière « Impersonation en cours » + bouton
 * « Quitter l'impersonation » s'affichent IMMÉDIATEMENT (sans F5) et les
 * collections de la cible se rechargent.
 *
 * Le compte courant (l'admin qui ouvre la modale) est exclu de la liste :
 * s'incarner soi-même n'a aucun sens. Les comptes désactivés restent listés
 * mais sont désactivés (le backend refuserait avec un 409 explicite). De même
 * les comptes qui n'ont PAS ENCORE changé leur mot de passe par défaut
 * (mustChangePassword = TRUE — statut « Inscrit ») : le backend refuse avec un
 * 403 explicite (code 'impersonate-forbidden-default-password') car
 * l'impersonation contournerait l'onboarding forcé.
 *
 * `initialUser` (optionnel) : compte pré-sélectionné — la recherche est
 * pré-remplie sur son login pour le faire remonter en tête de liste (bouton
 * « Incarner » de la page « Gestion des utilisateurs »).
 */
export default function ImpersonateModal({ open, onClose, onImpersonate, currentUserId, initialUser = null }) {
  const { t } = useTranslation()
  const [users, setUsers] = useState(null) // null = chargement en cours
  const [filter, setFilter] = useState('')
  const [busyId, setBusyId] = useState(null)
  const [error, setError] = useState(null)

  // Recharge la liste à chaque ouverture (les comptes peuvent avoir changé).
  // `initialUser` : la recherche est pré-remplie sur le login du compte
  // pré-sélectionné pour le faire remonter en tête de liste.
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setFilter(initialUser ? String(initialUser.login || '') : '')
    setError(null)
    setBusyId(null)
    api.users
      .list()
      .then(({ users: list }) => {
        if (!cancelled) setUsers(list || [])
      })
      .catch(() => {
        if (!cancelled) setUsers([])
      })
    return () => {
      cancelled = true
    }
  }, [open, initialUser])

  // Recherche par login OU e-mail (insensible à la casse, accents inclus).
  // Le compte courant (l'admin qui ouvre la modale) est EXCLU : s'incarner
  // soi-même n'a aucun sens.
  const filtered = useMemo(() => {
    if (!users) return []
    const q = filter.trim().toLowerCase()
    return users.filter(
      (u) =>
        u.id !== currentUserId &&
        (!q ||
          String(u.login || '').toLowerCase().includes(q) ||
          String(u.email || '').toLowerCase().includes(q))
    )
  }, [users, filter, currentUserId])

  if (!open) return null

  const handlePick = async (target) => {
    if (busyId !== null) return
    setBusyId(target.id)
    setError(null)
    try {
      // Renvoie { token, user } : JWT pour la CIBLE (claim impersonatedBy).
      const { token, user: targetUser } = await api.admin.impersonate(target.id)
      onImpersonate({ token, user: targetUser })
    } catch (err) {
      setError(err.message || 'Erreur')
      setBusyId(null)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center p-4 bg-night-950/80 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && busyId === null) onClose()
      }}
    >
      {/* Panneau 100 % OPAQUE : fond plein sans transparence (var(--impersonate-modal-bg),
          défini opaque dans les 6 thèmes) — le backdrop sombre ci-dessus isole le contenu. */}
      <div className="card impersonate-modal !bg-[var(--impersonate-modal-bg)] w-full max-w-xl p-6 shadow-2xl shadow-black/50 flex flex-col max-h-[90vh]">
        {/* En-tête : icône masque + titre. */}
        <div className="flex items-start justify-between gap-4 mb-4">
          <div>
            <h2 className="text-lg font-extrabold text-slate-100 flex items-center gap-2">
              <MaskIcon size={20} className="text-gold-300" />
              {t('impersonation.title')}
            </h2>
            <p className="mt-1 text-xs text-slate-400">{t('impersonation.subtitle')}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busyId !== null}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-night-700/60 hover:text-white disabled:opacity-50"
            aria-label={t('common.close')}
          >
            ✕
          </button>
        </div>

        {/* Recherche par identifiant (login) ou e-mail. */}
        <div className="relative mb-3">
          <Search size={15} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t('impersonation.searchPlaceholder')}
            className="w-full rounded-lg border border-night-600 bg-night-800/70 py-2 pl-9 pr-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-gold-500/60 focus:outline-none"
            autoFocus
          />
        </div>

        {/* Erreur éventuelle (compte désactivé, réseau…). */}
        {error && (
          <p className="mb-3 text-sm text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
            {error}
          </p>
        )}

        {/* Liste des comptes (scrollable). */}
        <div className="flex-1 overflow-y-auto rounded-lg border border-night-700/70 max-h-[50vh]">
          {users === null ? (
            <p className="px-4 py-6 text-center text-sm text-slate-400">{t('common.loading')}</p>
          ) : filtered.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-slate-400">{t('impersonation.noResults')}</p>
          ) : (
            <ul className="divide-y divide-night-700/70">
              {filtered.map((u) => {
                // Mot de passe par défaut non changé (mustChangePassword = TRUE,
                // statut « Inscrit ») : le backend refuse avec un 403 explicite
                // (code 'impersonate-forbidden-default-password') — la ligne est
                // désactivée avec un tooltip explicatif au survol.
                const blockedDefaultPassword = Boolean(u.mustChangePassword)
                const disabled = busyId !== null || !u.isActive || blockedDefaultPassword
                return (
                  <li key={u.id}>
                    <button
                      type="button"
                      onClick={() => handlePick(u)}
                      disabled={disabled}
                      title={blockedDefaultPassword ? t('impersonation.defaultPasswordBlocked') : undefined}
                      className={`flex w-full items-center gap-3 px-3 py-2.5 text-left transition ${
                        u.isActive && !blockedDefaultPassword ? 'hover:bg-night-700/60' : 'opacity-50 cursor-not-allowed'
                      } disabled:cursor-not-allowed`}
                    >
                      <Avatar user={u} size={34} />
                      <span className="min-w-0 flex-1 leading-tight">
                        <span className="block truncate text-sm font-semibold text-slate-100">
                          {u.firstName} {u.lastName}
                        </span>
                        <span className="block truncate text-xs text-slate-400">
                          {u.login} · {u.email}
                        </span>
                      </span>
                      {/* Badge de rôle (admin / membre). */}
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                          u.role === 'admin'
                            ? 'border-gold-500/50 bg-gold-500/10 text-gold-300'
                            : 'border-slate-600 bg-night-700/60 text-slate-300'
                        }`}
                      >
                        {u.role === 'admin' ? t('navbar.roleAdmin') : t('navbar.roleUser')}
                      </span>
                      {busyId === u.id && (
                        <span className="shrink-0 text-[10px] font-medium text-gold-300">
                          {t('impersonation.launching')}
                        </span>
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
