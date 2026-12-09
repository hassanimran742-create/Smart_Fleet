import { describe, expect, it, jest } from '@jest/globals';
import type { CylinderHistoryDto, OrderDto } from '@smartfleet/shared-types';
import i18n from '../../../i18n';
import { lookupCodes } from '../../cylinders/code';
import {
  checkDelivered,
  driverGivenNotNamed,
  manualBlock,
  manualBody,
  ownerProblem,
  pickMakerChip,
  pickedCode,
  sizeProgress,
  withCountProblems,
  withPickedMaker,
  type DriverGiven,
  type ManualShort,
  type NamedCylinder,
} from '../manual';

// The app's i18n reads `import.meta`; the test stands in a real i18next with the same English resources (hoisted).
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());

const T118 = 't-11-8';
const T454 = 't-45-4';
const OURS = 'd-ahmed';
const THEIRS = 'd-bilal';

const order = {
  id: 'o1',
  shortCode: 'AG-0142',
  lines: [
    { id: 'l1', cylinderTypeId: T118, sizeLabel: '11.8 kg', fullCount: 2, expectedReturnCount: 2 },
    { id: 'l2', cylinderTypeId: T454, sizeLabel: '45.4 kg', fullCount: 1, expectedReturnCount: 0 },
  ],
  client: { id: 'c1', name: 'Sana', phone: '+923001234567' },
  trip: { id: 'trip', status: 'IN_PROGRESS', driver: { id: 'dr', name: 'Kashif', phone: '' }, vehicle: { plateNo: 'LEA-101' } },
  distributor: { id: OURS, code: 'AG', businessName: 'Ahmed Gas' },
} as unknown as OrderDto;

function chip(label: string, size: string | null, over: Partial<NamedCylinder> = {}): NamedCylinder {
  return {
    key: label.toUpperCase(),
    code: label,
    label,
    status: 'ok',
    cylinderId: `id-${label}`,
    size: size ? { id: size, label: size === T118 ? '11.8 kg' : '45.4 kg' } : null,
    problem: null,
    ...over,
  };
}

function history(over: { distributor?: { id: string; code: string; businessName: string } | undefined; shortCode?: string }): CylinderHistoryDto {
  return {
    cylinder: {
      id: 'cyl',
      code: '240225',
      shortNo: null,
      shortCode: over.shortCode ?? 'FAS 240225',
      size: { id: T118, label: '11.8 kg' },
      state: 'FULL',
      distributor: over.distributor,
    },
    holder: { type: 'STORE', label: 'Ahmed Gas Store', since: null, responsible: null },
    events: [],
  } as CylinderHistoryDto;
}

const NO_SHORT: ManualShort = { reasonCode: null, note: '' };

describe('HLD-028 "Mark delivered…" can name fewer than ordered with a reason, never more', () => {
  it('HLD-028 sizes missing ask "Or deliver fewer · why?"; with a reason the body carries giveShort', () => {
    const delivered = [chip('FAS 240225', T118)];
    const progress = sizeProgress(delivered, order);
    expect(progress.map((size) => [size.named, size.needed])).toEqual([
      [1, 2],
      [0, 1],
    ]);
    const state = { delivered, takenBack: [], progress, reason: 'NOT_SCANNED', note: '', short: NO_SHORT };
    expect(manualBlock(state)).toBe('MISSING');
    expect(manualBlock({ ...state, short: { reasonCode: 'OTHER', note: 'x' } })).toBe('SHORT_NOTE');
    const short = { ...state, short: { reasonCode: 'CUSTOMER_DID_NOT_NEED' as const, note: '' } };
    expect(manualBlock(short)).toBeNull();
    expect(manualBody(short, 'Not scanned at the store')).toEqual({
      reason: 'Not scanned at the store',
      cylinders: [{ code: 'FAS 240225' }],
      takenBack: undefined,
      giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED' },
    });
    expect(manualBody({ ...state, short: { reasonCode: 'OTHER', note: ' Gate locked ' } }, 'Other words').giveShort).toEqual({
      reasonCode: 'OTHER',
      note: 'Gate locked',
    });
    expect(i18n.t('orders:manual.short.label')).toBe('Or deliver fewer · why?');
    expect(i18n.t('orders:manual.short.reasons.CUSTOMER_DID_NOT_NEED')).toBe("Customer didn't need them");
  });

  it('HLD-028 a complete delivery sends no giveShort, whatever was picked', () => {
    const delivered = [chip('FAS 1', T118), chip('FAS 2', T118), chip('BET 3', T454)];
    const progress = sizeProgress(delivered, order);
    const state = { delivered, takenBack: [], progress, reason: 'PHONE', note: '', short: { reasonCode: 'OTHER' as const, note: 'x' } };
    expect(manualBlock(state)).toBeNull();
    expect(manualBody(state, "Driver's phone not working").giveShort).toBeUndefined();
  });

  it('HLD-028 more than the order needs is never possible: the extra chip is red', () => {
    const delivered = [chip('FAS 1', T118), chip('FAS 2', T118), chip('FAS 3', T118)];
    const view = withCountProblems(delivered, order);
    expect(view.map((item) => item.problem?.kind ?? null)).toEqual([null, null, 'TOO_MANY']);
    expect(manualBlock({ delivered: view, takenBack: [], progress: sizeProgress(view, order), reason: 'PHONE', note: '', short: NO_SHORT })).toBe('CHIPS');
  });

  it('HLD-028 what the driver already delivered counts: the body may name nothing, and counts never pass the order', () => {
    const driverGiven: DriverGiven[] = [{ label: 'FAS 7', cylinderTypeId: T118, sizeLabel: '11.8 kg' }];
    const nothing = sizeProgress([], order, driverGiven);
    expect(nothing.map((size) => size.named)).toEqual([1, 0]);
    const state = { delivered: [], takenBack: [], progress: nothing, reason: 'PHONE', note: '', short: { reasonCode: 'CUSTOMER_DID_NOT_NEED' as const, note: '' } };
    expect(manualBlock(state)).toBeNull();
    expect(manualBody(state, "Driver's phone not working").cylinders).toEqual([]);
    // Nothing named and nothing given: "Could not deliver" is the way.
    expect(manualBlock({ ...state, progress: sizeProgress([], order) })).toBe('NOTHING');
    // A chip naming the driver's own cylinder counts once; a second 11.8 kg is then one too many.
    const again = [chip('FAS 7', T118)];
    expect(driverGivenNotNamed(driverGiven, again)).toEqual([]);
    expect(withCountProblems([chip('FAS 8', T118), chip('FAS 9', T118)], order, driverGiven).map((item) => item.problem?.kind ?? null)).toEqual([
      null,
      'TOO_MANY',
    ]);
  });
});

describe('HLD-007 "Mark delivered…" reads labels, serials and old numbers, and asks which maker for a shared serial', () => {
  it('HLD-007 the placeholder names the three forms; a bare number is tried as a serial, then as an old number', () => {
    expect(i18n.t('orders:manual.numberPlaceholder')).toBe('For example FAS 240225, 240225 or AG-C0042');
    expect(lookupCodes('FAS 240225', 'AG')).toEqual(['FAS 240225']);
    expect(lookupCodes('240225', 'AG')).toEqual(['240225', 'AG-C240225']);
    expect(lookupCodes('42', 'AG')).toEqual(['AG-C0042']);
    expect(lookupCodes('ag-c42', 'AG')).toEqual(['AG-C0042']);
  });

  it('HLD-007 a serial two makers share: "240225 · pick the maker", and a pick keeps the label as the chip\'s code', () => {
    const makers = [
      { id: 'm1', name: 'Fast Gas', shortName: 'FAS' },
      { id: 'm2', name: 'Beta', shortName: 'BET' },
    ];
    const asked = pickMakerChip(chip('240225', null, { status: 'checking', cylinderId: undefined }), '240225', makers);
    expect(asked).toMatchObject({ status: 'problem', label: '240225', problem: { kind: 'PICK_MAKER', serial: '240225', makers } });
    expect(i18n.t('orders:manual.problem.PICK_MAKER')).toBe('pick the maker');
    expect(pickedCode(makers[0]!, '240225')).toBe('FAS 240225');
    const picked = withPickedMaker(asked, makers[1]!);
    expect(picked).toMatchObject({ key: 'BET 240225', code: 'BET 240225', label: 'BET 240225', status: 'checking', problem: null });
    // The body names it by its label: no maker id ever.
    expect(manualBody({ delivered: [{ ...picked, status: 'ok' }], takenBack: [], progress: [], short: NO_SHORT }, 'reason words').cylinders).toEqual([
      { code: 'BET 240225' },
    ]);
  });

  it('HLD-007 a chip that still asks for its maker stops the send', () => {
    const asked = pickMakerChip(chip('240225', null), '240225', [{ id: 'm1', name: 'Fast Gas', shortName: 'FAS' }]);
    expect(manualBlock({ delivered: [asked], takenBack: [], progress: sizeProgress([asked], order), reason: 'PHONE', note: '', short: NO_SHORT })).toBe('CHIPS');
  });

  it('HLD-007 ownerProblem compares the cylinder\'s distributor with the order\'s (a label carries no shop code)', () => {
    expect(ownerProblem(history({ distributor: { id: OURS, code: 'AG', businessName: 'Ahmed Gas' } }), order, 'AG')).toBeNull();
    expect(ownerProblem(history({ distributor: { id: THEIRS, code: 'BG', businessName: 'Bilal Gas' } }), order, 'AG')).toEqual({ kind: 'WRONG_OWNER' });
    // An older server sends no distributor: the old number's code decides.
    expect(ownerProblem(history({ distributor: undefined, shortCode: 'BG-C0042' }), order, 'AG')).toEqual({ kind: 'WRONG_OWNER' });
    expect(ownerProblem(history({ distributor: undefined, shortCode: 'FAS 240225' }), order, 'AG')).toBeNull();
    expect(checkDelivered(history({ distributor: { id: THEIRS, code: 'BG', businessName: 'Bilal Gas' } }), order, 'AG')).toEqual({ kind: 'WRONG_OWNER' });
  });
});
