/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const express = require('express');
const {
  listMyTabletops,
  listTabletopsByUser,
  listPublicTabletopsByUser,
  listTabletopSuggestions,
  getTabletop,
  createTabletop,
  updateTabletop,
  deleteTabletop,
} = require('../controllers/tabletopController');
const {
  searchStatus,
  searchTabletops,
  lookupTabletop,
} = require('../controllers/tabletopSearchController');
const { authenticate, requirePasswordChanged, requireNotGuest } = require('../middlewares/auth');
const { upload } = require('../middlewares/upload');

const router = express.Router();

// Lecture des jeux de rôle / plateaux d'une collection publique (sans
// authentification, la visibilité est vérifiée dans le contrôleur via
// users.is_public + users.share_tabletop)
router.get('/public/user/:userId', listPublicTabletopsByUser);

// ------------------------------------------------------------
// RECHERCHE / IMPORT de jeux de rôle / plateaux via les APIs BGG XML API2
// (plateaux + JDR) et The BGDB (jeux de société).
// DOIVENT rester AVANT '/:id' — sinon « search » serait capturé comme
// identifiant de jeu.
// ------------------------------------------------------------
// État de configuration des sources (jeton BGG / jeton The BGDB optionnel) :
// le frontend affiche les sources actives. PUBLIQUE (avant l'authentification)
// : ne renvoie que des booléens « configurée ou non » — aucun secret n'est
// exposé. Permet de vérifier via curl (sans jeton) que BGG / The BGDB
// remontent bien actifs après déploiement.
router.get('/search/status', searchStatus);

router.use(authenticate);
// Sécurité à la première connexion : onboarding obligatoire avant l'API.
router.use(requirePasswordChanged);

// COMPTES INVITÉS (guest_readonly) : lecture UNIQUEMENT des collections
// partagées (/user/:userId + /:id, filtrées par canConsult). Toute mutation,
// export et collection « personnelle » est refusée en 403.
router.get('/', requireNotGuest, listMyTabletops);
router.get('/user/:userId', listTabletopsByUser);
// SUGGESTIONS (menus déroulants du formulaire d'ajout / édition) : valeurs
// dédupliquées + triées des systèmes JDR / designers / éditeurs /
// genres-mécaniques / formats / collections / statuts / états déjà présents
// dans la collection courante. DOIT rester avant '/:id' — sinon « suggestions »
// serait capturé comme identifiant de jeu.
router.get('/suggestions', listTabletopSuggestions);
// Recherche par MOTS-CLÉS multi-sources (BGG / The BGDB) :
// ?q=<terme>&limit=<n>&sources=bgg,thebgdb — renvoie des fiches NORMALISÉES
// { title, entry_type, system_or_designer, publisher, release_year,
//   players_min, players_max, playtime_minutes, genre, cover_url, external_id,
//   source } + le statut de chaque source.
// Recherche / import : réservés aux comptes non invités (flux de CRÉATION).
router.get('/search', requireNotGuest, searchTabletops);
// Détails d'une fiche par identifiant EXTERNE (import) :
// ?source=bgg|thebgdb — renvoie la fiche normalisée enrichie (description).
router.get('/search/lookup/:id', requireNotGuest, lookupTabletop);
// Couverture en multipart (champ "cover", 1 fichier, dans <upload>/tabletop)
// ou URL distante saisie (champ "coverRemoteUrl", téléchargée dans
// <upload>/tabletop/). À défaut d'image fournie, la colonne reste VIDE — repli
// propre côté affichage. Image du DOSSIER PARENT en multipart (champ
// "parentImage", 1 fichier, même volume) ou URL distante ("parentRemoteUrl").
router.post(
  '/',
  requireNotGuest,
  upload.fields([{ name: 'cover', maxCount: 1 }, { name: 'parentImage', maxCount: 1 }]),
  createTabletop
);
router.get('/:id', getTabletop);
router.put(
  '/:id',
  requireNotGuest,
  upload.fields([{ name: 'cover', maxCount: 1 }, { name: 'parentImage', maxCount: 1 }]),
  updateTabletop
);
// Le contrôleur autorise aussi un admin à supprimer le jeu d'un autre
// utilisateur
router.delete('/:id', requireNotGuest, deleteTabletop);

module.exports = router;
