/**
 * [Inc 2] `confirm.*` copy: the customer answer card on a delivered order (CUSTOMER_PAGE §10; UX_MOBILE §7.3
 * S14). Owned by the mobile-distributor lane. The chip words are the foundation's `stages.answer.*`. The card
 * is a record only: no money line, ever (ADR-15).
 *
 * b1208 (changes 4–7, BUILD_SPEC U-30, U-31): the card is view-only. The driver sends the link at the door and
 * the office resends it; the shop only watches, so there are no send words here any more. The card says who
 * answered and how it came (`by.*`), the last send while not answered (`sent.*`), and why there is no answer
 * (`noAnswer.*`). "Customer's number looks wrong." with "Fix it" opens Edit customer (navigation only).
 */
export const confirm = {
  /** The card's caption. */
  title: 'Customer answer',

  /** Waiting, and nothing has been sent yet. */
  notSent: 'Not sent yet',
  /** The last send while not answered (`lastSend`): "WhatsApp to Sana · 4:12 pm". */
  sent: {
    WHATSAPP: 'WhatsApp to {{who}} · {{time}}',
    SMS: 'Text to {{who}} · {{time}}',
    COPY: 'Office copied the link · {{time}}',
    OTHER_APP: 'Shared · {{time}}',
  },
  sending: 'Sending text to {{who}}…',
  /** A text the test server or the mock didn't send (SKIPPED). */
  textOff: 'Text to {{who}} not sent · texts are off',
  /** A text that never left (queued too long). */
  textLost: 'Text to {{who}} not sent',
  textFailed: "Text to {{who}} didn't send · {{reason}}",
  /** Who a send went to: the customer, the customer's second number, or another person. */
  who: {
    MAIN: '{{name}}',
    SECOND: "{{name}}'s second number",
    OTHER: '{{name}} · other person',
  },
  /** CUSTOMER_PAGE §8's FAILED reasons. */
  smsFailReason: {
    INVALID_NUMBER: 'the number looks wrong',
    REJECTED: 'the SMS company refused it',
    TIMEOUT: 'the SMS company did not answer',
    AUTH: 'SMS account problem',
    UNAVAILABLE: 'the SMS company is down',
    UNKNOWN: 'something went wrong',
  },

  /** Why there is no answer (`noAnswer.source`). */
  noAnswer: {
    DRIVER: '{{driver}} finished without an answer',
    TRIP_FINISHED: 'No answer when the trip ended',
    LINK_EXPIRED: 'No answer, link expired',
    /** The driver's mark when his name isn't known. */
    driverUnknown: 'Finished without an answer',
  },

  /** Who answered (`answeredBy`), and how it came: nothing for the order's own link. */
  by: {
    MAIN: "Customer's number · {{phone}}",
    SECOND: 'Second number · {{phone}}',
    OTHER: 'Confirmed by other person: {{name}}, {{phone}}',
    /** b1208 review (SRV-5): another person the shop never saved, e.g. the customer's old number: no name. */
    OTHER_UNNAMED: 'Confirmed by other person: {{phone}}',
    via: {
      LINK_SHARED: 'WhatsApp link',
      LINK_SMS: 'Text link',
      SMS_REPLY: 'By text reply',
    },
  },

  /** Line 8 (U-30): the customer's main number isn't a mobile, so a text or WhatsApp can't reach it. */
  card: {
    numberWrong: "Customer's number looks wrong.",
    /** Opens Edit customer; it never sends. */
    fixNumber: 'Fix it',
  },

  /** A problem row answered by another person (S15). */
  casesOther: 'Other person: {{name}}',

  until: 'Link open until {{time}}',
  /** The reserved CANCELLED state's grey chip. */
  cancelled: 'Not needed',
  /** The customer's note, in quotes. */
  comment: '“{{comment}}”',
  /** Shown while a customer problem or a no-answer problem is open (`caseOpen`). */
  officeWillCheck: 'The office will look into it.',

  loadError: "Couldn't load the customer answer.",
} as const;
