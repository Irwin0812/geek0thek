/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
/**
 * Icône « masque de théâtre » (impersonation) — SVG inline, trait 1.75 et
 * currentColor comme le reste des icônes du menu (cf. icons.jsx). Utilisée
 * dans : l'entrée du menu utilisateur « Incarner un utilisateur », la modale
 * de choix du compte et la bannière d'impersonation en cours.
 */
export default function MaskIcon({ size = 16, className }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {/* Corps du masque : front arrondi, joues qui se resserrent vers le menton. */}
      <path d="M5 4c0 0 0 9 2.5 12C9.5 18.5 12 19 12 19s2.5-.5 4.5-3C19 13 19 4 19 4c-3-1.2-5.2-1.7-7-1.7S8 2.8 5 4Z" />
      {/* Yeux (arcs souriants). */}
      <path d="M8.2 9.2c.6-.6 1.9-.6 2.5 0" />
      <path d="M13.3 9.2c.6-.6 1.9-.6 2.5 0" />
      {/* Sourire. */}
      <path d="M8.5 13c1.1 1.6 2.3 2.2 3.5 2.2s2.4-.6 3.5-2.2" />
    </svg>
  )
}
