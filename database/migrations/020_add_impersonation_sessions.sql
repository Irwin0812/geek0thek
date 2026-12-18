-- 020 : table de sessions d'impersonation (fermeture automatique à la
-- fermeture d'onglet / navigateur, SANS couper sur refresh).
--
-- Une ligne est insérée par POST /api/admin/impersonate/:userId et clôturée
-- par POST /api/admin/stop-impersonate (bouton « Quitter », ended_by =
-- 'manual') OU par POST /api/admin/stop-impersonate/end (beacon de fermeture
-- d'onglet, ended_by = 'tab-close').
-- Le JWT d'impersonation reste la source de vérité pour l'API : cette table
-- sert uniquement à lever proprement l'impersonation côté serveur quand le
-- navigateur disparaît (le JWT, stocké en localStorage, survivrait sinon).
--
-- `tab_id` : identifiant unique d'onglet (sessionStorage frontend — survit au
-- refresh F5 du même onglet, absent dans un nouvel onglet). Le beacon de
-- fermeture ne clôture QUE la session portée par CET onglet ; NULL = session
-- démarrée avant l'introduction du champ (repli : fermeture par admin + cible).

CREATE TABLE IF NOT EXISTS impersonation_sessions (
  id            BIGSERIAL PRIMARY KEY,
  admin_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tab_id        TEXT,
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at      TIMESTAMPTZ,
  ended_by      TEXT CHECK (ended_by IN ('manual', 'tab-close'))
);

CREATE INDEX IF NOT EXISTS idx_impersonation_sessions_admin
  ON impersonation_sessions (admin_id) WHERE ended_at IS NULL;
