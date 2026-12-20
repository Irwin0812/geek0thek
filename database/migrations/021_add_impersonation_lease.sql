-- 021 : LEASE d'impersonation (expires_at) + FERMETURE EN ATTENTE (ending_at)
-- — anti-blocage en cas de crash navigateur, et délai de grâce serveur.
--
-- expires_at : chaque session d'impersonation ACTIVE porte un lease courte
-- durée (90 s) posé au démarrage (POST /api/admin/impersonate/:userId) et
-- RENOVELÉ par le heartbeat des onglets ouverts (POST /api/admin/
-- stop-impersonate/heartbeat, fetch keepalive — envoyé au chargement/F5 puis
-- toutes les 30 s par chaque onglet qui porte l'impersonation). Si le
-- navigateur CRASHE (kill -9, coupure électrique…) sans pouvoir émettre le
-- beacon de fermeture, plus aucun heartbeat n'arrive : le lease expire et /me
-- considère alors l'impersonation comme levée — un crash ne peut plus laisser
-- l'impersonation bloquée indéfiniment. NULL = session démarrée avant
-- l'introduction du champ (jamais expirée, comportement historique).
--
-- ending_at : FERMETURE EN ATTENTE (fenêtre de grâce serveur, 3 s). Le beacon
-- de fermeture (POST /api/admin/stop-impersonate/end, body last=true) ne
-- clôture PAS immédiatement : il pose ending_at = now() + 3 s. Un F5 recharge
-- l'onglet en < 3 s et son takeover/heartbeat ANNULE la fermeture
-- (ending_at = NULL) — c'est ce délai de grâce qui absorbe le F5 et
-- l'ouverture d'un nouvel onglet. Si aucun onglet ne répond dans la fenêtre,
-- /me considère la session comme close (ended_by = 'tab-close').

-- last_seen_at : dernière présence d'un onglet (heartbeat/takeover). Le beacon
-- de fermeture ne pose la fenêtre de grâce QUE si aucun onglet n'a répondu
-- APRÈS l'envoi du beacon (last_seen_at < sentAt) — c'est ce qui neutralise la
-- course « F5 : le beacon du document précédent arrive après le rechargement ».

ALTER TABLE impersonation_sessions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE impersonation_sessions ADD COLUMN IF NOT EXISTS ending_at TIMESTAMPTZ;
ALTER TABLE impersonation_sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
