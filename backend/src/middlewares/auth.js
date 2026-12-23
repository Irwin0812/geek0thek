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

/**
 * Middleware d'authentification JWT (Bearer Token).
 * Vérifie la signature du jeton puis que le compte existe encore.
 * Attache l'utilisateur courant à req.user.
 */
async function authenticate(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const [scheme, token] = header.split(' ');

    if (scheme !== 'Bearer' || !token) {
      return res.status(401).json({ error: 'Authentification requise.' });
    }

    const payload = jwt.verify(token, env.jwt.secret);

    const { rows } = await query(
      `SELECT id, login, role, first_name, last_name, email, is_public, is_active,
              avatar_url, language, theme, must_change_password
       FROM users WHERE id = $1`,
      [payload.sub]
    );

    if (!rows[0]) {
      return res.status(401).json({ error: 'Compte inexistant.' });
    }

    // Compte désactivé par un administrateur : session refusée.
    if (!rows[0].is_active) {
      return res.status(401).json({ error: 'Compte désactivé. Contactez un administrateur.' });
    }

    req.user = rows[0];
    // Impersonation : la claim `impersonatedBy` du JWT (posée par
    // POST /api/admin/impersonate/:userId) identifie l'administrateur d'origine
    // derrière la session. Exposé à toutes les routes pour que /auth/me et
    // /users/me puissent signaler l'impersonation en cours au frontend, et
    // que les gardes ci-dessous (requireNotImpersonating / requireImpersonating)
    // fonctionnent. null si la session est « normale ».
    req.impersonatedBy = payload.impersonatedBy || null;
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Session invalide ou expirée.' });
  }
}

/**
 * Authentification TOLÉRANTE — dédiée au beacon de FERMETURE D'ONGLET
 * (POST /api/admin/stop-impersonate/end, envoyé par le frontend via
 * navigator.sendBeacon / fetch keepalive à la fermeture de l'onglet).
 *
 * Un beacon est un signal « fire-and-forget » : il ne doit JAMAIS échouer ni
 * bloquer la fermeture de l'onglet. Le middleware `authenticate` strict renvoie
 * 401 dès que le JWT est expiré (durée de vie 7 j — réaliste pour un onglet
 * d'impersonation laissé ouvert) ou que le compte CIBLE a été supprimé /
 * désactivé entre-temps : dans ces cas la requête ne atteint jamais le
 * contrôleur et la session d'impersonation n'est JAMAIS clôturée en base. Ce
 * middleware ne renvoie donc JAMAIS 401 :
 *   - il tente d'abord une vérification COMPLÈTE du JWT (signature + compte
 *     cible existant et actif) — le cas nominal ;
 *   - en cas d'échec (jeton expiré/invalide, compte supprimé/désactivé), il
 *     retombe sur un décodage SANS vérification pour extraire `sub` (cible) et
 *     la claim `impersonatedBy` (admin d'origine), afin de pouvoir tout de même
 *     clôturer la session d'impersonation en base. `req.authDegraded = true`
 *     signale ce repli (le contrôleur journalise alors l'id à défaut du login).
 * Sécurité : le repli ne fait que CLÔTURER une session d'impersonation (retour
 * à l'admin — direction sûre) et exige de connaître le JWT exact (sub + claim +
 * tabId) ; il n'accorde aucun accès.
 */
async function lenientAuthenticate(req, res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');

  if (scheme === 'Bearer' && token) {
    try {
      // Cas nominal : JWT valide + compte cible existant et actif.
      const payload = jwt.verify(token, env.jwt.secret);
      const { rows } = await query(
        `SELECT id, login, role, first_name, last_name, email, is_public, is_active,
                avatar_url, language, theme, must_change_password
         FROM users WHERE id = $1`,
        [payload.sub]
      );
      if (rows[0] && rows[0].is_active) {
        req.user = rows[0];
        req.impersonatedBy = payload.impersonatedBy || null;
        return next();
      }
      // Compte supprimé/désactivé : on retombe sur le repli dégradé ci-dessous.
    } catch (err) {
      // Jeton expiré/invalide : on retombe sur le repli dégradé ci-dessous.
    }

    // Repli dégradé : décodage SANS vérification pour extraire sub + claim,
    // afin de clôturer la session d'impersonation en base malgré un jeton
    // expiré ou un compte disparu.
    try {
      const payload = jwt.decode(token);
      if (payload && payload.sub != null) {
        req.user = { id: payload.sub, login: null };
        req.impersonatedBy = payload.impersonatedBy || null;
        req.authDegraded = true;
      }
    } catch (_) {
      // Jeton illisible : rien à clôturer — on laisse passer (204 silencieux).
    }
  }

  // Pas de jeton exploitable : rien à clôturer — on laisse passer (204).
  return next();
}

/**
 * Restreint l'accès aux administrateurs (à utiliser après authenticate).
 */
function requireAdmin(req, res, next) {
  if (req.user && req.user.role === 'admin') {
    return next();
  }
  return res.status(403).json({ error: 'Accès réservé aux administrateurs.' });
}

/**
 * Sécurité à la première connexion (onboarding) : refuse TOUTE requête
 * applicative tant que le compte porte le drapeau must_change_password =
 * TRUE (identifiants de première installation non encore changés). Le seul
 * chemin autorisé est POST /api/auth/onboarding (déclaré AVANT ce garde,
 * sans passer par lui) : nouveau mot de passe obligatoire + pseudo de
 * login personnalisable. Renvoie 403 avec le code « must-change-password »
 * que le frontend intercepte pour afficher la page de forçage.
 */
function requirePasswordChanged(req, res, next) {
  if (req.user && req.user.must_change_password === true) {
    return res.status(403).json({ code: 'must-change-password', error: 'Modification du mot de passe requise.' });
  }
  return next();
}

/**
 * ISOLATION DES COMPTES INVITÉS (guest_readonly) : refuse TOUTE mutation,
 * export/import, partage et gestion de profil pour le rôle guest_readonly.
 * À placer APRÈS authenticate sur les routes de collection / export / users.
 * Les lectures restent gérées par canConsult (partages library_shares).
 */
function requireNotGuest(req, res, next) {
  if (req.user && req.user.role === 'guest_readonly') {
    return res.status(403).json({ error: 'Compte de consultation en lecture seule : action non autorisée.' });
  }
  return next();
}

/**
 * Contrôleur d'accès aux objets d'une collection (disque / BD) :
 * renvoie true si l'utilisateur courant est l'ADMIN (accès global) ou le
 * PROPRIÉTAIRE du document. S'applique aux contrôles de lecture/écriture.
 */
function canEditItem(user, ownerId) {
  return user.role === 'admin' || String(user.id) === String(ownerId);
}

/**
 * Accès EN CONSULTATION à la collection d'un autre utilisateur (lecture seule).
 * Renvoie true si l'utilisateur courant est :
 *   - l'ADMIN (accès global), OU
 *   - le PROPRIÉTAIRE de la collection, OU
 *   - un DESTINATAIRE d'un partage de bibliothèque (table `library_shares`)
 *     portant sur le scope demandé.
 * @param {object} user      utilisateur courant (req.user)
 * @param {number} ownerId   id du propriétaire de la collection consultée
 * @param {string} [scope]   « vinyls » | « comics » | « all » (défaut « all »)
 */
async function canConsult(user, ownerId, scope = 'all') {
  if (user.role === 'admin' || String(user.id) === String(ownerId)) return true;
  try {
    const { rows } = await query(
      `SELECT 1 FROM library_shares
       WHERE owner_id = $1 AND granted_to_id = $2 AND scope IN ($3, 'all')
       LIMIT 1`,
      [ownerId, user.id, scope]
    );
    return rows.length > 0;
  } catch {
    // Table absente (base non migrée) : on retombe sur propriétaire/admin.
    return false;
  }
}

module.exports = { authenticate, lenientAuthenticate, requireAdmin, requirePasswordChanged, requireNotGuest, canEditItem, canConsult };
