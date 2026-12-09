import type { AdminSummaryDto, IdName } from '@smartfleet/shared-types';
import i18n from '../../i18n';
import { formatWait } from '../../i18n/format';

/**
 * Today's "needs you" cards (UX_ADMIN §2.1, website spec W05), from `GET /admin/summary`. No React or HTTP here, so
 * the rules are unit-tested on their own (`__tests__/b1208-today.spec.ts`).
 *
 * b1208 (uploads §2.7, TOP-039): the top-ups card also says how many requests wait for the shop's screenshot, and
 * its "Oldest" is the oldest request the office can approve now (`oldestReadyAt`; an older server sends only
 * `oldestWaitingAt`). Its count, label and button are unchanged.
 */

/** A top-up waiting this long shows its wait as a warning (UX_ADMIN §2.1). */
export const TOPUP_WARN_MS = 60 * 60_000;

type MissingPrice = AdminSummaryDto['prices']['missing'][number];

type DayEndOldest = NonNullable<NonNullable<AdminSummaryDto['dayEnd']>['oldest']>;

export type TodayCard =
  | { kind: 'topups'; count: number; oldestAt: string | null; waitingForProof: number }
  | { kind: 'orders'; count: number; oldestAt: string | null }
  | { kind: 'problems'; count: number; oldestAt: string | null }
  | { kind: 'refills'; count: number; oldestAt: string | null }
  | { kind: 'dayEnd'; count: number; oldest: DayEndOldest | null }
  | { kind: 'prices'; count: number; rows: MissingPrice[]; target: string }
  | { kind: 'waiting'; count: number; distributors: IdName[] };

/**
 * The "needs you" cards, in the order of website spec W05: Top-ups, Orders, (Inc 2) Customer
 * problems, (Inc 3) Refills and Day-end, Prices, Distributors. Only cards with a count above 0 show.
 * Missing prices are one card for every distributor (the API lists active distributors only); "Set
 * prices" opens the one with the most zones missing. Distributors waiting to start are one card too.
 * The Inc 3 cards read `summary.refills` and `summary.dayEnd` (the second is absent while day-end is off).
 */
export function todayCards(summary: AdminSummaryDto): TodayCard[] {
  const cards: TodayCard[] = [];
  if (summary.topups.toCheck > 0) {
    cards.push({
      kind: 'topups',
      count: summary.topups.toCheck,
      // b1208: the oldest the office can approve now; an older server sends only the oldest waiting.
      oldestAt: summary.topups.oldestReadyAt !== undefined ? summary.topups.oldestReadyAt : summary.topups.oldestWaitingAt,
      waitingForProof: summary.topups.waitingForProof ?? 0,
    });
  }
  if (summary.orders.needsDriver > 0) {
    cards.push({ kind: 'orders', count: summary.orders.needsDriver, oldestAt: summary.orders.oldestNeedsDriverAt });
  }
  if (summary.problems && summary.problems.open > 0) {
    cards.push({ kind: 'problems', count: summary.problems.open, oldestAt: summary.problems.oldestOpenAt });
  }
  if (summary.refills && summary.refills.needsDriver > 0) {
    cards.push({ kind: 'refills', count: summary.refills.needsDriver, oldestAt: summary.refills.oldestNeedsDriverAt });
  }
  if (summary.dayEnd && summary.dayEnd.toApprove > 0) {
    cards.push({ kind: 'dayEnd', count: summary.dayEnd.toApprove, oldest: summary.dayEnd.oldest });
  }
  const missing = summary.prices.missing.filter((row) => row.zones > 0);
  if (missing.length > 0) {
    const worst = missing.reduce((best, row) => (row.zones > best.zones ? row : best));
    cards.push({
      kind: 'prices',
      count: missing.reduce((sum, row) => sum + row.zones, 0),
      rows: missing,
      target: worst.distributorId,
    });
  }
  if (summary.distributors.waitingToStart.length > 0) {
    cards.push({ kind: 'waiting', count: summary.distributors.waitingToStart.length, distributors: summary.distributors.waitingToStart });
  }
  return cards;
}

/**
 * The top-ups card's one muted detail line: "Oldest 12 min" (a warning from 60 minutes), joined by " · " with
 * "2 waiting for a screenshot" while any wait for the shop's screenshot. Null when there is nothing to say.
 */
export function topupsDetail(card: Extract<TodayCard, { kind: 'topups' }>, now: number = Date.now()): { text: string; late: boolean } | null {
  const parts: string[] = [];
  let late = false;
  if (card.oldestAt) {
    const waited = now - Date.parse(card.oldestAt);
    if (!Number.isNaN(waited)) {
      late = waited >= TOPUP_WARN_MS;
      parts.push(i18n.t('today:cards.topups.oldest', { wait: formatWait(card.oldestAt, now) }));
    }
  }
  if (card.waitingForProof > 0) parts.push(i18n.t('today:cards.topups.waitingProof', { count: card.waitingForProof }));
  return parts.length > 0 ? { text: parts.join(' · '), late } : null;
}
