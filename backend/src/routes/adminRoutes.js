/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const express = require('express');
const { impersonate, stopImpersonate } = require('../controllers/adminImpersonateController');
const { authenticate, requireAdmin } = require('../middlewares/auth');

const router = express.Router();

// Toutes les routes /api/admin exigent une session authentifiée.
router.use(authenticate);

/**
 * POST /api/admin/impersonate/:userId — démarre l'impersonation du compte
 * :userId (admin uniquement, pas d'impersonation imbriquée). Renvoie
 * { token, user } : le JWT porte la claim `impersonatedBy` (id + login de
 * l'administrateur d'origine) et sub = id de la cible.
 */
router.post('/impersonate/:userId', requireAdmin, impersonate);

/**
 * POST /api/admin/stop-impersonate — met fin à l'impersonation en cours :
 * revérifie que l'administrateur d'origine (claim `impersonatedBy` du JWT)
 * existe encore et est toujours admin, puis renvoie { token, user } avec un
 * JWT NORMAL pour cet administrateur.
 */
router.post('/stop-impersonate', stopImpersonate);

module.exports = router;
