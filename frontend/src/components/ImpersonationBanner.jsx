/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../services/api.js'
import MaskIcon from './MaskIcon.jsx'

/**
 * Bannière « Impersonation en cours » — affichée dans le header sticky,
 * juste au-dessus de la barre de navigation, UNIQUEMENT quand la session
 * courante porte la claim `impersonatedBy` (user.isImpersonating).
 *
 * Contenu : icône masque + texte « Vous incarnez <NOM DE LA CIBLE> » + bouton
 * « Quitter l'impersonation » qui appelle POST /api/admin/stop-impersonate,
 * puis applique le JWT normal renvoyé à la session (onQuit) : l'admin
 * retrouve immédiatement son identité et la bannière disparaît SANS F5
 * (setUser → re-rendu immédiat du contexte auth).
 *
 * IDENTITÉ AFFICHÉE — CORRECTION : la bannière affiche TOUJOURS le compte
 * IMPERSONATÉ (la cible active, ex. « Lenny Beauchamps ») et JAMAIS le nom de
 * l'administrateur qui a initié l'impersonation. `targetUser` est le profil du
 * compte courant (celui de la CIBLE — c'est lui que porte le JWT en cours),
 * tandis que `impersonatedBy` ({ id, login } de l'admin d'origine) sert UNIQUE-
 * MENT de garde d'affichage. Le libellé i18n « vous incarnez {{name}} » est
 * donc alimenté par le NOM COMPLET de la cible, jamais par impersonatedBy.login.
 *
 * Compatibilité thèmes : la bannière n'utilise QUE des variables CSS définies
 * par les 6 thèmes (var(--bg-elevated), var(--border-default),
 * var(--text-primary), var(--accent-strong), var(--accent-contrast)) — elle
 * se recolore donc automatiquement dans Geek0thek/dark, Médiathèque, Néon et
 * Record Shop/vinyle sans aucune règle dédiée.
 */
export default function ImpersonationBanner({ impersonatedBy, targetUser, onQuit }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)

  if (!impersonatedBy) return null

  // NOM DE LA CIBLE (compte impersonaté) : prénom + nom, repli sur le login si
  // les champs nom sont vides. C'est CETTE valeur — et JAMAIS impersonatedBy
  // (l'admin d'origine) — qui alimente le libellé « vous incarnez {{name}} ».
  // En l'absence de profil cible (état défensif, normalement impossible car la
  // bannière ne s'affiche que quand user.isImpersonating est vrai), on n'affiche
  // JAMAIS le nom de l'admin : repli sur une chaîne vide plutôt qu'un libellé
  // inversé.
  const targetName = targetUser
    ? `${targetUser.firstName || ''} ${targetUser.lastName || ''}`.trim() || targetUser.login || ''
    : ''

  const handleQuit = async () => {
    if (busy) return
    setBusy(true)
    try {
      // Renvoie { token, user } : JWT NORMAL pour l'admin d'origine.
      const { token, user: adminUser } = await api.admin.stopImpersonate()
      onQuit({ token, user: adminUser })
    } catch {
      // Échec (réseau / 403 admin supprimé…) : la session reste en cours
      // d'impersonation ; le bouton redevient cliquable pour réessayer.
      setBusy(false)
    }
  }

  return (
    <div
      className="w-full flex items-center justify-center gap-2 sm:gap-3 px-4 py-1.5 text-xs sm:text-sm font-semibold"
      style={{
        background: 'var(--bg-elevated)',
        borderBottom: '1px solid var(--border-default)',
        color: 'var(--text-primary)',
      }}
      role="status"
    >
      <MaskIcon size={16} className="shrink-0" />
      <span className="truncate">
        {t('impersonation.banner', { name: targetName })}
      </span>
      <button
        type="button"
        onClick={handleQuit}
        disabled={busy}
        className="shrink-0 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-bold transition disabled:opacity-60"
        style={{
          background: 'var(--accent-strong)',
          color: 'var(--accent-contrast)',
        }}
      >
        <MaskIcon size={13} />
        {busy ? t('impersonation.quitting') : t('impersonation.quit')}
      </button>
    </div>
  )
}
