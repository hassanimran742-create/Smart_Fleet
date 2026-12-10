#!/bin/bash
# Docker's stand-in for rollback.sh (launch-deploy-scripts.spec.ts). The images on the "server" are the
# lines of $STUB_IMAGES; an image's commit is its tag padded with zeros to 40 characters; compose records
# the image it recreates a service on, and the container's health reports that image's commit.
echo "docker $*" >> "$STUB_LOG"
sha_of() {
  local t="${1#smartfleet-api:}"
  printf '%s' "$t"
  printf '0%.0s' $(seq 1 $((40 - ${#t})))
}
last="${*: -1}"
case "$1 $2" in
  "image inspect")
    grep -qxF "$last" "$STUB_IMAGES" || exit 1
    if [ "$3" = --format ] && [ -z "${STUB_NO_SHA:-}" ]; then
      printf 'PATH=/usr/local/bin\nGIT_COMMIT_SHA=%s\n\n' "$(sha_of "$last")"
    fi ;;
  "image ls") cat "$STUB_IMAGES" ;;
  "compose -f")
    # config --images <service>
    if [ "$last" = api-prod ]; then echo "${IMAGE_PROD:-smartfleet-api:not-deployed}"; else echo "${IMAGE_STAGING:-smartfleet-api:not-deployed}"; fi
    echo redis:7-alpine ;;
  "compose --env-file")
    # --env-file <images.env> -f <file> up -d --no-deps --force-recreate <service>
    var=IMAGE_PROD
    if [ "$last" = api-staging ]; then var=IMAGE_STAGING; fi
    sed -n "s/^$var=//p" "$3" > "$STUB_OUT/running-$last" ;;
  "run --rm")
    case "$*" in
      *"--entrypoint test"*) exit 0 ;;
      *boot-preflight.js*) echo BOOT_PREFLIGHT_OK; exit "${STUB_PREFLIGHT_EXIT:-0}" ;;
    esac ;;
  "inspect --format")
    service=api-prod
    if [ "$last" = smartfleet-api-staging ]; then service=api-staging; fi
    cat "$STUB_OUT/running-$service" ;;
  "exec smartfleet-api-prod" | "exec smartfleet-api-staging")
    service=api-prod
    if [ "$2" = smartfleet-api-staging ]; then service=api-staging; fi
    printf '{"status":"ok","version":"%s"}' "$(sha_of "$(cat "$STUB_OUT/running-$service")")" ;;
  "logs --tail") ;;
  *) exit 9 ;;
esac
