#!/bin/bash
# Docker's stand-in for offsite-dump.sh: pg_isready exits with $STUB_PGREADY_EXIT; pg_dump records the address it got from its environment and
# writes a few bytes; it exits with $STUB_DOCKER_EXIT.
echo "docker $*" >> "$STUB_LOG"
case "$*" in
  *pg_isready*) exit "${STUB_PGREADY_EXIT:-0}" ;;  # the wait for the database: answers, writes nothing
esac
printf '%s' "$PGDUMP_URL" > "$STUB_OUT/pgdump-url"
printf 'PGDMP fake custom-format dump'
exit "${STUB_DOCKER_EXIT:-0}"
