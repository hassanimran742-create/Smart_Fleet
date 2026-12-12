# Customer confirmation page and messages (Inc 2)

**Status:** designed for Inc 2. It is built **last** in Inc 2 as a separate slice behind `confirmation.enabled`, which defaults to **false** until the owner confirms it stays in the pilot. **[b1208] The owner's batch of 2026-12-08** (changes 4–7; DECISIONS ADR-15, ADR-24, ADR-25) changes who sends the link: the **driver** sends it at the door (at most 5 times), the **office** resends without a count, and the **shop only watches**. A visit can end with "Finish without answer", customers can answer a text with 1 to 4, and every answer records who answered and how.

Nothing else depends on it. With the setting off:
- stops finish normally;
- no link is made;
- every screen hides its confirmation parts (the driver's "Customer's OK" step included);
- the confirmation routes answer 403 `FEATURE_DISABLED` ("This isn't available yet."), a link already sent shows "This link is closed" (410) and records nothing, and a text reply is kept with the outcome `CONFIRMATIONS_OFF`;
- nothing is deleted and the expiry job keeps running. Switching back on makes links only for orders delivered from then on.

**Record only.** The customer's answer **never moves money** (DECISIONS ADR-07, ADR-15).
- "Not received" and "Other problem" open one case for the super admin, who closes it with a note.
- "Partly received" opens a case only if `confirmation.caseOnAnswers` includes `PARTLY`.
- [b1208] "Finish without answer" opens one "Not confirmed" case; the customer's own "All received" closes it by itself.

Tables are in DATA_MODEL §4.3 (`delivery_confirmations`, `outbound_messages`) and, from b1208, §5.8 (`confirmation_recipients`, `inbound_messages`, `client_contacts`). The routes are in API_CONTRACT §9.7 and §11.4–§11.7.

---

## 1. Flow
[b1208] As built for the owner's batch of 2026-12-08:
```
Driver taps "Finish visit" (at least one given; fewer than ordered with a reason; the take-back list is done)
 └ one DB transaction (custody / orders):
     order → DELIVERED (delivery_method SCANNED or MANUAL)           — no money, ever
     if confirmation.enabled:
       delivery_confirmations (PENDING, snapshot, expiresAt = deliveredAt + linkTtlHours, tokenVersion 1)
       only if confirmation.autoSms is on (off by default) and the main number is a non-staff mobile:
         outbound_messages (SMS, QUEUED, key confirm:<orderId>:v1:sms, to the main number's recipient, sent_by_role NULL)
 └ after commit: any queued text → MessagingService.sendQueued(messageId)
       test mode on and not on the allowlist → SKIPPED (NOT_A_TEST_PHONE), provider not called; otherwise mock provider → SKIPPED (MOCK_PROVIDER)
 └ the finish answers confirm (StopConfirmDto) → the driver app opens "Customer's OK" (UX_MOBILE R5b)
Driver, at the door: "Send to" (main number, second number, a saved person, or someone else)
       → [Send on WhatsApp] POST /orders/:id/confirmation/send {channel:'WHATSAPP', recipient}
           → the answer's wa.me link opens WhatsApp with the message and the recipient's WhatsApp link → the driver presses Send
       → or [Text message] {channel:'SMS'} → the server texts the recipient's text link (v2 with "Reply 1 …" while replies are offered)
       at most confirmation.driverSendLimit (5) per order, while his trip is open; the step polls the answer every 5 s
       → no answer possible: [Finish without answer] POST …/no-answer → the mark + one CUSTOMER_NO_ANSWER case ("Not confirmed")
Office (website), any time: Resend link… (text, WhatsApp or copy; no count, a flood guard), Make a new link…
       (an unanswered expired link is reopened for another linkTtlHours), Test text reply… (test servers only)
Shop app: watches the answer card; never sends
Customer opens https://<link host>/c/<token> (the order's own link, or a recipient's) → page only (opening records nothing)
       → taps "All received" → POST /c/<token> → 303 /c/<token>?done=1 → "Thank you"
   or answers the text: "1" (All received), "2", "3", "4" → POST /api/v1/webhooks/messaging/<provider>/inbound
 └ one DB transaction (recordAnswerTx, the single writer): confirmation ANSWERED (first answer wins), answer_source and the recipient
       + audit (actor CUSTOMER); an other person's last answer saved on them
 └ same transaction: if the answer is in confirmation.caseOnAnswers → one CUSTOMER_PROBLEM alert (case), with who answered
 └ same transaction: "All received" from the customer's own numbers or the order's own link closes an open "Not confirmed" case by itself
Every 15 minutes: PENDING past expiresAt → EXPIRED (no money)
       only while confirmation.noAnswerAtTripEnd is on (off by default): unanswered links of trips still open also get the mark + a case
"Finish trip": only while confirmation.noAnswerAtTripEnd is on: every unanswered delivery of the trip gets the mark + a case
```
`ConfirmationsService.issueForDeliveredOrder(tx, {orderId, deliveredAt})`:
- runs in the transaction of every write that sets an order DELIVERED from Inc 2 (the DELIVERY stop finish, the office manual delivery v2 and the legacy `PATCH /orders/:id/status DELIVERED`), except that a 0.1.0 tap which leaves the visit open (returns still to scan) issues at the visit's close, the legacy depart, so `takenBack` is the finished list; `expiresAt` stays the tap's deliveredAt + linkTtlHours (review23 contract-compat-04);
- does nothing when the setting is off;
- is idempotent: an existing row is returned unchanged;
- with an invalid customer phone, stores `phoneE164 = NULL` and writes no SMS row ([b1208] the shop card then shows "Customer's number looks wrong." with Fix it, and the driver's picker shows the main number blocked);
- [b1208] writes the automatic text only while `confirmation.autoSms` is on; it never counts toward the driver's sends.

## 2. Token rules
- **Derived, never stored raw.**
  ```
  token = crockfordBase32(HMAC_SHA256(CONFIRM_LINK_SECRET, "confirm:" + confirmationId + ":" + tokenVersion))
            .toLowerCase().slice(0, 26)        // 130 bits; alphabet 0123456789abcdefghjkmnpqrstvwxyz
  tokenHash = sha256hex(token)                  // the only thing stored (delivery_confirmations.token_hash, unique)
  ```
  The server can rebuild the current link at any time for sharing, so there is no raw or encrypted token anywhere: no column, no table, no log holds one.
- [b1208] **Recipient tokens** (contacts §2.4.1; API_CONTRACT §11.7). The token above is the order's own, **primary** link: unaddressed, it keeps working and is what the office's Copy link and the deprecated share give. Each person a link goes to (a `confirmation_recipients` row: the main number, the second number or another person) gets two more tokens of the same form, one per **class**:
  ```
  recipientToken = crockfordBase32(HMAC_SHA256(CONFIRM_LINK_SECRET,
                     "confirm:" + confirmationId + ":" + tokenVersion + ":r:" + recipientId + ":" + ("s" | "w")))   // 26 characters
  ```
  - **SMS class** (`s`): only inside a text the server sends to that number. It is never returned by any route, so it never sits on a phone other than the customer's.
  - **SHARE class** (`w`): the link a WhatsApp send carries (`wa.me` from the driver's or the office's phone).
  - Only each token's sha256 is stored (`sms_token_hash`, `share_token_hash`, unique), for the link's current version. The class tells the answer's source (`LINK_SMS` or `LINK_SHARED`; the primary link is `LINK`).
- **`CONFIRM_LINK_SECRET`**: an env value of at least 32 characters. It is a boot guard in staging and production from Inc 2.
- **Accepting a token:** lower-case it, map `i` and `l` to `1` and `o` to `0`, and strip other characters. Anything other than exactly 26 characters (or input over 64 characters) gets the not-found page **without a database lookup**. [b1208] A token is looked up as the primary hash first, then as a recipient's text or WhatsApp hash, which counts only for the link's current version.
- **New link:** `tokenVersion += 1` and `tokenHash` updated, so the old link stops working and shows "We can't find this link" (404). [b1208] Every recipient's two tokens are derived again for the new version in the same transaction, so every older link, primary or per person, stops.
  - [b1208] Only the office does this (the shop no longer makes links): after a wrong number was fixed, or to reopen a link.
  - It doesn't extend `expiresAt`, [b1208] except on an unanswered link that has already expired: the office's new link reopens it (PENDING again, `expiresAt = now + confirmation.linkTtlHours`; API_CONTRACT §9.7).
- **Expiry:** `expiresAt = deliveredAt + confirmation.linkTtlHours` (72; allowed 24–168), read when the link is issued and stored; a setting change affects only links issued after it.
- **Opening is not answering.** GET and HEAD only render the page. Link previews, URL scanners and bots can never record an answer: only a POST from a page button does.

## 3. Snapshot (frozen at delivery; the page renders only this)
```json
{ "v": 1,
  "shop": { "name": "Ali Gas", "phoneE164": "+923211234567" },
  "orderNo": "AG-0142",
  "deliveredAt": "2026-10-21T11:12:00.000Z",
  "delivered": [ { "cylinderTypeId": "…", "size": "11.8 kg", "count": 2, "ordered": 3 } ],
  "takenBack": [ { "cylinderTypeId": "…", "size": "11.8 kg", "state": "EMPTY", "count": 1, "unlabelled": false } ] }
```
- **`delivered`** is the stop's GIVEN list, grouped by size. [b1208] Each line adds `ordered`, the order's count of that size, and a size ordered but given 0 is listed with `count: 0`, so a short delivery reads "2 of 3 × 11.8 kg" (§6). `v` stays 1; a snapshot written before the batch has no `ordered`, and its page reads as before.
- **`takenBack`** is the TAKEN_BACK list grouped by size and state (Empty, Part-filled, Full), plus the unlabelled counts.
- **Sizes** are printed from `CylinderType.weightKg` without trailing zeros, plus " kg", in ascending order. Empty groups are hidden.
- **`shop.phoneE164`** is the distributor's login phone for the pilot. Whether a separate shop number is needed is an open question.
- **What the page never shows:** the customer's name, address, any price or money, or cylinder numbers, labels or serials. [b1208] Nor the driver's give-short reason, a name or a recipient. The link can be forwarded.

## 4. Public routes, states and HTTP (outside `/api/v1`)
| Method | Path | Behaviour |
|---|---|---|
| GET, HEAD | `/c/:token` | the main page or a state page |
| GET | `/c/:token/partly`, `/c/:token/not-received`, `/c/:token/other` | second-step forms; nothing is recorded |
| POST | `/c/:token` | records the answer, then 303 to `/c/:token?done=1` (post/redirect/get, so a refresh never posts again) |

**State order**, for GET and POST:
1. Bad format or unknown token: **404** "We can't find this link". A known token while `confirmation.enabled` is false: **410** "This link is closed", nothing recorded.
2. ANSWERED: GET **200**, "Thank you" if `?done=1`, otherwise "You already answered". POST of the stored answer: **303** to `/c/:token?done=1`, nothing recorded. POST of any other answer: **409** "You already answered" (`CONFIRM_ALREADY_ANSWERED`), nothing recorded.
3. CANCELLED: **410** "This link is closed".
4. EXPIRED, or `now ≥ expiresAt`: **410** "This link has expired".
5. PENDING: **200**, the main page.

The second-step pages (`/partly`, `/not-received`, `/other`) follow the same state order: PENDING shows the form, other states their page. Any other path or method under `/c/` gets the 404 page with no database lookup.

[b1208] A recipient's token (§2) opens the same pages, in the same state order, with the same statuses: it is the same link to the same order. A recipient token of an older link version is "We can't find this link" (404), like a replaced primary token.

**POST validation** (zod by hand; the body typed `unknown`, as payments.controller.ts:39-41 does):
- After the state order: `answer` must be exactly `YES`, `PARTLY`, `NO` or `OTHER`; a missing or other value gets the main page with **400** and "Please tap one answer below." (`role="alert"`), nothing recorded. `v` is ignored.
- `comment`: each line break (CRLF, CR, LF) and tab becomes a space; other control characters (U+0000–U+001F, U+007F–U+009F) are removed; a lone surrogate (half an emoji) becomes U+FFFD (review23 robustness-jobs-02); space runs become one; trimmed; cut to 300 code points. Empty is stored as NULL.
- `OTHER` needs a cleaned comment of at least 3 characters. Otherwise the Other page is shown again with **400** and the error (`CONFIRM_NOTE_REQUIRED`).
- The same answer posted again gets 303 to "Thank you"; its comment is ignored. A different answer gets **409** "You already answered".

**Headers on every response:**
- `Content-Type: text/html; charset=utf-8`
- `Cache-Control: no-store`
- `X-Robots-Tag: noindex, nofollow, noarchive`
- `Referrer-Policy: no-referrer`
- `X-Content-Type-Options: nosniff`
- `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`

## 5. Rate limits and wiring
**Rate limits** (fixed windows in Redis; requests go through if Redis is down, because the 130-bit token is the real protection):

| Request | Limit |
|---|---|
| GET, HEAD | 60 per minute per IP |
| POST | 20 per minute per IP, and 6 per 10 minutes per token |
| Unknown tokens (well-formed, not found) | 30 per 10 minutes per IP |

Order: the per-IP GET/POST limit (every request); an IP with 30 misses in its 10-minute window gets 429 on every `/c/` request, valid links included, without a lookup; the format check (bad format = 404, no lookup, not a miss); for POST the per-token limit (refused 400s count); the lookup, where a well-formed unknown token adds a miss. The 429 page names the wait from `Retry-After`, rounded up to minutes. [b1208] Recipient tokens follow the same limits; the per-token limit counts each token on its own.

[b1208] The text replies' webhook and the office's test reply have their own limits (API_CONTRACT §3.6): 600 requests per minute per IP and a lockout after 20 wrong secrets in 10 minutes; 30 test replies per minute per office user.

**Wiring**
- **main.ts**
  - `NestFactory.create<NestExpressApplication>`, and `app.set('trust proxy', 1)`. Today main.ts:20 doesn't trust the proxy.
  - `app.setGlobalPrefix('api/v1', { exclude: [{ path: 'c/(.*)', method: RequestMethod.ALL }] })`, plus a catch-all controller route rendering the 404 page for anything that isn't one of the four routes.
  - As built: the exclusion is `CONFIRM_PAGE_PREFIX_EXCLUDE` (modules/confirmation/public/page-routes.ts, which imports nothing but Nest), applied in `configureApp`, which main.ts and the API tests share. It has two entries, `c/(.*)` and `c/*`, both method ALL: Nest matches route paths against `c/(.*)` (path-to-regexp 3), while the app-wide middleware (the request id, the request log) is mounted on Express with each excluded path, and Express 4 reads only `c/*` as "anything under /c/". Without `c/*` the page gets no request id and the answer's audit row loses it. The controller's catch-all is `@All('*')`, declared last. [2026-12-12] `configureApp` also turns off Express's `X-Powered-By`, so the page's answers don't name the framework; on the API hosts Caddy removes `X-Powered-By`, `Server` and `Via` from every answer, the page's included, and still leaves the page's own security headers alone (it adds only HSTS on `/c/*`).
- **The controller:** `PublicConfirmController` with `@Controller('c')`, `@Public()` (public.decorator.ts:4) and `@UseFilters(PublicPageExceptionFilter)`.
  - The filter turns every error, throttling included, into an HTML page with the code's status, never JSON, never echoing the URL: `CONFIRM_LINK_INVALID` 404 not found; `CONFIRM_LINK_INACTIVE` 410 closed; `CONFIRM_LINK_EXPIRED` 410 expired; `CONFIRM_ALREADY_ANSWERED` 409 already answered; `CONFIRM_NOTE_REQUIRED` 400 Other page with its error; `VALIDATION_FAILED` 400 main page with "Please tap one answer below."; `RATE_LIMITED` 429 too many tries; anything else 500. GET of an ANSWERED or PENDING link renders its 200 page directly.
  - Pages are sent with `res.status(code).type('html').send(html)`.
  - As built (review23 robustness-jobs-09): the body parser's and URI decoder's refusals run before this filter, so the global filter hands any error on a `/c` or `/c/…` path to the page: throttling draws the too-many page, any other client error the not-found page, a server fault the error page, each with the §4 headers and nothing echoed. The page's bodies have their own limit (8 KB, 20 fields), read before Nest's parsers.
- **Redaction:** `/c/<token>` becomes `/c/[token]` in:
  - the global filter's `path` (http-exception.filter.ts:33);
  - Sentry `beforeSend` for `event.request.url` and breadcrumbs (sentry.ts:15-20);
  - the Caddy access log, with `format filter { wrap json; fields { request>uri regexp "^/[cC]/+[^/?]+" "/c/[token]"; request>headers>Referer delete } }` (the `log` block of the `api.` and `staging.` sites in the Caddyfile). It takes `/c/` and `/C/` and every form of the token the page accepts (capitals, separators, doubled slashes): Express routes ignore letter case, so each opens the page. `redactPath` matches the same way (case-insensitive; review23 security-04). As built, both API hosts log this way, and their site-wide `header` block skips `/c` and `/c/*` (only HSTS applies there), so it neither overrides nor duplicates the page's own Referrer-Policy, X-Content-Type-Options and CSP. The short-link-domain block is in the Caddyfile, commented out, until a domain is chosen.
- **The link host** is the API host until a short domain is chosen. When it is, a Caddy site block serves only `/c/*`, `/robots.txt` (`Disallow: /`) and 404 for everything else.
- **Test banner:** when `APP_ENV` is not `production`, a yellow strip (`.strip`, first on the page) reads "Test only · not a real delivery".

## 6. The page: content, copy, design tokens, accessibility
Designed to UX_PRINCIPLES §7.6 on 2026-10-23 (the Inc 2/3 spec §1): a two-row summary, three 64 px answer buttons with small icons, and a tap-to-call row. The words above the buttons fall from 31 to 18.

As built (Inc 2 server, 2026-10-23): the page lives in `modules/confirmation/page/` (singular, as the module is named): `messages.en.ts`, `tokens.ts`, `icons.ts`, `templates.ts` (layout, eyebrow, statusMark, callRow, buttonForm, buttonLink, textLink, commentField, safetyNote, testBanner) and `pages.ts`. The copy and layout are the simple design's (the UX spec for the customer page, with DECIDED's inline SVG icons). Additions: the lifetime word "1 hour" for a 1-hour link (the list below had only days and "n hours"); state tags at 15 px (the skeleton's 14 px was below "text at least 15 px"); the column width written `max-width:30rem` (480 px at the default root size). The largest page measured 5,954 bytes (2,104 gzipped).

Pure TypeScript template functions return escaped HTML, in `modules/confirmations/page/`:
- `layout`, `card`, `summaryTable`, `stateTag`, `buttonForm` (POST), `buttonLink` (GET), `textLink`, `commentField`, `callRow`, `safetyNote`, `statusMark`, `icon`, `testStrip`.
  - `callRow(label, phone)` replaces `helpLine`: a full-width 48 px `tel:` link with the phone icon and "{label} · {phone}" (the phone in `formatPkPhone` local style, the href E.164).
  - `statusMark(kind)` draws the 64 px circle: green with the check icon, or neutral with the state's icon.
  - `icon(name)` returns one of the inline SVG icons below.
- All text comes from `t(key, params)` in `page/messages.en.ts` (`confirm.page.*`), and all values go through `escapeHtml`.
- Urdu later is `messages.ur.ts`, `?l=ur`, `lang="ur" dir="rtl"`.

**Design tokens** (`page/tokens.ts`)
- Injected as **literal values**: no CSS variables, no flex `gap`, no web fonts. The page then works on Opera Mini, KaiOS and old Android WebViews.
- They match the app palette (apps/mobile/src/theme/index.ts:4-20), tuned to AA.

| Token | Value | Use (contrast) |
|---|---|---|
| bg / surface | #F4F5F9 / #FFFFFF | page / card |
| ink / inkMuted | #1F2025 / #4B5563 | text 16:1 / secondary 7.6:1 |
| line / field | #E3E4E8 / #6B6F76 | dividers / input border 5:1 |
| positive | #15803D, white text 5.0:1 | All received, Send |
| danger | #B91C1C, 6.5:1 | Not received |
| link / focus | #0A55C4 6.8:1 / #0F6CF0 3 px outline | links, call rows / focus |
| tagBg / tagInk | #EEF0F4 / #374151 | state tags, the neutral status mark |
| safetyBg / safetyInk | #FEF3C7 / #78350F 8:1 | gas safety note, the test strip |
| okBg / okInk | #E5F6EE / #166534 | the green status mark |

- **Type:** base 18 px with line height 1.5, system font stack; h1 26 px, h2 18 px, small 15 px.
- **Layout:** max width 480 px with a 16 px gutter. Card radius 14, control radius 12.
- **Controls:** the answer buttons and Send are at least **64 px** high, full width, 12 px apart. Text links and call rows are at least 48 px high.
- **Icons:** decorative inline `<svg>` with lucide 0.400.0 geometry (ISC licence, already in the repo through the website): `viewBox="0 0 24 24"`, `stroke="currentColor"`, `aria-hidden="true"`, `focusable="false"`, and **no `xmlns`** (the HTML parser puts `<svg>` in the SVG namespace anyway, so the only URLs on the page stay the `/c/` paths, the `tel:` links and the `data:,` favicon). 28 px in buttons and rows, 36 px in the 64 px status mark; under `[dir=rtl]` the margin flips. The words carry the meaning, so a browser that draws nothing loses nothing. About 2 KB at most per page (the main page's 5 icons are about 1.6 KB before gzip).

  | Icon | Used on |
  |---|---|
  | circle-check | All received |
  | contrast | Partly received |
  | circle-x | Not received |
  | message-square-warning | Other problem |
  | phone | call rows |
  | arrow-left | Back |
  | check | the thank-you and already-answered mark |
  | clock | expired |
  | link-2-off | link closed |
  | circle-help | not found |
  | hourglass | too many tries |
  | circle-alert | something went wrong |

- **Test strip:** on any `APP_ENV` other than production, the strip "Test only · not a real delivery" (`.strip`) sits first.
- **Footer line:** on every page that knows the shop, "Sent by Smart Fleet for {shop}." comes last, with the gas safety note just above it.

**Main page (200)**
- **Head**
  - `<title>` "Confirm your delivery · {shop}".
  - `og:title` "Confirm your delivery from {shop}".
  - `og:description` "Tap to tell us what you received."
  - Link previews show no items.
- **Card**
  - Eyebrow "{shop}".
  - H1 "Did you get your delivery?"
  - Meta "Order {orderNo} · {Wed 21 Oct, 4:12 pm}".
  - **The summary table** (`<table class="sum">`, 2 rows, each a `<th scope="row">` and a `<td>`):
    - "Delivered": one line per size, "2 × 11.8 kg", in the snapshot's order (ascending sizes); [b1208] after a short delivery a size given fewer than ordered reads "2 of 3 × 11.8 kg" (`lineShort`, "{count} of {ordered} × {size}"), and one given none "0 of 1 × 45.4 kg". The page never shows why (no reason, no name);
    - "Taken back": one line per size and state, "1 × 11.8 kg" plus the state tag (Empty, Part-filled or Full) and " · no label" for unlabelled rows; "None" when nothing was taken back.
  - The hint "Not right? Tap Other problem." (the three answers describe only what was delivered: a wrong take-back can be reported only through Other problem).
- **Only on 400:** a red line "Please tap one answer below." (`role="alert"`) above the buttons.
- **Actions**
  - **[All received]**: positive, solid, a form POST with `answer=YES`, with the circle-check icon.
  - **[Partly received]**: white with a dark border, a link to `/c/{token}/partly`, with the contrast icon.
  - **[Not received]**: a red border, a link to `/c/{token}/not-received`, with the circle-x icon.
  - "Other problem": a full-width 48 px text link to `/c/{token}/other`, with the message-square-warning icon.
- **Footer**
  - The call row "Call {shop} · {0321 1234567}" (`tel:` plus the E.164 number). The number stays on one line (a no-wrap span); only the label before it may wrap (review23 ux-11).
  - "Answer by {expiresAt}."
  - Safety: "Smell gas? Turn off the cylinder valve, open doors and windows, don't touch switches or flames, and call 1122." (never counted, never cut).
  - "Sent by Smart Fleet for {shop}."

**Second-step pages.** Each has the eyebrow "{shop} · Order {orderNo}", the h1 with its 32 px icon (the answer they tapped, so they can see what they are sending), one note field (`maxlength="300"`, the server's own cut, so the limit needs no words), and **"Back" (with the arrow-left icon) under the button**, so a keypad's D-pad reaches the box and Send first.

| Page | H1 | Note field | Button |
|---|---|---|---|
| Partly received | Partly received | What was missing? (optional) | **[Send]** (positive, `PARTLY`) |
| Not received | Not received | Anything to add? (optional) | **[Send]** (solid red, `NO`) |
| Other problem | Other problem | What happened? (required) | **[Send]** (positive, `OTHER`) |

A missing message on the Other page shows the error "Please write a few words." with `role="alert"`, `aria-invalid`, `aria-describedby` and autofocus. The box keeps the cleaned text the customer sent. The rules are unchanged: the same GET routes, POST and hidden fields; Other problem still needs at least 3 characters after cleaning; notes are still cleaned and cut to 300.

**Result pages.** Each is a card with the eyebrow "{shop} · Order {orderNo}" (only when the link is known), a 64 px status mark, the h1 and at most one line; then a call row when a phone is known; the gas safety note always; and the footer line only when the shop is known.
- **Thank you** (`aria-live="polite"`; the green mark with the check): H1 "Thank you!", then a line for the answer:

  | Answer | Line |
  |---|---|
  | All received | We told {shop} you got everything. |
  | Partly received | We told {shop} something was missing. They may call you. |
  | Not received | We told {shop} you did not get it. They may call you. |
  | Other problem | We sent your message to {shop}. They may call you. |

  Then the call row "Call {shop}".

| Page (HTTP) | Mark | H1 | Line | Call row |
|---|---|---|---|---|
| Already answered (200 / 409) | green, check | You already answered | You said: {answerLabel} · {respondedAt} | Wrong? Call {shop} |
| Expired (410) | grey, clock | This link has expired | Answers close {lifetime} after delivery. ({lifetime} is the link's own lifetime: whole days "1 day" / "{n} days" (72 h → "3 days"), otherwise "{n} hours" (36 h → "36 hours")) | Problem? Call {shop} |
| No longer active (410) | grey, link-2-off | This link is closed | No answer is needed. | Questions? Call {shop} |
| Not found (404) | grey, circle-help | We can't find this link | Open the full link in your newest message. | Call Smart Fleet support (only when `support.phone` is set; the number is a `tel:` link, E.164 for a Pakistani mobile, else the stored digits keeping a leading +). The page shows no shop, order or footer |
| Too many tries (429) | grey, hourglass | Too many tries | Please wait {minutes} minutes, then try again. ("Please wait 1 minute, then try again." for 1) | none |
| Something went wrong (500) | grey, circle-alert | Something went wrong | Your answer was not saved. | none; a green **[Try again]** form posts the hidden answer and comment again |

**Answer labels:** YES "All received", PARTLY "Partly received", NO "Not received", OTHER "Other problem".

**On every page**, state and error pages included, the gas safety note is the last block before the footer line.

**Main page skeleton** (literal tokens, no JS; the icons' paths are shortened here to "…")
```html
<!doctype html><html lang="en" dir="ltr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light">
<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">
<meta property="og:title" content="Confirm your delivery from Ali Gas"><meta property="og:description" content="Tap to tell us what you received.">
<link rel="icon" href="data:,"><title>Confirm your delivery · Ali Gas</title>
<style>*{box-sizing:border-box}body{margin:0;background:#F4F5F9;color:#1F2025;font:18px/1.5 -apple-system,"Segoe UI",Roboto,"Noto Sans",Arial,sans-serif;-webkit-text-size-adjust:100%}
.w{max-width:480px;margin:0 auto;padding:16px}.c{background:#FFF;border:1px solid #E3E4E8;border-radius:14px;padding:20px 16px;margin:0 0 16px}
.s{margin:0 0 4px;font-size:15px;font-weight:700;color:#4B5563}h1{margin:0 0 6px;font-size:26px;line-height:1.25}
.m,.f{margin:0 0 12px;color:#4B5563;font-size:15px}
.sum{width:100%;border-collapse:collapse;margin:12px 0 4px}.sum th{width:34%;padding:8px 12px 8px 0;text-align:left;vertical-align:top;font-size:15px;color:#4B5563}
.sum td{padding:8px 0;font-weight:700}.sum tr+tr th,.sum tr+tr td{border-top:1px solid #E3E4E8}
.tag{display:inline-block;font-style:normal;font-size:14px;font-weight:700;padding:2px 10px;margin:0 8px;border-radius:999px;background:#EEF0F4;color:#374151}
.b{display:block;width:100%;min-height:64px;margin:0 0 12px;padding:14px 16px;border:2px solid #1F2025;border-radius:12px;background:#FFF;color:#1F2025;font:inherit;font-weight:700;text-align:center;text-decoration:none}
.p{background:#15803D;border-color:#15803D;color:#FFF}.d{border-color:#B91C1C;color:#B91C1C}.dp{background:#B91C1C;border-color:#B91C1C;color:#FFF}
.b svg,.blk svg,.call svg{vertical-align:middle;margin:0 10px 0 0}
.blk{display:block;text-align:center;min-height:48px;padding:12px 0;color:#0A55C4;font-weight:700}
.call{display:block;min-height:48px;padding:12px 0;color:#0A55C4;font-weight:700;text-decoration:none}
a:focus,button:focus,textarea:focus{outline:3px solid #0F6CF0;outline-offset:2px}
label{display:block;font-weight:700;margin:12px 0 6px}textarea{display:block;width:100%;min-height:120px;padding:12px;border:2px solid #6B6F76;border-radius:12px;font:inherit;color:#1F2025;background:#FFF}
.err{color:#B91C1C;font-weight:700}.safe{padding:12px;border-radius:12px;background:#FEF3C7;color:#78350F;font-size:15px}
.mk{width:64px;height:64px;border-radius:32px;padding:14px;margin:0 0 12px;background:#EEF0F4;color:#374151}.mk.ok{background:#E5F6EE;color:#166534}
.strip{margin:0 0 12px;padding:10px 12px;border-radius:12px;background:#FEF3C7;color:#78350F;font-size:15px;font-weight:700}
[dir=rtl] .b svg,[dir=rtl] .blk svg,[dir=rtl] .call svg{margin:0 0 0 10px}[dir=rtl] .sum th{text-align:right;padding:8px 0 8px 12px}</style></head>
<body><main class="w">
<p class="strip">Test only · not a real delivery</p>
<section class="c" aria-labelledby="h"><p class="s">Ali Gas</p><h1 id="h">Did you get your delivery?</h1>
<p class="m">Order AG-0142 · Wed 21 Oct, 4:12 pm</p>
<table class="sum"><tr><th scope="row">Delivered</th><td>2 × 11.8 kg</td></tr>
<tr><th scope="row">Taken back</th><td>1 × 11.8 kg<i class="tag">Empty</i></td></tr></table>
<p class="f">Not right? Tap Other problem.</p></section>
<form method="post" action="/c/{token}" accept-charset="utf-8"><input type="hidden" name="v" value="1">
<button class="b p" name="answer" value="YES"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false">…</svg>All received</button></form>
<a class="b" href="/c/{token}/partly"><svg …>…</svg>Partly received</a><a class="b d" href="/c/{token}/not-received"><svg …>…</svg>Not received</a>
<a class="blk" href="/c/{token}/other"><svg …>…</svg>Other problem</a>
<a class="call" href="tel:+923211234567"><svg …>…</svg>Call Ali Gas · 0321 1234567</a>
<p class="f">Answer by Sat 24 Oct, 4:12 pm.</p>
<p class="safe" role="note">Smell gas? Turn off the cylinder valve, open doors and windows, don't touch switches or flames, and call 1122.</p>
<p class="f">Sent by Smart Fleet for Ali Gas.</p></main></body></html>
```

**Accessibility (WCAG 2.1 AA)**
- `lang` and `dir` set; one h1; the summary as a table with row headers; real `<button>` and `<a>` elements.
- A visible focus outline; zoom is never locked; text at least 15 px.
- A state is never shown by colour alone (tags carry words). Icons are `aria-hidden`, so a screen reader (TalkBack) reads only each button's words.
- Labels are bound to their fields, and errors are announced. The thank-you page uses `aria-live="polite"`.
- Full-width blocks suit KaiOS D-pad navigation.

**Low-end budget**
- At most 12 KB of HTML (about 4 KB gzipped), with no JavaScript, cookies, fonts or image files. The favicon is a `data:` URL; the icons are inline SVG (about 2 KB at most per page), and the tick is the check icon in the green `.mk.ok` circle.
- Server time at most 150 ms at the 95th percentile.
- Usable within 3 seconds on 2G.
- **Test on:** Android Go Chrome, Android 5 WebView, Opera Mini (extreme mode), UC Browser, KaiOS 2.5, iPhone Safari, and TalkBack.
- **Dates** use `formatPkDateTime` (shared-utils): "Wed 21 Oct, 4:12 pm" for 2026-10-21T11:12Z, at a fixed UTC+5 offset with no ICU dependency. Snapshot tests use its output, never these examples.

## 7. Recording an answer (`ConfirmationsService.record`)
[b1208] The page's `record` finds the link (the primary hash, then a recipient's; §2), locks the row, checks the token is still the link's current one (a new link may have just replaced it: then "We can't find this link"), and calls **`recordAnswerTx`, the single writer of an answer**, which the text replies call too (§8). One transaction:
1. Look up the token by `sha256(token)`.
2. Lock it: `SELECT … FROM delivery_confirmations WHERE id = $id FOR UPDATE` (the confirmation row first, before any contact or alert row).
3. Re-check, under the lock, in the §4 state order: confirmations off, ANSWERED (the same answer is SAME_ANSWER: 303 to "Thank you", nothing written; another is 409), CANCELLED, EXPIRED or `now ≥ expires_at`. Otherwise answer as §4 says and write nothing. The page's note rule for OTHER applies here (a text reply needs no note), and a recipient must belong to this link.
   - [b1208 review] SRV-5: then the answering recipient is credited by the customer's numbers **now**, not by who the number was when the link went out: her current main number counts as her (MAIN), her second as SECOND, any other number as another person (OTHER). So a corrected number is relabelled: after the shop fixes her main number, an answer from the old one is "Confirmed by other person" and leaves a no-answer case for the office; a number first sent to as "Someone else" that is now hers counts as hers. The row keeps its id and tokens; the change is audited `confirmation.recipient_kind`. An old number nobody saved shows with its number only ("Confirmed by other person: 0300 1234567"). Steps 5 to 8 use this kind.
4. `UPDATE … SET response, comment, responded_at = now(), status = 'ANSWERED', answer_source, answered_recipient_id WHERE id = $id AND status = 'PENDING'`. [b1208] `answer_source` is `LINK` (the order's own link), `LINK_SMS` (a recipient's link from our text), `LINK_SHARED` (a recipient's link sent from a phone) or `SMS_REPLY` (§8); `answered_recipient_id` the recipient (NULL for `LINK`). A YES ("All received") keeps no comment.
5. Audit `confirmation.answer`: actor kind `CUSTOMER`, label `link:<orderShortCode>` (e.g. `link:AG-0142`; a text reply `sms:<orderShortCode>`, a test reply the office user), resourceType `Order`, resourceId the order id, distributorId the order's distributor, diff `{ response, no, source, by, simulated? }` (`by` the recipient's kind: MAIN, SECOND, OTHER or null). Never the note, a name or a number. No IP or user agent.
6. [b1208] An other person's answer is saved on them (`client_contacts.last_answer`, `last_answered_at`, `last_answer_order_id`), so the next picker shows it.
7. In the same transaction: if the response is in `confirmation.caseOnAnswers`, `alerts.raise({ alertType: 'CUSTOMER_PROBLEM', severity: PARTLY ? 'INFO' : 'WARNING', distributorId, resourceType: 'Order', resourceId: orderId, context: { orderId, orderShortCode, distributorId, answer, comment, answeredBy }, dedupeKey }, tx)`. `raise(…, tx)` uses the caller's transaction (alerts.service.ts:36 gains an optional `tx`). If it fails the answer rolls back and the customer gets the 500 page, so an answer that needs a case never ends without one. [b1208] `answeredBy { kind, name, phoneE164, source }` names who answered: the customer's name for MAIN, the person's for OTHER, none for SECOND or the order's own link.
8. [b1208] **The no-answer case closes by itself** when the answer is YES, from the customer's own numbers or the order's own link (`answeredBy.kind` MAIN, SECOND or null), by a source in `NO_ANSWER_AUTO_CLOSE_SOURCES` (`LINK`, `LINK_SMS`, `LINK_SHARED`, `SMS_REPLY`): RESOLVED with no user, the note "Closed by itself: the customer answered "All received".", `context.autoResolved { answer, source, at }`, and the audit `case.auto_resolve` (SYSTEM `confirm:customer-answered`). Another person's "All received" and every other answer leave it for the office (API_CONTRACT §9.7).

**No wallet call exists anywhere in this module.** A test asserts it.

As built: the page itself runs the §4 state order without a lock and validates the body only for a PENDING link; `record` then re-checks everything under the row lock above. Of two racing answers, the same answer gets 303 and another gets 409, and the loser's page is drawn from the link as it now is. The case's dedupe is Order + orderId + CUSTOMER_PROBLEM.

## 8. Messaging
The module is `apps/api/src/modules/messaging/` (@Global). The OTP `SmsService` stays as it is.
```ts
export type MessageChannel = 'SMS' | 'WHATSAPP';
export interface OutboundRequest {
  messageId: string;                       // outbound_messages.id = provider idempotency key
  channel: MessageChannel; toE164: string; // +923001234567
  templateKey: 'sms.deliveryConfirm.v1' | 'sms.deliveryConfirm.v2' /* [b1208] */; locale: 'en';
  params: Record<string, string>;          // shop, orderNo, link, phone; [b1208] given, ordered for a short delivery's v2 text
  text: string;                            // rendered and GSM-7 checked; WhatsApp adapters use templateKey + params instead
}
export type SendResult =
  | { kind: 'SENT'; providerMessageId: string }
  | { kind: 'SKIPPED'; reason: 'MOCK_PROVIDER' | 'NOT_A_TEST_PHONE' }
  | { kind: 'FAILED'; code: 'INVALID_NUMBER' | 'REJECTED' | 'TIMEOUT' | 'AUTH' | 'UNAVAILABLE' | 'UNKNOWN'; detail?: string };
export interface MessagingProvider {
  readonly name: string;                   // mock | [b1208] http | (later) whatsapp-cloud
  readonly delivers: boolean;              // [b1208] a text it accepts really reaches the phone (mock false, http true)
  readonly supportsReplies: boolean;       // [b1208] its texts can be answered through the inbound webhook (mock true; http with MESSAGING_SMS_TWO_WAY and a secret)
  supports(channel: MessageChannel): boolean;
  send(req: OutboundRequest): Promise<SendResult>;
  parseInbound?(req: { headers; body }): InboundSms | null;   // [b1208] a provider's own webhook body; the generic reader otherwise
}
```
- **`MockMessagingProvider`** is the Inc 2 default. It logs only `{to: maskPhone(toE164), templateKey, chars}`, **never the text or the link**. The current mock SMS logs the whole body (providers/mock-sms.provider.ts:27-34), so links must never go through it. [b1208] It takes replies (`supportsReplies`), played by the office's "Test text reply…" on test servers.
- **Choosing the provider:** a factory, like sms.module.ts:13-30, picks it from env `MESSAGING_PROVIDER` (`mock`, or [b1208] `http`). An unknown name refuses to boot.
- [b1208] **The `http` provider** is a generic SMS company configured entirely by env (§11; API_CONTRACT §11.5): one POST per text to `MESSAGING_HTTP_URL` with the headers of `MESSAGING_HTTP_HEADERS` and the body template `MESSAGING_HTTP_BODY` (`{{to}}`, `{{text}}`, `{{from}}`, `{{ref}}`; JSON by default, form-encoded after `form:`), `{{to}}` written per `MESSAGING_HTTP_TO_FORMAT`; 15 s to answer. 2xx is SENT (the id at `MESSAGING_HTTP_ID_PATH`); 401 and 403 FAILED `AUTH`, another 4xx `REJECTED`, 429 and 5xx `UNAVAILABLE`, no answer `TIMEOUT`. A failure's detail never holds the URL, the headers or the body. It is built and tested; the pilot runs the mock until the owner picks a company.
- [b1208] **Who sends what:**

  | Sender | How | Link | Text | Counted |
  |---|---|---|---|---|
  | The driver, at the door (`POST …/send`) | WhatsApp from his phone (`wa.me`), or a text the server sends | the recipient's WhatsApp link, or its text link | v1 on WhatsApp; v2 for a text while replies are offered, else v1 | yes: at most `confirmation.driverSendLimit` (5) accepted sends per order; a skipped text doesn't count, a failed one does |
  | The office (`POST …/send`, `…/new-link {send: 'SMS'}`, the deprecated `…/share`) | a text, WhatsApp Web, or a copied link | the recipient's text or WhatsApp link; Copy and share the order's own link; a new link's text the main number's text link | as the driver's | no count; a flood guard of 30 per office user per order per hour |
  | The system (`confirmation.autoSms`, off) | a text at the visit's finish | the main number's text link | v2 or v1 | never |
  | The shop | never (403) | — | — | — |

- [b1208] **`smsOk`** (whether "Text message" is offered for a recipient, `MessagingService.smsAvailable`): the provider sends SMS, and either it delivers (`delivers`) with test mode off or the number on the allowlist, or a simulation is allowed (the mock on a server that isn't production). On test servers the driver therefore sees "Text message"; the text is recorded and ends SKIPPED ("Text not sent · texts are off"), not counted. On production with the mock the button is hidden. A staff number is never `smsOk`.
- **Test mode** (`messaging.testMode`, default true) wraps the provider. Only numbers in `messaging.allowlist` are sent for real; everyone else is `SKIPPED` with `NOT_A_TEST_PHONE`. The test-mode check runs first, so with the pilot defaults (mock, test mode on, empty allowlist) every SMS row is `SKIPPED` with `NOT_A_TEST_PHONE`; `MOCK_PROVIDER` appears only for allowlisted numbers or with test mode off.
- **Sending:** the `QUEUED` row is written inside the transaction that sets the order DELIVERED (the stop finish, or the office manual delivery v2; [b1208] only while `confirmation.autoSms` is on), makes a new link with `send: 'SMS'`, or [b1208] makes a send (`POST …/send` with `channel: 'SMS'`). After commit, `MessagingService.sendQueued(id)` calls the provider once with 15 seconds to answer and updates the row to `SENT`, `SKIPPED` or `FAILED`: no answer is `TIMEOUT`, a thrown error `UNKNOWN` (detail only in the log).
  - There is **no queue, no sweeper and no automatic retry** for the pilot. A row still `QUEUED` 2 minutes after it was written (the process died) counts as not sent (reach `NOT_SENT`); [b1208] the driver or the office sends again.
- **The message log** (`outbound_messages`) has one row per SMS attempt and per app share:
  - a share is channel `SHARE_LINK`, provider `share-whatsapp`, `share-sms`, `share-sheet` or `share-copy`, status `SENT`, with `createdByUserId`; [b1208] a WhatsApp or Copy send is the same kind of row (`share-whatsapp`, `share-copy`), key `send:<orderId>:<Idempotency-Key>`;
  - `bodyRedacted` has the token replaced by `[link]`. As built it keeps the link's host and replaces only the token: `…Tap https://smartfleetpk.com/c/[link] Help: 03211234567`;
  - an SMS row's `provider` is the live provider's name even when test mode skips it, and `sent_at` is set only on `SENT`;
  - [b1208] every row carries `sent_by_role` (DRIVER, SUPER_ADMIN; DISTRIBUTOR on an old shop's shares; NULL for the system) and, for an addressed send, `recipient_id`. The apps read it as `ConfirmSendDto` (API_CONTRACT §11.6): channel, state (SENDING, SENT, NOT_SENT with its reason, FAILED with its code), who sent it (Driver, Office, Shop, System, with the name), to whom (the recipient's kind, name and number; none for Copy) and `oldLink` (sent with an earlier link version). Sends write no audit row: this log is their record.
- [b1208] **Replies:** `POST /api/v1/webhooks/messaging/<provider>/inbound` (a shared secret; API_CONTRACT §9.7, §11.5) receives the customers' texts; every one is kept in `inbound_messages` with its outcome: `RECORDED`, `SAME_ANSWER`, `ALREADY_ANSWERED`, `CLOSED` (expired or cancelled), `NO_MATCH`, `NOT_UNDERSTOOD`, `STAFF_NUMBER`, `REPLIES_OFF`, `CONFIRMATIONS_OFF`. A reply answers the newest text we sent to that number in the last 8 days (an order number in it picks that order), and only 1–4 or the four answer words count. Nothing is ever sent back. The office sees the texts of an order in its "Text replies (n)" list (UX_ADMIN §3.2).
- **Later**: a WhatsApp provider after Meta's written OK, and delivery reports (no route reads them; the inbound route above is for replies only).
- **Status words** (the Inc 2 office website, from `reach` and `lastMessage`; the shop card uses the §10 bodies). [b1208] No new screen reads these any more: the website's Customer answer section, the shop card (§10) and the driver's step word `lastSend` and `sends` themselves ("WhatsApp to Sana (+92 300 1234567) · by Kashif (driver) · 4:12 pm", "… · not sent: texts are off" on the website; UX_ADMIN §3.2, UX_MOBILE R5b). The API still sends `reach` and `lastMessage` for an older website tab and the 0.1.1 shop app, and the table stays their record:

  | Status | Words |
  |---|---|
  | SMS QUEUED, under 2 minutes | Sending text… |
  | SMS QUEUED, 2 minutes or more (lost) | Not sent |
  | SMS SENT | Text sent {time} |
  | SMS DELIVERED (later) | Text delivered {time} |
  | SMS SKIPPED | Not sent · text messages are off |
  | SMS FAILED | Text didn't send · {reason} |
  | Share (SHARE_LINK) | Shared {time} by {byName} ({via}) |

  No message yet also reads "Not sent". Once the link is closed: "Answered {time}" or "Expired".

  FAILED reasons:

  | Code | Reason |
  |---|---|
  | INVALID_NUMBER | the number looks wrong |
  | REJECTED | the SMS company refused it |
  | TIMEOUT | the SMS company did not answer |
  | AUTH | SMS account problem |
  | UNAVAILABLE | the SMS company is down |
  | UNKNOWN | something went wrong |

## 9. SMS text (English, GSM-7)
[b1208] Two templates. **v1** (one segment, below) is every WhatsApp send, copied link and share, and every text while replies aren't offered. **v2** (at most two segments, after the v1 rules) is every text the server sends while replies are offered (`confirmation.smsReplies.enabled` on, and a provider that takes replies, §8).

Template `sms.deliveryConfirm.v1`: `{shop}: Order {orderNo} delivered. Did you get it? Tap {link} Help: {phone}`

Example (125 characters): `Ali Gas: Order AG-0142 delivered. Did you get it? Tap https://smartfleetpk.com/c/3h7k9m2q4r6t8v0w1x5y7z9a2b Help: 03211234567`

| Part | Maximum |
|---|---|
| Fixed text | 47 |
| `shop` (business name made GSM-safe, at most 20; rule below) | 20 |
| `orderNo` (`ABCDEF-9999`; past 9999 up to `ABCDEF-99999`) | 11 (12) |
| link (host of 24 or fewer) | 61 |
| `phone` (`formatPkPhone(phone, 'compact')`, "03211234567") | 11 |
| **Worst case** | **150 of 160 (151 past 9999)** |

`renderSms()`:
- asserts the GSM-7 basic set and at most 160 characters;
- when too long, drops " Help: {phone}" first, then shortens the shop name;
- never puts punctuation straight after the link.

**GSM-safe shop name** (`smsShopName`): decompose accents and drop the marks; ’ ‘ → ', – — → -, … → ..., other spaces → space; remove “ ”; keep only A–Z, a–z, 0–9, space and `. , - & ' ( ) ! ? /`; collapse spaces, trim, cut to 20, trim. Nothing left (an Urdu-only name) → "Smart Fleet". The page itself shows the full business name.

The same text is used for app shares (WhatsApp, the SMS app, the share sheet, copy). [b1208] A WhatsApp send carries the recipient's WhatsApp link in it; a copied link and the share carry the order's own link.

**[b1208] Template `sms.deliveryConfirm.v2`** (the owner's numbered replies, change 5): at most **306 characters** (two concatenated GSM-7 segments of 153), the same GSM-7 basic set, the same shop-name rule and the same fallbacks (drop " Help: {phone}" first, then shorten the shop name; nothing straight after the link).
- **A complete delivery:** `{shop}: Order {orderNo} delivered. Did you get it? Reply 1 All received, 2 Partly received, 3 Not received, 4 Other problem. Or tap {link} Help: {phone}`
- **A short delivery** (fewer given than ordered, from the snapshot): `{shop}: Order {orderNo}: {given} of {ordered} cylinders delivered. Did you get them? Reply 1 All received, …`, with `params.given` and `params.ordered` (only then). The reply line is built from the page's own answer labels, so the text, the page and the reply reader can't drift.
- **"All received" means everything that was delivered**: the page and the short text both say what was delivered, so a customer who agreed to take 2 of 3 answers 1, not 2.

| Part | Maximum |
|---|---|
| Fixed text (complete / short, with one-digit counts) | 124 / 144 |
| `shop` | 20 |
| `orderNo` | 11 (12 past 9999) |
| `{given} of {ordered}` beyond one digit each (short form only) | +4 (three digits each; an order holds at most 100 cylinders) |
| link (host of 24 or fewer) | 61 |
| `phone` | 11 |
| **Worst case** | **228 of 306 (complete); 252 of 306 (short)** |

Examples: `Ali Gas: Order AG-0142 delivered. Did you get it? Reply 1 All received, 2 Partly received, 3 Not received, 4 Other problem. Or tap https://smartfleetpk.com/c/3h7k9m2q4r6t8v0w1x5y7z9a2b Help: 03211234567` (202 characters); after a short delivery `Ali Gas: Order AG-0142: 2 of 3 cylinders delivered. Did you get them? Reply 1 All received, 2 Partly received, 3 Not received, 4 Other problem. Or tap https://smartfleetpk.com/c/3h7k9m2q4r6t8v0w1x5y7z9a2b Help: 03211234567` (222). A send whose text can't fit (a link host far longer than the pilot's) answers 503 and writes nothing; the automatic and new-link texts then queue nothing.

## 10. The confirmation API and the apps (the shop watches, the driver sends, the office resends)
[b1208] Rewritten for the owner's batch of 2026-12-08 (API_CONTRACT §9.7 is the source for routes, checks and codes). Who may call what: the owning shop reads only; the trip's driver reads at any time and sends, picks a recipient and finishes without an answer while his trip is open; the office does everything but "Finish without answer"; any other driver, like another shop, gets 404.
```ts
ConfirmationView = { orderId; orderShortCode; status: 'PENDING' | 'ANSWERED' | 'EXPIRED' | 'CANCELLED';
  response: 'YES' | 'PARTLY' | 'NO' | 'OTHER' | null; comment: string | null /* null for the driver */; respondedAt: string | null; expiresAt: string;
  reach: 'NOT_SENT' | 'SMS_SENDING' | 'SMS_SENT' | 'SMS_FAILED' | 'SHARED';  // newest row of the current link version: none, SKIPPED or QUEUED ≥ 2 min → NOT_SENT; QUEUED < 2 min → SMS_SENDING; SENT/DELIVERED → SMS_SENT; FAILED → SMS_FAILED; share → SHARED
  lastMessage: { channel; status; errorCode; at; byName: string | null; via: string | null } | null;  // newest row of the current link version; null right after a new link
  customer: { name; phoneDisplay; phoneValid: boolean };
  delivered: { size; count; ordered? }[]; takenBack: { size; state; count; unlabelled }[];
  caseOpen: boolean /* an open customer problem or "Not confirmed" case */;
  allowedActions: ('SEND' | 'NO_ANSWER' | 'NEW_LINK' | 'SHARE' | 'TEST_REPLY')[];
  // [b1208]
  driverSends: { used; limit };                                    // every caller
  noAnswer: { at; source: 'DRIVER' | 'TRIP_FINISHED' | 'LINK_EXPIRED'; byName: string | null } | null;
  lastSend: ConfirmSendDto | null;                                 // the newest send of any link version
  sends: ConfirmSendDto[] | null;                                  // the office's newest 20; null for the others
  recipientOptions: ConfirmationRecipientOption[];                 // the "Send to" picker; [] for the shop
  defaultRecipientKey: string | null;                              // null for the shop
  answeredBy: { kind: 'MAIN' | 'SECOND' | 'OTHER' | null; name; phoneE164; source: 'LINK' | 'LINK_SMS' | 'LINK_SHARED' | 'SMS_REPLY' } | null;
  replies: ConfirmationReplyDto[] | null }                         // the texts received, the office's newest 20; null for the others
```
As built (API_CONTRACT §9.12): `customer` describes the link's target. `phoneValid` means the link has a mobile number (`phone_e164`); `phoneDisplay` is that number in local style, or, when it is NULL, the customer's stored number as stored. A PENDING link past its `expiresAt` reads EXPIRED before the job stores it. `lastMessage.byName` is also set for an SMS a user asked for with new-link `{ send: 'SMS' }`. The order answers carry the short form `confirmation: { status, response, caseOpen, noAnswer [b1208], byOther [b1208] } | null` for the shop and the office, never for a driver. [b1208] `confirmationNeedsNewLink` is never sent any more: every send resolves the main number from the customer's current phone, so a number the shop fixes is used by the next send.
- **`GET /orders/:id/confirmation`**: `ConfirmationView`. Checks in order: setting off 403 `FEATURE_DISABLED` (`X-Feature-Disabled: confirmations`) for every caller; another shop's order or another driver's 404; not DELIVERED 409 `CONFIRM_NOT_READY`; no confirmation row (delivered while off, no back-fill) 404 `NOT_FOUND`. The writes run these first.
- **[b1208] `allowedActions`:** the shop `[]`; the office `SEND` and `SHARE` while PENDING, `NEW_LINK` while PENDING or EXPIRED without an answer, `TEST_REPLY` on a test server with the mock; the trip's driver `SEND` while PENDING with his trip open and sends left, `NO_ANSWER` while PENDING or EXPIRED, his trip open and no no-answer mark.
- **[b1208] `POST /orders/:id/confirmation/send`** `{ channel: 'WHATSAPP' | 'SMS' | 'COPY', recipient? }` (the driver: WhatsApp or SMS, at most `confirmation.driverSendLimit`; the office: any, no count; the shop 403), **`POST …/no-answer`** (the driver's "Finish without answer"), **`POST …/recipients`** (the "Someone else" sheet's check and save): API_CONTRACT §9.7.
- **`POST /orders/:id/confirmation/share`** `{ via: 'WHATSAPP' | 'SMS' | 'SHARE_SHEET' | 'COPY' }` returns `{ url, message, whatsappUrl, smsUrl, expiresAt }`. [b1208] **Office only and deprecated** (kept for an open older website; the new website copies the link through `send` with COPY): the order's own link, no rotation; a share row with `sent_by_role`; the office's flood guard instead of Inc 2's 20 shares an hour. `whatsappUrl` (`https://wa.me/923001234567?text=…`) and `smsUrl` (`sms:+923001234567?body=…`) are null when the phone is invalid. `Cache-Control: no-store`. Key `share:<orderId>:<Idempotency-Key>` (a new UUID when none is sent): a repeat returns 200 with the same body and `Idempotent-Replay: true`, writing nothing (409 `IDEMPOTENCY_CONFLICT` when `via` differs). After the common checks: the replay; `CONFIRM_CLOSED` once answered, expired or cancelled.
- **`POST /orders/:id/confirmation/new-link`** `{ send?: 'SMS' }` ([b1208] office only)
  - After the common checks, in order: the Idempotency-Key of the last rotation → 200 current view with `Idempotent-Replay: true`, nothing done; answered or cancelled → 409 `CONFIRM_CLOSED`; `send: 'SMS'` with an invalid current customer phone → 400 `CLIENT_PHONE_INVALID`, before any change.
  - One transaction: lock the row `FOR UPDATE` and re-check; `tokenVersion += 1`, new `tokenHash`, every recipient's tokens derived again, `phoneE164` refreshed from the customer's current phone (NULL if it isn't a mobile), `lastNewLinkKey` = the key (NULL without one, so every keyless call rotates); [b1208] an unanswered link that has expired is reopened (PENDING, `expiresAt = now + linkTtlHours`); with `send: 'SMS'` a QUEUED text `confirm:<orderId>:v<n>:sms` to the main number's text link, counted by the office's flood guard, sent after commit. An open link's `expiresAt` doesn't change.
  - Returns `ConfirmationView`. Audit `confirmation.new_link` (resourceType `Order`; `{tokenVersion, send, no, reopened, expiresAt}`).
- **Order lists** (`GET /orders?tab`, `GET /orders/board`) add `confirmation: { status, response, caseOpen, noAnswer, byOther } | null` in one query.

**[b1208] The shop app card is view-only** (U-30; as built by the shop-app lane and its check, 2026-12-09: `apps/mobile/src/screens/distributor/confirm/CustomerAnswer.tsx` renders the pure `cardModel(view, client)` of `confirm/cardModel.ts`, with `answeredBy.ts` and `AnsweredByLine.tsx`; UX_MOBILE S14). It is shown in the order detail when `features.confirmations` is on and the order's `confirmation` is not null, under the status block, and refetches every 20 seconds while PENDING and the screen is focused. It has **no send button, no footer button and no sheet**: the driver and the office send. Its lines, in this order:
1. the answer chip (`deriveAnswerChip`: the answer, "Not confirmed", "Waiting for customer", "No answer"; a cancelled link shows only the grey "Not needed") and, once answered, the answer's time;
2. who answered, from `answeredBy`: "Customer's number · 0300 1234567", "Second number · 0321 7654321" (both grey) or, in amber, "Confirmed by other person: Ali, 0301 2345678" ([b1208 review] "Confirmed by other person: 0300 1234567" for another person nobody saved, such as the customer's old number); under it the muted caption of how the answer came: "WhatsApp link", "Text link" or "By text reply", and nothing for the order's own link. The WhatsApp caption is how the shop can tell an answer that passed through the driver's phone (§12);
3. the customer's comment in quotes;
4. while not answered, the last send of any link version, also on an expired link: "WhatsApp to Sana · 4:12 pm", "Text to Sana · 4:12 pm", "Text to Sana's second number · 4:12 pm", "Text to Ali · other person not sent · texts are off" (a skipped text), "Text to Sana not sent" (a text queued and lost), "Text to Sana didn't send · the number looks wrong" (a failed one, with the §8 reason), "Sending text to Sana…", "Office copied the link · 4:20 pm" or "Shared · 4:20 pm" (an old shop build's share); a send logged before the batch names its number. With nothing sent, "Not sent yet" while the link is open;
5. the no-answer line, also after the customer answered later (it records how the step closed, and the problem row still says it): "Kashif finished without an answer" ("Finished without an answer" when the name is unknown), "No answer when the trip ended" or "No answer, link expired";
6. "The office will look into it." while `caseOpen`;
7. the caption "Link open until {{time}}" while PENDING;
8. while the link is open and the customer's main number isn't a mobile (`normalizePkPhone` of the order's customer phone is null): "Customer's number looks wrong." with a tap row **Fix it** (pencil, brand words, chevron), which opens Edit customer (S15b) for that customer: navigation only, never a send. The next send then uses the fixed number.

The card never shows money; the order's delivery cost line stays as it was when the order was placed. A load error reads "Couldn't load the customer answer." with Try again. The old card's Send link sheet, "Fix number", "Make a new link" and their copy are gone (DECISIONS "Superseded"); `shareConfirmation` and `makeNewConfirmationLink` are deleted from the shop's API calls, and the shop's `confirm/*` holds no share, send or new-link call (TEST_CASES MSG-017, CNF-044).

**The office:** the order drawer's "Customer answer" section shows the chip, who answered and how, the comment, the no-answer line, the last send with "Driver sent n of 5", and its buttons: **Resend link…** while the link is open (text, WhatsApp or copy, to the main number, the second number, a saved person or someone else), **Make a new link…** while it is open or expired without an answer (the main button on an expired link: it reopens it), **Test text reply…** on test servers; then the folding lists "Sends (n)" and "Text replies (n)", each hidden while empty. Customer problems lists every kind (UX_ADMIN §3.2–§3.3).

**The driver:** after "Finish visit" the app opens **Customer's OK** ("Ask {{name}} to confirm"): pick who gets the link (Send to), send it on WhatsApp or by text, see "n of 5 sent", wait for the answer (it polls every 5 seconds and buzzes when it comes), or tap "Finish without answer". Once he can't send any more on an open link (every send used, or his trip closed), the step says "No sends left. The office can send it.". The Visit's Done phase and the Trip rows show the answer chip from the stop's `confirm` (UX_MOBILE R5b).

## 11. Settings and env
| Key | Default |
|---|---|
| `confirmation.enabled` | false (owner to confirm) |
| `confirmation.linkTtlHours` | 72 |
| `confirmation.caseOnAnswers` | [NO, OTHER] |
| `confirmation.driverSendLimit` [b1208] | 5 (1–20): the driver's sends per order |
| `confirmation.autoSms` [b1208] | false: no automatic text at delivery |
| `confirmation.smsReplies.enabled` [b1208] | true: texts offer "Reply 1 … 4" when the provider takes replies |
| `confirmation.noAnswerAtTripEnd` [b1208] | false (owner question Q1): only "Finish without answer" opens a no-answer problem |
| `messaging.testMode` | true |
| `messaging.allowlist` | [] |
| `support.phone` | set by the CLI or setup, before `confirmation.enabled` is switched on (the not-found page shows it) |

Env: `PUBLIC_LINK_BASE_URL` (https in production), `CONFIRM_LINK_SECRET` (at least 32 characters), `MESSAGING_PROVIDER` (`mock`, or [b1208] `http`), and `APP_ENV`. [b1208] For a real SMS company (`MESSAGING_PROVIDER=http`): `MESSAGING_HTTP_URL` (https), `MESSAGING_HTTP_HEADERS` (a JSON object, for example the company's API key header), `MESSAGING_HTTP_BODY` (the body template; it must hold `{{to}}` and `{{text}}`), `MESSAGING_HTTP_TO_FORMAT` (`intl` by default, `e164` or `local`), `MESSAGING_HTTP_ID_PATH` (default `id`) and `MESSAGING_SMS_SENDER`; for text replies `MESSAGING_SMS_TWO_WAY=true` and `MESSAGING_INBOUND_SECRET` (at least 32 characters; required with two-way; unset, the reply webhook answers 404). The boot guards check them (API_CONTRACT §3.7), and the env templates carry them commented out. Turn `messaging.testMode` off only when a real company is connected.

Error codes are in API_CONTRACT §2.3, under "Customer confirmation and cases".

## 12. Security and privacy
- **The token** has 130 bits and is derived with a server secret. Only its hash is stored. It is redacted in Caddy, the global filter, Sentry, the mock provider and the message log. [b1208] The same holds for every recipient's two tokens; their hashes are also stripped from every response (`smsTokenHash`, `shareTokenHash`).
- **The page** shows no customer name, address, price or cylinder numbers, labels or serials. Link previews show only the title and description.
- [launch C-S7] **The privacy line:** every page ends with one sentence, "Smart Fleet uses your name, phone number and address only to deliver your gas and keep a record of the delivery.", then "Questions? Smart Fleet office:" and the office phone (`support.phone`) as a tap-to-call link when it is set. It comes after the gas safety note and the "Sent by" line (templates.ts `privacyNote`). The wording is a plain notice, not legal advice: the owner approves it.
- **Forms** are same-origin POSTs with no cookies. The CSP sets `form-action 'self'` and `frame-ancestors 'none'`.
- **Abuse is low value**, because an answer moves no money: at worst it opens or closes a case.
  - [b1208] The driver sends the link at the door (capped at `confirmation.driverSendLimit`, and only while his trip is open); the office resends; the shop never sends. Every send is logged with who sent it and to whom.
  - Only a super admin closes cases by hand, and every close is audited; the only automatic close is the customer's own "All received" on a no-answer case, also audited (`case.auto_resolve`).
- [b1208] **The staff block:** a number that belongs to any login that isn't a customer (any status) never gets a link and is never saved as a person: a send, a pick or a second number with it is refused (409 `CLIENT_PHONE_IS_STAFF`), the main number included, and a text reply from it is kept as `STAFF_NUMBER` and not applied.
- [b1208] **Text links never sit on a phone but the customer's:** a recipient's text (SMS-class) link goes only inside a text the server sends to that number; no route returns it. The office's Copy and the deprecated share give the order's own link.
- [b1208] **The WhatsApp limit, in plain words** (owner question 2026-12-09 Q2): a WhatsApp link goes out from the driver's own phone, so a driver could open it and tap "All received" himself, and the staff block can't stop that. Text links and text replies go straight to the customer's own SIM, so the driver can't do this with them. Every answered-by line names the channel, on the shop's card ("WhatsApp link", "Text link", "By text reply") and in the office's Customer answer section ("· WhatsApp link", "· text link", "· text reply"); the office's Customer problems name it too for an answer that came after a "Not confirmed" problem opened ("… · Answered later: Not received · WhatsApp link"), so anyone can tell. As built, a WhatsApp "All received" closes a "Not confirmed" problem by itself, following the owner's words; if the owner wants it to wait for the office, that is a one-line change (`NO_ANSWER_AUTO_CLOSE_SOURCES`), with no migration and no app change. [b1208 review] OWN-2: on live the mock SMS company hides "Text message", so every driver send is WhatsApp; the office's WhatsApp sends carry the same WhatsApp link (making WhatsApp answers wait holds those back too); and the order's own link (the office's "Copy link", links shared before this release) also closes the problem by itself.
- [b1208] **The reply webhook** answers 404 until a secret is set, checks the shared secret in constant time (Bearer, Basic or `X-Webhook-Secret`), locks out an IP after 20 wrong secrets in 10 minutes, and logs only the message id and the outcome: never a number, a text, a token or the secret. Caddy deletes `X-Webhook-Secret` from its access log and Sentry drops the header. On production with the mock it stays 404, and the office's test reply is refused there.
- **Retention:** `outbound_messages` are kept for 12 months. No IP address or user agent is stored for answers. (As built, no retention job deletes older rows yet; it belongs to the housekeeping job, before the pilot's first year ends.)

## 13. Tests (added to the Inc 2 suite)
**Unit**
- Token: derivation is stable for the same `(id, version)`; normalising `I`, `L`, `O` and upper case; 26-character format checks; no collisions in 100,000.
- `renderSms`: at most 160 characters across the worst-case matrix, GSM-7 only, the fallbacks work, nothing straight after the link.
- HTML: escaping; a snapshot per state; the token appears only in `href` and `action`; no `<script>`, no image file and no `xmlns` (the icons are inline SVG); every page under 12 KB; no page contains a cylinder number (pattern `[A-Z][A-Z0-9]{1,5}-C[0-9]{4,}`), [b1208] a label or a serial.
- [b1208] `renderSms` v2: the owner's exact words, GSM-7, at most 306 characters, the short form's count (MSG-024); reading a reply: digits, words, notes, order numbers, Urdu and Arabic digits (MSG-028); the `http` provider sends, times out and fails safely (MSG-033); the answer chip for every status × `noAnswer` × `caseOpen` (CAS-017).

**Integration** (real Postgres)
- Issuing twice for one order gives one row.
- GET, HEAD and bot user agents never record an answer.
- The same POST twice records once (the repeat gets 303 to "Thank you"); a different second answer gets 409; two different answers in parallel leave one winner.
- Each state page returns its HTTP code.
- A `NO` answer opens exactly one case; a `YES` opens none.
- **No answer, share or expiry job writes `ledger_entries` or changes `distributors.advance_balance_paisa`.**
- [b1208] Only the trip's driver (while his trip is open) and the office send; the shop gets 403 and another driver 404; the driver's view has no comment, send log or replies (MSG-035 to MSG-039).
- [b1208] The driver's limit: at most 5 accepted sends across channels, a retry never counting twice; a skipped text doesn't count, a failed one does (MSG-036, MSG-037).
- [b1208] "Finish without answer" opens one "Not confirmed" case; only the customer's own "All received" closes it by itself; with `confirmation.noAnswerAtTripEnd` off, "Finish trip" opens none, and on, one per unanswered delivery (CAS-017 to CAS-019).
- [b1208] Recipients: the options, the 10-person cap, the staff block on every kind, each recipient's links recording who answered, no answer ever carrying a text link, an old link still answering, a new link re-making every recipient's links (CNF-051 to CNF-058); the page's "2 of 3 × 11.8 kg" (CNF-059).
- [b1208] Text replies: the webhook's guards, replies recorded once, the newest-text match, unusable replies kept, a reply racing a link answer, the office-only test reply, no number, text or token in the logs (MSG-025 to MSG-032, MSG-034).
- Test mode calls the provider only for allowlisted phones.
- Redaction: no `/c/[0-9a-z]{26}` in logs, filter bodies, Sentry events or `bodyRedacted`.
- `/c/:token` works and `/api/v1/c/:token` returns 404.

**End to end on staging** ([b1208] the driver sends)
1. Finish a stop; the driver app opens "Customer's OK".
2. The shop card shows "Waiting for customer" and "Not sent yet".
3. The driver sends the link on WhatsApp ("1 of 5 sent").
4. Open the page: at most 12 KB, no extra requests.
5. Tap All received.
6. The card and the driver's step show "Customer: all received", with "WhatsApp link" under who answered, and the wallet is unchanged.

## 14. Build order and effort
1. Migration (DATA_MODEL §4).
2. Messaging module (interface, mock, test mode, log).
3. ConfirmationsService (issue, view, share, new link, record, expiry job).
4. Public page (controller, renderer, filter, headers, limits, prefix exclude, trust proxy, Caddy and Sentry redaction).
5. Shop app card.
6. Office drawer and problems page.
7. Settings.

Effort is about **6–8 person-days** (backend 4–5, mobile 1–1.5, web 1–1.5).
