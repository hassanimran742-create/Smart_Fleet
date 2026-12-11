/**
 * `customers.*` copy: the Customers list (shop spec §K), Add customer and its delivery cost line
 * (UX_MOBILE §4 S8; §L, §M), the address picker sheet (§Q), New address (§R) and the map.
 * Owned by the mobile-distributor lane.
 *
 * Say "customer", never "client", and no zone names on any shop screen (UX_MOBILE §0; shop spec §3.5).
 */
export const customers = {
  /** S8b Customers, and New order step 1 (they share one list). */
  list: {
    title: 'Customers',
    search: 'Search name, mobile or area',
    searchA11y: 'Search customers',
    recent: 'Recent',
    all: 'All customers',
    /** The call button on a row (screen readers). */
    call: 'Call {{name}}',
    add: 'Add customer',
    /** b1208 (change 7): the edit button on a row (screen readers). */
    edit: 'Edit {{name}}',
    empty: 'No customers yet.',
    noMatch: 'No customer matches “{{query}}”.',
  },

  /** A row that can't take an order, opened in place. */
  block: {
    noPrice: 'No delivery price here yet.',
    outside: 'Outside our delivery area.',
    noAddress: 'No delivery address yet.',
    changeAddress: 'Change address',
    addAddress: 'Add address',
  },

  /** S8 Add customer. */
  add: {
    title: 'Add customer',
    step1: 'Customer details',
    step2: 'Delivery location',
    name: 'Name',
    nameRequired: "Write the customer's name.",
    mobile: 'Mobile number',
    area: 'Area',
    notes: 'Notes',
    next: 'Next',
    phoneExists: '{{name}} already has this number.',
    useExisting: 'Use {{name}}',
    save: 'Save customer',
    saving: 'Saving…',
    saved: 'Customer saved',
  },

  /** b1208 (change 7, contacts §2.14): the optional second number, in Add customer and Edit customer. */
  second: {
    label: 'Second number',
    /** AddMore's label in Edit customer when there is none yet ("+ Add second number"). */
    add: 'Add second number',
  },

  /**
   * b1208 (change 7): the other people a driver sent the link to, on Edit customer. The shop only removes
   * them; a driver can add the person again.
   */
  others: {
    title: 'Other people',
    line: '{{phone}} · Added by {{name}}',
    lineNoAdder: '{{phone}}',
    remove: 'Remove {{name}}',
    removed: '{{name}} removed',
    staff: 'Staff number',
    loadError: "Couldn't load other people.",
  },

  /**
   * [Inc 2] S15b Edit customer (`PATCH /clients/:id`): Add customer step 1 in edit mode. b1208: reached from
   * Customers (the edit button) and from the answer card's "Fix it". The field labels are `add.name`,
   * `add.mobile`, `second.label` and `add.notes`.
   */
  edit: {
    title: 'Edit customer',
    /** AddMore's label when the customer has no note yet ("+ Add note"). */
    addNote: 'Add note',
    /** The caption under the read-only address: addresses are add-only in the pilot. */
    addressNote: 'New address? Use New order.',
    save: 'Save customer',
    saving: 'Saving…',
    saved: 'Customer saved',
  },

  /** The delivery spot: search, "Use my location", the map pin, and House and street. */
  location: {
    searchPlaceholder: 'Search area or street',
    /** The button inside the search box: the search runs only on this tap (OSM's rule). */
    searchAction: 'Search',
    searching: 'Searching…',
    /**
     * [launch] Under the listed places: they come from OpenStreetMap (Nominatim), whose usage policy asks for
     * this credit. The usual English words; keep them as they are.
     */
    osmCredit: '© OpenStreetMap contributors',
    noResults: 'No places found. Tap the map instead.',
    searchFailed: "Search isn't working. Tap the map instead.",
    /** The same three lines in an app built without the map (components/AppMap.tsx). */
    noResultsNoMap: 'No places found. Try other words, or tap “Use my location” at the spot.',
    searchFailedNoMap: "Search isn't working. Tap “Use my location” at the spot.",
    locationFailedNoMap: "Couldn't find you. Try again, or search.",
    /** With the place search switched off by the office (`features.placeSearch`), with and without the map. */
    locationDeniedNoSearch: 'Allow location in phone settings, or tap the map.',
    locationDeniedNoSearchNoMap: 'Allow location in phone settings.',
    locationFailedNoSearch: "Couldn't find you. Try again, or tap the map.",
    locationFailedNoSearchNoMap: "Couldn't find you. Try again.",
    useMyLocation: 'Use my location',
    locating: 'Finding your location…',
    locationDenied: 'Allow location in phone settings, or search.',
    locationFailed: "Couldn't find you. Search or tap the map.",
    mapHint: 'Tap the map to drop the pin.',
    mapA11y: 'Map. Tap to drop the delivery pin.',
    pin: 'Delivery spot',
    house: 'House and street',
    houseRequired: 'Write the house or street.',
  },

  /** The one line under the map (S8): `GET /pricing/quote?lat&lng`. */
  cost: {
    checking: 'Checking delivery area…',
    /** One cost per order, whatever cylinders it holds (ADR-08). */
    priced: 'Delivery cost {{cost}}',
    outside: 'Outside our delivery area. Move the pin.',
    priceNotSet: 'No delivery price here yet.',
    error: "Couldn't check this spot.",
  },

  /** The address picker sheet (§Q) and New address (§R). */
  address: {
    title: 'Deliver to',
    addNew: 'New address',
    newTitle: 'New address',
    save: 'Save address',
    saving: 'Saving…',
    savedToast: 'Address saved',
    /** Read after the address that is chosen now. */
    current: 'Chosen',
  },

  /** The stand-in map (components/MapStub.tsx) for a build without the map. */
  map: {
    unavailable: 'No map in this app',
    unavailableBody: 'Search for the place above, or tap “Use my location” at the spot.',
    /** The same with the place search switched off (`features.placeSearch`). */
    unavailableBodyNoSearch: 'Tap “Use my location” at the spot.',
    selected: '{{label}} · {{lat}}, {{lng}}',
    selectedDefault: 'Selected spot',
  },
} as const;
