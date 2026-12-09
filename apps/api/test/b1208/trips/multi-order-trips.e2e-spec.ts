/**
 * b1208 change 1 (multi-order trips, trips.md §5.2 tests 1–12): one trip carries many orders of one driver and one
 * store; a newly assigned order joins the driver's open trip from that store until "Done loading" (R2); the refund
 * cut-off and the reassign guard are per order (R4, R5); a DELIVERED order needs on the load only what it was given
 * (R7); fulls still owed to an open visit are out for delivery, and everything else can be unloaded at any time
 * (R8, R9); an order is complete at its own door (R10). Nothing here moves money except placing and the refunds the
 * cut-off allows.
 */
import { randomUUID } from 'crypto';
import type { INestApplication } from '@nestjs/common';
import { createTestApp } from '../../helpers/app';
import { resetDb } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { registerCylinders } from '../../helpers/runs';
import { buildWorld, messageOf, X1, Y1, type Line, type PlacedOrder, type World } from '../../inc2/scan/support/world';

jest.setTimeout(600_000);

/** One 11.8 kg for Sana (Rs 250 in North). */
const SANA_ONE: Line[] = [{ size: '11.8', full: 1 }];
const OPEN_TRIPS = ['PLANNED', 'IN_PROGRESS'] as const;

describeDb('b1208 trips: multi-order trips', () => {
  let app: INestApplication;
  let w: World;

  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb();
    w = await buildWorld(app);
  });

  afterAll(async () => {
    await app?.close();
  });

  /** The office assigns `order` to `driver` and answers the raw response. */
  const assignRaw = (order: PlacedOrder, driver: { id: string }, reason?: string) =>
    w.as(w.std.SA1).post(`/orders/${order.id}/assign-driver`).send({ driverId: driver.id, ...(reason ? { reason } : {}) });
  const cancel = (order: PlacedOrder) => w.as(w.std.DA).post(`/orders/${order.id}/cancel`).set('Idempotency-Key', randomUUID()).send({ reasonCode: 'CUSTOMER_CANCELLED' });
  const pickupOf = async (tripId: string) => {
    const trip = await w.scans.trip(w.std.DR1, tripId).expect(200);
    return trip.body.stops.find((stop: { type: string }) => stop.type === 'STORE_PICKUP');
  };

  it('ASG-016 An order assigned while Kashif loads joins his trip; "Done loading" waits for it; after it, a new trip', async () => {
    const { std, scans } = w;
    const x1 = await w.placeOrder(X1);
    const t1 = await w.assign(x1, std.DR1);
    await w.load(std.DR1, t1, [1]);
    expect((await pickupOf(t1.id)).progress).toMatchObject({ neededCount: 3, doneCount: 1 });

    const y1 = await w.placeOrder(Y1, 'C2');
    const joined = await assignRaw(y1, std.DR1).expect(200);
    expect(joined.body).toEqual({ tripId: t1.id, driverId: std.DR1.id, originStoreId: std.DA.homeStoreId, appendedToExistingTrip: true });
    const stops = await w.db.tripStop.findMany({ where: { tripId: t1.id }, orderBy: { seq: 'asc' } });
    expect(stops.map((stop) => [stop.seq, stop.stopType, stop.orderId])).toEqual([
      [0, 'STORE_PICKUP', null],
      [1, 'DELIVERY', x1.id],
      [2, 'DELIVERY', y1.id],
    ]);
    expect((await pickupOf(t1.id)).progress).toMatchObject({ neededCount: 4, doneCount: 1, complete: false });
    const audit = await w.db.auditLog.findFirstOrThrow({ where: { action: 'order.assign', resourceId: y1.id } });
    expect(audit.diff).toMatchObject({ appended: true, joinedWhileLoading: true, tripId: t1.id });
    const first = await w.db.auditLog.findFirstOrThrow({ where: { action: 'order.assign', resourceId: x1.id } });
    expect(first.diff).toMatchObject({ appended: false, joinedWhileLoading: false });

    // "Done loading" needs the joiner's cylinder too.
    await w.load(std.DR1, t1, [2, 31]);
    const early = await scans.finishStop(std.DR1, t1.id, t1.pickupStopId);
    expect(early.status).toBe(409);
    expect(early.body).toMatchObject({ code: 'LOAD_INCOMPLETE', message: messageOf('LOAD_INCOMPLETE', { total: 4, done: 3 }) });
    expect(early.body.details).toMatchObject({ total: 4, done: 3 });
    await w.load(std.DR1, t1, [3]);
    await w.doneLoading(std.DR1, t1);
    for (const order of [x1, y1]) expect((await w.db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('IN_TRANSIT');

    // After "Done loading" the next order gets a trip of its own.
    const y2 = await w.placeOrder(Y1, 'C2');
    const fresh = await assignRaw(y2, std.DR1).expect(200);
    expect(fresh.body.appendedToExistingTrip).toBe(false);
    expect(fresh.body.tripId).not.toBe(t1.id);
    expect((await w.db.auditLog.findFirstOrThrow({ where: { action: 'order.assign', resourceId: y2.id } })).diff).toMatchObject({
      appended: false,
      joinedWhileLoading: false,
    });
    await w.walletClean();
  });

  it("FEE-031 A joining order is refundable until the next load scan on its trip; loads before it joined don't count", async () => {
    const { std } = w;
    const x1 = await w.placeOrder(X1);
    const t1 = await w.assign(x1, std.DR1);
    await w.load(std.DR1, t1, [1]);
    expect((await w.db.order.findUniqueOrThrow({ where: { id: x1.id } })).loadStartedAt).not.toBeNull();

    // Y1 joins after the first load: not started, so its whole cost comes back.
    const y1 = await w.placeOrder(Y1, 'C2');
    expect((await w.assign(y1, std.DR1)).id).toBe(t1.id);
    const before = await w.as(std.DA).get(`/orders/${y1.id}`).expect(200);
    expect(before.body).toMatchObject({ loadStartedAt: null, stage: 'DRIVER_ASSIGNED', cancel: { allowed: true, refundPaisa: '40000', noRefundReason: null } });
    const balance = await w.balance();
    const refunded = await cancel(y1).expect(200);
    expect(refunded.body.refundedPaisa).toBe('40000');
    expect(await w.balance()).toBe(balance + 40_000n);
    expect(await w.db.ledgerEntry.count({ where: { orderId: y1.id, entryType: 'CREDIT_ORDER_REVERSAL' } })).toBe(1);
    expect((await w.db.tripStop.findFirstOrThrow({ where: { tripId: t1.id, orderId: y1.id } })).status).toBe('CANCELLED');

    // Another joiner, then a load of any size on the trip: it is stamped, and a cancel returns nothing.
    const y2 = await w.placeOrder(Y1, 'C2');
    expect((await w.assign(y2, std.DR1)).id).toBe(t1.id);
    await w.load(std.DR1, t1, [2]);
    const stamped = await w.as(std.DA).get(`/orders/${y2.id}`).expect(200);
    expect(stamped.body).toMatchObject({ loadStartedAt: expect.any(String), cancel: { allowed: true, refundPaisa: '0', noRefundReason: 'DELIVERY_STARTED' } });
    const none = await cancel(y2).expect(200);
    expect(none.body.refundedPaisa).toBe('0');
    expect(await w.db.ledgerEntry.count({ where: { orderId: y2.id, entryType: 'CREDIT_ORDER_REVERSAL' } })).toBe(0);
    await w.walletClean();
  });

  it('FEE-031 A joiner covered by spares already on the van starts at "Done loading", with no load of its own', async () => {
    const { std } = w;
    // Sana's order is loaded, then cancelled after loading: AG-C0001 stays on the van as a spare (no refund).
    const sana = await w.placeOrder(SANA_ONE);
    const t1 = await w.assign(sana, std.DR1);
    await w.load(std.DR1, t1, [1]);
    expect((await cancel(sana).expect(200)).body.refundedPaisa).toBe('0');
    expect((await w.db.trip.findUniqueOrThrow({ where: { id: t1.id } })).status).toBe('IN_PROGRESS');

    // Usman's 11.8 kg joins the still-loading trip; the spare covers it, so no load scan is needed.
    const y1 = await w.placeOrder(Y1, 'C2');
    expect((await w.assign(y1, std.DR1)).id).toBe(t1.id);
    expect((await pickupOf(t1.id)).progress).toMatchObject({ neededCount: 1, doneCount: 1, complete: true });
    expect((await w.as(std.DA).get(`/orders/${y1.id}`).expect(200)).body.cancel).toEqual({ allowed: true, refundPaisa: '40000', noRefundReason: null });
    await w.doneLoading(std.DR1, t1);
    const after = await w.as(std.DA).get(`/orders/${y1.id}`).expect(200);
    expect(after.body).toMatchObject({ status: 'IN_TRANSIT', loadStartedAt: null, cancel: { allowed: true, refundPaisa: '0', noRefundReason: 'DELIVERY_STARTED' } });
    expect((await cancel(y1).expect(200)).body.refundedPaisa).toBe('0');
    await w.walletClean();
  });

  it('ASG-014 An order that joined a loading trip can change driver until the next load scan; an order loaded on it cannot', async () => {
    const { std } = w;
    const x1 = await w.placeOrder(X1);
    const t1 = await w.assign(x1, std.DR1);
    await w.load(std.DR1, t1, [1, 2]);
    const y1 = await w.placeOrder(Y1, 'C2');
    expect((await w.assign(y1, std.DR1)).id).toBe(t1.id);
    expect((await w.as(std.SA1).get(`/orders/${y1.id}`).expect(200)).body.allowedActions).toContain('REASSIGN');
    expect((await w.as(std.SA1).get(`/orders/${x1.id}`).expect(200)).body.allowedActions).not.toContain('REASSIGN');

    const moved = await assignRaw(y1, std.DR2, 'Imran is closer to Usman').expect(200);
    expect(moved.body).toMatchObject({ driverId: std.DR2.id, reassignedFromTripId: t1.id, appendedToExistingTrip: false });
    expect((await w.db.tripStop.findFirstOrThrow({ where: { tripId: t1.id, orderId: y1.id } })).status).toBe('CANCELLED');
    expect((await w.db.trip.findUniqueOrThrow({ where: { id: t1.id } })).status).toBe('IN_PROGRESS');
    expect((await pickupOf(t1.id)).progress).toMatchObject({ neededCount: 3 });
    const audit = await w.db.auditLog.findFirstOrThrow({ where: { action: 'order.reassign', resourceId: y1.id } });
    expect(audit.diff).toMatchObject({ fromTripId: t1.id, toTripId: moved.body.tripId, appended: false, joinedWhileLoading: false });

    const refused = await assignRaw(x1, std.DR2, 'Imran is closer to Sana');
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'ASSIGN_ORDER_LOADED', details: { plateNo: 'LEA-101' }, message: messageOf('ASSIGN_ORDER_LOADED', { plateNo: 'LEA-101' }) });
    expect((await w.db.order.findUniqueOrThrow({ where: { id: x1.id } })).tripId).toBe(t1.id);
    await w.walletClean();
  });

  it('ASG-013 Two assignments to one driver at the same moment make one trip (20 rounds)', async () => {
    const { std } = w;
    for (let round = 1; round <= 20; round += 1) {
      await w.topUp(650);
      const sana = await w.placeOrder(SANA_ONE);
      const usman = await w.placeOrder(Y1, 'C2');
      const [a, b] = await Promise.all([assignRaw(sana, std.DR1).then((r) => r), assignRaw(usman, std.DR1).then((r) => r)]);
      expect({ round, statuses: [a.status, b.status] }).toEqual({ round, statuses: [200, 200] });
      expect({ round, same: a.body.tripId === b.body.tripId }).toEqual({ round, same: true });
      expect([a.body.appendedToExistingTrip, b.body.appendedToExistingTrip].sort()).toEqual([false, true]);
      const open = await w.db.trip.findMany({ where: { driverId: std.DR1.id, status: { in: [...OPEN_TRIPS] } }, include: { stops: true } });
      expect({ round, open: open.length }).toEqual({ round, open: 1 });
      const stops = open[0].stops;
      expect(stops.filter((stop) => stop.stopType === 'STORE_PICKUP')).toHaveLength(1);
      expect(stops.filter((stop) => stop.stopType === 'DELIVERY').map((stop) => stop.seq).sort()).toEqual([1, 2]);
      // Out of the way for the next round: both cancelled (nothing loaded, so refunded), the trip aborted.
      for (const order of [sana, usman]) expect((await cancel(order).expect(200)).body.refundedPaisa).not.toBe('0');
      expect((await w.db.trip.findUniqueOrThrow({ where: { id: a.body.tripId } })).status).toBe('ABORTED');
    }
    await w.walletClean();
  });

  it('ASG-016 An assignment racing "Done loading": either it joins and "Done loading" waits for it, or it gets a new trip (20 rounds)', async () => {
    const { std, scans } = w;
    const outcomes = { joined: 0, newTrip: 0 };
    for (let round = 1; round <= 20; round += 1) {
      await w.topUp(650);
      const sana = await w.placeOrder(SANA_ONE);
      const t1 = await w.assign(sana, std.DR1);
      const [full] = await registerCylinders({ distributor: std.DA, cylinderTypeId: std.sizes.kg11_8, count: 1, actor: std.SA1 });
      await scans.tripScan(std.DR1, t1.id, { stopId: t1.pickupStopId, action: 'LOAD', code: full.qrCode }).expect(201);
      const usman = await w.placeOrder(Y1, 'C2');
      const [assign, done] = await Promise.all([
        assignRaw(usman, std.DR1).then((r) => r),
        scans.finishStop(std.DR1, t1.id, t1.pickupStopId).then((r) => r),
      ]);
      expect({ round, assign: assign.status }).toEqual({ round, assign: 200 });
      const pickup = await w.db.tripStop.findUniqueOrThrow({ where: { id: t1.pickupStopId } });
      const usmanNow = await w.db.order.findUniqueOrThrow({ where: { id: usman.id } });
      if (assign.body.tripId === t1.id) {
        outcomes.joined += 1;
        expect({ round, done: done.status, code: done.body.code, pickup: pickup.status }).toEqual({ round, done: 409, code: 'LOAD_INCOMPLETE', pickup: 'ARRIVED' });
        expect(done.body.details).toMatchObject({ total: 2, done: 1 });
        expect(usmanNow).toMatchObject({ status: 'ASSIGNED', tripId: t1.id });
        // Out of the way: Usman's order goes (refunded: no load since it joined), then T1's loading ends.
        expect((await cancel(usman).expect(200)).body.refundedPaisa).toBe('40000');
        await w.doneLoading(std.DR1, t1);
      } else {
        outcomes.newTrip += 1;
        expect({ round, done: done.status, pickup: pickup.status, appended: assign.body.appendedToExistingTrip }).toEqual({
          round,
          done: 200,
          pickup: 'DONE',
          appended: false,
        });
        expect((await cancel(usman).expect(200)).body.refundedPaisa).toBe('40000');
      }
      // Never: Usman's order ASSIGNED on T1 with T1's store stop DONE (left behind by "Done loading").
      expect(usmanNow.tripId === t1.id && pickup.status === 'DONE').toBe(false);
    }
    expect(outcomes.joined + outcomes.newTrip).toBe(20);
    await w.walletClean();
  });

  it('ASG-017 Two crossing driver changes never deadlock and leave each order on one trip (20 rounds)', async () => {
    const { std } = w;
    for (let round = 1; round <= 20; round += 1) {
      await w.topUp(650);
      const o1 = await w.placeOrder(SANA_ONE);
      const o2 = await w.placeOrder(Y1, 'C2');
      await w.assign(o1, std.DR1);
      await w.assign(o2, std.DR2);
      const [a, b] = await Promise.all([
        assignRaw(o1, std.DR2, 'Crossing change').then((r) => r),
        assignRaw(o2, std.DR1, 'Crossing change').then((r) => r),
      ]);
      expect({ round, a: a.status, b: b.status, codes: [a.body.code, b.body.code] }).toEqual({ round, a: 200, b: 200, codes: [undefined, undefined] });
      for (const [order, driver] of [
        [o1, std.DR2],
        [o2, std.DR1],
      ] as const) {
        const row = await w.db.order.findUniqueOrThrow({ where: { id: order.id }, include: { trip: true } });
        expect({ round, driver: row.trip?.driverId, status: row.trip?.status && OPEN_TRIPS.includes(row.trip.status as never) }).toEqual({
          round,
          driver: driver.id,
          status: true,
        });
        const openStops = await w.db.tripStop.count({
          where: { orderId: order.id, stopType: 'DELIVERY', status: { in: ['PENDING', 'ARRIVED'] }, trip: { status: { in: [...OPEN_TRIPS] } } },
        });
        expect({ round, openStops }).toEqual({ round, openStops: 1 });
      }
      for (const order of [o1, o2]) await cancel(order).expect(200);
      expect(await w.db.trip.count({ where: { status: { in: [...OPEN_TRIPS] } } })).toBe(0);
    }
    await w.walletClean();
  });

  it('ASG-015 Cancelling one order of a loaded shared trip closes only its visit; its load rides back as a spare', async () => {
    const { std, scans } = w;
    const x1 = await w.placeOrder(X1);
    const y1 = await w.placeOrder(Y1, 'C2');
    const t1 = await w.assign(x1, std.DR1);
    expect((await w.assign(y1, std.DR1)).id).toBe(t1.id);
    await w.load(std.DR1, t1, [1, 2, 31, 3]);
    await w.doneLoading(std.DR1, t1);

    expect((await cancel(y1).expect(200)).body.refundedPaisa).toBe('0');
    const sanaStop = await t1.stopFor(x1.id);
    const usmanStop = await t1.stopFor(y1.id);
    expect((await w.db.tripStop.findUniqueOrThrow({ where: { id: usmanStop } })).status).toBe('CANCELLED');
    expect((await w.db.tripStop.findUniqueOrThrow({ where: { id: sanaStop } })).status).toBe('PENDING');
    expect((await w.db.trip.findUniqueOrThrow({ where: { id: t1.id } })).status).toBe('IN_PROGRESS');
    expect((await w.db.order.findUniqueOrThrow({ where: { id: x1.id } })).status).toBe('IN_TRANSIT');

    await w.hand(std.DR1, t1, x1, [1, 2, 31]);
    expect((await w.finishVisit(std.DR1, t1, x1)).status).toBe(200);
    const view = await scans.trip(std.DR1, t1.id).expect(200);
    expect(view.body.van.cylinders).toEqual([{ shortCode: 'AG-C0003', sizeLabel: '11.8 kg', state: 'FULL', came: 'SPARE', outForDelivery: false }]);
    expect((await w.receive(3)).status).toBe(201);
    await scans.finishTrip(std.DR1, t1.id, {}).expect(200);
    await w.walletClean();
  });

  it("ASG-015 Failing one order of a shared trip closes only its visit; its fulls ride back as Not delivered", async () => {
    const { std, scans } = w;
    const x1 = await w.placeOrder(X1);
    const y1 = await w.placeOrder(Y1, 'C2');
    const t1 = await w.assign(x1, std.DR1);
    expect((await w.assign(y1, std.DR1)).id).toBe(t1.id);
    await w.load(std.DR1, t1, [1, 2, 31, 3]);
    await w.doneLoading(std.DR1, t1);

    await scans.failOrder(std.DR1, y1.id, { reasonCode: 'CUSTOMER_NOT_HOME' }).expect(200);
    expect((await w.db.tripStop.findUniqueOrThrow({ where: { id: await t1.stopFor(y1.id) } })).status).toBe('FAILED');
    expect((await w.db.tripStop.findUniqueOrThrow({ where: { id: await t1.stopFor(x1.id) } })).status).toBe('PENDING');
    const view = await scans.trip(std.DR1, t1.id).expect(200);
    const byCode = Object.fromEntries(view.body.van.cylinders.map((c: { shortCode: string }) => [c.shortCode, c]));
    expect(byCode['AG-C0003']).toMatchObject({ came: 'NOT_DELIVERED', outForDelivery: false });
    // Sana's three are still owed to her open visit.
    for (const code of ['AG-C0001', 'AG-C0002', 'AG-C0031']) expect(byCode[code]).toMatchObject({ came: 'NOT_DELIVERED', outForDelivery: true });
    expect((await w.db.trip.findUniqueOrThrow({ where: { id: t1.id } })).status).toBe('IN_PROGRESS');
    await w.walletClean();
  });

  it('DRV-063 STR-014 Fulls still owed to an open visit are out for delivery: mid-trip, Unload and the store list only what comes back', async () => {
    const { std, scans } = w;
    await w.withCustomer(11, 'C1');
    const x1 = await w.placeOrder([
      { size: '11.8', full: 2, back: 1 },
      { size: '45.4', full: 1 },
    ]);
    const y1 = await w.placeOrder(Y1, 'C2');
    const t1 = await w.assign(x1, std.DR1);
    expect((await w.assign(y1, std.DR1)).id).toBe(t1.id);
    await w.load(std.DR1, t1, [1, 2, 31, 3]);
    await w.doneLoading(std.DR1, t1);

    // Sana's visit: three given, AG-C0011 taken back Empty.
    await w.hand(std.DR1, t1, x1, [1, 2, 31]);
    await w.takeBack(std.DR1, t1, x1, 11, 'EMPTY');
    expect((await w.finishVisit(std.DR1, t1, x1)).status).toBe(200);

    const view = await scans.trip(std.DR1, t1.id).expect(200);
    expect(view.body.van.cylinders).toEqual(
      expect.arrayContaining([
        { shortCode: 'AG-C0011', sizeLabel: '11.8 kg', state: 'EMPTY', came: 'TAKEN_BACK', outForDelivery: false },
        { shortCode: 'AG-C0003', sizeLabel: '11.8 kg', state: 'FULL', came: 'NOT_DELIVERED', outForDelivery: true },
      ]),
    );
    expect(view.body.van.cylinders).toHaveLength(2);
    // The store lists only what is coming back, and can receive it before Usman's visit.
    const incoming = await scans.storeIncoming(std.DA).expect(200);
    expect(incoming.body.vans.flatMap((van: { cylinders: Array<{ shortCode: string; came: string }> }) => van.cylinders.map((c) => `${c.shortCode} ${c.came}`))).toEqual([
      'AG-C0011 TAKEN_BACK',
    ]);
    expect((await w.receive(11)).status).toBe(201);
    expect((await scans.storeIncoming(std.DA).expect(200)).body.vans).toEqual([]);

    // Usman's visit then goes as usual, and the trip finishes.
    await w.hand(std.DR1, t1, y1, [3]);
    expect((await w.finishVisit(std.DR1, t1, y1)).status).toBe(200);
    await scans.finishTrip(std.DR1, t1.id, {}).expect(200);
    await w.walletClean();
  });

  it('HLD-026 A delivered order\'s undelivered full rides back as "Not delivered"; an open load needs only what was given', async () => {
    const { std, scans } = w;
    const x1 = await w.placeOrder(X1);
    const t1 = await w.assign(x1, std.DR1);
    await w.load(std.DR1, t1, [1, 2, 31]);
    // Visits aren't gated on "Done loading": Sana takes two 11.8 kg and doesn't need the 45.4 kg.
    await w.hand(std.DR1, t1, x1, [1, 2]);
    const short = await w.finishVisit(std.DR1, t1, x1, { giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED' } });
    expect(short.status).toBe(200);
    expect(short.body.order).toMatchObject({ status: 'DELIVERED', deliveryMethod: 'SCANNED' });

    // R7: the still-open load needs what the DELIVERED order was given; the 45.4 kg is no longer needed.
    const pickup = (await pickupOf(t1.id)).progress;
    expect(pickup.lines).toEqual([
      { cylinderTypeId: std.sizes.kg11_8, sizeLabel: '11.8 kg', needed: 2, done: 2 },
      { cylinderTypeId: std.sizes.kg45_4, sizeLabel: '45.4 kg', needed: 0, done: 1 },
    ]);
    expect(pickup).toMatchObject({ neededCount: 2, doneCount: 2, complete: true });

    // The 45.4 kg is coming back as Not delivered, not out for delivery, and the store lists it.
    const view = await scans.trip(std.DR1, t1.id).expect(200);
    expect(view.body.van.cylinders).toEqual([{ shortCode: 'AG-C0031', sizeLabel: '45.4 kg', state: 'FULL', came: 'NOT_DELIVERED', outForDelivery: false }]);
    const incoming = await scans.storeIncoming(std.DA).expect(200);
    expect(incoming.body.vans[0].cylinders).toEqual([
      { shortCode: 'AG-C0031', sizeLabel: '45.4 kg', state: 'FULL', came: 'NOT_DELIVERED', from: null, refill: null },
    ]);
    await w.doneLoading(std.DR1, t1);
    const refused = await scans.finishTrip(std.DR1, t1.id, {});
    expect(refused.status).toBe(409);
    expect(refused.body.details.cylinders).toEqual([{ shortCode: 'AG-C0031', sizeLabel: '45.4 kg', state: 'FULL', came: 'NOT_DELIVERED', outForDelivery: false }]);
    expect((await w.receive(31)).status).toBe(201);
    await scans.finishTrip(std.DR1, t1.id, {}).expect(200);
    await w.walletClean();
  });

  it('ORD-023 An order is Delivered at its own door while its trip goes on', async () => {
    const { std } = w;
    await w.setting('confirmation.enabled', true);
    const x1 = await w.placeOrder(X1);
    const y1 = await w.placeOrder(Y1, 'C2');
    const t1 = await w.assign(x1, std.DR1);
    expect((await w.assign(y1, std.DR1)).id).toBe(t1.id);
    await w.load(std.DR1, t1, [1, 2, 31, 3]);
    await w.doneLoading(std.DR1, t1);
    await w.hand(std.DR1, t1, x1, [1, 2, 31]);
    expect((await w.finishVisit(std.DR1, t1, x1)).status).toBe(200);

    const done = await w.as(std.DA).get(`/orders/${x1.id}`).expect(200);
    expect(done.body).toMatchObject({ status: 'DELIVERED', stage: 'DELIVERED', deliveredAt: expect.any(String), allowedActions: [] });
    expect(await w.db.deliveryConfirmation.count({ where: { orderId: x1.id } })).toBe(1);
    const board = await w.as(std.SA1).get('/orders/board?tab=done-today').expect(200);
    expect(board.body.items.map((item: { id: string }) => item.id)).toContain(x1.id);
    expect((await w.db.trip.findUniqueOrThrow({ where: { id: t1.id } })).status).toBe('IN_PROGRESS');
    expect((await w.as(std.DA).get(`/orders/${y1.id}`).expect(200)).body).toMatchObject({ status: 'IN_TRANSIT', stage: 'ON_THE_WAY' });
    await w.setting('confirmation.enabled', false);
    await w.walletClean();
  });

  it("ORD-023 Each order of a shared trip shows its own load, shared out in visit order", async () => {
    const { std } = w;
    const x1 = await w.placeOrder(X1);
    const y1 = await w.placeOrder(Y1, 'C2');
    const t1 = await w.assign(x1, std.DR1);
    expect((await w.assign(y1, std.DR1)).id).toBe(t1.id);
    await w.load(std.DR1, t1, [1, 2]);
    const sana = await w.as(std.DA).get(`/orders/${x1.id}`).expect(200);
    const usman = await w.as(std.SA1).get(`/orders/${y1.id}`).expect(200);
    expect(sana.body).toMatchObject({ stage: 'LOADING', load: { done: 2, total: 3 } });
    expect(usman.body).toMatchObject({ stage: 'LOADING', load: { done: 0, total: 1 } });
    const board = await w.as(std.SA1).get('/orders/board?tab=in-progress').expect(200);
    const rows = Object.fromEntries(board.body.items.map((item: { id: string; load: unknown }) => [item.id, item.load]));
    expect(rows).toMatchObject({ [x1.id]: { done: 2, total: 3 }, [y1.id]: { done: 0, total: 1 } });
    // The driver never gets it.
    expect((await w.as(std.DR1).get(`/orders/${x1.id}`).expect(200)).body).not.toHaveProperty('load');
  });
});
