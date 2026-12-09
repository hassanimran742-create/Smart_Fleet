/**
 * b1208 (change 8, cylinders.md §6.7): `cylinders.*` copy, the shop's Cylinders (S21), Add cylinders (S22 and
 * S22b), the Fix sheet and the month sheet. Owned by the mobile-distributor lane.
 *
 * A cylinder is its maker + the stamped serial: its label reads "FAS 240225" (an old one keeps "AG-C0042"). The
 * stamp words follow the metal: S.NO (serial), T.D (test date, stamped "12.25") and T.W (tare weight). Phone copy
 * joins them with " · " (UX_PRINCIPLES §5.1: no brackets on phones). Every counted string has a `_plural` form.
 */
export const cylinders = {
  title: 'Cylinders',
  /** S21's card. */
  inStore: 'In your store',
  /** One size's counts, joined with " · ": "12 full · 3 empty". Zero counts are left out. */
  count: {
    FULL: '{{count}} full',
    FULL_plural: '{{count}} full',
    EMPTY: '{{count}} empty',
    EMPTY_plural: '{{count}} empty',
    PART_FILLED: '{{count}} part-filled',
    PART_FILLED_plural: '{{count}} part-filled',
    FAULTY: '{{count}} damaged',
    FAULTY_plural: '{{count}} damaged',
    LOST: '{{count}} lost',
    LOST_plural: '{{count}} lost',
  },
  /** "11.8 kg · 12 full · 3 empty". */
  sizeLine: '{{size}} · {{counts}}',
  /** Cylinders in the store without stamps: they are scanned in Add cylinders to add them. */
  oldLabels: '{{count}} with old labels',
  oldLabels_plural: '{{count}} with old labels',
  oldLabelsHint: 'Scan them to add stamps.',
  empty: 'No cylinders in your store yet.',
  /** S21's main button, and S22b's header. */
  add: 'Add cylinders',

  /** A batch's state, as the segment and the batch line say it. */
  state: {
    FULL: 'Full',
    EMPTY: 'Empty',
  },

  /** S22 Add cylinders · batch: one question per block, all taps. */
  batch: {
    sameAsLast: 'Same as last time',
    maker: 'Maker',
    moreMakers: 'More makers',
    makerMissing: 'Maker not here? Call office',
    size: 'Size',
    testDate: 'Test date · T.D',
    pick: 'Pick',
    state: 'They are',
    start: 'Start scanning',
    /** "Start scanning" pressed with a block left: the first one says it. */
    need: {
      maker: 'Pick the maker.',
      size: 'Pick the size.',
      testDate: 'Pick the test date.',
    },
  },

  /** S22b Add cylinders · scan. */
  scan: {
    /** The batch line: "Fast Gas · 11.8 kg · T.D 12.25 · Full". */
    summary: '{{maker}} · {{size}} · T.D {{testDate}} · {{state}}',
    change: 'Change',
    hint: "Scan the cylinder's QR.",
    count: 'Added {{count}}',
    count_plural: 'Added {{count}}',
    serial: 'Serial · S.NO',
    serialValue: 'Serial {{serial}}',
    scanAgain: 'Scan again',
    typeSerial: 'Type serial',
    /** The serial field's keyboard toggle: letters or numbers. */
    letters: 'ABC',
    digits: '123',
    lettersA11y: 'Type letters',
    digitsA11y: 'Type numbers',
    tare: 'Tare weight · T.W',
    tarePlaceholder: 'e.g. 13.5',
    kg: 'kg',
    otherDate: 'Different test date?',
    thisDate: 'T.D {{testDate}} for this one',
    save: 'Save',
    saving: 'Saving…',
    done: 'Done',
    added: '{{label}} · {{size}} added',
    already: 'Already added · {{label}}',
    fix: 'Fix',
    otherShop: "Another shop's cylinder. Call office.",
    notSerial: "This QR isn't a serial. Type the S.NO.",
    /** An old label of this shop was scanned: it gets its stamps instead. */
    oldLabel: 'Old label {{label}} · {{size}}',
    oldLabelNoSize: 'Old label {{label}}',
    oldLabelHelp: 'Type its S.NO serial to add stamps.',
    addStamps: 'Add stamps',
    stampsAdded: '{{label}} · stamps added',
    listTitle: 'Added now',
    row: '{{label}} · T.W {{tare}}',
    /** Leaving with a card open (rule 7). */
    leave: {
      title: 'Not saved',
      body: "This cylinder isn't saved yet.",
      leave: 'Leave',
      stay: 'Stay',
    },
    /** "Done" back on S21. */
    toast: '{{count}} cylinder added',
    toast_plural: '{{count}} cylinders added',
  },

  /** The Fix sheet: the cylinder's own stamps, prefilled. */
  fix: {
    title: 'Fix {{label}}',
    save: 'Save',
    saved: 'Saved',
    back: 'Go back',
  },

  /** The month sheet (`ui/MonthPickerSheet.tsx`): T.D is a month and a year, stamped "12.25". */
  testDate: {
    title: 'Test date · T.D',
    year: 'Year',
    month: 'Month',
    older: 'Older',
    done: 'Done',
    /** By month number: `m1` … `m12` (typed keys can't be bare numbers). */
    months: {
      m1: 'Jan',
      m2: 'Feb',
      m3: 'Mar',
      m4: 'Apr',
      m5: 'May',
      m6: 'Jun',
      m7: 'Jul',
      m8: 'Aug',
      m9: 'Sep',
      m10: 'Oct',
      m11: 'Nov',
      m12: 'Dec',
    },
  },
} as const;
