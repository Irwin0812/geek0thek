/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { api, clearImpersonationTracking, clearSession, getToken, jwtClaims, purgeAdminSessionBackup, restoreAdminSessionBackup, saveAdminSessionBackup, saveSession, startImpersonationTracking, stopImpersonationTracking } from './services/api.js'
import Navbar from './components/Navbar.jsx'
import ImpersonationBanner from './components/ImpersonationBanner.jsx'
import ProtectedRoute from './components/ProtectedRoute.jsx'
import Login from './pages/Login.jsx'
import Onboarding from './pages/Onboarding.jsx'
import ForgotPassword from './pages/ForgotPassword.jsx'
import ResetPassword from './pages/ResetPassword.jsx'
import Dashboard from './pages/Dashboard.jsx'
import Collection from './pages/Collection.jsx'
import AddVinyl from './pages/AddVinyl.jsx'
import AdminUsers from './pages/AdminUsers.jsx'
import ComicCollection from './pages/ComicCollection.jsx'
import AddComic from './pages/AddComic.jsx'
import Games from './pages/Games.jsx'
import AddGame from './pages/AddGame.jsx'
import BooksCollection from './pages/BooksCollection.jsx'
import AddBook from './pages/AddBook.jsx'
import Tabletop from './pages/Tabletop.jsx'
import AddTabletop from './pages/AddTabletop.jsx'
import MoviesCollection from './pages/MoviesCollection.jsx'
import AddMovie from './pages/AddMovie.jsx'
import Profile from './pages/Profile.jsx'
import SharedLibraries from './pages/SharedLibraries.jsx'
import SharedCollection from './pages/SharedCollection.jsx'
import { DisplayProvider } from './services/display.jsx'
import { clearThemePreference, switchTheme } from './services/theme.js'
import Footer from './components/Footer.jsx'
import TopButton from './components/TopButton.jsx'
import UpdateButton from './components/UpdateButton.jsx'

const AuthContext = createContext(null)
export const useAuth = () => useContext(AuthContext)

export default function App() {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(Boolean(getToken()))
  const location = useLocation()

  // RETOUR AUTOMATIQUE EN HAUT DE PAGE : à CHAQUE changement de route
  // (navigation Navbar / liens internes / clic sur les tuiles « À venir » /
  // retour Dashboard / retour vers l'avant-arrière du navigateur), la page se
  // réinitialise et défle TOUT EN HAUT, en flux doux :
  //   window.scrollTo({ top: 0, behavior: 'smooth' })
  // (les pages qui ne remplissent pas un écran restent trivialement au
  // sommet ; les pages collections défilent longuement → la réinitialisation
  // y est indispensable). Un seul cas d'exclusion : une URL portant un
  // ancre (#id) qui désigne un élément réellement présent s'y repositionne,
  // conformément au comportement standard des ancres. Exécuté dès que le
  // nouvel emplacement est résolu (avant le rendu complet de la page cible).
  useEffect(() => {
    const { hash } = location
    if (hash && document.getElementById(hash.slice(1))) {
      requestAnimationFrame(() => {
        document.querySelector(hash)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      })
      return
    }
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [location])

  useEffect(() => {
    async function bootstrap() {
      if (!getToken()) {
        setLoading(false)
        return
      }
      try {
        const { user: current } = await api.users.me()
        // FERMETURE AUTOMATIQUE DE L'IMPERSONATION : si le JWT local porte la
        // claim `impersonatedBy` mais que /users/me renvoie un profil SANS
        // isImpersonating, c'est que l'impersonation a été levée côté serveur
        // (fermeture d'onglet / navigateur — beacon POST /stop-impersonate/end)
        // : on purge le JWT d'impersonation resté en localStorage. Le compte
        // renvoyé est alors celui de l'ADMIN d'origine : on redirige vers
        // /login (le prochain login restaurera la session admin normale).
        const jwtImpersonating = Boolean(jwtClaims(getToken())?.impersonatedBy)
        if (jwtImpersonating && !current.isImpersonating) {
          // L'impersonation a été levée côté serveur (fermeture d'onglet /
          // navigateur — beacon + fenêtre de grâce, ou expiration du lease
          // après un crash) : on purge le JWT ET le registre multi-onglets
          // local — le beacon de fermeture ne doit plus partir pour une
          // impersonation terminée.
          clearImpersonationTracking()
          // RESTAURATION AUTOMATIQUE DE LA SESSION ADMIN D'ORIGINE : si la
          // sauvegarde posée au démarrage de l'impersonation est encore valide
          // (TTL court + JWT non expiré), on restaure la session admin SANS
          // re-login, puis on supprime la sauvegarde temporaire. Sinon :
          // retour à /login comme avant.
          const backup = restoreAdminSessionBackup()
          // Garde : le profil renvoyé par /users/me DOIT être celui de l'admin
          // d'origine (le backend renvoie le profil de l'admin quand
          // l'impersonation est levée) — jamais la restauration sous une autre
          // identité.
          if (backup && backup.user.id === current.id) {
            saveSession({ token: backup.token, user: current })
            purgeAdminSessionBackup()
            switchTheme(current.theme)
            setUser(current)
            setLoading(false)
            return
          }
          clearSession()
          setLoading(false)
          window.location.assign('/login')
          return
        }
        // Thème enregistré dans le profil : appliqué immédiatement (avant la
        // première mise à jour du contexte de session) pour éviter un retour
        // aux couleurs de l'ancienne session pendant le chargement des pages.
        switchTheme(current.theme)
        saveSession({ token: getToken(), user: current })
        setUser(current)
        // IMPERSONATION ACTIVE : démarrage du suivi MULTI-ONGLETS (registre
        // localStorage partagé entre onglets de la même origine +
        // BroadcastChannel + heartbeat/lease backend). F5 : le même tabId
        // ré-enregistre sa présence — l'impersonation RESTE ACTIVE. Nouvel
        // onglet : il détecte l'impersonation et prend la main (takeover) —
        // l'impersonation RESTE ACTIVE. Fermeture réelle : beacon + fenêtre de
        // grâce serveur. Cf. services/impersonationTabs.js.
        if (current.isImpersonating) {
          startImpersonationTracking(getToken())
        }
      } catch {
        // session invalide -> déjà purgée par le service api
      } finally {
        setLoading(false)
      }
    }
    bootstrap()

    // FERMETURE AUTOMATIQUE DE L'IMPERSONATION À LA FERMETURE DU SEUL / DERNIER
    // ONGLET DE CETTE ORIGINE : `pagehide` avec persisted=false (+ repli
    // beforeunload) = l'onglet disparaît VRAIMENT (fermeture d'onglet ou du
    // navigateur). On ne tente PAS de détecter un F5 côté client avant
    // pagehide : le beacon part TOUJOURS (last=true) et c'est la fenêtre de
    // grâce serveur (ending_at = 3 s) qui absorbe le refresh — le document
    // rechargé ré-enregistre immédiatement son tabId et son heartbeat/takeover
    // annule la fermeture en attente. Les navigations internes (React Router)
    // et l'ouverture d'un lien dans un nouvel onglet n'émettent pas non plus ce
    // signal. Cf. stopImpersonationTracking dans services/impersonationTabs.js.
    const onPageHide = (event) => {
      if (!event.persisted && document.visibilityState === 'hidden') {
        stopImpersonationTracking()
      }
    }
    const onBeforeUnload = () => {
      stopImpersonationTracking()
    }
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [])

  const auth = useMemo(
    () => ({
      user,
      isAdmin: Boolean(user && user.role === 'admin'),
      // COMPTES INVITÉS (guest_readonly) : lecture seule des collections qui
      // leur sont partagées — aucune création / édition / export / import.
      // Le Navbar et les pages s'appuient sur ce drapeau pour masquer tous
      // les éléments de mutation ; le backend renvoie 403 en dernier recours.
      isGuest: Boolean(user && user.role === 'guest_readonly'),
      // Sécurité à la première connexion : le compte doit-il passer par
      // l'onboarding forcé (nouveau mot de passe + pseudo personnalisable) ?
      mustChangePassword: Boolean(user && user.mustChangePassword),
      login: async (payload) => {
        const { token, user: logged } = await api.login(payload)
        // Thème enregistré dans le profil du compte qui se connecte :
        // appliqué immédiatement (le theme.js retient aussi localStorage).
        switchTheme(logged.theme)
        saveSession({ token, user: logged })
        setUser(logged)
        return logged
      },
      // 2FA (Google Authenticator / TOTP) : la page de connexion appelle
      // elle-même api.login / api.verifyTotp (deux étapes) puis finalise la
      // session ICI avec le JWT obtenu — même logique que login() ci-dessus.
      completeLogin: (token, logged) => {
        switchTheme(logged.theme)
        saveSession({ token, user: logged })
        setUser(logged)
        return logged
      },
      // Onboarding validé : la session est renouvelée avec le NOUVEAU jeton
      // renvoyé par l'API (le drapeau must_change_password est remis à FALSE
      // côté base) et le profil mis à jour (nouveau login éventuel).
      completeOnboarding: ({ token: newToken, user: onboarded }) => {
        saveSession({ token: newToken || getToken(), user: onboarded })
        switchTheme(onboarded.theme)
        setUser(onboarded)
        return onboarded
      },
      // IMPERSONATION (admin uniquement) : démarre l'incarnation d'un compte.
      // Le backend a renvoyé { token, user } — le JWT porte la claim
      // `impersonatedBy` (l'admin d'origine) et sub = id de la CIBLE ; le
      // profil renvoyé est celui de la cible ENRICHIE des drapeaux
      // `isImpersonating: true` + `impersonatedBy` (même forme que /users/me).
      // On applique ce jeton à la session + le profil de la cible : la bannière
      // « Impersonation en cours » + bouton « Quitter » s'affichent IMMÉDIATEMENT
      // (setUser → re-rendu du contexte, sans F5 ni rechargement), et les pages
      // se remontent (le key du <main> inclut user.id, cf. plus bas) pour
      // recharger les collections de la cible. Le thème de la cible s'applique
      // aussi (fidélité de l'expérience — même logique que login()).
      impersonate: ({ token, user: targetUser }) => {
        // SAUVEGARDE DE LA SESSION ADMIN D'ORIGINE (JWT + profil) avant
        // d'écraser la session par celle de la cible : si l'impersonation est
        // levée à la fermeture du dernier onglet, la réouverture du site
        // restaure automatiquement cette session (cf. bootstrap ci-dessus).
        // TTL court + purge au « Log out » : jamais de reconnexion surprise.
        saveAdminSessionBackup()
        // SUIVI MULTI-ONGLETS : l'impersonation est liée à CET onglet via un
        // tabId unique (sessionStorage — survit au refresh F5 du même onglet,
        // absent dans un nouvel onglet) + registre localStorage PARTAGÉ entre
        // tous les onglets de la même origine + BroadcastChannel. Le backend a
        // déjà reçu le tabId (body de POST /admin/impersonate/:userId). Cf.
        // services/impersonationTabs.js.
        startImpersonationTracking(token)
        // Fusion défensive : si le backend renvoyait un profil sans les
        // drapeaux d'impersonation, on les déduit du JWT courant (claim
        // `impersonatedBy`) pour que la bannière s'affiche TOUJOURS.
        let nextUser = targetUser
        const payload = jwtClaims(token)
        if (!nextUser.isImpersonating && payload?.impersonatedBy) {
          nextUser = { ...nextUser, impersonatedBy: payload.impersonatedBy, isImpersonating: true }
        }
        saveSession({ token, user: nextUser })
        switchTheme(nextUser.theme)
        setUser(nextUser)
        return nextUser
      },
      // IMPERSONATION : met fin à l'incarnation. Le backend a revérifié que
      // l'admin d'origine existe encore et est toujours admin, puis renvoyé
      // { token, user } avec un JWT NORMAL pour cet administrateur (SANS claim
      // impersonatedBy) : la bannière disparaît IMMÉDIATEMENT (setUser →
      // re-rendu du contexte, sans F5) et la session admin est restaurée.
      stopImpersonate: ({ token, user: adminUser }) => {
        // Purge du SUIVI MULTI-ONGLETS : l'impersonation est terminée (bouton
        // « Quitter ») — le beacon de fermeture d'onglet ne doit plus partir
        // pour elle (le backend a déjà clôturé la session). Le registre local
        // est purgé et les autres onglets sont notifiés (« quit ») : ils
        // arrêtent leur heartbeat.
        clearImpersonationTracking()
        // Fusion défensive : le profil de l'admin ne doit JAMAIS porter les
        // drapeaux d'impersonation (le JWT renvoyé est normal) — on les purge
        // pour que la bannière disparaisse même si un ancien état résidait.
        const nextUser = { ...adminUser, isImpersonating: false, impersonatedBy: null }
        saveSession({ token, user: nextUser })
        switchTheme(nextUser.theme)
        setUser(nextUser)
        return nextUser
      },
      refresh: async () => {
        const { user: current } = await api.users.me()
        saveSession({ token: getToken(), user: current })
        // Thème du nouvel état : ré-applique si le serveur en indique un
        // différent (ex. : profil synchronisé depuis un autre appareil).
        switchTheme(current.theme)
        setUser(current)
        return current
      },
      logout: () => {
        // DÉCONNEXION VOLONTAIRE : purge de la sauvegarde de session admin
        // posée au démarrage d'une éventuelle impersonation — l'utilisateur
        // n'est JAMAIS reconnecté par surprise à sa réouverture du site.
        purgeAdminSessionBackup()
        clearSession()
        // La préférence de thème persistée en base (users.theme) reste la
        // source de vérité : on efface le cache local et on repart du thème
        // par défaut « dark » (Geek0thek). Au prochain login, c'est le DERNIER
        // thème choisi par l'utilisateur qui s'applique (renvoyé par
        // /auth/login — cf. switchTheme(logged.theme) dans login() ci-dessus),
        // jamais celui d'un autre compte resté en localStorage.
        clearThemePreference()
        setUser(null)
      },
    }),
    [user],
  )

  if (loading) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4">
        <VinylSpinner />
        <p className="text-sm text-slate-400">Chargement de votre médiathèque…</p>
      </div>
    )
  }

  // SÉCURITÉ À LA PREMIÈRE CONNEXION (onboarding forcé) : un compte dont le
  // drapeau must_change_password est encore TRUE ne peut accéder à AUCUNE
  // page applicative — il est redirigé vers /onboarding, où la modification
  // du mot de passe est OBLIGATOIRE (double saisie) et le pseudo de login
  // personnalisable. Le backend applique le même garde côté API (403
  // « must-change-password » sur toutes les routes protégées).
  if (user && user.mustChangePassword) {
    return (
      <AuthContext.Provider value={auth}>
        <DisplayProvider>
          <Onboarding />
        </DisplayProvider>
      </AuthContext.Provider>
    )
  }

  // COMPTES INVITÉS (guest_readonly) : landing page OBLIGATOIRE = /partages
  // (« Collections partagées avec moi ») — jamais le Dashboard ni les pages
  // de collection personnelle. Seules /partages et /shared/:ownerUserId
  // (vue de consultation) sont accessibles ; toute autre route est redirigée
  // vers /partages. Le backend renvoie 403 sur toute mutation en dernier
  // recours (requireNotGuest).
  if (
    user &&
    user.role === 'guest_readonly' &&
    location.pathname !== '/partages' &&
    !location.pathname.startsWith('/shared/')
  ) {
    return <Navigate to="/partages" replace />
  }

  return (
    <AuthContext.Provider value={auth}>
      <DisplayProvider>
      {/* max-w-full : verrou du débordement horizontal au niveau de la racine
          du layout — SANS overflow-x-hidden : toute boîte qui déborre devient
          un conteneur de défilement et désactive le sticky top-0 de la Navbar. */}
      <div className="min-h-screen flex flex-col max-w-full">
        {user && <Navbar />}
        {/* pb-20 : marge compensatoire du pied de page FIXÉ (Footer.jsx —
            fixed bottom-0) : le contenu ne passe jamais sous la barre. */}
        <main className="flex-1 pb-20">
          {/* key = id du compte connecté + chemin : quand l'IMPERSONATION
              change d'identité (admin -> cible, ou retour admin), la page se
              REMONTE et recharge les collections du compte courant — même
              comportement qu'une navigation de route. */}
          <div key={`${user?.id ?? 'anon'}:${location.pathname}`} className="animate-fadein">
            <Routes>
              <Route path="/login" element={user ? <Navigate to="/" replace /> : <Login />} />
              {/* Route défensive : l'onboarding est déjà rendu ci-dessus dès
                  que user.mustChangePassword est TRUE (avant le layout). */}
              <Route path="/onboarding" element={<Onboarding />} />
              {/* « Mot de passe ou identifiant oublié ? » — pages PUBLIQUES
                  (sans session) : demande d'e-mail de réinitialisation, puis
                  définition du nouveau mot de passe via le lien reçu
                  (/reset-password/:token — jeton à usage unique, 1 h). */}
              <Route path="/forgot-password" element={<ForgotPassword />} />
              <Route path="/reset-password/:token" element={<ResetPassword />} />

              <Route element={<ProtectedRoute />}>
                <Route path="/" element={<Dashboard />} />
                <Route path="/collection" element={<Collection />} />
                <Route path="/profil" element={<Profile />} />
                {/* Bibliothèques partagées : gestion des autorisations d'accès
                    en consultation (lecture seule) à sa collection pour les
                    autres utilisateurs enregistrés. */}
                <Route path="/partages" element={<SharedLibraries />} />
                {/* Collection partagée d'UN AUTRE utilisateur (lecture seule) :
                    /shared/:ownerUserId — cible du lien envoyé par e-mail lors
                    d'un partage de bibliothèque. Le destinataire y accède sous
                    SA PROPRE identité ; si non connecté, ProtectedRoute le
                    redirige vers /login puis revient ici après identification. */}
                <Route path="/shared/:ownerUserId" element={<SharedCollection />} />
                <Route path="/comics" element={<ComicCollection />} />
                <Route path="/comics/nouveau" element={<AddComic />} />
                <Route path="/comics/:id" element={<AddComic />} />
                {/* Collection « Jeux vidéo » : liste + formulaire d'ajout / édition. */}
                <Route path="/jeux-video" element={<Games />} />
                <Route path="/jeux-video/nouveau" element={<AddGame />} />
                <Route path="/jeux-video/:id" element={<AddGame />} />
                {/* Collection « Livres / Magazines » : liste + formulaire d'ajout / édition. */}
                <Route path="/livres-magazines" element={<BooksCollection />} />
                <Route path="/livres-magazines/nouveau" element={<AddBook />} />
                <Route path="/livres-magazines/:id" element={<AddBook />} />
                {/* Collection « Jeux de Rôle / Plateau » : liste + formulaire d'ajout / édition. */}
                <Route path="/jeux-plateau-jdr" element={<Tabletop />} />
                <Route path="/jeux-plateau-jdr/nouveau" element={<AddTabletop />} />
                <Route path="/jeux-plateau-jdr/:id" element={<AddTabletop />} />
                {/* Collection « Films / Séries » : bibliothèque (repli propre sur 0
                    tant que la table backend n'est pas migrée) + route d'ajout. */}
                <Route path="/films-series" element={<MoviesCollection />} />
                <Route path="/films-series/nouveau" element={<AddMovie />} />
                <Route path="/films-series/:id" element={<AddMovie />} />
                <Route path="/vinyles/nouveau" element={<AddVinyl />} />
                <Route path="/vinyles/:id" element={<AddVinyl />} />
                <Route path="/admin/users" element={
                  <ProtectedRoute adminOnly><AdminUsers /></ProtectedRoute>
                } />
              </Route>

              <Route path="*" element={<Navigate to={user ? '/' : '/login'} replace />} />
            </Routes>
          </div>
        </main>
        {/* BOUTON « TOP » GLOBAL : monté une SEULE fois dans le layout, au
            niveau de la page (frère de main/Footer) — présent sur toutes les
            pages et sections (Mes Disques, Mes BD, …), JAMAIS à l'intérieur
            d'une modale. Visible uniquement après 300 px de défilement. */}
        {user && <TopButton />}
        {/* BOUTON « MISE À JOUR DISPONIBLE » GLOBAL : monté une SEULE fois dans
            le layout (frère de TopButton) — présent sur toutes les pages
            authentifiées, jamais à l'intérieur d'une modale. N'apparaît QUE si
            /api/version indique updateAvailable = TRUE (commit déployé ≠ HEAD
            GitHub) ; disparaît automatiquement après une mise à jour effective. */}
        {user && <UpdateButton />}
        <Footer />
      </div>
      </DisplayProvider>
    </AuthContext.Provider>
  )
}

function VinylSpinner() {
  return (
    <div className="relative h-14 w-14">
      <div className="absolute inset-0 rounded-full border-4 border-night-600" />
      <div className="absolute inset-0 rounded-full border-4 border-transparent border-t-gold-500 animate-spin" />
      <div className="absolute inset-0 m-auto h-3 w-3 rounded-full bg-gold-500" />
    </div>
  )
}
