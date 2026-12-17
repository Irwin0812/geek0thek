/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const express = require('express');
const { impersonate, stopImpersonate, endImpersonation } = require('../controllers/adminImpersonateController');
const { authenticate, requireAdmin } = require('../middlewares/auth');

const router = express.Router();

/**
 * FERMETURE AUTOMATIQUE — remontée du JWT depuis le body vers l'en-tête
 * Authorization, UNIQUEMENT pour la route /stop-impersonate/end.
 *
 * Le beacon de fermeture d'onglet (navigator.sendBeacon) ne peut PAS porter
 * d'en-têtes personnalisés : le JWT y est donc transmis dans le body JSON
 * ({ token }). Ce middleware le remonte dans l'en-tête Authorization AVANT le
 * middleware authenticate, pour que la session d'impersonation soit reconnue.
 * No-op pour toutes les autres routes (elles portent déjà leur en-tête).
 */
function liftTokenFromBody(req, res, next) {
  if (!req.headers.authorization && req.body && req.body.token) {
    req.headers.authorization = `Bearer ${req.body.token}`;
  }
  return next();
}

// Toutes les routes /api/admin exigent une session authentifiée.
router.use(liftTokenFromBody);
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

/**
 * POST /api/admin/stop-impersonate/end — FERMETURE AUTOMATIQUE de
 * l'impersonation à la fermeture d'onglet / navigateur. Appelée par le
 * frontend via sendBeacon / fetch(keepalive) UNIQUEMENT quand l'onglet
 * disparaît (pagehide + visibilityState === 'hidden') — jamais sur un
 * refresh. Idempotente, répond 204 silencieux (un beacon ne doit jamais
 * échouer ni bloquer la fermeture).
 */
router.post('/stop-impersonate/end', endImpersonation);

module.exports = router;
