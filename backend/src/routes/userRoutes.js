/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const express = require('express');
const {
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
} = require('../controllers/userController');
const { authenticate, requireAdmin, requirePasswordChanged, requireNotGuest } = require('../middlewares/auth');
const { uploadAvatar } = require('../middlewares/upload');

const router = express.Router();

// Lecture sans authentification : utilisateurs à collection publique
router.get('/public', listPublicUsers);

router.use(authenticate);
// Sécurité à la première connexion : tout compte dont le drapeau
// must_change_password est encore TRUE doit passer par
// POST /api/auth/onboarding avant d'accéder au reste de l'API.
router.use(requirePasswordChanged);

router.get('/me', getMe);
// Membres de l'application (tout utilisateur authentifié, pas besoin d'être
// admin) : liste les comptes actifs avec leurs compteurs de collection.
// Déclaré AVANT toute route paramétrée /:id — alimente la page
// « Bibliothèques partagées » (choix des destinataires des partages).
router.get('/all', listAllUsers);
// Langue préférée : endpoint dédié (body JSON : { "language": "fr" | "en" }).
// Doit être déclaré AVANT toute route paramétrée du style /:id.
router.patch('/profile/language', updateProfileLanguage);
// Thème visuel préféré : endpoint dédié (body JSON : { "theme": "dark" | "library" | "vinyl" | ... }).
// Doit être déclaré AVANT toute route paramétrée du style /:id.
router.patch('/profile/theme', updateProfileTheme);
// Multipart : champ "avatar" facultatif (image de profil) — le corps
// JSON reste accepté tel quel (multer passe les requêtes sans fichier).
// COMPTES INVITÉS (guest_readonly) : modification du profil INTERDITE (403)
// — seuls /me, /all, /profile/language et /profile/theme restent ouverts.
router.put('/me', requireNotGuest, uploadAvatar.single('avatar'), updateMe);

// ------------------------------------------------------------
// PARTAGE DE BIBLIOTHÈQUE (accès en consultation) — déclaré AVANT toute
// route paramétrée /:id. POST déclenche la notification e-mail au
// destinataire (cf. controllers/userController.js -> createLibraryShare).
// ------------------------------------------------------------
router.get('/library-shares', listLibraryShares);
// COMPTES INVITÉS (guest_readonly) : gestion des partages INTERDITE (403) —
// un invité ne peut que CONSULTER les collections qui lui sont partagées.
router.post('/library-shares', requireNotGuest, createLibraryShare);
// COMPTES INVITÉS LECTURE SEULE (guest_readonly) : partage d'une collection à
// une adresse e-mail EXTERNE — le compte invité est créé automatiquement et
// reçoit un e-mail d'invitation (connexion par code OTP, cf. authController).
router.post('/library-shares/guest', requireNotGuest, createGuestShare);
// Définition ATOMIQUE des scopes d'un destinataire (partage granulaire
// multi-bibliothèques) : body { scopes: string[], [ownerId] }. Déclaré AVANT
// toute route paramétrée /:id.
router.put('/library-shares/:recipientId', requireNotGuest, setLibraryShares);
router.delete('/library-shares/:id', requireNotGuest, deleteLibraryShare);

// ------------------------------------------------------------
// 2FA (Google Authenticator / TOTP) — optionnelle, gérée depuis la page
// profil. Déclaré AVANT toute route paramétrée /:id.
//   setup   : génère la clé secrète + URI otpauth:// (QR code)
//   enable  : active la 2FA après confirmation d'un code valide
//   disable : désactive la 2FA et efface la clé
// ------------------------------------------------------------
// COMPTES INVITÉS (guest_readonly) : 2FA INTERDITE (403) — pas de mot de passe.
router.post('/totp/setup', requireNotGuest, setupTotp);
router.post('/totp/enable', requireNotGuest, enableTotp);
router.post('/totp/disable', requireNotGuest, disableTotp);

// ------------------------------------------------------------
// DON / SOUTIEN AU PROJET (PayPal) — enregistre le statut de donateur du
// compte courant (users.is_donor = TRUE) et déclenche l'e-mail de MERCI
// personnalisé (cf. controllers/userController.js -> recordDonation).
// Déclaré AVANT toute route paramétrée /:id.
// ------------------------------------------------------------
router.post('/donation', recordDonation);

router.get('/', requireAdmin, listUsers);
router.post('/', requireAdmin, uploadAvatar.single('avatar'), createUser);
router.put('/:id', requireAdmin, uploadAvatar.single('avatar'), updateUser);
router.delete('/:id', requireAdmin, deleteUser);

module.exports = router;
