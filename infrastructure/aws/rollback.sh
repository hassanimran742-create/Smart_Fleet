#!/bin/bash
# Smart Fleet: put one API back on an earlier image that is still on this server. It runs ON the server,
# as root. Only for a release WITHOUT a migration: once a migration ran, the earlier API can't read what
# it wrote, and going back means restoring the pre-deploy snapshot (docs/pilot/DATA_MODEL.md §2.6).
#
# Usage: rollback.sh <prod|staging> <image>
#   image   smartfleet-api:<short sha>, or the short sha alone. The image each deploy replaced is in
#           /srv/smartfleet/images.log ("<UTC time> <env> <previous image> -> <new image>"); the images
#           on the server: docker image ls smartfleet-api
#   for example: bash /srv/smartfleet/src/infrastructure/aws/rollback.sh prod smartfleet-api:1a2b3c4
#
# In this order, so that a wrong image stops before anything changes:
#   1. refuses an image that is not on this server (it never pulls or builds one) or has no commit in it;
#   2. checks the server's compose file runs ${IMAGE_PROD|IMAGE_STAGING}, and the env file against that
#      image's boot guards (as deploy.sh does);
#   3. records the image in /srv/smartfleet/images.env and the change in images.log, and recreates only
#      that API (docker compose up -d --no-deps --force-recreate); Redis and the other API keep running;
#   4. waits up to 150 s for GET /api/v1/health to report the image's commit.
# The office website stays as it is (deploy.sh <env> <sha> site builds the one of a commit).
set -euo pipefail

ENV="${1:-}"
WANT="${2:-}"
USAGE="usage: rollback.sh <prod|staging> <smartfleet-api:<short sha> | short sha>"

# The server's folder. Only a test changes it.
BASE="${SMARTFLEET_BASE:-/srv/smartfleet}"
COMPOSE_FILE=$BASE/docker-compose.aws.yml
IMAGES_FILE=$BASE/images.env
IMAGES_LOG=$BASE/images.log
DEPLOY_CONF=$BASE/deploy.env
LOCK_FILE=$BASE/deploy.lock

case "$ENV" in
  staging) SERVICE=api-staging; CONTAINER=smartfleet-api-staging; PORT=3002; ENV_FILE=$BASE/.env.staging; RUN_AS=staging;    IMAGE_VAR=IMAGE_STAGING ;;
  prod)    SERVICE=api-prod;    CONTAINER=smartfleet-api-prod;    PORT=3001; ENV_FILE=$BASE/.env.prod;    RUN_AS=production; IMAGE_VAR=IMAGE_PROD ;;
  *) echo "$USAGE"; exit 2 ;;
esac
case "$WANT" in
  smartfleet-api:*) IMAGE="$WANT" ;;
  *) IMAGE="smartfleet-api:$WANT" ;;
esac
# Only the images deploy.sh builds: smartfleet-api:<7 to 40 hex characters>.
if ! [[ "$IMAGE" =~ ^smartfleet-api:[0-9a-f]{7,40}$ ]]; then
  echo "$USAGE"
  exit 2
fi

# One deploy or rollback at a time (ssm-run.sh holds the lock already).
if [ "${SMARTFLEET_DEPLOY_LOCK:-}" != held ]; then
  exec 9>>"$LOCK_FILE"
  if ! flock -w 1800 9; then
    echo "==> [$ENV] REFUSED: another deploy has held $LOCK_FILE for 30 minutes"
    exit 1
  fi
fi

if [ ! -f "$DEPLOY_CONF" ]; then
  echo "==> [$ENV] REFUSED: $DEPLOY_CONF is missing"
  exit 1
fi
# Exported, so that docker compose sees AWS_REGION (the region of the API logs), as in deploy.sh.
set -a
# shellcheck disable=SC1090
. "$DEPLOY_CONF"
set +a
AWS_REGION="${AWS_REGION:-ap-southeast-1}"
export AWS_REGION
touch "$IMAGES_FILE"

if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "==> [$ENV] REFUSED: $IMAGE is not on this server. The images here:"
  docker image ls smartfleet-api --format '  {{.Repository}}:{{.Tag}}  {{.CreatedSince}}' || true
  exit 1
fi
# The commit baked into the image (deploy.sh: --build-arg GIT_COMMIT_SHA); /api/v1/health reports it.
SHA=$(docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$IMAGE" | sed -n 's/^GIT_COMMIT_SHA=//p' | head -n 1)
if ! [[ "$SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "==> [$ENV] REFUSED: $IMAGE has no commit in it (GIT_COMMIT_SHA), so its health can't be checked"
  exit 1
fi

COMPOSE_IMAGE=$(env "$IMAGE_VAR=$IMAGE" docker compose -f "$COMPOSE_FILE" config --images "$SERVICE" || true)
COMPOSE_IMAGE=$(printf '%s\n' "$COMPOSE_IMAGE" | grep '^smartfleet-api:' || true)
if [ "$COMPOSE_IMAGE" != "$IMAGE" ]; then
  echo "==> [$ENV] REFUSED: $COMPOSE_FILE gives $SERVICE the image '${COMPOSE_IMAGE:-none}', not \${$IMAGE_VAR}; copy infrastructure/aws/docker-compose.aws.yml there"
  exit 1
fi

if docker run --rm --entrypoint test "$IMAGE" -f dist/common/bootstrap/boot-preflight.js; then
  echo "==> [$ENV] checking $ENV_FILE against the boot guards of $IMAGE"
  docker run --rm --env-file "$ENV_FILE" -e NODE_ENV="$RUN_AS" "$IMAGE" node dist/common/bootstrap/boot-preflight.js
fi

PREVIOUS=$(grep "^$IMAGE_VAR=" "$IMAGES_FILE" | cut -d= -f2 || true)
echo "==> [$ENV] rolling $SERVICE back from ${PREVIOUS:-none} to $IMAGE (commit $SHA)"
{ grep -v "^$IMAGE_VAR=" "$IMAGES_FILE" || true; echo "$IMAGE_VAR=$IMAGE"; } > "$IMAGES_FILE.tmp"
mv "$IMAGES_FILE.tmp" "$IMAGES_FILE"
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $ENV ${PREVIOUS:-none} -> $IMAGE rollback" >> "$IMAGES_LOG"
docker compose --env-file "$IMAGES_FILE" -f "$COMPOSE_FILE" up -d --no-deps --force-recreate "$SERVICE"
RUNNING=$(docker inspect --format '{{.Config.Image}}' "$CONTAINER")
if [ "$RUNNING" != "$IMAGE" ]; then
  echo "==> [$ENV] FAILED: $CONTAINER runs $RUNNING, not $IMAGE"
  exit 1
fi

echo "==> [$ENV] waiting for GET /api/v1/health to report $SHA"
body=
for _ in $(seq 1 30); do
  body=$(docker exec "$CONTAINER" wget -qO- "http://localhost:$PORT/api/v1/health" 2>/dev/null || true)
  case "$body" in
    *"\"version\":\"$SHA\""*)
      echo "==> [$ENV] rolled back: healthy at commit $SHA ($IMAGE)"
      exit 0 ;;
  esac
  sleep 5
done
echo "==> [$ENV] FAILED health check after 150s (last answer: ${body:-none}); recent logs:"
docker logs --tail 50 "$CONTAINER" || true
echo "==> [$ENV] $SERVICE now runs $IMAGE. To go forward again: rollback.sh $ENV ${PREVIOUS:-<image>}"
exit 1
