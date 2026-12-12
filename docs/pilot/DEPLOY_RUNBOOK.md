# Deploy runbook

For the IT person who deploys Smart Fleet.

- **On the new AWS account,** the database starts empty. Follow [Fresh start on a new AWS account](#fresh-start-on-a-new-aws-account): one deploy of the latest commit applies every migration.
- **The two-release sections further down** (release 1, the baseline; release 2, the switch-over) were for the old server, which held live data. That server is retired. Don't use their order on the new account; a few of their steps are reused below, by number.
- Day-to-day deploys, rollbacks, logs and OS updates: `infrastructure/aws/README.md`. The console steps: `infrastructure/aws/NEW_ACCOUNT_SETUP.md`.

## Fresh start on a new AWS account

The setup: one EC2 server (Caddy, the live and staging APIs, Redis), RDS PostgreSQL 16 with `smartfleet_prod` and `smartfleet_staging`, and S3 for the files. The hostnames stay `api.`, `staging.`, `admin.` and `admin-staging.` on the existing domain. The bare domain `smartfleetpk.com` serves the public site: the company page at `/` and the Android download page at `/app/` (`APP_UPDATE_URL`), with the APKs next to it (`infrastructure/aws/site/`, the Caddyfile's `smartfleetpk.com` block).

The phones: the launch apps are new Android APKs, version 1.2.0, installed from `https://smartfleetpk.com/app/`. They take **no over-the-air updates**: the old Expo account is removed from the app config. They are **new apps**, with their own Android ids and names: **Smart Fleet Shop** (`com.smartfleetpk.shop`) and **Smart Fleet Driver** (`com.smartfleetpk.driver`). So they install next to the old pilot apps ("LPG Management", "LPG Management Driver", `com.smartfleet.*`), never over them, and nothing signed by the old developer's key can update them. Each phone **deletes the old app and installs the new one**, and the server refuses every app below 1.0.0 from before Caddy starts (step 5). The delete is by hand and it matters: nothing forces the old app off, and the old developer's Expo projects can still change it over the air (step 8). Later versions of Smart Fleet Shop and Driver install over the installed app.

1. **Get a shell on the server: Session Manager, no SSH.** EC2 → Instances → `smartfleet-server` → **Connect** → **Session Manager** → **Connect**, then `sudo -i` (Docker and `/srv/smartfleet` need root).
   - Port 22 is closed. Session Manager needs no open port and no SSH key.
   - It closes an idle window after about 20 minutes. Run long jobs with `nohup`, as below.
   - https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager.html
2. **Set up the server files** as in `infrastructure/aws/README.md`, "Fresh start", steps 1-4: the clone (the repository is public: HTTPS, no deploy key), the compose file and the Caddyfile, `deploy.env`, `.env.prod` and `.env.staging`. Without an interactive shell, the lead does the same through Run Command from this PC (`NEW_ACCOUNT_SETUP.md`, Steps 15-16): the env files are filled from Parameter Store, **one whole line per key** (the staging template's placeholders end in `_STAGING`, so replacing only `REPLACE_ENCRYPTION_KEY` would leave `<key>_STAGING`, which the boot guards refuse).
3. **Deploy staging, then live.** It is one deploy of one commit, with no release order. On the empty databases, `prisma/scripts/migrate.sh` applies `0_baseline` and the seven migrations after it in one run (inc1a, inc1b, inc2, inc3, users_app_seen, flat_delivery_cost, owner_batch_1208).
   ```bash
   cd /srv/smartfleet/src && SHA=$(git rev-parse HEAD)
   nohup bash infrastructure/aws/deploy.sh staging "$SHA" > /srv/smartfleet/logs/deploy-first-staging.log 2>&1 &
   tail -f /srv/smartfleet/logs/deploy-first-staging.log
   ```
   - The log shows `BOOT_PREFLIGHT_OK`, `Applying migration` eight times, `healthy at commit <SHA>`, then the office website build, `website live at …` and `done at commit <SHA>`.
   - Then the same with `prod` (and `deploy-first-prod.log`). It takes an RDS snapshot first and reuses the image.
   - `migrate status` then shows `8 migrations found` and `Database schema is up to date!` (`. /srv/smartfleet/images.env`, then `docker run --rm --network smartfleet --env-file /srv/smartfleet/.env.prod "$IMAGE_PROD" npx prisma migrate status`).
   - If it stops: a `REFUSED` or `BOOT_REFUSED` line names what to fix, and nothing has changed. Release 2, step 11 explains `MIGRATION_BLOCKED` and `FAILED health check`.
4. **The office website is published by the same deploy.** `deploy.sh` builds `apps/admin-web` on the server in a throwaway `node` container, for that environment: `https://api.<domain>/api/v1` and `VITE_APP_ENV=live` for live, `https://staging.<domain>/api/v1` and `test` for staging. Then it points `/srv/smartfleet/site/admin/current` (or `admin-staging`) at the new build in one step. To publish only the website: `bash infrastructure/aws/deploy.sh prod <SHA> site`.
5. **Lock out the old apps, then DNS, then Caddy.**
   1. **Before Caddy starts**, set the lowest app versions to `1.0.0` on live and on staging. The APIs are reachable from outside only through Caddy, so no old app reaches them before this. The old pilot apps were built for `https://api.smartfleetpk.com/api/v1`, and an app that sends no version counts as `0.1.0`, so from now on every old app is refused (426) on its next call. Run it once with `--dry-run` added at the end (it checks and writes nothing), then as shown:
      ```bash
      . /srv/smartfleet/images.env
      for k in app.minVersion.distributor app.minVersion.driver; do
        docker run --rm --log-driver none --network smartfleet --env-file /srv/smartfleet/.env.prod "$IMAGE_PROD" \
          node dist/modules/settings/cli/set-setting.js --key "$k" --value '"1.0.0"' --reason "Launch: only the 1.0.0 apps"
      done
      ```
      Then the same with `.env.staging` and `"$IMAGE_STAGING"`. The API sees the change within 30 seconds: `docker exec smartfleet-api-prod wget -qO- http://localhost:3001/api/v1/app/config` shows `1.0.0` (staging: `smartfleet-api-staging`, port 3002).
   2. **DNS:** when all five names, `api`, `staging`, `admin`, `admin-staging` and the bare domain, answer with the Elastic IP from two public resolvers (`NEW_ACCOUNT_SETUP.md`, Step 21), run `sf-compose up -d caddy` and watch `sf-compose logs -f caddy` until each of the five has its certificate. Caddy has never run before this, so the command creates it. Never delete the `caddy_data` volume.
   3. **The public site:** `https://smartfleetpk.com/` is the company page and `https://smartfleetpk.com/app/` the download page (the live deploy copied both from the repo, and put the office help number in the company page's contact line once Office phone is set: [The public site and the APKs](#the-public-site-and-the-apks)). `curl -sI https://smartfleetpk.com/app/x.apk` of a test file shows `application/vnd.android.package-archive`. `bash infrastructure/aws/check-caddy-site.sh` runs the repo's Caddyfile in a local Caddy on a PC with Docker, before the server does: the routes, and the headers of every kind of answer (pages, files, Caddy's own errors, plain `http://`).
6. **The first office logins.** The empty database has no users. Create two named office logins (an office password can't be reset by another office login yet), inside the deployed image, on live and then on staging (`.env.staging`, `$IMAGE_STAGING`). The CLI reads no keyboard, so it runs **without `-it`**, also through Run Command, and its output goes to a file only root can read, never to the screen or the Run Command history:
   ```bash
   . /srv/smartfleet/images.env
   umask 077
   docker run --rm --log-driver none --network smartfleet --env-file /srv/smartfleet/.env.prod "$IMAGE_PROD" \
     node dist/modules/users/cli/create-office-user.js --name "<name>" --phone <phone> > /srv/smartfleet/pilot/office-1-prod.txt 2>&1
   ```
   Read the file once in a Session Manager shell, put the password in the password manager, then `shred -u` the file. Give the password to the person in person. A phone that already has a login is refused, and nothing is created.
7. **Check it:** release 2, step 4's three checks (health with the commit, the CORS preflight from `https://admin.<domain>`, the boot log's CORS line and no "Could not check bucket"). Then sign in to both websites, and upload and open a test photo on staging.
8. **Then release 2's steps 7 and 8, and the end of step 9:** switch the day-end sheet off while the data loads, load the pilot data (`pilot-setup.js --dry-run`, then the real run, output to a root-only file), then switch things on (step 9, sub-step 5). **Not** step 9's phone update: there is no over-the-air update and no JS 0.1.2 on the new account. Instead:
   - the lowest app versions are already `1.0.0` (step 5);
   - put the APKs on the download page and check them from outside ([The public site and the APKs](#the-public-site-and-the-apks)); with the 1.2.0 APKs, then raise the shop app's lowest version to `1.2.0` before any phone signs in (the command in [The 1.2.0 deploy](#the-120-deploy-2026-12-12), step 3: a 1.1.0 shop app closes on Add money with this server);
   - on every phone: **delete the old app** if it has one (Settings → Apps → **LPG Management** or **LPG Management Driver** → Uninstall), then install **Smart Fleet Shop** or **Smart Fleet Driver** from `https://smartfleetpk.com/app/` and sign in. The new app is another app (another Android id): it never replaces the old one, so check the old icon is gone. Left on a phone, the old app gets no sign-in (426 from step 5): the 0.1.0 JS shows "Delete this app and install Smart Fleet Shop or Driver from smartfleetpk.com/app.", and a phone that took JS 0.1.1 or 0.1.2 over the air shows its "Update the app" screen, whose "Get new version" opens the same page. Delete it all the same: installing the new app no longer forces it off the phone, and until the old developer deletes the 2 Expo projects or hands them over, whoever holds them can still change the old app over the air, for example to collect the passwords people type into it;
   - at the same visit, on every phone: check it has the **Play Store** app. Both apps find the phone's location only through Google Play services, which comes with the Play Store (phones sold without Google, such as newer Huawei phones, don't have it), and the shop app's map needs it too. Without it neither app can find the location: use another phone. On a **driver** phone, right after sign-in, Today asks for the location (tap **While using the app**) and, on Android 13 and newer, "Allow Smart Fleet Driver to send you notifications?": tap **Allow**. Then check that Settings → Apps → Smart Fleet Driver → Notifications is on, and turn it on there if the question was missed or answered "Don't allow": without it the "Sharing your location" notice never shows, and the app may never ask again (UX_MOBILE §7.2, Live location). Also set the app's battery to "Unrestricted" (same section). A driver phone on **Android 8.0** (Settings → About phone; for example a Galaxy S7) shares the location only while the app is open, never with the screen off: tell that driver to keep the app on screen while driving;
   - check every phone on the office website, Distributors and Drivers pages: **App: up to date** (hover: 1.2.0).
   Keep `MESSAGING_PROVIDER=mock` (the drivers share the customer's link by WhatsApp) until the owner picks an SMS company. Skip step 10: an empty database has no seeded logins.
9. **Later deploys:** from the lead's PC through Run Command (`ssm-run.sh <sha> "bash infrastructure/aws/deploy.sh staging '<sha>'"`, then `prod`), after CI is green on that exact commit; or from GitHub once it is set up (`NEW_ACCOUNT_SETUP.md`, Step 22b, and `infrastructure/aws/README.md`, "Deploying"). Staging first, always. A deploy that builds an image runs outside 09:00-21:00 Pakistan time once real clients use the system (the build shares the 2 GB server with live). `deploy.sh` never copies the Caddyfile or reinstalls the web check: a commit that changes `infrastructure/aws/Caddyfile` needs, after its live deploy, the copy, check and reload in `infrastructure/aws/README.md` ("Day to day"); one that changes `web-check.sh` needs its reinstall (README, "Web check"). Never delete or recreate the `caddy_data` volume.
10. **The server's own checks:** install the hourly web check and the weekly off-site dump (`infrastructure/aws/README.md`, "Web check" and "Off-site dump"), and add the `sf-web-check` alarm (`NEW_ACCOUNT_SETUP.md`, Step 20).
11. **Do the restore drill** below before real orders start, including the off-site dump and a rollback rehearsal on staging (`rollback.sh staging <previous image>`). An API image built from a commit before `e611385` can't run on this server: it has no Prisma engine for arm64 with OpenSSL 3, so the API never starts and the rollback waits out its health check with the API down. Never roll back to one (drill step 7).

### The public site and the APKs

- The pages are in the repo, `infrastructure/aws/site/` (`index.html`, the company page; `app/index.html`, the download page). Every live deploy copies them into `/srv/smartfleet/site/apex/`; it never deletes a file there and never touches an `.apk`.
  - **The company page's contact is the office help number** (owner, 2026-12-12; the old `hello@` address had no mailbox). The repository is public, so the number is never in it: the page has placeholders, and each live deploy fills them in from the live settings **Office phone** and **Office WhatsApp** (office website → Settings → Support; `support.phone`, `support.whatsApp`), each taken only as `+92` and 10 digits: "For business enquiries, call or WhatsApp 0300 1234567." with Call and WhatsApp links (only "call", and a Call link, without Office WhatsApp; both numbers when they differ). Without a usable Office phone the page goes out without a phone line, and the deploy log says why (never the number). If the live settings can't be read at that moment (the API doesn't answer), a served page that shows the number stays as it was, with a warning: publish again once the API answers. After the office changes either number, publish the page again: `deploy.sh prod <the live SHA> site` (the live SHA is the `version` of `https://api.smartfleetpk.com/api/v1/health`; `site` also rebuilds the office website at that same commit). The hourly web check fails if the page ever shows a placeholder or the old email.
- **Change the pages only in the repo**, then deploy live (`deploy.sh prod <sha> site` is enough). Never edit the served copy on the server: the next live deploy writes the repo's version over it (the served company page differs from the repo's only by its filled-in contact line, unless a deploy's warning said it stayed as it was). The same for the APKs: the served `shop.apk` and `driver.apk` change only through the steps below.
- The APKs are never in the repo. They go in `/srv/smartfleet/site/apex/app/` as `shop.apk` and `driver.apk` (the names the page links to). `/srv/smartfleet/site/app` is a link to that folder (bootstrap.sh and every live deploy make it), so a step that names `site/app/` lands in the same place.
- **Which build is which file.** The build box (`apps/mobile/scripts/android/build-apk.sh`) names its files `<variant>-<version>-<sha7>.apk`, each with its `.apk.sha256`:

  | Served as | The build's file |
  |---|---|
  | `shop.apk` | `distributor-<version>-<sha7>.apk` |
  | `driver.apk` | `driver-<version>-<sha7>.apk` |

  Never a file whose name ends in `-staging.apk` or `-REHEARSAL.apk`. A staging APK talks to the staging server and is signed with the staging key, a rehearsal APK with a throwaway key, under the same Android ids (`com.smartfleetpk.shop`, `com.smartfleetpk.driver`): a phone that installed either can't take the live APK over it ("App not installed"), so putting it right means deleting the app on each of those phones.
- With no SSH, move each one through the ops bucket: on the lead's PC, upload it to `s3://<ops bucket>/app/` and make a short-lived download link (`aws s3 presign … --expires-in 900`); on the server (Run Command or Session Manager), download it next to the served file as `<name>.apk.new`, check it, and only then put it in place:
  ```bash
  ( set -e
    cd /srv/smartfleet/site/apex/app
    curl -fsS -o shop.apk.new "<the presigned link>"
    # 1. The bytes the build made: the 64 hex digits from distributor-<version>-<sha7>.apk.sha256.
    echo "<sha256 from the build's .sha256>  shop.apk.new" | sha256sum -c -
    # 2. The app inside: the live server and the shop app (python3 comes with Amazon Linux 2023).
    python3 -c 'import json,sys,zipfile;e=json.loads(zipfile.ZipFile(sys.argv[1]).read("assets/app.config"))["extra"];sys.exit(0 if e["apiBaseUrl"]=="https://api.smartfleetpk.com/api/v1" and e["variant"]==sys.argv[2] else 1)' shop.apk.new distributor
    echo "shop.apk.new: the live shop app"
    # 3. In one step: a phone never gets half a file.
    mv -f shop.apk.new shop.apk
  )
  ```
  Paste the whole block, brackets included. `set -e` stops it at the first failed check, before the `mv`: the served `shop.apk` is untouched. The brackets run it in a child shell, so a failed check ends only that, never the Session Manager session, and `set -e` and the `cd` don't stay on afterwards. Then `rm -f /srv/smartfleet/site/apex/app/shop.apk.new` and find out why (usually the wrong file was uploaded). The same for `driver.apk`, with `driver-<version>-<sha7>.apk.sha256` and `driver.apk.new driver`. Then delete the S3 copies and their versions. The page and the APKs are served `no-cache`, so phones never get an old copy.
- **Then check them from outside, every time.** The server's copy can be right while the public address serves something else (a cached copy, the wrong name in DNS). So once both files are in place, download them the way a phone does, over mobile data: the lead's PC on a phone's hotspot with mobile data, not the office Wi-Fi and not the server. After joining the hotspot, in PowerShell, in a new empty folder (never in `D:\smart-fleet\releases\`, next to the build's own files); `ipconfig /flushdns` drops the addresses Windows kept from the office network:
  ```powershell
  ipconfig /flushdns
  curl.exe -fsSo shop.apk https://smartfleetpk.com/app/shop.apk
  curl.exe -fsSo driver.apk https://smartfleetpk.com/app/driver.apk
  Get-FileHash -Algorithm SHA256 shop.apk, driver.apk
  ```
  Each SHA-256 must be the one in the **production** build record, `D:\smart-fleet\releases\<version>\`: `distributor-<version>-<sha7>.apk.sha256` for `shop.apk`, `driver-<version>-<sha7>.apk.sha256` for `driver.apk` (capital letters don't matter). Never compare with a file from `staging\` or `rehearsal\`: those are other builds. If one differs, put the right file in place again (above) and check again; nobody installs until both match. Then delete that folder with its two copies.
- Update the version on `app/index.html` (in the repo) with each new APK, and deploy live once the new APKs are in place (every live deploy publishes the page, so it never names a version the download doesn't serve yet).
- The ops bucket's `app/` holds the APKs only for those minutes: the server role can't read it, which is why the link is presigned.

**Where the logs are**

| What | Where |
|---|---|
| The APIs | CloudWatch log groups `/smartfleet/prod` and `/smartfleet/staging` (kept 30 days); on the server `docker logs smartfleet-api-prod` |
| Deploys | `/srv/smartfleet/logs/` (the newest 30); CloudWatch `/smartfleet/system`, stream `<instance id>/deploy`; a GitHub deploy also prints the end of its log in the workflow run |
| Caddy and Redis | on the server only: `sf-compose logs caddy`, `sf-compose logs redis` |
| First boot | `/srv/smartfleet/bootstrap.log`; CloudWatch `/smartfleet/system` |
| Pre-deploy snapshots | RDS → Snapshots → Manual (`smartfleet-predeploy-*`); `/srv/smartfleet/snapshots.log` |
| Which image each API ran (the rollback target) | `/srv/smartfleet/images.log`: `<UTC time> <env> <previous image> -> <new image>`, one line per deploy or rollback |
| The web check and the off-site dump | `journalctl -u sf-web-check`, `journalctl -u sf-offsite-dump`; the metric `Smartfleet/Web WebCheckOK` and its alarm `sf-web-check` |

### The 1.2.0 deploy (2026-12-12)

The first deploy after 939f79d brings the 1.2.0 phone apps and the owner's decisions of 2026-12-12 (CHANGELOG): top-ups without bank details, the shop's drivers from the office's assignment, and the office help number on the company page; also a hardened Caddyfile. With the owner's OK for the push and the deploy, in this order:

1. **The 1.2.0 APKs first.** `build-apk.sh` changed, so rebuild the build box once (`apps/mobile/scripts/android/README.md`), then build both apps: each build record lists 36 checks for the shop app and 35 for the driver app, all PASS. Put them on the download page and check them from outside ([The public site and the APKs](#the-public-site-and-the-apks)) before the live deploy, which publishes the download page that names 1.2.0.
2. **Office phone and Office WhatsApp on live** (office website → Settings → Support): the office help number, so the live deploy puts it on the company page.
3. **Deploy staging, then live** (step 9), raising the shop app's lowest version to `1.2.0`: **on live just before its deploy**, once step 1 is done; on staging right after its health check. The old server runs a 1.2.0 app as it runs 1.1.0 today (Add money says "Top-ups aren't open yet. Call the office."), but a 1.1.0 shop app that reaches the new server opens Add money › How to pay without an account, and closes. **On live, after the deploy is too late:** the new API takes calls as soon as `deploy.sh` restarts it, minutes before the deploy ends (the health check, the tidy-up, the office website and the public site come after), and the setting takes up to 30 seconds more. The driver app's lowest version stays as it is.
   ```bash
   . /srv/smartfleet/images.env
   docker run --rm --log-driver none --network smartfleet --env-file /srv/smartfleet/.env.prod "$IMAGE_PROD" \
     node dist/modules/settings/cli/set-setting.js --key app.minVersion.distributor --value '"1.2.0"' --reason "1.2.0: top-ups without bank details"
   ```
   Staging: `.env.staging` and `"$IMAGE_STAGING"`. Before the live deploy, `"$IMAGE_PROD"` is the image live runs then (939f79d's has this command too). The API sees it within 30 seconds. A shop phone still on 1.1.0 then shows its update screen, whose "Get new version" opens the download page; 1.2.0 installs over 1.1.0. Near its end, the live deploy's log says "the company page shows the office help number …"; a warning there names why it doesn't and what to fix (usually step 2), then `deploy.sh prod <the live SHA> site`.
4. **`topup.account` stays null on live.** Don't set it: the owner wants no bank details shown. Staging may keep its dummy account; the rehearsal cases read it.
5. **The Caddyfile and the web check changed:** after the live deploy, copy, check and reload the Caddyfile, then reinstall the web check (step 9); the web check then shows 11 "ok" lines.

### Restore drill (before go-live, then every 3 months)

A backup counts only once a restore has worked. This costs about $0.03-0.05 (1-2 hours of a db.t4g.micro).

1. **RDS → Automated backups** → `smartfleet-db` → **Actions → Restore to point in time** → **Latest restorable time**. DB instance identifier `sf-restore-test`; `db.t4g.micro`, single zone, the `sf-db` security group (remove `default`), no public access. A restore always makes a new instance; the live one is not touched. Note how long it takes to become **Available**. https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIT.html
2. **Compare it with live**, in a root shell on the server. Put the restored instance's endpoint in `COPY`:
   ```bash
   URL=$(sed -n 's/^DATABASE_URL=//p' /srv/smartfleet/.env.prod | sed -e 's/schema=public&//' -e 's/[?&]schema=public$//')
   COPY=$(printf '%s' "$URL" | sed 's#@[^:/]*:5432/#@<sf-restore-test endpoint>:5432/#')
   Q="SELECT 'users', count(*) FROM users UNION ALL SELECT 'distributors', count(*) FROM distributors
      UNION ALL SELECT 'orders', count(*) FROM orders UNION ALL SELECT 'payments', count(*) FROM payments
      UNION ALL SELECT 'ledger_entries', count(*) FROM ledger_entries
      UNION ALL SELECT 'balances (paisa)', sum(advance_balance_paisa) FROM distributors"
   docker run --rm postgres:16-alpine psql "$URL" -c "$Q"
   docker run --rm postgres:16-alpine psql "$COPY" -c "$Q"
   ```
   The copy may have a few rows fewer than live (the ones made after the restore time), never more and never none. Check one shop's balance against the office website too.
3. **Delete `sf-restore-test`**: **Actions → Delete**, without a final snapshot.
4. **Once,** restore a `smartfleet-predeploy-*` snapshot the same way (**Snapshots → Manual → Actions → Restore snapshot**), check it, and delete it. https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_RestoreFromSnapshot.html
5. **Files:** in the live bucket (versioning is on), upload a test file to `restore-drill/`, delete it, turn on **Show versions**, and delete its **delete marker**: the file is back. Then delete the test file and its versions.
6. **The off-site dump:** run it once (`systemctl start sf-offsite-dump.service`; `journalctl -u sf-offsite-dump` ends with `done: … (sha256 …)`). On the lead's PC, download the newest `backups/smartfleet_prod-<time>.dump.enc` and its `.sha256` from the ops bucket to `D:\smart-fleet\backups\`, then follow the restore steps at the top of `infrastructure/aws/offsite-dump.sh`: check the `.sha256`, decrypt with the passphrase from the vault, restore into a scratch **PostGIS** container (`postgis/postgis:16-3.4`, or the PostGIS version RDS runs), run step 2's counts against it, then delete the container and the plain dump.
7. **A rollback, on staging** (for a release without a migration): deploy a newer commit to staging, then `bash /srv/smartfleet/src/infrastructure/aws/rollback.sh staging <the previous image from /srv/smartfleet/images.log>`. It ends with `rolled back: healthy at commit <sha>`. Note how long it took.
   - Only to an image built from `e611385` or later. An older one has no Prisma engine for this arm64 server (OpenSSL 3): it passes rollback.sh's checks, then the API never starts, and staging stays down until the health wait ends (about 150 s). The failed first staging deploy left one such image, `smartfleet-api:9b3059f`, and images.log names it as staging's previous image after the next deploy. Once staging runs `e611385` or later, remove it: `docker image ls smartfleet-api` shows the tag, then `docker image rm smartfleet-api:9b3059f` (rollback.sh then refuses it: not on this server). Rehearse only after a second good build exists.
8. Write down the date and the times in the team's notes.

---

## The old server: the two pilot releases

**These sections were for the old server, which ran af889bf with live data. That server is retired.** They are kept for reference. On the new AWS account, follow [Fresh start on a new AWS account](#fresh-start-on-a-new-aws-account) instead.

There were two releases, deployed in this order, each one to staging first and then to production:

| Release | What it does | Commit on branch `release/pilot` |
|---|---|---|
| **1, the baseline** | Records the live database's migration history. On a server that runs af889bf, it changes no table, no data and no app. | The first commit, "Release 1, the baseline: …" |
| **2, the switch-over** | Increments 1, 2 and 3 and the owner's batch of 2026-12-08: the new server, office website and phone apps (JS 0.1.2), and seven database migrations (flat_delivery_cost makes the delivery cost one amount per order; the last, owner_batch_1208, carries the batch). | The second commit, "Release 2: …" |

If release 2 is deployed to a database that hasn't had release 1, it stops with `DB_NOT_BASELINED: deploy the baseline release first` and changes nothing.

**The owner's batch of 2026-12-08** (changes 1–9: one trip for many orders, fewer at the door and Undo, "Customer had none", the driver sends the customer's link, text replies, customer contacts, cylinders by maker and serial, top-up screenshots; CHANGELOG "Owner batch, 2026-12-08") is part of release 2: its seventh migration and the phones' JS 0.1.2. If release 2 (six migrations, JS 0.1.1) is already live, follow [If release 2 is already live](#if-release-2-is-already-live) instead.

The steps were for the old AWS server: the EC2 host, with everything under `/srv/smartfleet`. For Railway, see [If live runs on Railway](#if-live-runs-on-railway). Run each command on the host as `ec2-user` (on the new server: a Session Manager root shell, `sudo -i`). On staging, use `.env.staging`, `smartfleet-api-staging`, port 3002 and `staging.smartfleetpk.com`. On production, use `.env.prod`, `smartfleet-api-prod`, port 3001 and `api.smartfleetpk.com`.

## Before you start

1. **Find out what runs today.**
   ```bash
   sudo git -C /srv/smartfleet/src log -1 --format='%H %s'
   docker inspect --format '{{.Name}} {{.Config.Image}}' smartfleet-api-prod smartfleet-api-staging
   ```
   Write down both images: they are what release 1 rolls back to.
   - The commit should be `af889bf…` "drivers: fix 500 on create when optional fields are blank".
   - An older commit means the old `main` runs; see release 1, step 6.
   - No `/srv/smartfleet` on this host means live isn't this AWS server.
2. **Get the two commit ids.** The branch must be on GitHub.
   ```bash
   sudo git -C /srv/smartfleet/src fetch origin release/pilot
   sudo git -C /srv/smartfleet/src log --format='%H %s' -2 FETCH_HEAD
   R1=<the full id of "Release 1, the baseline: …">
   R2=<the full id of "Release 2: …">
   ```
   `R1` and `R2` are shell variables: set them again in every new terminal.
3. **Pick a quiet hour, and tell the shops and drivers.** Release 2 takes about an hour with the phones. During its deploy, the old apps may show errors for a minute.

## Release 1: the baseline

1. **Take a database snapshot.** If staging and production are on one RDS instance, one snapshot covers both.
   ```bash
   SNAP=sf-before-release1-$(date -u +%Y%m%d-%H%M)
   aws rds create-db-snapshot --db-instance-identifier <the RDS instance> --db-snapshot-identifier $SNAP
   aws rds wait db-snapshot-available --db-snapshot-identifier $SNAP
   ```
   For a database that isn't on RDS, see [Snapshots and restores](#snapshots-and-restores).
2. **Put the new deploy script and compose file on the host (once).** `deploy.sh` runs from the host's copy of the repo, so check out release 1 there first:
   ```bash
   sudo git -C /srv/smartfleet/src checkout --force --detach $R1
   cd /srv/smartfleet
   sudo cp docker-compose.aws.yml docker-compose.aws.yml.before-release1
   sudo cp src/infrastructure/aws/docker-compose.aws.yml .
   ```
   - The new compose file takes each API's image from `/srv/smartfleet/images.env`, which `deploy.sh` writes. Pass that file to every compose command (`--env-file images.env`).
   - If the old copy had other changes, carry them over: compare the two files with `diff`. Don't carry over the `image:` lines.
3. **For production only, write `/srv/smartfleet/deploy.env`.**
   - Put `RDS_INSTANCE_ID=<the prod RDS instance>` in it. Add `AWS_REGION=<region>` when the region isn't ap-southeast-1.
   - The host's IAM role needs `rds:CreateDBSnapshot` and `rds:DescribeDBSnapshots`.
   - Before every production migration, `deploy.sh` takes an RDS snapshot. Without this file it refuses to deploy to production.
4. **The env files need no change for release 1.** It runs the af889bf app code, which needs no new variable.
5. **Deploy to staging, check it, then deploy to production.**
   ```bash
   sudo bash /srv/smartfleet/src/infrastructure/aws/deploy.sh staging $R1
   sudo bash /srv/smartfleet/src/infrastructure/aws/deploy.sh prod $R1
   ```
   - Each run builds the image, which is slow on a t3.micro.
   - The log shows `is from before Inc 1 (no boot guards): no env check`, then `Migration 0_baseline marked as applied.`
   - It ends with `==> [prod] healthy at commit <R1>`.
   - A second run of the same commit prints `No pending migrations to apply.`

   **Check it worked:**
   ```bash
   docker exec smartfleet-api-prod wget -qO- http://localhost:3001/api/v1/health
   ```
   It should show `"status":"ok"` and `"version":"<R1>"`.
   ```bash
   . /srv/smartfleet/images.env
   sudo docker run --rm --env-file /srv/smartfleet/.env.prod "$IMAGE_PROD" npx prisma migrate status
   ```
   It should end with `Database schema is up to date!`. Sign in to the office website and open the orders; a shop places an order as usual.
6. **If it stops,** the running API and the database are as they were.

   | Message | What to do |
   |---|---|
   | `REFUSED: … docker-compose.aws.yml gives …` | Do step 2: copy the compose file. |
   | `REFUSED: set RDS_INSTANCE_ID …` | Do step 3. |
   | `Use the --accept-data-loss flag`, with only the warning "A unique constraint covering the columns `[user_id]` on the table `clients` will be added" | Live runs the old `main`. The new index is on a new, empty column, so it is safe. Run the command below **once** for this environment, then deploy again. If there is any other warning, stop and send the output to the developer. |
   | `DRIFT: …` or any other error | Stop, and send the output to the developer. Nothing was marked applied. |
   | `FAILED health check …` | Send `docker logs smartfleet-api-prod` to the developer. |

   The command for the `--accept-data-loss` case:
   ```bash
   IMG=smartfleet-api:$(sudo git -C /srv/smartfleet/src rev-parse --short $R1)
   sudo docker run --rm --env-file /srv/smartfleet/.env.prod $IMG npx prisma db push --skip-generate --accept-data-loss
   ```
7. **To roll back,** put the old image back. Release 1 only added the migration history (and, on the old `main`, new empty columns), so the old API runs on the database as it is.
   ```bash
   cd /srv/smartfleet
   sudo sed -i 's|^IMAGE_PROD=.*|IMAGE_PROD=<the image you wrote down>|' images.env
   sudo docker compose --env-file images.env -f docker-compose.aws.yml up -d --no-deps --force-recreate api-prod
   ```
   The full undo is to also restore the snapshot of step 1.

## Release 2: the switch-over

Start only when release 1 runs on that environment: `migrate status` lists `0_baseline` as applied.

1. **Finish the open work with today's apps, then run the readiness check.**
   - Deliver or cancel every open order and finish every run.
   - Finish every refill past "Pending", or have the shop cancel it.
   - Finish or cancel every transfer that is on the road.
   - Check the top-ups that are waiting. Approve or reject every one now, above all those without a screenshot: after the deploy the office can approve a top-up only once its screenshot is there, and the shop adds it with the new app (step 9).

   Then run the check. It must print `(0 rows)`:
   ```bash
   URL=$(sudo sed -n 's/^DATABASE_URL=//p' /srv/smartfleet/.env.prod | sed -e 's/schema=public&//' -e 's/[?&]schema=public$//')
   sudo git -C /srv/smartfleet/src show $R2:docs/pilot/release2-ready.sql | docker run --rm -i postgres:16-alpine psql "$URL" -f -
   ```
   - Each row names a problem and its fix.
   - A balance below zero, or two customers of one shop with the same phone number, needs the developer.
   - Each migration also checks this, and stops if something is still open. A stop after the first migration leaves the earlier ones applied while the old apps run, so fix everything first.
2. **Update the env files** (`/srv/smartfleet/.env.prod` and `.env.staging`). The templates are `src/infrastructure/aws/.env.prod.example` and `.env.staging.example`.

   | Variable | Production | Staging | Rule |
   |---|---|---|---|
   | `APP_ENV` | `production` | `staging` | |
   | `BULLMQ_PREFIX` | `sf-prod` | `sf-staging` | It must contain the environment's name. |
   | `CORS_ORIGINS` | the office website, e.g. `https://admin.smartfleetpk.com` | the staging website | Copy it from the browser's address bar: `https://` and the host only. No path, never `*`. Separate several with commas. |
   | `ENCRYPTION_KEY`, `BLIND_INDEX_KEY` | 64 hex characters each | other values | **If they are already set to 64 hex characters, keep them.** A new key makes every stored CNIC unreadable. Only when one is missing: `openssl rand -hex 32`. Never change them afterwards. |
   | `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION`, `S3_ENDPOINT` | the real private bucket and its keys | the staging bucket | Never `minio` / `minio123`. |
   | `PUBLIC_LINK_BASE_URL` | `https://api.smartfleetpk.com` | `https://staging.smartfleetpk.com` | https |
   | `CONFIRM_LINK_SECRET` | `openssl rand -hex 32` | another one | Set it once: it signs the customers' links. |
   | `MESSAGING_PROVIDER` | `mock` | `mock` | |
   | `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | keep them if they are at least 32 characters and different | | New ones sign everyone out. |

   - Delete `ALLOWED_ORIGINS`: `CORS_ORIGINS` replaces it.
   - Fill in or delete every value that still starts with `REPLACE_` (`SENTRY_DSN`, `POSTHOG_API_KEY`…).
   - On production, delete `AUTH_EXPOSE_OTP`, `TEST_PHONES`, `ALLOW_DEMO_SEED`, any `SEED_…` and `PAYMENTS_WEBHOOK_ENABLED=true`.
   - Before it touches the database, `deploy.sh` checks the file. If something is wrong, it stops with one line that names it, for example `BOOT_REFUSED: BULLMQ_PREFIX is not set; CORS_ORIGINS is not set; CONFIRM_LINK_SECRET is not set; PUBLIC_LINK_BASE_URL is not set`.
   - **Keep `MESSAGING_PROVIDER=mock` until the owner picks an SMS company.** To connect one (now or later), set in the env file, as the templates show (they carry these lines commented out):
     - `MESSAGING_PROVIDER=http`, `MESSAGING_HTTP_URL` (the company's https send address), `MESSAGING_HTTP_HEADERS` (a JSON object, for example its API key header), `MESSAGING_HTTP_BODY` (the body template; it must hold `{{to}}` and `{{text}}`), `MESSAGING_HTTP_TO_FORMAT` (`intl`, `e164` or `local`), `MESSAGING_HTTP_ID_PATH` and `MESSAGING_SMS_SENDER`;
     - for text replies (customers answer 1 to 4), also `MESSAGING_SMS_TWO_WAY=true` and `MESSAGING_INBOUND_SECRET` (`openssl rand -hex 32`). Give the company the reply address `https://api.smartfleetpk.com/api/v1/webhooks/messaging/http/inbound` and that secret, sent as the `X-Webhook-Secret` header (or `Authorization: Bearer`). Without the secret, the address answers 404;
     - deploy the same commit again. A wrong or missing value stops it with a `BOOT_REFUSED` line naming the variable, never its value;
     - while **Test mode** is on (`messaging.testMode`, the default), real texts go only to the Team phones (Settings, Customer messages). Send one link to a team phone from an order (Resend link…, Text message) and check it arrives. [b1208 review] Any open order will do: pick "Someone else", type the team phone, then Text message (the website asks the server about that number first, WEB-2). This saves the team phone as another person on that customer, and a staff login's own phone is refused. Only then turn Test mode off, so texts reach the customers.
3. **Take a database snapshot,** as in release 1 but named `sf-before-release2-…`. On production, `deploy.sh` takes another one.
4. **Deploy to staging, check it, then deploy to production.**
   ```bash
   sudo bash /srv/smartfleet/src/infrastructure/aws/deploy.sh staging $R2
   sudo bash /srv/smartfleet/src/infrastructure/aws/deploy.sh prod $R2
   ```
   The log shows `BOOT_PREFLIGHT_OK`, then `Applying migration …` seven times (inc1a, inc1b, inc2, inc3, users_app_seen, flat_delivery_cost, owner_batch_1208). It ends with `healthy at commit <R2>`.

   **Check it worked:**
   ```bash
   curl -s https://api.smartfleetpk.com/api/v1/health
   ```
   It should show `"status":"ok"` and `"version":"<R2>"`.
   ```bash
   . /srv/smartfleet/images.env
   sudo docker run --rm --env-file /srv/smartfleet/.env.prod "$IMAGE_PROD" npx prisma migrate status
   ```
   It should show `7 migrations found` and `Database schema is up to date!`.
   ```bash
   curl -si -X OPTIONS https://api.smartfleetpk.com/api/v1/auth/login -H 'Origin: https://admin.smartfleetpk.com' -H 'Access-Control-Request-Method: POST' | grep -i access-control-allow-origin
   ```
   It must print the website's address.
   ```bash
   docker logs smartfleet-api-prod 2>&1 | grep -E 'CORS origins|Could not check bucket'
   ```
   It should show the website addresses, and no "Could not check bucket" line.
5. **Publish the office website** built from `$R2`, where it is hosted today. Set these variables:
   - `VITE_API_BASE_URL=https://api.smartfleetpk.com/api/v1`
   - `VITE_API_ORIGIN=https://api.smartfleetpk.com`
   - `VITE_APP_ENV=live`. On staging, use the staging host and `test`.

   Then sign in to it.
6. **Update Caddy,** for the customers' links.
   - If your host names are `api.smartfleetpk.com` and `staging.smartfleetpk.com`, copy the new file. If they differ, copy only its `log` and `header` blocks.
   ```bash
   cd /srv/smartfleet && sudo cp Caddyfile Caddyfile.before-release2 && sudo cp src/infrastructure/aws/Caddyfile .
   docker exec smartfleet-caddy caddy reload --config /etc/caddy/Caddyfile
   ```
   The file also keeps the SMS company's reply secret (the `X-Webhook-Secret` header) out of the access log.
7. **Switch the day-end sheet off at once.** It is on by default. Customer confirmation stays off.
   ```bash
   . /srv/smartfleet/images.env
   sudo docker run --rm --env-file /srv/smartfleet/.env.prod "$IMAGE_PROD" node dist/modules/settings/cli/set-setting.js \
     --key dayEnd.enabled --value false --reason "Switch-over: back on after the phone update"
   ```
   - The running API picks up a change made this way within 30 seconds.
   - You can also use the office website: Settings, Features, Day-end sheet: Off.
   - **Don't assign any driver until step 9 is done.**
8. **Run the pilot setup with the client's data file.** It creates the shops, prices, drivers and vans, stations, office users, settings and starting stock.
   - The file follows `docs/pilot/pilot-setup.sample.json`, **without** `openingBalances`: on live, balances come only from top-ups.
   - If live already has some of these shops, use their codes from the Distributors page.
   - On staging, load the test data instead: `pilot/test.json` with `--test` (infrastructure/aws/README.md, "Pilot setup and reset on the server").
   ```bash
   cd /srv/smartfleet && sudo mkdir -p pilot && sudo cp ~/client.json pilot/ && . ./images.env
   sudo docker run --rm -it --log-driver none --env-file .env.prod -v /srv/smartfleet/pilot:/pilot "$IMAGE_PROD" \
     node dist/modules/pilot-setup/cli/pilot-setup.js --file /pilot/client.json --dry-run
   sudo docker run --rm -it --log-driver none --env-file .env.prod -v /srv/smartfleet/pilot:/pilot "$IMAGE_PROD" \
     node dist/modules/pilot-setup/cli/pilot-setup.js --file /pilot/client.json --labels /pilot/labels-prod.csv
   ```
   - The dry run checks the whole file and writes nothing. If it refuses, it names the entry and the reason.
   - The real run writes everything or nothing. It prints each new login's password once: put them in the password manager and give each person theirs.
   - It writes the QR labels to `/srv/smartfleet/pilot/labels-prod.csv`. Running it again is safe.
   - **Cylinder makers first.** A cylinder is known by its maker and the serial stamped on it, and its label reads "ALP 240225". The file's `makers` list (as in the sample: `[{ "name": "Alpha Cylinders", "shortName": "ALP" }]`) is written before any cylinder, and must hold every maker its cylinders name. A short name can't be a shop's code. Makers can also be added later on the office website (Cylinders & labels, Makers): **before shops add cylinders, the office adds the makers.**
   - **Starting stock on live is a list or nothing.** Each cylinder is listed with its stamps: `"stock": [{ "distributor": "AG", "state": "FULL", "cylinders": [{ "maker": "ALP", "serial": "240225", "cylinderType": "STD_11_8KG", "testDate": "2025-12", "tareKg": 13.5 }] }]`. Stock by count makes old-style labels, and the run refuses it without `--test` ("Stock by count makes old-style labels. List each cylinder, or add them in the shop app."). Leaving stock out is fine: the shops add their cylinders by scanning in the app, and the office on Cylinders & labels, Add cylinders.
   - The labels file has the columns Cylinder number (the label), QR value, Size, State, Shop code, Shop, Maker, Serial, Test date and Tare kg. Stickers for cylinders added later are printed from the office website (Cylinders & labels, Stickers).
9. **Update the phones over the air, in this order.** (Old server only. On the new account there is no over-the-air update: the phones delete the old app and install the 1.0.0 APK, and the lowest app versions are 1.0.0 from before Caddy starts; see [Fresh start](#fresh-start-on-a-new-aws-account), steps 5 and 8.)
   1. **Publish the update** (JS 0.1.2, with the owner's batch) of both apps. Use a computer with the repo at `$R2` (run `npm ci`), signed in to the Expo account that owns the apps (`eas login`).
      ```bash
      cd apps/mobile
      APP_VARIANT=distributor EXPO_PUBLIC_ENV=production EXPO_PUBLIC_API_BASE_URL=https://api.smartfleetpk.com/api/v1 \
        eas update --platform android --channel distributor-production --message "Smart Fleet 0.1.2"
      APP_VARIANT=driver EXPO_PUBLIC_ENV=production EXPO_PUBLIC_API_BASE_URL=https://api.smartfleetpk.com/api/v1 \
        eas update --platform android --channel driver-production --message "Smart Fleet 0.1.2"
      ```
      - Set all three variables exactly as shown: the update carries the server's address.
      - For staging, use the `-staging` channels, `EXPO_PUBLIC_ENV=staging` and `https://staging.smartfleetpk.com/api/v1`.
   2. **Set the lowest app versions to 0.1.2.** On the office website: Settings, Tech team, Lowest distributor app version and Lowest driver app version. Or run, once for each:
      ```bash
      . /srv/smartfleet/images.env
      sudo docker run --rm --env-file /srv/smartfleet/.env.prod "$IMAGE_PROD" node dist/modules/settings/cli/set-setting.js \
        --key app.minVersion.distributor --value '"0.1.2"' --reason "Switch-over: every phone on 0.1.2"
      ```
      The second time, use `--key app.minVersion.driver`. A phone still on the old app is now told to close the app and open it again.
   3. **Restart every pilot phone, shops first.** Close the app fully, open it again (it installs the update as it starts), and use it once.
   4. **Check every phone on the office website.** On the Distributors and Drivers pages, every pilot shop and driver must show **App: up to date** (hover: 0.1.2).
      - "App: needs update": that phone still runs the old app. Close it and open it again.
      - "App: not opened yet": the phone hasn't been used since the deploy.

      Each label compares the phone's last version with the lowest version of sub-step 2. That is why the setting comes first: at 0.0.0 a phone on the old app also reads "App: up to date".

      Why every driver must be on 0.1.2 before customer confirmation goes on: the 0.1.1 driver app has no "Customer's OK" step, so nobody would send its customers' links, and with "Not confirmed at trip end" on, its trip finishes would open a "Not confirmed" problem for every delivery.
   5. **Only then switch things on.**
      - Day-end sheet: On. Run step 7's command with `--value true`.
      - Customer confirmation: On, if the owner says so. Set Settings, Support, Office phone first.
      - Leave **"Not confirmed at trip end"** (Settings, Customer messages) **off. Turn it on only when the owner says so** (owner question Q1). Off, only the driver's "Finish without answer" opens a "Not confirmed" problem; on, "Finish trip" also opens one for every customer who hasn't answered.
      - Know the WhatsApp limit (owner question Q2): a WhatsApp link goes out from the driver's own phone, so a driver could tap "All received" himself, and that answer closes a "Not confirmed" problem by itself. Every answer on the website names how it came ("WhatsApp link", "text link", "text reply"), so the office can check the WhatsApp ones. Texts and text replies go straight to the customer's own SIM. [b1208 review] Three facts (OWN-2): with the mock SMS company on live there are no texts, so every driver send is WhatsApp and nearly every answer says "WhatsApp link"; the office's WhatsApp sends carry the same link, so making WhatsApp answers wait would hold back those too; and the order's own link (the office's "Copy link", links shared before this release) also closes the problem by itself.
      - Shops add cylinders: On by default (Settings, Features). The makers must exist first (step 8).
      - The office can start assigning drivers. The scan runs come with release 2 and have no switch.
10. **Retire the seeded logins on production,** once the named office users exist:
    - "Test Distributor" (+923001111111): the Distributors page, Suspend….
    - "Test Driver" (+923002222222): the Drivers page, Archive….
    - "LPG Super Admin" (+923000000000) has no website button. Suspend it with these commands:
    ```bash
    API=https://api.smartfleetpk.com/api/v1
    TOKEN=$(curl -s -X POST $API/auth/login -H 'Content-Type: application/json' -H 'X-App-Variant: admin-web' \
      -d '{"phone":"<your office phone>","password":"<your password>"}' | python3 -c 'import sys,json; print(json.load(sys.stdin)["accessToken"])')
    curl -s "$API/users?role=SUPER_ADMIN" -H "Authorization: Bearer $TOKEN"
    ```
    The list shows each office user's `id` and `phone`. Use the `id` of +923000000000 in the next command.
    ```bash
    curl -s -X PATCH "$API/users/<that id>/status" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
      -d '{"value":"SUSPENDED","reason":"Seeded login, replaced by the named office users"}'
    ```
11. **If it stops:**

    | Message | What it means | What to do |
    |---|---|---|
    | `BOOT_REFUSED: …` | The env file is missing something or has a wrong value. Nothing changed. | Fix what it names (step 2), then deploy again. |
    | `DB_NOT_BASELINED: deploy the baseline release first` | Release 1 isn't on this environment. Nothing changed. | Do release 1 first. |
    | `MIGRATION_BLOCKED incX: …, run "prisma migrate resolve --rolled-back <name>", then deploy again.` | Something is still open. That migration changed nothing, the ones before it stay applied, and the old API keeps running. | Do the fix it names, run the command below with the `<name>` from the message, then deploy again. |
    | `FAILED health check …` | The new API didn't come up. | Read `docker logs smartfleet-api-prod`, then roll back or send the logs to the developer. |

    The command for `MIGRATION_BLOCKED`:
    ```bash
    sudo docker run --rm --env-file /srv/smartfleet/.env.prod smartfleet-api:$(sudo git -C /srv/smartfleet/src rev-parse --short $R2) \
      npx prisma migrate resolve --rolled-back <name>
    ```
12. **To roll back, restore the snapshot of step 3.** Don't just put the old image back: the old API can't read what the migrations wrote.
    1. Restore the snapshot ([Snapshots and restores](#snapshots-and-restores)).
    2. Point `DATABASE_URL` in the env file, and `RDS_INSTANCE_ID` in `deploy.env`, at the restored database.
    3. Deploy release 1 again with `deploy.sh prod $R1`. Its image is still on the host.
    4. Put the previous website build back.
    5. If the phone update was already published, put the phones back on the update before it. `eas update:list --branch distributor-production` shows it (and the same for `driver-production`). Then run `eas update:republish --group <its group id>`. (Old server only: the 1.0.0 apps of the new account take no over-the-air updates.)

## After the switch-over

- **Shops can't upload a top-up screenshot** (the file storage is down): the office can't approve a top-up without one. Until uploads work again, let the office approve without it, then switch the rule back on:
  ```bash
  . /srv/smartfleet/images.env
  sudo docker run --rm --env-file /srv/smartfleet/.env.prod "$IMAGE_PROD" node dist/modules/settings/cli/set-setting.js \n    --key topup.proofRequired --value false --reason "File storage down: approve without a screenshot"
  ```
  Once uploads work, run it again with `--value true` and a reason. This rule has no row on the website; each change shows in the Activity log as "Screenshot needed to approve".
- **Connecting an SMS company later:** release 2, step 2 (the messaging variables, then Test mode off).
- **"Not confirmed at trip end"** stays off until the owner says so (owner question Q1).

## If release 2 is already live

Use this when release 2 (six migrations, JS 0.1.1) already runs and only the owner's batch of 2026-12-08 is new. `R3` is the batch's commit (set it as in "Before you start", step 2).
1. **Approve or reject every top-up that is waiting,** above all those without a screenshot: afterwards the office approves one only once its screenshot is there.
2. **Take a database snapshot,** named `sf-before-b1208-…`.
3. **Deploy to staging, check it, then to production:** `deploy.sh staging $R3`, then `deploy.sh prod $R3`. The env files need no change (the messaging variables of release 2, step 2, are only for a real SMS company). The log shows `Applying migration …` once (owner_batch_1208), and `migrate status` shows `7 migrations found`. The migration only adds, so it needs no readiness check, and the running API keeps working during the deploy.
4. **Publish the office website** built from `$R3` (release 2, step 5) and **update Caddy** (release 2, step 6).
5. **Add the cylinder makers** on the office website (Cylinders & labels, Makers) before any shop adds cylinders.
6. **Update the phones as in release 2, step 9:** publish JS 0.1.2, set both lowest app versions to 0.1.2, restart every phone, and check that every row reads "App: up to date" (hover: 0.1.2). Only then switch customer confirmation on. If it is already on, the drivers' links wait for their update (the office can send them from the order meanwhile). Leave "Not confirmed at trip end" off. (Old server only: on the new account the phones install the 1.0.0 APK instead; see [Fresh start](#fresh-start-on-a-new-aws-account), step 8.)
7. **To roll back,** restore the snapshot of step 2, as in release 2, step 12, with `$R2` in place of `$R1`. Putting the old image back is not enough: the previous code can't read the batch's new rows (an undone delivery, the two new problem kinds, a cylinder added by its serial).

## Snapshots and restores

This section applies on the new server too.

- **RDS:** `deploy.sh` takes a `smartfleet-predeploy-*` snapshot before every live deploy and keeps its newest five. To take one by hand, use the RDS console (Snapshots, Take snapshot) with a name like `sf-manual-<date>`: `deploy.sh` never deletes a snapshot whose name doesn't start with `smartfleet-predeploy-`. To restore, use the RDS console (Snapshots, Restore snapshot) with the restore drill's settings (`db.t4g.micro`, single zone, `ap-southeast-1a`, the `sf-db` security group only, no public access), or in CloudShell (the server role may not restore): `aws rds restore-db-instance-from-db-snapshot --db-instance-identifier sf-restored-<date> --db-snapshot-identifier <snapshot> --vpc-security-group-ids <sf-db group id> --availability-zone ap-southeast-1a --no-publicly-accessible`. Without the security group, AWS attaches the VPC's default group and the server can't reach the copy. It makes a new instance: wait until it is available, then put its endpoint in `DATABASE_URL`. For live, also put its identifier in `RDS_INSTANCE_ID` in `deploy.env` and in the server role's inline policy (`<DB_INSTANCE_ID>` in `infrastructure/aws/iam/server-role-policy.json`), or the next live deploy can't take its snapshot. To go back to an earlier minute instead, use the restore drill's point-in-time restore.
- **Another PostgreSQL:** set `URL` as in release 2, step 1, then:
  ```bash
  sudo mkdir -p /srv/smartfleet/backups
  docker run --rm postgres:16-alpine pg_dump -Fc "$URL" | sudo tee /srv/smartfleet/backups/prod-before-release1.dump >/dev/null
  ```
  To restore into a new, empty database, then point `DATABASE_URL` at it:
  ```bash
  sudo cat /srv/smartfleet/backups/prod-before-release1.dump | docker run --rm -i postgres:16-alpine pg_restore --no-owner -d "<the new database's URL>"
  ```

## If live runs on Railway

- **Release 1:** make Railway deploy commit `R1` (point the branch it builds at that commit).
  - Its start command (`railway.toml`) runs the boot check (release 1 has none), then `prisma/scripts/migrate.sh`, then the API.
  - The deploy log shows `Migration 0_baseline marked as applied.`
  - The database needs PostGIS.
- **Release 2:** first set step 2's variables in Railway (the service, then Variables), then deploy `R2`.
  - A refused variable stops the new deployment before the migration, and the previous deployment keeps serving.
  - The phone steps are the same.
- **Snapshot:** use the database's Backups in Railway, or `pg_dump` with its public URL. To roll back, restore the backup, then redeploy release 1's deployment.

How these steps were tested on the Docker test server: [CHANGELOG.md](CHANGELOG.md), "Release prep, 2026-10-25". The reasoning behind the order is in DATA_MODEL §2.3 and §2.6, and API_CONTRACT §8.5.
