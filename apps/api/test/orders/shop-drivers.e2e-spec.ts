/**
 * [launch] What a shop sees of the drivers (ADR-29): `GET /distributor/drivers` (the shop app's "Your drivers",
 * API_CONTRACT §7.3) and the shop's order card (`GET /orders/:id/tracking`, §7.6) follow one rule
 * (apps/api/src/modules/orders/shop-drivers.ts).
 *
 * - SEC-042: a shop sees only the drivers out with its own orders or refills, with only its own rows, and no
 *   position while the driver also works for another shop, however long it lasts, nor one he reported during that
 *   work or in the 2 minutes after it ended; the order card agrees; only the shop itself may ask.
 * - ORD-024: an order's driver shows from "Done loading" until the order is delivered, not delivered or cancelled
 *   (12 hours at most), with a position only when it is fresh (3 minutes) and was reported after loading began.
 * - REF-035: a refill's driver shows from "Leave store" until the store receives the first cylinder back, 12 hours
 *   at most and 2 hours after the last fill; another shop's refill on his van hides his position from its first
 *   pickup until 2 minutes after its store's last receive.
 *
 * Positions are reported over HTTP, as the driver app does; times move with SQL.
 */
import type { INestApplication } from '@nestjs/common';
import { CylinderState, FillingOrderStatus, Prisma, UserRole } from '@prisma/client';
import type { DistributorDriversDto } from '@smartfleet/shared-types';
import type { UserActor } from '../../src/common/auth/actor';
import { DistributorHomeController } from '../../src/modules/distributors/distributors.controller';
import { shopDrivers } from '../../src/modules/orders/shop-drivers';
import type { TestActor } from '../helpers/auth';
import { getTestPrisma, resetDb } from '../helpers/db';
import { describeDb } from '../helpers/describe-db';
import type { TestDistributor, TestDriver } from '../helpers/factories';
import { advanceRefill, createRefill, fillForRefill, pickUpForRefill, receiveForRefill, type TestRefill } from '../helpers/refills';
import { registerCylinders, type TestCylinder } from '../helpers/runs';
import { createStandardData, STANDARD_PHONES } from '../helpers/standard-data';
import { newKey, OrdersFixture, type OrderBody } from './support/fixture';
import { createOrdersTestApp, freshSettings } from './support/orders-app';

jest.setTimeout(180_000);

interface Point {
  lat: number;
  lng: number;
}

interface Tracking {
  status: string;
  driverLocation: Point | null;
}

/** X1's cylinders, one set per order: two 11.8 kg and one 45.4 kg (standard data). */
const X1_SETS = [
  ['AG-C0001', 'AG-C0002', 'AG-C0031'],
  ['AG-C0003', 'AG-C0004', 'AG-C0032'],
  ['AG-C0005', 'AG-C0006', 'AG-C0033'],
] as const;
/** X2's cylinders: three 15 kg. */
const X2_SET = ['AG-C0021', 'AG-C0022', 'AG-C0023'] as const;

/** Points with at most 4 decimals, so the shop gets them exactly. */
const BY_AHMED_STORE = { lat: 31.5206, lng: 74.2206 };
const ON_THE_ROAD = { lat: 31.5251, lng: 74.2251 };
const BACK_ON_THE_ROAD = { lat: 31.5277, lng: 74.2277 };
const AT_BILAL_STORE = { lat: 31.5203, lng: 74.2797 };
const BY_HINA = { lat: 31.5122, lng: 74.2788 };

describeDb("launch: the shop's drivers on the road", () => {
  let app: INestApplication;
  let f: OrdersFixture;
  /** Every answer each shop got, as sent: no other shop's data may appear in any of them. */
  let seen: Map<string, string[]>;

  beforeAll(async () => {
    app = await createOrdersTestApp();
  });

  beforeEach(async () => {
    await resetDb();
    freshSettings(app);
    f = new OrdersFixture(app, await createStandardData({ cylinders: true }));
    seen = new Map();
  });

  afterAll(async () => {
    await app?.close();
  });

  // ---------- steps ----------

  async function list(shop: TestDistributor = f.std.DA): Promise<DistributorDriversDto> {
    const res = await f.as(shop).get('/distributor/drivers').expect(200);
    // [launch review] Never kept by the phone's HTTP cache (OkHttp writes every storable GET to disk).
    expect(res.headers['cache-control']).toBe('no-store');
    seen.set(shop.id, [...(seen.get(shop.id) ?? []), res.text]);
    return res.body as DistributorDriversDto;
  }

  /** Who the shop lists: each driver with the ids of his orders and refills. */
  async function listed(shop: TestDistributor = f.std.DA): Promise<Array<[string, string[], string[]]>> {
    return (await list(shop)).drivers.map((driver) => [driver.id, driver.orders.map((order) => order.id), driver.refills.map((refill) => refill.id)]);
  }

  async function report(driver: TestDriver, at: Point): Promise<void> {
    await f.as(driver).patch(`/drivers/${driver.id}/location`).send(at).expect(200);
  }

  async function trackingOf(orderId: string, as: { actor: TestActor } = f.std.DA): Promise<Tracking> {
    const res = await f.as(as).get(`/orders/${orderId}/tracking`).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    return res.body as Tracking;
  }

  async function load(driver: TestDriver, tripId: string, codes: readonly string[]): Promise<void> {
    for (const code of codes) await f.loadScan(driver, tripId, code).expect(201);
  }

  /** "Done loading": the store stop departs and the trip's orders go on the way (API_CONTRACT §9.10). */
  async function doneLoading(driver: TestDriver, tripId: string): Promise<void> {
    const store = (await f.stops(tripId)).find((stop) => stop.stopType === 'STORE_PICKUP')!;
    await f.as(driver).patch(`/trips/stops/${store.id}/depart`).expect(200);
  }

  /** Every cylinder handed over, then the Delivered tap. */
  async function deliver(driver: TestDriver, tripId: string, orderId: string, codes: readonly string[]): Promise<void> {
    for (const code of codes) {
      await f.as(driver).post('/custody/scan').send({ qrCode: `${code}-QR`, eventType: 'DELIVERED', tripId, orderId }).expect(201);
    }
    await f.as(driver).patch(`/orders/${orderId}/status`).send({ status: 'DELIVERED' }).expect(200);
  }

  /** X1 placed and assigned to `driver`, loaded with `codes` and on the way. */
  async function x1OnTheWay(driver: TestDriver, codes: readonly string[]): Promise<{ order: OrderBody; tripId: string }> {
    const order = await f.x1();
    const { tripId } = await f.assign(order.id, driver);
    await load(driver, tripId, codes);
    await doneLoading(driver, tripId);
    return { order, tripId };
  }

  /** Bilal Gas orders 1 × 11.8 kg for Hina (BG-000n). */
  async function placeForHina(): Promise<OrderBody> {
    const res = await f
      .as(f.std.DB)
      .post('/orders')
      .set('Idempotency-Key', newKey())
      .send({ clientId: f.std.C3.id, addressId: f.std.C3.addressId, deliveryLabel: "Hina's house", lines: [{ cylinderTypeId: f.std.sizes.kg11_8, fullCount: 1, expectedReturnCount: 0 }] })
      .expect(201);
    return res.body as OrderBody;
  }

  /** The driver's last report as stored: the office's card shows it at any age. */
  async function storedPosition(driverId: string): Promise<Point | null> {
    const rows = await f.db.$queryRaw<Array<{ lat: number | null; lng: number | null }>>`
      SELECT ST_Y(current_location) AS lat, ST_X(current_location) AS lng FROM drivers WHERE id = ${driverId}::uuid`;
    return rows[0]?.lat == null ? null : { lat: Number(rows[0].lat), lng: Number(rows[0].lng) };
  }

  /** Metres from the driver's stored position to an order's delivery spot, rounded to 100 (as the server does). */
  async function metresToOrder(driverId: string, orderId: string): Promise<number> {
    const rows = await f.db.$queryRaw<Array<{ m: number }>>`
      SELECT round(ST_DistanceSphere(d.current_location, o.delivery_address)::numeric, -2)::int AS m
      FROM drivers d, orders o WHERE d.id = ${driverId}::uuid AND o.id = ${orderId}::uuid`;
    return Number(rows[0].m);
  }

  /** Metres from the driver's stored position to a shop's store, rounded to 100. */
  async function metresToStore(driverId: string, shop: TestDistributor): Promise<number> {
    const rows = await f.db.$queryRaw<Array<{ m: number }>>`
      SELECT round(ST_DistanceSphere(d.current_location, s.location)::numeric, -2)::int AS m
      FROM drivers d, stores s WHERE d.id = ${driverId}::uuid AND s.id = ${shop.homeStoreId}::uuid`;
    return Number(rows[0].m);
  }

  /**
   * The shop's order card agrees with its list: the position of the listed driver carrying the order, or null;
   * the office's card has the driver's last report, whatever the shop is shown.
   */
  async function expectCardsAgree(orderId: string, view: DistributorDriversDto, driverId: string, shop: TestDistributor = f.std.DA): Promise<void> {
    const carrier = view.drivers.find((driver) => driver.orders.some((order) => order.id === orderId));
    const shown = carrier?.position ? { lat: carrier.position.lat, lng: carrier.position.lng } : null;
    expect((await trackingOf(orderId, shop)).driverLocation).toEqual(shown);
    expect((await trackingOf(orderId, f.std.SA1)).driverLocation).toEqual(await storedPosition(driverId));
  }

  // ---------- SEC-042 ----------

  it('SEC-042 a shop sees only the drivers out with its own orders, with only its own rows, and no position while the driver also works for another shop', async () => {
    const { std } = f;
    await f.setBalance(std.DB, 100_000n);
    await f.extraCylinders(2, std.sizes.kg11_8, 'BG-X', std.DB);

    // Nothing under way: Ahmed Gas's store and nobody.
    expect(await list()).toEqual({ store: { lat: 31.52, lng: 74.22 }, drivers: [] });

    // X1 (Sana) assigned to DR1, then one load scan (LOADING): not listed. He reports by the store.
    const x1 = await f.x1();
    const { tripId } = await f.assign(x1.id, std.DR1);
    await report(std.DR1, BY_AHMED_STORE);
    expect(await listed()).toEqual([]);
    await load(std.DR1, tripId, [X1_SETS[0][0]]);
    expect(((await f.as(std.DA).get(`/orders/${x1.id}`).expect(200)).body as OrderBody).stage).toBe('LOADING');
    expect(await listed()).toEqual([]);
    expect((await trackingOf(x1.id)).driverLocation).toBeNull();

    // "Done loading": listed with X1, but his last report is from before loading, so no position yet.
    await load(std.DR1, tripId, X1_SETS[0].slice(1));
    await doneLoading(std.DR1, tripId);
    let view = await list();
    expect(view.drivers).toEqual([
      {
        id: std.DR1.id,
        name: 'Kashif',
        phone: STANDARD_PHONES.DR1,
        position: null,
        orders: [{ id: x1.id, shortCode: x1.shortCode, customerName: 'Sana', stage: 'ON_THE_WAY', distanceM: null }],
        refills: [],
      },
    ]);
    await expectCardsAgree(x1.id, view, std.DR1.id);

    // He reports on the road: the position, its age and the distance to Sana.
    await report(std.DR1, ON_THE_ROAD);
    view = await list();
    expect(Object.keys(view).sort()).toEqual(['drivers', 'store']);
    expect(Object.keys(view.drivers[0]).sort()).toEqual(['id', 'name', 'orders', 'phone', 'position', 'refills']);
    expect(Object.keys(view.drivers[0].position ?? {}).sort()).toEqual(['ageSeconds', 'lat', 'lng']);
    expect(Object.keys(view.drivers[0].orders[0]).sort()).toEqual(['customerName', 'distanceM', 'id', 'shortCode', 'stage']);
    expect(view.drivers[0]).toMatchObject({
      position: { ...ON_THE_ROAD, ageSeconds: expect.any(Number) },
      orders: [{ id: x1.id, distanceM: await metresToOrder(std.DR1.id, x1.id) }],
    });
    expect(view.drivers[0].position!.ageSeconds).toBeLessThanOrEqual(15);
    await expectCardsAgree(x1.id, view, std.DR1.id);

    // Bilal Gas's Y1 (Hina) on DR2, on the way; DR2 reports. Each shop lists only its own.
    const y1 = await placeForHina();
    const y1Trip = await f.assign(y1.id, std.DR2);
    await load(std.DR2, y1Trip.tripId, ['BG-X-01']);
    await doneLoading(std.DR2, y1Trip.tripId);
    await report(std.DR2, BY_HINA);
    expect(await listed()).toEqual([[std.DR1.id, [x1.id], []]]);
    const bilal = await list(std.DB);
    expect(bilal.store).toEqual({ lat: 31.52, lng: 74.28 });
    expect(bilal.drivers).toEqual([
      {
        id: std.DR2.id,
        name: 'Imran',
        phone: STANDARD_PHONES.DR2,
        position: { ...BY_HINA, ageSeconds: expect.any(Number) },
        orders: [{ id: y1.id, shortCode: y1.shortCode, customerName: 'Hina', stage: 'ON_THE_WAY', distanceM: await metresToOrder(std.DR2.id, y1.id) }],
        refills: [],
      },
    ]);
    await expectCardsAgree(y1.id, bilal, std.DR2.id, std.DB);

    // Bilal Gas's Y2 goes to DR1 as well (a second trip, from Bilal Gas's store). From its first load scan he is
    // working for Bilal Gas: Ahmed Gas keeps him with X1 only, and no position; Bilal Gas doesn't list him yet.
    const y2 = await placeForHina();
    const y2Trip = await f.assign(y2.id, std.DR1);
    expect(y2Trip.tripId).not.toBe(tripId);
    // [launch review] Only assigned (Bilal Gas's trip PLANNED, nothing tapped or scanned for it yet): Ahmed Gas still
    // sees him. Hiding him from the assignment would blank the shop's map for as long as another shop's order merely
    // waits for him (ADR-29: until his first tap or scan for another shop, his dot may still show).
    await report(std.DR1, BACK_ON_THE_ROAD);
    view = await list();
    expect(view.drivers.map((driver) => [driver.id, driver.position])).toEqual([[std.DR1.id, { ...BACK_ON_THE_ROAD, ageSeconds: expect.any(Number) }]]);
    await expectCardsAgree(x1.id, view, std.DR1.id);
    await load(std.DR1, y2Trip.tripId, ['BG-X-02']);
    await report(std.DR1, AT_BILAL_STORE);
    view = await list();
    expect(view.drivers).toEqual([
      {
        id: std.DR1.id,
        name: 'Kashif',
        phone: STANDARD_PHONES.DR1,
        position: null,
        orders: [{ id: x1.id, shortCode: x1.shortCode, customerName: 'Sana', stage: 'ON_THE_WAY', distanceM: null }],
        refills: [],
      },
    ]);
    await expectCardsAgree(x1.id, view, std.DR1.id);
    expect(await listed(std.DB)).toEqual([[std.DR2.id, [y1.id], []]]);

    // Y2's "Done loading": the same for Ahmed Gas; Bilal Gas lists him with Y2, with no position either, since
    // he still carries Ahmed Gas's X1.
    await doneLoading(std.DR1, y2Trip.tripId);
    await report(std.DR1, AT_BILAL_STORE);
    view = await list();
    expect(view.drivers.map((driver) => [driver.id, driver.position, driver.orders.map((order) => [order.id, order.distanceM])])).toEqual([
      [std.DR1.id, null, [[x1.id, null]]],
    ]);
    await expectCardsAgree(x1.id, view, std.DR1.id);
    const both = await list(std.DB);
    expect(both.drivers.map((driver) => [driver.name, driver.position === null, driver.orders.map((order) => [order.shortCode, order.distanceM])])).toEqual([
      ['Imran', false, [[y1.shortCode, await metresToOrder(std.DR2.id, y1.id)]]],
      ['Kashif', true, [[y2.shortCode, null]]],
    ]);
    await expectCardsAgree(y2.id, both, std.DR1.id, std.DB);

    // [launch review] However long ago Bilal Gas's trip started, it hides him while its order is open: 13 hours, more
    // than the 12 that end a shop's own listing (P3 fails closed).
    await f.db.$executeRaw`UPDATE trips SET started_at = started_at - interval '13 hours' WHERE id = ${y2Trip.tripId}::uuid`;
    await report(std.DR1, BY_HINA);
    view = await list();
    expect(view.drivers.map((driver) => [driver.id, driver.position])).toEqual([[std.DR1.id, null]]);
    await expectCardsAgree(x1.id, view, std.DR1.id);

    // [launch review] Y2 delivered (Bilal Gas's trip stays open, with no open order), with no new report: his last
    // report, at Hina's door, never shows to Ahmed Gas, on the list or the card (P4) ...
    await deliver(std.DR1, y2Trip.tripId, y2.id, ['BG-X-02']);
    view = await list();
    expect(view.drivers.map((driver) => [driver.id, driver.position, driver.orders.map((order) => order.distanceM)])).toEqual([[std.DR1.id, null, [null]]]);
    await expectCardsAgree(x1.id, view, std.DR1.id);
    expect(await listed(std.DB)).toEqual([[std.DR2.id, [y1.id], []]]);
    // The same whatever the database session's time zone: a report written there with now() is read in UTC against
    // the delivery's UTC time (east of UTC a wrong reading would put it 5 hours later, and show it).
    for (const zone of ['Asia/Karachi', 'America/New_York']) {
      const inZone = await getTestPrisma().$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('timezone', ${zone}, true)`;
        await tx.$executeRaw`UPDATE drivers SET current_location_updated_at = now() WHERE id = ${std.DR1.id}::uuid`;
        return shopDrivers(tx, std.DA.id);
      });
      expect({ zone, drivers: inZone.drivers.map((driver) => [driver.id, driver.position]) }).toEqual({ zone, drivers: [[std.DR1.id, null]] });
    }
    // ... nor do his reports in the 2 minutes after it: still at the door, then driving off.
    await report(std.DR1, BY_HINA);
    view = await list();
    expect(view.drivers.map((driver) => [driver.id, driver.position])).toEqual([[std.DR1.id, null]]);
    await expectCardsAgree(x1.id, view, std.DR1.id);
    await report(std.DR1, BACK_ON_THE_ROAD);
    view = await list();
    expect(view.drivers.map((driver) => [driver.id, driver.position])).toEqual([[std.DR1.id, null]]);
    await expectCardsAgree(x1.id, view, std.DR1.id);
    const deliveredBeforeReport = (seconds: number) => f.db.$executeRaw`
      UPDATE orders
      SET delivered_at = (SELECT (current_location_updated_at::timestamptz AT TIME ZONE 'UTC') - make_interval(secs => ${seconds}::int)
                          FROM drivers WHERE id = ${std.DR1.id}::uuid)
      WHERE id = ${y2.id}::uuid`;
    await deliveredBeforeReport(100);
    view = await list();
    expect(view.drivers.map((driver) => [driver.id, driver.position])).toEqual([[std.DR1.id, null]]);
    await expectCardsAgree(x1.id, view, std.DR1.id);

    // A report 2 minutes or more after the delivery: Ahmed Gas sees him again, and Bilal Gas no longer lists him.
    await deliveredBeforeReport(130);
    view = await list();
    expect(view.drivers).toEqual([
      {
        id: std.DR1.id,
        name: 'Kashif',
        phone: STANDARD_PHONES.DR1,
        position: { ...BACK_ON_THE_ROAD, ageSeconds: expect.any(Number) },
        orders: [{ id: x1.id, shortCode: x1.shortCode, customerName: 'Sana', stage: 'ON_THE_WAY', distanceM: await metresToOrder(std.DR1.id, x1.id) }],
        refills: [],
      },
    ]);
    await expectCardsAgree(x1.id, view, std.DR1.id);
    expect(await listed(std.DB)).toEqual([[std.DR2.id, [y1.id], []]]);

    // No answer ever carried the other shop's work, its driver, or a position from the other shop's work.
    const ahmed = seen.get(std.DA.id)!.join('\n');
    for (const leak of ['Hina', 'BG-', 'Imran', std.DR2.id, y1.id, y2.id, '74.2797', '31.5203', '74.2788', '31.5122']) expect({ leak, found: ahmed.includes(leak) }).toEqual({ leak, found: false });
    const bilalText = seen.get(std.DB.id)!.join('\n');
    for (const leak of ['Sana', 'AG-', x1.id, '74.2251', '31.5251', '74.2277', '31.5277', '74.2797', '31.5203']) expect({ leak, found: bilalText.includes(leak) }).toEqual({ leak, found: false });
  });

  it('SEC-042 only the shop itself may ask: no token 401, the office and a driver 403, a shop token without its id 403', async () => {
    const { std } = f;
    const anonymous = await f.anonymous().get('/distributor/drivers').expect(401);
    expect(anonymous.body.code).toBe('AUTH_TOKEN_INVALID');
    for (const person of [std.SA1, std.DR1]) {
      const refused = await f.as(person).get('/distributor/drivers').expect(403);
      expect(refused.body.code).toBe('PERMISSION_DENIED');
    }
    // Each shop gets its own store; the id comes from the token only.
    expect(await list(std.DB)).toEqual({ store: { lat: 31.52, lng: 74.28 }, drivers: [] });
    const profileless: UserActor = { kind: 'USER', userId: std.DA.userId, role: UserRole.DISTRIBUTOR };
    let refusal = 'answered';
    try {
      await app.get(DistributorHomeController).drivers(profileless);
    } catch (error) {
      refusal = (error as { code?: string }).code ?? String(error);
    }
    expect(refusal).toBe('PERMISSION_DENIED');
  });

  it("SEC-042 another shop's order not delivered, or cancelled on the way, hides the driver's reports from before it ended and from the 2 minutes after", async () => {
    // [launch review] P4 for the other two ends of an order (the delivery is in the first SEC-042 test).
    const { std } = f;
    await f.setBalance(std.DB, 100_000n);
    await f.extraCylinders(2, std.sizes.kg11_8, 'BG-X', std.DB);
    const { order: x1 } = await x1OnTheWay(std.DR1, X1_SETS[0]);
    const positions = async () => {
      const view = await list();
      await expectCardsAgree(x1.id, view, std.DR1.id);
      return view.drivers.map((driver) => [driver.id, driver.position, driver.orders.map((order) => order.distanceM)]);
    };
    const endedBeforeReport = (orderId: string, end: 'failed' | 'cancelled', seconds: number) => {
      const at = Prisma.sql`(SELECT (current_location_updated_at::timestamptz AT TIME ZONE 'UTC') - make_interval(secs => ${seconds}::int)
                             FROM drivers WHERE id = ${std.DR1.id}::uuid)`;
      return end === 'failed'
        ? f.db.$executeRaw`UPDATE orders SET failed_at = ${at} WHERE id = ${orderId}::uuid AND status = 'FAILED'`
        : f.db.$executeRaw`UPDATE orders SET cancelled_at = ${at} WHERE id = ${orderId}::uuid AND status = 'CANCELLED'`;
    };
    for (const [code, end] of [['BG-X-01', 'failed'], ['BG-X-02', 'cancelled']] as const) {
      // Bilal Gas's order for Hina on DR1's van (its own trip), on the way: his report at Hina's door is hidden.
      const y = await placeForHina();
      const { tripId } = await f.assign(y.id, std.DR1);
      await load(std.DR1, tripId, [code]);
      await doneLoading(std.DR1, tripId);
      await report(std.DR1, BY_HINA);
      expect(await positions()).toEqual([[std.DR1.id, null, [null]]]);
      // It ends with no new report ("Could not deliver", or Bilal Gas cancels it, nothing refunded): still hidden ...
      if (end === 'failed') await f.fail(y.id, { reasonCode: 'CUSTOMER_NOT_HOME' }, std.DR1).expect(200);
      else expect((await f.cancel(y.id, { reasonCode: 'CUSTOMER_CANCELLED' }, std.DB).expect(200)).body.refundedPaisa).toBe('0');
      expect({ end, positions: await positions() }).toEqual({ end, positions: [[std.DR1.id, null, [null]]] });
      // ... and so is his report on the road while it ended 100 s before; one 130 s after it shows, with Sana's distance.
      await report(std.DR1, BACK_ON_THE_ROAD);
      expect({ end, positions: await positions() }).toEqual({ end, positions: [[std.DR1.id, null, [null]]] });
      expect(await endedBeforeReport(y.id, end, 100)).toBe(1);
      expect({ end, positions: await positions() }).toEqual({ end, positions: [[std.DR1.id, null, [null]]] });
      expect(await endedBeforeReport(y.id, end, 130)).toBe(1);
      expect({ end, positions: await positions() }).toEqual({
        end,
        positions: [[std.DR1.id, { ...BACK_ON_THE_ROAD, ageSeconds: expect.any(Number) }, [await metresToOrder(std.DR1.id, x1.id)]]],
      });
    }
    const ahmed = seen.get(std.DA.id)!.join('\n');
    for (const leak of ['Hina', 'BG-', '74.2788', '31.5122']) expect({ leak, found: ahmed.includes(leak) }).toEqual({ leak, found: false });
  });

  it("SEC-042 an order put on the way by the old app's tap with nothing loaded never lists its driver, and its card shows no position", async () => {
    const { std } = f;
    const x3 = await f.x1();
    await f.assign(x3.id, std.DR1);
    await f.as(std.DR1).patch(`/orders/${x3.id}/status`).send({ status: 'IN_TRANSIT' }).expect(200);
    const dto = (await f.as(std.DA).get(`/orders/${x3.id}`).expect(200)).body as OrderBody;
    expect(dto.stage).toBe('ON_THE_WAY');
    await report(std.DR1, ON_THE_ROAD);
    expect(await list()).toEqual({ store: { lat: 31.52, lng: 74.22 }, drivers: [] });
    expect((await trackingOf(x3.id)).driverLocation).toBeNull();
    expect((await trackingOf(x3.id, std.SA1)).driverLocation).toEqual(ON_THE_ROAD);
  });

  // ---------- ORD-024 ----------

  it('ORD-024 the driver goes when the order ends: delivered, not delivered, cancelled on the way; an order cancelled before loading never lists him', async () => {
    const { std } = f;
    // Delivered.
    const delivered = await x1OnTheWay(std.DR1, X1_SETS[0]);
    await report(std.DR1, ON_THE_ROAD);
    expect(await listed()).toEqual([[std.DR1.id, [delivered.order.id], []]]);
    await deliver(std.DR1, delivered.tripId, delivered.order.id, X1_SETS[0]);
    await report(std.DR1, BACK_ON_THE_ROAD);
    expect(await listed()).toEqual([]);
    expect((await trackingOf(delivered.order.id)).driverLocation).toBeNull();

    // Not delivered ("Could not deliver").
    const failed = await x1OnTheWay(std.DR1, X1_SETS[1]);
    await report(std.DR1, ON_THE_ROAD);
    expect(await listed()).toEqual([[std.DR1.id, [failed.order.id], []]]);
    await f.fail(failed.order.id, { reasonCode: 'CUSTOMER_NOT_HOME' }, std.DR1).expect(200);
    expect(await listed()).toEqual([]);
    expect((await trackingOf(failed.order.id)).driverLocation).toBeNull();

    // Cancelled by the shop on the way (nothing refunded).
    const cancelled = await x1OnTheWay(std.DR1, X1_SETS[2]);
    await report(std.DR1, ON_THE_ROAD);
    expect(await listed()).toEqual([[std.DR1.id, [cancelled.order.id], []]]);
    const cancel = await f.cancel(cancelled.order.id, { reasonCode: 'CUSTOMER_CANCELLED' }).expect(200);
    expect(cancel.body.refundedPaisa).toBe('0');
    expect(await listed()).toEqual([]);
    expect((await trackingOf(cancelled.order.id)).driverLocation).toBeNull();

    // Cancelled before loading (full refund): never listed.
    const early = await f.x1();
    await f.assign(early.id, std.DR1);
    await report(std.DR1, BY_AHMED_STORE);
    expect(await listed()).toEqual([]);
    expect((await f.cancel(early.id, { reasonCode: 'WRONG_ORDER' }).expect(200)).body.refundedPaisa).toBe('25000');
    await report(std.DR1, ON_THE_ROAD);
    expect(await listed()).toEqual([]);
    expect((await trackingOf(early.id)).driverLocation).toBeNull();
  });

  it('ORD-024 an order sent back or moved before loading lists only the driver who leaves with it', async () => {
    const { std } = f;
    // X2 assigned to DR1, then the office aborts the trip: the order needs a driver again.
    const x2 = await f.x2();
    const first = await f.assign(x2.id, std.DR1);
    await report(std.DR1, BY_AHMED_STORE);
    expect(await listed()).toEqual([]);
    await f.as(std.SA1).patch(`/trips/${first.tripId}/status`).send({ status: 'ABORTED', reason: 'Driver is ill today' }).expect(200);
    expect(await f.order(x2.id)).toMatchObject({ status: 'PENDING', tripId: null });
    expect(await listed()).toEqual([]);

    // Given to DR2: not listed until his "Done loading", then only DR2.
    const second = await f.assign(x2.id, std.DR2);
    await report(std.DR2, BY_AHMED_STORE);
    expect(await listed()).toEqual([]);
    await load(std.DR2, second.tripId, X2_SET);
    expect(await listed()).toEqual([]);
    await doneLoading(std.DR2, second.tripId);
    await report(std.DR2, ON_THE_ROAD);
    expect(await listed()).toEqual([[std.DR2.id, [x2.id], []]]);

    // X1 assigned to DR1 and moved to DR2 before loading: DR1 is never named; DR2 shows with both orders.
    const x1 = await f.x1();
    await f.assign(x1.id, std.DR1);
    const moved = await f.assign(x1.id, std.DR2);
    expect(moved.reassignedFromTripId).toBeTruthy();
    await report(std.DR1, ON_THE_ROAD);
    expect(await listed()).toEqual([[std.DR2.id, [x2.id], []]]);
    await load(std.DR2, moved.tripId, X1_SETS[0]);
    await doneLoading(std.DR2, moved.tripId);
    await report(std.DR2, BACK_ON_THE_ROAD);
    const view = await list();
    expect(view.drivers.map((driver) => [driver.id, driver.orders.map((order) => order.id), driver.position])).toEqual([
      [std.DR2.id, [x2.id, x1.id], { ...BACK_ON_THE_ROAD, ageSeconds: expect.any(Number) }],
    ]);
    expect(seen.get(std.DA.id)!.join('\n')).not.toContain(std.DR1.id);

    // [launch review] The end of the shop's own order never hides him (P4 counts only another shop's work): X2
    // delivered, DR2 shows at once with X1.
    await deliver(std.DR2, second.tripId, x2.id, X2_SET);
    await report(std.DR2, ON_THE_ROAD);
    expect((await list()).drivers.map((driver) => [driver.id, driver.orders.map((order) => order.id), driver.position])).toEqual([
      [std.DR2.id, [x1.id], { ...ON_THE_ROAD, ageSeconds: expect.any(Number) }],
    ]);
  });

  it('ORD-024 the position: 4 decimals, shown for 3 minutes after the report, hidden without a report time; the office keeps the last one', async () => {
    const { std } = f;
    const { order: x1 } = await x1OnTheWay(std.DR1, X1_SETS[0]);
    // X1 loaded and left 10 minutes ago, so every report below is from after loading.
    await f.db.$executeRaw`
      UPDATE orders SET load_started_at = load_started_at - interval '10 minutes', on_the_way_at = on_the_way_at - interval '10 minutes'
      WHERE id = ${x1.id}::uuid`;
    const exact = { lat: 31.52345678, lng: 74.22345678 };
    const rounded = { lat: 31.5235, lng: 74.2235 };
    await report(std.DR1, exact);
    const reportedAgo = (seconds: number) =>
      f.db.$executeRaw`UPDATE drivers SET current_location_updated_at = now() - make_interval(secs => ${seconds}::int) WHERE id = ${std.DR1.id}::uuid`;
    const positionNow = async () => (await list()).drivers.map((driver) => [driver.id, driver.position, driver.orders.map((order) => order.id)]);

    // Fresh: rounded to 4 decimals (about 11 m) for the shop; the office's card has the report as it came.
    let [[, position]] = await positionNow();
    expect(position).toEqual({ ...rounded, ageSeconds: expect.any(Number) });
    expect((position as { ageSeconds: number }).ageSeconds).toBeLessThanOrEqual(15);
    expect((await trackingOf(x1.id)).driverLocation).toEqual(rounded);
    expect((await trackingOf(x1.id, std.SA1)).driverLocation).toEqual(exact);

    // 2 min 50 s old: still shown, with its age.
    await reportedAgo(170);
    [[, position]] = await positionNow();
    expect(position).toEqual({ ...rounded, ageSeconds: expect.any(Number) });
    expect((position as { ageSeconds: number }).ageSeconds).toBeGreaterThanOrEqual(170);
    expect((position as { ageSeconds: number }).ageSeconds).toBeLessThan(180);
    expect((await trackingOf(x1.id)).driverLocation).toEqual(rounded);

    // 3 min 10 s old: hidden, with every distance; he stays listed with X1. The office keeps the last one.
    await reportedAgo(190);
    const stale = await list();
    expect(stale.drivers).toEqual([
      { id: std.DR1.id, name: 'Kashif', phone: STANDARD_PHONES.DR1, position: null, orders: [expect.objectContaining({ id: x1.id, distanceM: null })], refills: [] },
    ]);
    expect((await trackingOf(x1.id)).driverLocation).toBeNull();
    expect((await trackingOf(x1.id, std.SA1)).driverLocation).toEqual(exact);

    // No report time at all (a row from before the column was written): hidden.
    await f.db.$executeRaw`UPDATE drivers SET current_location_updated_at = NULL WHERE id = ${std.DR1.id}::uuid`;
    expect(await positionNow()).toEqual([[std.DR1.id, null, [x1.id]]]);
    expect((await trackingOf(x1.id)).driverLocation).toBeNull();
    expect((await trackingOf(x1.id, std.SA1)).driverLocation).toEqual(exact);

    // The next report shows him again.
    await report(std.DR1, ON_THE_ROAD);
    expect(await positionNow()).toEqual([[std.DR1.id, { ...ON_THE_ROAD, ageSeconds: expect.any(Number) }, [x1.id]]]);
    expect((await trackingOf(x1.id)).driverLocation).toEqual(ON_THE_ROAD);

    // The age and the freshness are right whatever the database session's time zone, as long as the report is
    // written and read in the same one (the server writes it with now()): east and west of UTC.
    for (const zone of ['Asia/Karachi', 'America/New_York']) {
      const inZone = await getTestPrisma().$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('timezone', ${zone}, true)`;
        const [{ tz }] = await tx.$queryRaw<Array<{ tz: string }>>`SELECT current_setting('timezone') AS tz`;
        await tx.$executeRaw`UPDATE drivers SET current_location_updated_at = now() WHERE id = ${std.DR1.id}::uuid`;
        return { tz, view: await shopDrivers(tx, std.DA.id) };
      });
      expect({ tz: inZone.tz, drivers: inZone.view.drivers.map((driver) => [driver.id, driver.position]) }).toEqual({
        tz: zone,
        drivers: [[std.DR1.id, { ...ON_THE_ROAD, ageSeconds: 0 }]],
      });
    }
  });

  it('ORD-024 a position reported before loading began is never shown, however fresh', async () => {
    const { std } = f;
    const { order: x1 } = await x1OnTheWay(std.DR1, X1_SETS[0]);
    // A report 30 s before X1's first load scan: under 3 minutes old, but from before Ahmed Gas's work began.
    await f.db.$executeRaw`
      UPDATE drivers SET current_location = ST_SetSRID(ST_MakePoint(${ON_THE_ROAD.lng}, ${ON_THE_ROAD.lat}), 4326),
                         current_location_updated_at = (SELECT load_started_at - interval '30 seconds' FROM orders WHERE id = ${x1.id}::uuid)
      WHERE id = ${std.DR1.id}::uuid`;
    const [{ fresh }] = await f.db.$queryRaw<Array<{ fresh: boolean }>>`
      SELECT current_location_updated_at > now() - interval '3 minutes' AS fresh FROM drivers WHERE id = ${std.DR1.id}::uuid`;
    expect(fresh).toBe(true);
    expect((await list()).drivers.map((driver) => [driver.id, driver.position, driver.orders.map((order) => [order.id, order.distanceM])])).toEqual([
      [std.DR1.id, null, [[x1.id, null]]],
    ]);
    expect((await trackingOf(x1.id)).driverLocation).toBeNull();
    expect((await trackingOf(x1.id, std.SA1)).driverLocation).toEqual(ON_THE_ROAD);
  });

  it('ORD-024 two orders on one van are one entry, each with its distance; an order that left on cylinders loaded before it joined is listed; an open trip, 12 hours at most', async () => {
    const { std } = f;
    // X1 assigned and loading has begun; X2 joins the trip, then both are loaded and leave.
    const x1 = await f.x1();
    const { tripId } = await f.assign(x1.id, std.DR1);
    await load(std.DR1, tripId, [X1_SETS[0][0]]);
    const x2 = await f.x2();
    expect((await f.assign(x2.id, std.DR1)).tripId).toBe(tripId);
    await load(std.DR1, tripId, [...X1_SETS[0].slice(1), ...X2_SET]);
    await doneLoading(std.DR1, tripId);
    await report(std.DR1, ON_THE_ROAD);
    const view = await list();
    expect(view.drivers).toEqual([
      {
        id: std.DR1.id,
        name: 'Kashif',
        phone: STANDARD_PHONES.DR1,
        position: { ...ON_THE_ROAD, ageSeconds: expect.any(Number) },
        orders: [
          { id: x1.id, shortCode: x1.shortCode, customerName: 'Sana', stage: 'ON_THE_WAY', distanceM: await metresToOrder(std.DR1.id, x1.id) },
          { id: x2.id, shortCode: x2.shortCode, customerName: 'Usman', stage: 'ON_THE_WAY', distanceM: await metresToOrder(std.DR1.id, x2.id) },
        ],
        refills: [],
      },
    ]);
    expect(view.drivers[0].orders.map((order) => order.distanceM)).not.toEqual([null, null]);
    expect(view.drivers[0].orders.every((order) => (order.distanceM as number) % 100 === 0)).toBe(true);
    await expectCardsAgree(x2.id, view, std.DR1.id);

    // X2 left with no load stamp of its own (it joined while loading and went on cylinders already on the van): listed.
    await f.db.$executeRaw`UPDATE orders SET load_started_at = NULL WHERE id = ${x2.id}::uuid`;
    expect(await listed()).toEqual([[std.DR1.id, [x1.id, x2.id], []]]);

    // A trip no longer open lists nobody.
    await f.db.$executeRaw`UPDATE trips SET status = 'COMPLETED' WHERE id = ${tripId}::uuid`;
    expect(await listed()).toEqual([]);
    await f.db.$executeRaw`UPDATE trips SET status = 'IN_PROGRESS' WHERE id = ${tripId}::uuid`;
    expect(await listed()).toEqual([[std.DR1.id, [x1.id, x2.id], []]]);

    // On the way for 13 hours (a trip nobody finished): no longer listed, and the card hides.
    await f.db.$executeRaw`
      UPDATE orders SET on_the_way_at = on_the_way_at - interval '13 hours', load_started_at = load_started_at - interval '13 hours'
      WHERE trip_id = ${tripId}::uuid`;
    await report(std.DR1, BACK_ON_THE_ROAD);
    expect(await listed()).toEqual([]);
    expect((await trackingOf(x1.id)).driverLocation).toBeNull();
    expect((await trackingOf(x1.id, std.SA1)).driverLocation).toEqual(BACK_ON_THE_ROAD);
  });

  // ---------- REF-035 ----------

  /** A refill of `count` empties for `shop`, assigned to `driver` and picked up in the store (still ASSIGNED). */
  async function pickedUpRefill(shop: TestDistributor, driver: TestDriver, count = 2): Promise<{ refill: TestRefill; empties: TestCylinder[] }> {
    const empties = await registerCylinders({ distributor: shop, cylinderTypeId: f.std.sizes.kg11_8, count, state: CylinderState.EMPTY });
    const refill = await createRefill({ distributor: shop, cylinderTypeId: f.std.sizes.kg11_8, requestedCount: count, assignTo: driver });
    await pickUpForRefill({ refill, driver, cylinders: empties });
    return { refill, empties };
  }

  it('REF-035 a refill\'s driver shows from "Leave store" until the store receives the first cylinder, and 2 hours after the last fill at most', async () => {
    const { std } = f;
    // Picked up in the store, not yet left: not listed.
    const { refill, empties } = await pickedUpRefill(std.DA, std.DR1);
    await report(std.DR1, BY_AHMED_STORE);
    expect(await listed()).toEqual([]);

    // "Leave store", then he reports: listed with the refill and its distance to the store.
    await advanceRefill(refill, FillingOrderStatus.EMPTIES_PICKED);
    await report(std.DR1, ON_THE_ROAD);
    const view = await list();
    expect(view.drivers).toEqual([
      {
        id: std.DR1.id,
        name: 'Kashif',
        phone: STANDARD_PHONES.DR1,
        position: { ...ON_THE_ROAD, ageSeconds: expect.any(Number) },
        orders: [],
        refills: [{ id: refill.id, shortCode: 'AG-R001', stage: 'PICKED_UP', distanceM: await metresToStore(std.DR1.id, std.DA) }],
      },
    ]);
    expect(Object.keys(view.drivers[0].refills[0]).sort()).toEqual(['distanceM', 'id', 'shortCode', 'stage']);
    const positions = async () => (await list()).drivers.map((driver) => [driver.id, driver.position]);

    // [launch review] A report from before the refill's first pickup never shows, however fresh (P2): the refill was
    // asked for 10 minutes before, and his report came 30 s before the pickup (under 3 minutes ago).
    await f.db.$executeRaw`UPDATE filling_orders SET created_at = created_at - interval '10 minutes' WHERE id = ${refill.id}::uuid`;
    await f.db.$executeRaw`
      UPDATE drivers SET current_location_updated_at = (SELECT picked_up_at - interval '30 seconds' FROM filling_orders WHERE id = ${refill.id}::uuid)
      WHERE id = ${std.DR1.id}::uuid`;
    expect((await list()).drivers.map((driver) => [driver.id, driver.position, driver.refills.map((line) => line.distanceM)])).toEqual([[std.DR1.id, null, [null]]]);
    await report(std.DR1, ON_THE_ROAD);
    expect(await positions()).toEqual([[std.DR1.id, { ...ON_THE_ROAD, ageSeconds: expect.any(Number) }]]);
    const stage = async () => (await list()).drivers.flatMap((driver) => driver.refills.map((line) => line.stage));

    // At the station from the first fill; coming back after "Leave station".
    await fillForRefill({ refill, driver: std.DR1, cylinders: empties });
    expect(await stage()).toEqual(['AT_STATION']);
    await advanceRefill(refill, FillingOrderStatus.FILLED);
    expect(await stage()).toEqual(['COMING_BACK']);

    // The last fill 3 hours ago (the shop never scanned the cylinders in): no longer listed; a recent one again.
    await f.db.$executeRaw`UPDATE filling_order_cylinders SET filled_at = filled_at - interval '3 hours' WHERE filling_order_id = ${refill.id}::uuid`;
    expect(await listed()).toEqual([]);
    await f.db.$executeRaw`UPDATE filling_order_cylinders SET filled_at = (now() AT TIME ZONE 'UTC') WHERE filling_order_id = ${refill.id}::uuid`;
    expect(await listed()).toEqual([[std.DR1.id, [], [refill.id]]]);

    // Bilal Gas's refill on the road with DR2: never in Ahmed Gas's list.
    const bilal = await pickedUpRefill(std.DB, std.DR2);
    await advanceRefill(bilal.refill, FillingOrderStatus.EMPTIES_PICKED);
    await report(std.DR2, BY_HINA);
    expect(await listed()).toEqual([[std.DR1.id, [], [refill.id]]]);
    expect((await list(std.DB)).drivers.map((driver) => [driver.id, driver.refills.map((line) => [line.shortCode, line.stage])])).toEqual([
      [std.DR2.id, [['BG-R001', 'PICKED_UP']]],
    ]);

    // DR1 is given a Bilal Gas refill while Ahmed Gas's is still on his van. [launch review] Only assigned (nothing
    // picked up for it yet): Ahmed Gas still sees him (ADR-29: until his first tap or scan for another shop) ...
    const second = {
      empties: await registerCylinders({ distributor: std.DB, cylinderTypeId: std.sizes.kg11_8, count: 2, state: CylinderState.EMPTY }),
      refill: await createRefill({ distributor: std.DB, cylinderTypeId: std.sizes.kg11_8, requestedCount: 2, assignTo: std.DR1 }),
    };
    await report(std.DR1, BACK_ON_THE_ROAD);
    expect(await positions()).toEqual([[std.DR1.id, { ...BACK_ON_THE_ROAD, ageSeconds: expect.any(Number) }]]);
    // ... from its first pickup in Bilal Gas's store, no position for Ahmed Gas, which keeps only its own refill ...
    await pickUpForRefill({ refill: second.refill, driver: std.DR1, cylinders: second.empties });
    await report(std.DR1, AT_BILAL_STORE);
    expect((await list()).drivers).toEqual([
      { id: std.DR1.id, name: 'Kashif', phone: STANDARD_PHONES.DR1, position: null, orders: [], refills: [{ id: refill.id, shortCode: 'AG-R001', stage: 'COMING_BACK', distanceM: null }] },
    ]);
    // ... [launch review] nor on the road, at the station or coming back with it, however long ago it was picked up
    // (13 hours: P3 fails closed).
    await advanceRefill(second.refill, FillingOrderStatus.EMPTIES_PICKED);
    await report(std.DR1, BY_HINA);
    expect(await positions()).toEqual([[std.DR1.id, null]]);
    await fillForRefill({ refill: second.refill, driver: std.DR1, cylinders: second.empties });
    await report(std.DR1, BY_HINA);
    expect(await positions()).toEqual([[std.DR1.id, null]]);
    await advanceRefill(second.refill, FillingOrderStatus.FILLED);
    await report(std.DR1, BY_HINA);
    expect(await positions()).toEqual([[std.DR1.id, null]]);
    await f.db.$executeRaw`UPDATE filling_orders SET picked_up_at = picked_up_at - interval '13 hours' WHERE id = ${second.refill.id}::uuid`;
    await report(std.DR1, AT_BILAL_STORE);
    expect(await positions()).toEqual([[std.DR1.id, null]]);

    // [launch review] Bilal Gas's store receives one of those cylinders back, with no new report: his last report, at
    // that store, never shows (P4); nor do his reports in the 2 minutes after the receive, while he unloads there.
    await receiveForRefill({ refill: second.refill, shop: std.DB, cylinders: [second.empties[0]] });
    expect(await positions()).toEqual([[std.DR1.id, null]]);
    await report(std.DR1, AT_BILAL_STORE);
    expect(await positions()).toEqual([[std.DR1.id, null]]);
    await report(std.DR1, BACK_ON_THE_ROAD);
    expect(await positions()).toEqual([[std.DR1.id, null]]);
    const receivedBeforeReport = (seconds: number) => f.db.$executeRaw`
      UPDATE filling_order_cylinders
      SET returned_at = (SELECT (current_location_updated_at::timestamptz AT TIME ZONE 'UTC') - make_interval(secs => ${seconds}::int)
                         FROM drivers WHERE id = ${std.DR1.id}::uuid)
      WHERE filling_order_id = ${second.refill.id}::uuid AND status = 'RETURNED'`;
    await receivedBeforeReport(100);
    expect(await positions()).toEqual([[std.DR1.id, null]]);
    // A report 2 minutes or more after that store's receive: Ahmed Gas sees him again.
    await receivedBeforeReport(130);
    expect((await list()).drivers.map((driver) => [driver.id, driver.position, driver.refills.map((line) => line.distanceM)])).toEqual([
      [std.DR1.id, { ...BACK_ON_THE_ROAD, ageSeconds: expect.any(Number) }, [await metresToStore(std.DR1.id, std.DA)]],
    ]);

    // The store receives one cylinder: the refill is back, and DR1 goes.
    await receiveForRefill({ refill, shop: std.DA, cylinders: [empties[0]] });
    expect(await listed()).toEqual([]);

    const ahmed = seen.get(std.DA.id)!.join('\n');
    for (const leak of ['BG-', 'Imran', std.DR2.id, bilal.refill.id, second.refill.id, '74.2797', '31.5203', '74.2788', '31.5122']) {
      expect({ leak, found: ahmed.includes(leak) }).toEqual({ leak, found: false });
    }
    expect(seen.get(std.DB.id)!.join('\n')).not.toContain('AG-');
  });

  it('REF-035 an order and a refill of the shop on one driver are one entry; a refill picked up 13 hours ago is not listed', async () => {
    const { std } = f;
    const { order: x1 } = await x1OnTheWay(std.DR1, X1_SETS[0]);
    const { refill } = await pickedUpRefill(std.DA, std.DR1);
    await advanceRefill(refill, FillingOrderStatus.EMPTIES_PICKED);
    await report(std.DR1, ON_THE_ROAD);
    const view = await list();
    expect(view.drivers).toEqual([
      {
        id: std.DR1.id,
        name: 'Kashif',
        phone: STANDARD_PHONES.DR1,
        position: { ...ON_THE_ROAD, ageSeconds: expect.any(Number) },
        orders: [{ id: x1.id, shortCode: x1.shortCode, customerName: 'Sana', stage: 'ON_THE_WAY', distanceM: await metresToOrder(std.DR1.id, x1.id) }],
        refills: [{ id: refill.id, shortCode: 'AG-R001', stage: 'PICKED_UP', distanceM: await metresToStore(std.DR1.id, std.DA) }],
      },
    ]);

    // The refill's first pickup 13 hours ago (never scanned back in): only the order is left.
    await f.db.$executeRaw`UPDATE filling_orders SET picked_up_at = picked_up_at - interval '13 hours' WHERE id = ${refill.id}::uuid`;
    expect(await listed()).toEqual([[std.DR1.id, [x1.id], []]]);
  });
});
