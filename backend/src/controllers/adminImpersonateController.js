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
 *       impersonatedBy) : la session revient à l'identité de l'admin ;
 *     - clôture la ligne `impersonation_sessions` correspondante
 *       (ended_by = 'manual').
 *
 *   POST /api/admin/stop-impersonate/end
 *     - FERMETURE AUTOMATIQUE : appelé par le frontend via sendBeacon /
 *       fetch(keepalive) UNIQUEMENT à la fermeture d'onglet ou du navigateur
 *       (jamais sur un refresh — cf. frontend/src/services/api.js,
 *       endImpersonationOnClose). Le JWT d'impersonation est stocké en
 *       localStorage et survivrait à la fermeture : cette route le rend
 *       inopérant en clôturant la session d'impersonation (ended_by =
 *       'tab-close') ; au prochain /users/me, l'API renvoie le profil de
 *       l'ADMIN d'origine (plus de bannière) et le frontend purge le JWT.
 *     - CIBLÉE PAR ONGLET : le body porte `tabId` (identifiant unique
 *       d'onglet — sessionStorage frontend, survit au refresh F5 du même
 *       onglet, absent dans un nouvel onglet). Seule la session d'impersonation
 *       portée par CET onglet est clôturée ; un onglet qui ne porte pas
 *       l'impersonation (ou un autre onglet) ne déclenche AUCUNE clôture.
 *     - idempotente : sans session d'impersonation active, 204 silencieux
 *       (le beacon ne doit jamais échouer ni bloquer la fermeture).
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

    // Session d'impersonation tracée en base : sert à la FERMETURE AUTOMATIQUE
    // (POST /stop-impersonate/end, beacon de fermeture d'onglet) et à l'audit.
    // `tab_id` = identifiant unique d'onglet envoyé par le frontend
    // (sessionStorage — survit au refresh F5 du même onglet, absent dans un
    // nouvel onglet) : le beacon de fermeture ne clôture QUE la session portée
    // par CET onglet, jamais celle d'un autre onglet. NULL = absent (repli :
    // fermeture par admin + cible). Échec toléré (table absente si migration
    // non jouée) : l'impersonation elle-même reste fonctionnelle via le JWT seul.
    try {
      await query(
        'INSERT INTO impersonation_sessions (admin_id, target_id, tab_id) VALUES ($1, $2, $3)',
        [req.user.id, target.id, req.body && req.body.tabId ? String(req.body.tabId).slice(0, 64) : null]
      );
    } catch (e) {
      console.warn('[AUDIT] Tracé impersonation_sessions impossible :', e.message);
    }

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

    // Clôture de la session d'impersonation tracée en base (ended_by =
    // 'manual') — idempotent, échec toléré (table absente si migration non
    // jouée) : le JWT normal renvoyé ci-dessus est la source de vérité.
    // Le bouton « Quitter » est cliqué dans l'onglet PORTEUR de
    // l'impersonation : on clôture la session de CET onglet (tab_id fourni)
    // OU, à défaut, les sessions historiques sans tab_id (repli admin + cible).
    try {
      await query(
        `UPDATE impersonation_sessions
         SET ended_at = now(), ended_by = 'manual'
         WHERE admin_id = $1 AND target_id = $2 AND ended_at IS NULL
           AND ($3::text IS NULL OR tab_id IS NULL OR tab_id = $3)`,
        [originalAdmin.id, req.user.id, req.body && req.body.tabId ? String(req.body.tabId).slice(0, 64) : null]
      );
    } catch (e) {
      console.warn('[AUDIT] Clôture impersonation_sessions impossible :', e.message);
    }

    return res.json({ token, user: publicUser(originalAdmin) });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/admin/stop-impersonate/end
 * FERMETURE AUTOMATIQUE de l'impersonation à la fermeture d'onglet /
 * navigateur. Appelée par le frontend via sendBeacon / fetch(keepalive)
 * UNIQUEMENT quand l'onglet disparaît (pagehide + document.visibilityState
 * === 'hidden') — JAMAIS sur un refresh (F5), une navigation interne ou
 * l'ouverture d'un lien : cf. endImpersonationOnClose dans
 * frontend/src/services/api.js.
 *
 * Le JWT d'impersonation est stocké en localStorage et survivrait à la
 * fermeture de l'onglet : cette route rend la session d'impersonation
 * inopérante côté serveur (clôture de la ligne impersonation_sessions,
 * ended_by = 'tab-close'). Au prochain chargement de la page, /users/me
 * détecte qu'aucune session d'impersonation n'est active pour ce JWT et
 * renvoie le profil de l'ADMIN d'origine : le frontend purge alors le JWT
 * d'impersonation (clearSession) — plus de bannière, retour à l'admin.
 *
 * Idempotente et silencieuse (204) : un beacon ne doit jamais échouer ni
 * bloquer la fermeture de l'onglet.
 */
async function endImpersonation(req, res, next) {
  try {
    // Pas de session d'impersonation en cours (claim absente) : rien à faire.
    if (!req.impersonatedBy || !req.impersonatedBy.id) {
      return res.status(204).end();
    }

    // IDENTIFIANT D'ONGLET : le beacon ne clôture QUE la session d'impersonation
    // portée par CET onglet (tab_id = sessionStorage frontend, survit au
    // refresh F5 du même onglet, absent dans un nouvel onglet).
    //   - tabId fourni ET session trouvée pour cet onglet : clôture de CETTE
    //     session uniquement — les sessions des AUTRES onglets (même admin +
    //     cible) restent actives.
    //   - tabId fourni mais AUCUNE session pour cet onglet : l'impersonation a
    //     déjà été levée (bouton « Quitter » d'un autre onglet, fermeture
    //     antérieure…) — 204 silencieux, RIEN n'est clôturé : un onglet qui ne
    //     porte pas l'impersonation ne doit jamais la couper.
    //   - tabId ABSENT (repli : session historique sans tab_id, ou client
    //     ancien) : clôture par admin + cible — comportement d'origine.
    const tabId = req.body && req.body.tabId ? String(req.body.tabId).slice(0, 64) : null;
    let closed = false;
    try {
      if (tabId) {
        const { rows } = await query(
          `UPDATE impersonation_sessions
           SET ended_at = now(), ended_by = 'tab-close'
           WHERE admin_id = $1 AND target_id = $2 AND tab_id = $3 AND ended_at IS NULL`,
          [req.impersonatedBy.id, req.user.id, tabId]
        );
        closed = rows.length > 0;
      } else {
        const { rows } = await query(
          `UPDATE impersonation_sessions
           SET ended_at = now(), ended_by = 'tab-close'
           WHERE admin_id = $1 AND target_id = $2 AND tab_id IS NULL AND ended_at IS NULL`,
          [req.impersonatedBy.id, req.user.id]
        );
        closed = rows.length > 0;
      }
    } catch (e) {
      // Table absente (migration non jouée) : le beacon doit toujours répondre
      // 204 pour ne pas bloquer la fermeture — repli silencieux.
      console.warn('[AUDIT] Clôture impersonation_sessions impossible :', e.message);
    }

    if (closed) {
      console.log(
        `[AUDIT] Admin ${req.impersonatedBy.login} impersonation of ${req.user.login} ended on tab close` +
          (tabId ? ` (onglet ${tabId})` : '')
      );
    }

    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
}

module.exports = { impersonate, stopImpersonate, endImpersonation };
