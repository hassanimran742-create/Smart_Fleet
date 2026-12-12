/**
 * [launch] The shop's "Your drivers" (`GET /distributor/drivers`, API_CONTRACT §7.3; ADR-29), its pure part: the
 * statement's rows become the DTO (apps/api/src/modules/orders/shop-drivers.ts `toDistributorDrivers`), and the order
 * card takes its position from that view (`shopPositionForOrder`). Which rows the statement returns, and when a
 * position is selected at all, is pinned by the DB cases in test/orders/shop-drivers.e2e-spec.ts (SEC-042, ORD-024,
 * REF-035); here only static checks that a hidden position is never selected and that an order's window starts at
 * its assignment (owner, 2026-12-12), its 12 hours from the later of the assignment and leaving the store.
 */
import * as fs from 'fs';
import * as path from 'path';
import { AppError } from '../../src/common/errors/app-error';
import { DRIVING_REFILL, RUN_SHARING_MAX_HOURS } from '../../src/modules/drivers/on-the-road';
import {
  AFTER_OTHER_SHOP_MINUTES,
  LISTED_ORDER_STAGES,
  SHOP_POSITION_MAX_AGE_MINUTES,
  SHOP_REFILL_AFTER_FILL_MAX_HOURS,
  shopPositionForOrder,
  toDistributorDrivers,
  type ShopDriverRow,
} from '../../src/modules/orders/shop-drivers';

const SOURCE = fs.readFileSync(path.resolve(__dirname, '..', '..', 'src', 'modules', 'orders', 'shop-drivers.ts'), 'utf8').replace(/\r\n/g, '\n');

const KASHIF = { driver_id: '7a1c2f4e-1111-4c1d-9a4b-000000000001', name: 'Kashif', phone: '+923451000001' };
const IMRAN = { driver_id: '7a1c2f4e-2222-4c1d-9a4b-000000000002', name: 'Imran', phone: '+923451000002' };
const X1 = '0b6f3f0e-0001-4e7a-8f00-000000000142';
const X2 = '0b6f3f0e-0002-4e7a-8f00-000000000143';
const R7 = '5c0a9d21-0007-4b2e-9c00-000000000007';
const SHOWN = { lat: 31.5235, lng: 74.2235, age_seconds: 29 };
const LOADED_AT = new Date('2026-12-11T09:50:00.000Z');
const ON_THE_WAY_AT = new Date('2026-12-11T10:00:00.000Z');

/** The `me` part of every row: Ahmed Gas (AG) and its store. */
function row(over: Partial<ShopDriverRow> = {}): ShopDriverRow {
  return {
    code: 'AG',
    store_lat: 31.52,
    store_lng: 74.22,
    driver_id: null,
    name: null,
    phone: null,
    lat: null,
    lng: null,
    age_seconds: null,
    distance_m: null,
    kind: null,
    job_id: null,
    no: null,
    customer_name: null,
    status: null,
    loaded_at: null,
    on_road_at: null,
    ...over,
  };
}

function orderRow(id: string, no: number, over: Partial<ShopDriverRow> = {}): ShopDriverRow {
  return row({
    ...KASHIF,
    ...SHOWN,
    kind: 'ORDER',
    job_id: id,
    no,
    customer_name: 'Sana',
    status: 'IN_TRANSIT',
    loaded_at: LOADED_AT,
    on_road_at: ON_THE_WAY_AT,
    distance_m: 1000,
    ...over,
  });
}

function refillRow(id: string, no: number, status: string, over: Partial<ShopDriverRow> = {}): ShopDriverRow {
  return row({ ...KASHIF, ...SHOWN, kind: 'REFILL', job_id: id, no, status, on_road_at: ON_THE_WAY_AT, distance_m: 7300, ...over });
}

function codeOf(run: () => unknown): string {
  try {
    run();
    return 'returned';
  } catch (error) {
    return error instanceof AppError ? error.code : String(error);
  }
}

describe('launch "Your drivers": the rows become the DTO', () => {
  it('SEC-042 the shop with no driver out gets its store and no driver; no row at all is 404 NOT_FOUND', () => {
    expect(toDistributorDrivers([row()])).toEqual({ store: { lat: 31.52, lng: 74.22 }, drivers: [] });
    expect(codeOf(() => toDistributorDrivers([]))).toBe('NOT_FOUND');
  });

  it('ORD-024 one driver with two orders and a refill is one entry: orders and refills apart, in row order, with short codes', () => {
    const view = toDistributorDrivers([
      orderRow(X1, 142),
      orderRow(X2, 143, { customer_name: 'Usman', distance_m: 5000 }),
      refillRow(R7, 7, 'AT_STATION'),
    ]);
    expect(view).toEqual({
      store: { lat: 31.52, lng: 74.22 },
      drivers: [
        {
          id: KASHIF.driver_id,
          name: 'Kashif',
          phone: '+923451000001',
          position: { lat: 31.5235, lng: 74.2235, ageSeconds: 29 },
          orders: [
            { id: X1, shortCode: 'AG-0142', customerName: 'Sana', stage: 'ON_THE_WAY', distanceM: 1000 },
            { id: X2, shortCode: 'AG-0143', customerName: 'Usman', stage: 'ON_THE_WAY', distanceM: 5000 },
          ],
          refills: [{ id: R7, shortCode: 'AG-R007', stage: 'AT_STATION', distanceM: 7300 }],
        },
      ],
    });
  });

  it('ORD-024 two drivers stay two entries in the statement\'s order (by name, then id)', () => {
    const view = toDistributorDrivers([
      refillRow(R7, 7, 'EMPTIES_PICKED', { ...IMRAN }),
      orderRow(X1, 142),
    ]);
    expect(view.drivers.map((driver) => [driver.name, driver.orders.length, driver.refills.length])).toEqual([
      ['Imran', 0, 1],
      ['Kashif', 1, 0],
    ]);
  });

  it('ORD-024 a driver without a shown position stays listed, with no position and no distance', () => {
    const hidden = { lat: null, lng: null, age_seconds: null, distance_m: null };
    const view = toDistributorDrivers([orderRow(X1, 142, hidden), refillRow(R7, 7, 'FILLED', hidden)]);
    expect(view.drivers).toEqual([
      {
        id: KASHIF.driver_id,
        name: 'Kashif',
        phone: '+923451000001',
        position: null,
        orders: [{ id: X1, shortCode: 'AG-0142', customerName: 'Sana', stage: 'ON_THE_WAY', distanceM: null }],
        refills: [{ id: R7, shortCode: 'AG-R007', stage: 'COMING_BACK', distanceM: null }],
      },
    ]);
    // Defence in depth: a distance never goes out without the position it was measured from.
    const half = toDistributorDrivers([orderRow(X1, 142, { lat: null, lng: null, age_seconds: null, distance_m: 1000 })]);
    expect(half.drivers[0]).toMatchObject({ position: null, orders: [{ distanceM: null }] });
  });

  it('REF-035 a refill on the road reads PICKED_UP, AT_STATION or COMING_BACK; any other status is dropped', () => {
    const stages = (status: string) => toDistributorDrivers([refillRow(R7, 7, status)]).drivers.flatMap((driver) => driver.refills.map((refill) => refill.stage));
    expect(Object.fromEntries(DRIVING_REFILL.map((status) => [status, stages(status)]))).toEqual({
      EMPTIES_PICKED: ['PICKED_UP'],
      AT_STATION: ['AT_STATION'],
      FILLED: ['COMING_BACK'],
    });
    for (const status of ['PENDING', 'ASSIGNED', 'RETURNED', 'COMPLETED', 'CANCELLED', 'FAILED']) expect({ status, stages: stages(status) }).toEqual({ status, stages: [] });
    // A refill with no number (from before Inc 3) is never listed either.
    expect(toDistributorDrivers([refillRow(R7, 7, 'AT_STATION', { no: null })]).drivers).toEqual([]);
  });

  it('ORD-024 an order is kept from its assignment, at DRIVER_ASSIGNED, LOADING or ON_THE_WAY with that stage; any other stage is dropped, and so is a driver left with nothing', () => {
    const stages = (over: Partial<ShopDriverRow>) =>
      toDistributorDrivers([orderRow(X1, 142, over)]).drivers.flatMap((driver) => driver.orders.map((order) => order.stage));
    // [owner, 2026-12-12] Assigned; loading from the first load scan; on the way from "Done loading" (or the 0.1.0 tap).
    expect(stages({ status: 'ASSIGNED', loaded_at: null, on_road_at: null })).toEqual(['DRIVER_ASSIGNED']);
    expect(stages({ status: 'ASSIGNED', on_road_at: null })).toEqual(['LOADING']);
    expect(stages({ status: 'IN_TRANSIT' })).toEqual(['ON_THE_WAY']);
    expect(stages({ status: 'IN_TRANSIT', loaded_at: null })).toEqual(['ON_THE_WAY']);
    // ASSIGNED with on_the_way_at is on the way too (deriveOrderStage).
    expect(stages({ status: 'ASSIGNED' })).toEqual(['ON_THE_WAY']);
    // Waiting for a driver (never loaded nor sent off), or finished: dropped.
    for (const status of ['PENDING', 'CONFIRMED']) {
      expect({ status, stages: stages({ status, loaded_at: null, on_road_at: null }) }).toEqual({ status, stages: [] });
    }
    for (const status of ['DELIVERED', 'CANCELLED', 'FAILED']) expect({ status, stages: stages({ status }) }).toEqual({ status, stages: [] });
    expect([...LISTED_ORDER_STAGES].sort()).toEqual(['DRIVER_ASSIGNED', 'LOADING', 'ON_THE_WAY']);

    const view = toDistributorDrivers([
      orderRow(X1, 142, { status: 'DELIVERED' }),
      orderRow(X2, 143, { status: 'CANCELLED' }),
      refillRow(R7, 7, 'EMPTIES_PICKED', { ...IMRAN }),
    ]);
    expect(view.drivers.map((driver) => driver.name)).toEqual(['Imran']);
  });

  it('ORD-024 an order not yet on the way reads like one on the way: its stage, its distance while the position shows, and the order card finds its driver', () => {
    const view = toDistributorDrivers([
      orderRow(X1, 142, { status: 'IN_TRANSIT' }),
      orderRow(X2, 143, { status: 'ASSIGNED', customer_name: 'Usman', loaded_at: null, on_road_at: null, distance_m: 5000 }),
    ]);
    expect(view.drivers).toEqual([
      {
        id: KASHIF.driver_id,
        name: 'Kashif',
        phone: '+923451000001',
        position: { lat: 31.5235, lng: 74.2235, ageSeconds: 29 },
        orders: [
          { id: X1, shortCode: 'AG-0142', customerName: 'Sana', stage: 'ON_THE_WAY', distanceM: 1000 },
          { id: X2, shortCode: 'AG-0143', customerName: 'Usman', stage: 'DRIVER_ASSIGNED', distanceM: 5000 },
        ],
        refills: [],
      },
    ]);
    expect(shopPositionForOrder(view, X2)).toEqual({ lat: 31.5235, lng: 74.2235 });
  });

  it('SEC-042 every object carries exactly its keys: nothing else about the driver, no time of day', () => {
    const view = toDistributorDrivers([orderRow(X1, 142), refillRow(R7, 7, 'AT_STATION')]);
    expect(Object.keys(view).sort()).toEqual(['drivers', 'store']);
    expect(Object.keys(view.store).sort()).toEqual(['lat', 'lng']);
    const [driver] = view.drivers;
    expect(Object.keys(driver).sort()).toEqual(['id', 'name', 'orders', 'phone', 'position', 'refills']);
    expect(Object.keys(driver.position ?? {}).sort()).toEqual(['ageSeconds', 'lat', 'lng']);
    expect(Object.keys(driver.orders[0]).sort()).toEqual(['customerName', 'distanceM', 'id', 'shortCode', 'stage']);
    expect(Object.keys(driver.refills[0]).sort()).toEqual(['distanceM', 'id', 'shortCode', 'stage']);
  });
});

describe('launch the order card takes its position from the same view', () => {
  const view = toDistributorDrivers([
    refillRow(R7, 7, 'AT_STATION', { ...IMRAN, lat: null, lng: null, age_seconds: null, distance_m: null }),
    orderRow(X1, 142),
  ]);

  it('SEC-042 the position of the listed driver the order is with; null for an order not listed or a driver without a position', () => {
    expect(shopPositionForOrder(view, X1)).toEqual({ lat: 31.5235, lng: 74.2235 });
    expect(shopPositionForOrder(view, X2)).toBeNull();
    const hidden = toDistributorDrivers([orderRow(X1, 142, { lat: null, lng: null, age_seconds: null, distance_m: null })]);
    expect(shopPositionForOrder(hidden, X1)).toBeNull();
    expect(shopPositionForOrder({ store: { lat: 31.52, lng: 74.22 }, drivers: [] }, X1)).toBeNull();
  });
});

describe('launch the statement never selects a hidden position', () => {
  const sql = /\$queryRaw<ShopDriverRow\[\]>`([\s\S]*?)`;/.exec(SOURCE)?.[1] ?? '';
  const select = sql.slice(sql.lastIndexOf('\n    SELECT '));

  it('SEC-042 the coordinates, their age and every distance come only from CASE WHEN w.shown', () => {
    expect(select).toContain('FROM me');
    const reads = select.split('\n').filter((line) => /w\.loc\b|w\.loc_at|current_location/.test(line));
    expect(reads.length).toBe(4);
    for (const line of reads) expect(line.trim()).toMatch(/^CASE WHEN w\.shown THEN /);
    // The driver's position is read nowhere else: only `who` names the column, to test it and to hand it on.
    expect(sql.match(/d\.current_location\b(?!_)/g)?.length).toBe(2);
  });

  it('SEC-042 the limits: 3 minutes fresh, 12 hours listed (the background sharing\'s limit), 2 hours after a refill\'s last fill, 2 minutes after another shop\'s work', () => {
    expect({ SHOP_POSITION_MAX_AGE_MINUTES, RUN_SHARING_MAX_HOURS, SHOP_REFILL_AFTER_FILL_MAX_HOURS, AFTER_OTHER_SHOP_MINUTES }).toEqual({
      SHOP_POSITION_MAX_AGE_MINUTES: 3,
      RUN_SHARING_MAX_HOURS: 12,
      SHOP_REFILL_AFTER_FILL_MAX_HOURS: 2,
      AFTER_OTHER_SHOP_MINUTES: 2,
    });
    // Each limit reaches the statement as a parameter, never as a number typed into it.
    expect(sql).toContain('make_interval(mins => ${SHOP_POSITION_MAX_AGE_MINUTES}::int)');
    expect(sql).toContain('make_interval(hours => ${SHOP_REFILL_AFTER_FILL_MAX_HOURS}::int)');
    expect(sql.match(/make_interval\(mins => \$\{AFTER_OTHER_SHOP_MINUTES\}::int\)/g)?.length).toBe(1);
    // P4's candidates are read once, from the last P1 + P4 minutes only: an earlier end can't be within P4 minutes of
    // a report P1 still counts as fresh, so the window changes no answer and keeps the read to the order indexes.
    expect(SOURCE).toContain("const P4_SINCE_SQL = Prisma.sql`((now() AT TIME ZONE 'UTC') - make_interval(mins => ${SHOP_POSITION_MAX_AGE_MINUTES + AFTER_OTHER_SHOP_MINUTES}::int))`;");
    expect(sql.match(/\$\{P4_SINCE_SQL\}/g)?.length).toBe(4);
    expect(sql).toContain('ended AS MATERIALIZED (');
    // [launch review] The 12 hours bound only the shop's own listing (an order from the later of its assignment and
    // leaving the store, a refill from its first pickup), never the hiding: another shop's work hides the position
    // however long it has been going on (P3 fails closed).
    expect(sql.match(/make_interval\(hours => \$\{RUN_SHARING_MAX_HOURS\}::int\)/g)?.length).toBe(2);
    const who = sql.slice(sql.indexOf('\n    who AS ('), sql.lastIndexOf('\n    SELECT '));
    expect(who).not.toMatch(/RUN_SHARING_MAX_HOURS|started_at|picked_up_at >/);
  });
});

describe("launch an order's window in the statement starts at its assignment", () => {
  const sql = /\$queryRaw<ShopDriverRow\[\]>`([\s\S]*?)`;/.exec(SOURCE)?.[1] ?? '';
  const orders = sql.slice(sql.indexOf('\n    jobs AS ('), sql.indexOf('\n      UNION ALL'));

  it('ORD-024 the shop\'s orders on a driver\'s open trip, ASSIGNED or IN_TRANSIT, 12 hours after the later of assigned_at and leaving the store (on_the_way_at with the store stop DONE) at most; assigned_at also starts P2; the list doesn\'t wait for "Done loading"', () => {
    // [owner, 2026-12-12] Before, only from "Done loading" (the store stop DONE) and 12 hours after on_the_way_at.
    // Now from the assignment, and the 12 hours run from the later of the assignment and leaving the store (GREATEST
    // skips a NULL), so an order assigned the evening before is listed again once it leaves. on_the_way_at counts only
    // with the store stop DONE: the 0.1.0 app's IN_TRANSIT tap writes it with the stop still open, so the tap never
    // starts the 12 hours again (SEC-042).
    expect(orders).toContain("JOIN trips t   ON t.id = o.trip_id AND t.status IN ('PLANNED', 'IN_PROGRESS')");
    expect(orders).toContain("AND o.status IN ('ASSIGNED', 'IN_TRANSIT')");
    expect(orders.replace(/\s+/g, ' ')).toContain(
      "AND GREATEST(o.assigned_at, CASE WHEN EXISTS (SELECT 1 FROM trip_stops sp WHERE sp.trip_id = t.id AND sp.stop_type = 'STORE_PICKUP' AND sp.status = 'DONE') THEN o.on_the_way_at END) > (now() AT TIME ZONE 'UTC') - make_interval(hours => ${RUN_SHARING_MAX_HOURS}::int)",
    );
    expect(orders).toContain('o.assigned_at AS began, o.load_started_at AS loaded_at');
    // Neither time alone bounds the list, and the store stop is read only inside GREATEST, for on_the_way_at: the list
    // itself never waits for it (no "AND EXISTS" on trip_stops, as before 2026-12-12).
    expect(orders.match(/STORE_PICKUP/g)?.length).toBe(1);
    expect(orders).not.toMatch(/AND (NOT )?EXISTS \(SELECT 1 FROM trip_stops|AND o\.(assigned_at|on_the_way_at) >/);
    // P2 reads the earliest start of the shop's listed work on the driver.
    expect(sql).toContain('>= (SELECT min(j.began) FROM jobs j WHERE j.driver_id = d.id)');
  });
});
