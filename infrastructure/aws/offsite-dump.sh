#!/bin/bash
# Smart Fleet: the weekly off-site copy of the live database. It runs ON the server, as root, from
# sf-offsite-dump.timer (Saturdays 18:30 UTC, 23:30 PKT: after the working day, before the night jobs
# at 02:55 PKT and outside the RDS windows), or by hand: systemctl start sf-offsite-dump.service
#
#   1. reads the backup passphrase from Parameter Store (/smartfleet/backup/PASSPHRASE) into a shell
#      variable: never a file, a command-line argument or a log line;
#   2. dumps the live database (pg_dump -Fc, in a postgres:16-alpine container) from DATABASE_URL in
#      /srv/smartfleet/.env.prod, without Prisma's schema=public, which pg_dump refuses;
#   3. encrypts the stream (openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt) and streams it to
#      s3://<ops bucket>/backups/smartfleet_prod-<UTC time>.dump.enc. The ops bucket is
#      smartfleet-ops-<account id>-<AWS_REGION>-an (the account regional namespace, NEW_ACCOUNT_SETUP.md
#      Step 8), worked out with aws sts get-caller-identity; OPS_BUCKET in deploy.env overrides it;
#   4. only when every step succeeded, puts <that name>.sha256 next to it. A dump without its .sha256
#      is incomplete: never restore from it.
# Nothing unencrypted is written to disk (the pg_dump container runs with --log-driver none, so Docker
# keeps no log copy of the dump). The server role may only write under backups/ in the ops
# bucket (iam/server-offsite-dump-policy.json): it can't list, read or delete what is there, but it could
# overwrite a dump of the same name. The bucket keeps overwritten versions 30 days only and drops
# unfinished uploads after 7 (its lifecycle rule), so the lead's weekly download is the copy a break-in on
# the server can't reach (iam/README.md).
# The log is in the journal: journalctl -u sf-offsite-dump
#
# Install (as root on the server; the units are in systemd/ next to this script):
#   dnf install -y openssl     # bootstrap.sh installs it; a server set up before that may lack it
#   install -m 0755 /srv/smartfleet/src/infrastructure/aws/offsite-dump.sh /usr/local/sbin/sf-offsite-dump
#   install -m 0644 /srv/smartfleet/src/infrastructure/aws/systemd/sf-offsite-dump.service \
#     /srv/smartfleet/src/infrastructure/aws/systemd/sf-offsite-dump.timer /etc/systemd/system/
#   systemctl daemon-reload && systemctl enable --now sf-offsite-dump.timer
#
# Restore: on the lead's PC with Docker (Git Bash: run `export MSYS_NO_PATHCONV=1` first), never on the
# server. Download the .dump.enc and its .sha256 from the ops bucket, then:
#   sha256sum -c smartfleet_prod-<time>.dump.enc.sha256
#   read -rs PASS && export PASS        # type the backup passphrase (vault 1); nothing is shown
#   openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:PASS \
#     -in smartfleet_prod-<time>.dump.enc -out smartfleet_prod.dump; unset PASS
#   # PostGIS, not plain postgres: the dump creates the postgis extension. Match RDS's PostGIS version.
#   docker run -d --name sf-restore --network none -e POSTGRES_PASSWORD=restore postgis/postgis:16-3.4
#   docker cp smartfleet_prod.dump sf-restore:/tmp/smartfleet_prod.dump
#   # -h 127.0.0.1: the image's first-start server (socket only) restarts once before it is really up.
#   docker exec sf-restore sh -c 'until pg_isready -h 127.0.0.1 -U postgres -q; do sleep 1; done; createdb -U postgres smartfleet_restore'
#   docker exec sf-restore pg_restore --no-owner --no-acl -U postgres -d smartfleet_restore /tmp/smartfleet_prod.dump
#   # check it (counts, balances, the money check), then delete everything with client data in it:
#   docker rm -f sf-restore; rm smartfleet_prod.dump
set -euo pipefail

# The server's folder. Only a test changes it.
BASE="${SMARTFLEET_BASE:-/srv/smartfleet}"
DEPLOY_CONF="$BASE/deploy.env"
ENV_FILE="$BASE/.env.prod"
PASSPHRASE_PARAMETER=/smartfleet/backup/PASSPHRASE
# The pg_dump of the database's major version (RDS PostgreSQL 16).
DUMP_IMAGE=postgres:16-alpine

say() { echo "sf-offsite-dump: $*"; }
refuse() { say "REFUSED: $*"; exit 1; }

for tool in aws docker openssl sha256sum mkfifo; do
  command -v "$tool" >/dev/null || refuse "$tool is not installed (openssl: dnf install -y openssl)"
done

[ -r "$DEPLOY_CONF" ] || refuse "$DEPLOY_CONF is missing"
set -a
# shellcheck disable=SC1090
. "$DEPLOY_CONF"
set +a
AWS_REGION="${AWS_REGION:-ap-southeast-1}"
case "$AWS_REGION" in
  '' | *[!a-z0-9-]*) refuse "AWS_REGION in $DEPLOY_CONF is not a region name" ;;
esac
# OPS_BUCKET is optional: without it the name is worked out below, after the local checks.
case "${OPS_BUCKET:-}" in
  '') ;;
  *REPLACE* | *[!a-z0-9.-]*) refuse "OPS_BUCKET in $DEPLOY_CONF is not a bucket name: delete the line (the name is worked out) or give the ops bucket's full name" ;;
esac

# DATABASE_URL as the API reads it (the last such line wins in a Docker env file), without
# schema=public: libpq refuses parameters it doesn't know. sslmode=require stays (RDS needs TLS).
[ -r "$ENV_FILE" ] || refuse "$ENV_FILE is missing"
db_url=$(sed -n 's/^DATABASE_URL=//p' "$ENV_FILE" | tail -n 1 | tr -d '\r')
db_url=$(sed -E 's/([?&])schema=[^&]*&?/\1/; s/[?&]$//' <<<"$db_url")
case "$db_url" in
  '' | *REPLACE*) refuse "DATABASE_URL in $ENV_FILE is not filled in" ;;
  postgresql://*/smartfleet_prod | postgresql://*/smartfleet_prod\?*) ;;
  *) refuse "DATABASE_URL in $ENV_FILE doesn't name the live database smartfleet_prod" ;;
esac

# The ops bucket in the account regional namespace. get-caller-identity needs no permission.
if [ -z "${OPS_BUCKET:-}" ]; then
  account=$(aws sts get-caller-identity --region "$AWS_REGION" --query Account --output text) ||
    refuse "could not read the account id (aws sts get-caller-identity); or set OPS_BUCKET in $DEPLOY_CONF"
  [[ "$account" =~ ^[0-9]{12}$ ]] || refuse "aws sts get-caller-identity gave no account id; or set OPS_BUCKET in $DEPLOY_CONF"
  OPS_BUCKET="smartfleet-ops-$account-$AWS_REGION-an"
fi

passphrase=$(aws ssm get-parameter --region "$AWS_REGION" --name "$PASSPHRASE_PARAMETER" --with-decryption \
  --query Parameter.Value --output text) || refuse "could not read $PASSPHRASE_PARAMETER from Parameter Store"
[ "${#passphrase}" -ge 32 ] || refuse "$PASSPHRASE_PARAMETER is shorter than 32 characters"

# After a pause the server boots before the database: the function that makes the database follow the server
# (infrastructure/aws/db-follows-server) starts it when the server starts, and RDS takes 5-15 minutes, sometimes
# longer. This timer's catch-up run comes about a minute after boot, so wait (up to an hour by default) until the
# database accepts connections. The address reaches pg_isready through its environment, as for pg_dump below.
DB_WAIT_TRIES=${SF_DB_WAIT_TRIES:-60}
DB_WAIT_SECONDS=${SF_DB_WAIT_SECONDS:-60}
try=1
until PGREADY_URL="$db_url" docker run --rm --log-driver none -e PGREADY_URL "$DUMP_IMAGE" \
    sh -c 'exec pg_isready -q -t 10 -d "$PGREADY_URL"'; do
  [ "$try" -lt "$DB_WAIT_TRIES" ] || refuse "the database did not accept connections after $DB_WAIT_TRIES tries; nothing was dumped"
  say "the database is not up yet (try $try of $DB_WAIT_TRIES); waiting ${DB_WAIT_SECONDS}s"
  sleep "$DB_WAIT_SECONDS"
  try=$((try + 1))
done

NAME="smartfleet_prod-$(date -u +%Y%m%dT%H%M%SZ).dump.enc"
DEST="s3://$OPS_BUCKET/backups/$NAME"
WORK=$(mktemp -d)
cleanup() {
  if [ -n "${sum_pid:-}" ]; then kill "$sum_pid" 2>/dev/null || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

# The checksum of exactly the bytes that went to S3: tee copies the stream into a pipe that sha256sum
# reads in the background.
mkfifo "$WORK/stream"
sha256sum < "$WORK/stream" > "$WORK/sum" &
sum_pid=$!

say "dumping smartfleet_prod, encrypting and streaming it to $DEST"
# The database address and the passphrase reach their one program as environment variables, so they
# never appear in a process list. Any failed step fails the whole pipeline (pipefail).
# --log-driver none: Docker also copies a container's output to its log file under /var/lib/docker
# (json-file, the daemon's default), even while it streams to us. Here that output is the dump itself.
PGDUMP_URL="$db_url" docker run --rm --log-driver none -e PGDUMP_URL "$DUMP_IMAGE" \
    sh -c 'exec pg_dump --format=custom --compress=6 --dbname="$PGDUMP_URL"' \
  | PASS="$passphrase" openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:PASS \
  | tee "$WORK/stream" \
  | aws s3 cp - "$DEST" --region "$AWS_REGION" --only-show-errors
unset passphrase
wait "$sum_pid"
sum_pid=
sum=$(cut -d' ' -f1 "$WORK/sum")
case "$sum" in
  [0-9a-f][0-9a-f][0-9a-f][0-9a-f]*) ;;
  *) refuse "no checksum for the stream; $DEST is incomplete" ;;
esac

printf '%s  %s\n' "$sum" "$NAME" | aws s3 cp - "$DEST.sha256" --region "$AWS_REGION" --only-show-errors
say "done: $DEST and $DEST.sha256 (sha256 $sum)"
