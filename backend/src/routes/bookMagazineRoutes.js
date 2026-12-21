/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const express = require('express');
const {
  listMyBooks,
  listBooksByUser,
  listPublicBooksByUser,
  listBookSuggestions,
  getBook,
  createBook,
  updateBook,
  deleteBook,
  searchBookByIsbn,
  searchBooksByText,
  searchMagazineHandler,
} = require('../controllers/bookMagazineController');
const { authenticate, requirePasswordChanged, requireNotGuest } = require('../middlewares/auth');
const { upload } = require('../middlewares/upload');

const router = express.Router();

// Lecture des livres & magazines d'une collection publique (sans
// authentification, la visibilité est vérifiée dans le contrôleur via
// users.is_public + users.share_books)
router.get('/public/user/:userId', listPublicBooksByUser);

router.use(authenticate);
// Sécurité à la première connexion : onboarding obligatoire avant l'API.
router.use(requirePasswordChanged);

// COMPTES INVITÉS (guest_readonly) : lecture UNIQUEMENT des collections
// partagées (/user/:userId + /:id, filtrées par canConsult). Toute mutation,
// export et collection « personnelle » est refusée en 403.
router.get('/', requireNotGuest, listMyBooks);
router.get('/user/:userId', listBooksByUser);
// SUGGESTIONS (menus déroulants du formulaire d'ajout / édition) : valeurs
// dédupliquées + triées des magazines/séries / auteurs / éditeurs / genres /
// formats / collections / statuts / états déjà présents dans la collection
// courante. DOIT rester avant '/:id' — sinon « suggestions » serait capturé
// comme identifiant de livre/magazine.
router.get('/suggestions', listBookSuggestions);
// RECHERCHE LIVRES (réutilisation des APIs BD : Google Books + Open Library) —
// DOIT rester AVANT '/:id' (sinon « search » serait capturé comme id).
//   ?isbn=<isbn>            -> fiche unique normalisée (404 si introuvable)
//   ?q=<mots-clés>&maxResults=<n> -> liste de fiches normalisées (200 + [] si vide)
// Recherche / import : réservés aux comptes non invités (flux de CRÉATION).
router.get('/search', requireNotGuest, (req, res, next) => {
  if (req.query.isbn) return searchBookByIsbn(req, res, next);
  return searchBooksByText(req, res, next);
});
// RECHERCHE MAGAZINE / NUMÉRO (Internet Archive + Open Library + OpenAlex) —
// TOUJOURS non bloquant : 200 + { results, manual } même si aucun numéro
// précis n'est trouvé (pré-remplissage manuel garanti).
router.get('/magazine-search', requireNotGuest, searchMagazineHandler);
// Couverture en multipart (champ "cover", 1 fichier, dans <upload>/books) ou
// URL distante saisie (champ "coverRemoteUrl", téléchargée dans
// <upload>/books/). À défaut d'image fournie, la colonne reste VIDE — repli
// propre côté affichage. Image du DOSSIER PARENT en multipart (champ
// "parentImage", 1 fichier, dans <upload>/books) ou URL distante saisie
// (champ "parentRemoteUrl") — même volume que les couvertures.
router.post(
  '/',
  requireNotGuest,
  upload.fields([
    { name: 'cover', maxCount: 1 },
    { name: 'parentImage', maxCount: 1 },
  ]),
  createBook
);
router.get('/:id', getBook);
router.put(
  '/:id',
  requireNotGuest,
  upload.fields([
    { name: 'cover', maxCount: 1 },
    { name: 'parentImage', maxCount: 1 },
  ]),
  updateBook
);
// Le contrôleur autorise aussi un admin à supprimer le livre/magazine d'un
// autre utilisateur
router.delete('/:id', requireNotGuest, deleteBook);

module.exports = router;
