/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { switchTheme } from './services/theme.js'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import App from './App.jsx'
import './i18n/i18n.js'
import './index.css'
/* ------------------------------------------------------------
   Thèmes visuels : les 6 palettes partagent le même index de
   variables CSS (cf. src/services/theme.js) ; l'ordre d'import est
   indifférent (sélecteurs [data-theme=…]) mais « dark » reste le
   point de référence des classes utilitaires (night-* / gold-*).
   ------------------------------------------------------------ */
import './themes/dark.css'
import './themes/library.css' // ex-« light » — thème « Médiathèque » (fond photo)
import './themes/vinyl.css'
import './themes/comic.css'
import './themes/comic-books.css' // thème « Comic Books » (photo bg_comics.jpg en fond)
import './themes/neon.css' // ex-« Pastel » — thème « Néon » (halos néon sur fond sombre)
/* SURVOL GLOW des tuiles « Derniers ajouts » : importé APRÈS tous les thèmes
   (règle non-couchée en fin de bundle — cf. recent-card-hover.css) pour que le
   contour/lueur accent du thème actif ne soit jamais masqué par une règle de
   thème ciblée sur .card[data-card]. */
import './recent-card-hover.css'

// Applique la préférence conservée (localStorage) AVANT le premier rendu :
// sans cet appel, l'attribut data-theme ne serait posé qu'après l'API
// /users/me (App.jsx) et une page colorée clignoterait « sombre ».
switchTheme()

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      {/* Filet de sécurité : une erreur de rendu non interceptée ne doit JAMAIS
          effondrer la page sur un écran vide — le boundary affiche un message
          explicite + rechargement (cf. ErrorBoundary.jsx). */}
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </BrowserRouter>
  </React.StrictMode>,
)
