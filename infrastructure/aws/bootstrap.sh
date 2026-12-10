#!/bin/bash
# Smart Fleet: first-boot setup of the EC2 server (Amazon Linux 2023; t4g Graviton or t3a x86).
# Paste the whole file into "User data" when you launch the server. It runs once, as root, on first
# boot. It is safe to run again by hand, as root: bash bootstrap.sh
#
# It installs Docker, the Compose plugin (pinned, checksum checked), git, Amazon Linux's own AWS CLI v2
# and the CloudWatch agent (memory, swap and disk metrics; the setup and deploy logs); makes a 2 GB swap
# file; creates /srv/smartfleet and its folders; and installs sf-compose. It starts no app.
# Log: /srv/smartfleet/bootstrap.log (and /var/log/cloud-init-output.log).
#
# It never reboots. Amazon Linux 2023 stays on the release it booted with, so patch it by hand once a
# month (infrastructure/aws/README.md, "Monthly OS updates").

set -euo pipefail

BASE=/srv/smartfleet
# Docker Compose: https://github.com/docker/compose/releases/tag/v5.8.1
# The sha256 sums come from that release's checksums.txt.
COMPOSE_VERSION=v5.8.1
COMPOSE_SHA256_aarch64=e169103deb35aa6633a78eca0a2a0658275d573dd689a33c839c71badfa00cce
COMPOSE_SHA256_x86_64=cf2713394ca63900da5d00e0be12045634cea93a504e1ab2f2ae24eed7f2d359
COMPOSE_PLUGIN=/usr/local/lib/docker/cli-plugins/docker-compose
SWAP_FILE=/swapfile
SWAP_MB=2048
AGENT_CONFIG=/opt/aws/amazon-cloudwatch-agent/etc/smartfleet-agent.json

mkdir -p "$BASE"
chmod 0750 "$BASE"
exec > >(tee -a "$BASE/bootstrap.log") 2>&1
echo "== smartfleet bootstrap started $(date -u +%Y-%m-%dT%H:%M:%SZ)"
set -x

# --- Packages. Amazon Linux 2023 ships curl-minimal: installing "curl" would clash with it.
# --releasever=latest: the newest Amazon Linux release, not only the one this image was made from.
dnf upgrade -y --releasever=latest
# openssl: offsite-dump.sh encrypts the weekly database copy, web-check.sh reads the certificates.
dnf install -y docker git jq tar gzip findutils util-linux awscli-2 amazon-cloudwatch-agent dnf-utils openssl

# --- Docker. Each long-running container sets its own log rotation (docker-compose.aws.yml).
systemctl enable --now docker

# --- The Compose plugin, for this server's CPU type: aarch64 on t4g, x86_64 on t3a.
ARCH=$(uname -m)
case "$ARCH" in
  aarch64) COMPOSE_SHA256=$COMPOSE_SHA256_aarch64 ;;
  x86_64) COMPOSE_SHA256=$COMPOSE_SHA256_x86_64 ;;
  *) echo "unsupported CPU type: $ARCH"; exit 1 ;;
esac
if [ "$(sha256sum "$COMPOSE_PLUGIN" 2>/dev/null | cut -d' ' -f1)" != "$COMPOSE_SHA256" ]; then
  curl -fsSL --retry 5 -o /tmp/docker-compose \
    "https://github.com/docker/compose/releases/download/$COMPOSE_VERSION/docker-compose-linux-$ARCH"
  echo "$COMPOSE_SHA256  /tmp/docker-compose" | sha256sum -c -
  install -D -m 0755 /tmp/docker-compose "$COMPOSE_PLUGIN"
  rm -f /tmp/docker-compose
fi
docker compose version

# --- 2 GB of swap: room for the image build next to the two running APIs.
# https://repost.aws/knowledge-center/ec2-memory-swap-file
if ! grep -qx "$SWAP_FILE" <<<"$(swapon --show=NAME --noheadings)"; then
  if [ ! -f "$SWAP_FILE" ]; then
    dd if=/dev/zero of="$SWAP_FILE" bs=1M count="$SWAP_MB" status=none
    chmod 0600 "$SWAP_FILE"
    mkswap "$SWAP_FILE"
  fi
  swapon "$SWAP_FILE"
fi
grep -q "^$SWAP_FILE " /etc/fstab || echo "$SWAP_FILE none swap defaults 0 0" >> /etc/fstab
cat > /etc/sysctl.d/90-smartfleet.conf <<'EOF'
# Swap only under memory pressure: the swap file is a safety net, not working memory.
vm.swappiness = 10
# Redis asks for this, so that its background saves can't fail when memory is low.
vm.overcommit_memory = 1
EOF
sysctl --system >/dev/null

# --- The Smart Fleet folders, and empty settings and env files (filled in by hand; see the README).
mkdir -p "$BASE/src" "$BASE/site/admin" "$BASE/site/admin-staging" "$BASE/site/apex/app" "$BASE/backups" "$BASE/pilot" "$BASE/logs"
# The APKs go in site/apex/app/ (Caddy serves site/apex); site/app is a link to it for steps that name it.
[ -e "$BASE/site/app" ] || [ -L "$BASE/site/app" ] || ln -s apex/app "$BASE/site/app"
for file in .env.prod .env.staging deploy.env; do
  [ -e "$BASE/$file" ] || install -m 0600 /dev/null "$BASE/$file"
done

# --- sf-compose: docker compose with the server settings and the images deploy.sh recorded.
# In /usr/local/sbin: a root login shell (sudo -i) has it on its PATH on Amazon Linux 2023 (/etc/profile),
# but not /usr/local/bin. The link keeps /usr/local/bin/sf-compose working too.
cat > /usr/local/sbin/sf-compose <<'EOF'
#!/bin/bash
# docker compose for Smart Fleet on this server, as root. It reads the server settings (deploy.env,
# for AWS_REGION) and the images deploy.sh recorded (images.env), as deploy.sh does.
# Examples: sf-compose ps | sf-compose logs -f api-prod | sf-compose up -d caddy
set -euo pipefail
cd /srv/smartfleet
touch images.env
set -a
. ./deploy.env
set +a
exec docker compose --env-file images.env -f docker-compose.aws.yml "$@"
EOF
chmod 0755 /usr/local/sbin/sf-compose
ln -sfn /usr/local/sbin/sf-compose /usr/local/bin/sf-compose

# --- The CloudWatch agent: memory, swap and disk metrics, and the setup and deploy logs (30 days).
# No /var/log/messages: Amazon Linux 2023 keeps system logs in journald.
# https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-Agent-Configuration-File-Details.html
# https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/start-CloudWatch-Agent-on-premise-SSM-onprem.html
mkdir -p "$(dirname "$AGENT_CONFIG")"
cat > "$AGENT_CONFIG" <<'JSON'
{
  "agent": { "metrics_collection_interval": 60, "run_as_user": "root" },
  "metrics": {
    "namespace": "Smartfleet/EC2",
    "append_dimensions": { "InstanceId": "${aws:InstanceId}" },
    "metrics_collected": {
      "mem": { "measurement": ["mem_used_percent"] },
      "swap": { "measurement": ["swap_used_percent"] },
      "disk": { "measurement": ["used_percent"], "resources": ["/"], "drop_device": true }
    }
  },
  "logs": {
    "logs_collected": {
      "files": {
        "collect_list": [
          {
            "file_path": "/var/log/cloud-init-output.log",
            "log_group_name": "/smartfleet/system",
            "log_stream_name": "{instance_id}/cloud-init",
            "retention_in_days": 30
          },
          {
            "file_path": "/srv/smartfleet/bootstrap.log",
            "log_group_name": "/smartfleet/system",
            "log_stream_name": "{instance_id}/bootstrap",
            "retention_in_days": 30
          },
          {
            "file_path": "/srv/smartfleet/logs/deploy-*.log",
            "log_group_name": "/smartfleet/system",
            "log_stream_name": "{instance_id}/deploy",
            "retention_in_days": 30
          }
        ]
      }
    }
  }
}
JSON
/opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl -a fetch-config -m ec2 -s -c "file:$AGENT_CONFIG"
systemctl enable amazon-cloudwatch-agent

set +x
echo "smartfleet-bootstrap-complete $(date -u +%Y-%m-%dT%H:%M:%SZ) arch=$ARCH compose=$COMPOSE_VERSION"
echo "Next (infrastructure/aws/README.md, Fresh start): reboot once if the kernel was updated"
echo "(dnf needs-restarting -r), clone the repo to $BASE/src over HTTPS, copy the compose file and the"
echo "Caddyfile, and fill in deploy.env, .env.prod and .env.staging."
