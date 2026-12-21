/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { query, pool } = require('../config/db');
const { validatePassword } = require('../utils/password');
const { verifyTotp } = require('../utils/totp');
const emailService = require('../utils/emailService');

// Thème visuel préféré : mêmes clés que la colonne users.theme (cf.
// userController.js, tableau THEMES) — « dark » est le défaut de l'application.
// Les alias obsolètes (« light », « cartoon », « pastel ») sont résolus vers
// leur remplaçante avant tout retour au frontend.
const THEMES = ['dark', 'library', 'vinyl', 'comic', 'comic-books', 'neon'];
const LEGACY_THEME_ALIASES = { light: 'library', cartoon: 'comic-books', pastel: 'neon' };

/** Validation d'adresse e-mail (même pattern que userController.js). */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Réécrit une clé de thème obsolète en sa remplaçante (ex. « light » → « library »). */
function migrateTheme(theme) {
  const key = String(theme || '').trim().toLowerCase();
  return LEGACY_THEME_ALIASES[key] || key;
}

function publicUser(row) {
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
    isActive: Boolean(row.is_active !== false),
    // Sécurité à la première connexion : TRUE tant que le compte n'a pas
    // changé ses identifiants de première installation (onboarding forcé).
    mustChangePassword: row.must_change_password === true,
    // Langue préférée (code ISO 639-1) : « en » en dépit de toute valeur NULL
    // résiduelle (la colonne est NOT NULL DEFAULT 'en' depuis la migration
    // users.language-default-en).
    language: row.language || 'en',
    // Thème visuel préféré (cf. THEMES) : « dark » en dépit de toute valeur
    // NULL résiduelle (la colonne est NOT NULL DEFAULT 'dark' depuis la
    // migration users.theme). L'ex-clé « light » (thème « Moderne », renommé
    // « Médiathèque ») est résolue vers « library ». Retourne le DERNIER thème
    // choisi par l'utilisateur (persisté dans users.theme) — jamais forcé au
    // défaut : c'est ce champ que le frontend applique à la connexion.
    theme: THEMES.includes(migrateTheme(row.theme)) ? migrateTheme(row.theme) : 'dark',
    // 2FA (Google Authenticator / TOTP) : TRUE si l'utilisateur a activé
    // l'authentification à deux facteurs (colonne users.totp_enabled).
    totpEnabled: row.totp_enabled === true,
    avatarUrl: row.avatar_url || null,
    gender: row.gender || null,
    birthDate: row.birth_date || null,
    address: row.address || null,
    country: row.country || null,
    createdAt: row.created_at,
  };
}

/**
 * POST /api/auth/login
 * Authentification par login (+ mot de passe bcrypt) -> JWT.
 *
 * 2FA (Google Authenticator / TOTP) : si le compte a ACTIVÉ l'authentification
 * à deux facteurs (users.totp_enabled = TRUE), les identifiants valides ne
 * suffisent plus — la réponse est alors { needsTotp: true, tempToken } : un
 * jeton court (5 min) qui autorise UNIQUEMENT l'étape de vérification TOTP
 * (POST /api/auth/verify-totp). Le JWT de session complet n'est délivré qu'
 * après le code à 6 chiffres correct.
 */
async function login(req, res, next) {
  try {
    const { login: loginOrEmail, password } = req.body || {};
    if (!loginOrEmail || !password) {
      return res.status(400).json({ error: 'Login et mot de passe requis.' });
    }
    const { rows } = await query('SELECT * FROM users WHERE login = $1 OR email = $1', [
      String(loginOrEmail).trim(),
    ]);
    const user = rows[0];
    if (user && user.is_active === false) {
      return res.status(401).json({ error: 'Compte désactivé. Contactez un administrateur.' });
    }
    const valid = user ? await bcrypt.compare(String(password), user.password_hash) : false;
    if (!valid) {
      return res.status(401).json({ error: 'Identifiants incorrects.' });
    }

    // SUIVI DE CONNEXION (colonne « Statut » de la page admin) : dernière
    // connexion réussie horodatée dès que les identifiants sont validés —
    // avant l'étape 2FA éventuelle, pour ne jamais perdre le suivi si
    // l'utilisateur abandonne la vérification TOTP. Non bloquant : un échec
    // de cette écriture ne doit JAMAIS empêcher la connexion.
    try {
      await query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    } catch (err) {
      console.error('[auth] login — échec du suivi last_login_at :', err.message);
    }

    // 2FA ACTIVÉE : première étape validée (login + mot de passe corrects) —
    // on renvoie un jeton temporaire dédié à la vérification TOTP, jamais le
    // JWT de session complet.
    //
    // EXCEPTION iOS : l'application native iOS s'identifie via l'en-tête
    // `X-Client: ios` (APIClient.swift). Sur iOS uniquement, on ne bloque PAS
    // la connexion sur l'étape 2FA : le JWT de session complet est délivré
    // directement après validation du login + mot de passe. La sécurité iOS
    // repose sur Face ID / Touch ID (LAContext) + Keychain, pas sur le TOTP.
    // Le web conserve l'obligation 2FA inchangée.
    const isIOSClient = String(req.headers['x-client'] || '').toLowerCase() === 'ios';
    if (user.totp_enabled === true && user.totp_secret && !isIOSClient) {
      const tempToken = jwt.sign(
        { sub: user.id, role: user.role, type: 'totp' },
        env.jwt.secret,
        { expiresIn: '5m', issuer: 'geek0thek' }
      );
      return res.json({ needsTotp: true, tempToken });
    }

    const token = jwt.sign({ sub: user.id, role: user.role }, env.jwt.secret, {
      expiresIn: env.jwt.expiresIn,
      issuer: 'geek0thek',
    });
    return res.json({ token, user: publicUser(user) });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/auth/verify-totp
 * Deuxième étape de la connexion quand la 2FA est activée.
 * Body : { tempToken, code } — tempToken = jeton court renvoyé par /login
 * (payload type: 'totp', validité 5 min), code = code TOTP à 6 chiffres
 * saisi dans Google Authenticator. Tolérance ±1 fenêtre de 30 s (cf.
 * utils/totp.js). Succès : { token, user } (session complète, identique à
 * /login sans 2FA).
 */
async function verifyTotpCode(req, res, next) {
  try {
    const { tempToken, code } = req.body || {};
    if (!tempToken || !code) {
      return res.status(400).json({ error: 'Jeton temporaire et code requis.' });
    }
    let payload;
    try {
      payload = jwt.verify(String(tempToken), env.jwt.secret, { issuer: 'geek0thek' });
    } catch {
      return res.status(401).json({ error: 'Jeton temporaire invalide ou expiré. Reconnectez-vous.' });
    }
    if (payload.type !== 'totp') {
      return res.status(401).json({ error: 'Jeton invalide.' });
    }
    const { rows } = await query('SELECT * FROM users WHERE id = $1', [payload.sub]);
    const user = rows[0];
    if (!user || user.is_active === false) {
      return res.status(401).json({ error: 'Compte inexistant ou désactivé.' });
    }
    if (user.totp_enabled !== true || !user.totp_secret) {
      // La 2FA a été désactivée entre-temps : on délivre directement la session.
      const token = jwt.sign({ sub: user.id, role: user.role }, env.jwt.secret, {
        expiresIn: env.jwt.expiresIn,
        issuer: 'geek0thek',
      });
      return res.json({ token, user: publicUser(user) });
    }
    if (!verifyTotp(user.totp_secret, String(code))) {
      return res.status(401).json({ error: 'Code de vérification incorrect.' });
    }
    const token = jwt.sign({ sub: user.id, role: user.role }, env.jwt.secret, {
      expiresIn: env.jwt.expiresIn,
      issuer: 'geek0thek',
    });
    return res.json({ token, user: publicUser(user) });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// CONNEXION DES COMPTES INVITÉS (guest_readonly) — CODE OTP À 8 CHIFFRES
//   Section « Se connecter (Consultation uniquement) » de la page /login.
//   POST /api/auth/guest-otp/request — body { email } : vérifie que l'adresse
//     porte un compte ACTIF de rôle 'guest_readonly' (un membre / admin est
//     STRICTEMENT refusé — 403), génère un code aléatoire à 8 chiffres dont
//     seul le HACHAGE SHA-256 est stocké dans otp_codes (expiration 10 min,
//     max 5 tentatives de saisie) et l'envoie par e-mail.
//   POST /api/auth/guest-otp/verify — body { email, code } : vérifie le code
//     (usage unique, consommé dans la même transaction que la délivrance du
//     JWT de session). Succès : { token, user } — session complète, identique
//     à /login. Les erreurs renvoient 400/403 (JAMAIS 401) pour ne pas
//     déclencher le redirigement « session expirée » du frontend.
// ------------------------------------------------------------

/** Code OTP aléatoire à 8 chiffres (crypto-safe, sans biais). */
function generateOtpCode() {
  return crypto.randomInt(0, 100000000).toString().padStart(8, '0');
}

async function requestGuestOtp(req, res, next) {
  try {
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'Adresse e-mail invalide.' });
    }
    const { rows } = await query('SELECT * FROM users WHERE lower(email) = $1', [email]);
    const user = rows[0];
    if (!user || user.is_active === false) {
      return res.status(400).json({ error: 'Aucun compte de consultation n\'est associé à cette adresse e-mail.' });
    }
    // ISOLATION DES RÔLES : un membre ('user') ou un admin ne se connecte
    // JAMAIS par ce canal — blocage explicite (jamais de JWT par OTP).
    if (user.role !== 'guest_readonly') {
      return res.status(403).json({ error: 'Ce compte n\'est pas un compte de consultation : utilisez la connexion normale avec votre mot de passe.' });
    }

    // Anti-abus : un code déjà demandé il y a moins d'une minute → on refuse
    // de ré-émettre (le code en cours reste valable).
    const { rows: pending } = await query(
      `SELECT created_at FROM otp_codes
       WHERE user_id = $1 AND used_at IS NULL AND expires_at > now()
       ORDER BY created_at DESC LIMIT 1`,
      [user.id]
    );
    if (pending[0] && Date.now() - new Date(pending[0].created_at).getTime() < 60 * 1000) {
      return res.status(429).json({ error: 'Un code vient d\'être envoyé : patientez une minute avant de demander un nouveau code.' });
    }

    // Nouveau code : les codes antérieurs non consommés sont invalidés.
    const code = generateOtpCode();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes
    await query('UPDATE otp_codes SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [user.id]);
    try {
      await query(
        'INSERT INTO otp_codes (user_id, code_hash, expires_at) VALUES ($1, $2, $3)',
        [user.id, hashResetToken(code), expiresAt]
      );
    } catch (dbErr) {
      console.error('[auth] guest-otp/request — échec d\'insertion du code :', dbErr.message);
      return res.status(500).json({ error: 'Impossible de générer le code. Réessayez plus tard.' });
    }

    // Envoi NON bloquant (cf. utils/emailService.js) : un échec SMTP ne doit
    // jamais faire échouer la requête.
    emailService.notifyGuestOtpCode({
      to: user.email,
      recipientName: `${user.first_name} ${user.last_name}`.trim(),
      code,
    }).catch(() => {});

    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
}

async function verifyGuestOtp(req, res, next) {
  try {
    const body = req.body || {};
    const email = String(body.email || '').trim().toLowerCase();
    const code = String(body.code || '').replace(/\D/g, '');
    if (!EMAIL_RE.test(email) || !/^\d{8}$/.test(code)) {
      return res.status(400).json({ error: 'Adresse e-mail et code à 8 chiffres requis.' });
    }
    const { rows } = await query('SELECT * FROM users WHERE lower(email) = $1', [email]);
    const user = rows[0];
    if (!user || user.is_active === false) {
      return res.status(400).json({ error: 'Aucun compte de consultation n\'est associé à cette adresse e-mail.' });
    }
    // ISOLATION DES RÔLES : blocage STRICT des membres / admins (jamais de
    // session délivrée par OTP à un autre rôle que guest_readonly).
    if (user.role !== 'guest_readonly') {
      return res.status(403).json({ error: 'Ce compte n\'est pas un compte de consultation : utilisez la connexion normale avec votre mot de passe.' });
    }

    // Code le plus récent, non consommé et non expiré.
    const { rows: otpRows } = await query(
      `SELECT id, code_hash, attempts FROM otp_codes
       WHERE user_id = $1 AND used_at IS NULL AND expires_at > now()
       ORDER BY created_at DESC LIMIT 1`,
      [user.id]
    );
    const otp = otpRows[0];
    if (!otp) {
      return res.status(400).json({ error: 'Code expiré ou introuvable : demandez un nouveau code.' });
    }
    if (otp.code_hash !== hashResetToken(code)) {
      // Tentative échouée : compteur + invalidation après 5 essais.
      const attempts = Number(otp.attempts || 0) + 1;
      if (attempts >= 5) {
        await query('DELETE FROM otp_codes WHERE id = $1', [otp.id]);
        return res.status(400).json({ error: 'Trop de tentatives : le code a été invalidé. Demandez un nouveau code.' });
      }
      await query('UPDATE otp_codes SET attempts = $1 WHERE id = $2', [attempts, otp.id]);
      return res.status(400).json({ error: `Code incorrect (tentative ${attempts}/5).` });
    }

    // CONSOMMATION À USAGE UNIQUE dans la même transaction que la délivrance
    // du JWT : le code est marqué utilisé AVANT de renvoyer la session.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rowCount } = await client.query(
        'UPDATE otp_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL',
        [otp.id]
      );
      if (rowCount === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Code déjà utilisé : demandez un nouveau code.' });
      }
      await client.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }

    const token = jwt.sign({ sub: user.id, role: user.role }, env.jwt.secret, {
      expiresIn: env.jwt.expiresIn,
      issuer: 'geek0thek',
    });
    return res.json({ token, user: publicUser(user) });
  } catch (err) {
    return next(err);
  }
}

// ------------------------------------------------------------
// RÉINITIALISATION DU MOT DE PASSE (« identifiant / mot de passe oublié »)
//   POST /api/auth/forgot-password — body { identifier } (login OU e-mail).
//     Réponse GÉNÉRIQUE dans tous les cas (aucune énumération d'utilisateurs) :
//     si un compte actif correspond, un jeton à usage unique est créé
//     (seul son HACHAGE SHA-256 est stocké dans password_resets, expiration
//     1 h) et un e-mail est envoyé contenant l'identifiant du compte ET un
//     lien de réinitialisation temporaire :
//       ${APP_URL}/reset-password/<jeton>
//   POST /api/auth/reset-password — body { token, newPassword } : valide le
//     jeton (non expiré, non consommé), pose le nouveau mot de passe et remet
//     must_change_password = FALSE (l'utilisateur a choisi SON mot de passe
//     via un lien sécurisé — pas d'onboarding forcé ensuite). Le jeton est
//     marqué consommé (usage unique) UNIQUEMENT au moment effectif du
//     changement de mot de passe, dans la même transaction : aucune
//     vérification préliminaire ne le consomme ni ne l'invalide.
// ------------------------------------------------------------

/** Hachage SHA-256 (hex) d'un jeton — seul le hachage est persisté. */
function hashResetToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

async function forgotPassword(req, res, next) {
  try {
    const identifier = String((req.body || {}).identifier || '').trim();
    if (!identifier) {
      return res.status(400).json({ error: 'Champ requis : identifier (identifiant ou e-mail).' });
    }
    // Réponse GÉNÉRIQUE : même message que le compte existe ou non (et même
    // si l'envoi d'e-mail échoue) — jamais d'énumération d'utilisateurs.
    const generic = { ok: true, message: 'Si un compte correspond à cet identifiant, un e-mail de réinitialisation lui a été envoyé.' };

    const { rows } = await query('SELECT * FROM users WHERE login = $1 OR email = $1', [identifier]);
    const user = rows[0];
    if (!user || user.is_active === false) {
      return res.json(generic);
    }

    // Jeton aléatoire (48 octets -> 96 caractères hexadécimaux).
    const token = crypto.randomBytes(48).toString('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 heure
    try {
      await query(
        `INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
        [user.id, hashResetToken(token), expiresAt]
      );
    } catch (dbErr) {
      // Table absente (base non migrée) : on répond de façon générique.
      console.error('[auth] forgot-password — échec d\'insertion du jeton :', dbErr.message);
      return res.json(generic);
    }

    // Envoi NON bloquant (cf. utils/emailService.js) : un échec SMTP ne doit
    // jamais faire échouer la requête ni révéler l'existence du compte.
    emailService.notifyPasswordReset({
      to: user.email,
      firstName: user.first_name,
      login: user.login,
      resetUrl: `${String(env.appUrl || '').replace(/\/+$/, '')}/reset-password/${token}`,
    }).catch(() => {});

    return res.json(generic);
  } catch (err) {
    return next(err);
  }
}

async function resetPassword(req, res, next) {
  try {
    // Concordance des données : le front envoie { token, newPassword }. On
    // tolère aussi « password » comme alias du nouveau mot de passe pour ne
    // jamais rejeter un payload valide à cause d'une seule clé attendue.
    const body = req.body || {};
    const token = body.token;
    const newPassword = body.newPassword !== undefined ? body.newPassword : body.password;
    if (!token || !newPassword) {
      return res.status(400).json({ error: 'Champs requis : token et newPassword.' });
    }
    const passwordError = validatePassword(newPassword);
    if (passwordError) {
      return res.status(400).json({ error: passwordError });
    }

    // Robustesse du jeton : on normalise la valeur fournie dans l'URL avant de
    // la comparer au HACHAGE SHA-256 stocké en base (trim + minuscules) — le
    // hachage est déterministe, donc la comparaison reste exacte. Le jeton n'est
    // JAMAIS consommé ni invalidé par cette vérification : seule l'écriture du
    // nouveau mot de passe (transaction ci-dessous) le marque « utilisé ».
    const providedToken = String(token).trim().toLowerCase();

    // ATTENTION (bug corrigé) : node-postgres (pg) BASCULE EN MINUSCULES les
    // alias de colonnes du résultat (« resetId » -> « resetid », « userId » ->
    // « userid »). Avec des alias en camelCase, `reset.resetId` valait
    // undefined : l'UPDATE ci-dessous recevait NULL, ne matchait AUCUNE ligne
    // (rowCount 0) et renvoyait à tort « déjà utilisé » pour un jeton tout
    // frais — sans jamais le consommer. Les alias sont donc en minuscules.
    const { rows } = await query(
      `SELECT pr.id AS reset_id, pr.expires_at, pr.used_at, u.id AS user_id, u.password_hash
       FROM password_resets pr JOIN users u ON u.id = pr.user_id
       WHERE pr.token_hash = $1`,
      [hashResetToken(providedToken)]
    );
    const reset = rows[0];
    // Jeton inconnu (aucune ligne) : lien invalide — distinct d'un lien déjà
    // consommé. Un jeton tout frais et jamais utilisé ne peut PAS tomber ici.
    if (!reset) {
      return res.status(400).json({ error: 'Lien de réinitialisation invalide. Demandez un nouveau lien.' });
    }
    // Lien déjà consommé (usage unique) : seul cas où « déjà utilisé » est vrai.
    if (reset.used_at !== null) {
      return res.status(400).json({ error: 'Lien de réinitialisation déjà utilisé. Demandez un nouveau lien.' });
    }
    // Lien expiré (1 h) : non consommé mais hors validité.
    if (new Date(reset.expires_at).getTime() < Date.now()) {
      return res.status(400).json({ error: 'Lien de réinitialisation expiré. Demandez un nouveau lien.' });
    }

    const passwordHash = await bcrypt.hash(String(newPassword), 10);
    // Le jeton est consommé ATOMIQUEMENT avec le changement de mot de passe
    // (transaction) : l'UPDATE du jeton est conditionné sur used_at IS NULL
    // (jamais deux utilisations, même en concurrence) et tout échec du
    // changement de mot de passe annule la consommation du lien.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE password_resets SET used_at = now() WHERE id = $1 AND used_at IS NULL`,
        [reset.reset_id]
      );
      if (consumed.rowCount === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Lien de réinitialisation déjà utilisé.' });
      }
      // SUIVI DE RÉINITIALISATION (colonne « Statut » de la page admin) :
      // password_reset_at horodate la DERNIÈRE réinitialisation du mot de
      // passe via lien sécurisé — dans la même transaction que le changement
      // de mot de passe (jamais l'un sans l'autre).
      await client.query(
        `UPDATE users SET password_hash = $1, must_change_password = FALSE,
         password_changed_at = now(), password_reset_at = now() WHERE id = $2`,
        [passwordHash, reset.user_id]
      );
      await client.query('COMMIT');
    } catch (txErr) {
      try { await client.query('ROLLBACK'); } catch { /* déjà annulé */ }
      throw txErr;
    } finally {
      client.release();
    }

    return res.json({ ok: true, message: 'Mot de passe réinitialisé. Vous pouvez vous connecter.' });
  } catch (err) {
    return next(err);
  }
}

/**
 * FERMETURE AUTOMATIQUE DE L'IMPERSONATION — résolution de l'état réel d'une
 * session d'impersonation (claim `impersonatedBy` du JWT) face à la table
 * `impersonation_sessions`.
 *
 * Le JWT d'impersonation est stocké en localStorage côté client et SURVIT à
 * la fermeture de l'onglet / du navigateur. Pour lever proprement
 * l'impersonation quand le navigateur disparaît (sans couper sur un simple
 * refresh F5), le frontend envoie un beacon POST /api/admin/stop-impersonate/end
 * (sendBeacon / fetch keepalive) UNIQUEMENT à la fermeture d'onglet : la ligne
 * impersonation_sessions correspondante est alors clôturée (ended_by =
 * 'tab-close').
 *
 * Résultat :
 *   - 'active'  : une session d'impersonation est encore ouverte pour cette
 *                 paire (admin, cible) — le refresh F5 passe par ici et
 *                 l'impersonation RESTE ACTIVE (aucune clôture n'a eu lieu).
 *   - 'ended'   : la session a été clôturée (bouton « Quitter » ou fermeture
 *                 d'onglet) — le JWT d'impersonation est inopérant : les
 *                 endpoints /me renvoient le profil de l'ADMIN d'origine et
 *                 le frontend purge le JWT (clearSession).
 *   - null      : pas de claim impersonatedBy (session normale) ou table
 *                 absente (migration non jouée) — repli sur le comportement
 *                 historique (claim seule), jamais de faux négatif.
 */
async function resolveImpersonation(req) {
  const by = req.impersonatedBy;
  if (!by || !by.id) return null;
  try {
    // ACTIVE = pas close ET lease non expiré (expires_at NULL = session
    // historique jamais expirée) ET hors fenêtre de grâce de fermeture
    // (ending_at NULL ou future — un F5 / nouvel onglet qui répond dans la
    // fenêtre annule la fermeture).
    const { rows } = await query(
      `SELECT 1 FROM impersonation_sessions
       WHERE admin_id = $1 AND target_id = $2 AND ended_at IS NULL
         AND (expires_at IS NULL OR expires_at > now())
         AND (ending_at IS NULL OR ending_at > now())
       LIMIT 1`,
      [by.id, req.user.id]
    );
    if (rows.length > 0) return 'active';
    // Fenêtre de grâce ÉCOULÉE sans réponse d'aucun onglet : clôture effective
    // de la session en attente (ended_by = 'tab-close') — l'audit reste exact
    // et l'index des sessions ouvertes ne s'encombre pas de lignes zombies.
    await query(
      `UPDATE impersonation_sessions
       SET ended_at = now(), ended_by = 'tab-close', ending_at = NULL
       WHERE admin_id = $1 AND target_id = $2 AND ended_at IS NULL
         AND ending_at IS NOT NULL AND ending_at <= now()`,
      [by.id, req.user.id]
    );
    return 'ended';
  } catch {
    // Table absente (migration non jouée) : repli sur la claim seule.
    return null;
  }
}

/**
 * GET /api/auth/me
 * Profil de l'utilisateur connecté (membre du middleware authenticate).
 * Impersonation : si la session porte la claim `impersonatedBy` (JWT délivré
 * par POST /api/admin/impersonate/:userId) ET que la session d'impersonation
 * est encore ACTIVE en base, le profil renvoyé est celui de la CIBLE, enrichi
 * de `impersonatedBy` ({ id, login } de l'admin d'origine) et
 * `isImpersonating: true` — le frontend affiche alors la bannière
 * « Impersonation en cours » avec le bouton « Quitter ».
 * Si la session a été clôturée (fermeture d'onglet / navigateur), le profil
 * renvoyé est celui de l'ADMIN d'origine : le frontend purge le JWT
 * d'impersonation (cf. bootstrap de App.jsx).
 */
async function me(req, res) {
  const user = publicUser(req.user);
  if (req.impersonatedBy) {
    const state = await resolveImpersonation(req);
    if (state !== 'ended') {
      user.impersonatedBy = req.impersonatedBy;
      user.isImpersonating = true;
    } else {
      // Impersonation levée côté serveur (fermeture d'onglet) : on renvoie le
      // profil de l'admin d'origine — le frontend purgera le JWT.
      const { rows } = await query(
        'SELECT * FROM users WHERE id = $1',
        [req.impersonatedBy.id]
      );
      if (rows[0]) {
        return res.json({ user: publicUser(rows[0]) });
      }
    }
  }
  return res.json({ user });
}

const LOGIN_RE = /^[a-zA-Z0-9._-]{2,80}$/;

/**
 * POST /api/auth/onboarding
 * Sécurité à la première connexion : appelé UNIQUEMENT quand le compte
 * courant porte le drapeau must_change_password = TRUE (identifiants de
 * première installation non encore changés — compte créé via l'API ; l'admin
 * de test « admin »/« admin » est seedé avec le drapeau à FALSE, il n'y passe
 * pas). Impose :
 *   - un NOUVEAU mot de passe OBLIGATOIRE (min. 8 caractères, différent du
 *     mot de passe courant) — la double saisie est vérifiée côté client ;
 *   - un pseudo de login personnalisable (facultatif : si absent ou vide,
 *     le login courant est conservé).
 * Valide le mot de passe ACTUEL (celui de première installation), met à jour
 * la base (login + password_hash) et remet must_change_password = FALSE.
 * Renvoie un NOUVEAU JWT (le payload ne change pas mais on repart d'un jeton
 * propre) + le profil mis à jour : le frontend renouvelle sa session.
 */
async function onboarding(req, res, next) {
  try {
    const { currentPassword, newPassword, login: newLogin } = req.body || {};
    // Validation du MOT DE PASSE (règle assouplie : longueur minimale, tous
    // les caractères autorisés). Le message porte explicitement sur le mot de
    // passe — jamais sur « l'identifiant » (celui-ci est validé plus bas).
    const passwordError = validatePassword(newPassword);
    if (passwordError) {
      return res.status(400).json({ error: passwordError });
    }

    const { rows } = await query('SELECT * FROM users WHERE id = $1', [req.user.id]);
    const user = rows[0];
    if (!user) return res.status(404).json({ error: 'Compte introuvable.' });
    if (user.must_change_password !== true) {
      // Déjà onbordé : rien à faire (idempotent, ex. double soumission).
      return res.json({ token: null, user: publicUser(user) });
    }

    // Le mot de passe de première installation doit être fourni et correct.
    if (!currentPassword || !(await bcrypt.compare(String(currentPassword), user.password_hash))) {
      return res.status(401).json({ error: 'Mot de passe actuel incorrect.' });
    }
    if (String(newPassword) === String(currentPassword)) {
      return res.status(400).json({ error: 'Le nouveau mot de passe doit être différent du mot de passe actuel.' });
    }

    // Pseudo de login personnalisable : facultatif, validé si fourni.
    let nextLogin = user.login;
    if (newLogin !== undefined && newLogin !== null && String(newLogin).trim() !== '') {
      nextLogin = String(newLogin).trim();
      if (!LOGIN_RE.test(nextLogin)) {
        // Ce message concerne l'IDENTIFIANT / pseudo de login (et non le mot
        // de passe) : il est volontairement explicite pour ne jamais être
        // confondu avec une erreur de mot de passe.
        return res.status(400).json({
          error: "L'identifiant (pseudo) n'est pas valide : 2 à 80 caractères, lettres, chiffres, point, tiret ou underscore uniquement.",
        });
      }
    }

    const passwordHash = await bcrypt.hash(String(newPassword), 10);
    try {
      const { rows: updated } = await query(
        `UPDATE users SET login = $1, password_hash = $2, must_change_password = FALSE,
         password_changed_at = now()
         WHERE id = $3 RETURNING *`,
        [nextLogin, passwordHash, user.id]
      );
      if (!updated[0]) return res.status(404).json({ error: 'Compte introuvable.' });

      const token = jwt.sign({ sub: updated[0].id, role: updated[0].role }, env.jwt.secret, {
        expiresIn: env.jwt.expiresIn,
        issuer: 'geek0thek',
      });
      return res.json({ token, user: publicUser(updated[0]) });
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

module.exports = { login, me, onboarding, verifyTotpCode, requestGuestOtp, verifyGuestOtp, forgotPassword, resetPassword, publicUser };
