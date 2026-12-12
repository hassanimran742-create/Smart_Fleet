# Data model and migrations

This doc owns **every table, column, enum, constraint and migration**. Other docs use these names.

Base: `apps/api/prisma/schema.prisma` at af889bf (1,006 lines). The line references below point there.

## 0. Status of the tested design files

The data-model design was tested end to end: `prisma validate`, `prisma migrate diff`, then `prisma migrate deploy` to a throwaway PostgreSQL 16. The tested files are in the design scratchpad under `dm_handoff/apps/api/prisma/`.

| File | Use it? |
|---|---|
| `migrations/0_baseline/migration.sql` | **Yes, as is.** It was generated from the af889bf schema. Regenerate it once to confirm the output is byte-identical. |
| `migrations/migration_lock.toml` | **Yes, as is.** |
| `scripts/assert-baselined.sql` | **Yes, as is.** |
| `migrations/*_inc1a_*`, `*_inc1b_*`, `*_inc2_*`, `*_inc3_*` | **No.** They encode the superseded hold model. Regenerate them from this doc with the procedure in §2. Copy the SQL blocks marked "unchanged" below. |
| `schema.inc*.prisma` | Reference only. |

Facts the test confirmed, which still apply:
- Each migration file runs as one transaction. If it fails, nothing is applied, and the row stays "failed" until `prisma migrate resolve --rolled-back <name>`.
- A value **added to an existing enum** can't be used in the same file (error 55P04). Values of an enum **created** in the same file can be used.
- Prisma writes GIST indexes from `@@index([...], type: Gist)` and never drops extensions.
- Prisma ignores CHECK constraints, so later diffs never drop them. Prisma does **not** ignore unknown indexes, so use Prisma-expressible indexes only. That is why there are no expression or partial indexes below.

---

## 1. Ground rules

1. **Money**
   - Money is `BigInt` paisa. Ledger amounts are signed: `+` for money in, `−` for money out.
   - JSON carries money as a digit string (main.ts:13-15 patches `BigInt.prototype.toJSON`); a negative amount has a leading ASCII `-` (`"-25000"`, API_CONTRACT §1.1).
2. **One balance per distributor:** `distributors.advance_balance_paisa`.
   - The ledger (`ledger_entries`) is append-only, and its sum equals the balance.
   - No hold tables, no split balance.
3. **Exactly once.** Every money or state write is one of two things:
   - a guarded `UPDATE … WHERE <expected state>`, where zero rows means "already done" or "conflict";
   - an `INSERT` protected by a unique key: `ledger_entries.idempotency_key`, `*.client_request_id`, `payments.bank_reference_key`, `cylinder_events(actor_user_id, client_scan_id)` or `outbound_messages.idempotency_key`.

   The API maps unique-key violations (P2002) using §7.
4. **Codes, not words**
   - Enum columns and `*_reason_code` columns store stable codes. The UI maps each to an i18n key.
   - Free text goes only in `note`, `comment`, `reason` and `*_note` columns.
5. **Actor columns.** `*_by_user_id` are plain UUIDs with no foreign key, matching today's `payments.verified_by_user_id` (:626); NULL means a system job. Only `audit_logs.actor_user_id` and `cylinder_events.actor_user_id` have foreign keys.
6. **Expand, then contract**
   - deploy.sh applies the schema before it restarts the app, so the previous release briefly runs against the new schema (seconds on AWS; on Railway the previous deployment keeps serving until the new one passes its healthcheck).
   - New columns are therefore nullable or defaulted. `NOT NULL`, renames and drops ship one release later.
   - This keeps the previous release starting and writing, not reading everything the new one writes. From inc1a on, the previous code can't read rows that the migration or the new code write: a NULL `provider_txn_id` or `actor_user_id`, a NULL expense category, or new enum values such as `REJECTED` and `CREDIT_ORDER_REVERSAL`. Its lists answer 500. So rolling back past a migration is a forward fix or a restore of the pre-deploy snapshot (§2.6), never just the previous image.
7. **Order progress lives in `OrderStatus` plus timestamps:** `assigned_at`, `load_started_at`, `on_the_way_at`, `delivered_at`, `failed_at`, `cancelled_at`. Money lives in `orders.fee_status`. There is no second progress enum. The UI "stage" is derived (API_CONTRACT §1.4). [2026-12-12] `assigned_at` also starts the shop's "Your drivers" window (API_CONTRACT §7.3).
8. **Names** keep the existing `snake_case` `@map` style. Give constraints explicit names when Prisma's 63-character limit would make two collide.

---

## 2. Migration strategy and pipeline

### 2.1 Facts today
- There is no `apps/api/prisma/migrations` folder.
- AWS runs `prisma db push --skip-generate` (infrastructure/aws/deploy.sh:39), and so does CI (.github/workflows/ci.yml:59).
- Railway runs `prisma migrate deploy` (railway.toml:9), which applies nothing today.
- The image already ships `apps/api/prisma` (apps/api/Dockerfile:28) with the Prisma CLI.
- Installed versions: `prisma` and `@prisma/client` 5.22.0. Pin both exactly (no caret) for the pilot.
- `apps/api/package.json` already has `prisma:deploy` (= `prisma migrate deploy`). Keep it.

### 2.2 Files to add
```
apps/api/prisma/migrations/migration_lock.toml          provider = "postgresql"   (copy)
apps/api/prisma/migrations/0_baseline/migration.sql     (copy, then verify)
apps/api/prisma/migrations/<UTC ts>_inc1a_foundations/migration.sql
apps/api/prisma/scripts/assert-baselined.sql            (copy)
apps/api/prisma/scripts/migrate.sh
apps/api/scripts/new-migration.mjs
.gitattributes:  apps/api/prisma/migrations/**/*.sql text eol=lf
```
- The inc1b, inc2 and inc3 migrations are added by later releases.
- **Never edit an applied migration.** Fix forward with a new one.
- Write migration files as UTF-8 without BOM, with LF line endings. Prisma checksums each file, and PowerShell `>` adds a BOM, so use `new-migration.mjs`.

### 2.3 Baseline, with no live database
1. Generate the baseline:
   ```
   cd apps/api && npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script
   ```
   Run it at the baseline-release commit (schema unchanged from af889bf). The output is 998 lines with 38 tables. It starts with `CREATE EXTENSION IF NOT EXISTS "pgcrypto"`, `"postgis"` and `"uuid-ossp"`.
2. The **baseline release** contains only:
   - `0_baseline`, `migration_lock.toml`, `assert-baselined.sql`;
   - `migrate.sh`, `new-migration.mjs`, `.gitattributes`;
   - the pipeline edits in §2.5.

   It has no schema change.

   As built, it is the first commit of branch `release/pilot` (DEPLOY_RUNBOOK.md). It also carries what its tooling needs:
   - the release-2 `package-lock.json`: the af889bf lock is out of sync with its package.json files, so `npm ci` fails on it;
   - the Dockerfile's `GIT_COMMIT_SHA` build argument: deploy.sh waits until `GET /health` reports the commit.

   On a database still on the schema of the older `main`, its `db push` stops on one data-loss warning: a unique index on the new, empty `clients.user_id`. One `db push --accept-data-loss` then lets it baseline (CHANGELOG "Release prep, 2026-10-25").

`prisma/scripts/migrate.sh` is the only path to any database. AWS and Railway both call it.
```sh
#!/bin/sh
set -eu
cd "$(dirname "$0")/.."          # /app/prisma inside the image
DIR=$(pwd)                       # absolute paths: npx runs the CLI from the package root, not from here
SCHEMA="$DIR/schema.prisma"
if ! out=$(npx prisma db execute --schema "$SCHEMA" --file "$DIR/scripts/assert-baselined.sql" 2>&1); then
  case "$out" in *DB_NOT_BASELINED*) ;; *) echo "$out"; exit 1 ;; esac
  if [ "$(ls -d migrations/*/ | wc -l)" -ne 1 ] || [ ! -d migrations/0_baseline ]; then
    echo "DB_NOT_BASELINED: deploy the baseline release first"; exit 1
  fi
  echo "Baseline release: last db push (refuses data loss), drift check, mark 0_baseline applied"
  npx prisma db push --schema "$SCHEMA" --skip-generate
  npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel "$SCHEMA" --exit-code
  npx prisma migrate resolve --schema "$SCHEMA" --applied 0_baseline
fi
npx prisma migrate deploy --schema "$SCHEMA"
```
- `assert-baselined.sql` raises `DB_NOT_BASELINED` when the app's tables exist but no migration has finished: a `db push` database, and also one with an **empty** `_prisma_migrations` table (Railway's old start command ran `migrate deploy` with no migrations folder, which creates that table).
- **On an existing database**, the last `db push` brings live to the baseline whatever commit it was on, and refuses anything destructive. The drift check then proves live equals the baseline before the baseline is marked as applied.
- **On an empty database** (CI, local, new environments), `migrate deploy` simply runs `0_baseline`. That needs PostGIS and a role allowed to `CREATE EXTENSION`. On RDS, create `postgis`, `uuid-ossp` and `pgcrypto` once as the master user.

### 2.4 One migration per change, generated with no database
1. `npm run db:new-migration -- inc1a_foundations`. The script `apps/api/scripts/new-migration.mjs`:
   - writes `git show <base>:apps/api/prisma/schema.prisma` to `.tmp/prev.prisma` (`--base`, default `HEAD`), or, with `--base-file <schema.prisma>`, that file: a second migration on top of one not yet committed, diffed from a snapshot of the first one's schema (as inc2 was diffed from `test/helpers/fixtures/schema.inc1b.prisma`);
   - creates `prisma/migrations/<UTC yyyymmddHHMMSS>_<name>/`;
   - runs `npx prisma migrate diff --from-schema-datamodel .tmp/prev.prisma --to-schema-datamodel prisma/schema.prisma --script`;
   - writes the output as UTF-8 with LF line endings.
2. Hand-edit the file, in this order, with a `--` comment on every hand edit:
   1. **Pre-check** in a `DO $$ … RAISE EXCEPTION 'MIGRATION_BLOCKED <short name>: <what> (<rows>). <fix>, run "prisma migrate resolve --rolled-back <migration name>", then deploy again.'`, where the short name is `inc1a`, `inc1b`… and the migration name is the folder name (for example `20261021195005_inc1a_foundations`), as the built inc1a does.
   2. **The generated DDL, unchanged.** The only exception: split `ADD COLUMN … NOT NULL` into nullable + backfill, and add `SET NOT NULL` in the next release.
   3. **Backfills.** They must be safe to re-run (`WHERE x IS NULL`, `ON CONFLICT DO NOTHING`) and safe on an empty database.
   4. **CHECK constraints.** Use `NOT VALID` on old tables whose existing rows might break them.
3. Review checklist:
   - Is the change additive, with the contract step planned?
   - Are no new values of an existing enum used as literals in the same file?
   - Do the raw INSERTs still work (§6)?
   - Is `packages/shared-types` updated?
   - Is CI green?
   - Did it run on a restored copy of live before prod, with every §3.8 invariant holding?

### 2.5 Pipeline edits
- **infrastructure/aws/deploy.sh** (built) takes a branch, a tag or a full commit SHA (`git fetch origin <ref>`, then a detached checkout of `FETCH_HEAD`). In this order, it stops at the first failure (`set -euo pipefail`):
  1. builds `smartfleet-api:<short sha>` with `--build-arg GIT_COMMIT_SHA=<full sha>` (the commit `GET /health` reports as `version`), or reuses that image when it is still on the host;
  2. checks that `/srv/smartfleet/docker-compose.aws.yml` gives the service its image from `IMAGE_PROD` / `IMAGE_STAGING` (`docker compose config --images`). It then runs the boot preflight (`node dist/common/bootstrap/boot-preflight.js`, API_CONTRACT §3.7) in the new image, with the env file and the container's `NODE_ENV`; an image from before Inc 1 has no preflight and skips it;
  3. on prod, runs `npx prisma migrate status`, then takes an RDS snapshot of `RDS_INSTANCE_ID` (from `/srv/smartfleet/deploy.env`; without it the prod deploy is refused), waits until it is available, and logs it in `/srv/smartfleet/snapshots.log`;
  4. applies the migrations: `docker run --rm --env-file "$ENV_FILE" "smartfleet-api:$SHA" sh prisma/scripts/migrate.sh`;
  5. records the image in `/srv/smartfleet/images.env` and recreates only that service with `docker compose --env-file images.env … up -d --no-deps --force-recreate`;
  6. waits until `GET /api/v1/health` reports the full SHA as `version`.

  Nothing is changed before step 4, so a bad release stops with the database untouched. Operators pass `--env-file images.env` to every compose command (infrastructure/aws/README.md). Earlier `smartfleet-api:<sha>` images stay on the host for a rollback.
- **.github/workflows/ci.yml:57-59.** Replace `db push` with:
  ```yaml
  - name: Apply migrations to a fresh test DB
    working-directory: apps/api
    run: npx prisma migrate deploy
  - name: Migrations match schema.prisma
    working-directory: apps/api
    run: |
      PGPASSWORD=smartfleet_dev psql -h localhost -U smartfleet -d postgres -c 'CREATE DATABASE smartfleet_shadow'
      npx prisma migrate diff --from-schema-datamodel prisma/schema.prisma --to-migrations prisma/migrations \
        --shadow-database-url postgresql://smartfleet:smartfleet_dev@localhost:5432/smartfleet_shadow --exit-code
  ```
  This reuses the `postgis/postgis:16-3.4` service at ci.yml:19. The schema is the FROM side: with `--from-migrations`, Prisma 5.22 ignores the `postgresqlExtensions` preview feature on the shadow side and always reports the three extensions as missing. MIG-001 runs the same command.
- **Workflows** (built): CI runs on pull requests to main and on pushes to every branch.
  - `deploy-staging` resolves its ref to one full SHA, waits for CI's `API — typecheck, lint, test` on that SHA, deploys exactly it, and records the commit status `deploy/staging` on it; its smoke job then checks that commit.
  - `promote-prod` takes only a full 40-character SHA with a green CI check and a successful `deploy/staging` status. After deploying, it waits until the public `GET /api/v1/health` reports that SHA.
- **railway.toml**, only if Railway stays: `startCommand = "if [ -f dist/common/bootstrap/boot-preflight.js ]; then node dist/common/bootstrap/boot-preflight.js; fi && sh prisma/scripts/migrate.sh && node dist/main.js"`. The boot preflight runs first, so a refused env stops the deployment before the migration, and the previous deployment keeps an unchanged database. Railway then needs a PostGIS Postgres.
- **apps/api/package.json scripts**
  - Replace `"prisma:migrate": "prisma migrate dev"` with `"db:new-migration": "node scripts/new-migration.mjs"`.
  - Add `"db:status": "prisma migrate status"` and `"db:drift": "prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --exit-code"` (the datasource form reads `DATABASE_URL` itself; Windows cmd doesn't expand `$DATABASE_URL`).
  - Keep `prisma:generate` and `prisma:deploy`.
- **Seeds**
  - `prisma/seed.ts:78-82` creates "Test LPG Shop" without a store. It must also create the store (raw SQL point), `home_store_id` and `code`.
  - `prisma/demo-seed.ts` writes balances directly (:341-375, :957-961) and keyless ledger rows (:881). From inc1a it **refuses to run**, with the message "replaced by the pilot setup script (Inc 3)".
  - `prisma/seed.ts` refuses to run when the deployment is production (`APP_ENV=production`, or `NODE_ENV=production` without `APP_ENV`): it exits 1 with "seed.ts is for development and test servers". Its upserts would otherwise re-activate the seeded logins suspended at the switch-over.

### 2.6 Recovery and rollback
- **`MIGRATION_BLOCKED`:** fix the data the message names, run `npx prisma migrate resolve --rolled-back <migration name>`, then redeploy.
- **Code rollback:** run promote-prod (or `deploy.sh prod <full sha>`) with the earlier commit's full SHA; its `smartfleet-api:<sha>` image is reused when it is still on the host. That alone is a rollback only when no migration ran in between.
  After a migration (from inc1a on), the previous code can't read what the migration and the new code wrote (§1 rule 6). So either fix forward, or restore the pre-deploy snapshot that deploy.sh took (named in `/srv/smartfleet/snapshots.log`) and then deploy the previous SHA.
  On Railway, a deployment that fails its healthcheck after migrating leaves the previous deployment on the migrated database, and the same choice applies.
- **Schema rollback:** never. Write a forward fix, or restore the snapshot or use point-in-time recovery.
- **Separate databases** and separate `_prisma_migrations` are required for staging and prod. Separate Redis key prefixes too: every key the API writes starts with `BULLMQ_PREFIX` (API_CONTRACT §3.7).
- **Backups and the restore drill (pilot targets):** production uses the provider's automated daily backups with point-in-time recovery, kept 7 days, plus the snapshot before every migration deploy (§2.5); staging keeps 3 days. Data loss is at most 5 minutes with point-in-time recovery (24 hours if only daily snapshots exist); the API is back on a restored database within 4 hours. The uploads bucket has versioning on, with old versions kept 30 days. The drill restores the latest backup into a scratch database on the test server, runs `prisma migrate status` and the nightly wallet check, compares counts, opens a stored picture, and records the restore time and the data-loss window. It runs before the Inc 1 switch-over and before the first production deploy of each later increment's migration; a failed drill blocks that deploy.

---

## 3. Increment 1 schema

Two migrations:
- **`inc1a_foundations`** ships with the Inc 1 code.
- **`inc1b_contract`** ships one release later (the first Inc 2 deploy), once only Inc 1 code runs anywhere.

### 3.1 Enums (inc1a)
| Enum | Change |
|---|---|
| `PaymentStatus` (:120) | add `REJECTED` (the super admin said no; legacy BANK_MANUAL rows with `FAILED` are relabelled in inc1b) |
| `LedgerEntryType` (:127) | add `CREDIT_ORDER_REVERSAL` (the cost returned on a cancel before the start) and `DEBIT_REFILL` (reserved for `refill.deliveryCost`, unused while off). Opening balances and corrections stay `ADJUSTMENT` with a `reason_code`. |
| `AlertType` (:730) | add `WALLET_CHECK_MISMATCH` |
| new `OrderFeeStatus` | `NONE` (no cost taken: legacy or zero), `DEDUCTED`, `REVERSED` |
| new `FeeStrategy` | `DISTRIBUTOR_ZONE` (pilot), `LEGACY_ZONE_PAIR` (old orders priced by `PricingRule`) |
| new `DeliveryMethod` | `DRIVER_TAP` (Inc 1 tap), `SCANNED` (Inc 2), `MANUAL` (office, with a reason) |
| new `TripStopStatus` | `PENDING`, `ARRIVED`, `DONE`, `FAILED`, `CANCELLED` |
| new `PayerChannel` | `EASYPAISA_APP`, `BANK_APP`, `OTHER` |
| new `AuditActorKind` | `USER`, `SYSTEM`, `CUSTOMER` |
| new `StoredFilePurpose` | `TOPUP_PROOF`, `EXPENSE_RECEIPT`, `DAY_END_SHEET`, `DAY_END_UPLOAD`, `OTHER` |

`ExpenseCategory` (:956) stays until the post-pilot contract. `Expense.category` becomes nullable.

Reason codes stored as text are TypeScript unions in shared-types. API_CONTRACT §1.5 lists them: `OrderCancelReason`, `DeliveryFailureReason`, `TopupRejectReason`, `CorrectionReason`.

### 3.2 Changed models (inc1a)
| Model | Add / change | Keys and indexes |
|---|---|---|
| `User` (:154) | `tokenVersion Int @default(0) @map("token_version")`, bumped on suspend, archive, role change, a phone change, password change and password reset (API_CONTRACT §3.3) | none |
| `Distributor` (:211) | `code String? @unique` (`^[A-Z][A-Z0-9]{1,5}$`, locked after the first order). `homeStoreId` becomes `@unique` (NOT NULL in 1b). Counters: `nextOrderNo`, `nextTopupNo`, `nextRefillNo` (Inc 3), `nextCylinderNo` (Inc 2), each `Int @default(1)` mapped `next_*_no`. Relations `zonePrices`, `files`. `advanceBalancePaisa` is unchanged: **the** balance. `clientRequestId String? @unique @db.Uuid @map("client_request_id")`: the Idempotency-Key of `POST /distributors`. | `distributors_code_key`, `distributors_home_store_id_key`, `distributors_client_request_id_key` |
| `Store` (:310) | `distributorsAsHome Distributor[]` becomes `distributor Distributor?` (one to one). Add `tripStops TripStop[]`. | `@@index([location], type: Gist)` |
| `Zone` (:289) | relations `zonePrices`, `clientAddresses` | `@@index([polygon], type: Gist)`, `@@index([cityId, isActive])` |
| `Client` (:355) | `clientRequestId String? @db.Uuid @map("client_request_id")`: the Idempotency-Key of `POST /clients` | `@@unique([distributorId, clientRequestId])` (`clients_distributor_id_client_request_id_key`) |
| `ClientAddress` (:380) | `zoneId String?` (the zone that covered the pin when saved, kept for the record; lists, quotes and orders re-check the pin live), `createdAt` | `@@index([clientId])` |
| `CylinderType` (:393) | relation `zonePriceSizes` (gone with that model, §5.7) | none |
| `Order` (:530) | see the table below. `deliveryFeePaisa` (:540) now means **the cost deducted at placement**. `paymentStatus` (:539) is a legacy mirror for old app builds: `PAID_VIA_LEDGER` while DEDUCTED, `UNPAID` otherwise. `cancellationReason` (:544) stays as the free-text cancel note. | `@@unique([distributorId, orderNo])`, `@@unique([distributorId, clientRequestId])`, `@@index([distributorId, createdAt])`, `@@index([tripId])`, `@@index([status, deliveredAt])` |
| `OrderLine` (:564) | `feePerCylinderPaisa BigInt?`, `feePaisa BigInt?` (copy at placement; 0 when the size has no amount). Dropped by flat_delivery_cost (§5.7): the cost is per order, so a line holds the cylinders only. | `@@index([orderId])` |
| `TripStop` (:597) | `storeId String?` (STORE_PICKUP / RETURN_DROPOFF), `status TripStopStatus @default(PENDING)`, `completedAt`, `cancelledAt` | `@@index([orderId])` |
| `Payment` (:618) | see the table below | `@@unique([distributorId, requestNo])`, `@@unique([distributorId, clientRequestId])`, `@@index([status, createdAt])`; `bankReferenceKey @unique`; the existing `@@unique([provider, providerTxnId])` stays |
| `LedgerEntry` (:638) | `idempotencyKey String? @unique` (NOT NULL in 1b), `fillingOrderId String?` (FK, RESTRICT; links old refill debits), `reasonCode String?`, `createdByUserId String?` (NULL = system). `balanceAfterPaisa` = the balance after this row. | `@@index([orderId])`, `@@index([fillingOrderId])` |
| `FillingOrder` (:917) | relation `ledgerEntries` | none |
| `AuditLog` (:699) | `actorUserId` becomes **nullable** (keeps RESTRICT). Add `actorKind AuditActorKind @default(USER)`, `actorLabel String?` (`job:wallet-check`, `migration:inc1a`, `cli:settings`, `link:AG-0142`), `distributorId`, `reason`, `requestId`. | `@@index([distributorId, createdAt])`, `@@index([actorUserId, createdAt])`, `@@index([createdAt])` |
| `Expense` (:969) | see the table below | `@@index([typeId, expenseDate])`, `@@index([vehicleId, expenseDate])`, `@@index([driverId, expenseDate])`; `clientRequestId @unique` |
| `Vehicle`, `Driver` | relation `expenses Expense[]` | none |

New columns on `orders`. All are nullable or defaulted, so the raw INSERT at orders.service.ts:36-57 keeps working until it is rewritten.
```prisma
orderNo              Int?            @map("order_no")              // AG-0142
clientRequestId      String?         @map("client_request_id") @db.Uuid
feeStatus            OrderFeeStatus  @default(NONE) @map("fee_status")
feeStrategy          FeeStrategy?    @map("fee_strategy")
feeBasePaisa         BigInt?         @map("fee_base_paisa")
feeQuotedAt          DateTime?       @map("fee_quoted_at")
feeDetails           Json?           @map("fee_details")           // {zoneId, zoneName, priceId, priceUpdatedAt}; display only
assignedAt           DateTime?       @map("assigned_at")
loadStartedAt        DateTime?       @map("load_started_at")       // first load scan on the order's trip (refund cut-off)
onTheWayAt           DateTime?       @map("on_the_way_at")
deliveredAt          DateTime?       @map("delivered_at")          // written once
deliveredByUserId    String?         @map("delivered_by_user_id") @db.Uuid
deliveryMethod       DeliveryMethod? @map("delivery_method")
manualDeliveryReason String?         @map("manual_delivery_reason")
cancelledAt          DateTime?       @map("cancelled_at")
cancelledByUserId    String?         @map("cancelled_by_user_id") @db.Uuid
cancelReasonCode     String?         @map("cancel_reason_code")
failedAt             DateTime?       @map("failed_at")
failureReasonCode    String?         @map("failure_reason_code")
failureNote          String?         @map("failure_note")
```
New and changed columns on `payments`:
```prisma
providerTxnId     String?        @map("provider_txn_id")     // was required; NULL for BANK_MANUAL (no '' placeholders, payments.service.ts:45-57)
requestNo         Int?           @map("request_no")          // AG-T031
clientRequestId   String?        @map("client_request_id") @db.Uuid
payerName         String?        @map("payer_name")
payerChannel      PayerChannel?  @map("payer_channel")
transactionId     String?        @map("transaction_id")      // as the distributor typed it; not unique
proofFileId       String?        @map("proof_file_id") @db.Uuid   // FK stored_files, RESTRICT; proofUrl kept for old rows
bankReference     String?        @map("bank_reference")      // as the super admin typed it
bankReferenceKey  String?        @unique @map("bank_reference_key") // upper-case A-Z0-9 only; set on approval; used once ever
bankAmountPaisa   BigInt?        @map("bank_amount_paisa")   // the amount credited
bankReceivedAt    DateTime?      @map("bank_received_at")
rejectReasonCode  String?        @map("reject_reason_code")
rejectNote        String?        @map("reject_note")
```
`verifiedByUserId` (:626) and `completedAt` record who reviewed the request and when, for both approve and reject.

New columns on `expenses`:
```prisma
category         ExpenseCategory?                            // was required; dropped after the pilot
typeId           String?   @map("type_id") @db.Uuid           // NOT NULL in 1b
vehicleId        String?   @map("vehicle_id") @db.Uuid
driverId         String?   @map("driver_id") @db.Uuid
receiptFileId    String?   @map("receipt_file_id") @db.Uuid   // FK stored_files, RESTRICT
clientRequestId  String?   @unique @map("client_request_id") @db.Uuid
voidedAt         DateTime? @map("voided_at")
voidedByUserId   String?   @map("voided_by_user_id") @db.Uuid
voidReason       String?   @map("void_reason")
```
- `description` (required) is the expense's **note**. The UI label is "Note".
- `vendor`, `notes` and `receiptUrl` are legacy: kept, never written.

### 3.3 New models (inc1a)
```prisma
model DistributorZonePrice {           // one current row per distributor per zone, edited in place
  id              String   @id @default(uuid()) @db.Uuid
  distributorId   String   @map("distributor_id") @db.Uuid
  zoneId          String   @map("zone_id") @db.Uuid
  basePaisa       BigInt   @map("base_paisa")                 // the delivery cost, once per order (§5.7: the whole cost)
  note            String?
  updatedByUserId String?  @map("updated_by_user_id") @db.Uuid
  createdAt       DateTime @default(now()) @map("created_at")
  updatedAt       DateTime @updatedAt @map("updated_at")
  distributor Distributor                @relation(fields: [distributorId], references: [id])
  zone        Zone                       @relation(fields: [zoneId], references: [id])
  sizes       DistributorZonePriceSize[]
  @@unique([distributorId, zoneId])
  @@index([zoneId])
  @@map("distributor_zone_prices")
}
model DistributorZonePriceSize {       // optional; a size with no row costs 0 per cylinder. Dropped 2026-10-26 (§5.7)
  id               String @id @default(uuid()) @db.Uuid
  priceId          String @map("price_id") @db.Uuid
  cylinderTypeId   String @map("cylinder_type_id") @db.Uuid
  perCylinderPaisa BigInt @map("per_cylinder_paisa")
  price        DistributorZonePrice @relation(fields: [priceId], references: [id], onDelete: Cascade)
  cylinderType CylinderType         @relation(fields: [cylinderTypeId], references: [id])
  @@unique([priceId, cylinderTypeId])
  @@map("distributor_zone_price_sizes")
}
model AppSetting {                     // code holds typed defaults (registry); a row overrides
  key             String
  scope           String   @default("global")                 // "distributor:<uuid>" later
  value           Json
  updatedByUserId String?  @map("updated_by_user_id") @db.Uuid
  createdAt       DateTime @default(now()) @map("created_at")
  updatedAt       DateTime @updatedAt @map("updated_at")
  @@id([key, scope])
  @@map("app_settings")
}
model StoredFile {                     // written by FilesService.upload (files.service.ts:70-82 stores nothing today)
  id               String            @id @default(uuid()) @db.Uuid
  storageKey       String            @unique @map("storage_key")   // uploads/<UTC yyyy-mm-dd>/<uuid>.<ext>
  purpose          StoredFilePurpose
  mimeType         String            @map("mime_type")
  sizeBytes        Int               @map("size_bytes")
  sha256           String            @db.Char(64)
  originalName     String?           @map("original_name")
  uploadedByUserId String            @map("uploaded_by_user_id") @db.Uuid
  distributorId    String?           @map("distributor_id") @db.Uuid
  createdAt        DateTime          @default(now()) @map("created_at")
  distributor Distributor? @relation(fields: [distributorId], references: [id])
  payments    Payment[]
  expenses    Expense[]
  @@index([uploadedByUserId, sha256])
  @@index([distributorId, purpose, createdAt])
  @@map("stored_files")
}
model ExpenseType {                    // super-admin managed; seeded types have a stable code
  id              String    @id @default(uuid()) @db.Uuid
  code            String?   @unique                           // PETROL, MAINTENANCE, … ; NULL for custom types; never changes
  name            String                                      // shown as typed; renaming allowed
  nameKey         String    @unique @map("name_key")          // lower(trim(name)), inner spaces collapsed: case-insensitive uniqueness
  isSystem        Boolean   @default(false) @map("is_system") // PETROL and OTHER: can't be archived
  sortOrder       Int       @default(100) @map("sort_order")
  archivedAt      DateTime? @map("archived_at")
  createdByUserId String?   @map("created_by_user_id") @db.Uuid
  createdAt       DateTime  @default(now()) @map("created_at")
  updatedAt       DateTime  @updatedAt @map("updated_at")
  expenses Expense[]
  @@map("expense_types")
}
```
The order is the record of its cost: `deliveryFeePaisa`, `feeBasePaisa` and `feeDetails` (inc1a also copied a per-line amount, dropped by flat_delivery_cost, §5.7). There is no foreign key to the price row, so prices can be edited or removed freely.

### 3.4 inc1a hand edits
**(1) Pre-check.** Block if a `home_store_id` is shared by more than one distributor. Unchanged from the tested file.

**(3) Backfills.** These run in this order. "Unchanged" means copy the block from the tested `dm_handoff` inc1a.

1. **Distributor codes.** `D01, D02…` by `created_at` (block 3b, unchanged).
2. **Order numbers.** `order_no` per distributor by `(created_at, id)` (3c, unchanged).
   - Then `UPDATE distributors d SET next_order_no = COALESCE((SELECT max(order_no) FROM orders o WHERE o.distributor_id = d.id), 0) + 1;`
3. **Fee status for already-charged orders:**
   ```sql
   UPDATE orders SET fee_status = 'DEDUCTED', fee_strategy = 'LEGACY_ZONE_PAIR'
   WHERE payment_status = 'PAID_VIA_LEDGER' AND fee_status = 'NONE';
   ```
   - Other existing orders keep `NONE`: no cost was taken, and none will be.
   - The backfilled `DEDUCTED` orders never refund either: a cancel checks `fee_strategy` (§3.6 Cancel).
   - The switch-over checklist (API_CONTRACT §8.5) asks ops to finish or cancel open orders first.
4. **Timestamps**
   - `delivered_at` = the first `DEBIT_ORDER` time, falling back to `updated_at`, with `delivery_method = 'DRIVER_TAP'`, for DELIVERED orders;
   - `cancelled_at = updated_at` for CANCELLED;
   - `failed_at = updated_at` for FAILED;
   - `assigned_at = trips.planned_at` (3c, unchanged except the added FAILED line).
5. **Payments.** NULL the `''` and self-referencing BANK_MANUAL `provider_txn_id` values, and number `request_no` (3d, unchanged).
   - Then set `next_topup_no = COALESCE(max(request_no), 0) + 1` per distributor.
6. **Ledger.** `idempotency_key = 'legacy:' || id`. Link old refill debits by note (3e, unchanged).
7. **Opening entries.** Where the cached balance differs from the ledger sum (no history, or only part of it), insert one `ADJUSTMENT` of `amount_paisa` = balance − ledger sum (positive or negative, never 0), `balance_after_paisa` = the cached balance, `reason_code 'OPENING_BALANCE'` and key `opening:<distributorId>`, plus an `audit_logs` row (SYSTEM, `migration:inc1a`, action `wallet.opening_entry`) (3f, unchanged). **Ops checks each one against the bank.**
8. **Trip stops.** `store_id` on STORE_PICKUP stops, and `status` from the timestamps (3g, unchanged).
9. **Address zones.** `client_addresses.zone_id`, using the deterministic rule (3h, unchanged):
   `is_active AND ST_Covers(polygon, location) ORDER BY ST_Area(polygon), created_at, id LIMIT 1`.
10. **Customer phones** to `+923XXXXXXXXX`. This moved here from the tested inc2. Copy its block "3c customer phones" with `actor_label 'migration:inc1a'`. Unfixable numbers stay as typed and get an audit row `client.phone_needs_fix`. The SQL removes every non-digit and accepts `03…`, `923…`, `00923…` and `3…`; a stray `0` after 92 and non-ASCII digits are left as typed and flagged, like any other unfixable number.
11. **Expense types and expense rows:**
    ```sql
    INSERT INTO expense_types (id, code, name, name_key, is_system, sort_order, created_at, updated_at) VALUES
      (gen_random_uuid(),'PETROL','Petrol','petrol',true,10,now(),now()),
      (gen_random_uuid(),'MAINTENANCE','Maintenance','maintenance',false,20,now(),now()),
      (gen_random_uuid(),'REPAIRS','Repairs','repairs',false,30,now(),now()),
      (gen_random_uuid(),'TYRES','Tyres','tyres',false,40,now(),now()),
      (gen_random_uuid(),'TOLL_PARKING','Toll/Parking','toll/parking',false,50,now(),now()),
      (gen_random_uuid(),'OTHER','Other','other',true,999,now(),now())
    ON CONFLICT (code) DO NOTHING;
    -- an archived type for each old category still in use, so old rows keep their meaning; its name (e.g. 'Food') stays taken: the office restores the type to use it again
    INSERT INTO expense_types (id, code, name, name_key, is_system, sort_order, archived_at, created_at, updated_at)
    SELECT gen_random_uuid(), 'LEGACY_' || c, initcap(lower(c)), lower(c), false, 900, now(), now(), now()
    FROM (SELECT DISTINCT category::text AS c FROM expenses WHERE category::text NOT IN ('FUEL','MAINTENANCE','OTHER')) x
    ON CONFLICT (code) DO NOTHING;
    UPDATE expenses e SET type_id = t.id FROM expense_types t
    WHERE e.type_id IS NULL AND t.code = CASE e.category::text
      WHEN 'FUEL' THEN 'PETROL' WHEN 'MAINTENANCE' THEN 'MAINTENANCE' WHEN 'OTHER' THEN 'OTHER'
      ELSE 'LEGACY_' || e.category::text END;
    ```

12. **Retired alert rules.** `UPDATE alert_rules SET is_active = false, updated_at = now() WHERE rule_kind = 'DISTRIBUTOR_CREDIT_OVER' AND is_active;` Balances can't go negative, so these rules can never fire. Safe to re-run. If inc1a has already been applied to a shared database, ship this statement in inc1b step 2 instead.

`filling_stations.price_per_cylinder_paisa` is **not** changed. The API ignores it and returns 0 (ADR-16), so the data is kept in case the owner revisits refill money.

**(4) CHECK constraints**
```sql
ALTER TABLE distributor_zone_prices      ADD CONSTRAINT dzp_base_chk    CHECK (base_paisa >= 0);
ALTER TABLE distributor_zone_price_sizes ADD CONSTRAINT dzps_amount_chk CHECK (per_cylinder_paisa >= 0);  -- gone with its table (§5.7)
ALTER TABLE distributors
  ADD CONSTRAINT distributors_code_chk     CHECK (code IS NULL OR code ~ '^[A-Z][A-Z0-9]{1,5}$'),
  ADD CONSTRAINT distributors_counters_chk CHECK (next_order_no >= 1 AND next_topup_no >= 1
                                                  AND next_refill_no >= 1 AND next_cylinder_no >= 1);
ALTER TABLE audit_logs    ADD CONSTRAINT audit_logs_actor_chk  CHECK ((actor_kind = 'USER') = (actor_user_id IS NOT NULL));
ALTER TABLE stored_files  ADD CONSTRAINT stored_files_size_chk CHECK (size_bytes > 0);
ALTER TABLE expense_types ADD CONSTRAINT expense_types_name_chk CHECK (char_length(btrim(name)) BETWEEN 2 AND 40);
ALTER TABLE expenses      ADD CONSTRAINT expenses_void_chk     CHECK ((voided_at IS NULL) = (void_reason IS NULL));
-- NOT VALID: new and updated rows are checked; old rows are left alone
ALTER TABLE orders      ADD CONSTRAINT orders_fee_chk         CHECK (delivery_fee_paisa >= 0 AND (fee_base_paisa IS NULL OR fee_base_paisa >= 0)) NOT VALID;
ALTER TABLE order_lines ADD CONSTRAINT order_lines_counts_chk CHECK (full_count >= 0 AND expected_return_count >= 0) NOT VALID;
ALTER TABLE payments    ADD CONSTRAINT payments_amount_chk    CHECK (amount_paisa > 0) NOT VALID;
ALTER TABLE expenses    ADD CONSTRAINT expenses_amount_chk    CHECK (amount_paisa > 0) NOT VALID;
```

### 3.5 inc1b_contract (one release after inc1a)
inc1b ships in the first Increment 2 deploy, together with `inc2_driver_flow` (§4.4): `migrate deploy` applies inc1b, then inc2. Before that deploy, finish every run in progress with the Increment 1 apps (the inc2 pre-check). If the inc2 pre-check blocks, inc1b is already committed, and the Increment 1 code runs fine on it; finish the runs and deploy again. (As built 2026-10-23; proven on the inc1a legacy fixture chain.)

1. **Pre-checks**, in this order, each raising `MIGRATION_BLOCKED inc1b` with the fix; the first that fails stops the file. Each message names at most 20 rows, then "and N more", and ends with `run "prisma migrate resolve --rolled-back <folder>", then deploy again.`:
   - distributors without a store: `distributors without a store (<code> <id>, …). Give each of them its store`;
   - negative balances: `distributors with a negative balance (<code> <n> paisa). Fix with a super-admin correction`;
   - duplicate customer phones within one distributor: `customers of one distributor sharing a phone number (<code> <phone> (customers <ids>)). Merge or correct them`.
2. **Re-derive** values the previous release may have written without the new columns, so the `SET NOT NULL`s below can't fail. Every step is safe to run again:
   - `legacy:<id>` keys for any keyless ledger rows;
   - expense `type_id` from `category` (the inc1a CASE). A category first used after inc1a first gets its archived `LEGACY_<CAT>` type; when that name is already taken by an office type, the expense takes that office type;
   - `order_no` for orders where it is NULL, continuing from `GREATEST(highest number, next_order_no − 1)`; the counter then only goes up;
   - `request_no` for payments where it is NULL (likewise, with `next_topup_no`);
   - `code` for distributors where it is NULL: the next free D-number after the highest D-number in use (re-running inc1a's `row_number` scheme could collide with codes set since).
3. Relabel: `UPDATE payments SET status = 'REJECTED' WHERE provider = 'BANK_MANUAL' AND status = 'FAILED';`
4. **Generated DDL**
   - `distributors.home_store_id SET NOT NULL`, with the FK re-added `ON DELETE RESTRICT`;
   - `ledger_entries.idempotency_key SET NOT NULL`;
   - `expenses.type_id SET NOT NULL`;
   - `orders.order_no`, `payments.request_no` and `distributors.code` `SET NOT NULL`;
   - `clients`: `@@index([distributorId, phone])` becomes `@@unique([distributorId, phone])`.
5. **Wallet invariants**
   ```sql
   ALTER TABLE distributors ADD CONSTRAINT distributors_balance_chk CHECK (advance_balance_paisa >= 0);
   ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_sign_chk CHECK (
        (entry_type IN ('CREDIT_TOPUP','CREDIT_ORDER_REVERSAL') AND amount_paisa > 0)
     OR (entry_type IN ('DEBIT_ORDER','DEBIT_REFILL')           AND amount_paisa < 0)
     OR (entry_type = 'ADJUSTMENT'                              AND amount_paisa <> 0)) NOT VALID;
   ```

### 3.6 Write patterns (each is one transaction; `WalletService` owns every money statement)
**Place an order** (API_CONTRACT §7.6)
1. Resolve the zone for the pin (active zones only, `ST_Covers`, deterministic order) and read the `distributor_zone_prices` row.
   - No zone: `PRICING_ZONE_NOT_COVERED`. No row: `PRICING_PRICE_NOT_SET`.
2. The cost is the row's `base_paisa`: ONE delivery cost per order, whatever cylinders it holds (ADR-08, 2026-10-26).
3. Number the order:
   ```sql
   UPDATE distributors SET next_order_no = next_order_no + 1 WHERE id = $d RETURNING next_order_no - 1 AS no
   ```
   This locks the distributor row for the rest of the transaction.
4. Raw `INSERT INTO orders`. It includes:
   - `order_no`, `client_request_id`, `origin_store_id = home_store_id`;
   - `delivery_fee_paisa = cost`, `fee_base_paisa`, `fee_strategy`, `fee_quoted_at`, `fee_details`;
   - `fee_status` = `'DEDUCTED'`, or `'NONE'` if the cost is 0;
   - `payment_status` = `'PAID_VIA_LEDGER'`, or `'UNPAID'` if the cost is 0.

   Enum parameters need casts, for example `${v}::"OrderFeeStatus"`. Then insert the lines (the cylinders only).
5. If the cost is above 0, deduct it:
   ```sql
   UPDATE distributors SET advance_balance_paisa = advance_balance_paisa - $f, updated_at = now()
   WHERE id = $d AND status = 'ACTIVE' AND advance_balance_paisa >= $f RETURNING advance_balance_paisa
   ```
   Zero rows means `DISTRIBUTOR_NOT_ACTIVE` or `WALLET_INSUFFICIENT_BALANCE`, and everything rolls back. On success, insert ledger `DEBIT_ORDER`: `−f`, `balance_after` from RETURNING, `order_id`, key `order:<orderId>:debit`.
6. Write the audit row `order.create`.

The Idempotency-Key is looked up before step 1 (API_CONTRACT §4.2), so a retry returns the first order even if it would now be refused. A retry at the same moment hits `orders_distributor_id_client_request_id_key`. The API returns the first order.

**Add a customer** (API_CONTRACT §7.4). Before the transaction: the Idempotency-Key lookup (API_CONTRACT §4.2); normalise the phone; refuse a phone another customer of $d already has (409 `CLIENT_PHONE_EXISTS`); with an address, find the zone and the price (422 on a block code). In one transaction: `SELECT id FROM distributors WHERE id = $d FOR UPDATE`; check the phone again; raw INSERT the client and the address with `zone_id`. From inc1b `clients_distributor_id_phone_key` backs the check (§7). No audit row.

**Cancel** (API_CONTRACT §7.6)
1. `SELECT … FROM orders WHERE id = $o FOR UPDATE`.
2. Decide `started = isDeliveryStarted(order)` under that lock.
3. Guarded update:
   ```sql
   UPDATE orders SET status = 'CANCELLED', cancelled_at = now(), cancelled_by_user_id = $u, cancel_reason_code = $r,
     cancellation_reason = $note WHERE id = $o AND status IN ('PENDING','CONFIRMED','ASSIGNED','IN_TRANSIT')
   ```
   Zero rows means a repeat or a terminal status.
4. If `!started AND fee_status = 'DEDUCTED' AND fee_strategy <> 'LEGACY_ZONE_PAIR'`:
   1. `UPDATE orders SET fee_status = 'REVERSED', payment_status = 'UNPAID' WHERE id = $o AND fee_status = 'DEDUCTED'`
   2. `UPDATE distributors SET advance_balance_paisa = advance_balance_paisa + $f RETURNING …`
   3. Ledger `CREDIT_ORDER_REVERSAL`: `+f`, key `order:<orderId>:reversal`.
5. Mark the order's trip stop `CANCELLED`. ABORT the trip if it has no other open order and no cylinder event other than a hand-back (SCAN_IN). A SCAN_IN of empties left on the van from an earlier run doesn't keep it open.
6. Write the audit row `order.cancel` with `{refunded, refundPaisa, startedRule}`.

**Assign a driver (join or create)** [b1208] (API_CONTRACT §7.6, §11.1; trips R2), one transaction:
1. `SELECT … FROM orders WHERE id = $o FOR UPDATE`. The status is PENDING, CONFIRMED or ASSIGNED; the same driver again on an open trip changes nothing.
2. `SELECT pg_advisory_xact_lock(hashtext('trip-assign:' || $driver))`: every assignment to one driver is serial from here, so two can't both see "no trip to join" and both make one.
3. `SELECT id FROM drivers WHERE id = $driver FOR KEY SHARE`, then read its availability and van.
4. The join candidates (a read), then the old trip and the candidates locked together, in id order:
   ```sql
   SELECT DISTINCT t.id FROM trips t
   JOIN trip_stops s ON s.trip_id = t.id AND s.stop_type = 'STORE_PICKUP'
   WHERE t.driver_id = $driver AND t.vehicle_id = $van AND t.origin_store_id = $store
     AND t.status IN ('PLANNED','IN_PROGRESS') AND s.status IN ('PENDING','ARRIVED');
   SELECT id FROM trips WHERE id = ANY($ids) ORDER BY id FOR UPDATE;   -- the old trip and the candidates
   ```
5. A reassign is refused (`ASSIGN_ORDER_LOADED`) when the order has `load_started_at`, or any `cylinder_events` row with `order_id = $o` and `event_type IN ('DELIVERED','PICKED_UP_EMPTY')`; else its stop is CANCELLED and the old trip aborted only if no open order is left and no event other than SCAN_IN has its `trip_id`.
6. The candidates are read again under the locks (one may have finished loading or been aborted meanwhile) and one is picked: IN_PROGRESS (latest `started_at`) before PLANNED (earliest `planned_at`), then the lowest id. Join: insert the DELIVERY stop with `seq = max(seq) + 1` (the unique `(trip_id, seq)` is the backstop). Else a new trip (STORE_PICKUP seq 0, DELIVERY seq 1).
7. The order ASSIGNED with `trip_id` and `assigned_at`; audit `order.assign` or `order.reassign` (`appended`, `joinedWhileLoading`).

No schema backs the join rule: a "one loading trip per driver and store" index would need a denormalised column and could fail to build on data from before the rule (DATA_MODEL §5.8). The advisory lock gives the guarantee from now on, and step 6's preference handles old data.

**Each load scan on a trip** (Inc 1 legacy SCAN_OUT; Inc 2 LOAD; renamed in b1208 from "The first load scan on a trip"). Only a load runs this: an event with `trip_id` at the trip's STORE_PICKUP stop. A refill pickup (Inc 3: SCAN_OUT with `filling_order_id` and no `trip_id`) never touches orders. This runs in the scan's transaction:
```sql
SELECT id FROM orders WHERE trip_id = $t FOR UPDATE;
UPDATE orders SET load_started_at = now() WHERE trip_id = $t AND load_started_at IS NULL
  AND status IN ('PENDING','CONFIRMED','ASSIGNED','IN_TRANSIT');
```
The cancel and the scan lock the same order rows, so a refund and a load can never both win. Every order transition (cancel, fail, the Delivered tap, manual delivery) takes the same `FOR UPDATE` lock on the order row first. [b1208] On a shared trip an order that joins later is stamped by the next load scan after it joined, of any size (its refund cut-off, ADR-07); the SQL is unchanged.

**Undo a hand-over** [b1208] (API_CONTRACT §9.2 UNDO_HANDOVER; ADR-26), in the scan's transaction, after the common scan steps (§4.5; the typed-entry gate before any lookup; the cylinder `FOR UPDATE`):
1. The order isn't DELIVERED yet (re-read under the order lock), else `SCAN_STOP_CLOSED`.
2. `SELECT id, direction, event_id FROM stop_cylinders WHERE trip_stop_id = $stop AND cylinder_id = $c`: it must be a GIVEN row (`SCAN_NOT_GIVEN_THIS_VISIT`), and the cylinder must still be with the order's customer with that row's event as its `last_event_id` (`SCAN_NOT_WITH_THIS_CUSTOMER`).
3. Insert the `HANDOVER_UNDONE` event: CLIENT → the trip's van, `from_state = to_state` (Full kept), `trip_id`, `trip_stop_id`, `order_id`, `client_scan_id`, `source` SCAN (a QR read) or TYPED.
4. Update the cylinder's custody and `last_event_id`; `DELETE FROM stop_cylinders WHERE id = $givenRow` (the DELIVERED event stays in `cylinder_events`); the legacy lots move CLIENT → VEHICLE.
5. Audit `order.handover_undo` (`entryMethod`), plus `custody.typed_entry` for a typed read.

The same read again under a new scan ID (no GIVEN row, the last move a HANDOVER_UNDONE at this stop) is answered ALREADY_RECORDED and writes nothing. No money.

**Approve a top-up**
0. [b1208] Lock the payment (`SELECT … FROM payments WHERE id = $p FOR UPDATE`); after the repeat check and the provider check it needs a screenshot (`proof_file_id`, or a legacy non-empty `proof_url`), else 409 `TOPUP_PROOF_REQUIRED`, while setting `topup.proofRequired` is on (the default; settings CLI only).
1. Guarded update:
   ```sql
   UPDATE payments SET status = 'SUCCESS', bank_reference = $ref, bank_reference_key = $key, bank_amount_paisa = $a,
     bank_received_at = $t, verified_by_user_id = $u, completed_at = now() WHERE id = $p AND status = 'PENDING'
   ```
   - Zero rows: already decided.
   - P2002 on `payments_bank_reference_key_key`: `TOPUP_BANK_REFERENCE_USED`.
2. `UPDATE distributors SET advance_balance_paisa = advance_balance_paisa + $a RETURNING …`
3. Ledger `CREDIT_TOPUP`: `+a`, `payment_id`, key `topup:<paymentId>`.
4. Write the audit row.

Reject: `UPDATE payments SET status = 'REJECTED', reject_reason_code, reject_note, verified_by_user_id, completed_at WHERE id = $p AND status = 'PENDING'`.

**Add a top-up screenshot later** [b1208] (API_CONTRACT §7.9 `POST /payments/:id/proof`, and the legacy bank-proof):
1. `SELECT … FROM payments WHERE id = $p FOR UPDATE`; another distributor's or unknown: 404.
2. The file is the caller's own `TOPUP_PROOF` upload (`stored_files`), else `FILE_NOT_FOUND`.
3. Already the request's screenshot: answer it unchanged (`X-Already-Applied`), whatever the status, no audit.
4. Status PENDING, else `TOPUP_NOT_PENDING` (`reviewedBy: null` for a shop).
5. `UPDATE payments SET proof_file_id = $f WHERE id = $p AND status = 'PENDING'` (1 row, else `CONFLICT_STALE_STATE`).
6. Audit `topup.proof_add` with before and after `proof_file_id`.

No money, no other column. A replaced screenshot's `stored_files` row stays (files are never deleted).

**Correction** (super admin)
- First look up ledger key `adjust:<Idempotency-Key>`. If it exists, compare its distributor, direction (the amount's sign), amount, `reason_code`, `note`, `payment_id` and `order_id` with the request: all equal returns that row (a replay, 200 with `Idempotent-Replay`); any difference gives 409 `IDEMPOTENCY_CONFLICT`. A concurrent duplicate fails on `ledger_entries_idempotency_key_key`; its whole transaction, balance update included, rolls back and it is answered as the replay.
- `TAKE`: `UPDATE distributors SET advance_balance_paisa = advance_balance_paisa - $a WHERE id = $d AND advance_balance_paisa >= $a`. Zero rows: `WALLET_ADJUST_EXCEEDS_BALANCE`.
- `ADD`: `+ $a`.
- Ledger `ADJUSTMENT`, signed, with `reason_code`, `note`, `created_by_user_id`, key `adjust:<Idempotency-Key>`, and `payment_id` / `order_id` set to the related payment or order when given (tracing only; both must belong to the distributor). No cap check, and no distributor status check (API_CONTRACT §5.4).
- Audit `wallet.correction`.

**Expense create, edit and void.** Plain inserts and updates on `expenses` with an audit row. Never touches `distributors` or `ledger_entries`.

**Nightly wallet check**
```sql
SELECT d.id, d.advance_balance_paisa, COALESCE(sum(l.amount_paisa),0) AS ledger
FROM distributors d LEFT JOIN ledger_entries l ON l.distributor_id = d.id GROUP BY d.id
HAVING d.advance_balance_paisa <> COALESCE(sum(l.amount_paisa),0) OR d.advance_balance_paisa < 0
```
Any row raises alert `WALLET_CHECK_MISMATCH` (CRITICAL, deduplicated per distributor). Its context has `differencePaisa = advance_balance_paisa − ledger sum` (signed). "Deduplicated" means no new alert while that distributor already has an OPEN or ACKNOWLEDGED one. The check and the raise run in one transaction under a per-distributor advisory lock, so two runs at once (two instances during a deploy) still leave one (review23 robustness-jobs-07). The job never resolves alerts and never changes data. Every run then writes one `audit_logs` row `wallet.check` (SYSTEM, `job:wallet-check`, resource_type `job`) with `{checked, mismatches, distributorIds}`.

### 3.7 Code that must change with this schema (owner lane in brackets)
- **orders.service.ts** [api-orders]
  - the raw INSERT at :36-57 hard-codes fee 0 and `UNPAID`;
  - the fee is computed at delivery (:147-192);
  - the store falls back to the oldest one (:233-244);
  - the trip is never closed on reassignment (:246-295).
- **pricing.service.ts:63-80** adds the base once per line (:77). It is replaced by the `DISTRIBUTOR_ZONE` strategy; `PricingRule` (:508) is frozen as legacy: kept and writable through the office's legacy routes, never read by quotes or orders. [api-orders]
- **ledger.service.ts:22-40** (`debitForOrder`) and **payments.service.ts:127-164** (unguarded verify, read-modify-write credit) are deleted, and `WalletService` takes over. [api-money]
- **filling-orders.service.ts:46-58** (balance check) and **:205-236** (`complete()` debit) are removed: no refill money. [api-orders]
- **audit-log.service.ts:8-18** `record()` gains `actorKind` and a transaction parameter; it has no callers today. [foundation]
- **files.service.ts:70-82** writes a `StoredFile` row, and the public bucket policy (:47-63) is removed. [foundation]
- **alert-rules.service.ts:89-118** retires the `DISTRIBUTOR_CREDIT_OVER` kind, because balances can't go negative: it never evaluates that kind, and creating one or setting one active gives `VALIDATION_FAILED`; backfill 12 deactivates the existing ones. [api-security]
- **expenses.service.ts** create and update take `body: any` (expenses.controller.ts:33-41), update spreads the raw body (:70-82), and delete is a hard delete (:84-86). [expenses]
- Admin web and mobile money displays follow UX_ADMIN and UX_MOBILE.

### 3.8 Post-migration invariants
What the MIG tests assert by number, and what ops re-checks on a restored copy of live before the prod deploy (§2.4). Each holds on a migrated copy of live and on an empty database.

**After inc1a**
1. Every distributor has a unique `code` matching `^[A-Z][A-Z0-9]{1,5}$`; old rows are D01, D02… by (`created_at`, `id`).
2. Per distributor, `next_order_no` = max(`order_no`) + 1 and `next_topup_no` = max(`request_no`) + 1 (1 when none); `next_refill_no` = `next_cylinder_no` = 1.
3. Every order has an `order_no` and every payment a `request_no`, numbered 1…n per distributor by (`created_at`, `id`), with no gaps or repeats.
4. For every distributor, `advance_balance_paisa` = Σ `ledger_entries.amount_paisa`. Each `OPENING_BALANCE` row has amount = balance − the old ledger sum (never 0), `balance_after_paisa` = the balance, key `opening:<distributorId>`, and exactly one `wallet.opening_entry` audit row (SYSTEM, `migration:inc1a`); a distributor whose history already added up has none.
5. Every ledger row has an `idempotency_key`; old rows use `legacy:<id>`.
6. Orders with `payment_status = 'PAID_VIA_LEDGER'` have `fee_status = 'DEDUCTED'` and `fee_strategy = 'LEGACY_ZONE_PAIR'`; every other old order has `fee_status = 'NONE'`.
7. DELIVERED orders have `delivered_at` and `delivery_method = 'DRIVER_TAP'`, CANCELLED orders `cancelled_at`, FAILED orders `failed_at`, and orders on a trip `assigned_at`.
8. No payment has `provider_txn_id = ''`, and no BANK_MANUAL payment has one equal to its own id.
9. Every STORE_PICKUP stop has `store_id`, and every stop's `status` follows backfill 8.
10. Every client address covered by an active zone has that zone's `zone_id` (the §6.6 rule).
11. Every client phone matches `^\+923[0-9]{9}$`, or the client has exactly one `client.phone_needs_fix` audit row.
12. The six seeded expense types exist (PETROL and OTHER `is_system`), each other old category in use has one archived `LEGACY_<CATEGORY>` type, and no expense has a NULL `type_id`.
13. No `DISTRIBUTOR_CREDIT_OVER` alert rule is active (backfill 12).
14. The §3.4 (4) CHECK constraints exist.
15. Running the backfill section again changes no value and adds no row (no second opening entry or audit row).
16. With two distributors sharing a home store, the pre-check stops the file with `MIGRATION_BLOCKED inc1a: …` and nothing is applied.

**After inc1b**
17. `distributors.home_store_id`, `distributors.code`, `ledger_entries.idempotency_key`, `expenses.type_id`, `orders.order_no` and `payments.request_no` are NOT NULL, and `clients (distributor_id, phone)` is unique.
18. `distributors_balance_chk` and `ledger_entries_sign_chk` exist, and no balance is below 0.
19. No BANK_MANUAL payment has status FAILED.
20. Each pre-check (a distributor without a store, a negative balance, duplicate customer phones) stops the file with `MIGRATION_BLOCKED inc1b: …` naming the rows and the fix. The checks run in that order and the first that fails stops the file, so the next problem shows on the next run; nothing is applied.

---

## 4. Increment 2 schema (`inc2_driver_flow`)

### 4.1 Enums
| Enum | Change |
|---|---|
| `CylinderState` (:40) | add `PART_FILLED` |
| `CylinderEventType` (:54) | add `REGISTERED` |
| `AlertType` | add `CUSTOMER_PROBLEM` (one case type; the answer is in `context`) and `VAN_NOT_EMPTY` |
| new `CylinderEventSource` | `SCAN`, `TYPED` (cylinder number typed in, logged), `MANUAL` (office, reason required), `REGISTRATION` |
| new `StopCylinderDirection` | `GIVEN`, `TAKEN_BACK` |
| new `ConfirmationStatus` | `PENDING`, `ANSWERED`, `EXPIRED`, `CANCELLED` (reserved: nothing writes it in the pilot) |
| new `ConfirmationResponse` | `YES`, `PARTLY`, `NO`, `OTHER` |
| new `MessageChannel` | `SMS`, `WHATSAPP`, `SHARE_LINK` |
| new `MessageStatus` | `QUEUED`, `SENT`, `DELIVERED`, `FAILED`, `SKIPPED` (mock provider or test mode) |

`CustodyType.DISTRIBUTOR` and `RETURNED_TO_DISTRIBUTOR` stay in the enum, but nothing new writes them. The EMPTY-to-FULL laundering in custody.service.ts:37 is removed.

### 4.2 Changed models
| Model | Change |
|---|---|
| `Cylinder` (:408) | `shortNo Int? @map("short_no")` with `@@unique([distributorId, shortNo])`; shown `AG-C0042` (`formatNo(code, 'CYLINDER', shortNo)`) and typed `42`, `0042`, `C0042` or `AG-C0042` in any letter case (`parseCylinderNo`, API_CONTRACT §1.1). [b1208] `shortNo` is the **old label's** number: NULL for a cylinder registered by maker + serial, which is named by its label "FAS 240225" (§5.8). `lastEventId String? @unique` (one-to-one FK to `CylinderEvent`, `onDelete: SetNull`): the last move, giving "loaded on this run" (its `tripId`). The responsible driver is read from `cylinder_events`: the trip's or refill's driver of the newest onto-van event newer than the newest event into a store (API_CONTRACT §9.2), using `@@index([cylinderId, createdAt])`. `@@index([custodyType, custodyId])`. |
| `CylinderEvent` (:429) | `source CylinderEventSource @default(SCAN)`, `fromState` and `toState CylinderState?`, `reason String?`, `clientScanId String? @db.Uuid`, `tripStopId String?` (FK, RESTRICT). `@@unique([actorUserId, clientScanId])`, `@@index([tripId])`, `@@index([orderId])`, `@@index([createdAt])`. |
| `Trip` (:577) | `leftoverReason String?` (5–300 characters; set only by a finish with leftovers while `trip.allowFinishWithLeftovers` is on) |
| `Alert` (:778) | `distributorId String? @db.Uuid` plus `@@index([distributorId, status, createdAt])`, so a distributor sees their own cases. `resolvedByUserId String? @db.Uuid @map("resolved_by_user_id")` (no FK, rule 5) and `resolutionNote String? @db.VarChar(300) @map("resolution_note")`, set by the case resolve (API_CONTRACT §9.6) |
| `Order`, `TripStop`, `CylinderType` | back-relations for the new models |

### 4.3 New models
```prisma
model StopCylinder {                    // the two per-visit lists
  id             String                @id @default(uuid()) @db.Uuid
  tripStopId     String                @map("trip_stop_id") @db.Uuid
  orderId        String                @map("order_id") @db.Uuid
  cylinderId     String                @map("cylinder_id") @db.Uuid
  cylinderTypeId String                @map("cylinder_type_id") @db.Uuid
  direction      StopCylinderDirection
  returnState    CylinderState?        @map("return_state")   // TAKEN_BACK only: EMPTY | PART_FILLED | FULL
  eventId        String                @unique @map("event_id") @db.Uuid
  createdAt      DateTime              @default(now()) @map("created_at")
  // [b1208] an undo of a hand-over deletes the visit's GIVEN row; the DELIVERED event stays in cylinder_events
  @@unique([tripStopId, cylinderId])     // given on a visit can't be taken back on it; no double scans
  @@index([orderId, direction])
  @@index([cylinderId])
  @@map("stop_cylinders")
}
model StopUnlabelledReturn {            // unlabelled or other-brand returns, counted by size and state at the door; they count as taken back but never get a holder; the PUT keeps no row for a count of 0
  id               String        @id @default(uuid()) @db.Uuid
  tripStopId       String        @map("trip_stop_id") @db.Uuid
  orderId          String        @map("order_id") @db.Uuid
  cylinderTypeId   String        @map("cylinder_type_id") @db.Uuid
  state            CylinderState                              // EMPTY | PART_FILLED | FULL
  count            Int
  recordedByUserId String        @map("recorded_by_user_id") @db.Uuid
  updatedAt        DateTime      @updatedAt @map("updated_at")
  @@unique([tripStopId, cylinderTypeId, state])
  @@map("stop_unlabelled_returns")
}
model DeliveryConfirmation {            // one per order; record only (CUSTOMER_PAGE.md)
  id            String                @id @default(uuid()) @db.Uuid
  orderId       String                @unique @map("order_id") @db.Uuid
  distributorId String                @map("distributor_id") @db.Uuid
  tokenHash     String                @unique @map("token_hash") @db.Char(64)  // sha256 hex of the current link token
  tokenVersion  Int                   @default(1) @map("token_version")        // "new link" bumps it
  lastNewLinkKey String?              @map("last_new_link_key") @db.Uuid       // Idempotency-Key of the last new link, for its replay
  status        ConfirmationStatus    @default(PENDING)
  expiresAt     DateTime              @map("expires_at")                       // delivered_at + confirmation.linkTtlHours; [b1208] extended only when the office makes a new link after it expired (U-25); was "never extended"
  phoneE164     String?               @map("phone_e164")                       // NULL = the customer's number is not a valid mobile; refreshed from the customer on every new link
  snapshot      Json                                                           // what the page shows, frozen at delivery
  response      ConfirmationResponse?
  comment       String?               @db.VarChar(300)
  respondedAt   DateTime?             @map("responded_at")
  // [b1208] noAnswerAt, noAnswerSource, noAnswerByUserId (the no-answer mark), answerSource, answeredRecipientId (who answered and how); §5.8
  createdAt     DateTime              @default(now()) @map("created_at")
  updatedAt     DateTime              @updatedAt @map("updated_at")
  messages OutboundMessage[]          // [b1208] plus recipients ConfirmationRecipient[], replies InboundMessage[]
  @@index([status, expiresAt])
  @@index([distributorId, createdAt])
  @@map("delivery_confirmations")
}
model OutboundMessage {                 // every send attempt and every app share
  id                String         @id @default(uuid()) @db.Uuid
  channel           MessageChannel
  provider          String         // mock | [b1208] http | share-whatsapp | share-sms | share-sheet | share-copy
  toPhoneE164       String?        @map("to_phone_e164")
  templateKey       String         @map("template_key")                  // sms.deliveryConfirm.v1; [b1208] or sms.deliveryConfirm.v2 (the reply line)
  locale            String         @default("en")
  bodyRedacted      String         @map("body_redacted") @db.VarChar(320) // link token replaced by [link]
  status            MessageStatus  @default(QUEUED)
  providerMessageId String?        @map("provider_message_id")
  errorCode         String?        @map("error_code")                    // MOCK_PROVIDER, NOT_A_TEST_PHONE, INVALID_NUMBER, …
  idempotencyKey    String         @unique @map("idempotency_key")       // confirm:<orderId>:v<n>:sms | share:<orderId>:<Idempotency-Key, or a new uuid> | [b1208] send:<orderId>:<Idempotency-Key>
  confirmationId    String?        @map("confirmation_id") @db.Uuid
  tokenVersion      Int?           @map("token_version")                 // the link version the message carried; reach and lastMessage read only the current one
  orderId           String?        @map("order_id") @db.Uuid
  distributorId     String?        @map("distributor_id") @db.Uuid
  createdByUserId   String?        @map("created_by_user_id") @db.Uuid
  // [b1208] sentByRole (the sender's role; NULL = the system), recipientId (FK confirmation_recipients); §5.8
  createdAt         DateTime       @default(now()) @map("created_at")
  sentAt            DateTime?      @map("sent_at")
  confirmation DeliveryConfirmation? @relation(fields: [confirmationId], references: [id], onDelete: Restrict)
  @@index([status, createdAt])
  @@index([orderId, createdAt])
  @@map("outbound_messages")
}
```
Add the relations in full (`tripStop`, `order`, `cylinder`, `cylinderType` and `event`, all `onDelete: Restrict`) when writing the schema. As built: `DeliveryConfirmation` also has its `order` relation (`order_id` → `orders`, RESTRICT), as §4.2's "Order back-relations" implies. Because `Cylinder.lastEvent` adds a second relation between `Cylinder` and `CylinderEvent` (named `CylinderLastEvent`), the existing one is named `CylinderEvents`; field names and DDL are unchanged.

### 4.4 inc2 hand edits
- **Pre-check:** block if any trip is `IN_PROGRESS`. A run started under the old rules can't be finished under the new ones. The message, as built: `runs in progress (<tripId> (<plate>), …). Finish each run with the Increment 1 apps first`, naming at most 20 runs and ending like inc1b's (§3.5).
- **Backfills**
  1. `last_event_id` = the newest event per cylinder, only where its `to_custody` matches the current custody. Otherwise leave it NULL; the cylinder must be scanned into the store before it can go out.
  2. `short_no` = `row_number()` per distributor by `created_at`. Then `next_cylinder_no = max + 1`. Labels are reprinted to show the number, written `AG-C0042`.
- **CHECKs**
  - `stop_cylinders_return_state_chk`: `(direction = 'GIVEN' AND return_state IS NULL) OR (direction = 'TAKEN_BACK' AND return_state IS NOT NULL AND return_state::text IN ('EMPTY','PART_FILLED','FULL'))`. The `::text` is needed because PART_FILLED is new in this file. The `IS NOT NULL` is needed because a CHECK passes when its expression is NULL: without it a TAKEN_BACK row with no return state would pass.
  - `cylinder_events_reason_chk`: `source IN ('SCAN','TYPED','REGISTRATION') OR reason IS NOT NULL`.
  - `stop_unlabelled_returns_count_chk`: `count > 0` (the API deletes the row for a count of 0).
  - `delivery_confirmations_answer_chk`: `(status = 'ANSWERED') = (response IS NOT NULL)`.

### 4.5 Write patterns
**Scan**, in one transaction:
1. A resend with the same `(actor, client_scan_id)` returns the recorded scan; a unique-key violation on it at insert is answered the same way.
2. A LOAD locks the trip's order rows first (§3.6). Then lock the cylinder row (`SELECT … FOR UPDATE`). Rows are always locked orders first (by id), then the trip, then the cylinder.
3. Check the rules in API_CONTRACT §9.2, in its order. The same move again under a new scan ID is answered ALREADY_RECORDED and writes nothing.
4. Insert the event with source, custody, states, trip, stop, order and scan ID.
5. Update the cylinder's custody, state and `last_event_id`.
6. For HANDOVER and TAKE_BACK, insert the `stop_cylinders` row. [b1208] For UNDO_HANDOVER, delete the visit's GIVEN row instead (§3.6 "Undo a hand-over").
7. For a LOAD, stamp `load_started_at` on the trip's open orders that have none (§3.6; [b1208] each load, so an order that joined later is stamped by the next one).

**Stop finish.**
1. Guarded: `UPDATE orders SET status = 'DELIVERED', delivered_at = now(), delivered_by_user_id = $u, delivery_method = 'SCANNED' WHERE id = $o AND delivered_at IS NULL AND status IN ('ASSIGNED','IN_TRANSIT')`. [b1208] Before it: at least one given, and fewer than ordered only with a give-short reason (API_CONTRACT §9.3).
2. If `confirmation.enabled`, insert the `delivery_confirmations` row ([b1208] and an `outbound_messages` row (`QUEUED`) only while `confirmation.autoSms` is on). The office manual delivery v2 does the same in its transaction.
3. [b1208] Unless the visit stays open (a 0.1.0 tap): the reasons on the order (`give_short_reason_code`, `give_short_note`, `take_back_short_reason_code`, `take_back_short_note`), the stop DONE with `notes` `{takeBackShort?, giveShort?}`, the audit `order.delivered_short` when short, and one `CUSTOMER_HAD_NONE` alert for that take-back reason on the Inc 2 route.
4. **No money.**

**Customer answer** ([b1208] one writer, `recordAnswerTx`, for the page and the text replies):
1. `UPDATE delivery_confirmations SET response, comment, responded_at = now(), status = 'ANSWERED', answer_source, answered_recipient_id WHERE id = $id AND status = 'PENDING'`, under the row lock and after the state checks (the link not expired).
   - [b1208 review] SRV-5: just before it, the answering recipient is credited by the customer's numbers now (`creditForAnswer`): her current main number MAIN, her second SECOND, any other number OTHER. A `confirmation_recipients` row whose kind differs takes the new kind, person and name (its id and tokens stay; audit `confirmation.recipient_kind`), so recipient kinds are no longer frozen at first use (a send relabels a row the same way). An OTHER row must name a contact (`confirmation_recipients_kind_chk`): a number nobody saved gets a hidden credit-only `client_contacts` row, archived from the start, named by the number, with no adder; it is never listed, searched or counted in the 10, and the answer's `answeredBy.name` is null.
2. Write the audit row (CUSTOMER; no IP or user agent, API_CONTRACT §5.3).
3. [b1208] An other person's answer is saved on them (`client_contacts.last_answer`, `last_answered_at`, `last_answer_order_id`).
4. In the same transaction, raise one `CUSTOMER_PROBLEM` alert if the answer is in `confirmation.caseOnAnswers` (`alerts.raise(…, tx)`, [b1208] with `answeredBy` in its context); if raising fails, the answer rolls back.
5. [b1208] A YES from the customer's own numbers or the order's own link closes an open `CUSTOMER_NO_ANSWER` alert of the order (`UPDATE alerts SET status = 'RESOLVED', resolved_by_user_id = NULL, resolution_note, context = context || {"autoResolved": …}`) with audit `case.auto_resolve`.
6. **No money.**

---

## 5. Increment 3 schema (`inc3_refills_dayend`)

### 5.1 Enums
| Enum | Change |
|---|---|
| `CylinderEventType` | add `FILLED` (scanned at the station; custody stays VEHICLE) and `ADJUSTED` (an approved day-end fix) |
| `CylinderEventSource` | add `DAY_END_FIX` (reason required by the existing CHECK) |
| `AlertType` | add `DAY_END_SUBMITTED` |
| new `FillingOrderCylinderStatus` | `PICKED_UP`, `FILLED`, `RETURNED` |
| new `DayCloseStatus` | `OPEN`, `SUBMITTED`, `APPROVED` (locked). Send-back and reopen return it to `OPEN`. |
| new `DayClosePlace` | `STORE`, `VAN`, `CUSTOMER`, `NOT_FOUND` (the sheet's "Missing", and the app's place for a LOST cylinder) |
| new `DayCloseDiff` | `MATCH`, `PLACE_DIFFERS`, `STATE_DIFFERS`, `PLACE_AND_STATE_DIFFER`, `UNKNOWN_CYLINDER` |

### 5.2 Changed models
| Model | Change |
|---|---|
| `FillingOrder` (:917) | `refillNo Int?` (`AG-R007`), `clientRequestId String? @db.Uuid`, `pickedUpAt`, `cancelledAt`, `cancelledByUserId`; relations `cylinders` and `cylinderEvents`. `@@unique([distributorId, refillNo])`, `@@unique([distributorId, clientRequestId])`, `@@index([distributorId, createdAt])`. One size per refill stays (`cylinderTypeId`, :921). `pricePerCylinderPaisa` and `totalCostPaisa` are written as 0. `pickedUpEmptyCount` and `filledCount` are legacy. |
| `CylinderEvent` | `fillingOrderId String?` (FK, RESTRICT) plus `@@index([fillingOrderId])` |
| `Distributor`, `User`, `Vehicle` | `isTest Boolean @default(false) @map("is_test")`, set by `pilot:setup --test` on distributors, their users, the drivers' users and vans; SUPER_ADMIN users are never test rows. The pilot reset deletes only test rows, what hangs off them and their audit rows (API_CONTRACT §10.3). |
| `StoredFile` | relations `dayCloseSheets` and `dayCloseUploads` |

### 5.3 New models
```prisma
model FillingOrderCylinder {
  id             String                     @id @default(uuid()) @db.Uuid
  fillingOrderId String                     @map("filling_order_id") @db.Uuid
  cylinderId     String                     @map("cylinder_id") @db.Uuid
  status         FillingOrderCylinderStatus @default(PICKED_UP)
  stateAtPickup  CylinderState              @map("state_at_pickup")   // EMPTY | PART_FILLED
  pickedUpAt     DateTime                   @default(now()) @map("picked_up_at")
  filledAt       DateTime?                  @map("filled_at")
  returnedAt     DateTime?                  @map("returned_at")       // the store's receive scan
  @@unique([fillingOrderId, cylinderId])
  @@index([cylinderId])
  @@map("filling_order_cylinders")
}
model DayClose {                        // one business day per distributor (Asia/Karachi, 03:00 cut-off); created OPEN by the first sheet download
  id                String         @id @default(uuid()) @db.Uuid
  distributorId     String         @map("distributor_id") @db.Uuid
  businessDate      DateTime       @map("business_date") @db.Date
  status            DayCloseStatus @default(OPEN)
  sheetSnapshotAt   DateTime?      @map("sheet_snapshot_at")    // when the newest sheet was made (the sheet time); only that sheet can be uploaded
  sheetFileId       String?        @map("sheet_file_id") @db.Uuid
  uploadFileId      String?        @map("upload_file_id") @db.Uuid
  uploadVersion     Int            @default(0) @map("upload_version")
  uploadedAt        DateTime?      @map("uploaded_at")
  uploadedByUserId  String?        @map("uploaded_by_user_id") @db.Uuid
  submittedAt       DateTime?      @map("submitted_at")
  approvedAt        DateTime?      @map("approved_at")
  approvedByUserId  String?        @map("approved_by_user_id") @db.Uuid
  sentBackReason    String?        @map("sent_back_reason")
  sentBackAt        DateTime?      @map("sent_back_at")
  reopenReason      String?        @map("reopen_reason")
  reopenedAt        DateTime?      @map("reopened_at")
  lockedAt          DateTime?      @map("locked_at")
  totals            Json?                                       // counts by place, state and size; frozen at approval: an APPROVED day's summary is read from it
  createdAt         DateTime       @default(now()) @map("created_at")
  updatedAt         DateTime       @updatedAt @map("updated_at")
  lines DayCloseLine[]
  @@unique([distributorId, businessDate])
  @@index([status, businessDate])
  @@map("day_closes")
}
model DayCloseLine {                    // one row per cylinder on the uploaded sheet; an upload replaces them, keeping applied fixes' links
  id                String         @id @default(uuid()) @db.Uuid
  dayCloseId        String         @map("day_close_id") @db.Uuid
  cylinderId        String?        @map("cylinder_id") @db.Uuid   // NULL = a number the app doesn't know
  sheetKey          String         @map("sheet_key")             // the number in its normal form (AG-C0042, read by parseCylinderNo); a registered extra cylinder gets the next short_no instead. [b1208] Sheet format 2: the cylinder's label at upload ("FAS 240225" or "AG-C0042"), unique within a shop
  cylinderTypeId    String?        @map("cylinder_type_id") @db.Uuid
  systemPlace       DayClosePlace? @map("system_place")
  systemHolderId    String?        @map("system_holder_id") @db.Uuid
  systemState       CylinderState? @map("system_state")
  systemLastEventId String?        @map("system_last_event_id") @db.Uuid // the cylinder's last event at upload (the review's Last scan); a fix is skipped when the cylinder's last event is newer than sheet_snapshot_at
  reportedPlace     DayClosePlace? @map("reported_place")
  reportedState     CylinderState? @map("reported_state")
  reasonCode        String?        @map("reason_code")         // reserved: NULL in the pilot (no reason list)
  note              String?                                      // "Why different": 3-200 characters on a differing row; the fix's reason
  diff              DayCloseDiff   @default(MATCH)
  appliedEventId    String?        @unique @map("applied_event_id") @db.Uuid
  skippedMovedAt    DateTime?      @map("skipped_moved_at")
  @@unique([dayCloseId, sheetKey])
  @@index([dayCloseId, diff])
  @@index([cylinderId])
  @@map("day_close_lines")
}
```

### 5.4 inc3 hand edits
- **Pre-check:** block if any refill is not terminal (COMPLETED, CANCELLED, FAILED) and not PENDING. Refills in flight under the old count-based steps can't be finished by scans.
- **Backfills:** `refill_no` per distributor plus `next_refill_no`; `cancelled_at = updated_at` for CANCELLED refills.
- **CHECKs**
  - `filling_orders_count_chk CHECK (requested_count > 0) NOT VALID`. The maximum of 30 is a setting, enforced in code.
  - `foc_pickup_state_chk`: `state_at_pickup::text IN ('EMPTY','PART_FILLED')`.
  - `foc_steps_chk`: the status matches the timestamps.
  - `day_closes_locked_chk`: `(status = 'APPROVED') = (locked_at IS NOT NULL)`.
  - `dcl_unknown_chk`: `(diff = 'UNKNOWN_CYLINDER') = (cylinder_id IS NULL)`.
- **Approval** is one transaction with `{ timeout: 60000 }` (Prisma's default is 5 seconds). Lock the day row `FOR UPDATE` and re-check SUBMITTED and the version. Then, for each line with `diff <> 'MATCH'`, in sheet order:
  1. Lock the cylinder (an `UNKNOWN_CYLINDER` line has none).
  2. If the cylinder's last event is newer than the day's `sheet_snapshot_at` (it moved since the sheet), set `skipped_moved_at` and move on.
  3. Apply the line's fix (API_CONTRACT §10.2). `MOVE_TO_STORE`, `SET_STATE` and `MARK_LOST` each insert one `ADJUSTED` event (source `DAY_END_FIX`, the line's `note` as reason, actor the approver, from and to custody and state) and update the cylinder. `REGISTER` allocates the next `short_no` (`next_cylinder_no`) and inserts a `REGISTERED` event (source `REGISTRATION`) into the home store with the line's size and state. `NOTE_ONLY` changes nothing. Set `applied_event_id` and the cylinder's `last_event_id`.

  Then set the day to APPROVED with `approved_at`, `approved_by_user_id`, `locked_at` and the frozen `totals`, resolve its `DAY_END_SUBMITTED` alert, and write the `day.approve` audit row (diff: applied, skipped, unchanged and registered counts).
- **Business date in SQL:** never write the zone or the cut-off as literals. A query for one business day filters `ts >= $start AND ts < $end`, with the bounds from `businessDayRange(date, { timezone, cutoffLocalTime })` (shared-utils). A query that groups by business date uses `((ts AT TIME ZONE 'UTC') AT TIME ZONE $tz - $cutoff::interval)::date`, with `$tz` = `day.timezone` and `$cutoff` = `day.cutoffLocalTime` (for example '03:00'), both read from SettingsService. With the defaults this is the old `'Asia/Karachi'` and `interval '3 hours'`. Prisma `DateTime` columns are `timestamp(3)` without time zone, holding UTC.
- **Calendar date in SQL** (an expense's "today", fuel-log months): the same zone with no cut-off, `((ts AT TIME ZONE 'UTC') AT TIME ZONE $tz)::date`, with `$tz` = `day.timezone` (Asia/Karachi).

### 5.5 As built (inc3, 2026-10-24)
The migration is `20261024021613_inc3_refills_dayend`. Its generated DDL is `prisma migrate diff` from a snapshot of the Inc 2 schema (`--base-file`, §2.4), then hand-edited as §5.4 says. It was proven on a fresh database (no drift, including the CI shadow-database check), on Inc 2-shaped data through `migrate.sh` (exact numbers, nothing else changed, no money moved, a re-run changes nothing), with the pre-check blocking (nothing applied) and with resolve-then-redeploy.
- **The fix is not stored** (G09-03). `DayCloseFix` (MOVE_TO_STORE, SET_STATE, MARK_LOST, REGISTER, NOTE_ONLY) follows from `(system_place, system_state, reported_place, reported_state)` through `deriveDayCloseFix` in shared-utils. A blank sheet cell means the app's value, Missing means LOST (so a Missing row of a FULL cylinder is PLACE_AND_STATE_DIFFER), and NOTE_ONLY changes nothing.
- **Relations and foreign keys, all RESTRICT:** `filling_order_cylinders` to `filling_orders` and `cylinders`; `cylinder_events.filling_order_id` to `filling_orders`; `day_closes` to `distributors` and twice to `stored_files` (relations `DayCloseSheet` and `DayCloseUpload`); `day_close_lines` to `day_closes`, `cylinders`, `cylinder_types` and `cylinder_events` (the applied event, relation `DayCloseLineAppliedEvent`). Every new table and foreign key is also in the pilot reset's map (`reset-graph.ts`, API_CONTRACT §10.5), which a DB test checks.
- **`cylinder_events.filling_order_id`** is set on a refill pickup (SCAN_OUT, no trip), a fill (FILLED) and the store's receive of a refill cylinder (SCAN_IN), and on an approved day-end MOVE_TO_STORE fix of a cylinder still on an open refill line. The schema comment says so.
- **Pre-check message:** `MIGRATION_BLOCKED inc3: refills in progress (<code> <id> (<status>), … and N more). Finish each refill with the Increment 2 apps first (the driver's steps up to Returned, then the office's Mark complete; a refill not yet picked up may instead be cancelled by its shop), run "prisma migrate resolve --rolled-back 20261024021613_inc3_refills_dayend", then deploy again.` It names at most 20 refills.
- **Backfill:** refill numbers per shop by `(created_at, id)`, continuing after `GREATEST(max refill_no, next_refill_no − 1)` as inc2's `short_no` does, then the counter moves on; `cancelled_at = updated_at` for CANCELLED refills. Re-running it changes nothing.
- **CHECKs:** the five of §5.4, of which only `filling_orders_count_chk` is NOT VALID. `foc_steps_chk`: PICKED_UP has neither time, FILLED has `filled_at`, RETURNED has `returned_at`, filled or not.
- **`day_closes`:** the first sheet download creates the row (`INSERT … ON CONFLICT` on `day_closes_distributor_id_business_date_key`, then `FOR UPDATE`); `totals` is the `DayCloseTotals` of API_CONTRACT §10.5, counted after the approval's fixes.
- **`day_close_lines`:** `system_*` are read inside the upload's transaction; `reported_place` and `reported_state` keep the sheet's raw values (null for a blank cell); an Extra cylinders line has `cylinder_id` NULL, `reported_place` STORE and `sheet_key` the sheet's number, and `applied_event_id` points at the new cylinder's REGISTERED event; `skipped_moved_at` is the time of the move that caused the skip. A new upload replaces the lines but keeps each applied fix's `applied_event_id` on the new line of the same cylinder or extra number, and a registered number left off the sheet passes it to the new cylinder's own line (API_CONTRACT §10.2). An approval counts a REGISTER line that already has an applied event as unchanged (review23 holder-scans-07).

### 5.6 users_app_seen (follow-ups, 2026-10-25)
Which app each shop and driver last used, so the switch-over checks every pilot phone with one look at the office website (API_CONTRACT §1.2, §1.4 `AppStatus`, §8.5 step 10). The migration is `20261025113630_users_app_seen`, made with `npm run db:new-migration -- users_app_seen` against HEAD, whose schema is the Increment 3 release's (snapshot `test/helpers/fixtures/schema.inc3.prisma`, which the `inc3` test release now uses, as inc1a, inc1b and inc2 use theirs).

| Column (`users`) | Type | Meaning |
|---|---|---|
| `app_variant` | text, null | `driver` or `distributor`: the app of the user's latest signed-in call from their own app (`X-App-Variant`, or the role's app for the installed 0.1.0 JS, which sends no header) |
| `app_version` | text, null | that call's `X-App-Version`, or "0.1.0" without one: the version the update gate read |
| `app_seen_at` | timestamp(3), null | when that call came (UTC, like every `DateTime`) |

- **Hand edits:** no pre-check (nothing can block three new nullable columns) and no backfill (a user's app is known only from their next call). Two CHECKs, both validated at once because every existing row has the three columns NULL: `users_app_seen_chk` (all three NULL, or `app_variant IN ('driver', 'distributor')` with the version and the time set) and `users_app_version_chk` (`x.y.z` with an optional `-pre` or `+build` suffix, the API's `parseAppVersion`).
- **Expand only:** the previous release keeps starting and writing (its client never selects the new columns). Today's code reads them, so it runs only after the migration, as every deploy does (§2.5).
- **One writer:** AppSeenService (`apps/api/src/common/app-seen`), from the update gate, with a raw `UPDATE users SET app_variant, app_version, app_seen_at = (now() AT TIME ZONE 'UTC')`, so `updated_at` keeps meaning a change to the user. It writes when the app or its version changes, and otherwise at most every 10 minutes per user and API process, also for a call the gate refuses; a failed write is logged and never fails the call. No audit row: it is not a change anyone makes.
- **Readers:** the office's `GET /drivers`, `GET /drivers/:id`, `GET /distributors` and `GET /distributors/:id`, which derive `app.status` from it and `app.minVersion` (`AppStatus`, not stored). The pilot reset needs nothing new: the columns go with the user rows it deletes.
- **Proved:** on a fresh database (no drift, the CI shadow check), and on an Increment 3 database with Increment 2-shaped data through `migrate.sh` (no drift, every row of every table unchanged, the users rows' old columns included, the new ones NULL, no money moved), with the CHECKs refusing what AppSeenService never writes (TEST_CASES MIG-020).

### 5.7 flat_delivery_cost (2026-10-26)
The owner's decision (DECISIONS ADR-08): "We are managing deliveries not cylinder pricing. Only delivery costs." The delivery cost is ONE flat amount per order, set per distributor per zone (`distributor_zone_prices.base_paisa`, unchanged), whatever cylinders the order holds; there are no per-size amounts in the data. The migration is `20261026023716_flat_delivery_cost`, made with `npm run db:new-migration -- flat_delivery_cost` against HEAD, whose schema is the users_app_seen release's (snapshot `test/helpers/fixtures/schema.appseen.prisma`, which the `appseen` test release now uses).

| Dropped | Was |
|---|---|
| table `distributor_zone_price_sizes` (its rows, two foreign keys and `dzps_amount_chk` go with it) | an optional amount per full cylinder by size, on top of the base |
| `order_lines.fee_per_cylinder_paisa`, `order_lines.fee_paisa` | each line's copy of that amount at placement |

- **Pre-check:** a comment only, on purpose. Release 2 is not deployed anywhere: live runs af889bf, which never had these, and this migration ships in release 2 with inc1a, which creates them in the same deploy, so on live the table is still empty when it is dropped. A database that ran inc1a earlier (dev, test, a staging rehearsal) holds test data only.
- **Placed orders keep their cost:** `orders.delivery_fee_paisa` (what was deducted, and what a cancel before delivery has started refunds), `fee_status`, `fee_base_paisa` and `fee_details` are not touched. No money moves; no backfill; no new CHECK.
- **Contract step in one release:** a drop normally waits one release after the code stops using the old shape (§1 rule 6). Here live's previous release never knew these columns, and a database whose code did holds only test data.
- **Code:** `ZonePriceLookup.priceFor` reads the one price row in one statement; `DistributorZoneStrategy` charges `base_paisa` once per order (a line must still name a cylinder size); orders insert their lines without amounts; the pilot reset no longer lists the dropped table.
- **Proved:** on a fresh database (no drift, the CI shadow check), and on a users_app_seen database with Increment 2-shaped data plus a per-size row and line amounts, through `migrate.sh` (no drift, the table and the two columns gone, every other row of every table unchanged, each order's cost unchanged, no money moved) (TEST_CASES MIG-021).

### 5.8 owner_batch_1208 (2026-12-08)
The owner's batch of 2026-12-08 (DECISIONS ADR-24 to ADR-28 and the rewritten ADR-12 and ADR-15; API_CONTRACT §11) ships **one** migration, `20261208215134_owner_batch_1208`, made with `npm run db:new-migration -- owner_batch_1208` against HEAD df24823 (the flat_delivery_cost schema, snapshot `test/helpers/fixtures/schema.flatcost.prisma`, which the `flatcost` test release uses), then hand-edited in the §2.4 order. One transaction. No money: nothing here reads or writes balances or `ledger_entries`.

**No schema for changes 1 and 9.**
- Change 1 (multi-order trips): the join window is the trip's STORE_PICKUP `trip_stops.status`; the refund cut-off is the existing `orders.load_started_at`; the reassign guard reads `cylinder_events.order_id` (already indexed); the visit order is the existing `trip_stops.seq` with its unique `(trip_id, seq)`; "out for delivery" is computed. A "one loading trip per driver and store" index was rejected: it would need a denormalised column and a backfill, and data from before the rule may legally hold two such trips, so it could fail to build at release. The per-driver advisory lock gives the guarantee from now on (§3.6 "Assign a driver").
- Change 9 (top-up screenshots): `payments.proof_file_id` (a nullable foreign key) and the legacy `proof_url` already exist, and `stored_files` rows are never deleted, so a replaced screenshot stays on record. `hasProof` (a stored file, or a non-empty legacy slip URL) is derived in `payment.dto.ts`. No CHECK: approved legacy rows have no screenshot, and the switch `topup.proofRequired` can be off.

**Enums**
| Enum | Change |
|---|---|
| `CylinderEventType` | add `HANDOVER_UNDONE`: the driver undid a hand-over on an open visit (CLIENT → the trip's van, state kept, the visit's GIVEN row deleted) |
| `AlertType` | add `CUSTOMER_HAD_NONE` (a case: a take-back short with "Customer had none"; context `CustomerHadNoneContext`) and `CUSTOMER_NO_ANSWER` (a case: the visit ended without the customer's answer; context `CustomerNoAnswerContext`) |
| new `ConfirmationRecipientKind` | `MAIN`, `SECOND`, `OTHER` |
| new `ConfirmationAnswerSource` | `LINK` (the order's own link), `LINK_SMS` (a recipient's link in our text), `LINK_SHARED` (a recipient's link sent from a phone: WhatsApp), `SMS_REPLY` |
| new `ConfirmationNoAnswerSource` | `DRIVER`, `TRIP_FINISHED`, `LINK_EXPIRED` (the last two only while `confirmation.noAnswerAtTripEnd` is on) |
| new `InboundReplyOutcome` | `RECORDED`, `SAME_ANSWER`, `ALREADY_ANSWERED`, `CLOSED`, `NO_MATCH`, `NOT_UNDERSTOOD`, `STAFF_NUMBER`, `REPLIES_OFF`, `CONFIRMATIONS_OFF` |

The `CylinderEventSource` comment now says: `REGISTRATION` is a registration without a scan (bulk register, the setup file, day-end); a registration by maker + serial records `SCAN` or `TYPED`.

**Changed models**
| Model | Fields (`@map` snake_case) | Notes |
|---|---|---|
| `Order` | `giveShortReasonCode String?` (`give_short_reason_code`), `giveShortNote String? @db.VarChar(300)` | `GiveShortReason`, from the visit's or the office's finish |
| | `takeBackShortReasonCode String?` (`take_back_short_reason_code`), `takeBackShortNote String? @db.VarChar(300)` | `TakeBackShortReason`; back-filled from `trip_stops.notes` (B1) |
| `Client` | `secondPhone String?` (`second_phone`), relation `contacts ClientContact[]` | E.164 mobile, never the main one, **not unique** |
| `Cylinder` | `serial String` | **`@unique` dropped**: serials repeat across makers |
| | `serialNorm String?` (`serial_norm`) | A–Z and 0–9 only; set exactly when `makerId` is |
| | `makerId String? @db.Uuid` (`maker_id`) | relation `maker CylinderMaker?`, `onDelete: Restrict` |
| | `testDate DateTime? @db.Date` (`test_date`) | T.D: the first day of its month |
| | `tareKg Decimal? @db.Decimal(4, 1)` (`tare_kg`) | T.W |
| | `qrCode String? @unique` (`qr_code`) | **nullable**: NULL for a cylinder registered by maker + serial |
| | `@@unique([makerId, serialNorm])`, `@@index([serialNorm])` | `@@unique([distributorId, shortNo])` stays; `shortNo` is the old label's number (§4.2) |
| `DeliveryConfirmation` | `noAnswerAt DateTime?` (`no_answer_at`) | set once, when the step closes without an answer |
| | `noAnswerSource ConfirmationNoAnswerSource?` (`no_answer_source`) | |
| | `noAnswerByUserId String? @db.Uuid` (`no_answer_by_user_id`) | no FK (§1 rule 5): the driver (DRIVER), whoever finished the trip (TRIP_FINISHED), NULL for LINK_EXPIRED (the system) |
| | `answerSource ConfirmationAnswerSource?` (`answer_source`) | NULL until ANSWERED |
| | `answeredRecipientId String? @db.Uuid` (`answered_recipient_id`) | **no FK** (a cycle with `confirmation_recipients` would block the pilot reset's delete order) |
| | `expiresAt` (doc only) | "delivered_at + confirmation.linkTtlHours; extended only when the office makes a new link after it expired" (was "never extended") |
| | relations `recipients ConfirmationRecipient[]`, `replies InboundMessage[]` | |
| `OutboundMessage` | `sentByRole UserRole?` (`sent_by_role`) | NULL = the system (the automatic text) |
| | `recipientId String? @db.Uuid` (`recipient_id`) | relation `recipient ConfirmationRecipient?`, `onDelete: Restrict` |
| | `@@index([recipientId])`, `@@index([toPhoneE164, createdAt])` | the reply match: the newest text to a number |

`OutboundMessage`'s comments also say: `provider` may be `http`; `templateKey` may be `sms.deliveryConfirm.v2`; the idempotency key may be `send:<orderId>:<Idempotency-Key>`. `Order.loadStartedAt`'s comment says "the first load scan on the order's trip while the order is on it: the refund cut-off".

**New models**
```prisma
model CylinderMaker {                   // the office's list; shops pick by tap
  id        String   @id @default(uuid()) @db.Uuid
  name      String                                  // "Fast Gas": 2–60 characters, trimmed
  nameKey   String   @unique @map("name_key")       // a–z and 0–9 only ("fastgas")
  shortName String   @unique @map("short_name")     // "FAS": 2–6 capitals or digits, a letter first; never a shop code; locked once used
  isActive  Boolean  @default(true) @map("is_active")
  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")
  cylinders Cylinder[]
  @@map("cylinder_makers")
}
model ClientContact {                   // "other people" saved on a customer
  id                String                @id @default(uuid()) @db.Uuid
  clientId          String                @map("client_id") @db.Uuid            // FK clients, RESTRICT
  distributorId     String                @map("distributor_id") @db.Uuid       // no FK, for scoping
  name              String                @db.VarChar(80)
  phoneE164         String                @map("phone_e164")
  addedByUserId     String?               @map("added_by_user_id") @db.Uuid     // no FK
  createdAt         DateTime              @default(now()) @map("created_at")
  lastUsedAt        DateTime?             @map("last_used_at")
  lastAnswer        ConfirmationResponse? @map("last_answer")
  lastAnsweredAt    DateTime?             @map("last_answered_at")
  lastAnswerOrderId String?               @map("last_answer_order_id") @db.Uuid // no FK
  archivedAt        DateTime?             @map("archived_at")                   // removed by the shop, or by the 10-person cap
  recipients ConfirmationRecipient[]
  @@unique([clientId, phoneE164])
  @@index([clientId, archivedAt])
  @@map("client_contacts")
}
model ConfirmationRecipient {           // one per (confirmation, number); its two link tokens, hashed
  id              String                    @id @default(uuid()) @db.Uuid
  confirmationId  String                    @map("confirmation_id") @db.Uuid       // FK, RESTRICT
  distributorId   String                    @map("distributor_id") @db.Uuid        // no FK
  kind            ConfirmationRecipientKind
  clientContactId String?                   @map("client_contact_id") @db.Uuid     // FK client_contacts, RESTRICT; set exactly for OTHER
  phoneE164       String                    @map("phone_e164")
  name            String?                   @db.VarChar(80)                         // OTHER: the person's name then
  tokenVersion    Int                       @map("token_version")                   // the link version the hashes belong to
  smsTokenHash    String                    @unique @map("sms_token_hash") @db.Char(64)
  shareTokenHash  String                    @unique @map("share_token_hash") @db.Char(64)
  createdByUserId String?                   @map("created_by_user_id") @db.Uuid     // no FK
  createdAt       DateTime                  @default(now()) @map("created_at")
  messages OutboundMessage[]
  replies  InboundMessage[]
  @@unique([confirmationId, phoneE164])
  @@index([clientContactId])
  @@map("confirmation_recipients")
}
model InboundMessage {                  // every text received, with what it did
  id                String                @id @default(uuid()) @db.Uuid
  channel           MessageChannel        @default(SMS)
  provider          String                                                   // the live provider ("mock", "http")
  providerMessageId String                @map("provider_message_id") @db.VarChar(200)  // "sim-<uuid>" for a test reply
  fromPhoneE164     String?               @map("from_phone_e164")               // NULL: not a Pakistani mobile
  fromRaw           String                @map("from_raw") @db.VarChar(32)
  body              String                @db.VarChar(320)
  receivedAt        DateTime              @map("received_at")
  parsedAnswer      ConfirmationResponse? @map("parsed_answer")
  outcome           InboundReplyOutcome?                                       // NULL only inside the receiving transaction
  confirmationId    String?               @map("confirmation_id") @db.Uuid      // FK, RESTRICT: the matched order's link
  recipientId       String?               @map("recipient_id") @db.Uuid         // FK, RESTRICT
  distributorId     String?               @map("distributor_id") @db.Uuid       // no FK
  simulatedByUserId String?               @map("simulated_by_user_id") @db.Uuid // test mode only; no FK
  createdAt         DateTime              @default(now()) @map("created_at")
  @@unique([provider, providerMessageId])
  @@index([fromPhoneE164, createdAt])
  @@index([confirmationId, createdAt])
  @@map("inbound_messages")
}
```

**Hand edits**, in the §2.4 order (each marked `[hand edit]` in the file):
1. **Pre-check:** none. Every statement adds a nullable column, a new table, a new enum or enum value, an index over columns that are NULL on every row, or relaxes a rule (`cylinders_serial_key` dropped, `qr_code` nullable). No existing row can block it.
2. **Generated DDL**, unchanged: the three enum values (never used as literals in this file: 55P04), the four new enums, `DROP INDEX "cylinders_serial_key"`, the new columns, `qr_code DROP NOT NULL`, the four tables, 15 indexes (`cylinder_makers_name_key_key`, `cylinder_makers_short_name_key`, `cylinders_serial_norm_idx`, `cylinders_maker_id_serial_norm_key`, `client_contacts_client_id_phone_e164_key`, `client_contacts_client_id_archived_at_idx`, `confirmation_recipients_sms_token_hash_key`, `confirmation_recipients_share_token_hash_key`, `confirmation_recipients_confirmation_id_phone_e164_key`, `confirmation_recipients_client_contact_id_idx`, `inbound_messages_provider_provider_message_id_key`, `inbound_messages_from_phone_e164_created_at_idx`, `inbound_messages_confirmation_id_created_at_idx`, `outbound_messages_recipient_id_idx`, `outbound_messages_to_phone_e164_created_at_idx`) and seven foreign keys, all `ON DELETE RESTRICT` (`cylinders.maker_id`, `client_contacts.client_id`, `confirmation_recipients.confirmation_id` and `.client_contact_id`, `outbound_messages.recipient_id`, `inbound_messages.confirmation_id` and `.recipient_id`).
3. **Backfills**, each re-runnable (`IS NULL` guards) and a no-op on an empty database:
   ```sql
   -- B1 (change 2): the short take-back reasons trip_stops.notes has held since Inc 2 (closeStop writes exactly
   --    JSON.stringify({takeBackShort: {...}}), so the LIKE guard casts only those rows).
   UPDATE orders o
   SET take_back_short_reason_code = s.reason_code,
       take_back_short_note        = s.note
   FROM (
     SELECT DISTINCT ON (ts.order_id) ts.order_id,
            ts.notes::jsonb -> 'takeBackShort' ->> 'reasonCode'      AS reason_code,
            LEFT(ts.notes::jsonb -> 'takeBackShort' ->> 'note', 300) AS note
     FROM trip_stops ts
     WHERE ts.stop_type = 'DELIVERY' AND ts.status = 'DONE' AND ts.order_id IS NOT NULL
       AND ts.notes LIKE '{"takeBackShort":%'
     ORDER BY ts.order_id, ts.completed_at DESC NULLS LAST, ts.id DESC
   ) s
   WHERE o.id = s.order_id
     AND o.take_back_short_reason_code IS NULL
     AND s.reason_code IN ('CUSTOMER_KEPT', 'CUSTOMER_HAD_NONE', 'OTHER');
   -- B2 (change 6): who sent each existing message (shops and the office shared; drivers never sent). System texts stay NULL.
   UPDATE outbound_messages om SET sent_by_role = u.role
   FROM users u WHERE u.id = om.created_by_user_id AND om.sent_by_role IS NULL;
   -- B3 (change 7): answers given before this release came on the order's own link.
   UPDATE delivery_confirmations SET answer_source = 'LINK'
   WHERE status = 'ANSWERED' AND answer_source IS NULL;
   ```
   No alert is back-filled for an old "Customer had none" visit, and no no-answer mark for an old link (switches never back-fill). No backfill for cylinders: every existing cylinder keeps its old label (no maker, no stamps).
4. **CHECKs** (19; Prisma never diffs them; all validated at once except where NOT VALID):

   | Constraint | Rule |
   |---|---|
   | `orders_give_short_note_chk`, `orders_take_back_short_note_chk` | a note only with its reason code |
   | `delivery_confirmations_no_answer_chk` | `no_answer_at` and `no_answer_source` set together; a user only with a mark; a DRIVER mark always has its user, while a LINK_EXPIRED (system) mark has none |
   | `delivery_confirmations_attribution_chk` | `answer_source` only on an ANSWERED link; `answered_recipient_id` only with a recipient's source (not `LINK`) |
   | `outbound_messages_sent_by_role_chk` (**NOT VALID**) | `sent_by_role` NULL, DRIVER, DISTRIBUTOR or SUPER_ADMIN; NOT VALID so a row of a user whose role changed since can't block the deploy (new rows are checked) |
   | `clients_second_phone_chk` | `second_phone` NULL, or `^\+923[0-9]{9}$` and not the main `phone` |
   | `client_contacts_phone_chk`, `confirmation_recipients_phone_chk` | the number is `^\+923[0-9]{9}$` |
   | `client_contacts_last_answer_chk` | `last_answer` and `last_answered_at` set together |
   | `confirmation_recipients_kind_chk` | a saved contact exactly for an OTHER recipient |
   | `cylinder_makers_name_chk`, `cylinder_makers_name_key_chk`, `cylinder_makers_short_name_chk` | a trimmed name of 2–60 characters; its key `^[a-z0-9]{2,60}$`; a short name `^[A-Z][A-Z0-9]{1,5}$` |
   | `cylinders_maker_serial_chk` | `maker_id` and `serial_norm` set together |
   | `cylinders_serial_norm_chk` | `serial_norm` `^[A-Z0-9]{3,30}$` and `serial` 3–40 characters |
   | `cylinders_stamps_chk` | a cylinder with a maker has its T.D and T.W |
   | `cylinders_test_date_chk` | T.D is the first of a month, from 1970 to 2099 |
   | `cylinders_tare_chk` | T.W 1.0–150.0 |
   | `cylinders_findable_chk` | every cylinder can be found: a maker (and serial) or an old QR value |

**Expand only.** The previous release keeps starting and writing during the deploy window: it never selects the new columns, always writes `serial` and `qr_code`, and checks serial duplicates in code. **Rollback** past the migration is a forward fix or the pre-deploy snapshot (§1 rule 6, §2.6): the previous code answers 500 on HANDOVER_UNDONE events, on the two new alert types and on a NULL `qr_code`.

**Pilot reset** (`reset-graph.ts`, API_CONTRACT §10.5): `OWNED_BY` gains `client_contacts.client_id` and `.distributor_id`; `confirmation_recipients.confirmation_id`, `.client_contact_id` and `.distributor_id`; `outbound_messages.recipient_id`; `inbound_messages.confirmation_id`, `.recipient_id` and `.distributor_id`. `POINTS_AT` gains `client_contacts.added_by_user_id`, `confirmation_recipients.created_by_user_id` and `inbound_messages.simulated_by_user_id`. `DELETE_ORDER` deletes `inbound_messages` before `outbound_messages`, `confirmation_recipients` right after `outbound_messages` (before `delivery_confirmations`), and `client_contacts` right before `client_addresses`. `cylinder_makers` is in `NEVER_DELETED` (makers are shared by every shop). SET-009 checks the map covers every foreign key.

**The next release's contract step** (not in this migration): `delivery_confirmations_answered_source_chk CHECK (status <> 'ANSWERED' OR answer_source IS NOT NULL)`, added NOT VALID, then VALIDATE. It waits one release because the previous release can still answer without a source during the deploy window.

**Proved** (TEST_CASES MIG-022 to MIG-025: four describe blocks of `test/migrations/owner-batch-1208.e2e-spec.ts`, plus the file-shape checks of `owner-batch-1208-contracts.spec.ts`): on a fresh database with no drift, and on a flat_delivery_cost database with Increment 2-shaped data (`inc2-today.sql`, plus stop notes with take-back JSON and one non-JSON note, shop and office share rows, a system text, and answered and pending confirmations): each backfill exact; re-running each changes nothing; every other column of every table unchanged; each CHECK refuses what it should; no money moved. MIG-022 is cylinder identity (makers, stamps, the maker + serial key), MIG-023 the order reasons and B1, MIG-024 the send roles, the no-answer columns (with the revised no-answer CHECK) and B2, MIG-025 the second number, contacts, recipients, replies and B3. The contracts spec checks the header, the order (1)–(4), that no value this file adds to an existing enum is used as a literal, the 19 CHECK names and the three backfills.

---

## 6. Raw SQL and PostGIS caveats
1. **Rows with a required `Unsupported("geometry")` column are created with raw INSERTs.** These sites must keep working:
   - orders.service.ts:37 (orders) and :273, :280 (trip_stops);
   - dispatch.service.ts:96, :103;
   - stores.service.ts:21;
   - zones.service.ts:32;
   - clients.service.ts:63;
   - filling-stations.service.ts:53.

   Every new column on these tables is nullable or has a database default. New values are set in the same raw INSERT, or in the same transaction.
2. **`@default(uuid())` is client-side.** Raw SQL and backfills use `gen_random_uuid()`. Enum parameters need `::"EnumName"` casts.
3. **Geometry reads stay raw** (`ST_X`/`ST_Y`), as in trips.service.ts:82-106.
4. **GIST indexes are declared in the schema** (`@@index([…], type: Gist)`), never in raw SQL.
5. **Extensions:** the baseline creates `postgis`, `uuid-ossp` and `pgcrypto`. Prisma never drops them. **Never run `prisma db pull`.**
6. **Zone lookup is one rule everywhere**, in code and backfills: active zones only, `ST_Covers` (border points count), `ORDER BY ST_Area(polygon), created_at, id LIMIT 1`. It replaces `ST_Contains … LIMIT 1` at zones.service.ts:47-55.
7. **Never change a geometry type or SRID through a Prisma diff.** It rewrites the table.
8. **Plain `CREATE INDEX` is fine** at the pilot's size. `CONCURRENTLY` can't run inside a migration's transaction.

## 7. Constraint to API result (one central Prisma error filter)
| Constraint or condition | API result |
|---|---|
| `payments_bank_reference_key_key` | 409 `TOPUP_BANK_REFERENCE_USED` |
| `orders_distributor_id_client_request_id_key`, `payments_…`, `filling_orders_…` (Inc 3), `clients_distributor_id_client_request_id_key`, `expenses_client_request_id_key`, `distributors_client_request_id_key` | return the first record, 200 plus `Idempotent-Replay: true` |
| `ledger_entries_idempotency_key_key`, `outbound_messages_idempotency_key_key`, `cylinder_events_actor_user_id_client_scan_id_key` | the step was already done: return the first result (a correction answers 200 with `Idempotent-Replay: true`, API_CONTRACT §7.8) |
| the guarded balance update changed 0 rows; CHECK `distributors_balance_chk` (23514) as a safety net | 409 `WALLET_INSUFFICIENT_BALANCE` |
| `stop_cylinders_trip_stop_id_cylinder_id_key` | 409 `SCAN_GIVEN_THIS_VISIT` (the service checks first; this is the safety net) |
| `distributor_zone_prices_distributor_id_zone_id_key` (two first saves at once) | retry once, then 409 `CONFLICT_STALE_STATE` |
| `distributors_home_store_id_key` | 409 `STORE_IN_USE` |
| `distributors_code_key` / `distributors_code_chk` | 409 `DISTRIBUTOR_CODE_IN_USE` / 400 `DISTRIBUTOR_CODE_INVALID` |
| `expense_types_name_key_key` | 409 `EXPENSE_TYPE_NAME_TAKEN` |
| `clients_distributor_id_phone_key` (from 1b; the service checks first, under the distributor-row lock, §3.6) | 409 `CLIENT_PHONE_EXISTS` with the existing customer's `{clientId, name}` |
| `users_phone_key` | 409 `USER_PHONE_IN_USE` |
| `day_closes_distributor_id_business_date_key` | return the existing day |
| [b1208] `client_contacts_client_id_phone_e164_key`, `confirmation_recipients_confirmation_id_phone_e164_key` | never surfaced: the insert is `ON CONFLICT DO NOTHING`, then the row is re-read (under the client row lock or the confirmation row lock) |
| [b1208] `confirmation_recipients_sms_token_hash_key`, `confirmation_recipients_share_token_hash_key` | 409 `CONFLICT_DUPLICATE` (a token collision: 130 bits, never expected) |
| [b1208] `inbound_messages_provider_provider_message_id_key` | the message was received before: 200 with `Idempotent-Replay` and its stored outcome (`ON CONFLICT DO NOTHING`, then re-read) |
| [b1208] `clients_second_phone_chk` (23514) | 400 `VALIDATION_FAILED` (the service checks first: `INVALID_PHONE`, `SAME_AS_MAIN`); any CHECK without its own code is a `VALIDATION_FAILED` |
| [b1208] `cylinders_maker_id_serial_norm_key` | 409 `CYLINDER_ALREADY_REGISTERED` (the services re-run once and answer with the details first; this is the safety net) |
| [b1208] `cylinder_makers_name_key_key` | 409 `CYLINDER_MAKER_NAME_TAKEN` |
| [b1208] `cylinder_makers_short_name_key` | 409 `CYLINDER_MAKER_SHORT_TAKEN` |

"Return the first record" (or the existing day) is done by the owning service, which catches the violation and re-reads the row. A violation of one of these keys that reaches the central filter answers 409 `CONFLICT_DUPLICATE`, as the built `KNOWN_UNIQUE_CONSTRAINTS` does.

## 8. shared-types mirror (packages/shared-types/src)
Every enum change above is mirrored in the same pull request:
- **order.types.ts:** `OrderFeeStatus`, `FeeStrategy`, `DeliveryMethod`, `OrderStage`, `OrderCancelReason`, `DeliveryFailureReason`; Order DTO fields. `OrderPaymentStatus` is marked deprecated.
- **payment.types.ts:** `PaymentStatus.REJECTED`, `PayerChannel`, `TopupRejectReason`; `providerTxnId` optional.
- **ledger.types.ts:** `CREDIT_ORDER_REVERSAL`, `DEBIT_REFILL`, `StatementKind`, `CorrectionReason`.
- **trip.types.ts:** `TripStopStatus`.
- **cylinder.types.ts** (Inc 2): `PART_FILLED`, `REGISTERED`, `CylinderEventSource`, `shortNo`. Inc 3 adds `FILLED` and `ADJUSTED`. [b1208] `HANDOVER_UNDONE`, `UNDO_HANDOVER` in the scan actions, and the maker and stamp DTOs (`CylinderMakerRef`, `CylinderMakerDto`, `CylinderStampsDto`, `StampedCylinderDto`, `RegisterCylindersResult`, `AdminCylinderRowDto`).
- **[b1208] alert.types.ts:** `AlertType` gains `CUSTOMER_HAD_NONE` and `CUSTOMER_NO_ANSWER`.
- **[b1208] confirmation.types.ts:** the four new enums as a const object, a type and a list each (`ConfirmationRecipientKind` / `CONFIRMATION_RECIPIENT_KINDS`, `ConfirmationAnswerSource` / `CONFIRMATION_ANSWER_SOURCES`, `ConfirmationNoAnswerSource` / `CONFIRMATION_NO_ANSWER_SOURCES`, `InboundReplyOutcome` / `INBOUND_REPLY_OUTCOMES`), `CASE_KINDS`, `CASE_LIST_TYPES`, and the case contexts; `prisma-enum-mirrors.spec.ts` checks each against the schema.
- **[b1208] trip.types.ts:** `GIVE_SHORT_REASONS`; **order.types.ts:** `OrderVisitResultDto`.
- **New files:**
  - `errors.ts`
  - `settings.ts`
  - `wallet.types.ts`
  - `expense.types.ts`
  - `file.types.ts`
  - `audit.types.ts`
  - `confirmation.types.ts` (Inc 2)
  - `day-end.types.ts` (Inc 3)

## 9. After the pilot (not in these migrations)
- **Contract migration**
  - Drop `orders.payment_status`, `expenses.category` and `ExpenseCategory`, `expenses.vendor/notes/receipt_url`, `inventory_lots`, `reconciliations`, `filling_stations.price_per_cylinder_paisa`, `pricing_rules` (with its legacy routes) and the `FillingOrder` legacy count and DIY columns.
  - Add `NOT VALID` foreign keys on `cylinder_events.trip_id` and `order_id` once orphans are checked.
  - [b1208] `delivery_confirmations_answered_source_chk` (§5.8), one release after owner_batch_1208.
- **Future features fit additively**
  - `FeeStrategy.ZONES_CROSSED` plus its own price table.
  - A refill delivery cost: `DEBIT_REFILL` plus a new `CREDIT_REFILL_REVERSAL` value.
  - A `payment_provider_events` log for Easypaisa.
  - WhatsApp replies reuse `inbound_messages` (built in b1208 for text replies, §5.8).
  - Per-distributor setting scopes.
  - A two-sided handover.
  - The second approver: add `AWAITING_SECOND_APPROVAL` and `first_approved_*` in the migration that switches it on.
