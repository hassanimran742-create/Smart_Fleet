#!/bin/bash
# The AWS CLI's stand-in for offsite-dump.sh (launch-deploy-scripts.spec.ts): logs each call, gives the
# passphrase and the account id ($STUB_ACCOUNT), and writes what `aws s3 cp - s3://…/<name>` streams to
# $STUB_OUT/<name>.
echo "aws $*" >> "$STUB_LOG"
case "$1 $2" in
  "ssm get-parameter") printf '%s\n' "$STUB_PASSPHRASE" ;;
  "sts get-caller-identity") printf '%s\n' "$STUB_ACCOUNT" ;;
  "s3 cp") cat > "$STUB_OUT/${4##*/}" ;;
  *) exit 9 ;;
esac
