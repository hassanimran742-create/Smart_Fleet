/**
 * `home.*` copy: the shop app's Home screen and tiles (UX_MOBILE §4 S2; shop spec §D), the screens its
 * status rows open (S15; [launch] S23), its side menu (§E), and the Profile and Help screens (S12; §V, §W).
 * Owned by the mobile-distributor lane.
 *
 * Keys follow `area.screen.element` and the object stays `as const`, so a missing key or a wrong
 * {{param}} fails the typecheck. Every counted string has a `_plural` form (v3 suffix, G16-04).
 */
export const home = {
  greeting: 'Salam, {{name}}',
  newOrder: 'New order',
  /** The chip beside the balance (§D): the rule it stands for shows on Check and place. */
  lowBalance: 'Low balance',

  /** A new shop's first steps (§D item 3), shown while it has no customers and no orders. */
  getStarted: {
    title: 'Get started',
    addMoney: 'Add money',
    addCustomer: 'Add a customer',
    newOrder: 'Place an order',
    /** Read after "Add money" once money is in or being checked. */
    done: 'Done',
  },

  tiles: {
    orders: 'My orders',
    /** What screen readers hear for the My orders tile with its count badge. */
    ordersA11y: 'My orders, {{count}} active',
    ordersA11y_plural: 'My orders, {{count}} active',
    customers: 'Customers',
    history: 'History',
    refills: 'Refills',
    /** b1208 (change 8): the fifth tile, S21 Cylinders. */
    cylinders: 'Cylinders',
    /** [Inc 2] The Receive status row (S13; Inc 2/3 spec §2.1), while `features.scanFlow` is on. */
    receive: 'Receive from driver',
    /** The row's grey line, in bold brand text: the cylinders still on the vans. */
    receiveComing: '{{count}} coming back',
    receiveComing_plural: '{{count}} coming back',
    receiveNone: 'Nothing coming back',
    /** [Inc 3] The Day-end status row (S19), while `features.dayEnd` is on. */
    dayEnd: 'Day-end sheet',
    /** Today with no sheet sent yet; once sent, the row shows today's chip words (`stages.dayEnd.*`). */
    dayEndHelp: "Send today's count",
    /**
     * A day that waits for the shop (review23 ux-01), named by its date ("Sat 24 Oct"): sent back or
     * reopened by the office (the row is red), or an earlier day uploaded or started and never sent.
     */
    dayEndDue: {
      SENT_BACK: '{{date}} sent back · fix it',
      READY: '{{date}} ready to send',
      NOT_SENT: '{{date}} not sent yet',
    },
  },

  activeTitle: 'Active orders',
  moreOrders: '+{{count}} more',
  moreOrders_plural: '+{{count}} more',

  /** [Inc 2] Open customer problems (S15), the red Home row. b1208: every kind, whatever the confirmation switch. */
  problems: '{{count}} customer problem',
  problems_plural: '{{count}} customer problems',
  problemsHelp: 'The office will look into it',
  /** S15 Customer problems: who (the row), then the order and the note (the grey line). */
  cases: {
    title: 'Customer problems',
    row: '{{customer}}',
    sub: '{{shortCode}} · “{{comment}}”',
    /** b1208 (change 3): "Customer had none" at the door. */
    hadNoneSub: '{{shortCode}} · Took back {{taken}} of {{expected}}',
    /** b1208 (change 4): no answer, by how the step closed. */
    noAnswer: {
      DRIVER: '{{shortCode}} · Finished without answer',
      TRIP_FINISHED: '{{shortCode}} · No answer by trip end',
      LINK_EXPIRED: '{{shortCode}} · No answer, link expired',
    },
    empty: 'No customer problems.',
  },

  /**
   * [launch] "Your drivers" (UX_MOBILE §7.3 S23; API_CONTRACT §7.3): the drivers with the shop's work, its orders
   * from the office's assignment (since 2026-12-12; before, from "Done loading") and its refills on the road. Home's
   * row names them in bold brand text, only while there is one; S23 lists each one with the shop's orders and
   * refills they have and, in an APK with the Maps key, a map above the list. The stage words are the chips'
   * (`stages.order`, `stages.refill`); a stage this build doesn't know reads `stages.unknown`.
   */
  drivers: {
    title: 'Your drivers',
    /** Home's line: "Kashif", "Kashif and Imran", "Kashif and 2 more". */
    lineOne: '{{name}}',
    lineTwo: '{{first}} and {{second}}',
    lineMore: '{{name}} and {{count}} more',
    lineMore_plural: '{{name}} and {{count}} more',
    /**
     * One of the shop's orders the driver has. Only "On the way" reads `order`; any other stage (from the assignment:
     * "Driver assigned", "Loading") reads `orderStage` with the chip's word.
     */
    order: '{{shortCode}} · On the way to {{customer}}',
    orderStage: '{{shortCode}} · {{customer}} · {{stage}}',
    /** One of the shop's refills on his van, with the chip's word ("At the station"). */
    refill: 'Refill {{shortCode}} · {{stage}}',
    /** Under a row while his location shows: to the order's delivery spot, or to the shop's store for a refill. */
    kmFrom: 'About {{count}} km from {{name}}',
    kmFrom_plural: 'About {{count}} km from {{name}}',
    nearFrom: 'Under 1 km from {{name}}',
    kmFromStore: 'About {{count}} km from your store',
    kmFromStore_plural: 'About {{count}} km from your store',
    nearStore: 'Under 1 km from your store',
    /** How old his location is. One line for a phone gone quiet and a location the server holds back. */
    updatedNow: 'Updated just now',
    updatedMin: 'Updated {{count}} min ago',
    updatedMin_plural: 'Updated {{count}} min ago',
    noLocation: 'No location right now',
    empty: 'No driver has your cylinders now.',
    /** The map (Maps-key build only): the store's pin, what screen readers hear for the map, and its buttons. */
    storePin: 'Your store',
    mapA11y: 'Map of your drivers and your store',
    showAll: 'Show all',
    showOnMap: 'Show {{name}} on the map',
    call: 'Call {{name}}',
  },

  noStore: "Your store isn't set up yet.",
  notActive: "Your shop account isn't active.",

  /** The side menu (§E): Profile, Help and Sign out. Wallet and My orders are Home tiles. */
  menu: {
    profile: 'Profile',
    help: 'Help',
    signOut: 'Sign out',
  },

  /** S12 Profile, read-only (§V): icon rows; the labels are screen-reader prefixes only. */
  profile: {
    title: 'Profile',
    name: 'Name',
    businessName: 'Business name',
    mobile: 'Mobile',
    store: 'Store',
    storeAddress: 'Store address',
    storeNotSet: 'Not set up yet',
    changeNote: 'Only the office can change these.',
    /** A row as screen readers hear it: "Business name, Ahmed Gas". */
    rowA11y: '{{label}}, {{value}}',
  },

  /** S12 Help (§W). The refund line reuses `orders.new.refundRule.*`. */
  help: {
    title: 'Help',
    refundTitle: 'Delivery cost',
    topupsTitle: 'Top-ups',
    topupsBody: 'Being checked until the office adds it.',
    hours: 'Office hours {{hours}}',
    version: 'App version {{version}} · update {{id}}',
    versionNoUpdate: 'App version {{version}}',
    noPhone: "The office number isn't loaded yet.",
  },
} as const;
