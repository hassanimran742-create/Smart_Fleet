import { FillingOrderStatus, Prisma } from '@prisma/client';
import type { DistributorDriverDto, DistributorDriversDto } from '@smartfleet/shared-types';
import {
  deriveOrderStage,
  deriveRefillStage,
  type DerivedOrderStage,
  type OrderStatusLike,
  type RefillStatusLike,
} from '@smartfleet/shared-utils';
import { AppError } from '../../common/errors/app-error';
import { DRIVING_REFILL, RUN_SHARING_MAX_HOURS } from '../drivers/on-the-road';
import { refillShortCode } from '../filling-orders/refill.mapper';
import { orderShortCode } from './orders.mapper';
import type { Db } from './support/tx';

/**
 * [launch] Which drivers a shop sees, and where (API_CONTRACT §7.3 `GET /distributor/drivers`, §7.6 tracking; ADR-29).
 * One rule for the shop app's "Your drivers" (UX_MOBILE S23) and the shop's order card (`GET /orders/:id/tracking`),
 * so the two never disagree. Computed on every request; nothing is stored or cached.
 *
 * A driver is listed for shop S while they have S's work:
 * - an order of S from the office's assignment (the owner's answer to ADR-29 question 2, 2026-12-12; until then only
 *   from "Done loading"): ASSIGNED or IN_TRANSIT on a PLANNED or IN_PROGRESS trip of theirs, so at stage
 *   DRIVER_ASSIGNED, LOADING or ON_THE_WAY ({@link LISTED_ORDER_STAGES}), until it is delivered, not delivered or
 *   cancelled, moved to another driver's trip, or sent back to "needs driver" (the office's abort takes it off the
 *   trip), and for 12 hours ({@link RUN_SHARING_MAX_HOURS}) at most after the later of its `assigned_at` and its
 *   `on_the_way_at` once it has left the store (the trip's STORE_PICKUP stop DONE, "Done loading"; until then the
 *   assignment counts alone). So an order assigned the evening before and sent out in the morning is listed again
 *   for 12 hours once it leaves, as it was before 2026-12-12, when the 12 hours ran from `on_the_way_at` only (with
 *   the store stop DONE). `assigned_at` is that assignment's own time:
 *   the one assignment path (`OrdersService.assignDriver`, also behind the automatic dispatch) writes it with the trip
 *   whether the order gets a new trip, joins the driver's open one or moves from another driver, and the abort clears
 *   both, so a moved order starts over with its new driver. Not the trip's `planned_at`: an order that joins an open
 *   trip came later. The 0.1.0 driver app's IN_TRANSIT tap with nothing loaded writes `on_the_way_at` but leaves the
 *   store stop open, so it changes only the stage and never starts the 12 hours again;
 * - a refill of S on the road ({@link DRIVING_REFILL}, from "Leave store") with no cylinder received back, for 12
 *   hours after its first pickup at most, and {@link SHOP_REFILL_AFTER_FILL_MAX_HOURS} hours after its last fill.
 *
 * Their position (and every distance) is sent only when, in the same statement: P1 their phone reported it in the
 * last {@link SHOP_POSITION_MAX_AGE_MINUTES} minutes; P2 at or after the earliest start of S's listed work on them (an
 * order's `assigned_at`; a refill's first pickup), so never a report from before the office gave them S's order; P3
 * they are doing no other distributor's work, however long it has been going on: (a) no trip of theirs IN_PROGRESS
 * with another distributor's order still ASSIGNED or IN_TRANSIT (so a driver given S's order while still delivering
 * another shop's is listed with no position), (b) no other distributor's refill of theirs picked up (ASSIGNED to
 * FILLED) with no line RETURNED; P4 the report came at least {@link AFTER_OTHER_SHOP_MINUTES} minutes after their last
 * work for another distributor ended (an order of their trips delivered, not delivered or cancelled; a cylinder of
 * their refill received back), so a report from that work, or from its last door or store, never shows once P3 stops
 * hiding it.
 * Otherwise `position` and every `distanceM` are null and the driver stays listed with S's rows. A hidden position is
 * never even selected. Never another shop's work, never a history, never a time of day.
 */

/**
 * [launch C-S3] The oldest driver position a shop is shown. The driver app sends one at most every 15 s once the
 * phone has moved 25 m (useLiveLocation.ts), and, while the app is on screen and connected, a fresh one whenever
 * nothing went out for a minute, even when he stands still (locationHeartbeat.ts). So only a phone that stopped
 * reporting (the app closed or in the background, no signal, location off) drops off the shop's map.
 */
export const SHOP_POSITION_MAX_AGE_MINUTES = 3;

/**
 * [launch] A refill's driver leaves the shop's list this long after the refill's last fill: the refill ends only at
 * the shop's own receive scan, so a shop that scans late must not keep watching the driver.
 */
export const SHOP_REFILL_AFTER_FILL_MAX_HOURS = 2;

/**
 * [launch review] P4: a shop is shown a report only if it came at least this long after the driver's last work for
 * another distributor ended (that shop's order delivered, not delivered or cancelled, or a cylinder of its refill
 * received back). P3 hides him only while that work is open, and his phone may not report again before the next
 * poll: without P4 his last report from that work (at that shop's customer's door or its store) would show at once.
 * The minutes also cover his first reports after it, while he may still be at that door or unloading at that store.
 */
export const AFTER_OTHER_SHOP_MINUTES = 2;

/**
 * [launch; owner, 2026-12-12] The stages of a shop's order that list its driver, from the office's assignment until
 * it is delivered, not delivered or cancelled: DRIVER_ASSIGNED, LOADING from its first load scan, ON_THE_WAY from
 * "Done loading". They are the stages of an order ASSIGNED or IN_TRANSIT, the statuses {@link shopDrivers} reads. The
 * order card (`GET /orders/:id/tracking`) asks for the list only for an order at one of them on an open trip.
 */
export const LISTED_ORDER_STAGES: ReadonlySet<DerivedOrderStage> = new Set<DerivedOrderStage>(['DRIVER_ASSIGNED', 'LOADING', 'ON_THE_WAY']);

/** {@link DRIVING_REFILL} as SQL parameters: the shop's refills on the road. */
const DRIVING_REFILL_SQL = Prisma.join(DRIVING_REFILL.map((status) => Prisma.sql`${status}::"FillingOrderStatus"`));

/** Another distributor's refill from its first pickup in its store until a cylinder is received back (P3 b). */
const PICKED_REFILL_SQL = Prisma.join(
  [FillingOrderStatus.ASSIGNED, ...DRIVING_REFILL].map((status) => Prisma.sql`${status}::"FillingOrderStatus"`),
);

/**
 * P4's look-back: the last {@link SHOP_POSITION_MAX_AGE_MINUTES} + {@link AFTER_OTHER_SHOP_MINUTES} minutes, in UTC. An
 * end of other work before it can't be within P4's minutes of a report P1 still counts as fresh, so it changes no
 * answer; it keeps P4's read on the order indexes. Inline, not a sub-select, so the planner can size it.
 */
const P4_SINCE_SQL = Prisma.sql`((now() AT TIME ZONE 'UTC') - make_interval(mins => ${SHOP_POSITION_MAX_AGE_MINUTES + AFTER_OTHER_SHOP_MINUTES}::int))`;

/** One row of {@link shopDrivers}'s statement: the shop, and one job of one listed driver (all null when none). */
export interface ShopDriverRow {
  code: string | null;
  store_lat: number;
  store_lng: number;
  driver_id: string | null;
  name: string | null;
  phone: string | null;
  /** The position, already rounded to 4 decimals; null unless P1–P4 hold. */
  lat: number | null;
  lng: number | null;
  age_seconds: number | null;
  /** Metres to the order's delivery spot or, for a refill, to the store, rounded to 100; null unless P1–P4 hold. */
  distance_m: number | null;
  /** 'ORDER' or 'REFILL'. */
  kind: string | null;
  job_id: string | null;
  /** `order_no` or `refill_no`. */
  no: number | null;
  customer_name: string | null;
  status: string | null;
  /** An order's `load_started_at` (its first load scan, for the stage LOADING); null for a refill. */
  loaded_at: Date | null;
  /** An order's `on_the_way_at` (null until it leaves), a refill's `picked_up_at`. */
  on_road_at: Date | null;
}

/**
 * `GET /distributor/drivers` for one distributor, in one statement (one round trip, so the list and the position
 * checks read the same moment). 404 NOT_FOUND when the distributor is gone.
 */
export async function shopDrivers(db: Db, distributorId: string): Promise<DistributorDriversDto> {
  const rows = await db.$queryRaw<ShopDriverRow[]>`
    WITH me AS (
      SELECT d.code, st.location AS store_loc, ST_Y(st.location) AS store_lat, ST_X(st.location) AS store_lng
      FROM distributors d JOIN stores st ON st.id = d.home_store_id
      WHERE d.id = ${distributorId}::uuid
    ),
    jobs AS (
      -- The shop's orders on a driver's open trip, from the assignment: assigned_at is written with trip_id (UTC).
      -- The 12 hours run from the later of the assignment and leaving the store: on_the_way_at counts only with the
      -- store stop DONE ("Done loading"), not after the 0.1.0 app's IN_TRANSIT tap alone. GREATEST skips a NULL.
      SELECT t.driver_id, 'ORDER'::text AS kind, o.id AS job_id, o.order_no AS no, c.name AS customer_name,
             o.status::text AS status, o.assigned_at AS began, o.load_started_at AS loaded_at,
             o.on_the_way_at AS on_road_at, o.delivery_address AS target
      FROM orders o
      JOIN trips t   ON t.id = o.trip_id AND t.status IN ('PLANNED', 'IN_PROGRESS')
      JOIN clients c ON c.id = o.client_id
      WHERE o.distributor_id = ${distributorId}::uuid
        AND o.status IN ('ASSIGNED', 'IN_TRANSIT')
        AND GREATEST(o.assigned_at,
                     CASE WHEN EXISTS (SELECT 1 FROM trip_stops sp
                                       WHERE sp.trip_id = t.id AND sp.stop_type = 'STORE_PICKUP' AND sp.status = 'DONE')
                          THEN o.on_the_way_at END)
            > (now() AT TIME ZONE 'UTC') - make_interval(hours => ${RUN_SHARING_MAX_HOURS}::int)
      UNION ALL
      SELECT f.assigned_driver_id, 'REFILL', f.id, f.refill_no, NULL, f.status::text, f.picked_up_at, NULL, f.picked_up_at,
             (SELECT store_loc FROM me)
      FROM filling_orders f
      LEFT JOIN LATERAL (SELECT max(l.filled_at) AS last_fill, bool_or(l.status = 'RETURNED') AS any_back
                         FROM filling_order_cylinders l WHERE l.filling_order_id = f.id) x ON true
      WHERE f.distributor_id = ${distributorId}::uuid
        AND f.assigned_driver_id IS NOT NULL AND f.refill_no IS NOT NULL
        AND f.status IN (${DRIVING_REFILL_SQL})
        AND f.picked_up_at > (now() AT TIME ZONE 'UTC') - make_interval(hours => ${RUN_SHARING_MAX_HOURS}::int)
        AND NOT COALESCE(x.any_back, false)
        AND (x.last_fill IS NULL
             OR x.last_fill > (now() AT TIME ZONE 'UTC') - make_interval(hours => ${SHOP_REFILL_AFTER_FILL_MAX_HOURS}::int))
    ),
    -- P4's candidates, read once: another distributor's work that ended in the look-back (P4_SINCE_SQL): an order
    -- delivered, not delivered or cancelled on a driver's trip (status by status, so the order indexes serve; an order
    -- never leaves those), or a cylinder of a driver's refill received back in its store. All these times are UTC.
    ended AS MATERIALIZED (
      SELECT t3.driver_id, GREATEST(o3.delivered_at, o3.failed_at, o3.cancelled_at) AS ended_at
      FROM orders o3 JOIN trips t3 ON t3.id = o3.trip_id
      WHERE o3.distributor_id <> ${distributorId}::uuid
        AND (   (o3.status = 'DELIVERED' AND o3.delivered_at > ${P4_SINCE_SQL})
             OR (o3.status = 'FAILED' AND o3.failed_at > ${P4_SINCE_SQL})
             OR (o3.status = 'CANCELLED' AND o3.cancelled_at > ${P4_SINCE_SQL}))
      UNION ALL
      SELECT f3.assigned_driver_id, l3.returned_at
      FROM filling_order_cylinders l3 JOIN filling_orders f3 ON f3.id = l3.filling_order_id
      WHERE f3.distributor_id <> ${distributorId}::uuid AND l3.returned_at > ${P4_SINCE_SQL}
    ),
    who AS (
      SELECT d.id AS driver_id, u.name, u.phone, d.current_location AS loc, d.current_location_updated_at AS loc_at,
        ( d.current_location IS NOT NULL
          -- P1: reported in the last minutes (written with now(), so read on the same clock)
          AND d.current_location_updated_at > now() - make_interval(mins => ${SHOP_POSITION_MAX_AGE_MINUTES}::int)
          -- P2: reported at or after the start of this shop's work on them (an order's assignment, a refill's first pickup)
          AND (d.current_location_updated_at::timestamptz AT TIME ZONE 'UTC')
              >= (SELECT min(j.began) FROM jobs j WHERE j.driver_id = d.id)
          -- P3 (a): no trip of his under way with another distributor's open order, however long ago it started
          AND NOT EXISTS (
            SELECT 1 FROM trips t2 JOIN orders o2 ON o2.trip_id = t2.id
            WHERE t2.driver_id = d.id AND t2.status = 'IN_PROGRESS'
              AND o2.distributor_id <> ${distributorId}::uuid AND o2.status IN ('ASSIGNED', 'IN_TRANSIT'))
          -- P3 (b): no refill of another distributor picked up and not yet back, however long ago it was picked up
          AND NOT EXISTS (
            SELECT 1 FROM filling_orders f2
            WHERE f2.assigned_driver_id = d.id AND f2.distributor_id <> ${distributorId}::uuid
              AND f2.status IN (${PICKED_REFILL_SQL}) AND f2.picked_up_at IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM filling_order_cylinders l2
                              WHERE l2.filling_order_id = f2.id AND l2.status = 'RETURNED'))
          -- P4: reported at least a few minutes after his last work for another distributor ended
          AND NOT EXISTS (
            SELECT 1 FROM ended e
            WHERE e.driver_id = d.id
              AND e.ended_at > (d.current_location_updated_at::timestamptz AT TIME ZONE 'UTC')
                               - make_interval(mins => ${AFTER_OTHER_SHOP_MINUTES}::int))
        ) AS shown
      FROM drivers d JOIN users u ON u.id = d.user_id
      WHERE d.id IN (SELECT driver_id FROM jobs)
    )
    SELECT me.code, me.store_lat, me.store_lng, w.driver_id, w.name, w.phone,
           CASE WHEN w.shown THEN round(ST_Y(w.loc)::numeric, 4)::float8 END AS lat,
           CASE WHEN w.shown THEN round(ST_X(w.loc)::numeric, 4)::float8 END AS lng,
           CASE WHEN w.shown THEN GREATEST(0, floor(extract(epoch FROM now() - w.loc_at)))::int END AS age_seconds,
           CASE WHEN w.shown THEN round(ST_DistanceSphere(w.loc, j.target)::numeric, -2)::int END AS distance_m,
           j.kind, j.job_id, j.no, j.customer_name, j.status, j.loaded_at, j.on_road_at
    FROM me
    LEFT JOIN (jobs j JOIN who w ON w.driver_id = j.driver_id) ON true
    ORDER BY w.name, w.driver_id, j.kind, j.on_road_at NULLS LAST, j.no`;
  return toDistributorDrivers(rows);
}

type ShopOrder = DistributorDriverDto['orders'][number];
type ShopRefill = DistributorDriverDto['refills'][number];

/** The refill stages with the van on the road ({@link DRIVING_REFILL}). */
const ON_THE_ROAD_REFILL_STAGES: ReadonlySet<string> = new Set(['PICKED_UP', 'AT_STATION', 'COMING_BACK']);

function numberOrNull(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** The driver's position on a row, or null unless the statement sent all of it. */
function positionOf(row: ShopDriverRow): DistributorDriverDto['position'] {
  const lat = numberOrNull(row.lat);
  const lng = numberOrNull(row.lng);
  const ageSeconds = numberOrNull(row.age_seconds);
  return lat === null || lng === null || ageSeconds === null ? null : { lat, lng, ageSeconds };
}

/**
 * The statement's rows as the DTO (pure). Rows come one per job, the drivers by name then id: grouped by driver
 * in row order, an order kept only at a stage of {@link LISTED_ORDER_STAGES} and a refill only on the road (defence
 * in depth), a driver left with neither dropped, and `distanceM` null whenever `position` is. No row at all (no such
 * distributor) is 404 NOT_FOUND; the one row with no driver is `drivers: []`.
 */
export function toDistributorDrivers(rows: readonly ShopDriverRow[]): DistributorDriversDto {
  const first = rows[0];
  if (!first) throw new AppError('NOT_FOUND');
  const byDriver = new Map<string, DistributorDriverDto>();
  for (const row of rows) {
    if (!row.driver_id || !row.job_id) continue;
    let driver = byDriver.get(row.driver_id);
    if (!driver) {
      driver = { id: row.driver_id, name: row.name ?? '', phone: row.phone ?? '', position: positionOf(row), orders: [], refills: [] };
      byDriver.set(row.driver_id, driver);
    }
    const distanceM = driver.position ? numberOrNull(row.distance_m) : null;
    if (row.kind === 'ORDER') {
      const order = orderOf(row, first.code, distanceM);
      if (order) driver.orders.push(order);
    } else if (row.kind === 'REFILL') {
      const refill = refillOf(row, first.code, distanceM);
      if (refill) driver.refills.push(refill);
    }
  }
  return {
    store: { lat: Number(first.store_lat), lng: Number(first.store_lng) },
    drivers: [...byDriver.values()].filter((driver) => driver.orders.length > 0 || driver.refills.length > 0),
  };
}

function orderOf(row: ShopDriverRow, code: string | null, distanceM: number | null): ShopOrder | null {
  if (!row.job_id || row.no === null || !row.status) return null;
  const stage = deriveOrderStage({ status: row.status as OrderStatusLike, loadStartedAt: row.loaded_at, onTheWayAt: row.on_road_at });
  if (!LISTED_ORDER_STAGES.has(stage)) return null;
  return { id: row.job_id, shortCode: orderShortCode(code, Number(row.no)), customerName: row.customer_name ?? '', stage, distanceM };
}

function refillOf(row: ShopDriverRow, code: string | null, distanceM: number | null): ShopRefill | null {
  if (!row.job_id || !row.status) return null;
  const shortCode = refillShortCode(code, row.no === null ? null : Number(row.no));
  if (!shortCode) return null;
  const stage = deriveRefillStage({ status: row.status as RefillStatusLike, counts: { received: 0 }, increment: 3 });
  if (!ON_THE_ROAD_REFILL_STAGES.has(stage)) return null;
  return { id: row.job_id, shortCode, stage, distanceM };
}

/**
 * The shop's order card (`GET /orders/:id/tracking`): the position of the listed driver the order is with (from its
 * assignment), or null when the order isn't listed or its driver's position isn't shown.
 */
export function shopPositionForOrder(view: DistributorDriversDto, orderId: string): { lat: number; lng: number } | null {
  const driver = view.drivers.find((candidate) => candidate.orders.some((order) => order.id === orderId));
  return driver?.position ? { lat: driver.position.lat, lng: driver.position.lng } : null;
}
