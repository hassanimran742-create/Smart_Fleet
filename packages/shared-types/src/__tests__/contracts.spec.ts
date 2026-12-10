import {
  AUDIT_ACTIONS,
  AUDIT_ACTIONS_NEEDING_REASON,
  CASE_KINDS,
  CASE_LIST_TYPES,
  CASE_STATUSES,
  CONFIRM_SEND_CHANNELS,
  CONFIRMATION_ACTIONS,
  CONFIRMATION_ANSWER_SOURCES,
  CONFIRMATION_NO_ANSWER_SOURCES,
  CONFIRMATION_RECIPIENT_KINDS,
  ConfirmationAnswerSource,
  ConfirmationNoAnswerSource,
  ConfirmationRecipientKind,
  CylinderEventType,
  AlertType,
  GIVE_SHORT_REASONS,
  INBOUND_REPLY_OUTCOMES,
  InboundReplyOutcome,
  PAYMENT_ACTIONS,
  DAY_CLOSE_FIXES,
  DAY_END_ROW_ERROR_CODES,
  DAY_END_ROW_ERROR_EN,
  DAY_END_STAGES,
  DAY_SHEET_ABOUT_KEYS,
  DAY_SHEET_CYLINDER_HEADERS,
  DAY_SHEET_EXTRA_HEADERS,
  DAY_SHEET_PLACE_WORDS,
  DAY_SHEET_STATE_WORDS,
  DayClosePlace,
  ERROR_MESSAGE_EN,
  FillingOrderCylinderStatus,
  OPEN_REFILL_LINE_STATUSES,
  REFILL_ADVANCE_TARGETS,
  REFILL_SCAN_PHASES,
  CONFIRMATION_RESPONSES,
  CONFIRMATION_SHARE_VIAS,
  ConfirmationResponse,
  CORRECTION_REASONS,
  DRIVER_SCAN_ACTIONS,
  MESSAGE_FAIL_CODES,
  MESSAGE_SKIP_REASONS,
  SCAN_ACTIONS,
  SCAN_ENTRY_METHODS,
  DELIVERY_FAILURE_REASONS,
  ORDER_CANCEL_REASONS,
  ORDER_STAGES,
  SETTING_KEYS,
  STATEMENT_KINDS,
  TAKE_BACK_SHORT_REASONS,
  TOPUP_REJECT_REASONS,
  type SettingKey,
  type SettingValueMap,
} from '..';

describe('shared unions', () => {
  it('list each value once', () => {
    for (const list of [
      ORDER_STAGES,
      STATEMENT_KINDS,
      ORDER_CANCEL_REASONS,
      DELIVERY_FAILURE_REASONS,
      TOPUP_REJECT_REASONS,
      CORRECTION_REASONS,
      TAKE_BACK_SHORT_REASONS,
      AUDIT_ACTIONS,
      SETTING_KEYS,
      // Inc 2
      SCAN_ACTIONS,
      DRIVER_SCAN_ACTIONS,
      SCAN_ENTRY_METHODS,
      CONFIRMATION_RESPONSES,
      CONFIRMATION_SHARE_VIAS,
      CASE_STATUSES,
      MESSAGE_SKIP_REASONS,
      MESSAGE_FAIL_CODES,
      // Inc 3
      DAY_END_STAGES,
      DAY_CLOSE_FIXES,
      DAY_END_ROW_ERROR_CODES,
      DAY_SHEET_ABOUT_KEYS,
      DAY_SHEET_CYLINDER_HEADERS,
      DAY_SHEET_EXTRA_HEADERS,
      REFILL_SCAN_PHASES,
      REFILL_ADVANCE_TARGETS,
      // b1208
      GIVE_SHORT_REASONS,
      CASE_KINDS,
      CASE_LIST_TYPES,
      CONFIRMATION_ACTIONS,
      CONFIRM_SEND_CHANNELS,
      CONFIRMATION_RECIPIENT_KINDS,
      CONFIRMATION_ANSWER_SOURCES,
      CONFIRMATION_NO_ANSWER_SOURCES,
      INBOUND_REPLY_OUTCOMES,
      PAYMENT_ACTIONS,
    ]) {
      expect(new Set<string>(list).size).toBe(list.length);
    }
  });

  it('[Inc 3] keep the sheet words one per place and state, the open refill lines before RETURNED, and the row errors short', () => {
    expect(Object.keys(DAY_SHEET_PLACE_WORDS).sort()).toEqual(Object.values(DayClosePlace).sort());
    expect(new Set(Object.values(DAY_SHEET_PLACE_WORDS)).size).toBe(4);
    expect(Object.keys(DAY_SHEET_STATE_WORDS)).toEqual(['FULL', 'EMPTY', 'PART_FILLED', 'FAULTY']);
    expect(OPEN_REFILL_LINE_STATUSES).toEqual(Object.values(FillingOrderCylinderStatus).filter((status) => status !== 'RETURNED'));
    expect(Object.keys(DAY_END_ROW_ERROR_EN)).toEqual([...DAY_END_ROW_ERROR_CODES]);
    // b1208 (change 8): format 2 names a cylinder by its label in one "Cylinder" column and has no Extra sheet;
    // the Extra headers are format 1's, kept for old fixtures only (cylinders.md §4.3).
    expect(DAY_SHEET_CYLINDER_HEADERS[0]).toBe('Cylinder');
    expect(DAY_SHEET_EXTRA_HEADERS).toEqual(['Cylinder number', 'Size', 'State']);
    expect(ERROR_MESSAGE_EN.DAY_SHEET_ROW_ERRORS).toBe("Some rows couldn't be read. Fix them and upload again.");
  });

  it('[Inc 2] keep the driver scan actions among the scan actions, and the answers in the page order', () => {
    for (const action of DRIVER_SCAN_ACTIONS) expect(SCAN_ACTIONS).toContain(action);
    expect(CONFIRMATION_RESPONSES).toEqual(Object.values(ConfirmationResponse));
  });

  it('end every reason list with OTHER, which needs a note', () => {
    for (const list of [
      ORDER_CANCEL_REASONS,
      DELIVERY_FAILURE_REASONS,
      TOPUP_REJECT_REASONS,
      CORRECTION_REASONS,
      TAKE_BACK_SHORT_REASONS,
      GIVE_SHORT_REASONS,
    ]) {
      expect(list[list.length - 1]).toBe('OTHER');
    }
  });

  it('require a reason only on known audit actions', () => {
    for (const action of AUDIT_ACTIONS_NEEDING_REASON) expect(AUDIT_ACTIONS).toContain(action);
  });
});

describe('b1208 contracts (BUILD_SPEC §3.1)', () => {
  it('b1208 the driver undoes a hand-over with a scan: UNDO_HANDOVER is a driver scan action, HANDOVER_UNDONE an event', () => {
    expect(DRIVER_SCAN_ACTIONS).toEqual(['LOAD', 'HANDOVER', 'TAKE_BACK', 'UNDO_HANDOVER']);
    for (const action of DRIVER_SCAN_ACTIONS) expect(SCAN_ACTIONS).toContain(action);
    expect(Object.values(CylinderEventType)).toContain('HANDOVER_UNDONE');
  });

  it('b1208 the two new alert types are the new case kinds; CASES lists every kind', () => {
    expect(Object.values(AlertType)).toEqual(expect.arrayContaining(['CUSTOMER_HAD_NONE', 'CUSTOMER_NO_ANSWER']));
    expect(CASE_KINDS).toEqual(['CUSTOMER_PROBLEM', 'CUSTOMER_HAD_NONE', 'CUSTOMER_NO_ANSWER']);
    expect(CASE_LIST_TYPES).toEqual(['CASES', ...CASE_KINDS]);
    for (const kind of CASE_KINDS) expect(Object.values(AlertType)).toContain(kind);
  });

  it('b1208 the confirmation lists match their enum objects, in order', () => {
    expect(CONFIRMATION_RECIPIENT_KINDS).toEqual(Object.values(ConfirmationRecipientKind));
    expect(CONFIRMATION_ANSWER_SOURCES).toEqual(Object.values(ConfirmationAnswerSource));
    expect(CONFIRMATION_NO_ANSWER_SOURCES).toEqual(Object.values(ConfirmationNoAnswerSource));
    expect(INBOUND_REPLY_OUTCOMES).toEqual(Object.values(InboundReplyOutcome));
    expect(CONFIRMATION_ACTIONS).toEqual(['SEND', 'NO_ANSWER', 'NEW_LINK', 'SHARE', 'TEST_REPLY']);
    expect(CONFIRM_SEND_CHANNELS).toEqual(['WHATSAPP', 'SMS', 'COPY']);
    expect(GIVE_SHORT_REASONS).toEqual(['CUSTOMER_DID_NOT_NEED', 'OTHER']);
    expect(PAYMENT_ACTIONS).toEqual(['APPROVE', 'REJECT', 'ADD_PROOF']);
  });

  it('b1208 adds the 10 audit actions of U-08, none needing a reason', () => {
    const added = [
      'order.handover_undo',
      'order.delivered_short',
      'confirmation.no_answer',
      'case.auto_resolve',
      'client.contact_add',
      'client.contact_remove',
      'cylinders.stamps',
      'cylinder_maker.create',
      'cylinder_maker.update',
      'topup.proof_add',
    ];
    for (const action of added) {
      expect(AUDIT_ACTIONS).toContain(action);
      expect(AUDIT_ACTIONS_NEEDING_REASON).not.toContain(action);
    }
  });

  it('b1208 the six settings sit in their groups', () => {
    const at = (key: SettingKey) => SETTING_KEYS.indexOf(key);
    expect(SETTING_KEYS.slice(at('confirmation.caseOnAnswers') + 1, at('confirmation.caseOnAnswers') + 5)).toEqual([
      'confirmation.driverSendLimit',
      'confirmation.autoSms',
      'confirmation.smsReplies.enabled',
      'confirmation.noAnswerAtTripEnd',
    ]);
    expect(SETTING_KEYS[at('topup.secondApproval') + 1]).toBe('topup.proofRequired');
    expect(SETTING_KEYS[at('dayEnd.enabled') + 1]).toBe('cylinders.shopRegistration.enabled');
  });

  it('launch: the place-search switch is the last setting', () => {
    expect(SETTING_KEYS[SETTING_KEYS.length - 1]).toBe('places.search.enabled');
  });
});

describe('settings', () => {
  it('names settings as dotted camelCase paths', () => {
    for (const key of SETTING_KEYS) expect(key).toMatch(/^[a-z][A-Za-z]*(\.[a-z][A-Za-z0-9]*)+$/);
  });

  it('types every key', () => {
    // A compile-time check: indexing the value map with every key must type-check.
    const sample: { [K in SettingKey]?: SettingValueMap[K] } = {
      'orders.deliveryStartedAt': 'FIRST_LOAD_SCAN',
      'topup.onAmountMismatch': 'CREDIT_BANK_AMOUNT',
      'wallet.maxBalancePaisa': null,
      'auth.lockedRoles': ['ADMIN', 'DISPATCHER', 'STORE_KEEPER', 'CLIENT'],
    };
    expect(Object.keys(sample).every((key) => (SETTING_KEYS as readonly string[]).includes(key))).toBe(true);
  });
});
