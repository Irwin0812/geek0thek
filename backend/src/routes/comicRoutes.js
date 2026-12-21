/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const express = require('express');
const {
  listMyComics,
  listComicsByUser,
  listPublicComicsByUser,
  getComic,
  createComic,
  updateComic,
  deleteComic,
  importComicByIsbn,
} = require('../controllers/comicController');
const { authenticate, requirePasswordChanged, requireNotGuest } = require('../middlewares/auth');
const { upload } = require('../middlewares/upload');

const router = express.Router();

// Lecture des BD d'une collection publique (sans authentification,
// la visibilité est vérifiée dans le contrôleur via users.is_public)
router.get('/public/user/:userId', listPublicComicsByUser);

router.use(authenticate);
// Sécurité à la première connexion : onboarding obligatoire avant l'API.
router.use(requirePasswordChanged);

// COMPTES INVITÉS (guest_readonly) : lecture UNIQUEMENT des collections
// partagées (/user/:userId + /:id, filtrées par canConsult). Toute mutation,
// export et collection « personnelle » est refusée en 403.
router.get('/', requireNotGuest, listMyComics);
router.get('/user/:userId', listComicsByUser);
// IMPORT PAR CODE-BARRES (ISBN) : Google Books d'abord (clé GOOGLE_BOOKS_API_KEY,
// sans clé -> quotas publics), Open Library en secours ; la BD créée est
// ASSOCIÉE À SA SÉRIE (image manuelle fournie OU image déjà référencée par la
// série ; sinon colonne VIDE — repli propre img/no_title.jpg à l'affichage).
// ⚠ DÉCLARÉE AVANT « /:id » : sinon « import » serait capté par le paramètre.
router.post(
  '/import/isbn/:isbn',
  requireNotGuest,
  upload.fields([{ name: 'seriesImage', maxCount: 1 }]),
  importComicByIsbn
);
// Couverture d'album en multipart (champ "cover") ou URL distante ; image /
// logo de SÉRIE : upload manuel (champ "seriesImage", stocké dans
// <uploads>/series/ et associé à l'ENTITÉ SÉRIE) OU URL distante saisie
// (champ "seriesImageRemoteUrl", téléchargée dans <uploads>/series/) ; sans
// visuel fourni, la colonne reste VIDE — repli propre img/no_title.jpg.
router.post(
  '/',
  requireNotGuest,
  upload.fields([{ name: 'cover', maxCount: 1 }, { name: 'seriesImage', maxCount: 1 }]),
  createComic
);
router.get('/:id', getComic);
router.put(
  '/:id',
  requireNotGuest,
  upload.fields([{ name: 'cover', maxCount: 1 }, { name: 'seriesImage', maxCount: 1 }]),
  updateComic
);
// Le contrôleur autorise aussi un admin à supprimer la BD d'un autre utilisateur
router.delete('/:id', requireNotGuest, deleteComic);

module.exports = router;
