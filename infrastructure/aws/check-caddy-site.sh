#!/bin/bash
# Checks the repo's Caddyfile before it goes live. A local Caddy container serves infrastructure/aws/site
# (as it is in the repo: deploy.sh fills in the company page's help number only on the server), a stand-in
# office website and a stand-in live API, and curl (inside the same container) asks:
#   https://smartfleetpk.com
#     /            the company page (200, not a redirect, no old email), no-cache; /index.html no-cache too;
#     /app         a 308 to /app/;
#     /app/        the download page, no-cache;
#     /app/x.apk   the APK content type, no-cache; a missing APK is 404;
#     with HSTS on each, and on / and /app/ the bare domain's strict Content-Security-Policy (exactly the
#     one its header snippet declares, which must deny everything by default, framing, <base> and form
#     posts, and allow each inline script of the pages by its sha256 only), a Permissions-Policy and no
#     Server header;
#   https://admin.smartfleetpk.com
#     a file under /assets/ that is there is kept a year (immutable); a missing one is 404 and no-store;
#     an app route such as /orders is the app page, no-cache;
#   https://api.smartfleetpk.com (the stand-in API sends X-Powered-By, and Server like any Caddy)
#     the API's answer without Server, X-Powered-By or Via, with the API hosts' security headers;
#   https://staging.smartfleetpk.com (no API behind it, so Caddy's own 502);
#   http://<each of the five names>/   a 308 to the same address on https://; http://<an IP>/health 200;
# and Caddy's own errors (404, 405, 502) carry the same security headers as the site's other answers,
# never a Server header anywhere, and keep their empty body. Run it on any PC with Docker and openssl
# (Git Bash on Windows has both):
#   bash infrastructure/aws/check-caddy-site.sh
#
# Nothing leaves the PC: the container runs with --network none (no port is published), and Caddy's own
# local CA signs the certificates (local_certs, added to a copy of the Caddyfile; Let's Encrypt is never
# asked). That copy also sends api.'s requests to the stand-in API on the container's own port 3001;
# caddy validate checks the repo's Caddyfile as it is.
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

# The sites as the server holds them: the pages from the repo, plus an APK put there by hand; an office
# website build (its app page and one hashed file).
mkdir -p "$WORK/srv/site/apex" "$WORK/srv/site/admin/current/assets" "$WORK/srv/site/admin-staging/current/assets" "$WORK/etc/caddy"
cp -R "$HERE/site/." "$WORK/srv/site/apex/"
printf 'not a real apk\n' > "$WORK/srv/site/apex/app/test.apk"
for office in admin admin-staging; do
  printf '<!doctype html><title>office app page</title>\n' > "$WORK/srv/site/$office/current/index.html"
  printf 'console.log("office");\n' > "$WORK/srv/site/$office/current/assets/index-0a1b2c3d.js"
done
tr -d '\r' < "$HERE/Caddyfile" > "$WORK/etc/caddy/Caddyfile.repo"
# The same Caddyfile with the local CA (the global options block is its first line), and the live API's
# address replaced by the stand-in's.
if [ "$(head -n 1 "$WORK/etc/caddy/Caddyfile.repo")" != "{" ]; then
  echo "FAIL the Caddyfile doesn't start with its global options block"
  exit 1
fi
awk 'NR == 1 { print; print "\tlocal_certs"; print "\tskip_install_trust"; next }
  $0 == "\treverse_proxy api-prod:3001 {" { print "\treverse_proxy 127.0.0.1:3001 {"; next }
  { print }' "$WORK/etc/caddy/Caddyfile.repo" > "$WORK/etc/caddy/Caddyfile"
if ! grep -qxF $'\treverse_proxy 127.0.0.1:3001 {' "$WORK/etc/caddy/Caddyfile"; then
  echo "FAIL the Caddyfile has no '	reverse_proxy api-prod:3001 {' line to point at the stand-in API"
  exit 1
fi
# The stand-in API: it sends X-Powered-By, as Express did, and Server, as every Caddy answer does.
cat >> "$WORK/etc/caddy/Caddyfile" <<'STANDIN'

http://:3001 {
	header X-Powered-By Express
	respond /api/v1/health `{"status":"ok"}` 200
	respond "not found" 404
}
STANDIN

docker create --name "$NAME" --network none -e ACME_EMAIL=check@example.com "$IMAGE" \
  caddy run --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
tar -C "$WORK" -cf - etc srv | docker cp - "$NAME:/"

if docker start "$NAME" >/dev/null && docker exec "$NAME" caddy validate --config /etc/caddy/Caddyfile.repo --adapter caddyfile >/dev/null 2>&1; then
  pass "the repo's Caddyfile is valid ($IMAGE)"
else
  fail "the repo's Caddyfile is not valid:"
  docker exec "$NAME" caddy validate --config /etc/caddy/Caddyfile.repo --adapter caddyfile 2>&1 | tail -n 5 || true
fi

# The policy the public site's header snippet declares (the office sites send their own, looser one).
APEX_CSP=$(awk '$0 == "(public_site_headers) {" { inside = 1; next }
  inside && $0 == "}" { exit }
  inside && $1 == "Content-Security-Policy" { line = $0; sub(/^[^"]*"/, "", line); sub(/"[[:space:]]*$/, "", line); print line; exit }' \
  "$WORK/etc/caddy/Caddyfile.repo")
if [ -n "$APEX_CSP" ]; then
  pass "the public site's headers (public_site_headers) declare a Content-Security-Policy"
  for directive in "default-src 'none'" "base-uri 'none'" "form-action 'none'" "frame-ancestors 'none'"; do
    case "; $APEX_CSP;" in
      *"; $directive;"*) pass "the policy has $directive" ;;
      *) fail "the policy lacks $directive: $APEX_CSP" ;;
    esac
  done
  case "$APEX_CSP" in
    *unsafe-eval* | *"script-src 'unsafe-inline'"* | *"script-src *"*) fail "the policy lets scripts in: $APEX_CSP" ;;
  esac
else
  fail "the public site's headers (public_site_headers) declare no Content-Security-Policy"
fi

# Each page's scripts: one inline line each (<script>…</script>, no src), allowed by its own sha256. A
# line break or any other change in a script changes its hash, and the browser then refuses to run it.
for page in index.html app/index.html; do
  html=$(tr -d '\r' < "$HERE/site/$page")
  tags=$( (grep -o '<script' <<<"$html" || true) | wc -l | tr -d ' ')
  inline=$(sed -n 's/.*<script>\([^<]*\)<\/script>.*/\1/p' <<<"$html")
  lines=$(grep -c . <<<"$inline" || true)
  if [ "$tags" != "$lines" ]; then
    fail "$page has $tags script tag(s), but $lines one-line inline script(s)"
    continue
  fi
  while IFS= read -r script; do
    [ -n "$script" ] || continue
    if ! command -v openssl >/dev/null; then fail "openssl is needed to check the script hashes"; break; fi
    hash=$(printf '%s' "$script" | openssl dgst -sha256 -binary | openssl base64 -A)
    case "$APEX_CSP" in
      *"'sha256-$hash'"*) pass "$page: its inline script runs by its sha256 (sha256-$hash)" ;;
      *) fail "$page: its inline script (sha256-$hash) is not in the policy" ;;
    esac
  done <<<"$inline"
done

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

# status, content type, Location, Cache-Control, HSTS, CSP, Permissions-Policy and Server of one path
probe() {
  local headers
  headers=$(ask -D - -o /dev/null "https://smartfleetpk.com$1" | tr -d '\r')
  printf '%s|%s|%s|%s|%s|%s|%s|%s\n' \
    "$(sed -n '1s/^HTTP\/[0-9.]* \([0-9]*\).*/\1/p' <<<"$headers")" \
    "$(sed -n 's/^[Cc]ontent-[Tt]ype: //p' <<<"$headers" | head -n 1)" \
    "$(sed -n 's/^[Ll]ocation: //p' <<<"$headers" | head -n 1)" \
    "$(sed -n 's/^[Cc]ache-[Cc]ontrol: //p' <<<"$headers" | head -n 1)" \
    "$(sed -n 's/^[Ss]trict-[Tt]ransport-[Ss]ecurity: //p' <<<"$headers" | head -n 1)" \
    "$(sed -n 's/^[Cc]ontent-[Ss]ecurity-[Pp]olicy: //p' <<<"$headers" | head -n 1)" \
    "$(sed -n 's/^[Pp]ermissions-[Pp]olicy: //p' <<<"$headers" | head -n 1)" \
    "$(sed -n 's/^[Ss]erver: //p' <<<"$headers" | head -n 1)"
}

# The policy, Permissions-Policy and no Server header on a page.
page_headers() {
  local page=$1 csp=$2 perms=$3 server=$4
  if [ -n "$APEX_CSP" ] && [ "$csp" = "$APEX_CSP" ]; then
    pass "$page sends the strict Content-Security-Policy"
  else
    fail "$page Content-Security-Policy is '${csp}' (want '${APEX_CSP}')"
  fi
  if [ -n "$perms" ]; then pass "$page sends Permissions-Policy ($perms)"; else fail "$page sends no Permissions-Policy"; fi
  if [ -z "$server" ]; then pass "$page sends no Server header"; else fail "$page sends Server: $server"; fi
}

# Any site: the status line and headers of one answer (CR removed). $1 is the URL, the rest extra curl
# arguments (-X POST). The name in the URL resolves to the container itself.
answer() {
  local url=$1 host port
  shift
  host=${url#*://}
  host=${host%%/*}
  case "$url" in https://*) port=443 ;; *) port=80 ;; esac
  docker exec "$NAME" curl -sk --max-time 5 --resolve "$host:$port:127.0.0.1" -D - -o /dev/null "$@" "$url" | tr -d '\r'
}
# The body of one answer.
body_of() {
  local url=$1 host port
  shift
  host=${url#*://}
  host=${host%%/*}
  case "$url" in https://*) port=443 ;; *) port=80 ;; esac
  docker exec "$NAME" curl -sk --max-time 5 --resolve "$host:$port:127.0.0.1" "$@" "$url"
}
status_of() { sed -n '1s/^HTTP\/[0-9.]* \([0-9]*\).*/\1/p' <<<"$1"; }
# One header's value (the first with that name, in any letter case).
value_of() {
  awk -v want="$2" 'NR > 1 { name = tolower(substr($0, 1, index($0, ":") - 1)); if (name == tolower(want)) { print substr($0, index($0, ":") + 2); exit } }' <<<"$1"
}
# The security headers of one answer, one "name: value" a line in a fixed order (empty when absent).
SECURITY_HEADERS=(strict-transport-security x-content-type-options x-frame-options referrer-policy permissions-policy content-security-policy)
security_of() {
  local name
  for name in "${SECURITY_HEADERS[@]}"; do printf '%s: %s\n' "$name" "$(value_of "$1" "$name")"; done
}
# The names among $2… that the answer $1 lacks.
lacks() {
  local headers=$1 name missing=""
  shift
  for name in "$@"; do [ -n "$(value_of "$headers" "$name")" ] || missing="$missing $name"; done
  printf '%s' "${missing# }"
}
# An error answer ($2, labelled $1) has the security headers of a normal answer of its site ($3), no
# Server header, and an empty body (Content-Length 0).
same_headers_as() {
  local label=$1 error=$2 normal=$3
  if [ "$(security_of "$error")" = "$(security_of "$normal")" ]; then
    pass "$label carries the same security headers as the site's other answers"
  else
    fail "$label security headers differ: $(security_of "$error" | tr '\n' ';') (want $(security_of "$normal" | tr '\n' ';'))"
  fi
  if [ -z "$(value_of "$error" server)" ]; then pass "$label sends no Server header"; else fail "$label sends Server: $(value_of "$error" server)"; fi
  if [ "$(value_of "$error" content-length)" = 0 ]; then pass "$label keeps its empty body"; else fail "$label body is $(value_of "$error" content-length) bytes (want 0)"; fi
}

IFS='|' read -r code type location cache hsts csp perms server < <(probe /)
body=$(ask "https://smartfleetpk.com/")
if [ "$code" = 200 ] && [[ "$type" == text/html* ]] && grep -q 'href="/app/"' <<<"$body" && ! grep -qE 'hello@|mailto:' <<<"$body"; then
  pass "/ is the company page (200 $type, the link to /app/, no old email)"
else
  fail "/ gave $code $type ${location:+-> $location} (want 200 with the company page, without the old email)"
fi
if [ -n "$hsts" ]; then pass "/ sends HSTS ($hsts)"; else fail "/ sends no Strict-Transport-Security"; fi
page_headers / "$csp" "$perms" "$server"
if [ "$cache" = no-cache ]; then pass "/ is no-cache"; else fail "/ Cache-Control is '${cache}' (want no-cache)"; fi
APEX_PAGE=$(answer "https://smartfleetpk.com/")

IFS='|' read -r code type location cache hsts csp perms server < <(probe /index.html)
if [ "$code" = 200 ] && [ "$cache" = no-cache ]; then pass "/index.html is the company page too, no-cache"; else fail "/index.html gave $code, Cache-Control '${cache}' (want 200, no-cache)"; fi

IFS='|' read -r code type location cache hsts csp perms server < <(probe /app)
if [ "$code" = 308 ] && [ "$location" = /app/ ]; then pass "/app redirects to /app/ (308)"; else fail "/app gave $code -> ${location:-nothing} (want 308 -> /app/)"; fi

IFS='|' read -r code type location cache hsts csp perms server < <(probe /app/)
body=$(ask "https://smartfleetpk.com/app/")
if [ "$code" = 200 ] && grep -q 'href="/app/shop.apk"' <<<"$body" && grep -q 'href="/app/driver.apk"' <<<"$body"; then
  pass "/app/ is the download page (200, links to shop.apk and driver.apk)"
else
  fail "/app/ gave $code (want 200 with the download page)"
fi
if [ "$cache" = no-cache ]; then pass "/app/ is no-cache"; else fail "/app/ Cache-Control is '${cache}' (want no-cache)"; fi
page_headers /app/ "$csp" "$perms" "$server"

IFS='|' read -r code type location cache hsts csp perms server < <(probe /app/test.apk)
if [ "$code" = 200 ] && [ "$type" = application/vnd.android.package-archive ]; then
  pass "/app/test.apk is application/vnd.android.package-archive"
else
  fail "/app/test.apk gave $code '$type' (want 200 application/vnd.android.package-archive)"
fi
if [ "$cache" = no-cache ]; then pass "/app/test.apk is no-cache"; else fail "/app/test.apk Cache-Control is '${cache}' (want no-cache)"; fi
if [ "$(ask "https://smartfleetpk.com/app/test.apk")" = "not a real apk" ]; then pass "/app/test.apk serves the file"; else fail "/app/test.apk didn't serve the file"; fi

IFS='|' read -r code type location cache hsts csp perms server < <(probe /app/missing.apk)
if [ "$code" = 404 ]; then pass "a missing APK is 404"; else fail "/app/missing.apk gave $code (want 404)"; fi

# Caddy's own errors on the bare domain: a missing page (404), a missing APK, and a POST (405).
if [ -z "$(lacks "$APEX_PAGE" "${SECURITY_HEADERS[@]}")" ]; then
  pass "/ sends every security header (${SECURITY_HEADERS[*]})"
else
  fail "/ lacks: $(lacks "$APEX_PAGE" "${SECURITY_HEADERS[@]}")"
fi
for request in "/missing" "/app/missing.apk" "POST /"; do
  case "$request" in
    "POST "*) error=$(answer "https://smartfleetpk.com${request#POST }" -X POST) ;;
    *) error=$(answer "https://smartfleetpk.com$request") ;;
  esac
  want=404
  case "$request" in "POST "*) want=405 ;; esac
  if [ "$(status_of "$error")" = "$want" ]; then pass "smartfleetpk.com $request is $want"; else fail "smartfleetpk.com $request gave $(status_of "$error") (want $want)"; fi
  same_headers_as "smartfleetpk.com $request ($want)" "$error" "$APEX_PAGE"
done

# The office website: hashed files are kept a year only when they are there; errors are never kept.
OFFICE_PAGE=$(answer "https://admin.smartfleetpk.com/orders")
if [ "$(status_of "$OFFICE_PAGE")" = 200 ] && [ "$(body_of "https://admin.smartfleetpk.com/orders")" = "<!doctype html><title>office app page</title>" ]; then
  pass "admin. /orders is the app page (200)"
else
  fail "admin. /orders gave $(status_of "$OFFICE_PAGE") (want 200 with the app page)"
fi
if [ "$(value_of "$OFFICE_PAGE" cache-control)" = no-cache ]; then pass "admin. /orders is no-cache"; else fail "admin. /orders Cache-Control is '$(value_of "$OFFICE_PAGE" cache-control)' (want no-cache)"; fi
if [ -z "$(lacks "$OFFICE_PAGE" "${SECURITY_HEADERS[@]}")" ] && [ -z "$(value_of "$OFFICE_PAGE" server)" ]; then
  pass "admin. /orders sends every security header and no Server header"
else
  fail "admin. /orders lacks: $(lacks "$OFFICE_PAGE" "${SECURITY_HEADERS[@]}") (Server: $(value_of "$OFFICE_PAGE" server))"
fi
asset=$(answer "https://admin.smartfleetpk.com/assets/index-0a1b2c3d.js")
if [ "$(status_of "$asset")" = 200 ] && [ "$(value_of "$asset" cache-control)" = "public, max-age=31536000, immutable" ]; then
  pass "admin. /assets/index-0a1b2c3d.js (there) is kept a year: public, max-age=31536000, immutable"
else
  fail "admin. /assets/index-0a1b2c3d.js gave $(status_of "$asset"), Cache-Control '$(value_of "$asset" cache-control)' (want 200, immutable)"
fi
for missing in /assets/index-ffffffff.js /assets/; do
  error=$(answer "https://admin.smartfleetpk.com$missing")
  if [ "$(status_of "$error")" = 404 ] && [ "$(value_of "$error" cache-control)" = no-store ]; then
    pass "admin. $missing (not a file there) is 404, no-store"
  else
    fail "admin. $missing gave $(status_of "$error"), Cache-Control '$(value_of "$error" cache-control)' (want 404, no-store)"
  fi
  same_headers_as "admin. $missing (404)" "$error" "$OFFICE_PAGE"
done
error=$(answer "https://admin-staging.smartfleetpk.com/assets/index-ffffffff.js")
if [ "$(status_of "$error")" = 404 ] && [ "$(value_of "$error" cache-control)" = no-store ] && [ -z "$(value_of "$error" server)" ] && [ -z "$(lacks "$error" "${SECURITY_HEADERS[@]}")" ]; then
  pass "admin-staging. a missing file is 404, no-store, with every security header and no Server header"
else
  fail "admin-staging. a missing file gave $(status_of "$error"), Cache-Control '$(value_of "$error" cache-control)', lacks '$(lacks "$error" "${SECURITY_HEADERS[@]}")', Server '$(value_of "$error" server)'"
fi

# The API hosts: the API's answers lose Server, X-Powered-By and Via; Caddy's 502 (nothing behind
# staging.) has the same security headers; the link page's path keeps only HSTS (it sends its own).
API_HEADERS=(strict-transport-security x-content-type-options x-frame-options referrer-policy)
api=$(answer "https://api.smartfleetpk.com/api/v1/health")
if [ "$(status_of "$api")" = 200 ] && [ "$(body_of "https://api.smartfleetpk.com/api/v1/health")" = '{"status":"ok"}' ]; then
  pass "api. /api/v1/health is the API's answer (200)"
else
  fail "api. /api/v1/health gave $(status_of "$api") (want 200 from the stand-in API)"
fi
for name in server x-powered-by via; do
  if [ -z "$(value_of "$api" "$name")" ]; then pass "api. sends no $name header"; else fail "api. sends $name: $(value_of "$api" "$name")"; fi
done
if [ -z "$(lacks "$api" "${API_HEADERS[@]}")" ]; then pass "api. sends ${API_HEADERS[*]}"; else fail "api. lacks: $(lacks "$api" "${API_HEADERS[@]}")"; fi
error=$(answer "https://staging.smartfleetpk.com/api/v1/health")
if [ "$(status_of "$error")" = 502 ]; then pass "staging. with no API behind it is 502"; else fail "staging. /api/v1/health gave $(status_of "$error") (want 502)"; fi
same_headers_as "staging. /api/v1/health (502)" "$error" "$api"
error=$(answer "https://staging.smartfleetpk.com/c/abc123")
if [ "$(status_of "$error")" = 502 ] && [ -n "$(value_of "$error" strict-transport-security)" ] && [ -z "$(value_of "$error" x-frame-options)" ] && [ -z "$(value_of "$error" server)" ]; then
  pass "staging. /c/… (502) sends HSTS and no Server header, and leaves the rest to the link page"
else
  fail "staging. /c/… gave $(status_of "$error"): HSTS '$(value_of "$error" strict-transport-security)', X-Frame-Options '$(value_of "$error" x-frame-options)', Server '$(value_of "$error" server)'"
fi

# Plain http://: each name goes to https://, without a Server header; any other name or IP gets the
# catch-all (/health 200).
for host in api.smartfleetpk.com staging.smartfleetpk.com admin.smartfleetpk.com admin-staging.smartfleetpk.com smartfleetpk.com; do
  redirect=$(answer "http://$host/x?y=1")
  if [ "$(status_of "$redirect")" = 308 ] && [ "$(value_of "$redirect" location)" = "https://$host/x?y=1" ] && [ -z "$(value_of "$redirect" server)" ]; then
    pass "http://$host/x?y=1 is a 308 to https://$host/x?y=1, no Server header"
  else
    fail "http://$host/x?y=1 gave $(status_of "$redirect") -> '$(value_of "$redirect" location)', Server '$(value_of "$redirect" server)'"
  fi
done
health=$(answer "http://127.0.0.1/health")
if [ "$(status_of "$health")" = 200 ] && [ -z "$(value_of "$health" server)" ]; then
  pass "http://<IP>/health is 200, no Server header"
else
  fail "http://<IP>/health gave $(status_of "$health"), Server '$(value_of "$health" server)'"
fi

if [ "$fails" -gt 0 ]; then
  echo "$fails check(s) failed"
  exit 1
fi
echo "all checks passed"
