# API contract

This doc owns **every route, payload, state machine, error code, settings key and internal service interface**.
- Table and column names come from DATA_MODEL.md.
- Paths are under `/api/v1` (apps/api/src/main.ts:31) unless marked otherwise.
- Each item is tagged **[Inc 1]**, **[Inc 2]** or **[Inc 3]**. The owner's batch of 2026-12-08 (changes 1–9) is tagged **[b1208]** and described as built in §11.

Shared code is the contract:
- `packages/shared-types`: error codes, enums, DTOs, settings keys.
- `packages/shared-validation`: zod request schemas, used by the API, mobile and web.
- `packages/shared-utils`: `formatRs`, `formatNo`, `parseCylinderNo` (§1.1), `deriveOrderStage`, `deriveRefillStage` and `deriveDayEndStage` (§1.4), `normalizePkPhone`, `formatPkPhone` (styles `local` "0300 1234567", `international` "+92 300 1234567", `compact` "03001234567"), `formatWhen`, and the business-date helpers `businessDate(at, { timezone, cutoffLocalTime })` and `businessDayRange(date, { timezone, cutoffLocalTime })` (start inclusive, end exclusive). [b1208] `deriveAnswerChip` (§1.4) and the cylinder helpers of `cylinders.ts` (§11.8): `normalizeSerial`, `makerNameKey`, `normalizeMakerShortName`, `suggestMakerShortName`, `formatCylinderLabel`, `compareCylinders`, `readCylinderEntry`, `parseTestMonth`, `formatTestMonth`, `isTestMonthInRange`, `parseTareKg`, `formatTareKg`.

Every change is additive unless marked **BREAKING**. BREAKING is used only where the old behaviour is the bug.

---

## 1. Wire conventions

### 1.1 Money, time, numbers
- **Money is integer paisa.**
  - Responses send it as a JSON **string of digits**. `BigInt.prototype.toJSON` is kept (main.ts:13-15), and old apps already call `Number(x)`.
  - Requests accept an integer or a digit string. Field names end in `Paisa`.
  - A signed amount (statement and ledger rows) carries a leading ASCII `-` for money out and no sign otherwise: `"-25000"`, `"500000"`, `"0"`. Request amounts are never negative (400 `VALIDATION_FAILED`, `INVALID_AMOUNT` or `AMOUNT_TOO_SMALL`).
  - Top-ups, corrections and expenses must be whole rupees (`% 100 === 0`, else `AMOUNT_NOT_WHOLE_RUPEES`). Delivery prices must be whole rupees too, but every bad price amount is `PRICE_INVALID` (§7.5).
- **English money** is printed by `formatRs(paisa)` in packages/shared-utils/src/money.ts: "Rs 3,450", "Rs 3,450.50", "−Rs 250" (U+2212) and, with `sign: 'always'`, "+Rs 5,000"; the sign sits right before "Rs" with no space, and zero is never signed. The old `formatPkr` ("Rs. 3,450.00") stays only until no caller is left.
- **Time** is ISO-8601 UTC.
  - The business day is Asia/Karachi with a 03:00 cut-off (`day.timezone`, `day.cutoffLocalTime`). Business dates in SQL follow both settings (DATA_MODEL §5.4). Change them only between business days, with no day-end OPEN or SUBMITTED (an ops rule; the API doesn't refuse it): stored dates never move, while "today" counts and reports regroup at once.
  - `businessDate` is `YYYY-MM-DD`. Expense dates are plain calendar dates `YYYY-MM-DD` in Asia/Karachi, with no 03:00 cut-off; so are fuel-log months.
- **Human numbers:** `formatNo(code, kind, n)`, with kind `ORDER`, `TOPUP`, `REFILL` or `CYLINDER` and `n` a whole number ≥ 0 (else RangeError), gives the following. The number is zero-padded (4 digits for orders and cylinders, 3 for top-ups and refills) and printed in full when longer (`AG-10000`, `AG-T1000`, `AG-C10000`); with no code only the part after the dash is returned.

  | Kind | Example |
  |---|---|
  | Order | `AG-0142` |
  | Top-up | `AG-T031` |
  | Refill | `AG-R007` |
  | Cylinder, old label (a cylinder without stamps) | `AG-C0042` (C for cylinder); typed as `42`, `0042`, `C0042` or `AG-C0042`, any letter case (`parseCylinderNo`, below) |

  DTOs carry `shortCode`.

  [b1208] **A cylinder's label** is `formatCylinderLabel` (shared-utils, ADR-27): the maker's short name, one space and the stamped serial, `FAS 240225`, for a cylinder with stamps; else its old label `AG-C0042`; else its old QR value. Every cylinder `shortCode` in every answer carries this label (scans, visits, vans, the store's lists, refills, history, day-end, audit diffs). `formatNo(…, 'CYLINDER', n)` now names only old labels. Lists sort cylinders with `compareCylinders`: old labels by number first, then by maker short name and serial. A scanned or typed code resolves through one resolver, in the order of §11.8.

  **Typed cylinder numbers** are read by `parseCylinderNo(text, distributorCode?)` in shared-utils. It accepts `42`, `0042`, `C0042` or `AG-C0042`, in any letter case, with spaces ignored and Arabic-Indic or Urdu digits allowed (1–6 digits, value at least 1). A written code must be the distributor in context: the run's for a driver scan, the caller's for the shop (store scans, cylinder history), the order's for the office's manual delivery. Without a distributor in context (the office's Find cylinder and cylinder history), only the full `AG-C0042` form or the QR value resolves. Anything else, including an order-style `AG-0042` or another distributor's code, is unknown: `SCAN_CYLINDER_UNKNOWN` for a scan, 404 `NOT_FOUND` for a lookup. [b1208] A stamped serial is typed as it is stamped (`240225`) or with the maker's short name (`FAS 240225`); §11.8 R3 gives the whole order.
- **Phones** are stored and sent as E.164 `+923XXXXXXXXX`. `normalizePkPhone` accepts a Pakistani mobile written as `0300 1234567`, `300 1234567`, `+92 300 1234567`, `92 300 1234567` or `0092 300 1234567`, with spaces, dashes, dots or brackets, in ASCII, Arabic-Indic or Urdu digits, and drops a stray `0` after the country code (`+92 0300 1234567`). Landlines, other countries, letters and wrong lengths give null. `formatPkPhone` prints them: `local` "0300 1234567" (the apps and the customer page), `international` "+92 300 1234567" (the website), `compact` "03001234567" (SMS text).

### 1.2 Headers
- **Sent by new builds:**
  - `X-App-Variant: driver|distributor|admin-web`
  - `X-App-Version: x.y.z`: the phone apps send their own JS release (apps/mobile/src/api/release.ts `JS_RELEASE_VERSION`), bumped with every over-the-air release and never below the APK's native version, which over-the-air updates keep. The Inc 2/3 over-the-air release sends 0.1.1 (review23 contract-compat-02); the owner batch of 2026-12-08 sends 0.1.2 [b1208].
  - [launch] The phone apps send both on every call, the sign-in and the refresh included (the API client's default headers). A shop or driver gets no tokens without `X-App-Version` (§7.1, sign-in gate).
  - `X-Request-Id: <uuid>`
  - `Idempotency-Key: <uuid v4>` on every create and money action (§4.2 and the routes that name it say how it is used; any other route ignores it)
  - `Accept-Language: en`
- **Returned:**
  - always: `X-Request-Id`;
  - when relevant: `Idempotent-Replay: true`, `X-Already-Applied: true`, `X-Feature-Disabled: <name>`;
  - [2026-12-12] never: `X-Powered-By` (`configureApp`, which main.ts and the API tests share, turns Express's off; Caddy also removes it, with `Server` and `Via`, on the API hosts).

  These are exposed through CORS.
- **Recorded** [follow-ups, 2026-10-25]: for each shop and driver, the app of their latest signed-in call from their own app (a DRIVER on the driver app, a DISTRIBUTOR on the shop app), with the version the update gate read (§6: a call without `X-App-Version` counts as "0.1.0") and the time, also for a call the gate refuses: `users.app_variant`, `app_version`, `app_seen_at` (DATA_MODEL §5.6). It is written when the app or its version changes, and otherwise at most every 10 minutes per user and API process; a failed write never fails the call. The office's Drivers and Distributors lists compare it with `app.minVersion` (§1.4 `AppStatus`, §8.5 step 10).
- **Status codes:** a POST that creates the record it returns answers **201** (a replay of it 200 with `Idempotent-Replay`; `POST /files/upload` answers 201 also when it returns an existing identical picture). Every other success answers **200**, including actions sent as POST (sign-in, refresh, change-password, quote, approve, reject, cancel, fail, assign, manual delivery, share, new link, void, archive, restore, resolve, finish, day-end upload and submit, push-token register). The public form `POST /c/:token` answers 303 (CUSTOMER_PAGE §4). No route answers 204.

### 1.3 Lists
- **New list endpoints** return `{ items, nextCursor }`, with `?limit` (a whole number 1–100, default 30) and `&cursor`. The cursor is opaque: base64url of `(list tag, sortKey, id)`. The tag names the list that made it: its path (lower case, without the query) and its `tab`. Each tab is its own list (the board's needs-driver tab sorts oldest first, the others newest first); other filters are not part of it. A limit outside 1–100 or not a whole number gives 400 `VALIDATION_FAILED` on `limit` (`TOO_LARGE` `{max: 100}`, `TOO_SMALL` `{min: 1}`, `INVALID_TYPE` or `NOT_INTEGER`); nothing is clamped. A cursor this list or tab didn't make, a malformed one, or one holding a date outside the years 1–9999 gives 400 `VALIDATION_FAILED` on `cursor` (code `INVALID_VALUE`). A cursor issued before the tag existed gets this 400 once after the deploy. The bare-array lists below ignore both.
- **Existing list endpoints** called by installed apps keep returning **bare arrays**:
  - `GET /orders` (no `tab`)
  - `GET /ledger/me`
  - `GET /payments/mine`
  - `GET /filling-orders/mine`
  - `GET /filling-orders/driver/mine`
  - `GET /trips/mine`
  - `GET /clients`

  `GET /filling-orders/mine`, `/filling-orders/driver/mine` and the office's `GET /filling-orders` without `tab` return every open refill, however old (PENDING, ASSIGNED, EMPTIES_PICKED, AT_STATION, FILLED, RETURNED), plus the newest 200 done or cancelled ones (COMPLETED, CANCELLED, FAILED). They are newest first by `createdAt`, then id (review23 contract-compat-06, robustness-jobs-05).
- **`GET /filling-orders?tab=…`** (office, §7.11) is a page list in the Orders board's shape `{ counts, items, nextCursor }`: each tab is its own list with its own cursor, and needs-driver sorts oldest first, the others newest first.

### 1.4 Words the server derives (apps only map them to i18n keys)
Enum values are API values only. Apps show `enum.<Enum>.<VALUE>` or the keys named in the UX docs, and never show raw values such as `PAID_VIA_LEDGER`.

**`OrderStage`**, computed by `deriveOrderStage(order)` in shared-utils:

| Stage | When |
|---|---|
| `CANCELLED` | status CANCELLED |
| `NOT_DELIVERED` | status FAILED |
| `DELIVERED` | status DELIVERED |
| `ON_THE_WAY` | status IN_TRANSIT, or `onTheWayAt` set |
| `LOADING` | status ASSIGNED and `loadStartedAt` set |
| `DRIVER_ASSIGNED` | status ASSIGNED |
| `NEEDS_DRIVER` | status PENDING or CONFIRMED |

LOADING lasts from the first load scan until the store stop departs ("Done loading" in Inc 2); starting a trip never makes an order ON_THE_WAY. The customer's confirmation answer (Inc 2) is a separate field, never a stage.

**`RefillStage`**, computed by `deriveRefillStage(refill)` in shared-utils and sent as `stage` on every refill DTO from Inc 1, with `counts: { requested, picked, filled, received }`. Inc 1 takes the counts from `requestedCount`, `pickedUpEmptyCount` and `filledCount` (missing = 0), with received = picked once the status is RETURNED or COMPLETED; Inc 3 counts the lines. The first match wins:

| Stage | When |
|---|---|
| `CANCELLED` | status CANCELLED, or legacy FAILED |
| `DONE` | status COMPLETED |
| `BACK_AT_STORE` | Inc 1: status RETURNED; Inc 3: received ≥ 1 |
| `COMING_BACK` | status FILLED |
| `AT_STATION` | status AT_STATION |
| `PICKED_UP` | status EMPTIES_PICKED |
| `PICKING_UP` | status ASSIGNED and picked ≥ 1 |
| `DRIVER_ASSIGNED` | status ASSIGNED |
| `NEEDS_DRIVER` | status PENDING |

The shop app (UX_MOBILE §8.1) and the website (UX_ADMIN §4.1) map these values to their own words.

**`OrderFeeStatus`** (`fee.status`): `NONE`, `DEDUCTED`, `REVERSED`. An order's `fee` is `{ totalPaisa, status }`: ONE delivery cost per order, whatever cylinders it holds (ADR-08, 2026-10-26), with no per-size parts; the apps show it as one amount ("Delivery cost Rs 250").

**`DayEndStage`** [Inc 3], computed by `deriveDayEndStage(day)` in shared-utils and sent as `stage` on every day-end DTO, first match wins:

| Stage | When |
|---|---|
| `APPROVED` | status APPROVED |
| `WAITING_FOR_APPROVAL` | status SUBMITTED |
| `SENT_BACK` | status OPEN, with a send-back or reopen (`sent_back_at`, `reopened_at`) and no upload since the later one |
| `READY` | status OPEN, and the latest upload is newer than the newest sheet (`uploaded_at > sheet_snapshot_at`) |
| `NOT_STARTED` | otherwise, or no day row |

**`AppStatus`** [follow-ups, 2026-10-25], computed by `appSeenView` (apps/api/src/common/app-seen) and sent as `app.status` on the office's `DriverOfficeDto` and `DistributorDto` (`app: { status, version, seenAt }`, §7.2, §7.3; never on the driver's or the shop's own reads). It compares the version of the user's latest recorded call (§1.2) with `app.minVersion.driver` or `.distributor` now, first match wins:

| Status | When |
|---|---|
| `NOT_SEEN` | no call recorded since the release that records them (`version` and `seenAt` null) |
| `NEEDS_UPDATE` | that call's version is below the minimum, compared as the gate compares (§6) |
| `UP_TO_DATE` | otherwise |

The website shows "App: up to date", "App: needs update" or "App: not opened yet" (UX_ADMIN §2.4, §2.11). With the default minimum, 0.0.0, every recorded app is up to date; the switch-over raises it first (§8.5 step 10).

**`PaymentDto.stage`:**

| Stage | Status |
|---|---|
| `BEING_CHECKED` | PENDING |
| `ADDED` | SUCCESS |
| `NOT_ADDED` | REJECTED, or legacy FAILED |

[b1208] **`PaymentDto.hasProof`** is true when a screenshot is attached: a stored file (`proofFileId`), or an old row's slip URL. **`PaymentDto.needsProof`** is true while the request is being checked (PENDING), has no screenshot, and `topup.proofRequired` is on: the office can't approve it yet. The shop shows "Screenshot needed", the office "No screenshot" (§7.9, §11.9).

[b1208] **The answer chip** (`AnswerChipValue`), computed by `deriveAnswerChip(confirmation)` in shared-utils from a confirmation's `status`, `response`, `noAnswer` and `caseOpen`, first match wins:

| Chip | When |
|---|---|
| the answer (`YES`, `PARTLY`, `NO`, `OTHER`) | ANSWERED |
| `UNCONFIRMED` ("Not confirmed") | not answered, `noAnswer` set and `caseOpen` (the no-answer problem is open) |
| `PENDING` | PENDING |
| `EXPIRED` | EXPIRED |
| `CANCELLED` | CANCELLED |

The shop app, the driver app and the website use it on every order row, card and problem; `CUSTOMER_NO_ANSWER` problems always show `UNCONFIRMED`.

**`StatementKind`**, mapped from the ledger:

| Kind | Ledger row |
|---|---|
| `TOPUP_ADDED` | `CREDIT_TOPUP` |
| `DELIVERY_COST` | `DEBIT_ORDER` |
| `DELIVERY_COST_RETURNED` | `CREDIT_ORDER_REVERSAL` |
| `OPENING_BALANCE` | `ADJUSTMENT` with reason `OPENING_BALANCE`: the migration's opening entry, the test setup's opening balance, or an office correction with that reason |
| `CORRECTION` | `ADJUSTMENT` with any other reason |
| `LEGACY` | `ADJUSTMENT` with no reason (old rows, including old refill debits) |
| `REFILL_DELIVERY_COST` | `DEBIT_REFILL` (reserved; never written while `refill.deliveryCost` is off) |

### 1.5 Reason code lists (one list each; text columns, TypeScript unions in shared-types)
| Union | Values |
|---|---|
| `OrderCancelReason` | `CUSTOMER_CANCELLED`, `WRONG_ORDER`, `DUPLICATE`, `OUT_OF_STOCK`, `OTHER` |
| `DeliveryFailureReason` | `CUSTOMER_NOT_HOME`, `CUSTOMER_REFUSED`, `WRONG_ADDRESS`, `NOT_REACHABLE`, `VAN_PROBLEM`, `OTHER` |
| `TopupRejectReason` | `NOT_IN_BANK`, `AMOUNT_DIFFERENT`, `NAME_DIFFERENT`, `DUPLICATE`, `OTHER` |
| `CorrectionReason` | `WRONG_TOPUP_APPROVAL`, `SYSTEM_ERROR`, `BANK_REVERSAL`, `OPENING_BALANCE`, `OTHER` |
| `TakeBackShortReason` [Inc 2] | `CUSTOMER_KEPT`, `CUSTOMER_HAD_NONE`, `OTHER` |
| `GiveShortReason` [b1208] | `CUSTOMER_DID_NOT_NEED`, `OTHER` (a visit or the office's manual delivery that gives fewer than ordered, §11.2) |

`OTHER` always needs a note of 3–300 characters. When the office cancels an order or marks it could not deliver, a note of 5–300 characters is always required, whatever the code (an office `OTHER` included).

### 1.6 `allowedActions`
Order, trip, stop, payment, refill, day-close and case DTOs carry `allowedActions: string[]`. The server decides which buttons the caller may press, so apps never duplicate rules and each screen shows one primary action.

For orders:

| Action | Caller | Offered when |
|---|---|---|
| `CANCEL` | owning distributor, office | `cancel.allowed`: status PENDING, CONFIRMED, ASSIGNED or IN_TRANSIT, and no hand-over started |
| `ASSIGN` | office | status PENDING or CONFIRMED |
| `REASSIGN` | office | status ASSIGNED, `loadStartedAt` null, and no cylinder given to or taken back from its customer for this order (no DELIVERED or PICKED_UP_EMPTY event with its `order_id`, on any trip, an undone hand-over included): exactly when assign-driver accepts it (§7.6 rule 4). [b1208] Per order: loads made on a shared trip before the order joined it, and another order's hand-overs, don't hide it |
| `MARK_FAILED` | office, the trip's driver | status ASSIGNED or IN_TRANSIT, delivery started under the current `orders.deliveryStartedAt`, and no hand-over started |
| `MANUAL_DELIVERY` | office | status ASSIGNED or IN_TRANSIT |
| `TRACK` | owning distributor, office | stage ON_THE_WAY |

The actions are listed in this order and are `[]` for DELIVERED, CANCELLED and FAILED orders. They are computed per request, so a settings change shows at once.

[launch] From the office's assignment (stages DRIVER_ASSIGNED, LOADING and ON_THE_WAY; the owner, 2026-12-12) the order lists its driver on the shop's `GET /distributor/drivers` (§7.3), and the shop's `GET /orders/:id/tracking` follows that list (§7.6), so the shop can see its driver before TRACK is offered. TRACK itself still waits for ON_THE_WAY.

For refills (Inc 3; §10.1):

| Action | Caller | Offered when |
|---|---|---|
| `ASSIGN` | office | status PENDING |
| `CANCEL` | owning distributor | status PENDING, or ASSIGNED with no picked line |
| `PICKUP` | the assigned driver | status ASSIGNED and picked below requested |
| `LEAVE_STORE` | the assigned driver | status ASSIGNED with at least one picked line |
| `FILL` | the assigned driver | status EMPTIES_PICKED or AT_STATION with a picked line not yet filled |
| `LEAVE_STATION` | the assigned driver | status AT_STATION |

From Inc 3 `COMPLETE` and the Inc 1 driver step names are no longer offered: the store's last receive completes a refill. A FILLED refill offers the driver nothing while the shop scans the cylinders in.

For payments ([b1208], §7.9; `PAYMENT_ACTIONS`):

| Action | Caller | Offered when |
|---|---|---|
| `APPROVE` | office | status PENDING, provider BANK_MANUAL, and a screenshot attached (`hasProof`), or `topup.proofRequired` off |
| `REJECT` | office | status PENDING |
| `ADD_PROOF` | owning distributor | status PENDING (adds the screenshot, or changes it) |

In this order; `[]` for SUCCESS, REJECTED and FAILED. Before b1208 the shop's requests carried `[]`. Confirmation views carry their own actions (§9.7).

---

## 2. Errors

### 2.1 Envelope
This replaces common/filters/http-exception.filter.ts.
```json
{ "statusCode": 409, "code": "WALLET_INSUFFICIENT_BALANCE",
  "message": "Not enough balance. This needs Rs 250 and you have Rs 249. Add money to continue.",
  "details": { "requiredPaisa": "25000", "balancePaisa": "24900", "shortByPaisa": "100" },
  "error": "WALLET_INSUFFICIENT_BALANCE", "requestId": "…", "path": "/api/v1/orders", "timestamp": "…" }
```
- **`code`** is a stable UPPER_SNAKE value from `ErrorCode` in **packages/shared-types/src/errors.ts**. That file exports:
  - `ErrorCode` (a string union),
  - `ERROR_HTTP: Record<ErrorCode, number>`,
  - `ERROR_MESSAGE_EN: Record<ErrorCode, string>` (i18next templates using `{{param}}`),
  - `ClientErrorCode = 'NETWORK_OFFLINE' | 'NETWORK_TIMEOUT' | 'UNKNOWN'` (apps only).
- **`message`** is always one plain-English string: never an array, a stack trace or internal text.
- **`error`** repeats `code` for old clients.
- **`path`** has `/c/<token>` redacted [Inc 2].
- **Template parameters** come from `details`; §2.3 lists the keys of each code. A key ending in `Paisa` is formatted with `formatRs` and loses its suffix: `requiredPaisa` becomes `{{required}}`. A key named `date` or ending in `Date` whose value is a `YYYY-MM-DD` date is shown with `formatIsoDay` ("Tue 20 Oct") under the same name. Other keys are used as they are.
- **Apps** translate `errors.<CODE>` with `details`. The English resource **is** `ERROR_MESSAGE_EN`, so there is one English source. Apps fall back to `message`.
- **Login errors never contain "OTP" or "one-time code"**: the installed PhoneScreen.tsx:52-55 jumps to the OTP flow when they do.

### 2.2 Mapping
- **Services** throw `new AppError(code, details?)` (common/errors/app-error.ts). The global filter maps everything else:
  - zod or class-validator errors become 400 `VALIDATION_FAILED`, with `details.fields: [{ path, code, message }]`;
  - when every field problem carries the same promoted code (`AMOUNT_NOT_WHOLE_RUPEES`, `PRICE_INVALID`, `DISTRIBUTOR_CODE_INVALID`, `ORDER_LINES_INVALID`, `SCAN_EVENT_NOT_ALLOWED`, `TOPUP_BANK_REFERENCE_REQUIRED`, `REFILL_INVALID_COUNT`, and from Inc 2 `SCAN_RETURN_STATE_REQUIRED`), the answer is that code, with its own HTTP status and the same `details.fields` (shared-validation `primaryErrorCode`); a mix stays 400 `VALIDATION_FAILED`, each field with its own code;
  - Prisma `P2002` becomes the constraint's code from DATA_MODEL §7, or else 409 `CONFLICT_DUPLICATE`;
  - Prisma `P2025` becomes 404 `NOT_FOUND`;
  - a database that can't be reached or times out (Prisma `P1001`, `P1002`, `P1008`, `P1017`, `P2024`, `P2028`, a client initialisation error, SQLSTATE `57014`), object storage refusing an upload, or any upstream 503 becomes 503 `SERVICE_UNAVAILABLE` (retryable: the apps retry GETs, and the user repeats a mutation with the same Idempotency-Key);
  - a deadlock or serialization failure (`P2034`, SQLSTATE `40001`, `40P01`) becomes 409 `CONFLICT_STALE_STATE`, and a malformed id (`P2023`, SQLSTATE `22P02`) 404 like an unknown record;
  - Redis being down never fails a request (§3.6);
  - CHECK violation `23514` on `distributors_balance_chk` becomes `WALLET_INSUFFICIENT_BALANCE`;
  - a value the database can't store or compare becomes 400 `VALIDATION_FAILED` with `details.fields: []`, logged as a warning and not sent to Sentry. This covers SQLSTATE class 22 from raw SQL (`P2010`) or the model API (a NUL character 22021, an untranslatable character 22P05, a date out of range 22008, a number out of range 22003, text too long 22001; `22P02` stays 404 as above), Prisma `P2000` and `P2033`, Prisma's "Could not convert argument value", and Prisma's refusal of text that isn't well-formed UTF-16 ("… surrogate …" / "… hex escape …": code InvalidArg, or a raw query's parameters). The shared schemas refuse these first: text and search fields refuse a NUL character or a lone UTF-16 surrogate (half an emoji) (`INVALID_VALUE`), and an ISO instant must fall in the years 1–9999 (`INVALID_DATETIME`); free text that is cleaned rather than refused (the customer's comment, the day-end "Why different") keeps U+FFFD in place of a lone surrogate (review23 robustness-jobs-02);
  - a body the JSON or form parser refuses before Nest runs (over the 100 KB limit, a connection dropped mid-body, an unknown charset or content encoding) becomes 400 `VALIDATION_FAILED` with `details.fields: []`, logged at debug and never sent to Sentry (an aborted request gets no answer anyway);
  - anything else becomes 500 `INTERNAL_ERROR`. The raw error goes only to the logs and Sentry, with the requestId. Today http-exception.filter.ts:24-27 returns the raw `Error.message`.
- **New routes validate bodies** with the shared zod schemas through a parameter pipe: `@Body(new ZodBody(schema)) body: T` (nestjs-zod 3 is already a dependency). The global class-validator pipe (main.ts:23-29) ignores non-class types, so the two don't clash.
- **Logs.** Every line goes out as JSON through pino (readable lines in local development). `LOG_LEVEL` applies (default info; debug in local development). Passwords, codes, token hashes and CNICs are redacted, and `BETTER_STACK_TOKEN` also ships the lines to Better Stack. Every line written inside a request carries its `requestId`.
  Every request also writes one line when it ends: `<METHOD> <route pattern> <status> <ms>ms requestId=<id> userId=<id>`, plus "(client went away)" when the connection closed first. It holds the route pattern, never the path's ids, the query string or the body; an unmatched path is logged without its query, with a `/c/` token redacted. So the requestId an error screen shows as its Reference always finds the request.

### 2.3 Catalogue
These codes are the whole list. Adding a code means adding its HTTP status, its English message and an `errors.<CODE>` key in both apps, and a unit test enforces that. Each code has one English string, so a counted `{{param}}` is worded to read right for 1 and for many (the catalogue has no plural forms).

[b1208] The owner's batch of 2026-12-08 adds 13 codes, 157 in all: `GIVE_SHORT` and `DELIVERY_NONE_GIVEN` (a visit or manual delivery that gives fewer, or none, §11.2), `SCAN_NOT_GIVEN_THIS_VISIT` (an undo of a cylinder not on the visit's given list), `CONFIRM_SEND_LIMIT` (the driver's sends, §11.6), `CLIENT_PHONE_IS_STAFF` (§11.7), the seven `CYLINDER_*` codes (§11.8) and `TOPUP_PROOF_REQUIRED` (§11.9). `SCAN_GIVEN_THIS_VISIT` is reworded to point at Undo. `CLIENT_PHONE_INVALID` carries `field: 'phone'` only on the confirmation's send and recipients routes; its other uses (customers, the office's new-link text) carry no details.

**Details keys.** `ErrorDetailsMap` (types) and `ERROR_DETAIL_KEYS` (runtime) in errors.ts are the source, and a compile-time check fails when an English template uses a `{{param}}` that isn't one of its code's keys once `Paisa` is dropped. Any code may also carry `currentStatus` (§4.3), and scan refusals, and `CYLINDER_PICK_MAKER` on a scan, carry `progress` (§9.3). A code not listed carries no other details. A key added anywhere in this contract is added to errors.ts in the same pull request.

| Code | `details` |
|---|---|
| VALIDATION_FAILED | `fields: [{ path, code, message, params? }]` |
| NOT_FOUND | `field?` (the missing reference, for example `vehicleId`) |
| RATE_LIMITED | `minutes`: whole minutes until the window resets, rounded up, at least 1 (plus a `Retry-After` header in seconds) |
| INTERNAL_ERROR | `reason?` (never a raw error) |
| AUTH_WRONG_APP | `role`, `app` |
| USER_PHONE_IN_USE | `existingRole?` |
| DISTRIBUTOR_CODE_IN_USE | `code` (the code asked for) |
| CLIENT_PHONE_INVALID | `field?` (`phone`: the number a confirmation link would go to, on send and recipients) |
| CLIENT_PHONE_EXISTS | `clientId`, `name` |
| CLIENT_PHONE_IS_STAFF | `field?` (`secondPhone` or `phone`: the number that belongs to a staff login) |
| PRICING_PRICE_NOT_SET | `zoneId`, `zoneName` |
| PRICING_QUOTE_CHANGED | `totalPaisa`, `quote` |
| ORDER_TOO_MANY_CYLINDERS | `max` (`orders.maxCylindersPerOrder`) |
| ORDER_INVALID_TRANSITION | `from`, `to` |
| ORDER_CANCEL_TERMS_CHANGED | `refundPaisa` |
| ASSIGN_DRIVER_NOT_AVAILABLE, ASSIGN_DRIVER_NO_VEHICLE | `driver` (the driver's name) |
| ASSIGN_ORDER_LOADED | `plateNo` |
| DELIVERY_SCANS_INCOMPLETE | `missing: [{ sizeLabel, needed, given }]` |
| TAKE_BACK_SHORT | `expected`, `taken` |
| GIVE_SHORT | `ordered`, `given` |
| DELIVERY_NONE_GIVEN | `ordered` |
| MANUAL_DELIVERY_CYLINDERS_MISMATCH | `problems: [{ code, reason, holderType? }]`, `sizes: [{ cylinderTypeId, sizeLabel, needed, named }]`; reason is WRONG_OWNER, NOT_FULL, BLOCKED, WRONG_SIZE, NOT_AVAILABLE, NOT_WITH_THIS_CUSTOMER or LISTED_TWICE (§9.5) |
| TRIP_VAN_NOT_EMPTY | `count`, `cylinders`, `leftoversAllowed` (§9.3) |
| LOAD_INCOMPLETE | `total`, `done`, `lines` |
| VEHICLE_HAS_CYLINDERS | `count` |
| DRIVER_HAS_OPEN_RUN | `driver` (the run's driver's name), `plateNo` (the van the run is on), `run` (`TRIP` or `REFILL`) |
| SCAN_CYLINDER_UNKNOWN | `code?` (the code that wasn't found, from a manual delivery) |
| SCAN_NOT_AT_STORE | `store` (the store's name) |
| SCAN_SIZE_NOT_IN_ORDER | `sizeLabel` |
| SCAN_COUNT_REACHED | `needed`, `sizeLabel` |
| CYLINDER_PICK_MAKER | `serial` (as read), `makers: [{ id, name, shortName }]`, `code?` (the code a manual delivery named) |
| CYLINDER_ALREADY_REGISTERED | `label` (the first conflict's label), `items: [{ index, serial, label, mine, needsStamps, cylinderId? }]` |
| CYLINDER_MAKER_ARCHIVED, CYLINDER_MAKER_NAME_TAKEN | `name` (the maker's name) |
| CYLINDER_MAKER_SHORT_TAKEN, CYLINDER_MAKER_SHORT_LOCKED | `shortName` |
| CONFIRM_SEND_LIMIT | `limit` (`confirmation.driverSendLimit`), `used` |
| CASE_ALREADY_RESOLVED | `by` (the name of whoever closed it) |
| TOPUP_AMOUNT_TOO_SMALL, TOPUP_AMOUNT_TOO_LARGE | `minPaisa`, `maxPaisa` |
| TOPUP_WOULD_EXCEED_CAP | `capPaisa`, `maxNowPaisa` |
| TOPUP_TOO_MANY_PENDING | `count` (requests being checked now) |
| TOPUP_NOT_PENDING | `status`, `reviewedBy`, `reviewedAt` |
| TOPUP_BANK_REFERENCE_USED | `paymentShortCode`, `distributorName`, `approvedAt` |
| WALLET_INSUFFICIENT_BALANCE | `requiredPaisa`, `balancePaisa` (the real, signed balance; below zero only for a legacy wallet before inc1b), `shortByPaisa` (`requiredPaisa` − `balancePaisa`, the same as the quote's `wallet.shortByPaisa`) |
| WALLET_ADJUST_EXCEEDS_BALANCE | `balancePaisa` |
| FILE_TOO_LARGE | `maxMb` |
| EXPENSE_TYPE_NAME_TAKEN, EXPENSE_TYPE_ARCHIVED, EXPENSE_TYPE_LOCKED | `name` (the type's name) |
| REFILL_TOO_MANY | `max` |
| REFILL_CYLINDER_WRONG_SIZE | `sizeLabel` |
| REFILL_COUNT_REACHED | `requested` |
| DAY_SHEET_WRONG_DATE | `sheetDate`, `date` |
| DAY_SHEET_ROW_ERRORS | `rows: [{ sheet, row, code, message }]`, `total` (§10.2) |

**General**
| Code | HTTP | English (`ERROR_MESSAGE_EN`) |
|---|---|---|
| VALIDATION_FAILED | 400 | Some details need fixing. |
| AMOUNT_NOT_WHOLE_RUPEES | 400 | Enter whole rupees, with no paisa. |
| NOT_FOUND | 404 | We couldn't find this. It may have been removed. |
| PERMISSION_DENIED | 403 | Your account can't do this. |
| FEATURE_DISABLED | 403 | This isn't available yet. |
| RATE_LIMITED | 429 | Too many tries. Please wait {{minutes}} min and try again. |
| APP_UPDATE_REQUIRED | 426 | Please update the app to continue. |
| APP_RESTART_TO_UPDATE | 426 | Delete this app and install Smart Fleet Shop or Driver from smartfleetpk.com/app. |
| CONFLICT_STALE_STATE | 409 | This changed while you were looking. Refresh and try again. |
| CONFLICT_DUPLICATE | 409 | This already exists. |
| IDEMPOTENCY_CONFLICT | 409 | This was already sent with different details. Start again. |
| INTERNAL_ERROR | 500 | Something went wrong on our side. Please try again. |
| SERVICE_UNAVAILABLE | 503 | The service is busy. Please try again in a minute. |

**Client-only (`ClientErrorCode`)**
| Code | English |
|---|---|
| NETWORK_OFFLINE | No connection. Try again. |
| NETWORK_TIMEOUT | This is taking too long. Check your signal and try again. |
| UNKNOWN | Something went wrong. Please try again. |

**Auth and users**
| Code | HTTP | English |
|---|---|---|
| AUTH_INVALID_CREDENTIALS | 401 | Wrong phone number or password. |
| AUTH_ACCOUNT_NOT_ACTIVE | 403 | This account isn't active. Call the office. |
| AUTH_ROLE_LOCKED | 403 | This account can't sign in. Call the office. |
| AUTH_WRONG_APP | 403 | This account is for the {{app}}. |
| AUTH_OTP_DISABLED | 403 | Sign in with your password. |
| AUTH_SESSION_REVOKED | 401 | Please sign in again. |
| AUTH_TOKEN_INVALID | 401 | Please sign in again. |
| AUTH_REFRESH_INVALID | 401 | Please sign in again. |
| USER_PHONE_IN_USE | 409 | This phone number is already used by another account. |
| USER_CNIC_IN_USE | 409 | This CNIC is already registered. |
| USER_FIELD_OFFICE_ONLY | 403 | Ask the office to change this. |
| USER_ROLE_CHANGE_NOT_ALLOWED | 403 | This role change isn't allowed. |
| USER_SELF_CHANGE_NOT_ALLOWED | 403 | You can't change your own account this way. |
| USER_LAST_SUPER_ADMIN | 409 | At least one active super admin must remain. |

For `AUTH_WRONG_APP`, `details` is `{ role, app }`. `app` is one of "Smart Fleet Shop app", "Smart Fleet Driver app" or "Smart Fleet Office website".

**Distributors, stores, zones, customers**
| Code | HTTP | English |
|---|---|---|
| DISTRIBUTOR_NOT_ACTIVE | 403 | This shop account isn't active. Call the office. |
| DISTRIBUTOR_NO_STORE | 409 | This shop has no store set up yet. Call the office. |
| DISTRIBUTOR_CODE_IN_USE | 409 | Another shop already uses the code {{code}}. |
| DISTRIBUTOR_CODE_INVALID | 400 | Use 2 to 6 capital letters or digits, starting with a letter. |
| DISTRIBUTOR_CODE_LOCKED | 409 | The shop code can't change after the first order. |
| STORE_OUTSIDE_ZONES | 422 | This spot is outside every active zone. Move the pin. |
| STORE_IN_USE | 409 | This store belongs to a shop and can't be removed. |
| ZONE_INVALID_SHAPE | 400 | This zone shape isn't valid. |
| ZONE_ARCHIVED | 409 | This zone is archived. |
| CLIENT_NOT_FOUND | 404 | We couldn't find this customer. |
| CLIENT_ADDRESS_NOT_FOUND | 404 | We couldn't find this address. |
| CLIENT_PHONE_INVALID | 400 | Enter a number like 300 1234567. |
| CLIENT_PHONE_EXISTS | 409 | {{name}} already has this number. Pick them from the list. |
| CLIENT_PHONE_IS_STAFF | 409 | This is a staff number. Use the customer's own number. |

**Pricing**
| Code | HTTP | English |
|---|---|---|
| PRICING_ZONE_NOT_COVERED | 422 | This location is outside our delivery area. |
| PRICING_PRICE_NOT_SET | 422 | No delivery price is set for {{zoneName}} yet. Ask the office to set it. |
| PRICING_QUOTE_CHANGED | 409 | The delivery cost is now {{total}}. Check it and place the order again. |
| PRICE_INVALID | 400 | Enter whole rupees, from Rs 0 to Rs 100,000. |

**Orders, trips, assignment**
| Code | HTTP | English |
|---|---|---|
| ORDER_LINES_INVALID | 400 | Add at least one full cylinder, one line per size. |
| ORDER_TOO_MANY_CYLINDERS | 400 | Too many cylinders. An order can have at most {{max}}. |
| ORDER_INVALID_TRANSITION | 409 | This order can't move to that step now. Refresh and try again. |
| ORDER_NOT_CANCELLABLE | 409 | This order is already finished. |
| ORDER_HANDOVER_STARTED | 409 | Cylinders were already handed over. Call the office. |
| ORDER_CANCEL_TERMS_CHANGED | 409 | Delivery has just started. The refund is now {{refund}}. |
| ORDER_NOT_STARTED_USE_CANCEL | 409 | Delivery hasn't started. Cancel the order instead. |
| ORDER_NOT_ON_YOUR_TRIP | 403 | This order isn't on your trip. |
| ORDER_USE_MANUAL_DELIVERY | 400 | Use "Mark delivered by office" for this. |
| ORDER_NOT_ASSIGNABLE | 409 | This order can't get a driver now. |
| ASSIGN_DRIVER_NOT_AVAILABLE | 409 | {{driver}} can't take trips right now. |
| ASSIGN_DRIVER_NO_VEHICLE | 409 | {{driver}} has no van. Give them a van first. |
| ASSIGN_ORDER_LOADED | 409 | Cylinders are already loaded on {{plateNo}}, so this order can't change driver. |
| DISPATCH_AUTO_OFF | 403 | Automatic assignment is switched off. |
| TRIP_INVALID_TRANSITION | 409 | This trip can't move to that step now. |
| TRIP_ORDERS_OPEN | 409 | Finish or close every order on this trip first. |
| DELIVERY_SCANS_INCOMPLETE [Inc 2] | 409 | Scan every cylinder before you finish the visit. |
| TAKE_BACK_SHORT [Inc 2] | 409 | The customer gave back {{taken}} of {{expected}}. Say why to finish. |
| GIVE_SHORT | 409 | You delivered {{given}} of {{ordered}}. Say why to finish. |
| DELIVERY_NONE_GIVEN | 409 | Nothing delivered yet. Deliver one, or use Could not deliver. |
| MANUAL_DELIVERY_CYLINDERS_MISMATCH [Inc 2] | 409 | The cylinders don't match the order. |
| TRIP_STOPS_OPEN [Inc 2] | 409 | Finish every stop first. |
| TRIP_VAN_NOT_EMPTY [Inc 2] | 409 | The store must scan in {{count}} more from your van. |
| LOAD_INCOMPLETE [Inc 2] | 409 | Load every cylinder first: {{done}} of {{total}} loaded so far. |
| VEHICLE_HAS_CYLINDERS [Inc 2] | 409 | This van still has cylinders on it ({{count}}). Unload at the store first. |
| DRIVER_HAS_OPEN_RUN [Inc 2] | 409 | Finish or reassign {{driver}}'s trip on {{plateNo}} first. |

**Scans** (Inc 1 legacy route; Inc 2 scan service)
| Code | HTTP | English |
|---|---|---|
| SCAN_CYLINDER_UNKNOWN | 404 | We don't know this cylinder. Check the label. |
| SCAN_EVENT_NOT_ALLOWED | 403 | This scan isn't allowed. |
| SCAN_USE_STORE_RECEIVE [Inc 2] | 403 | Ask the store to scan it in. |
| SCAN_TRIP_CLOSED | 409 | This trip is closed. |
| SCAN_STOP_CLOSED [Inc 2] | 409 | This step is already done. |
| SCAN_NOT_AT_STORE | 409 | This cylinder isn't in {{store}}'s stock. Load only from this store. |
| SCAN_WRONG_OWNER | 409 | This cylinder belongs to another shop. |
| SCAN_NOT_FULL | 409 | This cylinder isn't full. Load only full cylinders. |
| SCAN_CYLINDER_BLOCKED | 409 | Marked damaged or lost. Put it aside. Call office. |
| SCAN_NOT_ON_YOUR_VAN | 409 | Not loaded on your van. Don't deliver it. Call office. |
| SCAN_TAKEN_BACK_NOT_UNLOADED [Inc 2] | 409 | Taken back from a customer. Unload it at the store first. |
| SCAN_SIZE_NOT_IN_ORDER [Inc 2] | 409 | This is {{sizeLabel}}. This order doesn't need it. |
| SCAN_COUNT_REACHED [Inc 2] | 409 | You already have all {{needed}} × {{sizeLabel}}. |
| SCAN_LOAD_NOT_NEEDED [Inc 2] | 409 | This size isn't needed on this trip any more. |
| SCAN_NOT_WITH_THIS_CUSTOMER | 409 | Our records don't show this cylinder with this customer. |
| SCAN_GIVEN_THIS_VISIT | 409 | You just delivered this one. Given by mistake? Tap Undo. |
| SCAN_NOT_GIVEN_THIS_VISIT | 409 | This cylinder wasn't delivered on this visit. |
| SCAN_RETURN_STATE_REQUIRED [Inc 2] | 400 | Choose Empty, Part-filled or Full first. |
| SCAN_NOT_ON_A_VAN [Inc 2] | 409 | This cylinder isn't on a van. |
| SCAN_ID_REUSED [Inc 2] | 409 | This scan was already used for something else. Scan again. |

**Cylinders** [b1208]
| Code | HTTP | English |
|---|---|---|
| CYLINDER_PICK_MAKER | 409 | More than one maker uses this serial. Pick the maker. |
| CYLINDER_ALREADY_REGISTERED | 409 | {{label}} is already added. |
| CYLINDER_STAMPS_LOCKED | 409 | This cylinder has moved. Ask the office to fix it. |
| CYLINDER_MAKER_ARCHIVED | 409 | {{name}} is archived. Pick another maker. |
| CYLINDER_MAKER_NAME_TAKEN | 409 | There's already a maker called {{name}}. |
| CYLINDER_MAKER_SHORT_TAKEN | 409 | {{shortName}} is already used. Pick another short name. |
| CYLINDER_MAKER_SHORT_LOCKED | 409 | {{shortName}} is on cylinders already, so it stays. |

`SCAN_EVENT_NOT_ALLOWED` also answers an Inc 2 scan whose action doesn't fit the stop (a LOAD away from the STORE_PICKUP stop, a HANDOVER or TAKE_BACK away from a DELIVERY stop) and an unlabelled-returns PUT on the STORE_PICKUP stop (§9.2 step 3).

**Customer confirmation and cases** [Inc 2]
| Code | HTTP | English |
|---|---|---|
| CONFIRM_LINK_INVALID | 404 | This link isn't valid. |
| CONFIRM_LINK_EXPIRED | 410 | This link has expired. |
| CONFIRM_LINK_INACTIVE | 410 | This link is no longer active. |
| CONFIRM_ALREADY_ANSWERED | 409 | This delivery was already answered. |
| CONFIRM_NOTE_REQUIRED | 400 | Please write a few words. |
| CONFIRM_NOT_READY | 409 | This order isn't delivered yet. |
| CONFIRM_CLOSED | 409 | The customer can no longer answer for this order. |
| CONFIRM_SEND_LIMIT | 409 | Sent {{limit}} times already. The office can send it again. |
| CASE_ALREADY_RESOLVED | 409 | This problem was already sorted by {{by}}. |

`CONFIRM_LINK_INVALID`, `CONFIRM_LINK_INACTIVE`, `CONFIRM_LINK_EXPIRED` and `CONFIRM_NOTE_REQUIRED` are raised only by the public link page: `PublicPageExceptionFilter` renders each as its HTML page with the code's status, never JSON (CUSTOMER_PAGE §5). So is `CONFIRM_ALREADY_ANSWERED`, except that [b1208] the driver's `POST /orders/:id/confirmation/no-answer` answers it as JSON (409 `{currentStatus: 'ANSWERED'}`, §9.7). The other JSON routes use `CONFIRM_NOT_READY`, `CONFIRM_CLOSED` and [b1208] `CONFIRM_SEND_LIMIT`.

**Top-ups and wallet**
| Code | HTTP | English |
|---|---|---|
| TOPUP_AMOUNT_TOO_SMALL | 400 | The minimum top-up is {{min}}. |
| TOPUP_AMOUNT_TOO_LARGE | 400 | The maximum top-up is {{max}}. |
| TOPUP_WOULD_EXCEED_CAP | 409 | Your balance can't go above {{cap}}. You can add up to {{maxNow}} now. |
| TOPUP_TOO_MANY_PENDING | 409 | Top-ups being checked: {{count}}. Wait for them before sending another. |
| TOPUP_NOT_PENDING | 409 | This request was already handled. |
| TOPUP_PROOF_REQUIRED | 409 | Waiting for the shop's screenshot. |
| TOPUP_BANK_REFERENCE_REQUIRED | 400 | Type the bank reference from the company bank app. |
| TOPUP_BANK_REFERENCE_USED | 409 | Already used for {{paymentShortCode}} ({{distributorName}}). Check it, or reject as a duplicate. |
| TOPUP_BANK_TIME_IN_FUTURE | 400 | The bank time can't be in the future. |
| TOPUP_AMOUNT_MISMATCH | 409 | Amounts must match. Reject and ask for a new request. |
| TOPUP_ACCOUNT_NOT_CONFIGURED | 503 | Top-ups aren't open yet. Call the office. |
| PAYMENT_WEBHOOK_DISABLED | 410 | Online payments are switched off. |
| WALLET_INSUFFICIENT_BALANCE | 409 | Not enough balance. This needs {{required}} and you have {{balance}}. Add money to continue. |
| WALLET_ADJUST_EXCEEDS_BALANCE | 409 | The balance is only {{balance}}. You can't take more than that. |

[2026-12-12] `TOPUP_ACCOUNT_NOT_CONFIGURED` is no longer sent: top-ups need no company account (§7.9). The code keeps its status and English, so older apps and older servers still understand it.

**Files**
| Code | HTTP | English |
|---|---|---|
| FILE_TYPE_NOT_ALLOWED | 415 | Use a JPG, PNG or WebP picture. |
| FILE_TOO_LARGE | 413 | This file is too big. The limit is {{maxMb}} MB. |
| FILE_NOT_FOUND | 404 | We couldn't find this file. Upload it again. |

**Expenses**
| Code | HTTP | English |
|---|---|---|
| EXPENSE_TYPE_NAME_TAKEN | 409 | There's already a type called {{name}}. |
| EXPENSE_TYPE_ARCHIVED | 409 | {{name}} is archived. Pick another type or restore it. |
| EXPENSE_TYPE_LOCKED | 409 | {{name}} can't be archived. |
| EXPENSE_DATE_IN_FUTURE | 400 | The date can't be in the future. |
| EXPENSE_ALREADY_VOIDED | 409 | This expense was already removed. |

**Refills**
| Code | HTTP | English |
|---|---|---|
| REFILL_DIY_RETIRED | 410 | Do-it-yourself refills are no longer used. Request a refill instead. |
| REFILL_TOO_MANY | 400 | Too many cylinders. A refill can have at most {{max}}. |
| REFILL_NOT_CANCELLABLE | 409 | This refill can't be cancelled after pickup. |
| REFILL_INVALID_COUNT | 400 | Check the number of cylinders. |
| REFILL_STATION_INACTIVE | 409 | This station isn't taking refills. |
| REFILL_WRONG_STEP | 409 | This refill isn't at that step. |
| REFILL_CYLINDER_WRONG_SIZE [Inc 3] | 409 | This refill is for {{sizeLabel}} only. |
| REFILL_CYLINDER_NOT_EMPTY [Inc 3] | 409 | Only empty or part-filled cylinders go for refill. |
| REFILL_CYLINDER_ON_OTHER_REFILL [Inc 3] | 409 | This cylinder is already on another refill. |
| REFILL_COUNT_REACHED [Inc 3] | 409 | All picked up: {{requested}} of {{requested}}. |
| REFILL_CYLINDER_NOT_ON_THIS_REFILL [Inc 3] | 409 | This cylinder wasn't picked up for this refill. |
| REFILL_USE_SCANS [Inc 3] | 410 | Update the app to continue. |
| REFILL_AUTO_COMPLETES [Inc 3] | 410 | Refills now finish by themselves when the store scans them in. |

**Day-end** [Inc 3]
| Code | HTTP | English |
|---|---|---|
| DAY_NOT_FOUND | 404 | We couldn't find this day. |
| DAY_LOCKED | 409 | This day is closed. Ask the office to reopen it. |
| DAY_SHEET_UNREADABLE | 422 | This file isn't the day-end sheet. Download today's sheet and try again. |
| DAY_SHEET_WRONG_DISTRIBUTOR | 422 | This sheet belongs to another shop. |
| DAY_SHEET_WRONG_DATE | 422 | This sheet is for {{sheetDate}}. Upload the sheet for {{date}}. |
| DAY_SHEET_OUTDATED | 422 | This is an old copy. Download a new sheet and use that. |
| DAY_SHEET_ROW_ERRORS | 422 | Some rows couldn't be read. Fix them and upload again. |
| DAY_ALREADY_SUBMITTED | 409 | This day was already sent for approval. |
| DAY_NOT_SUBMITTED | 409 | This day hasn't been sent for approval. |
| DAY_SHEET_NOT_UPLOADED | 409 | Upload the filled sheet first. |
| DAY_VERSION_CHANGED | 409 | A newer sheet was uploaded. Load the new version. |

**Settings and legacy**
| Code | HTTP | English |
|---|---|---|
| SETTING_UNKNOWN | 404 | Unknown setting. |
| SETTING_INVALID_VALUE | 400 | This value isn't allowed here. |
| SETTING_NOT_EDITABLE | 403 | This setting can't be changed here. |
| RECONCILIATION_RETIRED [Inc 3] | 410 | The day-end sheet replaces this form. |

---

## 3. Who may call what

### 3.1 Roles
- **The office is SUPER_ADMIN.** ADMIN, DISPATCHER, STORE_KEEPER and CLIENT are refused at login, at refresh and on every request while they are in `auth.lockedRoles`.
  - This closes the ADMIN self-promotion hole without editing every `@Roles(ADMIN, …)`, because roles.guard.ts:26 already lets SUPER_ADMIN through.
- **`@ExactRoles(UserRole.X)`** (new decorator, same guard) turns off the SUPER_ADMIN bypass. It is used for actions only the actor may take:
  - distributor routes (place order, top-up request, add customer, wallet);
  - driver routes (scans, delivered, location).

  Routes the office may also use (cancel, fail) use plain `@Roles(DISTRIBUTOR or DRIVER)`, so SUPER_ADMIN passes, plus an ownership policy.
- **Office overrides** are separate endpoints that need a reason and write the audit row in the same transaction.

### 3.2 Ownership policies (common/auth/policies.ts)
Each policy answers **404** when the record isn't the caller's, so its existence doesn't leak. The code is the resource's own not-found code where §2.3 has one, else `NOT_FOUND`: customers `CLIENT_NOT_FOUND` (a path id, `/clients/:id/addresses`, `PATCH /clients/:id` or a body `clientId`), addresses `CLIENT_ADDRESS_NOT_FOUND`, files `FILE_NOT_FOUND`, day-end days `DAY_NOT_FOUND` [Inc 3]. Status, code and message are identical for a record that doesn't exist, another owner's record and an id that isn't a UUID.

| Policy | Who passes |
|---|---|
| `canSeeOrder` | the office, the owning distributor, the driver of the order's trip |
| `canActOnTrip` | the trip's driver |
| `canSeePayment` | the office, the owning distributor |
| `canSeeRefill` | the office, the owning distributor, the assigned driver |
| `canSeeClient` | the office (read), the owning distributor |
| `canSeeCylinder` | the office, the owning distributor |

Distributor-scoped queries always filter by `auth.distributorId` from the token, never from the body, and driver-scoped ones by `auth.driverId`. No token is issued to, or accepted from, a DISTRIBUTOR or DRIVER user without its `distributors` or `drivers` row (§3.3, §7.1), so a scoped query never runs without the caller's id. Every scoped route and service also reads them through `ownDistributorId(actor)` or `ownDriverId(actor)` (common/auth/own-driver-id.ts): a DISTRIBUTOR or DRIVER caller without the id gets 403 `PERMISSION_DENIED` before anything is read, because `where: {distributorId: undefined}` would drop the filter.

**Order of checks** on every route; the first failure answers: authentication (401) → the roles guard (403 `PERMISSION_DENIED`, before any record is read) → the ownership policy (404, above) → the route's own rules. A role a route never allows always gets 403; a role it allows gets 404 for someone else's record. [b1208] The confirmation routes follow this rule too: the trip's driver reads and sends, another driver gets 404, and the shop gets 403 on every route it never uses (the who-may-call matrix of §9.7). A route behind a setting switch (§3.4) checks the switch first.

### 3.3 Sessions
- A request to a protected route with no token, or a malformed, forged or expired access token, gets 401 `AUTH_TOKEN_INVALID`.
- `JwtStrategy.validate` (jwt.strategy.ts:16-23) adds a check cached for 60 seconds: the user is ACTIVE, the role isn't locked, and the `tv` claim equals `users.token_version`. Otherwise the request gets 401 `AUTH_SESSION_REVOKED`. A DISTRIBUTOR token without `distributorId` or a DRIVER token without `driverId` gets the same 401 on every route and on the `/drivers` socket. Only a legacy user with no `distributors` or `drivers` row could hold one (§3.2), and login and refresh issue no tokens for such a user (§7.1), so the apps sign out instead of looping.
- Suspend, archive, role change, a phone change, password change and password reset bump `token_version`. Suspending a distributor and archiving a driver also set the user SUSPENDED, so a new sign-in gets 403 `AUTH_ACCOUNT_NOT_ACTIVE`.

### 3.4 Feature switches
`@Feature('<name>')` guards the switched-off modules (`features.*` settings):
- writes, and GETs of one record (a route with an `:id`, such as `GET /transfers/:id` and `/transfers/:id/progress`), get 403 `FEATURE_DISABLED` with `X-Feature-Disabled: <name>`. This runs after the role check: a role the route never allows still gets 403 `PERMISSION_DENIED`;
- GET lists return `[]` with `X-Feature-Disabled: <name>`, including lists keyed by another path parameter (`GET /accessories/stock/store/:storeId`).

A screen that opens one record never gets an array. The installed driver TransferDetailScreen read `t.lines.length` from `[]` and crashed; with the 403 it stays on Loading.

The installed driver HomeScreen.tsx:34-38 polls `/transfers/mine` every 30 seconds and keeps working.

**Setting switches.** `@SettingSwitch('<setting>', '<name>')` guards a module behind a boolean setting outside `features.*`. It runs right after sign-in, before role and ownership checks. While the setting is false, **every** method, reads included, gets 403 `FEATURE_DISABLED` with `X-Feature-Disabled: <name>`, never `[]` (no installed app calls these routes). The names match `PublicAppConfig.features`:
- `confirmation.enabled` → `confirmations`: `GET /orders/:id/confirmation`, `…/share` and `…/new-link` [Inc 2], and [b1208] `…/send`, `…/no-answer` and `…/recipients`. The public `/c/` page has its own 410 page (CUSTOMER_PAGE §4). The inbound text webhook and the office's test reply are not behind it: with confirmations off, a reply is kept with the outcome `CONFIRMATIONS_OFF` (§11.5).
- `dayEnd.enabled` → `dayEnd`: every `/day-end` and `/admin/day-end` route [Inc 3].

[b1208] `cylinders.shopRegistration.enabled` → `addCylinders` is checked inside `POST /cylinders/register` and `PATCH /cylinders/:id/stamps` for a shop only (403 `FEATURE_DISABLED` with `X-Feature-Disabled: addCylinders`), because the office may always add cylinders and fix stamps (§11.8). `GET /app/config` sends it as `features.addCylinders`.

### 3.5 Secrets never leave
- **`SecretStripInterceptor`** (global) removes these keys deeply from every response: `passwordHash`, `cnic`, `cnicEncrypted`, `cnicIndex`, `codeHash`, `tokenHash`, and [b1208] the recipients' `smsTokenHash` and `shareTokenHash`. No answer carries a recipient's text (SMS-class) link either (§11.7).
- **Services also use explicit `select`s** for user relations. Examples today: orders.service.ts:82 includes the driver's full user row; distributors.service.ts:10,16 includes the distributor's.
- **The auth service** reads `passwordHash` explicitly.
- **Masked CNIC:** office views of a distributor or a driver carry `cnicMasked`, the last four digits only, written "*****-****567-1" (null when no CNIC is stored). No other response carries it, and the CNIC itself never leaves the server.

### 3.6 Rate limits
A small `RateLimitGuard` on ioredis (fixed windows, `@RateLimit(key, limit, seconds)`). It **lets requests through if Redis is down**. While Redis is unreachable, the limiter and each BullMQ queue and worker log one warning a minute through the Nest logger (`Rate limits are not enforced while Redis is unavailable: …`, `queue dispatch: …`), never a stack dump per reconnect. Counters are Redis keys `<BULLMQ_PREFIX>:rl:<rule>:<first 32 hex of sha256(identity)>:<window start>`, so staging and production never share them and no phone number or IP is stored in clear.

| Route | Limit |
|---|---|
| `POST /auth/login` | 5 per 10 minutes per phone; 30 per 10 minutes per IP |
| `POST /auth/refresh` | 30 per minute per IP |
| `POST /files/upload` | 30 per hour per user |
| Public `/c/:token` [Inc 2] | see CUSTOMER_PAGE §5 |
| `POST /day-end/:date/upload` [Inc 3] | 20 per 10 minutes per user (counted before the body is read; review23 security-02) |
| The office's sends [b1208]: `POST /orders/:id/confirmation/send`, `…/share`, `…/new-link` with `send: 'SMS'` | a flood guard: 30 message rows per office user per order in any 60 minutes, then 429 `RATE_LIMITED {minutes}` with `Retry-After` until the oldest of the last 30 is an hour old (counted in outbound_messages, not Redis; a replay is never limited). The driver's sends have their own count, `confirmation.driverSendLimit` (§9.7) |
| `POST /orders/:id/confirmation/recipients` [b1208] | 30 per 10 minutes per user |
| `POST /webhooks/messaging/:provider/inbound` [b1208] | 600 per minute per IP; an IP with 20 wrong secrets in a 10-minute window gets 429 with `Retry-After` until the window ends |
| `POST /admin/messaging/sms-replies/simulate` [b1208] | 30 per minute per user |

[b1208] The review23 caps on the shop's link sending (20 shares per order per hour; 3 new-link texts per order and 20 per shop per hour) are gone with the shop's sending: only the office makes new links and shares now.

Every request counts, whatever its result; a successful sign-in doesn't reset the per-phone count. The per-phone count uses the normalised phone; a phone that isn't a Pakistani mobile counts only toward the per-IP limit.

### 3.7 Boot guards (main.ts, before `NestFactory.create`; exit 1 with a one-line reason)
These apply when `NODE_ENV` is `production` or `staging`:
- **JWT secrets:** `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` must be at least 32 characters, must differ, and must not start with `change_me`. The defaults are in configuration.ts:15-16 and jwt.strategy.ts:12.
- **Required:**
  - `DATABASE_URL`;
  - `REDIS_URL` or `REDIS_HOST`;
  - `BULLMQ_PREFIX`, which must contain the deployment's name (`APP_ENV` when set, else `NODE_ENV`) or its alias (`production`/`prod`, `staging`/`stage`/`stg`, `training`/`train`, `development`/`dev`, `test`), for example `sf-prod` and `sf-staging`. Every Redis key the API writes starts with it (BullMQ queues and the §3.6 counters);
  - `S3_BUCKET`, `S3_ACCESS_KEY` and `S3_SECRET_KEY`, not the minio defaults (files.service.ts:31-34);
  - [launch] `S3_REGION` or `S3_ENDPOINT` (`S3_REGION or S3_ENDPOINT must be set`): without either, the S3 client falls back to us-east-1 and every upload to a bucket elsewhere fails at run time;
  - `CORS_ORIGINS`: a comma-separated list of website origins, each a scheme and host with an optional port (`https://admin.smartfleetpk.com`; a trailing slash is ignored), never `*`, a path or a bare host;
  - `ENCRYPTION_KEY` and `BLIND_INDEX_KEY`, each 64 hex characters (CNIC encryption and its blind index);
  - from Inc 2: `PUBLIC_LINK_BASE_URL` (https) and `CONFIRM_LINK_SECRET` (at least 32 characters), each refused with one line naming it (`… is not set`, `… must be an https URL`, `… must be at least 32 characters`); and `MESSAGING_PROVIDER`, when set, must name a known provider (`mock` in the pilot, or [b1208] `http`; else `MESSAGING_PROVIDER must be one of mock, http`);
  - [b1208] the messaging env (§11.5), each line naming its variable, never a value: `MESSAGING_INBOUND_SECRET`, when set, at least 32 characters; with `MESSAGING_PROVIDER=http`: `MESSAGING_HTTP_URL` set and https, `MESSAGING_SMS_SENDER` set, `MESSAGING_HTTP_HEADERS` (when set) a JSON object of text values, `MESSAGING_HTTP_BODY` (when set) holding `{{to}}` and `{{text}}`, and `MESSAGING_INBOUND_SECRET` set when `MESSAGING_SMS_TWO_WAY=true`.
- **Template placeholders:** a variable whose value still holds `REPLACE_…` (the placeholders of infrastructure/aws/.env.*.example) is refused, naming the variables, never their values.
- **Refused in production:** `AUTH_EXPOSE_OTP`, `TEST_PHONES`, `ALLOW_DEMO_SEED` and any `SEED_*` variable. `PAYMENTS_WEBHOOK_ENABLED=true` is refused too.
- **CORS:** `NestFactory.create(AppModule, { cors: true })` (main.ts:20) becomes `enableCors({ origin: CORS_ORIGINS, exposedHeaders: ['X-Request-Id','Idempotent-Replay','X-Already-Applied','X-Feature-Disabled'] })`. The socket gateway's `cors: true` (drivers.gateway.ts:14) uses the same list.
- **BullMQ:** `BullModule.forRootAsync` (app.module.ts:56-70) gets `prefix: BULLMQ_PREFIX`. Staging and prod share one Redis today.
- **Config fix:** configuration.ts:35 `EOCEAN_BASE_URL ?? ''` becomes `|| undefined`, so the provider's fallback URL can apply.
- **Preflight:** `node dist/common/bootstrap/boot-preflight.js` runs the same guards without starting the API. It prints `BOOT_PREFLIGHT_OK` and exits 0, or prints the `BOOT_REFUSED: …` line and exits 1. deploy.sh runs it in the new image, with the env file and the container's `NODE_ENV`, before any migration, and Railway's start command runs it before `migrate.sh` (DATA_MODEL §2.5). At boot the API logs the origins it allows (`CORS origins: …`).

---

## 4. Atomic and idempotent patterns (required for every money or state change)
1. **State guard.**
   - Every transition is `UPDATE … WHERE id = $1 AND status IN (<from>)` (Prisma `updateMany`), and the count must be 1.
   - It runs in the same `$transaction` as the money, custody and audit writes.
   - Rows that drive a decision are locked first with `SELECT … FOR UPDATE`.
2. **Create idempotency.**
   - The `Idempotency-Key` header is stored as `client_request_id`. It is unique per distributor on orders, payments, customers (`clients`) and, from Inc 3, refills; it is unique on expenses and distributors.
   - A retry returns the original resource with 200 and `Idempotent-Replay: true`.
   - The key must be a UUID; it is compared lower-cased, and anything else gives 400 `VALIDATION_FAILED` with `details.fields[0]` `{ path: "Idempotency-Key", code: "INVALID_ID" }`. It is stored only when the create commits, so a refused request (for example 409 `WALLET_INSUFFICIENT_BALANCE`) leaves it free to send again.
   - The key is looked up right after authentication and body validation, before the route's other rules: a retry gets the first resource even if the request would now be refused (balance spent, price changed).
   - The same key with different key fields returns 409 `IDEMPOTENCY_CONFLICT`. Fields are compared after the same normalisation as when saving (trimmed text, normalised phone, paisa by value, lines as a set); null and absent are equal; other fields are not compared. `POST /orders`: `clientId`, the delivery point (the address's pin or `deliveryLocation`, to 6 decimals) and `lines` `{cylinderTypeId, fullCount, expectedReturnCount}`. `POST /payments/topup-requests`: `amountPaisa`, `payerName`, `payerChannel`. `POST /filling-orders` [Inc 3]: `fillingStationId`, `cylinderTypeId`, `requestedCount`. `POST /expenses`: `expenseDate`, `amountPaisa`, `typeId`, `vehicleId`, `driverId`. `POST /clients`: `name`, `phone`. `POST /distributors`: `phone`, `businessName`.
   - A missing key (old builds) is allowed; the state guards still block double effects. Exception: `POST /admin/distributors/:id/wallet/corrections` has no old callers and requires the key; without it, 400 `VALIDATION_FAILED` with `details.fields: [{ path: 'Idempotency-Key', code: 'REQUIRED' }]` and nothing is written.
   - Money actions on existing resources use deterministic keys instead:
     - approve: `topup:<paymentId>`
     - order debit: `order:<id>:debit`
     - order reversal: `order:<id>:reversal`
     - correction: `adjust:<Idempotency-Key>`. A correction sent again with its key is answered like a create retry: 200 with `Idempotent-Replay: true` and the original entry, or 409 `IDEMPOTENCY_CONFLICT` when the distributor, direction, amountPaisa, reasonCode, note, relatedPaymentId or relatedOrderId differs (§7.8).
3. **Repeating a finished action** (a double tap on Deliver, Approve or Cancel):
   - returns 200 with the resource and `X-Already-Applied: true` when the record is already in the target state from the same kind of action;
   - otherwise returns 409 with the specific code and `details.currentStatus`.
   - "The same kind of action" means the same route's action, whoever calls it: two cancels (distributor or office, `/cancel` or `PATCH status CANCELLED`) or two fails (`/fail` or `PATCH status FAILED`) are the same kind; the driver's Delivered tap (Inc 2: the visit finish) and the office's manual delivery are not. A repeated cancel answers with what the first cancel returned.
   - Every order transition (cancel, fail, the Delivered tap, manual delivery, the first-load stamp) locks the order row first (`SELECT … FOR UPDATE`), so of two racing actions the second always sees the first's result.
4. **Balances** change only inside `WalletService`, by single-statement guarded updates (DATA_MODEL §3.6). Database CHECKs are the last line of defence.
5. **Side effects after commit.** Push and SMS run after the transaction commits, and failures are logged and visible (the Inc 2 message log). Never call a provider inside a money transaction.

---

## 5. Modules and service interfaces

### 5.1 Ownership (only the owning module writes these tables)
| Module (apps/api/src/modules) | Owns | May call |
|---|---|---|
| settings (new, @Global) | app_settings | audit |
| audit-log (@Global) | audit_logs | none |
| files | stored_files | none |
| wallet (new) | `distributors.advance_balance_paisa`, ledger_entries | audit |
| ledger | none (a compatibility façade over wallet) | wallet |
| payments | payments | wallet, files, settings, audit |
| pricing | distributor_zone_prices: one delivery cost per order per distributor per zone (pricing_rules frozen: kept, and writable by the office through the legacy routes, but never read by quotes, orders or fees) | zones, settings |
| zones, stores | zones, stores | none |
| distributors | distributors (except the balance), its store row | stores, zones, wallet (read), audit, auth (`SessionCheckService.forget`) |
| clients | clients, client_addresses, [b1208] client_contacts (`ClientContactsService`, the only writer of the other people) | pricing, zones, audit |
| orders (with `OrdersFeePolicy`) | orders, order_lines | pricing, wallet, trips, alerts, audit |
| trips | trips, trip_stops | none |
| custody (becomes ScanService in Inc 2) | cylinders (custody and state), cylinder_events, stop_cylinders (Inc 2) | none |
| filling-orders, filling-stations | filling_orders, filling_stations (Inc 3: filling_order_cylinders) | custody |
| expenses | expense_types, expenses | files, audit. **Never wallet.** |
| admin-summary (new) | none (read-only) | none |
| alerts | alerts | none |
| confirmations, messaging [Inc 2] | delivery_confirmations, outbound_messages, [b1208] confirmation_recipients, inbound_messages | alerts, audit, clients (`ClientContactsService`) |
| day-end [Inc 3] | day_closes, day_close_lines | custody, files |
| cylinders [b1208] | cylinder_makers; a cylinder's stamps (`maker_id`, `serial`, `serial_norm`, `test_date`, `tare_kg`) and the rows `POST /cylinders/register` adds | custody (`registerMoves`, the REGISTERED moves), settings, audit |

Rules:
- Money moves only through `WalletService`.
- Holder and state change only through the custody module.
- Fee rules live only in `OrdersFeePolicy`.
- Every office override writes its audit row in the same transaction.
- A change that bumps `tv` (a suspension, an archive, a phone change) calls `SessionCheckService.forget(userId)`, exported by `AuthModule`, so the session ends on the next request instead of when the 60-second session cache expires (§3.3).

**Code to delete:**
- ledger.service.ts:22-40 (`debitForOrder`)
- payments.service.ts:143-164 (`creditLedger`)
- the refill debit at filling-orders.service.ts:214-230
- the unused PostHog `FeatureFlagsModule` (zero callers; the settings registry replaces it)

### 5.2 SettingsService (modules/settings)
`registry.ts` has one entry per key: a zod schema, the default, `public` (exposed by `/app/config`), `editable` (changeable over the API) and the increment.
```ts
get<K extends SettingKey>(key: K): Promise<SettingValue<K>>;                 // 30 s in-process cache; set() clears it on commit
set<K extends SettingKey>(key: K, value: SettingValue<K>, actor: Actor, reason: string): Promise<void>; // validates, refuses editable:false, audits setting.update {key, from, to}
publicConfig(): Promise<PublicAppConfig>;
```
- `set()` clears this process's cache when its transaction commits. With the pilot's one API instance (ADR-23), a change made with `PATCH /settings/:key` applies to the very next request; a change made by `scripts/set-setting.ts` (another process) reaches the API within 30 seconds. Apps cache `GET /app/config` for 5 minutes (UX_MOBILE §3.6), so a phone may show an older value that long, but the server's checks always use the current one.
- Secrets and deploy-level values stay in env (config/configuration.ts).
- `scripts/set-setting.ts` (CLI) sets keys that can't be edited over the API, such as `topup.account`. It writes with actor `SYSTEM` and label `cli:settings`, plus a required `--reason`.

### 5.3 AuditLogService (audit-log.service.ts:8-18 exists; 0 callers today)
```ts
type Actor = { kind: 'USER'; userId: string; role: UserRole; distributorId?: string; driverId?: string }
           | { kind: 'SYSTEM'; label: string }          // job:wallet-check, cli:settings, migration:inc1a
           | { kind: 'CUSTOMER'; label: string };       // link:AG-0142 (Inc 2)
record(e: { action: AuditAction; actor: Actor; resourceType: string; resourceId?: string; distributorId?: string;
            reason?: string; before?: unknown; after?: unknown }, tx?: Prisma.TransactionClient): Promise<void>;
list(f: { resourceType?; resourceId?; action?; actorUserId?; distributorId?; from?; to?; cursor?; limit? }): Promise<Page<AuditLogDto>>;
```
The IP, user agent and requestId come from an AsyncLocalStorage `RequestContext`, set by a middleware, except that a `CUSTOMER` actor's row always stores the IP and user agent as NULL (its requestId is kept; CUSTOMER_PAGE §12). The action names are in Appendix B.

### 5.4 WalletService (modules/wallet). The only writer of money.
```ts
type FeeSubject = { type: 'ORDER'; orderId: string } | { type: 'REFILL'; fillingOrderId: string }; // REFILL reserved (refill.deliveryCost)
interface WalletService {
  summary(distributorId: string): Promise<WalletSummary>;
  debit(tx, p: { distributorId; subject: FeeSubject; amountPaisa: bigint; actor: Actor }): Promise<LedgerEntry | null>;
    // amount 0 → null, no row. Guarded update balance >= amount AND status ACTIVE; else WALLET_INSUFFICIENT_BALANCE {requiredPaisa,balancePaisa,shortByPaisa} / DISTRIBUTOR_NOT_ACTIVE.
    // ORDER → DEBIT_ORDER, key order:<id>:debit.
  reverse(tx, p: { subject: FeeSubject; actor: Actor; reason: string }): Promise<LedgerEntry | null>;
    // returns the debit (the ledger row keyed order:<id>:debit) in full, once (key order:<id>:reversal); null if there is no such row, as for every legacy order. Called only by OrdersFeePolicy.cancel.
  creditTopup(tx, p: { distributorId; paymentId; amountPaisa: bigint; actor }): Promise<LedgerEntry>;   // key topup:<paymentId>; no distributor status check
  correct(tx, p: { distributorId; direction: 'ADD' | 'TAKE'; amountPaisa: bigint; reasonCode: CorrectionReason; note: string;
                   relatedPaymentId?: string; relatedOrderId?: string; requestKey: string; actor }): Promise<LedgerEntry>;
    // TAKE needs balance >= amount, else WALLET_ADJUST_EXCEEDS_BALANCE. No cap and no distributor status check.
    // relatedPaymentId / relatedOrderId must be this distributor's (NOT_FOUND {field}); stored as payment_id / order_id. Key adjust:<requestKey>.
  statement(distributorId: string, q: { kind?: StatementKind[]; from?; to?; cursor?; limit? }, view: 'DISTRIBUTOR' | 'OFFICE'): Promise<Page<StatementItem>>;
  verify(distributorId?: string): Promise<WalletCheck[]>;   // { distributorId, balancePaisa, ledgerSumPaisa, ok }
}
```
Invariant: `advance_balance_paisa >= 0`, and it equals the sum of the distributor's ledger rows.

### 5.5 OrdersFeePolicy (modules/orders/orders-fee.policy.ts): the only place fee rules live
```ts
onCreated(tx, order, quote, actor): Promise<void>;                 // WalletService.debit(ORDER, quote.totalPaisa)
isDeliveryStarted(order: OrderForPolicy, rule: DeliveryStartedRule): boolean;
cancelTerms(order, rule): { allowed: boolean; refundPaisa: bigint; noRefundReason: 'DELIVERY_STARTED' | null };
cancel(tx, order, p: { actor; reasonCode; note?; confirmRefundPaisa?: bigint }): Promise<{ refunded: boolean; refundPaisa: bigint }>;
```
`OrderForPolicy` holds `status`, the fee status and `fee_strategy`, `assignedAt`, `loadStartedAt`, the current trip's STORE_PICKUP `departedAt`, the first `arrivedAt` of this order's DELIVERY stops on any trip it was on, `handoverStarted` and [b1208] `orderMoved`. A reassignment cancels the old stop but keeps its `arrivedAt`, so a driver change after the driver reached the customer never makes the order refundable again (ADR-07: "the order's delivery stop was reached").
- `handoverStarted` [b1208: net of undos] is true while the order has more DELIVERED events than HANDOVER_UNDONE events (one `groupBy` read over its `cylinder_events`). It decides the cancel terms, `ORDER_HANDOVER_STARTED` (cancel and fail) and `MARK_FAILED`: after every hand-over is undone, "Could not deliver" and the cancel work again, never with a refund, because the visit's `arrivedAt` is set.
- `orderMoved` [b1208: gross, per order] is true once the order has any DELIVERED or PICKED_UP_EMPTY event, undone or not, on any trip. It replaces Inc 2's `tripMoved` (any non-SCAN_IN event on the order's trip), so on a shared trip another order's hand-overs never block this one. It decides `REASSIGN` (§1.6) and assign-driver rule 4 (§7.6).
- [b1208] **The refund cut-off of an order that joins a shared trip** (ADR-07, trips R4): every LOAD stamps `load_started_at` on the trip's open orders that have none (§9.2), so an order that joins while the driver is loading is stamped by the next load scan, of any size, and the store stop's `departedAt` ("Done loading") also counts. Loads made before it joined don't count. No code changed for this: the stamp already worked this way.

`isDeliveryStarted(order, rule)`:

| Rule (`orders.deliveryStartedAt`) | Started when any of these is true |
|---|---|
| `FIRST_LOAD_SCAN` (default) | `loadStartedAt`, store stop `departedAt`, delivery stop `arrivedAt`, status DELIVERED or FAILED |
| `DRIVER_ASSIGNED` | `assignedAt`, plus everything in `FIRST_LOAD_SCAN` |
| `LEFT_STORE` | store stop `departedAt`, delivery stop `arrivedAt`, status DELIVERED or FAILED |

A trip start or IN_TRANSIT on its own never counts. Only a LOAD (an event with `trip_id` at the trip's STORE_PICKUP stop) stamps `loadStartedAt`; a refill pickup (Inc 3: SCAN_OUT with `filling_order_id`) never touches an order. The rule value used is saved in the `order.cancel` audit row. The rule is read from settings each time the terms are computed (GET, cancel) and isn't stored on the order, so a change applies at once to every open order that hasn't started, including orders placed before it.

`cancelTerms`:
- `allowed` = the status is not terminal and the hand-over has not started;
- `refundPaisa` = the fee when the fee status is DEDUCTED, `fee_strategy` isn't `LEGACY_ZONE_PAIR` (the cost was deducted at placement by this platform) and delivery has not started; otherwise 0.
- `noRefundReason` = `DELIVERY_STARTED` when such an order has started; otherwise null. A legacy order (charged by the old code) or a zero-cost order gets 0 with `noRefundReason: null`.

Delivered, failed, customer answers and day-end **never** call the policy for money.

### 5.6 PricingService and DeliveryFeeStrategy (modules/pricing)
```ts
interface DeliveryFeeStrategy {
  readonly key: FeeStrategy;                                   // 'DISTRIBUTOR_ZONE' (pilot); 'ZONES_CROSSED' later
  quote(ctx: { distributorId: string; originStore: { id: string; zoneId: string; lat: number; lng: number };
               zone: { id: string; name: string }; destination: { lat: number; lng: number };
               lines: { cylinderTypeId: string; fullCount: number }[] }, tx?): Promise<DeliveryQuote>;
}
quoteLocation(distributorId, point): Promise<LocationQuote>;          // never throws for coverage: blockCode instead
quoteOrder(distributorId, point, lines, tx?): Promise<DeliveryQuote>; // throws PRICING_ZONE_NOT_COVERED / PRICING_PRICE_NOT_SET
```
- **DISTRIBUTOR_ZONE:** `total = price.basePaisa`: ONE flat delivery cost per order, whatever cylinders it holds (ADR-08; owner, 2026-10-26: "We are managing deliveries not cylinder pricing. Only delivery costs."). It is charged **once per order** (the af889bf code added a cost once per line). The lines don't change the cost, but each must name a cylinder size (404 `NOT_FOUND` `{field: 'lines'}`). `originStore` is always the distributor's home store, never the body's (409 `DISTRIBUTOR_NO_STORE` when there is none, which only a legacy distributor can have before inc1b). `quoteLocation` and `GET /pricing/quote` don't need it, because the price depends only on the customer's zone.
- **Zone lookup (ZonesService.findContainingPoint)** follows DATA_MODEL §6.6: active zones only, `ST_Covers`, ordered by area, then created_at, then id.
- The strategy is picked by setting `pricing.deliveryStrategy`. It can't be edited until a second strategy exists.

### 5.7 PaymentProvider and TopupService (modules/payments)
This replaces payment-provider.interface.ts:1-22.
```ts
interface PaymentProvider { readonly name: 'BANK_MANUAL' | 'EASYPAISA' | 'JAZZCASH'; readonly kind: 'MANUAL_REVIEW' | 'GATEWAY';
  enabled(): Promise<boolean>;
  instructions?(ctx: { distributorId: string; amountPaisa?: bigint; reference?: string }): Promise<PaymentInstructions>;   // MANUAL_REVIEW; reference: the request's AG-T code
  initiate?(p: { paymentId; amountPaisa; distributorId }): Promise<{ redirectUrl?; formFields? }>;     // GATEWAY, later
  verifyCallback?(req: { headers; rawBody: Buffer; query }): Promise<{ paymentId; providerTxnId; amountPaisa; outcome: 'PAID' | 'FAILED' | 'PENDING' }>;
  inquire?(p: { paymentId; providerTxnId }): Promise<{ outcome; amountPaisa }>;                      // always called before a gateway credit
}
PaymentInstructions = { account: TopupAccount | null; text: string }   // [2026-12-12] account null while topup.account is unset
TopupService: info(distributorId) · createRequest(actor, body, idemKey) · approve(actor, id, body) · reject(actor, id, body)
            · addProof(actor, id, { fileId } | { url })   // [b1208] POST /payments/:id/proof and the legacy bank-proof (§7.9)
```
- `BankManualProvider` reads `topup.account`, which is optional [2026-12-12]. `account()` gives the account, or null while none is set (no bank account is shown). `enabled()` is always true. `instructions()` leaves out the bank lines without an account (§7.9, legacy routes). There is no bank account in code.
- Easypaisa and JazzCash stay registered with `enabled() = false`.

### 5.8 FilesService (modules/files)
```ts
upload(file, p: { purpose: StoredFilePurpose; actor }): Promise<{ fileId; key; url; mimeType; size }>;  // url signed 1 h
signedUrl(fileId, actor): Promise<string>;                                                          // owner or office
assertUsable(fileId, p: { purpose; uploadedByUserId }): Promise<StoredFile>;                        // FILE_NOT_FOUND otherwise
```

### 5.9 Inc 2 interfaces (summary; the details are in §9 and CUSTOMER_PAGE.md)
- **ScanService.apply(cmd)** handles LOAD, HANDOVER, TAKE_BACK, STORE_RECEIVE, OFFICE_MANUAL_DELIVERY and REGISTER. Inc 3 adds REFILL_PICKUP and REFILL_FILL.
  - The destination is always derived on the server. Every scan body refuses `toCustodyType` and `toCustodyId` with 400 `VALIDATION_FAILED` (field code NOT_ALLOWED); other unknown fields are dropped. Today custody.service.ts:63-75 accepts them.
- **MessagingProvider.send(m)** returns SENT, SKIPPED or FAILED. `MessagingService.record(...)` writes `outbound_messages`.
- **ConfirmationsService:** `issueForDeliveredOrder(tx, …)`, `view(orderId, actor)`, `share(orderId, via, idempotencyKey, actor)`, `newLink(orderId, { send, idempotencyKey }, actor)`, `record(token, answer, comment)`. **It never calls the wallet.**
- **As built (Inc 2 server, 2026-10-23):**
  - The scan service is `ScanService` in modules/custody/scan.service.ts, with `driverScan(actor, { action: LOAD | HANDOVER | TAKE_BACK, tripId, stopId, scanId, code, entryMethod, returnState?, lat?, lng? })`, `storeScan(actor, { scanId, code, entryMethod })`, `officeManualDelivery(tx, actor, …)` and `registerMoves(tx, …)` in place of one `apply(cmd)`.
  - The confirmation service is `ConfirmationService` (also the Nest DI token) in modules/confirmation/confirmation.interface.ts, implemented by `ConfirmationServiceImpl`; the module is global. `issueForDeliveredOrder(tx, { orderId, stopId, deliveredAt })` takes the stop too, so the snapshot reads that visit's lists; it returns the issued row or null (switch off, or already issued). Every delivering transaction (the visit finish, the legacy Delivered tap and depart, the office manual delivery v2) calls it inside the transaction, then `sendIssued(issued)` after commit, which never throws.
  - Added: `sendIssued(issued)`, `summariesFor(orderIds)` (the order answers' `confirmation`, one query per list), `hasPendingForClient(clientId)` (Inc 2's `confirmationNeedsNewLink`; [b1208] no route calls it any more, it stays for the pilot CLI's wiring) and `expireDue(now?)` (the expiry job; [b1208] it returns how many links it expired, not the no-answer marks it adds).
  - The link-token functions (`deriveConfirmationToken`, `normalizeConfirmationToken`, `confirmationTokenHash`) live in modules/confirmation/confirmation-token.ts and are re-exported by the interface file, with `confirmationLinkProblems(env)` for the boot guards. `MessagingService` and `MessagingProvider` are in modules/messaging/messaging.contract.ts, with `messagingProviderProblem(env)`.
- **[b1208] Interfaces added by the owner's batch** (the routes are in §9.7 and §11):
  - `ConfirmationService.recordAnswerTx(tx, { confirmationId, recipientId, source, answer, comment, requireOtherNote, actor, simulated? })`: **the single writer of an answer**, for the page (`record`) and the text replies. Under the confirmation row lock, in order: the CUSTOMER_PAGE §4 state order (`INACTIVE`, `SAME_ANSWER`, `ALREADY_ANSWERED`, `EXPIRED`); the page's note rule for OTHER (a text reply needs none); the recipient must belong to this link; the guarded update with `answer_source` and `answered_recipient_id` (a YES stores no comment); the audit `confirmation.answer`; an other person's last answer saved on them; the CUSTOMER_PROBLEM case per `confirmation.caseOnAnswers`, with `answeredBy` in its context; then the no-answer auto-close (U-17). Returns `RecordAnswerOutcome` (`RECORDED`, `SAME_ANSWER`, `ALREADY_ANSWERED`, `EXPIRED`, `INACTIVE`).
  - `ConfirmationService.stopSummariesFor(orderIds)`: `StopConfirmDto` per order for the driver's trip screens (empty while `confirmation.enabled` is off); `closeUnansweredForTrip(tx, { tripId, actor })`: the trip-end safety net, 0 at once while `confirmation.noAnswerAtTripEnd` is off. `summariesFor` adds `noAnswer` and `byOther`.
  - `ConfirmSendService.send(orderId, { channel, recipient? }, key, actor)` (`POST …/send`) and `sendText(messageId)` (after commit, never throws).
  - `NoAnswerService`: `finishWithoutAnswer` (the route), `markNoAnswerTx` (the one writer of a no-answer mark and its case), `closeUnansweredForTrip`, `markExpiredOnOpenTrips` (the expiry job's marks), `autoCloseOnAnswerTx` and the exported constant `NO_ANSWER_AUTO_CLOSE_SOURCES` (`LINK`, `LINK_SMS`, `LINK_SHARED`, `SMS_REPLY`).
  - `ConfirmationRecipientsService`: `pick` (`POST …/recipients`), `resolve` (who a number is, the staff block, inside a send's transaction), `ensureRecipient`, `rederiveAll` (a new link), `optionsFor` (the picker's rows and `defaultRecipientKey`), `answeredBy`; [b1208 review] `creditForAnswer` (an answer credited by the customer's current numbers, §11.7).
  - `ClientContactsService` (clients module): `findOrCreate` (under the client row lock; reuse, revive or insert; the 10-person cap), `recordAnswer`, `list`, `remove`.
  - `SmsRepliesService.receive({ provider, providerMessageId, from, text, receivedAt, simulatedBy? })`: claim, read, match and record an incoming text (§11.5).
  - `MessagingProvider` gains `delivers` (a text it accepts really reaches the phone: the mock false, `http` true), `supportsReplies` (the mock true; `http` with `MESSAGING_SMS_TWO_WAY=true` and a secret) and an optional `parseInbound(req)`. `MessagingService` gains `smsAvailable(e164)` (`smsOk`, §11.6), `repliesOffered()` (`confirmation.smsReplies.enabled` and `supportsReplies`) and `simulationAllowed()` (the mock on a server that isn't production).
  - `ScanService.driverScan` takes `UNDO_HANDOVER` and an optional `makerId` (§9.2); `registerMoves` takes a per-cylinder `source` (REGISTRATION by default; SCAN or TYPED for a registration by maker and serial).
  - `TopupService.addProof` (§5.7); `CylinderMakersService`, `CylinderRegistrationService` (`register`, `stamps`, `registerTx`) and `AdminCylindersService` (§11.8); `resolveCylinder` and `cylinderCandidates` in modules/custody/cylinder-codes.ts, the one resolver.

---

## 6. Settings registry (`apps/api/src/modules/settings/registry.ts`, mirrored as `SettingKey` in shared-types)
- Storage: `app_settings` (key + scope `global`).
- Changes: `PATCH /settings/:key { value, reason }`, audited as `setting.update`.
- **Pub** means exposed by `GET /app/config`. **Edit** means changeable over the API.

| Key | Type | Default | Pub | Edit | Inc |
|---|---|---|---|---|---|
| `dispatch.autoAssign.enabled` | bool | false | yes | yes | 1 |
| `auth.otpLogin.enabled` | bool (reserved: code sign-in isn't built in the pilot, §7.1) | false | no | **no** (reserved, not built) | 1 |
| `auth.lockedRoles` | distinct UserRole values, never SUPER_ADMIN (else 400 `SETTING_INVALID_VALUE`); locking DISTRIBUTOR or DRIVER is an emergency stop | [ADMIN, DISPATCHER, STORE_KEEPER, CLIENT] | no | yes | 1 |
| `features.transfers` / `.fuelRefills` / `.accessories` / `.support` / `.clientApp` | bool | false | yes | yes | 1 |
| `app.minVersion.driver` / `app.minVersion.distributor` | semver | "0.0.0" | yes | yes | 1 |
| `orders.deliveryStartedAt` | FIRST_LOAD_SCAN, DRIVER_ASSIGNED or LEFT_STORE | FIRST_LOAD_SCAN | yes | yes | 1 |
| `orders.maxCylindersPerOrder` | int 1–100 | 30 | yes | yes | 1 |
| `pricing.deliveryStrategy` | DISTRIBUTOR_ZONE | DISTRIBUTOR_ZONE | no | no | 1 |
| `wallet.maxBalancePaisa` | int or null | null (no cap) | yes | yes | 1 |
| `wallet.lowBalancePaisa` | int | 100000 | yes | yes | 1 |
| `topup.minPaisa` / `topup.maxPaisa` | int | 50000 / 5000000 | yes | yes | 1 |
| `topup.quickAmountsPaisa` | int[] | [200000, 500000, 1000000] | yes | yes | 1 |
| `topup.maxPendingPerDistributor` | int | 3 | no | yes | 1 |
| `topup.onAmountMismatch` | CREDIT_BANK_AMOUNT or REJECT | CREDIT_BANK_AMOUNT | no | yes | 1 |
| `topup.checkingHours` | {from, to} "HH:mm" | {from: "09:00", to: "21:00"} | yes | yes | 1 |
| `topup.account` | {accountTitle, bankName, iban, accountNumber} or null ([2026-12-12] optional: null shows no bank account, and top-ups work without it; it stays null on live) | null | no (distributors read it from `GET /payments/topup-info`, never from the anonymous `/app/config`) | **no** (CLI) | 1 |
| `topup.secondApproval` | {enabled, thresholdPaisa} | {false, 2000000} | no | **no** (reserved, not built) | 1 |
| `topup.proofRequired` [b1208] | bool: on, the office can't approve a top-up without its screenshot (§7.9) | true | no | **no** (CLI only: the tech team's switch for a storage outage) | 3 |
| `refill.maxCylinders` | int 1–30 | 30 | yes | yes | 1 |
| `refill.deliveryCost` | {enabled, basePaisa, perCylinderPaisa} | {false, 0, 0} | no | **no** (reserved) | 1 |
| `support.phone` / `support.whatsApp` / `support.hours` | string or null ([2026-12-12] each live deploy also puts the two numbers on the company page, only as `+92` and 10 digits: DEPLOY_RUNBOOK, "The public site and the APKs") | null / null / "9am–9pm" | yes | yes | 1 |
| `day.timezone` / `day.cutoffLocalTime` | IANA zone name that `Intl` accepts (≤ 64 characters) / local time "HH:mm", 00:00–23:59 | "Asia/Karachi" / "03:00" | yes | yes | 1 |
| `confirmation.enabled` | bool | false | yes | yes | 2 |
| `confirmation.linkTtlHours` | int 24–168 | 72 | no | yes | 2 |
| `confirmation.caseOnAnswers` | ConfirmationResponse[] | [NO, OTHER] | no | yes | 2 |
| `confirmation.driverSendLimit` [b1208] | int 1–20: the driver's sends of one order's link (accepted sends; a skipped text doesn't count, a failed one does) | 5 | no | yes | 2 |
| `confirmation.autoSms` [b1208] | bool: text the main number when a visit ends (a system send, never counted for the driver) | false | no | yes | 2 |
| `confirmation.smsReplies.enabled` [b1208] | bool: offer numbered text replies (the v2 text) when the provider takes replies | true | no | yes | 2 |
| `confirmation.noAnswerAtTripEnd` [b1208] | bool: the trip-end safety net (owner question 2026-12-09 Q1): on, "Finish trip" and a link running out on an unfinished trip also open no-answer problems | false | no | yes | 2 |
| `messaging.testMode` | bool | true | no | yes | 2 |
| `messaging.allowlist` | E.164[] | [] | no | yes | 2 |
| `custody.typedEntry.enabled` | bool | true | yes | yes | 2 |
| `custody.forgottenInPolicy` | BLOCK_OUT_MANUAL_DELIVERY | BLOCK_OUT_MANUAL_DELIVERY | no | no (only value built) | 2 |
| `trip.allowFinishWithLeftovers` | bool | false | no | yes | 2 |
| `walkIn.counterSwap.enabled` | bool | false | no | no (not built) | 2 |
| `dayEnd.enabled` | bool | `RELEASE_INCREMENT >= 3`: true in the Inc 3 build, false before | yes | yes | 3 |
| `cylinders.shopRegistration.enabled` [b1208] | bool: shops add cylinders in the app (`features.addCylinders`); the office always can | true | yes | yes | 3 |
| `places.search.enabled` [launch] | bool: the shop app's place search on the delivery-spot picker (`features.placeSearch`). It uses OpenStreetMap's public Nominatim service, whose policy asks that an app can stop using it without a software update | true | yes | yes | 1 |

`custody.typedEntry.enabled = false` refuses TYPED driver, store and refill scans with 403 `FEATURE_DISABLED` (§9.2 step 4) and makes `features.typedCylinderNumber` false. [b1208] It covers a typed undo too (§9.2), and the shop's typed serials when adding cylinders are not scans, so they stay allowed. QR scans, the office's manual delivery and Find cylinder are not affected.

Deploy-level env, not settings:
- `APP_ENV` (`development`, `test`, `staging`, `training`, `production`) is `PublicAppConfig.environment`. `training` (here and in `GET /payments/topup-info`) is true only for `training`. The apps' environment strips follow `environment`, not `training` (UX_MOBILE §2.2, UX_ADMIN §2.10). [b1208] On any `APP_ENV` but production, with the mock provider, a text reply can be simulated (§11.5).
- `MESSAGING_PROVIDER` (`mock`, or [b1208] `http`, the generic SMS company); [b1208] with `http`: `MESSAGING_HTTP_URL` (https), `MESSAGING_HTTP_HEADERS` (a JSON object, e.g. the API key header), `MESSAGING_HTTP_BODY` (the body template with `{{to}}`, `{{text}}`, `{{from}}`, `{{ref}}`; a `form:` prefix sends it form-encoded; default `{"to":"{{to}}","text":"{{text}}","from":"{{from}}","ref":"{{ref}}"}`), `MESSAGING_HTTP_TO_FORMAT` (`intl` 923001234567, the default, `e164` or `local`), `MESSAGING_HTTP_ID_PATH` (the dot path of the provider's message id in its answer, default `id`), `MESSAGING_SMS_SENDER`; and for text replies `MESSAGING_SMS_TWO_WAY=true` and `MESSAGING_INBOUND_SECRET` (at least 32 characters; unset, the inbound webhook answers 404).
- `PUBLIC_LINK_BASE_URL`, `CONFIRM_LINK_SECRET`.

`GET /app/config` [Inc 1] is **public**, so the update gate can run before sign-in:
```ts
PublicAppConfig = { environment; training: boolean; minVersion: { driver; distributor };
  support: { phone; whatsApp; hours };
  features: { autoAssign; transfers; fuelRefills; accessories; support; clientApp; refills: true;
              scanFlow: boolean /* true from the Inc 2 release */; confirmations; dayEnd; typedCylinderNumber; languageSwitch: false;
              partialDelivery: boolean /* [b1208] true from this release: the visit's "Done delivering" and Undo */;
              addCylinders: boolean /* [b1208] cylinders.shopRegistration.enabled */;
              placeSearch: boolean /* [launch] places.search.enabled */ };
  topup: { minPaisa; maxPaisa; quickAmountsPaisa; checkingHours }; wallet: { lowBalancePaisa; capPaisa };
  orders: { maxCylindersPerOrder; deliveryStartedAt }; refill: { maxCylinders }; day: { timezone; cutoffLocalTime };
  links: { updateUrl: string | null } }
```
- **426 gate:** a global interceptor compares the app's version with `app.minVersion.<variant>` and returns 426 `APP_UPDATE_REQUIRED` when it is lower. The variant is `X-App-Variant` when it is `driver` or `distributor`; with no (or an unknown) header, the signed-in role decides (DRIVER → driver, DISTRIBUTOR → distributor). `admin-web`, other roles and anonymous calls without the header are never gated. A missing or unreadable `X-App-Version` counts as "0.1.0". A call with neither `X-App-Variant` nor `X-App-Version` is the installed 0.1.0 JS: its 426 is `APP_RESTART_TO_UPDATE` ("Delete this app and install Smart Fleet Shop or Driver from smartfleetpk.com/app.": its screens show the message; over-the-air updates are off from the 1.0.0 APKs, so the new APK from the download page is the only way on); later builds get `APP_UPDATE_REQUIRED`. The phone apps send their JS release (0.1.1 for the Inc 2/3 screens over the air on the 0.1.0 APK, apps/mobile/src/api/release.ts), never the APK's 0.1.0, so `app.minVersion.* = 0.1.1` stops the installed 0.1.0 JS (no headers) and any JS that sent the native 0.1.0, and lets the new JS through; the phone's own update gate (UX_MOBILE §3.6) compares the same value. The gate also gives the 0.1.0 JS `APP_RESTART_TO_UPDATE` on a route marked `NewAppOnly` (`POST /filling-orders`), and in place of `TRIP_VAN_NOT_EMPTY` on its Finish (`PATCH /trips/:id/status`, Appendix A), whatever the minimum (review23 contract-compat-01, contract-compat-02). Versions compare as three numbers (0.10.0 > 0.9.3); a `-pre` or `+build` suffix is ignored. `GET /app/config`, `GET /health` and `GET /health/live` are exempt. The gate also records the app of every signed-in shop or driver call it sees, refused or not, with the version it read (§1.2).
- [launch] **Tokens:** a DISTRIBUTOR or DRIVER signs in, refreshes or changes the password only with a readable `X-App-Version` at or above `app.minVersion.<its app>` (§7.1, sign-in gate). Without one the answer is 426 `APP_RESTART_TO_UPDATE` whatever the minimum, so the old pilot apps (no `X-App-*` headers) never get a session on this server.
- [launch] The shop app reads a missing `placeSearch` (an older server) as true: the search was always there.
- [b1208] Both apps read a missing `partialDelivery` or `addCylinders` (an older server) as false, so a new app against an old server hides "Done delivering", Undo and Add cylinders. No other flag was added: the driver's "Customer's OK" step keys on `features.confirmations` and on the visit finish answering `confirm`.
- Raise the minimum only once the release it names is published over the air (§8.5 step 10): a phone still on older JS is then told on every call to restart, and the restart applies the update. The office's Drivers and Distributors lists show which phones have it ("App: up to date") and which still don't ("App: needs update"), so nobody opens Help on each phone; Help still shows "App version 0.1.1 · update <id>" on the phone itself. The apps update over the air; `runtimeVersion` follows `appVersion` (apps/mobile/app.config.ts:25), so a minimum above the published JS release would need a new APK.

---

## 7. Increment 1 endpoints [Inc 1]

Shared response shapes, in shared-types (`Paisa` = digit string):
```ts
OrderDto = { id; orderNo; shortCode: 'AG-0142'; status: OrderStatus; stage: OrderStage;
  client: { id; name; phone; secondPhone?: string | null /* [b1208] */ }; lines: { id; cylinderTypeId; sizeLabel: '11.8 kg'; fullCount; expectedReturnCount }[];
  deliveryAddressLabel; destination: { lat; lng }; destZone: { id; name };
  fee: { totalPaisa; status: OrderFeeStatus };       // one delivery cost per order (ADR-08); no per-size parts
  cancel: { allowed: boolean; refundPaisa: Paisa; noRefundReason: 'DELIVERY_STARTED' | null };
  originStore: { id; name; address } | null;
  trip: { id; status; driver: { id; name; phone }; vehicle: { plateNo } } | null;
  createdAt; assignedAt; loadStartedAt; onTheWayAt; deliveredAt; deliveryMethod; cancelledAt; cancelReasonCode; failedAt; failureReasonCode; failureNote;
  deliveryFeePaisa; paymentStatus;                    // legacy mirror for installed apps
  allowedActions: ('CANCEL'|'ASSIGN'|'REASSIGN'|'MARK_FAILED'|'MANUAL_DELIVERY'|'TRACK')[];
  distributor?: { id; businessName; code } }          // office only
WalletSummary = { balancePaisa; pendingTopupPaisa; pendingTopupCount; lowBalance: boolean /* balancePaisa < wallet.lowBalancePaisa: strictly below; 0 never warns */; capPaisa: Paisa | null }
StatementItem = { id; at; kind: StatementKind; amountPaisa /* signed */; balanceAfterPaisa;
  subject: { type: 'ORDER' | 'TOPUP' | 'REFILL'; id; shortCode; clientName: string | null /* ORDER: the customer's name; else null */;
             bankReference?: string | null /* TOPUP, office view only: as the office typed it */ } | null; reasonCode: string | null;
  note?: string; by?: { name } }                      // note and by: office view only
PaymentDto = { id; requestNo; shortCode: 'AG-T031'; amountPaisa; creditedPaisa: Paisa | null; status: PaymentStatus;
  stage: 'BEING_CHECKED' | 'ADDED' | 'NOT_ADDED'; payerName; payerChannel; transactionId; proofUrl /* signed 1 h */;
  createdAt; reviewedAt; rejectReasonCode; rejectNote; allowedActions: ('APPROVE'|'REJECT'|'ADD_PROOF')[];
  hasProof: boolean; needsProof: boolean;               // [b1208] §1.4, §7.9
  distributor?: { id; businessName; code }; bankReference?; bankAmountPaisa?; bankReceivedAt?; reviewedBy?: { id; name } } // ? = office only
```
[b1208] The shared types declare every field the batch added as optional (`?`), so the apps still type-check against an older server; this server always sends them: `OrderDto.client.secondPhone`, `visitResult` (§11.2), `PaymentDto.hasProof`, `needsProof`. Inc 2 and Inc 3 add `confirmation`, `load` and `visit` (§9.12, §9.13).

Also in shared-types:
- `SafeUserDto` (alias `MeDto`): what `GET /users/me`, `PATCH /users/me`, `GET /users` and `GET /users/:id` send. That is explicit fields, `hasPassword`, ISO dates, and `distributorProfile` / `driverProfile` (null for other roles).
- `TripViewDto` with `TripStopDto`, `TripOrderDto` and `TripOrderLineDto`: what `GET /trips/mine` and `GET /trips/:id` send (§7.7). Stop `location` is `{ lat, lng }`; the legacy `coordinates` array is still sent for installed apps, and new code doesn't read it.

The apps type these routes with them and never redefine them (README rule 2).

### 7.1 App and auth
- **`GET /app/config`** (public): `PublicAppConfig` (§6).
- **`POST /auth/login`** (public) `{ phone, password }` returns `{ accessToken, refreshToken, expiresIn, role }` (unchanged). `expiresIn` is the access token's lifetime in seconds: env `JWT_ACCESS_TTL`, default 43200 (12 hours). A refresh token lasts `JWT_REFRESH_TTL`, default 2592000 (30 days), and is replaced on every refresh. On the server a session ends only by expiry, a `tv` bump (§3.3) or a locked role.
  - The phone is normalised with `normalizePkPhone`.
  - Checks, in this order; the first that fails answers: (1) 429 `RATE_LIMITED` (§3.6); (2) 400 `VALIDATION_FAILED` (phone 1–32 characters, password 1–128); (3) 401 `AUTH_INVALID_CREDENTIALS`: the phone isn't a Pakistani mobile, no user has it, the user has no password, or the password is wrong (with no user a dummy hash is still verified, so timing reveals nothing); (4) 403 `AUTH_ROLE_LOCKED`: the role is in `auth.lockedRoles`; (5) 403 `AUTH_ACCOUNT_NOT_ACTIVE`: the user is PENDING or SUSPENDED, or is a DISTRIBUTOR or DRIVER without its `distributors` or `drivers` row (legacy data that no query could be scoped to, §3.2); (6) 403 `AUTH_WRONG_APP` `{role, app}` (the app check below); (7) [launch] 426 `APP_RESTART_TO_UPDATE` (the sign-in gate below). So nothing about an account shows without its password, and a locked role wins over a wrong app. A sign-in whose `X-App-Variant` names a phone app below its minimum is answered by the update gate (§6) right after (1): 426 `APP_UPDATE_REQUIRED`, before the body is read.
  - Tokens carry the claims `sub`, `role`, `distributorId`, `driverId` and `tv`. A DISTRIBUTOR token always carries `distributorId`, and a DRIVER token `driverId`.
  - **App check:** each role has one app: DISTRIBUTOR → `distributor`, DRIVER → `driver`, every other role → `admin-web` (the website's own gate then admits only SUPER_ADMIN). A sign-in whose `X-App-Variant` names another app gets 403 `AUTH_WRONG_APP` `{role, app}` (`app` from `APP_DISPLAY_NAME`) and no tokens. With no `X-App-Variant`, or a value other than these three, there is no app check: installed 0.1.0 apps send none. The apps and the website show the refusal under the sign-in form; their wrong-app pages are only a fallback for a saved session.
  - **Sign-in gate** [launch]: a DISTRIBUTOR or DRIVER gets tokens only when the sign-in carries a readable `X-App-Version` (x.y.z) at or above `app.minVersion.<its app>` (§6). A missing or unreadable one is refused whatever the minimum: it is the old pilot app (no `X-App-*` headers, which shows the message as it is) or a client we don't know. The answer is 426 `APP_RESTART_TO_UPDATE` ("Delete this app and install Smart Fleet Shop or Driver from smartfleetpk.com/app.") and no tokens; nothing is written. The 1.0.0 apps send their variant and version on every call, the sign-in included. Office roles are never asked: the website sends no version.
- **`POST /auth/refresh`** `{ refreshToken }` rotates the token, with reuse detection unchanged (auth.service.ts:177-211). A malformed, forged, expired, unknown or already-used refresh token gives 401 `AUTH_REFRESH_INVALID` (a reused one also revokes every live refresh token of that user). A valid one whose user isn't ACTIVE, whose role is locked, whose `tv` differs from `users.token_version`, or who is a DISTRIBUTOR or DRIVER without its `distributors` or `drivers` row gives 401 `AUTH_SESSION_REVOKED`, and that token is revoked. The apps treat any 401 from refresh as signed out. [launch] The sign-in gate applies too, with the token's role: a valid, unused token of a DISTRIBUTOR or DRIVER sent without a current `X-App-Version` gets 426 `APP_RESTART_TO_UPDATE` before the rotation, so the token stays unused (as it does when the update gate answers 426 `APP_UPDATE_REQUIRED` to an app below its minimum).
- **`POST /auth/change-password`** `{ currentPassword, newPassword (≥ 8) }` bumps `tv` and returns new tokens. A wrong `currentPassword` gives 400 `VALIDATION_FAILED` (field `currentPassword`, code `INVALID_VALUE`), never a 401, because the apps sign out on a 401. [launch] It issues tokens, so the sign-in gate applies first: a DISTRIBUTOR or DRIVER without a current `X-App-Version` gets 426 `APP_RESTART_TO_UPDATE` and nothing changes.
- **`POST /auth/otp/send` and `/auth/otp/verify`** always return 403 `AUTH_OTP_DISABLED` in the pilot: no code is sent and no user is ever created (today auth.service.ts:87-96 does). Code sign-in isn't built; `auth.otpLogin.enabled` is reserved. If it is built later, codes sign in only existing DISTRIBUTOR and DRIVER accounts: send answers 200 `{ ok: true }` for any well-formed phone and texts a code only when such a user exists, and verify applies the sign-in checks (3)–(6) above.

### 7.2 Safety table for existing routes
"Office" = SUPER_ADMIN; "exact" = no super-admin bypass. Every ownership miss returns 404 with the code §3.2 names.

| Route | Inc 1 rule | Today |
|---|---|---|
| `GET /auth/me`, `GET /users/me` | secrets stripped | users.service.ts:11-15 strips only the hash |
| `PATCH /users/me` | Any signed-in role. `name` (1–80) and `email` (blank or null clears it; an email used by another account gives 409 `CONFLICT_DUPLICATE`) only. A body that contains `phone`, `cnic` or `businessName` at all, even unchanged, is refused whole with 403 `USER_FIELD_OFFICE_ONLY` and nothing changes; other unknown keys are ignored. 200 with the safe profile. A driver's name can also change through `PATCH /drivers/:id/profile`. | any field |
| `GET /users`, `GET /users/:id` | office | ADMIN, DISPATCHER |
| `PATCH /users/:id/status`, `/role` | office; `{ value, reason }`. Not self; can't set SUPER_ADMIN; can't remove the last active SUPER_ADMIN (when the target is a SUPER_ADMIN, the transaction first locks every ACTIVE SUPER_ADMIN row with `SELECT … FOR UPDATE`, ordered by id, and re-reads the caller from the database: a caller no longer ACTIVE gets 401 `AUTH_SESSION_REVOKED`, then a change that would leave none gives 409 `USER_LAST_SUPER_ADMIN`; two super admins suspending each other at once end with one 200 and one 401); the role must match the profile, and a DISTRIBUTOR or DRIVER user without its `distributors` or `drivers` row can't be made ACTIVE (403 `PERMISSION_DENIED`). Bumps `tv`. Audited. For a DISTRIBUTOR user, `distributors.status` changes with `users.status` in the same transaction. | ADMIN could promote itself (users.controller.ts:36-46) |
| `POST /users/:id/password` | office. Body `{ password (8–128, not trimmed) }`, typed by the super admin. Targets: DISTRIBUTOR and DRIVER users that have their `distributors` or `drivers` row, whatever their status; the caller's own account gives 403 `USER_SELF_CHANGE_NOT_ALLOWED` (use `POST /auth/change-password`), any other target (another super admin, a CLIENT, a staff role, a DISTRIBUTOR or DRIVER without its row) 403 `PERMISSION_DENIED`, an unknown id 404 `NOT_FOUND`. Hashes it, bumps the target's `tv` (its sessions end within 60 seconds) and answers 200 `{ ok: true }`. Audit `user.password_reset`, never with the password or its hash. | |
| `GET /drivers` | office, safe fields: `DriverOfficeDto`, with `cnicMasked` and the last position the app reported, `currentLocation: { lat, lng } \| null` and `currentLocationUpdatedAt` (the office map and the live-tracking dialog), and `app: { status, version, seenAt }`, the driver app the driver last used against `app.minVersion.driver` (§1.4 `AppStatus`; the office's views only). [b1208, uploads F1] `profilePictureUrl` is signed again on every read (an `uploads/…` link, for an hour), so a driver's photo never stops showing; the same holds for `GET /users/me`, `/users` and `/users/:id`. [b1208 review] SEC-1: only a picture upload (`stored_files` purpose OTHER) by that user or by the office is signed (`FilesService.signStoredPhotos`); any other `uploads/…` key reads `null`, rows stored before included; a link outside the bucket is answered as it is | |
| `GET /drivers/:id` | office, or the driver reading themselves | no roles (drivers.controller.ts:16-19) |
| `POST /drivers` | office. Body `{ name (1–80), phone, licenceNo (1–40), email?, cnic?, profilePictureUrl? (≤ 500) }`. The phone is normalised (else 400 `VALIDATION_FAILED`, field `phone`, code `INVALID_PHONE`) and must not belong to any user (409 `USER_PHONE_IN_USE` `{existingRole}`; never an upsert); a licence number already used gives 409 `CONFLICT_DUPLICATE`; the CNIC as in §7.3 rule 4. Creates an ACTIVE DRIVER user with no password (the office sets one with `POST /users/:id/password`) and an AVAILABLE driver. 201 with the office driver view. Audit `driver.create`. | |
| `PATCH /drivers/:id/location`, `/online` | DRIVER exact; `:id` must be the token's `driverId`. [launch] A stored `/location` is also relayed to the office's live map as the socket's `driver:location`, and its answer's `share` says whether the driver is still on the road (§7.14) | any driver id |
| `PATCH /drivers/:id/profile` | office: `{ name?, email?, cnic?, licenceNo?, profilePictureUrl? }` (absent leaves a field unchanged; null clears email, cnic or the photo; a blank `cnic` leaves the CNIC unchanged, because forms pre-filled from a response, which never carries the CNIC, send ""; setting or clearing a CNIC also empties the legacy plain `users.cnic`). A driver on themselves: `name` and `profilePictureUrl` only; any other field gives 403 `USER_FIELD_OFFICE_ONLY` and nothing changes; another driver's id gives 404 `NOT_FOUND`. 200 with the driver. Audit `driver.update` `{name, before, after}`. [b1208] Photos are compared by their stored `uploads/…` key, so saving an unchanged photo (now a freshly signed link) is no change. [b1208 review] SEC-1: a driver's own new photo must be his own picture upload (`assertUsableUrl`, purpose OTHER, uploaded by him), else 404 `FILE_NOT_FOUND` and nothing changes (no write, no audit); null (removing it) is allowed; the office's writes are unchanged. | any field |
| `PATCH /drivers/:id/vehicle`, `/availability`; `DELETE /drivers/:id`; `PATCH /drivers/:id/reactivate` | office. `DELETE /drivers/:id` `{ reason (5–300) }` archives: `users.status` SUSPENDED, the van released, `isOnline` false, `tv` bumped; sign-in then gives 403 `AUTH_ACCOUNT_NOT_ACTIVE` and assignment `ASSIGN_DRIVER_NOT_AVAILABLE`. `PATCH /drivers/:id/reactivate` `{ reason (5–300) }` sets `users.status` ACTIVE; the van isn't given back. Both answer 200, a repeat 200 with `X-Already-Applied`. Audits `driver.archive*` and `driver.reactivate*`; vehicle and availability changes are audited `driver.update` | |
| `/vehicles/*` | office; `currentDriver.user` stripped | |
| `GET /zones/city/:cityId`, `GET /zones/locate` | office, DISTRIBUTOR. The lookup is deterministic; the office may pass `?includeArchived=true`. `GET /zones/city/:cityId` answers `ZoneListRow[]` in name order, the legacy snake_case shape `{ id, city_id, name, centroid, polygon, is_active }`: `polygon` is the zone outline as a GeoJSON MultiPolygon and `centroid` a GeoJSON Point (`[lng, lat]` positions), so the website maps draw each outline and fit to the zones. | any user |
| `POST`, `PATCH`, `DELETE /zones`, `PATCH /zones/:id/reactivate` | office. `POST /zones` `{ cityId, name (2–60), polygonGeoJson: MultiPolygon }` → 201 `{ id }`; `PATCH /zones/:id` `{ name?, polygonGeoJson? }` → 200 `{ ok: true }` (`isActive` is ignored); `DELETE` (archive) and `reactivate` → 200 `{ ok: true }`, a repeat 200 with `X-Already-Applied`. A non-empty valid MultiPolygon (`ST_IsValid`, area > 0) is required, else `ZONE_INVALID_SHAPE`; an unknown `cityId` is 404 `NOT_FOUND` `{field: 'cityId'}`. Overlaps aren't checked here (the lookup rule decides; the setup file refuses them). Each change is audited in the same transaction: `zone.create`, `zone.update`, `zone.archive`, `zone.reactivate`, with `{ name, isActive, areaKm2 }` before and after. Archiving takes the zone out of every lookup at once: pins inside it are quoted as the next active zone covering them, else `PRICING_ZONE_NOT_COVERED` (saved addresses there show `OUTSIDE`, and adding customers there is refused). The distributors' price rows for it are kept (left out of coverage; `PUT` gives `ZONE_ARCHIVED`; `DELETE` still works) and apply again on reactivation. A store inside it is untouched: trips still start there, and its zone is recomputed only when the store is edited. Placed orders keep their cost and destination zone. | |
| `GET /stores` | office | any user |
| `POST`, `PATCH /stores` | office. `zoneId` comes from the location, else 422 `STORE_OUTSIDE_ZONES`. | picked by hand |
| `DELETE /stores/:id` | office; a distributor's store gives 409 `STORE_IN_USE` | |
| `GET /cities`, `GET /cylinder-types` | signed in | |
| `POST /cities`, `POST /cylinder-types` | office | |
| `GET /cylinders/by-qr/:qr` | office, the owning distributor. The exact old QR value only. [b1208] Legacy (no screen calls it): it answers the whole row, so it now also carries `serialNorm`, `makerId`, `testDate` and `tareKg` | any user |
| `GET /cylinders` | office. [b1208] Legacy bare array; its rows carry the new columns too | |
| `GET /cylinder-makers` [b1208] | office, DISTRIBUTOR, DRIVER; `includeArchived=true` is the office's only (§11.8) | |
| `POST /cylinder-makers`, `PATCH /cylinder-makers/:id` [b1208] | office exact (§11.8) | |
| `POST /cylinders/register`, `PATCH /cylinders/:id/stamps` [b1208] | the owning DISTRIBUTOR, while `cylinders.shopRegistration.enabled` (403 `FEATURE_DISABLED`, `X-Feature-Disabled: addCylinders`), or the office; DRIVER 403 (§11.8) | |
| `GET /admin/cylinders` [b1208] | office exact (§11.8) | |
| `POST /orders/:id/confirmation/send`, `…/no-answer`, `…/recipients` [b1208] | the who-may-call matrix of §9.7 | |
| `POST /webhooks/messaging/:provider/inbound` [b1208] | public, with a shared secret; 404 unless configured (§11.5) | |
| `POST /admin/messaging/sms-replies/simulate` [b1208] | office exact; 403 `FEATURE_DISABLED` unless the mock provider runs on a server that isn't production (§11.5) | |
| `GET /clients/:id/contacts` [b1208] | the owning DISTRIBUTOR; the office reads (§9.4) | |
| `DELETE /clients/:id/contacts/:contactId` [b1208] | the owning DISTRIBUTOR, exact (§9.4) | |
| `POST /payments/:id/proof` [b1208] | DISTRIBUTOR exact, its own request (§7.9) | |
| `POST /cylinders/bulk-register` | office. Body `{ distributorId, cylinderTypeId, quantity (1–500) \| serials (1–500 distinct values, 3–128 characters each; serial and QR value), state?: 'FULL' \| 'EMPTY' (default FULL), initialCustodyType?: 'STORE', initialCustodyId? }`, with exactly one of `quantity` or `serials`. The first holder is always the distributor's home store: a van (`initialCustodyType`) or another store (`initialCustodyId`) gives 400 `VALIDATION_FAILED` (field code NOT_ALLOWED) and nothing is created. `quantity` codes are generated `<typeCode>-<8 hex>`, as today. 201 with the created cylinders. Errors: 404 `NOT_FOUND` `{field}` (unknown distributor or size), 409 `DISTRIBUTOR_NO_STORE`, 409 `CONFLICT_DUPLICATE` for a serial already used (nothing is created). Audit `cylinders.bulk_register` `{cylinderTypeId, count, state}`. [b1208] **Legacy:** test data and the setup file's count form only; the website no longer calls it (Add cylinders uses `POST /cylinders/register`, §11.8). It still makes old-label cylinders (`qr_code` = serial, the next `short_no`) and re-reads them by their QR values, because serials are no longer unique. | any holder (cylinders.service.ts:76-88) |
| `GET /custody/cylinders/:id/history` | office, the owning distributor (a DRIVER gets 403 `PERMISSION_DENIED`, §3.2) | any user |
| `/inventory/*` | unchanged roles | |
| `/transfers/*`, `/accessories/*`, `/support/*`, `/client-portal/*` | switched off (§3.4) | transfers are a second scan path; support is open to all |
| `/fuel-refills/*` | `features.fuelRefills` (off) gates only the driver's own routes: `POST /fuel-refills` gives 403 `FEATURE_DISABLED` and `GET /fuel-refills/mine` gives `[]`, both with `X-Feature-Disabled: fuelRefills`. Switched on, they work as today for DRIVER (exact), with today's body `{ vehicleId, litres, costPaisa, odometerKm, fuelStation?, notes? }` and the driver taken from the token (a body `driverId` is ignored). `GET /fuel-refills`, `/vehicle/:id` and `/driver/:id` are office only, with safe selects, and answer whatever the switch. The pilot driver app has no fuel-log screen. | no roles (fuel-refills.controller.ts:26-29, :37-40); `driver.user` included (:57, :77) |
| `GET /pricing/city/:cityId`, `POST /pricing/rules` | office; legacy and frozen: both keep today's shapes and still read and write `pricing_rules`, but no quote, order or fee reads that table; no screen calls them; the table is dropped after the pilot | GET open to all |
| `POST /dispatch/manual` | 403 `DISPATCH_AUTO_OFF` while off. The processor does nothing; `OrdersService.create` stops enqueueing (orders.service.ts:73). | |
| `POST /payments/webhook/:provider` | 410 `PAYMENT_WEBHOOK_DISABLED`. It never changes a payment. | forgeable credit |
| `/filling-stations` | GET signed in; writes office. `pricePerCylinderPaisa` is returned as 0 and ignored on write. | |
| `POST /reconciliations` | DRIVER; unchanged (retired in Inc 3) | |
| `/returns/*` | unchanged roles | |
| `/alerts`, `/alert-rules` | office exact (Inc 2 adds `GET /alerts/mine` for distributors, §9.6). Creating a `DISTRIBUTOR_CREDIT_OVER` rule, or setting one active, gives `VALIDATION_FAILED`, because balances can't go negative; existing ones are deactivated by inc1a (DATA_MODEL §3.4 backfill 12), and the evaluator never runs that kind. | |
| `POST /push-tokens` | signed in. `{ token (1–200), platform? }` upserts by token; a token held by another user moves to the caller (one phone, one signed-in user). 200 `{ ok: true }`. | |
| `DELETE /push-tokens` | signed in. `{ token }` deletes the row only when it is the caller's; always 200 `{ removed }` (0 or 1), so someone else's or an unknown token is left alone and nothing is revealed. | deletes anyone's |
| `GET /health`, `GET /health/live` | public, exempt from the 426 gate. `/health/live`: 200 `{ status: "ok" }` while the process runs (deploy health checks use it). `/health`: `SELECT 1` with a 2-second timeout; 200 `{ status: "ok", environment, version, uptimeSeconds, checks: { database: { ok: true, latencyMs } } }`, or 503 with the same shape, `status: "degraded"` and `database.ok: false`. `version` is the deployed commit: `GIT_COMMIT_SHA` (deploy.sh bakes it into the image), else `RAILWAY_GIT_COMMIT_SHA`, else the package version, else `dev`. deploy.sh and promote-prod wait until it reports the commit they deployed. No error text, connection detail or NODE_ENV ever appears; this 503 body is not the §2.1 envelope. | returns the raw database error text and NODE_ENV |

### 7.3 Distributors and their one store (office unless noted)
- **`POST /distributors`** (Idempotency-Key)
  - Body: `{ phone, name, businessName, code?, cnic?, email?, store: { name, address, lat, lng } }`.
  - Rules:
    1. The phone is normalised (else 400 `VALIDATION_FAILED`, field `phone`, code `INVALID_PHONE`) and must not belong to any user (409 `USER_PHONE_IN_USE` `{existingRole}`). Today distributors.service.ts:53-64 silently changes a role by upsert.
    2. `code` must match `^[A-Z][A-Z0-9]{1,5}$` (`DISTRIBUTOR_CODE_INVALID`) and be unique (`DISTRIBUTOR_CODE_IN_USE`). The default is the business initials, plus a digit if taken. [b1208] A code may also never equal a cylinder maker's short name, active or archived (409 `DISTRIBUTOR_CODE_IN_USE {code}`, the same words), and the default skips such names: a label like "FAS 240225" must never read like a shop's number. Checked again under the advisory lock that maker creation takes (`pg_advisory_xact_lock(hashtext('b1208:shop-and-maker-codes'))`), so a shop and a maker made at the same moment can't both take one name (§11.8).
    3. An active zone must cover the store point (`STORE_OUTSIDE_ZONES`); `zoneId` is derived from it.
    4. The CNIC is first reduced to its 13 digits (spaces and dashes removed; anything else gives 400 `VALIDATION_FAILED` on `cnic`, code `INVALID_CNIC`). It is stored encrypted (`ENCRYPTION_KEY`) plus a blind index, HMAC-SHA256 of the 13 digits with `BLIND_INDEX_KEY`, and is unique across users (409 `USER_CNIC_IN_USE`), so "35202-7654321-3" and "3520276543213" are the same CNIC. The duplicate check runs on the server, not in the browser. The legacy plain `users.cnic` column is never written.
    5. One transaction creates the user (PENDING, DISTRIBUTOR), the store (raw INSERT) and the distributor (`homeStoreId`, `code`; counters default to 1). Audit `distributor.create`.
  - Response 201: `DistributorDto`. A retry with the same Idempotency-Key (stored as `distributors.client_request_id`) answers 200 with `Idempotent-Replay: true` and the first distributor, before rule 1 runs (§4.2).
- **`GET /distributors`** and **`GET /distributors/:id`**:
  ```ts
  DistributorDto = { id; userId /* the sign-in user, for POST /users/:id/password */; code; businessName; status; contact: { name; phone; email };
    store: { id; name; address; lat; lng; zone: { id; name } };
    wallet: { balancePaisa }; prices: { priced; total }; appPasswordSet: boolean;
    readiness: { storeSet; pricesComplete; appPasswordSet }; codeLocked: boolean; cnicMasked: string | null /* office only */;
    app: { status: 'UP_TO_DATE' | 'NEEDS_UPDATE' | 'NOT_SEEN'; version: string | null; seenAt: string | null } /* office only, §1.4 AppStatus */ }
  ```
- **`PATCH /distributors/:id`** `{ businessName?, name?, email?, phone? }`. A phone change is normalised (`INVALID_PHONE` as in rule 1) and unique, and bumps `tv`. Audited with before and after.
- **`PATCH /distributors/:id/store`** `{ name?, address?, lat?, lng? }`. The zone is recomputed (`STORE_OUTSIDE_ZONES`). Audited.
- **`PATCH /distributors/:id/code`** `{ code }`. Allowed only before the distributor's first order (`DISTRIBUTOR_CODE_LOCKED`). [b1208] A maker's short name is refused as in rule 2, under the same advisory lock, taken before the distributor row.
- **`PATCH /distributors/:id/approve`** activates from PENDING (body optional) or reactivates from SUSPENDED (body `{ reason (5–300) }` required, else 400 `VALIDATION_FAILED` on `reason`). `distributors.status` and `users.status` become ACTIVE in one transaction, with the audit row `distributor.activate` (diff `{ from }`, plus the reason). It answers 200 with `DistributorDto`, or 200 with `X-Already-Applied` and no audit row when the distributor is already ACTIVE. The website's "Activate distributor" and "Reactivate…" both use it.
- **`PATCH /distributors/:id/suspend`** `{ reason (5–300) }` sets `distributors.status` and `users.status` to SUSPENDED and bumps the user's `tv` in one transaction, with the audit row `distributor.suspend`: the shop is signed out within 60 seconds (401 `AUTH_SESSION_REVOKED`) and a new sign-in gets 403 `AUTH_ACCOUNT_NOT_ACTIVE`. Orders already placed continue and the balance is unchanged; `DISTRIBUTOR_NOT_ACTIVE` still guards placing orders, top-up requests and refills. A repeat answers 200 with `X-Already-Applied` and writes no audit row. A distributor's two status columns always change together, whichever route changes them.
- **`GET /distributors/me`** (DISTRIBUTOR exact): own `DistributorDto` without readiness, `cnicMasked` or `app`.
- **`GET /distributor/home`** (DISTRIBUTOR exact): one round trip for the home screen. `orders.active` = the size of the `active` tab (§7.6); `onTheWay` = orders at stage ON_THE_WAY; `deliveredToday` = DELIVERED with `deliveredAt` in the current business day.
  ```
  { distributor: { businessName, code, status, storeSet }, wallet: WalletSummary,
    orders: { active, onTheWay, deliveredToday } }
  ```
- **`GET /distributor/drivers`** (DISTRIBUTOR exact) [launch]: the drivers with this shop's work now (its orders from the office's assignment, its refills on the road), for the shop app's "Your drivers" (UX_MOBILE S23); the shop's order card follows the same rule (§7.6). One read of the token's distributor, computed on every request: no input, nothing stored, written or audited (ADR-29).
  ```
  DistributorDriversDto = { store: { lat, lng } /* the shop's store, for the map's pin */,
    drivers: [{ id, name, phone /* E.164, for Call */,
      position: { lat, lng, ageSeconds } | null,
      orders: [{ id, shortCode /* AG-0142 */, customerName, stage /* DRIVER_ASSIGNED | LOADING | ON_THE_WAY */, distanceM: number | null }],
      refills: [{ id, shortCode /* AG-R007 */, stage /* PICKED_UP | AT_STATION | COMING_BACK */, distanceM: number | null }] }] }
  ```
  - **Who:** a driver is listed while they have this shop's work, with only this shop's orders and refills (one entry per driver, at least one row each; another shop's orders, refills, customers and store never appear in the answer, even when the same driver serves both; where their dot may still be, see Position):
    - an order of this shop from the office's assignment (the owner, 2026-12-12; before, from "Done loading"): ASSIGNED or IN_TRANSIT on a PLANNED or IN_PROGRESS trip of that driver (stage DRIVER_ASSIGNED, LOADING or ON_THE_WAY), until it is delivered, not delivered or cancelled, moved to another driver (assign-driver stamps `assigned_at` anew) or sent back to "needs driver" (the office's abort clears `trip_id` and `assigned_at`), and 12 hours at most after the later of `assigned_at` and leaving the store (`on_the_way_at` once the trip's store stop is done, "Done loading"; until it leaves, the assignment alone), so an order assigned the evening before and sent out in the morning is listed again for 12 hours once it leaves (a trip nobody finished must not let a shop watch a driver overnight);
    - a refill of this shop from "Leave store": EMPTIES_PICKED, AT_STATION or FILLED with no cylinder received back (the refills the background sharing counts, §7.14), until the store's first receive, 12 hours after its first pickup at most, and 2 hours after its last fill (the refill ends only at the shop's own receive scan).

    Never listed: orders waiting for a driver (PENDING, CONFIRMED, or sent back by the office's abort); refills before "Leave store" or back at the store; anything finished. The window starts at the office's assignment (the owner, 2026-12-12, ADR-29; before, at "Done loading"): the owner accepts that a shop could place an order, watch its driver while it waits, and cancel it for a full refund (ADR-07); the cancel ends the listing at once (SEC-031, REV-SEC-02). An order put on the way by the 0.1.0 driver app's IN_TRANSIT tap with nothing loaded stays listed (it was listed from the assignment); only its stage changes: the tap leaves the store stop open, so its `on_the_way_at` doesn't count as leaving the store and never starts the 12 hours again. Drivers by name, then id; a driver's orders by `onTheWayAt` (orders not yet on the way last), then number; their refills by first pickup, then number. `drivers: []` when nobody is listed.
  - **Position:** sent only when, read in the same statement as the list, (1) their phone reported it in the last 3 minutes (`current_location_updated_at`, the launch C-S3 rule); (2) at or after the start of this shop's work for them (an order's assignment, `assigned_at`; a refill's first pickup), so never a report from before the office gave them the order; (3) they are doing no other distributor's work, however long it has been going on: no trip of theirs IN_PROGRESS with another distributor's order still ASSIGNED or IN_TRANSIT, and no other distributor's refill of theirs picked up (ASSIGNED to FILLED) with no cylinder received back; and (4) [launch review] it was reported at least 2 minutes after their last work for another distributor ended (an order on one of their trips delivered, not delivered or cancelled; a cylinder of that distributor's refill received back in its store), so neither a report from that work nor their first ones after it (still at that customer's door, or unloading at that store) ever show. Otherwise `position` and every `distanceM` are `null` and they stay listed with this shop's rows (the app says "No location right now", the same words as a phone gone quiet, so the shop learns neither where they went nor for whom). So a driver given this shop's order while still on another distributor's open order (that trip IN_PROGRESS) is listed at once, with no position until 2 minutes after that order ends. The hiding starts at their first tap or scan for the other distributor (its trip's "Start trip", first arrive or first load; its refill's first pickup), not when the office gives them that work: hiding them from then would blank this shop's map for as long as the other work merely waits for them. So on the way to that distributor's store, and there until that first tap or scan, their dot may still show, and so may their drive back to its store with its empties after its last delivery (a store is a public place, and nothing in the answer says whose). Before a trip starts (its first arrive, first load scan or "Start trip") the driver app shares its position only while it is on screen (§7.14; UX_MOBILE §7.2, Live location), so a driver whose order is still at DRIVER_ASSIGNED often shows "No location right now". The position is rounded to 4 decimals (about 11 m) and `ageSeconds` is measured on the database clock; no time of day, no history, nothing else about the driver (no van, zone, duty or availability). `distanceM`: metres from their position to the order's delivery spot, or for a refill to the shop's store, rounded to 100.
  - **Answers:** 200 `DistributorDriversDto`. 401 `AUTH_TOKEN_INVALID` or `AUTH_SESSION_REVOKED`; 403 `PERMISSION_DENIED` for every other role (the office has its live map of every driver: `GET /drivers` and the `/drivers` socket) and for a shop token without its distributor (§3.2); 426 from the update gate (§6); 404 `NOT_FOUND` only if the distributor row is gone. No input, so no 400. No rate limit, like every GET read (§3.6). [launch review] `Cache-Control: no-store`, so the phone's HTTP cache never writes the answer (names, phones, positions) to its disk. The shop app asks every 20 s on "Your drivers" (and each time it opens) and every 30 s on Home while something is under way, only while the screen is in front (UX_MOBILE S23).

### 7.4 Customers (DISTRIBUTOR exact; the office reads with `?distributorId=`)
- **`POST /clients`** (Idempotency-Key). **BREAKING:** the phone must be valid and is stored normalised.
  - Body: `{ name (1–80), phone, secondPhone? [b1208], address?: { label (1–60), lat, lng }, area?, notes? (≤ 200) }`. The legacy fields `creditLimitRs`, `priority` and `city` are ignored.
  - Rules:
    1. `normalizePkPhone`, else 400 `CLIENT_PHONE_INVALID`. [b1208] Then `secondPhone` (blank = none): not a Pakistani mobile → 400 `VALIDATION_FAILED` on `secondPhone` (`INVALID_PHONE`); equal to the main number → 400 on `secondPhone` (`SAME_AS_MAIN`, "Use a number different from the main one."); a staff login's number → 409 `CLIENT_PHONE_IS_STAFF {field: 'secondPhone'}`. The second number is not unique across customers. The main number is never checked against staff logins here (only sends are, §11.7).
    2. Unique within the distributor (409 `CLIENT_PHONE_EXISTS` `{clientId, name}`). Checked here and again inside the create transaction after locking the distributor row (`SELECT id FROM distributors WHERE id = $d FOR UPDATE`), so two adds of one number at the same moment give one 201 and one 409, even before inc1b. From inc1b the unique index `clients_distributor_id_phone_key` is the safety net, mapped to the same 409 with the existing customer's id and name.
    3. With an address: `PricingService.quoteLocation`. A non-null `blockCode` gives 422 with that code: `PRICING_ZONE_NOT_COVERED`, or `PRICING_PRICE_NOT_SET` `{zoneId, zoneName}`.
    4. The client and address are created in one transaction. `client_addresses.zone_id` is set. No audit row (Appendix B). The Idempotency-Key is stored as `clients.client_request_id`; a retry with it is answered before rule 1: 200 with `Idempotent-Replay: true`, the first customer, its first address and today's price for it (§4.2). [b1208] The replay also compares `secondPhone` (normalised; absent = none).
  - Response 201:
    ```
    { client: { id, name, phone, secondPhone /* [b1208] null when none */, area, notes },
      address: { id, label, lat, lng, zone: { id, name } } | null, price: PriceView | null }
    ```
- **`GET /clients`** returns a bare array, as today ([b1208] each row carries `secondPhone`). A distributor gets its own customers; any `distributorId` it sends is ignored. The office must pass `?distributorId=`: without it, 400 `VALIDATION_FAILED` (`distributorId`, `REQUIRED`); an id that names no distributor gives `[]`. Each row gains `addresses: [{ id, label, lat, lng, zone: { id, name } | null, priceStatus: 'SET' | 'NOT_SET' | 'OUTSIDE' }]`. `zone` and `priceStatus` come from a live check of the pin (active zones only, the §5.6 rule, then this distributor's price there), not from the stored `zone_id`: an address in an archived zone shows the zone now covering it, or `zone: null` with `OUTSIDE`.
- **`GET /clients/:id/addresses`** and **`POST /clients/:id/addresses`** `{ label, lat, lng }`: own client only, else 404 `CLIENT_NOT_FOUND` (today there is no check). POST runs the same coverage check and returns `{ id, label, lat, lng, zone, price, ok: true }`. GET returns the same live `zone` and `priceStatus` as `GET /clients`. Addresses are add-only in the pilot: there is no edit or delete route. To change where a customer gets deliveries, add an address and pick it on the order; old addresses stay listed.

### 7.5 Delivery prices and quotes
```ts
PriceView     = { zone: { id; name }; basePaisa /* the delivery cost per order */; updatedAt }
LocationQuote = { serviceable: boolean; zone: { id; name } | null; price: PriceView | null;
                  blockCode: null | 'PRICING_ZONE_NOT_COVERED' | 'PRICING_PRICE_NOT_SET' }
                // serviceable === (blockCode === null). PRICING_PRICE_NOT_SET: { serviceable: false, zone, price: null }. PRICING_ZONE_NOT_COVERED: { serviceable: false, zone: null, price: null }.
DeliveryQuote = { strategy: FeeStrategy; zone: { id; name }; basePaisa; totalPaisa }  // the same amount: one cost per order
```
- **One flat delivery cost per order** (ADR-08, owner 2026-10-26), set per distributor per zone, whatever cylinders the order holds. There are no per-size amounts: none is stored, quoted, charged or shown. `basePaisa` keeps its name from the earlier base-plus-sizes price and now is the whole cost, so every app that reads a cost field (`basePaisa`, `totalPaisa`, the order's `fee.totalPaisa` and its legacy `deliveryFeePaisa`) gets that one cost.
- Standard data (TEST_CASES.md): Ahmed Gas North Rs 250, South Rs 400, East no price; Bilal Gas South Rs 300. X1 (2 × 11.8 kg + 1 × 45.4 kg for Sana in North) costs Rs 250, so the balance goes Rs 5,000 → Rs 4,750; X2 (3 × 15 kg for Usman in South) costs Rs 400.
- **`GET /pricing/prices/:distributorId`** (office) returns the grid:
  ```
  { distributor: { id, businessName, code, store: { id, name, zone: { id, name } } },
    zones: [{ zone: { id, name, cityName, isActive },
              price: null | { basePaisa, updatedAt, updatedBy: { id, name } | null } }],
    coverage: { priced, total } }
  ```
  `total` counts active zones.
- **`PUT /pricing/prices/:distributorId/:zoneId`** (office): `{ basePaisa, note? }`, the delivery cost per order.
  - The cost is whole rupees from Rs 0 to Rs 100,000 inclusive. Any bad amount (negative, paisa, not a whole number, not a number, above Rs 100,000) is `PRICE_INVALID` (400 `PRICE_INVALID` when nothing else in the body is wrong, else `VALIDATION_FAILED` with that field coded `PRICE_INVALID`, §2.2), never `AMOUNT_NOT_WHOLE_RUPEES`; a missing `basePaisa` is `VALIDATION_FAILED` (`REQUIRED`). A body that still sends `sizes` (an old screen) is 400 `VALIDATION_FAILED` with `sizes` coded `NOT_ALLOWED`, and nothing is saved. The zone must be active (`ZONE_ARCHIVED`).
  - One transaction: upsert the row. Audit `price.set` with before and after, each `{ basePaisa, note }`.
  - New orders use it immediately. Placed orders keep their copy.
  - Response 200 (a first save or an edit): the zone's row as in the grid, `{ zone: { id, name, cityName, isActive }, price: { basePaisa, updatedAt, updatedBy: { id, name } } }`. A PUT whose cost and note equal the stored price changes nothing and writes no `price.set` row; it still answers 200 with the row. An unknown distributor or zone: 404 `NOT_FOUND`.
- **`DELETE /pricing/prices/:distributorId/:zoneId`** (office): `{ reason (5–300) }`. Removes the price, which blocks that zone again. Audit `price.remove`, with the old price as before. Response 200: the same row as PUT with `price: null`. With no price set: 200 with `X-Already-Applied: true` and no audit row. It also works on an archived zone.
- **`GET /pricing/quote?lat&lng`** (DISTRIBUTOR exact; the office adds `&distributorId`): **200 always**, returning `LocationQuote`. It feeds the live pin panel.
- **`POST /orders/quote`** (DISTRIBUTOR exact)
  - Body: the same as create.
  - Response: `{ quote: DeliveryQuote, wallet: { balancePaisa, enough, shortByPaisa } }`.
  - Rules: the body schema and rules 1–4 of `POST /orders` (400 `ORDER_LINES_INVALID` / `ORDER_TOO_MANY_CYLINDERS` / `VALIDATION_FAILED`, 403 `DISTRIBUTOR_NOT_ACTIVE`, 409 `DISTRIBUTOR_NO_STORE`, 404 `CLIENT_NOT_FOUND` / `CLIENT_ADDRESS_NOT_FOUND`, 422 pricing codes). It writes nothing and ignores `quotedTotalPaisa`.

### 7.6 Orders
- **`POST /orders`** (DISTRIBUTOR exact, Idempotency-Key). The office can't place orders for a distributor in the pilot.
  - Body:
    ```
    { clientId, addressId? | deliveryLocation?: { lat, lng }, deliveryLabel (1–255),
      lines: [{ cylinderTypeId, fullCount 1–100, expectedReturnCount 0–100 }] (1–6 lines, unique types),
      quotedTotalPaisa?, scheduledWindowStart?, scheduledWindowEnd?, note? (≤ 200) }
    ```
    The installed body (PlaceOrderScreen.tsx:131-140) is still valid. The body schema runs first: no lines, more than 6 lines, a repeated size or a `fullCount` below 1 give 400 `ORDER_LINES_INVALID` (or `VALIDATION_FAILED` when other fields are wrong too, §2.2); a count above 100 or not a whole number gives `VALIDATION_FAILED`.
  - Rules, in order:
    1. Distributor ACTIVE (`DISTRIBUTOR_NOT_ACTIVE`) with a store (`DISTRIBUTOR_NO_STORE`).
    2. The client and address are the caller's (`CLIENT_NOT_FOUND`, `CLIENT_ADDRESS_NOT_FOUND`).
    3. The total `fullCount` is at or below `orders.maxCylindersPerOrder` (400 `ORDER_TOO_MANY_CYLINDERS` `{max}`). This is the only cylinder cap, a single line included; at least one full cylinder is already guaranteed by the body schema.
    4. Quote (422 pricing codes).
    5. If `quotedTotalPaisa` was sent and differs from the quote: 409 `PRICING_QUOTE_CHANGED` `{totalPaisa, quote}`.
    6. One transaction, as in DATA_MODEL §3.6:
       - number the order;
       - raw INSERT with the fee copy and `origin_store_id = home store`;
       - insert the lines;
       - `OrdersFeePolicy.onCreated`, which deducts the cost: 409 `WALLET_INSUFFICIENT_BALANCE` `{requiredPaisa, balancePaisa, shortByPaisa}`, and nothing is created;
       - audit `order.create`.
    7. Enqueue auto-dispatch only if `dispatch.autoAssign.enabled`, after the commit. The answer waits at most 1.5 seconds for the enqueue (BullMQ waits for Redis to come back instead of failing). Past that, or on an error, the order is answered without it, and the office assigns it by hand (§2.2: Redis being down never fails a request).
  - Response 201: `OrderDto` (200 plus `Idempotent-Replay` on a retry).
- **`GET /orders`** (DISTRIBUTOR exact)
  - Without `tab`: a bare array of the newest 100 `OrderDto`.
  - With `?tab=active|done&cursor`: `{ items, nextCursor }`. `active` = PENDING, CONFIRMED, ASSIGNED or IN_TRANSIT; `done` = DELIVERED, CANCELLED or FAILED, from any date. Both are newest first by `createdAt`, then id.
- **`GET /orders/:id`** (`canSeeOrder`): `OrderDto`. The driver appears as `{ id, name, phone }` only; today orders.service.ts:82 leaks the password hash and CNIC.
- **`GET /orders/:id/tracking`** (owning distributor or office): the shape at orders.service.ts:92-124 is unchanged. Today it is open to anyone. The owning distributor gets `driverLocation` only while the order is with its driver: stage DRIVER_ASSIGNED, LOADING or ON_THE_WAY on a PLANNED or IN_PROGRESS trip ([launch] the owner, 2026-12-12; before, ON_THE_WAY only, the TRACK rule of §1.6). Otherwise it is `null`, so a delivered, cancelled or failed order never shows where its driver is now, and a reassigned one shows only its new driver. [launch C-S3] The distributor also gets it only when the driver's phone reported it in the last 3 minutes (`current_location_updated_at`); an older position is `null` for the shop, so its card hides rather than show the driver where they no longer are. The driver app keeps a standing driver fresh: while it is on screen and connected, it sends a fresh position whenever nothing went out for a minute (the watch alone reports only after 25 m). [launch] During a trip or a refill run it also reports with the app off screen (a foreground service, `PATCH /drivers/:id/location`): every 15 seconds at most, after 25 m, and at least once a minute while standing; with the phone off, no signal or location off it reports nothing, and the shop's card hides after 3 minutes. With the screen off on battery, Android's Doze can hold its reports for 5 to 15 minutes unless the app's battery setting is "Unrestricted" (set at install, UX_MOBILE §7.2). The office always gets the last known position (it sees every driver on `GET /drivers`, with the time). [launch] The owning distributor's `driverLocation` follows `GET /distributor/drivers` (§7.3), so the card and "Your drivers" never disagree: it is this order's driver's position there when the order is listed there and their position is shown there, rounded to 4 decimals; otherwise `null`. So it is also `null` 12 hours after the later of the assignment (`assigned_at`) and leaving the store (`on_the_way_at`), for a report from before the assignment, while the driver also does another distributor's work (assign-driver rule 2 lets a busy driver take another run), and [launch review] for a report from that work or from the 2 minutes after it ended. `Cache-Control: no-store` (the office's answer too), so no phone or browser cache keeps a position.
- **`GET /orders/board`** (office): `?tab=needs-driver|in-progress|done-today|cancelled-failed|all&q&distributorId&cursor`.
  - Returns `{ counts: { needsDriver, inProgress, doneToday, cancelledFailed }, items: OrderDto[], nextCursor }`.
  - `q` matches part of the customer's name or the delivery label, the order number (`AG-0142`, or the digits), or the customer's phone (exact after `normalizePkPhone`, or 4 or more of its digits). [b1208] It also matches the customer's second number the same two ways, and a saved other person's number (exact; not removed ones).
  - `needs-driver` = PENDING or CONFIRMED, oldest first. `in-progress` = ASSIGNED or IN_TRANSIT, any day. `done-today` = DELIVERED with `deliveredAt` in the current business day. `cancelled-failed` = CANCELLED or FAILED with `cancelledAt` or `failedAt` in the current business day or the 6 before it. `all` = every order. Every tab but `needs-driver` is newest first by `createdAt`, then id. `counts` are the sizes of the four tabs, with `distributorId` applied and `q` ignored. `GET /admin/summary` and `GET /distributor/home` use the same sets.
- **`GET /orders/all`** (office): legacy array, kept for one release.
- **`POST /orders/:id/cancel`** (the owning DISTRIBUTOR, exact, or the office; Idempotency-Key)
  - Body: `{ reasonCode: OrderCancelReason, note?, confirmRefundPaisa? }`.
    - `note`: from the owning distributor, optional except for OTHER, 3–300 characters when sent; from the office, always required, 5–300 characters.
    - `confirmRefundPaisa` is the refund the user saw.
  - Allowed while the status is PENDING, CONFIRMED, ASSIGNED or IN_TRANSIT **and** no hand-over has started. Checked under the order lock (step 1 below), in order: already CANCELLED → 200 with `X-Already-Applied` and `{ order, refundedPaisa }` as the first cancel returned (the fee when the fee status is REVERSED, else "0"); DELIVERED or FAILED → 409 `ORDER_NOT_CANCELLABLE` `{currentStatus}`; a hand-over started → 409 `ORDER_HANDOVER_STARTED`; then steps 2–7.
  - One transaction, as in DATA_MODEL §3.6:
    1. Lock the order.
    2. Compute `cancelTerms`.
    3. If `confirmRefundPaisa` was sent and differs from `refundPaisa`: 409 `ORDER_CANCEL_TERMS_CHANGED` `{refundPaisa}`, so the UI asks again.
    4. Guarded update to CANCELLED.
    5. If `refundPaisa > 0`: `WalletService.reverse`, and the fee status becomes REVERSED.
    6. Its own stop becomes CANCELLED; [b1208] the other orders of a shared trip keep theirs. The trip is ABORTED only if it has no other open order and nothing was ever loaded or handed over on it (no cylinder event with its `trip_id` other than a hand-back, SCAN_IN; an undone hand-over still counts). Otherwise the driver unloads and finishes it.
    7. Audit `order.cancel` `{refunded, refundPaisa, startedRule}`.
  - A repeat (any caller, `/cancel` or `PATCH status CANCELLED`) is answered as above, never with a second reversal.
  - Response: `{ order: OrderDto, refundedPaisa }`.
- **`POST /orders/:id/fail`** (the trip's DRIVER, exact, or the office; another driver gets 404 `NOT_FOUND`, a DISTRIBUTOR 403 `PERMISSION_DENIED`)
  - Body: `{ reasonCode: DeliveryFailureReason, note?, lat?, lng? }`. `note`: from the trip's driver, required for OTHER (3–300 characters); from the office, always required (5–300 characters).
  - After the role and ownership checks, under the order lock, in order: already FAILED → 200 with `X-Already-Applied` and the order; DELIVERED or CANCELLED → 409 `ORDER_INVALID_TRANSITION` `{from, to: 'FAILED', currentStatus}`; a hand-over started → 409 `ORDER_HANDOVER_STARTED`; PENDING or CONFIRMED (no driver has it), or delivery not **started** → 409 `ORDER_NOT_STARTED_USE_CANCEL`; otherwise ASSIGNED or IN_TRANSIT becomes FAILED.
  - Effects: FAILED, `failed_at` and the reason; the stop becomes FAILED. **No money.** Audit `order.fail`.
- **`PATCH /orders/:id/status`** (legacy; used by the installed driver app and the admin web). Body `{ status, reason?, reasonCode? }`. There are now from-state rules; today ROLE_ALLOWED_TARGETS at orders.controller.ts:11-16 has none.

  | Caller | Change | Rules |
  |---|---|---|
  | DRIVER (exact) | ASSIGNED to IN_TRANSIT | own trip; sets `onTheWayAt` |
  | DRIVER (exact) | ASSIGNED or IN_TRANSIT to **DELIVERED** | The order must be on a trip whose `driverId` is the caller (otherwise 404 `NOT_FOUND` from `canSeeOrder`), and the trip PLANNED or IN_PROGRESS (a PLANNED trip is auto-started). The transaction locks the order and runs `UPDATE … SET status = 'DELIVERED', delivered_at = now(), delivered_by_user_id, delivery_method = 'DRIVER_TAP' WHERE delivered_at IS NULL AND status IN ('ASSIGNED','IN_TRANSIT')`. **No money.** A repeat of the tap (already DELIVERED by `DRIVER_TAP`) returns 200 `X-Already-Applied`; an order delivered another way (the office's manual delivery) gives 409 `ORDER_INVALID_TRANSITION` `{from: 'DELIVERED', to: 'DELIVERED', currentStatus: 'DELIVERED'}`. |
  | DRIVER, office | to FAILED | as `/fail` |
  | Office | to CANCELLED | as `/cancel` |
  | Office | PENDING to CONFIRMED | allowed but never offered in the UI |
  | Office | to DELIVERED | 400 `ORDER_USE_MANUAL_DELIVERY` |
  | DRIVER (own trip) or office | anything else | 409 `ORDER_INVALID_TRANSITION` `{from, to}` |

  The route allows DRIVER and the office only (`@Roles(DRIVER)`): any other role gets 403 `PERMISSION_DENIED` before the order is read, and a driver not on the order's trip gets 404 `NOT_FOUND`.

- **`POST /orders/:id/assign-driver`** (office): `{ driverId, reason? }`. A legacy `originStoreId` is ignored.
  - Rules:
    1. Lock the order row (`SELECT … FOR UPDATE`). The status is PENDING, CONFIRMED or ASSIGNED (`ORDER_NOT_ASSIGNABLE`). If it is already ASSIGNED on a PLANNED or IN_PROGRESS trip of this same driver, stop here: nothing changes, and the answer is 200 with `X-Already-Applied` and `{ tripId, driverId, originStoreId }`, with no audit row. An `Idempotency-Key`, if sent, is not read.
    2. The driver's user is ACTIVE and `drivers.availability` is AVAILABLE, not ON_LEAVE or OFF_DUTY (`ASSIGN_DRIVER_NOT_AVAILABLE` `{driver}`), and a van is set (`ASSIGN_DRIVER_NO_VEHICLE` `{driver}`). Being on another PLANNED or IN_PROGRESS trip, or offline, never blocks: Inc 1 makes a new trip, and [b1208] the order then follows the join rule (rule 5, §11.1). The driver row is locked `FOR KEY SHARE` before its van is read, so a van change (§9.5) waits for the assignment or the assignment for it (review23 holder-scans-01).
       - [b1208] Before the driver row: a per-driver advisory lock, `pg_advisory_xact_lock(hashtext('trip-assign:' || driverId))`, so every assignment to one driver is made one at a time and two at the same moment can't both make a trip. Lock order: the order → this lock → the driver → the trips.
    3. The origin is `distributor.homeStoreId` (`DISTRIBUTOR_NO_STORE`). [b1208] Then the join candidates are read, and the order's old trip and the candidates are locked together, `SELECT … FROM trips WHERE id = ANY(…) ORDER BY id FOR UPDATE`, so two crossing driver changes never deadlock on trip rows. A rare three-way race (a join, a load and a cancel at once) answers 409 `CONFLICT_STALE_STATE`.
    4. [b1208: per order] If the order's own delivery has started: its `loadStartedAt` is set, or a cylinder was given to or taken back from its customer for it (any DELIVERED or PICKED_UP_EMPTY event with its `order_id`, on any trip, even one undone): 409 `ASSIGN_ORDER_LOADED` `{plateNo}`, even after the store has scanned the cylinders back in (ADR-12). Loads made on a shared trip before the order joined it don't count, nor do another order's hand-overs; a SCAN_IN of empties left on the van from an earlier run loads nothing and doesn't block. Otherwise its stop becomes CANCELLED, and the old trip is ABORTED if it has no other open order and nothing was loaded or handed over on it.
    5. [b1208] **Join or create** (ADR-12, §11.1): the order joins the driver's open trip from the home store on their current van while its loading isn't done (the trip PLANNED or IN_PROGRESS, its STORE_PICKUP stop PENDING or ARRIVED), re-read under the trip locks; its DELIVERY stop gets the trip's next seq. With several such trips (only possible with data from before the rule): IN_PROGRESS before PLANNED, the latest started, then the earliest planned, then the lowest id. Otherwise a new trip: STORE_PICKUP seq 0 at the home store (`store_id` set), then DELIVERY seq 1. The order becomes ASSIGNED with `assigned_at = now()`. [launch] From then on the shop lists the driver with the order (§7.3; the owner, 2026-12-12). Audit `order.assign` or `order.reassign`, with `appended` and `joinedWhileLoading` (the joined trip's store stop was ARRIVED: loading had begun, so the refund window ends at the next load, §5.5).
  - Response: `{ tripId, driverId, originStoreId, reassignedFromTripId?, appendedToExistingTrip }` (`appendedToExistingTrip`: it joined a trip; the website's toast says which).
- **`POST /orders/:id/manual-delivery`** (office, the forgotten-IN path): `{ reason (10–300) }`.
  - Lock the order row. ASSIGNED or IN_TRANSIT becomes DELIVERED, with `delivery_method = 'MANUAL'` and `manual_delivery_reason`, and the order's DELIVERY stop becomes DONE. **No money.** Audit `order.manual_delivery`.
  - A repeat after this office delivery (DELIVERED by MANUAL) returns 200 with `X-Already-Applied` and the order, writing nothing. Any other status (PENDING, CONFIRMED, CANCELLED, FAILED, or DELIVERED by the driver) gives 409 `ORDER_INVALID_TRANSITION` `{from, to: 'DELIVERED', currentStatus}`. Inc 2's v2 uses the same rule.
  - Inc 2 adds the named cylinders (§9.5).

### 7.7 Trips and the legacy scan route
- **`GET /trips/mine`** and **`GET /trips/next-suggestions`** (DRIVER exact): unchanged shapes. While `features.transfers` is off, next-suggestions lists no TRANSFER rows (§3.4). A transfer left open from before the switch-over is never offered, because the installed app can't open one while the module is off.
- **`GET /trips/:id`** (the trip's driver or the office): the existing shape plus `stops[].status` and `allowedActions` (shared-types `TripViewDto` / `TripStopDto`, §7). Today trips.controller.ts:14-48 has no roles at all.
- **`PATCH /trips/:id/status`** `{ status, reason? }`:
  - the driver (exact, own trip): PLANNED to IN_PROGRESS, setting `startedAt`. Starting a trip never changes its orders: they stay ASSIGNED until the STORE_PICKUP stop departs (§8.1);
  - the driver: IN_PROGRESS to COMPLETED, only if every order on it is DELIVERED, CANCELLED or FAILED (409 `TRIP_ORDERS_OPEN`);
  - the office: to ABORTED with a `reason` (5–300 characters, else 400 `VALIDATION_FAILED`), only while nothing has happened on the trip: no cylinder event with its `trip_id`, no stop with `arrivedAt` or `departedAt`, and every order on it ASSIGNED with `loadStartedAt` null (or CANCELLED). Otherwise 409 `TRIP_INVALID_TRANSITION` `{currentStatus}`. One transaction locks the trip's orders, then the trip; it sets the trip ABORTED and every open stop CANCELLED, and sends each ASSIGNED order back to PENDING with `trip_id` and `assigned_at` cleared (stage NEEDS_DRIVER). **No money.** Audit `trip.abort*` `{orderIds}`;
  - a repeat of the status the trip already has, by a caller who may make that change (the driver: IN_PROGRESS or COMPLETED; the office: ABORTED), returns 200 with `X-Already-Applied` and changes nothing;
  - anything else: 409 `TRIP_INVALID_TRANSITION` `{currentStatus}`.
- **`PATCH /trips/stops/:stopId/arrive`** and **`/depart`** (DRIVER exact, own trip). Timestamps are set only if null, so a repeat changes nothing and returns 200 with `X-Already-Applied`.
  - The first arrive auto-starts a PLANNED trip (the trip only; its orders don't change).
  - Arrive sets the stop to ARRIVED. Depart sets it to DONE with `completedAt`.
  - Departing the STORE_PICKUP stop sets the trip's ASSIGNED orders to IN_TRANSIT with `onTheWayAt`.
- **`POST /custody/scan`** (DRIVER exact; the installed ScanScreen.tsx:58 and DeliverySteps flow)
  - Body: `{ qrCode (3–128, trimmed), eventType: 'SCAN_OUT'|'DELIVERED'|'PICKED_UP_EMPTY'|'SCAN_IN', tripId (required), orderId (required for DELIVERED and PICKED_UP_EMPTY), lat?, lng? }`.
    - `toCustodyType` and `toCustodyId` are rejected by validation: 400 `VALIDATION_FAILED`, field code NOT_ALLOWED (custody.service.ts:63-75 accepts them today). Other unknown fields are dropped.
    - Any other `eventType` gives 403 `SCAN_EVENT_NOT_ALLOWED`. `RETURNED_TO_DISTRIBUTOR` is how EMPTY was laundered into FULL.
  - Checks, in the §9.2 order (there are no stops and no `scanId`):
    - the body (400; another `eventType` 403 `SCAN_EVENT_NOT_ALLOWED`);
    - the trip is the caller's (404) and PLANNED or IN_PROGRESS (409 `SCAN_TRIP_CLOSED`); a SCAN_OUT first locks the trip's orders `FOR UPDATE`, as a LOAD does;
    - when `orderId` is sent, the order is on that trip (403 `ORDER_NOT_ON_YOUR_TRIP`, the same answer for any id that isn't on it);
    - the QR value is known (404 `SCAN_CYLINDER_UNKNOWN`);
    - the cylinder row is locked `FOR UPDATE`;
    - owner (409 `SCAN_WRONG_OWNER`): the trip's distributor for SCAN_OUT and SCAN_IN, the order's for DELIVERED and PICKED_UP_EMPTY;
    - the same move again (below);
    - FAULTY or LOST gives 409 `SCAN_CYLINDER_BLOCKED` for SCAN_OUT and DELIVERED; PICKED_UP_EMPTY and SCAN_IN move it and keep its state;
    - then the rules of its row below. The vehicle is always **`trip.vehicleId`**, not `driver.currentVehicleId` (custody.service.ts:184-194).

  | eventType | Cylinder must be | Effect / error |
  |---|---|---|
  | SCAN_OUT | in STORE = `trip.originStoreId`, owned by the trip's distributor, FULL | goes to VEHICLE. **Locks the trip's orders and stamps `load_started_at`** (DATA_MODEL §3.6). Errors: `SCAN_NOT_AT_STORE`, `SCAN_WRONG_OWNER`, `SCAN_NOT_FULL`. |
  | DELIVERED | on VEHICLE = the trip's van; owned by the order's distributor; FULL | goes to CLIENT; `SCAN_NOT_ON_YOUR_VAN`, `SCAN_NOT_FULL` |
  | PICKED_UP_EMPTY | with CLIENT = `order.clientId`; not delivered on this order | goes to VEHICLE; `SCAN_NOT_WITH_THIS_CUSTOMER`, `SCAN_GIVEN_THIS_VISIT` |
  | SCAN_IN | on the trip's van | goes to STORE = `trip.originStoreId` |

  - A recorded move returns 201 with the existing body `{ event, cylinderId, newState, toType, toId }` (the installed ScanScreen.tsx reads `newState` and `toType`).
  - A repeat of the same move (the cylinder's last event is the same event type on the same trip and the same order, and the cylinder is still at that event's destination) writes nothing and returns 200 with `X-Already-Applied: true` and the same body plus `alreadyRecorded: true`.

### 7.8 Wallet
- **`GET /wallet`** (DISTRIBUTOR exact): `WalletSummary`.
- **`GET /wallet/statement?kind&from&to&cursor&limit`** (DISTRIBUTOR exact): `Page<StatementItem>`, from the ledger only. `kind` is one `StatementKind` or a comma-separated list of distinct ones (`kind=DELIVERY_COST,DELIVERY_COST_RETURNED`); an unknown or repeated value is 400 `VALIDATION_FAILED` on `kind`. `from` and `to` take a business date (`YYYY-MM-DD`: the whole business day, so `to` runs to the start of the next one, exclusive) or an ISO instant (inclusive). Ledger rows of one distributor have strictly increasing `created_at` (each at least 1 ms after the previous), so the statement's order is the order the balance moved in. The office statement (`/admin/distributors/:id/wallet/statement`) takes the same. Correction notes and top-up bank references are not shown to distributors; `reasonCode` and the order's customer name are.
- **`GET /ledger/balance`** (compatibility, DISTRIBUTOR exact): `{ balancePaisa, pendingTopupPaisa }`.
- **`GET /ledger/me`** (compatibility): an array of the newest 100 ledger rows. Today ADMIN read every ledger through an undefined filter.
- **`GET /admin/wallets`** (office): `AdminWalletRow[]` = `[{ distributorId, businessName, code, balancePaisa, lowBalance, checkingPaisa, checkingCount, lastTopupAt }]`. `lowBalance` is the same flag as `WalletSummary.lowBalance`: `balancePaisa` < `wallet.lowBalancePaisa`, strictly below, so Rs 0 never warns (the Wallets list's "Low" chip, UX_ADMIN §2.6). `lastTopupAt` = when the latest approved top-up was approved (`completed_at` of its newest SUCCESS payment), null if none; requests being checked or rejected don't count.
- **`GET /admin/distributors/:id/wallet`** (office): `WalletSummary & { integrity: { ok, ledgerSumPaisa, differencePaisa, checkedAt } }`. `differencePaisa` = `balancePaisa` − `ledgerSumPaisa`, signed: "12000" when the balance is Rs 120 above its history, "-12000" when below, "0" when `ok`. It is computed live and only reads: it never raises, changes or resolves an alert (only the nightly job raises `WALLET_CHECK_MISMATCH`, §8.5). The server doesn't refuse corrections during a mismatch; the website disables "Record correction" while `integrity.ok` is false (UX_ADMIN §2.6).
- **`GET /admin/distributors/:id/wallet/statement`** (office): `Page<StatementItem>` with `note` and `by`.
- **`POST /admin/distributors/:id/wallet/corrections`** (office, Idempotency-Key)
  - Body: `{ direction: 'ADD' | 'TAKE', amountPaisa (> 0, whole rupees, ≤ Rs 100,000), reasonCode: CorrectionReason, note (10–300), relatedPaymentId?, relatedOrderId? }`.
  - Response 201: `{ entry: StatementItem, wallet: WalletSummary }`.
  - Idempotency-Key required (§4.2). The same key and body again: 200 with `Idempotent-Replay: true` and `{ entry: <the original entry>, wallet: <the wallet now> }`, with no new ledger or audit row. The same key with any other difference: 409 `IDEMPOTENCY_CONFLICT`, nothing written.
  - Rules, in order: the body (400); the Idempotency-Key (§4.2); the related payment or order, when sent, belongs to this distributor, in any status (else 404 `NOT_FOUND` `{field: 'relatedPaymentId' | 'relatedOrderId'}`); TAKE needs balance ≥ amount (409 `WALLET_ADJUST_EXCEEDS_BALANCE` `{balancePaisa}`). `wallet.maxBalancePaisa` doesn't apply: corrections are never capped. The related ids are stored on the ledger row (`payment_id`, `order_id`) for tracing only, and the entry's `subject` is the related order, else the related top-up, else null. A refused correction writes nothing.
  - Errors: `VALIDATION_FAILED`, `IDEMPOTENCY_CONFLICT`, `NOT_FOUND` `{field}`, `WALLET_ADJUST_EXCEEDS_BALANCE` `{balancePaisa}`.
  - Audit `wallet.correction`.
  - Allowed whatever the distributor's status (waiting to start, active or suspended).

### 7.9 Top-ups (manual bank, pilot step 1)
- **`GET /payments/topup-info`** (DISTRIBUTOR exact)
  - Returns:
    ```
    { account: { accountTitle, bankName, iban, accountNumber } | null,
      limits: { minPaisa, maxPaisa, maxNowPaisa | null }, quickAmountsPaisa,
      payerChannels: ['EASYPAISA_APP', 'BANK_APP', 'OTHER'], checkingHours: { from, to },
      support: { phone, hours }, pending: { count, totalPaisa }, training: boolean }
    ```
  - [2026-12-12] While `topup.account` is not set, `account` is null and nothing else in the answer changes. No bank account is shown: the shop pays the office in the usual way and sends the payment screenshot (UX_MOBILE S4). Before this change the route answered 503 `TOPUP_ACCOUNT_NOT_CONFIGURED`. The shop app 1.1.0 needs the account on that screen and closes without it, so `app.minVersion.distributor` goes to 1.2.0 on live just before the deploy that brings this change (DEPLOY_RUNBOOK).
- **`POST /payments/topup-requests`** (DISTRIBUTOR exact, Idempotency-Key): the "tell us you paid" step.
  - Body: `{ amountPaisa, payerName (2–60), payerChannel, transactionId? (≤ 40, [A-Za-z0-9-]), proofFileId? }`.
  - Rules:
    1. The distributor is ACTIVE, else 403 `DISTRIBUTOR_NOT_ACTIVE` (a distributor waiting to start or suspended can't send requests).
    2. Whole rupees, within the minimum and maximum (`TOPUP_AMOUNT_TOO_SMALL` / `_TOO_LARGE` `{minPaisa, maxPaisa}`).
    3. With a cap: balance + pending + amount ≤ cap, else `TOPUP_WOULD_EXCEED_CAP` `{capPaisa, maxNowPaisa}`. The cap limits top-ups only; office corrections ignore it (§7.8).
    4. Pending requests below `topup.maxPendingPerDistributor` (`TOPUP_TOO_MANY_PENDING` `{count}`).
    5. `proofFileId` is the caller's own TOPUP_PROOF upload (`FILE_NOT_FOUND`).
    6. Insert with `provider = 'BANK_MANUAL'`, `provider_txn_id = NULL`, the next `request_no`, status PENDING. Audit `topup.request`.

    The body schema and the Idempotency-Key lookup (§4.2) run before rule 1. A refused request writes nothing. [2026-12-12] No company account is needed: the old first rule (`topup.account` set, else 503 `TOPUP_ACCOUNT_NOT_CONFIGURED`) is gone, and the others moved up one. [b1208] A request without a screenshot is saved as before, but the office can approve it only once the shop adds one (`POST /payments/:id/proof`, below; `needsProof`).
  - Response 201: `PaymentDto`.
- **[b1208] `POST /payments/:id/proof`** (DISTRIBUTOR exact; the office and drivers get 403 `PERMISSION_DENIED`): `{ proofFileId }` (`topupProofSchema`), the screenshot of the caller's own request, added later or changed. An `Idempotency-Key`, if sent, must be a UUID and is otherwise ignored: the file is the natural key.
  - One transaction, in this order:
    1. Lock the request. Unknown, not a UUID, or another distributor's: 404 `NOT_FOUND`.
    2. The file is the caller's own TOPUP_PROOF upload, else 404 `FILE_NOT_FOUND`.
    3. That file is already the request's screenshot: 200 with `X-Already-Applied`, the request unchanged, no audit row, whatever the status.
    4. The request is PENDING, else 409 `TOPUP_NOT_PENDING {status, reviewedBy: null, reviewedAt}`: a shop never learns which office user decided.
    5. A guarded update of `proof_file_id` (count 1, else 409 `CONFLICT_STALE_STATE`) and the audit `topup.proof_add`.
  - The distributor's status doesn't matter, as for approve. Nothing else changes: not the number, amount, time sent or place in the queue. **No money.** A replaced screenshot's file stays on record (stored files are never deleted).
  - Response 200: `PaymentDto` (the shop's view: `hasProof: true`, `needsProof: false`, `allowedActions: ['ADD_PROOF']`).
- **`GET /payments/mine`** (bare array) and **`GET /payments/:id`** (`canSeePayment`): `PaymentDto`.
- **`GET /admin/topups?tab=to-check|approved|rejected|all&q&cursor`** (office)
  - Returns `{ counts: { toCheck, approved, rejected }, approvedToday: { count, totalPaisa }, items: PaymentDto[], nextCursor }`. `approvedToday` = requests approved (`completed_at`) in the current business day (Asia/Karachi, 03:00 cut-off), with the credited amounts summed; `GET /admin/summary` uses the same.
  - To-check is sorted oldest first; the others newest first.
  - `q` (1–100 characters) matches, case-insensitively, part of the distributor's business name, the payer name or the transaction ID; the request's short code exactly, in any letter case (`AG-T031`); or, when it normalises to 3 or more characters, part of the normalised bank reference (`ft 7781` finds `FT-7781-4402`).
- **`POST /payments/:id/approve`** (office, Idempotency-Key)
  - Body: `{ bankReference, bankAmountPaisa, bankTime }`, all required.
  - Rules:
    1. Lock the payment. It must be PENDING (409 `TOPUP_NOT_PENDING` `{status, reviewedBy, reviewedAt}`, a REJECTED request included), or 200 `X-Already-Applied` when it is SUCCESS with the same reference. It must be BANK_MANUAL, [b1208] and it must have a screenshot (`hasProof`), else 409 `TOPUP_PROOF_REQUIRED` ("Waiting for the shop's screenshot."), checked right after the provider, before any bank field; the settings CLI can switch this off (`topup.proofRequired`, §6). The repeat check stays first, so a retried approval still answers as before.
    2. The reference as typed is trimmed and at most 100 characters; its normalised key (upper-case, only A–Z and 0–9) must be 3–40 characters, else `TOPUP_BANK_REFERENCE_REQUIRED`. `bank_reference` keeps the trimmed text, `bank_reference_key` the key.
    3. `bankTime` may be at most 5 minutes after the server clock, to allow for clock differences; later is `TOPUP_BANK_TIME_IN_FUTURE`. There is no lower bound (the drawer only warns when it is more than 24 hours before the request).
    4. The bank amount must be whole rupees and within the limits.
    5. If the bank amount differs from the request:
       - `topup.onAmountMismatch = CREDIT_BANK_AMOUNT` credits the bank amount, and the response says `amountDiffered: true`;
       - `REJECT` gives 409 `TOPUP_AMOUNT_MISMATCH`.
    6. The cap is checked against the credited amount (`TOPUP_WOULD_EXCEED_CAP`).
    7. One transaction, as in DATA_MODEL §3.6: guarded update, `WalletService.creditTopup`, audit `topup.approve` ([b1208] its diff adds `proofFileId`, the screenshot approved against; null when the switch was off and there was none). A reused reference gives 409 `TOPUP_BANK_REFERENCE_USED` `{paymentShortCode, distributorName, approvedAt}`.
  - Response: `{ payment: PaymentDto, wallet: WalletSummary, amountDiffered: boolean }`.
  - The distributor's status doesn't matter for approve or reject: a request sent before a suspension (or while waiting to start) can still be approved, because the money is in the bank, or rejected.
- **`POST /payments/:id/reject`** (office): `{ reasonCode: TopupRejectReason, note? }`. `note` is required for OTHER. A guarded update from PENDING to REJECTED. Audit `topup.reject`. Response 200 `{ payment: PaymentDto }`. A repeat on a REJECTED request: 200 with `X-Already-Applied: true`, the request unchanged (the first reason and note stay) and no new audit row. On an approved request: 409 `TOPUP_NOT_PENDING` `{status, reviewedBy, reviewedAt}`.
- **Legacy routes**, kept for installed apps:
  - **`POST /payments/topup`** (DISTRIBUTOR exact): BANK_MANUAL only, with rules 1–4 of `POST /payments/topup-requests`. The payer name is null and `provider_txn_id` is NULL. The response is still `{ paymentId, formFields: { instructions } }`. With `topup.account` set, the instructions are: "Transfer Rs 5,000 to:", the bank, account title, IBAN and account number lines, a blank line, "Use reference: AG-T001", then "Then upload your receipt below.". [2026-12-12] Without an account, the bank lines are left out: "Pay Rs 5,000 to the office in the usual way.", a blank line, the reference and the receipt line.
  - **`POST /payments/:id/bank-proof`** (DISTRIBUTOR exact): own payment, PENDING, and `proofUrl` must resolve to an `uploads/` key the caller uploaded (a `stored_files` lookup). [b1208] It runs the rules of `POST /payments/:id/proof` with the file found from `proofUrl`: audited `topup.proof_add`, the same file again answers 200 `X-Already-Applied`, and `TOPUP_NOT_PENDING` carries `reviewedBy: null`. The answer is unchanged (`PaymentDto`).
  - **`POST /payments/:id/verify`** (office): `approve` must be a strict boolean. `false` rejects a PENDING request with reason OTHER and the note "Call the office for the reason." (audit `topup.reject` with the reason "Rejected through the legacy verify route"), answering like `POST /payments/:id/reject`; `true` gives 400 `TOPUP_BANK_REFERENCE_REQUIRED`. DISPATCHER no longer gets in.
- **`GET /payments?status=`**: legacy array, office only, kept for one release.

### 7.10 Files
- **`POST /files/upload`** (DISTRIBUTOR, DRIVER, office; multipart `file`, field `purpose`)
  - The default purpose follows the role: DISTRIBUTOR gets TOPUP_PROOF; others get OTHER. EXPENSE_RECEIPT is office only (anyone else: 403 `PERMISSION_DENIED`); `DAY_END_SHEET` and `DAY_END_UPLOAD` are never accepted here (400 `VALIDATION_FAILED` on `purpose`, code `INVALID_CHOICE`).
  - JPEG, PNG or WebP, checked by magic bytes, at most 5 MB = 5,242,880 bytes (one byte more: 413 `FILE_TOO_LARGE` `{maxMb: 5}`); anything else, an empty file included, gives 415 `FILE_TYPE_NOT_ALLOWED`. Checks run in this order: authentication (401), roles (403), rate limit (429), size while the file streams in (413), the `purpose` value (400), file missing (400 `VALIDATION_FAILED` on `file`), the purpose rule (403 or 400), type (415).
  - Inserts `stored_files`. The same uploader uploading the same sha256 for the same purpose gets the existing row (no new object). A storage failure gives 503 `SERVICE_UNAVAILABLE`. The key is `uploads/<UTC yyyy-mm-dd>/<uuid>.<ext>`.
  - Response 201: `{ fileId, key, url /* signed 1 h */, mimeType, size }`, also when the existing row is returned. `url` is kept for the installed TopupScreen.tsx:55-70.
  - The bucket stays private: remove the public-read policy at files.service.ts:47-63.
- **`GET /files/:id/url`**: the uploader or the office gets 200 `{ url }` (1 hour); anyone else, an unknown id or an id that isn't a UUID gets 404 `FILE_NOT_FOUND`, with the same body.
- [b1208] **Every attachment can be added after its record exists** (DECISIONS ADR-28): a TOPUP_PROOF upload is attached by `proofFileId` on the request or later by `POST /payments/:id/proof` (§7.9); an expense receipt by `PATCH /expenses/:id` (attach, replace or remove); a driver's photo by `PATCH /drivers/:id/profile`; the day-end filled sheet by its upload while the day is open. Stored files are never deleted, so a replaced attachment stays on record.

### 7.11 Refills (Inc 1 changes; scans arrive in Inc 3)
- **`POST /filling-orders`** (DISTRIBUTOR exact). Inc 1 doesn't read the `Idempotency-Key`: the column for it arrives in inc3 (§10.1), so a doubled request makes two PENDING refills, and the owner can cancel either.
  - Body: `{ fillingStationId, cylinderTypeId, requestedCount }`.
  - Rules:
    - The distributor is ACTIVE, else 403 `DISTRIBUTOR_NOT_ACTIVE` (as `POST /orders` rule 1; §7.3).
    - `serviceType: 'DIY'` gives 410 `REFILL_DIY_RETIRED`.
    - `requestedCount` is a whole number of at least 1, checked with the body (0, negative or a fraction: 400 `REFILL_INVALID_COUNT`; missing or not a number: 400 `VALIDATION_FAILED`), and at most `refill.maxCylinders` (400 `REFILL_TOO_MANY` `{max}`). There is no stock check at request time; from Inc 3 the pickup scans decide what goes.
    - The station exists (404 `NOT_FOUND` `{field: 'fillingStationId'}`) and is active (409 `REFILL_STATION_INACTIVE`).
    - `pickupStoreId` is the home store; the body value is ignored.
    - The rules run in the order listed, after the body schema. One transaction inserts the refill and its audit row `refill.create`.
  - **No balance check and no money.** `price_per_cylinder_paisa` and `total_cost_paisa` are written as 0.
  - [Inc 3] The installed 0.1.0 shop JS (no `X-App-*` header) gets 426 `APP_RESTART_TO_UPDATE` before the body is read and nothing is made: a refill is run on scans and received by the store's scans, which only the Inc 3 apps can do (`NewAppOnly`, §6; Appendix A; review23 contract-compat-01).
- **`GET /filling-orders/mine`** (DISTRIBUTOR exact), **`/driver/mine`** (DRIVER exact), **`GET /filling-orders`** (office), **`GET /filling-orders/:id`** (`canSeeRefill`). Safe user selects throughout. Every refill DTO carries `stage` (`RefillStage`) and `counts` (§1.4).
- **`GET /filling-orders`** (office) `?tab=needs-driver|in-progress|done|cancelled&q&distributorId&driverId&limit&cursor` returns `{ counts: { needsDriver, inProgress, done, cancelled }, items: FillingOrderDto[], nextCursor }`, the Orders board's shape (§1.3). Tabs by status: needs-driver = PENDING, oldest first; in-progress = ASSIGNED, EMPTIES_PICKED, AT_STATION, FILLED or RETURNED; done = COMPLETED; cancelled = CANCELLED or FAILED. The last three are newest first; all sort by `createdAt`, then id. `counts` are the four tab sizes with `distributorId` and `driverId` applied and `q` ignored; `GET /admin/summary` `refills.needsDriver` is the needs-driver count. `q` (1–100 characters) matches part of the distributor's business name in any letter case, or the refill's number exactly in any letter case: `AG-R007` for that distributor, or `R007`, `007`, `7` for any distributor. `limit` is 1–100 (default 30, else 400 `VALIDATION_FAILED`); the cursor is the tab's own, and another tab's gives 400 on `cursor`. An unknown `tab` is 400. Without `tab` it is the bare array of §1.3, filtered by `status` (one FillingOrderStatus; another value is ignored), `driverId` and `distributorId` (review23 contract-compat-06, robustness-jobs-05).
- **`PATCH /filling-orders/:id/assign`** (office) `{ driverId }`, checked in this order: 404 `NOT_FOUND` for an unknown refill or driver (`details.field` 'driverId'); status PENDING, or 200 `X-Already-Applied` when it is already ASSIGNED to this driver, else 409 `REFILL_WRONG_STEP` `{currentStatus}`; the driver's user ACTIVE and availability AVAILABLE (409 `ASSIGN_DRIVER_NOT_AVAILABLE` `{driver}`); a van (409 `ASSIGN_DRIVER_NO_VEHICLE` `{driver}`), saved as the refill's assigned van. Audit `refill.assign`. The driver row is locked `FOR KEY SHARE` before its van is read, so a van change (§9.5) waits for the assignment or the assignment for it (review23 holder-scans-01).
- **`PATCH /filling-orders/:id/picked-empties`**, **`/at-station`**, **`/filled`**, **`/returned`** (DRIVER exact, the assigned driver only, else 404)
  - Counts must satisfy `1 ≤ emptyCount ≤ requestedCount` and `0 ≤ filledCount ≤ pickedUpEmptyCount` (`REFILL_INVALID_COUNT`).
- **`PATCH /filling-orders/:id/complete`** (office): RETURNED to COMPLETED. **No ledger row.** A repeat returns 200 with `X-Already-Applied`; any other status gives 409 `REFILL_WRONG_STEP` `{currentStatus}`. Audit `refill.complete` (actor the office user).
- **`PATCH /filling-orders/:id/cancel`** (the owning DISTRIBUTOR, exact): `{ reason }`, only while PENDING or ASSIGNED (`REFILL_NOT_CANCELLABLE`). **The office has no cancel.** Audit `refill.cancel`.

### 7.12 Expenses (office exact, zod-validated, audited)
```ts
ExpenseTypeDto = { id; code: string | null; name; isSystem; archived: boolean; sortOrder; expenseCount }
ExpenseDto = { id; expenseDate: 'YYYY-MM-DD'; amountPaisa; type: { id; code; name }; vehicle: { id; plateNo } | null;
  driver: { id; name } | null; description; receiptFileId: string | null; receiptUrl: string | null /* signed 1 h */;
  recordedBy: { id; name }; createdAt; voidedAt: string | null; voidReason: string | null; voidedBy: { id; name } | null;
  allowedActions: ('EDIT'|'VOID')[] }
ExpenseSummary = { from; to; totalPaisa; count;
  byType: { typeId; code; name; totalPaisa; count }[];
  byMonth: { month: 'YYYY-MM'; totalPaisa; byType: { typeId; totalPaisa }[] }[];
  fuelLogs: { totalPaisa; count; byMonth: { month; totalPaisa; count }[] } }
```

**Types**
- `GET /expense-types?includeArchived=true`: `ExpenseTypeDto[]`, sorted by `sortOrder`, then name.
- `POST /expense-types` `{ name (2–40) }`: `nameKey` is unique across active and archived types, the archived `LEGACY_*` types included (`EXPENSE_TYPE_NAME_TAKEN` `{name}`, the existing type's name as stored). To use an archived type's name, restore it (its old expenses come back with it) or rename it first. `code` is null. Audit `expense_type.create`.
- `PATCH /expense-types/:id` `{ name }`: renaming is allowed for every type, with the same name uniqueness (`EXPENSE_TYPE_NAME_TAKEN`), and the `code` never changes. Audit `expense_type.rename`.
- `POST /expense-types/:id/archive`: a system type (`PETROL`, `OTHER`) gives `EXPENSE_TYPE_LOCKED` `{name}`. Audit.
- `POST /expense-types/:id/restore`: audited.

**Expenses**
- `GET /expenses?from&to&typeId&vehicleId&driverId&includeVoided&cursor&limit`: `Page<ExpenseDto>`.
  - Dates are inclusive `YYYY-MM-DD`; the default is the current calendar month in Asia/Karachi.
  - Sorted by `expenseDate` then `createdAt`, newest first.
- `GET /expenses/summary?from&to`: `ExpenseSummary`.
  - Computed in SQL, excluding voided rows.
  - Months come from `expense_date`. Fuel logs come from `fuel_refills.cost_paisa` (every row in the range, whatever `features.fuelRefills` says), grouped by the Asia/Karachi calendar date of `refill_at` (no 03:00 cut-off, like expense dates). **No HTTP route reads fuel logs from here.**
  - Old summary at expenses.service.ts:23-44: loads every row and groups only by category.
- `POST /expenses` (Idempotency-Key): `{ expenseDate, amountPaisa, typeId, vehicleId?, driverId?, description (1–200, UI label "Note"), receiptFileId? }`.
  - The amount is above 0, whole rupees and at most Rs 1,000,000.
  - The date is at most today's calendar date in Asia/Karachi (`localDate(now)` in shared-utils), with no 03:00 cut-off: at 01:00 on 22 Oct, 22 Oct is allowed and 23 Oct gives `EXPENSE_DATE_IN_FUTURE`. `PATCH /expenses/:id` applies the same rule.
  - The type is active (`EXPENSE_TYPE_ARCHIVED`).
  - The van and driver exist (`NOT_FOUND` with `details.field`).
  - `receiptFileId` is an `EXPENSE_RECEIPT` file uploaded by a super admin (`FILE_NOT_FOUND`).
  - Audit `expense.create`. Old body at expenses.controller.ts:33-41: `body: any`.
- `PATCH /expenses/:id`: the same fields, all optional. A voided expense gives `EXPENSE_ALREADY_VOIDED`. Changing to an archived type is refused; keeping the current one is fine. Audit `expense.update` with before and after. Old update at expenses.service.ts:70-82: spreads the raw body.
- `POST /expenses/:id/void` `{ reason (5–200) }`: sets `voided_*`. A repeat returns 200 `X-Already-Applied`. Audit `expense.void`.
- `DELETE /expenses/:id` is **removed**. Old delete at expenses.service.ts:84-86: a hard delete. The web, which ships with the API, uses void instead.
- The fuel-log detail tab uses the existing **`GET /reports/fuel-consumption?since`** (office; reports.service.ts:160-235 returns safe fields only).
- **Rule:** `ExpensesModule` never imports `WalletModule`. A test asserts that expense writes leave `distributors` and `ledger_entries` unchanged.

### 7.13 Settings, audit, admin summary, reports
- **`GET /settings`** (office): `[{ key, value, default, type, options?, min?, max?, editable, public, updatedAt, updatedBy }]`.
- **`PATCH /settings/:key`** (office): `{ value, reason (5–300) }`.
  - Errors: `SETTING_UNKNOWN`, `SETTING_INVALID_VALUE`, `SETTING_NOT_EDITABLE`.
  - Returns the updated row.
- **`GET /audit-logs?resourceType&resourceId&action&actorUserId&distributorId&from&to&cursor`** (office)
  - Returns `Page<{ id, at, actor: { kind, userId?, name?, label? }, action, resourceType, resourceId, distributorId, reason, diff }>`.
  - `resourceType` matches in any letter case: the writers differ (`Payment`, `order`, the migration's `Distributor`), and a record's page asks with one spelling. `action` matches one action exactly.
  - Today it is capped at 200 (audit-log.service.ts:20-26).
- **`GET /admin/summary`** (office): the Today page and the navigation badges.
  ```
  { topups: { toCheck, oldestWaitingAt, approvedToday: { count, totalPaisa }, waitingForProof /* [b1208] */, oldestReadyAt /* [b1208] */ },
    orders: { needsDriver, oldestNeedsDriverAt, inProgress, placedToday, deliveredToday, costTakenTodayPaisa },
    prices: { missing: [{ distributorId, distributorName, zones }] },
    distributors: { waitingToStart: [{ id, name }] },
    drivers: { onDuty, total } }
  ```
  `costTakenTodayPaisa` is Σ`DEBIT_ORDER` − Σ`CREDIT_ORDER_REVERSAL` for today's business day. `topups.toCheck` = PENDING requests, `oldestWaitingAt` the oldest one's `createdAt`, `approvedToday` as in `GET /admin/topups` (§7.9). `orders.needsDriver` = PENDING or CONFIRMED (`oldestNeedsDriverAt` the oldest `createdAt`); `inProgress` = ASSIGNED or IN_TRANSIT (the board's tabs, §7.6); `placedToday` = orders created in the business day, whatever their status now (later cancels included); `deliveredToday` = DELIVERED with `deliveredAt` in the business day. `prices.missing` = one row per ACTIVE distributor with at least one active zone without its price, sorted by name; `zones` is how many such zones (a count). Distributors waiting to start or suspended are left out (one waiting to start is in `distributors.waitingToStart`). From Inc 2 the body adds `problems: { open, oldestOpenAt }`: the open CUSTOMER_PROBLEM cases and the oldest one's `createdAt` (0 and null when none is open). It feeds the Problems badge, the Today badge and the Customer problems card. [b1208] `problems` counts open cases of every kind (`CASE_KINDS`: customer problems, "Customer had none" and "Not confirmed"). `topups.waitingForProof` is the requests being checked that wait for the shop's screenshot (0 while `topup.proofRequired` is off); `topups.oldestReadyAt` is the oldest request being checked that the office can approve now (it has its screenshot, or the switch is off), else null. `toCheck` and `oldestWaitingAt` keep their meaning (every PENDING request).
- **Reports** (`/reports/*`, office): kept, but hidden on the website: the legacy page is in no menu and opens only at its address, `/reports` (UX_ADMIN §1.2).
  - `ordersByZone` revenue comes from ledger rows (Σ`DEBIT_ORDER` − Σ`CREDIT_ORDER_REVERSAL`) of the zone's orders created since `since`. Today reports.service.ts:8-18 sums `delivery_fee_paisa` across all orders.
  - `driverPerformance` uses `deliveredAt` (reports.service.ts:251); `driverUtilization` counts distinct trips.
  - `since` and `until` take an ISO instant or a `YYYY-MM-DD` date; anything else is 400 `VALIDATION_FAILED`. The reports read only safe user fields.

### 7.14 Socket `/drivers` (drivers.gateway.ts)
- **On connect:** verify the JWT from `handshake.auth.token`, which installed clients already send (useLiveLocation.ts:35-38, useDriversSocket.ts:24-27). Apply the same status, `tv` and locked-role checks. On failure, emit `error {code}` and disconnect: `AUTH_TOKEN_INVALID` (no, bad or expired token), `AUTH_SESSION_REVOKED` (the §3.3 check) or `PERMISSION_DENIED` (any role but DRIVER and SUPER_ADMIN).
- **Rooms:** a DRIVER joins `driver:<id>`. The office joins `office` and receives `drivers:snapshot`. Any other role is disconnected.
- **`location:update` and `online:set`:** DRIVER only. The `driverId` comes from the token; the payload value is ignored. At most one update per 5 seconds: a `location:update` inside the window is dropped with the ack `{ ok: false, code: 'RATE_LIMITED' }`; an early `online:set` is kept and applied when the window ends, so the last state is never lost, unless the driver's session ended meanwhile (an archive, a suspension): then it is dropped. A driver whose user isn't ACTIVE, or who is on leave or off duty, can't go online: the ack is `{ ok: false, code: 'ASSIGN_DRIVER_NOT_AVAILABLE' }` and nothing changes.
- **[launch] Positions over HTTP:** `PATCH /drivers/:id/location` (§7.2), which the driver app uses for every position during a trip or a refill run, on screen and off (its background sharing has no socket, UX_MOBILE §7.2 Live location), is stored as before and then relayed to `office` as `driver:location { driverId, name, lat, lng, at }`, like a socket report. At most one relay per 5 seconds per driver: a report inside the window answers 200 and is stored, but isn't relayed. The relay has its own window, so it never makes a socket `location:update` RATE_LIMITED, nor the other way round. A failed relay is only logged; the answer is still 200.
- **[launch] When to stop:** the answer is `{ ok: true, zoneId, share }`. `share` is true while the driver is on the road for work: a trip of theirs IN_PROGRESS, or a refill of theirs past "Leave store" (EMPTIES_PICKED, AT_STATION or FILLED) with no cylinder received back yet, that started (the trip's `started_at`, the refill's first pickup `picked_up_at`) less than 12 hours ago. When it is false the driver app stops sharing in the background: that is how the phone learns, with the app off screen, that the shop received the refill, the trip was finished or the office aborted it. A run left open (a trip nobody finished, a refill the shop never scanned in) stops counting 12 hours after it started, so it never keeps a phone sharing overnight. The socket's acks are unchanged.
- **Refusals and revoked sessions:** a refused socket gets `connect`, then `error {code}`, then a server disconnect. Browser origins outside `CORS_ORIGINS` are refused; native apps send no `Origin`.
  - A driver's socket is checked again, session and token expiry, on every message it sends, and is dropped when the check fails.
  - An office socket hears every driver, so it is also dropped:
    - when its access token expires;
    - at once when a change made through this API ends its user's session (a suspension, a role change, a password reset, a distributor suspend or a driver archive);
    - otherwise by a check every 30 seconds, so a change made elsewhere ends it within 60 seconds (§3.3).
  - A change through the API re-checks the user's sockets rather than closing them, so a socket opened with the new tokens of one's own password change stays.
  - Before the disconnect the socket gets `error {code}`: `AUTH_TOKEN_INVALID` (expired) or `AUTH_SESSION_REVOKED`. The website then refreshes its session and reconnects with the new token.
- **Broadcasts** go to `office` only. Today `server.emit` sends to everyone (drivers.gateway.ts:51, :58).
- **The office website:** when its socket gets `error {code}` with `AUTH_TOKEN_INVALID` or `AUTH_SESSION_REVOKED` (refused at the handshake or dropped later), it refreshes the session at once (the same single refresh as after a 401) and reconnects with the new token. A refused refresh signs the office user out; an unreachable one is retried after 2, 5, 15 and 30 s; at most 3 fresh tokens are tried in a row while the socket carries no data. `PERMISSION_DENIED` is final (useDriversSocket.ts, driversSocketSession.ts).

---

## 8. Increment 1 state machines, jobs and tests [Inc 1]

### 8.1 Order (Inc 1)
| From | To | Trigger | Who | Money |
|---|---|---|---|---|
| none | PENDING | `POST /orders` | owning distributor | **deduct cost** (DEBIT_ORDER), unless it is 0 |
| PENDING, CONFIRMED | ASSIGNED | assign-driver | office | none |
| ASSIGNED | ASSIGNED | reassign (nothing loaded) | office | none |
| ASSIGNED | PENDING | the office aborts the trip before anything happened on it (§7.7); `trip_id` and `assigned_at` are cleared | office | none |
| ASSIGNED | IN_TRANSIT | the trip's STORE_PICKUP stop departs, or the driver's `PATCH status` IN_TRANSIT (own trip); a trip start alone never moves an order | driver | none |
| ASSIGNED, IN_TRANSIT | DELIVERED | `PATCH status` (own trip) | trip driver | none |
| ASSIGNED, IN_TRANSIT | DELIVERED | manual-delivery + reason | office | none |
| PENDING, CONFIRMED, ASSIGNED, IN_TRANSIT (no hand-over) | CANCELLED | cancel | owning distributor, office | **cost returned only if delivery not started** (CREDIT_ORDER_REVERSAL) |
| ASSIGNED, IN_TRANSIT (started, no hand-over) | FAILED | fail + reason | trip driver, office | none |

- DELIVERED, CANCELLED and FAILED are terminal.
- `fee_status` goes NONE or DEDUCTED at creation, then DEDUCTED → REVERSED (once, on a cancel before the start). There are no other fee changes.
- Orders that existed before the switch-over keep `NONE` (or `DEDUCTED` with `fee_strategy LEGACY_ZONE_PAIR` if the old code charged them) and never move money: a cancel refunds them nothing (§5.5).

### 8.2 Top-up (Payment.status)
| From | To | Trigger | Who |
|---|---|---|---|
| none | PENDING | `topup-requests`, or legacy `topup` | distributor |
| PENDING | PENDING [b1208] | the screenshot added or changed: `POST /payments/:id/proof`, or the legacy `bank-proof` | distributor; no money |
| PENDING | SUCCESS | approve (reference unused, rules in §7.9; [b1208] with its screenshot while `topup.proofRequired` is on) | office; credits once |
| PENDING | REJECTED | reject + reasonCode | office |

A distributor's "Try again" creates a new request, prefilled. `REFUNDED` is unused.

### 8.3 Trip and stop (Inc 1)
- **Trip:**
  - PLANNED → IN_PROGRESS: the driver starts it, or the first arrive, or the first load scan. This sets only the trip's status and `startedAt`; its orders become IN_TRANSIT when the store stop departs (§8.1).
  - IN_PROGRESS → COMPLETED: the driver, once all orders are terminal.
  - PLANNED or IN_PROGRESS → ABORTED: the office with a reason, only before anything happened on the trip, which sends its orders back to Needs a driver (§7.7); or the system when the trip's last open order is cancelled or reassigned **and nothing was loaded or handed over on it** (no `trip.abort` row: the `order.cancel` or `order.reassign` row covers it). [b1208] A shared trip with cylinders loaded stays open: the driver unloads and finishes it.
- **Stop:**
  - PENDING → ARRIVED (arrive) → DONE (depart).
  - Any open stop → CANCELLED (its order is cancelled or reassigned) or FAILED (its order failed).

### 8.4 Refill (Inc 1, no money)
- PENDING → ASSIGNED (office).
- ASSIGNED → EMPTIES_PICKED → AT_STATION → FILLED → RETURNED (the assigned driver).
- RETURNED → COMPLETED (office; no money).
- PENDING or ASSIGNED → CANCELLED (owning distributor only).

### 8.5 Jobs and switch-over
| Job | Schedule | What |
|---|---|---|
| wallet-nightly-check | `@Cron('30 3 * * *', { timeZone: 'Asia/Karachi' })` | For each distributor, the ledger sum must equal the balance and the balance must be at least 0. Any break raises `WALLET_CHECK_MISMATCH` (CRITICAL, resource the distributor, context `{balancePaisa, ledgerSumPaisa, differencePaisa}` with differencePaisa = balance − ledger sum, signed). At most one unresolved (OPEN or ACKNOWLEDGED) alert per distributor: while one exists the job raises nothing new and leaves it as it is. The check and the raise run in one transaction under a per-distributor advisory lock (`pg_advisory_xact_lock(hashtext('wallet-check:' || distributorId))`), so two runs at once (two instances while a deploy overlaps 03:30, or a manual run during the cron) still leave one alert (review23 robustness-jobs-07). It never fixes data and never resolves an alert; the super admin resolves it on the Alerts screen once engineering has repaired the data, and a mismatch still there the next night raises a new one. Every run, clean or not, then writes one audit row `wallet.check` (actor SYSTEM `job:wallet-check`, resourceType `job`, `{checked, mismatches, distributorIds}`), so a clean run is visible in Activity. |
| housekeeping (exists) | `@Cron(HOUSEKEEPING_CRON ?? '0 3 * * *', { timeZone: 'Asia/Karachi' })`: 03:00 Karachi; the env may change the expression, never the zone | unchanged: purges expired OTP codes and old refresh tokens |
| dispatch processor (exists) | on queue | no-op while `dispatch.autoAssign.enabled = false` |

Every `@Cron` passes `{ timeZone: 'Asia/Karachi' }` literally, even where it changes nothing. Job times are fixed in code and don't follow `day.timezone` or `day.cutoffLocalTime`.

**Switch-over checklist** (staging first, then prod):

As shipped, the deploy is two releases on branch `release/pilot` (the steps are in DEPLOY_RUNBOOK.md):
- release 1 is step 2;
- release 2 carries steps 4, 9 and 10 in one deploy. One `migrate deploy` applies inc1a, inc1b, inc2, inc3, users_app_seen, flat_delivery_cost and [b1208] owner_batch_1208, after the checks of step 3 (`docs/pilot/release2-ready.sql`). [b1208] The owner's batch adds the over-the-air JS 0.1.2, whose minimum is raised before `confirmation.enabled` goes on (step 10; DEPLOY_RUNBOOK release 2, steps 1, 8 and 9).

1. The owner confirms what is live (AWS or Railway) and whether it holds real data. Run the restore drill of DATA_MODEL §2.6 on the test server and record its times. Take a snapshot. On AWS, bring the host up to date before any deploy:
   - copy `infrastructure/aws/docker-compose.aws.yml` and `Caddyfile` to `/srv/smartfleet/`. The host's copies are hand-edited: deploy.sh refuses a compose file that doesn't take the service's image from `IMAGE_PROD` / `IMAGE_STAGING`, and Caddy must serve `api.smartfleetpk.com` and `staging.smartfleetpk.com`;
   - write `/srv/smartfleet/deploy.env` with `RDS_INSTANCE_ID=<the prod RDS instance>` (and `AWS_REGION` when it isn't ap-southeast-1);
   - give the instance role `rds:CreateDBSnapshot` and `rds:DescribeDBSnapshots` on that instance;
   - in GitHub, set the variable `STAGING_WEBSITE_ORIGIN` (the staging website's origin) for the smoke suite.

   From now on deploys go by commit: deploy-staging deploys the full SHA it resolves, and promote-prod takes only a full 40-character SHA that passed CI and was deployed to staging (DATA_MODEL §2.5).
2. Deploy the baseline release (DATA_MODEL §2.3).
3. Finish or cancel every open order, refill and transfer, while the old API still allows it (once inc1a runs with `features.transfers` off, transfer writes get 403 `FEATURE_DISABLED`); a transfer can also be closed by SQL. Open orders left in place would deliver with no cost (`fee_status NONE`). Then run these checks; before step 4 each must return no rows:
   - `SELECT id FROM transfers WHERE status IN ('REQUESTED','IN_TRANSIT') AND driver_id IS NOT NULL;`
   - `SELECT u.id, u.phone, u.role FROM users u WHERE (u.role = 'DISTRIBUTOR' AND NOT EXISTS (SELECT 1 FROM distributors d WHERE d.user_id = u.id)) OR (u.role = 'DRIVER' AND NOT EXISTS (SELECT 1 FROM drivers r WHERE r.user_id = u.id));`

   A row the second query finds is a legacy sign-in whose role has no profile row. It gets no tokens after the switch-over (§7.1), so sort each one out by hand first: suspend it, with a reason.
4. Before deploying, update `/srv/smartfleet/.env.staging` and `.env.prod` (on Railway, the service variables) from the new templates (infrastructure/aws/.env.*.example):
   - `APP_ENV`;
   - `BULLMQ_PREFIX` (`sf-staging`, `sf-prod`);
   - `CORS_ORIGINS`, which replaces the unused `ALLOWED_ORIGINS`: the website origin copied from the address bar, `https://admin.smartfleetpk.com` on prod;
   - 64-hex `ENCRYPTION_KEY` and `BLIND_INDEX_KEY` (`openssl rand -hex 32`, different per environment).

   No `REPLACE_` value may remain. deploy.sh checks the file against the boot guards before it migrates and stops on the `BOOT_REFUSED` line, with the database untouched.

   Then deploy inc1a with the Inc 1 API and website together; on prod, deploy.sh takes an RDS snapshot and waits for it before migrating.

   Check that `GET /api/v1/health` reports the deployed SHA as `version`, and that a CORS preflight from the website origin is allowed: `curl -si -X OPTIONS https://<api host>/api/v1/auth/login -H 'Origin: <website origin>' -H 'Access-Control-Request-Method: POST'` must answer with `Access-Control-Allow-Origin: <website origin>`. The staging smoke suite checks both.

   Publish the mobile JS over the air. A rollback from here is a forward fix or a restore of that snapshot, never just the previous image (DATA_MODEL §2.6).
5. Set `topup.account` and `support.phone` with the settings CLI. [2026-12-12] `topup.account` is optional now: set it only if the owner asks for a bank account to be shown; on live it stays null.
6. Ops checks each `OPENING_BALANCE` row against the bank.
7. Create missing stores. Set the delivery price for each distributor in each pilot zone. Activate the distributors.
8. Create the two named super admins with the CLI `npm run users:create-office`. The seeded ADMIN stays refused by `auth.lockedRoles`. Signed in as one of them, suspend the seeded SUPER_ADMIN "LPG Super Admin" (+923000000000) with `PATCH /users/:id/status`; on live also suspend "Test Distributor" (+923001111111, `PATCH /distributors/:id/suspend`) and archive "Test Driver" (+923002222222, `DELETE /drivers/:id`), each with a reason. On the test server those two may stay as test logins.
9. In the next release: inc1b. As built, inc1b ships in the first Increment 2 deploy together with `inc2_driver_flow` (DATA_MODEL §3.5, §4.4):
   - before deploying, set `PUBLIC_LINK_BASE_URL`, `CONFIRM_LINK_SECRET` and `MESSAGING_PROVIDER` in both env files (§3.7; the templates carry them), and finish every run in progress with the Increment 1 apps;
   - `migrate deploy` applies inc1b, then inc2. If the inc2 pre-check blocks (a run in progress), inc1b is already committed and the Increment 1 code runs fine on it: finish the runs, `prisma migrate resolve --rolled-back <folder>`, then deploy again;
   - `confirmation.enabled` stays false until the owner switches it on (ADR-15); set `support.phone` first (§9.1).
10. **The Inc 2/3 apps, over the air, before the first Inc 2 run** (review23 contract-compat-01, contract-compat-02). The scan flow comes with the Inc 2/3 server (`features.scanFlow` is true from the Inc 2 release; it has no switch), and the 0.1.0 screens can't finish a run that takes a cylinder back, or a refill. In this order:
   - before the deploy: finish every run, and finish or cancel every refill past PENDING, with the 0.1.0 apps (the inc3 pre-check refuses an open one); tell every pilot user the app will update;
   - deploy the server, then at once switch `dayEnd.enabled` off (`PATCH /settings/dayEnd.enabled { value: false, reason }`; it is on by default in the Inc 3 build); `confirmation.enabled` stays off. Until the next steps are done, no run starts;
   - publish the over-the-air update (JS release 0.1.1, apps/mobile/src/api/release.ts; it sends `X-App-Version: 0.1.1`);
   - set `app.minVersion.distributor` and `app.minVersion.driver` to 0.1.1. A phone still on the 0.1.0 JS then gets 426 `APP_RESTART_TO_UPDATE` on every call, and nothing else changes for it (no run starts until this step is done);
   - every pilot phone, shop phones first: close the app fully and open it again (it applies the update at start), and use it once;
   - **one look at the office website** replaces the phone-by-phone check: on the Distributors and Drivers pages each pilot shop and driver shows "App: up to date" once their phone has called with the 0.1.1 JS (refresh the page). "App: needs update" names a phone whose last call came from the old JS, and "App: not opened yet" one not used since the deploy: restart that phone (Help on it shows "App version 0.1.1 · update <id>" once updated). The server records each user's latest app on every signed-in call, also a refused one (§1.2, §1.4 `AppStatus`); go on only when every pilot row is up to date;
   - only then: set `support.phone` and switch `confirmation.enabled` on (ADR-15, the owner's call), and switch `dayEnd.enabled` back on.
   - [b1208] With the owner's batch the release is JS 0.1.2 and the minimum is raised to 0.1.2 in the same place of this order. Why before confirmation: a 0.1.1 driver app has no "Customer's OK" step, so nobody would send its customers' links, and with `confirmation.noAnswerAtTripEnd` on its trip finishes would open no-answer problems. Leave `confirmation.noAnswerAtTripEnd` off until the owner decides (DECISIONS ADR-15), and add the cylinder makers before shops add cylinders.

### 8.6 Contract tests that gate Inc 1 (CI PostGIS and Redis services)
**Top-ups**
- Approving the same top-up twice, including in parallel, credits once.
- A reused bank reference gives 409.
- The webhook gives 410 and leaves the payment unchanged.
- A bank amount different from the request: `CREDIT_BANK_AMOUNT` credits the bank amount, and `REJECT` gives 409.

**Orders and the wallet**
- Two parallel orders can't spend more than the balance, and the balance never goes negative.
- Placing an order deducts exactly once. A retry with the same Idempotency-Key returns the first order, with one ledger row.
- A missing price gives 422 at add-address, quote and order. The cost is the zone's one cost per order, whatever cylinders the order holds.
- Cancels:
  - a cancel before the start reverses once (a double cancel still writes one reversal row);
  - a cancel after the first load scan reverses nothing;
  - a cancel racing a load scan gives either a refund and no load, or a load and no refund, never both;
  - `confirmRefundPaisa` mismatch gives 409.
- FAILED before the start gives 409. DELIVERED, FAILED, refill complete and expense writes never create ledger rows.
- Delivered is recorded once. A driver not on the order's trip gets 404 `NOT_FOUND`; a distributor calling a driver route gets 403 `PERMISSION_DENIED`. Reassigning closes the old trip and stop. Assignment uses the home store.

**Access**
- CLIENT and ADMIN logins are refused, and the OTP endpoints give 403. A suspended user's token is refused within 60 seconds.
- A socket without a token is disconnected, and an open office socket is dropped when its token expires or its session ends. A driver can't move another driver's location. A DISTRIBUTOR can't call `/custody/scan`.
- No response anywhere contains `passwordHash`, `cnic`, `cnicEncrypted`, `cnicIndex`, `codeHash` or `tokenHash`. A test crawls the GET routes with seeded data.

**Shared rules**
- Every `ErrorCode` has an HTTP status, English text, and an `errors.<CODE>` key in both apps.
- The nightly check is clean after all of the above.

---

## 9. Increment 2: driver flow, store receive, cases, confirmation [Inc 2]

### 9.1 What changes
- The migration (DATA_MODEL §4) and the settings marked Inc 2 in §6.
- `GET /app/config` reports `features.scanFlow = true`.
- Raise `app.minVersion.driver` and `.distributor` to the over-the-air JS release (0.1.1) once every pilot phone shows it on Help, before the first Inc 2 run and before switching `confirmation.enabled` and `dayEnd.enabled` on (§8.5 step 10). This build ships no 0.2.0 APK; when it ships it raises the minimum again (UX_MOBILE §7.0).
- Set `support.phone` before switching `confirmation.enabled` on: the link's not-found page shows it.

### 9.2 Holder rules (ScanService). Every move is one scan; every cylinder has one holder.
**Common steps, in order:**
0. Body: 400 `VALIDATION_FAILED`; a TAKE_BACK without `returnState` gives 400 `SCAN_RETURN_STATE_REQUIRED`. `toCustodyType` and `toCustodyId` are refused (field code NOT_ALLOWED); other unknown fields are dropped.
1. Context and ownership (404): the trip is the caller's and `stopId` is one of its stops (driver); DISTRIBUTOR exact (store); the refill's assigned driver (refill).
2. A resend with the same `scanId` by the same actor returns the recorded scan: 200, result ALREADY_RECORDED, `Idempotent-Replay: true`, even if a rule below would now refuse it. The same `scanId` with another cylinder or action gives 409 `SCAN_ID_REUSED`. [b1208] "The same cylinder" means one of the cylinders the code could name (`cylinderCandidates`), so a resend is the same with or without its `makerId`.
3. Driver scans: a LOAD first locks the trip's orders `FOR UPDATE` (the rows a cancel or a reassign locks; locks are always taken orders first, then the trip, then the cylinder). The trip must be PLANNED or IN_PROGRESS (409 `SCAN_TRIP_CLOSED`), the stop PENDING or ARRIVED (409 `SCAN_STOP_CLOSED` `{currentStatus}`), and the action must fit the stop: LOAD only at the STORE_PICKUP stop, HANDOVER, TAKE_BACK and [b1208] UNDO_HANDOVER only at a DELIVERY stop (403 `SCAN_EVENT_NOT_ALLOWED`). Refill scans: the phase must fit the refill's status (409 `REFILL_WRONG_STEP` `{currentStatus}`, §10.1).
4. `entryMethod = TYPED` while `custody.typedEntry.enabled` is false: 403 `FEATURE_DISABLED`, before any lookup.
5. Resolve the code. [b1208] Through the one resolver of §11.8 (`resolveCylinder`, R3): the old label's exact QR value, whoever owns it; the full old number `AG-C0042`; the stamped serial (bare, or with the maker's short name, `FAS 240225`); and, for a typed entry only, the short old forms `42`, `0042`, `C0042` of the run's distributor (driver, refill) or the caller's (store). An optional `makerId` keeps that maker's cylinders only. A serial two makers share, one of them the run's distributor's, gives 409 `CYLINDER_PICK_MAKER` `{serial, makers}` (driver and refill scans add `progress`; nothing moves, so the resend with `makerId` is a normal first scan). A code part naming another distributor, the order-style `AG-0042`, an unknown or unmatched `makerId`, or no match gives 404 `SCAN_CYLINDER_UNKNOWN`.
6. Lock the cylinder `FOR UPDATE`.
7. Owner: the cylinder belongs to the run's distributor (store: the caller), else 409 `SCAN_WRONG_OWNER`.
8. The same move again under a new `scanId` returns 200, result ALREADY_RECORDED, `X-Already-Applied: true`, and writes nothing: LOAD when the cylinder's last move is a LOAD [b1208: or an undo] on this trip and it is still on the trip's van; HANDOVER when it has a GIVEN row on this stop; TAKE_BACK when it has a TAKEN_BACK row on this stop (the first `returnState` stays); [b1208] UNDO_HANDOVER when it has no GIVEN row on this stop and its last move is a HANDOVER_UNDONE at this stop; STORE_RECEIVE when it is already in the caller's store; refill PICKUP when it has an open line on this refill; refill FILL when its line already has `filled_at`.
9. FAULTY or LOST: 409 `SCAN_CYLINDER_BLOCKED` for LOAD, HANDOVER and refill PICKUP. TAKE_BACK, [b1208] UNDO_HANDOVER and STORE_RECEIVE go ahead and never change a FAULTY or LOST state.
10. The action's own rules, in the order its row below lists them.
11. Write the event: actor, trip, stop, order, source, states and lat/lng. Update the cylinder and `last_event_id`. A typed entry writes `source = TYPED` plus audit `custody.typed_entry`; refusals and repeats write neither.

**The responsible driver** is the driver of the trip or refill of the latest event that moved the cylinder **onto** a van (LOAD, TAKE_BACK, refill PICKUP, an office manual take-back onto the trip's van, or [b1208] an undo of a hand-over) since the cylinder last entered a store. While the cylinder is in a store there is none: the store's scan IN ends it. There is also none when no such event exists (registered and never loaded, or handed straight from the store by an office manual delivery). A move that keeps the holder (a refill FILL, an approved day-end SET_STATE or MARK_LOST fix) puts nothing onto a van: it is passed over, whoever made it (review23 holder-scans-03).

| Action (event code) | Who | From → To | Rules and errors |
|---|---|---|---|
| LOAD (SCAN_OUT) | the trip's driver, at its STORE_PICKUP stop | STORE (the home store) → VEHICLE (`trip.vehicleId`) | In the home store (`SCAN_NOT_AT_STORE` `{store}`). FULL (`SCAN_NOT_FULL`). The size is still needed: loaded below needed for its size, with loaded and needed as in §9.3 (`SCAN_LOAD_NOT_NEEDED`). Auto-starts the trip; its orders don't change (§8.1). **Each LOAD stamps `load_started_at` on every open order of the trip that has none yet** [b1208 wording: an order that joined after loading began is stamped by the next load, §5.5] under the step 3 row locks; cancelled orders aren't counted, and `load_started_at` is never cleared. |
| HANDOVER (DELIVERED) | the trip's driver, at the order's DELIVERY stop (the first scan sets `arrivedAt`) | VEHICLE → CLIENT (`order.clientId`) | If its last move onto `trip.vehicleId` was a TAKE_BACK (scanned or office): `SCAN_TAKEN_BACK_NOT_UNLOADED` (it must go to the store first). Otherwise it must be on `trip.vehicleId` with a LOAD on this trip, or [b1208] an undo on this trip, as its last move onto the van ("loaded on this run", `LOADED_ON_RUN_EVENTS`; `SCAN_NOT_ON_YOUR_VAN`: no IN, no OUT; this also refuses a cylinder left from an earlier run or picked up for a refill). FULL (`SCAN_NOT_FULL`). Size in the order (`SCAN_SIZE_NOT_IN_ORDER`). Given below fullCount (`SCAN_COUNT_REACHED`). The state **stays FULL**; today custody.service.ts:35 sets EMPTY. Writes a `stop_cylinders` GIVEN row. |
| TAKE_BACK (PICKED_UP_EMPTY) | the trip's driver, at a DELIVERY stop | CLIENT → VEHICLE (`trip.vehicleId`) | With this customer, `order.clientId` (`SCAN_NOT_WITH_THIS_CUSTOMER`). Not given on this visit (`SCAN_GIVEN_THIS_VISIT`, [b1208] "You just delivered this one. Given by mistake? Tap Undo."). The state becomes `returnState`; FAULTY and LOST stay as they are. Writes a TAKEN_BACK row with the tapped `returnState`. (`returnState` itself is checked with the body, step 0.) |
| UNDO_HANDOVER (HANDOVER_UNDONE) [b1208] | the trip's driver, at the order's DELIVERY stop, before the visit is finished | CLIENT → VEHICLE (`trip.vehicleId`) | **A real read** (ADR-13, ADR-26): the driver scans the cylinder in his hand, or types it; source SCAN for a QR read, TYPED for a typed one (with step 4's gate and the `custody.typed_entry` audit). In order: the order not yet DELIVERED (a 0.1.0 Delivered tap that left its visit open: `SCAN_STOP_CLOSED {currentStatus: 'DELIVERED'}`); a GIVEN row of this cylinder on this stop (`SCAN_NOT_GIVEN_THIS_VISIT`, with `progress`); still with this customer by that hand-over, its last move (`SCAN_NOT_WITH_THIS_CUSTOMER`). The state is kept (Full); the visit's GIVEN row is deleted, and the DELIVERED event stays in the history. The cylinder may be handed over again on this trip (HANDOVER above); it can never be taken back on this visit. Audit `order.handover_undo` (+ `entryMethod`). No money. |
| STORE_RECEIVE (SCAN_IN) | DISTRIBUTOR (shop app) | VEHICLE (any van) → STORE (the caller's home store) | On a van (`SCAN_NOT_ON_A_VAN`). The state is unchanged, FAULTY and LOST included. Returns always go into the owner's one store, the caller's; no body field can name a store (ADR-13). In Inc 3, a cylinder on an open refill line completes that line (§10.1). |
| OFFICE_MANUAL_DELIVERY (DELIVERED, MANUAL) | office | VEHICLE (the trip's van) or STORE (home store) → CLIENT | A reason is required. The sizes and counts must equal the order lines exactly. Optional taken-back cylinders go CLIENT → the trip's van (PICKED_UP_EMPTY, MANUAL). Full rules in §9.5. |
| REGISTER (REGISTERED) | office (bulk-register); [b1208] the shop or the office (`POST /cylinders/register`), the setup file | none → STORE (home store) | Bulk register: allocates `short_no` (an old label). Starts FULL or EMPTY (`state`, default FULL). The body can't choose the holder (§7.2). [b1208] A registration by maker + serial allocates no `short_no` and writes the event with source SCAN (a QR read) or TYPED, or REGISTRATION from the setup file (§11.8). |

No pilot route marks a cylinder FAULTY or LOST before the Inc 3 day-end fixes; tests set these states in fixtures. Only an approved day-end fix changes them.

### 9.3 Driver endpoints (DRIVER exact, own trip; another driver's trip gives 404, any other role 403, §3.2)
```ts
StopProgressCylinder = { code /* the old QR value, else the stamped serial: what a scan sends */; shortNo: number | null;
  shortCode /* [b1208] the label */; makerId: string | null /* [b1208] */; sizeLabel }
StopProgress = { type: 'STORE_PICKUP'; lines: { cylinderTypeId; sizeLabel; needed; done }[]; doneCount; neededCount; complete: boolean }
             | { type: 'DELIVERY'; give: { lines: { cylinderTypeId; sizeLabel; needed; done }[]; doneCount; neededCount; complete;
                                           items: (StopProgressCylinder & { cylinderTypeId })[] /* [b1208] */ };
                 takeBack: { expected; count; byState: { EMPTY; PART_FILLED; FULL }; items: (StopProgressCylinder & { state })[];
                             unlabelled: { cylinderTypeId; sizeLabel; state; count }[] }; canFinish: boolean; blockers: { code; details }[] }
ScanResult = { result: 'RECORDED' | 'ALREADY_RECORDED'; scan: { scanId; action; at };
  cylinder: { id; code; shortNo; shortCode; size: { id; label }; state; holder: { type; label } }; stop: { id; type; progress: StopProgress } }
```
For STORE_PICKUP, per size: `needed` is the Σ `fullCount` of the trip's orders that aren't CANCELLED or FAILED ([b1208] every order on the trip, joiners included; a DELIVERED order counts what it was given, not what it ordered), and `done` (loaded) counts the cylinders whose latest LOAD [b1208: or undo] is on this trip and that haven't gone back into a store since (on the van, or handed over on this trip). LOAD events are not counted, so a cylinder the store has taken back off no longer counts. `neededCount` = Σ `needed`, `doneCount` = Σ min(`done`, `needed`), and `complete` is `done ≥ needed` for every size. For DELIVERY, `takeBack.expected` is the order's Σ `expectedReturnCount`, [b1208] lowered by the fulls not given: per size max(0, `expectedReturnCount` − max(0, `fullCount` − given)), summed (the effective expected, ADR-26; it moves with every give and undo); `takeBack.count` = `items.length` + Σ `unlabelled.count`, `byState` counts both, and `items[].state` is the tapped `returnState`. Unlabelled returns have no holder: they never appear on the van, in `GET /store/incoming`, in `TRIP_VAN_NOT_EMPTY` or on the day-end sheet.

[b1208] `give.items` lists the cylinders handed over on this visit, oldest first (the Delivered list; each can be undone while the visit is open). `canFinish` is true while the stop is open and at least one cylinder is given (fewer than ordered asks why); `blockers` is `[{ code: 'DELIVERY_NONE_GIVEN', details: { ordered } }]` while nothing is given, else `[]`. Every `shortCode` is the label (§1.1).

Scan errors carry `details.progress`, so the screen still shows "3 of 5" after a refusal. The checks run in the order of §9.2 (steps 0 to 11).

- **`GET /driver/home`** returns, in one request:
  ```
  { businessDate, onDuty, vehicle: { id, plateNo } | null, van: { full, empty, partFilled },
    activeTrip: TripSummary | null, nextTrips: TripSummary[], doneToday: number }
  ```
- **`GET /trips/:tripId`** returns the existing shape plus `stops[]: { id, seq, type, status, title, address, location, progress }`, `van` and `allowedActions`. [b1208] A DELIVERY stop adds `confirm: StopConfirmDto | null` (its customer's OK, §9.7; null before the finish, while confirmation is off, or with no row), and `van.cylinders[]` adds `outForDelivery` (§9.13).
- **`GET /trips/:tripId/stops/:stopId`** returns `{ stop, order: OrderDto | null, progress }`. A DELIVERY stop whose order is no longer on this trip (reassigned to another driver) answers 404 `NOT_FOUND`, like a stop that isn't the caller's (`canSeeOrder`, §3.2). The trip's other stops still read, and `GET /trips/:tripId` still lists that stop as CANCELLED with its own title and address (review23 security-03).
- **`POST /trips/:tripId/scans`**: `{ scanId, stopId, action: 'LOAD' | 'HANDOVER' | 'TAKE_BACK' | 'UNDO_HANDOVER' [b1208], code, entryMethod: 'QR' | 'TYPED', returnState?, makerId? [b1208], lat?, lng? }`. `returnState` is required only for TAKE_BACK. `makerId` names the maker after "Which maker?" (§9.2 step 5). `toCustodyType` and `toCustodyId` are refused (400); other unknown fields are dropped. Returns 201 with result RECORDED for a new move. A resend with the same `scanId` returns 200 with result ALREADY_RECORDED and `Idempotent-Replay: true`; the same move again with a new `scanId` (§9.2 step 8) returns 200 with result ALREADY_RECORDED and `X-Already-Applied: true`. Neither writes anything; `scan` is the recorded scan `{ scanId, action, at }`, and `cylinder` and `progress` are as they are now.
- **`PUT /trips/:tripId/stops/:stopId/unlabelled-returns`**: `{ items: [{ cylinderTypeId, state: 'EMPTY' | 'PART_FILLED' | 'FULL', count }] }`, at most 20 items, `count` 0–30, one item per size and state (400 `VALIDATION_FAILED`, DUPLICATE_ITEM). It replaces the stop's whole list, so it is idempotent: a count of 0, or a size and state left out, means none, and no row is kept. Only at an open DELIVERY stop of the caller's open trip (403 `SCAN_EVENT_NOT_ALLOWED` at the STORE_PICKUP stop; 409 `SCAN_STOP_CLOSED` once the stop is finished; 409 `SCAN_TRIP_CLOSED`). An unknown size gives 404 `NOT_FOUND` `{field}`. The first PUT at a PENDING stop sets `arrivedAt`, like a first scan. Returns 200 `{ progress }`. Unlabelled returns count as taken back but never get a holder (ADR-13).
- **`POST /trips/:tripId/stops/:stopId/finish`**
  - **STORE_PICKUP** ("Done loading"): what is loaded per size (`done`) must be at least what the trip's orders need (`needed`, as above), else 409 `LOAD_INCOMPLETE` `{total: neededCount, done: doneCount, lines}`. Spares left by an order cancelled after loading don't block it. [b1208] An order that joined the trip counts, so a join can turn an earlier complete load into `LOAD_INCOMPLETE` (the app refreshes the trip). Sets `departedAt`, and the trip's ASSIGNED orders become IN_TRANSIT with `onTheWayAt`.
  - **DELIVERY** ("Finish visit"): body `{ takeBackShort?: { reasonCode: TakeBackShortReason, note? }, giveShort?: { reasonCode: GiveShortReason, note? } [b1208] }` (`finishStopSchema`; OTHER needs a note of 3–300 characters). [b1208] The checks and effects run in this order, under the locks order → trip → stop (U-19):

    | Step | Rule |
    |---|---|
    | 1 | A DONE stop answers as a repeat (below; the office's manual delivery of it is 409 `ORDER_INVALID_TRANSITION`). A stop or trip that isn't open: the refusals as before. |
    | 2 | The give check. The 0.1.0 Delivered tap and depart keep the full rule: given per size must equal `fullCount` (409 `DELIVERY_SCANS_INCOMPLETE` `{missing: [{sizeLabel, needed, given}]}`). This route: nothing given is 409 `DELIVERY_NONE_GIVEN {ordered}` (use "Could not deliver"); fewer than ordered without `giveShort` is 409 `GIVE_SHORT {ordered, given}`; a full give ignores `giveShort`. More than ordered can't happen (`SCAN_COUNT_REACHED` at the scan). |
    | 3 | The take-back check, against the effective expected (`takeBack.expected` above): taken back (`takeBack.count`: labelled plus unlabelled) below it, without `takeBackShort`, is 409 `TAKE_BACK_SHORT {expected, taken}`. The 0.1.0 depart records OTHER with `oldApp`; the 0.1.0 tap keeps the visit open (§9.12). |
    | 4 | The order becomes DELIVERED (`delivery_method = 'SCANNED'`), whatever was given: an order is complete at its door. |
    | 5 | If `confirmation.enabled`, the confirmation row is created (a text only while `confirmation.autoSms` is on, §9.7). |
    | 6 | Unless the visit stays open: the reasons on the order (`give_short_*`, `take_back_short_*`), the stop DONE with its notes JSON `{takeBackShort?, giveShort?}`, the audit `order.delivered_short` when short, and, on this route with `takeBackShort.reasonCode = CUSTOMER_HAD_NONE`, one `CUSTOMER_HAD_NONE` problem (§9.6). |
    | 7 | The trip starts if it was PLANNED; after commit, any text is sent. |

    All in one transaction: a problem that can't be raised rolls the finish back. **No money**: a short delivery moves none and raises no alert.
  - Response: `{ order: OrderDto | null, nextStopId, confirm? [b1208] }` (`order` is null for the STORE_PICKUP stop). [b1208] A DELIVERY finish adds `confirm: StopConfirmDto | null`, the visit's customer OK (null while confirmation is off or with no row): the driver app then opens its "Customer's OK" step, where the driver sends the link himself (§9.7). The STORE_PICKUP answer is unchanged.
  - A repeat on a stop already DONE returns 200 with `X-Already-Applied` and the same body, whatever the new body. A CANCELLED or FAILED stop gives 409 `SCAN_STOP_CLOSED` `{currentStatus}`.
- **`POST /orders/:id/fail`**: as §7.6. The loaded cylinders stay on the van until the store receives them.
- **`POST /trips/:tripId/finish`** ("Finish trip"): `{ leftoverReason? }`.
  - Every stop must be DONE, FAILED or CANCELLED (409 `TRIP_STOPS_OPEN`).
  - The van must be empty: 409 `TRIP_VAN_NOT_EMPTY` `{count, cylinders: [{shortCode, sizeLabel, state, came: 'TAKEN_BACK' | 'NOT_DELIVERED' | 'SPARE'}], leftoversAllowed}`. SPARE is a cylinder loaded for an order cancelled after loading, more than the run needs, or loaded on another run that no longer needs it: an earlier run, or one whose order was cancelled or failed. A cylinder another open run of the same van is still taking to its customers (out for delivery, §9.13) isn't the finishing run's and isn't listed. Neither are cylinders on an open refill line (Inc 3, §10.1), nor a cylinder an approved day-end fix marked lost on the van with no move since (§10.5) (review23 holder-scans-02, holder-scans-05).
  - `leftoverReason` is 5–300 characters after trimming (else 400 `VALIDATION_FAILED`). With `trip.allowFinishWithLeftovers` off, a van that isn't empty is refused whatever the body (`leftoversAllowed: false`). With it on, a finish without `leftoverReason` is refused with `leftoversAllowed: true`, so the app asks for one; with it, the trip becomes COMPLETED with `leftover_reason`, the cylinders stay on the van until the store receives them, and a `VAN_NOT_EMPTY` alert is raised or updated (one per van, §9.9). A reason sent with an empty van is ignored.
  - The legacy `PATCH /trips/:id/status COMPLETED` maps here, with its `reason` used as `leftoverReason`.
  - [b1208] **The trip-end safety net** (`closeUnansweredForTrip`) runs right after the COMPLETED update, in the same transaction, on both routes and with leftovers too, **only while `confirmation.noAnswerAtTripEnd` is on** (and `confirmation.enabled`). Off, the default (owner question Q1), it does nothing. On, every order of the trip whose link is PENDING or EXPIRED, unanswered and not yet marked gets the no-answer mark (source TRIP_FINISHED, the finisher) and one "Not confirmed" problem (§9.7), the links locked in id order after the trip row.
  - A repeat on a COMPLETED trip returns 200 with `X-Already-Applied`; an ABORTED trip gives 409 `TRIP_INVALID_TRANSITION` `{currentStatus: 'ABORTED'}`.

### 9.4 Store endpoints (DISTRIBUTOR exact; shop app)
- **`POST /store/scans`**: `{ scanId, code, entryMethod, makerId? [b1208] }`. The action is RECEIVE. `toCustodyType` and `toCustodyId` are refused (400); other unknown fields are dropped, so the body can never choose a store. [b1208] The code resolves as in §9.2 step 5 with the caller's shop in context; a serial two makers share answers 409 `CYLINDER_PICK_MAKER {serial, makers}` (no `progress`).
  - Returns a `ScanResult` plus `fromVan: { plateNo, driver: { id, name } }` and `receivedToday: { count, bySize }`.
- **`GET /store/incoming`** returns:
  ```
  { vans: [{ vehicle: { id, plateNo }, driver: { id, name, phone }, trip: { id, status } | null,
             cylinders: [{ shortCode, sizeLabel, state, came /* TAKEN_BACK | NOT_DELIVERED | SPARE | REFILL (Inc 3) */,
                           from: { clientName, orderShortCode } | null, refill: { shortCode } | null }],
             counts: { total, received, bySize } }] }
  ```
  It covers the caller's cylinders coming back on any van: cylinders out for delivery aren't listed (§9.12, §9.13). A cylinder an approved day-end fix marked lost on the van, with no move since, isn't listed: nobody can bring it back. If it is found, the store can still receive it (typed if the label is gone) (review23 holder-scans-05).
- **`GET /store/stock`**: what is in the store, by size and state, counted from cylinders (not `inventory_lots`). [b1208] It adds `needsStamps`: the cylinders in the caller's store that have no stamps yet (old labels), for the shop's Cylinders screen (UX_MOBILE S21): the info card "{{count}} with old labels", with "Scan them to add stamps." under it.
- **`GET /cylinders/:code/history`** (DISTRIBUTOR or office; a DRIVER gets 403 `PERMISSION_DENIED`; another distributor's cylinder gives 404 `NOT_FOUND` through `canSeeCylinder`) [b1208: `?makerId=` optional] returns:
  ```
  { cylinder, holder: { type, label, since, responsible: { userId, name, role: 'DRIVER' } | null /* the §9.2 rule */ },
    events: [{ at, action /* the CylinderEventType */, from, to /* holder labels */, actor: { name, role }, order: { shortCode } | null,
               refill: { shortCode } | null, source, returnState, reason }] }
  ```
  `:code` is a QR value or a cylinder number. The owning distributor may type `42`, `0042`, `C0042` or `AG-C0042`; the office needs the QR value or the full `AG-C0042` (§1.1). No match: 404 `NOT_FOUND`. [b1208] `:code` may also be a stamped serial or a label (`240225`, `FAS 240225`), resolved by the one resolver as a lookup (§11.8): the shop within its own cylinders, the office across every shop. A serial two makers share answers 409 `CYLINDER_PICK_MAKER {serial, makers}` (maker names only, never a shop), answered by `?makerId=`. `cylinder.shortCode` is the label, and the answer adds `cylinder.stamps` (`CylinderStampsDto { maker, serial, testDate 'YYYY-MM', tareKg, needsStamps, oldLabel }`: for an old label the stamps are null and `needsStamps` true; `oldLabel` is `AG-C0042` while it has an old number) and `cylinder.distributor { id, code, businessName }`.
  `holder.since` is the time of the newest move that changed the holder. A refill FILL and a day-end SET_STATE or MARK_LOST fix keep the holder, so they don't move it. With no holder change at all, it is the time of the newest move (review23 holder-scans-08).
- **`PATCH /clients/:id`** (own; another distributor's customer, or an unknown id, gives 404 `CLIENT_NOT_FOUND`): `{ name?, phone?, notes?, secondPhone? [b1208] }`. The addresses can't be changed here (add-only, §7.4). The phone is normalised and unique (checked under the same distributor-row lock as `POST /clients`). [b1208] `secondPhone`: absent leaves it as it is, except that a new main number equal to it clears it (an older app moving the main number onto the second); `null` or blank removes it; a number must be a mobile (400 `INVALID_PHONE`), differ from the main number after the change (400 `SAME_AS_MAIN`, checked inside the transaction) and not be a staff login's (409 `CLIENT_PHONE_IS_STAFF {field: 'secondPhone'}`, checked only when the second number changes). The `client.update` audit's `changed` may hold `secondPhone`. [b1208] **`confirmationNeedsNewLink` is deprecated and never sent**: the shop no longer makes links, and every send resolves the main number from the customer's current phone, so a fixed number is used by the next send (§9.7). The type keeps the key so 0.1.1 shop builds compile; their card never offers "Make a new link".
- **`GET /alerts/mine[?type=]`**: the caller's open cases as `{ items: CaseDto[], nextCursor }` (§9.6). [b1208] Without `type`, `CUSTOMER_PROBLEM` only (what the 0.1.1 shop app always saw); `type=CASES` every kind, or one kind; an unknown `type` is 400 `VALIDATION_FAILED`.
- **[b1208] `GET /clients/:id/contacts`** (the owning DISTRIBUTOR, or the office reading; another shop's or an unknown customer 404 `CLIENT_NOT_FOUND`): `ClientContactDto[]`, the customer's active other people, newest use first (at most 10): `{ id, name, phoneE164, addedBy: { id, name } | null, addedAt, lastUsedAt, lastAnswer: { answer, at, orderShortCode } | null, staff /* the number now belongs to a staff login */ }`.
- **[b1208] `DELETE /clients/:id/contacts/:contactId`** (the owning DISTRIBUTOR, exact): archives the person, audited `client.contact_remove`, and answers the people left (`ClientContactDto[]`). The customer is checked first (404 `CLIENT_NOT_FOUND`); then a malformed, unknown or another customer's person is 404 `NOT_FOUND`; one already removed answers 200 with `X-Already-Applied`. Links already sent to the person keep working.

### 9.5 Office endpoints
- **`POST /orders/:id/manual-delivery` (v2)**: `{ reason (10–300), cylinders: [{ code }] ([b1208] 0–100), takenBack?: [{ code, returnState: 'EMPTY' | 'PART_FILLED' | 'FULL' }] (0–100), giveShort?: { reasonCode: GiveShortReason, note? } [b1208] }`. A `code` is a QR value or a cylinder number of the order's distributor in a §1.1 form, [b1208] or a stamped serial or label (`FAS 240225`).
  - Checks, in order: the body (400); the status as in §7.6 (ASSIGNED or IN_TRANSIT; a repeat of this office delivery returns 200 `X-Already-Applied`); every code resolves (404 `SCAN_CYLINDER_UNKNOWN` `{code}`; [b1208] as a lookup within the order's distributor, §11.8, and a serial two makers share answers 409 `CYLINDER_PICK_MAKER {code, serial, makers}` before any cylinder is locked: the website then sends the label); lock the cylinders in id order; then everything must fit, else 409 `MANUAL_DELIVERY_CYLINDERS_MISMATCH` `{problems: [{code, reason, holderType?}], sizes: [{cylinderTypeId, sizeLabel, needed, named}]}` and nothing moves.
  - Delivered cylinders: owned by the order's distributor (WRONG_OWNER), FULL (NOT_FULL), not FAULTY or LOST (BLOCKED), of a size in the order (WRONG_SIZE), and either in the home store or on the order's trip van with a LOAD [b1208: or an undo] on that trip as its last move onto the van (NOT_AVAILABLE, with `holderType` VEHICLE or CLIENT). The counts per size must equal the order lines (`sizes`). [b1208] **Fewer at the door** (ADR-26): the visit's give is the cylinders named plus those the driver already gave on it (counted once). More than ordered for a size is still `MANUAL_DELIVERY_CYLINDERS_MISMATCH`; nothing at all is 409 `DELIVERY_NONE_GIVEN {ordered}`; fewer than ordered without `giveShort` is 409 `GIVE_SHORT {ordered, given}`; with it, the reason is kept on the order and audited `order.delivered_short` (method MANUAL). So `cylinders` may be empty when the driver's own scans cover at least one: the office finishes a 0.1.1 driver's short visit and names nothing more.
  - Taken-back cylinders: owned by the order's distributor (WRONG_OWNER) and with `order.clientId` (NOT_WITH_THIS_CUSTOMER). A code may appear only once across both lists (LISTED_TWICE).
  - Effects, in one transaction: each delivered cylinder moves to the customer (DELIVERED, source MANUAL, the reason; a GIVEN stop row). Each taken-back cylinder moves CLIENT → the order's trip van (PICKED_UP_EMPTY, source MANUAL, `trip_id` set, state = `returnState` with FAULTY and LOST kept; a TAKEN_BACK stop row), and the store receives it with the normal scan. The order's DELIVERY stop becomes DONE and the order DELIVERED (`MANUAL`). **No money.**
  - Audit: one `order.manual_delivery*` row (the reason and both code lists), plus one `custody.manual_event*` row per cylinder moved (resourceType `cylinder`, `{eventId, from, to, orderId}`; [b1208] with the cylinder's `label`), and [b1208] `order.delivered_short` when fewer were given.
  - If `confirmation.enabled`, the same transaction issues the customer confirmation and its SMS row, as the DELIVERY finish does (snapshot: the named cylinders as delivered, `takenBack` as taken back); the SMS is sent after commit (CUSTOMER_PAGE §1).
- **`POST /orders/:id/assign-driver` (v2; [b1208] the join rule, 2026-12-08)**: the order joins the driver's open trip from the same store on his current van while its store stop is PENDING or ARRIVED (loading not finished, whatever was loaded); with several, IN_PROGRESS (latest started) before PLANNED (earliest planned), then the lowest id; otherwise a new trip. `appendedToExistingTrip` says which. Assignments to one driver are serial (an advisory lock); trips are locked in id order (§7.6 rules 2–5, §11.1). Each run carries one distributor's orders. Inc 2's rule (append only to a PLANNED trip with no load scan) is replaced.
- **`PATCH /drivers/:id/vehicle`**: 409 `VEHICLE_HAS_CYLINDERS` `{count}` while the driver's current van or the new one holds any cylinder, refill cylinders included. A cylinder an approved day-end fix marked lost there, with no move since, doesn't count (§10.5). Then 409 `DRIVER_HAS_OPEN_RUN` `{driver, plateNo, run}` ("Finish or reassign Kashif's trip on LEA-101 first.") while a run could still put cylinders onto either van: a PLANNED or IN_PROGRESS trip with a stop still PENDING or ARRIVED, or an ASSIGNED refill. This applies to a run on the driver's current van or the new one, whoever's run it is, and to the driver's own run on any van. Nothing is written and a run is never moved to another van (ADR-13): the office reassigns the trip's orders or the shop cancels the refill, or the driver finishes. A trip whose stops are all closed doesn't block. Both drivers' rows are locked `FOR UPDATE` before the checks, and assign-driver and the refill assign lock the driver row `FOR KEY SHARE` before reading its van, so no run can appear in between. The archive (`DELETE /drivers/:id`) still releases the van with no guard; a run it leaves on that van then blocks giving the van away, or giving that driver another van, until it is closed (review23 holder-scans-01, security-01).
- **`POST /cylinders/bulk-register`**: the §7.2 body and rules. It also writes one REGISTERED event per cylinder (source REGISTRATION, actor the office user, into the home store), allocates `shortNo` from `next_cylinder_no` in the same transaction, and returns 201 `[{ id, code, shortNo, shortCode, sizeLabel }]` for printing labels (`shortCode` like `AG-C0036`).

### 9.6 Cases (customer problems)
- **Case kinds** [b1208] (`CASE_KINDS`; one model for three alert types; Inc 2 had only the first). Each is WARNING (a PARTLY customer problem is INFO), points at its order (resourceType `Order`, resourceId the order id), carries `alerts.distributor_id`, and is opened at most once per order and kind while OPEN or ACKNOWLEDGED. Titles and bodies are rendered in apps from i18n keys and the `context`; the stored English is only a fallback.

  | Kind | Opened by | `context` |
  |---|---|---|
  | `CUSTOMER_PROBLEM` | an answer listed in `confirmation.caseOnAnswers`, in the answer's transaction | `{ orderId, orderShortCode, distributorId, answer, comment, answeredBy? [b1208] }` |
  | `CUSTOMER_HAD_NONE` [b1208] | a visit finished short on take-back with the reason "Customer had none" (§9.3; never from an old app's depart) | `CustomerHadNoneContext { orderId, orderShortCode, distributorId, tripId, stopId, expected /* the effective expected */, taken, driver: { id, name } }` |
  | `CUSTOMER_NO_ANSWER` [b1208] | the no-answer mark: "Finish without answer", or, only while `confirmation.noAnswerAtTripEnd` is on, "Finish trip" and the expiry job (§9.7) | `CustomerNoAnswerContext { orderId, orderShortCode, distributorId, source, driver: { id, name } \| null, tripId, sends: { driver, total }, lastSendAt, autoResolved? }` (`driver.id` is the `drivers` id; `sends.total` and `lastSendAt` leave out skipped texts) |

- `CaseDto = { id; status: 'OPEN' | 'RESOLVED'; kind /* [b1208] */; order: { id; shortCode }; answer: ConfirmationResponse | null; comment: string | null; takeBack /* [b1208] */; noAnswer /* [b1208] */; answeredBy /* [b1208] */; autoResolved /* [b1208] */; customerName; distributor: { id; businessName }; openedAt; resolvedAt: string | null; resolvedBy: { id; name } | null; resolutionNote: string | null; allowedActions: ('RESOLVE')[] }`. [b1208] By kind: a customer problem has the answer that opened it, its `comment` and `answeredBy` (from the context; null on cases opened before b1208); "Customer had none" has `takeBack: { expected, taken, driverName }` and `answer: null`; "Not confirmed" has `noAnswer: { source, driverName }`, and `answer` and `answeredBy` from the order's confirmation once it was answered later, else null. `autoResolved: { answer, source, at }` is set when the customer's "All received" closed it. This server always sends every field (null when it doesn't apply); the type marks the new ones optional for older servers, where an absent `kind` reads `CUSTOMER_PROBLEM`.
- **`GET /alerts?type=…&status=OPEN|RESOLVED&cursor&limit`** (office): `{ items: CaseDto[], nextCursor }` for `type=CASES` (every kind, [b1208]) or one kind (`CUSTOMER_PROBLEM`, `CUSTOMER_HAD_NONE`, `CUSTOMER_NO_ANSWER`). `status` defaults to OPEN; OPEN lists oldest first, RESOLVED newest resolved first, the cursor across kinds. Any other `type`, or none, keeps the legacy array, which leaves every case kind out (also its unread count).
- **`GET /alerts/mine[?type=]`** (DISTRIBUTOR exact, the one non-office `/alerts` route): `{ items: CaseDto[], nextCursor }`, the caller's OPEN cases, oldest first, with `allowedActions: []`. [b1208] Without `type` only `CUSTOMER_PROBLEM` (the 0.1.1 shop app unchanged); `type=CASES` or one kind as above; an unknown type is 400.
- **`POST /alerts/:id/resolve`** (office): `{ note }`, trimmed, 5–300 characters (else 400 `VALIDATION_FAILED`, field `note`). An id that isn't a case [b1208: of any kind]: 404 `NOT_FOUND`.
  - One transaction: lock the alert; guarded update from OPEN to RESOLVED setting `resolved_at`, `resolved_by_user_id` and `resolution_note`; audit `case.resolve` (resourceType `Alert`, the note as reason; [b1208] its diff adds `kind`). Returns 200 with the `CaseDto`.
  - Already RESOLVED by the caller: 200 with `X-Already-Applied` and the case unchanged (the first note stays). Resolved by someone else: 409 `CASE_ALREADY_RESOLVED` `{ by: <their name>, currentStatus: 'RESOLVED' }`. [b1208] Closed by the customer's answer (no user, `context.autoResolved` set): `by` is "the customer's answer".
  - The legacy `PATCH /alerts/:id/acknowledge` and `PATCH /alerts/:id/resolve` answer 404 `NOT_FOUND` for every case kind: a case closes only here, with a note, or [b1208] a "Not confirmed" case by the customer's own "All received" (§9.7). **No money action exists.**
- `GET /admin/summary` `problems` counts open cases of every kind [b1208] (§7.13).

### 9.7 Confirmation (routes, statuses and codes here; page content and copy in CUSTOMER_PAGE.md)
[b1208] Rewritten for the owner's batch of 2026-12-08 (changes 4–7, DECISIONS ADR-15, ADR-24, ADR-25): the driver sends the link at the door, the office resends without a count, the shop only watches, "Finish without answer" opens a problem, and texts can be answered with 1 to 4.

- **`confirmation.enabled`** (setting switch `confirmations`, §3.4) decides whether a delivery issues a confirmation. While it is false: the six routes below answer 403 `FEATURE_DISABLED` for every caller; a known, well-formed link answers 410 `CONFIRM_LINK_INACTIVE` with the page "This link is closed" (CUSTOMER_PAGE §6) and records nothing (a bad or unknown token stays 404); a text reply is kept with the outcome `CONFIRMATIONS_OFF`; nothing is deleted, and the expiry job keeps running. Switching it on never back-fills: an order delivered while it was off has `confirmation: null`.
- **Who may call what** (U-24):

  | Route | Shop (owning) | Driver (the order's trip) | Office |
  |---|---|---|---|
  | `GET /orders/:id/confirmation` | the view, read-only | the view, any time, with `comment`, `sends` and `replies` null | the view |
  | `POST …/send` (Idempotency-Key required) | 403 | while his trip is PLANNED or IN_PROGRESS; WhatsApp or a text; at most `confirmation.driverSendLimit` | yes, by text, WhatsApp or a copied link, no count |
  | `POST …/no-answer` | 403 | while his trip is open | 403 |
  | `POST …/recipients` | 403 | while his trip is open | yes |
  | `POST …/share` (deprecated), `POST …/new-link` | 403 | 403 | yes |

  On the routes a driver may use (the view, `send`, `no-answer`, `recipients`), any other driver gets 404, like another shop's order; `share` and `new-link` refuse every driver with 403 first. After the driver's trip closes, his `send`, `no-answer` and `recipients` answer 409 `SCAN_TRIP_CLOSED`; he can still read the view.
- **Common checks**, in order: the switch (403); the role rule (403 `PERMISSION_DENIED`, before anything is read); someone else's order (another shop, the driver of another trip, an id that isn't a UUID) 404 `NOT_FOUND`; not DELIVERED 409 `CONFIRM_NOT_READY`; no confirmation row 404 `NOT_FOUND`. Every write then locks the confirmation row first (`SELECT … FOR UPDATE`).
- **`allowedActions`** (`ConfirmationAction[]`, computed per request on the effective status: a PENDING link past `expiresAt` is EXPIRED):

  | Caller | Offered when |
  |---|---|
  | Shop | never: `[]` |
  | Office | `SEND` and `SHARE` while PENDING; `NEW_LINK` while PENDING **or EXPIRED** (unanswered: the reopen, below); `TEST_REPLY` whenever a reply can be simulated (the mock provider on a server that isn't production), whatever the status |
  | The trip's driver | `SEND` while PENDING, his trip open and `driverSends.used < limit`; `NO_ANSWER` while PENDING or EXPIRED, his trip open and no no-answer mark yet |

- **`GET /orders/:id/confirmation`**: `ConfirmationView` (CUSTOMER_PAGE §10). [b1208] It adds `driverSends { used, limit }` (every caller), `noAnswer { at, source, byName } | null`, `lastSend` (the newest send of any link version, `ConfirmSendDto | null`), `sends` (the office's newest 20; null for others), `recipientOptions` and `defaultRecipientKey` (the "Send to" picker; `[]` and null for the shop; [b1208 review] SEC-4: for the trip's driver only while `SEND` is in his `allowedActions` (trip open, link pending, sends left), else `[]` and null too; the office always gets it), `answeredBy` (who answered and how; null until answered), `replies` (the texts received, the office's newest 20; null for others) and `delivered[].ordered`. `comment` is null for the driver (the note may be about him). `caseOpen` is an open customer problem **or** "Not confirmed" case of the order.
- **`POST /orders/:id/confirmation/send`** [b1208] `{ channel: 'WHATSAPP' | 'SMS' | 'COPY', recipient?: { kind: 'MAIN' } | { kind: 'SECOND' } | { kind: 'OTHER', contactId } | { kind: 'NEW', name (1–80), phone } }` (`sendConfirmationSchema`: `recipient` is required except for COPY). Idempotency-Key **required** (400 `VALIDATION_FAILED` `{path: 'Idempotency-Key', code: 'REQUIRED'}` before anything is read). `Cache-Control: no-store`.
  - Checks after the common ones: a driver's COPY is 403 `PERMISSION_DENIED` (his channels are WhatsApp and text). Then one transaction under the confirmation row lock, in order:
    1. the same key again (stored as `send:<orderId>:<Idempotency-Key>`): 200 with `Idempotent-Replay: true` and the same answer, nothing written or counted; the key with another channel or recipient: 409 `IDEMPOTENCY_CONFLICT`; [b1208 review] a replay whose recipient names the row's number now is still a replay, also after a later send relabelled that row (§11.7);
    2. the link isn't open (answered, expired, cancelled): 409 `CONFIRM_CLOSED`;
    3. the driver: his trip closed, 409 `SCAN_TRIP_CLOSED`; his sends of this order already at `confirmation.driverSendLimit`, 409 `CONFIRM_SEND_LIMIT {limit, used}`. The office: the flood guard, 429 `RATE_LIMITED {minutes}` with `Retry-After` (§3.6);
    4. the recipient, decided by the server from the number (§11.7): the main number not a mobile, 400 `CLIENT_PHONE_INVALID {field: 'phone'}`; no second number, or a saved person removed or of another customer, 409 `CONFLICT_STALE_STATE`; a staff login's number, 409 `CLIENT_PHONE_IS_STAFF {field: 'phone'}`, before anything is written; a NEW person is saved on the customer (at most 10);
    5. a text that can't be rendered (a link host far longer than the pilot's): 503 `SERVICE_UNAVAILABLE`, nothing written, the new person included.
  - Then one `outbound_messages` row: a text QUEUED (provider the live one), WhatsApp and Copy a SHARE_LINK row SENT (provider `share-whatsapp`, `share-copy`), with `sent_by_role`, the recipient, the link version and the key. After commit the text is sent (CUSTOMER_PAGE §8). No audit row: the message log is the record of a send.
  - **Links per channel** (U-21): a text carries the recipient's text (SMS-class) link and the v2 text while replies are offered (§11.5), else v1; WhatsApp carries the recipient's WhatsApp (SHARE-class) link and the v1 text; Copy carries the order's own (primary) link. No answer of any route ever carries a text link.
  - Answer 200 `ConfirmationSendResult { view, whatsappUrl, message, url }`: WhatsApp `whatsappUrl` (`https://wa.me/<number>?text=…`) and `message`; Copy `message` and `url`; a text all three null (its state shows in `view.lastSend`).
  - **The driver's count** is the order's `outbound_messages` rows with `sent_by_role = 'DRIVER'` and `status <> 'SKIPPED'`, read under the row lock: a replay writes nothing, so it never counts; a skipped text (test mode, the mock) doesn't count; a failed one does. The office's sends and the automatic text never count.
  - With the mock provider a text ends SKIPPED ("Text not sent · texts are off"); the "Text message" button shows only where `smsOk` is true (§11.6).
- **`POST /orders/:id/confirmation/no-answer`** [b1208] `{}` ("Finish without answer"; `@ExactRoles(DRIVER)`, the trip's driver). Under the row lock, in order: already marked (by any source) 200 with `X-Already-Applied` and the view; ANSWERED 409 `CONFIRM_ALREADY_ANSWERED {currentStatus: 'ANSWERED'}`; CANCELLED 409 `CONFIRM_CLOSED`; his trip closed 409 `SCAN_TRIP_CLOSED`. Else, in one transaction: the mark (`no_answer_at`, source DRIVER, the driver's user), one `CUSTOMER_NO_ANSWER` case (§9.6) and the audit `confirmation.no_answer`. An EXPIRED, unanswered link is accepted: nobody confirmed. Answer 200 `ConfirmationView`.
- **`POST /orders/:id/confirmation/recipients`** [b1208] (the trip's driver while his trip is open, and the office; 30 per 10 minutes per user): the body is one recipient, as in `send`. It resolves and saves who the link should go to, without sending, so the phone's "Someone else" sheet shows refusals under its fields. Under the row lock: the link not open 409 `CONFIRM_CLOSED`; the driver's trip closed 409 `SCAN_TRIP_CLOSED`; then the recipient rules of `send` step 4. Answer 200 `ConfirmationRecipientOption` (the picked row). [b1208 review] WEB-2: the office website calls it right before a text to "Someone else", to learn whether a text can reach that number (`smsOk`); it never sends and never counts a send.
- **`POST /orders/:id/confirmation/share`** (b1208: **office only**, `@ExactRoles(SUPER_ADMIN)`, deprecated, kept for an open older website; Idempotency-Key): `{ via: 'WHATSAPP' | 'SMS' | 'SHARE_SHEET' | 'COPY' }`. Returns `{ url, message, whatsappUrl, smsUrl, expiresAt }` with `Cache-Control: no-store`, re-deriving the order's own (primary) link (no rotation, never a recipient's), and writes one share row with key `share:<orderId>:<Idempotency-Key>` (a new UUID when none is sent) and `sent_by_role`. After the common checks: a repeat with the key 200 with `Idempotent-Replay: true` and the same body, writing nothing (409 `IDEMPOTENCY_CONFLICT` if `via` differs); answered, expired or cancelled 409 `CONFIRM_CLOSED`; the office's flood guard (§3.6) in place of Inc 2's 20 shares an hour. To be removed one release after the new website is live.
- **`POST /orders/:id/confirmation/new-link`** (b1208: **office only**, `@ExactRoles(SUPER_ADMIN)`; Idempotency-Key): `{ send?: 'SMS' }`. After the common checks: the key of the last rotation 200 with `Idempotent-Replay: true` and the current view, nothing done (the body isn't compared); answered or cancelled 409 `CONFIRM_CLOSED`; `send: 'SMS'` with an invalid current customer phone 400 `CLIENT_PHONE_INVALID` (no details), before any change. Then one transaction: lock the row and re-check; with `send: 'SMS'` the office's flood guard; `tokenVersion + 1` and a new `token_hash` (every older link, the order's own and every recipient's, stops working: [b1208] each recipient's two tokens are derived again for the new version); `phone_e164` refreshed from the customer's current phone; `last_new_link_key` = the key (NULL without one, so every keyless call rotates); [b1208] **an unanswered link that has expired (EXPIRED, or PENDING past `expiresAt`) is reopened**: status PENDING and `expiresAt = now + confirmation.linkTtlHours`; an open link keeps its `expiresAt`; audit `confirmation.new_link` (`tokenVersion`, `send`, `no`, [b1208] `reopened`, `expiresAt`); with `send: 'SMS'`, a QUEUED text `confirm:<orderId>:v<n>:sms` to the main number's recipient (its text link; a staff login's number 409 `CLIENT_PHONE_IS_STAFF {field: 'phone'}`), sent after commit. The driver's count and window don't change. A no-answer mark and its open case stay; a later "All received" closes it (below). Returns `ConfirmationView`.
- **The no-answer mark** [b1208] is set once per confirmation (`no_answer_at`, `no_answer_source`, `no_answer_by_user_id`), only on an unanswered PENDING or EXPIRED link, by one writer, in the same transaction as its case and its audit row:
  - DRIVER: "Finish without answer" (above);
  - TRIP_FINISHED: "Finish trip", only while `confirmation.noAnswerAtTripEnd` is on (§9.3);
  - LINK_EXPIRED: the expiry job, only while the switch is on, for links of trips still open, with no user (§9.9).
- **The no-answer case closes by itself** [b1208] (U-17), in the answer's transaction, when all three hold: the answer is YES ("All received"); it came from the customer's own numbers or the order's own link (`answeredBy.kind` MAIN, SECOND or null); its source is in `NO_ANSWER_AUTO_CLOSE_SOURCES` (`LINK`, `LINK_SMS`, `LINK_SHARED`, `SMS_REPLY`). The case becomes RESOLVED with no user, the English note "Closed by itself: the customer answered "All received".", `context.autoResolved { answer, source, at }`, and the audit `case.auto_resolve` (actor SYSTEM `confirm:customer-answered`). PARTLY, NO or OTHER leave it open for the office (and open a customer problem per `confirmation.caseOnAnswers`); an other person's "All received" leaves it too. Owner question Q2: to make a WhatsApp answer (`LINK_SHARED`) wait for the office, drop it from the constant (one line, no migration).
- **Public, outside `/api/v1`:**
  - `GET` and `HEAD /c/:token`;
  - `GET /c/:token/partly`, `/not-received`, `/other` (second-step pages);
  - `POST /c/:token` (form post, 303). Pages and statuses: CUSTOMER_PAGE §4–§6. [b1208] A recipient's token opens the same page and records who answered (§11.7).
- **Text replies** [b1208] (they replace Inc 2's "no messaging webhook"; §11.5):
  - **`POST /api/v1/webhooks/messaging/:provider/inbound`** (`@Public()`, a shared secret): 404, like an unknown path, unless `MESSAGING_INBOUND_SECRET` is set, `:provider` is the live provider's name and it isn't the mock on production. The secret comes as `Authorization: Bearer <secret>`, `Authorization: Basic` (the password) or `X-Webhook-Secret`, compared in constant time: wrong or missing 401 `AUTH_TOKEN_INVALID`; 20 wrong in 10 minutes from one IP 429 with `Retry-After`. JSON or a form, at most 8 KB and 20 fields (else 400 `VALIDATION_FAILED`); no readable sender, text or message id 400. Every message read answers 200 `{ ok: true }`, whatever it did, so providers don't retry; a repeat (the same provider and message id) adds `Idempotent-Replay: true` and is not processed again. 600 requests per minute per IP. No delivery reports are read.
  - **`POST /api/v1/admin/messaging/sms-replies/simulate`** (office exact; 30 per minute per user): `{ from, text (1–320), providerMessageId? (≤ 200) }`. 403 `FEATURE_DISABLED` unless the provider is the mock and `APP_ENV` isn't production (on live it would let staff make up customer answers). It plays the reply through the same pipeline (provider `mock`, message id `sim-<uuid>` when none is given), audited as the office user with `simulated: true`, and answers 200 `{ outcome, replayed, orderId, orderShortCode, answer }`.

### 9.8 State machines (Inc 2 changes)
| From | To | Trigger | Who | Money |
|---|---|---|---|---|
| ASSIGNED | IN_TRANSIT | STORE_PICKUP finish | driver | none |
| ASSIGNED, IN_TRANSIT | DELIVERED | DELIVERY finish, with scans matching ([b1208] at least one given; fewer than ordered with a reason, §9.3) | trip driver | none |
| ASSIGNED, IN_TRANSIT | DELIVERED | manual delivery naming the cylinders ([b1208] fewer with a reason, §9.5) | office | none |
| ASSIGNED, IN_TRANSIT (started, nothing handed over [b1208: net of undos]) | FAILED | `/fail` | driver, office | none |
| PENDING … IN_TRANSIT (no hand-over [b1208: net of undos]) | CANCELLED | cancel | distributor, office | reversal only if not started (unchanged) |

[b1208] **An order is complete at its door** (ADR-12): its own visit's finish makes it DELIVERED, while the shared trip goes on to its other visits, the unload and "Finish trip". Cancelling, failing or reassigning it closes only its own visit.

- **Stop:**
  - PENDING → ARRIVED (the first scan or arrive) → DONE (finish).
  - PENDING or ARRIVED → CANCELLED or FAILED (the driver app shows "Cancelled" or "Not delivered", UX_MOBILE §3.4; "Skipped" is retired).
- **Trip:**
  - PLANNED → IN_PROGRESS: the first scan, arrive or start. Its orders don't change; they become IN_TRANSIT at the STORE_PICKUP finish.
  - IN_PROGRESS → COMPLETED: finish, with every stop closed and the van empty (or, while `trip.allowFinishWithLeftovers` is on, a leftover reason, §9.3).
  - ABORTED: the office, only before anything happened on the trip (§7.7); or the system, as in §8.3.
- **Confirmation:**
  - PENDING → ANSWERED: POST, first answer wins ([b1208] or a text reply, through the same writer).
  - PENDING → EXPIRED: job.
  - EXPIRED → PENDING [b1208]: only the office's new link on an unanswered link, which also sets a new `expiresAt` (§9.7).
  - PENDING → CANCELLED: reserved. No pilot route writes it, because a DELIVERED order can't be cancelled or reversed; its 410 page and the "Not needed" pill exist only so a reserved value renders.
  - [b1208] **The no-answer mark** is not a status: it is set once, on a PENDING or EXPIRED unanswered link, by the driver's "Finish without answer" (DRIVER), and only while `confirmation.noAnswerAtTripEnd` is on by "Finish trip" (TRIP_FINISHED) or the expiry job (LINK_EXPIRED), each with one "Not confirmed" case (§9.7). A later answer is still recorded.
  - **Never money.**
- **Cancelled after loading:** the cylinders loaded for that order stay on the van as spare. The store must receive them before the run can finish. [b1208] On a shared trip the same holds for one order cancelled, failed or moved to another driver after loading: its loaded fulls ride back as spare while the other visits go on; and a delivered order's fulls not given (a short delivery) ride back as "Not delivered". Both come back through the store's receive, at any time (the unload is one trip-level step, ADR-13).

### 9.9 Jobs (Inc 2)
| Job | Schedule | What |
|---|---|---|
| confirmation-expiry | `@Cron('*/15 * * * *', { timeZone: 'Asia/Karachi' })` | PENDING past `expires_at` becomes EXPIRED, whether `confirmation.enabled` is on or off. No money. [b1208] Unchanged while `confirmation.noAnswerAtTripEnd` is off (the default). With it (and confirmation) on, it then marks, in one transaction, every link past `expires_at` that is unanswered and unmarked and whose order's trip is still PLANNED or IN_PROGRESS: source LINK_EXPIRED, no user, actor SYSTEM `job:confirmation-expiry`, one "Not confirmed" case each. Links of finished trips never get a case here ("Finish trip" already looked at them), so old links don't flood. A failure of the marks never undoes the expiry; the next run marks what is still unmarked. The only way back from EXPIRED is the office's new link (§9.7). |
| day-cutoff-van-check | `@Cron('0 3 * * *', { timeZone: 'Asia/Karachi' })` | For every van holding at least one cylinder that isn't on an open refill line (Inc 3), nor one an approved day-end fix marked lost there with no move since (§10.5), whatever its trips, raise `VAN_NOT_EMPTY` (WARNING). One unresolved alert per van: while an OPEN or ACKNOWLEDGED `VAN_NOT_EMPTY` alert exists for that van, a new raise (this job, or a finish with leftovers) replaces its title, body and context `{vehicleId, plateNo, count, tripId, leftoverReason}` and keeps its status. It stays until the office resolves it. No money (review23 robustness-jobs-03, robustness-jobs-06). |

Message sends happen right after commit (CUSTOMER_PAGE §8). There is no queue and no sweeper.

### 9.10 Legacy routes in Inc 2
- **`POST /custody/scan`** delegates to ScanService:
  - SCAN_OUT becomes LOAD at the trip's STORE_PICKUP stop (so after "Done loading" it gives 409 `SCAN_STOP_CLOSED`);
  - DELIVERED becomes HANDOVER at the order's DELIVERY stop on that trip;
  - PICKED_UP_EMPTY becomes TAKE_BACK with `returnState = EMPTY` at the order's DELIVERY stop on that trip. With no `scanId`, a legacy repeat is found only by the same-move test (§9.2 step 8);
  - SCAN_IN gives 403 `SCAN_USE_STORE_RECEIVE`.
- **`PATCH /orders/:id/status DELIVERED`** (driver) behaves like the DELIVERY finish, so it needs matching scans.
- **`PATCH /trips/stops/:id/arrive`** and **`/depart`** are kept; depart maps to finish.
- [b1208] **The legacy full rule:** the 0.1.0 Delivered tap and depart can't say why fewer were given, so they keep the full-delivery rule (409 `DELIVERY_SCANS_INCOMPLETE {missing}`) and never meet `GIVE_SHORT` or `DELIVERY_NONE_GIVEN`; their short take-back is recorded as OTHER with `oldApp` and never opens a "Customer had none" problem. `POST /custody/scan` resolves its QR value through the one resolver (§11.8); a serial two makers share answers the catalogue's English for `CYLINDER_PICK_MAKER`, and the office marks that delivery by label.

### 9.11 Contract tests that gate Inc 2
**Holder rules**
- Loading at another store gives 409.
- A hand-over of a cylinder not on the van gives 409.
- A cylinder given on a visit can't be taken back on it.
- A taken-back Full cylinder can't be handed over again.
- A replayed scan records once.
- Two parallel hand-overs can't exceed the count.

**Stops and runs**
- A stop can't finish with scans short ([b1208] without a reason; never with nothing given).
- A run can't finish with the van not empty.
- The first LOAD stamps `load_started_at`, so a cancel after it returns nothing. [b1208] An order that joins a loading trip is refundable until the next load scan.
- [b1208] Two assignments to one driver at the same moment make one trip; two crossing driver changes never deadlock.
- [b1208] An undo is one logged move with the read's own source; it never lets a cylinder be taken back on that visit.

**Confirmation and cases**
- The link's GET never answers. The same answer posted again gets 303 to "Thank you", and a different second answer gets 409 "You already answered" (`CONFIRM_ALREADY_ANSWERED`); neither records anything.
- No answer, job or case ever writes a ledger row.
- A NO or OTHER answer opens exactly one case.
- Test mode never sends outside the allowlist.
- [b1208] **The owner batch's gates** (TEST_CASES CAS-014 to CAS-021, CNF-051 to CNF-059, MSG-024 to MSG-042):
  - only the trip's driver, while his trip is open, and the office can send; the shop is refused (403), another driver gets 404;
  - the driver sends at most `confirmation.driverSendLimit` times per order across channels, a retry never counting twice; a skipped text doesn't count, a failed one does;
  - "Finish without answer" opens exactly one "Not confirmed" case per order; with `confirmation.noAnswerAtTripEnd` off, "Finish trip" opens none;
  - only the customer's own "All received" closes it by itself; an other person's answer never does;
  - a staff login's number is refused as any recipient, the main number included;
  - no answer of any route carries a text (SMS-class) link;
  - a text reply is recorded once, like a link answer; replies that can't be used change nothing.

### 9.12 As built (Inc 2 server, 2026-10-23)
These points settle what §9.1–§9.10 left open, as the Increment 2 server builds them (CHANGELOG "Increment 2 server, 2026-10-23"). The money model is unchanged: no Inc 2 path writes money.

**Shapes left undefined in §9.3–§9.4** (shared-types):
- `TripSummary = { id, status, plannedAt, startedAt, store: { id, name }, customers /* DELIVERY stops not CANCELLED */, customerNames /* those stops' customers, in visit order (UI gate, §9.13) */, cylinders /* Σ fullCount of the trip's orders not CANCELLED or FAILED (§9.13) */, stops: { done, total } /* DONE, FAILED or CANCELLED of all */ }`.
- `VanCounts = { full, empty, partFilled, total }`; `total` counts every cylinder on the van, damaged or lost ones included. `GET /driver/home` `van` is this shape.
- `StoreStockDto = { total, sizes: [{ cylinderTypeId, sizeLabel, total, byState: { EMPTY, FULL, PART_FILLED, FAULTY, LOST } }] }`, counted from cylinders.
- `ScanResult.stop` is null for a store scan (`POST /store/scans`).
- `GET /trips/:tripId` from Inc 2 answers `TripDetailDto`: the Inc 1 `TripViewDto` with `stops: TripStopViewDto[]` (each Inc 1 `TripStopDto` plus `type`, `title`, `address`, `progress`), `van: TripVanDto | null` (`VanCounts` plus `cylinders`, §9.13), `leftoverReason` and the trip's `allowedActions`. A stop's title and address are the store's name and address, or the customer's name and the delivery label. `COMPLETE` is offered once every stop is closed and the van is empty from the run's point of view (its `van.cylinders`, the list "Finish trip" refuses on), or leftovers are allowed (review23 holder-scans-04). Appendix A's "plus progress" is built on `GET /trips/:tripId` only, the route §9.3 defines; `/trips/mine` and `/next-suggestions` are unchanged.

**Scans and visits:**
- §9.2 step 4: a typed scan while typing is off answers 403 `FEATURE_DISABLED` without `details.progress` (the catalogue keeps `progress` on SCAN_ and REFILL_ codes only); the app keeps the progress it last had.
- The first LOAD sets the STORE_PICKUP stop ARRIVED, as a first scan does at a DELIVERY stop (§9.8). A store-stop finish on a closed trip gives 409 `TRIP_INVALID_TRANSITION`.
- Unlabelled returns accept any known cylinder size, not only the order's sizes; an unknown one gives 404 `NOT_FOUND` `{field: 'cylinderTypeId'}`. Their refusals follow the scans' step 3 order: trip closed, then stop closed, then 403 `SCAN_EVENT_NOT_ALLOWED` at the STORE_PICKUP stop.
- A short take-back's reason is kept in `trip_stops.notes` as JSON: `{"takeBackShort": {reasonCode, note, expected, taken, oldApp?}}`. [b1208] A short give adds `"giveShort": {reasonCode, note, ordered, given}` (only the parts present; `takeBackShort` stays first, the shape the migration's backfill reads), and both reasons are also kept on the order (`give_short_reason_code`, `give_short_note`, `take_back_short_reason_code`, `take_back_short_note`; DATA_MODEL §5.8), where `visitResult` reads them (§11.2).
- Finishing a visit the office already closed by manual delivery is a different kind of action (§4 rule 3): 409 `ORDER_INVALID_TRANSITION` `{from: 'DELIVERED', to: 'DELIVERED', currentStatus: 'DELIVERED'}`. Only a repeat of the visit finish gets `X-Already-Applied`.
- "Handed over on this trip" in the STORE_PICKUP `done` counts every GIVEN row of the trip's visits, whichever holder the cylinder left. After a forgotten IN, the office's manual delivery may hand a cylinder straight from the home store; that order's need is then met on the trip, so "Done loading" and "Finish trip" still close the run.
- `TRIP_VAN_NOT_EMPTY` judges `came` from the finishing run: a cylinder loaded on another run is SPARE, unless that run is open on this van and its ASSIGNED or IN_TRANSIT orders still need it: then it is out for delivery and left out (holder-scans-02); a taken-back one is TAKEN_BACK whatever the run. `shortCode` falls back to the QR value for an unnumbered cylinder. [b1208] NOT_DELIVERED also covers a delivered order's fulls not given (a short delivery), and an undone hand-over counts as loaded on this run. `cylinders[].outForDelivery` is always false here (the run is finishing). `shortCode` is the label (§1.1).

**The 0.1.0 driver app (§9.10):** the old app scans its empties after the Delivered tap. The tap needs matching hand-overs (`DELIVERY_SCANS_INCOMPLETE`) and makes the order DELIVERED by SCANNED. When the take-back is short, the tap leaves the visit open, so the empties can still be scanned; the legacy depart then closes the visit and records the shortfall as reasonCode OTHER with `oldApp: true`, since the old app can't say why. Otherwise an old app could never finish an order that expects returns. With `confirmation.enabled`, a tap that leaves the visit open doesn't issue the confirmation: the visit's close (the legacy depart) does, so its snapshot carries the take-back list, and `expiresAt` stays the tap's `deliveredAt` + `linkTtlHours` (CUSTOMER_PAGE §1; review23 contract-compat-04).

**Store (§9.4):**
- `POST /store/scans`: `receivedToday` counts the SCAN_IN moves into the caller's store in the current business day. `fromVan.driver` is the driver of the run of the newest move onto that van before the receive. Store receives carry no `trip_id`, so a hand-back never blocks a driver change or keeps an idle trip open (§7.6 rule 4, cancel step 6, unchanged).
- `GET /store/incoming`: `counts.received` is what came off that van into the caller's store in the current business day, since the first of the listed cylinders went onto the van (this return; an earlier run or refill of the same van today doesn't count, UI gate §9.13); `counts.total` is that plus what is still coming back on the van, so "{{done}} of {{total}} received" reads right; `bySize` covers the same set. Cylinders out for delivery (loaded for an order still to be delivered, ASSIGNED or IN_TRANSIT, while loading or on the way) aren't coming back, so they aren't listed (UI gate, §9.13); vans with nothing left to come back aren't listed. `trip` is the run of the newest move onto the van; `driver` is that run's driver, else the van's current driver. `came` is judged against each cylinder's own run: NOT_DELIVERED up to the open or failed orders' undelivered need per size, then SPARE; `from` is set for TAKEN_BACK only. A cylinder an approved day-end fix marked lost on the van, with no move since, isn't listed: nobody can bring it back. If it is found, the store can still receive it (typed if the label is gone) (review23 holder-scans-05).
- `PATCH /clients/:id` (DISTRIBUTOR exact; the office and drivers get 403): the change and its `client.update` audit row (`before` and `after` of the changed fields, `diff: { client, changed }`) commit together; a body that changes nothing writes nothing. [b1208] `confirmationNeedsNewLink` is never added any more (deprecated, §9.4): the key is always absent.

**Office (§9.5):**
- Manual delivery v2: for each delivered cylinder the first failing check names the problem, in the order WRONG_OWNER, BLOCKED, NOT_FULL, WRONG_SIZE, NOT_AVAILABLE (BLOCKED before NOT_FULL, since FAULTY and LOST are never FULL). A cylinder the driver already gave (or took back) on this visit by scan counts as named and doesn't move again; naming a given-this-visit cylinder as taken back gives LISTED_TWICE. `sizes[].named` counts every distinct named cylinder of an order size. NOT_AVAILABLE has no `holderType` for a cylinder in another store.
- `PATCH /drivers/:id/vehicle`: the guards check the driver's current van and the new one, before any write: first `VEHICLE_HAS_CYLINDERS`, then `DRIVER_HAS_OPEN_RUN` (§9.5, review23 holder-scans-01). Giving the van the driver already has stays 200 `X-Already-Applied`.
- Audit diffs: `custody.typed_entry` `{typed, shortCode, action, eventId, tripId?}`; `custody.manual_event` `{eventId, from: {type, id, label}, to: {type, id, label}, orderId, no, code, direction}` with the reason; `order.manual_delivery` `{no, cylinders, takenBack}`; `cylinders.bulk_register` adds the first and last short codes; `order.assign` and `order.reassign` add `appended`.
- `GET /admin/summary` `problems` is built as §7.13 says.

**Order answers:** every OrderDto the owning shop or the office gets (`GET /orders`, `?tab`, `GET /orders/board`, `GET /orders/:id`, the transitions' answers) carries `confirmation: { status, response, caseOpen } | null` (one query per list; an expired PENDING link reads EXPIRED). A driver's OrderDto has no `confirmation` key at all.

**Cases and confirmation (§9.6, §9.7, §9.9):**
- `case.resolve` carries `diff { orderId, no }` (`no` the order's number, from the UI gate, §9.13; [b1208] plus `kind`) plus the note as its reason; `CASE_ALREADY_RESOLVED` `by` is the resolver's name ([b1208] "the customer's answer" for a case its answer closed). Cases are only ever OPEN or RESOLVED; the legacy acknowledge route answers 404 for them.
- A PENDING link whose `expiresAt` has passed reads EXPIRED in the view and the order summary before the job stores it; share then answers `CONFIRM_CLOSED`. [b1208] The office's view then offers `NEW_LINK` (and `TEST_REPLY` on a test server), and its new link reopens the link (§9.7); the driver's offers `NO_ANSWER` while his trip is open; the shop's stays `[]`. A replayed share returns the link of the version it shared, and the share's 429 carries `Retry-After`. `lastMessage.byName` is also set for an SMS a user asked for with new-link `{ send: 'SMS' }`.
- `ConfirmationView.customer` describes the link's target: `phoneValid` means the link has a mobile number (`phone_e164`); `phoneDisplay` is that number in local style, or, when it is NULL, the customer's stored number as stored. A fixed number takes effect with a new link. [b1208] Every send resolves the main number from the customer's current phone (§11.7), so a number the shop fixes is used by the next send without a new link.
- The page runs the CUSTOMER_PAGE §4 state order without a lock and validates the body only for a PENDING link; `record` re-checks everything under `SELECT … FOR UPDATE`. Of two racing answers the same one gets 303 and another 409, and the loser's page is drawn from the link as it now is. The case is raised in the answer's transaction, deduplicated on Order + orderId + CUSTOMER_PROBLEM.
- The expiry job is `ConfirmationExpiryJob` (`confirmation-expiry`); it closes rows with `expires_at <= now`, matching the page, where now ≥ expiresAt reads expired.
- `VAN_NOT_EMPTY` uses resourceType `Vehicle` and resourceId the van; the job's `context.tripId` and `leftoverReason` come from the van's latest finished trip (COMPLETED, newest `completed_at`), so a run planned on the van since doesn't wipe the driver's reason. Any deduplicated raise rewrites the alert's title and body with the new count and reason (AlertsService.raise; review23 robustness-jobs-06). The website reads a VAN_NOT_EMPTY alert's count and reason from its `context` (UX_ADMIN §3.7, §3.8), so what the office sees never depends on that English. The day-cutoff van check writes no audit row (Appendix B has no action for it).

**Appendix A, `GET /inventory/my-vehicle`:** counted from cylinders, as the office's vehicle summaries are; it adds `totalPartFilled` and `byType[].partFilled`, the old keys unchanged, and from the UI gate `cylinders` (§9.13). The legacy inventory lots are still kept in step on every move, so the Inc 1 inventory screens hold.

### 9.13 Read additions for the Inc 2/3 screens (UI gate, 2026-10-25)
Small read-only additions the built screens asked for (CHANGELOG "Inc 2/3 screens"). Each is additive, so the 0.1.0 apps and the older website ignore it, and none writes or moves money.
- **`GET /trips/:tripId` `van`** is `TripVanDto = VanCounts & { cylinders: VanLeftoverCylinder[] }`: every cylinder on the van from the trip's point of view, as `TRIP_VAN_NOT_EMPTY` names them (`shortCode`, `sizeLabel`, `state`, `came` TAKEN_BACK, NOT_DELIVERED or SPARE). [b1208] Each also carries `outForDelivery`: true for a full loaded on this run that an open visit of the trip still needs (it isn't coming back; the driver's mid-trip Unload leaves it out and says "Keep {{count}} full for your customers."), false otherwise; absent from an older server reads false. A delivered order's fulls not given are NOT_DELIVERED and not out for delivery: they come back. Cylinders on an open refill line, another open run's loads still out for delivery, and a cylinder a day-end fix marked lost on the van (§10.5) aren't the trip's, so they are left out of `cylinders`; they still count in the counts. The driver app's next step and Unload read `van.cylinders.length`, and Today's van row the counts (UX_MOBILE §7.2; review23 holder-scans-02, holder-scans-04). The driver's Unload ticks these off as the store scans them in (UX_MOBILE §7.2 R7).
- **`GET /driver/home` `TripSummary`** adds `customerNames` and `cylinders` (§9.12), so Today needs no trip read per row.
- **`GET /inventory/my-vehicle`** (`MyVehicleLoadDto`) adds `cylinders: [{ shortCode, cylinderTypeId, state }]`, every cylinder on the van, lowest number first (damaged and lost ones with their state; empty with no van): My van's numbers line "AG-C0001, AG-C0002".
- **`OrderDto.load`**: `{ done, total }` while the order is LOADING, else null; on every order answer the shop and the office get (lists, board and detail); absent for a driver. The board's "Loading · 3 of 5 loaded". [b1208] It counts **this order's own** cylinders: the trip's load shared out per size to its orders in visit order (`orderLoadCounts`, `shareTripLoad`), so on a shared trip each order reads its own "2 of 3"; it was the whole trip's `doneCount` of `neededCount`.
- **`OrderDto.visit`** on `GET /orders/:id` for the owning shop and the office (`OrderVisitDto`): `given: [{ shortCode, cylinderTypeId, sizeLabel }]`, `takenBack: [{ …, state }]` (the tapped return state) and `unlabelled: [{ cylinderTypeId, sizeLabel, state, count }]`, oldest first, from `stop_cylinders` and the unlabelled returns (scans and the office's manual delivery alike); null while nothing was given or taken back; left out of lists and absent for a driver. The shop's "Empty · AG-C0011" and the drawer's "Delivered" rows.
- **`GET /store/incoming`** leaves out cylinders out for delivery (§9.12, Store): Home's "3 coming back" counts only what will come back. [b1208] It filters on the van's `outForDelivery` (R8): a shared trip's returns can be received before its last visit, never a full still owed to an open visit; a short delivery's fulls not given are listed as NOT_DELIVERED. Labels in `shortCode`.
- [b1208] **`StopConfirmDto`** on a DELIVERY stop of `GET /trips/:tripId` and `/stops/:stopId` and on the visit finish's answer: `{ status /* effective: past expiry reads EXPIRED */, response, noAnswer, caseOpen, sendsUsed, sendsLimit }`, the driver's own view of his customer's OK (`stopSummariesFor`; none while `confirmation.enabled` is off). The driver app shows the answer chip on its Trip rows and the Visit's Done phase from it (`deriveAnswerChip`). [b1208 review] OWN-4: it adds `byOther` (true when another person gave the answer, by the kind credited at answer time, §11.7; always set, false otherwise), the same rule as `OrderConfirmationSummary.byOther`; the driver app then adds the grey "Other person" chip after the answer chip. Its `counts.received` counts this return only (the receives since the first listed cylinder went onto the van), so a van's second run or a refill later in the day reads "0 of 2 received", not "1 of 3". The store can still receive any cylinder from any van (`STORE_RECEIVE`, §9.2).
- **`GET /cylinders/:code/history` events** add `toState` (the state after the move; null on older rows), `station: { name } | null` (a FILLED move: the refill's station) and `dayEnd: { businessDate } | null` (a move an approved day-end made: ADJUSTED, or REGISTERED from the sheet).
- **Audit diffs** name the order for the Activity line: `case.resolve { orderId, no }`, `confirmation.answer { response, no }` (never the customer's note or phone; CNF-039) and `confirmation.new_link { tokenVersion, send, no }`.

---

## 10. Increment 3: refills on scans, day-end, pilot setup [Inc 3]

### 10.1 Refills on QR scans (no money)
- **`POST /filling-orders`**: as §7.11, plus `refill_no` and `client_request_id`. A retry with the same `Idempotency-Key` returns the first refill (200, `Idempotent-Replay: true`); the same key with a different `fillingStationId`, `cylinderTypeId` or `requestedCount` gives 409 `IDEMPOTENCY_CONFLICT`.
- **`POST /filling-orders/:id/scans`** (the assigned DRIVER, exact): `{ scanId, phase: 'PICKUP' | 'FILL', code, entryMethod, makerId? [b1208], lat?, lng? }`. [b1208] The code resolves as in §9.2 step 5 with the refill's shop in context; a serial two makers share answers 409 `CYLINDER_PICK_MAKER {serial, makers, progress}` with the refill's progress, and an unknown or unmatched `makerId` `SCAN_CYLINDER_UNKNOWN`. `toCustodyType` and `toCustodyId` are refused (400), as in §9.3. Returns a `ScanResult` plus `refill: { status, picked, filled, received, requested }`. Resends and repeats answer as in §9.3: a PICKUP of a cylinder that already has an open line on this refill, or a FILL of a line that already has `filled_at`, returns 200 ALREADY_RECORDED with `X-Already-Applied` and never raises the counts.

  | Phase | Allowed in | Cylinder must be | Effect | Errors |
  |---|---|---|---|---|
  | PICKUP | ASSIGNED | After the §9.2 common steps (owner = the refill's distributor, `SCAN_WRONG_OWNER`; FAULTY or LOST, `SCAN_CYLINDER_BLOCKED`), in this order: not on another open refill, meaning a PICKED_UP or FILLED line of another refill that isn't COMPLETED or CANCELLED (a RETURNED line never blocks); in the pickup store, the home store; the refill's size; EMPTY or PART_FILLED; picked lines below requested | Line PICKED_UP. STORE → VEHICLE (the assigned van). Event SCAN_OUT with `filling_order_id` and no `trip_id`. The refill's driver becomes the responsible driver (§9.2); a FILL doesn't change it. | Status not ASSIGNED: `REFILL_WRONG_STEP` (§9.2 step 3). Then, in rule order: `REFILL_CYLINDER_ON_OTHER_REFILL`, `SCAN_NOT_AT_STORE`, `REFILL_CYLINDER_WRONG_SIZE`, `REFILL_CYLINDER_NOT_EMPTY`, `REFILL_COUNT_REACHED` `{requested}` |
  | FILL | EMPTIES_PICKED or AT_STATION (the first FILL sets AT_STATION) | After the common steps: a line of this refill that already has `filled_at` is the same move again (200 ALREADY_RECORDED, `X-Already-Applied`; `filled` doesn't change); otherwise a PICKED_UP line of this refill, with the cylinder still on the van | `filled_at`. Event FILLED (VEHICLE → VEHICLE). The state is unchanged until received. | Status not EMPTIES_PICKED or AT_STATION: `REFILL_WRONG_STEP`. No such line: `REFILL_CYLINDER_NOT_ON_THIS_REFILL` |

- **The return is the store's receive scan** (`POST /store/scans`):
  - VEHICLE → STORE, and the line becomes RETURNED;
  - the state becomes FULL if the line has `filled_at`, otherwise it is unchanged;
  - **when every picked line is RETURNED, the refill becomes COMPLETED** in the same transaction, with no money (audit `refill.complete`, actor SYSTEM).
- **`POST /filling-orders/:id/advance`** (the assigned driver): `{ to: 'EMPTIES_PICKED' | 'FILLED' }`.
  - EMPTIES_PICKED is "Leave store": status ASSIGNED with at least one picked line.
  - FILLED is "Leave station": status AT_STATION (at least one fill).
  - Otherwise 409 `REFILL_WRONG_STEP` `{currentStatus}`. Asking for the status the refill already has returns 200 with `X-Already-Applied`.
- **Cancel:** the owner, only in PENDING or ASSIGNED with zero picked lines (`REFILL_NOT_CANCELLABLE`). There is no office cancel and no `/fail`: a refill stays open until its cylinders are received, and anything that never returns shows up at day-end.
- **Retired** routes:
  - PATCH `picked-empties`, `at-station`, `filled` and `returned` give 410 `REFILL_USE_SCANS`;
  - PATCH `complete` gives 410 `REFILL_AUTO_COMPLETES`;
  - `GET /filling-stations` keeps sending `pricePerCylinderPaisa: "0"` to every caller (there is no version check), and writes ignore it. New apps don't read it. It goes with the post-pilot contract (DATA_MODEL §9).
- **Refill v2:**
  - PENDING → ASSIGNED (office).
  - ASSIGNED → EMPTIES_PICKED: "Leave store", with at least one pickup.
  - EMPTIES_PICKED → AT_STATION: the first fill.
  - AT_STATION → FILLED: "Leave station".
  - ASSIGNED, EMPTIES_PICKED, AT_STATION or FILLED → COMPLETED: the store receive that leaves no picked line un-received, whether or not every cylinder was filled. Unfilled cylinders keep their state. A refill with no picked line never completes; the owner cancels it.
  - PENDING or ASSIGNED with no pickup → CANCELLED (owner only).
  - RETURNED is no longer used.
- **[launch] The shop's drivers:** from "Leave store" until the store's first receive (12 hours after the first pickup at most, and 2 hours after the last fill), the refill's driver shows on the shop's `GET /distributor/drivers` (§7.3): the refills the background sharing counts (§7.14).

### 10.2 Day-end (system-made sheet, one row per cylinder)
While `dayEnd.enabled` is false, every route below answers 403 `FEATURE_DISABLED` with `X-Feature-Disabled: dayEnd` (a setting switch, §3.4). Day-end never moves money and never refuses a scan.

**The day row.** `day_closes` has one row per distributor and business date. It is created OPEN by the first sheet download for that date (two downloads at once still make one row, DATA_MODEL §7); no job creates rows, and a read never does. `:date` must be a real `YYYY-MM-DD` no later than the current business date, else 404 `DAY_NOT_FOUND`; an unknown office `:id` is 404 `DAY_NOT_FOUND`. A date with no row reads as status OPEN, stage `NOT_STARTED`, `lastUpload: null`. Every day-end DTO carries `stage` (`DayEndStage`, §1.4).

**Distributor routes** (DISTRIBUTOR exact, own days). Download and upload act only on an OPEN day or a date with no row: a SUBMITTED day answers 409 `DAY_ALREADY_SUBMITTED`, an APPROVED day 409 `DAY_LOCKED`.
- **`GET /day-end`**: `Page<{ businessDate, status, stage, submittedAt, approvedAt, differences }>`, the caller's days that have a row, newest first.
- **`GET /day-end/:date`** returns:
  ```
  { businessDate, status, stage, cutoffAt,
    summary: { inStore: { total, bySize }, onVans, withCustomers, deliveredToday, takenBackToday, receivedToday },
    lastUpload: { uploadedAt, version, differences } | null,
    officeNote: { kind: 'SENT_BACK' | 'REOPENED'; text; at } | null,
    allowedActions: ('DOWNLOAD' | 'UPLOAD' | 'SUBMIT')[] }
  ```
  - `summary` is live, except on an APPROVED day, which reads the totals frozen at approval.
  - `officeNote` is set while `stage` is `SENT_BACK`: the later of the send-back reason (`sent_back_at`) and the reopen reason (`reopened_at`).
  - `allowedActions`: DOWNLOAD while OPEN or with no row; UPLOAD while OPEN with a sheet made; SUBMIT when `stage` is READY.
- **`GET /day-end/:date/sheet.xlsx`** (exceljs) makes a new sheet. It is stored as a `DAY_END_SHEET` file (its id is chosen first, so the sheet can carry it), and the day's `sheet_file_id` and `sheet_snapshot_at` (the sheet time) point at it. **Only the newest sheet can be uploaded.** It changes no holder data and no uploaded lines.
  - [b1208] **Sheet format 2** (`smart-fleet-day-end/2`, cylinder identity, ADR-17, ADR-27): the first column is "Cylinder", each cylinder's label (`FAS 240225`, or `AG-C0042` for an old label), every cylinder of the distributor is listed (with or without an old number), sorted with `compareCylinders`, and no "Extra cylinders" sheet is written: a cylinder found that isn't on the list is added in the shop app. The rest of this section is format 2 where it differs; format-1 words are kept for days uploaded before the release.
  - Sheet "Cylinders" has one row per cylinder of the distributor, including LOST and FAULTY, as at the sheet time. Its columns:
    - Cylinder ([b1208] the label; format 1: "Cylinder number", printed `AG-C0042`; the upload reads any §1.1 form)
    - Size
    - App says: where ("In my store", "On driver's van · <plate>", "With customer · <customer name>", or "Missing" for a LOST cylinder)
    - App says: state (Full / Empty / Part-filled / Damaged; empty for a LOST cylinder)
    - Your count: where (In my store / On driver's van / With customer / Missing)
    - Your count: state (Full / Empty / Part-filled / Damaged)
    - Why different
  - Sheet "Extra cylinders" (format 1 only) was for numbers found that aren't on the list (number, size, state). [b1208] Format 2 writes none, and an Extra sheet in an uploaded file is ignored.
  - Hidden sheet "About" (exceljs state `veryHidden`; column A the key, column B the value): `format` = `smart-fleet-day-end/2` ([b1208]; was `/1`), `distributorId`, `distributorCode`, `businessDate`, `sheetFileId`. No HMAC: the sheet is the shop's own count, and the office approves every fix.
- **`POST /day-end/:date/upload`** (multipart field `file`) checks, in order, and stores nothing unless every check passes:
  1. The size is at most 2 MiB (2,097,152 bytes), else 413 `FILE_TOO_LARGE` `{ maxMb: 2 }`.
  2. The day: 404 `DAY_NOT_FOUND`; 409 `DAY_ALREADY_SUBMITTED`; 409 `DAY_LOCKED`.
  3. The file starts with the ZIP signature `PK\x03\x04`, unzips to at most 20 MB and has the day-end sheet's shape (at most 20,000 rows on a sheet and none numbered past 20,000, at most 200,000 cells in all, every range within row 20,000; §10.5), all checked before the workbook is read; it opens as a workbook and has an "About" sheet with that `format`; else 422 `DAY_SHEET_UNREADABLE` (never `FILE_TYPE_NOT_ALLOWED`, whose words are about pictures) (review23 money-data-01). [b1208] A format-1 sheet (downloaded before the release) is refused here too ("Download today's sheet and try again."); days already uploaded in format 1 still approve, extra lines included.
  4. `distributorId` is the caller's, else 422 `DAY_SHEET_WRONG_DISTRIBUTOR`. The answer holds nothing of the other shop.
  5. `businessDate` is `:date`, else 422 `DAY_SHEET_WRONG_DATE` `{ sheetDate, date }`.
  6. `sheetFileId` is the day's newest sheet, else 422 `DAY_SHEET_OUTDATED`.
  7. The "Cylinders" and "Extra cylinders" sheets exist with their headers unchanged, else 422 `DAY_SHEET_UNREADABLE`. [b1208] Format 2: only "Cylinders", with its format-2 headers; `rows[].sheet` is then always `CYLINDERS`.
  8. Every row reads (the row rules below), else 422 `DAY_SHEET_ROW_ERRORS` `{ rows: [{ sheet: 'CYLINDERS' | 'EXTRA', row, code, message }], total }`: `row` is the Excel row number (the header is row 1), each row gets the code of the first rule it breaks, at most 100 rows are listed in sheet and row order, and `total` counts them all.

  Then one transaction: store the file (`DAY_END_UPLOAD`, `upload_file_id`), replace the day's lines (one per cylinder of the distributor, plus one per extra row), and set `upload_version + 1`, `uploaded_at` and `uploaded_by_user_id`. **It changes nothing in the holder data.** It answers 200 `{ version, differences: [{ id, diff, fix, shortCode, sizeLabel, app: { place, state, plateNo, customerName }, sheet: { place, state }, note, movedSinceSheet }], summary }`. `movedSinceSheet` is true when the cylinder's last event is newer than the sheet time. A refused upload leaves the version, the lines and the stage as they were.
- **Row rules.**
  - Numbers on both sheets read like a typed number (`parseCylinderNo`: "42", "0042", "C0042" or "AG-C0042", any letter case) and are stored in the normal form `AG-C0042`. A number with another shop's code is `OTHER_SHOP_NUMBER`, decided from the code alone: other shops' cylinders are never looked up. The "Your count" words match case-insensitively after trimming (’ reads as ', and the hyphen in Part-filled is optional). A blank "Your count" cell means the same as the app; a cylinder row deleted from the sheet matches.
  - Cylinders sheet, checked in this order: the number must be a cylinder number at all (`NUMBER_INVALID`), carry no other shop's code (`OTHER_SHOP_NUMBER`), be one of the caller's cylinders (`NOT_ON_LIST`) and be listed once (`DUPLICATE_NUMBER`); then the "Your count" words (`PLACE_UNKNOWN`, `STATE_UNKNOWN`); then the reason. A differing row needs "Why different" of at least 3 characters after cleaning (line breaks and tabs become spaces, other control characters are removed, spaces collapse, trimmed), cut to 200 (`REASON_REQUIRED`); there is no reason-code list. A LOST cylinder reported In my store needs a state (`STATE_UNKNOWN`). A reason on a matching row is ignored.
  - Extra cylinders sheet, checked in this order: a number that isn't a cylinder number is `NUMBER_INVALID`, one with another shop's code `OTHER_SHOP_NUMBER`, one that is one of the caller's cylinders `ON_LIST`, one listed twice `DUPLICATE_NUMBER`; then a row needs a size from the list (`SIZE_UNKNOWN`) and a state (`STATE_UNKNOWN`). It becomes an `UNKNOWN_CYLINDER` line with fix `REGISTER`.
  - Codes and English (shared-types `DAY_END_ROW_ERROR_EN`, the screen spec's short text; shop key `dayEnd.rowError.<code>`): `PLACE_UNKNOWN` "Where: use In my store, On driver's van, With customer or Missing."; `STATE_UNKNOWN` "State: use Full, Empty, Part-filled or Damaged."; `REASON_REQUIRED` "Write why this row is different." (the rule stays at least 3 characters); `NOT_ON_LIST` [b1208] "Not on your list. Add new cylinders in the app." (was "Not your cylinder. Put new numbers on Extra cylinders."); `DUPLICATE_NUMBER` "This number is on the sheet twice."; `NUMBER_INVALID` [b1208] "Don't change the Cylinder column." (was "This isn't a cylinder number."); `OTHER_SHOP_NUMBER` "Another shop's label. Call the office."; `ON_LIST` "Already on the Cylinders sheet. Fill in its row there." and `SIZE_UNKNOWN` "Pick a size from the list, like 11.8 kg." (format 1's Extra sheet only; format 2 no longer gives them).
  - [b1208] **Format 2's Cylinder cell** is read with `readCylinderEntry` (the §11.8 forms): an old full number of another code is `OTHER_SHOP_NUMBER`; no reading, or a bare serial that names none or several of the shop's cylinders, is `NUMBER_INVALID`; a reading that names no cylinder of the shop is `NOT_ON_LIST`; then the rules above. A line's `sheet_key` is the label at upload (unique within a shop). [b1208 review] SRV-X1: the cell is first looked up by its exact label among the shop's cylinders (so the sheet's own "ALP LPG-C12345", a serial stored before registration refused that shape, is that cylinder again), then the old-number rule; other shops' numbers and numbers not on the list keep their errors.
- **Differences and fixes.** For comparing, the app's place is NOT_FOUND ("Missing") for a LOST cylinder, else its holder (STORE, VAN or CUSTOMER). `diff` is `MATCH`, `PLACE_DIFFERS`, `STATE_DIFFERS`, `PLACE_AND_STATE_DIFFER` or `UNKNOWN_CYLINDER`. Each differing line's `fix` (`DayCloseFix`) follows from its stored values:
  - `MARK_LOST`: the sheet says Missing. State LOST, holder unchanged.
  - `MOVE_TO_STORE`: the sheet says In my store and the app has it on a van, with a customer or LOST. Holder: the home store; state: the sheet's state if given.
  - `NOTE_ONLY`: the sheet says On driver's van or With customer and the app has it elsewhere. The sheet names no van or customer, so nothing changes; the office checks it by hand.
  - `SET_STATE`: the same place and another state (Full FULL, Empty EMPTY, Part-filled PART_FILLED, Damaged FAULTY).
  - `REGISTER`: an extra number ([b1208] a format-1 sheet's only). On approval it becomes a new cylinder in the home store with the row's size and state and the **next** short number, not the sheet's; its label must be printed.
- **`POST /day-end/:date/submit`** `{ version, note? (at most 300) }`. Checks in order: the date (404 `DAY_NOT_FOUND`); APPROVED 409 `DAY_LOCKED`; SUBMITTED with this version 200 with `X-Already-Applied` (nothing written), with another version 409 `DAY_ALREADY_SUBMITTED`; `stage` not READY (no upload from the newest sheet since the last send-back or reopen) 409 `DAY_SHEET_NOT_UPLOADED`; `version` ≠ `upload_version` 409 `DAY_VERSION_CHANGED`. Then one transaction: SUBMITTED with `submitted_at`; alert `DAY_END_SUBMITTED` (resource the day, deduplicated; approve and send-back resolve it); audit `day.submit` with the note as reason. Returns the day.

**Office routes** (office exact):
- **`GET /admin/day-end?status&cursor`**: `Page<{ id, businessDate, distributor: { id, businessName }, status, stage, version, differences, uploadedAt, uploadedBy }>`. The website's tabs are `status`: To approve SUBMITTED, Open OPEN, Locked APPROVED.
- **`GET /admin/day-end/:id`**: the day with `stage`, `version`, `summary`, `fixesToApply` (differing lines whose fix isn't `NOTE_ONLY` and whose cylinder hasn't moved since the sheet), the lines with `diff ≠ MATCH` (as in the upload answer, plus `lastScanAt`), and `files: { sheetFileId, uploadFileId }`. The website's two download links open `GET /files/:id/url` (§7.10); a link is hidden while its id is null.
- **`POST /admin/day-end/:id/approve`** `{ version }`. Checks in order: 404 `DAY_NOT_FOUND`; OPEN 409 `DAY_NOT_SUBMITTED`; APPROVED with this version 200 with `X-Already-Applied`, with another version 409 `DAY_LOCKED`; `version` ≠ `upload_version` 409 `DAY_VERSION_CHANGED`. Then one transaction (DATA_MODEL §5.4): lock the day; apply every line's fix except `NOTE_ONLY`, skipping a line whose cylinder moved since the sheet (`skipped_moved_at`); write one ADJUSTED event (source `DAY_END_FIX`, the line's reason, actor the approver) or REGISTERED event per applied line; set APPROVED with `approved_at`, `approved_by_user_id`, `locked_at` and the frozen `totals`; audit `day.approve`. **No money.** Returns `{ day, registered: [{ id, code, shortNo, shortCode, sizeLabel }] }`, so the new labels can be printed. Allowed before the day's cut-off too.
- **`POST /admin/day-end/:id/send-back`** `{ reason (5–300) }`: SUBMITTED → OPEN with `sent_back_reason` and `sent_back_at`; audit `day.send_back`. A repeat right after it (OPEN, no upload since): 200 with `X-Already-Applied`, the first reason kept. Any other OPEN day 409 `DAY_NOT_SUBMITTED`; APPROVED 409 `DAY_LOCKED`.
- **`POST /admin/day-end/:id/reopen`** `{ reason (5–300) }`, rare: APPROVED → OPEN with `reopen_reason` and `reopened_at`, `locked_at` cleared; applied fixes stay. A later upload keeps each applied fix's link: the new line of the same cylinder, or of the same extra number, takes over the old line's `applied_event_id`, and a registered number left off the new sheet passes it to the new cylinder's own line. So the history's `dayEnd` stays. An extra number this day already registered is listed again but isn't registered again: it isn't in `fixesToApply`, and the approval counts it unchanged. At approval a line's own earlier fix isn't a move since the sheet (review23 holder-scans-07). Audit `day.reopen`. A repeat right after it: 200 with `X-Already-Applied`. Any other state 409 `CONFLICT_STALE_STATE` `{ currentStatus }`.

**The lock** freezes the day's lines and summary. `DAY_LOCKED` comes only from the day-end routes above; scans, orders, top-ups, corrections and expenses never check it. A move after the sheet, even one before the cut-off on a day already approved, shows on the next sheet.

DayClose:
- none → OPEN (the first sheet download);
- OPEN → SUBMITTED (distributor);
- SUBMITTED → APPROVED (office, locks the day) or back to OPEN (send-back);
- APPROVED → OPEN (reopen).

### 10.3 Pilot setup and reset CLI (no HTTP)
**`npm run pilot:setup -- --file pilot/<name>.json [--test] [--dry-run]`.** The file is zod-validated and contains:
- the city;
- zones as GeoJSON (each must pass `ST_IsValid` with area > 0; active zones may not overlap: two zones overlap when their interiors share more than 1 m², `ST_Area(ST_Intersection(a, b)::geography) > 1`; a shared border or point is fine, because border points resolve by the area rule, DATA_MODEL §6.6);
- the two office users (name, phone), created as SUPER_ADMIN and never test rows;
- distributors (code, phone, store);
- delivery prices;
- cylinder types;
- drivers and vans;
- stations;
- settings (`topup.account`, support phone, limits, messaging allowlist);
- labelled starting stock: a count per distributor and size; [b1208] or a list of cylinders with their stamps (below);
- [b1208] cylinder makers: `makers: [{ name, shortName }]` (at most 50; unique by short name and by name key), written after the cylinder types, upserted by short name (a changed name is updated; a name key another maker uses refuses the run);
- customers (optional): distributor code, name, phone, address pin and label, notes. The normal customer rules apply: a Pakistani mobile, unique per distributor, and a pin in an active zone where that distributor has a price;
- opening balances (optional, only with `--test`): distributor code, amount in paisa and a note.

Behaviour:
- **All or nothing.** It checks the whole file first (shapes; overlaps among the file's zones and with active zones already stored; store and customer pins against the zones; codes, phones, prices, settings and stock), then writes everything in **one database transaction** through the services, so their rules and audit rows apply. A refused run writes nothing and exits 1, naming the first bad entry (its JSON path) with its error code and English text. `--dry-run` runs the checks, prints what would be created or changed, writes nothing and exits 0 (1 when a check fails).
- **Re-runs** upsert by natural key (city and zone names, phones, distributor codes, distributor and zone for prices, size for cylinder types, plate numbers, station names, distributor and phone for customers) and never create duplicates. Stock is topped up to the file's count per distributor and size, never removed.
- [b1208] **Stock comes in two forms.** The count form `{ distributor, cylinderType, count, state? }` makes old-label cylinders (AG-C numbers) and is **refused without `--test`** (at `stock[i].count`, `NOT_ALLOWED`: "Stock by count makes old-style labels. List each cylinder, or add them in the shop app."); it tops up the shop's old-label cylinders of that size (counted by their old number, so a cylinder that later got its stamps still counts). The listed form `{ distributor, state?, cylinders: [{ maker (short name), serial, cylinderType (code), testDate ("YYYY-MM"), tareKg }] (1–2000) }` registers each cylinder by maker + serial through the registration service (§11.8; REGISTERED source REGISTRATION, audit actor SYSTEM `cli:pilot-setup`): a re-run leaves an identical cylinder alone, and a different one, or another shop's, refuses the run naming `stock[i].cylinders[j]`. On live, stock is the listed form or empty (shops add cylinders in the app). [b1208 review] SRV-4: a serial shaped like an old number ("LPG-C12345", alone or with its maker) is refused at `stock[i].cylinders[j].serial` (`INVALID_SERIAL`, "This looks like an old label. Type the S.NO without the dash.").
- **Opening balances** are written once per distributor as a correction ADD with reason `OPENING_BALANCE` (shown as "Opening balance"), actor SYSTEM `cli:pilot-setup` and request key `pilot-setup:opening:<distributorId>`; a re-run never changes a balance. A file with opening balances and no `--test` is refused. On live, balances come only from top-ups and office corrections (ADR-11).
- **Passwords:** each login the run creates gets a random 12-character password, printed once at the end of a successful run (name, role, phone, password) to the terminal only: never logged, stored in clear or written to a file. A re-run creates no password and never resets one.
- **`--test`** marks the distributors, their users, the drivers' users and the vans `is_test`. Office users are never test rows.
- It writes a labels CSV for the cylinders it registers, and one `pilot.setup` audit row (actor SYSTEM `cli:pilot-setup`; diff: counts created and changed per kind). On the server it runs inside the API image with the setup folder mounted (§10.5, "Pilot setup and reset"). [b1208] The CSV's columns are Cylinder number (the label: `AG-C0042` or `ALP 240225`), QR value (the old QR value, or the serial), Size, State, Shop code, Shop, Maker, Serial, Test date (`12.25`) and Tare kg; the last four are empty for an old label. Rows go by shop, then in `compareCylinders` order.

**`npm run pilot:reset -- --yes [--dry-run]`:**
- It plans the deletion of every `is_test` distributor, user and van and what hangs off them: the rows they own (by `distributor_id`, `driver_id`, `user_id` or `vehicle_id`) and the rows under those (order lines, trips and stops, payments, ledger rows, customers and addresses, cylinders and their events, stop rows, refills, confirmations and messages, day-end rows, alerts, stored-file rows, push tokens, expenses on a test van or driver). It also deletes the `audit_logs` rows whose actor, `distributor_id` or `resource_id` is a deleted row: the one exception to the append-only log. Actor columns that point at office users don't keep a row.
- It refuses (exit 1, nothing deleted) when a row it would keep points at a row it would delete, for example a non-test distributor's order on a test van's trip, naming the first such row (table, id and short number).
- `--dry-run` prints the plan (rows per table) and exits 0. Without `--yes` it prints the plan, deletes nothing and exits 1 with "Nothing deleted. Run again with --yes to delete."
- With `--yes` it deletes in foreign-key order in one transaction, then writes one `pilot.reset` audit row (actor SYSTEM `cli:pilot-reset`; diff: rows deleted per table). Storage objects stay in the bucket.
- On production (`APP_ENV` or `NODE_ENV` is `production`) it refuses unless `--allow-production --confirm-db <name>` names the current database (`current_database()`).

**Data files.** The repo keeps `pilot/test.json`, the machine copy of the standard test data in TEST_CASES.md: the people with their sign-in phones, both shops, the zones and prices, the cylinder types, the 35 cylinders, the drivers and vans, "Lahore Filling Station", the dummy company account, the customers Sana, Usman and Hina, and Ahmed Gas's Rs 5,000 opening balance. `pilot/rehearsal.json` is the same without Sana and Usman (the shop adds them during the rehearsal), with the team's real test phones. `demo-seed.ts` is retired. [b1208] Both add the makers "Alpha Cylinders" (ALP) and "Beta Cylinders" (BET) and keep their count stock (they run with `--test`). `docs/pilot/pilot-setup.sample.json` adds the same makers and one listed stock entry for AG (ALP 240225, BET 240225 and ALP 240226: 11.8 kg, T.D 2025-12, Full), so its dry run reads 38 cylinders.

### 10.4 Retirements and tests
- `POST /reconciliations` gives 410 `RECONCILIATION_RETIRED`.
- **Tests:**
  - A refill can't pick more than requested or more than 30, and can't fill an unpicked cylinder.
  - The last receive completes the refill, and a refill never writes a ledger row.
  - The owner can't cancel after pickup.
  - An upload changes nothing, and a refused upload stores nothing. Approval applies exactly the listed fixes (never `NOTE_ONLY`) and skips moved cylinders. A locked day refuses day-end changes (`DAY_LOCKED`) but never a scan.
  - The two-distributor leak test, built with the setup script, passes before distributor #2 joins.

### 10.5 As built (Inc 3 server, 2026-10-24)
These points settle what §10.1–§10.4 left open, as the Increment 3 server builds them (CHANGELOG "Increment 3 server, 2026-10-24"). The money model is unchanged: no refill, day-end, setup or reset path moves money, except the setup's opening balances, written once through WalletService and only with `--test`.

**Release and settings (§6):** `RELEASE_INCREMENT` is 3. `dayEnd.enabled` defaults to `RELEASE_INCREMENT >= 3`, so it is on in the Inc 3 build (public and editable; `features.dayEnd` follows it). DAY-018's "with dayEnd.enabled false" starts with `PATCH /settings/dayEnd.enabled { value: false, reason }`; FND-001 expects `features.dayEnd` true.

**Refills on scans (§10.1):**
- Requests: `refill_no` comes from the shop's own counter, so AG-R001 and BG-R001 have no gap or duplicate even when two are sent at once. The `Idempotency-Key` is stored as `client_request_id` and compared on `fillingStationId`, `cylinderTypeId` and `requestedCount` (UUIDs lower-cased). Without a key every request is a new refill, still numbered. There is no balance check and both prices read "0".
- Locks: a refill scan locks the cylinder first, then the refill, the same order as the store's receive, so a fill and a receive of one cylinder can't deadlock. The refill lock serialises pickups on one refill (the count can't pass `requested`) and a cancel against the first pickup; the step check (§9.2 step 3) is repeated under it.
- A PICKUP of a cylinder whose line on this refill is RETURNED (the store took it back off the van) opens that one line again; `picked` counts every line, so the request still can't be passed. A pickup never stamps `load_started_at` and never touches a trip.
- Answers: scan refusals carry `details.progress = { type: 'REFILL', status, requested, picked, filled, received }`; the 404 for anyone but the assigned driver carries nothing. `GET /filling-orders/:id` and every refill action's answer (assign, cancel, advance, scans) list the picked cylinders (`cylinders: RefillLineDto[]`); lists don't. A line's `picked_up_at` and `filled_at` equal their events' `created_at`.
- Every refill pickup, fill and store receive of a refill cylinder carries `cylinder_events.filling_order_id`, so the cylinder history names the refill (`events[].refill: { shortCode }`, G06-06) and a refill's moves can be read from it.
- Audit: the `refill.create`, `refill.assign`, `refill.cancel` and `refill.complete` diffs carry `refill` (`AG-R001`). `refill.complete` on the last receive: actor SYSTEM `scan:store-receive`, resourceType `refill`, diff `{ distributor, refill, count, size, picked, filled, receivedBy (the shop's user id), eventId }`; `completed_at` equals the last line's `returned_at`, the receive event's time (one transaction). `custody.typed_entry` for a refill scan carries `{ typed, shortCode, action: REFILL_PICKUP | REFILL_FILL, eventId, fillingOrderId }`.
- Retired routes: the count-step PATCHes keep their ownership check first (404 unless you are the assigned driver), then answer 410 `REFILL_USE_SCANS` whatever the body; the office's `/complete` is 404 for an unknown refill, else 410 `REFILL_AUTO_COMPLETES`. Appendix A's Inc 3 cell applies to the PATCH step routes only: `GET /filling-orders/driver/mine` keeps answering (the 0.2.0+ Refills list reads it).
- §5.1, one exception to "custody may call none": for the store's receive of a refill cylinder, ScanService calls `filling-orders/refill-receive.ts`, so `filling_orders` and `filling_order_cylinders` are still written only by their owning module. The cylinder history also imports `refillShortCode`, read-only. The day-end approval uses the same two steps (below).
- §9.4 and §9.9 with refills: in `GET /store/incoming` a van holding only refill cylinders has `trip: null` and `driver` = the van's current driver, and its cylinders have `came: 'REFILL'` with `refill: { shortCode }`. A cylinder on an open refill line (PICKED_UP or FILLED, of a refill not COMPLETED or CANCELLED) doesn't block a delivery trip's "Finish trip" (`TRIP_VAN_NOT_EMPTY`) and isn't counted by the 03:00 van check; `PATCH /drivers/:id/vehicle` still counts it.
- A cylinder an approved MARK_LOST fix marked lost while on a van (its last move is that ADJUSTED event, from the van, to LOST) stays on the van's record: `VanCounts.total` counts it and My van lists it as Lost. It no longer keeps the van loaded: `TRIP_VAN_NOT_EMPTY`, the trip's `van.cylinders` and COMPLETE, the 03:00 check, `VEHICLE_HAS_CYLINDERS` and `GET /store/incoming` all leave it out. Any later move makes it a normal cylinder again (a take-back keeps LOST, §9.2 step 9; or a store receive). A refill line on it stays open until a receive, as before (review23 holder-scans-05, robustness-jobs-03).
- §10.4: `POST /reconciliations` answers 410 `RECONCILIATION_RETIRED` after the role guard (the office and shops still get 403), whatever the body, tied to `RELEASE_INCREMENT >= 3`. Nothing is stored.
- UI gate (2026-10-25): the routes that show one refill (`GET /filling-orders/:id` and every refill action's answer) add `assignedAt`, the time of its newest `refill.assign` audit row (null before; lists leave it out): the shop's timeline "Driver assigned · 9:40 am".

**Day-end (§10.2):**
- No job creates OPEN days (G09-10): the first sheet download does, with `INSERT … ON CONFLICT` then `FOR UPDATE`, so two downloads at once make one row. The only 03:00 job stays the van check.
- `summary`: `inStore`, `onVans` and `withCustomers` count the distributor's cylinders by their app place now; a LOST cylinder is in none of them, a FAULTY one in the store counts in `inStore`, and `inStore.bySize` goes lightest first. `deliveredToday` counts DELIVERED moves (the office's manual delivery included), `takenBackToday` PICKED_UP_EMPTY moves and `receivedToday` SCAN_IN moves into the home store (refill receives included), each within the `:date`'s business-day range under the current day settings. An APPROVED day reads its frozen `DayCloseTotals` (`summary`, `byPlace`, `byState`, `bySize`, `cylinders`, `fixes`, `frozenAt`), counted after the approval's fixes.
- The clock: only the current business date follows the clock day-end reads (`DayEndClock`; the e2e tests pin it). Every stored time, and so every time shown, is the real time, because the scan routes write move times with the real clock and "moved since the sheet" compares the two. The sheet time is taken before the cylinders are read, so a move racing the download is flagged rather than missed.
- Upload refusals the contract doesn't name: no multipart file is 400 `VALIDATION_FAILED` on `file` (REQUIRED); another field name or a malformed body is 400 `VALIDATION_FAILED` on `file` (INVALID_VALUE). Encrypted and ZIP64 archives, and archives of more than 2,000 entries, are 422 `DAY_SHEET_UNREADABLE`; the ZIP check inflates every entry against the 20 MB cap, so a lying header is caught. The 20,000-row limit counts the header row.
- [review23] The shape check scans every part exceljs parses before exceljs runs, and refuses with 422 `DAY_SHEET_UNREADABLE`:
  - more than 8 sheets;
  - more than 20,000 rows on a sheet, a row numbered past 20,000, or 60,000 rows in all;
  - more than 200,000 cells (`DAY_SHEET_LIMITS.maxCells`) or 200,000 shared strings;
  - a merged range, data validation, conditional format, defined name or declared dimension past row 20,000;
  - more than 1,000 of one of these kinds, more than 10,000 merged cells, or more than 200,000 cells covered by validations, by conditional formats or by names;
  - a column past XFD;
  - more than 1,000,000 XML elements, or 100,000 in a part other than a sheet or the shared strings;
  - a DOCTYPE.

  So a dropdown dragged down whole columns, a merge down a column, or a filter written as `$A$1:$G$1048576` is refused. References without row numbers (`$A:$G`), a whole-sheet selection and `<col max="16384">` are fine. The documented-maximum sheet (19,999 cylinder rows and 200 extra rows, all filled) has 140,613 cells and 10.7 MB unzipped (review23 money-data-01, security-02, robustness-jobs-01).
- The ZIP check also refuses an archive JSZip would read another way: a gap before the end record, more directory entries than the end record counts, an entry whose local and central names differ or aren't plain ASCII, or a Unicode-path field.
- One file is read at a time per API instance (ADR-23): another upload waits its turn (at most 2 waiting, each up to 15 s); beyond that 503 `SERVICE_UNAVAILABLE` with `Retry-After: 10`. The shop app offers "Try again" on it.
- At most 20 uploads per 10 minutes per shop login (§3.6).
- Row rules: `DUPLICATE_NUMBER` goes to the later rows. A code no shop has (`ZZ-C0007`) is `OTHER_SHOP_NUMBER`, decided from the code alone. Headers compare case-insensitively with spaces collapsed, sheet names case-insensitively, and cells right of the contract's columns are ignored. Fully blank rows are skipped, so an emptied or deleted cylinder row matches. The Extra cylinders "Size" takes the words (`11.8 kg`), the weight (`11.8`, `11,8`, `15kg`) or the type's code or name. The row-error English is the shorter text of shared-types `DAY_END_ROW_ERROR_EN` (UX_MOBILE §8.3), for example `PLACE_UNKNOWN` "Where: use In my store, On driver's van, With customer or Missing." and `OTHER_SHOP_NUMBER` "Another shop's label. Call the office."; `REASON_REQUIRED` keeps its 3-character rule. The screen spec's shorter `REFILL_COUNT_REACHED` text is not used: REF-016 and REF-030 keep "All picked up: 2 of 2."
- Lines (DATA_MODEL §5.3): `system_*` are read inside the upload's transaction; `reported_place` and `reported_state` are the sheet's raw words (null for a blank cell), and the fix is derived from them (`deriveDayCloseFix`, shared-utils). An Extra cylinders line stores `reported_place` STORE and keeps the sheet's number as `sheet_key` (`AG-C0099`) with `cylinder_id` NULL; its `applied_event_id` links to the new cylinder's REGISTERED event, and the new cylinder gets `next_cylinder_no` and a `<type code>-<8 hex>` QR value and serial, as the bulk register makes them.
- Approval: `skipped_moved_at` is the time of the move that caused the skip (the cylinder's last event). The moved check runs before NOTE_ONLY, so a moved NOTE_ONLY line counts as skipped. In the office review `movedSinceSheet` and `fixesToApply` are recomputed from the cylinders now; the approval's own ADJUSTED event doesn't count as a move since the sheet, and `lastScanAt` is the cylinder's newest move. So a scan after the lock of a differing line's cylinder is recorded and shows as moved since the sheet in the locked day's review, while the day's lines and summary stay frozen; the next business date's sheet lists the cylinder where it now is.
- A MOVE_TO_STORE fix of a cylinder still on an open refill line brings it back for its refill, as the store's receive would (refill-receive.ts; the cylinder locked first, then the refill): the ADJUSTED event carries `filling_order_id`, the cylinder takes the sheet's state, or FULL when the sheet gives none and the line was filled, the line becomes RETURNED and the last one back completes the refill (`refill.complete`, actor SYSTEM `day-end:approve`). A SET_STATE or MARK_LOST fix keeps the holder, so that line stays open until the store receives the cylinder.
- DTOs: `submittedAt` is sent while SUBMITTED or APPROVED, `approvedAt` and `approvedBy` only while APPROVED; the columns keep their history across send-back and reopen. The shop's `officeNote` is set only while the stage is SENT_BACK; the office detail's `officeNote` is the latest note whenever one exists. The office `allowedActions` are SUBMITTED `['APPROVE', 'SEND_BACK']`, APPROVED `['REOPEN']`, OPEN `[]`. DAY-006 step 3: with no upload the version is 0, which `dayEndSubmitSchema` (version ≥ 1) refuses with 400; a submit with version 1 on a day with no upload, or on a date with no row, is 409 `DAY_SHEET_NOT_UPLOADED`.
- The sheet file: `Content-Disposition: attachment; filename="day-end-<CODE>-<YYYY-MM-DD>.xlsx"` and `Cache-Control: no-store`; stored under `uploads/<yyyy-mm-dd>/<id>.xlsx` with the xlsx type through `FilesService.storeGenerated` (the shop is the uploader of both workbooks, so `GET /files/:id/url` gives the shop its own, the office both, anyone else 404 `FILE_NOT_FOUND`). The "Your count" columns and the Extra sheet's Size and State offer list validations (warning style, blanks allowed); the header row is frozen and the "Your count" headers are highlighted.
- The alert `DAY_END_SUBMITTED`: resourceType `DayClose`, severity INFO, context `DayEndSubmittedContext { dayCloseId, distributorId, businessDate, version, differences, note }`, one OPEN or ACKNOWLEDGED alert per day (a resubmit refreshes it); approve and send-back resolve it. Audit: `day.submit {businessDate, version, differences}` with the note as reason; `day.approve {businessDate, version, applied, skipped, unchanged, registered, registeredCodes}`; `day.send_back` and `day.reopen {businessDate, version}` with the reason.
- UI gate (2026-10-25): `DayEndUploadResult` adds `checked`, the cylinders the upload checked (every cylinder of the shop on the sheet, lost and damaged ones included, plus each Extra row of a format-1 sheet): Check and send's "35 cylinders checked".
- [b1208] Sheet format 2 (§10.2): every cylinder is listed, not only those with an old number; lines key on the label; `sheetOrder` uses `compareCylinders`, with a format-1 day's extra lines last; the approval still registers a format-1 day's extra lines as before. The format-1 notes on the Extra sheet above apply to days uploaded before the release only.
- DAY-012 as built: when the approval wins the race, the fix makes AG-C0016 Empty and the driver's LOAD is refused with `SCAN_NOT_FULL` (a scan rule, never `DAY_LOCKED`); when the scan wins, the line is skipped. Either way the cylinder has one holder and every move is kept in order.
- DAY-017 as built: at 2026-10-22 02:30 Karachi the 22nd isn't a business date yet, so `GET /day-end/2026-10-22` then answers 404 `DAY_NOT_FOUND`. After the cut-off moves to 00:00, AG-C0024's 02:30 receive regroups into the 22nd (stored times never move; "today" counts regroup at once).
- `GET /admin/summary` adds `refills: { needsDriver, oldestNeedsDriverAt }` (PENDING refills: "Refills need a driver"; the same refills as the office's needs-driver tab, §7.11) and `dayEnd: { toApprove, oldest: { id, businessDate, distributor } | null }` (SUBMITTED days: "Day-end ready to approve"), the second left out while `dayEnd.enabled` is off.

**Pilot setup and reset (§10.3):**
- The file format is shared-validation `pilotSetupFileSchema`, with `docs/pilot/pilot-setup.sample.json` as the documented example (the standard test data; `pilot/test.json` is the same data and `pilot/rehearsal.json` the same without Sana and Usman). Sections: `city`, `zones [{ name, shape (MultiPolygon, or a Polygon read as one), active }]`, `officeUsers`, `cylinderTypes`, `distributors [{ code, businessName, ownerName?, phone, cnic?, store }]`, `prices [{ distributor (code), zone (name), basePaisa (the delivery cost per order), note? }]` (a file written before 2026-10-26 may still list `sizes`: they parse and are ignored, and the run prints "Note: prices[i] AG in North: per-size amounts are ignored; the delivery cost is one amount per order (basePaisa)."), `drivers [{ name, phone, licenceNo, cnic?, van? { plateNo, capacityUnits, homeZone } }]`, `stations`, `settings` (a record by registry key), `stock [{ distributor, cylinderType, count, state }]`, `customers`, `openingBalances [{ distributor, amountPaisa, note 10–300 }]`, and an optional `description`. Every object is strict (an unknown key is `NOT_ALLOWED`), natural keys are unique (`DUPLICATE_ITEM`) and references resolve inside the file (`INVALID_CHOICE`); any issue under `zones[i].shape` is `ZONE_INVALID_SHAPE`.
- Check order: the file and the whole-file rules first (phones normalised and unique across logins and per shop's customers, one cylinder type per size, opening balances only with `--test`), then the zone shapes and overlaps (read-only; an overlap names both zones and the shared area in m²). After that every rule is the services' own, applied in section order inside the one transaction: city, zones, office users, cylinder types, distributors, prices, drivers and vans, stations, settings, stock, customers, opening balances. `--dry-run` runs the same write and rolls it back, so its plan is exact. Exit codes: 0 done, 1 refused or failed (nothing written), 2 bad arguments, 3 done but the labels file could not be saved (the labels are printed; `GET /cylinders` lists the QR values; review23 robustness-jobs-08). In the image (dist only, no `scripts/` or `pilot/`), run `node dist/modules/pilot-setup/cli/pilot-setup.js` / `pilot-reset.js` with the setup folder mounted (`-v /srv/smartfleet/pilot:/pilot --file /pilot/<name>.json --labels /pilot/<labels>.csv`), or copy the file in for `docker exec` (infrastructure/aws/README.md "Pilot setup and reset on the server"). Without `--labels` the CSV lands in `/app` inside the container. New flag `--labels <file.csv>` (default `./pilot-labels-<UTC yyyymmdd-HHMMss>.csv`, never overwritten; columns Cylinder number, QR value, Size, State, Shop code, Shop, and [b1208] Maker, Serial, Test date, Tare kg, §10.3).
- Re-runs: zones match by name within the city, case-insensitive (shape and active changes go through ZonesService); shops by code (contact and store changes through DistributorsService; a PENDING shop is activated, a SUSPENDED one stays suspended); an equal price writes nothing; drivers by phone (an existing driver keeps its profile; its van is linked with `assignVehicle`, refused while a van holds cylinders); vans by plate; stations by name; a setting the office may edit, or `topup.account`, else `SETTING_NOT_EDITABLE` (an equal value writes nothing); stock is topped up and never removed; customers by shop and phone, only created; opening balances once (a re-run notes a different amount and changes nothing); an existing SUPER_ADMIN with the phone is that office login, any other user with it `USER_PHONE_IN_USE`. Every successful run, a re-run included, writes one `pilot.setup` row.
- Cylinder types match by code, else by weight (one stored type per size); the file's code then names the stored type within the file, so the sample also loads on a server seeded with the `LPG_*` types. A stored code with another weight is refused, and two file types of one weight are `DUPLICATE_ITEM`.
- `--test`: a test run may only touch test rows and a plain run only live rows (`VALIDATION_FAILED` `NOT_ALLOWED` naming the entry), so live data can't be marked test and later reset. `--test` is refused on live, judged by the deployment name (`APP_ENV`, else `NODE_ENV`), so staging (`NODE_ENV=production`, `APP_ENV=staging`) can still run it; a plain setup runs on live. The reset uses the stricter reading: `APP_ENV` or `NODE_ENV` production.
- Office users are created as `users:create-office` does (ACTIVE SUPER_ADMIN, audit `user.create_office`) but in the run's transaction with actor SYSTEM `cli:pilot-setup`. Passwords are 12 characters from an alphabet without 0/O/1/l/I (about 69 bits), printed once after the commit; a dry run makes none.
- Stock: new cylinders are registered as the bulk register makes them (next short number, `<type code>-<8 hex>` QR value, one REGISTERED move through `ScanService.registerMoves`, the legacy lot, a `cylinders.bulk_register` row with actor SYSTEM). `cylinder_events.actor_user_id` is required, so these moves name the file's first office login, else the oldest active SUPER_ADMIN, else the shop's own login. [b1208] That is the count form, now only with `--test`; the listed form goes through `CylinderRegistrationService.registerTx` with the same event actor, in the run's transaction (§10.3, §11.8). Makers are written through `CylinderMakersService`, so a maker's short name equal to a file's shop code (or a stored one) refuses the run.
- Reset: the plan comes from `reset/reset-graph.ts` (a DB test checks it covers every foreign key and deletes children first). The roots are the `is_test` distributors, users (never SUPER_ADMIN, ADMIN or DISPATCHER) and vans; a deleted shop's or driver's login and the shop's store go with them, then the rows they own and the rows under those until nothing new is added, then the alerts, alert rules, support tickets and audit rows whose resource, actor or distributor is a deleted row. Kept rows that point at a deleted row refuse the reset, in `POINTS_AT` order, orders first. It deletes in one REPEATABLE READ transaction; the `pilot.reset` diff is `{ deleted: { table: rows }, total }`.

---

## 11. Owner batch 2026-12-08 (changes 1–9)

The owner's nine flow changes of 2026-12-08, as the server builds them (CHANGELOG "Owner batch, 2026-12-08"; DECISIONS ADR-07, ADR-09, ADR-12, ADR-13, ADR-15, ADR-17, ADR-20, ADR-22 and ADR-24 to ADR-28). The sections above carry each change where it lands, marked [b1208]; this section holds the whole of each change in one place. The money model is unchanged: **no route of this batch moves money**, and no order, trip, visit, confirmation, contact, cylinder or top-up write of it reaches `WalletService` (a top-up's approval stays the only credit). One migration, `owner_batch_1208` (DATA_MODEL §5.8); 13 new error codes and one reworded (§2.3); six settings and two `features` flags (§6); ten audit actions (Appendix B); one over-the-air app release, JS 0.1.2.

### 11.1 Multi-order trips (change 1)
One trip carries many orders of one driver, from one store, on one van (ADR-12). No schema, no new error code.
- **R1–R3 Join or create** (§7.6 rules 2–5): a newly assigned (or reassigned) order joins the driver's open trip from the order's store on his current van while its store stop is PENDING or ARRIVED, whatever was loaded or delivered on it; its visit gets the trip's next `seq`. With several such trips (only possible with data from before the rule): IN_PROGRESS, latest started, before PLANNED, earliest planned, then the lowest id. Otherwise a new trip. The answer's `appendedToExistingTrip` says which; the audit adds `appended` and `joinedWhileLoading`. The driver may do the visits in any order.
- **Locks:** the order row, then a per-driver advisory lock (`trip-assign:<driverId>`; every assignment to one driver is serial, so two at the same moment make one trip), then the driver row `FOR KEY SHARE`, then the old trip and the join candidates together `ORDER BY id FOR UPDATE` (two crossing driver changes never deadlock). The candidate is re-read under the locks, so an assignment racing "Done loading" either joins (and "Done loading" waits for its cylinders, 409 `LOAD_INCOMPLETE`) or gets a new trip. A rare three-way race answers 409 `CONFLICT_STALE_STATE`.
- **R4 Refund cut-off per order** (ADR-07, §5.5): each LOAD stamps the trip's open orders that have none, so a joiner is refundable until the next load scan after it joined.
- **R5 Reassign per order** (`ASSIGN_ORDER_LOADED`, §1.6 REASSIGN): its own `load_started_at`, or any DELIVERED or PICKED_UP_EMPTY event of the order (an undone hand-over still counts). Another order's loads and hand-overs don't block it.
- **R6 One order leaves:** a cancel, fail or reassign closes only that order's visit; the trip is aborted only when no open order is left and nothing was ever loaded or handed over on it. Its loaded cylinders stay on the van (SPARE, or NOT_DELIVERED for a failed order) and come back through the store's receive.
- **R7 Load need** (§9.3): "Done loading" needs every order on the trip, joiners included; a DELIVERED order needs, per size, what it was given; CANCELLED and FAILED need nothing. `OrderDto.load` is each order's own share of the trip's load (§9.13).
- **R8 Out for delivery** (§9.13): a full loaded on an open run is out for delivery while one of that run's ASSIGNED or IN_TRANSIT orders still owes that size (`fullCount` − given). Only those are kept off the store's incoming list and off the driver's Unload, and `GET /trips/:tripId` `van.cylinders[]` marks them `outForDelivery`. A delivered order's shortfall and a failed order's fulls are NOT_DELIVERED (coming back); anything else loaded is SPARE.
- **R9 Bulk unload:** the store receives what the van brings back, from any van, at any time, also before the last visit. "Finish trip" still needs every stop closed and the trip's van list empty.
- **R10 Complete at the door:** an order is DELIVERED, and its link issued, when its own visit finishes.

### 11.2 Fewer at the door and Undo (changes 2 and 2b)
ADR-26. The schema adds four order columns (DATA_MODEL §5.8); the codes are `GIVE_SHORT`, `DELIVERY_NONE_GIVEN` and `SCAN_NOT_GIVEN_THIS_VISIT`, and `SCAN_GIVEN_THIS_VISIT` is reworded.
- **Fewer at the door** (§9.3 step 2): at least one given; fewer than ordered needs `giveShort { reasonCode: CUSTOMER_DID_NOT_NEED | OTHER, note? }` (OTHER with 3–300 characters); more than ordered can't be scanned. Nothing given is "Could not deliver" (`POST /orders/:id/fail`). No alert and no money: the flat cost stays. The reason is kept on the order (`give_short_reason_code`, `give_short_note`) and in the stop's notes, and audited `order.delivered_short` `{no, ordered, given, reasonCode, note?, lines: [{sizeLabel, ordered, given}], method: SCANNED | MANUAL}` with the note, else the code, as its reason.
- **The effective expected take-back** (U-12.6): per size max(0, `expectedReturnCount` − max(0, `fullCount` − given)), summed. It feeds `progress.takeBack.expected` (live with every give and undo), the finish's `TAKE_BACK_SHORT` check and details, the "Customer had none" context and `visitResult.expected`. A complete give leaves it as ordered; the 0.1.0 modes always give in full.
- **The office's "Mark delivered…"** (§9.5): `giveShort` and an empty `cylinders` list when the driver's own scans cover at least one; the same three refusals.
- **Undo** (§9.2 UNDO_HANDOVER): before the visit is finished the driver undoes a hand-over by reading that cylinder again, by QR (source SCAN) or typed (source TYPED, with the typed-entry gate and audit). Only a cylinder on this visit's given list, still with this customer by that hand-over: else `SCAN_NOT_GIVEN_THIS_VISIT`, `SCAN_STOP_CLOSED {currentStatus: 'DELIVERED'}` or `SCAN_NOT_WITH_THIS_CUSTOMER`. It goes back on the trip's van as Full (HANDOVER_UNDONE), the GIVEN row is deleted (the DELIVERED event stays in the history), and the same read again is answered ALREADY_RECORDED. It may be handed over again on this trip; R14 stays per visit, so it can't be taken back on this visit. Audit `order.handover_undo` `{no, cylinder, size, eventId, undoneEventId, tripId, stopId, entryMethod}`.
- **Net and gross** (§5.5): `handoverStarted` is net of undos, so after every hand-over is undone "Could not deliver" and the cancel work again (no refund: the visit was reached); `orderMoved` is gross, so a change of driver stays blocked. The day's delivered count (`GET /day-end/:date` `summary.deliveredToday`) is DELIVERED minus HANDOVER_UNDONE moves, never below 0.
- **`OrderDto.visitResult`** (`OrderVisitResultDto`, for the shop and the office; null unless DELIVERED; absent for a driver):
  ```
  { ordered /* Σ fullCount */, given /* the GIVEN rows of its finished visit: scans and the office's manual delivery */,
    giveShort: { reasonCode, note } | null, expected /* the effective expected */, taken /* TAKEN_BACK rows plus unlabelled counts */,
    takeBackShort: { reasonCode, note, problemOpen /* an OPEN "Customer had none" case */ } | null }
  ```
  The shop's "2 of 3 given · Customer didn't need them" and the office's board and drawer read it. The customer page shows "2 of 3 × 11.8 kg" from the snapshot's `delivered[].ordered` (CUSTOMER_PAGE §3, §6).
- **Old apps:** the 0.1.0 tap and depart keep the full rule (§9.10); the 0.1.1 driver app finishes only full deliveries, so it never meets `GIVE_SHORT`, and has no Undo.

### 11.3 "Customer had none" (change 3)
ADR-26. A visit finished on this route, short on take-back with `takeBackShort.reasonCode = CUSTOMER_HAD_NONE`, opens one `CUSTOMER_HAD_NONE` case (§9.6) in the finish's transaction: WARNING, resource the order, the order's `distributorId`, `CustomerHadNoneContext` with the effective expected, deduplicated on an OPEN or ACKNOWLEDGED case of the order. If it can't be raised, the finish rolls back. It writes no audit row (raising a case never does) and moves no money. Only this reason opens one; an old app's short return (OTHER with `oldApp`) never does. The shop sees it in `GET /alerts/mine?type=CASES` and on the order (`visitResult.takeBackShort.problemOpen`); the office in `GET /alerts?type=CASES` and closes it with a note.

### 11.4 Finish without answer and the trip-end net (change 4)
ADR-15. The schema adds the no-answer columns (DATA_MODEL §5.8).
- **"Finish without answer"** (`POST /orders/:id/confirmation/no-answer`, §9.7): the trip's driver closes the customer's-OK step without an answer: the mark (source DRIVER), one `CUSTOMER_NO_ANSWER` case and the audit `confirmation.no_answer` `{no, source, tripId}`, in one transaction.
- **The trip-end safety net is the switch `confirmation.noAnswerAtTripEnd`, off** (owner question 2026-12-09 Q1). Off: only "Finish without answer" marks a link; `closeUnansweredForTrip` returns 0 at once and the expiry job adds nothing. On: "Finish trip" marks the trip's unanswered, unmarked links (TRIP_FINISHED, §9.3), and the expiry job marks expired ones of trips still open (LINK_EXPIRED, §9.9), each with its case. Each mark is set once (`no_answer_at IS NULL`; one case per order and kind).
- **The case closes by itself only on the customer's own "All received"** (U-17, §9.7): YES, from the main or second number or the order's own link, by a source in `NO_ANSWER_AUTO_CLOSE_SOURCES`. An other person's "All received" and every other answer leave it for the office; "Not received" and "Other problem" also open their customer problem.
- **What the apps read:** `ConfirmationView.noAnswer { at, source, byName }`; the order summary's `noAnswer`; `StopConfirmDto.noAnswer`; `CaseDto.noAnswer { source, driverName }` and, once answered later, `answer` and `answeredBy`. The answer chip reads "Not confirmed" while the case is open (§1.4).

### 11.5 Text replies (change 5)
ADR-25. Two new tables, `confirmation_recipients` and `inbound_messages` (DATA_MODEL §5.8).
- **The text** (CUSTOMER_PAGE §9): while replies are offered (`confirmation.smsReplies.enabled` on, and the provider `supportsReplies`), every text the server sends to a recipient uses template `sms.deliveryConfirm.v2`, at most 306 characters: "{shop}: Order {orderNo} delivered. Did you get it? Reply 1 All received, 2 Partly received, 3 Not received, 4 Other problem. Or tap {link} Help: {phone}". A short delivery (given < ordered in the snapshot) names the count: "{shop}: Order {orderNo}: {given} of {ordered} cylinders delivered. Did you get them? Reply 1 …", with `params.given` and `params.ordered`. WhatsApp, a copied link, the deprecated share and texts with replies off keep v1 (one segment).
- **The webhook** (§9.7) reads the provider's body with its `parseInbound`, else the generic reader: the message id from `id`, `messageId`, `message_id`, `MessageSid`, `SmsSid`, `smsId` or `uuid`; the sender from `from`, `From`, `msisdn`, `sender`, `mobile` or `phone`; the text from `text`, `Text`, `body`, `Body`, `message`, `msg` or `content`; the time from `receivedAt`, `timestamp` or `date` (else now). The id is cut to 200 characters, the sender to 32, the text to 320.
- **Reading a reply** (`sms-reply-parse.ts`): Arabic-Indic and Urdu digits become ASCII; control characters go; an order number (`AG-0142`; a cylinder number never matches) is taken out; leading punctuation and a leading "reply" are dropped. A leading 1–4 not followed by another digit is the answer (1 YES, 2 PARTLY, 3 NO, 4 OTHER) and the rest is the note ("12", "0" and "5" are no answer). Without a digit, only the whole text equal to an answer phrase counts ("all received", "partly received" or "partly", "not received", "other problem" or "other"); "ok", "yes" or "thanks" are not understood. A YES keeps no note; OTHER needs no words by text.
- **Matching and recording** (`SmsRepliesService.receive`, one transaction per message): the message is claimed first (`ON CONFLICT (provider, provider_message_id) DO NOTHING`; a repeat answers its stored outcome). The match is the newest text we sent to that number in the last 8 days that didn't fail, to a recipient (so texts from before the batch never match); an order number in the reply keeps only that order's texts. The first that applies is the outcome, and nothing else happens: `CONFIRMATIONS_OFF`; `REPLIES_OFF`; `NO_MATCH`; `STAFF_NUMBER` (a staff login's number); `NOT_UNDERSTOOD`. Else the answer goes through `recordAnswerTx` with source `SMS_REPLY` (actor CUSTOMER `sms:<orderNo>`, or the office user for a test reply): `RECORDED`, `SAME_ANSWER`, `ALREADY_ANSWERED` or `CLOSED` (expired or cancelled). Every text is kept with its outcome and shows in the office's `replies`; the matched order is set even when nothing was applied. No reply is ever sent back.
- **Logs and secrets:** the log line names the message id and the outcome only, never a number, a text, a token or the secret. Sentry drops `X-Webhook-Secret`, and Caddy deletes it from the access log.
- **Test mode** (`TEST_REPLY`, `POST /admin/messaging/sms-replies/simulate`): only with the mock provider on a server that isn't production. On production with the mock, the webhook answers 404 and the simulation 403.
- **The `http` provider** (`MESSAGING_PROVIDER=http`, env in §6 and §3.7): one POST per text to `MESSAGING_HTTP_URL` with `MESSAGING_HTTP_HEADERS` and the body template (JSON-escaped values, or form-encoded after `form:`), 15 s to answer, no redirects. 2xx is SENT with the provider's id at `MESSAGING_HTTP_ID_PATH` (else our message id); 401 and 403 FAILED `AUTH`; another 4xx `REJECTED`; 429 and 5xx `UNAVAILABLE`; no answer `TIMEOUT`; anything thrown `UNKNOWN`. A failure's detail is the HTTP status and at most 200 characters of the answer, never the URL, the headers or the request body. It `delivers`, and `supportsReplies` only with `MESSAGING_SMS_TWO_WAY=true` and a secret.

### 11.6 Who sends the link (change 6)
ADR-15. The schema adds `outbound_messages.sent_by_role` (DATA_MODEL §5.8). Routes and checks are in §9.7.
- **The driver** sends at the door from the app's "Customer's OK" step, which opens when the visit finish answers `confirm` and `features.confirmations` is on: WhatsApp (the server answers a `wa.me` link carrying the recipient's WhatsApp link; the phone opens it) or a text the server sends, to the recipient he picks; at most `confirmation.driverSendLimit` (5) sends per order; only while his trip is PLANNED or IN_PROGRESS. `ConfirmationView.driverSends { used, limit }` shows the count to the driver and the office.
- **The office** sends by text, WhatsApp or a copied link without a count (the flood guard only), makes a new link, and reopens an unanswered expired link with it (§9.7). Its Copy, and the deprecated share, carry the order's own link.
- **The shop** only watches: 403 on every sending route; its view is read-only (`allowedActions: []`, no picker). A 0.1.1 shop app's card reads `[]` and is view-only by itself.
- **`smsOk`** (U-22: whether "Text message" is offered for a recipient): the provider sends SMS and either it delivers (`http`) with test mode off or the number on `messaging.allowlist`, or a simulation is allowed (the mock on a server that isn't production). So on test servers the driver sees "Text message", and the text is recorded and ends SKIPPED ("Text not sent · texts are off", not counted); on production with the mock the button is hidden. A staff number is never `smsOk`.
- **The automatic text at delivery** (`confirmation.autoSms`, off): when on, the visit finish queues one text to the main number's recipient (its text link, v2 or v1), only for a non-staff mobile, as a system send (`sent_by_role` NULL, key `confirm:<orderId>:v1:sms`). It never counts for the driver.
- **The send log:** every send writes one `outbound_messages` row with `sent_by_role` (DRIVER, SUPER_ADMIN; DISTRIBUTOR on an old shop's share rows; NULL for the system) and its recipient. `ConfirmSendDto` reads it for the apps: `{ at, channel: WHATSAPP | SMS | COPY | OTHER_APP, state: SENDING | SENT | NOT_SENT | FAILED, reason, by: { role: DRIVER | OFFICE | SHOP | SYSTEM, name }, to: { kind, name, phoneDisplay } | null, oldLink }`: a text QUEUED under 2 minutes is SENDING and older NOT_SENT (`LOST`); SKIPPED is NOT_SENT with its reason (`MOCK_PROVIDER`, `NOT_A_TEST_PHONE`); `oldLink` marks a send of an earlier link version. Never a raw provider name.

### 11.7 Customer contacts and who answered (change 7)
ADR-24. The schema adds `clients.second_phone` and the tables `client_contacts` and `confirmation_recipients` (DATA_MODEL §5.8).
- **The second number** (§7.4, §9.4): optional, a mobile, never the main one, not unique, never a staff login's; on `ClientDto`, `ClientCreateResult.client`, `GET /clients` and `OrderDto.client`. The office's order search also finds it (§7.6).
- **Other people** (§9.4): saved by `ClientContactsService` when the driver or the office picks or sends to a new number, under the client row lock: an active person with that number is reused (its name kept), an archived one revived, else inserted (`ON CONFLICT DO NOTHING`, then re-read); at most 10 active per customer, the least recently used archived to make room, never the one just used. Audited `client.contact_add` and `client.contact_remove`. Each keeps its last answer (`last_answer`, `last_answered_at`, `last_answer_order_id`).
- **Recipients** (`ConfirmationRecipientsService.resolve`, inside the send's or pick's transaction after the confirmation row lock): the body names MAIN, SECOND, OTHER `{contactId}` or NEW `{name, phone}`; the server decides the kind from the number: the customer's main number is MAIN, the second SECOND, anything else an OTHER person (a NEW number becomes a saved person; a NEW with the main number is MAIN). The staff block runs before anything is written (409 `CLIENT_PHONE_IS_STAFF {field: 'phone'}`, the main number included). One `confirmation_recipients` row per confirmation and number. [b1208 review] SRV-5 = OWN-6 = SEC-2 (this replaces "the first kind wins"): a row's kind follows the customer's **current** numbers. A send or pick gives an existing row the kind just worked out, with its person and name (`ensureRecipient`), and an answer is credited by the numbers at answer time (`creditForAnswer`, inside `recordAnswerTx`, under the confirmation lock, after the state checks): the current main number MAIN, the current second number SECOND, anything else OTHER. The row keeps its id and tokens, so links already sent still open; each change writes the audit `confirmation.recipient_kind` (Appendix B). An OTHER row must name a saved person (`confirmation_recipients_kind_chk`), so an old number nobody saved gets a hidden, archived credit-only `client_contacts` row (named by the number, no adder; never listed, searched or counted in the 10, no audit), and its answer's `answeredBy.name` is null. Typed later as "Someone else", that number is saved as a new person under the typed name. The office's "Sends (n)" names each recipient from its row, so an earlier send to a relabelled number shows its current kind; the audit keeps the earlier one.
- **Two links per recipient:** a text (SMS-class) token and a WhatsApp (SHARE-class) token, each `crockfordBase32(HMAC_SHA256(CONFIRM_LINK_SECRET, "confirm:" + confirmationId + ":" + version + ":r:" + recipientId + ":" + (s | w)))`, 26 characters; only their sha256 is stored (`sms_token_hash`, `share_token_hash`), never sent in any answer. The order's own token stays the unaddressed primary link. A new link bumps the version and derives every recipient's two tokens again, so every older link stops; a replaced link's page is "We can't find this link" (404), as Inc 2's was.
- **Opening a link** (`findLinkWithSource`): the primary hash first, then a recipient's text or WhatsApp hash, which counts only for the link's current version. The answer is recorded with its source: `LINK` (the order's own link), `LINK_SMS`, `LINK_SHARED` or `SMS_REPLY` (§11.5), and the recipient (`answered_recipient_id`).
- **The picker** (`ConfirmationView.recipientOptions`, `ConfirmationRecipientOption { key, kind, contactId, name, phoneE164, phoneDisplay, blocked: INVALID_NUMBER | STAFF | null, smsOk, lastAnswer, sent }`): MAIN (blocked `INVALID_NUMBER` when the stored main number isn't a mobile), SECOND when set, then the active other people, newest use first (anyone whose number is the main or second one is left out). `defaultRecipientKey`: the last usable recipient picked or sent to for this order, else MAIN if usable, else SECOND if usable, else null. There is no recipients list route: the rows travel in the view. [b1208 review] SEC-4: the driver's view carries the picker only while `SEND` is in his `allowedActions`; otherwise `[]` and null, as for the shop.
- **Who answered** (`ConfirmationAnsweredBy { kind, name, phoneE164, source }`): MAIN carries the customer's name, OTHER the person's, SECOND none; kind null for the order's own link. It is in `ConfirmationView.answeredBy`, in the customer problem's context (and so `CaseDto.answeredBy`), and, for a "Not confirmed" case, read from the confirmation. `OrderConfirmationSummary.byOther` marks an answer by another person. The audit `confirmation.answer` records `{response, no, source, by: the kind, simulated?}`, never a note, a name or a number. [b1208 review] The kind is the one credited at answer time (above): `by`, `answeredBy`, `byOther` (the order lists and `StopConfirmDto`), the person's last answer and the no-answer auto-close all read it, so only the customer's own numbers close a no-answer case by themselves. OTHER's `name` is null for an old number nobody saved (the apps then say "Confirmed by other person" with the number only).
- **`confirmationNeedsNewLink`** is deprecated and never sent (§9.4); the shop's way to fix a wrong number is its card's line "Customer's number looks wrong." with the **Fix it** row, which opens Edit customer (UX_MOBILE S14, CUSTOMER_PAGE §10), and the next send uses the new number.

### 11.8 Cylinder identity (change 8)
ADR-27 (R1–R12). The schema adds `cylinder_makers` and the stamp columns, and makes `qr_code` nullable and `serial` non-unique (DATA_MODEL §5.8). Codes: the seven `CYLINDER_*` of §2.3.
- **One resolver** (`resolveCylinder` in modules/custody/cylinder-codes.ts; R3), `how` QR, TYPED or LOOKUP, with the context shop (the run's, the caller's, the order's, or none for the office's history), stopping at the first that decides:
  1. empty: none;
  2. the old label's exact QR value, any owner: found;
  3. the full old number `AG-C0042`: that shop's number (another shop's code with a context: none); [b1208 review] SRV-4: when no old label has that number, on to step 4, so a serial shaped like an old number that was stored before registration refused it ("LPG-C12345") is still found by its QR, typed, by its label and by the history route;
  4. the serial (bare, or with a maker's short name: `FAS 240225`, `FAS-240225`), matched on `serial_norm`; `makerId` keeps that maker's rows only (none left: on to step 5). One row: found. Two or more: with a context and none of them the context shop's, found (the caller's owner check answers, for example `SCAN_WRONG_OWNER`); otherwise **PICK_MAKER** with the distinct makers by name and the serial as read;
  5. for TYPED or LOOKUP with a context, the short old forms `42`, `0042`, `C0042`;
  6. none.

  PICK_MAKER answers 409 `CYLINDER_PICK_MAKER {serial, makers: [{id, name, shortName}]}` (driver and refill scans add `progress`; the manual delivery adds `code`); none answers `SCAN_CYLINDER_UNKNOWN` (scans, manual delivery) or 404 `NOT_FOUND` (history). A scan's resend checks against every cylinder the code could name (`cylinderCandidates`), so it is the same with or without `makerId`. A which-maker question names makers only, never a shop.
- **Serials** (`normalizeSerial`, R2): Arabic-Indic and Urdu digits, full-width forms and letter case are normalised; a leading stamp word (S.NO, SNO, S/NO, SR NO, SERIAL, SERIAL NO, …) is dropped; the shown form is at most 40 characters and the matching form (A–Z, 0–9 only) 3–30 with at least one digit; a web address is refused (`INVALID_SERIAL`, "Type the S.NO serial from the stamp."). [b1208 review] SRV-4, SRV-X1: a serial whose shown form, or its label `<short name> <serial>`, reads as a full old number (`serialReadsAsOldNumber` in shared-utils; "LPG-C12345", "1-C12345") is refused too: field code `INVALID_SERIAL` with the message "This looks like an old label. Type the S.NO without the dash." (no new code), in `POST /cylinders/register` (with the other field problems, and again under the locked maker) and `PATCH /cylinders/:id/stamps` (the same), and in the pilot setup file (§10.3). Without the dash ("LPGC12345") it is a plain serial.
- **`GET /cylinder-makers`** (office, DISTRIBUTOR, DRIVER): `CylinderMakerDto[]` (`{ id, name, shortName, isActive, cylinders?, shortNameLocked? }`). A shop: the active makers, its own most-used first, then by name. A driver: the active makers by name. The office: the active makers, or every maker with `includeArchived=true` (active first, by name), with `cylinders` (all shops) and `shortNameLocked`.
- **`POST /cylinder-makers`** (office exact) `{ name (2–60), shortName (^[A-Z][A-Z0-9]{1,5}$) }`, under the shop-and-maker advisory lock, in order: a short name equal to a shop's code 409 `CYLINDER_MAKER_SHORT_TAKEN`; the same name (compared as `name_key`, a–z and 0–9 only) with the same short name 200 `X-Already-Applied`; the name taken 409 `CYLINDER_MAKER_NAME_TAKEN {name}` (the existing name); the short name taken 409 `CYLINDER_MAKER_SHORT_TAKEN {shortName}`. Else 201 `CylinderMakerDto`, audited `cylinder_maker.create {name, shortName}`.
- **`PATCH /cylinder-makers/:id`** (office exact) `{ name?, shortName?, isActive? }` (at least one): under the advisory lock, then the maker `FOR UPDATE`. Unknown id 404; a short-name change while any cylinder uses the maker 409 `CYLINDER_MAKER_SHORT_LOCKED {shortName}`; name and short-name conflicts as in POST; no change 200 `X-Already-Applied`. Archive and restore (`isActive`) never touch cylinders. Audited `cylinder_maker.update {name, before, after}` (the changed fields).
- **`POST /cylinders/register`** (the owning DISTRIBUTOR, or the office with `distributorId`; DRIVER 403) `{ distributorId?, makerId, cylinderTypeId, testDate ("YYYY-MM", the batch's T.D), state: FULL | EMPTY (default FULL), cylinders: [{ serial, tareKg (1.0–150.0, one decimal), testDate?, entryMethod: QR | TYPED (default TYPED) }] (1–100) }`:
  - checks, in order, nothing written unless all pass: the body (400); the shop: the switch (403 `FEATURE_DISABLED`, `X-Feature-Disabled: addCylinders`), a body `distributorId` (400 `NOT_ALLOWED`), not ACTIVE (403 `DISTRIBUTOR_NOT_ACTIVE`); the office: `distributorId` missing (400 `REQUIRED`) or unknown (404 `{field}`), any shop status accepted; the items, all field problems together (`INVALID_SERIAL`, `DUPLICATE_ITEM`, `INVALID_TEST_DATE` outside 1970 to next December; an exact old QR value skips them and becomes an old-label conflict); the maker (404, or 409 `CYLINDER_MAKER_ARCHIVED {name}`), the size (404), the shop's store (409 `DISTRIBUTOR_NO_STORE`);
  - one transaction: the maker `FOR SHARE` and re-checked; what exists is read by maker + serial and by old QR value; an item already registered to this shop with the same size, T.D and T.W is "already" (not written); any other match is a conflict, and any conflict answers 409 `CYLINDER_ALREADY_REGISTERED {label, items: [{index, serial, label, mine, needsStamps, cylinderId?}]}` with nothing written (`needsStamps` true for an old label: add its stamps instead; `cylinderId` only for the caller's own); new cylinders are inserted with no QR value and no old number, held in the home store, T.D the month's first day; one REGISTERED move each (source SCAN for a QR read, else TYPED), the lot counts, and the audit `cylinders.bulk_register {cylinderTypeId, count, state, distributor, makerId, maker, testDate, labels}` (none when nothing was new). A unique race (two phones at once) re-runs the transaction once;
  - answers 201 `RegisterCylindersResult { items: [StampedCylinderDto & { alreadyRegistered }] }` in body order, or 200 `X-Already-Applied` when every item was already there. An `Idempotency-Key` is not needed: the maker + serial is the natural key.
- **`PATCH /cylinders/:id/stamps`** (the owning DISTRIBUTOR, with the switch as above, or the office; another shop's or an unknown cylinder 404; DRIVER 403) `{ makerId, serial, testDate, tareKg, cylinderTypeId?, reason? (5–300) }`, under the cylinder's `FOR UPDATE` (the scans' lock), rules in this order:
  1. who may change what: an old cylinder (no maker) takes stamps from anyone allowed, wherever it is; a stamped one is the shop's only while its last move is its REGISTERED event (never moved), else 409 `CYLINDER_STAMPS_LOCKED`; the office's at any time, with `reason` required when it replaces stamps already set (400 `REQUIRED`), checked before "no change", so an office repeat needs its reason too;
  2. the size changes only while the cylinder is in a store and, for the shop, never moved (else `CYLINDER_STAMPS_LOCKED` for the shop, 400 `NOT_ALLOWED` on `cylinderTypeId` for the office); the lot counts move with it;
  3. the maker: 404, or `CYLINDER_MAKER_ARCHIVED` unless it is already this cylinder's;
  4. maker + serial on another cylinder: 409 `CYLINDER_ALREADY_REGISTERED` (one item);
  5. no change: 200 `X-Already-Applied`;
  6. the update (the old QR value and old number stay, so old labels still find it) and the audit `cylinders.stamps` (the reason; before and after with label, maker, serial, T.D, T.W and size). A unique race re-runs once and answers rule 4.

  Answers 200 `StampedCylinderDto { id, label, cylinderTypeId, sizeLabel, state, stamps }`.
- **`GET /admin/cylinders`** (office exact) `?distributorId (required) &makerId &addedFrom (a business date) &typed=true &q &cursor &limit`: `{ items: AdminCylinderRowDto[], nextCursor }`, one shop's **stamped** cylinders (an old label that got its stamps included; an old one without stamps has its printed label and isn't listed), newest first, with holder, `addedAt`, `addedBy`, `typedIn` and the shop. Only `typed=true` filters (registered by a typed serial); `typed=false` lists the same as no filter. `q` matches the label, the start of the serial, or an old AG-C number of that shop. The Stickers tab reads it.
- **Labels everywhere** (R7, §1.1): every `shortCode` of scans, visits, vans, the store's lists, refills, history, day-end, audit diffs (`custody.typed_entry`, `custody.manual_event`) is the label; `code` is the old QR value, else the serial; `GET /inventory/my-vehicle` and the day-end lines sort with `compareCylinders`, while a refill's picked lines keep their pickup order (a pickup log). `GET /store/stock` adds `needsStamps`.
- **"Never a shop code", both ways** (R6): a maker's short name may not equal a shop's code, and a shop's code may not equal a maker's short name, active or archived (§7.3). Maker creation and every shop-code write take one advisory lock, `pg_advisory_xact_lock(hashtext('b1208:shop-and-maker-codes'))`.
- **Day-end sheet format 2** (R11, §10.2) and **the setup file's makers and stock forms** (§10.3).
- **Legacy:** `POST /cylinders/bulk-register` stays for test data and the setup file's count form (old labels; not on the website); `GET /cylinders/by-qr/:qr` reads exact old QR values only (§7.2).
- **Locking and order:** registration holds the maker `FOR SHARE` (an archive waits for it); a maker PATCH takes the advisory lock, then the maker `FOR UPDATE`; stamps lock only the cylinder, the same lock as the scans, which take orders, trip and stop before it, so there is no cycle. [b1208 review] SRV-3: stamps then also hold the maker `FOR SHARE` (the same SQL as registration), so a stamp racing the office's archive of that maker waits and answers 409 `CYLINDER_MAKER_ARCHIVED`; a maker change locks only the maker, so there is still no cycle. No money anywhere (R12).

### 11.9 Attachments can be added later (change 9)
ADR-09, ADR-28. No schema: `payments.proof_file_id` exists, and `stored_files` rows are never deleted.
- **The top-up screenshot** (§7.9): a request may be sent without it, but the office can't approve it until it has one (409 `TOPUP_PROOF_REQUIRED`, right after the provider check); reject never needs it. The shop adds or changes it while the request is being checked (`POST /payments/:id/proof`; the installed 0.1.0 app's `bank-proof` runs the same rules, now audited). One per request; the newest counts; a replaced one stays on record. A legacy slip URL counts. `PaymentDto.hasProof`, `needsProof` and the payments `allowedActions` (§1.4, §1.6); `GET /admin/summary` `topups.waitingForProof` and `oldestReadyAt` (§7.13). Audit `topup.proof_add {shortCode, distributor, amountPaisa, replaced}` with before and after `proofFileId`; `topup.approve` adds `proofFileId`.
- **The tech team's switch** `topup.proofRequired` (on; settings CLI only, 403 `SETTING_NOT_EDITABLE` over the API) lets the office approve without a screenshot during a storage outage; `needsProof` and `waitingForProof` follow it.
- **Every attachment** (§7.10): the expense receipt (edit), the driver photo (edit; its link is signed again on every read, uploads F1) and the day-end sheet (while the day is open) could already be added later; nothing changed for them.

---

## Appendix A. Compatibility for the installed APKs (0.1.0)
| Route the installed app calls (file) | Inc 1 | Inc 2 | Inc 3 |
|---|---|---|---|
| `POST /auth/login` (PhoneScreen.tsx:41) | same shape; locked roles refused with no OTP wording | same | same; [launch] a shop or driver gets 426 `APP_RESTART_TO_UPDATE` and no tokens (§7.1, sign-in gate) |
| `POST /auth/otp/*` (PhoneScreen.tsx:59, OtpScreen.tsx:21) | 403 `AUTH_OTP_DISABLED` | same | same |
| `GET`/`PATCH /users/me` (SideMenu.tsx:146, ProfileScreen.tsx:36) | secrets stripped; phone edit refused | same | same |
| `GET /ledger/balance` (HomeScreen.tsx:18) | `{ balancePaisa, pendingTopupPaisa }` | same | same |
| `GET /ledger/me` (LedgerScreen.tsx:8) | array | same | same |
| `GET`/`POST /orders` (PlaceOrderScreen.tsx:131) | old body works; the cost is deducted at placement; coded errors | same | same |
| `GET /orders/:id/tracking` (TrackOrderScreen.tsx:18) | ownership check; `driverLocation` is null unless the order is on the way (the old screen then shows no driver marker) | same | same |
| `GET`/`POST /clients`, `/clients/:id/addresses` (AddClientScreen.tsx:93,104) | works; the address step can be blocked by a missing price | same | same |
| `POST /payments/topup`, `/payments/:id/bank-proof`, `GET /payments/mine` (TopupScreen.tsx:40,60) | works; the payer name is empty. [b1208] A request without a receipt waits for one: "Upload receipt" (bank-proof) adds it later, audited | same | same |
| `POST /files/upload` (upload.ts:65) | returns `url` (signed) | same | same |
| `GET`/`POST /filling-orders`, `/mine` (RequestFillingScreen.tsx:41,75) | DIY refused (410); price 0; no balance check | same | the scan flow is required (update app): `POST /filling-orders` from the 0.1.0 JS gets 426 `APP_RESTART_TO_UPDATE`; the lists keep answering |
| `GET /trips/mine`, `/trips/:id`, `/next-suggestions` | guarded | plus progress | same |
| `PATCH /trips/:id/status`, `/trips/stops/:id/arrive\|depart` | guarded | COMPLETED needs an empty van; refused for cylinders on the van, the 0.1.0 JS gets 426 `APP_RESTART_TO_UPDATE` (only the Inc 2/3 apps can empty the van or give a leftover reason) | same |
| `PATCH /orders/:id/status DELIVERED` (DeliveryStepsScreen.tsx:66) | own trip only; recorded once; no money | needs matching scans | same |
| `POST /custody/scan` (ScanScreen.tsx:58) | locked down; tripId required | delegates; SCAN_IN refused | same |
| `GET /inventory/my-vehicle` (VehicleLoad.tsx:34) | lots | counted from cylinders | same |
| `GET /filling-orders/driver/mine`, `PATCH /filling-orders/:id/<step>` (FillingOrdersScreen.tsx:24,35) | assigned driver only | same | 410 `REFILL_USE_SCANS` |
| `GET /transfers/mine` (driver HomeScreen.tsx:36) | `[]` plus `X-Feature-Disabled` | same | same |
| socket `/drivers` (useLiveLocation.ts:35) | already sends `auth.token`, so it works | same | same |
| `/client-portal/*` | off | off | off |

Once `app.minVersion.*` is the over-the-air release (§8.5 step 10), every call of the 0.1.0 JS gets 426 `APP_RESTART_TO_UPDATE` (review23 contract-compat-01). [launch] Its sign-in and refresh get it whatever the minimum (§7.1, sign-in gate), so it never has a session on the launch server.

**[b1208] Old builds against the owner batch's server** (2026-12-08; nothing in the batch adds version sniffing):

| Build | What happens | Verdict |
|---|---|---|
| **Driver JS 0.1.1** | Joins while loading work (the Load polls; a race gives the `LOAD_INCOMPLETE` text). The footer picks the first visit by seq (the driver taps rows). Unload opened mid-trip lists fulls still to deliver as "Not delivered" (it ignores `outForDelivery`). It finishes only full deliveries, so it never meets `GIVE_SHORT`. No Undo. The old R14 text (right for it: no Undo). "Customer had none" now opens a problem (server side). No Customer's OK step, so it never sends links; only `confirmation.autoSms` or the office does. With `confirmation.noAnswerAtTripEnd` on, its "Finish trip" would open a no-answer problem for every unanswered delivery; the switch ships off. A serial two makers share can't be picked: it shows the server's English and the office marks the delivery by label. Typed entry: digits only. | Works. **Raise `app.minVersion.driver` to 0.1.2 before switching confirmation on.** |
| **Shop JS 0.1.1** | The answer card reads `allowedActions: []`: view-only by itself. A hand-made share or new link gets 403. `/alerts/mine` without `type` lists only customer answers (the office sees the other kinds). It ignores `visitResult`, `secondPhone`, `answeredBy` and `kind`. It can't add a top-up screenshot later, so its screenshot-less requests wait until the update. Edit customer moving the main number onto the second clears the second. It never gets `confirmationNeedsNewLink`, so its card never offers "Make a new link". No Cylinders tile. Its day-end sheets downloaded before the release are format 1 and refused on upload ("Download today's sheet"). | Works. Raise `app.minVersion.distributor` to 0.1.2 at the switch-over. |
| **0.1.0 JS** (no `X-App-*` headers) | 426 `APP_RESTART_TO_UPDATE` once `app.minVersion` ≥ 0.1.1; [launch] on its sign-in and refresh always (§7.1). Before that: its Delivered tap and depart keep the full rule; its "Upload receipt" adds a screenshot through the legacy route (now audited). | Unchanged. |
| **New JS against an older server** (the update published before the API) | `features.partialDelivery` and `addCylinders` absent: hidden; no `confirm`: no Customer's OK step; `type=CASES` not understood: customer answers only; no `needsProof` or `visitResult`: today's screens. | Safe; still deploy the API first. |
| **Office website** | Deploys with the API. A stale tab: the "assigned to" toast, the trip-wide load line, the `type=CUSTOMER_PROBLEM` list, "Copy customer link" through the deprecated office `share` (still works), an approve answering `TOPUP_PROOF_REQUIRED` with the server's words. | Reload. |
| **The previous API during the deploy window** | The migration is expand-only: it starts and writes (`sent_by_role` NULL on its rows; `serial` and `qr_code` always written). Rolling back past the migration is a forward fix or the snapshot. | As DATA_MODEL §1 rule 6. |
| **Links and texts already sent** | Primary links keep working (their answers are recorded as `LINK`); replies to v1 texts are `NO_MATCH`. An expired link sent before the release can be reopened by the office's new link. | Unchanged. |

## Appendix B. Audit actions (written in the same transaction; * = reason required)
- **Users and accounts:** `user.status_change*`, `user.role_change*`, `user.password_reset`, `user.create_office`.
- **Distributors and drivers:** `distributor.create`, `distributor.update`, `distributor.store_update`, `distributor.code_change`, `distributor.activate` (reason required when reactivating from SUSPENDED), `distributor.suspend*`, `driver.create`, `driver.update`, `driver.archive*`, `driver.reactivate*`.
- **Settings, zones and prices:** `setting.update*`, `zone.create`, `zone.update`, `zone.archive`, `zone.reactivate`, `price.set`, `price.remove*`.
- **Money:** `topup.request`, `topup.approve`, `topup.reject*`, `wallet.correction*`, `wallet.opening_entry` (migration, SYSTEM), `wallet.check` (the nightly job, SYSTEM, every run).
- **Orders, trips and refills:** `order.create`, `order.assign`, `order.reassign`, `order.cancel*` (with `refunded`, `refundPaisa`, `startedRule`), `order.fail*`, `order.manual_delivery*`, `trip.abort*` (`{orderIds}`, §7.7), `refill.create`, `refill.assign`, `refill.cancel*`, `refill.complete` (the office's "Mark complete" in Inc 1; SYSTEM on the last receive in Inc 3: `scan:store-receive`, or `day-end:approve` when an approved day-end fix brings the last cylinder back).
- **Expenses:** `expense.create`, `expense.update`, `expense.void*`, `expense_type.create`, `expense_type.rename`, `expense_type.archive`, `expense_type.restore`.
- **Customers:** `client.phone_needs_fix` (migration), `client.update` [Inc 2]. Adding a customer or an address writes no audit row: it is the distributor's own data, and the rows carry `created_at` and `distributor_id`.
- **Cylinders:** `cylinders.bulk_register` (from Inc 1, §7.2).
- **Inc 2:** `custody.typed_entry`, `custody.manual_event*` (one per cylinder an office manual delivery moves), `confirmation.answer` (CUSTOMER; resourceType `Order`, no IP or user agent), `confirmation.new_link` (resourceType `Order`), `case.resolve*` (resourceType `Alert`, the note as reason).
- **Inc 3:** `day.submit`, `day.approve`, `day.send_back*`, `day.reopen*`, `pilot.setup` (SYSTEM `cli:pilot-setup`), `pilot.reset` (SYSTEM `cli:pilot-reset`).
- **[b1208] Ten new actions** (none needs a reason, so none is in `AUDIT_ACTIONS_NEEDING_REASON`; §11 has each diff):
  - Orders: `order.handover_undo` (the driver; `{no, cylinder (the label), size, eventId, undoneEventId, tripId, stopId, entryMethod}`; a typed undo also writes `custody.typed_entry`), `order.delivered_short` (the driver's visit, or the office's manual delivery; `{no, ordered, given, reasonCode, note?, lines, method: SCANNED | MANUAL}`, the note, else the code, as its reason).
  - Confirmation and cases: `confirmation.no_answer` (resourceType `Order`; the driver for DRIVER, whoever finished the trip for TRIP_FINISHED, SYSTEM `job:confirmation-expiry` for LINK_EXPIRED; `{no, source, tripId}`), `case.auto_resolve` (SYSTEM `confirm:customer-answered`; resourceType `Alert`; `{orderId, no, kind, answer, source}`).
  - Customers: `client.contact_add` (resourceType `client`; `after { contactId, name, phone }`; `{client, contact, revived, orderId, no}`), `client.contact_remove` (`before { contactId, name, phone }`; `{client, contact}`).
  - Cylinders: `cylinders.stamps` (resourceType `cylinder`; the office's reason when it replaces stamps; `{label, before, after}`, each with label, maker, serial, T.D, T.W and size), `cylinder_maker.create` (`{name, shortName}`), `cylinder_maker.update` (`{name, before, after}`, the changed fields).
  - Money: `topup.proof_add` (resourceType `Payment`; `{shortCode, distributor, amountPaisa, replaced}`, before and after `proofFileId`; no money moves).
- **[b1208] Changed diffs:** `order.assign` and `order.reassign` add `joinedWhileLoading` (with Inc 2's `appended`); `confirmation.new_link` adds `reopened` and `expiresAt`; `case.resolve` adds `kind`; `confirmation.answer` adds `source`, `by` (the recipient's kind, or null) and `simulated` (a test reply), never the note, a name or a number; `topup.approve` adds `proofFileId`; `cylinders.bulk_register` (now also written by `POST /cylinders/register`, actor the caller, and the setup file's listed stock) adds `makerId`, `maker`, `testDate` and `labels`; `custody.typed_entry` (`shortCode`) and `custody.manual_event` (`label`) carry the cylinder's label. Sends write no audit row: `outbound_messages` is their record.
- **[b1208 review] One more action** (SRV-5; no reason, not in `AUDIT_ACTIONS_NEEDING_REASON`): `confirmation.recipient_kind` (resourceType `Order`; `{no, recipientId, from, to, at: SEND | ANSWER}`, never a name or a number), written whenever a recipient row takes another kind by the customer's current numbers (§11.7); the actor is the sender, or the answer's own actor (CUSTOMER for a link or a text reply, the office user for a test reply). The website's Activity log: "The customer's numbers changed: on AG-0142, a number now counts as another person, not the customer's number".
