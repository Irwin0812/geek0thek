/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
const { Pool } = require('pg');
const env = require('./env');

const pool = new Pool({
  host: env.db.host,
  port: env.db.port,
  user: env.db.user,
  password: env.db.password,
  database: env.db.database,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

pool.on('error', (err) => {
  console.error('[db] Erreur inattendue du pool PostgreSQL :', err.message);
});

/**
 * Exécute une requête paramétrée.
 * @param {string} text SQL avec placeholders $1, $2...
 * @param {Array}  params valeurs bindées
 */
async function query(text, params) {
  const start = Date.now();
  const result = await pool.query(text, params);
  if (env.nodeEnv === 'development') {
    console.log('[db] requête exécutée :', text.replace(/\s+/g, ' ').trim(), `${Date.now() - start}ms`);
  }
  return result;
}

// ------------------------------------------------------------
// Migrations idempotentes
//   init.sql ne s'exécute QUE la 1re création du volume de
//   données PostgreSQL. Les schémas créés avant un ajout de
//   colonne doivent donc rattraper le retard ici, au démarrage
//   de l'API. Chaque instruction est idempotente (IF NOT
//   EXISTS / OR REPLACE) : elle peut s'exécuter à chaque boot.
// ------------------------------------------------------------
const MIGRATIONS_APPLIED = 'schema_migrations';

const MIGRATIONS = [
  // Suivi des migrations appliquées : évite de ré-exécuter les instructions
  // idempotentes à CHAQUE démarrage (notamment l'UPDATE full-table de
  // backfill « vinyls.added-date », coûteux sur une collection volumineuse).
  {
    name: 'meta.schema-migrations',
    statements: [
      'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());',
      // Idempotent à chaque boot.
      `INSERT INTO ${MIGRATIONS_APPLIED} (name) VALUES ('${MIGRATIONS_APPLIED}') ON CONFLICT (name) DO NOTHING;`,
    ],
  },
  // Tâche 2/3 — MBID MusicBrainz des disques (identifiant UUID de la release)
  {
    name: 'vinyls.mbid',
    statements: [
      'ALTER TABLE vinyls ADD COLUMN IF NOT EXISTS mbid VARCHAR(40);',
      'CREATE INDEX IF NOT EXISTS idx_vinyls_mbid ON vinyls(mbid) WHERE mbid IS NOT NULL;',
    ],
  },
  // Profil enrichi : activation du compte + champs optionnels
  // (avatar, sexe, date de naissance, adresse, pays)
  {
    name: 'users.profile-enriched',
    statements: [
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;`,
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;`,
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS gender VARCHAR(1);`,
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS birth_date DATE;`,
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS address TEXT;`,
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS country TEXT;`,
      // (Re)définit la contrainte de sexe avec OR REPLACE : indolore si absente
      `ALTER TABLE users DROP CONSTRAINT IF EXISTS users_gender_check;`,
      `ALTER TABLE users ADD CONSTRAINT users_gender_check CHECK (gender IN ('H', 'F', 'O'));`,
    ],
  },
  // Recherche Discogs par code-barres : identifiants Discogs de la release
  // (id numérique + URL de la fiche), en complément de l'MBID MusicBrainz.
  {
    name: 'vinyls.discogs',
    statements: [
      'ALTER TABLE vinyls ADD COLUMN IF NOT EXISTS discogs_release_id BIGINT;',
      'ALTER TABLE vinyls ADD COLUMN IF NOT EXISTS discogs_url TEXT;',
      'CREATE INDEX IF NOT EXISTS idx_vinyls_discogs_release ON vinyls(discogs_release_id) WHERE discogs_release_id IS NOT NULL;',
    ],
  },
  // Fiche LAST.FM d'un disque : URL de la fiche album (provenance de la
  // jaquette et des métadonnées, car Last.fm est PRIORITÉ 1 de la cascade) +
  // lien « Fiche Last.fm ↗ » du formulaire. Mêmes colonnes TEXT que
  // discogs_url : identifiants de PROVENANCE persistés avec le disque.
  {
    name: 'vinyls.lastfm',
    statements: [
      'ALTER TABLE vinyls ADD COLUMN IF NOT EXISTS lastfm_url TEXT;',
    ],
  },
  // Sélecteur granulaire de visibilité : partage des disques et des BD
  // indépendamment du drapeau global is_public. Défaut NOT NULL TRUE : les
  // collections déjà publiques restent intégralement visibles.
  {
    name: 'users.share-visibility',
    statements: [
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS share_vinyls BOOLEAN NOT NULL DEFAULT TRUE;',
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS share_comics BOOLEAN NOT NULL DEFAULT TRUE;',
    ],
  },
  // Langue préférée de l'utilisateur (code ISO 639-1, ex. « fr », « en ») :
  // NOT NULL, comme les autres préférences du profil.
  {
    name: 'users.language',
    statements: [
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS language VARCHAR(5) NOT NULL DEFAULT 'fr';`,
    ],
  },
  // La langue par défaut de l'application est désormais l'anglais : tant que
  // l'utilisateur n'a pas fait de choix explicite (PATCH /profile/language),
  // le profil s'initialise en « en ». Les valeurs déjà enregistrées ne sont
  // PAS modifiées — seul le défaut de la colonne change.
  {
    name: 'users.language-default-en',
    statements: [
      `ALTER TABLE users ALTER COLUMN language SET DEFAULT 'en';`,
    ],
  },
  // Thème visuel préféré (dark / library / vinyl / comic / comic-books / neon ;
  // « cartoon » mappé vers « comic-books », « pastel » vers « neon »,
  // cf. migrations dédiées) : NOT NULL DEFAULT 'dark' (défaut de l'appli).
  {
    name: 'users.theme',
    statements: [
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS theme VARCHAR(50) NOT NULL DEFAULT 'dark';`,
    ],
  },
  // Réparation des chemins de jaquettes stockés SANS le préfixe "/uploads/"
  // par d'anciennes versions de resolveCover/resolveComicCover (ex.
  // "/vinyls/cover-x.jpg" au lieu de "/uploads/vinyls/cover-x.jpg") : ces
  // chemins ne correspondaient à aucune route statique, d'où la jaquette
  // "disparue" après enregistrement. Idempotent : une fois réparé, la ligne
  // ne correspond plus aux conditions.
  {
    name: 'covers.uploads-prefix',
    statements: [
      `UPDATE vinyls SET cover_url = '/uploads' || cover_url WHERE cover_url LIKE '/vinyls/%';`,
      `UPDATE comics SET cover_url = '/uploads' || cover_url WHERE cover_url LIKE '/comics/%';`,
      // Variantes préfixées par une origine complète (http://…/uploads/…) :
      // on ne conserve que le chemin local servi par express.static.
      `UPDATE vinyls SET cover_url = substring(cover_url FROM '/uploads/.+')` +
      ` WHERE cover_url ~* '^https?://.+/uploads/';`,
      `UPDATE comics SET cover_url = substring(cover_url FROM '/uploads/.+')` +
      ` WHERE cover_url ~* '^https?://.+/uploads/';`,
    ],
  },
  // BDs : « Livre dédicacé » (booléen) + « Date d'ajout » (remplace le champ
  // « État » du formulaire) + index lower(series) pour l'auto-copie
  // intelligente du synopsis par série (voir migration SQL 003).
  {
    name: 'comics.signed-and-added-date',
    statements: [
      'ALTER TABLE comics ADD COLUMN IF NOT EXISTS is_signed BOOLEAN NOT NULL DEFAULT FALSE;',
      'ALTER TABLE comics ADD COLUMN IF NOT EXISTS added_date DATE NOT NULL DEFAULT CURRENT_DATE;',
      'CREATE INDEX IF NOT EXISTS idx_comics_series ON comics(lower(series)) WHERE series IS NOT NULL;',
    ],
  },
  // Disques : « Date d'ajout » (DATE métier, alignée sur comics.added_date)
  // remplace l'ancien « Année d'acquisition » (année entière). Idempotent :
  // au 1er boot la colonne est créée puis rétro-remplie (d'abord depuis
  // year_acquired — année seule, jour 1/1 — sinon CURRENT_DATE), ensuite
  // rendue NOT NULL avec défaut CURRENT_DATE ; l'ancienne colonne
  // year_acquired est retirée à la fin. N'est pas re-exécutée aux boots
  // suivants (table de suivi schema_migrations).
  // ATTENTION — vue public_vinyls : init.sql la crée en « SELECT v.* » et une
  // telle vue porte une dépendance PostgreSQL sur CHAQUE colonne de vinyls,
  // dont year_acquired. Le DROP COLUMN échouerait alors (« cannot drop
  // column … because other objects depend on it »), annulant TOUTE la
  // transaction y compris le ADD COLUMN ci-dessus — c'est exactement ce qui
  // laissait apparaître « column "acquired_date" does not exist ». On retire
  // donc d'abord la vue et on la recrée à l'identique après le drop.
  {
    name: 'vinyls.added-date',
    statements: [
      // 1. La vue dépend de year_acquired (SELECT v.*) : sans ce drop, l'étape
      // 5 échouerait et rollbackerait la migration entière.
      'DROP VIEW IF EXISTS public_vinyls;',
      'ALTER TABLE vinyls ADD COLUMN IF NOT EXISTS acquired_date DATE;',
      `DO $$ BEGIN
         IF EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = 'vinyls' AND column_name = 'year_acquired'
         ) THEN
           UPDATE vinyls SET acquired_date = make_date(year_acquired, 1, 1)
           WHERE year_acquired IS NOT NULL
             AND year_acquired BETWEEN 1000 AND 9999
             AND acquired_date IS NULL;
         END IF;
       END $$;`,
      'UPDATE vinyls SET acquired_date = CURRENT_DATE WHERE acquired_date IS NULL;',
      'ALTER TABLE vinyls ALTER COLUMN acquired_date SET NOT NULL;',
      'ALTER TABLE vinyls ALTER COLUMN acquired_date SET DEFAULT CURRENT_DATE;',
      // 5. L'ancienne colonne « année d'acquisition » n'est plus utilisée.
      'ALTER TABLE vinyls DROP COLUMN IF EXISTS year_acquired;',
      // 6. Restaure la vue (même corps qu'init.sql) : ses dépendances sont
      // cette fois établies sur le schéma courant (acquired_date incluse,
      // year_acquired absente) — plus aucun drop de colonne vinyls ne peut
      // être bloqué par elle par la suite.
      `CREATE OR REPLACE VIEW public_vinyls AS
       SELECT v.*, u.first_name, u.last_name
       FROM vinyls v
       JOIN users u ON u.id = v.user_id
       WHERE u.is_public = TRUE AND u.share_vinyls = TRUE;`,
    ],
  },
  // Disques : « Options » (rangée horizontale du formulaire) — édition
  // spéciale, picture disc, nombre de galettes et couleur de la galette.
  // Idempotent ; les colonnes existent depuis la migration 005. La borne du
  // CHECK est resserrée à la plage du formulaire (1 → 5) par la suite de
  // migrations « vinyls.discs-count-1-to-5 » ci-dessous (migration 006).
  {
    name: 'vinyls.options',
    statements: [
      'ALTER TABLE vinyls ADD COLUMN IF NOT EXISTS is_special_edition BOOLEAN NOT NULL DEFAULT FALSE;',
      'ALTER TABLE vinyls ADD COLUMN IF NOT EXISTS is_picture_disc BOOLEAN NOT NULL DEFAULT FALSE;',
      'ALTER TABLE vinyls ADD COLUMN IF NOT EXISTS discs_count INTEGER NOT NULL DEFAULT 1;',
      `ALTER TABLE vinyls ADD COLUMN IF NOT EXISTS color VARCHAR(50) NOT NULL DEFAULT 'Noir';`,
      `DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'vinyls_discs_count_check' AND conrelid = 'public.vinyls'::regclass
        ) THEN
          ALTER TABLE vinyls ADD CONSTRAINT vinyls_discs_count_check
            CHECK (discs_count BETWEEN 1 AND 5);
        END IF;
      END $$;`,
    ],
  },

  // « Nombre de Disques » resserré à la plage du formulaire (select 1 → 5) :
  // les valeurs existantes hors plage sont d'abord resserrées aux bornes,
  // PUIS la contrainte est remplacée — l'ordre des deux instructions est
  // crucial (la remplacer AVANT le resserrage échouerait sur les lignes
  // 6 → 20). Idempotent ; même contenu que
  // database/migrations/006_vinyls_discs_count_1_to_5.sql.
  {
    name: 'vinyls.discs-count-1-to-5',
    statements: [
      'UPDATE vinyls SET discs_count = LEAST(GREATEST(discs_count, 1), 5);',
      'ALTER TABLE vinyls DROP CONSTRAINT IF EXISTS vinyls_discs_count_check;',
      'ALTER TABLE vinyls ADD CONSTRAINT vinyls_discs_count_check CHECK (discs_count BETWEEN 1 AND 5);',
    ],
  },
  // ENTITÉ ARTISTE (photo / logo) — « Ajouter un disque » déclenche la
  // création d'artiste : réutilisation de l'image déjà stockée pour le même
  // nom, sinon récupération automatique (cascade : 1. Last.fm — priorité,
   // repli 2. Discogs / MusicBrainz + Cover Art Archive) et,
  // à défaut, repli propre sur l'image locale img/no_group.jpg. Deux niveaux :
  //  1. table `artists` : une ligne par nom d'artiste distinct (clé
  //     normalisée `norm_name`, même algorithme que normalizeArtistName() de
  //     backend/src/utils/musicBrainzClient.js — minuscules, apostrophes
  //     typographiques harmonisées, espaces réduits) ;
  //  2. colonnes vinyls.artist_id / vinyls.artist_image (même pattern que
  //     cover_url) : l'image est portée PAR DISQUE, de sorte que TOUS les
  //     disques d'un même artiste affichent LA MÊME photo / logo dans la grille
  //     « Mes Disques » (tuile du groupe). La colonne TEXT tolère aussi une
  //     URL distante ou img/no_group.jpg.
  {
    name: 'artists.table',
    statements: [
      `CREATE TABLE IF NOT EXISTS artists (
         id BIGSERIAL PRIMARY KEY,
         name TEXT NOT NULL,
         norm_name TEXT NOT NULL,
         image_url TEXT,
         created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
         updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
         CONSTRAINT artists_norm_name_unique UNIQUE (norm_name)
       );`,
      'CREATE INDEX IF NOT EXISTS idx_artists_name ON artists(name);',
      'ALTER TABLE vinyls ADD COLUMN IF NOT EXISTS artist_id BIGINT;',
      'ALTER TABLE vinyls ADD COLUMN IF NOT EXISTS artist_image TEXT;',
      'CREATE INDEX IF NOT EXISTS idx_vinyls_artist_id ON vinyls(artist_id) WHERE artist_id IS NOT NULL;',
      // Backfill idempotent : rattache chaque disque existant à sa ligne
      // d'artiste (créée si nécessaire, dédupliquée par nom normalisé).
      // L'image d'artiste n'est PAS rétro-remplie ici : elle est récupérée
      // automatiquement à la prochaine création / modification d'un disque de
      // cet artiste (cascade Last.fm -> Discogs / MusicBrainz + Cover Art
       // Archive), repli propre
      // img/no_group.jpg.
      `DO $$
       DECLARE
         v_artist TEXT;
         v_norm   TEXT;
       BEGIN
         FOR v_artist IN
           SELECT DISTINCT artist FROM vinyls WHERE btrim(artist) <> ''
         LOOP
           v_norm := lower(regexp_replace(
             btrim(replace(replace(v_artist, chr(8217), chr(39)), chr(8216), chr(39))),
             '\\s+', ' ', 'g'));
           INSERT INTO artists (name, norm_name) VALUES (v_artist, v_norm)
           ON CONFLICT (norm_name) DO NOTHING;

           UPDATE vinyls AS v SET artist_id = a.id
           FROM (SELECT id FROM artists WHERE norm_name = v_norm) a
           WHERE v.artist = v_artist AND v.artist_id IS NULL;
         END LOOP;
       END $$;`,
      // Recrée la vue publique : ses dépendances couvrent désormais aussi
      // artist_id / artist_image (mêmes colonnes que init.sql, SELECT v.*).
      // DROP d'abord (bases « vintage ») : la vue ancienne a une liste de
      // colonnes figée depuis sa création — sans ce drop, CREATE OR REPLACE
      // échouerait avec 42881 (« cannot change name of view column … »),
      // annulant TOUTE la transaction (tables artists jamais appliquées).
      'DROP VIEW IF EXISTS public_vinyls;',
      `CREATE OR REPLACE VIEW public_vinyls AS
       SELECT v.*, u.first_name, u.last_name
       FROM vinyls v
       JOIN users u ON u.id = v.user_id
       WHERE u.is_public = TRUE AND u.share_vinyls = TRUE;`,
    ],
  },

  // ENTITÉ SÉRIE (image / logo) — « Ajouter / modifier une BD » déclenche la
  // création de série : réutilisation de l'image déjà stockée pour le même
  // nom, sinon récupération automatique (Google Books -> Open Library) et, à
  // défaut, repli propre sur l'image locale img/no_title.jpg. Deux niveaux :
  //   1. table `series` : une ligne par nom de série distinct (clé normalisée
  //      `norm_name`, même algorithme que normalizeSeriesName() de
  //      backend/src/utils/seriesService.js — minuscules, apostrophes
  //      typographiques harmonisées, espaces réduits) ;
  //   2. colonnes comics.series_id / comics.series_image (même pattern que
  //      vinyls.artist_id / artist_image) : l'image est portée PAR BD, de
  //      sorte que TOUS les tomes d'une même série affichent LA MÊME image /
  //      logo. La colonne TEXT tolère aussi une URL distante ou
  //      img/no_title.jpg.
  {
    name: 'series.table',
    statements: [
      `CREATE TABLE IF NOT EXISTS series (
         id BIGSERIAL PRIMARY KEY,
         name TEXT NOT NULL,
         norm_name TEXT NOT NULL,
         image_url TEXT,
         created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
         updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
         CONSTRAINT series_norm_name_unique UNIQUE (norm_name)
       );`,
      'CREATE INDEX IF NOT EXISTS idx_series_name ON series(name);',
      'ALTER TABLE comics ADD COLUMN IF NOT EXISTS series_id BIGINT;',
      'ALTER TABLE comics ADD COLUMN IF NOT EXISTS series_image TEXT;',
      'CREATE INDEX IF NOT EXISTS idx_comics_series_id ON comics(series_id) WHERE series_id IS NOT NULL;',
      // Backfill idempotent : rattache chaque BD existante à sa ligne de
      // série (créée si nécessaire, dédupliquée par nom normalisé).
      // L'image de série n'est PAS rétro-remplie ici : elle est récupérée
      // automatiquement à la prochaine création / modification d'une BD de
      // cette série (recherche Google Books + Open Library), repli propre
      // img/no_title.jpg.
      `DO $$
       DECLARE
         v_series TEXT;
         v_norm   TEXT;
       BEGIN
         FOR v_series IN
           SELECT DISTINCT series FROM comics WHERE btrim(series) <> '' AND series IS NOT NULL
         LOOP
           v_norm := lower(regexp_replace(
             btrim(replace(replace(v_series, chr(8217), chr(39)), chr(8216), chr(39))),
             '\\s+', ' ', 'g'));
           INSERT INTO series (name, norm_name) VALUES (v_series, v_norm)
           ON CONFLICT (norm_name) DO NOTHING;

           UPDATE comics AS c SET series_id = s.id
           FROM (SELECT id FROM series WHERE norm_name = v_norm) s
           WHERE c.series = v_series AND c.series_id IS NULL;
         END LOOP;
       END $$;`,
      // Recrée la vue publique : ses dépendances couvrent désormais aussi
      // series_id / series_image (mêmes colonnes que init.sql, SELECT c.*).
      // DROP d'abord (bases « vintage ») : la vue ancienne a une liste de
      // colonnes figée depuis sa création — sans ce drop, CREATE OR REPLACE
      // échouerait avec 42881 (« cannot change name of view column … »),
      // annulant TOUTE la transaction (table series jamais appliquée).
      'DROP VIEW IF EXISTS public_comics;',
      `CREATE OR REPLACE VIEW public_comics AS
       SELECT c.*, u.first_name, u.last_name
       FROM comics c
       JOIN users u ON u.id = c.user_id
       WHERE u.is_public = TRUE AND u.share_comics = TRUE;`,
    ],
  },
   // RÉPARATION IDÉMPOTENTE — DISSOCIATION TOTALE image de SÉRIE ↔ couverture
   // du TOME. Des versions antérieures de l'appli pouvaient écrire dans
   // comics.series_image (ou series.image_url) la couverture d'UN AUTRE tome :
   // la garde DTO par ligne (seriesImageUrlOf) ne compare qu'à SA PROPRE
   // cover_url, donc cette contamination CROISÉE traversait l'API et s'affichait
   // sur la tuile de série (une jaquette de tome posée en image de série). Cette
   // migration purge, une seule fois, toute ligne dont series_image / image_url
   // correspond à la cover_url d'UNE DES BD (même ou autre — préfixe d'origine
   // mis à part) : l'image de série redevient strictement indépendante de la
   // couverture du tome. Idempotente (aucun match au 2e passage).
  {
    name: 'comics.series-image-cover-contamination',
    statements: [
      `UPDATE comics AS c
       SET series_image = NULL
       WHERE c.series_image IS NOT NULL
         AND btrim(c.series_image) <> ''
         AND EXISTS (
           SELECT 1 FROM comics o
           WHERE o.cover_url IS NOT NULL
             AND btrim(o.cover_url) <> ''
             AND regexp_replace(btrim(c.series_image), '^https?://[^/]+', '', 'g')
               = regexp_replace(btrim(o.cover_url), '^https?://[^/]+', '', 'g')
         );`,
      `UPDATE series AS s
       SET image_url = NULL
       WHERE s.image_url IS NOT NULL
         AND btrim(s.image_url) <> ''
         AND EXISTS (
           SELECT 1 FROM comics o
           WHERE o.cover_url IS NOT NULL
             AND btrim(o.cover_url) <> ''
             AND regexp_replace(btrim(s.image_url), '^https?://[^/]+', '', 'g')
               = regexp_replace(btrim(o.cover_url), '^https?://[^/]+', '', 'g')
         );`,
    ],
  },
   // TYPE DE DISQUE du formulaire « Ajouter / Modifier un disque » (1er
   // élément de la rangée des options) : « Vinyle » / « Compact », défaut
   // « Vinyle » — remplace l'ancienne option « Disque Vinyle ». Colonne
   // VARCHAR(20) NOT NULL avec rétro-remplissage « Vinyle » (cf. migration
   // 010, identique pour init.sql sur une base neuve).
   {
     name: 'vinyls.disc-type',
     statements: [
       `ALTER TABLE vinyls ADD COLUMN IF NOT EXISTS disc_type VARCHAR(20) NOT NULL DEFAULT 'Vinyle';`,
       `ALTER TABLE vinyls ALTER COLUMN disc_type SET DEFAULT 'Vinyle';`,
       `UPDATE vinyls SET disc_type = 'Vinyle' WHERE btrim(COALESCE(disc_type, '')) = '';`,
     ],
   },
  // Thèmes visuels : le thème « cartoon » a été RETIRÉ (plus de fichier
  // frontend/src/themes/cartoon.css ni d'entrée dans l'enum THEMES) au profit
  // du nouveau thème « comic-books ». Rétro-remplissage idempotent des
  // préférences déjà stockées : sans lui, un profil users.theme = 'cartoon'
  // resterait invalide côté API (clé inconnue refusée par cleanTheme) et
  // reprendrait le défaut 'dark' au prochain choix.
  {
    name: 'users.theme-cartoon-to-comic-books',
    statements: [
      `UPDATE users SET theme = 'comic-books' WHERE lower(theme) = 'cartoon';`,
    ],
  },
  // Thèmes visuels : le 6e thème « pastel » (ex-« Pastel », fichier
  // frontend/src/themes/pastel.css) a été REMPLACÉ par « neon » (Néon).
  // Les préférences déjà stockées sont résolues côté API via l'alias
  // LEGACY_THEME_ALIASES ; ce rétro-remplissage idempotent évite que la clé
  // « pastel » reste définitivement dans users.theme.
  {
    name: 'users.theme-pastel-to-neon',
    statements: [
      `UPDATE users SET theme = 'neon' WHERE lower(theme) = 'pastel';`,
    ],
  },
  // GENRE DE RÉFÉRENCE de l'ENTITÉ ARTISTE — au CAS A (premier disque de
  // l'artiste), le genre du tout premier disque est conservé sur l'entité
  // Artiste comme référence IMMUEBLE des FUTURS albums de cet artiste : les
  // disques suivants reçoivent automatiquement ce genre (le genre renvoyé par
  // l'API / le formulaire est ignoré) — SANS jamais retoucher les disques déjà
  // enregistrés (chacun garde son propre genre). Colonne TEXT (même
  // type que vinyls.genre), NULL si jamais défini.
  // Idempotent : ADD COLUMN IF NOT EXISTS.
  {
    name: 'artists.genre',
    statements: [
      'ALTER TABLE artists ADD COLUMN IF NOT EXISTS genre TEXT;',
    ],
  },
  // SÉCURITÉ À LA PREMIÈRE CONNEXION (onboarding) — drapeau
  // users.must_change_password : TRUE tant que le compte n'a pas encore
  // changé ses identifiants de première installation. La création de comptes
  // via l'API (POST /api/users) le pose à TRUE ; le seed de l'admin de test
  // (init.sql, login « admin » / mot de passe « admin ») le pose à FALSE. Le
  // backend force alors l'onboarding (POST /api/auth/onboarding : nouveau
  // mot de passe OBLIGATOIRE + pseudo de login personnalisable) et le remet
  // à FALSE une fois validé. Défaut NOT NULL FALSE : les comptes existants
  // ne sont JAMAIS bloqués par cette migration (seuls les comptes créés via
  // l'API après son application sont concernés ; l'admin de test seedé est à
  // FALSE).
  {
    name: 'users.must-change-password',
    statements: [
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;',
    ],
  },
  // RÉINITIALISATION DU COMPTE ADMIN DE TEST — le compte de test principal est
  // remis aux accès de test :
  //   Login  : admin
  //   Mot de passe : admin  (bcrypt coût 12)
  //   must_change_password = FALSE (connexion directe, sans onboarding forcé).
  // Identification par `role = 'admin'` : c'est le SEUL identifiant stable du
  // compte principal — son login (seed « Admin », puis « admin » / « Admirwin »)
  // ET son e-mail (seed « admin@geek0thek.local », puis modifié, ex.
  // « webmaster@igerarts.be ») peuvent avoir changé, mais le rôle admin reste.
  // RÈGLE STRICTE RESPECTÉE : seul le triplet (login, password_hash,
  // must_change_password) de la LIGNE users est modifié — l'e-mail, les données,
  // collections, historiques et réglages rattachés au compte ne sont JAMAIS
  // supprimés ni réinitialisés (tables vinyls / comics / artists / series /
  // avatars et préférences du profil intactes). Exécutée une seule fois (trace
  // schema_migrations) ; idempotente.
  {
    name: 'users.reset-test-admin-v2',
    statements: [
      `UPDATE users
       SET login = 'admin',
           password_hash = '$2a$12$h547RjPf2TsG0je18jW.gOyhZFKEuxvCqe32Z9EgRPFEqARyz.2wC',
           must_change_password = FALSE
       WHERE role = 'admin';`,
    ],
  },
  // PARTAGE DE BIBLIOTHÈQUE (accès en consultation) — table `library_shares` :
  // un utilisateur (owner_id) ouvre l'accès EN CONSULTATION à sa collection à
  // un autre utilisateur (granted_to_id). C'est le déclencheur de la
  // notification e-mail « partage de bibliothèque » (cf. utils/emailService.js
  // -> notifyLibraryShared). Colonnes :
  //   owner_id      — propriétaire de la collection qui ouvre l'accès
  //   granted_to_id — utilisateur destinataire qui reçoit l'accès en consultation
  //   scope         — « vinyls » | « comics » | « all » (toutes les collections)
  //   created_by    — id de l'utilisateur ayant créé le partage (owner ou admin)
  //   created_at    — horodatage
  // Contraintes : pas d'auto-partage (owner <> granted_to), unicité du couple
  // (owner, granted_to, scope) pour éviter les doublons.
  {
    name: 'library-shares.table',
    statements: [
      `CREATE TABLE IF NOT EXISTS library_shares (
         id BIGSERIAL PRIMARY KEY,
         owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         granted_to_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         scope VARCHAR(20) NOT NULL DEFAULT 'all',
         created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
         created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
         CONSTRAINT library_shares_no_self CHECK (owner_id <> granted_to_id),
         CONSTRAINT library_shares_scope_check CHECK (scope IN ('vinyls', 'comics', 'all')),
         CONSTRAINT library_shares_unique UNIQUE (owner_id, granted_to_id, scope)
       );`,
      'CREATE INDEX IF NOT EXISTS idx_library_shares_owner ON library_shares(owner_id);',
      'CREATE INDEX IF NOT EXISTS idx_library_shares_granted_to ON library_shares(granted_to_id);',
    ],
  },
  // PARTAGE GRANULAIRE MULTI-BIBLIOTHÈQUES — élargissement de la contrainte
  // CHECK `library_shares_scope_check` : le vocabulaire des scopes passe de
  // { vinyls, comics, all } aux 6 bibliothèques de l'application + « all » :
  //   vinyls (Disques) · comics (BD) · books (Livres / Magazines) ·
  //   movies (Films / Séries) · games (Jeux vidéo) · tabletop (JDR / Plateau)
  //   all (toutes les bibliothèques — rétroc. partages existants).
  // Idempotent : DROP CONSTRAINT IF EXISTS + ADD CONSTRAINT. Les lignes
  // existantes (vinyls / comics / all) restent valides ; aucune donnée n'est
  // modifiée. Déclaré APRÈS « library-shares.table » (dépend de la table).
  {
    name: 'library-shares.scope-all-libraries',
    statements: [
      `ALTER TABLE library_shares DROP CONSTRAINT IF EXISTS library_shares_scope_check;`,
      `ALTER TABLE library_shares ADD CONSTRAINT library_shares_scope_check
         CHECK (scope IN ('vinyls', 'comics', 'books', 'movies', 'games', 'tabletop', 'all'));`,
    ],
  },
  // AUTHENTIFICATION À DEUX FACTEURS (Google Authenticator / TOTP) — colonnes
  // users.totp_secret et users.totp_enabled. La clé secrète (Base32) n'est
  // stockée QUE lorsque l'utilisateur démarre la configuration de la 2FA ; le
  // drapeau totp_enabled n'est passé à TRUE qu'après confirmation d'un code
  // valide (POST /api/users/totp/enable). NOT NULL DEFAULT FALSE : les comptes
  // existants ne sont JAMAIS affectés. Idempotent : ADD COLUMN IF NOT EXISTS.
  {
    name: 'users.two-factor',
    statements: [
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT;',
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT FALSE;',
    ],
  },
  // RÉINITIALISATION DU MOT DE PASSE — table `password_resets` : jetons à
  // usage unique générés par POST /api/auth/forgot-password. Seul le HACHAGE
  // SHA-256 du jeton est stocké (le jeton brut n'est jamais persisté, il est
  // transmis une seule fois, dans l'e-mail). expires_at : expiration (1 h) ;
  // used_at : horodatage de la consommation du lien (jeton à usage unique).
  {
    name: 'password-resets.table',
    statements: [
      `CREATE TABLE IF NOT EXISTS password_resets (
         id BIGSERIAL PRIMARY KEY,
         user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         token_hash VARCHAR(64) NOT NULL UNIQUE,
         expires_at TIMESTAMPTZ NOT NULL,
         used_at TIMESTAMPTZ,
         created_at TIMESTAMPTZ NOT NULL DEFAULT now()
       );`,
      'CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);',
    ],
  },
  // RAPPEL DE SÉCURITÉ SEMESTRIEL (comptes SANS 2FA) — deux colonnes de suivi
  // sur users, utilisées par utils/passwordReminderService.js :
  //   password_changed_at       — date de DERNIÈRE MODIFICATION du mot de passe
  //                               (ou de la 1re connexion / onboarding). Un
  //                               compte dont le mot de passe a plus de 6 mois
  //                               est éligible au rappel. NULL = jamais
  //                               renseignée (comptes créés avant cette
  //                               migration) : le service retombe alors sur
  //                               created_at (date de création / 1re connexion).
  //   last_password_reminder_at — date du DERNIER e-mail de rappel envoyé.
  //                               Garantit qu'aucun utilisateur ne reçoit plus
  //                               d'un rappel par période de 6 mois, même si la
  //                               vérification tourne quotidiennement.
  // Les deux colonnes sont NULLABLES (pas de NOT NULL) : aucune donnée
  // existante n'est affectée et le service gère proprement les NULL.
  // Idempotent : ADD COLUMN IF NOT EXISTS.
  {
    name: 'users.password-reminder-dates',
    statements: [
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ;',
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS last_password_reminder_at TIMESTAMPTZ;',
    ],
  },
  // STATUT DE DONATEUR (soutien au projet) — colonne users.is_donor : TRUE dès
  // qu'un don PayPal (paypal.me/geek0thek) est enregistré / validé pour le
  // compte (POST /api/users/donation). Déclenche l'e-mail de MERCI personnalisé
  // (cf. utils/emailService.js -> notifyDonationThankYou). NOT NULL DEFAULT
  // FALSE : les comptes existants ne sont JAMAIS affectés. Idempotent :
  // ADD COLUMN IF NOT EXISTS.
  {
    name: 'users.is-donor',
    statements: [
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS is_donor BOOLEAN NOT NULL DEFAULT FALSE;',
    ],
  },
  // SUIVI DE CONNEXION / RÉINITIALISATION DU MOT DE PASSE — colonnes de la
  // page « Gestion des utilisateurs » (colonne « Statut » : Actif / Inscrit /
  // Inactif, cf. utils/userStatus.js) :
  //   last_login_at      — date de DERNIÈRE connexion réussie (mise à jour par
  //                        POST /api/auth/login et /api/auth/verify-totp).
  //                        NULL = jamais connecté.
  //   password_reset_at  — date de la DERNIÈRE RÉINITIALISATION du mot de passe
  //                        (lien « mot de passe oublié » consommé, ou onboarding
  //                        forcé validé). NULL = jamais réinitialisé.
  // Les deux colonnes sont NULLABLES : aucune donnée existante n'est affectée
  // et le calcul du statut gère proprement les NULL. Idempotent :
  // ADD COLUMN IF NOT EXISTS.
  {
    name: 'users.login-reset-tracking',
    statements: [
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;',
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_at TIMESTAMPTZ;',
    ],
  },
  // RATTRAPAGE IDÉMPOTENT — last_login_at des comptes EXISTANTS. La colonne
  // last_login_at a été ajoutée en cours de vie du projet : les connexions
  // ANTERIEURES à son application n'ont JAMAIS été tracées, donc un compte
  // actif (Lenny / Christel) peut avoir last_login_at NULL alors qu'il s'est
  // connecté récemment et a changé son mot de passe. Or changer son mot de
  // passe EXIGE une authentification : password_changed_at est donc une borne
  // basse VALIDE de la dernière connexion. On remplit last_login_at (UNIQUEMENT
  // quand il est NULL) avec password_changed_at — jamais l'inverse, jamais de
  // sur-écriture d'une date déjà tracée. Idempotent : au 2e passage aucune
  // ligne ne correspond plus (last_login_at déjà renseigné).
  {
    name: 'users.last-login-backfill',
    statements: [
      `UPDATE users SET last_login_at = password_changed_at
       WHERE last_login_at IS NULL AND password_changed_at IS NOT NULL;`,
    ],
  },
  // QUOTA DE STOCKAGE DB (colonne « Volume DB » de la page admin) — colonne
  // users.storage_quota_bytes : taille allouée EN OCTETS au compte. NULL =
  // non définie explicitement : le backend retombe alors sur la valeur par
  // défaut par utilisateur (env USER_STORAGE_QUOTA_MB, défaut 100 Mo).
  // Nullable : aucune donnée existante n'est affectée ; un quota nul/négatif
  // est traité comme « non défini » (défaut) et le pourcentage renvoyé est
  // alors calculé sans division par zéro (cf. computeStoragePercent).
  // Idempotent : ADD COLUMN IF NOT EXISTS.
  {
    name: 'users.storage-quota',
    statements: [
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS storage_quota_bytes BIGINT;',
    ],
  },
  // ÉLARGISSEMENT DES COLONNES TEXTE LIBRE — les valeurs renvoyées par les
  // API externes (MusicBrainz / Discogs / Last.fm / Google Books / Open
  // Library) et saisies librement dépassent régulièrement VARCHAR(120/255) :
  // « value too long for type character varying(120) » sur vinyls.genre,
  // vinyls.label, comics.publisher, etc. Toutes les colonnes de TEXTE LIBRE
  // (noms, titres, genres, labels, éditeurs, auteurs, adresses…) sont
  // converties en TEXT — élargissement sans perte : les index btree et les
  // contraintes UNIQUE (artists/series norm_name) restent valides, aucune
  // donnée n'est modifiée. Les colonnes à VOCABULAIRE FERMÉ (role, language,
  // theme, gender, disc_type, color, condition, scope, barcode, mbid, isbn,
  // tome_number, phone, email, login) conservent leur type borné.
  // Idempotent : ALTER COLUMN TYPE TEXT sur une colonne déjà TEXT est un
  // no-op sans effet.
   {
     name: 'schema.widen-text-columns',
     statements: [
       // Les vues public_vinyls / public_comics (SELECT v.* / c.*) portent
       // une dépendance sur CHAQUE colonne de vinyls/comics (et sur
       // users.first_name/last_name) : PostgreSQL refuse alors l'ALTER TYPE.
       // On les retire d'abord et on les recrée à l'identique à la fin
       // (même pattern que la migration « vinyls.added-date »).
       'DROP VIEW IF EXISTS public_vinyls;',
       'DROP VIEW IF EXISTS public_comics;',
       // users — profil
       'ALTER TABLE users ALTER COLUMN last_name TYPE TEXT;',
       'ALTER TABLE users ALTER COLUMN first_name TYPE TEXT;',
       'ALTER TABLE users ALTER COLUMN bio TYPE TEXT;',
       'ALTER TABLE users ALTER COLUMN address TYPE TEXT;',
       'ALTER TABLE users ALTER COLUMN country TYPE TEXT;',
       // vinyls — disques
       'ALTER TABLE vinyls ALTER COLUMN artist TYPE TEXT;',
       'ALTER TABLE vinyls ALTER COLUMN title TYPE TEXT;',
       'ALTER TABLE vinyls ALTER COLUMN genre TYPE TEXT;',
       'ALTER TABLE vinyls ALTER COLUMN label TYPE TEXT;',
       // comics — BD
       'ALTER TABLE comics ALTER COLUMN title TYPE TEXT;',
       'ALTER TABLE comics ALTER COLUMN series TYPE TEXT;',
       'ALTER TABLE comics ALTER COLUMN authors TYPE TEXT;',
       'ALTER TABLE comics ALTER COLUMN illustrators TYPE TEXT;',
       'ALTER TABLE comics ALTER COLUMN publisher TYPE TEXT;',
       'ALTER TABLE comics ALTER COLUMN genre TYPE TEXT;',
       // artists — entité artiste
       'ALTER TABLE artists ALTER COLUMN name TYPE TEXT;',
       'ALTER TABLE artists ALTER COLUMN norm_name TYPE TEXT;',
       'ALTER TABLE artists ALTER COLUMN genre TYPE TEXT;',
       // series — entité série
       'ALTER TABLE series ALTER COLUMN name TYPE TEXT;',
       'ALTER TABLE series ALTER COLUMN norm_name TYPE TEXT;',
       // Recrée les vues publiques (mêmes corps qu'init.sql) : leurs
       // dépendances sont cette fois établies sur le schéma élargi.
       `CREATE OR REPLACE VIEW public_vinyls AS
        SELECT v.*, u.first_name, u.last_name
        FROM vinyls v
        JOIN users u ON u.id = v.user_id
        WHERE u.is_public = TRUE AND u.share_vinyls = TRUE;`,
       `CREATE OR REPLACE VIEW public_comics AS
        SELECT c.*, u.first_name, u.last_name
        FROM comics c
        JOIN users u ON u.id = c.user_id
        WHERE u.is_public = TRUE AND u.share_comics = TRUE;`,
     ],
   },
  // COULEURS DE GALETTE EN MULTI-SELECT — la colonne vinyls.color passe de
  // VARCHAR(50) à TEXT : le formulaire « Nouveau / Modifier le disque » permet
  // désormais de choisir PLUSIEURS couleurs pour un même disque, stockées en
  // liste séparée par des virgules (ex. « Noir, Orange, Métallisé »).
  // Élargissement sans perte (VARCHAR -> TEXT) ; les valeurs mono-couleur
  // héritées restent valides telles quelles. La vue public_vinyls porte une
  // dépendance sur la colonne : on la retire d'abord et on la recrée à
  // l'identique (même pattern que « schema.widen-text-columns »). Idempotent.
  {
    name: 'vinyls.color-multi',
    statements: [
      'DROP VIEW IF EXISTS public_vinyls;',
      'ALTER TABLE vinyls ALTER COLUMN color TYPE TEXT;',
      `CREATE OR REPLACE VIEW public_vinyls AS
       SELECT v.*, u.first_name, u.last_name
       FROM vinyls v
       JOIN users u ON u.id = v.user_id
       WHERE u.is_public = TRUE AND u.share_vinyls = TRUE;`,
    ],
  },
  // FORMAT & COLLECTION (BD) — deux nouveaux champs « menu déroulant » du
  // formulaire BD : comics.format (Broché / Cartonné / Relié) et
  // comics.collection (Coffret / Intégrale). Clés normalisées INDÉPENDANTES
  // de la langue stockées en base ('broche', 'cartonne', 'relie' / 'coffret',
  // 'integrale') : l'affichage est traduit selon la langue de l'utilisateur.
  // Nullable : menu vide (placeholder) = NULL. La vue public_comics
  // (SELECT c.*) porte une dépendance sur CHAQUE colonne de comics : on la
  // retire d'abord et on la recrée à l'identique (même pattern que les
  // migrations « series.table » / « schema.widen-text-columns »).
  {
    name: 'comics.format-collection',
    statements: [
      'DROP VIEW IF EXISTS public_comics;',
      'ALTER TABLE comics ADD COLUMN IF NOT EXISTS format VARCHAR(50);',
      'ALTER TABLE comics ADD COLUMN IF NOT EXISTS collection VARCHAR(50);',
      `CREATE OR REPLACE VIEW public_comics AS
       SELECT c.*, u.first_name, u.last_name
       FROM comics c
       JOIN users u ON u.id = c.user_id
       WHERE u.is_public = TRUE AND u.share_comics = TRUE;`,
    ],
  },
  // TOTAL D'ALBUMS d'une SÉRIE (BD) — series.total_albums : nombre d'albums de
  // la série, saisi MANUELLEMENT dans le formulaire « Ajouter / modifier une
  // BD » (menu déroulant 1–99, vide = null ; écriture non bloquante par le
  // contrôleur comics). Nullable : null = jamais renseigné (l'affichage
  // retombe sur le simple compteur « X albums » possédés).
  // La vue public_comics (SELECT c.*) ne dépend QUE de comics : aucune
  // recréation nécessaire ici.
  {
    name: 'series.total-albums',
    statements: [
      'ALTER TABLE series ADD COLUMN IF NOT EXISTS total_albums INTEGER;',
    ],
  },
  // BIBLIOTHÈQUE JEUX VIDÉO — table `video_games` (module CRUD /api/games,
  // même pattern que vinyls/comics) : un jeu par ligne, couvertures stockées
  // LOCALEMENT dans <uploads>/games/ (téléchargement des URL distantes inclus,
  // conversion WebP). Convention du registre dashboard (MEDIA_SOURCES) :
  //   user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  //   title      TEXT NOT NULL,
  //   added_date DATE NOT NULL DEFAULT CURRENT_DATE  (date d'ajout métier),
  //   platform   = champ « Nom » de la tuile du dashboard.
  // + flag de partage public `users.share_video_games` (même pattern que
  // share_vinyls / share_comics) et vue publique `public_games`.
  // Idempotent : CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT EXISTS.
  {
    name: 'video_games.table',
    statements: [
      `CREATE TABLE IF NOT EXISTS video_games (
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
         -- « Format » / « Collection » (menus déroulants du formulaire jeu) :
         -- clés normalisées INDÉPENDANTES de la langue — l'affichage est
         -- traduit côté frontend. Nullable : menu vide = NULL.
         format        VARCHAR(50),
         collection    VARCHAR(50),
         -- « Statut » (Possédé / En cours / Souhaité…) et « État » du support
         status        VARCHAR(50),
         condition     VARCHAR(50),
         -- Classification PEGI (3, 7, 12, 16, 18 ; null = non classé)
         pegi          INTEGER,
         -- Provenance de la fiche (manuel / steam / igdb…) + identifiants
         -- externes (Steam AppID, IGDB id, identifiant générique)
         source        VARCHAR(50),
         external_id   TEXT,
         steam_appid   BIGINT,
         igdb_id       BIGINT,
         notes         TEXT,
         -- Date d'ajout du jeu à la collection (défaut = jour de la création)
         added_date    DATE        NOT NULL DEFAULT CURRENT_DATE,
         created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
         updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
       );`,
      'CREATE INDEX IF NOT EXISTS idx_video_games_user_id ON video_games(user_id);',
      'CREATE INDEX IF NOT EXISTS idx_video_games_title ON video_games(title);',
      'CREATE INDEX IF NOT EXISTS idx_video_games_platform ON video_games(platform);',
      'CREATE INDEX IF NOT EXISTS idx_video_games_developer ON video_games(developer);',
      'CREATE INDEX IF NOT EXISTS idx_video_games_publisher ON video_games(publisher);',
      'CREATE INDEX IF NOT EXISTS idx_video_games_release_year ON video_games(release_year);',
      'CREATE INDEX IF NOT EXISTS idx_video_games_genre ON video_games(genre);',
      'CREATE INDEX IF NOT EXISTS idx_video_games_format ON video_games(format);',
      'CREATE INDEX IF NOT EXISTS idx_video_games_collection ON video_games(collection);',
      'CREATE INDEX IF NOT EXISTS idx_video_games_status ON video_games(status);',
      'CREATE INDEX IF NOT EXISTS idx_video_games_condition ON video_games(condition);',
      'CREATE INDEX IF NOT EXISTS idx_video_games_pegi ON video_games(pegi);',
      'CREATE INDEX IF NOT EXISTS idx_video_games_source ON video_games(source);',
      'CREATE INDEX IF NOT EXISTS idx_video_games_external_id ON video_games(external_id) WHERE external_id IS NOT NULL;',
      'CREATE INDEX IF NOT EXISTS idx_video_games_steam_appid ON video_games(steam_appid) WHERE steam_appid IS NOT NULL;',
      'CREATE INDEX IF NOT EXISTS idx_video_games_igdb_id ON video_games(igdb_id) WHERE igdb_id IS NOT NULL;',
      // Trigger updated_at : la fonction set_updated_at() est posée par
      // database/init.sql sur les volumes neufs ; sur les volumes rattrapés
      // par migration, le bloc DO ci-dessous la crée si elle manque.
      // (PostgreSQL ne connaît PAS « CREATE FUNCTION IF NOT EXISTS » : cette
      // syntaxe invalide faisait échouer TOUTE la migration avec « syntax
      // error at or near "NOT" », rollbackant la création de la table — d'où
      // « relation "video_games" does not exist ». Le bloc DO ne crée la
      // fonction QUE si elle n'existe pas encore, sans échouer non plus sur
      // une propriété d'un autre rôle.)
      `DO $migrate$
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
       END $migrate$;`,
      'DROP TRIGGER IF EXISTS trg_video_games_updated_at ON video_games;',
      'CREATE TRIGGER trg_video_games_updated_at BEFORE UPDATE ON video_games FOR EACH ROW EXECUTE FUNCTION set_updated_at();',
      // Partage granulaire de la visibilité publique (jeux vidéo) — même
      // pattern que share_vinyls / share_comics (défaut TRUE : aucun
      // changement d'ergonomie pour les comptes existants).
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS share_video_games BOOLEAN NOT NULL DEFAULT TRUE;',
      // VUE : jeux vidéo des collections publiques (lecture seule) — même
      // pattern que public_vinyls / public_comics.
      `CREATE OR REPLACE VIEW public_games AS
       SELECT g.*, u.first_name, u.last_name
       FROM video_games g
       JOIN users u ON u.id = g.user_id
       WHERE u.is_public = TRUE AND u.share_video_games = TRUE;`,
    ],
  },
  // CODE-BARRES (EAN/UPC) des JEUX PHYSIQUES — colonne `video_games.barcode`
  // (recherche / import par code-barres, cf. controllers/gameSearchController.js
  // et routes /api/games/search/barcode/:code). Même pattern que
  // vinyls.barcode : chaîne de chiffres (8 à 14), nullable, indexée pour la
  // déduplication des scans. Idempotent : ADD COLUMN IF NOT EXISTS.
  {
    name: 'video_games.barcode',
    statements: [
      'ALTER TABLE video_games ADD COLUMN IF NOT EXISTS barcode VARCHAR(20);',
      'CREATE INDEX IF NOT EXISTS idx_video_games_barcode ON video_games(barcode) WHERE barcode IS NOT NULL;',
    ],
  },
  // BIBLIOTHÈQUE LIVRES & MAGAZINES — table `books_magazines` (module CRUD
  // /api/books-magazines, même pattern que vinyls/comics/video_games) : une
  // ligne par livre OU numéro de magazine, distingués par `entry_type`
  // ('book' | 'magazine'). Couvertures stockées LOCALEMENT dans
  // <uploads>/books/ (téléchargement des URL distantes inclus, conversion
  // WebP). Convention du registre dashboard (MEDIA_SOURCES) :
  //   user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  //   title      TEXT NOT NULL,
  //   added_date DATE NOT NULL DEFAULT CURRENT_DATE  (date d'ajout métier),
  //   author_or_publisher = champ « Nom » de la tuile du dashboard.
  // + flag de partage public `users.share_books` (même pattern que
  // share_vinyls / share_comics / share_video_games) et vue publique
  // `public_books_magazines`.
  // Idempotent : CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT EXISTS.
  {
    name: 'books_magazines.table',
    statements: [
      `CREATE TABLE IF NOT EXISTS books_magazines (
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
         -- « Format » / « Collection » (menus déroulants du formulaire) :
         -- clés normalisées INDÉPENDANTES de la langue — l'affichage est
         -- traduit côté frontend. Nullable : menu vide = NULL.
         format        VARCHAR(50),
         collection    VARCHAR(50),
         -- « Statut » (Possédé / En cours / Souhaité…) et « État » du support
         status        VARCHAR(50),
         condition     VARCHAR(50),
         notes         TEXT,
         -- Date d'ajout du livre/magazine à la collection (défaut = jour de
         -- la création)
         added_date    DATE        NOT NULL DEFAULT CURRENT_DATE,
         created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
         updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
       );`,
      'CREATE INDEX IF NOT EXISTS idx_books_magazines_user_id ON books_magazines(user_id);',
      'CREATE INDEX IF NOT EXISTS idx_books_magazines_entry_type ON books_magazines(entry_type);',
      'CREATE INDEX IF NOT EXISTS idx_books_magazines_title ON books_magazines(title);',
      'CREATE INDEX IF NOT EXISTS idx_books_magazines_series ON books_magazines(series_or_magazine);',
      'CREATE INDEX IF NOT EXISTS idx_books_magazines_author ON books_magazines(author_or_publisher);',
      'CREATE INDEX IF NOT EXISTS idx_books_magazines_genre ON books_magazines(genre);',
      'CREATE INDEX IF NOT EXISTS idx_books_magazines_format ON books_magazines(format);',
      'CREATE INDEX IF NOT EXISTS idx_books_magazines_collection ON books_magazines(collection);',
      'CREATE INDEX IF NOT EXISTS idx_books_magazines_status ON books_magazines(status);',
      'CREATE INDEX IF NOT EXISTS idx_books_magazines_condition ON books_magazines(condition);',
      'CREATE INDEX IF NOT EXISTS idx_books_magazines_release_year ON books_magazines(release_year);',
      'CREATE INDEX IF NOT EXISTS idx_books_magazines_publication_date ON books_magazines(publication_date);',
      // ISBN/ISSN unique par utilisateur (plusieurs NULL tolérés) : un même
      // livre/magazine ne peut pas être ajouté deux fois dans la même
      // collection, mais deux utilisateurs peuvent posséder le même titre.
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_books_magazines_isbn_issn ON books_magazines(user_id, isbn_issn) WHERE isbn_issn IS NOT NULL;',
      // Trigger updated_at : la fonction set_updated_at() est posée par
      // database/init.sql sur les volumes neufs ; sur les volumes rattrapés
      // par migration, le bloc DO ci-dessous la crée si elle manque.
      `DO $migrate$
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
       END $migrate$;`,
      'DROP TRIGGER IF EXISTS trg_books_magazines_updated_at ON books_magazines;',
      'CREATE TRIGGER trg_books_magazines_updated_at BEFORE UPDATE ON books_magazines FOR EACH ROW EXECUTE FUNCTION set_updated_at();',
      // Partage granulaire de la visibilité publique (livres & magazines) —
      // même pattern que share_vinyls / share_comics / share_video_games
      // (défaut TRUE : aucun changement d'ergonomie pour les comptes
      // existants).
      'ALTER TABLE users ADD COLUMN IF NOT EXISTS share_books BOOLEAN NOT NULL DEFAULT TRUE;',
      // VUE : livres & magazines des collections publiques (lecture seule) —
      // même pattern que public_vinyls / public_comics / public_games.
      `CREATE OR REPLACE VIEW public_books_magazines AS
       SELECT b.*, u.first_name, u.last_name
       FROM books_magazines b
       JOIN users u ON u.id = b.user_id
       WHERE u.is_public = TRUE AND u.share_books = TRUE;`,
    ],
  },
   // BIBLIOTHÈQUE JEUX DE RÔLE / PLATEAUX — table `tabletop_games` (module
   // CRUD /api/tabletop, même pattern que vinyls/comics/video_games/
   // books_magazines) : une ligne par jeu de plateau OU jeu de rôle,
   // distingués par `entry_type` ('boardgame' | 'rpg'). Couvertures stockées
   // LOCALEMENT dans <uploads>/tabletop/ (téléchargement des URL distantes
   // inclus, conversion WebP). Convention du registre dashboard
   // (MEDIA_SOURCES) :
   //   user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
   //   title      TEXT NOT NULL,
   //   added_date DATE NOT NULL DEFAULT CURRENT_DATE  (date d'ajout métier),
   //   publisher  = champ « Nom » de la tuile du dashboard.
   // + flag de partage public `users.share_tabletop` (même pattern que
   // share_vinyls / share_comics / share_video_games / share_books) et vue
   // publique `public_tabletop_games`.
   // Idempotent : CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT EXISTS.
   {
     name: 'tabletop_games.table',
     statements: [
       `CREATE TABLE IF NOT EXISTS tabletop_games (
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
          -- « Format » / « Collection » (menus déroulants du formulaire) :
          -- clés normalisées INDÉPENDANTES de la langue — l'affichage est
          -- traduit côté frontend. Nullable : menu vide = NULL.
          format        VARCHAR(50),
          collection    VARCHAR(50),
          -- « Statut » (Possédé / En cours / Souhaité…) et « État » du support
          status        VARCHAR(50),
          condition     VARCHAR(50),
          -- Provenance de la fiche (manuel / bgg…) + identifiant externe
          -- générique (ex. id BoardGameGeek)
          source        VARCHAR(50),
          external_id   TEXT,
          notes         TEXT,
          -- Date d'ajout du jeu à la collection (défaut = jour de la création)
          added_date    DATE        NOT NULL DEFAULT CURRENT_DATE,
          created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
        );`,
       'CREATE INDEX IF NOT EXISTS idx_tabletop_games_user_id ON tabletop_games(user_id);',
       'CREATE INDEX IF NOT EXISTS idx_tabletop_games_entry_type ON tabletop_games(entry_type);',
       'CREATE INDEX IF NOT EXISTS idx_tabletop_games_title ON tabletop_games(title);',
       'CREATE INDEX IF NOT EXISTS idx_tabletop_games_system ON tabletop_games(system_or_designer);',
       'CREATE INDEX IF NOT EXISTS idx_tabletop_games_publisher ON tabletop_games(publisher);',
       'CREATE INDEX IF NOT EXISTS idx_tabletop_games_genre ON tabletop_games(genre_mechanic);',
       'CREATE INDEX IF NOT EXISTS idx_tabletop_games_format ON tabletop_games(format);',
       'CREATE INDEX IF NOT EXISTS idx_tabletop_games_collection ON tabletop_games(collection);',
       'CREATE INDEX IF NOT EXISTS idx_tabletop_games_status ON tabletop_games(status);',
       'CREATE INDEX IF NOT EXISTS idx_tabletop_games_condition ON tabletop_games(condition);',
       'CREATE INDEX IF NOT EXISTS idx_tabletop_games_release_year ON tabletop_games(release_year);',
       'CREATE INDEX IF NOT EXISTS idx_tabletop_games_external_id ON tabletop_games(external_id) WHERE external_id IS NOT NULL;',
       // Trigger updated_at : la fonction set_updated_at() est posée par
       // database/init.sql sur les volumes neufs ; sur les volumes rattrapés
       // par migration, le bloc DO ci-dessous la crée si elle manque.
       `DO $migrate$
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
        END $migrate$;`,
       'DROP TRIGGER IF EXISTS trg_tabletop_games_updated_at ON tabletop_games;',
       'CREATE TRIGGER trg_tabletop_games_updated_at BEFORE UPDATE ON tabletop_games FOR EACH ROW EXECUTE FUNCTION set_updated_at();',
       // Partage granulaire de la visibilité publique (jeux de rôle /
       // plateaux) — même pattern que share_vinyls / share_comics /
       // share_video_games / share_books (défaut TRUE : aucun changement
       // d'ergonomie pour les comptes existants).
       'ALTER TABLE users ADD COLUMN IF NOT EXISTS share_tabletop BOOLEAN NOT NULL DEFAULT TRUE;',
       // VUE : jeux de rôle / plateaux des collections publiques (lecture
       // seule) — même pattern que public_vinyls / public_comics /
       // public_games / public_books_magazines.
       `CREATE OR REPLACE VIEW public_tabletop_games AS
        SELECT t.*, u.first_name, u.last_name
        FROM tabletop_games t
        JOIN users u ON u.id = t.user_id
        WHERE u.is_public = TRUE AND u.share_tabletop = TRUE;`,
     ],
   },
    // BIBLIOTHÈQUE FILMS & SÉRIES — table `movies_series` (module CRUD
    // /api/movies, même pattern que vinyls/comics/video_games/books_magazines/
    // tabletop_games) : une ligne par film OU série, distingués par
    // `entry_type` ('movie' | 'series'). Couvertures stockées LOCALEMENT dans
    // <uploads>/movies/ (téléchargement des URL distantes inclus, conversion
    // WebP). Convention du registre dashboard (MEDIA_SOURCES) :
    //   user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    //   title      TEXT NOT NULL,
    //   added_date DATE NOT NULL DEFAULT CURRENT_DATE  (date d'ajout métier),
    //   director_or_creator = champ « Nom » de la tuile du dashboard.
    // + flag de partage public `users.share_movies` (même pattern que
    // share_vinyls / share_comics / share_video_games / share_books /
    // share_tabletop) et vue publique `public_movies_series`.
    // Idempotent : CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT EXISTS.
    {
      name: 'movies_series.table',
      statements: [
        `CREATE TABLE IF NOT EXISTS movies_series (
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
           -- « Format » / « Collection » (menus déroulants du formulaire) :
           -- clés normalisées INDÉPENDANTES de la langue — l'affichage est
           -- traduit côté frontend. Nullable : menu vide = NULL.
           format        VARCHAR(50),
           collection    VARCHAR(50),
           -- « Statut » (À voir / En cours / Vu / Terminé / Wishlist…) et
           -- « État » du support
           status        VARCHAR(50),
           condition     VARCHAR(50),
           -- Identifiants externes des catalogues de référence (recherche /
           -- pré-remplissage) : IMDB, TMDB, TVmaze
           imdb_id       TEXT,
           tmdb_id       TEXT,
           tvmaze_id     TEXT,
           -- Provenance de la fiche (manuel / imdb / tmdb…) + identifiant
           -- externe générique
           source        VARCHAR(50),
           external_id   TEXT,
           notes         TEXT,
           -- Date d'ajout du film / de la série à la collection (défaut = jour
           -- de la création)
           added_date    DATE        NOT NULL DEFAULT CURRENT_DATE,
           created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
           updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
         );`,
        'CREATE INDEX IF NOT EXISTS idx_movies_series_user_id ON movies_series(user_id);',
        'CREATE INDEX IF NOT EXISTS idx_movies_series_entry_type ON movies_series(entry_type);',
        'CREATE INDEX IF NOT EXISTS idx_movies_series_title ON movies_series(title);',
        'CREATE INDEX IF NOT EXISTS idx_movies_series_director ON movies_series(director_or_creator);',
        'CREATE INDEX IF NOT EXISTS idx_movies_series_genre ON movies_series(genre);',
        'CREATE INDEX IF NOT EXISTS idx_movies_series_format ON movies_series(format);',
        'CREATE INDEX IF NOT EXISTS idx_movies_series_collection ON movies_series(collection);',
        'CREATE INDEX IF NOT EXISTS idx_movies_series_status ON movies_series(status);',
        'CREATE INDEX IF NOT EXISTS idx_movies_series_condition ON movies_series(condition);',
        'CREATE INDEX IF NOT EXISTS idx_movies_series_release_year ON movies_series(release_year);',
        'CREATE INDEX IF NOT EXISTS idx_movies_series_imdb_id ON movies_series(imdb_id) WHERE imdb_id IS NOT NULL;',
        'CREATE INDEX IF NOT EXISTS idx_movies_series_tmdb_id ON movies_series(tmdb_id) WHERE tmdb_id IS NOT NULL;',
        'CREATE INDEX IF NOT EXISTS idx_movies_series_tvmaze_id ON movies_series(tvmaze_id) WHERE tvmaze_id IS NOT NULL;',
        'CREATE INDEX IF NOT EXISTS idx_movies_series_external_id ON movies_series(external_id) WHERE external_id IS NOT NULL;',
        // Trigger updated_at : la fonction set_updated_at() est posée par
        // database/init.sql sur les volumes neufs ; sur les volumes rattrapés
        // par migration, le bloc DO ci-dessous la crée si elle manque.
        `DO $migrate$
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
         END $migrate$;`,
        'DROP TRIGGER IF EXISTS trg_movies_series_updated_at ON movies_series;',
        'CREATE TRIGGER trg_movies_series_updated_at BEFORE UPDATE ON movies_series FOR EACH ROW EXECUTE FUNCTION set_updated_at();',
        // Partage granulaire de la visibilité publique (films & séries) — même
        // pattern que share_vinyls / share_comics / share_video_games /
        // share_books / share_tabletop (défaut TRUE : aucun changement
        // d'ergonomie pour les comptes existants).
        'ALTER TABLE users ADD COLUMN IF NOT EXISTS share_movies BOOLEAN NOT NULL DEFAULT TRUE;',
        // VUE : films & séries des collections publiques (lecture seule) —
        // même pattern que public_vinyls / public_comics / public_games /
        // public_books_magazines / public_tabletop_games.
        `CREATE OR REPLACE VIEW public_movies_series AS
         SELECT m.*, u.first_name, u.last_name
         FROM movies_series m
         JOIN users u ON u.id = m.user_id
         WHERE u.is_public = TRUE AND u.share_movies = TRUE;`,
      ],
    },
     // BIBLIOTHÈQUE FILMS & SÉRIES — REGROUPEMENT PARENT / ENFANT (module
     // /api/movies) : même hiérarchie que disques-sous-artiste (vinyls.artist)
     // et tomes-sous-série BD (comics.series), mais par NOM de DOSSIER PARENT
     // (pas d'entité séparée — la clé de regroupement est portée directement
     // sur movies_series.parent_name) :
     //   - is_suite    : films « Suite… » OUI/NON (NON = film autonome, pas de
     //                   dossier parent ; OUI = enfant du dossier parent_name).
     //                   Les SÉRIES sont regroupées AUTOMATIQUEMENT (pas de
     //                   drapeau — le frontend les regroupe toujours par
     //                   parent_name).
     //   - parent_name : nom du DOSSIER PARENT (clé de regroupement niveau 1).
     //   - parent_image: image / logo du DOSSIER PARENT (upload manuel
     //                   « parentImage » ou auto-import TMDb pour les séries ;
     //                   NULL -> repli propre img/no_group.jpg côté affichage).
     // Idempotent : ADD COLUMN IF NOT EXISTS.
     {
       name: 'movies_series.grouping',
       statements: [
         // « Suite… » (films) : OUI -> le film est un ENFANT d'un dossier parent.
         'ALTER TABLE movies_series ADD COLUMN IF NOT EXISTS is_suite BOOLEAN NOT NULL DEFAULT FALSE;',
         // Nom du DOSSIER PARENT (clé de regroupement niveau 1 de la collection).
         'ALTER TABLE movies_series ADD COLUMN IF NOT EXISTS parent_name TEXT;',
         // Image / logo du DOSSIER PARENT (repli propre img/no_group.jpg à
         // l'affichage quand NULL — même pattern que artist_image / series_image).
         'ALTER TABLE movies_series ADD COLUMN IF NOT EXISTS parent_image TEXT;',
         'CREATE INDEX IF NOT EXISTS idx_movies_series_parent_name ON movies_series(parent_name) WHERE parent_name IS NOT NULL;',
        ],
      },
      // BIBLIOTHÈQUE FILMS & SÉRIES — NOMBRE D'ÉPISODES (séries) : colonne
      // `episodes_count` (entier positif, nullable — null pour un film ou si
      // jamais renseigné). Sert au compteur DIFFÉRENCIÉ de la tuile du dossier
      // parent « Mes Films / Séries » : un dossier contenant une série affiche
      // « X Episodes » (nombre d'épisodes), un dossier de films « X Films ».
      // Idempotent : ADD COLUMN IF NOT EXISTS.
      {
        name: 'movies_series.episodes_count',
        statements: [
          'ALTER TABLE movies_series ADD COLUMN IF NOT EXISTS episodes_count INTEGER;',
        ],
      },
     // LIVRES & MAGAZINES (books_magazines) : même hiérarchie que films-sous-
     // dossier, disques-sous-artiste et tomes-sous-série BD, mais par NOM de
     // DOSSIER PARENT porté directement sur books_magazines.parent_name (pas
     // d'entité séparée — la clé de regroupement est portée directement sur
     // la ligne) :
     //   - is_suite    : livres « Suite… » OUI/NON (NON = livre autonome, pas
     //                   de dossier parent ; OUI = enfant du dossier
     //                   parent_name). Les MAGAZINES sont regroupés
     //                   AUTOMATIQUEMENT sous leur magazine (pas de drapeau —
     //                   le frontend les regroupe toujours par parent_name).
     //   - parent_name : nom du DOSSIER PARENT (clé de regroupement niveau 1)
     //                   — pour un magazine : nom du magazine (ex. « Sciences
     //                   et Vie »), repli sur le titre si vide.
     //   - parent_image: image / logo du DOSSIER PARENT (upload manuel
     //                   « parentImage » ou auto-import Internet Archive /
     //                   Open Library pour les magazines ; NULL -> repli
     //                   propre img/no_title.jpg côté affichage).
     // Idempotent : ADD COLUMN IF NOT EXISTS.
     {
       name: 'books_magazines.grouping',
       statements: [
         // « Suite… » (livres) : OUI -> le livre est un ENFANT d'un dossier parent.
         'ALTER TABLE books_magazines ADD COLUMN IF NOT EXISTS is_suite BOOLEAN NOT NULL DEFAULT FALSE;',
         // Nom du DOSSIER PARENT (clé de regroupement niveau 1 de la collection).
         'ALTER TABLE books_magazines ADD COLUMN IF NOT EXISTS parent_name TEXT;',
         // Image / logo du DOSSIER PARENT (repli propre img/no_title.jpg à
         // l'affichage quand NULL — même pattern que artist_image / series_image).
         'ALTER TABLE books_magazines ADD COLUMN IF NOT EXISTS parent_image TEXT;',
         'CREATE INDEX IF NOT EXISTS idx_books_magazines_parent_name ON books_magazines(parent_name) WHERE parent_name IS NOT NULL;',
       ],
     },
     // JEUX DE RÔLE / PLATEAUX (tabletop_games) : même hiérarchie que
     // films-sous-dossier, disques-sous-artiste et tomes-sous-série BD, mais
     // par NOM de DOSSIER PARENT porté directement sur
     // tabletop_games.parent_name (pas d'entité séparée — la clé de
     // regroupement est portée directement sur la ligne) :
     //   - is_suite    : « Suite… » OUI/NON (NON = jeu autonome, pas de
     //                   dossier parent ; OUI = enfant du dossier
     //                   parent_name).
     //   - parent_name : nom du DOSSIER PARENT (clé de regroupement niveau 1).
     //   - parent_image: image / logo du DOSSIER PARENT (upload manuel
     //                   « parentImage » ; NULL -> repli propre
     //                   img/no_jdr.jpg côté affichage).
     // Idempotent : ADD COLUMN IF NOT EXISTS.
     {
       name: 'tabletop_games.grouping',
       statements: [
         // « Suite… » (JDR / plateaux) : OUI -> le jeu est un ENFANT d'un dossier parent.
         'ALTER TABLE tabletop_games ADD COLUMN IF NOT EXISTS is_suite BOOLEAN NOT NULL DEFAULT FALSE;',
         // Nom du DOSSIER PARENT (clé de regroupement niveau 1 de la collection).
         'ALTER TABLE tabletop_games ADD COLUMN IF NOT EXISTS parent_name TEXT;',
         // Image / logo du DOSSIER PARENT (repli propre img/no_jdr.jpg à
         // l'affichage quand NULL — même pattern que artist_image / series_image).
         'ALTER TABLE tabletop_games ADD COLUMN IF NOT EXISTS parent_image TEXT;',
         'CREATE INDEX IF NOT EXISTS idx_tabletop_games_parent_name ON tabletop_games(parent_name) WHERE parent_name IS NOT NULL;',
       ],
     },
     // JEUX VIDÉO (video_games) : même hiérarchie que films-sous-dossier,
     // disques-sous-artiste et tomes-sous-série BD, mais par NOM de DOSSIER
     // PARENT porté directement sur video_games.parent_name (pas d'entité
     // séparée — la clé de regroupement est portée directement sur la ligne) :
     //   - is_suite    : « Suite… » OUI/NON (NON = jeu autonome, pas de
     //                   dossier parent ; OUI = enfant du dossier
     //                   parent_name).
     //   - parent_name : nom du DOSSIER PARENT (clé de regroupement niveau 1).
     //   - parent_image: image / logo du DOSSIER PARENT (upload manuel
     //                   « parentImage » ; NULL -> repli propre
     //                   img/no_jv.jpg côté affichage).
     // Idempotent : ADD COLUMN IF NOT EXISTS.
     {
       name: 'video_games.grouping',
       statements: [
         // « Suite… » (jeux vidéo) : OUI -> le jeu est un ENFANT d'un dossier parent.
         'ALTER TABLE video_games ADD COLUMN IF NOT EXISTS is_suite BOOLEAN NOT NULL DEFAULT FALSE;',
         // Nom du DOSSIER PARENT (clé de regroupement niveau 1 de la collection).
         'ALTER TABLE video_games ADD COLUMN IF NOT EXISTS parent_name TEXT;',
         // Image / logo du DOSSIER PARENT (repli propre img/no_jv.jpg à
         // l'affichage quand NULL — même pattern que artist_image / series_image).
         'ALTER TABLE video_games ADD COLUMN IF NOT EXISTS parent_image TEXT;',
         'CREATE INDEX IF NOT EXISTS idx_video_games_parent_name ON video_games(parent_name) WHERE parent_name IS NOT NULL;',
       ],
     },
     // Sessions d'impersonation (fermeture automatique à la fermeture
     // d'onglet / navigateur, SANS couper sur refresh) — cf.
     // database/migrations/020_add_impersonation_sessions.sql. Une ligne est
     // insérée par POST /api/admin/impersonate/:userId et clôturée par
     // POST /api/admin/stop-impersonate (ended_by = 'manual') OU par
     // POST /api/admin/stop-impersonate/end (beacon de fermeture d'onglet,
     // ended_by = 'tab-close'). `tab_id` porte l'identifiant unique d'onglet
     // (sessionStorage frontend) : le beacon de fermeture ne clôture QUE la
     // session portée par CET onglet — un refresh (F5) conserve l'onglet et
     // son tab_id, un nouvel onglet en a un autre (ou aucun). NULL = session
     // démarrée avant l'introduction du champ (repli : fermeture par admin +
     // cible, comportement historique).
     {
       name: 'impersonation_sessions.table',
       statements: [
         'CREATE TABLE IF NOT EXISTS impersonation_sessions (id BIGSERIAL PRIMARY KEY, admin_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, target_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, tab_id TEXT, started_at TIMESTAMPTZ NOT NULL DEFAULT now(), ended_at TIMESTAMPTZ, ended_by TEXT CHECK (ended_by IN (\'manual\', \'tab-close\')));',
         'CREATE INDEX IF NOT EXISTS idx_impersonation_sessions_admin ON impersonation_sessions (admin_id) WHERE ended_at IS NULL;',
       ],
     },
     // LEASE IMPERSONATION (expires_at) + FERMETURE EN ATTENTE (ending_at)
     // + last_seen_at - cf. database/migrations/021_add_impersonation_lease.sql.
     // Migration SEPARATE : la migration "impersonation_sessions.table" est
     // deja tracee dans schema_migrations sur les instances existantes et ne
     // serait plus rejouee - ces colonnes doivent avoir leur propre nom de
     // migration pour etre appliquees au prochain boot.
     {
       name: 'impersonation_sessions.lease',
       statements: [
         'ALTER TABLE impersonation_sessions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;',
         'ALTER TABLE impersonation_sessions ADD COLUMN IF NOT EXISTS ending_at TIMESTAMPTZ;',
         'ALTER TABLE impersonation_sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;',
       ],
     },
      // COMPTES INVITÉS LECTURE SEULE (guest_readonly) + CODES OTP DE CONNEXION
      // — cf. database/migrations/022_guest_readonly_otp.sql.
      //   users.role : élargissement de la contrainte CHECK à
      //   ('admin','user','guest_readonly') : un compte invité est créé
      //   automatiquement quand une collection est partagée à une adresse
      //   e-mail EXTERNE (pas encore enregistrée). Il n'a aucun droit
      //   d'hébergement, ne peut pas être impersonné et ne se connecte
      //   jamais par mot de passe — uniquement via code OTP (table ci-dessous).
      //   otp_codes : codes à 8 chiffres à usage unique (seul le HACHAGE
      //   SHA-256 est stocké), expiration courte (10 min), compteur de
      //   tentatives (max 5) et horodatage de consommation.
      {
        name: 'guest_readonly.otp',
        statements: [
          'ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;',
          `ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'user', 'guest_readonly'));`,
          `CREATE TABLE IF NOT EXISTS otp_codes (
             id BIGSERIAL PRIMARY KEY,
             user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
             code_hash VARCHAR(64) NOT NULL UNIQUE,
             expires_at TIMESTAMPTZ NOT NULL,
             attempts INTEGER NOT NULL DEFAULT 0,
             used_at TIMESTAMPTZ,
             created_at TIMESTAMPTZ NOT NULL DEFAULT now()
           );`,
          'CREATE INDEX IF NOT EXISTS idx_otp_codes_user ON otp_codes(user_id);',
        ],
      },
];

/**
 * Applique les migrations idempotentes au démarrage. Chaque migration est
 * exécutée dans UNE SEULE TRANSACTION : soit toutes ses instructions passent,
 * soit aucune n'a d'effet (pas de schéma intermédiaire observable par l'API —
 * critique pour « vinyls.added-date » : ajouter la colonne, la rétro-remplir
 * et la rendre NOT NULL doivent rester atomiques).
 * Une migration déjà appliquée (trace dans `schema_migrations`) est ignorée :
 * les instructions idempotentes ne sont donc plus revues à chaque boot —
 * notamment l'UPDATE de backfill « vinyls.added-date » qui balayait toute la
 * table des disques au démarrage de chaque conteneur.
 * Si UNE migration échoue, elle est journalisée (nom + instruction en échec)
 * et le boot continue : plus aucun échec antérieur ne peut bloquer les
 * migrations suivantes — c'était un mécanisme par lequel la création de
 * « vinyls.acquired_date » pouvait être empêchée, reproduisant « column
 * "acquired_date" does not exist ». Les boots suivants retentent d'ailleurs
 * la migration échouée (sa trace n'est inscrite qu'en cas de succès).
 * @returns {Promise<void>}
 */
async function migrate() {
  // Bootstrap du contrôle, hors transaction : indispensable au 1er boot
  // (avant qu'aucune migration ne soit tracée).
  try {
    await query(
      `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_APPLIED} (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());`
    );
  } catch (err) {
    console.error('[db] impossible de créer la table de suivi des migrations :', err.message);
  }

  // Noms des migrations déjà tracées : lecture de la table (absente avant le
  // 1er complet boot ; un échec ici ne doit pas casser les migrations).
  const alreadyApplied = new Set();
  try {
    const { rows } = await query(`SELECT name FROM ${MIGRATIONS_APPLIED}`);
    for (const r of rows) alreadyApplied.add(r.name);
  } catch { /* table absente/illisible : tout sera exécuté */ }

  for (const migration of MIGRATIONS) {
    if (migration.name !== 'meta.schema-migrations' && alreadyApplied.has(migration.name)) {
      continue; // déjà appliquée → instructions idempotentes inutiles
    }
    // « Tentée » dans ce boot (marqué même si L'essai en dessous échoue, pour
    // ne pas retenter infiniment une instruction instable au fil des relances).
    alreadyApplied.add(migration.name);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const statement of migration.statements) {
        await client.query(statement).catch((err) => {
          // Contexte explicite : sans lui, on ne voit que l'erreur Postgres
          // (« column … does not exist ») sans savoir LAQUELLE instruction a
          // échoué parmi les douze de la migration.
          err.message = `migration « ${migration.name} » — instruction en échec :\n${statement}\n→ ${err.message}`;
          throw err;
        });
      }
      await client.query(
        `INSERT INTO ${MIGRATIONS_APPLIED} (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`,
        [migration.name]
      );
      await client.query('COMMIT');
      console.log(`[db] migration appliquée : ${migration.name}`);
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { /* déjà annulé */ }
      // On NE casse plus le reste des migrations sur un échec : le démarrage
      // continue pour que les migrations utiles (ex. « vinyls.added-date »)
      // passent malgré un échec précédent. Le message reste bien visible.
      console.error(`[db] ÉCHEC de la migration « ${migration.name} » :`, err.message);
    } finally {
      client.release();
    }
  }
}

module.exports = { query, pool, migrate };
