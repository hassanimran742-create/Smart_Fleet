# Admin web UX (super admin, "the office")

- **Users:** the two named SUPER_ADMIN logins (the owner and one operations person), on a laptop and sometimes a tablet.
- **Stack:** `apps/admin-web` (React 18, Vite, TanStack Query, Zustand).
- **Routes and payloads** come from API_CONTRACT.md. This doc owns screens, states, copy and the web design system.
- **UX_PRINCIPLES.md** (the rulebook) wins on look, layout, choice of control, copy and screen states; this doc wins on behaviour, money and safety. The simple-UX pass of 2026-10-23 applied it to every Inc 1 screen (§1.3–§2), and §3–§4 are designed to it.

**Rules on every screen**
- At most one primary action.
- Plain words. Never `PENDING`, `PAID_VIA_LEDGER`, `SCAN_OUT` or a UUID.
- Money as "Rs 3,450". A confirm step before an irreversible money action.
- Loading, empty, error and success states. A failure always shows with a retry.
- WCAG AA contrast. Laptop first, still usable on a tablet.
- **No "on hold" anywhere:** the cost is taken when the order is placed (DECISIONS ADR-06).

---

## 0. Audit: what the code does today (pilot/happy-path)
| # | Finding | Evidence | Fix here |
|---|---|---|---|
| A1 | Navigation is a Zustand variable with no URLs. A refresh lands on Dashboard, and `@tanstack/react-router` is installed but never imported. | store/route.ts:31-35; App.tsx:37-59; package.json:18 | TanStack Router (§1.2) |
| A2 | A flat 19-item sidebar titled "LPG Management". Only Alerts has a badge. | components/Sidebar.tsx:13-33,47,51 | Grouped navigation with badges (§1.3) |
| A3 | No design system: 432 inline style objects and 20 tokens. The Modal has no focus trap, Esc key or aria. | styles.css:1-25; components/Modal.tsx:11-39 | `src/ui` (§1.4–1.5) |
| A4 | 22 `alert`/`confirm`/`prompt` calls. The cancel reason comes from `prompt()`, and an empty reason fails silently. | PaymentsScreen.tsx:46,103,111; CurrentOrdersScreen.tsx:62-66,159-166 | ConfirmDialog with a reason, plus Toast |
| A5 | Raw enums in 14 places, 18 UUID slices used as IDs, and a driver column showing a UUID | CurrentOrdersScreen.tsx:132-136; PaymentsScreen.tsx:95 | StatusChip and short numbers |
| A6 | Money shown four ways, with float maths | PaymentsScreen.tsx:26; DistributorsScreen.tsx:260; PreviousOrdersScreen.tsx:72,82 | One `formatRs` |
| A7 | Chip contrast fails AA (warning 1.93:1, success 2.77:1); input borders measure 1.27:1 | styles.css:13-17,140-150,240-244 | New tone tokens (§1.4) |
| A8 | No loading or error states: `data ?? []` makes a failed call look empty; many mutations have no `onError` | PaymentsScreen.tsx:49; DistributorsScreen.tsx:100-107 | The screen-state contract (§1.9) |
| A9 | One-click top-up approval with no bank reference; DISPATCHER can approve | PaymentsScreen.tsx:97-115; payments.controller.ts:51-59 | Review drawer (§2.2) |
| A10 | Pricing is a 13-line placeholder | PricingScreen.tsx:1-13 | Delivery price grid (§2.3) |
| A11 | Assign still offers Auto-dispatch, and the store picker defaults to the oldest store in the system | CurrentOrdersScreen.tsx:83-96,153-156,210-216; orders.service.ts:233-244 | Starts at the distributor's store (§2.5) |
| A12 | The unrouted DeliveryOrdersScreen can still set DELIVERED | DeliveryOrdersScreen.tsx:59-66 | Delete it |
| A13 | The distributor form copies another distributor's phone, CNIC and email from a name suggestion; the store is optional and made elsewhere | DistributorsScreen.tsx:38-40,161-183,234 | One "Add distributor" drawer with its store |
| A14 | The dashboard counts in the browser from a 200-row list, with developer copy ("Run npm run seed:demo") | DashboardScreen.tsx:17-33,83 | `GET /admin/summary` |
| A15 | Login: a prefilled phone, wrong OTP copy, any role allowed, no token refresh, and the idle alert says 10 minutes while the timer is 30 | LoginScreen.tsx:6,107-109; api/client.ts:19-27; useIdleLogout.ts:25 | §2.10 |
| A16 | No i18n | none | i18next keys (§1.6) |
| A17 | 40 emoji icons; lucide-react installed but unused | DriversScreen.tsx; package.json:21 | lucide icons with text |
| A18 | Expenses: a hard-coded enum list, float maths, "Rs.", only the top 3 categories shown, delete by emoji plus `window.confirm` | ExpensesScreen.tsx:6,66,136,142,210-211 | Expenses page (§2.7) |

---

## 1. Foundations (built by the foundation lane; every later screen reuses them)

### 1.1 Folder layout and migration
```
apps/admin-web/src/
  main.tsx            QueryClient + I18nextProvider + RouterProvider + ToastProvider + ConfirmProvider
  app/router.tsx      TanStack Router tree, code-based (no codegen); every Inc 1 route is registered by the foundation
  app/AppShell.tsx    NavSidebar + TopBar + EnvBadge + <Outlet/>
  app/nav.ts          [{ group, id, to, icon, labelKey, module?, badgeKey? }]
  app/RequireStaff.tsx  role gate
  ui/                 tokens.css, base.css and the components in §1.5
  i18n/               index.ts, types.d.ts, format.ts, en/<namespace>.ts
  api/                client.ts, errors.ts, keys.ts, useApiMutation.ts
  features/<area>/    Page + Drawer + Dialogs + api.ts (query hooks) + status.ts
  legacy/             old screens, mounted unchanged inside the new shell
```
- **The foundation** creates the shell, the router with all routes, `ui/`, `i18n/`, `api/`, and a stub page for each feature, so the lanes never edit shared files.
- **Feature ownership:**

  | Lane | Folders |
  |---|---|
  | admin-web-money | `features/{topups, wallets, prices, settings, activity}` |
  | admin-web-ops | `features/{today, orders, distributors, auth}` and `legacy/**` |
  | expenses | `features/expenses` |

  Each lane owns its `i18n/en/<namespace>.ts` files.
- **Old screens** move with `git mv` into `legacy/` and are mounted unchanged. Inc 1 deletes screens/DeliveryOrdersScreen.tsx and screens/PricingScreen.tsx.
- `components/Modal.tsx` keeps exporting `Modal` and `confirmDialog` as shims over the new components until no legacy screen imports them.
- No Storybook.

### 1.2 Routing (TanStack Router 1.170.x, already installed)
Drawers are child routes: a link opens the exact record, a refresh keeps it open, and Back closes it. Tabs and filters are search params checked with `validateSearch`.

| Route | Screen | Inc |
|---|---|---|
| `/` → `/today` | Today | 1 |
| `/orders?tab=&q=&distributor=` and `/orders/$orderId` | Orders board and order drawer | 1 (+2) |
| `/topups?tab=&q=` and `/topups/$paymentId` | Top-ups and the review drawer | 1 |
| `/wallets` and `/wallets/$distributorId` | Wallets list and wallet page | 1 |
| `/prices/$distributorId` and `/prices/$distributorId/$zoneId` | Delivery prices and price drawer (`/prices` redirects to the first distributor) | 1 |
| `/distributors`, `/distributors/new`, `/distributors/$id` | Distributors | 1 |
| `/expenses?tab=expenses\|fuel-logs&from&to&type&van&driver` and `/expenses/types` | Expenses and types drawer | 1 |
| `/settings?section=`, `/activity` | Settings (sections `money`, `orders`, `modules` shown as Features, `support`, `account`, `versions` shown as Tech team; `?section=refills` opens Orders and delivery) and the Activity log | 1 |
| `/refills`, `/stations` | Refills and Refill stations: the legacy screens with the 2026-10-23 light pass (§2.11) | 1 → rebuilt in 3 |
| `/drivers`, `/vans`, `/zones`, `/live`, `/alerts`, `/profile` | Legacy screens inside the shell | 1 |
| `/cylinders?tab=stock\|add\|stickers\|makers` | Cylinders & labels: In stores (the legacy stock screen) · Add cylinders · Stickers · Makers (§6.1); the old `?tab=labels` opens Stickers | 1 → b1208 |
| `/reports` | Legacy reports screen: not in the navigation, reachable only by its address | 1 |
| `/problems` | Customer problems (cases; [b1208] every kind) | 2 |
| `/cylinders/find/$number` (`AG-C0042` or the QR value; [b1208] also a label `FAS 240225` or a bare serial) | Cylinder drawer | 2 |
| `/day-end`, `/day-end/$dayEndId` | Day-end approvals | 3 |

A switched-off module's route shows EmptyState "{{module}} is switched off" / "Turn it on in Settings." with the action "Open settings" (`/settings?section=modules`). Any unknown path shows the not-found page, with no page header: "We couldn't find this page" / "The link may be old or mistyped." with "Go to Today". After signing in, the website returns to the address that was open.

### 1.3 Shell and navigation
Rebuilt to UX_PRINCIPLES on 2026-10-23 (the website spec §1.1, with the lead's DECIDED answers). **The labels always show:** the sidebar is 232 px from 1280 px and the same labelled sidebar at 200 px from 1024 to 1279 px. The 64 px icon rail and its hover tooltips are retired.

**Groups** (lucide icons, with i18n labels):
- **Today** (badge: top-ups to check + orders needing a driver, plus open customer problems from Inc 2). The lead **kept** this badge on 2026-10-23 (people know unread badges from WhatsApp); it is the same number as the browser tab's "(n)".
- **Work:** Orders (badge: orders needing a driver), Top-ups (badge: to check), Refills, Alerts (badge: new); then Customer problems (Inc 2, MessageSquareWarning, badge: open problems) and Day-end (Inc 3, FileSpreadsheet, badge).
- **Money:** Wallets, Delivery prices, **Expenses**.
- **Setup** (the website never says "shop" in its own labels; "Shops and fleet" was dropped): Distributors, Drivers, Vans, Cylinders & labels, Refill stations, Zones, Live map, plus a feature's item while its switch is on. Its heading is a toggle (`aria-expanded`): open by default on windows at least 860 px tall and closed below that, the person's choice remembered in `localStorage`, and always open on a page inside it. With Setup closed, the whole menu fits a 768 px laptop screen with no scrolling.
- **Pinned** above the account row: Settings, Activity log.
- **Footer:** one account row (an icon, the name and a chevron; a fixed-width skeleton while the name loads) that opens My profile and Sign out.

The System group is gone, and so are the top-right user menu and the footer block "Owner / Super admin / My profile / Sign out". The nav list scrolls inside the sidebar (UXQ-017), with a 24 px fade made from `--nav-bg` at its bottom edge while more is below. A menu link reopens the last tab and filters used (`sessionStorage`), except that the queue pages (Top-ups, Orders) open on their work tab whenever it has items.

**Removed from navigation:**
- Stores (each store lives under its distributor)
- Inventory roll plan (transfers)
- Fuel & km (folded into Expenses as a tab)
- Reports (the API stays; the legacy page is reachable only by its address, `/reports`)
- Accessories
- The Pricing placeholder

**Top bar and title**
- From 1024 px there is **no top bar and no breadcrumb**; a sub-page shows a back link in its page header ("← Wallets", "← Distributors", from the route's parent). Below 1024 px the 56 px top bar holds the menu button, the page title and the account menu. Find cylinder (Inc 2) is a search box at the top of the sidebar.
- The environment strip uses the build setting, else the server's environment remembered from an earlier visit. It keeps its 32 px while loading, so the page doesn't jump, and it stays when the server is down (§2.10).
- The browser tab title carries the waiting count, the same number as the Today badge (top-ups to check + orders needing a driver, plus open customer problems from Inc 2; missing prices and distributors waiting to start are Today cards only, so the count reaches 0 when nothing waits): "(5) Top-ups · Smart Fleet Office".
- The product name is **"Smart Fleet Office"** (index.html:7, Sidebar.tsx:51).

**Layout by width**
| Width | Navigation | Content | Drawers | Tables |
|---|---|---|---|---|
| ≥1280 | Sidebar 232 px with labels | Padding 24/32, max width 1360 | Side panel 480 px (wide 640) | All columns |
| 1024–1279 | Sidebar 200 px with labels (no icon rail, no tooltips) | Padding 20/24 | Side panel | Hide priority-3 columns |
| 768–1023 | The menu button in the 56 px top bar opens a 280 px overlay | Padding 16 | Full-screen sheet | Hide priority 2 and 3 (they are always in the drawer); a sticky first column |
| <768 | As tablet | Single column | Full screen | The page itself never scrolls sideways |

**Touch sizes:** on `(pointer: coarse)`, controls are 48 px and rows 56 px. On a fine pointer, controls are 40 px and rows 48 px.

### 1.4 Tokens (`src/ui/tokens.css`; replaces styles.css:1-25)
```css
:root{
 --bg:#f5f6f8; --surface:#fff; --surface-2:#f9fafb; --overlay:rgba(15,18,27,.40);
 --border:#e3e5e9;            /* decorative dividers only */
 --border-input:#8c939d;      /* inputs/checkboxes: 3.1:1 on white */
 --text:#1f2328; --text-muted:#5f6670;                 /* muted 5.8:1 on white, 5.4:1 on --bg */
 --primary:#0b5fd6; --primary-hover:#0a4fb3; --primary-soft:#e6efff; --focus:#0b5fd6; /* white on primary 5.8:1 */
 --danger-solid:#c42727;                               /* white text 5.7:1 */
 --neutral-fg:#4a4f57; --neutral-bg:#eef0f3;           /* 7.2:1 */
 --info-fg:#0b4fb3;    --info-bg:#e6efff;              /* 6.5:1 */
 --success-fg:#0b6b47; --success-bg:#e3f5ec;           /* 5.8:1 */
 --warning-fg:#8a4b00; --warning-bg:#fff4d6;           /* 6.2:1 */
 --danger-fg:#a61b1b;  --danger-bg:#fde8e8;            /* 6.4:1 */
 --nav-bg:#171a20; --nav-text:#c9cdd4; --nav-muted:#9aa1ab; --nav-active:#0b5fd6; /* 10.9:1 / 6.7:1 */
 --font:"Inter","Segoe UI",system-ui,-apple-system,Roboto,sans-serif;
 --fs-12:12px; --fs-13:13px; --fs-14:14px; --fs-16:16px; --fs-20:20px; --fs-28:28px; --lh:1.5;
 --sp-1:4px; --sp-2:8px; --sp-3:12px; --sp-4:16px; --sp-5:20px; --sp-6:24px; --sp-8:32px; --sp-10:40px;
 --r-sm:6px; --r-md:10px; --r-lg:14px; --r-pill:999px;
 --shadow-1:0 1px 2px rgba(15,23,42,.06); --shadow-2:0 4px 12px rgba(15,23,42,.10); --shadow-3:0 16px 40px rgba(15,23,42,.18);
 --control-h:40px; --row-h:48px; --nav-w:232px; --rail-w:64px; --topbar-h:56px; --drawer-w:480px; --drawer-w-wide:640px;
 --z-nav:10; --z-sticky:20; --z-drawer:40; --z-modal:50; --z-toast:60; --dur-fast:120ms; --dur:200ms;
}
@media (pointer:coarse){:root{--control-h:48px;--row-h:56px}}
@media (prefers-reduced-motion:reduce){:root{--dur-fast:0ms;--dur:0ms}}
```
- Table headers are sentence case at 12.5 px semibold muted; today they are uppercase (styles.css:178-185).
- Money uses `font-variant-numeric: tabular-nums`.
- Only CSS logical properties (`margin-inline-start`, `text-align:start`), so right-to-left Urdu later is just a `dir` switch.
- The page title (h1) is 20 px; section titles are 16 px.

### 1.5 Components (`src/ui`)
The rulebook's new pieces (FilterChips, DateChips, AddMore, SearchSelect) and the fixes below were built on 2026-10-23; every fix keeps the component's look, and `tokens.css` is unchanged.

**Actions and headers**
- **Button** `{variant:'primary'|'secondary'|'ghost'|'danger'|'ghost-danger', size:'md'|'lg', loading?, disabled?, disabledReason?, reasonVisible?, icon?}`
  - Keeps its width while loading. `disabledReason` shows as a tooltip and through `aria-describedby`; with `reasonVisible` it also shows as muted text beside the button.
  - **A form's main button stays enabled and points at what is missing:** pressed with a gap, each empty field shows its one-line error ("Type the business name.") and the first one gets the focus. It is disabled only when nothing on the screen can fix it (a history that doesn't add up, a setting that refuses a different amount, an unfinished checklist, a save in progress), and then shows its reason (`reasonVisible`).
  - A label is a verb and its thing, 3 words at most, with the amount after "·"; a button that opens a dialog ends with "…".
  - At most one primary per screen.
  - **IconButton** requires a `label`.
- **PageHeader** `{title, subtitle?, meta?, back?, primaryAction?, secondaryActions?, updatedAt?, onRefresh?}`: the title, chip, freshness and actions share one row. A sub-page shows the back link (`back`, or the route's `staticData.parent`). "Updated 12 s ago ⟳" shows only when the page passes `updatedAt`: Today, Top-ups and Orders (and Inc 2's Customer problems).
- **Tabs** `{items:[{id,label,count?}], value, onChange, countPending?}`, synced to `?tab=`.
- **FilterBar:** search (300 ms debounce; the `/` key focuses it), chips, and date presets as chips (Today, Last 7 days, This month, Last month, Custom; `DateRangeFilter`).
- **FilterChips** (NEW): a single-select (`radiogroup`) or multi-toggle chip group for 2–6 options, with a tick on the picked chip and an optional count or tone meta; it wraps, never scrolls sideways. **ToggleChip** is the one-chip "Show …" toggle ("Show suspended", "Show removed", "Show archived"), never a Switch printed "Off".
- **DateChips** (NEW): Today · Yesterday · Pick date (the browser calendar), with min and max. The expense date defaults to Today; the top-up bank date has no default.
- **AddMore** (NEW): the "+ Add …" ghost button that shows optional fields in place and stays open, and a `toggle` variant with a chevron for "Activity (n)".
- **SearchSelect** (NEW): a combobox (a search box over a listbox): ↑ ↓ Enter Esc, the first 8 shown before typing, "No matches", single or multiple picks, and a clear row. For 7+ options that change, or more than 15: the distributor filter (more than 6), the store area finder, the correction's linked record, Activity "Who" (more than 15), and the driver search in the assign dialog (more than 6).

**Data**
- **Table** `Table<T>` `{caption, columns:[{id, header, cell(row), align?, priority?:1|2|3, width?, sticky?}], rows, rowKey, onRowClick?, canOpenRow?, chevron?, groupBy?, highlightKey?, rowTone?(row), state:'loading'|'error'|'ready', empty, error, footer}`
  - A semantic `<table>` with a hidden caption. The whole row is focusable, and Enter opens it.
  - A row that opens a drawer or page ends with a muted chevron (`chevron`, boolean or per row), unless it has an action button.
  - `groupBy` adds day header rows ("Today", "Thu 22 Oct") to event lists, whose When column then shows only the time.
  - `highlightKey` with `flashRow(scope, id)` / `useFlashedRow` / `useHighlight` gives a changed row the 2-second `--primary-soft` tint (static; none under reduced motion).
  - No header row when the table is empty or failing: the EmptyState or ErrorState fills the card.
  - Loading shows 5 skeleton rows. `rowTone` adds a 4 px border on the start edge, always paired with a text chip. The footer has "Load more" (cursor pages).
  - Order and top-up numbers (AG-0004, AG-T003) are in the normal font, semibold, with tabular figures (`.sf-record-no`). The code font stays for the bank reference and the transaction ID.
- **StatusChip** `{kind, value}`: a 24 px pill with an icon and the label from `status:<kind>.<VALUE>`. The tones and words follow UX_PRINCIPLES §4. `STATUS_ICONS` gives the blue chips the action's icon (UserRoundCheck for driver assigned, Store for loading and back at store, Truck for on the way and coming back, Cylinder at the station), and amber states that aren't waiting their own icon (Wrench, CalendarOff, TriangleAlert): the clock means waiting only. An unknown value shows "Unknown" and logs once.
- **MoneyText** `{paisa, signed?, tone?:'auto'|'none', size?}`. `null` shows "—"; `auto` colours the sign.
- **FeeChip** `{amountPaisa, status}`:

  | Status | Chip |
  |---|---|
  | `DEDUCTED` | "Rs 250 paid" (neutral, wallet icon) |
  | `REVERSED` | "Rs 250 returned" (success) |
  | `NONE` | "No delivery cost" |

  It never says "on hold".

**Forms**
- **MoneyInput** `{valuePaisa, onChange, min?, max?, allowZero?}`
  - "Rs" prefix, `inputMode=numeric`, digits and commas only. A typed decimal ("275.50") stays visible with "Whole rupees only" until it is fixed; the box is never emptied on blur.
  - Adds separators on blur and returns a paisa string.
- **Field** `{label, hint?, error?, optional?}`; **TextInput**; **Textarea** (its counter shows from 80% of the limit); **Select** (native); **Switch** (shows "On"/"Off"); **RadioCards** (large cards; arrow keys move; often 2 columns).
- **DateInput**; **DateTimeInput**: DateChips plus a `type="time"` box (step 60), rendering its own "Date" and "Time" fields. It still returns one ISO instant at +05:00 and keeps its `max`.
- **PhoneInput**: "+92" fixed before the box, the placeholder "300 1234567"; a typed 0, +92 or 0092 is dropped as it is typed; the value is still E.164 (`normalizePkPhone`). Read-only text shows `formatPkPhone(phone, 'international')`, "+92 300 1234567", the form the website uses for every phone.
- **useZodForm(schema, initial)**, about 60 lines, no form library:
  - validates on blur and on submit; zod messages are i18n keys; a required field's error says what to type (website keys per field; the shared `REQUIRED` stays for the phone apps);
  - `setServerError(apiError)` places `details.fields` errors under the right field.

  Schemas come from `packages/shared-validation`.
- Helpers only where one prevents a costly mistake, one line of 8 words or fewer. Placeholders never look like a saved value: examples start with "For example".

**Overlays and feedback**
- **Drawer** `{title, subtitle?, chip?, width:'md'|'lg', dirty?, footer, onClose}`
  - A dialog that traps and restores focus. Esc closes it, asking "Discard changes?" when dirty. The first focus is the first form field, else the drawer itself.
  - A sticky footer: the destructive action at the start (`ghost-danger`, its label ending in "…"), then the others, and the one primary at the end. **At most 4 buttons**, wrapping to a second row rather than scrolling; "More" only from 5, and never with one item (a dev warning above 4). **No Cancel button:** × and Esc close the drawer.
  - Activity is collapsed: "Activity (n)", or "Activity (10+)" while older entries are still to load.
  - The title uses the record's name from the row while loading ("Order AG-0004"), never a bare "Order".
  - Open record drawers re-poll every 10 seconds. If someone else changed the record, an InlineAlert appears and the form locks.
- **Modal** (440/560 px; a bottom sheet under 768 px). **ConfirmDialog / useConfirm()**:
  ```
  confirm({title, facts?, points?, body?, tone, confirmLabel, cancelLabel='Go back', reason?:{label='Why?', required, minLength, options?, optionColumns?, noteFor?}, action?}) → Promise<{ok, reason?}>
  ```
  - The facts come first (`KeyValueList`, or `points`, a short bulleted list), then a body of 12 words or fewer, then any reason. The default focus is "Go back". The confirm label is a verb plus the amount or object.
  - Reason cards can sit in 2 columns (`optionColumns`); `noteFor` opens the note only for the listed options (Other). Pressed with no reason, "Pick a reason." shows under the cards.
  - With `action`, the dialog stays open with a spinner and shows errors inline. **Never a dialog on top of a dialog:** a confirmation is step 2 of the same dialog (the wallet correction).
  - It replaces every `window.confirm` and `window.prompt`.
- **Toast / useToast()**: at the **top centre**, moved clear of an open drawer; success stays 6 seconds, pauses on hover or focus, and × closes it; an error toast stays until closed. Toasts confirm finished actions in 6 words or fewer; form errors stay inline.
- **EmptyState**: an icon, one line of 8 words or fewer, and at most one button. **ErrorState** `{error, onRetry, title}`: the page's own title ("Couldn't load the orders"), the cause and Try again; "Reference: 7f3a2c" (the request ID) as text plus a copy icon **only when the server answered**, never for no connection or a timeout. **StaleBanner** (§1.9): "No connection." from the first failed refresh while the browser is offline, or "Not updated since {{time}}." after 2 failed refreshes, each with Try again. **InlineAlert** (with a `neutral` tone and an `icon`), **Skeleton**, **Spinner**.
- **KeyValueList** (`stacked`: the label above the value, for narrow columns; `compact`), **Timeline**, **ActivityList** `{resourceType, resourceId}` (sentences from §2.9; collapsed by default), **WaitTime** `{since, warnAfterMin}`, **EnvBadge**, **CopyButton** (falls back to a selectable input; `iconOnly`).
- Shared by the ops pages: **MoreMenu** has `dividerBefore` (a divider before an item, such as Suspend…) and `size: 'sm'` (table rows); **StoreMapPicker** draws the zone outlines with their names (from `GET /zones/city/:cityId`, which sends each zone's `polygon` and `centroid` as GeoJSON, typed `ZoneListRow`), fits the map to the zones, shows the other stores as grey dots, and offers "Find area" (a SearchSelect over every city's areas) and "Pin at map centre".

### 1.6 i18n and formatting
- **Libraries:** i18next 23 and react-i18next 14, as the mobile app uses. Add them to `apps/admin-web/package.json`; they are already in the monorepo's node_modules.
- **Namespaces**
  - foundation: `common`, `nav`, `status`, `errors` (= `ERROR_MESSAGE_EN`), `validation`;
  - lanes: `today`, `orders`, `distributors`, `auth`, `topups`, `wallets`, `prices`, `settings`, `activity`, `expenses`, and `legacy` (the light pass, §2.11);
  - Inc 2: `problems`, `cylinders`. Inc 3: `refills`, `dayend`.
- **Types:** `i18n/types.d.ts` declares `CustomTypeOptions.resources`, so a missing key fails `tsc`.
- **Plurals:** i18next 23 keys `<key>_one` and `<key>_other`, with the count passed as `count`. Every string that shows a count has both. Error texts come from `ERROR_MESSAGE_EN`, worded to read right for any count.
- **No literal strings** in JSX, toasts, confirm calls or zod schemas.
- **Pseudo-locale:** a dev-only `?lng=en-XA` wraps strings in ⟦…⟧ and makes them 30% longer.
- **Formatting** (`format.ts`, always `timeZone:'Asia/Karachi'`):

  | Function | Output |
  |---|---|
  | `formatRs` | "Rs 3,450", or signed "+Rs 5,000" / "−Rs 250" (no space after the sign; zero never signed) |
  | `formatDateTime` | "21 Oct, 4:12 pm" |
  | `formatTime` | "4:12 pm" |
  | `formatDay` | "Wed 21 Oct" |
  | `formatWait` | "12 min", "1 h 20 min" |
  | `formatCount` | "3 of 5 loaded" |

### 1.7 API client, errors, freshness
- **Client:** keep the axios instance (api/client.ts:8-17). Add `X-Request-Id`, `X-App-Variant: admin-web` and a 20-second timeout.
  - On a 401: one `POST /auth/refresh` (single-flight), then replay the request. If that fails: "Your session ended. Sign in again."
- **Errors:** `toApiError(e)` and `messageFor(err)`, which tries `t('errors:'+code, params)`, then the server message, then `errors:UNKNOWN`.
- **`useApiMutation({mutationFn, idempotent:true})`** creates one `Idempotency-Key` when the dialog opens, reuses it on retry, and drops it on success or close. A retried approval can never add money twice.
  - Mutations never retry by themselves. GET requests retry twice.
- **Polling:** summary 20 s; top-ups 20 s; orders 15 s; open drawers 10 s.
  - Polling pauses in a background tab. Queue pages refetch on focus; main.tsx:9 turns this off globally, so override it per page.
  - Use `placeholderData: keepPreviousData`, so tables never flash empty.

### 1.8 Accessibility
- **Focus:** a visible 2 px focus ring. Dialogs trap and restore focus.
- **Tables and controls:** semantic tables with captions. Chips pair an icon with text. Every icon button has a label.
- **Live regions:** toasts use live regions.
- **Keyboard:** Enter opens a row, Esc closes, `/` searches.
- **Sizes and motion:** targets are 40 px (48 px on touch). Reduced motion is respected. Nothing relies on colour alone.

### 1.9 Screen-state contract (every screen)
| State | Pattern |
|---|---|
| First load | A skeleton in the final layout. The env strip, nav badges, tab counts and the account name keep fixed-size space, so nothing jumps |
| Refreshing | Keep the data. "Updated …" only on Today, Top-ups and Orders. While offline, the banner "No connection." at the first failed refresh; after 2 failed refreshes with the network on, "Not updated since {{time}}."; both with Try again. While it shows, an "All caught up." line reads "Nothing waiting at {{time}}." |
| Empty | An icon, one line of 8 words or fewer, at most one button. No developer text and no "This list refreshes every 20 seconds." Empty because of filters: one line and [Clear filters]; a search with no result: "No … match “q”", "Only {{tab}} was searched." and [Clear search] |
| Error | ErrorState with the page's own title, the cause and "Try again"; the reference only when the server answered. A page that had data keeps it and shows the banner instead: no page looks empty because of an error |
| Submitting | A button spinner; values kept; a double submit is impossible |
| Failed submit | An inline error at the field (`details.fields`) or at the top. "Try again" reuses the same key |
| Success | The dialog closes, a toast at the top centre states the result (6 seconds, paused on hover), the list updates, the changed row is tinted for 2 seconds, and focus returns to the row |

---

## 2. Increment 1 screens
Rebuilt to UX_PRINCIPLES on 2026-10-23 (the website spec W01–W49, with the lead's DECIDED answers). Behaviour, routes, API calls, idempotency keys, `allowedActions`, permissions and the money rules are unchanged, and every note the server requires stays required.

### 2.1 Today (`/today`; admin-web-ops; replaces DashboardScreen)
- **Header:** "Today · Fri 23 Oct" with "Updated just now ⟳" at the end of the row. The data comes from `GET /admin/summary` (every 20 seconds), which also feeds the navigation badges.
- **"Needs you" cards** in one row (4 columns from 1280 px, 2 at 1024–1279, 1 below 768). Only cards with a count above 0 show, in this order: Top-ups, Orders, (Inc 2) Customer problems, (Inc 3) Refills, (Inc 3) Day-end, Prices, Distributors. Each card uses the existing surface, with no coloured start edge, and holds its page's menu icon, the count in `--fs-28` bold, a 1–4-word label, one muted detail line, and one **secondary** button across its foot; the whole card is a link. The page has no primary.

  | Card | Count + label | Detail line | Button → where |
  |---|---|---|---|
  | Top-ups | "{{count}} top-up to check" / "top-ups to check" | "Oldest {{wait}}"; from 60 min it turns warning, with TriangleAlert | Check top-ups → `/topups?tab=to-check` |
  | Orders | "{{count}} order needs a driver" / "orders need a driver" | "Oldest {{wait}}" | Assign drivers → `/orders?tab=needs-driver` |
  | Customer problems (Inc 2) | "{{count}} customer problem(s)" | "Oldest {{wait}}" | Check problems → `/problems` |
  | Refills (Inc 3) | "{{count}} refill needs a driver" / "refills need a driver" | "Oldest {{wait}}" | Assign drivers → `/refills?tab=needs-driver` |
  | Day-end (Inc 3) | "{{count}} day-end to approve" / "day-ends to approve" | "Ahmed Gas · Thu 22 Oct" for one; "Oldest Thu 22 Oct" for more | Review day-end → `/day-end?tab=to-approve` |
  | Prices | "{{count}} zone has no price" / "zones have no price" (the sum of `prices.missing[].zones`, active distributors only) | up to 3 "Name n" items joined by " · ", then "+n more" ("Ahmed Gas 1 · Bilal Gas 2") | Set prices → `/prices/{the distributor with the most missing zones}?missing=true` |
  | Distributors | "{{count}} distributor to activate" | up to 2 names, then "+1 more" | Finish setup → that distributor, or `/distributors` for more |

  One Prices card replaces the old card per distributor; a distributor waiting to start shows only in the Distributors card.
- [b1208] **Top-ups waiting for a screenshot** (change 9; uploads §2.7): the count still counts every request being checked (`topups.toCheck`, also in the badge). The detail line reads "Oldest {{wait}} · {{count}} waiting for a screenshot" (`_other`: "waiting for screenshots"): "Oldest" comes from `topups.oldestReadyAt`, the oldest request that has its screenshot, so a request waiting for the shop never turns the line warning; the second part shows while `topups.waitingForProof` > 0, and alone when every request is waiting. With `topup.proofRequired` off the server sends 0 and the oldest request. An older server without `oldestReadyAt` falls back to `oldestWaitingAt`.
- [b1208] **Customer problems** counts open problems of every kind (`problems.open`, U-20): a customer's answer, "Customer had none" and "Not confirmed". Its words fit all three; the badge and the tab title follow.
- **All clear** (no cards): one line with a green CircleCheck, "All caught up." While stale: "Nothing waiting at {{time}}.".
- **"Today so far":** 5 small tiles: Orders placed · Delivered · **Delivery costs** (`costTakenTodayPaisa`: deductions minus returns) · Top-ups approved (with a muted "{{n}} top-ups") · Drivers on duty "{{n}} of {{total}}" (a link to `/drivers`).
- **States:** 4 skeleton cards and 5 skeleton tiles; a first-load error "Couldn't load today's figures" with Try again; offline or stale, the banner with the last figures kept.

### 2.2 Top-ups (`/topups`, drawer `/topups/$paymentId`; admin-web-money; evolves PaymentsScreen)
- **Header:** "Top-ups"; subtitle "Approve only after you see the money in the company bank app."; meta "Approved today: {{amount}} · {{count}} top-up(s)"; "Updated just now ⟳".
- **Tabs:** To check (n) · Approved · Rejected · All. **Search:** "Name, transaction ID or bank reference" (the top-up number and the amount still match). The data is `GET /admin/topups`. The menu link opens To check whenever it has items.
- **Tables** (a chevron on rows that open; to-check rows end with a Review button):

  | Tab | Columns |
  |---|---|
  | To check (oldest first) | Waiting (WaitTime, warning from 60 min) · Distributor · Amount (end) · Paid from "Ahmed Raza · Easypaisa" (P2) · Transaction ID (code font, P2) · [Review] |
  | Approved | Approved · Distributor · Added (a muted "Asked Rs 10,000" line when the amounts differed) · Bank reference · By (P3) · chevron |
  | Rejected | Rejected · Distributor · Amount · Reason · By (P3) · chevron |
  | All | Sent · Distributor · Amount · Status · [Review] on to-check rows, else a chevron |

  The Screenshot column is gone (the drawer shows the picture).
- **Empty:** one line per tab: "No top-ups to check" (CircleCheck), "No approved top-ups yet", "No rejected top-ups", "No top-ups yet". A search with no result: "No top-ups match “q”", "Only To check was searched.", [Clear search].

**Review drawer** (`lg`, 640 px; two columns from about 600 px of drawer width, else one, the left part first)
- **Header:** "{{distributor}} · {{amount}}" with the chip "To check"; "AG-T031 · sent 4:12 pm · waiting 12 min".
- **Left, "From Ahmed Gas"** (KeyValueList, stacked): Amount (20 px bold), Paid from, Paid with, Transaction ID (code font, with a copy icon), Screenshot (a thumbnail that opens ProofViewer, or "—").
- **Right, "In the company bank app":** the line "Never copy from the screenshot or WhatsApp."; the account line "{{accountTitle}} · {{bankName}} · ending {{last4}}", only while a company account is set ([2026-12-12] no account is normal: shops are shown no bank account and pay the office in the usual way, so the drawer then shows no line and no warning; before, "The company account isn't set. Ask the tech team."); then the four fields in the bank app's order:
  - **Bank reference** (code font, required, the first focus): "Each reference can be used once.";
  - **Amount** (MoneyInput, required, **not prefilled**: the office types what the bank shows);
  - **Date**: DateChips Today · Yesterday · Pick date, **no default** (one deliberate tap);
  - **Time** (`type="time"`, no default). Date and time give one ISO instant at +05:00, at most 5 minutes ahead.
- **The check line** across both columns, once the amount is typed: "Amounts match" (CircleCheck); with `topup.onAmountMismatch = CREDIT_BANK_AMOUNT` a warning "The bank shows Rs 9,500, not Rs 10,000. Only Rs 9,500 will be added." (the main button follows the bank amount); with `REJECT` a danger line "Amounts must match. Reject and ask for a new request." (the catalogue's `TOPUP_AMOUNT_MISMATCH` words), and the main button is disabled with the visible reason "Amounts must match". A bank date more than a day before the request: "Paid Wed 21 Oct, over a day before the request. Is it the right one?" (approving stays possible).
- **Activity (n)**, collapsed. The 30-word rule box is gone: its three rules sit where they apply.
- **Footer:** "Reject…" (ghost-danger) at the start; the primary "Add Rs 5,000 to Ali Gas wallet" at the end, **enabled**. Pressed with a gap, each empty field says what to type ("Type the bank reference from the company bank app.", "Type the amount the bank shows.", "Pick the date.", "Type the time.") and the first gets the focus; nothing is added.
- **Approve:**
  1. A ConfirmDialog "Add Rs 5,000 to Ali Gas wallet?" with the facts Bank reference · Bank amount · Bank time, and "Asked for Rs 5,500 · different" when the amounts differ; the body "This can't be undone. A mistake needs a wallet correction."; [Go back] (focused) · [Yes, add Rs 5,000].
  2. `POST /payments/:id/approve` with the drawer's key.
  3. The toast "Rs 5,000 added to Ali Gas wallet. Balance now: Rs 8,450."; the drawer closes and the row leaves To check.
- **Reject** (Modal): "Reject Ali Gas's request for Rs 5,000?"; RadioCards in 2 columns: Money not found in the bank · Amount doesn't match · Name on the account doesn't match · Duplicate request · Other. Only once a reason is picked: "Note to Ali Gas" (Optional; required for Other, 3+ characters) and the preview "Ali Gas will see:" with the shop app's sentence (for a name mismatch "The name on the account doesn't match our bank.", word for word UX_MOBILE S6) plus "The office wrote: “…”". [Go back] · [Reject request] (danger, enabled; "Pick a reason." when pressed with none). Toast "Rejected. Ali Gas sees the reason."
- **Approved or rejected (read-only):** the chip Approved (green) or Rejected (red); Added · Asked for (when different) · Bank reference · Bank time · "Approved by Owner · 23 Oct, 10:20 am", or Reason · Note · "Rejected by …". An approved top-up has "Open wallet".
- **ProofViewer:** the image fits the window, and a click zooms to 2× ("Click to zoom"). If the signed link fails, refetch once; then "Can't load the screenshot. Close and open the request again."
- **Errors**
  - At the field: `TOPUP_BANK_REFERENCE_USED` "Already used for AG-T031 (Ali Gas). Check it, or reject as a duplicate." (reference), "A top-up must be from Rs 500 to Rs 50,000." (amount), `TOPUP_BANK_TIME_IN_FUTURE` (time).
  - In the notice area: `TOPUP_NOT_PENDING` (refetch; "Sana approved this at 4:21 pm" or "Sana rejected this at 4:21 pm"), `TOPUP_WOULD_EXCEED_CAP`, `TOPUP_AMOUNT_MISMATCH`, no connection ("Couldn't reach the server. Your entries are kept — try again."). The approve button stays pressable while the settings fail to load: the server applies the same rules.
- **Not built:** second approval and "Not in bank yet" (DECISIONS ADR-09).

**[b1208] Waiting for the screenshot** (change 9; as built by the website lane and its check, 2026-12-09, from BUILD_SPEC §5.3 and uploads §2.7; the server: API_CONTRACT §7.9, §11.9)
- A request is **waiting** while it is being checked and `needsProof` is true: the tech team's rule `topup.proofRequired` is on (the default) and the shop hasn't added its screenshot yet (`waitingForProof(row)` in `features/topups/words.ts`). The server then offers the office `REJECT` only, and `POST /payments/:id/approve` answers 409 `TOPUP_PROOF_REQUIRED` ("Waiting for the shop's screenshot.") before it reads any bank field.
- **To check and All:** a waiting row shows the amber chip "No screenshot" (ImagePlus) where the Review button was; the whole row still opens the drawer. It never gets the late tint, and its Waiting time never turns warning: the wait is the shop's, not the office's. Tabs, counts, search and the oldest-first order are unchanged (waiting rows stay in To check).
- **Drawer while waiting:** the Screenshot row shows the same chip. The right column keeps "In the company bank app" and the account line, so the office can look the payment up meanwhile; the line "Never copy…", the four bank fields and the check line give way to an info notice "Approve once {{distributor}} adds the payment screenshot.". The footer keeps "Reject…"; the primary "Add Rs 5,000 to Ahmed Gas wallet" is disabled with the visible reason "Waiting for the screenshot". The drawer's 10-second re-poll enables it once the screenshot arrives: the thumbnail shows, then the bank fields, empty (nothing could be typed while waiting, so nothing is lost).
- `TOPUP_PROOF_REQUIRED` (reachable only from a drawer loaded before the rule was switched on): the drawer refetches and shows the catalogue text as an info notice. An older website still open shows the catalogue text as its error.
- Activity (n) lists the shop's screenshot: "Added a screenshot to top-up AG-T031" (`topup.proof_add`; a replaced screenshot too). No money moves.
- The rule has **no row** on the Settings page (§2.8): only the tech team changes it, with a reason (DEPLOY_RUNBOOK). Its Activity sentence calls it "Screenshot needed to approve".

### 2.3 Delivery prices (`/prices/$distributorId`, drawer `/prices/$distributorId/$zoneId`; admin-web-money; replaces PricingScreen)
- **Header:** "Delivery prices"; subtitle "What a distributor pays per order, by customer zone." No freshness line.
- **Distributor picker:** FilterChips for up to 6 distributors (a search box above them for more), each with a red "1 missing" or a green tick and "All set". The choice stays in the URL.
- **Alert** when any zone is missing, one line: "1 zone has no price. Customers there are blocked." / "{{count}} zones have no price. Customers there are blocked."
- **Filters:** [All zones] [Missing (n)] (the "Missing (0)" chip still shows, so a `?missing=true` link can be un-picked) and the toggle chip [Show archived] when archived zones exist. Today's "Set prices" opens this page with Missing picked.
- **Grid** (`GET /pricing/prices/:distributorId`, 4 columns). A price is ONE delivery cost per order, whatever cylinders the order holds (DECISIONS ADR-08, 2026-10-26); no column or box is per size:

  | Column | Content | Priority |
  |---|---|---|
  | Zone | name, with the city muted; sticky | 1 |
  | Delivery cost per order | MoneyText, or "—" | 1 |
  | Status | "Set" (green) or "Not set" (red) | 2 |
  | Action | a secondary small button "Set price" or "Edit"; an archived zone with a price shows "View" | 1 |

  Archived zones are hidden behind "Show archived".
- **Price drawer** (`md`)
  - "Ali Gas · Zone G-9" with the chip Set or Not set; the subtitle "Lahore · changed 23 Oct by Owner" ("Lahore" alone when never set).
  - One field: **Delivery cost per order** (MoneyInput, required, Rs 0 to Rs 100,000; the first focus). A blank box pressed: "Type the delivery cost.".
  - **Example**, one line in a box under it, only once the box holds a valid amount: "Any order → Rs 250". Rs 0 is a real price, and a blank box never reads as "Any order → Rs 0".
  - The note "New orders use this cost. Placed orders don't change."
  - An archived zone: "This zone is archived. Its price is kept but not used." and the form is read-only.
  - Footer: "Remove price…" (ghost-danger, only when set) and the primary "Save price" (`PUT`). Toast "Price saved for Zone G-9."; the row is tinted and the chip turns "All set" when complete. A typed "250.5" stays with "Whole rupees only".
  - **Remove price…** (ConfirmDialog with a reason): "Remove the price for Zone South?" / "Customers in South will be blocked until a new price is set." with "Why?" (5–300). Toast "Price removed for Zone South." (6 words at most: the dialog already says customers are blocked).
- **Errors:** `PRICE_INVALID` (field), `ZONE_ARCHIVED`, `CONFLICT_STALE_STATE` ("This price changed while you were looking." with "Reload").
- **Empty:** "No zones yet. Ask the tech team."; Missing picked with nothing missing: "Every zone has a price." with [Show all zones].

### 2.4 Distributors and their one store (`/distributors`; admin-web-ops; evolves DistributorsScreen and StoresScreen)
- **List:** header "Distributors" with the primary "Add distributor"; no subtitle, no freshness line. A search box "Name, phone or code" (it searches the loaded list) and the toggle chip "Show suspended" (only when one exists). Waiting-to-start rows sort first, then by name.

  | Column | Content | Priority |
  |---|---|---|
  | Distributor | business name in bold, the contact muted only when it differs | 1 |
  | Phone | | 1 |
  | Status | "Waiting to start", "Active" or "Suspended", then "No store yet" when it applies and the app chip: "App: up to date" (green), "App: needs update" (amber, the warning sign) or "App: not opened yet" (grey), from `DistributorDto.app` (API_CONTRACT §1.4 `AppStatus`); hovering shows the version and when; none while suspended (follow-ups, 2026-10-25) | 1 |
  | Balance | MoneyText | 2 |
  | Prices | a red "1 not set" or a green "All set" chip ("No store yet" in red) | 2 |
  | (chevron) | | |

  Empty: "No distributors yet." with [Add distributor]. A search with no result: "No distributors match “q”" with [Clear search].
- **Add drawer** (`/distributors/new`, 640 px; no Cancel)
  - **Business** (two columns, the paired fields level): Business name; Contact name; Mobile number (PhoneInput, "They sign in to the app with it."); **Distributor code** (2–6 capital letters or digits, starting with a letter), **suggested from the business name** as it is typed ("Noor Gas" → "NG"; a digit 2–9 is added when the code is taken) until the person edits it, with the hint "Starts order numbers (AG-0142). Fixed after the first order."; AddMore "+ Add CNIC or email": CNIC ("13 digits. Can't be changed after saving."; afterwards it shows only masked, read-only) and Email.
  - **Store:** Store name (default "{{business}} store") and Store address. "Store location": "Click the map where the store is.", **"Find area"** (a SearchSelect "Area or city" over every city's areas, `/cities` and `/cities/:id/areas`), the 280 px map **fitted to the active zones** with their outlines and names (stroke `--primary`, fill `--primary-soft`; from the zone polygons), the other stores as grey dots, and "Pin at map centre".
  - The zone line under the map, from `GET /zones/locate`: "Zone: North"; outside every zone (danger) "Outside every zone. Move the pin into a shaded zone."; "Finding the zone…"; locate failed "Couldn't check the zone. It's checked again when you save."
  - Primary "Create distributor", **enabled**: pressed with a gap, each required field says what to type ("Type the business name.", "Type the contact name.", "Type the mobile number.", "Type a code, like AG.", "Type the store name.", "Type the store address."; the phone "Enter a number like 300 1234567."), the drawer scrolls to the first, and a pin outside every zone scrolls the map's red line into view. Toast "Noor Gas created. Next: set delivery prices."; the new row is tinted at the top of the list.
  - **Removed:** the name suggestions that copied another person's data, the duplicate checks in the browser, the city-then-area dropdown pair, the Islamabad starting point and "ask engineering". The server returns `USER_PHONE_IN_USE`, `USER_CNIC_IN_USE`, `DISTRIBUTOR_CODE_IN_USE` and `STORE_OUTSIDE_ZONES` at their fields.
- **Distributor page** (`/distributors/$id`; the back link "← Distributors"; the subtitle "Code NL · +92 300 5556667")
  - **Waiting to start:** the actions "More" (Change code, and Set app password once one is set; a divider; Suspend…) and the primary **"Activate distributor"**, disabled until the checklist passes, with the visible reason "Finish the checklist first". The **checklist card** "Before Noor LPG can start": "Store · Zone East" ✓ (or "Store not set" ✗ [Set up store]); "Delivery prices · 0 of 3 set" ✗ [Set prices] (Prices with Missing picked); "App password · not set" ✗ [Set password] (then "App password · set" ✓). Then the Contact and Store cards side by side, and Activity (n). The Wallet, Delivery prices and Recent orders cards are hidden while waiting.
  - **Active or suspended:** the secondary **"Set app password"** (KeyRound) as a visible header button, and "More" (Change code before the first order; a divider; Suspend… (danger) or Reactivate…; the focus starts on the first item, never on Suspend…). Four cards of equal height: Contact (Edit), Store (Edit store; a map tile at street zoom with the zone outline), Wallet ("Balance" big, "Open wallet"), Delivery prices ("2 of 3 zones set" with the "1 not set" or "All set" chip; "Set prices"). Then Recent orders (Order · Customer · Status · Placed, 5 rows, "See all") and Activity (n).
  - **Edit contact:** Business name, Contact name, Mobile number ("A new number signs them out of the app."), Email (Optional); the CNIC isn't editable. [Go back] · [Save] (no change closes without a request).
  - **Edit store:** Store name, address and the location picker; under the map "Zone: North", and when the pin moves zone, the warning "Moves from zone North to South. New trips start here." [Go back] · [Save store].
  - **Set app password:** "Set app password for {{name}}": "New password" with Show/Hide, a ghost **"Make one for me"** (10 easy-to-read characters from `crypto.getRandomValues`, no 0/O/o/1/l/I; it turns Show on) and a Copy button; "At least 8 characters."; "Tell {{name}} by phone. It isn't shown again."; [Set password]. Toast "App password set for {{name}}." The server still checks 8+ characters, and the password never appears in Activity.
  - **Change code** (only before the first order): "Change the code for {{name}}", "New code", the same hint as the add drawer.
  - **Activate:** "Activate Noor LPG?" / "They can place orders and top up from now on." Toast "Noor LPG is active."; the page switches to the active layout.
  - **Suspend** (danger; `PATCH /distributors/:id/suspend`): "Suspend Ahmed Gas?" with 4 points: "Signed out until you reactivate them" · "No new orders, refills or top-ups" · "Orders already out continue" · "Balance stays. You can still check their sent top-ups."; "Why?" required (5–300). Toast "Ahmed Gas is suspended."
  - **Reactivate** (`PATCH /distributors/:id/approve`): "Reactivate Ahmed Gas?" / "They can sign in and place orders again." with "Why?" (5–300). Toast "Ahmed Gas is active again."

### 2.5 Orders board (`/orders`, drawer `/orders/$orderId`; admin-web-ops; evolves CurrentOrders, PreviousOrders and the OrdersScreen tabs)
- **Header:** "Orders" with "Updated just now ⟳"; no subtitle.
- **Tabs** (`GET /orders/board`): Needs a driver · In progress · Done today · **Cancelled or not delivered** · All. The menu link opens Needs a driver whenever it has orders.
- **Filters:** search "Order number, customer or phone". With more than one distributor: FilterChips [All] [Ahmed Gas] [Bilal Gas] for up to 5, else a SearchSelect "All distributors".
- **Table** (6 columns; 5 on Needs a driver):

  | Column | Content | Priority |
  |---|---|---|
  | Order | AG-0142 (semibold, normal font) with a muted line by tab: "Placed 29 min ago", "Delivered 10:42 am", "Cancelled 9:50 am" or "Not delivered 10:30 am"; sticky | 1 |
  | Customer | the name, then a muted "North", or "North · Ahmed Gas" while every distributor is listed (the line breaks only after the "·") | 1 |
  | Cylinders | "1 × 6 kg, 2 × 11.8 kg" | 2 |
  | Status | the StatusChip with its stage icon, plus a muted reason on a cancelled or not-delivered order; **hidden on Needs a driver** | 1 |
  | Delivery cost | FeeChip | 3 |
  | Driver | "Kashif · LEA-101", or the secondary small button "Assign driver" | 1 |

- **Stages** (`status:order.*`):

  | Stage | Words | Tone |
  |---|---|---|
  | NEEDS_DRIVER | Needs a driver | warning |
  | DRIVER_ASSIGNED | Driver assigned | info (UserRoundCheck) |
  | LOADING | Loading | info (Store) |
  | ON_THE_WAY | On the way | info (Truck) |
  | DELIVERED | Delivered | success |
  | NOT_DELIVERED | Not delivered | danger |
  | CANCELLED | Cancelled | neutral |

- **Empty:** one line per tab ("No orders need a driver" with UserRoundCheck; "None in the last 7 days" on Cancelled or not delivered). A search with no result: "No orders match “q”", "Only {{tab}} was searched." and [Clear search].
- **Order drawer**
  - "Order AG-0142" with the stage chip; the subtitle follows the stage: "Ali Gas · placed 10:12 am", "… · delivered 10:42 am", "… · cancelled 9:50 am", "… · not delivered 10:30 am". While loading, the title uses the number from the board.
  - **The outcome line** first in the body, only when it applies: warning "Cancelling now returns nothing: delivery has started." (loading or on the way); neutral "Rs 400 returned to the wallet · Customer cancelled" or "No refund: delivery had started · Customer cancelled"; danger "Customer not home · The driver brings the cylinders back to the store."
  - Sections: **Customer** (the name, the phone as a `tel:` link, the address, "Zone North" muted); **Cylinders** ("2 × 11.8 kg" with "Take back 2" or "Nothing to take back"); **Delivery cost** (the FeeChip alone: "Rs 250 paid", "Rs 250 returned" or "No fee"; one cost per order, so no breakdown); **Driver** ("Kashif · LEA-101" with the phone link and a muted "Starts at Ahmed Gas Store"; or "No driver yet."); the **Timeline** ("Placed · Rs 250 taken from wallet", "Driver assigned (by Sana)", "Loading started", "Delivered", or "Cancelled · Rs 250 returned" / "Cancelled · no refund" / "Not delivered", with the reason under it). Then Activity (n), collapsed.
  - **Footer, from `allowedActions` only, with no More:** "Cancel order…" (ghost-danger) at the start when CANCEL; at the end, in this order, "Mark delivered…" (ghost) when MANUAL_DELIVERY, "Could not deliver…" (secondary) when MARK_FAILED, "Change driver" (secondary) when REASSIGN, and the primary "Assign driver" when ASSIGN. At most 4 buttons ever show (ASSIGN and REASSIGN never come together; TRACK isn't a button), so the drawer never needs More. "Change driver" is hidden once loading or once a cylinder was handed to or taken from the customer.
  - **After an action:** an assign or a driver change closes the drawer (the next order is on the list) with its toast, and the row moves tab. A cancel, not delivered or mark delivered keeps the drawer open on the new state, with its outcome line and toast.
  - [b1208] **Same trip:** while the order's trip is planned or under way and carries other orders (from `GET /trips/:tripId` `orders`, leaving out this one and cancelled ones), the Driver section adds the muted line "Same trip: Sana, Usman" (their customers' names). A cancel, fail or driver change of one order of a shared trip touches only that order's visit (API_CONTRACT §11.1 R6).
- **Assign driver dialog** (560 px; replaces CurrentOrdersScreen.tsx:179-228)
  - "Assign a driver to AG-0142" (or "Change driver for AG-0142"); the muted lines "Sana · 1 × 6 kg, 2 × 11.8 kg · North" and "Starts at: Ahmed Gas Store · {{address}}". **No store picker.** With no store: a danger alert and a disabled primary with its reason.
  - A search box "Find a driver" from 7 drivers. Driver RadioCards, sorted free drivers on duty → on duty on a trip → offline → can't take it: the name, "Van LEB-202" (or "Van LEB-202 · on a trip"), and **one** chip, "On duty" or "Offline". A driver on another trip can still be chosen. Disabled cards keep a reason ("No van — give one in Vans", "On leave until 24 Oct", "Account suspended"; the current driver in the change variant: "Has this order now").
  - Change variant: "Imran's stop will be cancelled. Only the new driver can deliver this order."
  - An offline pick adds the line "Imran is offline. He sees it when he opens the app."
  - Primary "Assign to Imran" ("Assign driver" with no pick; pressed then: "Pick a driver."). Toast "AG-0142 assigned to Imran". An X-Already-Applied answer (a double submit) shows the same toast; nothing is created twice.
  - Errors: `ORDER_NOT_ASSIGNABLE`, `ASSIGN_DRIVER_NO_VEHICLE`, `ASSIGN_DRIVER_NOT_AVAILABLE`, `DISTRIBUTOR_NO_STORE`, `ASSIGN_ORDER_LOADED`.
  - [b1208] **Adding to a trip that is still loading** (change 1; as built by the website lane, from BUILD_SPEC §5.3 and trips §2.8; the server rule: API_CONTRACT §7.6 rules 2–5, §11.1). One trip carries many orders of one driver from one store. A driver whose trip from this order's store hasn't finished loading (read from the board's In progress orders by `busyFromBoard` and `joinsLoadingTrip` in `features/orders/joins.ts`: an ASSIGNED order's driver still loads at its store) is ranked first, with "Van LEA-101 · loading here"; a driver who can't take the order (no van, on leave, off duty, suspended, or the one who has it now) never is. With him picked, the primary reads "Add to Kashif's trip". The server decides at the moment of the call: the toast follows its `appendedToExistingTrip`, "AG-0142 added to Kashif's trip", else "AG-0142 assigned to Kashif" (his loading finished meanwhile, so the order got its own trip). A driver whose trip is past loading can still be picked; the order then starts a new trip for him.
  - [b1208] "Change driver" works per order: loads made on a shared trip before this order joined it, and another order's deliveries, don't block it (`REASSIGN`, API_CONTRACT §1.6). The change variant's line still holds: only this order's stop is cancelled; the other orders stay on the trip.
- **Cancel order…** (Modal; RadioCards in 2 columns and a required note of 5–300 characters with the placeholder "Who asked, and why?"; it sends `confirmRefundPaisa`). Three variants, from `order.cancel`, shown as the money line:

  | When | Money line | Confirm |
  |---|---|---|
  | `refundPaisa > 0` (before the start) | success "Rs 250 goes back to Ali Gas's wallet." | "Cancel and return Rs 250" |
  | `noRefundReason = DELIVERY_STARTED` (after the start; danger) | "Delivery has started. Cancelling now returns nothing." | "Cancel without refund" |
  | `refundPaisa` 0 and no `noRefundReason` (no cost, or an order the old system charged before the switch-over) | neutral "Nothing goes back to the wallet for this order." | "Cancel order" |

  - Pressed with a gap: "Pick a reason first." / "Write a note of at least 5 characters." The note stays required (settled point G04-01; the lead kept it).
  - `ORDER_CANCEL_TERMS_CHANGED` re-renders the dialog with the new terms and its notice, the catalogue text "Delivery has just started. The refund is now Rs 0." (the shop app says the same).
  - `ORDER_HANDOVER_STARTED`: "The driver has started delivering. Use 'Could not deliver…' or 'Mark delivered…'."
  - Toasts: "AG-0142 cancelled · Rs 250 returned", "AG-0142 cancelled · no refund", "AG-0142 cancelled".
- **Could not deliver…** (only after the start; Modal): "Mark AG-0008 not delivered?" with two facts, "No refund: Rs 400 stays paid." (left out when the order has no cost) and "The driver brings the cylinders back to the store."; RadioCards in 2 columns (6; "Other" was "Other reason"); a required note (5–300) with the placeholder "What happened?"; [Mark not delivered]. Toast "AG-0008 marked not delivered." No money moves. Before the start the action is hidden.
- **Mark delivered…** (the footer button; Modal): "Mark AG-0008 delivered?" / "Only when the driver can't do it in the app. No money moves." with one box "Who confirmed the delivery?" (required, 10–300; "Write a reason of at least 10 characters."). [Mark delivered]. Toast "AG-0008 marked delivered by the office." It is logged with the office user's name in Activity. Inc 2 replaces the dialog with the one that names each cylinder (§3.4), behind the same button and title. Errors: `ORDER_INVALID_TRANSITION` refetches the drawer, which then shows the order's real stage. An X-Already-Applied answer shows the same toast.
- **Removed:** Auto-dispatch, the "Confirm" button, the store picker, the UUID driver column, DeliveryOrdersScreen, the board's subtitle, the More menu holding one item, and the cost formula sentence.

### 2.6 Wallets (`/wallets`, `/wallets/$distributorId`; admin-web-money)
- **List** (`GET /admin/wallets`): "Wallets" / "Prepaid balances for delivery costs." No freshness line. A name search "Distributor name" shows only with more than 10 distributors.

  | Column | Content | Priority |
  |---|---|---|
  | Distributor | the name | 1 |
  | Balance | MoneyText, with a small red **"Low"** chip from `AdminWalletRow.lowBalance` (the lead, 2026-10-23: strictly below `wallet.lowBalancePaisa`, the same rule as the shop's flag; Rs 0 never warns) | 1 |
  | To check | "Rs 4,500 · 2 top-ups", a link to the top-ups waiting (`/topups?tab=to-check&q={name}`) | 2 |
  | Last top-up | when the last one was approved, or "—" | 3 |
  | (chevron) | | |

  Empty: "No distributors yet." with [Add distributor].
- **Wallet page**
  - The back link "← Wallets"; the title "Ali Gas wallet"; the actions ghost "Download statement" and secondary **"Record correction…"**. The actions show once the wallet and the list (which gives the name and code) have loaded; if the list fails, a warning with Try again.
  - **One balance card**, one row: "Balance" in `--fs-28` bold; when above 0, the link "Rs 5,000 in top-ups to check"; at the end, the green chip **"History adds up"**.
  - **Integrity**, from `integrity` and the balance:
    - mismatch (`differencePaisa` isn't "0"): the chip gives way to a danger banner "History is Rs 120 off. Tell the tech team before any correction." (the absolute `differencePaisa`), and "Record correction…" is disabled with the visible reason "Fix the history first." The page only reads; the nightly check raises the alert.
    - below zero (`ok` false, `differencePaisa` "0", the balance below Rs 0: an old unguarded debit whose history adds up): a warning banner "Balance is below zero. Record a correction to bring it to Rs 0." "Record correction…" stays on, because a super-admin correction is the documented fix (DATA_MODEL §3.5 inc1b pre-check). `ok` stays false for the nightly check (API_CONTRACT §8.5). Any other `ok: false` reads as a mismatch.
  - **History** (`/admin/distributors/:id/wallet/statement`), two chip rows:
    - **Dates:** Today · Last 7 days · This month (the default) · Last month · Custom, counted from the business date (03:00 cut-off), because the statement reads `from`/`to` as business days (API_CONTRACT §7.8, ADR-21).
    - **Type:** All · Top-ups `TOPUP_ADDED` · Delivery costs `DELIVERY_COST` · Returned costs `DELIVERY_COST_RETURNED` · Corrections `CORRECTION,OPENING_BALANCE`; older entries show under All only.
    - The table is grouped by day: When (time) · What happened · Change (signed, coloured) · Balance after · By (priority 3). Rows with an order or a top-up open its drawer and show a chevron.

    | Entry | "What happened" |
    |---|---|
    | Top-up | "Top-up · AG-T031 · ref 77814402" (the reference is `subject.bankReference`, as typed) |
    | Delivery cost | "Delivery cost · AG-0142 · Usman" (`subject.clientName`; without it "Delivery cost · AG-0142") |
    | Cost returned | "Delivery cost returned · AG-0142 (cancelled before delivery started)" |
    | Correction | "Correction: Top-up approved by mistake — {{note}}" |
    | Opening entry | "Opening balance"; when an office user recorded it as a correction: "Opening balance — {{note}}" |
    | Old adjustment | "Older entry" |

    - Empty: "No money in or out yet." only when the wallet has no history at all (a one-row read with no dates); otherwise "Nothing in these dates." (with [Clear filters] when filters are set).
  - **Download statement:** a CSV built in the browser for the chosen range: Date, Time, What happened, Reference, Change (Rs), Balance after (Rs), By. Named `ali-gas-wallet-2026-10.csv`. At most 2,000 rows ("Pick a shorter date range."). A print stylesheet is included.
  - After a correction, the balance card and the new row are tinted for 2 seconds.
- **Correction dialog** (560 px, **two steps in one dialog**; one Idempotency-Key per dialog)
  - **Step 1:** "Record a correction for Ali Gas" and "For mistakes only."
    - Direction: RadioCards in 2 columns, no default: "Add money" / "Take money".
    - Amount: more than 0; the hint follows the direction: "Up to Rs 100,000." or, taking, "Up to Rs 2,330, the balance.". Taking too much: "Ali Gas has only Rs 3,450. You can't take more than that." and Continue doesn't move on.
    - The preview "Balance: Rs 3,450 → Rs 3,780" once the direction and amount are valid.
    - Reason: RadioCards in 2 columns, in the office's words: Top-up approved by mistake · System error · Bank reversed a top-up · Opening balance · Other. The shop app shows its own words for two of them, "Top-up added by mistake" and "Mistake fixed", and no label for Other (UX_MOBILE §3.4); this split replaces settled point G16-06's one label set. The history's "Correction: {{reason}} — {{note}}" uses the office's words.
    - Note (required, at least 10 characters; the lead kept it), placeholder "What went wrong?"; empty or short: "Write what went wrong, at least 10 characters."
    - AddMore **"+ Link a top-up or order"** opens "Top-up or order", a SearchSelect of this distributor's latest top-ups (up to 10) then latest orders (up to 10), "AG-T031 · Rs 5,000 · Approved", "AG-0142 · Sana · 21 Oct"; typing filters them, and a full number that isn't listed is looked up among this distributor's own records. Another distributor's number shows "Ali Gas has no top-up or order BG-0001." under the field, which is also where the server's `NOT_FOUND {field}` goes.
    - [Go back] · [Continue], enabled: pressed with a gap, "Pick add or take.", "Type the amount.", "Pick a reason." and the note line.
  - **Step 2** (the confirmation, in the same dialog): "Add Rs 330 to Ali Gas wallet as a correction?" (or "Take Rs 100 from …"), the facts Reason · Note · Related · Balance after; [Back] (focused, keeping everything) · [Add Rs 330] or [Take Rs 100] (danger).
  - Toast "Correction saved. Ali Gas balance: Rs 3,780."
  - This is for mistakes only. There is no link from customer problems.

### 2.7 Expenses (`/expenses`; the expenses lane and admin-web-ops; rebuilds ExpensesScreen in `features/expenses`)
- **Header:** "Expenses"; secondary "Expense types"; primary "Add expense". No subtitle, no freshness line.
- **Tabs:** Expenses · Driver fuel logs (read-only).
- **Filters:** date chips This month (default) · Last month · Custom (From and To); Type (a Select "All types"); Van and Driver (Selects, a SearchSelect above 6); the toggle chip "Show removed". With a list filter on: "Totals count all expenses in these dates."
- **Totals** (`GET /expenses/summary`): Total first ("Rs 19,450 · 5 expenses"), then one card per type **with expenses in these dates** (no Rs 0 cards; archived types only with rows). **Only when driver fuel logs exist in the dates:** the muted card "Petrol · driver fuel logs Rs 2,500 (2 logs)" and the toggle chip **"Add driver fuel logs"** beside Total, off by default, with "Off, so bills aren't counted twice." under it; on, the total includes them, labelled. The month × type table shows for ranges longer than one month.
- **Table** (`GET /expenses`, Load more): Date · Type · Amount · Van and driver ("LEA-101 · Kashif", or "—") · Note (a paperclip when there is a receipt, "Has a receipt") · chevron. Removed rows are struck through with the chip "Removed". There is no By column (it is in the drawer).
- **Add / edit drawer**
  - Date: DateChips **Today** (the default) · Yesterday · Pick date (not after today's date in Pakistan; expenses have no 03:00 cut-off).
  - Type: FilterChips with up to 6 active types, else a Select; the last type used is picked first (remembered per browser).
  - Amount (MoneyInput; the first focus). Note (required, at most 200 characters, placeholder "What was it for?", sent as `description`; the counter from 160).
  - AddMore **"+ Add van, driver or receipt"** (already open in edit when any is set): Van, Driver, and the receipt photo ("Attach a photo"; upload purpose `EXPENSE_RECEIPT`; a thumbnail with Replace and Remove).
  - Footer: "Remove expense…" (ghost-danger, edit only) and the primary "Save expense". Pressed with a gap: "Pick a type.", "Type the amount.", "Say what it was for." Toast "Petrol Rs 2,500 saved"; the new row is tinted and the totals update.
  - Errors: `EXPENSE_DATE_IN_FUTURE`, `EXPENSE_TYPE_ARCHIVED`, `AMOUNT_NOT_WHOLE_RUPEES`, `FILE_*`.
- **Remove expense…** (ConfirmDialog, danger): "Remove this expense?" with the facts Date · Type · Amount and "It's left out of totals. The activity log keeps it."; reason RadioCards in 2 columns **Entered twice · Wrong amount · Wrong type · Other**: the picked card's words are sent as the reason (5–200 characters, as the API requires); Other opens "Why?", required. It is a void (`POST /expenses/:id/void`); `EXPENSE_ALREADY_VOIDED` refetches. Toast "Expense removed".
- **Expense types** drawer (`/expenses/types`): rows with the name in bold, a muted "2 expenses", and ghost small "Rename" and "Archive" (Petrol and Other show the lock "Can't be archived"); archived types under "Archived" with "Restore". At the end AddMore "+ Add type" opens the name box (2–40 characters) with "Save type" and a ghost "Cancel". No "In use" chips. Errors: `EXPENSE_TYPE_NAME_TAKEN`, `EXPENSE_TYPE_LOCKED`; a name taken by an archived type reads "There's already an archived type called {{name}}. Restore it instead." with Restore on that row. Toast "{{name}} archived".
- **Driver fuel logs tab:** date chips and Van; with logs, the per-van table (litres, cost, km, km/litre) with the logs inside, read-only (`GET /reports/fuel-consumption`); with none, "No fuel logs in these dates.", or "Drivers can't log fuel yet." while the Driver fuel logs feature is off (§2.8).
- **States:** skeleton cards and table; one ErrorState for the page, "Couldn't load the expenses"; empty "No expenses in this period" with "Add expense"; filtered empty "Nothing matches these filters." with [Clear filters].
- **Removed:** legacy ExpensesScreen.tsx and FuelReportScreen.tsx, the Fuel & km navigation item, Rs 0 cards and the "Include … in totals" switch.
- **i18n namespace** `expenses`. Seeded type names are shown from their stored `name`.

### 2.8 Settings (`/settings`; admin-web-money): a fixed form, with no server-driven renderer
- **Layout:** "Settings" / "Each change needs a reason and shows in the activity log." A section menu at 1024 px and up (a Select below that): **Money · Orders and delivery · Features · Support · Company account · Tech team** (URL values `money`, `orders`, `modules`, `support`, `account`, `versions`; `?section=refills` opens Orders and delivery). Each row has a label (5 words or fewer), a description only where needed (12 words or fewer), and the control, with a unit after a number box. A meta line shows **only when the setting was changed**: "Changed 23 Oct by Owner". An edited, unsaved row shows "Not saved" with a 3 px primary edge. **No "Default" lines.** Read-only rows carry a lock.
- **Not on this page:** `auth.lockedRoles` (the tech team changes it over the API with a reason; the change shows in Activity) and the reserved `auth.otpLogin.enabled`. [b1208] Also `topup.proofRequired` (on: a top-up waits for its screenshot, §2.2), which only the settings CLI changes (`editable: false`; DEPLOY_RUNBOOK); its Activity sentence names it "Screenshot needed to approve".

| Section | Label | Control | Description |
|---|---|---|---|
| Money | Top-up minimum / Top-up maximum (`topup.minPaisa` / `maxPaisa`) | MoneyInput | — |
| | If the bank amount differs (`topup.onAmountMismatch`) | RadioCards: "Add the bank amount (after a warning)" / "Refuse, so the distributor makes a new request" | — |
| | Top-ups waiting per distributor (`topup.maxPendingPerDistributor`) | number + "top-ups" | "A distributor can't send more until these are checked." |
| | Wallet balance limit (`wallet.maxBalancePaisa`) | [No limit] / [Set a limit], then MoneyInput | "Top-ups can't raise a wallet above this. Corrections can." |
| | Low-balance warning (`wallet.lowBalancePaisa`) | MoneyInput (Rs 0 allowed) | "Distributors are warned below this. Rs 0 turns it off." |
| Orders and delivery | When delivery counts as started (`orders.deliveryStartedAt`) | RadioCards: First load scan at the store (default) / Driver assigned / Van leaves the store | "After this, cancelling returns nothing. Changes apply to unstarted orders too." |
| | Automatic driver assignment (`dispatch.autoAssign.enabled`) | Switch | "Keep off: the office assigns every order by hand." |
| | Max cylinders per order / Max cylinders per refill | number + "cylinders" | — |
| | Refill delivery cost (`refill.deliveryCost`) | read-only "Off · waiting for the owner's decision" | — |
| Features | Store-to-store transfers · Accessories · Support tickets | Switch | — |
| | Driver fuel logs | Switch | "The driver app has no fuel screen yet." On, it only opens the drivers' own fuel-log routes; older logs always show in Expenses |
| | Customer app sign-in | Switch | "Customers confirm by link instead." |
| Support | Office phone (`support.phone`) / Office WhatsApp | PhoneInput (+92 fixed; empty allowed; "Enter a number like 300 1234567.") | "The apps call this for “Call office”. Empty hides it." / "The apps open this in WhatsApp." |
| | Office hours (`support.hours`) | TextInput, placeholder "For example 9am–9pm" | "Shown next to the office phone." |
| | Top-up checking hours (`topup.checkingHours`) | From / To time boxes | "Distributors see these hours in the app." |
| Company account | Account name · Bank · IBAN [Copy IBAN]; [2026-12-12] while none is set, the plain line "Shops see no bank account. They send a screenshot of their payment." (no warning; the meta line shows when it was last changed) | read-only | "Only the tech team changes this, on the owner's request." |
| Tech team | [launch] Shop app place search (`places.search.enabled`) | Switch | "Uses OpenStreetMap. Switch off only if they ask us to." Off hides the place search in the shop app at once, without an app update |
| | Lowest driver app version · Lowest distributor app version | version box, placeholder "For example 1.2.0" | "Older apps must update. Change only when the tech team asks." |

- A feature that is off hides its navigation and routes, and the server refuses it. Driver fuel logs is the exception: it has no office screen to hide, and the Expenses fuel-log tab stays (§2.7).
- Empty required fields say what to type: "Type the amount.", "Type the limit.", "Type a number.".
- **Saving**
  - Unsaved changes show a sticky bar, always laid out and hidden while idle: "{{count}} change(s) not saved · Discard · Review and save". The page never jumps: the scroll position is kept after a save.
  - The save review lists each change ("Top-up maximum: Rs 50,000 → Rs 75,000"; an empty value reads "Not set"; phones as "+92 300 1234567"; hours through `formatClock` as "9 am–9 pm") and needs "Why?" (5–300). **Turning a feature on is confirmed in the save review, with its own warning line** "Store-to-store transfers opens in the apps within 5 minutes."; there is no separate dialog, and turning one off needs no warning (rule 7 still asks first).
  - Then one `PATCH /settings/:key` per change, and the toast "Settings saved. Apps update within 5 minutes."; rows read "Changed 23 Oct by Owner".
  - Errors: `SETTING_INVALID_VALUE` (field), `SETTING_NOT_EDITABLE`.

### 2.9 Activity log (`/activity`; admin-web-money), plus a per-record ActivityList
- **Header:** "Activity log" / "Who changed what, and why."
- **Filters:** **What** chips Everything · Money · Orders · Expenses · Settings · People; **Who** a Select "Anyone", grouped Office / Distributors / Drivers (a search box above 15 people); **Date** chips Any date · Today · Last 7 days · This month · Last month · Custom, counted on business days from `appConfig.day` (`presetRangeFrom(choice, historyToday(appConfig.day))`, the lead's decision). The labels stay for screen readers.
- **Table**, grouped by day: When (the time) · Who · What happened · Why (an empty cell instead of "—"). Data from `GET /audit-logs`. Order, top-up and distributor rows open their record (chevron); `wallet.*` rows open the wallet page; other rows don't open. "Look further back" pages on.
- **Empty:** "Nothing has been recorded yet"; filtered: "Nothing matches these filters" with [Clear filters].

| Action | Sentence |
|---|---|
| `topup.approve` | "Approved top-up {{no}}: {{amount}} for {{distributor}} (bank ref {{ref}})" |
| `topup.reject` | "Rejected top-up {{no}} ({{reason}})", the reason in the office words ("Name on the account doesn't match") |
| `wallet.correction` | "{{direction}} {{amount}} for {{distributor}}: {{reason}}" |
| `wallet.check` | "Nightly wallet check: {{checked}} wallets checked, all match", or "Nightly wallet check: {{mismatches}} of {{checked}} wallets don't match their history" (actor shown as "System") |
| `price.set` / `price.remove` | "Set {{distributor}}'s delivery cost in {{zone}}: {{base}}" / "Removed {{distributor}}'s price in {{zone}}" |
| `zone.create` / `.update` / `.archive` / `.reactivate` | "Added zone {{zone}}" / "Changed zone {{zone}}" / "Archived zone {{zone}}" / "Reactivated zone {{zone}}" |
| `order.assign` / `order.reassign` | "Assigned {{no}} to {{driver}}" / "Moved {{no}} from {{from}} to {{to}}" |
| `order.cancel` | "Cancelled {{no}} · {{refund}} returned", or "Cancelled {{no}} · no refund" |
| `order.fail` / `order.manual_delivery` | "Marked {{no}} not delivered" (a fail reason Other reads "Other") / "Recorded delivery of {{no}} by office" |
| `trip.abort` | "Stopped {{driver}}'s trip: {{count}} orders need a driver again" (one order: "Stopped {{driver}}'s trip: 1 order needs a driver again") |
| `refill.create` / `refill.assign` | "{{distributor}} asked for a refill: {{count}} × {{size}}" / "Assigned {{distributor}}'s refill ({{count}} × {{size}}) to {{driver}}" |
| `refill.complete` / `refill.cancel` | "Marked {{distributor}}'s refill ({{count}} × {{size}}) complete" (System, Inc 3: "Refill {{no}} done: every cylinder is back") / "{{distributor}} cancelled a refill ({{count}} × {{size}})" |
| `expense.create` / `.update` / `.void` | "Added {{type}} expense {{amount}}" / "Edited …" / "Removed …" |
| `expense_type.*` | "Added, renamed, archived or restored expense type {{name}}" |
| `setting.update` | "Changed {{setting}} from {{from}} to {{to}}", with the setting labels of §2.8 and §3.6 (the Inc 2–3 labels use the forward rules' words: "New day starts at", "How long the link works", "Test mode", "Team phones", "Not scanned at the store", "Finish with cylinders left", "Day-end sheet") |
| `driver.create` / `.update` / `.archive` / `.reactivate` | "Added driver {{name}}" / "Edited driver {{name}}" / "Archived driver {{name}}" / "Reactivated driver {{name}}" |
| `distributor.activate` | "Activated {{distributor}}", or "Reactivated {{distributor}}" when it was suspended |
| `distributor.code_change` | "Changed {{distributor}}'s distributor code from {{from}} to {{to}}" |
| `user.password_reset` | "New app password for {{name}} (distributor)" / "(driver)" |
| `distributor.*`, `user.*` | one sentence each |
| `pilot.setup` / `pilot.reset` (Inc 3) | "Loaded the starting data" / "Reset the test data" |
| `confirmation.answer` | "Customer answered “{{answer}}” for {{no}}" |
| `confirmation.new_link` | "Made a new customer link for {{no}}" |
| `case.resolve` | "Marked the problem on {{no}} as sorted" |
| [b1208] `order.handover_undo` | "Undid {{cylinder}} on {{no}}" (the cylinder's label), plus " · typed in" when the undo was a typed serial: "Undid FAS 240225 on AG-0142 · typed in" |
| [b1208] `order.delivered_short` | "Delivered {{given}} of {{ordered}} on {{no}}" (the driver's visit or the office's Mark delivered) |
| [b1208] `confirmation.no_answer` | the driver's "Finish without answer": "Finished {{no}} without the customer's answer" (without the number: "Finished a delivery without the customer's answer"); the trip-end mark (only while "Not confirmed at trip end" is on): "No answer from the customer of {{no}} by trip end"; the expiry mark: "No answer from the customer of {{no}}, link expired" |
| [b1208] `case.auto_resolve` | "The no-answer problem on {{no}} closed itself: the customer answered “All received”" (without the number: "A no-answer problem closed itself"); actor "System" |
| [b1208] `confirmation.answer` by source | a text reply "Customer answered “{{answer}}” by text for {{no}}"; an other person "Another person answered “{{answer}}” for {{no}}"; a test reply "Test reply “{{answer}}” for {{no}}" |
| [b1208] `confirmation.new_link` reopening | "Opened the customer link for {{no}} again" (an unanswered expired link the office opened again; the diff's `reopened`) |
| [b1208] `client.contact_add` / `client.contact_remove` | "Saved {{contact}} as another person for {{client}}" ("Saved {{contact}} again for {{client}}" when revived) / "Removed {{contact}} from {{client}}'s other people" |
| [b1208] `cylinders.stamps` | "Added the stamps of {{label}}", or "Fixed the stamps of {{label}}" when stamps were already set (the Why column shows the office's reason) |
| [b1208] `cylinder_maker.create` / `cylinder_maker.update` | "Added cylinder maker {{name}}" / "Changed cylinder maker {{name}}" ("Archived cylinder maker {{name}}", "Restored cylinder maker {{name}}") |
| [b1208] `topup.proof_add` | "Added a screenshot to top-up {{shortCode}}" |

An unknown action shows its code in words. System actors show as "System" and customer actors as "Customer" (the link label is never shown).

[b1208] `confirmation.no_answer` and `case.auto_resolve` join the actions that name their order from the diff's `no` (`ORDER_NUMBER_ACTIONS`); `order.handover_undo` and `order.delivered_short` carry `no` too. The What filters place the new rows by their prefix: `topup.` under Money, `order.`, `confirmation.`, `case.` and `cylinders.` under Orders, `client.` under People, and `cylinder_maker.` under Settings, with the zones and the pilot setup. `order.assign` keeps its sentence when the order joined a trip. `setting.update` uses the labels of §3.6 and §4.4, plus "Screenshot needed to approve" (§2.8). Sends write no audit row: the order's "Sends (n)" list (§3.2) is their record.

### 2.10 Login, session, role gate, environment (admin-web-ops)
- **Login:** one centred card: the Cylinder mark in the brand tile; the title "Smart Fleet · Office" (no subtitle); **Mobile number** (PhoneInput, "+92" fixed, the placeholder "300 1234567", the first focus; no prefilled phone); **Password** with Show; the error line; **Sign in** (`lg`); the muted line "Forgot your password? Ask the tech team." Under the card: "Drivers and distributors use the Smart Fleet app."
  - An empty submit: "Type your mobile number." / "Type your password." under each field, the focus on the first.
  - Errors, all inline under the form and with no session started: `AUTH_INVALID_CREDENTIALS` ("Wrong phone number or password."), `AUTH_ACCOUNT_NOT_ACTIVE`, `AUTH_ROLE_LOCKED`, `AUTH_WRONG_APP` ("This account is for the Smart Fleet Shop app." or "…Driver app.", plus a second line "Use the Smart Fleet app on your phone."). These clear the password box and focus it; the number stays as typed. `RATE_LIMITED`: the button becomes "Try again in 9:59", disabled, counting down from `details.minutes`, then back to "Sign in". No message contains "OTP".
  - After signing in, the website returns to the address that was open (for example `/topups/…`), not to Today.
- **Role gate:** only SUPER_ADMIN. The server already refuses other roles at sign-in (`AUTH_WRONG_APP` or `AUTH_ROLE_LOCKED`), so this is a fallback: a saved session of any other role sees a full page with the Smartphone icon, "This website is for office staff" / "Drivers and distributors use the Smart Fleet app on their phone." and [Sign out].
- **Session:** silent refresh (§1.7). The idle sign-out stays at 30 minutes, with a toast at 28: "You'll be signed out in 2 minutes. Keep working to stay signed in." (a warning that prevents lost work, so its 11 words stay). The sign-in page then says "You were signed out after 30 minutes without activity." The idle sign-out runs in the browser only: it deletes the tokens and returns to sign-in. The server ends a session only by token expiry (12-hour access, 30-day refresh) or a `tv` bump (API_CONTRACT §7.1).
- **EnvBadge** (`VITE_APP_ENV`, else the server's environment remembered from an earlier visit; it keeps its 32 px while loading and stays when the server is down):
  - test: "Test server — not real money" (info);
  - training: "Training — dummy bank details, no real money" (warning);
  - live: nothing.

  Non-live environments also prefix the tab title with "[TEST]".
- **Not found** (any unknown address): no page header; EmptyState with SearchX "We couldn't find this page" / "The link may be old or mistyped." / [Go to Today]. **A switched-off module** (`/transfers`, `/accessories` while off): "Store-to-store transfers is switched off" / "Turn it on in Settings." / [Open settings] (`/settings?section=modules`).

### 2.11 Legacy cleanup (admin-web-ops)
- **Delete:** DeliveryOrdersScreen.tsx and PricingScreen.tsx.
- **Hide behind the module switches:** TransfersScreen (`features.transfers`), InventoryScreen's accessory tabs and the `accessories` route (App.tsx:48) (`features.accessories`). ReportsScreen has no switch: it is out of the navigation and opens only at `/reports`.
- **Refills** (`legacy/FillingOrdersScreen.tsx`), kept for Inc 1: no admin "Place a filling order" form, no cost column and no cancel button; "Complete + debit" became "Mark complete" with no money; the stage chips use the UX_PRINCIPLES §4.2 words, without the counts.
- **Refill stations** (`legacy/FillingStationsScreen.tsx`): no price field (ADR-16).
- **The light pass of 2026-10-23 (W41–W49)**: list first, add in a drawer, labelled actions, no raw codes. Changed strings live in a new `legacy` namespace (`i18n/en/legacy.ts`); until `i18n/index.ts` registers it, `legacy/i18n.ts` adds it at runtime (`useLegacyT()`).
  - **Refills:** the title "Refills", the subtitle "Refills carry no money.", FilterChips Active · Done · All, the refill stage words ("Back at store", "Needs a driver"), empty "No refills yet.".
  - **Live map:** opens fitted to the active zones with their outlines; "Orders on the road" beside the map from 1280 px and above it at 1024 px; "No driver positions right now." only when none are reported; "No position" on a row without one.
  - **Drivers:** the list first; "Add driver" opens a drawer (Name · Mobile number (+92) · Driving licence number · "+ Add photo, email or CNIC"); one status chip per driver (Account suspended → On leave → On duty / Offline), then the app chip of §2.4 while the account is active ("App: up to date" / "App: needs update" / "App: not opened yet", from `DriverOfficeDto.app`; follow-ups, 2026-10-25); row actions "Edit", "Password" and a small "More" (Track live · Mark on leave / Mark available · Archive… / Reactivate…). Its app password uses the distributors' dialog ("Make one for me").
  - **Vans:** tabs "Vans · Give vans to drivers"; "Add van" in a drawer (Plate number · Capacity "cylinders of 11.8 kg", with "45.4 kg takes 4 places. 15 kg takes 2." · City · Home zone); no raw size codes, "slots" or "fungible"; the capacity check behind "+ Check what fits" in Edit; each change acts at once with a toast "LEA-101 given to Kashif"; the toggle chip "Show retired".
  - **Zones:** the zone list (name · city · status, "Show archived"); "Add zone" in a drawer (City · Zone name · "Areas in this zone" (SearchSelect) · "Advanced" → "Size around each area (km)").
  - **Refill stations:** the list first (Name · Address · Area · Active · "Edit" · "Archive…"); "Add station" in a drawer with the map picker ("Click the map where the station is.", "Find area"; coordinates behind "Type coordinates").
  - **Cylinders & labels:** opens on "In stores"; sub-tabs "In stores · On vans · Add stock"; sizes as "15 kg"; "All stores"; QR label steps "1 Distributor · 2 What to print · 3 Print", "Add to print list", "Add {{n}} cylinders" (disabled with "Pick a distributor first", then "Add a batch first"), "Up to 500 per batch". [b1208] Replaced by the hub of §6.1 (In stores · Add cylinders · Stickers · Makers): the cylinder "Add cylinders" card and the QR label screen (`legacy/QrGeneratorScreen.tsx`, deleted) are gone; In stores keeps "In stores · On vans", and the "Add stock" sub-tab stays only while accessories are on, for its accessory card. `nav:tabs.cylinderStock` now reads "In stores"; the legacy `stock.addCard.*`, `labels.*` and `nav:tabs.cylinderLabels` copy is removed.
  - **Alerts:** "No open alerts."; the tab "Rules" and "Check now"; chips Open (red), Seen (amber), Sorted (green).
  - **My profile:** two cards, one form each; one "Show passwords" toggle beside "Change password"; "The tech team changes this number."; "Forgot it? Ask the tech team."; Email "Optional".
  - New toasts, each 6 words or fewer: "{{name}} added.", "{{name}} saved.", "{{name}} archived.", "{{name}} is on leave.", "{{plate}} retired.", "Zone {{name}} added.", "Profile saved.", "Password changed.", "Rules checked.".

### 2.12 Inc 1 is done when
- **Simple:** every screen passes the rulebook's Definition of simple at its word budgets (UX_PRINCIPLES §10; TEST_CASES UXQ-029).
- **No system words:** no raw enum, UUID, "Rs.", "on hold", "pilot", "engineering" or "Shops" is visible on any Inc 1 screen. Check with the pseudo-locale and by reading the rendered text.
- **Top-up approval**
  - Approval is impossible without the reference, amount and time; the main button stays pressable and points at what is missing.
  - A used reference is refused at the field.
  - A double click, or a retry after a network drop, adds money once.
  - When two admins have the same request open, the second sees "already approved".
- **Delivery prices:** every active zone shows Set or Not set (red) for each distributor. A missing price is flagged in text on Prices, Today and Distributors. A price is one delivery cost per order: no amount per size anywhere.
- **Distributors:** a distributor can't be created without a store, and the store's zone comes from the pin.
- **Orders**
  - The assign dialog has no store picker and no Auto-dispatch.
  - Cancel shows the refund, or "no refund" with the reason, before confirming. "Could not deliver…" is offered only after the start. The office's cancel and could-not-deliver notes stay required.
- **Wallets:** a wallet shows its balance and full history (no 200-row cap). A correction needs a reason and a 10-character note, and can't take more than the balance. A low wallet shows "Low" on the list.
- **Expenses**
  - An expense can be added, edited and removed with a reason, and types can be added, renamed, archived and restored.
  - Totals by type and month match the list.
  - Fuel logs show beside Petrol and are excluded from totals by default.
- **Settings:** every change needs a reason and shows in Activity.
- **States:** every screen shows a skeleton, empty, error-with-retry and success (a toast at the top centre). With the network off, "No connection." shows and failures are visible.
- **Layout:** works at 1024×768 (the sidebar shows its labels at 200 px) and 768×1024, with no page-level sideways scrolling.
- **Build:** `tsc` fails on a missing i18n key. `npm run typecheck -w @smartfleet/admin-web` passes.

---

## 3. Increment 2
Designed to the rulebook on 2026-10-23 (the Inc 2/3 spec §3 and the website spec's forward rules), on the Inc 1 kit and patterns of §1–§2.

### 3.1 Orders board additions
- `LOADING` shows "Loading · 3 of 5 loaded". ON_THE_WAY starts when the driver taps "Done loading" (in Inc 1, when the van leaves the store stop).
- When `confirmation.enabled`, delivered rows get an **answer chip** under the status chip, never in place of it. The tones follow settled point G07-23, which the lead kept on 2026-10-23:

  | Answer | Chip |
  |---|---|
  | Yes | "Customer: all received" (success) |
  | Partly | "Customer: partly received" (warning, TriangleAlert) |
  | No | "Customer: not received" (danger) |
  | Other | "Customer sent a note" (warning, TriangleAlert) |
  | Pending | "Waiting for customer" (warning, Clock) |
  | Expired | "No answer" (neutral) |
  | [b1208] Not confirmed | "Not confirmed" (danger, CircleAlert): not answered, and a "Not confirmed" problem is open (the driver finished without the customer's answer) |

- The answer is never a stage, and nothing on the board changes money after placement.
- [b1208] **Owner batch 2026-12-08** (as built by the website lane, 2026-12-09, from BUILD_SPEC §5.3, visit §2.8 and trips §2.8; the server: API_CONTRACT §9.13, §11.1, §11.2; the words from the pure `orders/visitLines.ts`):
  - every surface picks the answer chip with one rule, `deriveAnswerChip` (shared-utils; API_CONTRACT §1.4): the answer once answered; "Not confirmed" while the order's summary has `noAnswer` and `caseOpen`; else Waiting, No answer or Not needed. Once the problem is sorted, the chip goes back to "No answer" (or "Waiting for customer" while the link is open);
  - a delivered order given fewer than ordered adds a muted second line to its Cylinders cell, "2 of 3 given" (`visitResult.given` of `visitResult.ordered`), only when short;
  - "Loading · 3 of 5 loaded" counts this order's own cylinders (`OrderDto.load` is each order's share of its trip's load), so two orders on one trip each show their own count.

### 3.2 Order drawer additions
- **Cylinders, Inc 2 words:** "Loaded {{done}} of {{total}} · {{time}} · {{driver}}"; "Delivered" with one row per cylinder (number, size, time); "Taken back" grouped Empty, Part-filled and Full, with "No label · 1 × 11.8 kg" in its state's group; and "{{count}} expected".
- "Responsible driver: Imran", with the muted line "Last loaded it onto a van" (`cylinders.responsible`); in a store, or when there is none: "Responsible driver: none" (`cylinders.responsibleNone`).
- **Customer answer** (a section after Cylinders, only when enabled): the chip (§3.1) and the time, the comment in quotes, and one link-status line in the CUSTOMER_PAGE §8 words ("Not sent" · "Not sent · text messages are off" · "Sending text…" · "Text sent 10:58" · "Text didn't send · the number looks wrong" · "Shared 11:00 by Ops (copied)"; once closed "Answered 11:20" or "Expired"; the separators are "·").
  - A secondary **"Copy customer link"** (`POST /orders/:id/confirmation/share {via:'COPY'}`), when `allowedActions` has SHARE, sits **in this section, never in the footer**, so the footer keeps 4 buttons at most. The toast "Link copied". If the clipboard is blocked, the link shows in a selectable field.
- "Mark delivered…" stays the footer button; in Inc 2 it opens §3.4's dialog.

**[b1208] Owner batch 2026-12-08: the order drawer** (as built by the website lane and its check, 2026-12-09, from BUILD_SPEC §5.3, trips §2.8, visit §2.8, confirm §2.9, contacts §2.16 and cylinders §8.4; the server: API_CONTRACT §9.7, §9.13, §11). The footer is unchanged (4 buttons at most); every new action sits in its section.
- **Customer:** under the main number, when the customer has one, a line with the phone icon, the muted "Second number" and the number as a `tel:` link ("+92 321 7654321", `client.secondPhone`; read aloud "Call Sana on the second number …").
- **Cylinders** (the words from the pure `orders/visitLines.ts`):
  - the load line counts **this order's own** cylinders: "Loaded {{done}} of {{total}}" from `OrderDto.load` while loading, all of its fulls once on the way; the time is the order's `loadStartedAt` (else `onTheWayAt`). On a shared trip each order shows its own share, never the trip's;
  - delivered and taken-back rows show each cylinder's label ("FAS 240225 · 11.8 kg"; an old cylinder still "AG-C0042"), from the server's `shortCode`;
  - a short delivery adds, under the Delivered rows, the muted line "2 of 3 given · Customer didn't need them", "1 of 3 given · “Gate was locked”" (the note of Other, in quotes) or "2 of 3 given" (no reason recorded), from `visitResult`. It is not an exception state: the outcome line is unchanged;
  - the Taken back heading uses the effective expected count (`visitResult.expected`, else the open visit's `takeBack.expected`; lowered by the fulls not given, API_CONTRACT §11.2) with the driver's reason: "3 expected · Customer had none", "3 expected · Customer kept them" or "3 expected · “note”". While that "Customer had none" problem is open, a link **Open problem** goes to Customer problems (`/problems`, the page, not the one row).
- **Customer answer** (it replaces Inc 2's section above; the rules for each line live in the pure `orders/answer/answerSection.ts`). It shows while `features.confirmations` is on and the order is delivered with a confirmation: a skeleton while loading, the cause and [Try again] on an error, and nothing at all on `FEATURE_DISABLED`, `CONFIRM_NOT_READY` or `NOT_FOUND`. Its lines, in U-30's order:
  1. the chip (`deriveAnswerChip`, with "Not confirmed") and, once answered, the time ("4:12 pm", or "21 Oct, 4:12 pm" on another day);
  2. who answered, always ending with how the answer came (`answeredBy.source`): "From the customer's number · WhatsApp link" (`LINK_SHARED`) / "· text link" (`LINK_SMS`) / "· text reply" (`SMS_REPLY`); "From the second number · …" with the same endings; "Confirmed by other person: Ali · +92 301 2345678 · WhatsApp link" with TriangleAlert in the warning tone; "On the order's own link" (`LINK`, the link the office copied). The WhatsApp ending is how the office can tell an answer that passed through the driver's phone (CUSTOMER_PAGE §12, owner question Q2);
  3. the customer's comment in quotes;
  4. the no-answer line, from `noAnswer`, with its time: "Kashif finished without answer · 4:15 pm" (DRIVER; "Finished without answer · …" with no name), "No answer by trip end · 5:40 pm" (TRIP_FINISHED) or "No answer, link expired · …" (LINK_EXPIRED); the server writes the last two only while "Not confirmed at trip end" is on (§3.6);
  5. the last send of any link version, from `lastSend`, its parts joined by " · ": how and to whom, who, when, then what became of it when it didn't simply go, and " · old link" for a send of an earlier link. For example "WhatsApp to Sana (+92 300 1234567) · by Kashif (driver) · 4:12 pm", "Text to Ali, other person (+92 301 2345678) · by Owner · 4:20 pm · not sent: texts are off", "Link copied · by Owner · 4:22 pm", "Text to Sana (+92 300 1234567) · sent by itself at delivery · 4:12 pm", "Shared from the distributor app · by Ahmed (distributor) · …" (an old shop build's share). The states read "sending…", "not sent: texts are off", "not sent: not a team phone" (test mode), "not sent" (a lost text) and "didn't send: the number looks wrong" (the §8 reasons of CUSTOMER_PAGE). With nothing sent and the link open: "Not sent yet";
  6. the muted "Driver sent 2 of 5" (`driverSends`), then, while the link is open, "Link open until 12 Dec, 4:12 pm" (after a reopen, its new end).
  - **Buttons**, from the view's `allowedActions` only, in the section and never in the footer:
    - **Resend link…** (secondary) while `SEND` (the link is open);
    - **Make a new link…** while `NEW_LINK`: ghost-danger while the link is open; on an expired unanswered link it is the section's main (secondary) button, and it **reopens** the link. It asks first: "Make a new link for AG-0142?" / "The old link stops working." / [Go back] · [Make new link] (the warning tone while the link is open, the default once expired), then `POST …/new-link` (Idempotency-Key, no text), the toast "New link made. Resend it." and "Link open until …" with the new end. A no-answer problem and its mark stay; the customer's later "All received" closes the problem by itself. A lost connection reads "Not sent. Tap again." in the dialog;
    - **Test text reply…** (ghost) while `TEST_REPLY` (test servers with the mock provider only).
  - Two folding lists (AddMore toggles), each hidden while empty: **Sends (n)**, the newest 20 sends of any link version, newest first, the time first: "4:12 pm · WhatsApp to Sana (+92 300 1234567) · by Kashif (driver)", with the state words of line 5; **Text replies (n)** (`answer/TextReplies.tsx`): "10:21 am · +92 301 2345678 · “3 gas leak”" with what it did: "Saved as the answer", "Same answer again", "Came after the answer", "Came after the link closed", "No order matched", "Not understood", "From a staff number", "Text replies were off" or "Confirmation was off"; a played test adds a muted "test" box.
  - "Copy customer link" and `useCopyCustomerLink` are gone: Copy is a choice inside Resend link. The section's calls are `useSendConfirmation` (with the Idempotency-Key), `useNewConfirmationLink` and `useSimulateReply`.
- **Resend link…** (`ResendLinkDialog.tsx`, a 440 px Modal; the rules in the pure `orders/answer/resendModel.ts`): the title "Resend link for AG-0142".
  - **Send to:** RadioCards from `recipientOptions`: "Sana" · "Customer · +92 300 1234567"; "Second number" · "+92 321 7654321"; "Ali" · "Other person · +92 301 2345678". A blocked one is disabled with its reason, "Number looks wrong" or "Staff number". `defaultRecipientKey` is picked first (the last usable number used for this order, else the main number, else the second), else the first that can be picked. The last card, **Someone else** · "A name and their mobile number", reveals Name (at most 80) and Mobile number (a PhoneInput); the person is sent as a new recipient in the same call, and the server saves them on the customer (at most 10 other people: the least recently used is archived to make room). Send to is hidden while Copy link is picked: a copied link is the order's own.
  - **How:** RadioCards with icons: "Text message" (MessageSquareText; disabled with "Texts are off" when the pick's `smsOk` is false, and for Someone else when no listed number can get a text), "WhatsApp" (MessageCircle), "Copy link" (Copy). Text message is picked first when it can be used, else WhatsApp.
  - [Go back] and the primary named by the choice: **"Send text"**, **"Open WhatsApp"** or **"Copy link"**; `POST …/send`. The Idempotency-Key belongs to the choice: a retried press of the same choice reuses it, so nothing is sent twice, and a change of card, of How, or of the Someone else name or number starts a new key (the server refuses one key for two sends, 409 `IDEMPOTENCY_CONFLICT`).
  - After it: the toast "Text sent to Sana" (the section's last send then says how the text went: "sending…", sent, "not sent: texts are off" with the mock, or "didn't send: …"); WhatsApp: a new tab opens on the press and then goes to `whatsappUrl` (WhatsApp Web with the message), the toast "WhatsApp opened for Ali", and when the browser blocks the tab the dialog shows a link "Open WhatsApp"; Copy: the link on the clipboard, the toast "Link copied", or the link in a selectable box when the clipboard is blocked.
  - No count and no limit words for the office. Pressed with something missing: "Pick who gets the link.", "Type a name." or "Enter a number like 300 1234567.". Errors show in the dialog with the catalogue text, for example the flood guard's `RATE_LIMITED` ("Too many tries. Please wait {{minutes}} min and try again."); a lost connection reads "Not sent. Tap again."; `CLIENT_PHONE_INVALID` and `CLIENT_PHONE_IS_STAFF` show under the Someone else number; `CONFLICT_STALE_STATE` (the second number or the person was just removed) refreshes the cards; `CONFIRM_CLOSED` closes the dialog with an error toast and refreshes the drawer.
- **Test text reply…** (`TestReplyDialog.tsx`, a 440 px Modal): "Test text reply". **From**: RadioCards of the numbers this order's link was texted to, each with who it is ("Sana", "Second number", "Ali, other person"), plus "Other number" with a PhoneInput. **Reply text**: quick FilterChips "1 All received", "2 Partly received", "3 Not received", "4 Other problem" that put their digit at the start, and a Textarea (at most 320). [Go back] · [Send test reply] (`POST /admin/messaging/sms-replies/simulate`). Missing: "Pick a number.", "Enter a number like 300 1234567." or "Type the reply.". The toast names what it did, "Test reply: Saved as the answer" (the outcome words above), and the drawer refreshes. It plays the reply through the same path a real text takes (CUSTOMER_PAGE §8), so it may answer the order.

### 3.3 Customer problems (`/problems`; cases)
- **Header:** "Customer problems" (the menu item's name too) with "Updated 8 s ago ⟳"; no primary: each row carries its action. No tabs or filters: the page lists open problems only.
- **Table** (`GET /alerts?type=CUSTOMER_PROBLEM&status=OPEN`, oldest first): Waiting (`WaitTime`, warning from 60 min) · Order ("AG-0001" as a link that opens the order drawer; the distributor muted under it with more than one) · Customer (`CaseDto.customerName`; calling happens from the order drawer) · Answer (the chip) · Customer's note (in quotes, 2 lines at most, "—" when none; P2) · the secondary "Mark as sorted…".
- **Empty:** one line, "No customer problems" (CircleCheck).
- **Mark as sorted…** (Modal 440; a form, because the API needs a note): "Mark {{no}} as sorted?" with a Textarea "What did you do?" (5–300); [Go back] · [Mark as sorted] (`POST /alerts/:id/resolve`). It is the only action: **no money, no charge or return choice, no correction link.** Toast "Problem on {{no}} marked as sorted."; the row leaves and the focus moves to the next row.
- `CASE_ALREADY_RESOLVED` shows the catalogue text "This problem was already sorted by {{by}}." in the dialog, the list refetches, and the button becomes "Close"; a repeat of your own close (`X-Already-Applied`) counts as success. Could-not-deliver is a stage, not a case.
- The Today card: "{{count}} customer problem(s)", "Oldest {{wait}}", [Check problems] (§2.1); its data is `problems: { open, oldestOpenAt }` from `/admin/summary`.
- [b1208] **Every kind of problem** (as built by the website lane and its check, 2026-12-09, from BUILD_SPEC §5.3, visit §2.8, confirm §2.9 and contacts §2.16; the server: API_CONTRACT §9.6). The page asks `GET /alerts?type=CASES&status=OPEN` (every kind, `Page<CaseDto>`); the row words come from the pure `problems/rows.ts`.
  - Columns: Waiting · Order · Customer · **Problem** (the chip; was "Answer") · **Details** (was "Customer's note") · "Mark as sorted…". The Customer column adds a muted second line when someone other than the customer answered: "Other person: Ali · +92 301 2345678" ("Other person · +92 301 2345678" without a name) or "Second number"; nothing for the customer's own number or the order's own link.

    | Kind | Problem chip | Details |
    |---|---|---|
    | A customer's answer (`CUSTOMER_PROBLEM`; also a row with no kind, from an older server) | the answer chip, as before | the customer's note in quotes, or "—" |
    | Customer had none (`CUSTOMER_HAD_NONE`) | "Customer had none" (warning, TriangleAlert) | "Took back 1 of 3 · Kashif" (`takeBack`; "Took back 1 of 3" with no name) |
    | No answer (`CUSTOMER_NO_ANSWER`) | "Not confirmed" (danger, CircleAlert) | "Kashif finished without answer" ("Finished without answer" with no name), "No answer by trip end" or "No answer, link expired" (`noAnswer.source`); once the customer answers, " · Answered later: Not received · WhatsApp link" (the answer and how it came; no channel for the order's own link) |
    | A kind this website doesn't know | "Unknown" | "—" |

  - A no-answer problem **closes by itself** when the customer answers "All received" from their own number or the order's own link (`NO_ANSWER_AUTO_CLOSE_SOURCES`: the order's link, a text link, a WhatsApp link or a text reply; DECISIONS ADR-15, owner question Q2). Its row leaves the list at the next refresh. Any other answer, or an other person's "All received", leaves it for the office: the row shows "Answered later: …", and the office sorts it with a note. A second dialog on a problem that closed itself reads "This problem was already sorted by the customer's answer." (`CASE_ALREADY_RESOLVED`).
  - Mark as sorted… is the same dialog and route for every kind (a note of 5–300; no money).

### 3.4 Mark delivered by office, naming each cylinder (the forgotten-IN rule)
- **Where:** the order drawer's footer button **"Mark delivered…"**, the same button, place and title as Inc 1 (never in More; "Record manual delivery…" is dropped: one action, one name). It shows while Driver assigned, Loading or On the way. A 640 px modal.
- **Title and body:** "Mark {{no}} delivered?" / "Only when the driver can't scan. No money moves." (the Activity log records the office user's name).
- **Delivered:** progress chips per size, "11.8 kg · 1 of 2", green once complete; the label "Cylinder number", a mono input (placeholder "For example AG-C0042 or 42", autofocus, a ScanLine icon; a USB scanner works as a keyboard and sends Enter) and an "Add" button.
  - Each number (any API_CONTRACT §1.1 form of this order's distributor, such as 42, C0042 or AG-C0042, or a scanned label) becomes a chip: "AG-C0001 · 11.8 kg" with a green tick, or an error chip such as "AG-C0014 · with another customer" with a red mark, plus a remove button ("Remove AG-C0001"). A typed short number is written out in full with the order's code (`formatNo`). The chip is checked with `GET /cylinders/:code/history` as it is entered, and again from `details.problems` after a refusal: "· another shop's cylinder" (WRONG_OWNER), "· not full" (NOT_FULL), "· marked damaged or lost" (BLOCKED), "· order doesn't need {{size}}" (WRONG_SIZE), "· with another customer" or "· on a van, not for this trip" (NOT_AVAILABLE, by `holderType` CLIENT or VEHICLE), "· not with this customer" (NOT_WITH_THIS_CUSTOMER), "· listed twice" (LISTED_TWICE), "· unknown number".
- **Taken back (optional):** AddMore "+ Add taken back" opens the same input, with FilterChips "Empty · Part-filled · Full" for the next number (default Empty, kept between numbers), and chips like "AG-C0011 · Empty". They go onto the driver's van, and the shop scans them in as usual.
- **Reason:** RadioCards Not scanned at the store · Driver's phone not working · Other ("What happened?", 10–300). The picked option's English words are sent (each has at least 10 characters), or the Other note.
- **Footer:** the muted live line "Still needed: 1 × 11.8 kg, 1 × 45.4 kg" while sizes are missing; [Go back] and the primary **"Mark delivered"**, enabled: pressed with sizes missing, "Still needed" turns red and the focus moves to the number box; pressed with no reason, "Pick a reason." under the cards. Nothing is sent until every size is named and a reason is picked.
- **Toast** "{{no}} delivered · cylinders moved to the customer". **No money moves.** A repeat (`X-Already-Applied`) shows the same toast.
- **Errors:** `MANUAL_DELIVERY_CYLINDERS_MISMATCH` (the chips turn red from `details.problems`, with the alert "Some cylinders can't be used. Fix the red ones."), `SCAN_CYLINDER_UNKNOWN` (that chip "· unknown number"), `ORDER_INVALID_TRANSITION` (the dialog closes, the drawer refetches, an error toast).
- [b1208] **Labels and fewer** (as built by the website lane and its check, 2026-12-09, from BUILD_SPEC §5.3, visit §2.8 and cylinders §8.3; the server: API_CONTRACT §9.5, §11.2, §11.8; the logic lives in the pure `orders/manual.ts`, which stays free of React and i18n):
  - The box is "Cylinder" (was "Cylinder number"), with the placeholder "For example FAS 240225, 240225 or AG-C0042": a label, a bare stamped serial, or an old number in any §1.1 form. A typed entry is looked up as typed first, then as an old number of the order's distributor ("240225" is tried as a serial, then "AG-C240225"; "42" goes straight to "AG-C0042"; `cylinders/code.ts` `lookupCodes`). A checked chip's code becomes the cylinder's label, so the request names "FAS 240225" or "AG-C0042" and never needs a maker id. Chips show the label ("FAS 240225 · 11.8 kg"); an unknown one reads "· unknown cylinder" (was "· unknown number").
  - **Which maker?** When two makers' cylinders share the serial, the chip's check answers `CYLINDER_PICK_MAKER` and the chip reads "240225 · pick the maker", with one small button per maker ("Fast Gas (FAS)") on the line under it. A pick checks the label again and keeps it as the chip's code. The same 409 from the final press marks the chip again, with the alert "Some cylinders can't be used. Fix the red ones.".
  - "· another shop's cylinder" compares the cylinder's distributor (`history.cylinder.distributor.id`) with the order's: a label carries no shop code (an older server without it: the old number's code).
  - **The driver's own gives count:** when the driver already handed some cylinders over on the open visit (and his phone then failed), a muted line lists them, "Delivered by the driver: FAS 240225 · 11.8 kg, …" (from the trip's `give.items`); they count once with the named ones, so the office may name nothing more and only give the reason for fewer.
  - **Fewer than ordered:** pressed with sizes missing, "Still needed: …" turns red as before and the RadioCards group **"Or deliver fewer · why?"** appears, in 2 columns: "Customer didn't need them" · "Other" (with "What happened?", 3–300; shorter: "Write at least 3 characters."). With a reason picked and at least one cylinder given, the next press sends `giveShort`; the order is delivered with fewer, and "2 of 3 given · …" shows in the drawer. More than ordered stays a red chip ("· more than the order needs"). Pressed with nothing named and nothing given: the catalogue text "Nothing delivered yet. Deliver one, or use Could not deliver." and the dialog stays open. The server's `GIVE_SHORT` or `DELIVERY_NONE_GIVEN` re-opens the group with the catalogue words.
  - A lost connection reads "Not sent. Tap again." in the dialog; every refusal keeps its catalogue words. No money moves, as before.

### 3.5 Find cylinder (`/cylinders/find/$number`)
- **Where:** a search box at the top of the sidebar, under the product name, with the placeholder "Find cylinder" (there is no top bar from 1024 px).
- Number, size, owner and state, plus the holder now, said "with …", never "holder": "With Sana · AG-0142 · since 10:58 am", "On van LEA-101 · since 9:40 am", "In Ahmed Gas Store · since Mon 19 Oct"; and "Responsible driver: Kashif" with the muted "Last loaded it onto a van", or "Responsible driver: none".
- History in plain words (`GET /cylinders/:code/history`), with the website's four action words (Loaded · Delivered · Taken back · Unloaded):

  | Event | Shown as (`cylinders.history.*`) |
  |---|---|
  | REGISTERED | "Added to {{store}} as a new cylinder · {{state}}" |
  | SCAN_OUT on a trip | "Loaded onto van {{plate}} at {{store}}" ("Loaded onto van LEA-1234 at Ali Gas store") |
  | SCAN_OUT for a refill | "Picked up for refill {{refill}} · van {{plate}}" |
  | DELIVERED | "Delivered to {{customer}} · {{order}}" ("Delivered to Bilal · AG-0142") |
  | PICKED_UP_EMPTY | "Taken back from {{customer}} · {{state}}" ("Taken back from Bilal · Empty") |
  | FILLED | "Filled at {{station}} · refill {{refill}}" |
  | SCAN_IN | "Unloaded at {{store}}" |
  | SCAN_IN that closes a refill line | "Back from refill {{refill}} at {{store}}", plus " · now full" when it was filled |
  | ADJUSTED | "Fixed at day-end {{date}} · approved by {{name}}" |
  | RETURNED_TO_DISTRIBUTOR, TRANSFER, MARK_FAULTY, MARK_LOST | "Older entry" |

  Source TYPED adds " · number typed"; source MANUAL adds " · by the office: {{reason}}"; a REGISTERED event from day-end adds " · from the day-end sheet". {{state}} is Empty, Part-filled, Full, Damaged or Lost. Each line also shows who and when. No "Handed", "Scanned into" or "pilot".

- [b1208] **Cylinder identity** (change 8; as built by the website lane and its check, 2026-12-09, from BUILD_SPEC §5.3, cylinders §8.2 and visit §2.8; the server: API_CONTRACT §9.4, §11.8):
  - **Find:** the box takes a label ("FAS 240225"), a bare serial, a USB-scanned serial or QR value, or an old number. A bare number is tried as typed first, then, with exactly one distributor, as that distributor's old number ("240225", then "AG-C240225"; "42", too short for a serial, goes straight to "AG-C0042"); with several distributors "42" finds nothing. The not-found page says "Type the serial, like 240225, or FAS 240225.".
  - **Which maker?** A serial two makers share answers `CYLINDER_PICK_MAKER`: the page says "Which maker?" and "More than one cylinder has serial 240225." with one button per maker ("Fast Gas (FAS)", `PickMakerChoice.tsx`), each opening that label's page (`/cylinders/find/FAS%20240225`). Only makers are named, never a shop.
  - **The page:** the title is the label and size ("FAS 240225 · 11.8 kg", or "AG-C0042 · 11.8 kg" for an old cylinder); the owner line under it is the cylinder's distributor from the history, not from the number. A **Stamps** section lists Maker "Fast Gas (FAS)", Serial (S.NO), Test date (T.D) "12.25" and Tare weight (T.W) "13.5 kg"; an old cylinder reads "No stamps yet · Old label AG-C0042". Its buttons sit in the section: with stamps [Print sticker] and a ghost [Fix stamps…], else [Add stamps…]. An older server that sends no stamps shows no section.
  - **Add stamps… / Fix stamps…** open the drawer "Add stamps to AG-C0042" / "Fix the stamps of FAS 240225" (`StampsDrawer.tsx`, the rules in the pure `cylinders/stamps.ts`): Maker (active makers), Serial (S.NO), Test date (T.D) as a month and a year, Tare weight (T.W) in kg (one decimal), Size (only while the cylinder is in a store) and, when fixing stamps already set, **Why?** (5–300; hint "For example the stamp was misread."). A skeleton while the makers and sizes load; on a failure the cause and [Try again], with Save off meanwhile. **Save stamps** is `PATCH /cylinders/:id/stamps` (a reason only when fixing, the size only when changed); the toast "Stamps saved.". The page then follows the cylinder's label: its address and title move to the label the answer gives, so "Add stamps…" opened from AG-C0042 lands on "FAS 240225", and a fixed maker or serial stays on the same cylinder. The old label keeps working after stamps are added. Field problems: "Pick the maker.", "Type the S.NO serial from the stamp.", "Pick the month and year of the T.D test date.", "Type the T.W tare weight, like 13.5.", "Write why, at least 5 characters.". Refusals keep their catalogue words: `CYLINDER_ALREADY_REGISTERED` (another cylinder has that maker and serial), `CYLINDER_MAKER_ARCHIVED`, a size change outside a store; a lost connection reads "Not sent. Tap again.". The office may fix stamps at any time; a shop may add stamps to its old cylinders, but fixes a stamped one only before it first moves.
  - **Print sticker** prints this one sticker, the same as the Stickers tab (§6.1).
  - **History:** " · typed in" replaces " · number typed" (a typed scan, or a cylinder added by a typed serial). A REGISTERED event by a shop reads "Added to {{store}} as a new cylinder · Full", with the shop user as who. The driver's Undo (`HANDOVER_UNDONE`) reads "Delivery to Sana undone · back on LEA-101 · AG-0142" (without an order: "Delivery to Sana undone · back on LEA-101"); the Delivered line before it stays.

### 3.6 Settings added in Inc 2 (Customer messages, Scans)
W38's rules apply: a label of 5 words or fewer, a description of 12 or fewer, no "Default" line.

| Section | Label | Control | Description |
|---|---|---|---|
| Customer messages | Customer confirmation (`confirmation.enabled`) | Switch | "Customers confirm by link. It never changes money." |
| | Answers that open a problem (`confirmation.caseOnAnswers`) | toggle FilterChips, several can be on: Not received · Other problem · Partly received | — |
| | [b1208] Not confirmed at trip end (`confirmation.noAnswerAtTripEnd`, off) | Switch | "When a trip ends, customers who haven't answered become a problem." |
| | How long the link works (`confirmation.linkTtlHours`) | number + "hours" (24–168) | — |
| | [b1208] Driver sends per order (`confirmation.driverSendLimit`, 5) | number + "sends" (1–20) | — |
| | [b1208] Text the link at delivery (`confirmation.autoSms`, off) | Switch | "Texts the main number when a visit ends." |
| | Test mode (`messaging.testMode`) | Switch | "Send real texts only to the team phones." |
| | [b1208] Text replies (`confirmation.smsReplies.enabled`, on) | Switch | "Customers can answer a text with 1 to 4." |
| | Team phones (`messaging.allowlist`) | a list of PhoneInputs (+92 fixed), then AddMore "+ Add phone" | — |
| Scans | Typed cylinder numbers (`custody.typedEntry.enabled`); [b1208] now **Typed serials** | Switch | "Drivers and shops can type a number when a label won't scan."; [b1208] now "Drivers and shops can type the serial when a QR won't scan." |
| | Finish with cylinders left (`trip.allowFinishWithLeftovers`) | Switch | "Lets a driver finish a trip before the store scans everything." |
| | Not scanned at the store (`custody.forgottenInPolicy`) | read-only "Blocked · the office marks it delivered" (Lock icon) | — |

"Case" (banned) is "problem", "Link lifetime" is "How long the link works", and the checkboxes are toggle chips.

[b1208] **The owner's batch rows** (as built by the website lane, 2026-12-09, in the order above: F's `B1208_KEYS_WITHOUT_LABELS` guard is gone and the six new keys have their labels; the settings: API_CONTRACT §6; DECISIONS ADR-15, ADR-25):
- **Not confirmed at trip end ships off, and stays off until the owner decides (owner question Q1).** The row is a plain switch that shows the server's value. Off, only the driver's "Finish without answer" opens a "Not confirmed" problem; a driver who never taps it opens none, and the order just shows "Waiting for customer" or "No answer". On, "Finish trip" also marks every customer of the trip who hasn't answered, and the 15-minute expiry job marks the expired links of trips that are never finished ("No answer by trip end", "No answer, link expired").
- **Text the link at delivery** is off: the driver sends the link at the door. On, the server also texts the main number when a visit ends; that text never counts toward the driver's sends.
- **Driver sends per order** caps the driver's sends (5); the office's sends are never counted (a flood guard of 30 an hour per person and order stops a stuck button).
- **Text replies** offers the numbered-reply text ("Reply 1 All received, …") whenever the SMS company can take replies; off, texts carry the link only.
- The tech team's `topup.proofRequired` has no row (§2.8).

### 3.7 Other Inc 2 changes
- **Vans:** on `VEHICLE_HAS_CYLINDERS` show one "{{plateNo}} still has {{count}} cylinder on it. Unload at the store before changing the driver." / other "{{plateNo}} still has {{count}} cylinders on it. Unload at the store before changing the driver."
  On `DRIVER_HAS_OPEN_RUN` (review23 holder-scans-01) show the server's words, "Finish or reassign {{driver}}'s trip on {{plateNo}} first." For `run` REFILL, which the office can't reassign: "{{driver}}'s refill on {{plateNo}} isn't finished. The shop can cancel it before pickup." Nothing changes.
- **Alerts:** a `VAN_NOT_EMPTY` alert reads "{{plate}} still has cylinders on it ({{count}})", plus "Reason: {{reason}}" when the driver gave one (the tapped words, "Store closed" or "No one to scan", or the Other note). Resolve it once the shop has scanned them in.
- **Live map:** copy only ("No signal for 5 min").
- **The Inc 2 office screens pass the Definition of simple** (TEST_CASES UXQ-032 covers the scan screens; the website checklist UXQ-029 is repeated for the new pages).

### 3.8 As built (Inc 2/3 screens, 2026-10-25)
- **Shell:** the "Find cylinder" box sits under the product name in the sidebar (and in the sheet under 1024 px); Find cylinder's page header has its own box. The Work group adds Customer problems (badge: open problems) and Day-end (badge: days to approve; the item hides while day-end is off, through `MODULES.dayEnd`). The Today badge stays top-ups to check + orders needing a driver + open problems; days to approve aren't in it. In the 200 px sidebar (1024–1279 px) a long label wraps to two lines, so "Customer problems" keeps its badge in sight.
- **§3.1:** "Loading · 3 of 5 loaded" reads `OrderDto.load` (API_CONTRACT §9.13; `status:orderProgress`); the answer chip uses the kit's `answer` kind.
- **§3.2:** the drawer's cylinder lines come from `GET /trips/:tripId` (the load: "Loaded {{done}} of {{total}} · {{time}} · {{driver}}" while loading or on the way) and `OrderDto.visit` (API_CONTRACT §9.13): "Delivered" one row per cylinder by number; "Taken back" by number, grouped by state, with "No label · 1 × 15 kg" and "{{count}} expected". The Customer answer section and "Copy customer link" (inside the section, never in the footer) are as specified; a blocked clipboard shows the selectable box. [b1208] "Copy customer link" is gone: Copy is a choice of Resend link… (§3.2, the owner's batch).
- **§3.4:** the dialog is the kit's 640 px `Modal size="lg"`. Two chip words are added: "· listed twice" when two spellings (a QR value and its number) name one cylinder, and "· more than the order needs" for a size named past its count; the server would refuse both.
- **§3.5:** a bare number ("42") resolves with the distributor's code only while exactly one distributor exists; otherwise the not-found page says "Type the full number, like AG-C0042." ([b1208] now "Type the serial, like 240225, or FAS 240225.", and a bare number is tried as typed first, §3.5). The history reads the event's `toState` (REGISTERED "… as a new cylinder · Full"), `station` (FILLED "Filled at Lahore Filling Station · refill AG-R002") and `dayEnd` (ADJUSTED "Fixed at day-end Thu 22 Oct · approved by Owner"; a REGISTERED from the sheet adds " · from the day-end sheet").
- **§2.9 Activity:** `confirmation.answer` reads "Customer answered “Not received” for AG-0001", `confirmation.new_link` "Made a new customer link for AG-0005" and `case.resolve` "Marked the problem on AG-0001 as sorted", the number from the diff's `no` (API_CONTRACT §9.13); older rows fall back to the link label or to the words without the number. [b1208] `confirmation.no_answer` and `case.auto_resolve` name their order the same way (§2.9).
- **§3.6:** the Customer messages and Scans sections are in Settings (`?section=messages`, `?section=scans`), with "New day starts at" under Orders and delivery and "Day-end sheet" under Features (§4.4).
- **§3.7:** the Vans page shows the plate words for `VEHICLE_HAS_CYLINDERS` (HLD-018), and the catalogue's words for `DRIVER_HAS_OPEN_RUN` ("Finish or reassign Kashif's trip on LEA-101 first.", review23 holder-scans-01 and security-01), or for a refill "Kashif's refill on LEA-101 isn't finished. The shop can cancel it before pickup." Moving a van from one driver to another is two calls; their refusals share one toast per van. The refused van keeps its driver.
- **§3.7, follow-ups (2026-10-25):** the Alerts page reads a `VAN_NOT_EMPTY` alert from its `context` (`legacy/alertWords.ts`): "LEA-101 still has cylinders on it (1)" with the van's count now, and "Reason: Store closed" when the driver gave one; another alert, or a context without the plate and a whole count, keeps the server's title and body (review23 robustness-jobs-06). The time under it stays the alert's first raise.
- **The app chip (follow-ups, 2026-10-25):** the kit's `app` kind (`ui/AppChip.tsx`, `ui/appChipStatus.ts`) on the Distributors and Drivers lists (§2.4, §2.11): one look there replaces opening Help on every pilot phone at the switch-over (API_CONTRACT §8.5 step 10). "App:" names the thing, as "Customer:" does on the answer chip; "App: needs update" is amber with the warning sign, never the clock, because nobody waits for it.

---

## 4. Increment 3
Designed to the rulebook on 2026-10-23 (the Inc 2/3 spec §4.8–§4.10).

### 4.1 Refills (`/refills`, drawer `/refills/$id`; rebuilt with the Orders pattern; no money)
- **Header:** "Refills" (the legacy subtitle goes). **Tabs:** Needs a driver (n) · In progress · Done · Cancelled (Needs a driver = NEEDS_DRIVER; In progress = DRIVER_ASSIGNED to BACK_AT_STORE; Done = DONE; Cancelled = CANCELLED). **Search:** "Refill number or distributor". Each tab is read from the server one page at a time (`GET /filling-orders?tab&q&limit&cursor`, API_CONTRACT §7.11) with "Load more"; the tab counts are the server's, so an old refill waiting for a driver is always in Needs a driver (review23 contract-compat-06).
- **Table:** Refill ("AG-R007" with "30 × 11.8 kg" muted under it) · Status (the chip with its count) · Distributor · Driver ("Imran · LEB-202", or [Assign driver]) · Requested (P2) · Station (P3; hidden while there is only one station).
- **Stages** (`RefillStage`, API_CONTRACT §1.4; `status:refillProgress.*` for the counts; the stage icons of §1.5):

  | Stage | Words |
  |---|---|
  | NEEDS_DRIVER | Needs a driver |
  | DRIVER_ASSIGNED | Driver assigned |
  | PICKING_UP | Picking up empties · {{picked}} of {{requested}} |
  | PICKED_UP | Empties picked up · {{picked}} of {{requested}} |
  | AT_STATION | At the station |
  | COMING_BACK | Coming back · {{filled}} of {{picked}} filled |
  | BACK_AT_STORE | Back at store · {{received}} of {{picked}} in |
  | DONE | Done; "Done · {{filled}} of {{picked}} filled" when fewer were filled than picked |
  | CANCELLED | Cancelled |

- **Drawer** (480): "Refill {{refillNo}}" with the chip; the subtitle "{{distributor}} · {{count}} × {{size}} · {{station}}"; a Timeline with counts (Requested · Driver assigned · Picked up 2 of 2 · Filled 2 of 2 · Back at store 1 of 2 · Done); a ghost "Show cylinders" that opens the scan list; the muted line "Only {{distributor}} can cancel, before pickup."; the primary "Assign driver" while it needs a driver (it reuses the orders dialog; the toast and the row move as for orders).
- There is no office cancel or fail, and no fee lines. Empty, per tab: "No refills need a driver", "No refills in progress", "No refills done yet", "No cancelled refills".
- The Today card "{{count}} refill(s) need(s) a driver", "Oldest {{wait}}", [Assign drivers].

### 4.2 Refill stations (`/stations`)
Name, address, location and active. **No prices** (DECISIONS ADR-16). The Inc 1 light pass (§2.11) already lists first and adds in a drawer.

### 4.3 Day-end approvals (`/day-end`, `/day-end/$dayEndId`)
- **List:** header "Day-end". Tabs: **To approve (n) · Open · Approved** ("Approved", the word of the status chip, replaces "Locked"). Columns: Day · Distributor · Status · Differences (right-aligned) · Uploaded ("8:40 am · Ali Raza") · "Review" on To approve rows; the whole row opens the review. Status words from `stage` (API_CONTRACT §1.4): NOT_STARTED "Waiting for sheet" · READY "Sheet uploaded" · SENT_BACK "Sent back" · WAITING_FOR_APPROVAL "To approve" · APPROVED "Approved · day closed". Tabs by status: To approve = SUBMITTED; Open = OPEN; Approved = APPROVED. A day the shop never downloaded a sheet for has no row and isn't listed. Empty: "No day-end to approve." / "No open days." / "No approved days yet.".
- **Review page**
  - The title "{{distributor}} · {{day}}" with the status chip; the meta "Version {{version}} · uploaded {{time}}".
  - The primary **"Approve and lock · {{count}} fix"** / "… fixes" (`POST /admin/day-end/:id/approve {version}`), and **"Send back…"** as a ghost-danger button at the start of the actions (the "Reject…" look of a top-up, the negative path of the same kind of decision). A locked day has no primary and the secondary "Reopen…".
  - A facts row: In store 31 · On vans 0 · With customers 4 · Differences 1.
  - One muted line "Nothing changes until you approve.", then "Download:" with the links "Uploaded sheet" (`files.uploadFileId`) and "App's sheet" (`files.sheetFileId`, the sheet the upload was filled from), each through `GET /files/:id/url`; a link is hidden while its id is null.
  - FilterChips by kind (All · Place · State · New number) when there are more than 10 rows.
- **Differences table** (6 columns at most): Cylinder ("AG-C0020 · 11.8 kg", the kind muted under it) · App says ("In store · Full", + " · LEA-101" or " · Sana") · Sheet says · Fix (a chip) · Note (P2) · Last scan (P3).

  | Diff | Words |
  |---|---|
  | PLACE_DIFFERS | In a different place |
  | STATE_DIFFERS | State differs |
  | PLACE_AND_STATE_DIFFER | Place and state differ |
  | UNKNOWN_CYLINDER | Number not in the app |

  The Fix chip: MOVE_TO_STORE "Move to {{store}}" (plus " and set to {{state}}" when the sheet gives a state) · SET_STATE "Set to {{state}}" · MARK_LOST "Mark as lost" · REGISTER "Add to {{store}} as new cylinder" · NOTE_ONLY "Check by hand"; a row that moved after the sheet: grey "Skipped · moved since sheet". The approve button's count is `fixesToApply`.
- **Dialogs**

  | Dialog | Title | Body | Field | Confirm / cancel | Toast |
  |---|---|---|---|---|---|
  | Approve | Approve and lock {{day}}? | "{{count}} fix. Later changes need a reopen." (`_other`: "fixes") | none | Approve and lock / Go back | {{day}} approved · day closed |
  | Send back | Send back to {{distributor}}? | none | What should they fix? (5–300) | Send back / Go back | Sent back to {{distributor}} |
  | Reopen | Reopen {{day}}? | {{distributor}} can upload again. Fixes made stay. | Why reopen? (5–300) | Reopen day / Go back | Day reopened |

- `DAY_VERSION_CHANGED`: a warning "Ali Gas uploaded a new version at 8:52 am." with "Load new version"; nothing is applied until the new version is loaded and approved.
- **Locked view:** read-only. After an approval that registered cylinders: "{{count}} new cylinder added. Print its label in Cylinders & labels." / "{{count}} new cylinders added. Print their labels in Cylinders & labels."
- [b1208] **Sheet format 2** (cylinder identity; API_CONTRACT §10.2): the Cylinder column shows each cylinder's label ("FAS 240225 · 11.8 kg", an old one "AG-C0042 · 11.8 kg"), from the server's `shortCode`. A format-2 sheet lists every cylinder of the shop and has no Extra cylinders sheet, so "Number not in the app" rows, the "Add to {{store}} as new cylinder" fix, the New number filter chip and the "new cylinder added" line come only from days uploaded on a format-1 sheet before the release (they still approve as before). New cylinders are added in the shop app or on Add cylinders (§6.1), never through day-end.

### 4.4 Settings and Today in Inc 3
- **Settings:** Features "Day-end sheet" (`dayEnd.enabled`, Switch, "Distributors send a daily cylinder sheet."); Orders and delivery "New day starts at" (`day.cutoffLocalTime`, a Select of whole hours shown "12 am" to "6 am" through `formatClock`, "Change only when no day-end is waiting."). [b1208] Features **"Shops add cylinders"** (`cylinders.shopRegistration.enabled`, on; Switch, "Shops add new cylinders by scanning in the app."; a module like the other features, `MODULES.addCylinders`, so turning it on adds "Shops add cylinders opens in the apps within 5 minutes." to the save review): off, the shop app hides its Add cylinders and stamps actions (`features.addCylinders`) and the server refuses them (403 `FEATURE_DISABLED`); the office's Add cylinders tab (§6.1) works either way. Before shops add cylinders, the office adds the makers (§6.1, DEPLOY_RUNBOOK).
- **Today:** the cards "{{count}} day-end to approve" (one: "Ahmed Gas · Thu 22 Oct"; more: "Oldest Thu 22 Oct") with [Review day-end], and "{{count}} refill needs a driver" with "Oldest {{wait}}" and [Assign drivers] (§2.1). They read `GET /admin/summary` `refills` and `dayEnd` (API_CONTRACT §10.5). The Refills page's Needs a driver count is the same server count, never a count of the rows the page has loaded.
- **The Inc 3 office screens pass the Definition of simple** (TEST_CASES UXQ-033 for the Inc 3 screens).

### 4.5 As built (Inc 2/3 screens, 2026-10-25)
- **§4.1:** `/refills` and its drawer `/refills/$refillId` replace the legacy FillingOrdersScreen (its "Mark complete" gets 410 from Inc 3). The Station column shows while this tab's listed rows use more than one station. The drawer's line "Only {{distributor}} can cancel, before pickup." shows unless the refill is cancelled. "Assign driver" reuses the orders' driver cards. Chips: the kit's `refillStage` and `refillProgress` kinds.
- **§4.1, review 23 (contract-compat-06, robustness-jobs-05):** each tab is its own server list. The page asks `GET /filling-orders?tab=needs-driver|in-progress|done|cancelled&q&limit=30&cursor` (API_CONTRACT §7.11) and shows "Load more" under the rows. The Needs a driver count is the answer's `counts.needsDriver`, the same server count as Today's "refill needs a driver" card, so a refill waiting for a driver is in its tab however old it is. The search runs on the server: part of the distributor's name, or the refill number (AG-R007, R007 or 7), at most 100 characters (a longer search is cut to 100). A tab opened for the first time shows its skeleton, never another tab's rows, while the count stays; a new search keeps the rows until its own come. Against a server that still answers one array, the page sorts it into the tabs itself.
- **§4.3:** chips use the kit's `dayEnd` kind (READY carries the Upload icon). A row the sheet marks Missing reads "In a different place" and filters under Place only (the server's PLACE_AND_STATE_DIFFER counts its LOST state too, but a missing cylinder has no state to check), as the shop's Check and send reads "You: Missing". Approving an outdated version shows the "uploaded a new version" notice; the page keeps the version being reviewed until "Load new version". The approve toast and the locked view's "{{count}} new cylinder added…" line are as specified; the sheet links download through `GET /files/:id/url`.
- **Cylinder words:** FAULTY reads "Damaged" everywhere on the website (the day-end sheet's word), and PART_FILLED "Part-filled".

---

## 5. Web effort and cut list
| Part | Days |
|---|---|
| Foundations: tokens, about 20 components, router and shell, i18n and formatting, API client | 5–7 |
| Inc 1: Today 1 · Top-ups 2.5 · Prices 2 · Distributors 2.5–3 · Orders and dialogs 3–4 · Wallets and correction 2 · **Expenses 3–4** · Settings 1.5 · Activity 0.5 · Login and cleanup 1–1.5 | 19–22 |
| Inc 2: board stages and drawer scans 2–3 · problems (record only) 1 · manual delivery 1–1.5 · cylinder drawer 1 · settings 0.5 | 5.5–7 |
| Inc 3: refills (no money) 1.5–2 · stations 0.5 · day-end 3–4 · Today 0.5 | 5.5–7 |

**Cut list if the budget is tight:**
- the Activity page (keep the per-record lists);
- the CSV statement (keep print);
- "Remove price";
- the month × type table (keep the type cards);
- the pseudo-locale.

---

## 6. Owner batch 2026-12-08 (changes 1–9)
The owner's batch adds to the pages above, each addition marked [b1208]: the assign dialog and "Same trip" (§2.5), Today and Top-ups (§2.1, §2.2), Activity (§2.9), the board and the order drawer (§3.1, §3.2), Customer problems (§3.3), Mark delivered (§3.4), Find cylinder (§3.5), Settings (§2.8, §3.6, §4.4) and day-end (§4.3). The server is as built (API_CONTRACT §11; DECISIONS ADR-12, ADR-15, ADR-24 to ADR-28). The screens are as built by the website lane and its independent check on 2026-12-09 (from BUILD_SPEC §5.3; the lane's deviations are listed in §6.3). No page moves money that didn't before.

### 6.1 Cylinders: makers, add, stickers, stamps (change 8)
A cylinder is known by its maker and the serial stamped on it (DECISIONS ADR-27). Its label is the maker's short name and the serial, "FAS 240225"; an old cylinder keeps its printed label "AG-C0042" until it gets its stamps. A new sticker's QR holds the serial.

`/cylinders` (Setup › Cylinders & labels; `features/cylinders/CylindersHub.tsx`) is one page: the header "Cylinders & labels" over four tabs, `?tab=` `stock` · `add` · `stickers` · `makers` (In stores · Add cylinders · Stickers · Makers; an old `?tab=labels` link opens Stickers). The header has no button; each tab has its own one primary.
- **In stores** (`stock`): the legacy stock screen with its "In stores · On vans" sub-tabs. Its cylinder "Add cylinders" card is gone, and so is the QR label screen (`legacy/QrGeneratorScreen.tsx`, deleted); the "Add stock" sub-tab stays only while accessories are on, for its accessory card.
- **Add cylinders** (`add`, `AddCylindersPage.tsx`; the paste rules in the pure `cylinders/paste.ts`):
  1. **Distributor**: a Select, a search box from 7 distributors; one distributor is picked by itself. The line "They start in {{store}}."; a distributor without a store: "{{distributor}} has no store yet, so cylinders can't be added." in red, and the main button is off with that reason.
  2. **Batch**: Maker ("Fast Gas (FAS)", the active makers; "No makers yet. Add them in Makers first."; a ghost "Manage makers" opens the Makers tab), Size, Test date (T.D) as two Selects, the month ("12 · December") and the year (next year down to 25 years ago), and They are: chips Full · Empty.
  3. **Cylinders**: "Paste from Excel: serial, then tare."; rows of Serial (S.NO) (code font) and Tare (kg) (one decimal), each with a remove button; 5 empty rows to start and a ghost "+ Add row". Pasting several lines into a Serial box fills the rows (a tab or a comma between the serial and the tare). The live count reads "12 cylinders".
  4. The primary **"Add 12 cylinders"** ("Add cylinders" while none is typed) sends `POST /cylinders/register` with the distributor, the batch and up to 100 rows, each typed in (API_CONTRACT §11.8). Pressed with something missing, each block says it: "Pick the distributor.", "Pick the maker.", "Pick a size.", "Pick the month and year.", "Type at least one serial.". Nothing is added while any row is red: "Fix the red rows. Nothing was added." heads the page. Row problems show under their row: "Type the serial.", "Type the S.NO serial from the stamp.", "Type the tare, like 13.5.", "This serial is in the list twice."; and from `CYLINDER_ALREADY_REGISTERED`: "Already added (FAS 240225)" (this shop's, with other stamps), "Another distributor's cylinder", or "Old label AG-C0042: add its stamps on its page" with a link "Open AG-C0042" (Find cylinder). Any other refusal, an archived maker (`CYLINDER_MAKER_ARCHIVED`) included, heads the page with its catalogue words; a lost connection reads "Not sent. Tap again.". A row already added with the same stamps isn't added twice, and a repeat of the whole list changes nothing.
  5. Success: the toast "12 cylinders added to Ahmed Gas's store" and a result card "12 cylinders added" with the labels, [Add more] and the primary **"Print stickers for these"**, which opens Stickers on Today with them ticked.

  While loading, a skeleton; when the distributors, makers or sizes can't load: "Couldn't load this", the cause and [Try again], never an empty form. The office may add cylinders for any shop, whatever "Shops add cylinders" says (§4.4). New cylinders start in the shop's store, Full or Empty as picked. No money.
- **Stickers** (`stickers`, `StickersPage.tsx`; the rules in the pure `cylinders/stickers.ts`): Distributor; FilterChips Added: Today · Last 7 days · All (Last 7 days by default; Today when opened from "Print stickers for these"); the toggle chip "Typed in only", on by default (a cylinder added by a typed serial may have no sticker yet; it sends `typed=true` only while on). The list from `GET /admin/cylinders`, newest first: a checkbox · Cylinder · Size · Added, with "Select all" in the header and a ghost "Load more" while there are more. The primary **"Print 12 stickers"** ("Print stickers" while none is ticked; pressed then: "Tick the cylinders to print.") opens the print sheet: each sticker carries the QR of the serial, the label in bold ("FAS 240225"), the size and the distributor, and only the sticker sheet prints. No distributor yet: "Pick a distributor to see its cylinders."; none listed: "No cylinders to print."; when the distributors can't load: the cause and [Try again]. Old cylinders without stamps aren't listed: they have their printed labels.
- **Makers** (`makers`, `MakersPage.tsx`): a table Name · Short name · Cylinders · Status ("Active" or "Archived" chips), active first; the toggle chip "Show archived" shows only while a maker is archived. The tab's primary **Add maker** opens a drawer: Name, and Short name, suggested from the name until it is edited, with the hint "2–6 capitals, shown on labels: FAS 240225"; [Save maker]. Missing or wrong: "Type the maker's name.", "Type a short name, like FAS.", "2–6 capitals or digits, a letter first."; the conflicts show their catalogue text under the field: `CYLINDER_MAKER_NAME_TAKEN`, `CYLINDER_MAKER_SHORT_TAKEN` (also when the short name is a shop's code), `CYLINDER_MAKER_SHORT_LOCKED`. Row actions: **Edit** (the drawer "Edit Fast Gas"; once any cylinder uses the maker, Short name is read-only with "Used on cylinders: it stays.") and **Archive** / **Restore**, with no "…" because they act at once without a dialog (rule 7: it can be undone). Toasts: "Fast Gas added.", "Fast Gas saved.", "Fast Gas archived.", "Fast Gas restored.". A lost connection reads "Not sent. Tap again." (in the drawer, or as the error toast of Archive / Restore). An archived maker can't take new cylinders; its cylinders keep their labels.
- **Never a shop code, both ways:** a maker's short name can't be a distributor code, and a distributor code (§2.4) can't be a maker's short name, archived ones included (`DISTRIBUTOR_CODE_IN_USE`). Labels never carry a shop code.
- **Stamps on one cylinder** are added or fixed on its Find cylinder page (§3.5). The day-end sheet lists every cylinder by label and adds none (§4.3).
- **Before the pilot:** the office adds the makers before any shop adds cylinders (DEPLOY_RUNBOOK release 2, step 8).

### 6.2 Status kit additions
The kit's `StatusChip` gains these values (`ui/statusTones.ts`, `i18n/en/status.ts`; UX_PRINCIPLES §4.2):

| Kind · value | Words | Tone and icon |
|---|---|---|
| `answer.UNCONFIRMED` | Not confirmed | danger, CircleAlert |
| `problem.CUSTOMER_HAD_NONE` | Customer had none | warning, TriangleAlert |
| (top-up, a plain Chip, not a StatusChip value) waiting for its screenshot | No screenshot | warning, ImagePlus |

A "Not confirmed" problem shows the `answer.UNCONFIRMED` chip; a customer's answer shows its answer chip. The top-up chip is the kit's plain `Chip` (tone warning, icon ImagePlus, `topups:table.noScreenshot`), shown on the row and the drawer's Screenshot line while `waitingForProof(row)` (being checked and `needsProof`, `features/topups/words.ts`), never as a stage.

### 6.3 The batch is done when (as built, 2026-12-09)
- The website's new logic lives in pure `.ts` models, each with its jest test (the website's jest loads `.ts` only; the new specs read the real English through `i18n/testing.ts`, since the resources moved to `i18n/resources.ts` and `i18n/index.ts` re-exports them): `orders/joins.ts` (OFF-024, with "Same trip"), `orders/visitLines.ts` (OFF-025), `orders/answer/answerSection.ts`, `answer/resendModel.ts` and `answer/sendFailure.ts` (OFF-026, MSG-021), `problems/rows.ts` (CAS-020), `orders/manual.ts` (HLD-028, HLD-007), `cylinders/paste.ts`, `cylinders/failure.ts` (CYL-011), `cylinders/stickers.ts` (CYL-012), `cylinders/history.ts` (HLD-027), `topups/words.ts` (TOP-038) and `today/cards.ts` (TOP-039). The 8 specs are `b1208-joins`, `b1208-visit-lines`, `b1208-answer`, `b1208-manual` (under `features/orders/__tests__/`), `b1208-rows`, `b1208-cylinders`, `b1208-topups` and `b1208-today`: 53 tests, so the website runs 9 suites and 58 tests.
- The manual cases pass: OFF-024, OFF-025, OFF-026, CYL-011 to CYL-014 and TOP-038, and every new page and dialog passes the Definition of simple (UXQ-037).
- `npx turbo run typecheck --filter=@smartfleet/admin-web`, `npm test -w @smartfleet/admin-web`, `npm test -w @smartfleet/api` (the admin-web static checks) and `npx turbo run build --filter=@smartfleet/admin-web` pass. The main bundle grew from 926 kB to 1,008 kB (gzip 305 kB): the new pages, and `qrcode.react` now loads with Stickers and Find cylinder.
- **As built, where the website differs from BUILD_SPEC §5.3 or the designs** (each kept by the website check):
  - Resend link…: one Idempotency-Key per send choice, not per opening; a new card, How, or Someone else name or number is a new send (the server refuses one key for two sends).
  - A bare number is looked up as typed first, then as an old number (Find cylinder and Mark delivered), and a checked chip's code becomes the cylinder's label.
  - In stores keeps "Add stock" only while accessories are on.
  - Makers' "Archive" has no "…": it acts at once, with no dialog.
  - Test text reply's quick chips read "1 All received" … "4 Other problem", not bare digits.
  - "Text replies (n)" folds like "Sends (n)".
  - "Shops add cylinders" is a module in the save review ("… opens in the apps within 5 minutes.").
  - Activity has more variants than the designs named (§2.9): text, other-person and test answers, the reopen, the trip-end and expiry no-answer marks, the typed undo.
  - A save the server never got (Add cylinders, stamps, makers, Archive / Restore, Mark delivered…, and the answer section's dialogs) reads "Not sent. Tap again."; refusals keep their catalogue words. Older Inc 1–2 dialogs the batch didn't change keep their own offline words.
  - The send log says "distributor", never "shop" ("Shared from the distributor app", "by Ahmed (distributor)").
  - After a text send the toast reads "Text sent to Sana" even when the mock SMS company skips it; the section's last send then says "… · not sent: texts are off" (as confirm §2.9 designs it).

### 6.4 Review fixes [b1208 review] (as built by the website fix lane and its check, and the gate, 2026-12-09)
- **"Other person" after the answer chip** (OWN-4, owner rule 7): when another person gave the answer, the answer chip keeps its words ("Customer: all received") and a grey "Other person" chip (`status:answeredBy.OTHER`, neutral tone and icon) follows it, on the orders board (§3.1, from the list's `byOther`), the order's Customer answer (§3.2) and Customer problems (§3.3, from `answeredBy.kind`). Only for a given answer, never for "Waiting for customer", "No answer" or "Not confirmed" (`showsOtherPerson`). The shop's order rows and the driver's trip rows show the same chip (UX_MOBILE §7.2, §7.3). This departs from U-30, which had the label only on the drawer's line and the problems' Customer column.
- **Add cylinders** (§6.1):
  - the form is kept outside the page (`cylinders/addDraft.ts`; the rules in the pure `cylinders/addForm.ts`): another tab, "Manage makers" or an old label's "Open AG-C0042" and back shows the batch, every row and its red words as they were; the result card stays until "Add more". A reload or a sign-out starts a new form; no "Leave?" question (UX_PRINCIPLES rule 7) (WEB-5);
  - every row gets a new id, also after "Add more", "+ Add row" and a long paste, so an edit changes one row only (WEB-X2);
  - a change of distributor, maker, size, month, year or Full · Empty clears the server's red rows and the alert; removing a row removes its server problem, and only rows still in the table block the button (WEB-1, WEB-X1);
  - the toast and the result count only new cylinders: "7 cylinders added to Ahmed Gas's store · 3 were already there" (`cylinders:add.alreadyThere_one` / `_other`); when every row was already there it still says "added" (WEB-4);
  - after adding, Stickers, the makers' counts, Find cylinder and the In stores counts read the server again (WEB-3).
- **Resend link…** (§3.2):
  - a text to "Someone else" first asks the server about the typed number (`POST /orders/:id/confirmation/recipients`, which saves that person on the customer, as the send would); if no text can reach it, nothing is sent, How turns to WhatsApp, the Text card reads "Texts are off" and the line "Texts can't go to Ali now. Nothing was sent." (`orders:answer.resend.noText`); a number the server said no for is asked again, never texted (WEB-2);
  - after a send whose copy or new tab the browser blocked, the main button keeps its name and copies or opens the same link again; it never sends a second time; a new choice is a new send (WEB-8).
- **Activity** (§2.9): `confirmation.recipient_kind` reads "The customer's numbers changed: on AG-0142, a number now counts as another person, not the customer's number" (or "… the customer's number" / "… the customer's second number"; without the order number: "The customer's numbers changed: a number now counts as another person"). It opens the order and sits under "Orders".
- **Another person nobody saved** (no name; an answer from the customer's old number, API_CONTRACT §11.7): the Customer answer line reads "Confirmed by other person: +92 300 1234567 · WhatsApp link" and the problems' Customer column "Other person · +92 300 1234567" (both already built).
- **Tests:** 7 new specs, 43 tests: `b1208-add-form` (10), `b1208-add-page` (12), `b1208-register-refresh` (2), `b1208-resend-review` (4), `b1208-resend-dialog` (8), `b1208-answer-chip` (4) and `features/activity/__tests__/b1208-review-activity` (3), named RV-WEB-X2, RV-WEB-1, RV-WEB-X1, RV-WEB-4, RV-WEB-3, RV-WEB-5, RV-WEB-8, RV-WEB-2, RV-OWN-4 and RV-SRV-5. The website's jest now also takes `.tsx` and stubs `.css` (`src/test/styleStub.ts`), with a small hook runtime for page tests (`src/test/miniReact.ts`, never imported by the app).
