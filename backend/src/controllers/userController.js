/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const env = require('../config/env');
const { query } = require('../config/db');
const { validatePassword } = require('../utils/password');
const emailService = require('../utils/emailService');
const totp = require('../utils/totp');
const { convertFileToWebP } = require('../utils/imageProcessor');
// Masquage partiel de l'e-mail + statut calculé (Spécial / Actif / Inscrit /
// Inactif) + pourcentage de stockage DB — colonnes « Email », « Statut » et
// « Volume DB » de la page « Gestion des utilisateurs ».
const { maskEmail, computeUserStatus, explainUserStatus, computeStoragePercent } = require('../utils/userStatus');
// Service GÉNÉRIQUE de nettoyage des fichiers d'image uploadés (suppression
// physique + garde avatar) — partagé par toutes les entités.
const { deleteAvatarFile } = require('../utils/imageCleanupService');

// ------------------------------------------------------------
// Helpers
// ------------------------------------------------------------

function mapUser(row) {
  return {
    id: row.id,
    login: row.login,
    role: row.role,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    phone: row.phone,
    bio: row.bio,
    isPublic: row.is_public,
    // Partage granulaire de la visibilité publique (disques / BD)
    shareVinyls: Boolean(row.share_vinyls !== false),
    shareComics: Boolean(row.share_comics !== false),
    isActive: Boolean(row.is_active),
    // Sécurité à la première connexion : TRUE tant que le compte n'a pas
    // changé ses identifiants de première installation (onboarding forcé).
    mustChangePassword: row.must_change_password === true,
    // 2FA (Google Authenticator / TOTP) : TRUE si l'authentification à deux
    // facteurs est activée sur le compte (colonne users.totp_enabled).
    totpEnabled: row.totp_enabled === true,
    // Statut de donateur (soutien au projet) : TRUE dès qu'un don PayPal est
    // enregistré / validé pour le compte (POST /api/users/donation).
    isDonor: row.is_donor === true,
    // Langue préférée (code ISO 639-1) : « en » en dépit de toute valeur NULL
    // résiduelle (la colonne est NOT NULL DEFAULT 'en' depuis la migration
    // users.language-default-en).
    language: row.language || 'en',
    // Thème visuel préféré (cf. THEMES) : « dark » en dépit de toute valeur
    // NULL résiduelle (la colonne est NOT NULL DEFAULT 'dark' depuis la
    // migration users.theme). L'ex-clé « light » (thème « Moderne », renommé
    // « Médiathèque ») est résolue vers « library ».
    theme: migrateTheme(row.theme || 'dark'),
    avatarUrl: row.avatar_url || null,
    gender: row.gender || null,
    birthDate: row.birth_date || null,
    address: row.address || null,
    country: row.country || null,
    createdAt: row.created_at,
    // Compteur de disques : plus affiché dans le tableau (colonnes de
    // collections retirées) mais toujours exposé — la modale de suppression
    // l'utilise pour le message « et X disque(s) seront supprimés ».
    vinylCount: row.vinyl_count !== undefined ? Number(row.vinyl_count) : null,
    // Dernière connexion (colonne users.last_login_at) — exposée telle quelle ;
    // NULL = jamais connecté.
    lastLoginAt: row.last_login_at || null,
    // E-mail MASQUÉ partiellement (jamais l'adresse complète dans la liste
    // admin) : 1er + dernier caractère de la partie locale conservés, astérisques
    // à l'intérieur ; domaine : 1er caractère + astérisques, « . » + dernier
    // caractère de l'extension (ex. irwin@igerarts.be -> i***n@i*******.*e).
    // '' si l'e-mail est manquant (le frontend affiche alors « — »).
    emailMasked: maskEmail(row.email),
    // Statut calculé (cf. utils/userStatus.js) — règles exactes :
    //   'special'    — administrateur (role = 'admin') ;
    //   'inactive'   — membre inscrit depuis >= 1 mois sans AVOIR JAMAIS
    //                  changé son mot de passe, OU membre ayant changé son
    //                  mot de passe mais sans connexion depuis >= 6 mois ;
    //   'active'     — membre ayant changé son mot de passe (et connecté
    //                  depuis moins de 6 mois) ;
    //   'registered' — membre inscrit depuis < 1 mois sans avoir encore
    //                  changé son mot de passe.
    status: computeUserStatus(row),
    // Volume DB : octets stockés en base pour ce compte (tables de
    // collection, pg_column_size) + quota alloué + pourcentage utilisé
    // (colonne « Volume DB » de la page admin — ex. 0.8 -> « 0,8 % »).
    dbStorageBytes: Number(row.db_storage_bytes || 0),
    storageQuotaBytes: Number(row.storage_quota_bytes || 0),
    storagePercent: computeStoragePercent(row.db_storage_bytes, row.storage_quota_bytes),
  };
}

// ------------------------------------------------------------
// Volume DB (colonne « Volume DB » de la page admin) : octets stockés en
// base pour un compte / quota alloué.
//   - octets : pg_column_size des lignes des tables de collection liées à
//     l'utilisateur via user_id (vinyls, comics, video_games,
//     books_magazines, tabletop_games, movies_series) ;
//   - quota  : users.storage_quota_bytes si défini explicitement, sinon la
//     valeur par défaut par utilisateur (env USER_STORAGE_QUOTA_MB, défaut
//     100 Mo). Quota nul/négatif -> le pourcentage est calculé à 0 %
//     (jamais de division par zéro, cf. computeStoragePercent).
// ------------------------------------------------------------
const DEFAULT_USER_STORAGE_QUOTA_BYTES = env.userStorageQuotaMb * 1024 * 1024;

/**
 * Enrichit chaque ligne users du SELECT admin avec db_storage_bytes /
 * storage_quota_bytes (une seule requête groupée par user_id — jamais de
 * N+1). Toute table de collection absente (base très ancienne) est ignorée
 * proprement : le volume reste calculé sur les tables présentes.
 */
async function attachDbStorage(rows) {
  if (!rows || rows.length === 0) return rows;
  const ids = rows.map((r) => Number(r.id));
  const tables = [
    'vinyls',
    'comics',
    'video_games',
    'books_magazines',
    'tabletop_games',
    'movies_series',
  ];
  const parts = [];
  for (const table of tables) {
    try {
      const { rows: exists } = await query(
        `SELECT to_regclass('public.${table}') AS reg`
      );
      if (!exists[0] || !exists[0].reg) continue; // table absente : ignorée
      parts.push(
        `(SELECT COALESCE(SUM(pg_column_size(t.*)), 0) FROM ${table} t WHERE t.user_id = u.id)`
      );
    } catch (_) {
      /* table illisible : ignorée (jamais d'échec de la liste admin) */
    }
  }
  if (parts.length === 0) parts.push('0');

  const { rows: usageRows } = await query(
    `SELECT u.id, ${parts.join(' + ')}::bigint AS db_storage_bytes
     FROM users u WHERE u.id = ANY($1::bigint[])`,
    [ids]
  );
  const usageById = new Map(usageRows.map((r) => [Number(r.id), Number(r.db_storage_bytes || 0)]));
  for (const row of rows) {
    row.db_storage_bytes = usageById.get(Number(row.id)) || 0;
    // Quota alloué : valeur explicite du compte, sinon défaut par utilisateur.
    const explicit = Number(row.storage_quota_bytes);
    row.storage_quota_bytes =
      Number.isFinite(explicit) && explicit > 0 ? explicit : DEFAULT_USER_STORAGE_QUOTA_BYTES;
  }
  return rows;
}

const BASE_SELECT = `
  SELECT u.id, u.login, u.role, u.first_name, u.last_name, u.email, u.phone,
         u.bio, u.is_public, u.share_vinyls, u.share_comics, u.is_active,
         u.must_change_password, u.totp_enabled, u.is_donor,
         u.avatar_url, u.language, u.theme, u.gender, u.birth_date, u.address, u.country,
         u.created_at, u.last_login_at, u.password_changed_at, u.storage_quota_bytes,
         (SELECT COUNT(*) FROM vinyls v WHERE v.user_id = u.id)::int AS vinyl_count
  FROM users u`;

// Règle de mot de passe assouplie : longueur minimale (8) + TOUS les
// caractères autorisés (lettres, chiffres, accents et symboles). La validation
// est centralisée dans utils/password.js (validatePassword) pour que tous les
// points d'entrée renvoient le même message clair portant sur le mot de passe.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GENDERS = ['H', 'F', 'O'];
// Langues supportées par l'interface (codes ISO 639-1, cf. frontend/src/i18n/i18n.js)
const LANGUAGES = ['fr', 'en', 'it', 'es', 'de', 'nl'];
// Thèmes visuels supportés (clé = valeur stockée dans users.theme ;
// cf. frontend/src/services/theme.js et frontend/src/themes/*.css) :
//   dark    — sombre (défaut de l'application)
//   library — médiathèque (lumineux, photo bg-library.jpg sous voile clair)
//   vinyl   — disquaire (tons bois, ambiance rétro)
//   comic       — bande dessinée (contrastes marqués)
//   comic-books — comic books (photo bg_comics.jpg en fond principal)
//   neon        — néon (ex-« Pastel », « pastel » : halos néon sur fond sombre)
const THEMES = ['dark', 'library', 'vinyl', 'comic', 'comic-books', 'neon'];

// Clés de thème obsolètes acceptées en entrée (préférences déjà stockées ou
// payloads d'anciens clients) et résolues vers leur remplaçante : l'ex-thème
// « Moderne » (« light ») est devenu « Médiathèque » (« library »), le retiré
// thème « cartoon » est remplacé par « Comic Books » (« comic-books »), et le
// remplacé thème « Pastel » (« pastel ») par « Néon » (« neon »).
const LEGACY_THEME_ALIASES = { light: 'library', cartoon: 'comic-books', pastel: 'neon' };

/** Réécrit une clé de thème obsolète en sa remplaçante (ex. « light » → « library »). */
function migrateTheme(theme) {
  const key = String(theme || '').trim().toLowerCase();
  return LEGACY_THEME_ALIASES[key] || key;
}

function cleanBirthDate(raw) {
  if (raw === null || raw === undefined || raw === '') return { value: null };
  const d = new Date(String(raw));
  if (Number.isNaN(d.getTime())) return { error: 'Date de naissance invalide (format attendu : AAAA-MM-JJ).' };
  const now = new Date();
  if (d.getTime() > now.getTime()) return { error: 'La date de naissance ne peut pas être dans le futur.' };
  return { value: d.toISOString().slice(0, 10) };
}

// NB : les deux helpers retournent TOUJOURS un objet { value } ou { error }
// (jamais une valeur brute, jamais null) : le code appelant peut toujours
// lire .error sans risquer « Cannot read properties of null ».
function cleanGender(raw) {
  if (raw === null || raw === undefined || raw === '') return { value: null };
  const g = String(raw).trim().toUpperCase();
  return GENDERS.includes(g) ? { value: g } : { error: 'Sexe invalide (attendu : H, F ou O).' };
}

/**
 * Nettoie la langue préférée (code ISO 639-1 en minuscules, ex. « fr », « en »).
 * La colonne étant NOT NULL, toute valeur invalide est refusée (jamais null).
 */
function cleanLanguage(raw) {
  const lang = String(raw).trim().toLowerCase();
  return LANGUAGES.includes(lang)
    ? { value: lang }
    : { error: `Langue invalide (attendue : ${LANGUAGES.join(' ou ')}).` };
}

/**
 * Nettoie le thème visuel préféré (une des clés de THEMES, insensible à la
 * casse). Les alias obsolètes (ex. « light » → « library », ex-« Moderne »
 * → « Médiathèque ») sont résolus vers leur remplaçante avant validation.
 * La colonne étant NOT NULL, toute valeur invalide est refusée (jamais null).
 */
function cleanTheme(raw) {
  const theme = migrateTheme(String(raw).trim().toLowerCase());
  return THEMES.includes(theme)
    ? { value: theme }
    : { error: `Thème invalide (attendu : ${THEMES.join(', ')}).` };
}

/**
 * Conduit à la suppression du fichier d'avatar local (le cas échéant).
 * Délégation au service GÉNÉRIQUE de nettoyage (imageCleanupService.
 * deleteAvatarFile) : garde stricte « /uploads/avatars/<fichier> » (jamais de
 * chemin imbriqué — protection contre toute traversée de répertoire).
 * Retourne true si un fichier a été supprimé.
 */
function removeAvatarFile(avatarUrl) {
  return deleteAvatarFile(avatarUrl);
}

/**
 * Récupère le fichier d'avatar uploadé, quelle que soit la stratégie multer
 * employée par la route :
 *   - uploadAvatar.single('avatar') -> req.file   (stratégie VALUE)
 *   - uploadAvatar.array('avatar')   -> req.files  (stratégie ARRAY)
 * Historiquement seul req.files était lu : avec .single() il reste undefined
 * et l'avatar n'était donc jamais enregistré (retour avatarUrl = null).
 * Renvoie l'objet fichier { path, ... } ou null.
 */
function getUploadedAvatarFile(req) {
  if (req.file && req.file.path) return req.file;
  if (req.files && req.files.length > 0 && req.files[0].path) return req.files[0];
  return null;
}

/**
 * Applique les champs de profil (identiques pour /me et PUT /:id) :
 * valide chaque champ présent et construit la clause SET paramétrée.
 * Retourne { values, fields } ou { error }.
 */
function profileUpdateFields(body) {
  const values = [];
  const fields = [];
  const set = (column, value) => {
    values.push(value);
    fields.push(`${column} = $${values.length}`);
  };
  if (body.email !== undefined) set('email', String(body.email).trim());
  if (body.login !== undefined) set('login', String(body.login).trim());
  if (body.lastName !== undefined) set('last_name', String(body.lastName).trim());
  if (body.firstName !== undefined) set('first_name', String(body.firstName).trim());
  if (body.phone !== undefined) set('phone', body.phone ? String(body.phone).trim() : null);
  if (body.bio !== undefined) set('bio', body.bio ? String(body.bio).trim() : null);
  if (body.isPublic !== undefined) {
    // JSON : vrai booléen ; multipart (avatars) : chaîne 'true' / 'false' —
    // 'false' non vide est vrai, d'où la conversion explicite.
    const raw = body.isPublic;
    set('is_public', raw === true || String(raw) === 'true');
  }
  // Partage granulaire : mêmes conversions booléen / 'true'/'false' que isPublic
  if (body.shareVinyls !== undefined) {
    const raw = body.shareVinyls;
    set('share_vinyls', raw === true || String(raw) === 'true');
  }
  if (body.shareComics !== undefined) {
    const raw = body.shareComics;
    set('share_comics', raw === true || String(raw) === 'true');
  }
  if (body.language !== undefined) {
    const l = cleanLanguage(body.language);
    if (l.error) return { error: l.error };
    set('language', l.value);
  }
  if (body.theme !== undefined) {
    const th = cleanTheme(body.theme);
    if (th.error) return { error: th.error };
    set('theme', th.value);
  }
  if (body.address !== undefined) set('address', body.address ? String(body.address).trim() : null);
  if (body.country !== undefined) set('country', body.country ? String(body.country).trim() : null);
  if (body.birthDate !== undefined) {
    const bd = cleanBirthDate(body.birthDate);
    if (bd.error) return { error: bd.error };
    set('birth_date', bd.value);
  }
  if (body.gender !== undefined) {
    const g = cleanGender(body.gender);
    if (g.error) return { error: g.error };
    set('gender', g.value);
  }
  return { values, fields };
}

/**
 * UPDATE users paramétré : `values` ne contient QUE les valeurs de la
 * clause SET ; l'id cible est ajouté ici pour la clause WHERE.
 * Toute valeur en trop (comme un id ajouté deux fois) créerait un
 * paramètre orphelin et l'erreur PostgreSQL
 * « could not determine data type of parameter $N » : d'où la
 * vérification systématique de l'alignement fields ↔ valeurs.
 */
async function updateUserRow(userId, fields, values) {
  if (fields.length !== values.length) {
    throw new Error(
      `[users] Désalignement SET : ${fields.length} champ(s) pour ${values.length} valeur(s).`
    );
  }
  fields.forEach((field, i) => {
    if (!field.endsWith(`$${i + 1}`)) {
      throw new Error(`[users] Placeholder SET invalide : « ${field} » (attendu : $${i + 1}).`);
    }
  });
  const params = [...values, userId];
  const { rows } = await query(
    `UPDATE users SET ${fields.join(', ')} WHERE id = $${params.length} RETURNING *`,
    params
  );
  return rows[0];
}

/**
 * Valide les informations d'identification courantes du compte :
 *  - le compte doit exister et être ACTIF (un compte désactivé ne peut
 *    plus se connecter, ni changer son mot de passe),
 *  - le mot de passe actuel doit être fourni et correct.
 * Retourne le hash du mot de passe courant, null si rien à faire,
 * ou { error, status } en cas d'échec.
 */
async function resolvePasswordChange(userId, currentPassword, newPassword) {
  if (!newPassword) return null;
  // Règle assouplie : longueur minimale + tous les caractères autorisés.
  const passwordError = validatePassword(newPassword);
  if (passwordError) {
    return { error: passwordError, status: 400 };
  }
  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [userId]);
  if (!rows[0]) return { error: 'Compte introuvable.', status: 404 };
  if (currentPassword === undefined || currentPassword === null || String(currentPassword) === '') {
    return { error: 'Mot de passe actuel requis pour changer le mot de passe.', status: 400 };
  }
  const ok = await bcrypt.compare(String(currentPassword), rows[0].password_hash);
  if (!ok) return { error: 'Mot de passe actuel incorrect.', status: 401 };
  return bcrypt.hash(String(newPassword), 10);
}

// ------------------------------------------------------------
// Routes
// ------------------------------------------------------------

/**
 * GET /api/users (admin) — liste tous les comptes.
 */
async function listUsers(req, res, next) {
  try {
    const { rows } = await query(`${BASE_SELECT} ORDER BY u.created_at ASC`);
    // Volume DB par compte (octets stockés + quota alloué) — colonne « Volume DB ».
    await attachDbStorage(rows);
    // VÉRIFICATION DU STATUT (colonne « Statut » de la page admin) : trace en
    // console, pour CHAQUE compte, le statut calculé ET la raison exacte qui
    // l'a produit (règle appliquée + dates utilisées). Permet de vérifier en
    // production que Lenny / Christel (mot de passe changé + activité récente,
    // last_login_at NULL) sont bien « Actif » et non « Inactif ». Non bloquant.
    for (const row of rows) {
      const { status, reason } = explainUserStatus(row);
      console.log(
        `[users] statut ${row.login} (${row.id}) -> ${status} :: ${reason}`
      );
    }
    return res.json({ users: rows.map(mapUser) });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/users/me — profil courant (compteurs de disques / BD inclus).
 * Impersonation : si la session porte la claim `impersonatedBy` (JWT délivré
 * par POST /api/admin/impersonate/:userId) ET que la session d'impersonation
 * est encore ACTIVE en base, le profil renvoyé est celui de la CIBLE, enrichi
 * de `impersonatedBy` ({ id, login } de l'admin d'origine) et
 * `isImpersonating: true` — c'est CET endpoint que le frontend appelle au
 * bootstrap (api.users.me) : la bannière « Impersonation en cours » s'affiche
 * donc dès le rechargement de page (refresh F5 — l'impersonation reste
 * active). Si la session a été clôturée (fermeture d'onglet / navigateur,
 * beacon POST /api/admin/stop-impersonate/end), le profil renvoyé est celui
 * de l'ADMIN d'origine : le frontend purge le JWT d'impersonation.
 */
async function getMe(req, res, next) {
  try {
    // FERMETURE AUTOMATIQUE : si le JWT porte la claim `impersonatedBy` mais
    // que la session d'impersonation a été clôturée côté serveur (fermeture
    // d'onglet / navigateur), on renvoie le profil de l'ADMIN d'origine —
    // le JWT d'impersonation est inopérant, le frontend le purge.
    if (req.impersonatedBy && req.impersonatedBy.id) {
      let ended = false;
      try {
        // ACTIVE = pas close ET lease non expiré (expires_at NULL = session
        // historique jamais expirée) ET hors fenêtre de grâce de fermeture
        // (ending_at NULL ou future — un F5 / nouvel onglet qui répond dans la
        // fenêtre annule la fermeture).
        const { rows: open } = await query(
          `SELECT 1 FROM impersonation_sessions
           WHERE admin_id = $1 AND target_id = $2 AND ended_at IS NULL
             AND (expires_at IS NULL OR expires_at > now())
             AND (ending_at IS NULL OR ending_at > now())
           LIMIT 1`,
          [req.impersonatedBy.id, req.user.id]
        );
        ended = open.length === 0;
      } catch {
        // Table absente (migration non jouée) : repli sur la claim seule.
      }
      if (ended) {
        // Fenêtre de grâce ÉCOULÉE sans réponse d'aucun onglet : clôture
        // effective de la session en attente (ended_by = 'tab-close') — l'audit
        // reste exact et l'index des sessions ouvertes ne s'encombre pas de
        // lignes zombies.
        try {
          await query(
            `UPDATE impersonation_sessions
             SET ended_at = now(), ended_by = 'tab-close', ending_at = NULL
             WHERE admin_id = $1 AND target_id = $2 AND ended_at IS NULL
               AND ending_at IS NOT NULL AND ending_at <= now()`,
            [req.impersonatedBy.id, req.user.id]
          );
        } catch { /* table absente — sans effet */ }
      }
      if (ended) {
        const { rows: adminRows } = await query(
          'SELECT * FROM users WHERE id = $1',
          [req.impersonatedBy.id]
        );
        if (adminRows[0]) {
          return res.json({ user: mapUser(adminRows[0]) });
        }
      }
    }

    const { rows } = await query(`${BASE_SELECT} WHERE u.id = $1`, [req.user.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Utilisateur introuvable.' });
    // Volume DB du compte courant (mêmes colonnes que la liste admin).
    await attachDbStorage(rows);
    const user = mapUser(rows[0]);
    if (req.impersonatedBy) {
      user.impersonatedBy = req.impersonatedBy;
      user.isImpersonating = true;
    }
    return res.json({ user });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/users (admin) — création d'un compte.
 * Champs obligatoires : Nom, Prénom, E-mail, Identifiant (login),
 * Mot de passe, Rôle. Tous les autres profils sont facultatifs.
 */
async function createUser(req, res, next) {
  try {
    const {
      lastName, firstName, email, login, password, role,
      emailConfirm, passwordConfirm,
      phone, bio, isPublic, avatar, language, gender, birthDate, address, country,
    } = req.body || {};
    if (!lastName || !firstName || !email || !login || !password) {
      return res
        .status(400)
        .json({ error: 'Champs requis : Nom, Prénom, Email, Identifiant, Mot de passe.' });
    }
    // SÉCURITÉ — DOUBLE SAISIE OBLIGATOIRE (e-mail ET mot de passe) : le
    // formulaire d'administration impose la confirmation des deux champs ;
    // le backend REFUSE la création si une paire ne correspond pas (jamais
    // d'insertion sur un e-mail ou un mot de passe saisi par erreur).
    if (!emailConfirm || String(emailConfirm).trim() !== String(email).trim()) {
      return res.status(400).json({ error: "L'adresse e-mail et sa confirmation ne correspondent pas." });
    }
    if (!passwordConfirm || String(passwordConfirm) !== String(password)) {
      return res.status(400).json({ error: 'Le mot de passe et sa confirmation ne correspondent pas.' });
    }
    if (!EMAIL_RE.test(String(email).trim())) {
      return res.status(400).json({ error: "Adresse e-mail invalide." });
    }
    // Règle assouplie : longueur minimale + tous les caractères autorisés.
    const passwordError = validatePassword(password);
    if (passwordError) {
      return res.status(400).json({ error: passwordError });
    }
    const userRole = String(role || 'user').trim();
    if (!['admin', 'user'].includes(userRole)) {
      return res.status(400).json({ error: 'Rôle invalide (attendu : admin ou user).' });
    }
    const genderValue = cleanGender(gender);
    if (genderValue.error) return res.status(400).json({ error: genderValue.error });
    const bd = cleanBirthDate(birthDate);
    if (bd.error) return res.status(400).json({ error: bd.error });
    // Langue (facultative) : défaut 'en' à la création si non fourni.
    let languageValue = 'en';
    if (language !== undefined && language !== null && String(language).trim() !== '') {
      const l = cleanLanguage(language);
      if (l.error) return res.status(400).json({ error: l.error });
      languageValue = l.value;
    }

    const passwordHash = await bcrypt.hash(String(password), 10);
    // Avatar fourni en création (multipart, champ "avatar")
    const uploadedAvatar = getUploadedAvatarFile(req);
    let avatarUrl = null;
    if (uploadedAvatar) {
      // ⚙ CONVERSION WEBP : l'avatar est converti en WebP (qualité 85, max
      // 1000×1000 px) avant stockage — seul le format compressé reste sur le
      // volume. En cas d'échec de conversion, convertFileToWebP renvoie le
      // chemin d'origine (repli : l'image n'est jamais perdue). On MUTER
      // uploadedAvatar.path pour que tout nettoyage en aval pointe vers le bon
      // fichier.
      uploadedAvatar.path = await convertFileToWebP(uploadedAvatar.path);
      avatarUrl = `/uploads/avatars/${path.basename(uploadedAvatar.path)}`;
    }

    try {
      const { rows } = await query(
        `INSERT INTO users (last_name, first_name, email, login, password_hash, role,
                            phone, bio, is_public, share_vinyls, share_comics,
                            is_active, must_change_password, avatar_url, language, gender, birth_date, address, country)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, true), true, true,
                 true, TRUE, $10, $11, $12, $13, $14, $15)
         RETURNING *`,
        [
          String(lastName).trim(),
          String(firstName).trim(),
          String(email).trim(),
          String(login).trim(),
          passwordHash,
          userRole,
          phone ? String(phone).trim() : null,
          bio ? String(bio).trim() : null,
          isPublic,
          avatarUrl,
          languageValue,
          genderValue.value,
          bd.value,
          address ? String(address).trim() : null,
          country ? String(country).trim() : null,
        ]
      );
      // Déclencheur e-mail n°1 — CRÉATION DE COMPTE PAR UN ADMIN :
      // confirmation de la création + accès (identifiant / mot de passe
      // provisoire) envoyés au NOUVEL UTILISATEUR. Envoi NON bloquant : un
      // échec d'envoi (SMTP non configuré, réseau…) ne fait JAMAIS échouer la
      // création du compte (cf. utils/emailService.js).
      emailService.notifyAccountCreated({
        to: String(email).trim(),
        firstName: String(firstName).trim(),
        lastName: String(lastName).trim(),
        login: String(login).trim(),
        password: String(password),
      }).catch(() => {});
      return res.status(201).json({ user: mapUser(rows[0]) });
    } catch (dbErr) {
      if (dbErr.code === '23505') {
        return res.status(409).json({ error: 'Identifiant ou e-mail déjà utilisé.' });
      }
      throw dbErr;
    }
  } catch (err) {
    return next(err);
  }
}

/**
 * PUT /api/users/:id (admin) — modification d'un compte.
 * Champs profil + rôle, activation / désactivation (isActive),
 * réinitialisation du mot de passe (newPassword, sans mot actuel),
 * avatar (multipart "avatar" / "removeAvatar").
 */
async function updateUser(req, res, next) {
  try {
    const id = Number(req.params.id);
    const body = req.body || {};

    const { rows: targetRows } = await query('SELECT * FROM users WHERE id = $1', [id]);
    const target = targetRows[0];
    if (!target) return res.status(404).json({ error: 'Utilisateur introuvable.' });

    // Changement de rôle : valeur validée + protection du dernier admin.
    let nextRole = null;
    if (body.role !== undefined && body.role !== null && String(body.role).trim() !== '') {
      const r = String(body.role).trim();
      if (!['admin', 'user'].includes(r)) {
        return res.status(400).json({ error: 'Rôle invalide (attendu : admin ou user).' });
      }
      if (target.role === 'admin' && r !== 'admin') {
        const { rows: admins } = await query(
          `SELECT COUNT(*)::int AS c FROM users WHERE role = 'admin' AND is_active = TRUE`
        );
        if (admins[0].c <= 1) {
          return res.status(400).json({ error: 'Impossible de révoquer le dernier administrateur actif.' });
        }
      }
      nextRole = r;
    }

    // Activation / désactivation
    let active = null;
    if (body.isActive !== undefined) {
      active = Boolean(body.isActive);
      // Empêche un admin de se désactiver lui-même (perte d'accès admin)
      if (!active && id === Number(req.user.id)) {
        return res.status(400).json({ error: 'Vous ne pouvez pas désactiver votre propre compte.' });
      }
    }

    // Champs profil standard
    const profile = profileUpdateFields(body);
    if (profile.error) return res.status(400).json({ error: profile.error });

    // Avatar : nouveau fichier, suppression, ou inchangé
    let avatarUrl = null;
    let removeFile = null;
    const uploaded = getUploadedAvatarFile(req);
    if (uploaded) {
      // ⚙ CONVERSION WEBP : l'avatar est converti en WebP avant stockage
      // (seul le format compressé reste sur le volume ; en cas d'échec,
      // convertFileToWebP renvoie le chemin d'origine — l'image n'est jamais
      // perdue). On MUTER uploaded.path pour que tout nettoyage en aval pointe
      // vers le bon fichier.
      uploaded.path = await convertFileToWebP(uploaded.path);
      avatarUrl = `/uploads/avatars/${path.basename(uploaded.path)}`;
      removeFile = target.avatar_url;
    } else if (body.removeAvatar) {
      avatarUrl = null;
      removeFile = target.avatar_url;
    }
    if (removeFile) removeAvatarFile(removeFile);

    const values = [...profile.values];
    const fields = [...profile.fields];
    if (nextRole) {
      values.push(nextRole);
      fields.push(`role = $${values.length}`);
    }
    if (active !== null) {
      values.push(active);
      fields.push(`is_active = $${values.length}`);
    }
    if (avatarUrl !== null) {
      values.push(avatarUrl);
      fields.push(`avatar_url = $${values.length}`);
    }
    if (body.newPassword) {
      // Règle assouplie : longueur minimale + tous les caractères autorisés.
      const passwordError = validatePassword(body.newPassword);
      if (passwordError) {
        return res.status(400).json({ error: passwordError });
      }
      values.push(await bcrypt.hash(String(body.newPassword), 10));
      fields.push(`password_hash = $${values.length}`);
      // Réinitialisation par un admin : le compte redevient « à onborder » —
      // sa prochaine connexion forcera la modification du mot de passe.
      values.push(true);
      fields.push(`must_change_password = $${values.length}`);
      // Date de DERNIÈRE MODIFICATION du mot de passe (ancre du rappel de
      // sécurité semestriel). Sera remise à jour par l'onboarding forcé dès
      // que l'utilisateur choisira SON propre mot de passe.
      values.push(new Date());
      fields.push(`password_changed_at = $${values.length}`);
    }

    if (fields.length === 0) {
      return res.status(400).json({ error: 'Aucun champ à modifier.' });
    }

    try {
      const row = await updateUserRow(id, fields, values);
      if (!row) return res.status(404).json({ error: 'Utilisateur introuvable.' });
      return res.json({ user: mapUser(row) });
    } catch (dbErr) {
      if (dbErr.code === '23505') {
        return res.status(409).json({ error: 'Identifiant ou e-mail déjà utilisé.' });
      }
      throw dbErr;
    }
  } catch (err) {
    return next(err);
  }
}

/**
 * PUT /api/users/me — modification de son propre profil (tous les champs
 * du profil, y compris l'avatar en multipart) et changement de mot de
 * passe avec mot de passe actuel. Impossible de se désactiver soi-même.
 */
async function updateMe(req, res, next) {
  try {
    const { currentPassword, newPassword, ...rest } = req.body || {};

    const profile = profileUpdateFields(rest);
    if (profile.error) return res.status(400).json({ error: profile.error });

    // resolvePasswordChange renvoie : null (rien à faire) | hash | { error, status }
    let passwordHash = null;
    if (newPassword) {
      const result = await resolvePasswordChange(req.user.id, currentPassword, newPassword);
      if (result !== null && typeof result === 'object') {
        return res.status(result.status || 400).json({ error: result.error });
      }
      passwordHash = result;
    }

    let avatarUrl = null;
    const uploaded = getUploadedAvatarFile(req);
    if (uploaded) {
      // ⚙ CONVERSION WEBP : l'avatar est converti en WebP avant stockage
      // (seul le format compressé reste sur le volume ; en cas d'échec,
      // convertFileToWebP renvoie le chemin d'origine — l'image n'est jamais
      // perdue). On MUTER uploaded.path pour que tout nettoyage en aval pointe
      // vers le bon fichier.
      uploaded.path = await convertFileToWebP(uploaded.path);
      avatarUrl = `/uploads/avatars/${path.basename(uploaded.path)}`;
      const { rows } = await query('SELECT avatar_url FROM users WHERE id = $1', [req.user.id]);
      if (rows[0] && rows[0].avatar_url) removeAvatarFile(rows[0].avatar_url);
    } else if (rest.removeAvatar) {
      const { rows } = await query('SELECT avatar_url FROM users WHERE id = $1', [req.user.id]);
      if (rows[0] && rows[0].avatar_url) removeAvatarFile(rows[0].avatar_url);
      avatarUrl = null;
    }

    const values = [...profile.values];
    const fields = [...profile.fields];
    if (avatarUrl !== null) {
      values.push(avatarUrl);
      fields.push(`avatar_url = $${values.length}`);
    }
    if (passwordHash) {
      values.push(passwordHash);
      fields.push(`password_hash = $${values.length}`);
      // Date de DERNIÈRE MODIFICATION du mot de passe : ancre du rappel de
      // sécurité semestriel (cf. utils/passwordReminderService.js).
      values.push(new Date());
      fields.push(`password_changed_at = $${values.length}`);
    }

    if (fields.length === 0) {
      return res.status(400).json({ error: 'Aucun champ à modifier.' });
    }

    try {
      const row = await updateUserRow(req.user.id, fields, values);
      if (!row) return res.status(404).json({ error: 'Utilisateur introuvable.' });
      return res.json({ user: mapUser(row) });
    } catch (dbErr) {
      if (dbErr.code === '23505') {
        return res.status(409).json({ error: 'Identifiant ou e-mail déjà utilisé.' });
      }
      throw dbErr;
    }
  } catch (err) {
    return next(err);
  }
}

/**
 * PATCH /api/users/profile/language — modification de sa langue préférée.
 * Body : { "language": "fr" } (code ISO 639-1 : fr, en, it, es, de, nl).
 * Endpoint léger et explicite, à côté de PUT /me (qui accepte le même
 * champ « language » parmi les autres champs du profil).
 */
async function updateProfileLanguage(req, res, next) {
  try {
    const { language } = req.body || {};
    if (language === undefined || language === null || String(language).trim() === '') {
      return res.status(400).json({
        error: `Champ requis : language (attendu : ${LANGUAGES.join(' ou ')}).`,
      });
    }
    const l = cleanLanguage(language);
    if (l.error) return res.status(400).json({ error: l.error });

    const { rows } = await query('UPDATE users SET language = $1 WHERE id = $2 RETURNING *', [
      l.value,
      req.user.id,
    ]);
    if (!rows[0]) return res.status(404).json({ error: 'Utilisateur introuvable.' });
    return res.json({ user: mapUser(rows[0]) });
  } catch (err) {
    return next(err);
  }
}

/**
 * PATCH /api/users/profile/theme — modification de son thème visuel préféré.
 * Body : { "theme": "dark" | "library" | "vinyl" | "comic" | "comic-books" | "neon" }
 * (l'ancienne clé « light » du thème ex-« Moderne » est acceptée et résolue
 * automatiquement vers « library » / « Médiathèque »).
 * Endpoint léger et explicite, à côté de PATCH /profile/language (PUT /me
 * accepte aussi le même champ « theme » parmi les autres champs du profil).
 */
async function updateProfileTheme(req, res, next) {
  try {
    const { theme } = req.body || {};
    if (theme === undefined || theme === null || String(theme).trim() === '') {
      return res.status(400).json({
        error: `Champ requis : theme (attendu : ${THEMES.join(', ')}).`,
      });
    }
    const th = cleanTheme(theme);
    if (th.error) return res.status(400).json({ error: th.error });

    const { rows } = await query('UPDATE users SET theme = $1 WHERE id = $2 RETURNING *', [
      th.value,
      req.user.id,
    ]);
    if (!rows[0]) return res.status(404).json({ error: 'Utilisateur introuvable.' });
    return res.json({ user: mapUser(rows[0]) });
  } catch (err) {
    return next(err);
  }
}

/**
 * DELETE /api/users/:id (admin) — suppression d'un compte + sa collection.
 */
async function deleteUser(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (id === Number(req.user.id)) {
      return res.status(400).json({ error: 'Vous ne pouvez pas supprimer votre propre compte.' });
    }
    const { rows } = await query('SELECT id, role, avatar_url FROM users WHERE id = $1', [id]);
    const target = rows[0];
    if (!target) return res.status(404).json({ error: 'Utilisateur introuvable.' });
    if (target.role === 'admin') {
      const admins = await query(
        `SELECT COUNT(*)::int AS c FROM users WHERE role = 'admin' AND is_active = TRUE`
      );
      if (admins.rows[0].c <= 1) {
        return res.status(400).json({ error: 'Impossible de supprimer le dernier administrateur actif.' });
      }
    }
    await query('DELETE FROM users WHERE id = $1', [id]);
    removeAvatarFile(target.avatar_url);
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/users/public — liste des utilisateurs dont la collection est
 * PUBLIQUE et dont le compte est actif (sans authentification).
 */
async function listPublicUsers(req, res, next) {
  try {
    const { rows } = await query(
      `SELECT u.id, u.login, u.first_name AS "firstName", u.last_name AS "lastName",
              u.bio, u.avatar_url AS "avatarUrl",
              u.share_vinyls, u.share_comics,
              c.comic_count::int AS "comicCount",
              v.vinyl_count::int AS "vinylCount"
       FROM users u
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS comic_count
         FROM comics c WHERE c.user_id = u.id AND u.share_comics = TRUE
       ) c ON TRUE
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS vinyl_count
         FROM vinyls v WHERE v.user_id = u.id AND u.share_vinyls = TRUE
       ) v ON TRUE
       WHERE u.is_public = TRUE AND u.is_active = TRUE
         AND (u.share_vinyls = TRUE OR u.share_comics = TRUE)
       ORDER BY u.last_name ASC, u.first_name ASC`
    );
    return res.json({ users: rows.map((r) => ({
      id: r.id,
      login: r.login,
      firstName: r.firstName,
      lastName: r.lastName,
      bio: r.bio,
      avatarUrl: r.avatarUrl || null,
      // Partage granulaire réexposé : le frontend ne sollicite que les
      // collections réellement partagées (ex. : BD d'un utilisateur qui
      // n'expose que ses disques -> [] au lieu d'une erreur 403).
      shareVinyls: r.share_vinyls === true,
      shareComics: r.share_comics === true,
      comicCount: r.comicCount,
      vinylCount: r.vinylCount,
    })) });
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/users/all — liste des MEMBRES pour tout utilisateur authentifié
 * (pas besoin d'être admin). Utilisée par la page « Bibliothèques partagées » :
 * chaque membre doit pouvoir voir les AUTRES utilisateurs de l'application
 * pour leur ouvrir (ou retirer) l'accès en consultation à sa collection.
 * Données limitées aux infos d'identification + compteurs de collection —
 * jamais téléphone / adresse / date de naissance / rôle.
 */
async function listAllUsers(req, res, next) {
  try {
    const { rows } = await query(
      `SELECT u.id, u.login, u.first_name, u.last_name, u.email, u.avatar_url,
              (SELECT COUNT(*) FROM vinyls v WHERE v.user_id = u.id)::int AS vinyl_count,
              (SELECT COUNT(*) FROM comics c WHERE c.user_id = u.id)::int AS comic_count
       FROM users u
        WHERE u.is_active = TRUE AND u.role <> 'guest_readonly'
       ORDER BY u.last_name ASC, u.first_name ASC`
    );
    return res.json({
      users: rows.map((r) => ({
        id: r.id,
        login: r.login,
        firstName: r.first_name,
        lastName: r.last_name,
        email: r.email,
        avatarUrl: r.avatar_url || null,
        vinylCount: Number(r.vinyl_count),
        comicCount: Number(r.comic_count),
      })),
    });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// PARTAGE DE BIBLIOTHÈQUE (accès en consultation)
//   Un utilisateur (ou un admin) ouvre l'accès EN CONSULTATION à sa
//   collection à un autre utilisateur. C'est cette action qui déclenche la
//   notification e-mail n°2 (cf. utils/emailService.js -> notifyLibraryShared).
//   Les partages sont persistés dans la table `library_shares` (migration
//   « library-shares.table ») et honorés par les routes de lecture des
//   collections (cf. canConsult de middlewares/auth.js).
// ------------------------------------------------------------

// Vocabulaire des scopes de partage — les 6 bibliothèques de l'application +
// « all » (toutes les bibliothèques, rétroc. partages existants). Ordre canonique
// d'affichage (onglets / badges) : vinyls, comics, books, movies, games, tabletop.
const SHARE_SCOPES = ['vinyls', 'comics', 'books', 'movies', 'games', 'tabletop', 'all'];

// ------------------------------------------------------------
// COMPTES INVITÉS LECTURE SEULE (guest_readonly) — partage à une
// adresse e-mail EXTERNE (pas encore enregistrée dans l'application).
//   - Le compte invité est créé automatiquement au premier partage :
//     rôle 'guest_readonly', AUCUN mot de passe utilisable (hash bcrypt
//     aléatoire — la connexion par mot de passe est impossible),
//     must_change_password = FALSE (pas d'onboarding), is_public = FALSE.
//   - Il ne se connecte QUE via le code OTP à 8 chiffres envoyé par
//     e-mail (POST /api/auth/guest-otp/request + /verify, cf.
//     authController.js) — section « Se connecter (Consultation
//     uniquement) » de la page /login.
//   - RÉVOCATION : retirer le dernier partage d'un invité supprime TOUS
//     ses partages, ses codes OTP et son compte (cleanupGuestAccount) —
//     les JWT en cours sont automatiquement invalidés car le middleware
//     authenticate re-requête la table users à chaque requête.
//   - Jamais impersonnable (garde dans adminImpersonateController.js).
// ------------------------------------------------------------

/**
 * Crée (ou réutilise) le compte invité guest_readonly d'une adresse e-mail
 * externe. Le login est déterministe et unique : « guest_ » + partie locale
 * de l'e-mail (sanitisée) + 6 premiers caractères du SHA-256 de l'adresse
 * (garantit l'unicité même si deux adresses partagent la partie locale).
 */
async function ensureGuestUser(email, recipientName) {
  const normalized = String(email).trim().toLowerCase();
  // Un compte EXISTANT (quel que soit son rôle) porte déjà cette adresse :
  // on le réutilise tel quel (le partage est simplement ajouté).
  const { rows: existing } = await query('SELECT * FROM users WHERE lower(email) = $1', [normalized]);
  if (existing[0]) return existing[0];

  const localPart = normalized.split('@')[0].replace(/[^a-z0-9._-]/g, '').slice(0, 40) || 'invite';
  const digest = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 6);
  let login = `guest_${localPart}_${digest}`.slice(0, 80);
  // Collision de login (quasi impossible) : on allonge le suffixe aléatoire.
  for (let i = 0; i < 5; i += 1) {
    const { rows: clash } = await query('SELECT id FROM users WHERE login = $1', [login]);
    if (clash.length === 0) break;
    login = `guest_${localPart}_${digest}${crypto.randomInt(100, 999)}`.slice(0, 80);
  }
  // Mot de passe JAMAIS utilisable : hash bcrypt d'une chaîne aléatoire —
  // la connexion par mot de passe est impossible (aucun mot de passe connu).
  const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
  const { rows } = await query(
    `INSERT INTO users (last_name, first_name, email, login, password_hash, role, is_public, is_active, must_change_password)
     VALUES ($1, $2, $3, $4, $5, 'guest_readonly', FALSE, TRUE, FALSE) RETURNING *`,
    [String(recipientName || '').trim() || 'Invité', localPart, normalized, login, passwordHash]
  );
  return rows[0];
}

/**
 * Nettoyage COMPLET d'un compte invité révoqué (guest_readonly UNIQUEMENT —
 * jamais appelé pour un membre / admin) :
 *   1. suppression de TOUS ses partages (tous propriétaires),
 *   2. suppression de TOUS ses codes OTP (otp_codes),
 *   3. suppression du compte (users) — les autres tables liées tombent en
 *      cascade ; les JWT en cours sont immédiatement inopérants car le
 *      middleware authenticate re-requête users à chaque requête (401).
 */
async function cleanupGuestAccount(userId) {
  await query('DELETE FROM library_shares WHERE granted_to_id = $1', [userId]);
  try {
    await query('DELETE FROM otp_codes WHERE user_id = $1', [userId]);
  } catch { /* table absente (migration non jouée) : sans objet */ }
  await query('DELETE FROM users WHERE id = $1 AND role = $2', [userId, 'guest_readonly']);
}

/**
 * POST /api/users/library-shares/guest — partage d'une collection à une
 * adresse e-mail EXTERNE (compte invité guest_readonly créé automatiquement).
 * Body : { email, [name], scopes: string[] }
 *   - email : adresse externe du destinataire (requis, validée) ;
 *   - name  : nom / prénom (ou pseudo) du destinataire (facultatif) ;
 *   - scopes : bibliothèques à partager (les 6, sans « all ») — au moins une.
 * Renvoie le compte invité créé/réutilisé + les partages posés. Déclenche
 * l'e-mail d'INVITATION (lien vers la connexion consultation, cf.
 * emailService.notifyGuestInvited).
 */
async function createGuestShare(req, res, next) {
  try {
    const body = req.body || {};
    const email = String(body.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'Adresse e-mail invalide.' });
    }
    const rawScopes = Array.isArray(body.scopes) ? body.scopes : [];
    const target = [...new Set(rawScopes.map((s) => String(s).trim().toLowerCase()))];
    for (const s of target) {
      if (!SHARE_SCOPES.includes(s) || s === 'all') {
        return res.status(400).json({ error: `Bibliothèque invalide : « ${s} ».` });
      }
    }
    if (target.length === 0) {
      return res.status(400).json({ error: 'Sélectionnez au moins une bibliothèque à partager.' });
    }

    const owner = req.user; // un invité ne peut pas partager (jamais authentifié ici)
    // Nom / prénom (ou pseudo) du DESTINATAIRE saisi dans le formulaire —
    // stocké en last_name (affichage « Prénom Nom » du frontend).
    const recipientName = String(body.name || '').trim();
    const guest = await ensureGuestUser(email, recipientName);
    if (guest.id === owner.id) {
      return res.status(400).json({ error: 'Impossible de partager une collection avec soi-même.' });
    }

    // Réconciliation idempotente des partages (même pattern que setLibraryShares).
    const { rows: before } = await query(
      'SELECT scope FROM library_shares WHERE owner_id = $1 AND granted_to_id = $2',
      [owner.id, guest.id]
    );
    const hadAccess = before.length > 0;
    await query('DELETE FROM library_shares WHERE owner_id = $1 AND granted_to_id = $2', [owner.id, guest.id]);
    for (const scope of target) {
      await query(
        `INSERT INTO library_shares (owner_id, granted_to_id, scope, created_by)
         VALUES ($1, $2, $3, $4)`,
        [owner.id, guest.id, scope, owner.id]
      );
    }

    // E-mail d'INVITATION (nouveau compte OU ré-activation après révocation) :
    // lien vers la page de connexion — le destinataire utilise la section
    // « Se connecter (Consultation uniquement) » + code OTP à 8 chiffres.
    if (!hadAccess) {
      emailService.notifyGuestInvited({
        to: guest.email,
        recipientName: recipientName || guest.last_name,
        ownerName: `${owner.first_name} ${owner.last_name}`.trim(),
      }).catch(() => {});
    }

    return res.status(201).json({
      user: {
        id: guest.id,
        login: guest.login,
        firstName: guest.first_name,
        lastName: guest.last_name,
        email: guest.email,
        role: guest.role,
      },
      scopes: target,
    });
  } catch (err) {
    return next(err);
  }
}

/** Construit le DTO d'un partage à partir d'une ligne jointe (ls.* + u.*). */
function shareDto(row) {
  return {
    id: row.id,
    scope: row.scope,
    createdAt: row.created_at,
    user: {
      id: row.uid,
      login: row.login,
      firstName: row.first_name,
      lastName: row.last_name,
      email: row.email,
      // Rôle du destinataire : 'guest_readonly' = compte INVITÉ créé depuis un
      // partage à une adresse e-mail externe (badge « Lecture seule » + révocation
      // avec nettoyage complet du compte, cf. cleanupGuestAccount).
      role: row.role || 'user',
    },
  };
}

/**
 * GET /api/users/library-shares — partages de bibliothèque du compte courant.
 * Renvoie :
 *   sharedWith   — collections auxquelles JE donne l'accès en consultation
 *   sharedWithMe — collections d'autrui auxquelles J'ai reçu l'accès
 */
async function listLibraryShares(req, res, next) {
  try {
    const me = req.user.id;
    const { rows: shared } = await query(
      `SELECT ls.id, ls.scope, ls.created_at, u.id AS uid, u.login, u.first_name, u.last_name, u.email, u.role
       FROM library_shares ls JOIN users u ON u.id = ls.granted_to_id
       WHERE ls.owner_id = $1 ORDER BY ls.created_at DESC`,
      [me]
    );
    const { rows: received } = await query(
      `SELECT ls.id, ls.scope, ls.created_at, u.id AS uid, u.login, u.first_name, u.last_name, u.email, u.role
       FROM library_shares ls JOIN users u ON u.id = ls.owner_id
       WHERE ls.granted_to_id = $1 ORDER BY ls.created_at DESC`,
      [me]
    );
    return res.json({ sharedWith: shared.map(shareDto), sharedWithMe: received.map(shareDto) });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/users/library-shares — ouverture de l'accès en consultation.
 * Body : { userId, scope, [ownerId] }
 *   - userId  : utilisateur DESTINATAIRE qui reçoit l'accès (requis)
 *   - scope   : « vinyls » | « comics » | « all » (défaut « all »)
 *   - ownerId : propriétaire de la collection (admin uniquement ; défaut = soi)
 * Déclenche l'e-mail n°2 au DESTINATAIRE.
 */
async function createLibraryShare(req, res, next) {
  try {
    const body = req.body || {};
    const recipientId = Number(body.userId);
    const scope = String(body.scope || 'all').trim().toLowerCase();
    if (!recipientId || Number.isNaN(recipientId)) {
      return res.status(400).json({ error: 'Champ requis : userId (utilisateur destinataire).' });
    }
    if (!SHARE_SCOPES.includes(scope)) {
      return res.status(400).json({ error: `Scope invalide (attendu : ${SHARE_SCOPES.join(', ')}).` });
    }

    // Le propriétaire de la collection : par défaut le compte courant ; un
    // ADMIN peut ouvrir l'accès à la collection d'un autre utilisateur.
    const ownerId = req.user.role === 'admin' && body.ownerId
      ? Number(body.ownerId)
      : req.user.id;
    if (ownerId === recipientId) {
      return res.status(400).json({ error: 'Impossible de partager une collection avec soi-même.' });
    }
    // Un non-admin ne peut partager QUE sa propre collection.
    if (req.user.role !== 'admin' && ownerId !== req.user.id) {
      return res.status(403).json({ error: 'Vous ne pouvez partager que votre propre collection.' });
    }

    const { rows: ownerRows } = await query('SELECT * FROM users WHERE id = $1', [ownerId]);
    const owner = ownerRows[0];
    if (!owner) return res.status(404).json({ error: 'Propriétaire de la collection introuvable.' });
    const { rows: recipientRows } = await query('SELECT * FROM users WHERE id = $1', [recipientId]);
    const recipient = recipientRows[0];
    if (!recipient) return res.status(404).json({ error: 'Utilisateur destinataire introuvable.' });

    let share;
    try {
      // Idempotent : re-partager le même (owner, destinataire, scope) met à
      // jour l'horodatage au lieu de créer un doublon (contrainte unique).
      const { rows } = await query(
        `INSERT INTO library_shares (owner_id, granted_to_id, scope, created_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (owner_id, granted_to_id, scope) DO UPDATE SET created_at = now()
         RETURNING *`,
        [ownerId, recipientId, scope, req.user.id]
      );
      share = rows[0];
    } catch (dbErr) {
      if (dbErr.code === '23503') {
        return res.status(400).json({ error: 'Référence utilisateur invalide.' });
      }
      throw dbErr;
    }

    // Déclencheur e-mail n°2 — PARTAGE DE BIBLIOTHÈQUE : notification au
    // DESTINATAIRE qu'un autre utilisateur lui a ouvert l'accès en
    // consultation à sa collection. Envoi NON bloquant (cf. emailService).
    emailService.notifyLibraryShared({
      to: recipient.email,
      recipientName: recipient.first_name,
      ownerName: `${owner.first_name} ${owner.last_name}`.trim(),
      // Lien GÉNÉRIQUE de la collection partagée (/shared/:ownerUserId) :
      // aucun jeton / identifiant de l'émetteur n'est transmis au destinataire.
      ownerId: owner.id,
    }).catch(() => {});

    return res.status(201).json({
      share: {
        id: share.id,
        scope: share.scope,
        createdAt: share.created_at,
        user: {
          id: recipient.id,
          login: recipient.login,
          firstName: recipient.first_name,
          lastName: recipient.last_name,
          email: recipient.email,
        },
      },
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * PUT /api/users/library-shares/:recipientId — définition ATOMIQUE des scopes
 * d'accès d'un DESTINATAIRE (partage granulaire multi-bibliothèques).
 * Body : { scopes: string[], [ownerId] }
 *   - scopes  : liste de scopes à ACCORDER (les 6 bibliothèques, sans « all ») ;
 *               [] = révocation totale. Chaque valeur est validée contre
 *               SHARE_SCOPES (400 sinon).
 *   - ownerId : propriétaire de la collection (admin uniquement ; défaut = soi).
 * Réconciliation idempotente des lignes (owner, destinataire) :
 *   - si l'ensemble cible contient « all » → une seule ligne « all » +
 *     suppression des lignes de scopes spécifiques ;
 *   - sinon → une ligne par scope présent + suppression de toute ligne « all »
 *     et des scopes spécifiques absents.
 * E-mail n°2 UNIQUE : déclenché uniquement lors d'une transition
 * « aucun accès → accès accordé », avec un libellé combiné (ex. « disques,
 * jeux vidéo » ; « toutes les bibliothèques » si l'ensemble complet). Pas
 * d'e-mail sur simple ajustement de scopes ni sur révocation.
 */
async function setLibraryShares(req, res, next) {
  try {
    const recipientId = Number(req.params.recipientId);
    if (!recipientId || Number.isNaN(recipientId)) {
      return res.status(400).json({ error: 'Champ requis : destinataire (id utilisateur).' });
    }
    const rawScopes = Array.isArray(req.body && req.body.scopes) ? req.body.scopes : [];
    // Normalisation : minuscules, trim, valeurs valides, dédupliquées.
    const target = [...new Set(rawScopes.map((s) => String(s).trim().toLowerCase()))];
    for (const s of target) {
      if (!SHARE_SCOPES.includes(s)) {
        return res.status(400).json({ error: `Scope invalide : « ${s} » (attendu : ${SHARE_SCOPES.join(', ')}).` });
      }
    }

    // Le propriétaire de la collection : par défaut le compte courant ; un
    // ADMIN peut cibler la collection d'un autre utilisateur.
    const ownerId = req.user.role === 'admin' && req.body.ownerId
      ? Number(req.body.ownerId)
      : req.user.id;
    if (ownerId === recipientId) {
      return res.status(400).json({ error: 'Impossible de partager une collection avec soi-même.' });
    }
    if (req.user.role !== 'admin' && ownerId !== req.user.id) {
      return res.status(403).json({ error: 'Vous ne pouvez partager que votre propre collection.' });
    }

    const { rows: ownerRows } = await query('SELECT * FROM users WHERE id = $1', [ownerId]);
    const owner = ownerRows[0];
    if (!owner) return res.status(404).json({ error: 'Propriétaire de la collection introuvable.' });
    const { rows: recipientRows } = await query('SELECT * FROM users WHERE id = $1', [recipientId]);
    const recipient = recipientRows[0];
    if (!recipient) return res.status(404).json({ error: 'Utilisateur destinataire introuvable.' });

    // État AVANT : détermine s'il y a transition « aucun → accordé » (e-mail).
    const { rows: before } = await query(
      'SELECT scope FROM library_shares WHERE owner_id = $1 AND granted_to_id = $2',
      [ownerId, recipientId]
    );
    const hadAccess = before.length > 0;

    // Réconciliation : on supprime TOUTES les lignes du couple (owner, destinataire)
    // puis on réinsère l'ensemble cible (idempotent, sans doublon).
    await query('DELETE FROM library_shares WHERE owner_id = $1 AND granted_to_id = $2', [ownerId, recipientId]);
    const finalScopes = target.includes('all') ? ['all'] : target;
    for (const scope of finalScopes) {
      await query(
        `INSERT INTO library_shares (owner_id, granted_to_id, scope, created_by)
         VALUES ($1, $2, $3, $4)`,
        [ownerId, recipientId, scope, req.user.id]
      );
    }

    // E-mail n°2 UNIQUE — uniquement à la transition « aucun → accordé ».
    if (!hadAccess && finalScopes.length > 0) {
      emailService.notifyLibraryShared({
        to: recipient.email,
        recipientName: recipient.first_name,
        ownerName: `${owner.first_name} ${owner.last_name}`.trim(),
        ownerId: owner.id,
      }).catch(() => {});
    }

    // RÉVOCATION D'UN INVITÉ (guest_readonly UNIQUEMENT — jamais un membre /
    // admin) : révocation TOTALE (scopes = []) d'un destinataire invité sans
    // AUCUN autre partage subsistant → suppression complète du compte invité
    // (partages restants, codes OTP, ligne users) — cf. cleanupGuestAccount.
    if (finalScopes.length === 0 && recipient.role === 'guest_readonly') {
      const { rows: remaining } = await query(
        'SELECT COUNT(*)::int AS n FROM library_shares WHERE granted_to_id = $1',
        [recipientId]
      );
      if (remaining[0].n === 0) {
        await cleanupGuestAccount(recipientId);
      }
    }

    // Renvoie la liste à jour des partages de ce destinataire (DTO shareDto).
    const { rows: after } = await query(
      `SELECT ls.id, ls.scope, ls.created_at, u.id AS uid, u.login, u.first_name, u.last_name, u.email, u.role
       FROM library_shares ls JOIN users u ON u.id = ls.granted_to_id
       WHERE ls.owner_id = $1 AND ls.granted_to_id = $2 ORDER BY ls.created_at DESC`,
      [ownerId, recipientId]
    );
    return res.json({ shares: after.map(shareDto) });
  } catch (err) {
    return next(err);
  }
}

/**
 * DELETE /api/users/library-shares/:id — retrait de l'accès en consultation.
 * Seul le PROPRIÉTAIRE de la collection (ou un admin) peut retirer l'accès.
 */
async function deleteLibraryShare(req, res, next) {
  try {
    const id = Number(req.params.id);
    const { rows } = await query('SELECT * FROM library_shares WHERE id = $1', [id]);
    const share = rows[0];
    if (!share) return res.status(404).json({ error: 'Partage introuvable.' });
    if (req.user.role !== 'admin' && Number(share.owner_id) !== req.user.id) {
      return res.status(403).json({ error: 'Seul le propriétaire ou un administrateur peut retirer cet accès.' });
    }
    await query('DELETE FROM library_shares WHERE id = $1', [id]);

    // RÉVOCATION D'UN INVITÉ (guest_readonly UNIQUEMENT — jamais un membre /
    // admin) : si AUCUN autre partage ne subsiste pour ce destinataire, son
    // compte invité est supprimé EN ENTIER (partages restants, codes OTP,
    // ligne users) — cf. cleanupGuestAccount. Les JWT en cours sont
    // immédiatement inopérants (authenticate re-requête users à chaque
    // requête → 401).
    const { rows: remaining } = await query(
      'SELECT COUNT(*)::int AS n FROM library_shares WHERE granted_to_id = $1',
      [share.granted_to_id]
    );
    if (remaining[0].n === 0) {
      const { rows: recipientRows } = await query('SELECT role FROM users WHERE id = $1', [share.granted_to_id]);
      if (recipientRows[0] && recipientRows[0].role === 'guest_readonly') {
        await cleanupGuestAccount(share.granted_to_id);
      }
    }
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// AUTHENTIFICATION À DEUX FACTEURS (Google Authenticator / TOTP)
//   Optionnelle (« possibilité conseillée ») : chaque utilisateur active la
//   2FA depuis SA PAGE PROFIL. La clé secrète (Base32, cf. utils/totp.js —
//   implémentation RFC 6238 sans dépendance externe) est stockée dans
//   users.totp_secret ; le drapeau users.totp_enabled n'est passé à TRUE
//   qu'APRÈS confirmation d'un code valide (l'utilisateur a donc bien
//   enregistré la clé dans son application).
//     POST /api/users/totp/setup   -> { secret, otpauthUri } (clé stockée,
//                                      2FA pas encore activée)
//     POST /api/users/totp/enable  -> body { code } : vérifie le code saisi,
//                                      active la 2FA (totp_enabled = TRUE)
//     POST /api/users/totp/disable -> désactive la 2FA et efface la clé
//   Quand totp_enabled = TRUE, la connexion exige un code TOTP à 6 chiffres
//   en deuxième étape (cf. authController.js -> login / verifyTotpCode).
// ------------------------------------------------------------

/**
 * POST /api/users/totp/setup — démarre la configuration de la 2FA.
 * Génère une clé secrète aléatoire (Base32), la stocke dans users.totp_secret
 * (sans activer la 2FA : totp_enabled reste FALSE tant que l'utilisateur ne
 * confirme pas un code valide) et renvoie la clé + l'URI otpauth:// à
 * encoder en QR code (Google Authenticator, Aegis, …).
 */
async function setupTotp(req, res, next) {
  try {
    const { rows } = await query('SELECT totp_enabled FROM users WHERE id = $1', [req.user.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Compte introuvable.' });
    // La 2FA est déjà ACTIVE : on refuse de générer une nouvelle clé (cela
    // remplacerait la clé en cours et risquerait un verrouillage du compte —
    // il faudrait d'abord désactiver la 2FA avec le code en cours).
    if (rows[0].totp_enabled === true) {
      return res.status(409).json({ error: 'La 2FA est déjà activée. Désactivez-la d\'abord pour configurer une nouvelle clé.' });
    }
    const secret = totp.generateSecret();
    const accountName = `${req.user.login || req.user.id}`;
    const otpauthUri = totp.buildOtpauthUri({ secret, accountName });
    await query('UPDATE users SET totp_secret = $1 WHERE id = $2', [secret, req.user.id]);
    return res.json({ secret, otpauthUri });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/users/totp/enable — active la 2FA après confirmation.
 * Body : { code } — le code à 6 chiffres affiché par l'application
 * d'authentification (Google Authenticator). Vérifié contre la clé stockée
 * par /setup (tolérance ±1 fenêtre de 30 s, cf. utils/totp.js). Succès :
 * users.totp_enabled = TRUE — la connexion exigera désormais ce code.
 */
async function enableTotp(req, res, next) {
  try {
    const { code } = req.body || {};
    if (!code) {
      return res.status(400).json({ error: 'Champ requis : code (code à 6 chiffres de votre application d\'authentification).' });
    }
    const { rows } = await query('SELECT totp_secret, totp_enabled FROM users WHERE id = $1', [req.user.id]);
    const user = rows[0];
    if (!user) return res.status(404).json({ error: 'Compte introuvable.' });
    if (user.totp_enabled === true) {
      // Déjà activée : rien à faire (idempotent, ex. double soumission).
      return res.json({ totpEnabled: true });
    }
    if (!user.totp_secret) {
      return res.status(400).json({ error: 'Aucune clé en cours de configuration. Lancez d\'abord la configuration (bouton « Activer »).' });
    }
    if (!totp.verifyTotp(user.totp_secret, String(code))) {
      return res.status(401).json({ error: 'Code incorrect. Vérifiez l\'heure de votre appareil et ressaisissez le code affiché.' });
    }
    await query('UPDATE users SET totp_enabled = TRUE WHERE id = $1', [req.user.id]);
    return res.json({ totpEnabled: true });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/users/totp/disable — désactive la 2FA et efface la clé secrète.
 * (Idempotent : un compte sans 2FA active reçoit simplement totpEnabled: false.)
 */
async function disableTotp(req, res, next) {
  try {
    await query('UPDATE users SET totp_enabled = FALSE, totp_secret = NULL WHERE id = $1', [req.user.id]);
    return res.json({ totpEnabled: false });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// DON / SOUTIEN AU PROJET (PayPal) — POST /api/users/donation.
// Enregistre le statut de donateur du compte courant (users.is_donor = TRUE)
// et déclenche l'e-mail de MERCI personnalisé (déclencheur n°5, cf.
// utils/emailService.js -> notifyDonationThankYou). Le don lui-même est
// effectué hors application sur https://paypal.me/geek0thek ; cet endpoint
// sert à VALIDER / ENREGISTRER le statut de donateur du compte (bouton
// « Soutenez le projet » du pied de page, ou validation manuelle par un
// admin). Idempotent : un compte déjà donateur ne reçoit pas un second e-mail.
// ------------------------------------------------------------

/**
 * POST /api/users/donation — enregistre le statut de donateur du compte
 * courant (ou d'un autre compte pour un ADMIN) et envoie l'e-mail de MERCI.
 * Body : { [userId] } — userId facultatif, admin uniquement (défaut : soi).
 */
async function recordDonation(req, res, next) {
  try {
    const body = req.body || {};
    // Par défaut le compte courant ; un ADMIN peut valider le statut d'un autre.
    const targetId =
      req.user.role === 'admin' && body.userId ? Number(body.userId) : req.user.id;

    const { rows } = await query('SELECT * FROM users WHERE id = $1', [targetId]);
    const target = rows[0];
    if (!target) return res.status(404).json({ error: 'Utilisateur introuvable.' });

    // Idempotent : déjà donateur -> aucun nouvel e-mail, statut confirmé.
    if (target.is_donor === true) {
      return res.json({ isDonor: true, alreadyDonor: true });
    }

    await query('UPDATE users SET is_donor = TRUE WHERE id = $1', [targetId]);

    // Déclencheur e-mail n°5 — DON / SOUTIEN AU PROJET : e-mail de MERCI
    // personnalisé au donateur. Envoi NON bloquant (cf. emailService) : un
    // échec d'envoi ne fait JAMAIS échouer l'enregistrement du statut.
    emailService.notifyDonationThankYou({
      to: target.email,
      firstName: target.first_name,
    }).catch(() => {});

    return res.json({ isDonor: true, alreadyDonor: false });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listUsers,
  listAllUsers,
  listPublicUsers,
  getMe,
  createUser,
  updateUser,
  updateMe,
  updateProfileLanguage,
  updateProfileTheme,
  deleteUser,
  listLibraryShares,
  createLibraryShare,
  createGuestShare,
  setLibraryShares,
  deleteLibraryShare,
  setupTotp,
  enableTotp,
  disableTotp,
  recordDonation,
};
