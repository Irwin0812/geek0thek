-- ============================================================
-- Migration 017 : bibliothèque LIVRES & MAGAZINES (table
-- `books_magazines`) — même pattern que vinyls/comics/video_games :
-- UNE SEULE TABLE pour les deux types, distingués par `entry_type`
-- ('book' | 'magazine') ; couvertures stockées LOCALEMENT dans
-- <uploads>/books/ (téléchargement des URL distantes inclus,
-- conversion WebP), date d'ajout métier added_date, vue publique
-- public_books_magazines + flag users.share_books.
-- Idempotente (CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT
-- EXISTS) : sans effet si déjà appliquée.
-- NB : cette même migration est également appliquée automatiquement au
-- démarrage de l'API (backend/src/config/db.js, tableau MIGRATIONS :
-- « books_magazines.table »). Ce script sert à l'application manuelle
-- (psql) sur une base existante.
--
-- Usage :
--   psql "$DATABASE_URL" -f database/migrations/017_add_books_magazines_table.sql
-- ============================================================

CREATE TABLE IF NOT EXISTS books_magazines (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- Chaîne d'accès locale (/uploads/books/xxx.ext) ou URL distante (http...)
    cover_url     TEXT,
    -- Type d'entrée : 'book' (livre) ou 'magazine' (numéro de magazine)
    entry_type    VARCHAR(20) NOT NULL DEFAULT 'book'
                   CHECK (entry_type IN ('book', 'magazine')),
    title         TEXT        NOT NULL,
    -- Nom de la série (livre) OU nom du magazine (ex. « Sciences et Vie »)
    series_or_magazine TEXT,
    -- Numéro du magazine (ex. « 4 », « HS 12 ») — null pour un livre
    issue_number  TEXT,
    -- Périodicité du magazine (Mensuel, Bimensuel, Trimestriel…) — null
    -- pour un livre
    periodicity   TEXT,
    -- Date de parution complète (AAAA-MM-JJ) ou null
    publication_date DATE,
    -- Année de parution seule (menu déroulant du formulaire) ou null
    release_year  INTEGER,
    -- Auteur (livre) OU éditeur (magazine)
    author_or_publisher TEXT,
    -- ISBN (livre) OU ISSN (magazine) — unique par utilisateur
    isbn_issn     VARCHAR(20),
    genre         TEXT,
    -- « Format » / « Collection » (menus déroulants du formulaire) : clés
    -- normalisées INDÉPENDANTES de la langue — l'affichage est traduit côté
    -- frontend. Nullable : menu vide = NULL.
    format        VARCHAR(50),
    collection    VARCHAR(50),
    -- « Statut » (Possédé / En cours / Souhaité…) et « État » du support
    status        VARCHAR(50),
    condition     VARCHAR(50),
    notes         TEXT,
    -- Date d'ajout du livre/magazine à la collection (défaut = jour de la
    -- création)
    added_date    DATE        NOT NULL DEFAULT CURRENT_DATE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_books_magazines_user_id   ON books_magazines(user_id);
CREATE INDEX IF NOT EXISTS idx_books_magazines_entry_type ON books_magazines(entry_type);
CREATE INDEX IF NOT EXISTS idx_books_magazines_title     ON books_magazines(title);
CREATE INDEX IF NOT EXISTS idx_books_magazines_series    ON books_magazines(series_or_magazine);
CREATE INDEX IF NOT EXISTS idx_books_magazines_author    ON books_magazines(author_or_publisher);
CREATE INDEX IF NOT EXISTS idx_books_magazines_genre     ON books_magazines(genre);
CREATE INDEX IF NOT EXISTS idx_books_magazines_format    ON books_magazines(format);
CREATE INDEX IF NOT EXISTS idx_books_magazines_collection ON books_magazines(collection);
CREATE INDEX IF NOT EXISTS idx_books_magazines_status    ON books_magazines(status);
CREATE INDEX IF NOT EXISTS idx_books_magazines_condition ON books_magazines(condition);
CREATE INDEX IF NOT EXISTS idx_books_magazines_release_year ON books_magazines(release_year);
CREATE INDEX IF NOT EXISTS idx_books_magazines_publication_date ON books_magazines(publication_date);
-- ISBN/ISSN unique par utilisateur (plusieurs NULL tolérés) : un même
-- livre/magazine ne peut pas être ajouté deux fois dans la même collection,
-- mais deux utilisateurs peuvent posséder le même titre.
CREATE UNIQUE INDEX IF NOT EXISTS idx_books_magazines_isbn_issn
    ON books_magazines(user_id, isbn_issn) WHERE isbn_issn IS NOT NULL;

-- Trigger : updated_at de la table books_magazines (la fonction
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

DROP TRIGGER IF EXISTS trg_books_magazines_updated_at ON books_magazines;
CREATE TRIGGER trg_books_magazines_updated_at
    BEFORE UPDATE ON books_magazines
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Partage granulaire de la visibilité publique (livres & magazines) — même
-- pattern que share_vinyls / share_comics / share_video_games (défaut TRUE :
-- aucun changement d'ergonomie pour les comptes existants).
ALTER TABLE users ADD COLUMN IF NOT EXISTS share_books BOOLEAN NOT NULL DEFAULT TRUE;

-- VUE : livres & magazines des collections publiques (lecture seule) — même
-- pattern que public_vinyls / public_comics / public_games.
CREATE OR REPLACE VIEW public_books_magazines AS
SELECT b.*, u.first_name, u.last_name
FROM books_magazines b
JOIN users u ON u.id = b.user_id
WHERE u.is_public = TRUE AND u.share_books = TRUE;
