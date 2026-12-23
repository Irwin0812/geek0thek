/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const express = require('express');
const { impersonate, stopImpersonate, endImpersonation, heartbeatImpersonation, takeoverImpersonation } = require('../controllers/adminImpersonateController');
const { authenticate, lenientAuthenticate, requireAdmin } = require('../middlewares/auth');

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

// Le beacon de fermeture d'onglet (sendBeacon / fetch keepalive) ne porte PAS
// d'en-tête Authorization : liftTokenFromBody remonte le JWT du body vers
// l'en-tête AVANT toute authentification. No-op pour les autres routes.
router.use(liftTokenFromBody);

/**
 * POST /api/admin/stop-impersonate/end — FERMETURE AUTOMATIQUE de
 * l'impersonation à la fermeture d'onglet / navigateur. Appelée par le
 * frontend via sendBeacon / fetch(keepalive) UNIQUEMENT quand l'onglet
 * disparaît (pagehide + visibilityState === 'hidden') — jamais sur un
 * refresh. Idempotente, répond 204 silencieux (un beacon ne doit jamais
 * échouer ni bloquer la fermeture).
 *
 * Authentification TOLÉRANTE (lenientAuthenticate) : un beacon ne doit JAMAIS
 * renvoyer 401 ni bloquer la fermeture d'onglet. Même si le JWT est EXPIRÉ
 * (durée de vie 7 j — réaliste pour un onglet d'impersonation laissé ouvert)
 * ou que le compte CIBLE a été supprimé/désactivé entre-temps, la session
 * d'impersonation est clôturée en base (repli sur un décodage non vérifié du
 * jeton). Enregistrée AVANT le `router.use(authenticate)` strict ci-dessous :
 * seules les AUTRES routes /api/admin exigent une session authentifiée stricte.
 */
router.post('/stop-impersonate/end', lenientAuthenticate, endImpersonation);

// Toutes les AUTRES routes /api/admin exigent une session authentifiée stricte.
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
 * POST /api/admin/stop-impersonate/heartbeat — HEBARTBEAT D'ONGLET : chaque
 * onglet qui porte l'impersonation l'appelle au chargement/F5 puis toutes les
 * 30 s (fetch keepalive). Renouvelle le lease `expires_at` (90 s — un crash
 * navigateur sans beacon ne peut plus laisser l'impersonation bloquée) et
 * annule toute fermeture en attente (`ending_at = NULL`, fenêtre de grâce du
 * F5 / nouvel onglet). Idempotente, 204 silencieux.
 */
router.post('/stop-impersonate/heartbeat', heartbeatImpersonation);

/**
 * POST /api/admin/stop-impersonate/takeover — REPRISE DE MAIN : un onglet qui
 * découvre une impersonation active (nouvel onglet sur la même origine, ou
 * dernier survivant après fermeture d'un autre onglet) ré-associe la session
 * à SON tabId et annule toute fermeture en attente. Idempotente, 204.
 */
router.post('/stop-impersonate/takeover', takeoverImpersonation);

module.exports = router;
