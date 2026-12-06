/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'
import { CheckIcon } from './icons.jsx'
import { useDismiss } from './hooks.js'

/**
 * MENU DÉROULANT SAISSISSABLE « NOM DU DOSSIER PARENT » (regroupement parent /
 * enfant — bloc REGROUPEMENT des formulaires d'ajout / modification) :
 *  - champ texte LIBRE : on peut choisir une option existante dans la liste OU
 *    saisir un nouveau nom librement (la saisie manuelle reste toujours
 *    possible — le menu ne bloque jamais l'édition ultérieure) ;
 *  - la liste (`options`) est CLOISONNÉE par bibliothèque (et par type /
 *    catégorie au sein d'une bibliothèque si applicable) : elle est fournie
 *    par le parent depuis l'endpoint /suggestions de SA bibliothèque — un
 *    dossier parent enregistré dans « Mes Films / Séries » ne doit JAMAIS
 *    apparaître dans « Mes JDR / Plateau », « Mes Jeux Vidéo » ou « Mes Livres
 *    / Magazines » ;
 *  - après ENREGISTREMENT / IMPORT validé avec « Suite… » = OUI, le parent
 *    ajoute immédiatement le nom saisi à `options` (sans doublon, tri propre)
 *    : il est alors directement sélectionnable sans avoir à le retaper. La
 *    persistance entre rechargements / prochains ajouts est portée par la base
 *    (colonne parent_name de la bibliothèque — le nom est stocké sur l'élément
 *    enregistré, donc remis dans la liste au prochain chargement).
 *
 * Même allure que les menus adossés aux champs texte d'AddVinyl (panneau
 * sombre sous le champ, fermeture au clic extérieur / Échap via useDismiss).
 */
export default function ParentFolderCombobox({ value, onChange, options = [], placeholder = '' }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const menuRef = useDismiss(open, () => setOpen(false))

  return (
    <div ref={menuRef} className="relative">
      <input
        className="input pr-9"
        value={value}
        onChange={(e) => {
          onChange(e.target.value)
          if (open) setOpen(false)
        }}
        placeholder={placeholder}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={t('common.parentFolderMenu')}
        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronDown className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ul
          role="listbox"
          tabIndex={-1}
          onBlur={(e) => {
            if (menuRef.current && !menuRef.current.contains(e.relatedTarget)) {
              setOpen(false)
            }
          }}
          className="absolute left-0 right-0 z-20 mt-1 max-h-64 overflow-y-auto rounded-lg border border-night-500 bg-night-800 py-1 shadow-xl shadow-black/50"
        >
          {options.length === 0 ? (
            <li className="px-3 py-1.5 text-sm text-slate-500">{t('common.noExistingValues')}</li>
          ) : (
            options.map((name) => (
              <li key={name} role="option" aria-selected={value === name}>
                <button
                  type="button"
                  onClick={() => {
                    onChange(name)
                    setOpen(false)
                  }}
                  className={`flex w-full items-center gap-2 px-3 py-1.5 text-sm transition ${
                    value === name ? 'bg-gold-500/15 text-gold-300' : 'text-slate-300 hover:bg-night-700/60'
                  }`}
                >
                  <span className="flex-1 truncate text-left">{name}</span>
                  {value === name && <CheckIcon size={14} className="shrink-0 text-gold-400" />}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  )
}
