/**
 * `orders`: copy for the Orders board, the order drawer and its dialogs (UX_ADMIN §2.5, website spec
 * W27–W32). Owned by the admin-web-ops lane. Stage words are `status:order.*` and fee chips
 * `status:fee.*` (foundation).
 *
 * Keep `as const` and the export name: i18n/index.ts imports it by name, and `t('orders:…')` is
 * type-checked. Money copy never names the refund rule: refund words come from the order's own cancel
 * terms (G01-08). No text here says "on hold" (ADR-06), and an order is "not delivered", never "failed".
 */
export const orders = {
  page: {
    title: 'Orders',
    tabsLabel: 'Order lists',
    search: 'Order number, customer or phone',
    /** The distributor filter's name for screen readers. */
    distributor: 'Distributor',
    /** The first chip of the distributor filter. */
    allChip: 'All',
    /** The distributor filter as a search box (more than 5 distributors). */
    allDistributors: 'All distributors',
    caption: 'Orders',
    loadFailed: "Couldn't load the orders",
  },
  tabs: {
    needsDriver: 'Needs a driver',
    inProgress: 'In progress',
    doneToday: 'Done today',
    cancelledFailed: 'Cancelled or not delivered',
    all: 'All',
  },
  columns: {
    order: 'Order',
    status: 'Status',
    customer: 'Customer',
    cylinders: 'Cylinders',
    cost: 'Delivery cost',
    driver: 'Driver',
  },
  row: {
    assign: 'Assign driver',
    noDriver: '—',
    /** The muted line under the order number, by tab. */
    when: {
      placed: 'Placed {{ago}}',
      delivered: 'Delivered {{time}}',
      cancelled: 'Cancelled {{time}}',
      notDelivered: 'Not delivered {{time}}',
    },
    /** The muted line under the customer while every distributor's orders show. */
    zoneDistributor: '{{zone}} · {{distributor}}',
  },
  empty: {
    needsDriver: { title: 'No orders need a driver' },
    inProgress: { title: 'No orders in progress' },
    doneToday: { title: 'Nothing delivered yet today' },
    cancelledFailed: { title: 'None in the last 7 days' },
    all: { title: 'No orders yet' },
    search: {
      title: 'No orders match “{{q}}”',
      tab: 'Only {{tab}} was searched.',
    },
  },
  format: {
    cylinderLine: '{{n}} × {{size}}',
    driverVan: '{{driver}} · {{plate}}',
    storeAt: '{{store}} · {{address}}',
  },
  drawer: {
    title: 'Order {{no}}',
    subtitle: '{{distributor}} · placed {{when}}',
    subtitleNoDistributor: 'Placed {{when}}',
    subtitleDelivered: '{{distributor}} · delivered {{when}}',
    subtitleDeliveredNoDistributor: 'Delivered {{when}}',
    subtitleCancelled: '{{distributor}} · cancelled {{when}}',
    subtitleCancelledNoDistributor: 'Cancelled {{when}}',
    subtitleNotDelivered: '{{distributor}} · not delivered {{when}}',
    subtitleNotDeliveredNoDistributor: 'Not delivered {{when}}',
    loadFailed: "Couldn't load this order",
    notFound: "We couldn't find this order. It may have been removed, or the link is old.",
    sections: {
      customer: 'Customer',
      cylinders: 'Cylinders',
      cost: 'Delivery cost',
      driver: 'Driver',
      timeline: 'Timeline',
    },
    /** The outcome line at the top of a finished order: what happened to the money, and why. */
    outcome: {
      returned: '{{amount}} returned to the wallet · {{reason}}',
      returnedNoReason: '{{amount}} returned to the wallet',
      noRefund: 'No refund: delivery had started · {{reason}}',
      noRefundNoReason: 'No refund: delivery had started',
      notDelivered: '{{reason}} · The driver brings the cylinders back to the store.',
      notDeliveredNoReason: 'The driver brings the cylinders back to the store.',
    },
    customerZone: 'Zone {{zone}}',
    callCustomer: 'Call {{name}} on {{phone}}',
    cylinderTakeBack: 'Take back {{n}}',
    noTakeBack: 'Nothing to take back',
    driverNone: 'No driver yet.',
    callDriver: 'Call {{name}} on {{phone}}',
    startsAt: 'Starts at {{store}}',
    noRefund: 'Cancelling now returns nothing: delivery has started.',
    /** b1208 (contacts §2.16): the customer's second number, under the main one. */
    secondNumber: 'Second number',
    callSecond: 'Call {{name}} on the second number {{phone}}',
    /** b1208 (trips §2.8): the other customers on the order's trip, while it is open. */
    sameTrip: 'Same trip: {{names}}',
  },
  timeline: {
    placedPaid: 'Placed · {{amount}} taken from wallet',
    placed: 'Placed',
    assignedBy: 'Driver assigned (by {{name}})',
    assigned: 'Driver assigned',
    changedBy: 'Driver changed to {{driver}} (by {{name}})',
    loading: 'Loading started',
    onTheWay: 'On the way',
    delivered: 'Delivered',
    deliveredByOffice: 'Delivered · recorded by the office',
    cancelledReturned: 'Cancelled · {{amount}} returned',
    cancelledNoRefund: 'Cancelled · no refund',
    cancelled: 'Cancelled',
    failed: 'Not delivered',
    reason: 'Reason: {{reason}}',
  },
  actions: {
    assign: 'Assign driver',
    reassign: 'Change driver',
    cancel: 'Cancel order…',
    fail: 'Could not deliver…',
    manualDelivery: 'Mark delivered…',
  },
  assign: {
    title: 'Assign a driver to {{no}}',
    titleChange: 'Change driver for {{no}}',
    summary: '{{customer}} · {{cylinders}} · {{zone}}',
    startsAt: 'Starts at: {{store}}',
    noStoreTitle: 'This distributor has no store set up',
    noStoreBody: "No trip can start until the store is set up on the distributor's page.",
    changeWarning: "{{driver}}'s stop will be cancelled. Only the new driver can deliver this order.",
    driversLabel: 'Driver',
    search: 'Find a driver',
    van: 'Van {{plate}}',
    vanTrip: 'Van {{plate}} · on a trip',
    /** b1208 (trips §2.8): the driver's trip from this order's store is still loading; the order joins it. */
    vanLoading: 'Van {{plate}} · loading here',
    noVan: 'No van',
    unavailable: {
      noVan: 'No van — give one in Vans',
      onLeaveUntil: 'On leave until {{date}}',
      onLeave: 'On leave',
      offDuty: 'Off duty — change it in Drivers',
      suspended: 'Account suspended',
      notActive: "Account isn't active yet",
      current: 'Has this order now',
    },
    noDrivers: {
      title: 'No drivers yet',
      body: 'Add drivers in Drivers and give each one a van.',
    },
    driversFailed: "Couldn't load the drivers",
    offlineNote: '{{driver}} is offline. He sees it when he opens the app.',
    confirm: 'Assign to {{driver}}',
    /** b1208 (trips §2.8): the pick joins the driver's trip still loading at this order's store. */
    confirmJoin: "Add to {{driver}}'s trip",
    confirmNone: 'Assign driver',
    pickFirst: 'Pick a driver.',
    toast: '{{no}} assigned to {{driver}}',
    /** b1208: the server says the order joined the driver's open trip (`appendedToExistingTrip`). */
    toastJoined: "{{no}} added to {{driver}}'s trip",
  },
  /** b1208 (visit §2.8): the Cylinders cell's muted second line after a short delivery. */
  board: {
    givenOf: '{{given}} of {{ordered}} given',
  },
  cancel: {
    title: 'Cancel {{no}}?',
    bodyRefund: "{{amount}} goes back to {{distributor}}'s wallet.",
    bodyRefundNoName: "{{amount}} goes back to the distributor's wallet.",
    bodyNoRefund: 'Delivery has started. Cancelling now returns nothing.',
    bodyNothing: 'Nothing goes back to the wallet for this order.',
    confirmRefund: 'Cancel and return {{amount}}',
    confirmNoRefund: 'Cancel without refund',
    confirmNothing: 'Cancel order',
    reasonLabel: 'Reason',
    noteLabel: 'Note',
    notePlaceholder: 'Who asked, and why?',
    needReason: 'Pick a reason first.',
    needNote: 'Write a note of at least 5 characters.',
    /** `ORDER_HANDOVER_STARTED`, in the office's own words and button names. */
    handoverStarted: "The driver has started delivering. Use 'Could not deliver…' or 'Mark delivered…'.",
    toastReturned: '{{no}} cancelled · {{amount}} returned',
    toastNoRefund: '{{no}} cancelled · no refund',
    toastDone: '{{no}} cancelled',
    reason: {
      CUSTOMER_CANCELLED: 'Customer cancelled',
      WRONG_ORDER: 'Wrong order',
      DUPLICATE: 'Duplicate order',
      OUT_OF_STOCK: 'Out of stock at the store',
      OTHER: 'Other',
    },
  },
  fail: {
    title: 'Mark {{no}} not delivered?',
    facts: {
      money: 'No refund: {{amount}} stays paid.',
      driver: 'The driver brings the cylinders back to the store.',
    },
    notePlaceholder: 'What happened?',
    confirm: 'Mark not delivered',
    toast: '{{no}} marked not delivered.',
    reason: {
      CUSTOMER_NOT_HOME: 'Customer not home',
      CUSTOMER_REFUSED: 'Customer refused',
      WRONG_ADDRESS: 'Wrong address',
      NOT_REACHABLE: "Couldn't reach the customer",
      VAN_PROBLEM: 'Van problem',
      OTHER: 'Other',
    },
  },
  /**
   * Mark delivered by the office, naming each cylinder (Inc 2, UX_ADMIN §3.4, Inc 2/3 spec §3.3): the
   * forgotten-IN path. No money moves. A chip reads "AG-C0001 · 11.8 kg", or names its problem after "·".
   */
  manual: {
    title: 'Mark {{no}} delivered?',
    body: "Only when the driver can't scan. No money moves.",
    delivered: 'Delivered',
    sizeProgress: '{{size}} · {{done}} of {{total}}',
    /** b1208 (cylinders §8.3): a label, a serial or an old number. */
    number: 'Cylinder',
    numberPlaceholder: 'For example FAS 240225, 240225 or AG-C0042',
    /** b1208 (U-12.2): what the driver already delivered on this visit counts; it needn't be named again. */
    driverGave: 'Delivered by the driver: {{list}}',
    add: 'Add',
    addTakenBack: 'Add taken back',
    takenBack: 'Taken back',
    /** Names the state chips for screen readers: the state the next number is taken back in. */
    takenBackState: 'Taken back as',
    state: {
      EMPTY: 'Empty',
      PART_FILLED: 'Part-filled',
      FULL: 'Full',
    },
    reason: 'Reason',
    reasons: {
      NOT_SCANNED: 'Not scanned at the store',
      PHONE: "Driver's phone not working",
      OTHER: 'Other',
    },
    otherNote: 'What happened?',
    needNote: 'Write a reason of at least 10 characters.',
    stillNeeded: 'Still needed: {{list}}',
    pickReason: 'Pick a reason.',
    /** b1208 (visit §2.8): delivering fewer than ordered, with why. The code is sent; Other sends the note. */
    short: {
      label: 'Or deliver fewer · why?',
      reasons: {
        CUSTOMER_DID_NOT_NEED: "Customer didn't need them",
        OTHER: 'Other',
      },
      note: 'What happened?',
      needNote: 'Write at least 3 characters.',
    },
    /** A chip: "AG-C0001 · 11.8 kg" or "AG-C0014 · with another customer". */
    chip: '{{code}} · {{detail}}',
    checking: 'Checking {{code}}',
    remove: 'Remove {{code}}',
    confirm: 'Mark delivered',
    toast: '{{no}} delivered · cylinders moved to the customer',
    mismatch: "Some cylinders can't be used. Fix the red ones.",
    /** What is wrong with a named cylinder (from the check as it is added, or the server's refusal). */
    problem: {
      WRONG_OWNER: "another shop's cylinder",
      NOT_FULL: 'not full',
      BLOCKED: 'marked damaged or lost',
      WRONG_SIZE: "order doesn't need {{size}}",
      WITH_CUSTOMER: 'with another customer',
      ON_VAN: 'on a van, not for this trip',
      NOT_AVAILABLE: 'not in the store or on this van',
      NOT_WITH_THIS_CUSTOMER: 'not with this customer',
      LISTED_TWICE: 'listed twice',
      UNKNOWN: 'unknown cylinder',
      TOO_MANY: 'more than the order needs',
      NOT_CHECKED: "couldn't check",
      /** b1208 (cylinders §8.3): one serial, two makers: the chip offers a button per maker. */
      PICK_MAKER: 'pick the maker',
    },
  },
  /**
   * The order drawer's "Customer answer" (Inc 2, UX_ADMIN §3.2; b1208 U-30, confirm §2.9, contacts §2.16): the
   * answer chip (`status:answer.*`), who answered and how it came, the comment, the no-answer line, the last
   * send and the driver's count; "Resend link…", "Make a new link…", "Test text reply…"; the send log and the
   * text replies. Never a money line.
   */
  answer: {
    title: 'Customer answer',
    comment: '“{{comment}}”',
    /** U-30: who answered, always with how it came. */
    by: {
      MAIN: "From the customer's number · {{via}}",
      SECOND: 'From the second number · {{via}}',
      OTHER: 'Confirmed by other person: {{name}} · {{phone}} · {{via}}',
      OTHER_UNNAMED: 'Confirmed by other person: {{phone}} · {{via}}',
      NONE: "On the order's own link",
    },
    /** How an answer came (`answeredBy.source`); the Problems page uses them too ("Answered later: … · WhatsApp link"). */
    via: {
      LINK: "the order's own link",
      LINK_SMS: 'text link',
      LINK_SHARED: 'WhatsApp link',
      SMS_REPLY: 'text reply',
    },
    /** The step closed without an answer. */
    noAnswer: {
      DRIVER: '{{name}} finished without answer · {{time}}',
      DRIVER_UNNAMED: 'Finished without answer · {{time}}',
      TRIP_FINISHED: 'No answer by trip end · {{time}}',
      LINK_EXPIRED: 'No answer, link expired · {{time}}',
    },
    /** While the link is open; after "Make a new link…" on an expired link, the new end. */
    openUntil: 'Link open until {{when}}',
    notSentYet: 'Not sent yet',
    driverSends: 'Driver sent {{used}} of {{limit}}',
    /** One send, in the last-send line and in "Sends": its parts are joined with " · ". */
    send: {
      to: '{{name}} ({{phone}})',
      toOther: '{{name}}, other person ({{phone}})',
      how: {
        WHATSAPP: 'WhatsApp to {{to}}',
        SMS: 'Text to {{to}}',
      },
      howNoTo: {
        WHATSAPP: 'WhatsApp',
        SMS: 'Text',
        COPY: 'Link copied',
        /** Rows of the shop app's old share sheet (the website says distributor, UX_PRINCIPLES §5.2). */
        OTHER_APP: 'Shared from the distributor app',
      },
      by: {
        DRIVER: 'by {{name}} (driver)',
        OFFICE: 'by {{name}}',
        SHOP: 'by {{name}} (distributor)',
        SYSTEM: 'sent by itself at delivery',
      },
      byUnnamed: {
        DRIVER: 'by the driver',
        OFFICE: 'by the office',
        SHOP: 'by the distributor',
        SYSTEM: 'sent by itself at delivery',
      },
      state: {
        SENDING: 'sending…',
        NOT_SENT: 'not sent',
        TEXTS_OFF: 'not sent: texts are off',
        NOT_A_TEAM_PHONE: 'not sent: not a team phone',
        FAILED: "didn't send: {{reason}}",
      },
      oldLink: 'old link',
    },
    failReason: {
      INVALID_NUMBER: 'the number looks wrong',
      REJECTED: 'the SMS company refused it',
      TIMEOUT: 'the SMS company did not answer',
      AUTH: 'SMS account problem',
      UNAVAILABLE: 'the SMS company is down',
      UNKNOWN: 'something went wrong',
    },
    /** The folding send log (office only). */
    sends_one: 'Sends ({{count}})',
    sends_other: 'Sends ({{count}})',
    actions: {
      resend: 'Resend link…',
      newLink: 'Make a new link…',
      testReply: 'Test text reply…',
    },
    /** "Make a new link…": the old link stops; an unanswered expired link opens again (U-25). */
    newLink: {
      title: 'Make a new link for {{no}}?',
      body: 'The old link stops working.',
      confirm: 'Make new link',
      toast: 'New link made. Resend it.',
    },
    /** The texts received for this order (office only). */
    replies: {
      /** The folding list (U-30). */
      toggle_one: 'Text replies ({{count}})',
      toggle_other: 'Text replies ({{count}})',
      line: '{{time}} · {{from}} · “{{text}}”',
      lineUnknown: '{{time}} · “{{text}}”',
      /** A reply played with "Test text reply…". */
      test: 'test',
      outcome: {
        RECORDED: 'Saved as the answer',
        SAME_ANSWER: 'Same answer again',
        ALREADY_ANSWERED: 'Came after the answer',
        CLOSED: 'Came after the link closed',
        NO_MATCH: 'No order matched',
        NOT_UNDERSTOOD: 'Not understood',
        STAFF_NUMBER: 'From a staff number',
        REPLIES_OFF: 'Text replies were off',
        CONFIRMATIONS_OFF: 'Confirmation was off',
      },
    },
    /** "Resend link…" (confirm §2.9): who gets it, how, and one button named by the choice. */
    resend: {
      title: 'Resend link for {{no}}',
      sendTo: 'Send to',
      how: 'How',
      customer: 'Customer · {{phone}}',
      second: 'Second number',
      other: 'Other person · {{phone}}',
      someoneElse: 'Someone else',
      someoneElseHint: 'A name and their mobile number',
      name: 'Name',
      phone: 'Mobile number',
      blocked: {
        INVALID_NUMBER: 'Number looks wrong',
        STAFF: 'Staff number',
      },
      channel: {
        SMS: 'Text message',
        WHATSAPP: 'WhatsApp',
        COPY: 'Copy link',
      },
      textsOff: 'Texts are off',
      /** "Someone else" by text: the server said no text can reach that number now, so nothing went (b1208 review). */
      noText: "Texts can't go to {{who}} now. Nothing was sent.",
      primary: {
        SMS: 'Send text',
        WHATSAPP: 'Open WhatsApp',
        COPY: 'Copy link',
      },
      pickFirst: 'Pick who gets the link.',
      nameMissing: 'Type a name.',
      phoneInvalid: 'Enter a number like 300 1234567.',
      toast: {
        SMS: 'Text sent to {{who}}',
        WHATSAPP: 'WhatsApp opened for {{who}}',
        COPY: 'Link copied',
      },
      /** WhatsApp couldn't open a new tab (the browser blocked it): the link to open by hand. */
      openWhatsApp: 'Open WhatsApp',
      /** The link, when the browser blocks the clipboard. */
      linkLabel: 'Customer link',
    },
    /** "Test text reply…" (test servers only, contacts §2.16). */
    testReply: {
      title: 'Test text reply',
      from: 'From',
      otherNumber: 'Other number',
      otherPerson: '{{name}}, other person',
      text: 'Reply text',
      quick: {
        YES: '1 All received',
        PARTLY: '2 Partly received',
        NO: '3 Not received',
        OTHER: '4 Other problem',
      },
      send: 'Send test reply',
      toast: 'Test reply: {{outcome}}',
      pickFrom: 'Pick a number.',
      textMissing: 'Type the reply.',
    },
    /** A send's own failure when the connection drops (UX_PRINCIPLES §5.1). */
    notSent: 'Not sent. Tap again.',
    loadFailed: "Couldn't load the customer answer.",
  },
  /**
   * The Cylinders section's Inc 2 lines (UX_ADMIN §3.2), from the trip's scans: the load, what was
   * delivered and what was taken back, grouped by state.
   */
  scans: {
    /** b1208 (trips §2.8): this order's own cylinders loaded, not the trip's. */
    loaded: 'Loaded {{done}} of {{total}} · {{time}} · {{driver}}',
    delivered: 'Delivered',
    /** One delivered cylinder by number: "AG-C0001 · 11.8 kg". */
    deliveredItem: '{{no}} · {{size}}',
    /** A size given in full: "2 × 11.8 kg"; short: "11.8 kg · 1 of 2". */
    deliveredLine: '{{count}} × {{size}}',
    deliveredShort: '{{size}} · {{done}} of {{total}}',
    takenBack: 'Taken back',
    /** A taken-back cylinder with its label: "AG-C0011 · 11.8 kg". */
    takenBackItem: '{{no}} · {{size}}',
    takenBackLine: '{{count}} × {{size}}',
    noLabel: 'No label · {{count}} × {{size}}',
    expected_one: '{{count}} expected',
    expected_other: '{{count}} expected',
    /** b1208 (visit §2.8): a short delivery, and why ("2 of 3 given · Customer didn't need them"). */
    givenOf: '{{given}} of {{ordered}} given · {{reason}}',
    givenOfNoReason: '{{given}} of {{ordered}} given',
    giveReason: {
      CUSTOMER_DID_NOT_NEED: "Customer didn't need them",
      OTHER: 'Other',
    },
    /** A note in place of the reason. */
    quoted: '“{{note}}”',
    /** b1208: fewer came back than expected, and why ("3 expected · Customer had none"). */
    expectedWhy_one: '{{count}} expected · {{reason}}',
    expectedWhy_other: '{{count}} expected · {{reason}}',
    takeBackReason: {
      CUSTOMER_KEPT: 'Customer kept them',
      CUSTOMER_HAD_NONE: 'Customer had none',
      OTHER: 'Other',
    },
    /** While the order's "Customer had none" problem is open: a link to Customer problems. */
    openProblem: 'Open problem',
  },
} as const;
