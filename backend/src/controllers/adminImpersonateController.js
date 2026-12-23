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
    // Garde 2bis — COMPTES INVITÉS (guest_readonly) : jamais impersonnables.
    // Un invité est un compte de consultation créé depuis un partage à une
    // adresse e-mail externe : il n'a aucun droit d'hébergement et son accès
    // se limite strictement aux bibliothèques qui lui sont partagées.
    if (target.role === 'guest_readonly') {
      return res.status(403).json({ error: 'Un compte invité (consultation) ne peut pas être incarné.' });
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
    // fermeture par admin + cible). `expires_at` = LEASE courte durée (90 s)
    // renouvelé par le heartbeat des onglets ouverts (POST /stop-impersonate/
    // heartbeat) : si le navigateur CRASHE sans beacon, le lease expire et /me
    // considère l'impersonation comme levée — un crash ne peut plus la laisser
    // bloquée indéfiniment. Échec toléré (table absente si migration non
    // jouée) : l'impersonation elle-même reste fonctionnelle via le JWT seul.
    try {
      await query(
        `INSERT INTO impersonation_sessions (admin_id, target_id, tab_id, expires_at, last_seen_at)
         VALUES ($1, $2, $3, now() + interval '90 seconds', now())`,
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
 * FENÊTRE DE GRÂCE SERVEUR (3 s) : le beacon de fermeture ne clôture PAS
 * immédiatement — il pose `ending_at = now() + 3 s`. Un F5 recharge l'onglet
 * en < 3 s et son takeover/heartbeat ANNULE la fermeture (ending_at = NULL) ;
 * idem pour un nouvel onglet qui prend la main. Si aucun heartbeat/takeover ne
 * répond dans la fenêtre, /me considère la session comme close. C'est ce
 * mécanisme (et non un timer client) qui absorbe le F5 et l'ouverture d'un
 * nouvel onglet : il fonctionne même si le beacon arrive APRÈS le rechargement.
 */
const GRACE_WINDOW_SQL = "interval '3 seconds'";

/**
 * POST /api/admin/stop-impersonate/end
 * FERMETURE AUTOMATIQUE de l'impersonation à la fermeture d'onglet /
 * navigateur. Appelée par le frontend via sendBeacon / fetch(keepalive)
 * UNIQUEMENT quand l'onglet disparaît VRAIMENT (pagehide !persisted /
 * beforeunload) — jamais sur une navigation interne : cf.
 * stopImpersonationTracking dans frontend/src/services/impersonationTabs.js.
 *
 * Le JWT d'impersonation est stocké en localStorage et survivrait à la
 * fermeture de l'onglet : cette route rend la session d'impersonation
 * inopérante côté serveur (clôture de la ligne impersonation_sessions,
 * ended_by = 'tab-close'). Au prochain chargement de la page, /users/me
 * détecte qu'aucune session d'impersonation n'est active pour ce JWT et
 * renvoie le profil de l'ADMIN d'origine : le frontend purge alors le JWT
 * d'impersonation (clearSession) — plus de bannière, retour à l'admin.
 *
 * CIBLÉE PAR ONGLET : le body porte `tabId` (identifiant unique d'onglet —
 * sessionStorage frontend, survit au refresh F5 du même onglet, absent dans un
 * nouvel onglet). Seule la session d'impersonation portée par CET onglet est
 * concernée ; un onglet qui ne porte pas l'impersonation (ou un autre onglet)
 * ne déclenche AUCUNE clôture.
 *
 * FENÊTRE DE GRÂCE : `last=true` (fermeture réelle) → `ending_at = now() + 3 s`
 * au lieu de la clôture immédiate — un F5 ou un nouvel onglet qui prend la
 * main (takeover/heartbeat) annule la fermeture dans la fenêtre. Sans `last`
 * (repli client ancien) : clôture immédiate, comportement historique.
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

    const body = req.body || {};
    const tabId = body.tabId ? String(body.tabId).slice(0, 64) : null;
    const last = Boolean(body.last);
    // Horodatage du beacon (côté serveur) : la fenêtre de grâce n'est posée QUE
    // si aucun onglet n'a répondu APRÈS cet instant (last_seen_at < sentAt) —
    // neutralise la course « F5 : le beacon du document précédent arrive après
    // le rechargement » (le takeover/heartbeat du document rechargé a déjà
    // avancé last_seen_at au-delà de sentAt → pas de fenêtre posée).
    const sentAt = new Date();
    let closed = false;
    try {
      if (tabId) {
        if (last) {
          // FERMETURE EN ATTENTE : fenêtre de grâce — annulée par le premier
          // heartbeat/takeover du document rechargé (F5) ou d'un nouvel onglet.
          const { rows } = await query(
            `UPDATE impersonation_sessions
             SET ending_at = now() + ${GRACE_WINDOW_SQL}
             WHERE admin_id = $1 AND target_id = $2 AND tab_id = $3
               AND ended_at IS NULL AND ending_at IS NULL
               AND (last_seen_at IS NULL OR last_seen_at < $4)`,
            [req.impersonatedBy.id, req.user.id, tabId, sentAt]
          );
          closed = rows.length > 0;
        } else {
          const { rows } = await query(
            `UPDATE impersonation_sessions
             SET ended_at = now(), ended_by = 'tab-close'
             WHERE admin_id = $1 AND target_id = $2 AND tab_id = $3 AND ended_at IS NULL`,
            [req.impersonatedBy.id, req.user.id, tabId]
          );
          closed = rows.length > 0;
        }
      } else {
        // Repli : session historique sans tab_id (ou client ancien) — clôture
        // par admin + cible, comportement d'origine.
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
      // Log explicite de la clôture. En repli dégradé (jeton expiré ou compte
      // cible supprimé/désactivé — cf. lenientAuthenticate), le login de la
      // cible n'est plus disponible : on retombe sur l'id pour que l'audit
      // reste exploitable.
      const targetLabel = req.user.login || `id ${req.user.id}`;
      console.log(
        `[AUDIT] Impersonation clôturée à la fermeture d'onglet — admin ${req.impersonatedBy.login} ` +
          `(id ${req.impersonatedBy.id}), cible ${targetLabel}, ` +
          (last ? 'fermeture en attente (fenêtre de grâce 3 s)' : 'clôture immédiate') +
          (tabId ? `, onglet ${tabId}` : '') +
          (req.authDegraded ? ' [auth dégradée : jeton expiré ou compte cible indisponible]' : '')
      );
    }

    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/admin/stop-impersonate/heartbeat
 * HEBARTBEAT D'ONGLET — appelé par chaque onglet qui porte l'impersonation au
 * chargement / F5 puis toutes les 30 s (fetch keepalive, cf.
 * startImpersonationTracking dans frontend/src/services/impersonationTabs.js).
 *
 * Effets (idempotents) sur la session d'impersonation de CET onglet :
 *   - renouvelle le LEASE `expires_at = now() + 90 s` : si le navigateur
 *     CRASHE sans beacon, plus aucun heartbeat n'arrive, le lease expire et
 *     /me considère l'impersonation comme levée — un crash ne peut plus la
 *     laisser bloquée indéfiniment ;
 *   - ANNULE toute fermeture en attente (`ending_at = NULL`) : c'est ce qui
 *     absorbe un F5 (le beacon du document précédent arrive parfois après le
 *     rechargement) et la reprise de main d'un nouvel onglet.
 *
 * CIBLÉE PAR ONGLET : seule la session dont tab_id correspond à l'onglet qui
 * heartbeat est touchée — un onglet qui ne porte pas l'impersonation n'a
 * AUCUN effet. Idempotente et silencieuse (204) : un heartbeat ne doit jamais
 * échouer ni bloquer la page.
 */
async function heartbeatImpersonation(req, res, next) {
  try {
    if (!req.impersonatedBy || !req.impersonatedBy.id) {
      return res.status(204).end();
    }
    const tabId = req.body && req.body.tabId ? String(req.body.tabId).slice(0, 64) : null;
    if (!tabId) {
      // Repli historique (session sans tab_id) : on renouvelle quand même le
      // lease par admin + cible — jamais de faux négatif.
      try {
        await query(
          `UPDATE impersonation_sessions
           SET expires_at = now() + interval '90 seconds', ending_at = NULL, last_seen_at = now()
           WHERE admin_id = $1 AND target_id = $2 AND tab_id IS NULL AND ended_at IS NULL`,
          [req.impersonatedBy.id, req.user.id]
        );
      } catch (e) {
        console.warn('[AUDIT] Heartbeat impersonation_sessions impossible :', e.message);
      }
      return res.status(204).end();
    }
    try {
      await query(
        `UPDATE impersonation_sessions
         SET expires_at = now() + interval '90 seconds', ending_at = NULL, last_seen_at = now()
         WHERE admin_id = $1 AND target_id = $2 AND tab_id = $3 AND ended_at IS NULL`,
        [req.impersonatedBy.id, req.user.id, tabId]
      );
    } catch (e) {
      console.warn('[AUDIT] Heartbeat impersonation_sessions impossible :', e.message);
    }
    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/admin/stop-impersonate/takeover
 * REPRISE DE MAIN — appelé par un onglet qui DÉCOUVRE une impersonation active
 * qu'il ne porte pas encore en base :
 *   - NOUVEL ONGLET sur la même origine : le JWT d'impersonation est partagé
 *     (localStorage) mais le tab_id de la session en base est celui du 1er
 *     onglet ; sans reprise, la fermeture ULTIME (le beacon du dernier onglet
 *     restant) ne ciblerait plus la session ;
 *   - DERNIER SURVIVANT après la fermeture d'un autre onglet (BroadcastChannel
 *     « tab-left ») : même besoin.
 *
 * Effets (idempotents) :
 *   - ré-association de la session au tabId courant (UPDATE tab_id) — la
 *     session reste ACTIVE (ended_at inchangé) ;
 *   - annulation de toute fermeture en attente (`ending_at = NULL`) : un F5 ou
 *     une reprise dans la fenêtre de grâce sauve l'impersonation.
 *
 * CIBLÉE PAR ONGLET : seule la session de CETTE paire (admin, cible) est
 * touchée — jamais celle d'un autre admin/cible. Idempotente et silencieuse
 * (204).
 */
async function takeoverImpersonation(req, res, next) {
  try {
    if (!req.impersonatedBy || !req.impersonatedBy.id) {
      return res.status(204).end();
    }
    const tabId = req.body && req.body.tabId ? String(req.body.tabId).slice(0, 64) : null;
    if (!tabId) {
      return res.status(204).end();
    }
    try {
      await query(
        `UPDATE impersonation_sessions
         SET tab_id = $3, ending_at = NULL, expires_at = now() + interval '90 seconds', last_seen_at = now()
         WHERE admin_id = $1 AND target_id = $2 AND ended_at IS NULL`,
        [req.impersonatedBy.id, req.user.id, tabId]
      );
    } catch (e) {
      console.warn('[AUDIT] Takeover impersonation_sessions impossible :', e.message);
    }
    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
}

module.exports = { impersonate, stopImpersonate, endImpersonation, heartbeatImpersonation, takeoverImpersonation };
