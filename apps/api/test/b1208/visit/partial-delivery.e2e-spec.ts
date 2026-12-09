/**
 * b1208 change 2 (fewer at the door, visit.md §5.2; U-12.2, U-12.6, U-19): a visit may give fewer than ordered with
 * a reason ("2 of 3 given"); nothing given is "Could not deliver"; more than ordered stays impossible; no alert and
 * no money; the expected take-back drops by the fulls not given; the installed 0.1.0 app keeps the full rule; the
 * office's "Mark delivered…" may name fewer, with the same reasons. The customer page's "2 of 3 × 11.8 kg" is S2's
 * CNF-059.
 */
import type { INestApplication } from '@nestjs/common';
import { createTestApp } from '../../helpers/app';
import { resetDb } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { buildWorld, messageOf, type Line, type PlacedOrder, type Trip, type World } from '../../inc2/scan/support/world';

jest.setTimeout(300_000);

/** The installed 0.1.0 app's headers. */
const OLD_APP = { 'X-App-Variant': 'driver', 'X-App-Version': '0.1.0' };
const REASON = "Driver's phone died at the door";

describeDb('b1208 visit: fewer at the door', () => {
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

  it('DRV-065 Nothing delivered can\'t finish a visit; "Could not deliver" is the way', async () => {
    const { std, scans } = w;
    const { order, trip, stop } = await atSana([{ size: '11.8', full: 3 }], [1, 2, 3]);
    const detail = await scans.stop(std.DR1, trip.id, stop).expect(200);
    expect(detail.body.progress).toMatchObject({ canFinish: false, blockers: [{ code: 'DELIVERY_NONE_GIVEN', details: { ordered: 3 } }], give: { items: [] } });

    for (const body of [{}, { giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED' } }]) {
      const res = await w.finishVisit(std.DR1, trip, order, body);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'DELIVERY_NONE_GIVEN', message: messageOf('DELIVERY_NONE_GIVEN', { ordered: 3 }), details: { ordered: 3 } });
      expect(res.body.message).toBe('Nothing delivered yet. Deliver one, or use Could not deliver.');
    }
    expect((await w.db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('IN_TRANSIT');

    // One given: the visit can finish (fewer asks why).
    await w.hand(std.DR1, trip, order, [1]);
    const one = await scans.stop(std.DR1, trip.id, stop).expect(200);
    expect(one.body.progress).toMatchObject({ canFinish: true, blockers: [] });

    // Could not deliver is the way when nothing goes: undo the one, then the order fails, with no money.
    await scans.undo(std.DR1, trip.id, { stopId: stop, code: w.ag(1).qrCode }).expect(201);
    const balance = await w.balance();
    const failed = await scans.failOrder(std.DR1, order.id, { reasonCode: 'CUSTOMER_REFUSED' }).expect(200);
    expect(failed.body.status).toBe('FAILED');
    expect(await w.balance()).toBe(balance);
    expect(await w.db.ledgerEntry.count({ where: { orderId: order.id, entryType: { not: 'DEBIT_ORDER' } } })).toBe(0);
    await w.walletClean();
  });

  it('DRV-066 A short delivery moves no money, raises no alert, and expects back only the empties of what was given', async () => {
    const { std, scans } = w;
    // Sana orders 3 × 11.8 kg and gives back 3: she keeps the third full, so she keeps the third empty too.
    const { order, trip, stop } = await atSana([{ size: '11.8', full: 3, back: 3 }], [1, 2, 3], [11, 12, 13]);
    expect(await w.balance()).toBe(475_000n);
    await w.hand(std.DR1, trip, order, [1, 2]);
    await w.takeBack(std.DR1, trip, order, 11, 'EMPTY');
    await w.takeBack(std.DR1, trip, order, 12, 'EMPTY');
    const live = await scans.stop(std.DR1, trip.id, stop).expect(200);
    expect(live.body.progress.give).toMatchObject({ doneCount: 2, neededCount: 3, complete: false });
    expect(live.body.progress.takeBack).toMatchObject({ expected: 2, count: 2 });

    const noReason = await w.finishVisit(std.DR1, trip, order, {});
    expect(noReason.status).toBe(409);
    expect(noReason.body).toMatchObject({ code: 'GIVE_SHORT', details: { ordered: 3, given: 2 } });
    expect((await w.db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('IN_TRANSIT');
    expect((await w.db.tripStop.findUniqueOrThrow({ where: { id: stop } })).status).toBe('ARRIVED');
    const noNote = await w.finishVisit(std.DR1, trip, order, { giveShort: { reasonCode: 'OTHER' } });
    expect(noNote.status).toBe(400);
    expect(noNote.body.code).toBe('VALIDATION_FAILED');

    // The give reason alone finishes it: 2 of 2 effective empties came back, so no take-back question (U-12.6).
    const done = await w.finishVisit(std.DR1, trip, order, { giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED' } });
    expect(done.status).toBe(200);
    expect(done.body.order).toMatchObject({ status: 'DELIVERED', deliveryMethod: 'SCANNED' });
    expect(await w.db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      giveShortReasonCode: 'CUSTOMER_DID_NOT_NEED',
      giveShortNote: null,
      takeBackShortReasonCode: null,
      takeBackShortNote: null,
    });
    const notes = JSON.parse((await w.db.tripStop.findUniqueOrThrow({ where: { id: stop } })).notes as string);
    expect(notes).toEqual({ giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED', note: null, ordered: 3, given: 2 } });
    const audits = await w.db.auditLog.findMany({ where: { action: 'order.delivered_short', resourceId: order.id } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: std.DR1.userId, distributorId: std.DA.id, reason: 'CUSTOMER_DID_NOT_NEED' });
    expect(audits[0].diff).toEqual({
      no: order.shortCode,
      ordered: 3,
      given: 2,
      reasonCode: 'CUSTOMER_DID_NOT_NEED',
      lines: [{ sizeLabel: '11.8 kg', ordered: 3, given: 2 }],
      method: 'SCANNED',
    });
    // What the visit came to, for the shop and the office; never for the driver.
    const result = { ordered: 3, given: 2, giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED', note: null }, expected: 2, taken: 2, takeBackShort: null };
    expect((await w.as(std.DA).get(`/orders/${order.id}`).expect(200)).body.visitResult).toEqual(result);
    expect((await w.as(std.SA1).get(`/orders/${order.id}`).expect(200)).body.visitResult).toEqual(result);
    expect((await w.as(std.DR1).get(`/orders/${order.id}`).expect(200)).body).not.toHaveProperty('visitResult');

    // A repeat: 200 X-Already-Applied, no second row.
    const again = await w.finishVisit(std.DR1, trip, order, { giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED' } });
    expect(again.status).toBe(200);
    expect(again.headers['x-already-applied']).toBe('true');
    expect(await w.db.auditLog.count({ where: { action: 'order.delivered_short', resourceId: order.id } })).toBe(1);

    // No alert of any kind, no money.
    expect(await w.db.alert.count({ where: { resourceId: order.id } })).toBe(0);
    expect(await w.balance()).toBe(475_000n);
    expect((await w.db.ledgerEntry.findMany({ where: { orderId: order.id } })).map((row) => row.entryType)).toEqual(['DEBIT_ORDER']);

    // The third full stays on the van, coming back: "Finish trip" names it until the store receives it.
    const refused = await scans.finishTrip(std.DR1, trip.id, {});
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('TRIP_VAN_NOT_EMPTY');
    expect(refused.body.details.cylinders).toEqual(
      expect.arrayContaining([{ shortCode: 'AG-C0003', sizeLabel: '11.8 kg', state: 'FULL', came: 'NOT_DELIVERED', outForDelivery: false }]),
    );
    expect(refused.body.details.cylinders).toHaveLength(3);
    const incoming = await scans.storeIncoming(std.DA).expect(200);
    expect(incoming.body.vans.flatMap((van: { cylinders: Array<{ shortCode: string; came: string }> }) => van.cylinders.map((c) => `${c.shortCode} ${c.came}`)).sort()).toEqual([
      'AG-C0003 NOT_DELIVERED',
      'AG-C0011 TAKEN_BACK',
      'AG-C0012 TAKEN_BACK',
    ]);
    for (const n of [3, 11, 12]) expect((await w.receive(n)).status).toBe(201);
    await scans.finishTrip(std.DR1, trip.id, {}).expect(200);
    await w.walletClean();
  });

  it('DRV-066 A full give ignores a give reason, and an order that expects more empties than fulls still expects them all', async () => {
    const { std, scans } = w;
    const { order, trip, stop } = await atSana([{ size: '11.8', full: 3, back: 5 }], [1, 2, 3]);
    await w.hand(std.DR1, trip, order, [1, 2, 3]);
    const live = await scans.stop(std.DR1, trip.id, stop).expect(200);
    expect(live.body.progress.takeBack).toMatchObject({ expected: 5, count: 0 });

    const short = await w.finishVisit(std.DR1, trip, order, { giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED' } });
    expect(short.status).toBe(409);
    expect(short.body).toMatchObject({ code: 'TAKE_BACK_SHORT', details: { expected: 5, taken: 0 } });
    const done = await w.finishVisit(std.DR1, trip, order, { giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED' }, takeBackShort: { reasonCode: 'CUSTOMER_KEPT' } });
    expect(done.status).toBe(200);
    expect(await w.db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ giveShortReasonCode: null, takeBackShortReasonCode: 'CUSTOMER_KEPT' });
    expect(await w.db.auditLog.count({ where: { action: 'order.delivered_short' } })).toBe(0);
    const notes = JSON.parse((await w.db.tripStop.findUniqueOrThrow({ where: { id: stop } })).notes as string);
    expect(notes).toEqual({ takeBackShort: { reasonCode: 'CUSTOMER_KEPT', note: null, expected: 5, taken: 0 } });
    expect((await w.as(std.SA1).get(`/orders/${order.id}`).expect(200)).body.visitResult).toEqual({
      ordered: 3,
      given: 3,
      giveShort: null,
      expected: 5,
      taken: 0,
      takeBackShort: { reasonCode: 'CUSTOMER_KEPT', note: null, problemOpen: false },
    });
  });

  it('DRV-066 Short on both: the give question comes first, then the take-back one, and both reasons are kept', async () => {
    const { std, scans } = w;
    const { order, trip, stop } = await atSana([{ size: '11.8', full: 3, back: 3 }], [1, 2, 3], [11]);
    await w.hand(std.DR1, trip, order, [1, 2]);
    await w.takeBack(std.DR1, trip, order, 11, 'EMPTY');
    expect((await w.finishVisit(std.DR1, trip, order, {})).body.code).toBe('GIVE_SHORT');
    const take = await w.finishVisit(std.DR1, trip, order, { giveShort: { reasonCode: 'OTHER', note: 'Gate was locked' } });
    expect(take.status).toBe(409);
    expect(take.body).toMatchObject({ code: 'TAKE_BACK_SHORT', details: { expected: 2, taken: 1 } });
    const done = await w.finishVisit(std.DR1, trip, order, {
      giveShort: { reasonCode: 'OTHER', note: 'Gate was locked' },
      takeBackShort: { reasonCode: 'CUSTOMER_KEPT' },
    });
    expect(done.status).toBe(200);
    const raw = (await w.db.tripStop.findUniqueOrThrow({ where: { id: stop } })).notes as string;
    // `takeBackShort` stays the first key (the shape the migration's backfill reads).
    expect(raw.startsWith('{"takeBackShort":')).toBe(true);
    expect(JSON.parse(raw)).toEqual({
      takeBackShort: { reasonCode: 'CUSTOMER_KEPT', note: null, expected: 2, taken: 1 },
      giveShort: { reasonCode: 'OTHER', note: 'Gate was locked', ordered: 3, given: 2 },
    });
    expect(await w.db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      giveShortReasonCode: 'OTHER',
      giveShortNote: 'Gate was locked',
      takeBackShortReasonCode: 'CUSTOMER_KEPT',
      takeBackShortNote: null,
    });
    const audit = await w.db.auditLog.findFirstOrThrow({ where: { action: 'order.delivered_short', resourceId: order.id } });
    expect(audit).toMatchObject({ reason: 'Gate was locked' });
    expect(audit.diff).toMatchObject({ reasonCode: 'OTHER', note: 'Gate was locked' });
    expect((await scans.stop(std.DR1, trip.id, stop).expect(200)).body.progress.canFinish).toBe(false);
  });

  it('DRV-073 Old driver apps keep the full-delivery rule, and their short returns open no problem', async () => {
    const { std } = w;
    const { order, trip, stop } = await atSana([{ size: '11.8', full: 3, back: 3 }], [1, 2, 3], [11]);
    await w.hand(std.DR1, trip, order, [1, 2]);
    // The 0.1.0 Delivered tap and depart can't say why: fewer than ordered is still refused as before.
    const tap = await w.as(std.DR1).patch(`/orders/${order.id}/status`).set(OLD_APP).send({ status: 'DELIVERED' });
    expect(tap.status).toBe(409);
    expect(tap.body).toMatchObject({ code: 'DELIVERY_SCANS_INCOMPLETE', details: { missing: [{ sizeLabel: '11.8 kg', needed: 3, given: 2 }] } });
    const depart = await w.as(std.DR1).patch(`/trips/stops/${stop}/depart`).set(OLD_APP);
    expect(depart.status).toBe(409);
    expect(depart.body.code).toBe('DELIVERY_SCANS_INCOMPLETE');

    // A full give and a short take-back: the depart records OTHER (oldApp) and opens no problem.
    await w.hand(std.DR1, trip, order, [3]);
    await w.takeBack(std.DR1, trip, order, 11, 'EMPTY');
    await w.as(std.DR1).patch(`/trips/stops/${stop}/depart`).set(OLD_APP).expect(200);
    expect((await w.db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('DELIVERED');
    expect(JSON.parse((await w.db.tripStop.findUniqueOrThrow({ where: { id: stop } })).notes as string)).toEqual({
      takeBackShort: { reasonCode: 'OTHER', note: null, expected: 3, taken: 1, oldApp: true },
    });
    expect(await w.db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ takeBackShortReasonCode: 'OTHER', giveShortReasonCode: null });
    expect(await w.db.alert.count({ where: { resourceId: order.id } })).toBe(0);
    expect(trip.id).toBeTruthy();
  });

  it('HLD-028 "Mark delivered…" can name fewer than ordered with a reason, never more', async () => {
    const { std, scans } = w;
    // A 0.1.1 driver gave two of three and can't finish short: the office finishes it, naming nothing more.
    const { order, trip, stop } = await atSana([{ size: '11.8', full: 3 }], [1, 2, 3]);
    await w.hand(std.DR1, trip, order, [1, 2]);

    const more = await scans.manualDelivery(std.SA1, order.id, { reason: REASON, cylinders: [{ code: 'AG-C0003' }, { code: 'AG-C0004' }] });
    expect(more.status).toBe(409);
    expect(more.body).toMatchObject({ code: 'MANUAL_DELIVERY_CYLINDERS_MISMATCH' });
    expect(more.body.details.sizes).toEqual([{ cylinderTypeId: std.sizes.kg11_8, sizeLabel: '11.8 kg', needed: 3, named: 4 }]);

    const noReason = await scans.manualDelivery(std.SA1, order.id, { reason: REASON, cylinders: [] });
    expect(noReason.status).toBe(409);
    expect(noReason.body).toMatchObject({ code: 'GIVE_SHORT', details: { ordered: 3, given: 2 } });

    const done = await scans.manualDelivery(std.SA1, order.id, { reason: REASON, cylinders: [], giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED' } });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({
      status: 'DELIVERED',
      deliveryMethod: 'MANUAL',
      visitResult: { ordered: 3, given: 2, giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED', note: null } },
    });
    expect((await w.db.tripStop.findUniqueOrThrow({ where: { id: stop } })).status).toBe('DONE');
    expect(await w.holder(3)).toMatchObject({ custodyType: 'VEHICLE', state: 'FULL' });
    const short = await w.db.auditLog.findMany({ where: { action: 'order.delivered_short', resourceId: order.id } });
    expect(short).toHaveLength(1);
    expect(short[0]).toMatchObject({ actorUserId: std.SA1.id });
    expect(short[0].diff).toMatchObject({ ordered: 3, given: 2, reasonCode: 'CUSTOMER_DID_NOT_NEED', method: 'MANUAL', lines: [{ sizeLabel: '11.8 kg', ordered: 3, given: 2 }] });
    expect(await w.db.cylinderEvent.count({ where: { source: 'MANUAL' } })).toBe(0);

    // Nothing at all is never a delivery.
    const none = await w.placeOrder([{ size: '11.8', full: 1 }], 'C2');
    await w.assign(none, std.DR2);
    const empty = await scans.manualDelivery(std.SA1, none.id, { reason: REASON, cylinders: [], giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED' } });
    expect(empty.status).toBe(409);
    expect(empty.body).toMatchObject({ code: 'DELIVERY_NONE_GIVEN', details: { ordered: 1 } });
    expect((await w.db.order.findUniqueOrThrow({ where: { id: none.id } })).status).toBe('ASSIGNED');
    await w.walletClean();
  });
});
