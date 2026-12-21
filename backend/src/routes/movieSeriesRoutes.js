/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const express = require('express');
const {
  listMyMovies,
  listMoviesByUser,
  listPublicMoviesByUser,
  listMovieSuggestions,
  getMovie,
  createMovie,
  updateMovie,
  deleteMovie,
} = require('../controllers/movieSeriesController');
const {
  searchStatus,
  searchMovies,
  searchByImdbId,
  searchDetails,
} = require('../controllers/movieSeriesSearchController');
const { authenticate, requirePasswordChanged, requireNotGuest } = require('../middlewares/auth');
const { upload } = require('../middlewares/upload');

const router = express.Router();

// Lecture des films & séries d'une collection publique (sans
// authentification, la visibilité est vérifiée dans le contrôleur via
// users.is_public + users.share_movies)
router.get('/public/user/:userId', listPublicMoviesByUser);

// ------------------------------------------------------------
// RECHERCHE / IMPORT de films & séries via les APIs TMDb, OMDb et TVmaze.
// DOIVENT rester AVANT '/:id' — sinon « search » serait capturé comme
// identifiant de film/série.
// ------------------------------------------------------------
// État de configuration des sources (clé TMDb / clé OMDb) : le frontend
// affiche les sources actives. PUBLIQUE (avant l'authentification) : ne
// renvoie que des booléens « configurée ou non » — aucun secret n'est exposé.
router.get('/search/status', searchStatus);

router.use(authenticate);
// Sécurité à la première connexion : onboarding obligatoire avant l'API.
router.use(requirePasswordChanged);

// COMPTES INVITÉS (guest_readonly) : lecture UNIQUEMENT des collections
// partagées (/user/:userId + /:id, filtrées par canConsult). Toute mutation,
// export et collection « personnelle » est refusée en 403.
router.get('/', requireNotGuest, listMyMovies);
router.get('/user/:userId', listMoviesByUser);
// SUGGESTIONS (menus déroulants du formulaire d'ajout / édition) : valeurs
// dédupliquées + triées des réalisateurs/créateurs / genres / formats /
// collections / statuts / états déjà présents dans la collection courante.
// DOIT rester avant '/:id' — sinon « suggestions » serait capturé comme
// identifiant de film/série.
router.get('/suggestions', listMovieSuggestions);
// Recherche par MOTS-CLÉS multi-sources (TMDb / OMDb / TVmaze) :
// ?q=<terme>&type=movie|series&limit=<n> — renvoie des fiches NORMALISÉES
// { title, entry_type, director_or_creator, release_year, runtime_minutes,
//   seasons_count, genre, cover_url, external_id, imdb_id, source } + le
// statut de chaque source.
// Recherche / import : réservés aux comptes non invités (flux de CRÉATION).
router.get('/search', requireNotGuest, searchMovies);
// Recherche par IDENTIFIANT IMDB (ex. « tt0133093 ») via OMDb : détails
// complets (acteurs, évaluations). DOIT rester avant '/:id'.
router.get('/search/imdb/:imdbId', requireNotGuest, searchByImdbId);
// Détails ENRICHIS d'une fiche par source + identifiant :
// ?source=tmdb|omdb|tvmaze&id=<id> (TMDb = tmdb_id, OMDb = imdb_id,
// TVmaze = tvmaze_id). DOIT rester avant '/:id'.
router.get('/search/details', requireNotGuest, searchDetails);
// Couverture en multipart (champ "cover", 1 fichier, dans <upload>/movies) ou
// URL distante saisie (champ "coverRemoteUrl", téléchargée dans
// <upload>/movies/). À défaut d'image fournie, la colonne reste VIDE — repli
// propre côté affichage. Champ "parentImage" : image / logo du DOSSIER PARENT
// (regroupement parent / enfant — même hiérarchie que disques-sous-artiste et
// tomes-sous-série BD), 0 ou 1 fichier, dans <upload>/movies (le NOM DU CHAMP
// pilote la destination, cf. middlewares/upload.js).
router.post(
  '/',
  requireNotGuest,
  upload.fields([
    { name: 'cover', maxCount: 1 },
    { name: 'parentImage', maxCount: 1 },
  ]),
  createMovie
);
router.get('/:id', getMovie);
router.put(
  '/:id',
  requireNotGuest,
  upload.fields([
    { name: 'cover', maxCount: 1 },
    { name: 'parentImage', maxCount: 1 },
  ]),
  updateMovie
);
// Le contrôleur autorise aussi un admin à supprimer le film/série d'un autre
// utilisateur
router.delete('/:id', requireNotGuest, deleteMovie);

module.exports = router;
