# Decisions (ADR list)

Each entry has a **status**:
- **Decided**: the owner or client said so.
- **Default**: our choice while the owner hasn't decided. Most defaults are runtime settings, so they can change without code; the others are code rules the owner can still veto (CHANGELOG.md lists the latest ones under "Defaults the owner may change").
- **Design**: an engineering rule that follows from the decisions.

Setting keys are defined once in API_CONTRACT §6. Sources: the owner decisions of 2026-10-19 to 2026-10-21, the client clarification of 2026-10-21, the flat delivery cost of 2026-10-26, the owner's batch of 2026-12-08 (changes 1–9; ADR-24 to ADR-28 and the rewritten ADR-12 and ADR-15), the launch decisions of 2026-12-11 (ADR-29) and the owner's decisions of 2026-12-12 (the answers to ADR-29's three questions; ADR-09 amended: no bank details in the apps). The reconciliation of 2026-10-22, after the test-case review, is listed gap by gap in [CHANGELOG.md](CHANGELOG.md), and so is the batch.

---

## Actors and scope

### ADR-01 · Distributor = shop-keeper = store · Decided
- The code's `Distributor` is the tenant. It holds the wallet, customers, orders and cylinders.
- There is **exactly one store per distributor**: `Distributor.homeStoreId` becomes unique and required (DATA_MODEL §3).
- Every trip and every refill starts at that store. The client's body can't choose another one (today orders.service.ts:233-244 falls back to the oldest store in the system).
- One run carries one distributor's orders. Mixed runs wait for distributor #2.

### ADR-02 · The office is SUPER_ADMIN only · Decided (pilot)
- Two named super-admin logins: the owner and one operations person.
- ADMIN, DISPATCHER, STORE_KEEPER and CLIENT logins are refused while their role is in `auth.lockedRoles`. This includes the seeded "LPG Branch Admin".
- The other seeded logins (the seeded SUPER_ADMIN "LPG Super Admin", "Test Distributor" and "Test Driver") never sign in on live: they are suspended at the switch-over (API_CONTRACT §8.5), and `prisma/seed.ts` refuses to run on production. Default.
- Routes that only the actor may use (a driver's scans, a distributor's cancel) use **exact roles**, with no super-admin bypass. Today roles.guard.ts:26 lets SUPER_ADMIN through everywhere.
- **Ownership failures return 404.**
- Building a staff screen is not in the pilot.

### ADR-03 · Customer login and the customer app are off · Decided
- `auth.otpLogin.enabled=false` and `features.clientApp=false`.
- OTP never creates users (today auth.service.ts:87-96 does).
- The switch is reserved: it can't be changed over the API, and code sign-in isn't built in the pilot. If it is built later, codes sign in only existing DISTRIBUTOR and DRIVER accounts (API_CONTRACT §7.1). Default.
- Customers use only the confirmation link (Inc 2, ADR-15).

### ADR-04 · Modules not used by the pilot are switched off · Decided
- `features.transfers`, `features.accessories` and `features.support` are `false`: writes get 403 `FEATURE_DISABLED`, and lists return `[]`.
- Driver fuel logging is `features.fuelRefills=false` by default (ADR-14). The switch gates only the drivers' own fuel-log routes; the office still reads older logs (API_CONTRACT §7.2).
- Store-to-store transfers are a second scan path outside the holder rules, so they stay off.
- Revenue reports are hidden on the website: out of the navigation, the legacy page reachable only by its address. Their API stays, office only, and is fixed to read the ledger (API_CONTRACT §7.13).

---

## Money

### ADR-05 · Only delivery money is managed · Decided (client, 2026-10-21)
- The platform does not price gas or cylinders. It does not charge for refills and does not keep refunds.
- Money in: manual top-ups. Money out: the delivery cost of an order.
- Gas payments and money for leftover gas happen outside the app.
- Expenses are recorded, but they **never touch distributor wallets** (ADR-14).

### ADR-06 · One balance, deducted when the order is placed · Decided
- A wallet is one number: `distributors.advance_balance_paisa` (`balancePaisa` in the API). There are **no holds** and no available/held split.
- **Placing an order** works in one transaction:
  1. Quote the cost.
  2. Deduct it with a guarded update (`balance >= cost`), writing ledger row `DEBIT_ORDER`.
  3. Create the order.

  If the balance is short, the order is refused with 409 `WALLET_INSUFFICIENT_BALANCE`, saying how much more is needed.
- A cost of zero writes no ledger row.
- The balance can never go negative. This is guarded by the update and by a database CHECK (inc1b).
- The ledger is append-only, and its sum equals the balance. A nightly check alerts on any mismatch.

### ADR-07 · Refund only on a cancel before delivery has started · Decided
- A cancel by the **owning distributor or the super admin** returns the full delivery cost, but **only if delivery has not started**.
  - The return is ledger row `CREDIT_ORDER_REVERSAL`, with key `order:<id>:reversal`. It is unique, so it can't happen twice. It is audit-logged.
- Only a cost this platform deducted at placement can come back. An order the old code charged before the switch-over refunds nothing on a cancel (API_CONTRACT §5.5). Default.
- Cancelling **after** the start is still allowed, until the first hand-over, but returns nothing.
- Nothing at the door moves money: delivered, delivered fewer than ordered (a visit that gives fewer than ordered, 2026-12-08, ADR-26), partly taken, refused, or could not deliver.
- **Delivery started** is setting `orders.deliveryStartedAt`. The default is `FIRST_LOAD_SCAN`, meaning delivery has started when any of these is true:
  - the driver's first load scan on the order's trip at the distributor's store;
  - the store stop departed;
  - the order's delivery stop was reached;
  - the order is DELIVERED or FAILED.

  The other values are `DRIVER_ASSIGNED` and `LEFT_STORE`. API_CONTRACT §5.5 has the one function that decides it. The rule is read when a cancel is decided and isn't stored on the order: changing the setting applies at once to every order that hasn't started yet, including orders already placed. Default.
- On a shared trip (ADR-12), the driver's first load scan on the order's trip is the first one made after the order joined it: an order that joins while the driver is loading can be cancelled with its refund until the next load scan, of any size, or until the driver leaves the store. Loads made before it joined don't count. Default (2026-12-08).
- `FAILED` is allowed only after the start. Before the start, the order must be cancelled instead (`ORDER_NOT_STARTED_USE_CANCEL`).

### ADR-08 · Delivery price per distributor per zone: one flat cost per order · Decided
- The customer's zone, found from their address pin, picks the distributor's price.
- **The delivery cost is ONE flat amount per order**, set per distributor per zone, whatever cylinders the order holds. The owner (2026-10-26): "We are managing deliveries not cylinder pricing. Only delivery costs."
  - There are no per-size amounts anywhere: not on the server, not in the data, not on any screen. This replaces the earlier "base per order plus an amount per cylinder size" (2026-10-21).
  - X1 (2 × 11.8 kg + 1 × 45.4 kg for Sana in North) costs Rs 250, like any other order there.
- **No price row for this distributor in this zone → blocked** with `PRICING_PRICE_NOT_SET`: when adding the customer's address, at quote time, and when placing the order. A pin outside every active zone is blocked with `PRICING_ZONE_NOT_COVERED`.
- There is one current price row per distributor and zone, edited in place with a before/after audit row.
- Each order **stores its own copy of the cost**. A price change never touches orders already placed.
- The cost is quoted when a customer is added and when an order is reviewed, deducted when the order is placed, and refunded only on a cancel before delivery has started (ADR-06, ADR-07).
- Pricing goes through a `DeliveryFeeStrategy` interface. `DISTRIBUTOR_ZONE` is the pilot strategy, and "zones crossed" can be added later without changing the orders table.

### ADR-09 · Manual bank top-ups, approved once against the bank app · Decided; amended (owner, 2026-12-12: no bank details in the apps)
- The distributor pays the company account by Easypaisa or a bank app, then tells the app the amount and payer name. [2026-12-12] The apps show no bank details (the owner: "Will NOT do the bank transactions, only screenshots and admin approval confirm top-ups. Don't need bank details"): the shop pays the office in the usual way and sends the screenshot, and the office approves against it. The transaction ID is optional. The screenshot can be sent later, but **the office can't approve a top-up until it has its screenshot** (owner, 2026-12-08). The shop adds or changes it from the request while it is being checked; one per request, the newest counts, and a replaced one stays on record. Reject never needs it. A legacy slip URL on an old request counts as a screenshot.
- The tech team's switch `topup.proofRequired` (on; settings CLI only, never on the website) lets the office approve without a screenshot while photo uploads are broken. Default.
- The super admin approves only after seeing the payment in the company bank app, by typing its **bank reference, amount and time**. A normalised reference can be used **once ever** (unique key).
- Approving twice credits once.
- The payment webhook returns 410. Easypaisa comes later through the same credit path.
- Limits are `topup.minPaisa` (Rs 500) and `topup.maxPaisa` (Rs 50,000). Default.
- **If the bank amount differs from the request**, setting `topup.onAmountMismatch` decides. The default `CREDIT_BANK_AMOUNT` credits the bank amount after a warning and a confirmation, and the distributor sees "Rs 4,500 added (you told us Rs 5,000)". The alternative is `REJECT`. Default.
- The company account details are setting `topup.account`, which can't be edited over the API. It is set by a logged CLI on the owner's written request. The NIONSSTECH fallback in bank-manual.provider.ts:14-16 is removed: there is no fallback account in code. [2026-12-12] It is optional, and on live it stays null. Null means no bank account is shown, and top-ups work as usual (before, top-ups were closed with 503 `TOPUP_ACCOUNT_NOT_CONFIGURED`). If it is ever set, the shop app and the office website show it as before.
- A second approver for large top-ups is **not built** for the pilot. Its key is reserved (`topup.secondApproval`, off). Default.

### ADR-10 · Wallet correction for genuine mistakes only · Decided
- **Super admin only:** add or take an amount, with a reason code (`WRONG_TOPUP_APPROVAL`, `SYSTEM_ERROR`, `BANK_REVERSAL`, `OPENING_BALANCE` or `OTHER`) and a note.
- It may link to the payment or order it fixes, of the same distributor, for tracing only.
- It can't take the balance below zero. The wallet cap (`wallet.maxBalancePaisa`) limits top-ups only, never a correction, and the office can correct a wallet whatever the distributor's status. It is audit-logged.
- Distributors see the row in their history but have no correction screen. It is never a refund or dispute path.
- A correction with reason `OPENING_BALANCE` (fixing an opening entry, or money held before joining) shows in the history as "Opening balance", like the migration's opening entry (ADR-11).

### ADR-11 · Opening balances · Design
- Migration inc1a writes one `ADJUSTMENT` row with reason `OPENING_BALANCE` for each distributor whose cached balance differs from its ledger sum (no history, or only part of it). Its amount is the difference, balance − ledger sum, so it is negative when the old history adds up to more; afterwards the ledger sum equals the balance. A distributor whose history already adds up gets no row.
- Ops checks each such row against the bank before the pilot.
- The pilot setup file can write an opening balance only on a test server (`--test`). On live, balances come only from top-ups and office corrections (API_CONTRACT §10.3).

---

## Delivery flow

### ADR-12 · Manual assignment; one trip carries many orders · Decided (2026-12-08)
- `dispatch.autoAssign.enabled=false`: the automatic dispatcher does nothing.
- Assigning a driver needs the driver to be ACTIVE and AVAILABLE (not on leave or off duty) and to have a van; a driver already on another run still qualifies.
- **One trip carries many orders** of one driver, from one store, on one van: the driver loads once, visits each customer in any order, then unloads once. A newly assigned order joins the driver's open trip from that store while its loading isn't done (its store stop isn't finished, even if loading has begun); its visit comes after the trip's last stop. Otherwise a new trip is made: the store stop at the distributor's store, then the visit. Assignments to one driver are made one at a time, so two at the same moment make one trip.
- **An order is complete at its customer's door** (Finish visit). It never waits for the unload or the trip's finish.
- Cancelling, failing or reassigning one order closes only its visit. A trip left with no open order is aborted only if nothing was ever loaded or handed over on it; otherwise the driver unloads and finishes it.
- Reassigning is refused once the order's own delivery has started: a load scan on its trip while it was on it, or a cylinder given to or taken back from its customer for it, even if the store later scans it back in, or the hand-over was undone (`ASSIGN_ORDER_LOADED`). Loads made before the order joined don't count. Default.

### ADR-13 · Cylinder holder rules · Decided (built in Inc 2)
- **One holder at all times:** the store, the van or the customer. It changes only by a QR scan or a typed serial (or an old number), which is logged, or by a logged office action: the manual delivery below, or an approved day-end fix (ADR-17).
- **No IN, no OUT:** only cylinders loaded at this distributor's store onto this trip's van, on this run, can be handed over. A cylinder left on the van from an earlier run must go back through the store's receive scan before it can be loaded again.
- What is **given** and what is **taken back** are two separate lists. A cylinder given on a visit can't be taken back on the same visit (R14, per visit). Taken-back cylinders are recorded as Empty, Part-filled or Full, as the driver taps. A taken-back Full cylinder never goes straight to another customer.
- **Undo** (2026-12-08, ADR-26): before finishing a visit the driver may undo a hand-over; the cylinder goes back on the van as Full (event HANDOVER_UNDONE) and may be given again on the trip. An undo is a scan or a typed serial (or old number) of a cylinder on the open visit's given list, so the holder rule is unchanged: the read is the record, and a typed undo is logged like any typed scan.
- **The store scans IN** what comes back (shop app). The driver has no unload scan. Returns always go into the cylinder owner's one store, and only the owner can receive them. "The driver chooses the store" needs no choice while each distributor has one store (ADR-01). Default. Unloading is one trip-level step (2026-12-08): the store receives whatever the van brings back, at any time, also before the last visit; a full still owed to an open visit (out for delivery) is never listed as coming back.
- **The responsible driver** is whoever last scanned the cylinder IN onto a van (at the store, from a customer, or for a refill). Once the store scans it IN, no driver is responsible. Default.
- **A forgotten IN** keeps the OUT blocked. The super admin records a logged manual delivery naming the cylinders (`custody.forgottenInPolicy`, only this value is built).
- **Unlabelled or other-brand returns** are counted by size and state at the door. They count toward what was taken back, but they never get a holder: the store doesn't scan them in and they never block the end of a run. Default.
- No filling-station holder: during a refill, cylinders stay on the van.
- Two scans at the same moment are a rare edge case, handled by a row lock.
- **Walk-in counter swaps** are not built (`walkIn.counterSwap.enabled=false`, reserved). Default.

### ADR-14 · Expenses · Decided
- **Super admin only.** Expense **types** are a table the super admin can add to, rename and archive.
  - Seeded: Petrol, Maintenance, Repairs, Tyres, Toll/Parking, Other.
  - Petrol and Other can't be archived.
  - Old fixed categories are migrated to archived types, so old rows keep their meaning.
- An expense has a date, an amount, a type, and optionally a van, a driver, a note and a receipt photo.
- Removing an expense is a logged void with a reason, never a hard delete.
- The list has filters (dates, type, van, driver) and totals by type and by month.
- **The drivers' fuel logs are shown alongside Petrol, not merged into it.** A toggle, off by default, adds them to the totals, to avoid counting the same bill twice.
  - Default: driver fuel logging stays off for the pilot (`features.fuelRefills=false`) and the super admin enters petrol as expenses.
- Expenses never touch wallets: `ExpensesModule` may not import `WalletService`.

### ADR-15 · Customer confirmation is a record only, and optional · Decided (record-only); keep in pilot · Default
- Built in Inc 2 as an independent slice, last, behind `confirmation.enabled`. **The default is false** until the owner confirms it stays in the pilot. Switching it off stops new links, and links already sent show "This link is closed" while it stays off; nothing is deleted, and an unexpired link works again once it is back on. Switching it on never back-fills older deliveries. Default.
- **The link** is one-time and opens a no-login page with the answers: All received, Partly received, Not received, Other problem. The first answer wins. The answer never changes money. A customer can also answer the server's text with 1 to 4 (ADR-25).
- **Who sends** (owner, 2026-12-08):
  - **the driver**, at the door, right after "Finish visit": by WhatsApp from his phone or by a text the server sends, to the number he picks, at most `confirmation.driverSendLimit` (5) times per order, and only while his trip is open. Accepted sends count; a repeat of the same send never does, a skipped text never does, a failed text does;
  - **the office**, without a count, by text, WhatsApp or a copied link, also after the link expired: its "Make a new link…" reopens an unanswered expired link for another `confirmation.linkTtlHours`. A flood guard (30 sends per office user per order per hour) stops only a stuck button;
  - **the shop only watches**: its answer card is view-only, and a number it fixes is used by the next send;
  - the automatic text at delivery is off (`confirmation.autoSms`): with it on, a visit's finish also texts the main number. Default.
- **Finish without answer** (owner): when the customer can't answer at the door, the driver taps "Finish without answer". That marks the link and opens one "Not confirmed" problem (`CUSTOMER_NO_ANSWER`) for the shop and the office.
- **The trip-end safety net is the switch `confirmation.noAnswerAtTripEnd`, off** (owner question 2026-12-09 Q1). Off, the owner's rule: only "Finish without answer" opens the problem; a driver who never taps it opens none, and the order still shows "Waiting for customer", then "No answer". On: "Finish trip" also opens it for every customer who hasn't answered, and so does a link running out on a trip that was never finished. It ships off until the owner decides. Default.
- **The no-answer problem closes by itself only on the customer's own "All received"** (owner): from the main or the second number, or the order's own link, by WhatsApp link, text link or text reply (`NO_ANSWER_AUTO_CLOSE_SOURCES`). Another person's "All received" (a neighbour, a guard) and every other answer leave it for the office, which closes it with a note; "Not received" and "Other problem" also open their own problem, as before.
- **The WhatsApp limit, in plain words** (owner question 2026-12-09 Q2): a WhatsApp link goes out from the driver's own phone, so a driver could open it and tap "All received" himself, and blocking staff numbers can't stop that. Text messages and text replies go straight to the customer's own SIM, so the driver can't do this with them. Every answer shows how it came, on the shop's answer card ("WhatsApp link", "Text link", "By text reply") and in the office's Customer answer section ("· WhatsApp link", "· text link", "· text reply"), so the shop and the office can tell. Built: a WhatsApp "All received" closes the problem by itself, as the owner's words say; making it wait for the office is a one-line change. Default.
  - [b1208 review] Three facts for Q2 (OWN-2): on live the SMS company is the mock, so "Text message" is hidden and every link the driver sends goes by WhatsApp (nearly every answer will say "WhatsApp link" until an SMS company is connected); the office's WhatsApp sends carry the same WhatsApp link, so making WhatsApp answers wait would also hold back the answers to the office's own WhatsApp sends; and the order's own link (the office's "Copy link", links shared before this release) also closes the problem by itself.
- **Cases have kinds:** Customer problem (an answer listed in `confirmation.caseOnAnswers`, default `NO` and `OTHER`), Customer had none (the driver's take-back reason, ADR-26) and Not confirmed (no answer). Each opens **one case** per order and kind for the shop and the office; the office closes it with a note.
- **Who answered** (owner, ADR-24): each person a link goes to gets their own link; an answer records who answered (the customer's number, the second number or another person) and how (the link in our text, a link sent from a phone, a text reply). Another person's answer is labelled "Confirmed by other person" for the shop and the office. No link ever goes to a staff number.
- Messages go through a provider interface (ADR-20): the mock now, a generic HTTP SMS company by configuration (ADR-25); WhatsApp leaves only from the driver's or the office's own WhatsApp.
- The link expires 72 hours after delivery (`confirmation.linkTtlHours`). Only the office's new link on an unanswered expired link extends it.

### ADR-16 · Refills · Decided (QR tracking, no money)
- Refills are the platform's own service. **Do-it-yourself refills are retired** from Inc 1 (410).
- **One size per request, at most 30 cylinders** (`refill.maxCylinders`).
- **Only the assigned driver** moves a refill through its steps (the office assigns the driver, and in Inc 1 marks a returned refill complete). **Only the owning distributor** cancels it, and only before pickup. The office has no cancel.
- **Inc 3:** the driver scans pickup and fill. The store's receive scan brings each cylinder back. The refill completes when every picked cylinder is received, even if the station didn't fill them all (Default), and a cylinder becomes Full only when it is back in the store after a fill scan. The screens show how many were filled.
- **No refill money.** The station price is ignored and returned as 0 to every caller; new apps don't read it. `refill.deliveryCost` is reserved and off. If the owner turns it on, it reuses the order debit and reversal with the refill as the subject.

### ADR-17 · Day-end Excel · Decided (Inc 3)
- The system makes the sheet, with one row per cylinder. The distributor uploads it, and the preview changes nothing.
- The super admin **approves all fixes or sends the sheet back**. Approval locks the day. "All fixes" means every change the sheet can name: a move into the store, a state change, a "Missing" (lost) mark, or, on a format-1 sheet only, a new cylinder from its extra list. "On driver's van" or "With customer" that the app doesn't agree with changes nothing (the sheet names no van or customer); the office checks it by hand. Default.
- From 2026-12-08 the sheet is format 2 (ADR-27): one "Cylinder" column with each cylinder's label, every cylinder of the shop listed, and no Extra cylinders sheet. A cylinder found that isn't on the list is added in the shop app with its stamps. Days uploaded in format 1 still approve, extra lines included.
- The lock freezes that day's sheet and summary. It never refuses a scan or anything outside day-end; later moves show on the next sheet (API_CONTRACT §10.2).
- Day-end never moves money.

---

## Platform

### ADR-18 · English now, Urdu-ready · Decided
- Every user-facing string goes through an i18n key, with typed keys so a missing key fails `tsc`.
- The server returns a stable `code`, plain English `message` and `details`. Apps translate `errors.<CODE>`, with English from `packages/shared-types` (`ERROR_MESSAGE_EN`).
- Stored records hold codes, not words: alert types plus context, reason codes, and expense type codes for seeded types.

### ADR-19 · Prisma migrations made without a database · Decided
- Use `prisma migrate diff`: a baseline (`0_baseline`), then expand/contract (inc1a now, inc1b one release later). Hand edits add pre-checks, backfills and CHECK constraints.
- `prisma/scripts/migrate.sh` is the only path to any database. `db push` is used once more, in the baseline release, and never again. See DATA_MODEL §2.

### ADR-20 · Provider interfaces · Design
- **Payments:** `PaymentProvider` (manual bank now, Easypaisa later).
- **Messaging:** `MessagingProvider` (mock now; a generic HTTP SMS provider by configuration, `MESSAGING_PROVIDER=http`; inbound replies through `POST /api/v1/webhooks/messaging/:provider/inbound`, ADR-25; a WhatsApp provider later).
- **Pricing:** `DeliveryFeeStrategy` (distributor-zone now, zones crossed later).
- Nothing outside the provider knows which one is live.

### ADR-21 · Business day · Default
- Asia/Karachi with a 03:00 cut-off (`day.timezone`, `day.cutoffLocalTime`). Business dates in SQL read both settings, never literals (DATA_MODEL §5.4). Change them only between business days, with no day-end OPEN or SUBMITTED: stored dates never move, but "today" counts and reports regroup.
- The business day is for operational "today" figures and day-end. Expense dates and fuel-log months are plain Asia/Karachi calendar dates, with no cut-off (API_CONTRACT §1.1).
- Every cron passes `timeZone: 'Asia/Karachi'`. Today the housekeeping job (housekeeping.service.ts:16) runs on UTC; it moves to '0 3 * * *' Karachi time. Job times are fixed in code and don't follow the day settings.

### ADR-22 · Human numbers · Design
- `Distributor.code` matches `^[A-Z][A-Z0-9]{1,5}$`. The super admin sets it, for example AG, and it **can't change after the first order**. Old rows are back-filled D01, D02 and so on.
- One `formatNo(code, kind, n)` in shared-utils formats every number. Kinds ORDER, TOPUP, REFILL and CYLINDER are zero-padded to 4, 3, 3 and 4 digits and printed in full when longer (AG-10000, AG-T1000):

  | Kind | Example |
  |---|---|
  | Order | AG-0142 |
  | Top-up | AG-T031 |
  | Refill | AG-R007 |
  | Cylinder, old labels only (a cylinder without stamps; printed on labels; typed as 42, 0042, C0042 or AG-C0042, any letter case) | AG-C0042 |

- Cylinder numbers carry a C, so they never read like an order number.
- From 2026-12-08 (ADR-27) a cylinder with stamps is named by its label, the maker's short name and its stamped serial, "FAS 240225" (`formatCylinderLabel`); `AG-C0042` names only a cylinder that has no stamps yet. Every screen shows the one label.
- Numbers come from counter columns on `distributors`, allocated inside the creating transaction.

### ADR-23 · Keep it small · Design
- No big new dependencies. Allowed:
  - `exceljs` (Inc 3);
  - `i18next` and `react-i18next` in the website (already in the monorepo);
  - `@expo/vector-icons` (already in the app binary).
- No job-run table (the nightly wallet check records each run as one `wallet.check` audit row), no message queue for confirmations, no Storybook, no server-driven settings renderer.
- One API instance in the pilot, with plain `@Cron` jobs.

---

## Owner batch 2026-12-08 (changes 1–9)

Changes 1, 2b and 4–6 rewrite ADR-12, ADR-13 and ADR-15 above; ADR-07, ADR-09, ADR-17, ADR-20 and ADR-22 gain their lines. The new decisions are these five. None of them moves money (API_CONTRACT §11).

### ADR-24 · Customer contacts and who answered · Decided (owner, 2026-12-08)
- **Second number.** A customer has a main number and an optional second number: a Pakistani mobile, never the main one, not unique across customers, never a staff login's number. The shop sets it in Add and Edit customer. An older app that moves the main number onto the second clears the second.
- **Other people.** The driver (or the office) can send the link to "someone else", a name and a number. The server saves that person on the customer, with what they answered last. At most 10 are kept per customer: the least recently used one is archived to make room. The shop lists and removes them; the office reads them. Links already sent to a removed person keep working.
- **The server decides who a number is**, never the app: the main number is the customer (MAIN), the second number SECOND, a saved person OTHER, and a new number a new other person.
- **Per-recipient links.** Each person a link goes to gets two derived links, one for our text and one for a phone's WhatsApp; only their hashes are stored. The order's own link keeps working. A new link re-makes every person's links and the old ones stop.
- **The staff block.** A number that belongs to any login that isn't a customer, whatever its status, is refused as a second number, a saved person and a send target, the main number included (`CLIENT_PHONE_IS_STAFF`). A text reply from such a number is kept and not applied. The shop may still save a customer whose main number is a staff number; only sending refuses it.
- **"Confirmed by other person".** Another person's answer is labelled with their name and number for the shop and the office, and never closes a no-answer problem by itself (ADR-15). Every answer shows how it came: "WhatsApp link", "Text link" or "By text reply" on the shop's card; "WhatsApp link", "text link" or "text reply" on the website.
- [b1208 review] **The customer's numbers now decide, also after the link went out** (SRV-5 = OWN-6 = SEC-2; this replaces "the first kind wins"). An answer counts by her numbers at the moment it comes: her main number is her, her second number is her, any other number is another person. So after the shop fixes her number, an answer from the old number reads "Confirmed by other person" and leaves a no-answer problem for the office; a number first sent to as "Someone else" that is now her second number counts as hers, and her "All received" closes it. A send relabels the number too. The links already sent keep working, and each relabel is in the Activity log (`confirmation.recipient_kind`). An old number nobody saved is kept as a hidden person (never listed, never counted in the 10), so its answer shows the number only: "Confirmed by other person: 0300 1234567".
- [b1208 review] **The driver's "Send to" list** is in his view only while he may send (trip open, link open, sends left; SEC-4). The office always has it; the shop never.
- [b1208 review] **The lists show it too** (OWN-4): another person's answer adds a grey "Other person" chip after the answer chip on the office's board, the shop's orders and the driver's trip rows.

### ADR-25 · Text replies · Decided (owner, 2026-12-08); the SMS company · Default
- **The text.** The server's text carries the owner's line "Reply 1 All received, 2 Partly received, 3 Not received, 4 Other problem" (template `sms.deliveryConfirm.v2`, GSM-7, at most two segments, 306 characters) while `confirmation.smsReplies.enabled` is on (default) and the provider takes replies. For a short delivery it names the count: "2 of 3 cylinders delivered. Did you get them?", so "All received" means everything that was delivered. A WhatsApp send, a copied link and a text with replies off keep the one-segment text (v1).
- **The reply.** Replies come in on `POST /api/v1/webhooks/messaging/:provider/inbound`, behind a shared secret. A reply answers the newest text we sent to that number in the last 8 days; an order number in the reply picks that order. Only 1–4 or the four answer words count ("4" needs no words); "ok" or "yes" are not guessed. A reply is recorded like a link answer, through the same single writer, once. Every text is kept with its outcome (recorded, the same answer, already answered, closed, no match, not understood, staff number, replies off, confirmations off). No reply is ever sent back.
- **Test mode.** With the mock provider on a server that isn't production, the office plays a reply ("Test text reply…") through the same pipeline, and the driver's "Text message" shows (the text is recorded and ends "Text not sent · texts are off"). Never on production.
- **The SMS company.** A generic `http` provider is built and configured by env only (`MESSAGING_PROVIDER=http`, `MESSAGING_HTTP_*`, `MESSAGING_SMS_SENDER`, `MESSAGING_SMS_TWO_WAY`, `MESSAGING_INBOUND_SECRET`; API_CONTRACT §3.7). The pilot runs the mock until the owner picks a company. Default.

### ADR-26 · Fewer at the door, Undo, "Customer had none" · Decided (owner, 2026-12-08)
- **Fewer at the door.** A visit may give fewer than ordered, with a reason: "Customer didn't need them" or "Other" with a note. The order shows "2 of 3 given". More than ordered is never possible. Nothing given is "Could not deliver": a visit can't finish with nothing given.
- **No alert and no refund**: the flat cost stays (ADR-07, ADR-08).
- **The expected take-back drops** by the fulls not given, per size: expected = max(0, ordered empties − max(0, ordered fulls − given)). A customer who didn't need the 3rd full keeps the 3rd empty, so the driver gets no second "Why?". A complete give leaves the expected take-back as ordered.
- **Undo.** Before finishing the visit the driver may undo a hand-over by scanning, or typing, that cylinder: it goes back on the van as Full (HANDOVER_UNDONE). The read is the record, so the holder rule is unchanged (ADR-13). R14 stays per visit: a cylinder given on a visit can't be taken back on that visit. After every hand-over is undone, "Could not deliver" and the cancel (with no refund, since delivery had started) work again; a change of driver stays blocked.
- **"Customer had none".** A take-back short with this reason opens one problem (`CUSTOMER_HAD_NONE`) for the shop and the office; the office closes it with a note. Only this reason opens one, and an old app's short return never does.
- **The office's "Mark delivered…"** follows the same rule: it may name fewer, with a reason, never more.
- **Old driver apps** (the 0.1.0 tap and depart) keep the full-delivery rule.

### ADR-27 · Cylinder identity · Decided (owner, 2026-12-08)
The owner: "Each cylinder is identified by maker + serial. Only the stamps above for now."
- **R1 Identity:** maker + stamped serial (S.NO), unique across every shop. Serials may repeat across makers.
- **R2 QR = serial:** the QR on a cylinder (the maker's, or our sticker) holds its serial. A new cylinder has no QR value of its own and is found by its serial. A read that isn't a serial (a web address, more than 40 characters, no digit) is refused when adding: "Type the S.NO serial from the stamp." (the shop's scan screen says "This QR isn't a serial. Type the S.NO.")
- **R3 One resolver**, every caller: the old label's exact QR value, then the full old number `AG-C0042`, then the serial (bare `240225`, or with the maker's short name `FAS 240225`), then, for a typed entry with a shop in context, the short old forms `42`, `0042`, `C0042`.
- **R4 Which maker:** a serial that two makers share asks "Which maker?" (409 `CYLINDER_PICK_MAKER`, with maker names only, never a shop); the phone resends with the maker, and "FAS 240225" never asks.
- **R5 Stamps:** maker, serial, size, test date T.D (month and year) and tare weight T.W (kg, one decimal, 1.0–150.0). All five are required to add a cylinder and to add stamps to an old one. A new cylinder starts Full or Empty (Full by default).
- **R6 Makers:** the office keeps the list (add, rename, archive, restore); shops pick by tap and never type a maker. A short name (2–6 capitals or digits, a letter first, "FAS") is unique, is never a shop code and no shop code may take a maker's short name (both ways), and is locked once a cylinder uses the maker.
- **R7 One label:** "FAS 240225"; "AG-C0042" only for a cylinder without stamps. Every answer's cylinder `shortCode` carries it, so every screen and every old app shows it.
- **R8 Adding cylinders:** the shop app (scan or type), the office website (type or paste) and the pilot setup file (a list). The office's old bulk register stays for test data only. Day-end no longer adds cylinders.
- **R9 Fixing stamps:** the owning shop may fix them until the cylinder first moves; the office at any time, with a reason when stamps were already set. The size changes only while the cylinder is in a store.
- **R10 Old cylinders** keep their AG-C label, QR value and typed forms until someone adds their stamps; then the label becomes "FAS 240225", and the old QR and AG-C forms still find it.
- **R11 Day-end:** sheet format 2 (ADR-17).
- **R12 Money:** none. No cylinder route reads or writes money.
- Shops add cylinders while `cylinders.shopRegistration.enabled` is on (on); the office always can. Default.
- [b1208 review] **A serial that reads as an old label is refused** (SRV-4, SRV-X1): a serial whose shown form, or its label with the maker ("ALP LPG-C12345"), reads as a full old number ("LPG-C12345", "1-C12345") can't be added, as a new cylinder, as stamps or in the pilot setup file: "This looks like an old label. Type the S.NO without the dash." Without the dash ("LPGC12345") it is a plain serial. A cylinder saved before this rule stays findable: when no old label has that number, R3 goes on to the serial; and the day-end sheet reads each cell by its exact label first.

### ADR-28 · Attachments can be added later · Decided (owner, 2026-12-08)
- **Rule:** any attachment anywhere in the platform can be added after its record is created, while the record is still open. An attachment is a nullable file id pointing at an upload (`POST /files/upload`); the record's own route attaches it; attaching is audited; the screen shows "Add …" while it is missing. Files are never deleted, so a replaced one stays on record.
- **Where it applies:**
  - the top-up screenshot (ADR-09): the shop adds or changes it while the request is being checked (`POST /payments/:id/proof`; the installed 0.1.0 app's "Upload receipt" runs the same rules);
  - the expense receipt: attach, replace or remove it from the expense's edit (already so);
  - the driver photo: Edit driver (already so; its link is now signed again on every read, so it never stops showing; [b1208 review] SEC-1: only a picture uploaded by that person or by the office is signed, any other stored value reads as no photo, and a driver's own new photo must be his own upload);
  - the day-end filled sheet: any time while the day is open, again after a send-back or reopen (already so).

---

## Launch, 2026-12-11

The owner's decisions while the 1.0.0 launch was being prepared. None of them moves money.

### ADR-29 · What a shop sees of the drivers · Decided (owner, 2026-12-11: a live map of its drivers; 2026-12-12: from the assignment); the hiding rules · Default
The owner: "The shop app should see the drivers on map like live location where shop's drivers are." Drivers belong to no shop: the office gives each order to any driver (ADR-12), and the data has no driver-to-shop link. So:
- **Who:** a shop sees a driver only while they have its work: its order from the office's assignment (owner, 2026-12-12; until then from "Done loading", when the store stop departs) until it is delivered, not delivered or cancelled, moved to another driver or sent back to "needs driver", and its refill from "Leave store" until the store's first receive. 12 hours at most (an order from the later of its assignment and leaving the store, so one assigned the evening before is listed again once it leaves; a refill from its first pickup), and a refill 2 hours after its last fill (a refill ends only at the shop's own receive scan). The owner accepts that a shop could place an order, watch its driver until it cancels, and get a full refund (ADR-07); the cancel ends it at once.
- **Where they are:** their position only when their phone reported it in the last 3 minutes, not before that work began (an order's assignment, a refill's first pickup), and while they do no other shop's work (another shop's trip under way with an open order, or its refill picked up and not yet back), however long that work lasts; [launch review] and never a report from that work or from the 2 minutes after it ended (its delivery, "Not delivered" or cancel, or its store's receive scan), so their stay at that shop's customer's door or store doesn't show once the work ends. Otherwise the shop reads "No location right now", the same words as a phone gone quiet, so it learns neither where they went nor for whom. So a driver given the shop's order while still delivering another shop's is listed at once, with no position until 2 minutes after that order ends. The hiding starts at their first tap or scan for the other shop ("Start trip", arrive, the first load; a refill's first pickup), not at the office's assignment, which would blank the shop's map for as long as the other work merely waits: until then, and on their drive back to that shop's store with its empties after its last delivery, their dot may show on the way to or at that store (a public place; nothing says whose).
- **Never:** a history or a trail; another shop's orders, refills, customers or store in the answer; a position from another shop's work; or anything else about the driver (no van, zone or duty). Computed on every request; nothing is stored, and [launch review] the answer is `no-store`, so the phone's HTTP cache doesn't keep it either.
- **The shop's order card follows the same rule**, so "Your drivers" and the card never disagree. This replaces the card's old accepted risk (the shop also saw its driver while they served another shop at the same time).
- **Where it shows:** the shop app's Home row "Your drivers" and S23 (UX_MOBILE §7.3): a map with the Google Maps key, the list alone without it; the server's `GET /distributor/drivers` (API_CONTRACT §7.3, §7.6). The office keeps its own live map of every driver.
- **Owner questions, all three answered on 2026-12-12:** (1) "Does each driver work for one shop only?" Answered yes (2026-12-12): each driver works for one shop. Linking drivers to shops is a bigger change (data, office website, app) for a later batch; until then this is built as now. (2) "Should a shop see the driver as soon as the office gives them its order?" Answered yes (2026-12-12): built (server only; the 1.1.0 shop app already reads every stage). (3) "Should drivers be told, in their app, that shops see them during that shop's delivery or refill?" Answered no (2026-12-12): no line in the driver app, as built (in line with "No need for privacy note").

---

## Defaults the owner can change (settings)

| What | Key | Default |
|---|---|---|
| When delivery counts as started (refund cut-off) | `orders.deliveryStartedAt` | `FIRST_LOAD_SCAN` |
| Automatic driver assignment | `dispatch.autoAssign.enabled` | off |
| Top-up minimum / maximum | `topup.minPaisa` / `topup.maxPaisa` | Rs 500 / Rs 50,000 |
| Bank amount differs from request | `topup.onAmountMismatch` | credit the bank amount |
| Pending top-ups per distributor | `topup.maxPendingPerDistributor` | 3 |
| Wallet balance cap (limits top-ups; corrections ignore it) | `wallet.maxBalancePaisa` | none |
| Low-balance warning (when the balance is below it) | `wallet.lowBalancePaisa` | Rs 1,000 |
| Max full cylinders per order | `orders.maxCylindersPerOrder` | 30 |
| Max cylinders per refill | `refill.maxCylinders` | 30 |
| Refill delivery cost | `refill.deliveryCost` | off (reserved) |
| Second approver for large top-ups | `topup.secondApproval` | off (reserved, not built) |
| Company bank account shown to shops (2026-12-12) | `topup.account` | none: no bank details shown (settings CLI only, on the owner's written request) |
| Customer confirmation | `confirmation.enabled` | off (Inc 2) |
| Answers that open a case | `confirmation.caseOnAnswers` | Not received, Other |
| Confirmation link lifetime | `confirmation.linkTtlHours` | 72 |
| Driver sends per order (2026-12-08) | `confirmation.driverSendLimit` | 5 |
| Text the link at delivery (2026-12-08) | `confirmation.autoSms` | off |
| Text replies (2026-12-08) | `confirmation.smsReplies.enabled` | on |
| Not confirmed at trip end (2026-12-08; owner question Q1) | `confirmation.noAnswerAtTripEnd` | off |
| Shops add cylinders (2026-12-08) | `cylinders.shopRegistration.enabled` | on |
| Screenshot needed before a top-up is approved (2026-12-08) | `topup.proofRequired` | on (tech-team CLI only, for a storage outage) |
| Forgotten IN | `custody.forgottenInPolicy` | block the OUT; office manual delivery |
| Typed serials (and old numbers) | `custody.typedEntry.enabled` | on (logged) |
| Finish a run with cylinders left on the van | `trip.allowFinishWithLeftovers` | off |
| Walk-in counter swaps | `walkIn.counterSwap.enabled` | off (not built) |
| Business day | `day.timezone`, `day.cutoffLocalTime` | Asia/Karachi, 03:00 |
| Switched-off modules | `features.*` | off |

## Superseded (do not build)
- **Holds:** wallet holds, the available/held split, "On hold" anywhere in the UI.
- **Charges:** charge on delivery, charge on the customer's Yes, the 03:00 no-reply charge, partial or pro-rata charges.
- **Refunds:** refund on No, fee decisions on cases, dispute-driven money corrections.
- **Refill money:** refill fee holds and charges, per-size station prices.
- **Top-up extras:** the second-approval flow, the "not in bank yet" marker, a bank-payments list.
- **Top-ups closed without a company account** (2026-12-12): 503 `TOPUP_ACCOUNT_NOT_CONFIGURED` while `topup.account` was unset. Top-ups need no company account, and the apps show no bank details (ADR-09).
- **Older schema ideas:** `DistributorCounter`, price versions, `job_runs`, and a table of raw or encrypted link tokens (b1208 stores only the hashes of per-recipient tokens, which are still derived).
- **The shop sending the confirmation link** (2026-12-08): the shop's Send link sheet, its "Make a new link" and its share caps. The driver and the office send; the shop only watches (ADR-15).
- **The office's old link and label screens** (2026-12-08): the order drawer's "Copy customer link" (copying is a choice of "Resend link…"), and the QR label screen with the stock screen's "Add cylinders" card (replaced by the Add cylinders and Stickers tabs of Cylinders & labels; UX_ADMIN §6.1).
- **Gap register:**
  - superseded: MON-03, MON-11, REF-02, REF-04, REF-05, REF-07, CUS-04, CUS-07;
  - narrowed: MON-07 (now the correction tool of ADR-10).
