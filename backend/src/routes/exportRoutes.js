/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// EXPORT / IMPORT de bibliothèques (menu déroulant du profil) :
//   GET  /api/export/json — sauvegarde COMPLÈTE & RELATIONNELLE (JSON)
//   GET  /api/export/csv  — archive ZIP de fichiers CSV (tableurs)
//   POST /api/import/json — restauration d'une sauvegarde JSON
//   POST /api/import/csv  — import de lignes CSV (mappées par le frontend)
// Toutes les routes sont bornées à la collection de l'utilisateur connecté.
// ------------------------------------------------------------

const express = require('express');
const { exportJson, exportCsv } = require('../controllers/exportController');
const { importJson, importCsv } = require('../controllers/importController');
const { authenticate, requirePasswordChanged, requireNotGuest } = require('../middlewares/auth');

const router = express.Router();

router.use(authenticate);
// Sécurité à la première connexion : onboarding forcé avant toute API.
router.use(requirePasswordChanged);
// COMPTES INVITÉS (guest_readonly) : export/import INTERDITS (403).
router.use(requireNotGuest);

router.get('/export/json', exportJson);
router.get('/export/csv', exportCsv);
router.post('/import/json', importJson);
router.post('/import/csv', importCsv);

module.exports = router;
