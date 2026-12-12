# Android build box: signed APKs for the shop and driver apps

Builds the two phone apps (shop = `distributor`, `driver`) as signed release APKs, on this PC, inside Docker. **Android only.**

| App | `--variant` | Android id (package) | Name on the phone | Served as |
|---|---|---|---|---|
| Shop | `distributor` | `com.smartfleetpk.shop` | Smart Fleet Shop | `shop.apk` |
| Driver | `driver` | `com.smartfleetpk.driver` | Smart Fleet Driver | `driver.apk` |

- The ids come from `apps/mobile/app.config.ts` and are the same for production, staging and rehearsal builds; only the signing key differs. A phone can have both apps.
- **The ids never change.** Another id is another app: every phone would have to delete the app and install again. The pilot's `com.smartfleet.distributor` / `.driver` ("LPG Management") were dropped on 2026-12-11 because the old developer's key also signed them.

```
committed code ──► step 1: build ──────► unsigned APK ──► step 2: sign ──────────► <variant>-<version>-<sha7>.apk
  (/repo, read-only)   network on            (hand-off)        no network               + .sha256 + .js.map + .build.txt
                       NO key, NO password                     the ONE key file (read-only), Google's tools only
```

- No Expo, Google or Apple account is used. Step 1 downloads only public packages: Debian, Google's Android SDK repository, npm and Maven. Step 2 has no network at all.
- It builds a **commit**, never the files on disk. Commit first; the box exports that commit into a clean folder.
- Over-the-air updates are off (owner decision D1 = no). Every app change is a new APK.

## Files

| File | What it does |
|---|---|
| `Dockerfile` | The build box: Node 20, JDK 17, Android platform 34, build-tools 34.0.0, NDK 26.1.10909125, CMake 3.22.1, the Expo SDK 51 prebuild template 51.0.56. Every download is pinned by version and checksum. |
| `build-apk.sh` | Runs inside the box, one APK per run. `build` (step 1): export the commit, `npm ci`, the env from `eas.json`, `expo prebuild`, `gradlew assembleRelease` **unsigned**. `sign` (step 2): `zipalign`, `apksigner sign`, every check, copy out. `check-key`: step 2's key checks alone. `build-apk.sh --help` lists its options. |
| `run-build.sh` | Runs on this PC, in Git Bash: the key check, step 1 and step 2 for one app or both, each a separate `docker run` with only the mounts it needs. `run-build.sh --help` lists its options. |

## Where things live

| What | Where | Rule |
|---|---|---|
| Production key | `D:\smart-fleet\keys\smartfleet-release.p12` (alias `smartfleet`) | **Never in the repo: the repo is public.** Never on C: (Storage Sense deletes old files there). The owner keeps the master copy and 2 offline backups. Lose it and every phone must uninstall and reinstall. |
| Staging key | `D:\smart-fleet\keys\smartfleet-staging.p12` (alias `smartfleet`, like the release key) | A separate key, so a staging APK can never install over a client's app. |
| Key passwords | typed in at build time (`read -s` in `run-build.sh`) | Never written to a file, never on a command line, never in step 1. A password saved in a file belongs in the owner's password manager, never in `D:\smart-fleet\keys` or any folder mounted into the box. |
| Google Maps key (shop app) | typed in at build time | Never written to a file. It ends up in the APK's manifest; in Google Cloud it is restricted to Android apps: `com.smartfleetpk.shop` with the release key's SHA-1, and with the staging key's SHA-1 for staging builds. |
| Production results | `D:\smart-fleet\releases\<version>\` | The only APKs that are ever published (see "Which file is published"). Plus an offline copy. Existing files are never overwritten. |
| Staging results | `D:\smart-fleet\releases\<version>\staging\` | The team's 2 test phones only. Never published. |
| Rehearsal results | `D:\smart-fleet\releases\<version>\rehearsal\` | Never handed out. Delete them after the rehearsal. |
| Step 1's hand-off | `D:\smart-fleet\build-work\<name>\` | The unsigned APK, its source map and a short record. `run-build.sh` deletes it after step 2. An unsigned APK can't be installed. |
| Caches | Docker volumes `sf-android-gradle` and `sf-android-npm` | Inside Docker's disk on D:. Safe to delete; the next build downloads again. Step 1 only. |

The `.p12` extension matters: the repo's `.gitignore` ignores `*.p12` and `*.jks`.

The keys' certificate fingerprints are public (every APK shows them). `build-apk.sh` pins the SHA-256s: a production build must be signed with the release key, a staging build with the staging key, and a rehearsal with neither.

| Key | SHA-256 (pinned in `build-apk.sh`) | SHA-1 (for the Google Maps key restriction) |
|---|---|---|
| release | `3E:3F:15:A3:1A:3E:CA:C4:1C:D6:3D:D1:F5:78:8A:1C:27:5C:10:D6:54:24:4D:E7:0F:08:E2:F6:2C:FD:F3:40` | `7F:32:68:91:6D:AC:77:94:62:5E:40:78:D9:BB:2F:4A:F6:46:80:08` |
| staging | `5B:82:F1:27:59:79:93:3A:AD:8D:69:99:D8:83:D8:DF:2F:08:E8:A7:DF:1B:4D:68:0D:BC:AC:CD:F3:7D:4B:A8` | `C9:22:A0:10:68:82:A5:75:3E:DA:C8:F4:66:96:A4:FF:CB:CD:6F:37` |

### The key never meets the build

Step 1 runs code we didn't write, with the network on: npm packages (`app.config.ts` plugins, Metro, babel), Gradle plugins from npm packages, Maven libraries, and the node processes Gradle starts. A bad or hijacked package could read anything in that box and send it out. So the key and its password are never in it:

- **Step 1** gets no key file and no password. Gradle builds the release **unsigned** (`signingConfig = null`, so never the public debug key either). `build-apk.sh build` stops if any variable named `*PASS*`, `*KEYSTORE*` or `SF_KEY_*` is set, or if anything is mounted besides `/repo`, `/handoff` and the two cache volumes.
- **Step 2** is a separate `docker run --network none`. It sees only step 1's hand-off folder (read-only), the **one** key file (read-only) and the results folder; `build-apk.sh sign` stops if the box has a network or any other mount. No project or npm code runs in it: keytool, zipalign, apksigner and aapt2 handle the APK and the key, and Node only reads the APK's embedded JSON config, after the password is gone.
- Mount the key file itself, never the keys folder (`-v D:/smart-fleet/keys/smartfleet-release.p12:/keys/smartfleet-release.p12:ro`). Step 2 stops if the key isn't mounted as one file or anything is next to it.
- The password goes into the key check and step 2 on the container's standard input (`docker run -i`), not with `-e`: Docker keeps `-e` values in the container's saved settings while the container exists. Inside, only keytool and apksigner get it (`--ks-pass env:SF_KEYSTORE_PASSWORD`, for that one command), and it is dropped right after signing.
- Step 1 can still put something bad **into the APK**; that is what the commit, the lock file and step 2's checks are for. What it can no longer do is read the key or the password.

### Environment variables

`run-build.sh` asks for the key password and, for the shop app, the Google Maps key. It sets everything the box needs. Optional, on the PC:

| Name | Meaning |
|---|---|
| `SF_KEYSTORE_PASSWORD` | The key password, when it should not be asked for. It still goes to the box on standard input, never with `-e`. |
| `GOOGLE_MAPS_ANDROID_API_KEY` | The shop app's Maps key, when it should not be asked for. Empty = the shop app is built **without a map**: `SF_NO_MAP=1`, a loud warning, and Add customer, New address and order tracking show the no-map card. Ignored for the driver app. |
| `SF_GRADLE_XMX`, `SF_GRADLE_WORKERS` | Gradle memory (default `3g`) and parallel workers (default `2`), step 1 only |
| `SF_RELEASES_DIR`, `SF_BUILD_WORK`, `SF_KEYS_DIR`, `SF_REPO_DIR`, `SF_BUILDER_IMAGE` | The folders (`D:/smart-fleet/releases`, `D:/smart-fleet/build-work`, `D:/smart-fleet/keys`, the main clone `D:/smart-fleet/Smart_Fleet`) and the image (`sf-android-builder:sdk51`) |

Inside the box, step 2 and the key check take `SF_KEYSTORE_FILE` (the key file in the box, e.g. `/keys/smartfleet-release.p12`), `SF_KEY_ALIAS` and the password (`SF_KEYSTORE_PASSWORD`, or one line on standard input). PKCS12 uses the store password for the key too. `build-apk.sh` sets the rest itself: `APP_VARIANT`, `EXPO_PUBLIC_API_BASE_URL` and `EXPO_PUBLIC_ENV` from the `eas.json` profile `<variant>-<profile>`, plus `SF_NATIVE_BUILD=1`, `EXPO_OFFLINE=1` and `EXPO_NO_TELEMETRY=1`.

## Once: build the box and make the keys

The two keys were made on 2026-12-10 (fingerprints above). The key commands below are for the record: a new key means putting its SHA-256 into `RELEASE_CERT_SHA256` or `STAGING_CERT_SHA256` in `build-apk.sh`, and rebuilding the box. Never replace the release key once an APK signed with it has been handed out.

Use Git Bash. `MSYS_NO_PATHCONV=1` stops Git Bash from rewriting `/keys`, `/out` and the like (`run-build.sh` sets it itself).

```bash
export MSYS_NO_PATHCONV=1
cd /d/smart-fleet/Smart_Fleet
docker build -t sf-android-builder:sdk51 apps/mobile/scripts/android
```

Make the production key (keytool asks for the password twice; nothing is shown). Only keytool runs here, no project code, so this one command may mount the keys folder:

```bash
mkdir -p /d/smart-fleet/keys
winpty docker run --rm -it --network none -v D:/smart-fleet/keys:/keys sf-android-builder:sdk51 \
  keytool -genkeypair -v -storetype PKCS12 -keystore /keys/smartfleet-release.p12 \
    -alias smartfleet -keyalg RSA -keysize 4096 -validity 10000 \
    -dname "CN=<company name>, O=<company name>, C=PK"
```

For the staging key, use `/keys/smartfleet-staging.p12` and the same alias `smartfleet`.

Note each key's fingerprints (they are public and may be written down anywhere):

```bash
winpty docker run --rm -it --network none -v D:/smart-fleet/keys/smartfleet-release.p12:/keys/smartfleet-release.p12:ro \
  sf-android-builder:sdk51 keytool -list -v -storetype PKCS12 -keystore /keys/smartfleet-release.p12 -alias smartfleet
```

- **SHA-256** is pinned in `build-apk.sh` (above), and goes to Google's developer registration later.
- **SHA-1** goes into the Google Maps key restriction: package `com.smartfleetpk.shop` + this SHA-1, one line per key (the driver app has no map).

Rebuild the box after editing `build-apk.sh` or the `Dockerfile` (only the last layer changes, a few seconds). The box runs its own copy of `build-apk.sh`, made when it was built, and `run-build.sh` refuses a box whose copy differs from the one next to it. `run-build.sh` runs on the PC and needs no rebuild. Nothing of the app is in the box (`app.config.ts`, `package.json`, its code): step 1 reads them from the commit, so a change there needs no rebuild.

## Each release: two production APKs

```bash
cd /d/smart-fleet/Smart_Fleet
SHA=$(git rev-parse HEAD)            # the commit to build; check `git status` is clean and pushed
VERSION=1.2.0                        # must equal `version` in apps/mobile/app.config.ts
apps/mobile/scripts/android/run-build.sh --profile production --variant both --sha $SHA --version $VERSION
```

First it checks that the box holds the `build-apk.sh` next to it (one short `docker run` with no network; see Once: build the box). It asks once for the release key's password and the Google Maps key (Enter = no map), then builds the shop app and the driver app one after the other, never at the same time (memory). For each app it prints and runs three `docker run`s:

```bash
# key check: no network, the one key file; the password arrives on standard input (-i)
docker run --rm -i --network none --memory=1g \
  -v D:/smart-fleet/keys/smartfleet-release.p12:/keys/smartfleet-release.p12:ro \
  -e SF_KEYSTORE_FILE=/keys/smartfleet-release.p12 -e SF_KEY_ALIAS=smartfleet \
  sf-android-builder:sdk51 build-apk.sh check-key <args>
# step 1: network on, NO key, NO password
docker run --rm --memory=6g --memory-swap=8g \
  -v D:/smart-fleet/Smart_Fleet:/repo:ro -v D:/smart-fleet/build-work/<name>:/handoff \
  -v sf-android-gradle:/root/.gradle -v sf-android-npm:/root/.npm -e GOOGLE_MAPS_ANDROID_API_KEY \
  sf-android-builder:sdk51 build-apk.sh build <args>
# step 2: no network; the hand-off (read-only), the one key file (read-only), the results folder
docker run --rm -i --network none --memory=2g -v D:/smart-fleet/build-work/<name>:/in:ro \
  -v D:/smart-fleet/keys/smartfleet-release.p12:/keys/smartfleet-release.p12:ro \
  -e SF_KEYSTORE_FILE=/keys/smartfleet-release.p12 -e SF_KEY_ALIAS=smartfleet \
  -v D:/smart-fleet/releases/<version>:/out -e GOOGLE_MAPS_ANDROID_API_KEY \
  sf-android-builder:sdk51 build-apk.sh sign <args>
```

`<args>` is `--variant <variant> --profile production --sha <full commit> --expect-version <version> --expect-api-url https://api.smartfleetpk.com/api/v1 --expect-cert-sha256 <the release key's SHA-256>`, the same for all three.

- The main clone `D:/smart-fleet/Smart_Fleet` is mounted at `/repo`, not a worktree: a worktree's `.git` points to a Windows path the box can't follow. Commits made in any worktree are in the main clone too.
- If anything stops, fix the cause and run `run-build.sh` again; it starts step 1 afresh. Nothing reaches the results folder unless every check passed.
- For staging, step 2's results folder is `D:/smart-fleet/releases/<version>/staging`; for a rehearsal, `.../rehearsal` (see What comes out).

**Staging APKs** (for the team's test phones): the same with `--profile staging`. `run-build.sh` then takes the staging key (`smartfleet-staging.p12`, alias `smartfleet`), its pinned SHA-256 and `https://staging.smartfleetpk.com/api/v1`, asks for the staging key's password, and puts the results in `D:\smart-fleet\releases\<version>\staging\`. The files end in `-staging`. A staging build can't be signed with the release key, or the other way round.

## What comes out

Each kind in its own folder, so a staging or rehearsal APK never sits next to the production ones. Step 2 also refuses a results folder that holds APKs of another kind.

| Build | Folder | File names |
|---|---|---|
| production | `D:\smart-fleet\releases\<version>\` | `<variant>-<version>-<sha7>.*` |
| staging | `D:\smart-fleet\releases\<version>\staging\` | `<variant>-<version>-<sha7>-staging.*` |
| rehearsal | `D:\smart-fleet\releases\<version>\rehearsal\` | `<variant>-<version>-<sha7>[-staging]-REHEARSAL.*` |

For example, the production driver app:

| File | What |
|---|---|
| `driver-1.0.0-<sha7>.apk` | The signed APK (armeabi-v7a + arm64-v8a, so cheap 32-bit phones and new phones alike) |
| `driver-1.0.0-<sha7>.apk.sha256` | Its SHA-256, in `sha256sum` format; check it after every copy |
| `driver-1.0.0-<sha7>.js.map` | The JS source map, to read crash stack traces later. Keep it; don't publish it. |
| `driver-1.0.0-<sha7>.build.txt` | The record: commit, server, signer, maps, both steps (time, memory, the unsigned APK's sha256), versions, every check, the permissions the APK asks for |

### Which file is published

The download page (`https://smartfleetpk.com/app/`) serves two fixed names. They come from the **production** folder only:

| Served as | Is the file |
|---|---|
| `shop.apk` | `D:\smart-fleet\releases\<version>\distributor-<version>-<sha7>.apk` |
| `driver.apk` | `D:\smart-fleet\releases\<version>\driver-<version>-<sha7>.apk` |

Never a file ending in `-staging` or `-REHEARSAL`, and never anything from `staging\` or `rehearsal\`. A staging APK published as `shop.apk` would install on clients' phones and connect them to the staging server; getting them back means uninstalling again, because the production APK can't install over a different key. Before copying, its `.build.txt` must say `server: https://api.smartfleetpk.com/api/v1`, `rehearsal: no` and the release key; after every copy, check the `.sha256`.

## The checks (each one stops the build)

Before building (the key check, then step 1):
- the box's own `build-apk.sh` is the one next to `run-build.sh` (a box built before the script's last change would leave out its newer checks);
- the key check and step 2 have no network; only the one key file is mounted (not the keys folder), and nothing is next to it;
- the key matches the profile: production = the release key, staging = the staging key (SHA-256s pinned in `build-apk.sh`); a rehearsal refuses both;
- the key in `SF_KEYSTORE_FILE` opens with the password and has the certificate given in `--expect-cert-sha256`;
- step 1 has no key file and no password variable, and nothing mounted but `/repo`, `/handoff` and the caches;
- the commit exists; `eas.json`'s profile sets the right `APP_VARIANT` and `EXPO_PUBLIC_ENV`, and an `https://` server address equal to `--expect-api-url` (a production build refuses a `staging` address, and the other way round);
- the commit's app config has the expected version, package and name (`com.smartfleetpk.shop`, "Smart Fleet Shop"; `com.smartfleetpk.driver`, "Smart Fleet Driver"), variant and server address.

Step 2, before signing: the hand-off holds only step 1's three files, as plain files (a link there, say a `.js.map` pointing at `/keys/...`, would copy the key into the results); the APK from step 1 carries no signature (so never the debug key), and it is the APK step 1 recorded (same sha256). Then `zipalign -p 4` (every stored entry on a 4-byte boundary, the uncompressed native `.so` files on 4 KiB pages, as Android needs for minSdk 26) and `apksigner sign` (v1, v2 and v3 signatures, no v4). The script passes no `--v1-signing-enabled`, and apksigner then adds the old v1 (JAR) signature too, whatever the minSdk, so the APK carries `META-INF/MANIFEST.MF` and a `.SF` and `.RSA` named after the key alias, cut to 8 capitals: `SMARTFLE.SF` and `SMARTFLE.RSA` for the release and staging keys (alias `smartfleet`), `THROWAWA.*` for a rehearsal's throwaway key. Android 8.0 and newer check only the v2 or v3 signature, which is why `apksigner verify` (and the record) lists only v2 and v3. The v1 is unused and harmless; nothing in the build changes for it.

On the signed APK:
- `apksigner verify --print-certs`: exactly one signer, with the expected SHA-256;
- `zipalign -c -p 4`: still aligned after signing;
- `aapt2 dump badging`: package `com.smartfleetpk.shop` or `com.smartfleetpk.driver`, launcher name "Smart Fleet Shop" or "Smart Fleet Driver", versionCode = major×10000 + minor×100 + patch (1.0.0 → 10000), versionName, minSdk 26, targetSdk 34, native code `arm64-v8a` and `armeabi-v7a`;
- `aapt2 dump permissions`: none of the permissions the app config blocks (`android.blockedPermissions`: the microphone, "display over other apps", fingerprint; the driver app's photo and file access; the shop app's background location), and every one it lists (`android.permissions`);
- manifest: over-the-air updates off; no `u.expo.dev` and no old Expo project id; the Maps key there only when one was given; plain http refused: `android:usesCleartextTraffic="false"` on `<application>` (Android 9 and newer refuse plain http anyway, Android 8.0 and 8.1 only with it; `app.config.ts` writes it for production and staging builds) and no `android:networkSecurityConfig` (Android 7.0 and newer would read that instead);
- the embedded app config (`assets/app.config`, which the app reads at run time): the server address, variant and version; no `localhost`, `127.0.0.1`, `10.0.2.2` or `u.expo.dev`; for the shop app, `extra.mapsEnabled` true with a key and false without;
- the JS bundle is Hermes bytecode; it and the embedded update manifest have no `u.expo.dev` or old project id; its source map exists. The server address is not in the JS bundle itself: the JS reads it from the embedded app config. The bundle does contain `http://localhost:3000/api/v1`, the unused fallback in `src/api/appInfo.ts`.

### Rehearsal

`--rehearsal` builds a commit that is not ready for release, to prove the box works: every check runs and is reported, but a failed check doesn't stop the build, and the files end in `-REHEARSAL`. **Never hand out a `-REHEARSAL` APK.**

A rehearsal takes a **throwaway key** only, never the release or staging key, so its APK can't install over a real app:

```bash
mkdir -p /d/smart-fleet/rehearsal-key
winpty docker run --rm -it --network none -v D:/smart-fleet/rehearsal-key:/k sf-android-builder:sdk51 \
  keytool -genkeypair -storetype PKCS12 -keystore /k/throwaway.p12 -alias throwaway \
    -keyalg RSA -keysize 2048 -validity 30 -dname "CN=Smart Fleet rehearsal"
```

Then, with its SHA-256 (from `keytool -list -v`, as above):

```bash
apps/mobile/scripts/android/run-build.sh --rehearsal \
  --key D:/smart-fleet/rehearsal-key/throwaway.p12 --alias throwaway --cert <its SHA-256> \
  --profile production --variant distributor --sha $SHA --version $VERSION
```

The results go to `D:\smart-fleet\releases\<version>\rehearsal\`. Delete the key and that folder afterwards.

## Time, memory, disk

Every build exports the commit, runs `npm ci` and builds the native code from scratch (no stale build files). Measured on this PC (2026-12-10, driver app, Docker VM 8 CPUs / 8 GB):

| | Time | Notes |
|---|---|---|
| Build the box image (once) | 7 min | about 3 GB downloaded |
| First APK (empty caches) | 50 min | Gradle and its libraries downloaded first |
| Each APK after that | 18 min | of which Gradle 16 min |
| Key check, step 2 (sign and check) | seconds, under a minute | no network, no caches |
| APK size | 48 MB | armeabi-v7a + arm64-v8a |

- Memory: step 1 runs with `--memory=6g --memory-swap=8g`, one Gradle JVM (`-Xmx3g`), no parallel projects, Kotlin inside Gradle and Metro with 2 workers; it peaked at 5.4 GB. Exit code 137 means it ran out of memory: stop other containers, or retry with `SF_GRADLE_WORKERS=1` or `SF_GRADLE_XMX=2560m`. Step 2 runs with `--memory=2g`.
- The APK carries ARM code only: the build adds `abiFilters 'armeabi-v7a', 'arm64-v8a'`, because the prebuilt React Native libraries also carry x86 and x86_64 (emulators only; 88 MB instead of 48).
- Disk (inside Docker's disk on D:): the image is 5.7 GB; the Gradle and npm caches grow to a few GB.

## When something fails

| Message | Fix |
|---|---|
| `... is not a git repository` | Mount the main clone at `/repo` (not a worktree). |
| `commit ... is not in /repo` | Commit first; for a commit from another clone, `git fetch` it into the main clone. |
| `already exists` | A result with that name is already there; move it away. Released files are never overwritten. |
| `holds APKs of another kind` | The results folder of step 2 is the wrong one: production, staging and rehearsal each have their own (see What comes out). Use `run-build.sh`. |
| `keytool can't open alias` | Wrong password, file or alias. |
| `start it with docker run --network none` | The key check or step 2 was started with a network. Use `run-build.sh`. |
| `step 1 runs code from npm packages ...` or `Step 1 must not see anything else` | A key file or password was handed to step 1. Use `run-build.sh`: step 1 gets neither. |
| `The signing step must not see anything else` | Step 2 may see only `/in`, `/out` and the one key file. |
| `must be mounted as one file` or `holds more than the key` | The keys folder was mounted. Mount only the one key file (see the release command). |
| `already signed` or `is not the APK step 1 made` | The hand-off folder changed between the steps. Run `run-build.sh` again. |
| `may hold only plain files from step 1` | Step 1 left a link or a folder in the hand-off. Never expected from our build: treat the commit's packages as suspect, look at the link before deleting it, and tell the lead. |
| `a build box is already running` | Another build is running; build one app at a time (memory). |
| `was built from another build-apk.sh` | The box is older (or newer) than the `build-apk.sh` next to `run-build.sh`. Rebuild the box (Once: build the box), then run `run-build.sh` again. |
| `FAIL  manifest: usesCleartextTraffic=...` or `FAIL  manifest has networkSecurityConfig=...` | The APK would allow plain http on Android 8. The commit's `app.config.ts` lacks `withoutCleartextTraffic` (a commit from before 1.2.0), or a library added a network security config: look at it before building again. |
| `--profile ... is signed with the ... key` | Wrong key for the profile: production needs `smartfleet-release.p12`, staging `smartfleet-staging.p12`. |
| `--rehearsal refuses the release and staging keys` | Make a throwaway key for the rehearsal (see Rehearsal). |
| `this commit's app config does not match` | The commit's `version` (or server address) differs from `--expect-version` (or `--expect-api-url`), or its package or name isn't the app's own (see the table at the top). |
| `NO GOOGLE MAPS KEY` banner | Not an error: the shop app is built without a map. Rebuild with the key to get the map. |
