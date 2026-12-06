/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useTranslation } from 'react-i18next'

/**
 * REPLI « sans image » des tuiles du Dashboard (mockup) : icône de la
 * CATÉGORIE centrée dans un chip encadré (accent du thème actif) + libellé
 * court « No cover » traduit (clé i18n passée en prop — ex. gameForm.noCover,
 * bookForm.noCover, tabletopForm.noCover). Remplace la lettrine d'origine
 * UNIQUEMENT sur le Dashboard (`showAddedDate`) ; les grilles de collections
 * conservent leur FallbackCover à lettrine (comportement inchangé).
 *
 *  - `icon`     : élément Lucide de la catégorie (Gamepad2 / Library / Dices…)
 *  - `labelKey` : clé i18n du libellé « No cover » (6 langues, clés existantes)
 */
export function CategoryFallback({ icon, labelKey }) {
  const { t } = useTranslation()
  return (
    <div className="grid h-full w-full place-items-center bg-gradient-to-br from-night-800 to-night-900">
      <div className="flex flex-col items-center justify-center gap-2 p-4 text-center">
        {/* Chip icône : bordure + fond discrets (variables du thème), icône en
            accent du thème actif (couleur uniquement, jamais de police). */}
        <span
          className="grid h-12 w-12 place-items-center rounded-2xl border"
          style={{
            borderColor: 'color-mix(in srgb, var(--text-muted) 25%, transparent)',
            backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 60%, transparent)',
            color: 'var(--accent-soft)',
          }}
        >
          {icon}
        </span>
        <span className="text-[10px] font-medium" style={{ color: 'var(--text-muted)' }}>
          {t(labelKey)}
        </span>
      </div>
    </div>
  )
}

export default CategoryFallback
