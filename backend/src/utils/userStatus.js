/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

/**
 * Masquage partiel de l'adresse e-mail (colonne « Email » de la page
 * « Gestion des utilisateurs ») :
 *   - partie locale (avant @) : 1er + dernier caractère conservés, le reste
 *     rempli d'astérisques ;
 *   - domaine (après @) : 1er caractère du nom de domaine conservé, le reste
 *     du nom de domaine rempli d'astérisques, puis « . » + extension masquée
 *     (dernier caractère conservé, le reste en astérisques).
 * Exemple : irwin@igerarts.be -> i***n@i*******.*e
 *
 * Chaînes courtes et valeurs manquantes gérées proprement (jamais d'erreur) :
 *   - null / undefined / chaîne vide  -> '' (le frontend affiche « — ») ;
 *   - local de 1 caractère            -> conservé tel quel (aucun astérisque) ;
 *   - local de 2 caractères           -> les deux conservés ;
 *   - domaine sans point              -> 1er caractère + astérisques ;
 *   - extension de 1 caractère        -> « . » + ce caractère.
 * @param {string|null|undefined} email
 * @returns {string}
 */
function maskEmail(email) {
  const value = String(email || '').trim();
  if (!value) return '';
  const at = value.lastIndexOf('@');
  if (at <= 0) return '*'.repeat(Math.min(value.length, 8));
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);

  // Partie locale : 1er + dernier caractère, astérisques à l'intérieur.
  let maskedLocal;
  if (local.length <= 2) {
    maskedLocal = local;
  } else {
    maskedLocal = `${local[0]}${'*'.repeat(local.length - 2)}${local[local.length - 1]}`;
  }

  // Domaine : 1er caractère du nom de domaine + astérisques, puis « . » +
  // extension masquée (dernier caractère conservé, le reste en astérisques —
  // ex. « be » -> « *e »). Le point est conservé tel quel.
  const dot = domain.lastIndexOf('.');
  let maskedDomain;
  if (dot <= 0) {
    maskedDomain = domain.length <= 1 ? domain : `${domain[0]}${'*'.repeat(domain.length - 1)}`;
  } else {
    const name = domain.slice(0, dot);
    const ext = domain.slice(dot + 1);
    const maskedName = name.length <= 1 ? name : `${name[0]}${'*'.repeat(name.length - 1)}`;
    const maskedExt = ext.length <= 1 ? ext : `${'*'.repeat(ext.length - 1)}${ext[ext.length - 1]}`;
    maskedDomain = `${maskedName}.${maskedExt}`;
  }

  return `${maskedLocal}@${maskedDomain}`;
}

// Seuils des règles de statut (colonne « Statut » de la page admin) :
//   1 mois  — délai après created_at au-delà duquel un membre qui n'a JAMAIS
//             changé son mot de passe est considéré Inactif ;
//   6 mois  — délai sans connexion (last_login_at CONNUE et ancienne) au-delà
//             duquel un membre AYANT changé son mot de passe est Inactif.
const ONE_MONTH_MS = 30 * 24 * 60 * 60 * 1000;
const SIX_MONTHS_MS = 180 * 24 * 60 * 60 * 1000;

/** Parse une valeur date (string / Date) en millisecondes, ou null si illisible. */
function toMillis(value) {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

/** Formate une date (ms) pour le log de vérification, ou « null ». */
function fmtDate(ms) {
  return ms === null ? 'null' : new Date(ms).toISOString();
}

/**
 * Statut calculé d'un compte (colonne « Statut » de la page « Gestion des
 * utilisateurs ») + raison lisible (pour le log de vérification backend).
 * Données d'entrée : ligne `users` brute (snake_case) —
 * role, created_at, last_login_at, password_changed_at.
 *
 * Règles EXACTES (ordre de priorité strict) :
 *   0. 'special'  — Administrateur (role === 'admin') : statut Spécial
 *                   (badge bleu ciel), sans aucune autre vérification ;
 *   1. 'inactive' — Membre inscrit depuis AU MOINS 1 mois (created_at <=
 *                   now - 1 mois) ET qui n'a JAMAIS changé son mot de passe
 *                   (password_changed_at NULL — jamais passé « Actif ») ;
 *   2. 'inactive' — Membre AYANT changé son mot de passe dont la DERNIÈRE
 *                   CONNEXION CONNUE (last_login_at) est <= now - 6 mois.
 *                   NB : last_login_at NULL (jamais tracé / colonne ajoutée
 *                   après les connexions) NE suffit PAS à marquer Inactif —
 *                   on ne peut pas prouver 6 mois d'inactivité réelle sans
 *                   une date de dernière connexion connue ; le compte reste
 *                   alors Actif (règle 3). C'est exactement le cas Lenny /
 *                   Christel : mot de passe changé + activité récente, mais
 *                   last_login_at NULL -> Actif (vert), pas Inactif.
 *   3. 'active'   — Membre ayant changé son mot de passe et ne tombant pas
 *                   sous la règle d'inactivité de 6 mois sans connexion
 *                   (dernière connexion connue < 6 mois, ou inconnue) ;
 *   4. 'registered' — Membre inscrit depuis MOINS d'1 mois qui n'a PAS ENCORE
 *                   changé son mot de passe.
 * @param {object} row ligne users (role, created_at, last_login_at, password_changed_at)
 * @returns {{ status: 'special'|'active'|'inactive'|'registered', reason: string }}
 */
function explainUserStatus(row) {
  const r = row || {};

  // Règle 0 — Administrateur : statut Spécial, toujours.
  if (r.role === 'admin') {
    return { status: 'special', reason: 'role=admin -> Spécial' };
  }

  const now = Date.now();
  const createdAt = toMillis(r.created_at);
  const lastLoginAt = toMillis(r.last_login_at);
  const passwordChangedAt = toMillis(r.password_changed_at);

  // « A changé son mot de passe » : onboarding forcé validé, lien
  // « mot de passe oublié » consommé ou changement depuis le profil —
  // les trois points d'écriture posent users.password_changed_at.
  const hasChangedPassword = passwordChangedAt !== null;

  if (!hasChangedPassword) {
    // Règle 1 vs règle 4 : inscrit depuis au moins 1 mois -> Inactif ;
    // sinon (moins d'1 mois, mot de passe jamais changé) -> Inscrit.
    // created_at manquant/illisible : on ne peut pas prouver le délai d'un
    // mois -> repli sur « registered » (jamais d'erreur).
    if (createdAt !== null && now - createdAt >= ONE_MONTH_MS) {
      return {
        status: 'inactive',
        reason: `inscrit depuis ${fmtDate(createdAt)} (>= 1 mois) sans AVOIR JAMAIS changé son mot de passe -> Inactif`,
      };
    }
    return {
      status: 'registered',
      reason: `inscrit depuis ${fmtDate(createdAt)} (< 1 mois) sans avoir encore changé son mot de passe -> Inscrit`,
    };
  }

  // Mot de passe changé : règle 2 vs règle 3.
  //   - dernière connexion CONNUE (last_login_at != null) et >= 6 mois
  //     -> Inactif ;
  //   - sinon (dernière connexion connue < 6 mois, OU last_login_at NULL —
  //     inconnue, on ne peut pas prouver 6 mois d'inactivité réelle)
  //     -> Actif.
  if (lastLoginAt !== null && now - lastLoginAt >= SIX_MONTHS_MS) {
    return {
      status: 'inactive',
      reason: `mot de passe changé (${fmtDate(passwordChangedAt)}) mais dernière connexion connue ${fmtDate(lastLoginAt)} (>= 6 mois sans connexion) -> Inactif`,
    };
  }
  if (lastLoginAt === null) {
    return {
      status: 'active',
      reason: `mot de passe changé (${fmtDate(passwordChangedAt)}) et dernière connexion inconnue (last_login_at NULL — non prouvable >= 6 mois) -> Actif`,
    };
  }
  return {
    status: 'active',
    reason: `mot de passe changé (${fmtDate(passwordChangedAt)}) et dernière connexion ${fmtDate(lastLoginAt)} (< 6 mois) -> Actif`,
  };
}

/**
 * Statut calculé d'un compte (colonne « Statut » de la page « Gestion des
 * utilisateurs »). Version sans raison — déléguée à explainUserStatus.
 * @param {object} row ligne users (role, created_at, last_login_at, password_changed_at)
 * @returns {'special'|'active'|'inactive'|'registered'}
 */
function computeUserStatus(row) {
  return explainUserStatus(row).status;
}

/**
 * Pourcentage de stockage DB utilisé par un compte (colonne « Volume DB » de
 * la page « Gestion des utilisateurs ») : octets stockés en base pour ce
 * compte rapportés à la taille allouée (quota).
 *   - quota nul / négatif / illisible -> 0 (jamais de division par zéro) ;
 *   - résultat arrondi à 1 décimale (ex. 0.8 -> affiché « 0,8 % » en fr).
 * @param {number|string|null} dbBytes octets stockés (tables de collection)
 * @param {number|string|null} quotaBytes taille allouée (octets)
 * @returns {number}
 */
function computeStoragePercent(dbBytes, quotaBytes) {
  const used = Number(dbBytes);
  const quota = Number(quotaBytes);
  if (!Number.isFinite(used) || used <= 0) return 0;
  if (!Number.isFinite(quota) || quota <= 0) return 0; // quota nul -> 0 %
  return Math.round((used / quota) * 1000) / 10;
}

module.exports = { maskEmail, computeUserStatus, explainUserStatus, computeStoragePercent };
