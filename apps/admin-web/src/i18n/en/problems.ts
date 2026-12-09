/**
 * `problems`: Customer problems (`/problems`, UX_ADMIN §3.3, Inc 2/3 spec §3.1) and the customer's answer
 * chip that the Orders board, the order drawer and this page share (UX_ADMIN §3.1). Owned by the office
 * UI lane.
 *
 * Keep `as const` and the export name: i18n/index.ts imports it by name, and `t('problems:…')` is
 * type-checked. The website says "problem", never "case" (rulebook §5.3). A problem is a record only:
 * nothing here offers a refund, a charge or a correction (ADR-15).
 *
 * b1208 (U-30): the page lists every kind of problem: a customer's answer, "Customer had none" and a visit that
 * ended without the customer's answer. The row words are built in `features/problems/rows.ts`.
 */
export const problems = {
  title: 'Customer problems',
  caption: 'Customer problems, oldest first',
  loadFailed: "Couldn't load the customer problems",
  columns: {
    waiting: 'Waiting',
    order: 'Order',
    customer: 'Customer',
    /** b1208: the chip of any kind (was "Answer"). */
    problem: 'Problem',
    /** b1208: the customer's note, or what happened (was "Customer's note"). */
    details: 'Details',
  },
  /** The row's one action; it opens the dialog, so it ends with "…". */
  action: 'Mark as sorted…',
  /** Read out on each row's button, so every button names its order. */
  actionFor: 'Mark {{no}} as sorted…',
  /** The order number opens the order drawer. */
  openOrder: 'Open order {{no}}',
  quoted: '“{{note}}”',
  noNote: '—',
  /** b1208 (U-30): the Details of the other kinds. */
  details: {
    /** "Took back 1 of 3 · Kashif" (CUSTOMER_HAD_NONE). */
    hadNone: 'Took back {{taken}} of {{expected}} · {{driver}}',
    hadNoneUnnamed: 'Took back {{taken}} of {{expected}}',
    /** How a no-answer problem opened (CUSTOMER_NO_ANSWER). */
    noAnswer: {
      DRIVER: '{{driver}} finished without answer',
      DRIVER_UNNAMED: 'Finished without answer',
      TRIP_FINISHED: 'No answer by trip end',
      LINK_EXPIRED: 'No answer, link expired',
    },
    /** An answer that came after the problem opened, and how it came ("· WhatsApp link"). */
    answeredLater: '{{line}} · Answered later: {{answer}}',
    answeredLaterVia: '{{line}} · Answered later: {{answer}} · {{via}}',
    answer: {
      YES: 'All received',
      PARTLY: 'Partly received',
      NO: 'Not received',
      OTHER: 'Other problem',
    },
  },
  /** b1208 (U-30): the Customer column's muted second line, from who answered. */
  customer: {
    other: 'Other person: {{name}} · {{phone}}',
    otherUnnamed: 'Other person · {{phone}}',
    second: 'Second number',
  },
  sort: {
    title: 'Mark {{no}} as sorted?',
    note: 'What did you do?',
    confirm: 'Mark as sorted',
    toast: 'Problem on {{no}} marked as sorted.',
  },
  empty: {
    title: 'No customer problems',
  },
} as const;
