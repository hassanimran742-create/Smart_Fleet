#!/bin/bash
# Checks the public site on the bare domain before it goes live: the repo's Caddyfile serves
# infrastructure/aws/site in a local Caddy container, and curl (inside the same container) asks for
#   /            the company page (200, not a redirect);
#   /app         a 308 to /app/;
#   /app/        the download page, no-cache;
#   /app/x.apk   the APK content type, no-cache;
# with HSTS on each. Run it on any PC with Docker (Git Bash on Windows works):
#   bash infrastructure/aws/check-caddy-site.sh
#
# Nothing leaves the PC: the container runs with --network none, and Caddy's own local CA signs the
# certificates (local_certs, added to a copy of the Caddyfile; Let's Encrypt is never asked).
# Caddy's file server already knows the .apk type by itself, so the APK rule of the Caddyfile is also
# checked in Caddy's own reading of it (caddy adapt): the @apk matcher sets the type before file_server.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
# The image docker-compose.aws.yml runs.
IMAGE=${CADDY_IMAGE:-caddy:2.11-alpine}
NAME="sf-caddy-site-check-$$"
WORK=$(mktemp -d)
# Git Bash: give docker the container paths as they are.
export MSYS_NO_PATHCONV=1

cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

fails=0
pass() { echo "ok   $*"; }
fail() { echo "FAIL $*"; fails=$((fails + 1)); }

# The site as the server holds it: the pages from the repo, plus an APK put there by hand.
mkdir -p "$WORK/srv/site/apex" "$WORK/etc/caddy"
cp -R "$HERE/site/." "$WORK/srv/site/apex/"
printf 'not a real apk\n' > "$WORK/srv/site/apex/app/test.apk"
tr -d '\r' < "$HERE/Caddyfile" > "$WORK/etc/caddy/Caddyfile.repo"
# The same Caddyfile with the local CA: the global options block is its first line.
if [ "$(head -n 1 "$WORK/etc/caddy/Caddyfile.repo")" != "{" ]; then
  echo "FAIL the Caddyfile doesn't start with its global options block"
  exit 1
fi
awk 'NR == 1 { print; print "\tlocal_certs"; print "\tskip_install_trust"; next } { print }' \
  "$WORK/etc/caddy/Caddyfile.repo" > "$WORK/etc/caddy/Caddyfile"

docker create --name "$NAME" --network none -e ACME_EMAIL=check@example.com "$IMAGE" \
  caddy run --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
tar -C "$WORK" -cf - etc srv | docker cp - "$NAME:/"

if docker start "$NAME" >/dev/null && docker exec "$NAME" caddy validate --config /etc/caddy/Caddyfile.repo --adapter caddyfile >/dev/null 2>&1; then
  pass "the repo's Caddyfile is valid ($IMAGE)"
else
  fail "the repo's Caddyfile is not valid:"
  docker exec "$NAME" caddy validate --config /etc/caddy/Caddyfile.repo --adapter caddyfile 2>&1 | tail -n 5 || true
fi

# The bare domain's routes as Caddy reads them: the APK type is set for any path ending in .apk.
APK_RULE='{"handle":[{"handler":"headers","response":{"set":{"Content-Type":["application/vnd.android.package-archive"]}}}],"match":[{"path":["*.apk"]}]}'
if grep -qF "$APK_RULE" <<<"$(docker exec "$NAME" caddy adapt --config /etc/caddy/Caddyfile.repo --adapter caddyfile 2>/dev/null)"; then
  pass "the Caddyfile sets the APK type for every *.apk path (caddy adapt)"
else
  fail "caddy adapt shows no route that sets the APK type for *.apk"
fi

# One request from inside the container to the bare domain, on Caddy's TLS port.
ask() {
  docker exec "$NAME" curl -sk --max-time 5 --resolve smartfleetpk.com:443:127.0.0.1 "$@"
}

ready=no
for _ in $(seq 1 30); do
  if ask -o /dev/null "https://smartfleetpk.com/" 2>/dev/null; then ready=yes; break; fi
  sleep 1
done
if [ "$ready" != yes ]; then
  fail "Caddy didn't answer on https://smartfleetpk.com/ within 30 s; its log:"
  docker logs --tail 20 "$NAME" 2>&1 || true
  exit 1
fi

# status, content type, Location, Cache-Control, HSTS of one path
probe() {
  local headers
  headers=$(ask -D - -o /dev/null "https://smartfleetpk.com$1" | tr -d '\r')
  printf '%s|%s|%s|%s|%s\n' \
    "$(sed -n '1s/^HTTP\/[0-9.]* \([0-9]*\).*/\1/p' <<<"$headers")" \
    "$(sed -n 's/^[Cc]ontent-[Tt]ype: //p' <<<"$headers" | head -n 1)" \
    "$(sed -n 's/^[Ll]ocation: //p' <<<"$headers" | head -n 1)" \
    "$(sed -n 's/^[Cc]ache-[Cc]ontrol: //p' <<<"$headers" | head -n 1)" \
    "$(sed -n 's/^[Ss]trict-[Tt]ransport-[Ss]ecurity: //p' <<<"$headers" | head -n 1)"
}

IFS='|' read -r code type location cache hsts < <(probe /)
body=$(ask "https://smartfleetpk.com/")
if [ "$code" = 200 ] && [[ "$type" == text/html* ]] && grep -q 'hello@smartfleetpk.com' <<<"$body" && grep -q 'href="/app/"' <<<"$body"; then
  pass "/ is the company page (200 $type, the contact email and the link to /app/)"
else
  fail "/ gave $code $type ${location:+-> $location} (want 200 with the company page)"
fi
if [ -n "$hsts" ]; then pass "/ sends HSTS ($hsts)"; else fail "/ sends no Strict-Transport-Security"; fi

IFS='|' read -r code type location cache hsts < <(probe /app)
if [ "$code" = 308 ] && [ "$location" = /app/ ]; then pass "/app redirects to /app/ (308)"; else fail "/app gave $code -> ${location:-nothing} (want 308 -> /app/)"; fi

IFS='|' read -r code type location cache hsts < <(probe /app/)
body=$(ask "https://smartfleetpk.com/app/")
if [ "$code" = 200 ] && grep -q 'href="/app/shop.apk"' <<<"$body" && grep -q 'href="/app/driver.apk"' <<<"$body"; then
  pass "/app/ is the download page (200, links to shop.apk and driver.apk)"
else
  fail "/app/ gave $code (want 200 with the download page)"
fi
if [ "$cache" = no-cache ]; then pass "/app/ is no-cache"; else fail "/app/ Cache-Control is '${cache}' (want no-cache)"; fi

IFS='|' read -r code type location cache hsts < <(probe /app/test.apk)
if [ "$code" = 200 ] && [ "$type" = application/vnd.android.package-archive ]; then
  pass "/app/test.apk is application/vnd.android.package-archive"
else
  fail "/app/test.apk gave $code '$type' (want 200 application/vnd.android.package-archive)"
fi
if [ "$cache" = no-cache ]; then pass "/app/test.apk is no-cache"; else fail "/app/test.apk Cache-Control is '${cache}' (want no-cache)"; fi
if [ "$(ask "https://smartfleetpk.com/app/test.apk")" = "not a real apk" ]; then pass "/app/test.apk serves the file"; else fail "/app/test.apk didn't serve the file"; fi

IFS='|' read -r code type location cache hsts < <(probe /app/missing.apk)
if [ "$code" = 404 ]; then pass "a missing APK is 404"; else fail "/app/missing.apk gave $code (want 404)"; fi

if [ "$fails" -gt 0 ]; then
  echo "$fails check(s) failed"
  exit 1
fi
echo "all checks passed"
