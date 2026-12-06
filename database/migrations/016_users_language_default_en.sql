-- ============================================================
-- Migration 016 : langue par défaut de l'application = anglais
-- Change le défaut de la colonne `users.language` de « fr » à « en ».
-- Tant que l'utilisateur n'a pas fait de choix explicite
-- (PATCH /api/users/profile/language), son profil s'initialise en
-- anglais. Les valeurs déjà enregistrées ne sont PAS modifiées —
-- seul le défaut de la colonne change (les comptes existants
-- conservent leur langue).
-- Idempotente (SET DEFAULT) : sans effet si déjà appliquée.
-- NB : cette même migration est également appliquée automatiquement au
-- démarrage de l'API (backend/src/config/db.js, tableau MIGRATIONS :
-- « users.language-default-en »). Ce script sert à l'application manuelle
-- (psql) sur une base existante.
--
-- Usage :
--   psql "$DATABASE_URL" -f database/migrations/016_users_language_default_en.sql
-- ============================================================

ALTER TABLE users ALTER COLUMN language SET DEFAULT 'en';
