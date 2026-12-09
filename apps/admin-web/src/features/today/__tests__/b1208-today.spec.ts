import { describe, expect, it, jest } from '@jest/globals';
import type { AdminSummaryDto } from '@smartfleet/shared-types';
import { todayCards, topupsDetail } from '../cards';

// The app's i18n reads `import.meta`; the test stands in a real i18next with the same English resources (hoisted).
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());

const NOW = Date.parse('2026-12-09T10:00:00.000Z');

function summary(topups: Partial<AdminSummaryDto['topups']>): AdminSummaryDto {
  return {
    topups: { toCheck: 3, oldestWaitingAt: '2026-12-09T08:00:00.000Z', approvedToday: { count: 0, totalPaisa: '0' }, ...topups },
    orders: { needsDriver: 0, oldestNeedsDriverAt: null, inProgress: 0, placedToday: 0, deliveredToday: 0, costTakenTodayPaisa: '0' },
    prices: { missing: [] },
    distributors: { waitingToStart: [] },
    drivers: { onDuty: 0, total: 0 },
  };
}

describe('TOP-039 Today\'s top-up card counts those waiting for a screenshot; "Oldest" counts only the approvable', () => {
  it('TOP-039 the card keeps its count, takes "Oldest" from the oldest request the office can approve, and says how many wait', () => {
    const [card] = todayCards(summary({ waitingForProof: 2, oldestReadyAt: '2026-12-09T09:48:00.000Z' }));
    expect(card).toEqual({ kind: 'topups', count: 3, oldestAt: '2026-12-09T09:48:00.000Z', waitingForProof: 2 });
    if (card?.kind !== 'topups') throw new Error('no top-ups card');
    expect(topupsDetail(card, NOW)).toEqual({ text: 'Oldest 12 min · 2 waiting for screenshots', late: false });
  });

  it('TOP-039 only screenshots waiting: no "Oldest", and one is "1 waiting for a screenshot"', () => {
    const [card] = todayCards(summary({ toCheck: 1, waitingForProof: 1, oldestReadyAt: null }));
    if (card?.kind !== 'topups') throw new Error('no top-ups card');
    expect(card.oldestAt).toBeNull();
    expect(topupsDetail(card, NOW)).toEqual({ text: '1 waiting for a screenshot', late: false });
  });

  it('TOP-039 an older server: "Oldest" is the oldest waiting, a late one is a warning from 60 minutes', () => {
    const [card] = todayCards(summary({}));
    if (card?.kind !== 'topups') throw new Error('no top-ups card');
    expect(card).toMatchObject({ oldestAt: '2026-12-09T08:00:00.000Z', waitingForProof: 0 });
    expect(topupsDetail(card, NOW)).toEqual({ text: 'Oldest 2 h', late: true });
  });

  it('TOP-039 nothing to check: no card', () => {
    expect(todayCards(summary({ toCheck: 0, waitingForProof: 0 }))).toEqual([]);
  });
});
