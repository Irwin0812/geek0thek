/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const express = require('express');
const {
  listMyVinyls,
  listVinylsByUser,
  listPublicVinyls,
  getVinyl,
  listVinylSuggestions,
  createVinyl,
  updateVinyl,
  deleteVinyl,
} = require('../controllers/vinylController');
const { authenticate, requirePasswordChanged, requireNotGuest } = require('../middlewares/auth');
const { upload } = require('../middlewares/upload');

const router = express.Router();

// Lecture des collections publiées (lecture seule, sans authentification)
router.get('/public', listPublicVinyls);

router.use(authenticate);
// Sécurité à la première connexion : onboarding obligatoire avant l'API.
router.use(requirePasswordChanged);

// COMPTES INVITÉS (guest_readonly) : lecture UNIQUEMENT des collections
// partagées (/user/:userId + /:id, filtrées par canConsult). Toute mutation,
// export et collection « personnelle » est refusée en 403.
router.get('/', requireNotGuest, listMyVinyls);
router.get('/user/:userId', listVinylsByUser);
// SUGGESTIONS (menus déroulants du formulaire d'ajout / édition) : valeurs
// dédupliquées + triées des artistes/groupes et styles/genres déjà présents
// dans la collection courante. DOIT rester avant '/:id' — sinon « suggestions »
// serait capturé comme identifiant de disque.
router.get('/suggestions', listVinylSuggestions);
// POST/PUT : DEUX champs fichiers possibles — jaquette d'album (champ
// "cover", 1 fichier, dans <upload>/vinyls) + photo/logo d'ARTISTE (champ
// "artistImage", 0 ou 1 fichier, dans <upload>/artists ; cf. middlewares/
// upload.js, destination pilotée par le nom du champ). upload.fields() les
// reçoit tous deux dans req.files, champ par champ (fieldname) : le
// contrôleur lit "cover" pour la jaquette et "artistImage" pour l'entité
// Artiste. À défaut d'image manuelle, l'API télécharge automatiquement une
// photo de l'artiste — CASCADE : 1. Last.fm (artist.search / artist.getInfo),
// repli 2. Discogs (recherche d'artiste) ou MusicBrainz + Cover Art Archive,
// enfin repli propre sur img/no_group.jpg.
router.post(
  '/',
  requireNotGuest,
  upload.fields([
    { name: 'cover', maxCount: 1 },
    { name: 'artistImage', maxCount: 1 },
  ]),
  createVinyl
);
router.get('/:id', getVinyl);
router.put(
  '/:id',
  requireNotGuest,
  upload.fields([
    { name: 'cover', maxCount: 1 },
    { name: 'artistImage', maxCount: 1 },
  ]),
  updateVinyl
);
router.delete('/:id', requireNotGuest, deleteVinyl);

module.exports = router;
