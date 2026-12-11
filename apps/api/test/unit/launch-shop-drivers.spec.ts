/**
 * [launch] The shop's "Your drivers" (`GET /distributor/drivers`, API_CONTRACT §7.3; ADR-29), its pure part: the
 * statement's rows become the DTO (apps/api/src/modules/orders/shop-drivers.ts `toDistributorDrivers`), and the order
 * card takes its position from that view (`shopPositionForOrder`). Which rows the statement returns, and when a
 * position is selected at all, is pinned by the DB cases in test/orders/shop-drivers.e2e-spec.ts (SEC-042, ORD-024,
 * REF-035); here only a static check that a hidden position is never selected.
 */
import * as fs from 'fs';
import * as path from 'path';
import { AppError } from '../../src/common/errors/app-error';
import { DRIVING_REFILL, RUN_SHARING_MAX_HOURS } from '../../src/modules/drivers/on-the-road';
import {
  AFTER_OTHER_SHOP_MINUTES,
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
    on_road_at: null,
    ...over,
  };
}

function orderRow(id: string, no: number, over: Partial<ShopDriverRow> = {}): ShopDriverRow {
  return row({ ...KASHIF, ...SHOWN, kind: 'ORDER', job_id: id, no, customer_name: 'Sana', status: 'IN_TRANSIT', on_road_at: ON_THE_WAY_AT, distance_m: 1000, ...over });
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

  it('ORD-024 an order that does not derive ON_THE_WAY is dropped, and a driver left with nothing is dropped', () => {
    const view = toDistributorDrivers([
      orderRow(X1, 142, { status: 'ASSIGNED', on_road_at: null }),
      orderRow(X2, 143, { status: 'DELIVERED' }),
      refillRow(R7, 7, 'EMPTIES_PICKED', { ...IMRAN }),
    ]);
    expect(view.drivers.map((driver) => driver.name)).toEqual(['Imran']);
    // ASSIGNED with on_the_way_at (the store stop departed) is on the way.
    expect(toDistributorDrivers([orderRow(X1, 142, { status: 'ASSIGNED' })]).drivers[0].orders[0].stage).toBe('ON_THE_WAY');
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

  it('SEC-042 the position of the driver carrying that order; null for an order not listed or a driver without a position', () => {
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

  it('SEC-042 the limits: 3 minutes fresh, 12 hours on the road (the background sharing\'s), 2 hours after a refill\'s last fill, 2 minutes after another shop\'s work', () => {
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
    // [launch review] The 12 hours bound only the shop's own listing (an order on the way, a refill picked up), never
    // the hiding: another shop's work hides his position however long it has been going on (P3 fails closed).
    expect(sql.match(/make_interval\(hours => \$\{RUN_SHARING_MAX_HOURS\}::int\)/g)?.length).toBe(2);
    const who = sql.slice(sql.indexOf('\n    who AS ('), sql.lastIndexOf('\n    SELECT '));
    expect(who).not.toMatch(/RUN_SHARING_MAX_HOURS|started_at|picked_up_at >/);
  });
});
