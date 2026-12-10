#!/usr/bin/env bash
# Smart Fleet: build ONE signed release APK (Android only) inside the build box.
# Runs inside the image from the Dockerfile in this folder; README.md has the exact commands.
#
#   build-apk.sh --variant driver|distributor --profile production|staging --sha <commit> \
#                --expect-version 1.0.0 --expect-api-url https://api.smartfleetpk.com/api/v1 \
#                --expect-cert-sha256 <64 hex> [--rehearsal]
#
# Steps (any failure stops the build):
#  1. check the inputs: a production build is signed with the release key and a staging build
#     with the staging key (both SHA-256s are pinned below), and the keystore holds that certificate;
#  2. export exactly that COMMIT from the git repo mounted read-only at /repo into a clean folder,
#     so nothing uncommitted can get into an APK;
#  3. npm ci --ignore-scripts (the phone app needs no install scripts);
#  4. env from eas.json's "<variant>-<profile>" build profile, plus SF_NATIVE_BUILD=1. The shop app
#     without GOOGLE_MAPS_ANDROID_API_KEY gets SF_NO_MAP=1 (no map), with a loud warning;
#  5. expo prebuild --platform android --clean, with the template baked into the image (offline);
#  6. signing.gradle (our key, never the debug key), ARM code only (abiFilters), Gradle memory
#     limits, the Gradle 8.8 checksum;
#  7. ./gradlew assembleRelease for armeabi-v7a and arm64-v8a;
#  8. check the APK (signer, badging, manifest, embedded app config, JS bundle), then copy to /out:
#     <variant>-<version>-<sha7>.apk (staging builds end in -staging), its .sha256, the JS source
#     map (.js.map) and a .build.txt record. Existing files are never overwritten.
#
# --rehearsal: for proving the box on a commit that is not ready for release. Every check still
#   runs and is reported, but a failed check does not stop the build; the files end in -REHEARSAL.
#   It takes a throwaway key only (never the release or staging key). Never hand out a -REHEARSAL APK.
#
# Environment (secrets come in as environment variables only, never in a file):
#   SF_KEYSTORE_FILE, SF_KEYSTORE_PASSWORD, SF_KEY_ALIAS   required (signing.gradle); PKCS12 keystore
#   SF_KEY_PASSWORD                optional; defaults to SF_KEYSTORE_PASSWORD (PKCS12)
#   GOOGLE_MAPS_ANDROID_API_KEY    shop app only; empty = no map (SF_NO_MAP=1)
#   SF_GRADLE_XMX (default 3g), SF_GRADLE_WORKERS (default 2)   memory and parallelism
# Mounts: /repo (the main clone, read-only), the ONE key file at /keys/<name>.p12 (read-only; the
#   build stops if anything else is next to it), /out (results, writable).

set -Eeuo pipefail
umask 022

readonly MIN_SDK=26
readonly TARGET_SDK=34
readonly ABIS='armeabi-v7a,arm64-v8a'
readonly ABI_FILTERS="'armeabi-v7a', 'arm64-v8a'"
readonly NATIVE_CODE="'arm64-v8a' 'armeabi-v7a'"
readonly GRADLE_DIST_URL='https\://services.gradle.org/distributions/gradle-8.8-all.zip'
readonly GRADLE_DIST_SHA256='f8b4f4772d302c8ff580bc40d0f56e715de69b163546944f787c87abf209c961'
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

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=${SF_REPO:-/repo}
OUT=${SF_OUT:-/out}
WORK=${SF_WORK:-/work}
TEMPLATE=${SF_EXPO_TEMPLATE:-}
SIGNING_GRADLE=$SCRIPT_DIR/signing.gradle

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
# Secrets stay out of the steps that don't need them.
no_secrets() { env -u SF_KEYSTORE_PASSWORD -u SF_KEY_PASSWORD "$@"; }

# ---------------------------------------------------------------- 1. inputs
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

case $VARIANT in distributor | driver) ;; *) die "--variant must be distributor or driver" ;; esac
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
[ -n "$TEMPLATE" ] && [ -f "$TEMPLATE" ] || die "SF_EXPO_TEMPLATE ($TEMPLATE) is missing: run this inside the build box image"
[ -f "$SIGNING_GRADLE" ] || die "signing.gradle is missing next to this script"

for name in SF_KEYSTORE_FILE SF_KEYSTORE_PASSWORD SF_KEY_ALIAS; do
  [ -n "${!name:-}" ] || die "$name is not set (see README.md: the key stays in D:\\smart-fleet\\keys, the password is typed in)"
done
[ -f "$SF_KEYSTORE_FILE" ] && [ -r "$SF_KEYSTORE_FILE" ] ||
  die "SF_KEYSTORE_FILE=$SF_KEYSTORE_FILE is not a readable file inside the box (is the key file mounted?)"
# The box gets ONE key file, never the keys folder: code that runs during the build (app.config.ts,
# Gradle plugins from npm packages, Metro, babel) must not see the other key or a password file.
KEY_NEIGHBOURS=$(find "$(dirname "$SF_KEYSTORE_FILE")" -mindepth 1 -maxdepth 1 ! -samefile "$SF_KEYSTORE_FILE" -printf '%f ')
[ -z "$KEY_NEIGHBOURS" ] ||
  die "$(dirname "$SF_KEYSTORE_FILE") holds more than the key (${KEY_NEIGHBOURS:0:120}...). Mount ONLY the one key file," \
    "e.g. -v D:/smart-fleet/keys/smartfleet-release.p12:/keys/smartfleet-release.p12:ro, never the keys folder"

step "Checking the signing key"
if ! KS_LIST=$(keytool -list -v -storetype PKCS12 -keystore "$SF_KEYSTORE_FILE" \
  -storepass:env SF_KEYSTORE_PASSWORD -alias "$SF_KEY_ALIAS" 2>&1); then
  die "keytool can't open alias '$SF_KEY_ALIAS' in $SF_KEYSTORE_FILE with SF_KEYSTORE_PASSWORD: $(printf '%s' "$KS_LIST" | head -n 2)"
fi
KS_SHA256=$(printf '%s\n' "$KS_LIST" | sed -n 's/^[[:space:]]*SHA256:[[:space:]]*//p' | head -n 1 | tr -d ': ' | tr 'a-f' 'A-F')
[ "$KS_SHA256" = "$EXPECT_CERT" ] ||
  die "key '$SF_KEY_ALIAS' has certificate SHA-256 ${KS_SHA256:-<none>}, not the expected $EXPECT_CERT"
echo "key '$SF_KEY_ALIAS' certificate SHA-256 = $KS_SHA256 (as expected)"

GIT=(git -c safe.directory='*' -c core.autocrlf=false -c core.eol=lf -C "$REPO")
"${GIT[@]}" rev-parse --git-dir > /dev/null 2>&1 ||
  die "$REPO is not a git repository. Mount the main clone (D:/smart-fleet/Smart_Fleet), not a worktree"
FULL_SHA=$("${GIT[@]}" rev-parse --verify --quiet "${SHA_ARG}^{commit}") ||
  die "commit $SHA_ARG is not in $REPO. The box builds committed code only: commit first"
[[ $FULL_SHA == "$SHA_ARG"* ]] || die "commit $SHA_ARG resolved to $FULL_SHA"
SHA7=${FULL_SHA:0:7}

BASE="$VARIANT-$EXPECT_VERSION-$SHA7"
[ "$PROFILE" = staging ] && BASE="$BASE-staging"
[ "$REHEARSAL" = 1 ] && BASE="$BASE-REHEARSAL"
[ -d "$OUT" ] && [ -w "$OUT" ] || die "$OUT is not a writable folder (mount the results folder at /out)"
for f in "$OUT/$BASE.apk" "$OUT/$BASE.apk.sha256" "$OUT/$BASE.js.map" "$OUT/$BASE.build.txt"; do
  [ ! -e "$f" ] || die "$f already exists; move it away first (results are never overwritten)"
done

echo "commit $FULL_SHA, $VARIANT app, $PROFILE profile, version $EXPECT_VERSION (versionCode $EXPECT_CODE)"
[ "$REHEARSAL" = 1 ] && banner "REHEARSAL: failed checks are reported but do not stop the build." \
  "The files end in -REHEARSAL. Never hand them out."

# ---------------------------------------------------------------- 2. source
step "Exporting commit $SHA7 into a clean folder"
SRC=$WORK/src
rm -rf "$SRC" "$WORK/check"
mkdir -p "$SRC" "$WORK/check"
"${GIT[@]}" archive --format=tar "$FULL_SHA" | tar -x -C "$SRC"
MOBILE=$SRC/apps/mobile
[ -f "$MOBILE/app.config.ts" ] && [ -f "$MOBILE/eas.json" ] || die "commit $SHA7 has no apps/mobile/app.config.ts or eas.json"

# ---------------------------------------------------------------- 3. dependencies
step "npm ci (from the commit's package-lock.json)"
(cd "$SRC" && no_secrets env -u GOOGLE_MAPS_ANDROID_API_KEY npm ci --ignore-scripts --no-audit --no-fund --loglevel=error)
EXPO_CLI=$(cd "$MOBILE" && node -p "require.resolve('expo/bin/cli')")

# ---------------------------------------------------------------- 4. environment
step "Environment from eas.json build profile $VARIANT-$PROFILE"
node - "$MOBILE/eas.json" "$VARIANT-$PROFILE" > "$WORK/profile.env" << 'NODE'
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
if [ "$VARIANT" = distributor ]; then
  if [ -z "${GOOGLE_MAPS_ANDROID_API_KEY:-}" ]; then
    unset GOOGLE_MAPS_ANDROID_API_KEY
    export SF_NO_MAP=1
    MAPS='none: built WITHOUT a map (SF_NO_MAP=1)'
    banner "NO GOOGLE MAPS KEY (GOOGLE_MAPS_ANDROID_API_KEY is empty)." \
      "The shop app is built WITHOUT a map: SF_NO_MAP=1. Add customer, New address and" \
      "order tracking show the no-map card instead. Rebuild with the key to get the map."
  else
    [ "${SF_NO_MAP:-}" != 1 ] || die "GOOGLE_MAPS_ANDROID_API_KEY is set and SF_NO_MAP=1: choose one"
    unset SF_NO_MAP
    [[ $GOOGLE_MAPS_ANDROID_API_KEY =~ ^AIza[0-9A-Za-z_-]{35}$ ]] ||
      warn "GOOGLE_MAPS_ANDROID_API_KEY does not look like a Google API key (AIza + 35 characters)"
    MAPS='Google Maps key given (shown on the map screens)'
  fi
else
  unset GOOGLE_MAPS_ANDROID_API_KEY # the driver app has no map
  export SF_NO_MAP=1
  MAPS='n/a (the driver app has no map)'
fi
echo "  SF_NATIVE_BUILD=1; maps: $MAPS"

step "App config of this commit (expo config, offline)"
(cd "$MOBILE" && no_secrets node "$EXPO_CLI" config --type public --json) > "$WORK/check/config.public.json" ||
  die "app.config.ts refused this configuration (see the message above)"
PREFLIGHT=$(node - "$WORK/check/config.public.json" "$EXPECT_VERSION" "$VARIANT" "$EXPECT_API_URL" << 'NODE'
const [file, version, variant, url] = process.argv.slice(2);
const c = JSON.parse(require('fs').readFileSync(file, 'utf8'));
const out = [];
if (c.version !== version) out.push(`version is ${c.version}, expected ${version}`);
if ((c.android || {}).package !== `com.smartfleet.${variant}`) out.push(`android.package is ${(c.android || {}).package}`);
if ((c.extra || {}).variant !== variant) out.push(`extra.variant is ${(c.extra || {}).variant}`);
if ((c.extra || {}).apiBaseUrl !== url) out.push(`extra.apiBaseUrl is ${(c.extra || {}).apiBaseUrl}`);
console.log(out.join('; '));
NODE
)
if [ -n "$PREFLIGHT" ]; then
  [ "$REHEARSAL" = 1 ] || die "this commit's app config does not match: $PREFLIGHT"
  warn "app config does not match (rehearsal, continuing): $PREFLIGHT"
else
  echo "version, package, variant and API address match"
fi

# ---------------------------------------------------------------- 5. prebuild
step "expo prebuild --platform android --clean (template $(basename "$TEMPLATE"))"
(cd "$MOBILE" && no_secrets node "$EXPO_CLI" prebuild --platform android --clean --no-install --template "$TEMPLATE")
ANDROID=$MOBILE/android
[ -f "$ANDROID/app/build.gradle" ] && [ -f "$ANDROID/gradlew" ] || die "prebuild did not create android/app/build.gradle"

# ---------------------------------------------------------------- 6. signing and Gradle settings
step "Signing, Gradle limits and the Gradle checksum"
WRAPPER=$ANDROID/gradle/wrapper/gradle-wrapper.properties
grep -qxF "distributionUrl=$GRADLE_DIST_URL" "$WRAPPER" ||
  die "the template asks for another Gradle ($(grep distributionUrl "$WRAPPER")); update GRADLE_DIST_* in build-apk.sh"
printf 'distributionSha256Sum=%s\n' "$GRADLE_DIST_SHA256" >> "$WRAPPER"
WORKERS=${SF_GRADLE_WORKERS:-2}
[[ $WORKERS =~ ^[1-9][0-9]*$ ]] || die "SF_GRADLE_WORKERS must be a whole number"
# Only the two ARM processor types go into the APK. The prebuilt React Native libraries also carry
# x86 and x86_64 (emulators only); without this filter they double the APK (the first build: 88 MB).
cat >> "$ANDROID/app/build.gradle" << EOF

// Smart Fleet build box (build-apk.sh): ARM processors only; Metro with at most $WORKERS workers.
android { defaultConfig { ndk { abiFilters $ABI_FILTERS } } }
react { extraPackagerArgs = ["--max-workers", "$WORKERS"] }

// Smart Fleet release signing (build-apk.sh)
apply from: "$SIGNING_GRADLE"
EOF
# The Docker VM has about 8 GB, shared with other containers: one Gradle JVM, no parallel projects,
# Kotlin inside it (also for the included plugin builds, through -P below), no build cache.
# The last value of a key in gradle.properties wins.
cat >> "$ANDROID/gradle.properties" << EOF

# Smart Fleet build box (build-apk.sh)
org.gradle.jvmargs=-Xmx${SF_GRADLE_XMX:-3g} -XX:MaxMetaspaceSize=1g -Dfile.encoding=UTF-8
org.gradle.daemon=false
org.gradle.parallel=false
org.gradle.caching=false
org.gradle.workers.max=$WORKERS
kotlin.compiler.execution.strategy=in-process
reactNativeArchitectures=$ABIS
EOF

# ---------------------------------------------------------------- 7. build
step "gradlew assembleRelease ($ABIS)"
chmod +x "$ANDROID/gradlew"
(cd "$ANDROID" && ./gradlew --no-daemon --console=plain assembleRelease \
  -PreactNativeArchitectures="$ABIS" -Pkotlin.compiler.execution.strategy=in-process)
APK=$ANDROID/app/build/outputs/apk/release/app-release.apk
MAP=$ANDROID/app/build/generated/sourcemaps/react/release/index.android.bundle.map
[ -f "$APK" ] || die "Gradle finished but $APK is missing"

# ---------------------------------------------------------------- 8. checks
step "Checking the APK"
C=$WORK/check
CHECKS=()
FAILED=0
pass() { CHECKS+=("PASS  $1"); printf '  PASS  %s\n' "$1"; }
fail() { CHECKS+=("FAIL  $1"); printf '  FAIL  %s\n' "$1"; FAILED=$((FAILED + 1)); }
expect() { if [ "$2" = "$3" ]; then pass "$1: $2"; else fail "$1: got '$2', expected '$3'"; fi; }

# Signer: exactly one, and it is our certificate (never the public debug key).
if apksigner verify --verbose --print-certs "$APK" > "$C/apksigner.txt" 2>&1; then
  pass "apksigner verify ($(grep -o 'Verified using v[0-9] scheme[^:]*: true' "$C/apksigner.txt" | sed 's/Verified using //;s/ scheme.*//' | paste -sd, -))"
else
  fail "apksigner verify: $(head -n 3 "$C/apksigner.txt")"
fi
expect "signers" "$(grep -c '^Signer #[0-9]* certificate SHA-256 digest:' "$C/apksigner.txt" || true)" 1
expect "signing certificate SHA-256" \
  "$(sed -n 's/^Signer #1 certificate SHA-256 digest: //p' "$C/apksigner.txt" | tr 'a-f' 'A-F')" "$EXPECT_CERT"

# Badging: package, versions, minSdk, targetSdk, processors.
aapt2 dump badging "$APK" > "$C/badging.txt"
PKG_LINE=$(grep -m 1 '^package:' "$C/badging.txt" || true)
expect "package" "$(sed -n "s/^package: name='\([^']*\)'.*/\1/p" <<< "$PKG_LINE")" "com.smartfleet.$VARIANT"
expect "versionCode" "$(sed -n "s/.* versionCode='\([^']*\)'.*/\1/p" <<< "$PKG_LINE")" "$EXPECT_CODE"
expect "versionName" "$(sed -n "s/.* versionName='\([^']*\)'.*/\1/p" <<< "$PKG_LINE")" "$EXPECT_VERSION"
expect "minSdk" "$(sed -n "s/^sdkVersion:'\([^']*\)'.*/\1/p" "$C/badging.txt" | head -n 1)" "$MIN_SDK"
expect "targetSdk" "$(sed -n "s/^targetSdkVersion:'\([^']*\)'.*/\1/p" "$C/badging.txt" | head -n 1)" "$TARGET_SDK"
expect "native code" "$(sed -n 's/^native-code: //p' "$C/badging.txt" | sed 's/[[:space:]]*$//')" "$NATIVE_CODE"

# Manifest: updates off, no old Expo project, the Maps key only when one was given.
aapt2 dump xmltree --file AndroidManifest.xml "$APK" > "$C/manifest.txt"
meta_value() { # the android:value of <meta-data android:name="$1">, as aapt2 prints it
  awk -v want="$1" '
    /E: / { inmeta = ($0 ~ /E: meta-data/); name = ""; next }
    inmeta && /:name\(0x01010003\)=/ { s = $0; sub(/^[^"]*"/, "", s); sub(/".*$/, "", s); name = s }
    inmeta && name == want && /:value\(0x01010024\)=/ {
      s = $0; sub(/^.*:value\(0x01010024\)=/, "", s); sub(/ \(Raw: .*$/, "", s); gsub(/"/, "", s); print s; exit
    }' "$C/manifest.txt"
}
UPDATES_ENABLED=$(meta_value expo.modules.updates.ENABLED)
case $UPDATES_ENABLED in
  false | 0 | 0x0 | '(type 0x12)0x0') pass "over-the-air updates off (expo.modules.updates.ENABLED=$UPDATES_ENABLED)" ;;
  *) fail "over-the-air updates: expo.modules.updates.ENABLED='$UPDATES_ENABLED', expected false (D1 = no)" ;;
esac
for marker in "${FORBIDDEN_IN_CONFIG[@]}"; do
  if grep -qF "$marker" "$C/manifest.txt"; then fail "manifest contains $marker"; else pass "manifest has no $marker"; fi
done
MAPS_IN_MANIFEST=$(meta_value com.google.android.geo.API_KEY)
if [ -n "${GOOGLE_MAPS_ANDROID_API_KEY:-}" ]; then
  if [ "$MAPS_IN_MANIFEST" = "$GOOGLE_MAPS_ANDROID_API_KEY" ]; then pass "manifest has the given Maps key"; else fail "manifest lacks the given Maps key"; fi
elif [ -z "$MAPS_IN_MANIFEST" ]; then
  pass "manifest has no Maps key (none given)"
else
  fail "manifest has a Maps key although none was given"
fi
grep -o 'android\.permission\.[A-Z_]*' "$C/manifest.txt" | sort -u > "$C/permissions.txt" || true

# Embedded app config: what the JS reads at run time (Constants.expoConfig: server address, variant).
if unzip -p "$APK" assets/app.config > "$C/app.config.json" 2> /dev/null && [ -s "$C/app.config.json" ]; then
  MAPS_GIVEN=$([ -n "${GOOGLE_MAPS_ANDROID_API_KEY:-}" ] && echo 1 || echo 0)
  while IFS= read -r result; do
    case $result in PASS\ *) pass "${result#PASS }" ;; *) fail "${result#FAIL }" ;; esac
  done < <(node - "$C/app.config.json" "$EXPECT_API_URL" "$VARIANT" "$EXPECT_VERSION" "$MAPS_GIVEN" \
    "${FORBIDDEN_IN_CONFIG[*]} ${FORBIDDEN_HOSTS[*]}" << 'NODE'
const [file, url, variant, version, mapsGiven, forbidden] = process.argv.slice(2);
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
NODE
  )
else
  fail "assets/app.config is missing from the APK"
fi

# JS bundle: Hermes bytecode, no old update address, plus its source map. The server address is not
# in the bundle: the JS reads it from the embedded app config above. (The bundle does hold
# 'http://localhost:3000/api/v1', the unused fallback of src/api/appInfo.ts.)
unzip -p "$APK" assets/index.android.bundle > "$C/index.android.bundle" 2> /dev/null || true
expect "JS bundle is Hermes bytecode" "$(head -c 8 "$C/index.android.bundle" | od -An -tx1 | tr -d ' \n')" "c61fbc03c103191f"
unzip -p "$APK" assets/app.manifest > "$C/app.manifest.json" 2> /dev/null || true
for marker in "${FORBIDDEN_IN_CONFIG[@]}"; do
  if grep -aqF "$marker" "$C/index.android.bundle" "$C/app.manifest.json"; then
    fail "JS bundle or embedded update manifest contains $marker"
  else
    pass "JS bundle and embedded update manifest have no $marker"
  fi
done
if [ -s "$MAP" ]; then pass "JS source map present"; else fail "JS source map missing ($MAP)"; fi

if [ "$FAILED" -gt 0 ] && [ "$REHEARSAL" != 1 ]; then
  die "$FAILED check(s) failed: this APK is NOT released and nothing was copied to $OUT"
fi

# ---------------------------------------------------------------- 9. results
step "Copying results to $OUT"
cp "$APK" "$OUT/$BASE.apk"
[ -s "$MAP" ] && cp "$MAP" "$OUT/$BASE.js.map"
(cd "$OUT" && sha256sum "$BASE.apk" > "$BASE.apk.sha256")
APK_SHA256=$(cut -d ' ' -f 1 "$OUT/$BASE.apk.sha256")
APK_BYTES=$(stat -c %s "$OUT/$BASE.apk")
{
  echo "Smart Fleet APK build record (apps/mobile/scripts/android/build-apk.sh)"
  echo "file:          $BASE.apk"
  echo "sha256:        $APK_SHA256"
  echo "size:          $APK_BYTES bytes"
  echo "commit:        $FULL_SHA"
  echo "app:           $VARIANT, eas.json profile $VARIANT-$PROFILE"
  echo "version:       $EXPECT_VERSION (versionCode $EXPECT_CODE)"
  echo "server:        $EXPECT_API_URL"
  echo "signer SHA256: $EXPECT_CERT, $KEY_NAME"
  echo "maps:          $MAPS"
  echo "rehearsal:     $([ "$REHEARSAL" = 1 ] && echo 'YES: not for release' || echo no)"
  echo "built (UTC):   $(date -u +%Y-%m-%dT%H:%M:%SZ), $SECONDS s"
  echo "toolchain:     node $(node -v), $(java -version 2>&1 | head -n 1), build-tools 34.0.0," \
    "NDK 26.1.10909125, CMake 3.22.1, $(basename "$TEMPLATE" .tgz), Gradle 8.8"
  echo
  echo "checks ($FAILED failed):"
  printf '  %s\n' "${CHECKS[@]}"
  echo
  echo "permissions:"
  sed 's/^/  /' "$C/permissions.txt"
  echo
  echo "aapt2 dump badging (first lines):"
  grep -E "^(package|sdkVersion|targetSdkVersion|application-label|native-code):" "$C/badging.txt" | sed 's/^/  /'
} > "$OUT/$BASE.build.txt"

step "Done in ${SECONDS}s"
ls -l "$OUT/$BASE".*
if [ "$FAILED" -gt 0 ]; then
  banner "REHEARSAL: $FAILED check(s) failed (listed above and in $BASE.build.txt)." \
    "These files are NOT a release. Never hand out a -REHEARSAL APK."
fi
