import { TripStopStatus, TripStopType } from '@prisma/client';
import type { ReturnState, StopProgress, StopProgressLine } from '@smartfleet/shared-types';
import type { Db } from '../orders/support/tx';
import { LOADED_ON_RUN_SQL } from './custody-moves';
import { CYLINDER_LABEL_SELECT, cylinderLabelOf } from './cylinder-codes';
import { sizeLabels } from './holders';

/** The STORE_PICKUP half of {@link StopProgress}. */
export type PickupProgress = Extract<StopProgress, { type: 'STORE_PICKUP' }>;
/** The DELIVERY half of {@link StopProgress}. */
export type DeliveryProgress = Extract<StopProgress, { type: 'DELIVERY' }>;

const OPEN_STOP: readonly string[] = [TripStopStatus.PENDING, TripStopStatus.ARRIVED];
const OPEN_TRIP: readonly string[] = ['PLANNED', 'IN_PROGRESS'];

/** What progress needs of a trip. */
export interface ProgressTrip {
  id: string;
  vehicleId: string;
  status: string;
}

/** What progress needs of a stop. */
export interface ProgressStop {
  id: string;
  type: TripStopType;
  status: string;
  orderId: string | null;
}

function byWeight(a: { weightKg: number; code: string }, b: { weightKg: number; code: string }): number {
  return a.weightKg - b.weightKg || a.code.localeCompare(b.code);
}

/**
 * The loads the trip's orders still need, per size (API_CONTRACT §9.3): `needed` is Σ fullCount of the
 * trip's orders that aren't CANCELLED or FAILED, except that a DELIVERED order needs what it was given on this
 * trip (b1208 R7: a short delivery's undelivered full rides back and never blocks a still-open load); `done`
 * counts the cylinders whose latest LOAD is on this trip and that haven't gone back into a store since: on the
 * trip's van with that LOAD (or this run's undo of a hand-over, U-15) as their last move, or handed over on
 * this trip. LOAD events themselves aren't counted, so a cylinder the store took back off the van no longer
 * counts, and spares never exceed what is needed in `doneCount`. An undo doesn't move `done`: the cylinder
 * goes from "handed over" back to "on the van".
 *
 * "Handed over on this trip" is every GIVEN row of the trip's visits, whichever holder the cylinder left:
 * after a forgotten IN the office's manual delivery may hand a cylinder straight from the home store
 * (§9.5). That order's need is met on this trip, so "Done loading" (and with it "Finish trip") can still
 * close the run (API_CONTRACT §9.12).
 */
export async function pickupProgress(db: Db, trip: ProgressTrip): Promise<PickupProgress> {
  const [needed, onVan, handedOver] = await Promise.all([
    db.$queryRaw<Array<{ type_id: string; n: number }>>`
      SELECT ol.cylinder_type_id AS type_id,
             SUM(CASE WHEN o.status = 'DELIVERED' THEN COALESCE(g.n, 0) ELSE ol.full_count END)::int AS n
      FROM order_lines ol JOIN orders o ON o.id = ol.order_id
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS n
        FROM stop_cylinders sc JOIN trip_stops ts ON ts.id = sc.trip_stop_id
        WHERE sc.order_id = o.id AND sc.cylinder_type_id = ol.cylinder_type_id AND sc.direction = 'GIVEN'
          AND ts.trip_id = ${trip.id}::uuid) g ON TRUE
      WHERE o.trip_id = ${trip.id}::uuid AND o.status NOT IN ('CANCELLED', 'FAILED')
      GROUP BY ol.cylinder_type_id`,
    db.$queryRaw<Array<{ type_id: string; n: number }>>`
      SELECT c.cylinder_type_id AS type_id, count(*)::int AS n
      FROM cylinders c JOIN cylinder_events e ON e.id = c.last_event_id
      WHERE c.custody_type = 'VEHICLE' AND c.custody_id = ${trip.vehicleId}::uuid
        AND e.event_type IN ${LOADED_ON_RUN_SQL} AND e.trip_id = ${trip.id}::uuid
      GROUP BY c.cylinder_type_id`,
    db.$queryRaw<Array<{ type_id: string; n: number }>>`
      SELECT sc.cylinder_type_id AS type_id, count(*)::int AS n
      FROM stop_cylinders sc
      JOIN trip_stops ts ON ts.id = sc.trip_stop_id
      JOIN cylinder_events e ON e.id = sc.event_id
      WHERE ts.trip_id = ${trip.id}::uuid AND sc.direction = 'GIVEN'
        AND NOT EXISTS (
          SELECT 1 FROM cylinder_events s
          WHERE s.cylinder_id = sc.cylinder_id AND s.to_custody_type = 'STORE' AND s.created_at > e.created_at)
      GROUP BY sc.cylinder_type_id`,
  ]);
  const need = new Map(needed.map((row) => [row.type_id, Number(row.n)]));
  const done = new Map<string, number>();
  for (const row of [...onVan, ...handedOver]) done.set(row.type_id, (done.get(row.type_id) ?? 0) + Number(row.n));
  const typeIds = [...new Set([...need.keys(), ...done.keys()])];
  const sizes = await sizeLabels(db, typeIds);
  const lines: StopProgressLine[] = typeIds
    .filter((id) => (need.get(id) ?? 0) > 0 || (done.get(id) ?? 0) > 0)
    .sort((a, b) => byWeight(sizes.get(a) ?? { weightKg: 0, code: a }, sizes.get(b) ?? { weightKg: 0, code: b }))
    .map((id) => ({ cylinderTypeId: id, sizeLabel: sizes.get(id)?.label ?? '', needed: need.get(id) ?? 0, done: done.get(id) ?? 0 }));
  const neededCount = lines.reduce((sum, line) => sum + line.needed, 0);
  const doneCount = lines.reduce((sum, line) => sum + Math.min(line.done, line.needed), 0);
  return { type: 'STORE_PICKUP', lines, doneCount, neededCount, complete: lines.every((line) => line.done >= line.needed) };
}

/**
 * b1208 (U-12.6): the take-back a size still expects once fewer fulls were given than ordered: a customer who
 * didn't need the 3rd full keeps the 3rd empty. `max(0, expectedReturnCount − max(0, fullCount − given))`; a
 * complete give leaves it unchanged, also when the order expects more empties than fulls.
 */
export function effectiveExpected(line: { fullCount: number; expectedReturnCount: number }, given: number): number {
  return Math.max(0, line.expectedReturnCount - Math.max(0, line.fullCount - given));
}

/**
 * A visit's two lists (API_CONTRACT §9.3): what is given against the order's lines, and what was taken
 * back: labelled cylinders with the tapped state (`items[].state` is the tap, never the cylinder's own
 * state) plus the unlabelled counts. The short take-back isn't a blocker, because "Finish visit" asks why
 * instead. b1208:
 * - `give.items` is the Delivered list (the hand-overs on this visit, oldest first), each undoable while open;
 * - `canFinish` needs the visit open and at least one given (fewer than ordered asks why, change 2);
 * - `blockers` is `DELIVERY_NONE_GIVEN {ordered}` while nothing is given;
 * - `takeBack.expected` is the effective expected of U-12.6, so it follows every give and Undo;
 * - every listed cylinder carries its label (`shortCode`) and its maker (`makerId`, change 8).
 */
export async function deliveryProgress(db: Db, trip: ProgressTrip, stop: ProgressStop): Promise<DeliveryProgress> {
  const orderId = stop.orderId;
  const [lines, rows, unlabelled] = await Promise.all([
    orderId
      ? db.orderLine.findMany({ where: { orderId }, select: { cylinderTypeId: true, fullCount: true, expectedReturnCount: true } })
      : Promise.resolve([]),
    db.stopCylinder.findMany({
      where: { tripStopId: stop.id },
      // b1208: the label's columns (CYLINDER_LABEL_SELECT): the code a scan sends, the label and the maker.
      select: { cylinderTypeId: true, direction: true, returnState: true, cylinder: { select: CYLINDER_LABEL_SELECT } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    db.stopUnlabelledReturn.findMany({ where: { tripStopId: stop.id }, select: { cylinderTypeId: true, state: true, count: true } }),
  ]);
  const sizes = await sizeLabels(db, [...lines.map((l) => l.cylinderTypeId), ...rows.map((r) => r.cylinderTypeId), ...unlabelled.map((u) => u.cylinderTypeId)]);
  const label = (id: string) => sizes.get(id)?.label ?? '';
  const given = new Map<string, number>();
  for (const row of rows) if (row.direction === 'GIVEN') given.set(row.cylinderTypeId, (given.get(row.cylinderTypeId) ?? 0) + 1);

  const giveLines: StopProgressLine[] = lines
    .map((line) => ({ cylinderTypeId: line.cylinderTypeId, sizeLabel: label(line.cylinderTypeId), needed: line.fullCount, done: given.get(line.cylinderTypeId) ?? 0 }))
    .sort((a, b) => byWeight(sizes.get(a.cylinderTypeId) ?? { weightKg: 0, code: '' }, sizes.get(b.cylinderTypeId) ?? { weightKg: 0, code: '' }));
  const neededCount = giveLines.reduce((sum, line) => sum + line.needed, 0);
  const doneCount = giveLines.reduce((sum, line) => sum + Math.min(line.done, line.needed), 0);
  const giveComplete = giveLines.every((line) => line.done >= line.needed);

  const listed = (row: (typeof rows)[number]) => ({
    // What a scan sends to name it: the old QR value, else the stamped serial (qr_code is nullable, change 8).
    code: row.cylinder.qrCode ?? row.cylinder.serial,
    shortNo: row.cylinder.shortNo,
    shortCode: cylinderLabelOf(row.cylinder),
    makerId: row.cylinder.maker?.id ?? null,
    sizeLabel: label(row.cylinderTypeId),
  });
  const giveItems = rows.filter((row) => row.direction === 'GIVEN').map((row) => ({ ...listed(row), cylinderTypeId: row.cylinderTypeId }));
  const items = rows
    .filter((row) => row.direction === 'TAKEN_BACK')
    .map((row) => ({ ...listed(row), state: (row.returnState ?? 'EMPTY') as ReturnState }));
  const unlabelledRows = unlabelled.map((row) => ({
    cylinderTypeId: row.cylinderTypeId,
    sizeLabel: label(row.cylinderTypeId),
    state: row.state as ReturnState,
    count: row.count,
  }));
  const byState: Record<ReturnState, number> = { EMPTY: 0, PART_FILLED: 0, FULL: 0 };
  for (const item of items) byState[item.state] += 1;
  for (const row of unlabelledRows) byState[row.state] += row.count;
  const count = items.length + unlabelledRows.reduce((sum, row) => sum + row.count, 0);
  // U-12.6: per size, lowered by the fulls not given (unchanged by a complete give).
  const expected = lines.reduce((sum, line) => sum + effectiveExpected(line, given.get(line.cylinderTypeId) ?? 0), 0);

  const open = OPEN_STOP.includes(stop.status) && OPEN_TRIP.includes(trip.status);
  return {
    type: 'DELIVERY',
    give: { lines: giveLines, doneCount, neededCount, complete: giveComplete, items: giveItems },
    takeBack: { expected, count, byState, items, unlabelled: unlabelledRows },
    canFinish: open && doneCount > 0,
    blockers: doneCount === 0 ? [{ code: 'DELIVERY_NONE_GIVEN', details: { ordered: neededCount } }] : [],
  };
}

/** b1208: one size of an order, for {@link shareTripLoad}: what it needs on the load and what it was given on the trip. */
export interface LoadShareLine {
  cylinderTypeId: string;
  /** R7: its full count; a DELIVERED order's own given count. */
  need: number;
  /** GIVEN rows of this order and size on the trip's visits. */
  given: number;
}

/** b1208: an order of a trip, in visit order, for {@link shareTripLoad}. */
export interface LoadShareOrder {
  orderId: string;
  /** Its visit's place on the trip (the lowest DELIVERY stop seq; missing sorts last). */
  seq: number;
  lines: readonly LoadShareLine[];
}

/**
 * b1208 (change 1, trips §2.5.5): a trip's load shared out to its orders (`OrderDto.load`, "Loaded 2 of 3"). Pure.
 * In visit order (seq, then order id), each line takes min(need, given) as its own, then up to the rest of its need
 * from its size's on-van pool (the cylinders loaded on the run and still on its van). `total` is Σ need, `done` what
 * the order got; spares beyond every need are left over.
 */
export function shareTripLoad(orders: readonly LoadShareOrder[], onVan: ReadonlyMap<string, number>): Map<string, { done: number; total: number }> {
  const pool = new Map(onVan);
  const out = new Map<string, { done: number; total: number }>();
  const ordered = [...orders].sort((a, b) => a.seq - b.seq || (a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : 0));
  for (const order of ordered) {
    let done = 0;
    let total = 0;
    for (const line of order.lines) {
      const need = Math.max(0, line.need);
      const own = Math.min(need, Math.max(0, line.given));
      const left = pool.get(line.cylinderTypeId) ?? 0;
      const fromVan = Math.min(need - own, left);
      if (fromVan > 0) pool.set(line.cylinderTypeId, left - fromVan);
      total += need;
      done += own + fromVan;
    }
    out.set(order.orderId, { done, total });
  }
  return out;
}

/**
 * b1208 (change 1, trips §2.5.5): each order's own load so far (`OrderDto.load`, "Loading · 2 of 3 loaded"), for the
 * orders that are on a trip, read in three queries for every trip at once: the trips' open orders with their need per
 * size (R7) and their own GIVEN count on the trip, their visit order, and each trip's on-van pool (cylinders loaded on
 * the run, U-15). Then {@link shareTripLoad}. Replaces the trip-wide `pickupCounts`.
 */
export async function orderLoadCounts(db: Db, orderIds: readonly string[]): Promise<Map<string, { done: number; total: number }>> {
  const wanted = new Set(orderIds);
  const ids = [...wanted];
  if (ids.length === 0) return new Map();
  const trips = await db.order.findMany({ where: { id: { in: ids }, tripId: { not: null } }, select: { tripId: true } });
  const tripIds = [...new Set(trips.map((row) => row.tripId as string))];
  if (tripIds.length === 0) return new Map();
  const [lines, seqs, onVan] = await Promise.all([
    db.$queryRaw<Array<{ trip_id: string; order_id: string; type_id: string; need: number; given: number }>>`
      SELECT o.trip_id, o.id AS order_id, ol.cylinder_type_id AS type_id,
             (CASE WHEN o.status = 'DELIVERED' THEN COALESCE(g.n, 0) ELSE ol.full_count END)::int AS need,
             COALESCE(g.n, 0)::int AS given
      FROM orders o JOIN order_lines ol ON ol.order_id = o.id
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS n
        FROM stop_cylinders sc JOIN trip_stops ts ON ts.id = sc.trip_stop_id
        WHERE sc.order_id = o.id AND sc.cylinder_type_id = ol.cylinder_type_id AND sc.direction = 'GIVEN'
          AND ts.trip_id = o.trip_id) g ON TRUE
      WHERE o.trip_id = ANY(${tripIds}::uuid[]) AND o.status NOT IN ('CANCELLED', 'FAILED')`,
    db.$queryRaw<Array<{ trip_id: string; order_id: string; seq: number }>>`
      SELECT ts.trip_id, ts.order_id, min(ts.seq)::int AS seq
      FROM trip_stops ts
      WHERE ts.trip_id = ANY(${tripIds}::uuid[]) AND ts.stop_type = 'DELIVERY' AND ts.order_id IS NOT NULL
      GROUP BY ts.trip_id, ts.order_id`,
    db.$queryRaw<Array<{ trip_id: string; type_id: string; n: number }>>`
      SELECT e.trip_id, c.cylinder_type_id AS type_id, count(*)::int AS n
      FROM cylinders c
      JOIN cylinder_events e ON e.id = c.last_event_id
      JOIN trips t ON t.id = e.trip_id
      WHERE e.trip_id = ANY(${tripIds}::uuid[]) AND e.event_type IN ${LOADED_ON_RUN_SQL}
        AND c.custody_type = 'VEHICLE' AND c.custody_id = t.vehicle_id
      GROUP BY e.trip_id, c.cylinder_type_id`,
  ]);
  const seqOf = new Map(seqs.map((row) => [`${row.trip_id}:${row.order_id}`, Number(row.seq)]));
  const out = new Map<string, { done: number; total: number }>();
  for (const tripId of tripIds) {
    const byOrder = new Map<string, LoadShareLine[]>();
    for (const row of lines) {
      if (row.trip_id !== tripId) continue;
      const list = byOrder.get(row.order_id) ?? [];
      list.push({ cylinderTypeId: row.type_id, need: Number(row.need), given: Number(row.given) });
      byOrder.set(row.order_id, list);
    }
    const pool = new Map<string, number>();
    for (const row of onVan) if (row.trip_id === tripId) pool.set(row.type_id, (pool.get(row.type_id) ?? 0) + Number(row.n));
    const shares = shareTripLoad(
      [...byOrder.entries()].map(([orderId, orderLines]) => ({
        orderId,
        seq: seqOf.get(`${tripId}:${orderId}`) ?? Number.MAX_SAFE_INTEGER,
        lines: orderLines,
      })),
      pool,
    );
    for (const [orderId, share] of shares) if (wanted.has(orderId)) out.set(orderId, share);
  }
  return out;
}

/** The progress of any stop; null for a RETURN_DROPOFF stop. */
export async function stopProgress(db: Db, trip: ProgressTrip, stop: ProgressStop): Promise<StopProgress | null> {
  if (stop.type === TripStopType.STORE_PICKUP) return pickupProgress(db, trip);
  if (stop.type === TripStopType.DELIVERY) return deliveryProgress(db, trip, stop);
  return null;
}
