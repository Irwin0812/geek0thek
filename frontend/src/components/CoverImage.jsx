/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useEffect, useState } from 'react'

/**
 * <img> de couverture avec repli PROPRE.
 *
 * Si le chargement échoue (fichier absent du volume, proxy d'image indisponible,
 * URL distante morte), l'image est retirée du DOM via un ÉTAT REACT — jamais par
 * un style inline « visibility: hidden » qui survivait à un re-rendu avec une
 * nouvelle source (l'ancienne image restait masquée même après correction).
 *
 * Le composant parent décide alors de son propre placeholder : la lettrine
 * d'initiale n'est affichée QUE si AUCUNE image n'existe — une image EXISTANTE
 * (URL valide en base) ne retombe jamais sur une lettrine.
 */
export default function CoverImage({ src, alt = '', className = '', ...rest }) {
  const [failed, setFailed] = useState(false)
  // Nouvelle source (re-rendu, conversion de grille terminée…) : on réessaie.
  useEffect(() => {
    setFailed(false)
  }, [src])
  if (!src || failed) return null
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      className={className}
      onError={() => setFailed(true)}
      {...rest}
    />
  )
}
