-- 020 : table de sessions d'impersonation (fermeture automatique à la
-- fermeture d'onglet / navigateur, SANS couper sur refresh).
--
-- Une ligne est insérée par POST /api/admin/impersonate/:userId et supprimée
-- par POST /api/admin/stop-impersonate (bouton « Quitter ») OU par
-- POST /api/admin/stop-impersonate/end (beacon de fermeture d'onglet).
-- Le JWT d'impersonation reste la source de vérité pour l'API : cette table
-- sert uniquement à lever proprement l'impersonation côté serveur quand le
-- navigateur disparaît (le JWT, stocké en localStorage, survivrait sinon).

CREATE TABLE IF NOT EXISTS impersonation_sessions (
  id            BIGSERIAL PRIMARY KEY,
  admin_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at      TIMESTAMPTZ,
  ended_by      TEXT CHECK (ended_by IN ('manual', 'tab-close'))
);

CREATE INDEX IF NOT EXISTS idx_impersonation_sessions_admin
  ON impersonation_sessions (admin_id) WHERE ended_at IS NULL;
