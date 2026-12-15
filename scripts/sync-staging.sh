#!/usr/bin/env bash
# ============================================================
# Geek0thek — Synchronisation automatique STAGING <- PRODUCTION
# ------------------------------------------------------------
# Déployé sur la VM staging (172.16.2.75, /opt/geek0thek-staging)
# et déclenché par CRON toutes les 5 minutes :
#
#   */5 * * * * /opt/geek0thek-staging/scripts/sync-staging.sh >/dev/null 2>&1
#
# Pourquoi un cron (polling) et pas un webhook / push direct ?
#   La VM staging n'est joignable QUE depuis le réseau interne
#   (pas d'accès SSH/HTTP entrant depuis Internet, et la prod ne
#   peut pas non plus atteindre la staging). Un événement de push
#   GitHub ne peut donc PAS être poussé vers la staging : le
#   polling du HEAD de la branche main de la production est le seul
#   mécanisme fiable. Délai maximal entre un push prod et la
#   mise à jour de la staging : ~5 minutes, 100 % automatique.
#
# Ce que fait le script (idempotent, silencieux si rien à faire) :
#   1. `git fetch` de la branche main du dépôt de PRODUCTION
#      (https://github.com/Irwin0812/geek0thek.git — repo public,
#      fetch anonyme, aucun jeton requis).
#   2. Si le commit local != commit prod : `git reset --hard <commit prod>`
#      — aligne l'arborescence (dont docker-compose.yml → mêmes images
#      ghcr.io/…:latest que la prod, donc MÊME version / commit affichés
#      dans le footer).
#   3. Si le SHA embarqué dans l'image backend EN COURS (env GIT_COMMIT)
#      != commit local : `docker compose pull backend frontend` puis
#      `docker compose up -d --force-recreate backend frontend`.
#      Cette 2e vérification rend le script AUTO-RÉPARATEUR face au décalage
#      naturel entre le push git et la fin du build GitHub Actions : même si
#      un premier passage a eu lieu avant que les nouvelles images ne soient
#      publiées sur GHCR, le passage suivant (<= 5 min) détecte l'image
#      obsolète et la remplace.
#
# SÉCURITÉ — données locales de staging JAMAIS touchées :
#   - data/ (PostgreSQL), uploads/ (jaquettes) et .env sont NON
#     trackés (.gitignore) : `git reset --hard` ne modifie QUE les
#     fichiers trackés. Le script n'utilise JAMAIS `git clean`.
#   - `up -d --force-recreate backend frontend` ne cible QUE ces deux
#     services : le conteneur geek0thek-db et son volume ./data
#     restent intacts (aucune perte de données).
#   - Avant chaque reset, une branche locale de sauvegarde
#     backup/pre-sync-<date> pointe sur l'ancien commit.
# ============================================================

set -uo pipefail

REPO_DIR="/opt/geek0thek-staging"
PROD_REPO="https://github.com/Irwin0812/geek0thek.git"
LOG_FILE="$REPO_DIR/logs/staging-sync.log"

mkdir -p "$REPO_DIR/logs"

log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" | tee -a "$LOG_FILE"
}

cd "$REPO_DIR" || exit 1

# Rotation simple du log (jamais plus de ~5 Mo).
if [ -f "$LOG_FILE" ] && [ "$(stat -c%s "$LOG_FILE" 2>/dev/null || echo 0)" -gt 5242880 ]; then
  tail -n 1000 "$LOG_FILE" > "$LOG_FILE.tmp" && mv "$LOG_FILE.tmp" "$LOG_FILE"
fi

# ------------------------------------------------------------
# 0. Garantir que `origin` pointe vers le dépôt de PRODUCTION
#    (auto-réparation : si l'origin a été réorienté vers le fork
#    geek0thek_staging, on le corrige automatiquement).
# ------------------------------------------------------------
CURRENT_ORIGIN="$(git remote get-url origin 2>/dev/null || true)"
if [ "$CURRENT_ORIGIN" != "$PROD_REPO" ]; then
  git remote set-url origin "$PROD_REPO"
  log "origin réorienté vers $PROD_REPO (était : ${CURRENT_ORIGIN:-absent})"
fi

# ------------------------------------------------------------
# 1. Dernier commit de la production (fetch anonyme, repo public).
#    En cas d'échec réseau : rien n'est modifié, sortie propre.
# ------------------------------------------------------------
if ! git fetch --quiet origin main; then
  log "ERREUR: git fetch de la prod impossible (réseau ?) — rien n'est modifié."
  exit 0
fi

PROD_SHA="$(git rev-parse FETCH_HEAD)"
LOCAL_SHA="$(git rev-parse HEAD)"

# ------------------------------------------------------------
# 2. Aligner l'arborescence sur la prod si besoin. `reset --hard`
#    ne touche QUE les fichiers trackés : data/, uploads/ et .env
#    (non trackés, cf. .gitignore) sont préservés à 100 %.
# ------------------------------------------------------------
if [ "$PROD_SHA" != "$LOCAL_SHA" ]; then
  log "Nouveau commit prod détecté : ${LOCAL_SHA:0:7} -> ${PROD_SHA:0:7}"
  # Sauvegarde de l'ancien commit (branche locale uniquement, pas de push).
  git branch -f "backup/pre-sync-$(date +%Y%m%d-%H%M%S)" "$LOCAL_SHA" 2>/dev/null || true
  if ! git reset --hard "$PROD_SHA"; then
    log "ERREUR: git reset impossible — conteneurs non modifiés."
    exit 1
  fi
  # Le reset vient de remplacer le script lui-même sur disque : on relance la
  # NOUVELLE version (bash lit le fichier au fur et à mesure, exécuter la suite
  # avec l'ancien contenu en mémoire serait une course). Au 2e passage,
  # local == prod donc pas de reset : le script continue normalement sur la
  # vérification des images.
  exec bash "$REPO_DIR/scripts/sync-staging.sh"
fi

# ------------------------------------------------------------
# 3. Vérifier que l'image backend EN COURS embarque bien le commit
#    local (env GIT_COMMIT injectée au build par GitHub Actions).
#    C'est cette comparaison qui garantit le MÊME commit affiché dans
#    le footer staging que sur la prod, et qui auto-répare le décalage
#    push git / fin du build CI.
# ------------------------------------------------------------
# docker inspect renvoie les env sous forme "K=V" : on extrait la valeur.
RUNNING_SHA="$(docker inspect geek0thek-backend --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | grep '^GIT_COMMIT=' | cut -d= -f2- | tr -d '[:space:]')"

NEED_PULL=false
if [ "$RUNNING_SHA" != "$LOCAL_SHA" ]; then
  log "Image backend obsolète (embarque ${RUNNING_SHA:0:7}, attendu ${LOCAL_SHA:0:7}) — pull + recréation."
  NEED_PULL=true
fi

# ------------------------------------------------------------
# 4. Tirer les images de la PRODUCTION (mêmes tags :latest que la
#    prod). Connexion GHCR optionnelle via CR_PAT du .env local
#    (les packages étant publics, le pull anonyme fonctionne aussi —
#    le login n'est qu'un filet de sécurité si le dépôt devenait privé).
# ------------------------------------------------------------
if [ "$NEED_PULL" = true ]; then
  if [ -f .env ]; then
    CR_PAT="$(grep '^CR_PAT=' .env | cut -d= -f2- || true)"
    if [ -n "$CR_PAT" ]; then
      echo "$CR_PAT" | docker login ghcr.io -u Irwin0812 --password-stdin >/dev/null 2>&1 || true
    fi
  fi

  if ! docker compose pull backend frontend; then
    log "ERREUR: docker compose pull impossible — conteneurs non modifiés."
    exit 1
  fi

  # ------------------------------------------------------------
  # 5. Recréer UNIQUEMENT backend + frontend (commande exacte du
  #    déploiement prod). Le service db n'est PAS ciblé : son
  #    conteneur et son volume ./data restent intacts.
  # ------------------------------------------------------------
  if docker compose up -d --force-recreate backend frontend; then
    log "Staging synchronisée sur ${LOCAL_SHA:0:7} (images prod). État des conteneurs :"
    docker compose ps >> "$LOG_FILE" 2>&1 || true
    log "OK — staging alignée sur la prod (${LOCAL_SHA:0:7})."
  else
    log "ERREUR: docker compose up a échoué — vérifier 'docker compose logs'."
    exit 1
  fi
fi
