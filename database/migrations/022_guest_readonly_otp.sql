-- 022 : COMPTES INVITÉS LECTURE SEULE (guest_readonly) + CODES OTP DE CONNEXION
--
-- Rôle « guest_readonly » : compte créé automatiquement quand un utilisateur
-- partage sa collection à une adresse e-mail EXTERNE (pas encore enregistrée).
-- Le compte n'a AUCUN droit d'hébergement, ne peut PAS être impersonné et ne
-- se connecte JAMAIS par mot de passe : uniquement via le code OTP à 8 chiffres
-- envoyé par e-mail (section « Se connecter (Consultation uniquement) » de /login).
--
-- users.role : élargissement de la contrainte CHECK de ('admin','user') à
-- ('admin','user','guest_readonly'). Idempotent : DROP CONSTRAINT IF EXISTS +
-- ADD CONSTRAINT (même pattern que library-shares.scope-all-libraries).
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'user', 'guest_readonly'));

-- otp_codes : codes de connexion à usage unique pour les comptes invités.
--   code_hash  : HACHAGE SHA-256 du code (le code brut n'est JAMAIS persisté,
--                même pattern que password_resets.token_hash).
--   expires_at : expiration courte (10 min) — un code expiré est refusé.
--   attempts   : nombre de tentatives de saisie (max 5 avant invalidation).
--   used_at    : horodatage de la consommation (usage unique, à la vérification).
CREATE TABLE IF NOT EXISTS otp_codes (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash VARCHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_otp_codes_user ON otp_codes(user_id);
