import { describe, expect, it, jest } from '@jest/globals';
import type { OrderVisitResultDto } from '@smartfleet/shared-types';
import { boardGivenLine, expectedLine, expectedOf, givenLine, hadNoneOpen, loadCounts, visitProgressOf } from '../visitLines';

// The app's i18n reads `import.meta`; the test stands in a real i18next with the same English resources (hoisted).
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());

function result(over: Partial<OrderVisitResultDto> = {}): OrderVisitResultDto {
  return { ordered: 3, given: 3, giveShort: null, expected: 3, taken: 3, takeBackShort: null, ...over };
}

const lines = [
  { id: 'l1', cylinderTypeId: 't1', sizeLabel: '11.8 kg', fullCount: 2, expectedReturnCount: 2 },
  { id: 'l2', cylinderTypeId: 't2', sizeLabel: '45.4 kg', fullCount: 1, expectedReturnCount: 1 },
];

describe('OFF-025 the board and the drawer show a short delivery and the take-back reason', () => {
  it('OFF-025 the board\'s Cylinders cell adds "2 of 3 given" only after a short delivery', () => {
    expect(boardGivenLine({ visitResult: result({ given: 2 }) })).toBe('2 of 3 given');
    expect(boardGivenLine({ visitResult: result() })).toBeNull();
    expect(boardGivenLine({ visitResult: null })).toBeNull();
    // An older server sends no visitResult: nothing extra shows.
    expect(boardGivenLine({})).toBeNull();
  });

  it('OFF-025 the drawer says why fewer were given: the reason, the note in quotes for Other, or nothing recorded', () => {
    expect(givenLine(result({ given: 2, giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED', note: null } }))).toBe(
      "2 of 3 given · Customer didn't need them",
    );
    expect(givenLine(result({ given: 1, giveShort: { reasonCode: 'OTHER', note: 'Gate was locked' } }))).toBe('1 of 3 given · “Gate was locked”');
    expect(givenLine(result({ given: 2, giveShort: null }))).toBe('2 of 3 given');
    expect(givenLine(result())).toBeNull();
    expect(givenLine(null)).toBeNull();
  });

  it('OFF-025 "3 expected · Customer had none", and "Open problem" while that problem is open', () => {
    const hadNone = result({ expected: 3, taken: 1, takeBackShort: { reasonCode: 'CUSTOMER_HAD_NONE', note: null, problemOpen: true } });
    expect(expectedLine(3, hadNone)).toBe('3 expected · Customer had none');
    expect(hadNoneOpen(hadNone)).toBe(true);
    expect(hadNoneOpen({ ...hadNone, takeBackShort: { reasonCode: 'CUSTOMER_HAD_NONE', note: null, problemOpen: false } })).toBe(false);
    expect(expectedLine(2, result({ takeBackShort: { reasonCode: 'CUSTOMER_KEPT', note: null, problemOpen: false } }))).toBe(
      '2 expected · Customer kept them',
    );
    expect(expectedLine(1, result({ takeBackShort: { reasonCode: 'OTHER', note: 'Dog in the yard', problemOpen: false } }))).toBe(
      '1 expected · “Dog in the yard”',
    );
    expect(hadNoneOpen(result({ takeBackShort: { reasonCode: 'CUSTOMER_KEPT', note: null, problemOpen: true } }))).toBe(false);
    expect(expectedLine(3, result())).toBe('3 expected');
    expect(expectedLine(0, result())).toBeNull();
  });

  it('OFF-025 the count is the effective expected once delivered (U-12.6), else the open visit\'s, else the order\'s lines', () => {
    expect(expectedOf({ lines, visitResult: result({ given: 2, expected: 2 }) }, 3)).toBe(2);
    expect(expectedOf({ lines, visitResult: null }, 2)).toBe(2);
    expect(expectedOf({ lines, visitResult: null }, undefined)).toBe(3);
  });

  it('OFF-025 the load line counts the order\'s own cylinders: its share while loading, all of them on the way', () => {
    expect(loadCounts({ stage: 'LOADING', load: { done: 1, total: 3 }, lines })).toEqual({ done: 1, total: 3 });
    expect(loadCounts({ stage: 'LOADING', load: null, lines })).toBeNull();
    expect(loadCounts({ stage: 'ON_THE_WAY', load: null, lines })).toEqual({ done: 3, total: 3 });
    expect(loadCounts({ stage: 'DELIVERED', load: null, lines })).toBeNull();
  });

  it('OFF-025 the order\'s visit is its own delivery stop on the shared trip', () => {
    const visit = { type: 'DELIVERY' as const };
    const trip = {
      stops: [
        { orderId: null, progress: { type: 'STORE_PICKUP' } },
        { orderId: 'other', progress: { type: 'DELIVERY', other: true } },
        { orderId: 'mine', progress: visit },
      ],
    } as unknown as Parameters<typeof visitProgressOf>[0];
    expect(visitProgressOf(trip, 'mine')).toBe(visit);
    expect(visitProgressOf(trip, 'none')).toBeNull();
    expect(visitProgressOf(undefined, 'mine')).toBeNull();
  });
});
