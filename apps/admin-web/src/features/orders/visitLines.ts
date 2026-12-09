import type { OrderDto, OrderVisitResultDto, StopProgress, TripDetailDto } from '@smartfleet/shared-types';
import i18n from '../../i18n';

/**
 * The short lines of a visit (b1208 changes 1–3; trips §2.8, visit §2.8), shared by the Orders board and the order
 * drawer: "2 of 3 given" and why, "3 expected · Customer had none", and the order's own load. They read
 * `OrderDto.visitResult` (shop and office, DELIVERED only) and `OrderDto.load`; an older server sends neither, and
 * then nothing extra shows. No React or HTTP here (`__tests__/b1208-visit-lines.spec.ts`). Never money: a short
 * delivery is not an exception state (`OutcomeLine` is unchanged).
 */

/** A short delivery: fewer given than ordered. */
export function isShort(result: Pick<OrderVisitResultDto, 'given' | 'ordered'> | null | undefined): boolean {
  return Boolean(result && result.given < result.ordered);
}

/** The board's Cylinders cell, its muted second line: "2 of 3 given", only after a short delivery. */
export function boardGivenLine(order: Pick<OrderDto, 'visitResult'>): string | null {
  const result = order.visitResult;
  if (!result || !isShort(result)) return null;
  return i18n.t('orders:board.givenOf', { given: result.given, ordered: result.ordered });
}

/**
 * The drawer's line after the Delivered rows: "2 of 3 given · Customer didn't need them", the note in quotes for
 * Other ("2 of 3 given · “Gate was locked”"), or "2 of 3 given" when no reason was recorded. Null unless short.
 */
export function givenLine(result: OrderVisitResultDto | null | undefined): string | null {
  if (!result || !isShort(result)) return null;
  const words = { given: result.given, ordered: result.ordered };
  const short = result.giveShort;
  if (!short) return i18n.t('orders:scans.givenOfNoReason', words);
  const note = short.note?.trim();
  const reason =
    short.reasonCode === 'OTHER' && note
      ? i18n.t('orders:scans.quoted', { note })
      : short.reasonCode === 'CUSTOMER_DID_NOT_NEED' || short.reasonCode === 'OTHER'
        ? i18n.t(`orders:scans.giveReason.${short.reasonCode}`)
        : null;
  return reason ? i18n.t('orders:scans.givenOf', { ...words, reason }) : i18n.t('orders:scans.givenOfNoReason', words);
}

/**
 * The Taken back heading's count: "3 expected · Customer had none" when fewer came back than expected (the
 * driver's reason, or the note in quotes for Other), else "3 expected". `expected` is the effective expected
 * (U-12.6), lowered by the fulls not given. Null when nothing was expected and nothing came back short.
 */
export function expectedLine(expected: number, result: OrderVisitResultDto | null | undefined): string | null {
  const short = result?.takeBackShort ?? null;
  if (!short) return expected > 0 ? i18n.t('orders:scans.expected', { count: expected }) : null;
  const note = short.note?.trim();
  const reason =
    short.reasonCode === 'OTHER' && note
      ? i18n.t('orders:scans.quoted', { note })
      : short.reasonCode === 'CUSTOMER_KEPT' || short.reasonCode === 'CUSTOMER_HAD_NONE' || short.reasonCode === 'OTHER'
        ? i18n.t(`orders:scans.takeBackReason.${short.reasonCode}`)
        : null;
  return reason ? i18n.t('orders:scans.expectedWhy', { count: expected, reason }) : i18n.t('orders:scans.expected', { count: expected });
}

/** True while the order's "Customer had none" problem is open: the drawer links "Open problem". */
export function hadNoneOpen(result: OrderVisitResultDto | null | undefined): boolean {
  const short = result?.takeBackShort;
  return Boolean(short && short.reasonCode === 'CUSTOMER_HAD_NONE' && short.problemOpen);
}

/**
 * How many cylinders the drawer says were taken back against: the visit's effective expected once delivered
 * (`visitResult.expected`), else the open visit's (`takeBack.expected`, also effective), else the order's lines.
 */
export function expectedOf(order: Pick<OrderDto, 'lines' | 'visitResult'>, openVisitExpected: number | null | undefined): number {
  if (order.visitResult) return order.visitResult.expected;
  if (typeof openVisitExpected === 'number') return openVisitExpected;
  return order.lines.reduce((sum, line) => sum + line.expectedReturnCount, 0);
}

/**
 * The order's own load (trips §2.8), for "Loaded 2 of 3 · 10:40 am · Kashif": while LOADING the order's own share
 * of the trip's load (`OrderDto.load`); on the way all of its cylinders. Null in any other stage, or while the
 * server sends no load yet.
 */
export function loadCounts(order: Pick<OrderDto, 'stage' | 'load' | 'lines'>): { done: number; total: number } | null {
  if (order.stage === 'LOADING') return order.load && order.load.total > 0 ? order.load : null;
  if (order.stage === 'ON_THE_WAY') {
    const total = order.lines.reduce((sum, line) => sum + line.fullCount, 0);
    return total > 0 ? { done: total, total } : null;
  }
  return null;
}

type DeliveryProgress = Extract<StopProgress, { type: 'DELIVERY' }>;

/** This order's visit progress (its delivery stop on the trip), or null. */
export function visitProgressOf(trip: Pick<TripDetailDto, 'stops'> | null | undefined, orderId: string): DeliveryProgress | null {
  for (const stop of trip?.stops ?? []) {
    const progress = stop.progress;
    if (progress?.type === 'DELIVERY' && stop.orderId === orderId) return progress;
  }
  return null;
}
