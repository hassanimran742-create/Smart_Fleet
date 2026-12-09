/**
 * b1208 change 3 ("Customer had none", visit.md §5.2; U-12.4, U-12.6, U-19): a visit finished short on take-back with
 * the reason "Customer had none" opens one CUSTOMER_HAD_NONE problem (a case) for the shop and the office, in the
 * finish's own transaction. This suite proves the raise by reading the `alerts` row; the problem lists, the resolve
 * and the summary are S4's (`b1208/cases/cases-kinds.e2e-spec.ts`). No money.
 */
import type { INestApplication } from '@nestjs/common';
import { AlertsService } from '../../../src/modules/alerts/alerts.service';
import { createTestApp } from '../../helpers/app';
import { resetDb } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { buildWorld, type Line, type PlacedOrder, type Trip, type World } from '../../inc2/scan/support/world';

jest.setTimeout(300_000);

/** The installed 0.1.0 app's headers. */
const OLD_APP = { 'X-App-Variant': 'driver', 'X-App-Version': '0.1.0' };

describeDb('b1208 visit: "Customer had none" opens a problem', () => {
  let app: INestApplication;
  let w: World;

  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb();
    w = await buildWorld(app);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app?.close();
  });

  /** `lines` for Sana on DR1's trip, `loaded` loaded and "Done loading" done; Sana holds `withSana` from earlier. */
  async function atSana(lines: Line[], loaded: number[], withSana: number[]): Promise<{ order: PlacedOrder; trip: Trip; stop: string }> {
    for (const n of withSana) await w.withCustomer(n, 'C1');
    const order = await w.placeOrder(lines);
    const trip = await w.assign(order, w.std.DR1);
    await w.load(w.std.DR1, trip, loaded);
    await w.doneLoading(w.std.DR1, trip);
    return { order, trip, stop: await trip.stopFor(order.id) };
  }

  const problems = (orderId: string) => w.db.alert.findMany({ where: { resourceType: 'Order', resourceId: orderId } });

  it('CAS-014 "Customer had none" opens one problem for the shop and the office, with the effective expected take-back', async () => {
    const { std } = w;
    // 3 ordered, 2 given (she didn't need the third), so 2 empties expected back (U-12.6); 1 came back.
    const { order, trip, stop } = await atSana([{ size: '11.8', full: 3, back: 3 }], [1, 2, 3], [11]);
    await w.hand(std.DR1, trip, order, [1, 2]);
    await w.takeBack(std.DR1, trip, order, 11, 'EMPTY');
    const balance = await w.balance();

    const res = await w.finishVisit(std.DR1, trip, order, {
      giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED' },
      takeBackShort: { reasonCode: 'CUSTOMER_HAD_NONE' },
    });
    expect(res.status).toBe(200);
    const rows = await problems(order.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      alertType: 'CUSTOMER_HAD_NONE',
      severity: 'WARNING',
      status: 'OPEN',
      distributorId: std.DA.id,
      resourceType: 'Order',
      resourceId: order.id,
    });
    expect(rows[0].context).toEqual({
      orderId: order.id,
      orderShortCode: order.shortCode,
      distributorId: std.DA.id,
      tripId: trip.id,
      stopId: stop,
      expected: 2,
      taken: 1,
      driver: { id: std.DR1.id, name: 'Kashif' },
    });
    expect(await w.db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ takeBackShortReasonCode: 'CUSTOMER_HAD_NONE', takeBackShortNote: null });
    // The order shows it while it is open, for the shop and the office.
    for (const caller of [std.DA, std.SA1]) {
      const view = await w.as(caller).get(`/orders/${order.id}`).expect(200);
      expect(view.body.visitResult).toMatchObject({ expected: 2, taken: 1, takeBackShort: { reasonCode: 'CUSTOMER_HAD_NONE', note: null, problemOpen: true } });
    }

    // One per order: a repeat of the finish opens nothing more. No money moves.
    const again = await w.finishVisit(std.DR1, trip, order, { takeBackShort: { reasonCode: 'CUSTOMER_HAD_NONE' } });
    expect(again.headers['x-already-applied']).toBe('true');
    expect(await problems(order.id)).toHaveLength(1);
    expect(await w.balance()).toBe(balance);
    expect(await w.db.ledgerEntry.count({ where: { orderId: order.id, entryType: { not: 'DEBIT_ORDER' } } })).toBe(0);

    // Closed (here directly; the office's resolve is S4's): the order no longer says it is open.
    await w.db.alert.update({ where: { id: rows[0].id }, data: { status: 'RESOLVED', resolvedAt: new Date() } });
    const closed = await w.as(std.DA).get(`/orders/${order.id}`).expect(200);
    expect(closed.body.visitResult.takeBackShort).toEqual({ reasonCode: 'CUSTOMER_HAD_NONE', note: null, problemOpen: false });
    await w.walletClean();
  });

  it('CAS-014 The problem is raised in the finish\'s transaction: if it can\'t be raised, the visit stays open', async () => {
    const { std } = w;
    const { order, trip, stop } = await atSana([{ size: '11.8', full: 1, back: 1 }], [1], []);
    await w.hand(std.DR1, trip, order, [1]);
    const raise = jest.spyOn(app.get(AlertsService), 'raise').mockRejectedValueOnce(new Error('injected raise failure'));

    const failed = await w.finishVisit(std.DR1, trip, order, { takeBackShort: { reasonCode: 'CUSTOMER_HAD_NONE' } });
    expect(failed.status).toBe(500);
    expect(raise).toHaveBeenCalledTimes(1);
    expect((await w.db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('IN_TRANSIT');
    expect((await w.db.order.findUniqueOrThrow({ where: { id: order.id } })).takeBackShortReasonCode).toBeNull();
    expect((await w.db.tripStop.findUniqueOrThrow({ where: { id: stop } })).status).toBe('ARRIVED');
    expect(await problems(order.id)).toHaveLength(0);

    const retried = await w.finishVisit(std.DR1, trip, order, { takeBackShort: { reasonCode: 'CUSTOMER_HAD_NONE' } });
    expect(retried.status).toBe(200);
    expect(await problems(order.id)).toHaveLength(1);
    expect((await problems(order.id))[0].context).toMatchObject({ expected: 1, taken: 0 });
  });

  it("CAS-015 Only \"Customer had none\" opens one; an old app's short return never does", async () => {
    const { std, scans } = w;
    // "Customer kept them" and "Other" (with its note) keep their reason on the order and open nothing.
    const reasons: Array<[number, { reasonCode: string; note?: string }]> = [
      [1, { reasonCode: 'CUSTOMER_KEPT' }],
      [2, { reasonCode: 'OTHER', note: 'Not at home, his wife said later' }],
    ];
    for (const [n, takeBackShort] of reasons) {
      const { order, trip } = await atSana([{ size: '11.8', full: 1, back: 1 }], [n], []);
      await w.hand(std.DR1, trip, order, [n]);
      const res = await w.finishVisit(std.DR1, trip, order, { takeBackShort });
      expect({ reason: takeBackShort.reasonCode, status: res.status }).toEqual({ reason: takeBackShort.reasonCode, status: 200 });
      expect(await problems(order.id)).toHaveLength(0);
      expect(await w.db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
        takeBackShortReasonCode: takeBackShort.reasonCode,
        takeBackShortNote: takeBackShort.note ?? null,
      });
      await scans.finishTrip(std.DR1, trip.id, {}).expect(200);
    }

    // The installed 0.1.0 app's depart can't say why: OTHER (oldApp) is recorded, and no problem opens.
    const { order: old, trip, stop } = await atSana([{ size: '11.8', full: 1, back: 1 }], [3], []);
    await w.hand(std.DR1, trip, old, [3]);
    await w.as(std.DR1).patch(`/trips/stops/${stop}/depart`).set(OLD_APP).expect(200);
    expect((await w.db.order.findUniqueOrThrow({ where: { id: old.id } })).takeBackShortReasonCode).toBe('OTHER');
    expect(await problems(old.id)).toHaveLength(0);
    expect(await w.db.alert.count({ where: { alertType: 'CUSTOMER_HAD_NONE' } })).toBe(0);
    await w.walletClean();
  });
});
