#!/bin/bash
# Smart Fleet: the hourly web check (sf-web-check.timer). It runs ON the server, as root. For each of
# the five public names it asks this server's own Caddy (127.0.0.1:443, the name as SNI, so neither DNS
# nor the outside network is involved):
#   - the certificate Caddy serves has 14 days or more left (openssl x509 -checkend 1209600);
#   - an HTTPS GET answers 200 (curl, which also checks the certificate chain and the name):
#       api.<DOMAIN> and staging.<DOMAIN>    /api/v1/health
#       admin.<DOMAIN> and admin-staging.<DOMAIN>    /
#       <DOMAIN>    /app/  (the Android download page)
#   - the company page, https://<DOMAIN>/, answers 200 and shows no placeholder ({{…}}: deploy.sh fills
#     in the office help number as it publishes the page) and not the old email address (hello@…, which
#     had no mailbox).
# Then it sends one number to CloudWatch with the server role: Smartfleet/Web WebCheckOK, 1 when every
# check passed, else 0 (CloudWatchAgentServerPolicy allows cloudwatch:PutMetricData). The alarm
# sf-web-check fires on Minimum < 1 over an hour and treats missing data as breaching, so a stopped
# timer or a server that is down alarms too.
# Why: Route 53's HTTPS health checks don't fail on an expired certificate, and Let's Encrypt no longer
# emails before one expires (it stopped on 4 June 2025).
# Its log: journalctl -u sf-web-check. By hand: systemctl start sf-web-check.service
#
# Install (as root on the server; the units are in systemd/ next to this script):
#   dnf install -y openssl     # bootstrap.sh installs it; a server set up before that may lack it
#   install -m 0755 /srv/smartfleet/src/infrastructure/aws/web-check.sh /usr/local/sbin/sf-web-check
#   install -m 0644 /srv/smartfleet/src/infrastructure/aws/systemd/sf-web-check.service \
#     /srv/smartfleet/src/infrastructure/aws/systemd/sf-web-check.timer /etc/systemd/system/
#   systemctl daemon-reload && systemctl enable --now sf-web-check.timer
set -euo pipefail

# The server's folder and Caddy's port. Only a test changes them.
BASE="${SMARTFLEET_BASE:-/srv/smartfleet}"
PORT="${WEB_CHECK_PORT:-443}"
DEPLOY_CONF="$BASE/deploy.env"
MIN_DAYS=14
NAMESPACE=Smartfleet/Web
METRIC=WebCheckOK

for tool in aws curl openssl timeout; do
  if ! command -v "$tool" >/dev/null; then
    echo "sf-web-check: $tool is not installed (openssl: dnf install -y openssl)"
    exit 1
  fi
done
if [ ! -r "$DEPLOY_CONF" ]; then
  echo "sf-web-check: $DEPLOY_CONF is missing"
  exit 1
fi
set -a
# shellcheck disable=SC1090
. "$DEPLOY_CONF"
set +a
AWS_REGION="${AWS_REGION:-ap-southeast-1}"
DOMAIN="${DOMAIN:-smartfleetpk.com}"

failures=0
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*"; failures=$((failures + 1)); }

# The certificate Caddy serves for a name, with the days it has left.
check_certificate() {
  local host=$1 pem end days
  pem=$(timeout 20 openssl s_client -connect "127.0.0.1:$PORT" -servername "$host" </dev/null 2>/dev/null \
    | openssl x509 2>/dev/null) || pem=
  if [ -z "$pem" ]; then
    bad "$host: no certificate (TLS handshake on 127.0.0.1:$PORT failed)"
    return
  fi
  end=$(openssl x509 -noout -enddate <<<"$pem" 2>/dev/null | cut -d= -f2)
  days=$(( ($(date -d "$end" +%s) - $(date +%s)) / 86400 ))
  if openssl x509 -noout -checkend $((MIN_DAYS * 86400)) <<<"$pem" >/dev/null 2>&1; then
    ok "$host: certificate has $days days left (until $end)"
  else
    bad "$host: certificate has $days days left (until $end), fewer than $MIN_DAYS: is Caddy renewing it? (sf-compose logs caddy)"
  fi
}

# One HTTPS GET through this server's Caddy; curl checks the chain and the name.
check_http() {
  local host=$1 path=$2 address=$1 code
  if [ "$PORT" != 443 ]; then address="$host:$PORT"; fi
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 --resolve "$host:$PORT:127.0.0.1" \
    "https://$address$path") || true
  if [ "$code" = 200 ]; then
    ok "$host$path: HTTP 200"
  else
    bad "$host$path: HTTP ${code:-000} (000: no answer or a certificate curl doesn't trust)"
  fi
}

# The company page as visitors see it: a placeholder left in it ({{…}}) or the old email is a failure.
check_company_page() {
  local host=$1 address=$1 body
  if [ "$PORT" != 443 ]; then address="$host:$PORT"; fi
  if ! body=$(curl -sf --max-time 20 --resolve "$host:$PORT:127.0.0.1" "https://$address/"); then
    bad "$host/: the company page didn't load (HTTP error, no answer or a certificate curl doesn't trust)"
    return
  fi
  case "$body" in
    *'{{'*) bad "$host/: the company page shows a placeholder ({{…}}): publish it again (deploy.sh prod <the live SHA> site)" ;;
    *'hello@'*) bad "$host/: the company page shows the old email address (hello@…)" ;;
    *) ok "$host/: the company page shows no placeholder and no old email" ;;
  esac
}

while read -r host path; do
  check_certificate "$host"
  check_http "$host" "$path"
done <<EOF
api.$DOMAIN /api/v1/health
staging.$DOMAIN /api/v1/health
admin.$DOMAIN /
admin-staging.$DOMAIN /
$DOMAIN /app/
EOF
check_company_page "$DOMAIN"

value=1
if [ "$failures" -gt 0 ]; then value=0; fi
aws cloudwatch put-metric-data --region "$AWS_REGION" --namespace "$NAMESPACE" \
  --metric-name "$METRIC" --value "$value" --unit Count
echo "sf-web-check: $NAMESPACE $METRIC=$value ($failures failed)"
[ "$value" = 1 ]
