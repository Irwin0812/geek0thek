/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { Component } from 'react'
import { useTranslation } from 'react-i18next'

/**
 * Filet de sécurité global contre les erreurs de RENDU non interceptées.
 *
 * Sans ce composant, une exception levée pendant le rendu d'UN seul sous-
 * composant (ex. une prop inattendue dans une carte de collection partagée)
 * démonte l'ENTIERE racine React : la page s'effondre sur un écran VIDE
 * (le « flash » puis page blanche observé sur les collections partagées).
 *
 * L'ErrorBoundary intercepte l'erreur AVANT qu'elle ne remonte jusqu'à la
 * racine et affiche à la place un message explicite + un bouton de
 * rechargement. Le reste de l'application (navigation, bannière…) reste
 * utilisable ; seul l'arbre sous le boundary est remplacé.
 *
 * `componentDidCatch` journalise l'erreur en console pour diagnostic sans
 * exposer de détails techniques à l'utilisateur.
 */

/** Petit hook local : un ErrorBoundary est une classe (obligatoire pour
 *  componentDidCatch) mais peut tout de même consommer la traduction via ce
 *  composant fonctionnel enfant. */
function BoundaryMessage() {
  const { t } = useTranslation()
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-6 text-center">
      <h1 className="text-xl font-bold text-white">{t('errorBoundary.title')}</h1>
      <p className="max-w-md text-sm text-slate-300">{t('errorBoundary.message')}</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="mt-2 rounded-lg border border-white/15 bg-white/5 px-4 py-2 text-sm font-semibold text-white transition hover:bg-white/10"
      >
        {t('errorBoundary.reload')}
      </button>
    </div>
  )
}

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { hasError: false }
  }

  static getDerivedStateFromError() {
    // Passe en mode « erreur » : le rendu bascule sur BoundaryMessage.
    return { hasError: true }
  }

  componentDidCatch(error, info) {
    // Diagnostic côté console uniquement (jamais exposé à l'utilisateur).
    console.error('[ErrorBoundary] Erreur de rendu interceptée :', error, info?.componentStack)
  }

  render() {
    if (this.state.hasError) {
      return <BoundaryMessage />
    }
    return this.props.children
  }
}
