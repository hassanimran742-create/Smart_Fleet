#!/bin/bash
# The AWS CLI's stand-in for web-check.sh (launch-deploy-scripts.spec.ts): logs each call; only
# `cloudwatch put-metric-data` is expected.
echo "aws $*" >> "$STUB_LOG"
case "$1 $2" in
  "cloudwatch put-metric-data") ;;
  *) exit 9 ;;
esac
