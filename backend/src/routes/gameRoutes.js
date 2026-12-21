/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const express = require('express');
const {
  listMyGames,
  listGamesByUser,
  listPublicGamesByUser,
  listGameSuggestions,
  getGame,
  createGame,
  updateGame,
  deleteGame,
} = require('../controllers/gameController');
const {
  searchStatus,
  searchGames,
  searchByBarcode,
  steamLibraryHandler,
  openSourceCatalogHandler,
} = require('../controllers/gameSearchController');
const { authenticate, requirePasswordChanged, requireNotGuest } = require('../middlewares/auth');
const { upload } = require('../middlewares/upload');

const router = express.Router();

// Lecture des jeux vidéo d'une collection publique (sans authentification,
// la visibilité est vérifiée dans le contrôleur via users.is_public)
router.get('/public/user/:userId', listPublicGamesByUser);

// ------------------------------------------------------------
// RECHERCHE / IMPORT de jeux vidéo via les APIs RAWG, Steam Web API, IGDB
// (via jeton OAuth2 Twitch) et Open-Source-Games + code-barres (EAN/UPC).
// DOIVENT rester AVANT '/:id' — sinon « search » serait capturé comme
// identifiant de jeu.
// ------------------------------------------------------------
// État de configuration des sources (clé RAWG / clé Steam / STEAM_ID /
// identifiants Twitch) : le frontend affiche les sources actives.
// PUBLIQUE (avant l'authentification) : ne renvoie que des booléens
// « configurée ou non » — aucun secret n'est exposé. Permet de vérifier via
// curl (sans jeton) que RAWG / Steam remontent bien actifs après déploiement.
router.get('/search/status', searchStatus);

router.use(authenticate);
// Sécurité à la première connexion : onboarding obligatoire avant l'API.
router.use(requirePasswordChanged);

// COMPTES INVITÉS (guest_readonly) : lecture UNIQUEMENT des collections
// partagées (/user/:userId + /:id, filtrées par canConsult). Toute mutation,
// export et collection « personnelle » est refusée en 403.
router.get('/', requireNotGuest, listMyGames);
router.get('/user/:userId', listGamesByUser);
// SUGGESTIONS (menus déroulants du formulaire d'ajout / édition) : valeurs
// dédupliquées + triées des plateformes / genres / développeurs / éditeurs /
// collections déjà présents dans la collection courante. DOIT rester avant
// '/:id' — sinon « suggestions » serait capturé comme identifiant de jeu.
router.get('/suggestions', listGameSuggestions);
// Recherche par MOTS-CLÉS multi-sources (RAWG / IGDB / Steam / Open-Source-Games) :
// ?q=<terme>&limit=<n>&sources=rawg,steam — renvoie des fiches NORMALISÉES
// { title, cover_url, platform, genre, developer, publisher, release_year,
//   barcode, external_id, source } + le statut de chaque source.
// Recherche / import : réservés aux comptes non invités (flux de CRÉATION).
router.get('/search', requireNotGuest, searchGames);
// Recherche par CODE-BARRES (EAN/UPC, 8 à 14 chiffres) pour les JEUX PHYSIQUES :
// extraction/nettoyage du titre du jeu physique + recherche croisée RAWG /
// IGDB / Steam (+ Open-Source-Games) pour enrichir métadonnées et jaquette.
router.get('/search/barcode/:code(\\d{8,14})', requireNotGuest, searchByBarcode);
// Bibliothèque Steam du compte STEAM_ID (si configurée) : jeux possédés.
router.get('/search/steam-library', requireNotGuest, steamLibraryHandler);
// Catalogue open source (tri par étoiles décroissant).
router.get('/search/open-source', requireNotGuest, openSourceCatalogHandler);
// Couverture en multipart (champ "cover", 1 fichier, dans <upload>/games) ou
// URL distante saisie (champ "coverRemoteUrl", téléchargée dans
// <upload>/games/). À défaut d'image fournie, la colonne reste VIDE — repli
// propre côté affichage. Image du DOSSIER PARENT en multipart (champ
// "parentImage", 1 fichier, même volume <upload>/games) ou URL distante
// (champ "parentRemoteUrl") — regroupement parent / enfant (« Suite… »).
router.post(
  '/',
  requireNotGuest,
  upload.fields([
    { name: 'cover', maxCount: 1 },
    { name: 'parentImage', maxCount: 1 },
  ]),
  createGame
);
router.get('/:id', getGame);
router.put(
  '/:id',
  requireNotGuest,
  upload.fields([
    { name: 'cover', maxCount: 1 },
    { name: 'parentImage', maxCount: 1 },
  ]),
  updateGame
);
// Le contrôleur autorise aussi un admin à supprimer le jeu d'un autre utilisateur
router.delete('/:id', requireNotGuest, deleteGame);

module.exports = router;
