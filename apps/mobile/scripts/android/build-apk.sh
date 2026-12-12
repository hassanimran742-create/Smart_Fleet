#!/usr/bin/env bash
# Smart Fleet: build ONE release APK (Android only) in the build box, in two separate steps.
# Runs inside the image from the Dockerfile in this folder. run-build.sh (next to this script, run
# in Git Bash) starts the steps with the right mounts; README.md explains them.
#
#   build-apk.sh build|sign|check-key --variant driver|distributor --profile production|staging \
#                --sha <commit> --expect-version 1.0.0 \
#                --expect-api-url https://api.smartfleetpk.com/api/v1 \
#                --expect-cert-sha256 <64 hex> [--rehearsal]
#
# Each command first checks the inputs: a production build is signed with the release key and a
# staging build with the staging key (both SHA-256s are pinned below), a rehearsal with neither.
#
# build = step 1: network on, NO key file and NO password in the box (it stops if it sees either):
#  1. export exactly that COMMIT from the git repo mounted read-only at /repo into a clean folder,
#     so nothing uncommitted can get into an APK;
#  2. npm ci --ignore-scripts (the phone app needs no install scripts);
#  3. env from eas.json's "<variant>-<profile>" build profile, plus SF_NATIVE_BUILD=1. The shop app
#     without GOOGLE_MAPS_ANDROID_API_KEY gets SF_NO_MAP=1 (no map), with a loud warning;
#  4. expo prebuild --platform android --clean, with the template baked into the image (offline);
#  5. the release is built UNSIGNED (signingConfig = null, so never the debug key), ARM code only
#     (abiFilters), Gradle memory limits, the Gradle 8.8 checksum;
#  6. ./gradlew assembleRelease for armeabi-v7a and arm64-v8a;
#  7. hand-off for step 2 in /handoff: <name>.unsigned.apk, <name>.js.map and <name>.step1.txt.
#
# sign = step 2: docker run --network none. The box holds only step 1's hand-off folder at /in
#   (read-only), the ONE key file at /keys/<name>.p12 (read-only) and /out; it stops if it has a
#   network or any other mount, or if /in holds anything but step 1's three plain files (no links).
#   No npm package code runs here; only Google's tools touch the key:
#  1. keytool opens the key with the password, and its certificate is the expected one;
#  2. zipalign -p 4 (uncompressed .so files on 4 KiB pages, as AGP does), then apksigner sign;
#     the password is dropped right after;
#  3. check the signed APK (signer, alignment, badging: package and launcher name, permissions,
#     manifest, embedded app config, JS bundle), then copy to /out: <variant>-<version>-<sha7>.apk
#     (staging builds end in -staging), its .sha256, the JS source map (.js.map) and a .build.txt
#     record. Existing files are never overwritten, and /out never mixes production, staging and
#     rehearsal APKs.
#
# check-key: step 2's key checks only. run-build.sh runs it before step 1, so a wrong password stops
#   the build in seconds, not after 15 minutes.
#
# --rehearsal: for proving the box on a commit that is not ready for release. Every check still
#   runs and is reported, but a failed check does not stop the build; the files end in -REHEARSAL.
#   It takes a throwaway key only (never the release or staging key). Never hand out a -REHEARSAL APK.
#
# Environment:
#   GOOGLE_MAPS_ANDROID_API_KEY    shop app only (build, and sign to check it); empty = no map
#   SF_GRADLE_XMX (default 3g), SF_GRADLE_WORKERS (default 2)   build: memory and parallelism
#   SF_KEYSTORE_FILE, SF_KEY_ALIAS sign, check-key: the PKCS12 key file in the box and its alias
#   SF_KEYSTORE_PASSWORD           sign, check-key: its password. When unset, one line is read from
#                                  standard input (run-build.sh sends it that way).

set -Eeuo pipefail
umask 022

readonly MIN_SDK=26
readonly TARGET_SDK=34
readonly ABIS='armeabi-v7a,arm64-v8a'
readonly ABI_FILTERS="'armeabi-v7a', 'arm64-v8a'"
readonly NATIVE_CODE="'arm64-v8a' 'armeabi-v7a'"
readonly GRADLE_DIST_URL='https\://services.gradle.org/distributions/gradle-8.8-all.zip'
readonly GRADLE_DIST_SHA256='f8b4f4772d302c8ff580bc40d0f56e715de69b163546944f787c87abf209c961'
# zipalign: every stored entry on a 4-byte boundary; -p puts uncompressed .so files on 4 KiB pages.
# minSdk 26 keeps native libraries uncompressed in the APK, and AGP 8.2 aligns them the same way.
readonly ZIP_ALIGN=4
# Over-the-air updates are off (owner decision D1 = no). The old Expo projects and Expo's update
# host must not appear in an APK's manifest or embedded config.
readonly FORBIDDEN_IN_CONFIG=(u.expo.dev b4275b13-a37f-41e5-8d97-fbac62d1c25e 0edc05a5-2034-4838-a24a-62194d799503)
# A server address that only works on the developer's PC.
readonly FORBIDDEN_HOSTS=(localhost 127.0.0.1 10.0.2.2)
# The certificate SHA-256 of our two keys (D:\smart-fleet\keys, made 2026-12-10). A certificate
# fingerprint is public: every APK shows it. Each profile is signed with its own key, so a staging
# APK can never install over a client's app. A new key means new values here and a rebuilt box.
readonly RELEASE_CERT_SHA256=3E3F15A31A3ECAC41CD63DD1F5788A1C275C10D654244DE70F08E2F62CFDF340 # smartfleet-release.p12
readonly STAGING_CERT_SHA256=5B82F1275979933AAD8D6999D883D8DF2F08E8A7DF1B4D680DBCACCDF37D4BA8 # smartfleet-staging.p12

REPO=${SF_REPO:-/repo}
OUT=${SF_OUT:-/out}
WORK=${SF_WORK:-/work}
HANDOFF=${SF_HANDOFF:-/handoff} # step 1 writes its results here
IN=${SF_IN:-/in}                # step 2 reads them here (the same folder, read-only)
TEMPLATE=${SF_EXPO_TEMPLATE:-}

usage() { sed -n '2,/^$/{s/^# \{0,1\}//;p}' "${BASH_SOURCE[0]}"; }
die() { printf '\nbuild-apk: ERROR: %s\n' "$*" >&2; exit 1; }
warn() { printf 'build-apk: WARNING: %s\n' "$*" >&2; }
step() { printf '\n==== %s  [%s, %ss]\n' "$*" "$(date -u +%H:%M:%S)" "$SECONDS"; }
banner() {
  printf '\n%s\n' '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!' >&2
  printf '!!! %s\n' "$@" >&2
  printf '%s\n\n' '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!' >&2
}
trap 'printf "\nbuild-apk: FAILED (exit %s) at line %s: %s\n" "$?" "$LINENO" "$BASH_COMMAND" >&2' ERR

# The mount points of this box, without Docker's own: /, /etc/hosts and the like, and the kernel's
# file systems under /proc, /sys and /dev. A file or folder mounted from the PC or a volume (9p, ext4)
# is listed wherever it is, also under /dev.
box_mounts() {
  awk '{
    fs = ""
    for (i = 7; i <= NF; i++) if ($i == "-") { fs = $(i + 1); break }
    if ($5 == "/" || $5 ~ /^\/etc\/(hosts|hostname|resolv\.conf)$/) next
    if ($5 ~ /^\/(proc|sys|dev)(\/|$)/ && fs ~ /^(proc|sysfs|tmpfs|devtmpfs|devpts|mqueue|cgroup2?)$/) next
    print $5
  }' /proc/self/mountinfo | sort -u
}
# only_mounts <who> <allowed mount point>...: stops if anything else is mounted into this box.
only_mounts() {
  local who=$1 mount extra=''
  shift
  while IFS= read -r mount; do
    case " $* " in *" $mount "*) ;; *) extra="$extra $mount" ;; esac
  done < <(box_mounts)
  [ -z "$extra" ] || die "$who must not see anything else, but this is mounted too:$extra"
  echo "mounts: $(box_mounts | paste -sd ' ' -)"
}
peak_memory() { # this box's peak memory use so far (cgroup v2 or v1; v1 counts the file cache too)
  local f
  for f in /sys/fs/cgroup/memory.peak /sys/fs/cgroup/memory/memory.max_usage_in_bytes; do
    if [ -r "$f" ]; then awk '{ printf "%.1f GiB\n", $1 / 1073741824 }' "$f"; return 0; fi
  done
  echo unknown
}
# app_attribute <aapt2 xmltree dump of AndroidManifest.xml> <resource id>: the value of the <application>
# attribute with that id (android:usesCleartextTraffic is 0x010104ec), as aapt2 prints it: false, true,
# @0x7f150001, or a text without its quotes. Nothing when <application> doesn't have it.
app_attribute() {
  awk -v id="($2)=" '
    /^ *E: / { inapp = ($0 ~ /^ *E: application /); next }
    inapp && /^ *A: / && index($0, id) {
      s = substr($0, index($0, id) + length(id)); sub(/ \(Raw: .*$/, "", s); gsub(/"/, "", s); print s; exit
    }' "$1"
}

# ---------------------------------------------------------------- inputs (all commands)
CMD=${1:-}
case $CMD in
  build | sign | check-key) shift ;;
  -h | --help | '') usage; exit 0 ;;
  *) die "the first argument is build, sign or check-key, not '$CMD' (see --help)" ;;
esac
VARIANT='' PROFILE='' SHA_ARG='' EXPECT_VERSION='' EXPECT_API_URL='' EXPECT_CERT='' REHEARSAL=0
while [ $# -gt 0 ]; do
  case $1 in
    --variant | --profile | --sha | --expect-version | --expect-api-url | --expect-cert-sha256)
      [ $# -ge 2 ] || die "$1 needs a value"
      case $1 in
        --variant) VARIANT=$2 ;;
        --profile) PROFILE=$2 ;;
        --sha) SHA_ARG=$2 ;;
        --expect-version) EXPECT_VERSION=$2 ;;
        --expect-api-url) EXPECT_API_URL=$2 ;;
        --expect-cert-sha256) EXPECT_CERT=$2 ;;
      esac
      shift 2 ;;
    --rehearsal) REHEARSAL=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) die "unknown argument: $1 (see --help)" ;;
  esac
done

# Each app's Android id and launcher name, as apps/mobile/app.config.ts sets them (owner decision
# 2026-12-11: new ids, never the pilot's com.smartfleet.*, which the old developer's key also signed).
case $VARIANT in
  distributor) APP_PACKAGE=com.smartfleetpk.shop APP_LABEL='Smart Fleet Shop' ;;
  driver) APP_PACKAGE=com.smartfleetpk.driver APP_LABEL='Smart Fleet Driver' ;;
  *) die "--variant must be distributor or driver" ;;
esac
case $PROFILE in production | staging) ;; *) die "--profile must be production or staging" ;; esac
[[ $SHA_ARG =~ ^[0-9a-f]{7,40}$ ]] || die "--sha must be a commit id (7 to 40 lower-case hex characters)"
[[ $EXPECT_VERSION =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || die "--expect-version must look like 1.0.0"
V_MAJOR=$((10#${BASH_REMATCH[1]})) V_MINOR=$((10#${BASH_REMATCH[2]})) V_PATCH=$((10#${BASH_REMATCH[3]}))
[ "$V_MINOR" -le 99 ] && [ "$V_PATCH" -le 99 ] || die "--expect-version: minor and patch must be 0-99"
# The versionCode rule of app.config.ts (C2): major*10000 + minor*100 + patch, so 1.0.0 is 10000.
EXPECT_CODE=$((V_MAJOR * 10000 + V_MINOR * 100 + V_PATCH))
[[ $EXPECT_API_URL =~ ^https://[a-z0-9.-]+(:[0-9]+)?/[^[:space:]]*$ ]] ||
  die "--expect-api-url must be an https:// address (release builds refuse plain http)"
if [ "$PROFILE" = production ] && [[ $EXPECT_API_URL == *staging* ]]; then
  die "--profile production with a staging address ($EXPECT_API_URL)"
fi
if [ "$PROFILE" = staging ] && [[ $EXPECT_API_URL != *staging* ]]; then
  die "--profile staging needs the staging address, got $EXPECT_API_URL"
fi
EXPECT_CERT=$(printf '%s' "$EXPECT_CERT" | tr -d ': ' | tr 'a-f' 'A-F')
[[ $EXPECT_CERT =~ ^[0-9A-F]{64}$ ]] ||
  die "--expect-cert-sha256 must be the SHA-256 of the signing certificate (64 hex digits, colons allowed)"
if [ "$REHEARSAL" = 1 ]; then
  # A rehearsal APK must never install over a real app: a throwaway key only.
  [ "$EXPECT_CERT" != "$RELEASE_CERT_SHA256" ] && [ "$EXPECT_CERT" != "$STAGING_CERT_SHA256" ] ||
    die "--rehearsal refuses the release and staging keys: sign a rehearsal with a throwaway key (README.md)"
  KEY_NAME='a throwaway key (rehearsal)'
elif [ "$PROFILE" = production ]; then
  [ "$EXPECT_CERT" = "$RELEASE_CERT_SHA256" ] ||
    die "--profile production is signed with the release key (smartfleet-release.p12, SHA-256 $RELEASE_CERT_SHA256), not $EXPECT_CERT"
  KEY_NAME='the release key (smartfleet-release.p12)'
else
  [ "$EXPECT_CERT" = "$STAGING_CERT_SHA256" ] ||
    die "--profile staging is signed with the staging key (smartfleet-staging.p12, SHA-256 $STAGING_CERT_SHA256), not $EXPECT_CERT"
  KEY_NAME='the staging key (smartfleet-staging.p12)'
fi

SHA7=${SHA_ARG:0:7}
BASE="$VARIANT-$EXPECT_VERSION-$SHA7"
[ "$PROFILE" = staging ] && BASE="$BASE-staging"
[ "$REHEARSAL" = 1 ] && BASE="$BASE-REHEARSAL"

rehearsal_banner() {
  if [ "$REHEARSAL" = 1 ]; then
    banner "REHEARSAL: failed checks are reported but do not stop the build." \
      "The files end in -REHEARSAL. Never hand them out."
  fi
}

# The shop app gets the map only with a Maps key; the driver app has no map. Sets MAPS (for the record).
maps_mode() {
  if [ "$VARIANT" = distributor ] && [ -n "${GOOGLE_MAPS_ANDROID_API_KEY:-}" ]; then
    MAPS='Google Maps key given (shown on the map screens)'
  elif [ "$VARIANT" = distributor ]; then
    unset GOOGLE_MAPS_ANDROID_API_KEY
    MAPS='none: built WITHOUT a map (SF_NO_MAP=1)'
  else
    unset GOOGLE_MAPS_ANDROID_API_KEY # the driver app has no map
    MAPS='n/a (the driver app has no map)'
  fi
}

# ---------------------------------------------------------------- step 2: the key
# Network none, only the allowed mounts, the one key file, the password, the pinned certificate.
# The password ends up in KS_PASS, a shell variable that no other program inherits.
KS_PASS=''
key_box() {
  local nets name neighbours ks_list ks_sha256
  nets=$(find /sys/class/net -mindepth 1 -maxdepth 1 -printf '%f\n' | sort | paste -sd ' ' -)
  [ "$nets" = lo ] || die "this step holds the key: start it with docker run --network none (this box has: $nets)"
  echo "network: none (only lo)"
  for name in SF_KEYSTORE_FILE SF_KEY_ALIAS; do
    [ -n "${!name:-}" ] || die "$name is not set (see README.md: the key stays in D:\\smart-fleet\\keys, the password is typed in)"
  done
  [ -f "$SF_KEYSTORE_FILE" ] && [ -r "$SF_KEYSTORE_FILE" ] ||
    die "SF_KEYSTORE_FILE=$SF_KEYSTORE_FILE is not a readable file inside the box (is the key file mounted?)"
  [[ $'\n'"$(box_mounts)"$'\n' == *$'\n'"$SF_KEYSTORE_FILE"$'\n'* ]] ||
    die "$SF_KEYSTORE_FILE must be mounted as one file, e.g. -v D:/smart-fleet/keys/smartfleet-release.p12:/keys/smartfleet-release.p12:ro"
  if [ "$CMD" = sign ]; then
    only_mounts 'The signing step' "$IN" "$OUT" "$SF_KEYSTORE_FILE"
  else
    only_mounts 'The key check' "$SF_KEYSTORE_FILE"
  fi
  # The box gets ONE key file, never the keys folder.
  neighbours=$(find "$(dirname "$SF_KEYSTORE_FILE")" -mindepth 1 -maxdepth 1 ! -samefile "$SF_KEYSTORE_FILE" -printf '%f ')
  [ -z "$neighbours" ] ||
    die "$(dirname "$SF_KEYSTORE_FILE") holds more than the key (${neighbours:0:120}...). Mount ONLY the one key file," \
      "e.g. -v D:/smart-fleet/keys/smartfleet-release.p12:/keys/smartfleet-release.p12:ro, never the keys folder"

  if [ -n "${SF_KEYSTORE_PASSWORD:-}" ]; then
    KS_PASS=$SF_KEYSTORE_PASSWORD
  else
    if [ -t 0 ]; then printf 'Password of %s: ' "$SF_KEYSTORE_FILE" >&2; fi
    IFS= read -rs KS_PASS || true
    if [ -t 0 ]; then echo >&2; fi
    KS_PASS=${KS_PASS%$'\r'}
  fi
  unset SF_KEYSTORE_PASSWORD SF_KEY_PASSWORD
  [ -n "$KS_PASS" ] || die "no key password: set SF_KEYSTORE_PASSWORD or send it on standard input (run-build.sh does)"

  step "Checking the signing key"
  if ! ks_list=$(SF_KEYSTORE_PASSWORD=$KS_PASS keytool -list -v -storetype PKCS12 -keystore "$SF_KEYSTORE_FILE" \
    -storepass:env SF_KEYSTORE_PASSWORD -alias "$SF_KEY_ALIAS" 2>&1); then
    die "keytool can't open alias '$SF_KEY_ALIAS' in $SF_KEYSTORE_FILE with that password: $(printf '%s' "$ks_list" | head -n 2)"
  fi
  ks_sha256=$(printf '%s\n' "$ks_list" | sed -n 's/^[[:space:]]*SHA256:[[:space:]]*//p' | head -n 1 | tr -d ': ' | tr 'a-f' 'A-F')
  [ "$ks_sha256" = "$EXPECT_CERT" ] ||
    die "key '$SF_KEY_ALIAS' has certificate SHA-256 ${ks_sha256:-<none>}, not the expected $EXPECT_CERT"
  echo "key '$SF_KEY_ALIAS' certificate SHA-256 = $ks_sha256 (as expected: $KEY_NAME)"
}

# An APK from step 1 must carry no signature at all (so never the public debug key).
assert_unsigned() {
  unzip -Z1 "$1" > "$WORK/unsigned.list" || die "$1 is not a readable APK"
  if grep -qiE '^META-INF/[^/]+\.(RSA|DSA|EC|SF)$' "$WORK/unsigned.list"; then
    die "$1 carries a v1 (JAR) signature: step 1 must build it unsigned"
  fi
  if apksigner verify "$1" > /dev/null 2>&1; then
    die "$1 is already signed: step 1 must build it unsigned"
  fi
  echo "$(basename "$1") carries no signature (as expected)"
}

# ---------------------------------------------------------------- step 1: build
build_apk() {
  local name line src mobile expo_cli android wrapper workers apk map preflight
  [ -n "$TEMPLATE" ] && [ -f "$TEMPLATE" ] || die "SF_EXPO_TEMPLATE ($TEMPLATE) is missing: run this inside the build box image"

  step "Step 1 box: network on, so no key and no password"
  for name in $(compgen -e); do
    case ${name^^} in
      *PASS* | *KEYSTORE* | SF_KEY_*)
        die "step 1 runs code from npm packages with the network on: $name must not be set here (the key and its password go to step 2 only)" ;;
    esac
  done
  only_mounts 'Step 1' "$REPO" "$HANDOFF" /root/.gradle /root/.npm
  echo "no key file is mounted and no variable named *PASS*, *KEYSTORE* or SF_KEY_* is set"
  [ -d "$HANDOFF" ] && [ -w "$HANDOFF" ] || die "$HANDOFF is not a writable folder (mount the hand-off folder at /handoff)"
  [ -z "$(find "$HANDOFF" -mindepth 1 -maxdepth 1 -print -quit)" ] || die "$HANDOFF is not empty: give step 1 an empty folder"

  GIT=(git -c safe.directory='*' -c core.autocrlf=false -c core.eol=lf -C "$REPO")
  "${GIT[@]}" rev-parse --git-dir > /dev/null 2>&1 ||
    die "$REPO is not a git repository. Mount the main clone (D:/smart-fleet/Smart_Fleet), not a worktree"
  FULL_SHA=$("${GIT[@]}" rev-parse --verify --quiet "${SHA_ARG}^{commit}") ||
    die "commit $SHA_ARG is not in $REPO. The box builds committed code only: commit first"
  [[ $FULL_SHA == "$SHA_ARG"* ]] || die "commit $SHA_ARG resolved to $FULL_SHA"

  echo "commit $FULL_SHA, $VARIANT app, $PROFILE profile, version $EXPECT_VERSION (versionCode $EXPECT_CODE)"
  rehearsal_banner

  step "Exporting commit $SHA7 into a clean folder"
  src=$WORK/src
  rm -rf "$src" "$WORK/check"
  mkdir -p "$src" "$WORK/check"
  "${GIT[@]}" archive --format=tar "$FULL_SHA" | tar -x -C "$src"
  mobile=$src/apps/mobile
  [ -f "$mobile/app.config.ts" ] && [ -f "$mobile/eas.json" ] || die "commit $SHA7 has no apps/mobile/app.config.ts or eas.json"

  step "npm ci (from the commit's package-lock.json)"
  (cd "$src" && env -u GOOGLE_MAPS_ANDROID_API_KEY npm ci --ignore-scripts --no-audit --no-fund --loglevel=error)
  expo_cli=$(cd "$mobile" && node -p "require.resolve('expo/bin/cli')")

  step "Environment from eas.json build profile $VARIANT-$PROFILE"
  node - "$mobile/eas.json" "$VARIANT-$PROFILE" > "$WORK/profile.env" << 'NODE'
const fs = require('fs');
const [file, name] = process.argv.slice(2);
const profile = (JSON.parse(fs.readFileSync(file, 'utf8')).build || {})[name];
if (!profile || typeof profile.env !== 'object' || profile.env === null) {
  console.error(`eas.json has no build profile "${name}" with an env block`);
  process.exit(2);
}
for (const [key, value] of Object.entries(profile.env)) {
  if (!/^[A-Z][A-Z0-9_]*$/.test(key) || /^(SF_|GOOGLE_MAPS_)/.test(key) || typeof value !== 'string' || /[\r\n]/.test(value)) {
    console.error(`eas.json "${name}": env entry ${key} is not allowed here`);
    process.exit(2);
  }
  console.log(`${key}=${value}`);
}
NODE
  while IFS= read -r line; do
    export "${line%%=*}=${line#*=}"
    echo "  ${line%%=*}=${line#*=}"
  done < "$WORK/profile.env"
  [ "${APP_VARIANT:-}" = "$VARIANT" ] || die "eas.json $VARIANT-$PROFILE sets APP_VARIANT=${APP_VARIANT:-<unset>}"
  [ "${EXPO_PUBLIC_ENV:-}" = "$PROFILE" ] || die "eas.json $VARIANT-$PROFILE sets EXPO_PUBLIC_ENV=${EXPO_PUBLIC_ENV:-<unset>}"
  [ "${EXPO_PUBLIC_API_BASE_URL:-}" = "$EXPECT_API_URL" ] ||
    die "eas.json $VARIANT-$PROFILE points the app at ${EXPO_PUBLIC_API_BASE_URL:-<unset>}, not $EXPECT_API_URL"

  export SF_NATIVE_BUILD=1 CI=1 EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1 EXPO_NO_GIT_STATUS=1
  maps_mode
  if [ -n "${GOOGLE_MAPS_ANDROID_API_KEY:-}" ]; then
    [ "${SF_NO_MAP:-}" != 1 ] || die "GOOGLE_MAPS_ANDROID_API_KEY is set and SF_NO_MAP=1: choose one"
    unset SF_NO_MAP
    [[ $GOOGLE_MAPS_ANDROID_API_KEY =~ ^AIza[0-9A-Za-z_-]{35}$ ]] ||
      warn "GOOGLE_MAPS_ANDROID_API_KEY does not look like a Google API key (AIza + 35 characters)"
  else
    export SF_NO_MAP=1
    if [ "$VARIANT" = distributor ]; then
      banner "NO GOOGLE MAPS KEY (GOOGLE_MAPS_ANDROID_API_KEY is empty)." \
        "The shop app is built WITHOUT a map: SF_NO_MAP=1. Add customer, New address and" \
        "order tracking show the no-map card instead. Rebuild with the key to get the map."
    fi
  fi
  echo "  SF_NATIVE_BUILD=1; maps: $MAPS"

  step "App config of this commit (expo config, offline)"
  (cd "$mobile" && node "$expo_cli" config --type public --json) > "$WORK/check/config.public.json" ||
    die "app.config.ts refused this configuration (see the message above)"
  preflight=$(node - "$WORK/check/config.public.json" "$EXPECT_VERSION" "$VARIANT" "$EXPECT_API_URL" "$APP_PACKAGE" "$APP_LABEL" << 'NODE'
const [file, version, variant, url, pkg, label] = process.argv.slice(2);
const c = JSON.parse(require('fs').readFileSync(file, 'utf8'));
const out = [];
if (c.version !== version) out.push(`version is ${c.version}, expected ${version}`);
if ((c.android || {}).package !== pkg) out.push(`android.package is ${(c.android || {}).package}, expected ${pkg}`);
if (c.name !== label) out.push(`name is ${c.name}, expected ${label}`);
if ((c.extra || {}).variant !== variant) out.push(`extra.variant is ${(c.extra || {}).variant}`);
if ((c.extra || {}).apiBaseUrl !== url) out.push(`extra.apiBaseUrl is ${(c.extra || {}).apiBaseUrl}`);
console.log(out.join('; '));
NODE
  )
  if [ -n "$preflight" ]; then
    [ "$REHEARSAL" = 1 ] || die "this commit's app config does not match: $preflight"
    warn "app config does not match (rehearsal, continuing): $preflight"
  else
    echo "version, package ($APP_PACKAGE), name ($APP_LABEL), variant and API address match"
  fi

  step "expo prebuild --platform android --clean (template $(basename "$TEMPLATE"))"
  (cd "$mobile" && node "$expo_cli" prebuild --platform android --clean --no-install --template "$TEMPLATE")
  android=$mobile/android
  [ -f "$android/app/build.gradle" ] && [ -f "$android/gradlew" ] || die "prebuild did not create android/app/build.gradle"

  step "Unsigned release, Gradle limits and the Gradle checksum"
  wrapper=$android/gradle/wrapper/gradle-wrapper.properties
  grep -qxF "distributionUrl=$GRADLE_DIST_URL" "$wrapper" ||
    die "the template asks for another Gradle ($(grep distributionUrl "$wrapper")); update GRADLE_DIST_* in build-apk.sh"
  printf 'distributionSha256Sum=%s\n' "$GRADLE_DIST_SHA256" >> "$wrapper"
  workers=${SF_GRADLE_WORKERS:-2}
  [[ $workers =~ ^[1-9][0-9]*$ ]] || die "SF_GRADLE_WORKERS must be a whole number"
  # Only the two ARM processor types go into the APK. The prebuilt React Native libraries also carry
  # x86 and x86_64 (emulators only); without this filter they double the APK (the first build: 88 MB).
  # The template signs the release with the public debug key; null builds it unsigned instead, and
  # step 2 signs it in a box with no network, where no npm package code runs.
  cat >> "$android/app/build.gradle" << EOF

// Smart Fleet build box (build-apk.sh step 1): ARM processors only; Metro with at most $workers
// workers; the release is built UNSIGNED (step 2 signs it, never with the debug key).
android {
    defaultConfig { ndk { abiFilters $ABI_FILTERS } }
    buildTypes { release { signingConfig = null } }
}
react { extraPackagerArgs = ["--max-workers", "$workers"] }
EOF
  # The Docker VM has about 8 GB, shared with other containers: one Gradle JVM, no parallel projects,
  # Kotlin inside it (also for the included plugin builds, through -P below), no build cache.
  # The last value of a key in gradle.properties wins.
  cat >> "$android/gradle.properties" << EOF

# Smart Fleet build box (build-apk.sh)
org.gradle.jvmargs=-Xmx${SF_GRADLE_XMX:-3g} -XX:MaxMetaspaceSize=1g -Dfile.encoding=UTF-8
org.gradle.daemon=false
org.gradle.parallel=false
org.gradle.caching=false
org.gradle.workers.max=$workers
kotlin.compiler.execution.strategy=in-process
reactNativeArchitectures=$ABIS
EOF

  step "gradlew assembleRelease ($ABIS, unsigned)"
  chmod +x "$android/gradlew"
  (cd "$android" && ./gradlew --no-daemon --console=plain assembleRelease \
    -PreactNativeArchitectures="$ABIS" -Pkotlin.compiler.execution.strategy=in-process)
  apk=$android/app/build/outputs/apk/release/app-release-unsigned.apk
  map=$android/app/build/generated/sourcemaps/react/release/index.android.bundle.map
  [ -f "$apk" ] || die "Gradle finished but $apk is missing (an app-release.apk means a signing config still applies)"
  assert_unsigned "$apk"

  step "Hand-off for step 2 ($HANDOFF)"
  cp "$apk" "$HANDOFF/$BASE.unsigned.apk"
  if [ -s "$map" ]; then cp "$map" "$HANDOFF/$BASE.js.map"; else warn "no JS source map ($map)"; fi
  {
    echo "commit=$FULL_SHA"
    echo "unsigned_sha256=$(sha256sum < "$apk" | cut -d ' ' -f 1)"
    echo "preflight=${preflight:-ok}"
    echo "seconds=$SECONDS"
    echo "finished_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "peak_memory=$(peak_memory)"
    echo "toolchain=node $(node -v), $(java -version 2>&1 | head -n 1), build-tools 34.0.0," \
      "NDK 26.1.10909125, CMake 3.22.1, $(basename "$TEMPLATE" .tgz), Gradle 8.8"
  } > "$HANDOFF/$BASE.step1.txt"
  ls -l "$HANDOFF"
  step "Step 1 done in ${SECONDS}s (peak memory $(peak_memory)); now step 2 (sign) with --network none"
}

# ---------------------------------------------------------------- step 2: sign and check
sign_apk() {
  local in_apk in_map in_rec extra full_sha aligned signed c f
  step "Step 2 box: no network; only the hand-off, the one key file and /out"
  key_box

  in_apk=$IN/$BASE.unsigned.apk in_map=$IN/$BASE.js.map in_rec=$IN/$BASE.step1.txt
  [ -d "$IN" ] || die "$IN is missing: mount step 1's hand-off folder there (read-only)"
  # Plain files only. Step 1 ran npm code with the network on and wrote this folder: a link left in it
  # (say <name>.js.map -> /keys/<key>.p12) would be followed here and copy the key to /out.
  extra=$(find "$IN" -mindepth 1 -maxdepth 1 ! -type f -printf '%f ')
  [ -z "$extra" ] || die "$IN may hold only plain files from step 1, not links or folders: ${extra:0:120}"
  [ -f "$in_apk" ] && [ -f "$in_rec" ] ||
    die "$IN has no $BASE.unsigned.apk and $BASE.step1.txt: run step 1 (build) first, with the same arguments"
  extra=$(find "$IN" -mindepth 1 -maxdepth 1 ! -name "$BASE.unsigned.apk" ! -name "$BASE.js.map" ! -name "$BASE.step1.txt" -printf '%f ')
  [ -z "$extra" ] || die "$IN holds more than step 1's hand-off for $BASE: ${extra:0:120}"
  rec_value() { sed -n "s/^$1=//p" "$in_rec" | head -n 1; }
  full_sha=$(rec_value commit)
  [[ $full_sha =~ ^[0-9a-f]{40}$ ]] && [[ $full_sha == "$SHA_ARG"* ]] ||
    die "$BASE.step1.txt names commit '${full_sha:0:40}', not $SHA_ARG"
  [ "$(sha256sum < "$in_apk" | cut -d ' ' -f 1)" = "$(rec_value unsigned_sha256)" ] ||
    die "$BASE.unsigned.apk is not the APK step 1 made (its sha256 differs from $BASE.step1.txt)"
  [ -d "$OUT" ] && [ -w "$OUT" ] || die "$OUT is not a writable folder (mount the results folder at /out)"
  for f in "$OUT/$BASE.apk" "$OUT/$BASE.apk.sha256" "$OUT/$BASE.js.map" "$OUT/$BASE.build.txt"; do
    [ ! -e "$f" ] || die "$f already exists; move it away first (results are never overwritten)"
  done
  # Each kind has its own folder (releases/<version>/, .../staging/, .../rehearsal/), so a staging or
  # rehearsal APK never sits next to the production ones that get published.
  case $BASE in
    *-REHEARSAL) extra=$(find "$OUT" -maxdepth 1 -name '*.apk' ! -name '*-REHEARSAL.apk' -printf '%f ') ;;
    *-staging) extra=$(find "$OUT" -maxdepth 1 -name '*.apk' ! -name '*-staging.apk' -printf '%f ') ;;
    *) extra=$(find "$OUT" -maxdepth 1 \( -name '*-staging.apk' -o -name '*-REHEARSAL.apk' \) -printf '%f ') ;;
  esac
  [ -z "$extra" ] || die "$OUT holds APKs of another kind (${extra:0:120}): production, staging and rehearsal" \
    "results each go to their own folder (releases/<version>/, .../staging/, .../rehearsal/; run-build.sh does this)"
  echo "commit $full_sha, $VARIANT app, $PROFILE profile, version $EXPECT_VERSION (versionCode $EXPECT_CODE)"
  rehearsal_banner

  c=$WORK/check
  rm -rf "$c"
  mkdir -p "$c"
  assert_unsigned "$in_apk"

  step "zipalign -p $ZIP_ALIGN, then apksigner sign"
  aligned=$c/aligned.apk signed=$c/signed.apk
  zipalign -p -f "$ZIP_ALIGN" "$in_apk" "$aligned"
  zipalign -c -p "$ZIP_ALIGN" "$aligned" || die "zipalign could not align $BASE.unsigned.apk"
  # v1 (JAR), v2 and v3 are on; no v4 (.idsig file). With no --v1-signing-enabled flag apksigner adds v1 too,
  # whatever the minSdk (META-INF/<key alias>.SF and .RSA: SMARTFLE.* for the release and staging keys).
  # Android 8.0+ checks only v2/v3, so the record's "apksigner verify" lists those two. The v1 is unused and
  # harmless.
  if ! SF_KEYSTORE_PASSWORD=$KS_PASS apksigner sign --ks "$SF_KEYSTORE_FILE" --ks-type PKCS12 \
    --ks-key-alias "$SF_KEY_ALIAS" --ks-pass env:SF_KEYSTORE_PASSWORD --v4-signing-enabled false \
    --out "$signed" "$aligned"; then
    die "apksigner could not sign $BASE.unsigned.apk"
  fi
  KS_PASS=''
  unset KS_PASS
  echo "signed; the password is dropped"

  maps_mode
  check_apk "$signed" "$in_map"

  if [ "$FAILED" -gt 0 ] && [ "$REHEARSAL" != 1 ]; then
    die "$FAILED check(s) failed: this APK is NOT released and nothing was copied to $OUT"
  fi

  step "Copying results to $OUT"
  cp "$signed" "$OUT/$BASE.apk"
  if [ -s "$in_map" ]; then cp "$in_map" "$OUT/$BASE.js.map"; fi
  (cd "$OUT" && sha256sum "$BASE.apk" > "$BASE.apk.sha256")
  APK_SHA256=$(cut -d ' ' -f 1 "$OUT/$BASE.apk.sha256")
  APK_BYTES=$(stat -c %s "$OUT/$BASE.apk")
  {
    echo "Smart Fleet APK build record (apps/mobile/scripts/android/build-apk.sh)"
    echo "file:          $BASE.apk"
    echo "sha256:        $APK_SHA256"
    echo "size:          $APK_BYTES bytes"
    echo "commit:        $full_sha"
    echo "app:           $VARIANT, eas.json profile $VARIANT-$PROFILE"
    echo "version:       $EXPECT_VERSION (versionCode $EXPECT_CODE)"
    echo "server:        $EXPECT_API_URL"
    echo "signer SHA256: $EXPECT_CERT, $KEY_NAME"
    echo "maps:          $MAPS"
    echo "rehearsal:     $([ "$REHEARSAL" = 1 ] && echo 'YES: not for release' || echo no)"
    echo "step 1 build:  network on, no key, no password; $(rec_value seconds) s, peak memory" \
      "$(rec_value peak_memory), finished $(rec_value finished_utc)"
    echo "               unsigned APK sha256 $(rec_value unsigned_sha256); app config check: $(rec_value preflight)"
    echo "step 2 sign:   --network none, the one key file; zipalign -p $ZIP_ALIGN, apksigner; $SECONDS s," \
      "finished $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "toolchain:     $(rec_value toolchain)"
    echo
    echo "checks ($FAILED failed):"
    printf '  %s\n' "${CHECKS[@]}"
    echo
    echo "permissions:"
    sed 's/^/  /' "$c/permissions.txt"
    echo
    echo "aapt2 dump badging (first lines):"
    grep -E "^(package|sdkVersion|targetSdkVersion|application-label|native-code):" "$c/badging.txt" | sed 's/^/  /'
  } > "$OUT/$BASE.build.txt"

  step "Done in ${SECONDS}s (peak memory $(peak_memory))"
  ls -l "$OUT/$BASE".*
  if [ "$FAILED" -gt 0 ]; then
    banner "REHEARSAL: $FAILED check(s) failed (listed above and in $BASE.build.txt)." \
      "These files are NOT a release. Never hand out a -REHEARSAL APK."
  fi
}

# check_apk <signed apk> <source map>: every check on the APK; sets CHECKS and FAILED.
check_apk() {
  local apk=$1 map=$2 c=$WORK/check pkg_line updates_enabled maps_in_manifest maps_given marker cleartext network_config
  step "Checking the APK"
  CHECKS=()
  FAILED=0
  pass() { CHECKS+=("PASS  $1"); printf '  PASS  %s\n' "$1"; }
  fail() { CHECKS+=("FAIL  $1"); printf '  FAIL  %s\n' "$1"; FAILED=$((FAILED + 1)); }
  expect() { if [ "$2" = "$3" ]; then pass "$1: $2"; else fail "$1: got '$2', expected '$3'"; fi; }

  # Signer: exactly one, and it is our certificate (never the public debug key).
  if apksigner verify --verbose --print-certs "$apk" > "$c/apksigner.txt" 2>&1; then
    pass "apksigner verify ($(grep -o 'Verified using v[0-9] scheme[^:]*: true' "$c/apksigner.txt" | sed 's/Verified using //;s/ scheme.*//' | paste -sd, -))"
  else
    fail "apksigner verify: $(head -n 3 "$c/apksigner.txt")"
  fi
  expect "signers" "$(grep -c '^Signer #[0-9]* certificate SHA-256 digest:' "$c/apksigner.txt" || true)" 1
  expect "signing certificate SHA-256" \
    "$(sed -n 's/^Signer #1 certificate SHA-256 digest: //p' "$c/apksigner.txt" | tr 'a-f' 'A-F')" "$EXPECT_CERT"
  if zipalign -c -p "$ZIP_ALIGN" "$apk" > "$c/zipalign.txt" 2>&1; then
    pass "zipalign -c -p $ZIP_ALIGN (uncompressed .so files on 4 KiB pages)"
  else
    fail "zipalign -c -p $ZIP_ALIGN: $(grep -v '(OK' "$c/zipalign.txt" | head -n 2 | paste -sd ' ' -)"
  fi

  # Badging: package, launcher name, versions, minSdk, targetSdk, processors.
  aapt2 dump badging "$apk" > "$c/badging.txt"
  pkg_line=$(grep -m 1 '^package:' "$c/badging.txt" || true)
  expect "package" "$(sed -n "s/^package: name='\([^']*\)'.*/\1/p" <<< "$pkg_line")" "$APP_PACKAGE"
  expect "launcher name" "$(sed -n "s/^application-label:'\(.*\)'$/\1/p" "$c/badging.txt" | head -n 1)" "$APP_LABEL"
  expect "versionCode" "$(sed -n "s/.* versionCode='\([^']*\)'.*/\1/p" <<< "$pkg_line")" "$EXPECT_CODE"
  expect "versionName" "$(sed -n "s/.* versionName='\([^']*\)'.*/\1/p" <<< "$pkg_line")" "$EXPECT_VERSION"
  expect "minSdk" "$(sed -n "s/^sdkVersion:'\([^']*\)'.*/\1/p" "$c/badging.txt" | head -n 1)" "$MIN_SDK"
  expect "targetSdk" "$(sed -n "s/^targetSdkVersion:'\([^']*\)'.*/\1/p" "$c/badging.txt" | head -n 1)" "$TARGET_SDK"
  expect "native code" "$(sed -n 's/^native-code: //p' "$c/badging.txt" | sed 's/[[:space:]]*$//')" "$NATIVE_CODE"

  # Manifest: updates off, no old Expo project, the Maps key only when one was given, no plain http.
  aapt2 dump xmltree --file AndroidManifest.xml "$apk" > "$c/manifest.txt"
  meta_value() { # the android:value of <meta-data android:name="$1">, as aapt2 prints it
    awk -v want="$1" '
      /E: / { inmeta = ($0 ~ /E: meta-data/); name = ""; next }
      inmeta && /:name\(0x01010003\)=/ { s = $0; sub(/^[^"]*"/, "", s); sub(/".*$/, "", s); name = s }
      inmeta && name == want && /:value\(0x01010024\)=/ {
        s = $0; sub(/^.*:value\(0x01010024\)=/, "", s); sub(/ \(Raw: .*$/, "", s); gsub(/"/, "", s); print s; exit
      }' "$c/manifest.txt"
  }
  updates_enabled=$(meta_value expo.modules.updates.ENABLED)
  case $updates_enabled in
    false | 0 | 0x0 | '(type 0x12)0x0') pass "over-the-air updates off (expo.modules.updates.ENABLED=$updates_enabled)" ;;
    *) fail "over-the-air updates: expo.modules.updates.ENABLED='$updates_enabled', expected false (D1 = no)" ;;
  esac
  for marker in "${FORBIDDEN_IN_CONFIG[@]}"; do
    if grep -qF "$marker" "$c/manifest.txt"; then fail "manifest contains $marker"; else pass "manifest has no $marker"; fi
  done
  maps_in_manifest=$(meta_value com.google.android.geo.API_KEY)
  if [ -n "${GOOGLE_MAPS_ANDROID_API_KEY:-}" ]; then
    if [ "$maps_in_manifest" = "$GOOGLE_MAPS_ANDROID_API_KEY" ]; then pass "manifest has the given Maps key"; else fail "manifest lacks the given Maps key"; fi
  elif [ -z "$maps_in_manifest" ]; then
    pass "manifest has no Maps key (none given)"
  else
    fail "manifest has a Maps key although none was given"
  fi
  # Plain http (app.config.ts withoutCleartextTraffic): Android 9 and newer refuse it to this targetSdk unless
  # the manifest allows it, Android 8.0 and 8.1 only with usesCleartextTraffic="false" on <application>.
  # Android 7.0 and newer read a networkSecurityConfig instead of that attribute, so there must be none.
  cleartext=$(app_attribute "$c/manifest.txt" 0x010104ec)      # android:usesCleartextTraffic
  if [ "$cleartext" = false ]; then
    pass "manifest refuses plain http, also on Android 8 (usesCleartextTraffic=false)"
  else
    fail "manifest: usesCleartextTraffic='$cleartext', expected false (Android 8.0 and 8.1 allow plain http without it)"
  fi
  network_config=$(app_attribute "$c/manifest.txt" 0x01010527) # android:networkSecurityConfig
  if [ -z "$network_config" ]; then
    pass "manifest has no networkSecurityConfig (it would override usesCleartextTraffic)"
  else
    fail "manifest has networkSecurityConfig=$network_config, which overrides usesCleartextTraffic"
  fi
  # The permissions the APK asks for (uses-permission; a guard on one of its own components, such as
  # DUMP or BIND_JOB_SERVICE, is not one). Checked against the app config below.
  aapt2 dump permissions "$apk" > "$c/permissions-dump.txt"
  sed -n "s/^uses-permission\(-sdk-23\)\{0,1\}: name='\([^']*\)'.*/\2/p" "$c/permissions-dump.txt" | sort -u > "$c/permissions.txt"

  # Embedded app config: what the JS reads at run time (Constants.expoConfig: server address, variant).
  if unzip -p "$apk" assets/app.config > "$c/app.config.json" 2> /dev/null && [ -s "$c/app.config.json" ]; then
    maps_given=$([ -n "${GOOGLE_MAPS_ANDROID_API_KEY:-}" ] && echo 1 || echo 0)
    while IFS= read -r result; do
      case $result in PASS\ *) pass "${result#PASS }" ;; *) fail "${result#FAIL }" ;; esac
    done < <(node - "$c/app.config.json" "$EXPECT_API_URL" "$VARIANT" "$EXPECT_VERSION" "$maps_given" \
      "${FORBIDDEN_IN_CONFIG[*]} ${FORBIDDEN_HOSTS[*]}" "$c/permissions.txt" << 'NODE'
const [file, url, variant, version, mapsGiven, forbidden, permissionsFile] = process.argv.slice(2);
const text = require('fs').readFileSync(file, 'utf8');
const say = (ok, what) => console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
let c;
try { c = JSON.parse(text); } catch (e) { say(false, `assets/app.config is not JSON: ${e.message}`); process.exit(0); }
const extra = c.extra || {};
say(extra.apiBaseUrl === url, `embedded extra.apiBaseUrl: ${extra.apiBaseUrl}`);
say(extra.variant === variant, `embedded extra.variant: ${extra.variant}`);
say(c.version === version, `embedded version: ${c.version}`);
say(!(c.updates && c.updates.url), `embedded updates.url: ${(c.updates && c.updates.url) || 'none'}`);
for (const word of forbidden.split(' ')) say(!text.includes(word), `embedded config has no ${word}`);
if (variant === 'distributor') {
  // C6: the shop app shows the real map only when the build had a key; otherwise the no-map card.
  const want = mapsGiven === '1';
  say(extra.mapsEnabled === want, `embedded extra.mapsEnabled: ${extra.mapsEnabled} (expected ${want})`);
}
// Permissions: none the config blocks (android.blockedPermissions) and every one it lists (android.permissions).
const requested = new Set(require('fs').readFileSync(permissionsFile, 'utf8').split('\n').filter(Boolean));
const full = (name) => (name.includes('.') ? name : `android.permission.${name}`);
const blocked = ((c.android || {}).blockedPermissions || []).map(full);
const stillAsked = blocked.filter((name) => requested.has(name));
if (blocked.length === 0) say(false, 'embedded config blocks no permission (android.blockedPermissions is empty)');
else say(stillAsked.length === 0, stillAsked.length > 0 ? `APK still asks for blocked ${stillAsked.join(', ')}` : `APK asks for none of the ${blocked.length} blocked permissions`);
const missing = [...new Set(((c.android || {}).permissions || []).map(full))].filter((name) => !requested.has(name));
say(missing.length === 0, missing.length > 0 ? `APK lacks ${missing.join(', ')} from android.permissions` : 'APK asks for every permission in android.permissions');
NODE
    )
  else
    fail "assets/app.config is missing from the APK"
  fi

  # JS bundle: Hermes bytecode, no old update address, plus its source map. The server address is not
  # in the bundle: the JS reads it from the embedded app config above. (The bundle does hold
  # 'http://localhost:3000/api/v1', the unused fallback of src/api/appInfo.ts.)
  unzip -p "$apk" assets/index.android.bundle > "$c/index.android.bundle" 2> /dev/null || true
  expect "JS bundle is Hermes bytecode" "$(head -c 8 "$c/index.android.bundle" | od -An -tx1 | tr -d ' \n')" "c61fbc03c103191f"
  unzip -p "$apk" assets/app.manifest > "$c/app.manifest.json" 2> /dev/null || true
  for marker in "${FORBIDDEN_IN_CONFIG[@]}"; do
    if grep -aqF "$marker" "$c/index.android.bundle" "$c/app.manifest.json"; then
      fail "JS bundle or embedded update manifest contains $marker"
    else
      pass "JS bundle and embedded update manifest have no $marker"
    fi
  done
  if [ -s "$map" ]; then pass "JS source map present"; else fail "JS source map missing ($(basename "$map"))"; fi
}

check_key() {
  step "Key check box: no network; only the one key file"
  key_box
  KS_PASS=''
  unset KS_PASS
  echo "the key opens and matches $KEY_NAME"
}

mkdir -p "$WORK"
case $CMD in
  build) build_apk ;;
  sign) sign_apk ;;
  check-key) check_key ;;
esac
