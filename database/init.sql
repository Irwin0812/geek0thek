-- ============================================================
-- Geek0thek - Initialisation PostgreSQL
-- Exécuté automatiquement par l'image postgres à la 1re
-- création du volume de données (./data).
-- ============================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ------------------------------------------------------------
-- Table USERS
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
    id             BIGSERIAL PRIMARY KEY,
    last_name      TEXT         NOT NULL,
    first_name     TEXT         NOT NULL,
    email          VARCHAR(255) NOT NULL UNIQUE,
    login          VARCHAR(80)  NOT NULL UNIQUE,
    password_hash  VARCHAR(255) NOT NULL,
    role           VARCHAR(20)  NOT NULL DEFAULT 'user'
                   CHECK (role IN ('admin', 'user', 'guest_readonly')),
    phone          VARCHAR(50),
    bio            TEXT,
    -- Visibilité de la collection : publique ou privée (choix utilisateur)
    is_public      BOOLEAN      NOT NULL DEFAULT TRUE,
    -- Activation / désactivation du compte (gérée par les administrateurs)
    is_active      BOOLEAN      NOT NULL DEFAULT TRUE,
    -- Sécurité à la première connexion : TRUE tant que le compte n'a pas
    -- encore changé ses identifiants de première installation. Le backend
    -- force alors l'onboarding (POST /api/auth/onboarding) : nouveau mot de
    -- passe OBLIGATOIRE (double saisie côté client) + pseudo de login
    -- personnalisable. Le drapeau est remis à FALSE une fois validé.
    must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
    -- Partage granulaire de la visibilité publique : quels éléments sont
    -- exposés quand is_public = TRUE (défaut TRUE : aucun changement
    -- d'ergonomie pour les comptes existants)
    share_vinyls   BOOLEAN      NOT NULL DEFAULT TRUE,
    share_comics   BOOLEAN      NOT NULL DEFAULT TRUE,
    share_video_games BOOLEAN  NOT NULL DEFAULT TRUE,
    share_books    BOOLEAN      NOT NULL DEFAULT TRUE,
    share_tabletop BOOLEAN      NOT NULL DEFAULT TRUE,
    share_movies   BOOLEAN      NOT NULL DEFAULT TRUE,
    -- Champs enrichis du profil (tous optionnels)
    avatar_url     TEXT,                       -- '/uploads/avatars/xxx.jpg' ou NULL
    -- Langue préférée de l'utilisateur (code ISO 639-1, défaut : anglais —
    -- appliquée tant que l'utilisateur n'a pas fait de choix explicite)
    language       VARCHAR(5)   NOT NULL DEFAULT 'en',
    -- Thème visuel préféré (dark / light / vinyl / comic / comic-books / pastel ;
    -- « cartoon » supprimé, mappé vers « comic-books » au boot par le back-end)
    theme          VARCHAR(50)  NOT NULL DEFAULT 'dark',
    gender         VARCHAR(1)   CHECK (gender IN ('H', 'F', 'O')),  -- H / F / O (Autre)
    birth_date     DATE,
    address        TEXT,
    country        TEXT,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

-- ------------------------------------------------------------
-- Table VINYLS
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS vinyls (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- Chaîne d'accès locale (/uploads/xxx.ext) ou URL distante (http...)
    cover_url     TEXT        NOT NULL,
    artist        TEXT         NOT NULL,
    title         TEXT         NOT NULL,
    track_count   INTEGER     NOT NULL DEFAULT 0 CHECK (track_count >= 0),
    tracklist     TEXT,                 -- liste des titres (1 titre par ligne)
    genre         TEXT,
    label         TEXT,
    release_date  DATE,
    barcode       VARCHAR(64) UNIQUE,
    -- Identifiant MusicBrainz (release MBID, UUID) de la parution
    mbid          VARCHAR(40),
    -- Identifiants Discogs de la parution (complément de MusicBrainz, via la
    -- recherche par code-barres EAN) : id de la release + URL de la fiche
    discogs_release_id BIGINT,
    discogs_url   TEXT,
    -- ENTITÉ ARTISTE (photo / logo) : id de l'entité artists (dédupliquée
    -- par nom normalisé, table créée plus bas — migration 007/008) +
    -- image portée PAR DISQUE : tous les disques d'un même artiste
    -- affichent LA MÊME photo / logo dans la grille « Mes Disques »
    -- (« /uploads/artists/… », URL distante, repli propre /img/no_group.jpg).
    artist_id     BIGINT,
    artist_image  TEXT,
    -- Remplace l'ancien « Année d'acquisition » (année entière) : date
    -- exacte d'ajout du vinyle à la collection (défaut = jour de la
    -- création). Alignée sur comics.added_date.
    acquired_date DATE        NOT NULL DEFAULT CURRENT_DATE,
    notes         TEXT,
    -- Options du vinyle (rangée horizontale du formulaire) : type de disque
    -- (« Vinyle » / « Compact », défaut « Vinyle »), « Édition spéciale
    -- (case à cocher), « Picture Disc » (Oui/Non), nombre de galettes (1 → 5)
    -- et couleurs de la galette (MULTI-SELECT, défaut « Noir ») : liste de
    -- couleurs séparées par des virgules (ex. « Noir, Orange, Métallisé »).
    disc_type          VARCHAR(20) NOT NULL DEFAULT 'Vinyle',
    is_special_edition BOOLEAN     NOT NULL DEFAULT FALSE,
    is_picture_disc    BOOLEAN     NOT NULL DEFAULT FALSE,
    discs_count        INTEGER     NOT NULL DEFAULT 1
                       CHECK (discs_count BETWEEN 1 AND 5),
    color              TEXT        NOT NULL DEFAULT 'Noir',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_vinyls_user_id   ON vinyls(user_id);
CREATE INDEX IF NOT EXISTS idx_vinyls_artist    ON vinyls(artist);
CREATE INDEX IF NOT EXISTS idx_vinyls_title     ON vinyls(title);
CREATE INDEX IF NOT EXISTS idx_vinyls_genre     ON vinyls(genre);
CREATE INDEX IF NOT EXISTS idx_vinyls_release   ON vinyls(release_date);
CREATE INDEX IF NOT EXISTS idx_vinyls_barcode   ON vinyls(barcode) WHERE barcode IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_vinyls_mbid      ON vinyls(mbid) WHERE mbid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_vinyls_discogs_release ON vinyls(discogs_release_id) WHERE discogs_release_id IS NOT NULL;
-- FK logique de l'entité Artiste (la table `artists` est créée plus bas).
CREATE INDEX IF NOT EXISTS idx_vinyls_artist_id ON vinyls(artist_id) WHERE artist_id IS NOT NULL;

-- ------------------------------------------------------------
-- Trigger : mise à jour automatique de updated_at
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_vinyls_updated_at ON vinyls;
CREATE TRIGGER trg_vinyls_updated_at
    BEFORE UPDATE ON vinyls
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- VUE : vinyles d'une collection publique (lecture seule)
-- ------------------------------------------------------------
CREATE OR REPLACE VIEW public_vinyls AS
SELECT v.*, u.first_name, u.last_name
FROM vinyls v
JOIN users u ON u.id = v.user_id
WHERE u.is_public = TRUE AND u.share_vinyls = TRUE;

-- ------------------------------------------------------------
-- Table COMICS (BD)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS comics (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- Chaîne d'accès locale (/uploads/comics/xxx.ext) ou URL distante (http...)
    cover_url     TEXT,
    title         TEXT         NOT NULL,
    series        TEXT,
    tome_number   VARCHAR(50),
    authors       TEXT         NOT NULL,
    illustrators  TEXT,
    publisher     TEXT         NOT NULL,
    release_date  VARCHAR(50),
    genre         TEXT,
    isbn          VARCHAR(20) UNIQUE,
    -- « Format » / « Collection » (menus déroulants du formulaire BD) : clés
    -- normalisées INDÉPENDANTES de la langue ('broche', 'cartonne', 'relie' /
    -- 'coffret', 'integrale') — l'affichage est traduit côté frontend.
    -- Nullable : menu vide (placeholder) = NULL.
    format        VARCHAR(50),
    collection    VARCHAR(50),
    synopsis      TEXT,
    -- ENTITÉ SÉRIE (image / logo) : id de l'entité series (dédupliquée par
    -- nom normalisé, table créée plus bas — migration 007/009) + image
    -- portée PAR BD : TOUS les tomes d'une même série affichent LA MÊME
    -- image / logo dans la grille « Mes BD » (« /uploads/series/… », repli
    -- propre /img/no_title.jpg).
    series_id     BIGINT,
    series_image  TEXT,
    -- « État » : conservé pour les lignes existantes (le formulaire ne le
    -- gère plus ; il a été remplacé par la date d'ajout ci-dessous).
    condition     VARCHAR(50)   NOT NULL DEFAULT 'Bon état',
    is_special_edition BOOLEAN NOT NULL DEFAULT FALSE,
    -- « Livre dédicacé » (case à cocher du formulaire BD)
    is_signed     BOOLEAN      NOT NULL DEFAULT FALSE,
    -- Remplace l'ancien champ « État » dans le formulaire : date d'ajout
    -- de la BD à la collection (défaut = jour de la création). Différente
    -- de created_at (horodatage horaire de la création technique) : c'est
    -- une DATE métier choisie par l'utilisateur.
    added_date    DATE         NOT NULL DEFAULT CURRENT_DATE,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_comics_user_id   ON comics(user_id);
CREATE INDEX IF NOT EXISTS idx_comics_isbn      ON comics(isbn) WHERE isbn IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_comics_title     ON comics(title);
CREATE INDEX IF NOT EXISTS idx_comics_authors   ON comics(authors);
CREATE INDEX IF NOT EXISTS idx_comics_publisher ON comics(publisher);
-- Recherche « auto-copie du synopsis par série » : retrouver les BD d'une
-- même série (comparaison insensible à la casse) avec un synopsis renseigné.
CREATE INDEX IF NOT EXISTS idx_comics_series    ON comics(lower(series))
     WHERE series IS NOT NULL;
-- FK logique de l'entité Série (la table `series` est créée plus bas).
CREATE INDEX IF NOT EXISTS idx_comics_series_id ON comics(series_id) WHERE series_id IS NOT NULL;

-- Trigger : updated_at de la table comics
DROP TRIGGER IF EXISTS trg_comics_updated_at ON comics;
CREATE TRIGGER trg_comics_updated_at
    BEFORE UPDATE ON comics
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- VUE : BD des collections publiques (lecture seule)
-- ------------------------------------------------------------
CREATE OR REPLACE VIEW public_comics AS
SELECT c.*, u.first_name, u.last_name
FROM comics c
JOIN users u ON u.id = c.user_id
WHERE u.is_public = TRUE AND u.share_comics = TRUE;

-- ------------------------------------------------------------
-- Table VIDEO_GAMES (jeux vidéo) — même pattern que vinyls/comics :
-- couvertures stockées LOCALEMENT dans <uploads>/games/ (téléchargement des
-- URL distantes inclus, conversion WebP), date d'ajout métier added_date,
-- vue publique public_games + flag users.share_video_games.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS video_games (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- Chaîne d'accès locale (/uploads/games/xxx.ext) ou URL distante (http...)
    cover_url     TEXT,
    title         TEXT        NOT NULL,
    platform      TEXT,
    developer     TEXT,
    publisher     TEXT,
    release_year  INTEGER,
    genre         TEXT,
    -- « Format » / « Collection » (menus déroulants du formulaire jeu) : clés
    -- normalisées INDÉPENDANTES de la langue — l'affichage est traduit côté
    -- frontend. Nullable : menu vide = NULL.
    format        VARCHAR(50),
    collection    VARCHAR(50),
    -- « Statut » (Possédé / En cours / Souhaité…) et « État » du support
    status        VARCHAR(50),
    condition     VARCHAR(50),
    -- Classification PEGI (3, 7, 12, 16, 18 ; null = non classé)
    pegi          INTEGER,
    -- Provenance de la fiche (manuel / steam / igdb…) + identifiants externes
    source        VARCHAR(50),
    external_id   TEXT,
    steam_appid   BIGINT,
    igdb_id       BIGINT,
    -- Code-barres (EAN/UPC) du jeu physique (recherche / import par scan) —
    -- même pattern que vinyls.barcode (migration « video_games.barcode »).
    barcode       VARCHAR(20),
    notes         TEXT,
    -- Date d'ajout du jeu à la collection (défaut = jour de la création)
    added_date    DATE        NOT NULL DEFAULT CURRENT_DATE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_video_games_user_id   ON video_games(user_id);
CREATE INDEX IF NOT EXISTS idx_video_games_title     ON video_games(title);
CREATE INDEX IF NOT EXISTS idx_video_games_platform  ON video_games(platform);
CREATE INDEX IF NOT EXISTS idx_video_games_developer ON video_games(developer);
CREATE INDEX IF NOT EXISTS idx_video_games_publisher ON video_games(publisher);
CREATE INDEX IF NOT EXISTS idx_video_games_release_year ON video_games(release_year);
CREATE INDEX IF NOT EXISTS idx_video_games_genre     ON video_games(genre);
CREATE INDEX IF NOT EXISTS idx_video_games_format    ON video_games(format);
CREATE INDEX IF NOT EXISTS idx_video_games_collection ON video_games(collection);
CREATE INDEX IF NOT EXISTS idx_video_games_status    ON video_games(status);
CREATE INDEX IF NOT EXISTS idx_video_games_condition ON video_games(condition);
CREATE INDEX IF NOT EXISTS idx_video_games_pegi      ON video_games(pegi);
CREATE INDEX IF NOT EXISTS idx_video_games_source    ON video_games(source);
CREATE INDEX IF NOT EXISTS idx_video_games_external_id ON video_games(external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_video_games_steam_appid ON video_games(steam_appid) WHERE steam_appid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_video_games_igdb_id   ON video_games(igdb_id) WHERE igdb_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_video_games_barcode   ON video_games(barcode) WHERE barcode IS NOT NULL;

-- Trigger : updated_at de la table video_games
DROP TRIGGER IF EXISTS trg_video_games_updated_at ON video_games;
CREATE TRIGGER trg_video_games_updated_at
    BEFORE UPDATE ON video_games
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- VUE : jeux vidéo des collections publiques (lecture seule)
-- ------------------------------------------------------------
CREATE OR REPLACE VIEW public_games AS
SELECT g.*, u.first_name, u.last_name
FROM video_games g
JOIN users u ON u.id = g.user_id
WHERE u.is_public = TRUE AND u.share_video_games = TRUE;

-- ------------------------------------------------------------
-- Table BOOKS_MAGAZINES (livres & magazines) — même pattern que
-- vinyls/comics/video_games : UNE SEULE TABLE pour les deux types,
-- distingués par `entry_type` ('book' | 'magazine') ; couvertures stockées
-- LOCALEMENT dans <uploads>/books/ (téléchargement des URL distantes inclus,
-- conversion WebP), date d'ajout métier added_date, vue publique
-- public_books_magazines + flag users.share_books.
-- ------------------------------------------------------------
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

-- Trigger : updated_at de la table books_magazines
DROP TRIGGER IF EXISTS trg_books_magazines_updated_at ON books_magazines;
CREATE TRIGGER trg_books_magazines_updated_at
    BEFORE UPDATE ON books_magazines
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- VUE : livres & magazines des collections publiques (lecture seule)
-- ------------------------------------------------------------
CREATE OR REPLACE VIEW public_books_magazines AS
SELECT b.*, u.first_name, u.last_name
FROM books_magazines b
JOIN users u ON u.id = b.user_id
WHERE u.is_public = TRUE AND u.share_books = TRUE;

-- ------------------------------------------------------------
-- Table TABLETOP_GAMES (jeux de rôle / plateaux) — même pattern que
-- vinyls/comics/video_games/books_magazines : UNE SEULE TABLE pour les deux
-- types, distingués par `entry_type` ('boardgame' | 'rpg') ; couvertures
-- stockées LOCALEMENT dans <uploads>/tabletop/ (téléchargement des URL
-- distantes inclus, conversion WebP), date d'ajout métier added_date, vue
-- publique public_tabletop_games + flag users.share_tabletop.
-- ------------------------------------------------------------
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

-- Trigger : updated_at de la table tabletop_games
DROP TRIGGER IF EXISTS trg_tabletop_games_updated_at ON tabletop_games;
CREATE TRIGGER trg_tabletop_games_updated_at
    BEFORE UPDATE ON tabletop_games
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- VUE : jeux de rôle / plateaux des collections publiques (lecture seule)
-- ------------------------------------------------------------
CREATE OR REPLACE VIEW public_tabletop_games AS
SELECT t.*, u.first_name, u.last_name
FROM tabletop_games t
JOIN users u ON u.id = t.user_id
WHERE u.is_public = TRUE AND u.share_tabletop = TRUE;

-- ------------------------------------------------------------
-- Table MOVIES_SERIES (bibliothèque FILMS & SÉRIES) — même pattern que
-- vinyls/comics/video_games/books_magazines/tabletop_games : UNE SEULE TABLE
-- pour les deux types, distingués par `entry_type` ('movie' | 'series') ;
-- couvertures stockées LOCALEMENT dans <uploads>/movies/ (téléchargement des
-- URL distantes inclus, conversion WebP), date d'ajout métier added_date, vue
-- publique public_movies_series + flag users.share_movies.
-- NB : cette même migration est également appliquée automatiquement au
-- démarrage de l'API (backend/src/config/db.js, tableau MIGRATIONS :
-- « movies_series.table »).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS movies_series (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- Chaîne d'accès locale (/uploads/movies/xxx.ext) ou URL distante (http...)
    cover_url     TEXT,
    -- Type d'entrée : 'movie' (film) ou 'series' (série TV)
    entry_type    VARCHAR(20) NOT NULL DEFAULT 'movie'
                   CHECK (entry_type IN ('movie', 'series')),
    title         TEXT        NOT NULL,
    -- Titre original (langue d'origine de l'œuvre)
    original_title TEXT,
    -- Réalisateur (film) OU créateur / showrunner (série)
    director_or_creator TEXT,
    -- Année de sortie seule (menu déroulant du formulaire) ou null
    release_year  INTEGER,
    -- Durée (minutes) : film = durée totale ; série = durée moyenne d'un épisode
    runtime_minutes INTEGER,
    -- Nombre de saisons (série uniquement) — null pour un film
    seasons_count INTEGER,
    genre         TEXT,
    -- « Format » / « Collection » (menus déroulants du formulaire) : clés
    -- normalisées INDÉPENDANTES de la langue — l'affichage est traduit côté
    -- frontend. Nullable : menu vide = NULL.
    format        VARCHAR(50),
    collection    VARCHAR(50),
    -- « Statut » (À voir / En cours / Vu / Terminé / Wishlist…) et « État »
    -- du support
    status        VARCHAR(50),
    condition     VARCHAR(50),
    -- Identifiants externes des catalogues de référence (recherche /
    -- pré-remplissage) : IMDB, TMDB, TVmaze
    imdb_id       TEXT,
    tmdb_id       TEXT,
    tvmaze_id     TEXT,
    -- Provenance de la fiche (manuel / imdb / tmdb…) + identifiant externe
    -- générique
    source        VARCHAR(50),
    external_id   TEXT,
    notes         TEXT,
    -- Date d'ajout du film / de la série à la collection (défaut = jour de la
    -- création)
    added_date    DATE        NOT NULL DEFAULT CURRENT_DATE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_movies_series_user_id   ON movies_series(user_id);
CREATE INDEX IF NOT EXISTS idx_movies_series_entry_type ON movies_series(entry_type);
CREATE INDEX IF NOT EXISTS idx_movies_series_title     ON movies_series(title);
CREATE INDEX IF NOT EXISTS idx_movies_series_director  ON movies_series(director_or_creator);
CREATE INDEX IF NOT EXISTS idx_movies_series_genre     ON movies_series(genre);
CREATE INDEX IF NOT EXISTS idx_movies_series_format    ON movies_series(format);
CREATE INDEX IF NOT EXISTS idx_movies_series_collection ON movies_series(collection);
CREATE INDEX IF NOT EXISTS idx_movies_series_status    ON movies_series(status);
CREATE INDEX IF NOT EXISTS idx_movies_series_condition ON movies_series(condition);
CREATE INDEX IF NOT EXISTS idx_movies_series_release_year ON movies_series(release_year);
CREATE INDEX IF NOT EXISTS idx_movies_series_imdb_id   ON movies_series(imdb_id) WHERE imdb_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_movies_series_tmdb_id   ON movies_series(tmdb_id) WHERE tmdb_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_movies_series_tvmaze_id ON movies_series(tvmaze_id) WHERE tvmaze_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_movies_series_external_id ON movies_series(external_id) WHERE external_id IS NOT NULL;

-- Trigger : updated_at de la table movies_series
DROP TRIGGER IF EXISTS trg_movies_series_updated_at ON movies_series;
CREATE TRIGGER trg_movies_series_updated_at
    BEFORE UPDATE ON movies_series
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- VUE : films & séries des collections publiques (lecture seule)
-- ------------------------------------------------------------
CREATE OR REPLACE VIEW public_movies_series AS
SELECT m.*, u.first_name, u.last_name
FROM movies_series m
JOIN users u ON u.id = m.user_id
WHERE u.is_public = TRUE AND u.share_movies = TRUE;

-- ------------------------------------------------------------
-- ENTITÉ ARTISTE (photo / logo d'artiste) — une ligne PAR NOM D'ARTISTE
-- DISTINCT, dédupliquée par nom normalisé (norm_name). L'image de chaque
-- disque est portée par la colonne vinyls.artist_image (copie par disque,
-- même pattern que cover_url) ; l'entité la conserve pour référence et
-- réutilisation. La table `series` des BD suit le même pattern (ci-dessous).
-- Voir database/migrations/007_ensure_vinyl_acquired_date.sql (sections 4/5)
-- et backend/src/utils/artistService.js — le contenu est IDENTIQUE pour que
-- les volumes neufs ET les volumes rattrapés par la migration 007 soient au
-- même schéma : l'image n'est PAS rétro-remplie ici, elle est récupérée
-- automatiquement à la prochaine création / modification d'un disque du
-- même artiste (cascade Last.fm -> Discogs / MusicBrainz + Cover Art
-- Archive, repli propre img/no_group.jpg).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS artists (
    id          BIGSERIAL PRIMARY KEY,
    name        TEXT         NOT NULL,
    norm_name   TEXT         NOT NULL,
    image_url   TEXT,                      -- « /uploads/artists/… » ou « /img/no_group.jpg »
    genre       TEXT,                      -- genre musical par défaut (propagé depuis un disque de l'artiste)
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT artists_norm_name_unique UNIQUE (norm_name)
);

CREATE INDEX IF NOT EXISTS idx_artists_name ON artists(name);

-- Trigger : updated_at de la table artists
DROP TRIGGER IF EXISTS trg_artists_updated_at ON artists;
CREATE TRIGGER trg_artists_updated_at
    BEFORE UPDATE ON artists
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- ENTITÉ SÉRIE (image / logo de série BD) — une ligne PAR NOM DE SÉRIE
-- DISTINCT, même pattern que `artists` : l'image de chaque tome est portée
-- par la colonne comics.series_image ci-dessus. Replui propre
-- img/no_title.jpg. Voir migrations 007 (section 5) / 009 et
-- backend/src/utils/seriesService.js.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS series (
    id          BIGSERIAL PRIMARY KEY,
    name        TEXT         NOT NULL,
    norm_name   TEXT         NOT NULL,
    image_url   TEXT,                      -- « /uploads/series/… » ou « /img/no_title.jpg »
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT series_norm_name_unique UNIQUE (norm_name)
);

CREATE INDEX IF NOT EXISTS idx_series_name ON series(name);

-- Trigger : updated_at de la table series
DROP TRIGGER IF EXISTS trg_series_updated_at ON series;
CREATE TRIGGER trg_series_updated_at
    BEFORE UPDATE ON series
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------
-- Admin de test principal (unique)
--   Login  : admin
--   Mot de passe : admin  (hashé bcrypt, coût 12)
--   must_change_password = FALSE : le compte de test est utilisable
--   directement avec admin / admin (pas d'onboarding forcé). Les données,
--   collections, historiques et réglages du compte sont conservés — seule la
--   ligne d'identifiants est (re)posée.
-- ------------------------------------------------------------
INSERT INTO users (last_name, first_name, email, login, password_hash, role, is_public, must_change_password)
VALUES (
    'Admin',
    'Admin',
    'admin@geek0thek.local',
    'admin',
    '$2a$12$h547RjPf2TsG0je18jW.gOyhZFKEuxvCqe32Z9EgRPFEqARyz.2wC',
    'admin',
    TRUE,
    FALSE
)
ON CONFLICT (login) DO NOTHING;
