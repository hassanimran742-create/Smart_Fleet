# Android build box: signed APKs for the shop and driver apps

Builds the two phone apps (shop = `distributor`, `driver`) as signed release APKs, on this PC, inside Docker. **Android only.**

```
committed code ──► Docker build box ──► <variant>-<version>-<sha7>.apk + .sha256 + .js.map + .build.txt
   (/repo, read-only)     (this folder)        signed with OUR key (one key file, read-only), checked, copied to /out
```

- No Expo, Google or Apple account is used. The box downloads only public packages: Debian, Google's Android SDK repository, npm and Maven.
- It builds a **commit**, never the files on disk. Commit first; the box exports that commit into a clean folder.
- Over-the-air updates are off (owner decision D1 = no). Every app change is a new APK.

## Files

| File | What it does |
|---|---|
| `Dockerfile` | The build box: Node 20, JDK 17, Android platform 34, build-tools 34.0.0, NDK 26.1.10909125, CMake 3.22.1, the Expo SDK 51 prebuild template 51.0.56. Every download is pinned by version and checksum. |
| `build-apk.sh` | One APK per run: export the commit, `npm ci`, the env from `eas.json`, `expo prebuild`, sign, `gradlew assembleRelease`, check, copy out. `build-apk.sh --help` lists its options. |
| `signing.gradle` | Signs the release with our key. The build stops if the key or its password is missing, so nothing is ever signed with the public debug key. |

## Where things live

| What | Where | Rule |
|---|---|---|
| Production key | `D:\smart-fleet\keys\smartfleet-release.p12` (alias `smartfleet`) | **Never in the repo: the repo is public.** Never on C: (Storage Sense deletes old files there). The owner keeps the master copy and 2 offline backups. Lose it and every phone must uninstall and reinstall. |
| Staging key | `D:\smart-fleet\keys\smartfleet-staging.p12` (alias `smartfleet-staging`) | A separate key, so a staging APK can never install over a client's app. |
| Key passwords | typed in at build time (`read -s`) | Never written to a file, never on the command line. A password saved in a file belongs in the owner's password manager, never in `D:\smart-fleet\keys` or any folder mounted into the box. |
| Google Maps key (shop app) | typed in at build time | Never written to a file. |
| Results | `D:\smart-fleet\releases\<version>\` | Plus an offline copy. Existing files are never overwritten. |
| Caches | Docker volumes `sf-android-gradle` and `sf-android-npm` | Inside Docker's disk on D:. Safe to delete; the next build downloads again. |

The `.p12` extension matters: the repo's `.gitignore` ignores `*.p12` and `*.jks`.

The keys' certificate fingerprints are public (every APK shows them). `build-apk.sh` pins the SHA-256s: a production build must be signed with the release key, a staging build with the staging key, and a rehearsal with neither.

| Key | SHA-256 (pinned in `build-apk.sh`) | SHA-1 (for the Google Maps key restriction) |
|---|---|---|
| release | `3E:3F:15:A3:1A:3E:CA:C4:1C:D6:3D:D1:F5:78:8A:1C:27:5C:10:D6:54:24:4D:E7:0F:08:E2:F6:2C:FD:F3:40` | `7F:32:68:91:6D:AC:77:94:62:5E:40:78:D9:BB:2F:4A:F6:46:80:08` |
| staging | `5B:82:F1:27:59:79:93:3A:AD:8D:69:99:D8:83:D8:DF:2F:08:E8:A7:DF:1B:4D:68:0D:BC:AC:CD:F3:7D:4B:A8` | `C9:22:A0:10:68:82:A5:75:3E:DA:C8:F4:66:96:A4:FF:CB:CD:6F:37` |

**The box sees one key file, never the keys folder.** Code from npm packages runs during the build (Gradle plugins, Metro, babel), so it must not see the other key or any password file. Mount the file itself (`-v D:/smart-fleet/keys/smartfleet-release.p12:/keys/smartfleet-release.p12:ro`). The build stops if anything else is next to the key.

### Environment variables

| Name | Needed | Meaning |
|---|---|---|
| `SF_KEYSTORE_FILE` | yes | The PKCS12 key file **inside the box**, e.g. `/keys/smartfleet-release.p12` |
| `SF_KEYSTORE_PASSWORD` | yes | Its password (typed in) |
| `SF_KEY_ALIAS` | yes | The key's alias, e.g. `smartfleet` |
| `SF_KEY_PASSWORD` | no | PKCS12 uses the store password for the key, so it defaults to `SF_KEYSTORE_PASSWORD` |
| `GOOGLE_MAPS_ANDROID_API_KEY` | shop app | Empty = the shop app is built **without a map**: the script sets `SF_NO_MAP=1`, prints a loud warning, and Add customer, New address and order tracking show the no-map card. Ignored for the driver app. |
| `SF_GRADLE_XMX`, `SF_GRADLE_WORKERS` | no | Gradle memory (default `3g`) and parallel workers (default `2`) |

The script sets the rest itself: `APP_VARIANT`, `EXPO_PUBLIC_API_BASE_URL` and `EXPO_PUBLIC_ENV` from the `eas.json` profile `<variant>-<profile>`, plus `SF_NATIVE_BUILD=1`, `EXPO_OFFLINE=1` and `EXPO_NO_TELEMETRY=1`.

## Once: build the box and make the keys

The two keys were made on 2026-12-10 (fingerprints above). The key commands below are for the record: a new key means putting its SHA-256 into `RELEASE_CERT_SHA256` or `STAGING_CERT_SHA256` in `build-apk.sh`, and rebuilding the box. Never replace the release key once an APK signed with it has been handed out.

Use Git Bash. `MSYS_NO_PATHCONV=1` stops Git Bash from rewriting `/keys`, `/out` and the like.

```bash
export MSYS_NO_PATHCONV=1
cd /d/smart-fleet/Smart_Fleet
docker build -t sf-android-builder:sdk51 apps/mobile/scripts/android
```

Make the production key (keytool asks for the password twice; nothing is shown). Only keytool runs here, no project code, so this one command may mount the keys folder:

```bash
mkdir -p /d/smart-fleet/keys
winpty docker run --rm -it -v D:/smart-fleet/keys:/keys sf-android-builder:sdk51 \
  keytool -genkeypair -v -storetype PKCS12 -keystore /keys/smartfleet-release.p12 \
    -alias smartfleet -keyalg RSA -keysize 4096 -validity 10000 \
    -dname "CN=<company name>, O=<company name>, C=PK"
```

For the staging key, use `/keys/smartfleet-staging.p12` and `-alias smartfleet-staging`.

Note each key's fingerprints (they are public and may be written down anywhere):

```bash
winpty docker run --rm -it -v D:/smart-fleet/keys/smartfleet-release.p12:/keys/smartfleet-release.p12:ro \
  sf-android-builder:sdk51 keytool -list -v -storetype PKCS12 -keystore /keys/smartfleet-release.p12 -alias smartfleet
```

- **SHA-256** goes to `--expect-cert-sha256` on every build, and later to Google's developer registration.
- **SHA-1** goes into the Google Maps key restriction (package `com.smartfleet.distributor` + SHA-1).

Rebuild the box after editing anything in this folder (only the last layer changes, a few seconds).

## Each release: two production APKs

```bash
export MSYS_NO_PATHCONV=1
cd /d/smart-fleet/Smart_Fleet
SHA=$(git rev-parse HEAD)            # the commit to build; check `git status` is clean and pushed
VERSION=1.0.0                        # must equal `version` in apps/mobile/app.config.ts
PROD_CERT=3E3F15A31A3ECAC41CD63DD1F5788A1C275C10D654244DE70F08E2F62CFDF340   # the release key
mkdir -p /d/smart-fleet/releases/$VERSION

read -rsp 'Release key password: ' SF_KEYSTORE_PASSWORD; echo; export SF_KEYSTORE_PASSWORD
read -rsp 'Google Maps key (Enter = no map): ' GOOGLE_MAPS_ANDROID_API_KEY; echo; export GOOGLE_MAPS_ANDROID_API_KEY

for VARIANT in distributor driver; do
  docker run --rm --memory=6g --memory-swap=8g \
    -v D:/smart-fleet/Smart_Fleet:/repo:ro \
    -v D:/smart-fleet/keys/smartfleet-release.p12:/keys/smartfleet-release.p12:ro \
    -v D:/smart-fleet/releases/$VERSION:/out \
    -v sf-android-gradle:/root/.gradle -v sf-android-npm:/root/.npm \
    -e SF_KEYSTORE_FILE=/keys/smartfleet-release.p12 -e SF_KEY_ALIAS=smartfleet \
    -e SF_KEYSTORE_PASSWORD -e GOOGLE_MAPS_ANDROID_API_KEY \
    sf-android-builder:sdk51 build-apk.sh --variant $VARIANT --profile production --sha $SHA \
      --expect-version $VERSION --expect-api-url https://api.smartfleetpk.com/api/v1 \
      --expect-cert-sha256 $PROD_CERT || break
done

unset SF_KEYSTORE_PASSWORD GOOGLE_MAPS_ANDROID_API_KEY
```

- `-e NAME` without `=value` hands the box the value from this shell, so the password is never on the command line or in a file.
- Mount the **main clone** `D:/smart-fleet/Smart_Fleet` at `/repo`, not a worktree. A worktree's `.git` points to a Windows path the box can't follow. Commits made in any worktree are in the main clone too.
- Build the two apps one after the other, never at the same time (memory).

**Staging APKs** (for the team's test phones): the same, with `--profile staging`, `--expect-api-url https://staging.smartfleetpk.com/api/v1`, the staging key file mounted instead (`-v D:/smart-fleet/keys/smartfleet-staging.p12:/keys/smartfleet-staging.p12:ro`), `SF_KEYSTORE_FILE=/keys/smartfleet-staging.p12`, `SF_KEY_ALIAS=smartfleet-staging`, `--expect-cert-sha256` with the staging key's SHA-256, and its password. The files end in `-staging`. A staging build signed with the release key (or the other way round) stops at once.

## What comes out

In `/out` (`D:\smart-fleet\releases\<version>\`), for example for the driver app:

| File | What |
|---|---|
| `driver-1.0.0-<sha7>.apk` | The signed APK (armeabi-v7a + arm64-v8a, so cheap 32-bit phones and new phones alike) |
| `driver-1.0.0-<sha7>.apk.sha256` | Its SHA-256, in `sha256sum` format; check it after every copy |
| `driver-1.0.0-<sha7>.js.map` | The JS source map, to read crash stack traces later. Keep it; don't publish it. |
| `driver-1.0.0-<sha7>.build.txt` | The record: commit, server, signer, maps, versions, every check, permissions |

## The checks (each one stops the build)

Before building:
- nothing but the key file is next to it in the box (one key file mounted, not the keys folder);
- the key matches the profile: production = the release key, staging = the staging key (SHA-256s pinned in `build-apk.sh`); a rehearsal refuses both;
- the key in `SF_KEYSTORE_FILE` has the certificate given in `--expect-cert-sha256`;
- the commit exists; `eas.json`'s profile sets the right `APP_VARIANT` and `EXPO_PUBLIC_ENV`, and an `https://` server address equal to `--expect-api-url` (a production build refuses a `staging` address, and the other way round);
- the commit's app config has the expected version, package, variant and server address.

On the APK:
- `apksigner verify --print-certs`: exactly one signer, with the expected SHA-256;
- `aapt2 dump badging`: package `com.smartfleet.<variant>`, versionCode = major×10000 + minor×100 + patch (1.0.0 → 10000), versionName, minSdk 26, targetSdk 34, native code `arm64-v8a` and `armeabi-v7a`;
- manifest: over-the-air updates off; no `u.expo.dev` and no old Expo project id; the Maps key there only when one was given;
- the embedded app config (`assets/app.config`, which the app reads at run time): the server address, variant and version; no `localhost`, `127.0.0.1`, `10.0.2.2` or `u.expo.dev`; for the shop app, `extra.mapsEnabled` true with a key and false without;
- the JS bundle is Hermes bytecode; it and the embedded update manifest have no `u.expo.dev` or old project id; its source map exists. The server address is not in the JS bundle itself: the JS reads it from the embedded app config. The bundle does contain `http://localhost:3000/api/v1`, the unused fallback in `src/api/appInfo.ts`.

### Rehearsal

`--rehearsal` builds a commit that is not ready for release, to prove the box works: every check runs and is reported, but a failed check doesn't stop the build, and the files end in `-REHEARSAL`. **Never hand out a `-REHEARSAL` APK.**

A rehearsal takes a **throwaway key** only, never the release or staging key, so its APK can't install over a real app:

```bash
mkdir -p /d/smart-fleet/rehearsal-key
winpty docker run --rm -it -v D:/smart-fleet/rehearsal-key:/k sf-android-builder:sdk51 \
  keytool -genkeypair -storetype PKCS12 -keystore /k/throwaway.p12 -alias throwaway \
    -keyalg RSA -keysize 2048 -validity 30 -dname "CN=Smart Fleet rehearsal"
```

Then run the build as above with `-v D:/smart-fleet/rehearsal-key/throwaway.p12:/keys/throwaway.p12:ro`, `SF_KEYSTORE_FILE=/keys/throwaway.p12`, `SF_KEY_ALIAS=throwaway`, its SHA-256, `--rehearsal`, and a scratch folder at `/out` (not `releases`). Delete the key and its APKs afterwards.

## Time, memory, disk

Every build exports the commit, runs `npm ci` and builds the native code from scratch (no stale build files). Measured on this PC (2026-12-10, driver app, Docker VM 8 CPUs / 8 GB):

| | Time | Notes |
|---|---|---|
| Build the box image (once) | 7 min | about 3 GB downloaded |
| First APK (empty caches) | 50 min | Gradle and its libraries downloaded first |
| Each APK after that | 18 min | of which Gradle 16 min |
| APK size | 48 MB | armeabi-v7a + arm64-v8a |

- Memory: the box runs with `--memory=6g --memory-swap=8g`, one Gradle JVM (`-Xmx3g`), no parallel projects, Kotlin inside Gradle and Metro with 2 workers; it peaked at 5.4 GB. Exit code 137 means it ran out of memory: stop other containers, or retry with `-e SF_GRADLE_WORKERS=1` or `-e SF_GRADLE_XMX=2560m`.
- The APK carries ARM code only: the build adds `abiFilters 'armeabi-v7a', 'arm64-v8a'`, because the prebuilt React Native libraries also carry x86 and x86_64 (emulators only; 88 MB instead of 48).
- Disk (inside Docker's disk on D:): the image is 5.7 GB; the Gradle and npm caches grow to a few GB.

## When something fails

| Message | Fix |
|---|---|
| `... is not a git repository` | Mount the main clone at `/repo` (not a worktree). |
| `commit ... is not in /repo` | Commit first; for a commit from another clone, `git fetch` it into the main clone. |
| `already exists` | A result with that name is already there; move it away. Released files are never overwritten. |
| `keytool can't open alias` | Wrong password, file or alias. |
| `holds more than the key` | The keys folder was mounted. Mount only the one key file (see the release command). |
| `--profile ... is signed with the ... key` | Wrong key for the profile: production needs `smartfleet-release.p12`, staging `smartfleet-staging.p12`. |
| `--rehearsal refuses the release and staging keys` | Make a throwaway key for the rehearsal (see Rehearsal). |
| `this commit's app config does not match` | The commit's `version` (or server address) differs from `--expect-version` (or `--expect-api-url`). |
| `NO GOOGLE MAPS KEY` banner | Not an error: the shop app is built without a map. Rebuild with the key to get the map. |
