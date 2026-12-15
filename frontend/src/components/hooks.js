/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { getAppliedTheme } from '../services/theme.js'

/**
 * Thème appliqué RÉACTIF : suit l'attribut data-theme de <html> via un
 * MutationObserver — le composant se re-rend INSTANTANÉMENT à chaque
 * changement de thème (sans attendre un F5 ni une navigation).
 * Remplace les lectures statiques `getAppliedTheme()` qui figent la valeur
 * au premier rendu et ne se mettent à jour qu'au prochain montage.
 */
export function useAppliedTheme() {
  const [theme, setTheme] = useState(() => getAppliedTheme())

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setTheme(getAppliedTheme())
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    return () => observer.disconnect()
  }, [])

  return theme
}

/**
 * Ferme au clic à l'extérieur / touche Échap.
 * Retourne une ref à poser sur le conteneur du panneau (bouton déclencheur inclus).
 * Pour la fermeture au RETRAIT DE LA SOURIS (survol), préférer `useHoverClose`.
 */
export function useDismiss(open, onClose) {
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const onPointer = (e) => {
      if (ref.current && !ref.current.contains(e.target)) onClose()
    }
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])
  return ref
}

/**
 * Fermeture au SURVOL « stable » d'un menu déroulant (état React + délai) :
 * remplace les `onMouseLeave` instantanés qui fermaient le menu dès le premier
 * faux mouvement de la souris (et ce que l'absence totale de fermeture au survol
 * laissait bloqué ouvert en attendant un clic extérieur).
 *
 * À brancher sur le CONTEUR englobant bouton déclencheur + panneau (+
 * sous-menus) :
 *   <div ref={ref} onMouseEnter={hover.onMouseEnter} onMouseLeave={hover.onMouseLeave}>
 *
 *  - Délai avant fermeture (par défaut 200 ms) : le trajet de la souris ENTRE le
 *    bouton et le panneau (le petit espace `mt-1.5`) ne déclenche plus rien, et
 *    même un départ réel n'a d'effet qu'après ce délai → fermeture « fluide ».
 *  - Toute ré-entrée dans la zone (bouton OU panneau) ANNULE le délai en cours :
 *    aucun clignotement open/close quand la souris frôle la bordure.
 *  - À combiner avec une zone de survol CONTINUE : le panneau comble sa marge
 *    `mt-1.5` par un fond transparent (`before:-top-1.5 before:h-1.5 ...`) pour
 *    que le passage bouton → panneau reste géométriquement DANS la zone.
 *  - Curseur véritablement sorti de la zone (bouton + panneau) → fermeture
 *    garantie après le délai : plus de menu « collé ouvert ».
 *  - Le clic extérieur / la touche Échap restent du ressort de `useDismiss`.
 */
export function useHoverClose(onClose, delay = 200) {
  const timer = useRef(null)

  const cancel = () => {
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
  }

  // Nettoyage au démontage : un délai en attente ne doit jamais exécuter onClose
  // après la disparition du composant.
  useEffect(() => () => cancel(), [])

  const onMouseEnter = () => cancel()
  const onMouseLeave = () => {
    cancel() // une seule fermeture différée à la fois (pas de cumul)
    timer.current = setTimeout(() => {
      timer.current = null
      onClose()
    }, delay)
  }

  return { onMouseEnter, onMouseLeave }
}

/**
 * Menu déroulant PORTALÉ dans <body> (position: fixed + z-[9999]) : sort le
 * panneau de TOUS les contextes d'empilement (ex. `backdrop-blur` des `.card`)
 * ET de tout `overflow` (hidden/clip/auto) des conteneurs parents — il plane
 * au-dessus du contenu sans être coupé, et son ouverture / sa sélection ne
 * modifient pas le layout des lignes environnantes.
 *
 * La position est recalculée à l'ouverture (useLayoutEffect, avant la peinture)
 * puis à chaque scroll (capture : aussi les conteneurs imbriqués) / resize pour
 * rester collée au bouton déclencheur ; repli vers le haut si le bas de l'écran
 * est trop proche, bornes aux marges du viewport.
 *
 * Fermeture : clic extérieur (testé contre DEUX racines — le bouton déclencheur
 * ET le panneau) ou touche Échap.
 *
 * Usage :
 *   const menu = usePortalMenu()
 *   <div ref={menu.openKey === id ? menu.triggerRef : null}>
 *     <button onClick={() => menu.toggle(id)} aria-expanded={menu.openKey === id}>…</button>
 *     {menu.openKey === id && createPortal(
 *       <ul ref={menu.panelRef} style={{ top: menu.pos.top, left: menu.pos.left }}
 *           className="fixed z-[9999] …">…</ul>,
 *       document.body
 *     )}
 *   </div>
 *
 * `openKey` identifie la ligne dont le menu est ouvert (au plus un à la fois).
 */
export function usePortalMenu(panelWidth = 224) {
  const [openKey, setOpenKey] = useState(null)
  // triggerRef : conteneur du bouton de la ligne dont le menu est ouvert —
  //              ancre de position + racine du test de « clic extérieur ».
  const triggerRef = useRef(null)
  // panelRef   : racine du menu PORTALÉ dans <body> (2e racine du test de
  //              clic extérieur).
  const panelRef = useRef(null)
  // Position viewport (px) du menu.
  const [pos, setPos] = useState({ top: 0, left: 0 })

  /** Recalcule la position à partir du rectangle du bouton : aligné à gauche
      sous le bouton (équivalent `left-0 mt-1`), replié vers le haut si le bas
      de l'écran est trop proche, borné aux marges du viewport. */
  const computePos = () => {
    const btn = triggerRef.current
    if (!btn) return
    const r = btn.getBoundingClientRect()
    const panel = panelRef.current
    const w = panel ? panel.offsetWidth : panelWidth
    const h = panel ? panel.offsetHeight : 0
    const gap = 4 // équivalent de l'ancien `mt-1`
    const margin = 12
    let left = r.left
    if (left < margin) left = margin
    const maxLeft = window.innerWidth - w - margin
    if (left > maxLeft) left = Math.max(margin, maxLeft)
    let top = r.bottom + gap
    if (h && top + h > window.innerHeight - margin) {
      top = Math.max(margin, r.top - h - gap)
    }
    setPos({ top, left })
  }

  // Recalcule dès que le menu est monté dans le DOM (portail), puis suit le
  // scroll (capture : aussi les conteneurs imbriqués) et le resize.
  useLayoutEffect(() => {
    if (!openKey) return
    computePos()
    const onReflow = () => computePos()
    window.addEventListener('scroll', onReflow, true)
    window.addEventListener('resize', onReflow)
    return () => {
      window.removeEventListener('scroll', onReflow, true)
      window.removeEventListener('resize', onReflow)
    }
  }, [openKey])

  // Fermeture au clic extérieur / touche Échap. Le menu étant PORTALÉ dans
  // <body>, le « clic extérieur » est testé contre DEUX racines : le bouton
  // déclencheur (triggerRef) ET le menu (panelRef).
  useEffect(() => {
    if (!openKey) return
    const onPointer = (e) => {
      const inTrigger = triggerRef.current && triggerRef.current.contains(e.target)
      const inPanel = panelRef.current && panelRef.current.contains(e.target)
      if (!inTrigger && !inPanel) setOpenKey(null)
    }
    const onKey = (e) => {
      if (e.key === 'Escape') setOpenKey(null)
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [openKey])

  const open = (key) => setOpenKey(key)
  const close = () => setOpenKey(null)
  const toggle = (key) => setOpenKey((k) => (k === key ? null : key))

  return { openKey, open, close, toggle, triggerRef, panelRef, pos }
}
