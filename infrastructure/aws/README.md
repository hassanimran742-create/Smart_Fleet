# Smart_Fleet — AWS server files

One EC2 server in Singapore (`ap-southeast-1`) runs Caddy, the live API, the staging API and Redis.
RDS PostgreSQL holds the live and staging databases, and S3 holds the files. This is Option A of the
deployment plan.

- The console steps (account, buckets, IAM, database, server, DNS, GitHub): `NEW_ACCOUNT_SETUP.md`.
- The steps on the server: this file. The release steps and the restore drill: `docs/pilot/DEPLOY_RUNBOOK.md`.

```
 Phones, office website, customer link page, the public site (company page, Android download page)
                    | HTTPS (80 and 443 only; no SSH)
 +--------- EC2 t4g.small, Amazon Linux 2023 -----------------------------+
 |  Caddy: certificates, api. / staging. -> the APIs, admin. -> websites, |
 |         the bare domain -> the public site and the APKs               |
 |  api-prod (3001)    api-staging (3002)    redis (queue, rate limits)   |
 +-------------------------------------------------------------------------+
          | 5432, TLS                                | HTTPS, a key pair per environment
          v                                          v
 RDS PostgreSQL 16: smartfleet_prod, smartfleet_staging    S3: files-prod, files-staging
```

## Files

| File | What it is | Lives on |
|---|---|---|
| `docker-compose.aws.yml` | Caddy, the two APIs and Redis. The API logs go to CloudWatch. | `/srv/smartfleet/` |
| `Caddyfile` | `api.` and `staging.` go to the APIs; `admin.` and `admin-staging.` serve the office websites; the bare domain serves the public site (`/` the company page, `/app/` the Android download page and the APKs). Automatic Let's Encrypt certificates. Every answer, Caddy's own errors included, has its site's security headers and no `Server` header; plain `http://` goes to `https://`. | `/srv/smartfleet/` |
| `deploy.env.example` | The server settings: `DOMAIN`, `ACME_EMAIL`, `AWS_REGION`, `RDS_INSTANCE_ID` (and an optional `OPS_BUCKET`) | `/srv/smartfleet/deploy.env` |
| `.env.prod.example`, `.env.staging.example` | The API settings and secrets of each environment | `/srv/smartfleet/.env.prod`, `.env.staging` |
| `bootstrap.sh` | First-boot setup: Docker, Compose, git, the AWS CLI, the CloudWatch agent, 2 GB swap, the folders, `sf-compose` | EC2 "User data" |
| `deploy.sh` | The deploy: API (build, checks, snapshot, migrations, restart, health) and office website; a live deploy also copies the public site | runs from `/srv/smartfleet/src` |
| `rollback.sh` | Puts one API back on an earlier image still on the server (a release without a migration) | runs from `/srv/smartfleet/src` |
| `site/` | The public site: `index.html` (the company page; a live deploy fills in the office help number) and `app/index.html` (the download page). No APKs: those are put on the server by hand | copied to `/srv/smartfleet/site/apex/` by live deploys |
| `web-check.sh`, `systemd/sf-web-check.*` | The hourly check of each public name's certificate (14+ days) and HTTPS answer, and of the company page (no placeholder, no old email); sends `Smartfleet/Web WebCheckOK` | `/usr/local/sbin/sf-web-check`, `/etc/systemd/system/` |
| `offsite-dump.sh`, `systemd/sf-offsite-dump.*` | The weekly encrypted `pg_dump` of the live database to the ops bucket | `/usr/local/sbin/sf-offsite-dump`, `/etc/systemd/system/` |
| `check-caddy-site.sh` | Runs this Caddyfile in a local Caddy (no network) with the public site, a stand-in office website and API, and checks the routes and the headers of every kind of answer, errors and plain `http://` included | any PC with Docker |
| `ssm-run.sh` | Runs a command such as `deploy.sh` on the server through Run Command (from the lead's PC, or the GitHub workflows) | the lead's PC, GitHub's runner |
| `iam/` | The IAM policies, ready to paste (`iam/README.md`) | the IAM console |
| `NEW_ACCOUNT_SETUP.md` | The console steps, in order | |

On the server:

```
/srv/smartfleet/                      root only (0750); use a root shell: sudo -i
├── src/                              the repo, cloned over HTTPS (it is public: no deploy key)
├── docker-compose.aws.yml, Caddyfile copied from src/infrastructure/aws/
├── deploy.env                        server settings (0600)
├── .env.prod, .env.staging           API settings and secrets (0600, never in git)
├── images.env                        written by deploy.sh: the image each API runs
├── images.log                        each switch: "<UTC time> <env> <previous image> -> <new image>"
├── site/admin/, site/admin-staging/  the office websites: releases/ and the "current" link
├── site/apex/                        the public site (live deploys copy it); app/ also holds shop.apk, driver.apk
├── logs/                             deploy logs (the newest 30)
├── backups/, pilot/                  your files: database dumps, pilot setup files
└── bootstrap.log, snapshots.log
```

## Fresh start on a new AWS account

The database starts empty. One deploy of the latest commit applies every migration, from `0_baseline` on.
There is no "release 1, then release 2" order here: that was only for the old server, which held data and
is now retired (`docs/pilot/DEPLOY_RUNBOOK.md`).

Before you start, `NEW_ACCOUNT_SETUP.md` Steps 1-17 are done: the server runs, `smartfleet_staging`
exists, and the five DNS names are ready to point at the Elastic IP (Step 21). The code is on GitHub.

Each step works in a Session Manager root shell, or as a Run Command from the lead's PC (`ssm-run.sh`, or
`aws ssm send-command` with a script file, `NEW_ACCOUNT_SETUP.md` Steps 15-16). Run Command has no keyboard: no
`-it`, no editor, and never a command whose output holds a secret (Run Command keeps the output in its history).

**1. Open a root shell.** EC2 → Instances → `smartfleet-server` → **Connect** → **Session Manager** →
**Connect**, then `sudo -i`. Check that the first boot finished:

```bash
tail -n 3 /srv/smartfleet/bootstrap.log     # ends with "smartfleet-bootstrap-complete ..."
dnf needs-restarting -r || reboot           # once, if the first boot updated the kernel
```

Session Manager closes an idle window after about 20 minutes, so long jobs below run with `nohup`.

**2. Fetch the code.** The repository is public, so the server clones it over HTTPS, with no deploy key
and no GitHub login (`NEW_ACCOUNT_SETUP.md`, Step 22a):

```bash
git clone https://github.com/<owner>/<repo>.git /srv/smartfleet/src
git -C /srv/smartfleet/src checkout --detach <the full commit SHA to deploy>
```

**3. Put the server files in place.**

```bash
cd /srv/smartfleet
cp src/infrastructure/aws/docker-compose.aws.yml src/infrastructure/aws/Caddyfile .
cp src/infrastructure/aws/deploy.env.example deploy.env
cp src/infrastructure/aws/.env.prod.example .env.prod
cp src/infrastructure/aws/.env.staging.example .env.staging
chmod 600 deploy.env .env.prod .env.staging
```

**4. Fill in the settings** (`nano <file>`, or from Parameter Store through Run Command). Copy each secret
into the password manager the moment you make it.
- `deploy.env`: `DOMAIN` (the example is `smartfleetpk.com`), `ACME_EMAIL` (a mailbox someone reads),
  `AWS_REGION`, `RDS_INSTANCE_ID` (`smartfleet-db`). Leave `OPS_BUCKET` commented out: the off-site dump
  works out the ops bucket's name from the account (`smartfleet-ops-<account id>-<region>-an`). If the domain
  isn't the example one, also run
  `sed -i 's/smartfleetpk\.com/<your domain>/g' Caddyfile .env.prod .env.staging`.
- **Replace whole lines, one per key**, when you fill the files with a script: `sed -e "s|^ENCRYPTION_KEY=.*|ENCRYPTION_KEY=<value>|"`,
  never `s|REPLACE_ENCRYPTION_KEY|<value>|`. The staging template's placeholders end in `_STAGING`
  (`REPLACE_ENCRYPTION_KEY_STAGING`), so a prefix replacement leaves `<value>_STAGING`: no `REPLACE_` is
  left, yet the boot guards refuse the key. Then check, counts only: `grep -c '^[^#]*REPLACE_' deploy.env .env.prod .env.staging`
  gives 0 for each, `grep -Ec '^(ENCRYPTION_KEY|BLIND_INDEX_KEY)=[0-9a-f]{64}$' .env.prod .env.staging` gives 2
  for each, and `grep -c '_STAGING' .env.staging` gives 0.
- `.env.prod` must say exactly `APP_ENV=production` (one line, no quotes): a live deploy refuses anything else.
- `.env.prod` and `.env.staging`: every `REPLACE_` value. The database endpoint and master password, the
  full bucket name and the S3 key pair of that environment, and `CORS_ORIGINS` (live
  `https://admin.<domain>`, staging `https://admin-staging.<domain>`). Make each secret with
  `openssl rand -hex 32`, a different one for each variable and each environment.
- Give the owner a sealed paper copy of the live `ENCRYPTION_KEY` and `BLIND_INDEX_KEY`. If they are lost,
  the stored CNICs can't be read.

**5. Deploy staging, then live.** Each run builds or reuses the image, checks the env file, starts Redis,
applies the migrations, restarts the API and waits for its health check, then builds the office website.
The first build takes 15-30 minutes on a t4g.small.

```bash
cd /srv/smartfleet/src && SHA=$(git rev-parse HEAD)
nohup bash infrastructure/aws/deploy.sh staging "$SHA" > /srv/smartfleet/logs/deploy-first-staging.log 2>&1 &
tail -f /srv/smartfleet/logs/deploy-first-staging.log      # Ctrl+C stops watching, not the deploy
```

- It shows `BOOT_PREFLIGHT_OK`, then `Applying migration` eight times (`0_baseline` and seven more), then
  `healthy at commit <SHA>`, `website live at https://admin-staging.<domain>` and `done at commit <SHA>`.
- A `REFUSED` or `BOOT_REFUSED` line names what to fix. Nothing has changed at that point.
- Then the same for live, with `prod` and `deploy-first-prod.log`. It first takes an RDS snapshot
  (2-5 minutes) and reuses the image.

**6. Lock out the old apps, then DNS, then Caddy.** First set the lowest app versions to `1.0.0` on live and
staging (`docs/pilot/DEPLOY_RUNBOOK.md`, Fresh start, step 5): the old pilot apps call
`https://api.<domain>`, and from the moment Caddy starts they would reach the new, empty live API. Then all five
names (`api`, `staging`, `admin`, `admin-staging` and the bare domain) must answer with the Elastic IP from two
public resolvers (`NEW_ACCOUNT_SETUP.md`, Step 21). Only then:

```bash
sf-compose up -d caddy
sf-compose logs -f caddy      # wait for "certificate obtained successfully" for each of the five names
```

If `sf-compose` is "not found", use `/usr/local/sbin/sf-compose` (a root shell opened with `sudo -i` finds it
by name). Never delete the `caddy_data` volume: it holds the certificates, and Let's Encrypt allows only a
few new ones a week.

**7. The first office logins** (two: an office password can't be reset by another office login yet), on live
and then on staging (`.env.staging` and `$IMAGE_STAGING`). The CLI reads no keyboard: run it **without `-it`**
(Run Command has no terminal anyway), with its output in a file only root can read. It prints the password once:
read the file once in a Session Manager shell, put the password in the password manager, then `shred -u` the
file, and give the password to the person in person.

```bash
. /srv/smartfleet/images.env
umask 077
docker run --rm --log-driver none --network smartfleet --env-file /srv/smartfleet/.env.prod "$IMAGE_PROD" \
  node dist/modules/users/cli/create-office-user.js --name "<name>" --phone <phone> > /srv/smartfleet/pilot/office-1-prod.txt 2>&1
```

**8. Check it.**

```bash
curl -s https://api.<domain>/api/v1/health                 # "status":"ok" and "version":"<SHA>"
curl -si -X OPTIONS https://api.<domain>/api/v1/auth/login -H 'Origin: https://admin.<domain>' \
  -H 'Access-Control-Request-Method: POST' | grep -i access-control-allow-origin   # the website's address
docker logs smartfleet-api-prod 2>&1 | grep -E 'CORS origins|Could not check bucket'  # no "Could not check"
```

Sign in at `https://admin.<domain>` and `https://admin-staging.<domain>`. On staging, upload a test photo
(a top-up screenshot) and open it.

**9. The server's own checks.** Install the hourly web check and the weekly off-site dump ([Web
check](#web-check), [Off-site dump](#off-site-dump)), and add the `sf-web-check` alarm (`NEW_ACCOUNT_SETUP.md`,
Step 20). Check the public site: `https://<domain>/` is the company page, with the office help number once
Office phone is set (below), and `https://<domain>/app/` the download page.

**9b. Deploys from GitHub (later, optional).** Set up the OIDC role, the environments and the repository
variables (`NEW_ACCOUNT_SETUP.md`, Step 22b, and the table below). Run **Deploy → Staging** once on the same
commit: it proves the path and records the `deploy/staging` status that **Promote → Production** needs. Until
then, deploy from the lead's PC with `ssm-run.sh` (below).

**10. Then the runbook:** the pilot data, the phones, the feature switches, and the restore drill before real
orders (`docs/pilot/DEPLOY_RUNBOOK.md`, "Fresh start on a new AWS account").

## Deploying

**From GitHub (the normal way).** Actions → **Deploy → Staging (AWS EC2)** → **Run workflow**. Choose the
branch under "Use workflow from", or give a ref. It waits for CI on that commit, then runs `deploy.sh` on
the server through Session Manager and prints the end of its log. Then **Promote → Production**, with the
full SHA and the word `promote`. It needs a successful staging deploy of the same commit.
- No SSH and no AWS keys in GitHub. The workflow signs in to AWS with GitHub's OIDC token, and Session
  Manager's Run Command reaches the server. The server fetches the commit over HTTPS (the repository is public).
- Staging no longer deploys on every push to `main` (`main` holds old code).
- GitHub shows the **Run workflow** button only for a workflow file that is also on the default branch.
- One deploy at a time: both workflows share a concurrency group, and `deploy.sh` takes a lock on the
  server.

| Repository variable | Value |
|---|---|
| `AWS_DEPLOY_ROLE_ARN` | `arn:aws:iam::<account id>:role/smartfleet-github-deploy` |
| `AWS_REGION` | `ap-southeast-1` (the default when unset) |
| `EC2_INSTANCE_ID` | the server, `i-...` |
| `STAGING_API_URL`, `STAGING_WEBSITE_ORIGIN` | `https://staging.<domain>`, `https://admin-staging.<domain>` (smoke tests; optional) |
| `PROD_API_URL` | `https://api.<domain>` (the public check after a live deploy; optional) |

**From the lead's PC, through Run Command** (no GitHub setup needed). Check that CI is green on that exact
commit first; then, with the lead's AWS login (never another account's):

```bash
AWS_REGION=ap-southeast-1 EC2_INSTANCE_ID=<i-...> bash infrastructure/aws/ssm-run.sh <sha> "bash infrastructure/aws/deploy.sh staging '<sha>'"
```

Then the same with `prod`. It takes the deploy lock on the server, checks out the commit and prints the end of
the log.

**By hand**, in a root shell. Check out the commit first, so that its own `deploy.sh` runs:

```bash
git -C /srv/smartfleet/src fetch origin <sha> && git -C /srv/smartfleet/src checkout --force --detach <sha>
bash /srv/smartfleet/src/infrastructure/aws/deploy.sh <staging|prod> <sha> [all|api|site]
```

- `all` (the default) deploys the API, then the office website; `api` or `site` deploys one of them.
- The website is built on the server in a throwaway `node` container, with the API address of its
  environment. It goes live in one step: `site/<admin|admin-staging>/current` moves to the new build.
- A live deploy also copies the public site (`site/`) into `/srv/smartfleet/site/apex/`. It never deletes a
  file there and never touches an `.apk`.
- On the way, the company page's contact line gets the office help number from the live API's own settings:
  **Office phone** and **Office WhatsApp** in the office website (`support.phone`, `support.whatsApp`), each
  taken only as `+92` and 10 digits. The number is never in the repository, which is public. Without a usable
  Office phone the page goes out without a phone line, and the deploy log says why (it never prints the
  number). If the settings can't be read at that moment, a served page that shows the number stays as it
  was, with a warning. After the office changes either number, publish the page again: `deploy.sh prod <the live SHA> site`
  (the live SHA is the `version` of `https://api.<domain>/api/v1/health`; `site` also rebuilds the office
  website at that same commit).
- Every deploy appends `<UTC time> <env> <previous image> -> <new image>` to `/srv/smartfleet/images.log`.

**Rollback** (a release **without** a migration): put the API back on the image it ran before, which
`images.log` names. Only that API is recreated; the website stays.

```bash
tail -n 5 /srv/smartfleet/images.log
bash /srv/smartfleet/src/infrastructure/aws/rollback.sh prod smartfleet-api:<previous short sha>
```

It refuses (changing nothing) an image that is no longer on the server, then checks the env file against that
image's boot guards, switches `images.env`, logs the switch and waits for `/api/v1/health` to report the image's
commit. Through Run Command: `ssm-run.sh <any deployed sha> "bash infrastructure/aws/rollback.sh prod smartfleet-api:<short sha>"`.
Past a migration, the earlier API can't read what the migration wrote: restore the pre-deploy snapshot instead
(runbook). A redeploy of the earlier SHA (`deploy.sh prod <sha>`) also works, and rebuilds that website too.

What `deploy.sh` keeps: the newest 3 API images, plus each image a service runs or ran just before; the
newest 3 website builds per environment; its own newest 5 pre-deploy snapshots (`smartfleet-predeploy-*`;
never the automatic backups or a snapshot made by hand); build cache from the last 7 days. It sets the
API log groups to keep 30 days. A deploy from GitHub also keeps the newest 30 deploy logs in `logs/`.

## Day to day (root shell)

`sf-compose` is `docker compose` with the server settings (`deploy.env`) and the recorded images
(`images.env`). Never `pull` the API images: they are built on the server.

```bash
sf-compose ps
sf-compose logs -f api-prod                 # also api-staging, caddy, redis
sf-compose restart api-staging              # restarts one container, same image
sf-compose up -d                            # starts anything that is stopped, on the recorded images
sf-compose pull caddy redis && sf-compose up -d caddy redis   # newer Caddy and Redis, every 1-3 months
docker exec smartfleet-caddy caddy reload --config /etc/caddy/Caddyfile   # after editing the Caddyfile
```

A new Caddyfile from the repo: run `bash infrastructure/aws/check-caddy-site.sh` on a PC first (it runs that
Caddyfile in a local Caddy and checks it). Then, on the server, keep the old one, copy the new one over it
with `cp` (it writes into the same file, which Caddy's container sees; `mv` or `sed -i` make a new file it
doesn't see), check it inside the container, and reload. A reload that fails keeps the old configuration.

```bash
cp -p /srv/smartfleet/Caddyfile /srv/smartfleet/Caddyfile.bak-$(date -u +%Y%m%d-%H%M%S)
cp /srv/smartfleet/src/infrastructure/aws/Caddyfile /srv/smartfleet/Caddyfile
docker exec smartfleet-caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile   # "Valid configuration"
docker exec smartfleet-caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
```

To go back: `cp` the `.bak-…` file over `/srv/smartfleet/Caddyfile`, then the same validate and reload. Never
delete or recreate the `caddy_data` volume (no `sf-compose down -v`): it holds the certificates, and Let's
Encrypt allows only a few new ones a week.

**Where the logs are**

| What | Where |
|---|---|
| The APIs | CloudWatch log groups `/smartfleet/prod` and `/smartfleet/staging` (30 days); also `docker logs smartfleet-api-prod` on the server |
| Deploys | `/srv/smartfleet/logs/` on the server; CloudWatch `/smartfleet/system`, stream `<instance id>/deploy` |
| First boot | `/srv/smartfleet/bootstrap.log`, `/var/log/cloud-init-output.log`; CloudWatch `/smartfleet/system` |
| Caddy (access log) and Redis | on the server only: `sf-compose logs caddy` (rotated, 5 x 10 MB) |
| The system | `journalctl` (Amazon Linux 2023 has no `/var/log/messages`) |

Metrics (CloudWatch namespace `Smartfleet/EC2`): `mem_used_percent`, `swap_used_percent` and
`disk_used_percent` (path `/`). The alarms are in `NEW_ACCOUNT_SETUP.md`, Step 19. The web check sends
`Smartfleet/Web WebCheckOK` (Step 20).

## Web check

Route 53's HTTPS health checks don't fail on an expired certificate, and Let's Encrypt no longer emails before
one expires. So the server checks itself, every hour at minute 5: for `api.`, `staging.`, `admin.`,
`admin-staging.` and the bare domain, the certificate Caddy serves has 14 days or more left, and an HTTPS GET
answers 200 (`/api/v1/health` on the APIs, `/` on the websites, `/app/` on the bare domain). The company page
(`/` on the bare domain) must also show no placeholder (`{{…}}`, which a live deploy replaces with the office
help number) and not the old email address (`hello@…`, which had no mailbox). It asks Caddy on
`127.0.0.1:443` with each name, so DNS and the outside network play no part, and curl checks the certificate
chain. It sends `Smartfleet/Web WebCheckOK` = 1 (all passed) or 0, with the server role. Install it once, after
Caddy has its certificates (and again after `web-check.sh` changes):

```bash
dnf install -y openssl     # bootstrap.sh installs it; a server set up before that may lack it
install -m 0755 /srv/smartfleet/src/infrastructure/aws/web-check.sh /usr/local/sbin/sf-web-check
install -m 0644 /srv/smartfleet/src/infrastructure/aws/systemd/sf-web-check.service \
  /srv/smartfleet/src/infrastructure/aws/systemd/sf-web-check.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now sf-web-check.timer
systemctl start sf-web-check.service && journalctl -u sf-web-check -n 15 --no-pager   # 11 "ok" lines, WebCheckOK=1
```

Then the alarm (`NEW_ACCOUNT_SETUP.md`, Step 20). When it fires, `journalctl -u sf-web-check` names the failing
name and check: a certificate under 14 days (read `sf-compose logs caddy`: DNS, port 80, a rate limit), an
answer other than 200 (a stopped API, Caddy down), or a company page with a placeholder or the old email
(publish it again: `deploy.sh prod <the live SHA> site`). Stopping `api-staging` also makes it fire. Reinstall
the two units after a server rebuild.

## Off-site dump

Every other copy of the data (RDS backups, snapshots) is in this one AWS account and Region. Every Saturday at
18:30 UTC (23:30 in Pakistan) `offsite-dump.sh` dumps `smartfleet_prod`, encrypts it with the backup passphrase
from Parameter Store (`/smartfleet/backup/PASSPHRASE`) and streams it to
`s3://<ops bucket>/backups/smartfleet_prod-<UTC time>.dump.enc`, then puts a `.sha256` next to it. A dump without
its `.sha256` is incomplete. Nothing unencrypted touches the disk. The server role may only write under
`backups/` (`iam/server-offsite-dump-policy.json`): it can't list, read or delete what is there, but it could
overwrite a dump, and the bucket keeps the old version only 30 days. So the copies a break-in on the server
can't reach or change are the lead's weekly download and the USB stick; it can still read the passphrase that
decrypts them, like every `/smartfleet/*` parameter (`iam/README.md`). Install it once:

```bash
dnf install -y openssl     # bootstrap.sh installs it; a server set up before that may lack it
install -m 0755 /srv/smartfleet/src/infrastructure/aws/offsite-dump.sh /usr/local/sbin/sf-offsite-dump
install -m 0644 /srv/smartfleet/src/infrastructure/aws/systemd/sf-offsite-dump.service \
  /srv/smartfleet/src/infrastructure/aws/systemd/sf-offsite-dump.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now sf-offsite-dump.timer
systemctl start sf-offsite-dump.service && journalctl -u sf-offsite-dump -n 5 --no-pager   # "done: s3://…"
```

The lead downloads each new dump and its `.sha256` to `D:\smart-fleet\backups\` with the lead's own login, and
copies one to the owner's USB stick monthly. **Restore** (on the lead's PC, never on the server): the steps are
at the top of `offsite-dump.sh`: check the `.sha256`, decrypt with `openssl enc -d -aes-256-cbc -pbkdf2 -iter
200000`, and `pg_restore --no-owner --no-acl` into a scratch **PostGIS** container (`postgis/postgis:16-3.4`, not
plain postgres: the dump creates the postgis extension). They were tested on a copy of a test database.

**Disk space:** `df -h /` should stay below 70 %. `docker system df` shows what Docker uses. The website
builds keep an npm cache in the volume `smartfleet-npm-cache`; `docker volume rm smartfleet-npm-cache`
frees it, and the next build fills it again.

## Monthly OS updates

Amazon Linux 2023 doesn't update itself, and a plain `dnf update` stays on the release the server started
with. Once a month, in a quiet hour (not 03:00-03:45 Pakistan time, when the night jobs run), in a root
shell:

```bash
dnf check-release-update
dnf upgrade --releasever=latest -y
dnf needs-restarting -r || reboot
```

After a reboot the containers start again by themselves (Docker starts at boot, and each container has
`restart: unless-stopped`). Then check `https://api.<domain>/api/v1/health`. The scripts never reboot the
server on their own. Source: https://docs.aws.amazon.com/linux/al2023/ug/deterministic-upgrades.html

## Pilot setup and reset on the server (API_CONTRACT §10.3)

The image has only the compiled API (`dist`), so the `npm run pilot:*` scripts (ts-node, `scripts/`) and
the repository's `pilot/` folder aren't in it. Run the compiled CLIs instead, with the setup file on the
host. The run prints each new login's password once: keep that output in your terminal only (`docker
exec` output and a container with `--log-driver none` never reach CloudWatch; the service's own logs do).

There is no SSH, so a setup file reaches the server through the ops bucket and a short-lived link. On the
lead's PC, with the lead's login: `aws s3 cp <file>.json s3://<ops bucket>/pilot/<file>.json`, then
`aws s3 presign s3://<ops bucket>/pilot/<file>.json --expires-in 900`. On the server, fetch it with that link,
and afterwards delete the S3 object **and every version** (the bucket is versioned), and `shred -u` the
server copy once it is loaded. Send the run's output (it prints passwords) to a root-only file, never to Run
Command's output.

```bash
cd /srv/smartfleet
mkdir -p -m 700 pilot
curl -fsS -o pilot/test.json "<the presigned link>"   # the setup file (docs/pilot/pilot-setup.sample.json format)

# Either: a one-off container of the deployed image, with the folder mounted (labels land on the host).
source images.env                                # IMAGE_STAGING=smartfleet-api:<sha>
docker run --rm -it --log-driver none --network smartfleet --env-file .env.staging -e NODE_ENV=staging \
  -v /srv/smartfleet/pilot:/pilot "$IMAGE_STAGING" \
  node dist/modules/pilot-setup/cli/pilot-setup.js --file /pilot/test.json --test --dry-run
# … then the same without --dry-run, and with --labels /pilot/labels-staging.csv

# Or: inside the running container (copy the file in, and the labels out).
docker cp pilot/test.json smartfleet-api-staging:/tmp/test.json
docker exec -it smartfleet-api-staging node dist/modules/pilot-setup/cli/pilot-setup.js \
  --file /tmp/test.json --test --labels /tmp/labels-staging.csv
docker cp smartfleet-api-staging:/tmp/labels-staging.csv pilot/

# The reset (test rows only; --dry-run first)
docker exec -it smartfleet-api-staging node dist/modules/pilot-setup/cli/pilot-reset.js --dry-run
```

Without `--labels` the CSV goes to the container's working directory (`/app`), which a `--rm` container
throws away: always pass `--labels` under `/pilot` (or copy it out). Exit codes: 0 done, 1 refused or failed
(nothing written), 2 bad arguments, 3 done but the labels file could not be saved (the labels are printed,
and `GET /cylinders` lists the QR values).

The labels CSV has one row per cylinder the run registered, by shop: Cylinder number (the label, `AG-C0042` or
`ALP 240225`), QR value (the old QR value, or the serial), Size, State, Shop code, Shop, Maker, Serial, Test date
(`12.25`) and Tare kg; the last four are empty for an old label. On live, the starting stock is a list of
cylinders with their stamps (or none): stock by count makes old labels and needs `--test` (API_CONTRACT §10.3).

## Security model

- Only Caddy faces the internet (ports 80 and 443). Port 22 is closed: people use Session Manager, and
  GitHub uses Run Command.
- The APIs and Redis listen only on the internal Docker network `smartfleet`.
- The server role covers Session Manager, the CloudWatch agent, the API logs, the pre-deploy RDS
  snapshots, the web check's metric, and writing (only) the off-site dumps under `backups/` in the ops bucket
  (no list, read or delete; an overwritten dump is kept 30 days, see `iam/README.md`).
  The containers can't use it: the server requires IMDSv2 with a hop limit of 1.
- Each API reaches S3 with its own key pair, limited to `uploads/` in its own bucket.
- The GitHub deploy role trusts only this repository's `staging` and `production` environments, and may
  only run commands on this one server. Run Command runs them as root, so anyone with write access to the
  repository can deploy: keep that list short. Required reviewers on `production` need GitHub Enterprise
  for a private repository (`iam/README.md`).
- Secrets live only in `/srv/smartfleet/.env.*` (0600) and in the password manager.
- Caddy renews certificates by itself. Let's Encrypt no longer sends expiry emails, so the hourly web check
  watches them ([Web check](#web-check); its alarm is `NEW_ACCOUNT_SETUP.md`, Step 20).
- The server fetches the code over HTTPS from the public repository: no deploy key, no GitHub login on the server.

## Sources

Read on 2026-12-09.
- Session Manager: https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager.html
- Run Command output (the first 24,000 characters):
  https://docs.aws.amazon.com/systems-manager/latest/APIReference/API_GetCommandInvocation.html
- Amazon Linux 2023: updates https://docs.aws.amazon.com/linux/al2023/ug/deterministic-upgrades.html ,
  journald https://docs.aws.amazon.com/linux/al2023/ug/journald.html ,
  IMDSv2 https://docs.aws.amazon.com/linux/al2023/ug/imdsv2.html ,
  AWS CLI v2 https://docs.aws.amazon.com/linux/al2023/ug/awscli2.html
- The CloudWatch agent: https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-Agent-Configuration-File-Details.html ,
  https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/start-CloudWatch-Agent-on-premise-SSM-onprem.html
- Log retention: https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Working-with-log-groups-and-streams.html
- Docker log delivery modes: https://docs.docker.com/engine/logging/configure/ ; the awslogs driver:
  https://docs.docker.com/engine/logging/drivers/awslogs/
- Compose env files and interpolation: https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/
- Docker Compose v5.8.1 and its checksums: https://github.com/docker/compose/releases/tag/v5.8.1
- Caddy automatic HTTPS: https://caddyserver.com/docs/automatic-https ; Let's Encrypt expiry emails ended:
  https://letsencrypt.org/2025/06/26/expiration-notification-service-has-ended/
- Caddy request matchers (why `*.apk` needs a named matcher; read 2026-12-10 for the launch plan):
  https://caddyserver.com/docs/caddyfile/matchers
