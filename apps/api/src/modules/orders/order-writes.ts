import type { GiveShortReason, TakeBackShortReason } from '@smartfleet/shared-types';
import type { Tx } from './support/tx';

/**
 * The order-row writes that trip and scan steps cause (API_CONTRACT §7.7, DATA_MODEL §3.6). They live
 * with the orders module, which owns the table, and run inside the caller's transaction. Lock order is
 * always orders first, then the trip, then the cylinder, so a cancel, a reassignment, a stop step and a
 * scan racing on one order never deadlock and one of them wins. b1208: assign-driver adds its own lock after
 * the order's (the per-driver advisory lock, then the trips in id order; trips §2.5.9).
 */

/** Locks every order on a trip, in id order (`SELECT … FOR UPDATE`). Returns their ids. */
export async function lockTripOrders(tx: Tx, tripId: string): Promise<string[]> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM orders WHERE trip_id = ${tripId}::uuid ORDER BY id FOR UPDATE`;
  return rows.map((row) => row.id);
}

/** Locks one order row. False when there is no such order. */
export async function lockOrder(tx: Tx, orderId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
  return rows.length > 0;
}

/**
 * Each LOAD stamps `load_started_at` on the trip's open orders that have no stamp yet: the refund cut-off
 * under the default rule (DATA_MODEL §3.6). b1208 (change 1, R4): an order's first load scan is the first one
 * on its trip after it joined it, so an order that joins a trip whose loading has begun is stamped by the
 * next load (until then it is still refundable). Cancelled orders aren't counted, and the stamp is never
 * cleared. Call it under {@link lockTripOrders}.
 */
export async function stampLoadStarted(tx: Tx, tripId: string): Promise<number> {
  return tx.$executeRaw`
    UPDATE orders SET load_started_at = (now() AT TIME ZONE 'UTC'), updated_at = (now() AT TIME ZONE 'UTC')
    WHERE trip_id = ${tripId}::uuid AND load_started_at IS NULL
      AND status IN ('PENDING','CONFIRMED','ASSIGNED','IN_TRANSIT')`;
}

/**
 * Departing a trip's STORE_PICKUP stop puts its ASSIGNED orders on the way (IN_TRANSIT with
 * `on_the_way_at`). Starting a trip never does (§8.1).
 */
export async function markTripOrdersOnTheWay(tx: Tx, tripId: string): Promise<number> {
  return tx.$executeRaw`
    UPDATE orders SET status = 'IN_TRANSIT', on_the_way_at = COALESCE(on_the_way_at, (now() AT TIME ZONE 'UTC')), updated_at = (now() AT TIME ZONE 'UTC')
    WHERE trip_id = ${tripId}::uuid AND status = 'ASSIGNED'`;
}

/**
 * [Inc 2] The DELIVERY stop finish ("Finish visit", DATA_MODEL §4.5), and the legacy Delivered tap that
 * behaves like it: a guarded ASSIGNED or IN_TRANSIT → DELIVERED by SCANNED, `delivered_at` written once.
 * Returns `delivered_at`, or null when the order wasn't open (nothing changed). No money.
 */
export async function markOrderDeliveredByScans(tx: Tx, orderId: string, userId: string): Promise<Date | null> {
  const rows = await tx.$queryRaw<Array<{ delivered_at: Date }>>`
    UPDATE orders
    SET status = 'DELIVERED', delivered_at = (now() AT TIME ZONE 'UTC'), delivered_by_user_id = ${userId}::uuid,
        delivery_method = 'SCANNED', updated_at = (now() AT TIME ZONE 'UTC')
    WHERE id = ${orderId}::uuid AND delivered_at IS NULL AND status IN ('ASSIGNED','IN_TRANSIT')
    RETURNING delivered_at`;
  return rows[0]?.delivered_at ?? null;
}

/**
 * [Inc 2] The office's manual delivery v2 (API_CONTRACT §9.5): a guarded ASSIGNED or IN_TRANSIT →
 * DELIVERED by MANUAL with the reason. Returns `delivered_at`, or null when nothing changed. No money.
 */
export async function markOrderDeliveredManually(tx: Tx, orderId: string, userId: string, reason: string): Promise<Date | null> {
  const rows = await tx.$queryRaw<Array<{ delivered_at: Date }>>`
    UPDATE orders
    SET status = 'DELIVERED', delivered_at = (now() AT TIME ZONE 'UTC'), delivered_by_user_id = ${userId}::uuid,
        delivery_method = 'MANUAL', manual_delivery_reason = ${reason}, updated_at = (now() AT TIME ZONE 'UTC')
    WHERE id = ${orderId}::uuid AND delivered_at IS NULL AND status IN ('ASSIGNED','IN_TRANSIT')
    RETURNING delivered_at`;
  return rows[0]?.delivered_at ?? null;
}

/**
 * The office aborts a trip before anything happened on it: its ASSIGNED orders need a driver again,
 * PENDING with `trip_id` and `assigned_at` cleared (§7.7). Returns their ids.
 */
export async function releaseTripOrders(tx: Tx, tripId: string): Promise<string[]> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    UPDATE orders SET status = 'PENDING', trip_id = NULL, assigned_at = NULL, updated_at = (now() AT TIME ZONE 'UTC')
    WHERE trip_id = ${tripId}::uuid AND status = 'ASSIGNED'
    RETURNING id`;
  return rows.map((row) => row.id).sort();
}

/** b1208 (change 2): why a visit gave fewer than ordered, in codes (DATA_MODEL §1 rule 4). */
export interface GiveShortRecord {
  reasonCode: GiveShortReason;
  note: string | null;
}

/** b1208 (change 3): why a visit took back fewer than expected (the `trip_stops.notes` reason, also on the order). */
export interface TakeBackShortRecord {
  reasonCode: TakeBackShortReason;
  note: string | null;
}

/**
 * b1208 (changes 2 and 3, visit §2.5a): the visit's shortfalls on the order's own columns, so every order answer
 * reads them cheaply (`OrderDto.visitResult`): `give_short_*` when it gave fewer than ordered (the driver's
 * finish or the office's manual delivery), `take_back_short_*` when fewer came back than expected. One UPDATE,
 * writing only the parts passed (a later close of a visit a 0.1.0 tap kept open adds its take-back part). Runs in
 * the finish's transaction under the order's lock. No money.
 */
export async function recordVisitShortfalls(
  tx: Tx,
  orderId: string,
  p: { giveShort?: GiveShortRecord | null; takeBackShort?: TakeBackShortRecord | null },
): Promise<void> {
  if (!p.giveShort && !p.takeBackShort) return;
  await tx.order.update({
    where: { id: orderId },
    data: {
      ...(p.giveShort ? { giveShortReasonCode: p.giveShort.reasonCode, giveShortNote: p.giveShort.note } : {}),
      ...(p.takeBackShort ? { takeBackShortReasonCode: p.takeBackShort.reasonCode, takeBackShortNote: p.takeBackShort.note } : {}),
    },
  });
}
