/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { query } = require('../config/db');
// DTO public d'un compte : réutilisé tel quel (mêmes champs que /auth/me et
// /auth/login — jamais de password_hash ni de totp_secret exposés, thème
// résolu via les alias obsolètes).
const { publicUser } = require('./authController');

/**
 * IMPERSONATION D'UTILISATEUR (admin uniquement)
 * ------------------------------------------------
 * Un administrateur peut « incarner » un autre compte pour consulter sa
 * collection et son profil exactement comme lui. Mécanique :
 *
 *   POST /api/admin/impersonate/:userId
 *     - réservé aux comptes role = 'admin' qui ne sont PAS déjà en cours
 *       d'impersonation (pas d'impersonation imbriquée) ;
 *     - REFUSE (403, code 'impersonate-forbidden-default-password') toute
 *       cible qui n'a PAS ENCORE changé son mot de passe par défaut
 *       (must_change_password = TRUE ou password_changed_at NULL — statut
 *       « Inscrit ») : l'impersonation contournerait l'onboarding forcé ;
 *     - délivre un JWT de session pour la CIBLE (sub = id de la cible,
 *       role = rôle de la cible) portant la claim `impersonatedBy` :
 *       { id, login } de l'administrateur d'origine ;
 *     - trace une ligne d'AUDIT dans la console serveur :
 *       [AUDIT] Admin <login> impersonated <login-cible>.
 *
 *   POST /api/admin/stop-impersonate
 *     - réservé aux sessions qui portent la claim `impersonatedBy` ;
 *     - REVÉRIFIE que l'administrateur d'origine existe encore et qu'il est
 *       toujours admin (un compte supprimé ou rétrogradé ne peut pas être
 *       « récupéré » via ce chemin) ;
 *     - délivre un JWT NORMAL pour l'administrateur d'origine (sans claim
 *       impersonatedBy) : la session revient à l'identité de l'admin.
 *
 * La liste des comptes à incarner réutilise GET /api/users (déjà bornée
 * requireAdmin dans routes/userRoutes.js) — aucun endpoint dupliqué ici.
 */

/**
 * POST /api/admin/impersonate/:userId
 * Démarre l'impersonation du compte :userId (admin, non déjà en impersonation).
 * Réponse : { token, user } — le JWT porte la claim `impersonatedBy`.
 */
async function impersonate(req, res, next) {
  try {
    // Garde 1 : administrateur uniquement (le middleware requireAdmin est
    // déjà passé, mais on re-vérifie défensif pour ne jamais délivrer un
    // jeton d'impersonation à un compte non admin).
    if (!req.user || req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Accès réservé aux administrateurs.' });
    }
    // Garde 2 : pas d'impersonation imbriquée — une session déjà en cours
    // d'impersonation (claim impersonatedBy présente) ne peut pas incarner
    // un autre compte.
    if (req.impersonatedBy) {
      return res.status(409).json({ error: 'Impersonation déjà active : quittez-la avant d\'incarner un autre utilisateur.' });
    }

    const targetId = Number(req.params.userId);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      return res.status(400).json({ error: 'Identifiant d\'utilisateur invalide.' });
    }

    const { rows } = await query('SELECT * FROM users WHERE id = $1', [targetId]);
    const target = rows[0];
    if (!target) {
      return res.status(404).json({ error: 'Utilisateur introuvable.' });
    }
    // Compte désactivé : on refuse d'incarner (la session serait immédiatement
    // refusée par le middleware authenticate — mais un 409 explicite est plus
    // clair pour l'administrateur).
    if (target.is_active === false) {
      return res.status(409).json({ error: 'Ce compte est désactivé : impersonation impossible.' });
    }
    // Garde 3 — MOT DE PASSE PAR DÉFAUT : un compte qui n'a PAS ENCORE changé
    // son mot de passe de première installation (drapeau must_change_password
    // = TRUE, ou password_changed_at NULL — les deux sont posés/retirés en
    // même temps par les trois points d'écriture : onboarding forcé, lien
    // « mot de passe oublié », changement depuis le profil) ne peut PAS être
    // incarné : la session d'impersonation contournerait l'onboarding forcé
    // (le middleware requirePasswordChanged bloquerait toute API protégée de
    // la cible — une impersonation inutilisable, voire un contournement du
    // garde-fou). Refus explicite 403 avec code stable
    // 'impersonate-forbidden-default-password' : le frontend le MAPPE sur une
    // traduction dédiée (6 langues) au lieu d'afficher ce message codé en
    // français tel quel.
    if (target.must_change_password === true || target.password_changed_at === null) {
      return res.status(403).json({
        code: 'impersonate-forbidden-default-password',
        error: "Impossible d'incarner un utilisateur qui n'a pas encore changé son mot de passe par défaut.",
      });
    }

    // JWT de session pour la CIBLE, avec la claim d'impersonation. Le rôle du
    // jeton est celui de la cible (les gardes applicatives suivent l'identité
    // incarnée) ; la claim `impersonatedBy` conserve l'admin d'origine.
    const token = jwt.sign(
      { sub: target.id, role: target.role, impersonatedBy: { id: req.user.id, login: req.user.login } },
      env.jwt.secret,
      { expiresIn: env.jwt.expiresIn, issuer: 'geek0thek' }
    );

    // AUDIT : trace console (journal serveur) de l'action sensible.
    console.log(`[AUDIT] Admin ${req.user.login} impersonated ${target.login}`);

    // Profil de la CIBLE enrichi des drapeaux d'impersonation — MÊME forme
    // que GET /api/users/me (cf. userController.getMe) : le frontend applique
    // ce { token, user } directement à sa session React (saveSession + setUser)
    // et la bannière « Impersonation en cours » + bouton « Quitter » s'affichent
    // IMMÉDIATEMENT, sans recharger /users/me ni rafraîchir la page.
    const user = publicUser(target);
    user.impersonatedBy = { id: req.user.id, login: req.user.login };
    user.isImpersonating = true;

    return res.json({ token, user });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/admin/stop-impersonate
 * Met fin à l'impersonation en cours : renvoie un JWT NORMAL pour
 * l'administrateur d'origine (revérifié en base).
 */
async function stopImpersonate(req, res, next) {
  try {
    // Garde 1 : la session courante doit être UNE SESSION D'IMPERSONATION.
    // req.user est ici la CIBLE (le JWT porte sub = id cible) ; c'est la claim
    // `impersonatedBy` (exposée par le middleware authenticate sur
    // req.impersonatedBy) qui identifie l'admin d'origine.
    if (!req.impersonatedBy || !req.impersonatedBy.id) {
      return res.status(409).json({ error: 'Aucune impersonation en cours.' });
    }

    // Garde 2 : REVÉRIFICATION de l'administrateur d'origine — il doit
    // EXISTER ENCORE et être TOUJOURS admin. Un compte supprimé ou rétrogradé
    // entre-temps ne peut pas récupérer sa session via ce chemin.
    const { rows } = await query('SELECT * FROM users WHERE id = $1', [req.impersonatedBy.id]);
    const originalAdmin = rows[0];
    if (!originalAdmin || originalAdmin.role !== 'admin') {
      return res.status(403).json({ error: 'L\'administrateur d\'origine n\'existe plus ou n\'est plus administrateur.' });
    }
    if (originalAdmin.is_active === false) {
      return res.status(403).json({ error: 'Le compte administrateur d\'origine est désactivé.' });
    }

    // JWT NORMAL pour l'admin d'origine : sub = id admin, role = 'admin',
    // SANS claim impersonatedBy — la session revient à l'identité de l'admin.
    const token = jwt.sign({ sub: originalAdmin.id, role: originalAdmin.role }, env.jwt.secret, {
      expiresIn: env.jwt.expiresIn,
      issuer: 'geek0thek',
    });

    console.log(`[AUDIT] Admin ${originalAdmin.login} stopped impersonating ${req.user.login}`);

    return res.json({ token, user: publicUser(originalAdmin) });
  } catch (err) {
    return next(err);
  }
}

module.exports = { impersonate, stopImpersonate };
