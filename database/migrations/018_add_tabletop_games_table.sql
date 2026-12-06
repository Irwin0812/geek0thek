-- ============================================================
-- Migration 018 : bibliothèque JEUX DE RÔLE / PLATEAUX (table
-- `tabletop_games`) — même pattern que vinyls/comics/video_games/
-- books_magazines : UNE SEULE TABLE pour les deux types,
-- distingués par `entry_type` ('boardgame' | 'rpg') ; couvertures
-- stockées LOCALEMENT dans <uploads>/tabletop/ (téléchargement des
-- URL distantes inclus, conversion WebP), date d'ajout métier
-- added_date, vue publique public_tabletop_games + flag
-- users.share_tabletop.
-- Idempotente (CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT
-- EXISTS) : sans effet si déjà appliquée.
-- NB : cette même migration est également appliquée automatiquement au
-- démarrage de l'API (backend/src/config/db.js, tableau MIGRATIONS :
-- « tabletop_games.table »). Ce script sert à l'application manuelle
-- (psql) sur une base existante.
--
-- Usage :
--   psql "$DATABASE_URL" -f database/migrations/018_add_tabletop_games_table.sql
-- ============================================================

CREATE TABLE IF NOT EXISTS tabletop_games (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- Chaîne d'accès locale (/uploads/tabletop/xxx.ext) ou URL distante (http...)
    cover_url     TEXT,
    -- Type d'entrée : 'boardgame' (jeu de plateau) ou 'rpg' (jeu de rôle)
    entry_type    VARCHAR(20) NOT NULL DEFAULT 'boardgame'
                   CHECK (entry_type IN ('boardgame', 'rpg')),
    title         TEXT        NOT NULL,
    -- Système JDR / univers (rpg) OU auteur / designer (boardgame)
    system_or_designer TEXT,
    publisher     TEXT,
    -- Année de sortie seule (menu déroulant du formulaire) ou null
    release_year  INTEGER,
    -- Contraintes de jeu : joueurs min/max, durée de partie (minutes),
    -- âge minimum (null = non renseigné)
    players_min   INTEGER,
    players_max   INTEGER,
    playtime_minutes INTEGER,
    min_age       INTEGER,
    -- Genre (rpg) OU mécanique (boardgame)
    genre_mechanic TEXT,
    -- « Format » / « Collection » (menus déroulants du formulaire) : clés
    -- normalisées INDÉPENDANTES de la langue — l'affichage est traduit côté
    -- frontend. Nullable : menu vide = NULL.
    format        VARCHAR(50),
    collection    VARCHAR(50),
    -- « Statut » (Possédé / En cours / Souhaité…) et « État » du support
    status        VARCHAR(50),
    condition     VARCHAR(50),
    -- Provenance de la fiche (manuel / bgg…) + identifiant externe générique
    -- (ex. id BoardGameGeek)
    source        VARCHAR(50),
    external_id   TEXT,
    notes         TEXT,
    -- Date d'ajout du jeu à la collection (défaut = jour de la création)
    added_date    DATE        NOT NULL DEFAULT CURRENT_DATE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tabletop_games_user_id   ON tabletop_games(user_id);
CREATE INDEX IF NOT EXISTS idx_tabletop_games_entry_type ON tabletop_games(entry_type);
CREATE INDEX IF NOT EXISTS idx_tabletop_games_title     ON tabletop_games(title);
CREATE INDEX IF NOT EXISTS idx_tabletop_games_system    ON tabletop_games(system_or_designer);
CREATE INDEX IF NOT EXISTS idx_tabletop_games_publisher ON tabletop_games(publisher);
CREATE INDEX IF NOT EXISTS idx_tabletop_games_genre     ON tabletop_games(genre_mechanic);
CREATE INDEX IF NOT EXISTS idx_tabletop_games_format    ON tabletop_games(format);
CREATE INDEX IF NOT EXISTS idx_tabletop_games_collection ON tabletop_games(collection);
CREATE INDEX IF NOT EXISTS idx_tabletop_games_status    ON tabletop_games(status);
CREATE INDEX IF NOT EXISTS idx_tabletop_games_condition ON tabletop_games(condition);
CREATE INDEX IF NOT EXISTS idx_tabletop_games_release_year ON tabletop_games(release_year);
CREATE INDEX IF NOT EXISTS idx_tabletop_games_external_id ON tabletop_games(external_id) WHERE external_id IS NOT NULL;

-- Trigger : updated_at de la table tabletop_games (la fonction
-- set_updated_at() est posée par database/init.sql sur les volumes neufs ;
-- le bloc DO ci-dessous la crée si elle manque sur un volume rattrapé).
DO $migrate$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'set_updated_at'
  ) THEN
    CREATE FUNCTION set_updated_at() RETURNS TRIGGER AS $fn$
    BEGIN
      NEW.updated_at = now();
      RETURN NEW;
    END;
    $fn$ LANGUAGE plpgsql;
  END IF;
END $migrate$;

DROP TRIGGER IF EXISTS trg_tabletop_games_updated_at ON tabletop_games;
CREATE TRIGGER trg_tabletop_games_updated_at
    BEFORE UPDATE ON tabletop_games
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Partage granulaire de la visibilité publique (jeux de rôle / plateaux) —
-- même pattern que share_vinyls / share_comics / share_video_games /
-- share_books (défaut TRUE : aucun changement d'ergonomie pour les comptes
-- existants).
ALTER TABLE users ADD COLUMN IF NOT EXISTS share_tabletop BOOLEAN NOT NULL DEFAULT TRUE;

-- VUE : jeux de rôle / plateaux des collections publiques (lecture seule) —
-- même pattern que public_vinyls / public_comics / public_games /
-- public_books_magazines.
CREATE OR REPLACE VIEW public_tabletop_games AS
SELECT t.*, u.first_name, u.last_name
FROM tabletop_games t
JOIN users u ON u.id = t.user_id
WHERE u.is_public = TRUE AND u.share_tabletop = TRUE;
