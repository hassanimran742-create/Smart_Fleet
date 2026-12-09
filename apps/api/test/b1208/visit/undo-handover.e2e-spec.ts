/**
 * b1208 change 2b (Undo a hand-over, visit.md §5.2; U-12.3, U-13, U-15): before finishing the visit the driver can put
 * a cylinder he handed over back on the van. Every undo is a real read of that cylinder (ADR-13's holder rule is
 * unchanged): a QR undo is recorded with source SCAN; a typed one with source TYPED, the typed-entry gate (403 before
 * any lookup) and its `custody.typed_entry` row. The event is HANDOVER_UNDONE (CLIENT → the trip's van, Full), the
 * visit's GIVEN row goes, the DELIVERED event stays in the log, and `order.handover_undo` is audited. R14 stays per
 * visit. "Handover started" is net of undos; the reassign guard isn't. No money.
 */
import { randomUUID } from 'crypto';
import type { INestApplication } from '@nestjs/common';
import { countDay } from '../../../src/modules/day-end/day-end-summary';
import { createTestApp } from '../../helpers/app';
import { resetDb } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { registerCylinders } from '../../helpers/runs';
import { buildWorld, messageOf, X1, Y1, type Line, type PlacedOrder, type Trip, type World } from '../../inc2/scan/support/world';

jest.setTimeout(300_000);

/** The installed 0.1.0 app's headers. */
const OLD_APP = { 'X-App-Variant': 'driver', 'X-App-Version': '0.1.0' };

describeDb('b1208 visit: undo a hand-over', () => {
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

  /** `lines` for Sana on DR1's trip, `loaded` loaded and "Done loading" done; Sana holds `withSana` from earlier. */
  async function atSana(lines: Line[], loaded: number[], withSana: number[] = []): Promise<{ order: PlacedOrder; trip: Trip; stop: string }> {
    for (const n of withSana) await w.withCustomer(n, 'C1');
    const order = await w.placeOrder(lines);
    const trip = await w.assign(order, w.std.DR1);
    await w.load(w.std.DR1, trip, loaded);
    await w.doneLoading(w.std.DR1, trip);
    return { order, trip, stop: await trip.stopFor(order.id) };
  }

  const pickupDone = async (trip: Trip) => {
    const view = await w.scans.trip(w.std.DR1, trip.id).expect(200);
    return view.body.stops.find((stop: { id: string }) => stop.id === trip.pickupStopId).progress.doneCount as number;
  };

  it('DRV-067 Undo (a scan of the cylinder) puts a just-delivered cylinder back on the van as Full, once', async () => {
    const { std, scans } = w;
    const { order, trip, stop } = await atSana(X1, [1, 2, 31]);
    await w.hand(std.DR1, trip, order, [1, 2]);
    expect(await pickupDone(trip)).toBe(3);

    const scanId = randomUUID();
    const res = await scans.undo(std.DR1, trip.id, { scanId, stopId: stop, code: w.ag(2).qrCode }).expect(201);
    expect(res.body).toMatchObject({
      result: 'RECORDED',
      scan: { scanId, action: 'UNDO_HANDOVER' },
      cylinder: { id: w.ag(2).id, shortCode: 'AG-C0002', state: 'FULL', holder: { type: 'VEHICLE', label: 'LEA-101' } },
    });
    expect(res.body.stop.progress.give).toMatchObject({ doneCount: 1, neededCount: 3 });
    expect(res.body.stop.progress.give.items.map((item: { shortCode: string }) => item.shortCode)).toEqual(['AG-C0001']);
    // The load is unchanged: the cylinder went from "handed over" back to "on the van".
    expect(await pickupDone(trip)).toBe(3);

    // The same scan id: a replay; the same undo under a new scan id: already done. Neither writes.
    const replay = await scans.undo(std.DR1, trip.id, { scanId, stopId: stop, code: w.ag(2).qrCode });
    expect({ status: replay.status, header: replay.headers['idempotent-replay'], result: replay.body.result }).toEqual({ status: 200, header: 'true', result: 'ALREADY_RECORDED' });
    const repeat = await scans.undo(std.DR1, trip.id, { stopId: stop, code: w.ag(2).qrCode });
    expect({ status: repeat.status, header: repeat.headers['x-already-applied'], result: repeat.body.result }).toEqual({ status: 200, header: 'true', result: 'ALREADY_RECORDED' });
    expect(await w.eventCount(2, 'HANDOVER_UNDONE')).toBe(1);
    expect(await w.db.auditLog.count({ where: { action: 'order.handover_undo' } })).toBe(1);

    // Two undos of one cylinder at the same moment: one records it, the other is a repeat.
    const both = await Promise.all([
      scans.undo(std.DR1, trip.id, { stopId: stop, code: w.ag(1).qrCode }).then((r) => r),
      scans.undo(std.DR1, trip.id, { stopId: stop, code: w.ag(1).qrCode }).then((r) => r),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(both.find((r) => r.status === 200)?.headers['x-already-applied']).toBe('true');
    expect(await w.eventCount(1, 'HANDOVER_UNDONE')).toBe(1);
    expect(await w.db.stopCylinder.count({ where: { tripStopId: stop, direction: 'GIVEN' } })).toBe(0);
    expect(await w.balance()).toBe(475_000n);
    await w.walletClean();
  });

  it("HLD-027 An undo is one logged move, with the read's own source (scan or typed): holder, state, last move, responsible driver and history", async () => {
    const { std, scans } = w;
    const { order, trip, stop } = await atSana(X1, [1, 2, 31]);
    await w.hand(std.DR1, trip, order, [1, 2, 31]);
    const delivered = await w.db.cylinderEvent.findFirstOrThrow({ where: { cylinderId: w.ag(2).id, eventType: 'DELIVERED' } });

    await scans.undo(std.DR1, trip.id, { stopId: stop, code: w.ag(2).qrCode }).expect(201);
    const cylinder = await w.db.cylinder.findUniqueOrThrow({ where: { id: w.ag(2).id } });
    expect(cylinder).toMatchObject({ custodyType: 'VEHICLE', custodyId: std.DR1.vehicleId, state: 'FULL' });
    const undo = await w.db.cylinderEvent.findUniqueOrThrow({ where: { id: cylinder.lastEventId as string } });
    expect(undo).toMatchObject({
      eventType: 'HANDOVER_UNDONE',
      source: 'SCAN',
      fromCustodyType: 'CLIENT',
      fromCustodyId: std.C1.id,
      toCustodyType: 'VEHICLE',
      toCustodyId: std.DR1.vehicleId,
      fromState: 'FULL',
      toState: 'FULL',
      actorUserId: std.DR1.userId,
      tripId: trip.id,
      tripStopId: stop,
      orderId: order.id,
    });
    // The GIVEN row is gone; the DELIVERED event stays in the log.
    expect(await w.db.stopCylinder.count({ where: { tripStopId: stop, cylinderId: w.ag(2).id } })).toBe(0);
    expect(await w.db.cylinderEvent.count({ where: { id: delivered.id } })).toBe(1);
    const audits = await w.db.auditLog.findMany({ where: { action: 'order.handover_undo' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: std.DR1.userId, resourceType: 'order', resourceId: order.id, distributorId: std.DA.id });
    expect(audits[0].diff).toEqual({
      no: order.shortCode,
      cylinder: 'AG-C0002',
      size: '11.8 kg',
      eventId: undo.id,
      undoneEventId: delivered.id,
      tripId: trip.id,
      stopId: stop,
      entryMethod: 'QR',
    });
    // The legacy inventory lots are kept in step: one 11.8 kg back on the van, two with Sana.
    const lot = (holderType: 'VEHICLE' | 'CLIENT', holderId: string) =>
      w.db.inventoryLot.findFirst({ where: { holderType, holderId, cylinderTypeId: std.sizes.kg11_8, state: 'FULL' }, select: { count: true } });
    expect((await lot('VEHICLE', std.DR1.vehicleId as string))?.count).toBe(1);
    expect((await lot('CLIENT', std.C1.id))?.count).toBe(1);
    // The trip's driver is responsible; the history lists the hand-over, then its undo.
    const history = await scans.cylinderHistory(std.SA1, w.ag(2).qrCode).expect(200);
    expect(history.body.events.map((event: { action: string }) => event.action).slice(-2)).toEqual(['DELIVERED', 'HANDOVER_UNDONE']);
    expect(history.body.holder).toMatchObject({ type: 'VEHICLE', label: 'LEA-101', responsible: { name: 'Kashif' } });

    // A typed undo is a typed read: source TYPED, its custody.typed_entry row, and its entry method on the audit.
    const typed = await scans.undo(std.DR1, trip.id, { stopId: stop, code: '0031', entryMethod: 'TYPED' }).expect(201);
    expect(typed.body.cylinder).toMatchObject({ id: w.ag(31).id, shortCode: 'AG-C0031' });
    const typedEvent = await w.db.cylinderEvent.findFirstOrThrow({ where: { cylinderId: w.ag(31).id, eventType: 'HANDOVER_UNDONE' } });
    expect(typedEvent.source).toBe('TYPED');
    const typedEntry = await w.db.auditLog.findFirstOrThrow({ where: { action: 'custody.typed_entry', resourceId: w.ag(31).id } });
    expect(typedEntry.diff).toMatchObject({ typed: '0031', shortCode: 'AG-C0031', action: 'UNDO_HANDOVER', eventId: typedEvent.id, tripId: trip.id });
    expect((await w.db.auditLog.findFirstOrThrow({ where: { action: 'order.handover_undo', diff: { path: ['entryMethod'], equals: 'TYPED' } } })).resourceId).toBe(order.id);

    // With typed entry off, a typed undo is refused before any lookup (an unknown number too): 403, nothing moves.
    await w.setting('custody.typedEntry.enabled', false);
    for (const code of ['0001', '9999']) {
      const off = await scans.undo(std.DR1, trip.id, { stopId: stop, code, entryMethod: 'TYPED' });
      expect({ code, status: off.status, error: off.body.code }).toEqual({ code, status: 403, error: 'FEATURE_DISABLED' });
    }
    expect(await w.holder(1)).toMatchObject({ custodyType: 'CLIENT', custodyId: std.C1.id });
    await w.setting('custody.typedEntry.enabled', true);
    expect(await w.balance()).toBe(475_000n);
    await w.walletClean();
  });

  it('DRV-068 Undo is refused for a cylinder not given on this visit, after the visit, or by anyone else', async () => {
    const { std, scans } = w;
    // The store stop stays open here (visits aren't gated on "Done loading"), so its own refusal shows.
    await w.withCustomer(11, 'C1');
    const order = await w.placeOrder([{ size: '11.8', full: 2, back: 1 }, { size: '45.4', full: 1 }]);
    const trip = await w.assign(order, std.DR1);
    await w.load(std.DR1, trip, [1, 2, 31]);
    const stop = await trip.stopFor(order.id);
    await w.hand(std.DR1, trip, order, [1]);
    await w.takeBack(std.DR1, trip, order, 11, 'EMPTY');
    const refuse = async (req: ReturnType<typeof scans.undo>, status: number, code: string) => {
      const res = await req;
      expect({ status: res.status, code: res.body.code }).toEqual({ status, code });
      return res;
    };

    // Not on this visit's given list: a cylinder still on the van, and one taken back on this visit.
    const notGiven = await refuse(scans.undo(std.DR1, trip.id, { stopId: stop, code: w.ag(2).qrCode }), 409, 'SCAN_NOT_GIVEN_THIS_VISIT');
    expect(notGiven.body.message).toBe(messageOf('SCAN_NOT_GIVEN_THIS_VISIT'));
    expect(notGiven.body.message).toBe("This cylinder wasn't delivered on this visit.");
    expect(notGiven.body.details.progress).toMatchObject({ type: 'DELIVERY', give: { doneCount: 1 } });
    await refuse(scans.undo(std.DR1, trip.id, { stopId: stop, code: w.ag(11).qrCode }), 409, 'SCAN_NOT_GIVEN_THIS_VISIT');
    await refuse(scans.undo(std.DR1, trip.id, { stopId: stop, code: 'NO-SUCH-QR' }), 404, 'SCAN_CYLINDER_UNKNOWN');
    // Not at the store stop; not by anyone else.
    await refuse(scans.undo(std.DR1, trip.id, { stopId: trip.pickupStopId, code: w.ag(1).qrCode }), 403, 'SCAN_EVENT_NOT_ALLOWED');
    await refuse(scans.undo(std.DR2, trip.id, { stopId: stop, code: w.ag(1).qrCode }), 404, 'NOT_FOUND');
    await refuse(scans.undo(std.DA, trip.id, { stopId: stop, code: w.ag(1).qrCode }), 403, 'PERMISSION_DENIED');
    await refuse(scans.undo(std.SA1, trip.id, { stopId: stop, code: w.ag(1).qrCode }), 403, 'PERMISSION_DENIED');
    expect(await w.holder(1)).toMatchObject({ custodyType: 'CLIENT', custodyId: std.C1.id });

    // After the visit: closed.
    await w.hand(std.DR1, trip, order, [2, 31]);
    expect((await w.finishVisit(std.DR1, trip, order)).status).toBe(200);
    const after = await refuse(scans.undo(std.DR1, trip.id, { stopId: stop, code: w.ag(1).qrCode }), 409, 'SCAN_STOP_CLOSED');
    expect(after.body.details.currentStatus).toBe('DONE');
    expect(await w.db.cylinderEvent.count({ where: { eventType: 'HANDOVER_UNDONE' } })).toBe(0);
    expect(await w.db.auditLog.count({ where: { action: 'order.handover_undo' } })).toBe(0);
  });

  it('DRV-068 Undo is refused on a visit an old app\'s Delivered tap already delivered, and across two visits of one customer', async () => {
    const { std, scans } = w;
    // The 0.1.0 tap delivers the order and keeps the visit open for its returns: the given list stays as delivered.
    const { order, trip, stop } = await atSana([{ size: '11.8', full: 1, back: 1 }], [1]);
    await w.hand(std.DR1, trip, order, [1]);
    await w.as(std.DR1).patch(`/orders/${order.id}/status`).set(OLD_APP).send({ status: 'DELIVERED' }).expect(200);
    expect((await w.db.tripStop.findUniqueOrThrow({ where: { id: stop } })).status).toBe('ARRIVED');
    const delivered = await scans.undo(std.DR1, trip.id, { stopId: stop, code: w.ag(1).qrCode });
    expect({ status: delivered.status, code: delivered.body.code, current: delivered.body.details?.currentStatus }).toEqual({
      status: 409,
      code: 'SCAN_STOP_CLOSED',
      current: 'DELIVERED',
    });

    // Two orders of Usman on one trip: given at the first visit, taken back at the second: no undo at the first.
    const first = await w.placeOrder(Y1, 'C2');
    const second = await w.placeOrder([{ size: '11.8', full: 1, back: 1 }], 'C2');
    const t2 = await w.assign(first, std.DR2);
    expect((await w.assign(second, std.DR2)).id).toBe(t2.id);
    await w.load(std.DR2, t2, [5, 6]);
    await w.doneLoading(std.DR2, t2);
    await w.hand(std.DR2, t2, first, [5]);
    await scans.tripScan(std.DR2, t2.id, { stopId: await t2.stopFor(second.id), action: 'TAKE_BACK', code: w.ag(5).qrCode, returnState: 'EMPTY' }).expect(201);
    const cross = await scans.undo(std.DR2, t2.id, { stopId: await t2.stopFor(first.id), code: w.ag(5).qrCode });
    expect({ status: cross.status, code: cross.body.code }).toEqual({ status: 409, code: 'SCAN_NOT_WITH_THIS_CUSTOMER' });
    expect(await w.db.stopCylinder.count({ where: { tripStopId: await t2.stopFor(first.id), cylinderId: w.ag(5).id, direction: 'GIVEN' } })).toBe(1);
  });

  it('DRV-069 After Undo the cylinder can be given again on the trip, never taken back on that visit', async () => {
    const { std, scans } = w;
    const x1 = await w.placeOrder([{ size: '11.8', full: 1, back: 1 }]);
    const y1 = await w.placeOrder(Y1, 'C2');
    const trip = await w.assign(x1, std.DR1);
    expect((await w.assign(y1, std.DR1)).id).toBe(trip.id);
    // Visits aren't gated on "Done loading": the store stop stays open here, so a LOAD can be tried again below.
    await w.load(std.DR1, trip, [1, 2]);
    const sana = await trip.stopFor(x1.id);
    const usman = await trip.stopFor(y1.id);
    await w.hand(std.DR1, trip, x1, [1]);

    // R14 (per visit): given here, it can't come back here; the words point at Undo.
    const swap = await scans.tripScan(std.DR1, trip.id, { stopId: sana, action: 'TAKE_BACK', code: w.ag(1).qrCode, returnState: 'EMPTY' });
    expect(swap.status).toBe(409);
    expect(swap.body).toMatchObject({ code: 'SCAN_GIVEN_THIS_VISIT', message: 'You just delivered this one. Given by mistake? Tap Undo.' });

    // Undone, it is on the van again: not with the customer, so no take-back of it.
    await scans.undo(std.DR1, trip.id, { stopId: sana, code: w.ag(1).qrCode }).expect(201);
    const back = await scans.tripScan(std.DR1, trip.id, { stopId: sana, action: 'TAKE_BACK', code: w.ag(1).qrCode, returnState: 'EMPTY' });
    expect({ status: back.status, code: back.body.code }).toEqual({ status: 409, code: 'SCAN_NOT_WITH_THIS_CUSTOMER' });
    // It counts as loaded on this run: a LOAD of it is a repeat, and it can be given again, here or at another visit.
    const reload = await scans.tripScan(std.DR1, trip.id, { stopId: trip.pickupStopId, action: 'LOAD', code: w.ag(1).qrCode });
    expect({ status: reload.status, header: reload.headers['x-already-applied'] }).toEqual({ status: 200, header: 'true' });
    await scans.tripScan(std.DR1, trip.id, { stopId: sana, action: 'HANDOVER', code: w.ag(1).qrCode }).expect(201);
    expect(await w.holder(1)).toMatchObject({ custodyType: 'CLIENT', custodyId: std.C1.id });
    await scans.undo(std.DR1, trip.id, { stopId: sana, code: w.ag(1).qrCode }).expect(201);
    await scans.tripScan(std.DR1, trip.id, { stopId: usman, action: 'HANDOVER', code: w.ag(1).qrCode }).expect(201);
    expect(await w.holder(1)).toMatchObject({ custodyType: 'CLIENT', custodyId: std.C2.id });
    // Sana gets the other one.
    await scans.tripScan(std.DR1, trip.id, { stopId: sana, action: 'HANDOVER', code: w.ag(2).qrCode }).expect(201);
    expect(await w.db.cylinderEvent.count({ where: { cylinderId: w.ag(1).id, eventType: { in: ['DELIVERED', 'HANDOVER_UNDONE'] } } })).toBe(5);
    await w.walletClean();
  });

  it('DRV-070 Undoing every hand-over brings back "Could not deliver" and the cancel terms', async () => {
    const { std, scans } = w;
    const { order, trip, stop } = await atSana(X1, [1, 2, 31]);
    await w.hand(std.DR1, trip, order, [1, 2]);
    const handed = await w.as(std.SA1).get(`/orders/${order.id}`).expect(200);
    expect(handed.body.allowedActions).not.toContain('MARK_FAILED');
    expect(handed.body.cancel.allowed).toBe(false);
    const refused = await scans.failOrder(std.DR1, order.id, { reasonCode: 'CUSTOMER_REFUSED' });
    expect(refused.body.code).toBe('ORDER_HANDOVER_STARTED');

    for (const n of [1, 2]) await scans.undo(std.DR1, trip.id, { stopId: stop, code: w.ag(n).qrCode }).expect(201);
    const undone = await w.as(std.SA1).get(`/orders/${order.id}`).expect(200);
    expect(undone.body.allowedActions).toContain('MARK_FAILED');
    // The reassign guard isn't net: a hand-over for this order happened (U-13).
    expect(undone.body.allowedActions).not.toContain('REASSIGN');
    expect(undone.body.cancel).toEqual({ allowed: true, refundPaisa: '0', noRefundReason: 'DELIVERY_STARTED' });
    const balance = await w.balance();
    const failed = await scans.failOrder(std.DR1, order.id, { reasonCode: 'CUSTOMER_REFUSED' }).expect(200);
    expect(failed.body.status).toBe('FAILED');
    expect(await w.balance()).toBe(balance);
    expect(await w.db.ledgerEntry.count({ where: { orderId: order.id, entryType: { not: 'DEBIT_ORDER' } } })).toBe(0);
    await w.walletClean();
  });

  it('DRV-067 An undo racing "Finish visit": either one wins, never both (10 rounds)', async () => {
    const { std, scans } = w;
    for (let round = 1; round <= 10; round += 1) {
      await w.topUp(250);
      const order = await w.placeOrder([{ size: '11.8', full: 2 }]);
      const trip = await w.assign(order, std.DR1);
      const fulls = await registerCylinders({ distributor: std.DA, cylinderTypeId: std.sizes.kg11_8, count: 2, actor: std.SA1 });
      for (const cylinder of fulls) await scans.tripScan(std.DR1, trip.id, { stopId: trip.pickupStopId, action: 'LOAD', code: cylinder.qrCode }).expect(201);
      await w.doneLoading(std.DR1, trip);
      const stop = await trip.stopFor(order.id);
      for (const cylinder of fulls) await scans.tripScan(std.DR1, trip.id, { stopId: stop, action: 'HANDOVER', code: cylinder.qrCode }).expect(201);
      const [undo, finish] = await Promise.all([
        scans.undo(std.DR1, trip.id, { stopId: stop, code: fulls[1].qrCode }).then((r) => r),
        w.finishVisit(std.DR1, trip, order).then((r) => r),
      ]);
      if (undo.status === 201) {
        expect({ round, finish: finish.status, code: finish.body.code }).toEqual({ round, finish: 409, code: 'GIVE_SHORT' });
        expect((await w.db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('IN_TRANSIT');
        expect((await w.finishVisit(std.DR1, trip, order, { giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED' } })).status).toBe(200);
        // The undone full rides back; the store receives it so the trip can finish.
        await scans.storeScan(std.DA, { code: fulls[1].qrCode }).expect(201);
      } else {
        expect({ round, finish: finish.status, undo: undo.status, code: undo.body.code }).toEqual({ round, finish: 200, undo: 409, code: 'SCAN_STOP_CLOSED' });
      }
      // Never both: a recorded undo on a visit delivered in full.
      const given = await w.db.stopCylinder.count({ where: { tripStopId: stop, direction: 'GIVEN' } });
      expect({ round, consistent: undo.status === 201 ? given === 1 : given === 2 }).toEqual({ round, consistent: true });
      await scans.finishTrip(std.DR1, trip.id, {}).expect(200);
    }
    await w.walletClean();
  });

  it('HLD-029 The day\'s delivered count leaves out undone hand-overs', async () => {
    const { std, scans } = w;
    const range = { start: new Date(Date.now() - 60 * 60 * 1000), end: new Date(Date.now() + 60 * 60 * 1000) };
    const delivered = async () =>
      (await countDay(w.db, { distributorId: std.DA.id, homeStoreId: std.DA.homeStoreId, range })).summary.deliveredToday;
    const { order, trip, stop } = await atSana(X1, [1, 2, 31]);
    await w.hand(std.DR1, trip, order, [1, 2, 31]);
    expect(await delivered()).toBe(3);
    await scans.undo(std.DR1, trip.id, { stopId: stop, code: w.ag(2).qrCode }).expect(201);
    expect(await delivered()).toBe(2);
    // Given again: three hand-overs in force, out of four recorded.
    await w.hand(std.DR1, trip, order, [2]);
    expect(await delivered()).toBe(3);
    expect(await w.db.cylinderEvent.count({ where: { eventType: 'DELIVERED', orderId: order.id } })).toBe(4);
    // The day-end summary the shop reads shows the same count.
    const summary = await countDay(w.db, { distributorId: std.DA.id, homeStoreId: std.DA.homeStoreId, range });
    expect(summary.summary).toMatchObject({ deliveredToday: 3, withCustomers: 3 });
    // b1208 check: and so does the shop's own route, `GET /day-end/:date` (today's open day is counted live).
    await w.setting('dayEnd.enabled', true);
    const today = (await scans.driverHome(std.DR1).expect(200)).body.businessDate as string;
    const day = await w.as(std.DA).get(`/day-end/${today}`).expect(200);
    expect(day.body.summary).toMatchObject({ deliveredToday: 3, withCustomers: 3 });
    await scans.undo(std.DR1, trip.id, { stopId: stop, code: w.ag(31).qrCode }).expect(201);
    expect((await w.as(std.DA).get(`/day-end/${today}`).expect(200)).body.summary).toMatchObject({ deliveredToday: 2, withCustomers: 2 });
  });
});
