#!/bin/bash
# The AWS CLI's stand-in for offsite-dump.sh (launch-deploy-scripts.spec.ts): logs each call, gives the
# passphrase, and writes what `aws s3 cp - s3://…/<name>` streams to $STUB_OUT/<name>.
echo "aws $*" >> "$STUB_LOG"
case "$1 $2" in
  "ssm get-parameter") printf '%s\n' "$STUB_PASSPHRASE" ;;
  "s3 cp") cat > "$STUB_OUT/${4##*/}" ;;
  *) exit 9 ;;
esac
