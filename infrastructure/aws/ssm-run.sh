#!/bin/bash
# Runs a command on the Smart Fleet server through Session Manager Run Command, waits for it and prints
# its output. The deploy workflows use it after they sign in to AWS with GitHub's OIDC token: no SSH,
# no open port, no AWS keys stored in GitHub.
#
# Usage: ssm-run.sh <full commit sha> "<command>"
#   On the server, as root, it takes the deploy lock, fetches the commit into /srv/smartfleet/src (over
#   HTTPS: the repository is public), checks it out, and runs the command there. So the deploy.sh of
#   that commit is the one that runs, for example:
#     ssm-run.sh "$SHA" "bash infrastructure/aws/deploy.sh staging '$SHA'"
#
# Needs: the AWS CLI v2 and jq (both on GitHub's ubuntu runners), AWS credentials that
# iam/github-deploy-policy.json allows, and two variables:
#   AWS_REGION        the server's region, for example ap-southeast-1
#   EC2_INSTANCE_ID   the server, i-...
#
# Run Command returns only the first 24,000 characters of the output, so the server keeps the full log
# in /srv/smartfleet/logs/ and prints the last 20,000 characters here.
# https://docs.aws.amazon.com/systems-manager/latest/APIReference/API_GetCommandInvocation.html
set -euo pipefail

SHA="${1:?usage: ssm-run.sh <full commit sha> \"<command>\"}"
COMMAND="${2:?usage: ssm-run.sh <full commit sha> \"<command>\"}"
: "${AWS_REGION:?set AWS_REGION to the region of the server}"
: "${EC2_INSTANCE_ID:?set EC2_INSTANCE_ID to the instance ID of the server}"

if ! [[ "$SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Give the full 40-character commit SHA, not '$SHA'"
  exit 2
fi
case "$COMMAND" in
  *$'\n'*) echo "The command must be one line"; exit 2 ;;
esac

# The script the server runs (document AWS-RunShellScript, as root, with /bin/sh): plain POSIX shell.
COMMANDS=$(jq -n --arg sha "$SHA" --arg short "${SHA:0:12}" --arg cmd "$COMMAND" '[
  "set -eu",
  "export HOME=/root",
  "exec 9>>/srv/smartfleet/deploy.lock",
  "if ! flock -w 1800 9; then echo \"REFUSED: another deploy has held /srv/smartfleet/deploy.lock for 30 minutes\"; exit 1; fi",
  "cd /srv/smartfleet/src",
  ("git fetch --quiet origin " + $sha),
  ("git checkout --quiet --force --detach " + $sha),
  "mkdir -p /srv/smartfleet/logs",
  ("LOG=/srv/smartfleet/logs/deploy-$(date -u +%Y%m%d-%H%M%S)-" + $short + ".log"),
  "rc=0",
  ("SMARTFLEET_DEPLOY_LOCK=held " + $cmd + " >\"$LOG\" 2>&1 || rc=$?"),
  "ls -1t /srv/smartfleet/logs/deploy-*.log | tail -n +31 | xargs -r rm -f",
  "tail -c 20000 \"$LOG\"",
  "echo \"(the full log is on the server: $LOG)\"",
  "exit $rc"
]')
# 90 minutes on the server: up to 30 waiting for another deploy, then the build and the deploy itself.
PARAMETERS=$(jq -n --argjson commands "$COMMANDS" '{commands: $commands, executionTimeout: ["5400"]}')

COMMAND_ID=$(aws ssm send-command \
  --region "$AWS_REGION" \
  --instance-ids "$EC2_INSTANCE_ID" \
  --document-name AWS-RunShellScript \
  --comment "Smart Fleet deploy ${SHA:0:12}" \
  --timeout-seconds 600 \
  --parameters "$PARAMETERS" \
  --query Command.CommandId --output text)
echo "Sent Run Command $COMMAND_ID to $EC2_INSTANCE_ID. Waiting for it (a first build takes 15-30 minutes)."

STATUS=Pending
failures=0
started=$(date +%s)
while :; do
  sleep 15
  # Right after sending, the invocation may not be listed yet ("None"): that reads as still pending.
  if STATUS=$(aws ssm list-command-invocations --region "$AWS_REGION" --command-id "$COMMAND_ID" \
      --instance-id "$EC2_INSTANCE_ID" --query 'CommandInvocations[0].Status' --output text); then
    failures=0
  else
    # A short network problem passes. A lasting error (no permission, an expired sign-in) stops the wait,
    # with the AWS error printed above, instead of waiting 95 minutes in silence.
    failures=$((failures + 1))
    STATUS=Unknown
    if [ "$failures" -ge 8 ]; then
      echo "Could not read the status of $COMMAND_ID for 2 minutes (the errors are above). The deploy may"
      echo "still be running: read the newest log in /srv/smartfleet/logs on the server."
      exit 1
    fi
  fi
  case "$STATUS" in
    Success | Failed | Cancelled | TimedOut) break ;;
  esac
  elapsed=$(( $(date +%s) - started ))
  if [ "$elapsed" -ge 5700 ]; then
    echo "No result after 95 minutes (status: $STATUS). Read the newest log in /srv/smartfleet/logs on the server."
    exit 1
  fi
  if [ $(( elapsed % 120 )) -lt 15 ]; then echo "  ... $STATUS after $(( elapsed / 60 )) minutes"; fi
done

RESULT=$(mktemp)
aws ssm get-command-invocation --region "$AWS_REGION" --command-id "$COMMAND_ID" \
  --instance-id "$EC2_INSTANCE_ID" --output json > "$RESULT" || true
echo "----- output from the server -----"
jq -r '.StandardOutputContent // ""' "$RESULT"
if [ -n "$(jq -r '.StandardErrorContent // ""' "$RESULT")" ]; then
  echo "----- errors from the server -----"
  jq -r '.StandardErrorContent' "$RESULT"
fi
echo "----- Run Command: $STATUS ($(jq -r '.StatusDetails // "no details"' "$RESULT")) -----"
rm -f "$RESULT"
[ "$STATUS" = Success ]
