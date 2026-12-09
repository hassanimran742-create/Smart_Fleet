/**
 * `cylinders`: Find cylinder (UX_ADMIN §3.5, website spec "Forward rules"): the search box at the top of
 * the menu and the page `/cylinders/find/$number`, with the holder now and the history in plain words.
 * Owned by the office UI lane.
 *
 * b1208 (change 8, cylinders §8): a cylinder is named by its label ("FAS 240225": maker short name + stamped
 * serial; an old cylinder keeps "AG-C0042"). Find cylinder adds the Stamps section, "Add stamps…" / "Fix stamps…",
 * "Print sticker" and "Which maker?"; Cylinders & labels gains the tabs Add cylinders, Stickers and Makers.
 *
 * Keep `as const` and the export name: i18n/index.ts imports it by name, and `t('cylinders:…')` is
 * type-checked. The page says "with …", never "holder" (rulebook §5.3), and uses the website's four
 * action words: Loaded · Delivered · Taken back · Unloaded. No "Handed", "Scanned into" or "pilot".
 */
export const cylinders = {
  find: {
    /** The search box's placeholder and its name for screen readers. */
    placeholder: 'Find cylinder',
  },
  page: {
    title: '{{no}} · {{size}}',
    loadFailed: "Couldn't load this cylinder",
    notFound: 'No cylinder {{no}}',
    notFoundHint: 'Type the serial, like 240225, or FAS 240225.',
    /** The owner line under the title (b1208: from the cylinder's distributor). */
    owner: '{{distributor}}',
  },
  /** b1208: one serial, two or more makers ("Which maker?"); each button opens the cylinder by its label. */
  pick: {
    title: 'Which maker?',
    body: 'More than one cylinder has serial {{serial}}.',
    choice: '{{name}} ({{shortName}})',
  },
  /** b1208: the stamps on the cylinder (maker, S.NO, T.D, T.W), and adding or fixing them. */
  stamps: {
    title: 'Stamps',
    maker: 'Maker',
    makerValue: '{{name}} ({{shortName}})',
    serial: 'Serial (S.NO)',
    testDate: 'Test date (T.D)',
    tare: 'Tare weight (T.W)',
    size: 'Size',
    none: 'No stamps yet',
    noneOld: 'No stamps yet · Old label {{label}}',
    add: 'Add stamps…',
    fix: 'Fix stamps…',
    addTitle: 'Add stamps to {{label}}',
    fixTitle: 'Fix the stamps of {{label}}',
    pickMaker: 'Pick the maker',
    tareUnit: 'kg',
    why: 'Why?',
    whyHint: 'For example the stamp was misread.',
    save: 'Save stamps',
    saved: 'Stamps saved.',
    printSticker: 'Print sticker',
    errors: {
      maker: 'Pick the maker.',
      serial: 'Type the S.NO serial from the stamp.',
      testDate: 'Pick the month and year of the T.D test date.',
      tare: 'Type the T.W tare weight, like 13.5.',
      why: 'Write why, at least 5 characters.',
    },
  },
  /** A cylinder's state; Damaged is FAULTY (the day-end sheet's word). */
  state: {
    FULL: 'Full',
    EMPTY: 'Empty',
    PART_FILLED: 'Part-filled',
    FAULTY: 'Damaged',
    LOST: 'Lost',
  },
  /** Where it is now: "With Sana · AG-0142 · since 10:58 am". */
  holder: {
    CLIENT: 'With {{name}} · since {{since}}',
    CLIENT_ORDER: 'With {{name}} · {{order}} · since {{since}}',
    VEHICLE: 'On van {{name}} · since {{since}}',
    STORE: 'In {{name}} · since {{since}}',
    CLIENT_NOW: 'With {{name}}',
    VEHICLE_NOW: 'On van {{name}}',
    STORE_NOW: 'In {{name}}',
  },
  responsible: 'Responsible driver: {{name}}',
  responsibleHint: 'Last loaded it onto a van',
  responsibleNone: 'Responsible driver: none',
  historyTitle: 'History',
  historyEmpty: 'Nothing yet.',
  /** One line per move, oldest first; each line also shows when and who. */
  history: {
    REGISTERED: 'Added to {{store}} as a new cylinder',
    REGISTERED_STATE: 'Added to {{store}} as a new cylinder · {{state}}',
    SCAN_OUT: 'Loaded onto van {{plate}} at {{store}}',
    SCAN_OUT_REFILL: 'Picked up for refill {{refill}} · van {{plate}}',
    DELIVERED: 'Delivered to {{customer}} · {{order}}',
    DELIVERED_NO_ORDER: 'Delivered to {{customer}}',
    PICKED_UP_EMPTY: 'Taken back from {{customer}} · {{state}}',
    PICKED_UP_EMPTY_NO_STATE: 'Taken back from {{customer}}',
    FILLED_AT: 'Filled at {{station}} · refill {{refill}}',
    FILLED_AT_NO_REFILL: 'Filled at {{station}}',
    /** A fill whose station the server couldn't name. */
    FILLED: 'Filled at the station · refill {{refill}}',
    FILLED_NO_REFILL: 'Filled at the station',
    SCAN_IN: 'Unloaded at {{store}}',
    SCAN_IN_REFILL: 'Back from refill {{refill}} at {{store}}',
    SCAN_IN_REFILL_FULL: 'Back from refill {{refill}} at {{store}} · now full',
    ADJUSTED_DAY: 'Fixed at day-end {{day}} · approved by {{name}}',
    ADJUSTED: 'Fixed at day-end · approved by {{name}}',
    /** b1208 (change 2b): the driver undid a hand-over on the open visit (a scan or a typed number). */
    HANDOVER_UNDONE: 'Delivery to {{customer}} undone · back on {{plate}} · {{order}}',
    HANDOVER_UNDONE_NO_ORDER: 'Delivery to {{customer}} undone · back on {{plate}}',
    OLDER: 'Older entry',
    /** How the move was recorded, after the line. */
    /** A cylinder added by an approved day-end sheet. */
    fromDayEnd: '{{line}} · from the day-end sheet',
    /** b1208: a typed serial or number, or a registration by a typed serial. */
    typed: '{{line}} · typed in',
    manual: '{{line}} · by the office: {{reason}}',
    manualNoReason: '{{line}} · by the office',
  },
  /** A place the server couldn't name. */
  unknownPlace: '—',
  /** b1208: a save's own failure when the connection drops (UX_PRINCIPLES §5.1): add cylinders, stamps, makers. */
  notSent: 'Not sent. Tap again.',

  /** b1208 (cylinders §8.1): the office adds a batch of stamped cylinders to a distributor's store. */
  add: {
    distributor: 'Distributor',
    pickDistributor: 'Pick the distributor',
    startsIn: 'They start in {{store}}.',
    noStore: "{{distributor}} has no store yet, so cylinders can't be added.",
    batch: 'Batch',
    maker: 'Maker',
    pickMaker: 'Pick the maker',
    manageMakers: 'Manage makers',
    noMakers: 'No makers yet. Add them in Makers first.',
    size: 'Size',
    pickSize: 'Pick a size',
    testDate: 'Test date (T.D)',
    month: 'Month',
    year: 'Year',
    /** A month as the stamp shows it, then its name: "12 · December". */
    monthOption: '{{number}} · {{name}}',
    state: 'They are',
    states: {
      FULL: 'Full',
      EMPTY: 'Empty',
    },
    cylinders: 'Cylinders',
    serial: 'Serial (S.NO)',
    tare: 'Tare (kg)',
    serialFor: 'Serial of cylinder {{n}}',
    tareFor: 'Tare of cylinder {{n}}',
    removeRow: 'Remove cylinder {{n}}',
    addRow: 'Add row',
    pasteHint: 'Paste from Excel: serial, then tare.',
    count_one: '{{count}} cylinder',
    count_other: '{{count}} cylinders',
    submit_one: 'Add {{count}} cylinder',
    submit_other: 'Add {{count}} cylinders',
    submitNone: 'Add cylinders',
    toast_one: "{{count}} cylinder added to {{distributor}}'s store",
    toast_other: "{{count}} cylinders added to {{distributor}}'s store",
    /** After the toast and the result title, " · 3 were already there" (the same stamps were in the store already). */
    alreadyThere_one: '{{count}} was already there',
    alreadyThere_other: '{{count}} were already there',
    /** What is missing when the main button is pressed. */
    needDistributor: 'Pick the distributor.',
    needMaker: 'Pick the maker.',
    needSize: 'Pick a size.',
    needTestDate: 'Pick the month and year.',
    needRows: 'Type at least one serial.',
    fixRows: 'Fix the red rows. Nothing was added.',
    /** A row's problem, under it. */
    row: {
      serial: 'Type the S.NO serial from the stamp.',
      tare: 'Type the tare, like 13.5.',
      serialMissing: 'Type the serial.',
      twice: 'This serial is in the list twice.',
      already: 'Already added ({{label}})',
      otherDistributor: "Another distributor's cylinder",
      oldLabel: 'Old label {{label}}: add its stamps on its page',
      openOld: 'Open {{label}}',
    },
    result: {
      title_one: '{{count}} cylinder added',
      title_other: '{{count}} cylinders added',
      print: 'Print stickers for these',
      again: 'Add more',
    },
  },

  /** b1208 (cylinders §8.1): stickers for stamped cylinders; the QR holds the serial. */
  stickers: {
    distributor: 'Distributor',
    pickDistributor: 'Pick the distributor',
    added: 'Added',
    addedChoices: {
      today: 'Today',
      week: 'Last 7 days',
      all: 'All',
    },
    typedOnly: 'Typed in only',
    caption: 'Cylinders for stickers, newest first',
    columns: {
      cylinder: 'Cylinder',
      size: 'Size',
      added: 'Added',
    },
    selectAll: 'Select all',
    pickRow: 'Print a sticker for {{label}}',
    print_one: 'Print {{count}} sticker',
    print_other: 'Print {{count}} stickers',
    printNone: 'Print stickers',
    pickFirst: 'Tick the cylinders to print.',
    empty: 'No cylinders to print.',
    needDistributor: 'Pick a distributor to see its cylinders.',
    loadFailed: "Couldn't load the cylinders",
  },

  /** b1208 (cylinders §8.1): the makers the stamps name; the office keeps the list. */
  makers: {
    add: 'Add maker',
    addTitle: 'Add maker',
    editTitle: 'Edit {{name}}',
    name: 'Name',
    shortName: 'Short name',
    shortHint: '2–6 capitals, shown on labels: FAS 240225',
    locked: 'Used on cylinders: it stays.',
    cylinders: 'Cylinders',
    status: 'Status',
    active: 'Active',
    archived: 'Archived',
    edit: 'Edit',
    archive: 'Archive',
    restore: 'Restore',
    editFor: 'Edit {{name}}',
    archiveFor: 'Archive {{name}}',
    restoreFor: 'Restore {{name}}',
    showArchived: 'Show archived',
    caption: 'Cylinder makers',
    empty: 'No makers yet. Add the first one.',
    loadFailed: "Couldn't load the makers",
    save: 'Save maker',
    nameMissing: "Type the maker's name.",
    shortMissing: 'Type a short name, like FAS.',
    shortInvalid: '2–6 capitals or digits, a letter first.',
    toastAdded: '{{name}} added.',
    toastSaved: '{{name}} saved.',
    toastArchived: '{{name}} archived.',
    toastRestored: '{{name}} restored.',
  },
} as const;
