#!/bin/bash
# Docker's stand-in for offsite-dump.sh: pg_dump records the address it got from its environment and
# writes a few bytes; it exits with $STUB_DOCKER_EXIT.
echo "docker $*" >> "$STUB_LOG"
printf '%s' "$PGDUMP_URL" > "$STUB_OUT/pgdump-url"
printf 'PGDMP fake custom-format dump'
exit "${STUB_DOCKER_EXIT:-0}"
