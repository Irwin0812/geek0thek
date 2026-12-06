/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

import { useTranslation } from 'react-i18next'

/**
 * Indicateur de qualité d'image (basse résolution / flou) + option
 * « Accentuer légèrement la netteté ».
 *
 * Affiché dans les formulaires d'ajout/édition dès qu'une image est analysée
 * (utils/imageQuality.js) et qu'un problème est détecté :
 *  - alerte NON-BLOQUANTE : l'utilisateur reste libre de valider l'import ;
 *  - case « Accentuer légèrement la netteté » : propose un sharpening doux
 *    côté serveur (sharp) — cochée par défaut quand un flou / faible détail
 *    est détecté, décochée si l'image est déjà nette.
 *
 * Aucun rendu si `analysis` est null ou si aucune anomalie n'est détectée
 * (image nette et bien dimensionnée -> pas de bruit visuel).
 *
 * @param {object} props
 * @param {object|null} props.analysis résultat d'analyzeImageFile()
 * @param {boolean} props.sharpen      état de l'option « accentuer la netteté »
 * @param {Function} props.onSharpenChange callback (checked: boolean) => void
 */
export default function ImageQualityNotice({ analysis, sharpen, onSharpenChange }) {
  const { t } = useTranslation()

  if (!analysis || !analysis.needsSharpen) return null

  const messages = []
  if (analysis.lowRes) {
    messages.push(t('imageQuality.lowRes', { width: analysis.width, height: analysis.height }))
  }
  if (analysis.blurry) {
    messages.push(t('imageQuality.blurry'))
  }

  return (
    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 space-y-1.5">
      <p className="text-[12px] leading-snug text-amber-300">
        {messages.join(' ')}
      </p>
      <label className="flex cursor-pointer items-center gap-2 text-[12px] text-slate-300 select-none">
        <input
          type="checkbox"
          className="h-4 w-4 accent-gold-500"
          checked={Boolean(sharpen)}
          onChange={(e) => onSharpenChange(e.target.checked)}
        />
        <span>{t('imageQuality.sharpenOption')}</span>
      </label>
      {/* Rappel NON-BLOQUANT : choisir une image de meilleure résolution si
          disponible (source externe, scan, …) — l'accentuation ne remplace
          pas les pixels manquants. */}
      <p className="text-[11px] leading-snug text-slate-400">
        {t('imageQuality.chooseBetter')}
      </p>
    </div>
  )
}
