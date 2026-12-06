/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

/**
 * SÉPARATEUR DESIGN DU DASHBOARD — ligne horizontale fine, discrète et
 * élégante, 100 % thème-aware (Geek0thek / Médiathèque / Néon / Disquaire /
 * BD / Comic Books) :
 *   - deux demi-lignes en dégradé FONDU aux extrémités
 *     (transparent → accent du thème → transparent), portées par les
 *     variables CSS du thème actif (--accent-strong) via color-mix ;
 *   - un micro-losange centré (repère minimaliste, bordure accent + fond
 *     accent-soft très léger) qui marque la transition sans alourdir la page.
 *
 * Usage :
 *   - entre les tuiles du dashboard et le bloc « Derniers ajouts » ;
 *   - entre chaque section de bibliothèque de « Derniers ajouts » — dans la
 *     grille lg:grid-cols-4, passer `className="lg:col-span-full"` pour que le
 *     séparateur occupe une rangée pleine largeur (jamais une cellule orpheline).
 *
 * Élément décoratif : aria-hidden, aucune interaction.
 */
export default function DashboardDivider({ className = '' }) {
  // Dégradé fondu : transparent à l'extrémité extérieure → accent du thème
  // (60 % via color-mix) vers le centre. `dir` = 'to right' (demi-ligne
  // gauche) ou 'to left' (demi-ligne droite).
  const lineStyle = (dir) => ({
    background: `linear-gradient(${dir}, transparent, color-mix(in srgb, var(--accent-strong) 60%, transparent))`,
  })
  return (
    <div aria-hidden="true" className={`flex items-center gap-3 ${className}`}>
      {/* Demi-ligne gauche : fondue depuis la gauche (transparent → accent). */}
      <span className="h-px flex-1" style={lineStyle('to right')} />
      {/* Micro-losange central : repère minimaliste de transition. */}
      <span
        className="h-1.5 w-1.5 shrink-0 rotate-45 border"
        style={{
          borderColor: 'color-mix(in srgb, var(--accent-strong) 70%, transparent)',
          backgroundColor: 'color-mix(in srgb, var(--accent-soft) 20%, transparent)',
        }}
      />
      {/* Demi-ligne droite : fondue vers la droite (accent → transparent). */}
      <span className="h-px flex-1" style={lineStyle('to left')} />
    </div>
  )
}
