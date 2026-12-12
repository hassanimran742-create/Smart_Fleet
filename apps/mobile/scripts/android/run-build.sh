#!/usr/bin/env bash
# Smart Fleet: release APKs on this PC, in two separate Docker steps. Run it in Git Bash.
#
#   run-build.sh --profile production|staging --variant distributor|driver|both \
#                --sha <commit> --version 1.0.0
#   run-build.sh --rehearsal --key <throwaway .p12> --alias <its alias> --cert <its SHA-256> \
#                --profile ... --variant ... --sha ... --version ...
#
# First, once: the box must hold the build-apk.sh next to this script (rebuild the box after changing it).
# Then for each app (both = the shop app, then the driver app), one after the other:
#   check   docker run --network none with the ONE key file (read-only): keytool opens it, so a
#           wrong password stops here, in seconds, and not after the build;
#   step 1  docker run with the network on and NO key and NO password: build-apk.sh build makes an
#           UNSIGNED APK in D:/smart-fleet/build-work/<name>/;
#   step 2  docker run --network none with that folder (read-only), the ONE key file (read-only) and
#           the results folder: build-apk.sh sign aligns, signs, checks and copies out.
# The key password is typed once (read -s). It reaches the check and step 2 on the container's
# standard input: never on a command line, never in a file, and never in Docker's container settings
# (docker run -e stores the value there while the container exists).
#
# Results (never overwritten), each kind in its own folder:
#   production  D:/smart-fleet/releases/<version>/            the only APKs that are ever published
#   staging     D:/smart-fleet/releases/<version>/staging/    the team's 2 test phones only
#   rehearsal   D:/smart-fleet/releases/<version>/rehearsal/  never handed out
#
# Optional environment: SF_RELEASES_DIR (D:/smart-fleet/releases), SF_BUILD_WORK
#   (D:/smart-fleet/build-work), SF_KEYS_DIR (D:/smart-fleet/keys), SF_REPO_DIR (the main clone,
#   D:/smart-fleet/Smart_Fleet), SF_BUILDER_IMAGE (sf-android-builder:sdk51), SF_GRADLE_XMX,
#   SF_GRADLE_WORKERS. SF_KEYSTORE_PASSWORD and GOOGLE_MAPS_ANDROID_API_KEY: when set (the Maps key
#   even when empty), they are not asked for.

set -Eeuo pipefail
export MSYS_NO_PATHCONV=1 # Git Bash: hand /repo, /keys and the like to docker unchanged

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
usage() { sed -n '2,/^$/{s/^# \{0,1\}//;p}' "${BASH_SOURCE[0]}"; }
die() { printf '\nrun-build: ERROR: %s\n' "$*" >&2; exit 1; }
say() { printf '\n######## %s  [%s]\n' "$*" "$(date +%H:%M:%S)"; }
show() { printf '+'; printf ' %q' "$@"; printf '\n'; } # a command before it runs (it never holds a password)
winpath() { if command -v cygpath > /dev/null; then cygpath -m "$1"; else printf '%s\n' "$1"; fi; } # D:/... for docker
pinned() { sed -n "s/^readonly $1=\([0-9A-F]\{64\}\) .*/\1/p" "$HERE/build-apk.sh"; }

RELEASES=$(winpath "${SF_RELEASES_DIR:-D:/smart-fleet/releases}")
BUILD_WORK=$(winpath "${SF_BUILD_WORK:-D:/smart-fleet/build-work}")
KEYS=$(winpath "${SF_KEYS_DIR:-D:/smart-fleet/keys}")
REPO=$(winpath "${SF_REPO_DIR:-D:/smart-fleet/Smart_Fleet}")
IMAGE=${SF_BUILDER_IMAGE:-sf-android-builder:sdk51}

PROFILE='' VARIANT='' SHA='' VERSION='' REHEARSAL=0 KEY_FILE='' ALIAS='' CERT=''
while [ $# -gt 0 ]; do
  case $1 in
    --profile | --variant | --sha | --version | --key | --alias | --cert)
      [ $# -ge 2 ] || die "$1 needs a value"
      case $1 in
        --profile) PROFILE=$2 ;;
        --variant) VARIANT=$2 ;;
        --sha) SHA=$2 ;;
        --version) VERSION=$2 ;;
        --key) KEY_FILE=$2 ;;
        --alias) ALIAS=$2 ;;
        --cert) CERT=$2 ;;
      esac
      shift 2 ;;
    --rehearsal) REHEARSAL=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) die "unknown argument: $1 (see --help)" ;;
  esac
done

case $VARIANT in
  distributor | driver) VARIANTS=("$VARIANT") ;;
  both) VARIANTS=(distributor driver) ;;
  *) die "--variant must be distributor, driver or both" ;;
esac
case $PROFILE in
  production) URL=https://api.smartfleetpk.com/api/v1 ;;
  staging) URL=https://staging.smartfleetpk.com/api/v1 ;;
  *) die "--profile must be production or staging" ;;
esac
[[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "--version must look like 1.0.0"
[[ $SHA =~ ^[0-9a-f]{7,40}$ ]] || die "--sha must be a commit id (7 to 40 lower-case hex characters)"

if [ "$REHEARSAL" = 1 ]; then
  [ -n "$KEY_FILE" ] && [ -n "$ALIAS" ] && [ -n "$CERT" ] ||
    die "--rehearsal needs --key, --alias and --cert: a throwaway key (README.md, Rehearsal)"
  OUT_DIR=$RELEASES/$VERSION/rehearsal
else
  [ -z "$KEY_FILE$ALIAS$CERT" ] || die "--key, --alias and --cert are for --rehearsal only: production and staging use their own keys"
  if [ "$PROFILE" = production ]; then
    KEY_FILE=$KEYS/smartfleet-release.p12 ALIAS=smartfleet CERT=$(pinned RELEASE_CERT_SHA256)
  else
    KEY_FILE=$KEYS/smartfleet-staging.p12 ALIAS=smartfleet CERT=$(pinned STAGING_CERT_SHA256)
  fi
  [ -n "$CERT" ] || die "can't read the pinned certificate SHA-256 from $HERE/build-apk.sh"
  # Staging APKs never sit next to production ones, so they can't be published by mistake.
  OUT_DIR=$RELEASES/$VERSION
  [ "$PROFILE" = production ] || OUT_DIR=$OUT_DIR/staging
fi
KEY_FILE=$(winpath "$KEY_FILE")
[ -f "$KEY_FILE" ] || die "key file $KEY_FILE is missing"
case $KEY_FILE in *.p12) ;; *) die "the key must be a PKCS12 .p12 file, not $KEY_FILE" ;; esac
KEY_IN_BOX=/keys/$(basename "$KEY_FILE")

command -v docker > /dev/null || die "docker is not on PATH"
FULL_SHA=$(git -C "$REPO" rev-parse --verify --quiet "$SHA^{commit}") ||
  die "commit $SHA is not in $REPO: commit first (the box builds committed code only)"
docker image inspect "$IMAGE" > /dev/null 2>&1 || die "there is no image $IMAGE: build the box first (README.md)"
running=$(docker ps -q --filter "ancestor=$IMAGE")
[ -z "$running" ] || die "a build box is already running ($running): build one app at a time (memory)"
# The box runs the copy of build-apk.sh that the Dockerfile put in it, not the one next to this script: a box
# built before the script's last change would leave out its newer checks. Rebuilding takes seconds (README.md).
BOX_SCRIPT=$(docker run --rm --network none "$IMAGE" sha256sum /opt/sf/build-apk.sh) || die "can't read build-apk.sh in $IMAGE"
[ "${BOX_SCRIPT%% *}" = "$(sha256sum < "$HERE/build-apk.sh" | cut -d ' ' -f 1)" ] ||
  die "the box $IMAGE was built from another build-apk.sh than $HERE/build-apk.sh: rebuild the box first (README.md)"
echo "the box $IMAGE has this folder's build-apk.sh"

# Asked once, up front, so the build can run unattended. Neither value is exported.
if [ -n "${SF_KEYSTORE_PASSWORD:-}" ]; then
  PASS=$SF_KEYSTORE_PASSWORD
else
  IFS= read -rsp "Password of $(basename "$KEY_FILE"): " PASS || true
  echo
fi
unset SF_KEYSTORE_PASSWORD
PASS=${PASS%$'\r'}
[ -n "$PASS" ] || die "no key password"
MAPS_KEY=''
if [[ " ${VARIANTS[*]} " == *' distributor '* ]]; then
  if [ -n "${GOOGLE_MAPS_ANDROID_API_KEY+set}" ]; then
    MAPS_KEY=$GOOGLE_MAPS_ANDROID_API_KEY
  else
    IFS= read -rsp 'Google Maps key for the shop app (Enter = no map): ' MAPS_KEY || true
    echo
  fi
  MAPS_KEY=${MAPS_KEY%$'\r'}
fi
unset GOOGLE_MAPS_ANDROID_API_KEY

GRADLE_ENV=()
[ -z "${SF_GRADLE_XMX:-}" ] || GRADLE_ENV+=(-e SF_GRADLE_XMX)
[ -z "${SF_GRADLE_WORKERS:-}" ] || GRADLE_ENV+=(-e SF_GRADLE_WORKERS)
HANDOFF=''
trap '[ -z "$HANDOFF" ] || printf "run-build: stopped; step 1 output (if any) is in %s\n" "$HANDOFF" >&2' ERR

for V in "${VARIANTS[@]}"; do
  NAME=$V-$VERSION-${FULL_SHA:0:7}
  [ "$PROFILE" = staging ] && NAME=$NAME-staging
  [ "$REHEARSAL" = 1 ] && NAME=$NAME-REHEARSAL
  for f in "$NAME.apk" "$NAME.apk.sha256" "$NAME.js.map" "$NAME.build.txt"; do
    [ ! -e "$OUT_DIR/$f" ] || die "$OUT_DIR/$f already exists; move it away first (results are never overwritten)"
  done
  HANDOFF=$BUILD_WORK/$NAME
  rm -rf "$HANDOFF"
  mkdir -p "$HANDOFF" "$OUT_DIR"
  ARGS=(--variant "$V" --profile "$PROFILE" --sha "$FULL_SHA" --expect-version "$VERSION"
    --expect-api-url "$URL" --expect-cert-sha256 "$CERT")
  [ "$REHEARSAL" = 1 ] && ARGS+=(--rehearsal)
  KEY=(-v "$KEY_FILE:$KEY_IN_BOX:ro" -e "SF_KEYSTORE_FILE=$KEY_IN_BOX" -e "SF_KEY_ALIAS=$ALIAS")
  MAPS=()
  [ "$V" = distributor ] && MAPS=(-e GOOGLE_MAPS_ANDROID_API_KEY)

  say "$NAME: key check (no network, the one key file)"
  CMD=(docker run --rm -i --network none --memory=1g "${KEY[@]}" "$IMAGE" build-apk.sh check-key "${ARGS[@]}")
  show "${CMD[@]}"
  printf '%s\n' "$PASS" | "${CMD[@]}"

  say "$NAME: step 1, build (network on, NO key, NO password)"
  CMD=(docker run --rm --memory=6g --memory-swap=8g -v "$REPO:/repo:ro" -v "$HANDOFF:/handoff"
    -v sf-android-gradle:/root/.gradle -v sf-android-npm:/root/.npm "${MAPS[@]}" "${GRADLE_ENV[@]}"
    "$IMAGE" build-apk.sh build "${ARGS[@]}")
  show "${CMD[@]}"
  GOOGLE_MAPS_ANDROID_API_KEY=$MAPS_KEY "${CMD[@]}" < /dev/null

  say "$NAME: step 2, sign (no network, the one key file)"
  CMD=(docker run --rm -i --network none --memory=2g -v "$HANDOFF:/in:ro" "${KEY[@]}" -v "$OUT_DIR:/out"
    "${MAPS[@]}" "$IMAGE" build-apk.sh sign "${ARGS[@]}")
  show "${CMD[@]}"
  printf '%s\n' "$PASS" | GOOGLE_MAPS_ANDROID_API_KEY=$MAPS_KEY "${CMD[@]}"

  rm -rf "$HANDOFF"
  HANDOFF=''
  say "$NAME: done, in $OUT_DIR"
done
PASS='' MAPS_KEY=''
