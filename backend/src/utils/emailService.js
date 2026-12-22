/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
// ============================================================
// Service d'envoi d'e-mails (Nodemailer) — Geek0thek
// ------------------------------------------------------------
// La configuration SMTP est lue EXCLUSIVEMENT depuis les variables
// d'environnement du fichier .env (cf. config/env.js -> env.smtp) :
//   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM
// Chaque utilisateur de l'application peut ainsi configurer son propre
// serveur SMTP en remplissant son .env local — aucun code à modifier.
//
// RÈGLE DE ROBUSTESSE : si les variables SMTP ne sont pas renseignées,
// l'envoi d'e-mails est DÉSACTIVÉ PROPREMENT (aucun e-mail n'est tenté,
// aucun crash) et un avertissement est journalisé en console. Les
// déclencheurs métier (création de compte, partage de bibliothèque)
// appellent ce service de façon NON BLOQUANTE : un échec d'envoi ne doit
// JAMAIS faire échouer l'action qui l'a déclenché.
// ============================================================

const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const env = require('../config/env');

// ------------------------------------------------------------
// Fallback CID du logo (Outlook / Exchange) : certains clients (Outlook
// desktop, Exchange Online en mode strict) bloquent les images EXTERNES
// (https://…) même si l'URL répond 200 OK. Le logo est donc embarqué en
// pièce jointe inline (Content-ID: geek0thek-logo) et référencé via
// src="cid:geek0thek-logo" : le client affiche l'image locale sans aucune
// requête réseau. La lecture du fichier est SÉCURISÉE (try/catch, taille
// bornée) : si le logo n'est pas présent sur le disque (image Docker sans
// l'asset), on retombe proprement sur l'URL publique — jamais de crash.
// ------------------------------------------------------------
const LOGO_CID = 'geek0thek-logo';
const LOGO_MAX_BYTES = 1024 * 1024; // 1 Mo : un logo ne dépasse jamais ça

/** Chemins candidats du logo (disque local dev + image Docker). */
function logoCandidatePaths() {
  return [
    process.env.EMAIL_LOGO_FILE,
    path.join(__dirname, '..', '..', 'assets', 'logo-email.png'),
    path.join(__dirname, '..', '..', '..', 'frontend', 'public', 'img', 'logo-email.png'),
  ].filter(Boolean);
}

/**
 * Lit le logo depuis le disque (1er chemin candidat existant).
 * @returns {{content: Buffer, filename: string}|null} — null si absent/illisible.
 */
function readLogoFile() {
  for (const p of logoCandidatePaths()) {
    try {
      const stat = fs.statSync(p);
      if (!stat.isFile() || stat.size > LOGO_MAX_BYTES) continue;
      return { content: fs.readFileSync(p), filename: 'logo-email.png' };
    } catch (_) {
      /* candidat absent / illisible : on essaie le suivant */
    }
  }
  return null;
}

/**
 * Source du logo pour l'en-tête des e-mails.
 * @returns {{src: string, attachment?: object}} — src = cid: si le fichier est
 * embarqué (fallback Outlook/Exchange), sinon l'URL publique (repli).
 */
function logoSource() {
  const file = readLogoFile();
  if (file) {
    return {
      src: `cid:${LOGO_CID}`,
      // Content-ID UNIQUEMENT sur la pièce jointe image/png — JAMAIS sur
      // text/html (c'est ce qui déclenchait le blocage Outlook/Exchange).
      attachment: {
        filename: file.filename,
        content: file.content,
        contentType: 'image/png',
        cid: LOGO_CID,
        encoding: 'base64',
      },
    };
  }
  const url = logoUrl();
  return url ? { src: url } : null;
}

/**
 * L'e-mail est-il configuré ? Il faut au minimum un hôte, un utilisateur
 * et un mot de passe SMTP. (SMTP_FROM est optionnel : on retombe sur
 * l'adresse SMTP_USER.)
 */
function isConfigured() {
  return Boolean(env.smtp.host && env.smtp.user && env.smtp.pass);
}

// Transporteur créé une seule fois (lazy) — seulement si configuré.
let transporter = null;
function getTransporter() {
  if (!isConfigured()) return null;
  if (!transporter) {
    // Port 465 = TLS implicite (secure: true). Tout autre port (ex. 587)
    // utilise STARTTLS (secure: false). Surcharge possible via SMTP_SECURE.
    const secure = env.smtp.secure !== null ? env.smtp.secure : env.smtp.port === 465;
    transporter = nodemailer.createTransport({
      host: env.smtp.host,
      port: env.smtp.port,
      secure,
      auth: { user: env.smtp.user, pass: env.smtp.pass },
      // Enveloppe d'expéditeur : « Nom <adresse> » (SMTP_FROM) ou repli SMTP_USER.
      from: env.smtp.from || env.smtp.user,
    });
  }
  return transporter;
}

// Avertissement de démarrage : affiché UNE SEULE FOIS au chargement du module
// (celui-ci est requis par les contrôleurs dès le boot de l'API).
if (!isConfigured()) {
  console.warn(
    '[email] SMTP non configuré (SMTP_HOST / SMTP_USER / SMTP_PASS absents du .env) : ' +
      "l'envoi d'e-mails est DÉSACTIVÉ. Renseignez ces variables pour activer les notifications."
  );
}

/**
 * Envoie un e-mail de façon NON BLOQUANTE.
 * @param {object} opts
 * @param {string} opts.to      adresse destinataire
 * @param {string} opts.subject objet
 * @param {string} [opts.html]  corps HTML
 * @param {string} [opts.text]  corps texte (repli)
 * @param {object[]} [opts.attachments] pièces jointes (ex. logo inline cid:)
 * @returns {Promise<{sent: boolean, reason?: string}>} — ne lève JAMAIS d'erreur.
 */
async function sendMail({ to, subject, html, text, attachments }) {
  if (!isConfigured()) {
    console.warn(`[email] SMTP non configuré — e-mail NON envoyé (destinataire : ${to}).`);
    return { sent: false, reason: 'smtp-not-configured' };
  }
  const t = getTransporter();
  try {
    await t.sendMail({
      from: env.smtp.from || env.smtp.user,
      to,
      subject,
      html,
      text,
      ...(attachments && attachments.length ? { attachments } : {}),
    });
    console.log(`[email] e-mail envoyé à ${to} (« ${subject} »).`);
    return { sent: true };
  } catch (err) {
    // Échec d'envoi (réseau, authentification, adresse invalide…) : journalisé,
    // jamais propagé — l'action déclenchante doit rester réussie.
    console.error(`[email] ÉCHEC de l'envoi vers ${to} :`, err.message);
    return { sent: false, reason: err.message };
  }
}

/**
 * Envoi d'un e-mail « de marque » : UNIQUE helper commun à TOUS les
 * déclencheurs (OTP, invitation, création de compte, …). Applique le gabarit
 * layout() + le fallback CID du logo : si le fichier est présent sur le
 * disque, src="cid:geek0thek-logo" + pièce jointe image/png (Content-ID
 * UNIQUEMENT sur la pièce jointe) ; sinon l'URL publique en repli.
 */
function sendBrandedMail({ to, subject, title, body, text }) {
  const logo = logoSource();
  return sendMail({
    to,
    subject,
    html: layout(title, body, logo && logo.src),
    text,
    attachments: logo && logo.attachment ? [logo.attachment] : undefined,
  });
}

// ------------------------------------------------------------
// Gabarit HTML d'e-mail (en-tête de marque + corps + pied) — cohérent avec
// le ton de l'application (français). Compatible Gmail / Outlook / Apple Mail :
//   - styles 100 % inline (aucune <style>, aucun CSS externe),
//   - tables de mise en page (pas de flexbox / grid),
//   - dimensions explicites width/height sur les images,
//   - texte alternatif alt sur chaque image,
//   - palette sombre lisible en thème clair ET sombre du client mail.
// ------------------------------------------------------------

/**
 * URL publique absolue du logo Geek0thek (en-tête des e-mails).
 * Servie par le FRONTEND (dossier public/ copié dans dist/ au build, nginx) :
 *   défaut : <APP_URL>/img/logo-email.png  (ex. https://thek.igerarts.be/img/logo-email.png)
 * Surcharge possible via EMAIL_LOGO_URL (cf. config/env.js).
 * Renvoie '' si aucune URL publique n'est déterminable : l'en-tête retombe
 * alors sur le libellé texte « Geek0thek » (jamais d'image cassée).
 */
function logoUrl() {
  if (env.emailLogoUrl) return env.emailLogoUrl;
  const base = appBaseUrl();
  return base ? `${base}/img/logo-email.png` : '';
}

function layout(title, bodyHtml, logoSrc) {
  // En-tête de marque : logo (96×96, fond navy du logo lui-même → lisible en
  // thème clair comme sombre) + nom « Geek0thek ». Si la source du logo est
  // indisponible, simple libellé texte (repli propre, aucune image cassée).
  const logo = logoSrc || logoUrl();
  const headerInner = logo
    ? `<table role="presentation" cellpadding="0" cellspacing="0">
        <tr>
          <td style="padding:0 14px 0 0;vertical-align:middle;">
            <img src="${escapeHtml(logo)}" width="48" height="48" alt="Geek0thek"
                 style="display:block;width:48px;height:48px;border-radius:10px;border:0;outline:none;text-decoration:none;">
          </td>
          <td align="left" valign="middle">
            <span style="font-size:20px;font-weight:bold;color:#f8fafc;line-height:20px;">Geek0thek</span><br>
            <span style="font-size:12px;color:#94a3b8;line-height:16px;">Médiathèque de collections</span>
          </td>
        </tr>
      </table>`
    : `<span style="font-size:20px;font-weight:bold;color:#f8fafc;">Geek0thek</span>`;

  return `<!doctype html>
<html lang="fr">
  <body style="margin:0;padding:0;background:#0f172a;font-family:Arial,Helvetica,sans-serif;color:#e2e8f0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0f172a;padding:24px 0;">
      <tr><td align="center">
        <table role="presentation" width="560" cellpadding="0" cellspacing="0"
               style="max-width:560px;width:100%;background:#1e293b;border-radius:12px;overflow:hidden;">
          <tr><td align="center" style="background:#334155;padding:18px 24px;">
            ${headerInner}
          </td></tr>
          <tr><td style="padding:24px;">
            <h1 style="margin:0 0 16px;font-size:20px;color:#f8fafc;">${title}</h1>
            ${bodyHtml}
          </td></tr>
          <tr><td align="center" style="background:#0b1220;padding:14px 24px;font-size:12px;color:#94a3b8;">
            Ce message a été envoyé automatiquement par Geek0thek.
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Lien cliquable vers l'application (origine du frontend, cf. env.appUrl). */
function appLink(label, url) {
  return `<a href="${escapeHtml(url || env.appUrl)}" style="color:#38bdf8;text-decoration:none;font-weight:bold;">${escapeHtml(label)}</a>`;
}

/** Origine du frontend sans barre oblique finale (pour composer des chemins). */
function appBaseUrl() {
  return String(env.appUrl || '').replace(/\/+$/, '');
}

// ------------------------------------------------------------
// Déclencheur n°1 — Création de compte par un administrateur.
// Envoie au NOUVEL UTILISATEUR la confirmation de la création de son
// compte avec ses accès (identifiant + mot de passe provisoire).
// ------------------------------------------------------------
/**
 * @param {object} p
 * @param {string} p.to         adresse e-mail du nouvel utilisateur
 * @param {string} [p.firstName]
 * @param {string} [p.lastName]
 * @param {string} p.login      identifiant de connexion
 * @param {string} p.password   mot de passe provisoire (de première installation)
 */
function notifyAccountCreated({ to, firstName, lastName, login, password }) {
  const prenom = escapeHtml(firstName || '');
  const nom = escapeHtml(lastName || '');
  const salutation = prenom ? `Bonjour ${prenom} ${nom}`.trim() : 'Bonjour';
  const body = `
    <p>${salutation},</p>
    <p>Votre compte sur <strong>Geek0thek</strong> a été créé avec succès. Voici vos accès :</p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0;">
      <tr>
        <td style="padding:8px 12px;background:#0f172a;border-radius:6px;font-weight:bold;color:#94a3b8;">Identifiant</td>
        <td style="padding:8px 12px;background:#0f172a;border-radius:6px;font-size:16px;color:#f8fafc;">${escapeHtml(login)}</td>
      </tr>
      <tr><td height="8"></td></tr>
      <tr>
        <td style="padding:8px 12px;background:#0f172a;border-radius:6px;font-weight:bold;color:#94a3b8;">Mot de passe</td>
        <td style="padding:8px 12px;background:#0f172a;border-radius:6px;font-size:16px;color:#f8fafc;">${escapeHtml(password)}</td>
      </tr>
    </table>
    <p>Connectez-vous sur ${appLink('Geek0thek')} avec ces identifiants.</p>
    <p style="color:#94a3b8;font-size:13px;">Pour des raisons de sécurité, vous serez invité à changer ce mot de passe dès votre première connexion.</p>`;
  return sendBrandedMail({
    to,
    subject: 'Votre compte Geek0thek a été créé',
    title: 'Bienvenue sur Geek0thek',
    body,
    text:
      `${salutation},\n\n` +
      `Votre compte Geek0thek a été créé. Vos accès :\n` +
      `  Identifiant : ${login}\n` +
      `  Mot de passe : ${password}\n\n` +
      `Connectez-vous sur ${env.appUrl}. Vous serez invité à changer ce mot de passe dès votre première connexion.\n`,
  });
}

// ------------------------------------------------------------
// Déclencheur n°2 — Partage de bibliothèque (accès en consultation).
// Envoie au DESTINATAIRE la notification qu'un autre utilisateur lui a
// ouvert l'accès en consultation à sa collection.
// ------------------------------------------------------------
/**
 * @param {object} p
 * @param {string} p.to              adresse e-mail du destinataire
 * @param {string} [p.recipientName] nom du destinataire (pour la salutation)
 * @param {string} p.ownerName       nom du propriétaire qui ouvre l'accès
 * @param {number} p.ownerId         id du propriétaire de la collection partagée
 */
function notifyLibraryShared({ to, recipientName, ownerName, ownerId }) {
  const prenom = escapeHtml(recipientName || '');
  const salutation = prenom ? `Bonjour ${prenom}` : 'Bonjour';
  // SÉCURITÉ — ISOLATION DES SESSIONS : le lien envoyé au DESTINATAIRE est une
  // URL GÉNÉRIQUE de la collection partagée (chemin /shared/:ownerUserId). Il
  // ne contient AUCUN jeton de session, mot de passe ou identifiant de
  // connexion de l'émetteur : le destinataire doit s'identifier avec SES
  // PROPRES identifiants (page /login) pour accéder à la vue partagée, où il
  // reste sous SA PROPRE identité (lecture seule).
  const sharedUrl = `${appBaseUrl()}/shared/${Number(ownerId) || ''}`;
  const body = `
    <p>${salutation},</p>
    <p><strong>${escapeHtml(ownerName)}</strong> vous a ouvert l'accès en consultation à ses collections.</p>
    <p>Vous pouvez désormais consulter ses bibliothèques sur ${appLink('Geek0thek', sharedUrl)}.</p>`;
  return sendBrandedMail({
    to,
    subject: `Accès en consultation à la bibliothèque de ${ownerName}`,
    title: 'Nouvel accès en consultation',
    body,
    text:
      `${salutation},\n\n` +
      `${ownerName} vous a ouvert l'accès en consultation à ses collections.\n` +
      `Vous pouvez désormais consulter ses bibliothèques sur ${sharedUrl}.\n`,
  });
}

// ------------------------------------------------------------
// Déclencheur n°3 — Réinitialisation du mot de passe (« identifiant /
// mot de passe oublié »). Envoie au PROPRIÉTAIRE DU COMPTE :
//   - son IDENTIFIANT (login) — utile s'il a oublié lequel des deux il
//     avait saisi dans le formulaire ;
//   - un LIEN DE RÉINITIALISATION TEMPORAIRE (jeton à usage unique,
//     validité 1 h) : ${APP_URL}/reset-password/<jeton>.
// SÉCURITÉ : le lien contient UNIQUEMENT le jeton aléatoire (48 octets) —
// jamais d'identifiant de connexion ni de mot de passe. Seul le HACHAGE
// SHA-256 du jeton est stocké en base (table password_resets).
// ------------------------------------------------------------
/**
 * @param {object} p
 * @param {string} p.to         adresse e-mail du propriétaire du compte
 * @param {string} [p.firstName]
 * @param {string} p.login      identifiant de connexion du compte
 * @param {string} p.resetUrl   lien complet de réinitialisation (jeton inclus)
 */
function notifyPasswordReset({ to, firstName, login, resetUrl }) {
  const prenom = escapeHtml(firstName || '');
  const salutation = prenom ? `Bonjour ${prenom}` : 'Bonjour';
  const body = `
    <p>${salutation},</p>
    <p>Nous avons bien reçu votre demande de réinitialisation du mot de passe sur <strong>Geek0thek</strong>.</p>
    <p>Votre identifiant de connexion est : <strong>${escapeHtml(login)}</strong></p>
    <p>Pour définir un nouveau mot de passe, cliquez sur le lien ci-dessous (valable <strong>1 heure</strong>, à usage unique) :</p>
    <p style="margin:20px 0;">
      <a href="${escapeHtml(resetUrl)}"
         style="display:inline-block;background:#38bdf8;color:#0f172a;font-weight:bold;text-decoration:none;padding:10px 18px;border-radius:8px;">
        Réinitialiser mon mot de passe
      </a>
    </p>
    <p style="color:#94a3b8;font-size:13px;">Si vous n'êtes pas à l'origine de cette demande, ignorez ce message : votre mot de passe actuel reste inchangé.</p>`;
  return sendBrandedMail({
    to,
    subject: 'Réinitialisation de votre mot de passe Geek0thek',
    title: 'Réinitialisation du mot de passe',
    body,
    text:
      `${salutation},\n\n` +
      `Nous avons bien reçu votre demande de réinitialisation du mot de passe sur Geek0thek.\n` +
      `Votre identifiant de connexion est : ${login}\n\n` +
      `Pour définir un nouveau mot de passe, cliquez sur le lien ci-dessous (valable 1 heure, à usage unique) :\n` +
      `${resetUrl}\n\n` +
      `Si vous n'êtes pas à l'origine de cette demande, ignorez ce message : votre mot de passe actuel reste inchangé.\n`,
  });
}

// ------------------------------------------------------------
// Déclencheur n°4 — RAPPEL DE SÉCURITÉ SEMESTRIEL (comptes SANS 2FA).
// Envoi automatique, toutes les 6 MOIS, à chaque utilisateur ACTIF qui n'a
// PAS activé l'authentification à deux facteurs (2FA) : une simple demande
// INFORMATIVE l'invitant / incitant à changer son mot de passe.
// RÈGLE NON BLOQUANTE : cet e-mail ne bloque JAMAIS l'accès à l'application,
// ne modifie ni le mot de passe ni le drapeau must_change_password — il est
// purement informatif (cf. utils/passwordReminderService.js). Le lien pointe
// vers la page de profil (section « Sécurité ») où l'utilisateur peut changer
// son mot de passe ET activer la 2FA.
// ------------------------------------------------------------
/**
 * @param {object} p
 * @param {string} p.to         adresse e-mail du destinataire
 * @param {string} [p.firstName]
 * @param {string} p.login      identifiant de connexion du compte
 */
function notifyPasswordReminder({ to, firstName, login }) {
  const prenom = escapeHtml(firstName || '');
  const salutation = prenom ? `Bonjour ${prenom}` : 'Bonjour';
  // Lien vers la page de profil (section « Sécurité ») : changement de mot de
  // passe + activation de la 2FA. Aucun jeton / identifiant sensible n'est
  // transmis — l'utilisateur doit s'identifier avec SES propres accès.
  const profileUrl = `${appBaseUrl()}/profil`;
  const body = `
    <p>${salutation},</p>
    <p>Pour la sécurité de votre compte <strong>Geek0thek</strong>, nous vous recommandons de <strong>changer votre mot de passe</strong>.</p>
    <p>Votre identifiant de connexion est : <strong>${escapeHtml(login)}</strong></p>
    <p>Nous constatons que l'<strong>authentification à deux facteurs (2FA)</strong> n'est pas activée sur votre compte. Activer la 2FA (Google Authenticator, Aegis…) renforce considérablement la protection de vos accès.</p>
    <p style="margin:20px 0;">
      <a href="${escapeHtml(profileUrl)}"
         style="display:inline-block;background:#38bdf8;color:#0f172a;font-weight:bold;text-decoration:none;padding:10px 18px;border-radius:8px;">
        Changer mon mot de passe
      </a>
    </p>
    <p style="color:#94a3b8;font-size:13px;">Ce rappel est envoyé automatiquement tous les 6 mois aux comptes sans 2FA. Il n'a aucun effet bloquant : votre accès à l'application reste inchangé. Si vous n'êtes pas concerné(e), ignorez ce message.</p>`;
  return sendBrandedMail({
    to,
    subject: 'Rappel de sécurité Geek0thek — changez votre mot de passe',
    title: 'Rappel de sécurité : mot de passe & 2FA',
    body,
    text:
      `${salutation},\n\n` +
      `Pour la sécurité de votre compte Geek0thek, nous vous recommandons de changer votre mot de passe.\n` +
      `Votre identifiant de connexion est : ${login}\n\n` +
      `Nous constatons que l'authentification à deux facteurs (2FA) n'est pas activée sur votre compte. Activer la 2FA renforce considérablement la protection de vos accès.\n\n` +
      `Changer mon mot de passe : ${profileUrl}\n\n` +
      `Ce rappel est envoyé automatiquement tous les 6 mois aux comptes sans 2FA. Il n'a aucun effet bloquant : votre accès à l'application reste inchangé.\n`,
  });
}

// ------------------------------------------------------------
// Déclencheur n°5 — DON / SOUTIEN AU PROJET.
// Envoie au DONATEUR un e-mail de MERCI personnalisé dès que son statut de
// donateur est enregistré / validé (POST /api/users/donation). Le projet est
// conçu et hébergé en solo, sur fonds propres : le soutien couvre l'hébergement
// et la maintenance. RÈGLE NON BLOQUANTE : un échec d'envoi ne fait JAMAIS
// échouer l'enregistrement du don (cf. sendMail).
// ------------------------------------------------------------
/**
 * @param {object} p
 * @param {string} p.to         adresse e-mail du donateur
 * @param {string} [p.firstName]
 */
function notifyDonationThankYou({ to, firstName }) {
  const prenom = escapeHtml(firstName || '');
  const salutation = prenom ? `Bonjour ${prenom}` : 'Bonjour';
  const body = `
    <p>${salutation},</p>
    <p>Merci infiniment pour votre don à <strong>Geek0thek</strong>.</p>
    <p>Ce projet est conçu et hébergé en solo, sur fonds propres : votre soutien finance directement l'hébergement, la maintenance et le développement de la médiathèque. Chaque contribution, quelle qu'en soit la taille, fait une vraie différence.</p>
    <p>À très vite sur ${appLink('Geek0thek')} !</p>
    <p style="color:#94a3b8;font-size:13px;">— L'équipe (enfin, moi) Geek0thek</p>`;
  return sendBrandedMail({
    to,
    subject: 'Merci pour votre soutien à Geek0thek',
    title: 'Merci pour votre don !',
    body,
    text:
      `${salutation},\n\n` +
      `Merci infiniment pour votre don à Geek0thek.\n\n` +
      `Ce projet est conçu et hébergé en solo, sur fonds propres : votre soutien finance directement l'hébergement, la maintenance et le développement de la médiathèque. Chaque contribution, quelle qu'en soit la taille, fait une vraie différence.\n\n` +
      `À très vite sur ${env.appUrl} !\n` +
      `— L'équipe (enfin, moi) Geek0thek\n`,
  });
}

// ------------------------------------------------------------
// Déclencheur n°6 — INVITATION D'UN COMPTE INVITÉ (guest_readonly).
// Envoié au DESTINATAIRE d'un partage de collection à une adresse e-mail
// EXTERNE : un compte de consultation a été créé pour lui. Le lien pointe
// vers la page de connexion — le destinataire utilise la section
// « Se connecter (Consultation uniquement) » + code OTP à 8 chiffres.
// SÉCURITÉ : aucun jeton / mot de passe dans le lien (URL publique /login).
// ------------------------------------------------------------
/**
 * @param {object} p
 * @param {string} p.to              adresse e-mail du destinataire (invité)
 * @param {string} [p.recipientName] nom du destinataire (pour la salutation)
 * @param {string} p.ownerName       nom du propriétaire qui ouvre l'accès
 */
function notifyGuestInvited({ to, recipientName, ownerName }) {
  const prenom = escapeHtml(recipientName || '');
  const salutation = prenom ? `Bonjour ${prenom}` : 'Bonjour';
  // Lien GÉNÉRIQUE vers la page de connexion (section consultation) : aucun
  // jeton, mot de passe ou identifiant de l'émetteur n'est transmis.
  const loginUrl = `${appBaseUrl()}/login`;
  const body = `
    <p>${salutation},</p>
    <p><strong>${escapeHtml(ownerName)}</strong> vous a ouvert l'accès en consultation à ses collections sur <strong>Geek0thek</strong>.</p>
    <p>Un compte de consultation (lecture seule) a été créé pour vous. Pour y accéder :</p>
    <ol>
      <p style="margin:4px 0;">1. Rendez-vous sur ${appLink('la page de connexion', loginUrl)} ;</p>
      <p style="margin:4px 0;">2. Utilisez la section <strong>« Se connecter (Consultation uniquement) »</strong> en bas de la page ;</p>
      <p style="margin:4px 0;">3. Saisissez votre adresse e-mail et cliquez sur <strong>« Envoyer le code »</strong> ;</p>
      <p style="margin:4px 0;">4. Saisissez le <strong>code à 8 chiffres</strong> reçu par e-mail.</p>
    </ol>
    <p style="color:#94a3b8;font-size:13px;">Votre accès est en lecture seule et limité aux bibliothèques qui vous ont été partagées. Si vous n'êtes pas à l'origine de cette invitation, ignorez ce message.</p>`;
  return sendBrandedMail({
    to,
    subject: `Invitation : consultation des collections de ${ownerName} sur Geek0thek`,
    title: 'Invitation à la consultation',
    body,
    text:
      `${salutation},\n\n` +
      `${ownerName} vous a ouvert l'accès en consultation à ses collections sur Geek0thek.\n` +
      `Un compte de consultation (lecture seule) a été créé pour vous. Pour y accéder :\n` +
      `1. Rendez-vous sur ${loginUrl} ;\n` +
      `2. Utilisez la section « Se connecter (Consultation uniquement) » en bas de la page ;\n` +
      `3. Saisissez votre adresse e-mail et cliquez sur « Envoyer le code » ;\n` +
      `4. Saisissez le code à 8 chiffres reçu par e-mail.\n\n` +
      `Votre accès est en lecture seule et limité aux bibliothèques qui vous ont été partagées.\n`,
  });
}

// ------------------------------------------------------------
// Déclencheur n°7 — CODE OTP DE CONNEXION (comptes invités guest_readonly).
// Envoié au DESTINATAIRE dès qu'il demande un code depuis la section
// « Se connecter (Consultation uniquement) » de /login. Le code à 8 chiffres
// est aléatoire, valable 10 minutes, à usage unique et limité à 5 tentatives
// de saisie (cf. controllers/authController.js -> requestGuestOtp /
// verifyGuestOtp). Seul son HACHAGE SHA-256 est stocké en base (otp_codes).
// ------------------------------------------------------------
/**
 * @param {object} p
 * @param {string} p.to              adresse e-mail du destinataire (invité)
 * @param {string} [p.recipientName] nom du destinataire (pour la salutation)
 * @param {string} p.code            code à 8 chiffres (valable 10 min, usage unique)
 */
function notifyGuestOtpCode({ to, recipientName, code }) {
  const prenom = escapeHtml(recipientName || '');
  const salutation = prenom ? `Bonjour ${prenom}` : 'Bonjour';
  const body = `
    <p>${salutation},</p>
    <p>Votre code de connexion à la consultation Geek0thek est :</p>
    <p style="text-align:center;font-size:28px;font-weight:bold;letter-spacing:6px;color:#38bdf8;background:#0f172a;border:1px solid #334155;border-radius:8px;padding:12px 20px;margin:20px 0;">${escapeHtml(code)}</p>
    <p>Ce code est valable <strong>10 minutes</strong>, à usage unique (5 tentatives de saisie maximum).</p>
    <p style="color:#94a3b8;font-size:13px;">Si vous n'êtes pas à l'origine de cette demande, ignorez ce message : votre accès reste inchangé.</p>`;
  return sendBrandedMail({
    to,
    subject: 'Votre code de consultation Geek0thek',
    title: 'Code de connexion (consultation)',
    body,
    text:
      `${salutation},\n\n` +
      `Votre code de connexion à la consultation Geek0thek est :\n\n` +
      `   ${code}\n\n` +
      `Ce code est valable 10 minutes, à usage unique (5 tentatives de saisie maximum).\n\n` +
      `Si vous n'êtes pas à l'origine de cette demande, ignorez ce message : votre accès reste inchangé.\n`,
  });
}

module.exports = {
  isConfigured,
  sendMail,
  notifyAccountCreated,
  notifyLibraryShared,
  notifyGuestInvited,
  notifyGuestOtpCode,
  notifyPasswordReset,
  notifyPasswordReminder,
  notifyDonationThankYou,
};
