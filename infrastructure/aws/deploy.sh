#!/bin/bash
# Smart Fleet deploy script. It runs ON the EC2 server, as root.
#
# Usage: deploy.sh <staging|prod> [git-ref] [all|api|site]
#   git-ref  a branch, a tag or a full commit SHA (default main). The workflows pass the full SHA.
#   all      the API, then the office website (the default)
#   api      the API only
#   site     the office website only
#
# The GitHub workflows run it through Session Manager (ssm-run.sh in this folder). By hand, in a
# Session Manager root shell (sudo -i), check out the commit first, so that its own deploy.sh runs:
#   git -C /srv/smartfleet/src fetch origin <sha>
#   git -C /srv/smartfleet/src checkout --force --detach <sha>
#   bash /srv/smartfleet/src/infrastructure/aws/deploy.sh staging <sha>
#
# Deploying an earlier SHA again is a code rollback: its image is reused when it is still on the
# server. Quicker, for a release without a migration: rollback.sh <env> <image> switches the API back
# to the image it ran before, which /srv/smartfleet/images.log records for every deploy. A rollback
# past a migration needs the pre-deploy snapshot restored as well (docs/pilot/DATA_MODEL.md §2.6).
#
# The API, in this order, so that a bad release stops before it changes anything:
#   1. build (or reuse) smartfleet-api:<sha>, with the commit baked in (GET /api/v1/health version);
#   2. check that the server's compose file runs that image, and the env file against the new API's
#      boot guards (nothing touched yet);
#   3. prod only: take an RDS snapshot and wait until it is available;
#   4. apply the migrations (on an empty database: all of them, from 0_baseline);
#   5. recreate only this service on exactly that image, recorded in /srv/smartfleet/images.env;
#   6. wait until GET /api/v1/health answers 200 with this commit as its version;
#   7. tidy up: keep the newest 3 API images (and any image in use, and the one this service ran
#      before), prune old build cache, keep this script's newest 5 pre-deploy snapshots, and keep
#      the API logs 30 days in CloudWatch.
# The website: build apps/admin-web for this environment in a throwaway node container, then switch
# /srv/smartfleet/site/<admin|admin-staging>/current to the new build in one step. A live deploy then
# copies the public site (infrastructure/aws/site: the company page and the app download page) into
# /srv/smartfleet/site/apex, leaving the APKs there as they are.
#
# Needs on the server (infrastructure/aws/README.md, "Fresh start on a new AWS account"):
#   - bootstrap.sh has run (Docker, Compose, git, the AWS CLI, swap, the folders);
#   - the repo cloned at /srv/smartfleet/src (over HTTPS: the repository is public);
#   - /srv/smartfleet/docker-compose.aws.yml and Caddyfile copied from this folder;
#   - /srv/smartfleet/.env.prod and .env.staging filled in from the .env.*.example files here;
#   - /srv/smartfleet/deploy.env filled in from deploy.env.example (DOMAIN, ACME_EMAIL, AWS_REGION,
#     RDS_INSTANCE_ID);
#   - the server role with iam/server-role-policy.json (RDS snapshots, API logs).

set -euo pipefail

ENV="${1:?usage: deploy.sh <staging|prod> [git-ref] [all|api|site]}"
REF="${2:-main}"
PART="${3:-all}"

BASE=/srv/smartfleet
REPO_DIR=$BASE/src
COMPOSE_FILE=$BASE/docker-compose.aws.yml
# The image each service runs (IMAGE_PROD=…, IMAGE_STAGING=…). Written only by this script; every
# compose command reads it with --env-file, so a restart never picks another build.
IMAGES_FILE=$BASE/images.env
# One line per switch, "<UTC time> <env> <previous image> -> <new image>": the target of rollback.sh.
IMAGES_LOG=$BASE/images.log
# Server settings (DOMAIN, ACME_EMAIL, AWS_REGION, RDS_INSTANCE_ID). `sudo bash` drops the caller's env.
DEPLOY_CONF=$BASE/deploy.env
LOCK_FILE=$BASE/deploy.lock

# What the tidy-up keeps.
KEEP_IMAGES=3          # smartfleet-api images, plus any image a service runs or images.env names
KEEP_SNAPSHOTS=5       # this script's own pre-deploy RDS snapshots
KEEP_SITE_RELEASES=3   # website builds per environment
SNAPSHOT_PREFIX=smartfleet-predeploy-
# The website is built with the same Node as the API image and CI.
SITE_BUILDER_IMAGE=node:20-alpine

case "$ENV" in
  staging) SERVICE=api-staging; CONTAINER=smartfleet-api-staging; PORT=3002; ENV_FILE=$BASE/.env.staging; RUN_AS=staging;    IMAGE_VAR=IMAGE_STAGING; API_NAME="staging"; SITE_NAME="admin-staging"; SITE_ENV="test" ;;
  prod)    SERVICE=api-prod;    CONTAINER=smartfleet-api-prod;    PORT=3001; ENV_FILE=$BASE/.env.prod;    RUN_AS=production; IMAGE_VAR=IMAGE_PROD;    API_NAME="api";     SITE_NAME="admin";         SITE_ENV="live" ;;
  *) echo "unknown env: $ENV (want staging|prod)"; exit 1 ;;
esac
case "$PART" in
  all|api|site) ;;
  *) echo "unknown part: $PART (want all|api|site)"; exit 1 ;;
esac

# One deploy at a time. ssm-run.sh holds this lock already (it checks out the commit under it).
if [ "${SMARTFLEET_DEPLOY_LOCK:-}" != held ]; then
  exec 9>>"$LOCK_FILE"
  if ! flock -w 1800 9; then
    echo "==> [$ENV] REFUSED: another deploy has held $LOCK_FILE for 30 minutes"
    exit 1
  fi
fi

if [ ! -f "$DEPLOY_CONF" ]; then
  echo "==> [$ENV] REFUSED: $DEPLOY_CONF is missing: copy infrastructure/aws/deploy.env.example there and fill it in"
  exit 1
fi
# Exported, so that docker compose sees AWS_REGION (the region of the API logs) too.
set -a
# shellcheck disable=SC1090
. "$DEPLOY_CONF"
set +a
AWS_REGION="${AWS_REGION:-ap-southeast-1}"
export AWS_REGION
REGION="$AWS_REGION"
case "${DOMAIN:-}" in
  '' | *REPLACE* | *[!a-z0-9.-]*)
    echo "==> [$ENV] REFUSED: set DOMAIN in $DEPLOY_CONF (lower case, for example smartfleetpk.com)"
    exit 1 ;;
esac
case "${ACME_EMAIL:-}" in
  '' | *REPLACE* | *[[:space:]]*) ok=no ;;
  ?*@?*.?*) ok=yes ;;
  *) ok=no ;;
esac
if [ "$ok" != yes ]; then
  echo "==> [$ENV] REFUSED: set ACME_EMAIL in $DEPLOY_CONF to a mailbox someone reads (Caddy gives it to Let's Encrypt)"
  exit 1
fi
API_URL="https://$API_NAME.$DOMAIN"
SITE_HOST="$SITE_NAME.$DOMAIN"

# Warnings only: the env file and the Caddyfile must name the same domain as DOMAIN.
if ! grep -qF "https://$SITE_HOST" <<<"$(sed -n 's/^CORS_ORIGINS=//p' "$ENV_FILE" 2>/dev/null)"; then
  echo "==> [$ENV] warning: CORS_ORIGINS in $ENV_FILE doesn't list https://$SITE_HOST, so that website can't call the API"
fi
if ! grep -qxF "$SITE_HOST {" "$BASE/Caddyfile" 2>/dev/null; then
  echo "==> [$ENV] warning: $BASE/Caddyfile has no '$SITE_HOST {' block: copy the repo's Caddyfile and match DOMAIN"
fi

# Live must say it is live: APP_ENV names the deployment for the production-only boot guards, GET
# /app/config and Sentry, and the boot guards accept any known name. So the live env file has exactly
# one APP_ENV line, and it is exactly APP_ENV=production: no quotes, spaces, carriage return (a file
# saved on Windows) or second line. Checked before anything is built or changed.
live_app_env_ok() {
  local line found=0
  [ -r "$1" ] || return 1
  # bash's read keeps a carriage return, which grep and $(…) may drop on some systems.
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ "$line" =~ ^[[:space:]]*(export[[:space:]]+)?APP_ENV[[:space:]]*= ]]; then
      [ "$line" = "APP_ENV=production" ] || return 1
      found=$((found + 1))
    fi
  done < "$1"
  [ "$found" -eq 1 ]
}
if [ "$ENV" = prod ] && ! live_app_env_ok "$ENV_FILE"; then
  echo "==> [$ENV] REFUSED: $ENV_FILE must have exactly one APP_ENV line, and it must be APP_ENV=production"
  exit 1
fi

# Records the image a service runs: replaces its line in $IMAGES_FILE.
set_image() {
  touch "$IMAGES_FILE"
  { grep -v "^$1=" "$IMAGES_FILE" || true; echo "$1=$2"; } > "$IMAGES_FILE.tmp"
  mv "$IMAGES_FILE.tmp" "$IMAGES_FILE"
}

# Builds this environment's office website at $FULL_SHA, then makes it live in one step.
publish_site() {
  local base="$BASE/site/$SITE_NAME"
  local work="$BASE/tmp/site-$ENV"
  local release dist old
  release="$(date -u +%Y%m%d-%H%M%S)-$SHA"
  dist="$work/apps/admin-web/dist"
  echo "==> [$ENV] building the office website for https://$SITE_HOST (API $API_URL)"
  rm -rf "$work"
  mkdir -p "$work" "$base/releases"
  # A clean copy of the commit, so nothing the build writes lands in the repo checkout.
  git -C "$REPO_DIR" archive "$FULL_SHA" | tar -x -C "$work"
  # npm installs only the website's own packages. The memory cap and the smaller heap keep the
  # build from crowding out the running APIs on a 2 GB server.
  docker run --rm --memory 1536m \
    -v "$work:/build" -w /build \
    -v smartfleet-npm-cache:/root/.npm \
    -e VITE_API_BASE_URL="$API_URL/api/v1" \
    -e VITE_API_ORIGIN="$API_URL" \
    -e VITE_APP_ENV="$SITE_ENV" \
    -e NODE_OPTIONS=--max-old-space-size=1024 \
    "$SITE_BUILDER_IMAGE" \
    sh -ec 'npm ci --workspace apps/admin-web --no-audit --no-fund && npm run build --workspace apps/admin-web'
  if [ ! -f "$dist/index.html" ] || ! grep -rqF "$API_URL/api/v1" "$dist"; then
    echo "==> [$ENV] FAILED: the website build has no index.html, or doesn't call $API_URL/api/v1"
    exit 1
  fi
  # A page opened before this deploy may still load parts of the previous build (the map, the old
  # screens). Keep that build's recent files next to the new ones: each name carries its own hash.
  if [ -d "$base/current/assets" ] && [ -d "$dist/assets" ]; then
    find "$base/current/assets/" -maxdepth 1 -type f -mtime -7 -exec cp -n -p {} "$dist/assets/" \;
  fi
  mv -T "$dist" "$base/releases/$release"
  chmod -R a+rX "$base/releases/$release"
  # The switch: a new link renamed over the old one. A rename is atomic, so Caddy serves the old
  # build or the new one, never a mix.
  ln -sfn "releases/$release" "$base/current.new"
  mv -Tf "$base/current.new" "$base/current"
  echo "==> [$ENV] website live at https://$SITE_HOST ($release)"
  # Keep the newest builds for a quick rollback. The live one is the newest.
  ls -1 "$base/releases" | sort -r | tail -n +"$((KEEP_SITE_RELEASES + 1))" | while read -r old; do
    rm -rf "${base:?}/releases/$old"
  done
  rm -rf "$work"
}

# The public site on the bare domain (live deploys only): the company page at / and the Android
# download page at /app/, from infrastructure/aws/site at $FULL_SHA, copied into $BASE/site/apex
# (docker-compose.aws.yml mounts it; the Caddyfile's $DOMAIN block serves it). It only adds and
# replaces files, never deletes one, and never touches an .apk: the APKs are put in
# $BASE/site/apex/app/ by hand (DEPLOY_RUNBOOK.md) and are never in the repo.
publish_apex() {
  local dest="$BASE/site/apex"
  local work="$BASE/tmp/apex-$ENV"
  local rel
  rm -rf "$work"
  mkdir -p "$work" "$dest/app" || return 1
  link_apk_folder || true
  git -C "$REPO_DIR" archive "$FULL_SHA" infrastructure/aws/site | tar -x -C "$work" || return 1
  if [ ! -f "$work/infrastructure/aws/site/index.html" ] || [ ! -f "$work/infrastructure/aws/site/app/index.html" ]; then
    echo "==> [$ENV] warning: infrastructure/aws/site has no index.html or app/index.html; the public site is unchanged"
    rm -rf "$work"
    return 1
  fi
  # Each file goes in under a temporary name, then is renamed over the old one: Caddy serves the old
  # page or the new one, never half a file.
  while IFS= read -r -d '' rel; do
    rel="${rel#./}"
    install -D -m 0644 "$work/infrastructure/aws/site/$rel" "$dest/$rel.new" || return 1
    mv -f "$dest/$rel.new" "$dest/$rel" || return 1
  done < <(cd "$work/infrastructure/aws/site" && find . -type f ! -name '*.apk' -print0)
  chmod a+rx "$dest" "$dest/app"
  rm -rf "$work"
  if ! grep -qxF "$DOMAIN {" "$BASE/Caddyfile" 2>/dev/null; then
    echo "==> [$ENV] warning: $BASE/Caddyfile has no '$DOMAIN {' block: copy the repo's Caddyfile and match DOMAIN"
  fi
  echo "==> [$ENV] public site updated: https://$DOMAIN/ and https://$DOMAIN/app/ (the APKs in $dest/app/ are unchanged)"
}

# Caddy serves only $BASE/site/apex, so the APKs live in site/apex/app/. $BASE/site/app is a link to that
# folder, so a step that names the older path (mkdir -p site/app, curl -o site/app/shop.apk) still puts the
# file where Caddy serves it. An empty folder there is replaced by the link; one with files is left alone,
# with a warning (bootstrap.sh makes the link on new servers).
link_apk_folder() {
  local old="$BASE/site/app"
  [ -L "$old" ] && return 0
  if [ -d "$old" ] && ! rmdir "$old" 2>/dev/null; then
    echo "==> [$ENV] warning: $old has files Caddy never serves: move them to $BASE/site/apex/app/, then delete $old"
    return 0
  fi
  if [ -e "$old" ]; then
    echo "==> [$ENV] warning: $old is not a folder: delete it, the next live deploy links it to $BASE/site/apex/app/"
    return 0
  fi
  ln -s apex/app "$old" && echo "==> [$ENV] $old now points to $BASE/site/apex/app/"
}

# Removes smartfleet-api images beyond the newest $KEEP_IMAGES. Never one a container uses or
# images.env names, nor the one this service ran before this deploy: a quick rollback reuses it.
prune_images() {
  local in_use image n=0
  in_use=$( { cut -s -d= -f2 "$IMAGES_FILE" 2>/dev/null || true; docker ps -a --format '{{.Image}}'; echo "${PREVIOUS_IMAGE:-}"; } | sort -u )
  docker image ls smartfleet-api --format '{{.CreatedAt}}|{{.Repository}}:{{.Tag}}' | sort -r | cut -d'|' -f2 |
    while read -r image; do
      case "$image" in *'<none>'*) continue ;; esac
      n=$((n + 1))
      if [ "$n" -le "$KEEP_IMAGES" ] || grep -qxF "$image" <<<"$in_use"; then
        continue
      fi
      if docker image rm "$image" >/dev/null; then echo "==> [$ENV] removed old image $image"; fi
    done
}

# Build cache older than a week: BuildKit's cache, and the unnamed layers the classic builder leaves.
# Recent cache stays, so the next build is quick.
prune_build_cache() {
  docker builder prune -f --filter until=168h >/dev/null 2>&1 || true
  docker image prune -f --filter until=168h >/dev/null 2>&1 || true
}

# Deletes this script's own pre-deploy snapshots of $RDS_INSTANCE_ID beyond the newest $KEEP_SNAPSHOTS.
# Only names that start with $SNAPSHOT_PREFIX: never an automated backup or a snapshot made by hand.
prune_snapshots() {
  local old id
  if ! old=$(aws rds describe-db-snapshots --region "$REGION" --db-instance-identifier "$RDS_INSTANCE_ID" \
      --snapshot-type manual --output text \
      --query "reverse(sort_by(DBSnapshots[?starts_with(DBSnapshotIdentifier, '$SNAPSHOT_PREFIX') && Status == 'available'], &SnapshotCreateTime))[$KEEP_SNAPSHOTS:].DBSnapshotIdentifier"); then
    echo "==> [$ENV] warning: could not list the old pre-deploy snapshots"
    return 0
  fi
  for id in $old; do
    case "$id" in "$SNAPSHOT_PREFIX"*) ;; *) continue ;; esac
    if aws rds delete-db-snapshot --region "$REGION" --db-snapshot-identifier "$id" >/dev/null; then
      echo "==> [$ENV] deleted old snapshot $id"
    else
      echo "==> [$ENV] warning: could not delete snapshot $id"
    fi
  done
}

# CloudWatch keeps logs forever unless told otherwise. Docker makes the log group; this sets its retention.
keep_logs() {
  aws logs put-retention-policy --region "$REGION" --log-group-name "/smartfleet/$ENV" \
    --retention-in-days "${LOG_RETENTION_DAYS:-30}" >/dev/null 2>&1 \
    || echo "==> [$ENV] warning: could not set the retention of the log group /smartfleet/$ENV"
}

# A service this file doesn't know yet keeps the image its container runs now, so recreating one
# service never changes the other.
while read -r var container; do
  if ! grep -q "^$var=" "$IMAGES_FILE" 2>/dev/null; then
    running=$(docker inspect --format '{{.Config.Image}}' "$container" 2>/dev/null || true)
    if [ -n "$running" ]; then set_image "$var" "$running"; fi
  fi
done <<'SERVICES'
IMAGE_PROD smartfleet-api-prod
IMAGE_STAGING smartfleet-api-staging
SERVICES
touch "$IMAGES_FILE"

echo "==> [$ENV] fetching $REF"
cd "$REPO_DIR"
# A branch, a tag or a full SHA alike (GitHub serves a SHA only when a branch or tag reaches it).
git fetch --quiet origin "$REF"
git checkout --quiet --force --detach FETCH_HEAD
FULL_SHA=$(git rev-parse HEAD)
SHA=$(git rev-parse --short HEAD)
IMAGE="smartfleet-api:$SHA"
echo "==> [$ENV] at commit $FULL_SHA"

if [ "$PART" = site ]; then
  publish_site
  if [ "$ENV" = prod ]; then publish_apex || echo "==> [$ENV] warning: the public site at https://$DOMAIN/ was not updated"; fi
  exit 0
fi

if docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "==> [$ENV] image $IMAGE is already on this server; reusing it"
else
  echo "==> [$ENV] building image $IMAGE (cache-friendly; 10-20 minutes on a t4g.small)"
  docker build -f apps/api/Dockerfile --build-arg GIT_COMMIT_SHA="$FULL_SHA" -t "$IMAGE" .
fi

# The server's compose file must take this service's image from ${IMAGE_VAR} (the server's copy may
# be hand-edited). Checked before anything changes, so no other build can end up on a migrated database.
COMPOSE_IMAGE=$(env "$IMAGE_VAR=$IMAGE" docker compose -f "$COMPOSE_FILE" config --images "$SERVICE" || true)
# Compose also lists the images of the services this one depends on (redis): keep the API's own.
COMPOSE_IMAGE=$(printf '%s\n' "$COMPOSE_IMAGE" | grep '^smartfleet-api:' || true)
if [ "$COMPOSE_IMAGE" != "$IMAGE" ]; then
  echo "==> [$ENV] REFUSED: $COMPOSE_FILE gives $SERVICE the image '${COMPOSE_IMAGE:-none}', not \${$IMAGE_VAR}; copy infrastructure/aws/docker-compose.aws.yml there"
  exit 1
fi

# The new API refuses to boot on an env file that misses what it requires (BULLMQ_PREFIX,
# CORS_ORIGINS, 64-hex ENCRYPTION_KEY and BLIND_INDEX_KEY…). Find out now, before the migration.
# An image from before Inc 1 (the baseline release, or a rollback to it) has no boot guards to check.
if docker run --rm --entrypoint test "$IMAGE" -f dist/common/bootstrap/boot-preflight.js; then
  echo "==> [$ENV] checking $ENV_FILE against the boot guards of $IMAGE"
  docker run --rm --env-file "$ENV_FILE" -e NODE_ENV="$RUN_AS" "$IMAGE" node dist/common/bootstrap/boot-preflight.js
else
  echo "==> [$ENV] $IMAGE is from before Inc 1 (no boot guards): no env check"
fi

# The APIs need Redis, and the one-off containers below join its network (smartfleet). Already
# running: nothing changes.
echo "==> [$ENV] making sure Redis runs"
docker compose --env-file "$IMAGES_FILE" -f "$COMPOSE_FILE" up -d --wait redis

if [ "$ENV" = prod ]; then
  echo "==> [$ENV] migration status before applying"
  docker run --rm --network smartfleet --env-file "$ENV_FILE" "$IMAGE" npx prisma migrate status || true
  # The previous release can't read what a new migration writes, so rolling back past one means
  # restoring this snapshot (DATA_MODEL §2.6). No snapshot, no prod deploy.
  if [ -z "${RDS_INSTANCE_ID:-}" ]; then
    echo "==> [$ENV] REFUSED: set RDS_INSTANCE_ID in $DEPLOY_CONF so the pre-deploy snapshot can be taken"
    exit 1
  fi
  SNAPSHOT_ID="${SNAPSHOT_PREFIX}$(date -u +%Y%m%d-%H%M%S)-$SHA"
  echo "==> [$ENV] taking RDS snapshot $SNAPSHOT_ID of $RDS_INSTANCE_ID and waiting for it"
  aws rds create-db-snapshot --region "$REGION" --db-instance-identifier "$RDS_INSTANCE_ID" \
    --db-snapshot-identifier "$SNAPSHOT_ID" >/dev/null
  aws rds wait db-snapshot-available --region "$REGION" --db-snapshot-identifier "$SNAPSHOT_ID"
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $SNAPSHOT_ID before $FULL_SHA" >> "$BASE/snapshots.log"
  echo "==> [$ENV] snapshot $SNAPSHOT_ID is available"
fi

# The only path to the database (docs/pilot/DATA_MODEL.md §2.3). A failed or blocked migration
# changes nothing and stops here, before the restart (set -e).
echo "==> [$ENV] applying database migrations"
docker run --rm --network smartfleet --env-file "$ENV_FILE" "$IMAGE" sh prisma/scripts/migrate.sh

echo "==> [$ENV] restarting $SERVICE on $IMAGE"
PREVIOUS_IMAGE=$(grep "^$IMAGE_VAR=" "$IMAGES_FILE" | cut -d= -f2 || true)
set_image "$IMAGE_VAR" "$IMAGE"
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $ENV ${PREVIOUS_IMAGE:-none} -> $IMAGE" >> "$IMAGES_LOG"
docker compose --env-file "$IMAGES_FILE" -f "$COMPOSE_FILE" up -d --no-deps --force-recreate "$SERVICE"
RUNNING=$(docker inspect --format '{{.Config.Image}}' "$CONTAINER")
if [ "$RUNNING" != "$IMAGE" ]; then
  echo "==> [$ENV] FAILED: $CONTAINER runs $RUNNING, not $IMAGE. $COMPOSE_FILE must take its image from \${$IMAGE_VAR}."
  exit 1
fi

echo "==> [$ENV] waiting for GET /api/v1/health to report $FULL_SHA"
HEALTHY=no
body=
for _ in $(seq 1 30); do
  body=$(docker exec "$CONTAINER" wget -qO- "http://localhost:$PORT/api/v1/health" 2>/dev/null || true)
  case "$body" in
    *"\"version\":\"$FULL_SHA\""*) HEALTHY=yes; break ;;
  esac
  sleep 5
done
if [ "$HEALTHY" != yes ]; then
  echo "==> [$ENV] FAILED health check after 150s (last answer: ${body:-none}); recent logs:"
  docker logs --tail 50 "$CONTAINER" || true
  exit 1
fi
echo "==> [$ENV] healthy at commit $FULL_SHA ($IMAGE)"

# The tidy-up never fails a deploy: each step only warns.
echo "==> [$ENV] tidying up"
prune_images || echo "==> [$ENV] warning: could not prune the old images"
prune_build_cache
if [ "$ENV" = prod ]; then prune_snapshots || true; fi
keep_logs

if [ "$PART" = all ]; then
  echo "==> [$ENV] the API is live; now the office website (if only this part fails: deploy.sh $ENV $FULL_SHA site)"
  publish_site
  if [ "$ENV" = prod ]; then publish_apex || echo "==> [$ENV] warning: the public site at https://$DOMAIN/ was not updated"; fi
fi
echo "==> [$ENV] done at commit $FULL_SHA"
