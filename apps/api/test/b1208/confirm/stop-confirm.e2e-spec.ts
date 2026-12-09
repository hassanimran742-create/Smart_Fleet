/**
 * b1208 (change 4, confirm §5.2 "stop-confirm"; U-19 step 9): the driver's trip screens carry each finished visit's
 * customer OK (`TripStopViewDto.confirm`, `StopFinishResult.confirm`): the effective status, the answer, the no-answer
 * mark, an open case and the driver's sends. Null before the visit is finished, while confirmation is off, and for an
 * order with no confirmation row. Never a link or a token.
 */
import type { INestApplication } from '@nestjs/common';
import { customerLinks } from '../../helpers/customer-links';
import { describeDb } from '../../helpers/describe-db';
import { scanCalls } from '../../helpers/scan-calls';
import type { StandardData } from '../../helpers/standard-data';
import {
  ageLink,
  BOOT_TIMEOUT_MS,
  CASE_TIMEOUT_MS,
  createConfirmApp,
  currentToken,
  deliverX1,
  freshStandard,
  pageCalls,
  setSetting,
  waitForSends,
} from '../../inc2/confirm/support';

jest.setTimeout(CASE_TIMEOUT_MS);

describeDb('b1208 the customer OK on the driver\'s trip screens', () => {
  let app: INestApplication;
  let std: StandardData;
  const scans = () => scanCalls(app);
  const links = () => customerLinks(app);

  beforeAll(async () => {
    app = await createConfirmApp();
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await waitForSends().catch(() => undefined);
    await app?.close();
  });

  beforeEach(async () => {
    std = await freshStandard(app);
  });

  /** The DELIVERY stop of `stopId` in `GET /trips/:id`, and the stop detail. */
  async function stopConfirm(tripId: string, stopId: string) {
    const trip = await scans().trip(std.DR1, tripId).expect(200);
    const fromTrip = trip.body.stops.find((s: { id: string }) => s.id === stopId);
    const detail = await scans().stop(std.DR1, tripId, stopId).expect(200);
    expect(detail.body.stop.confirm).toEqual(fromTrip.confirm);
    for (const body of [trip.body, detail.body]) expect(JSON.stringify(body)).not.toMatch(/\/c\/[0-9a-z]{26}/);
    return { confirm: fromTrip.confirm, pickup: trip.body.stops.find((s: { stopType: string }) => s.stopType === 'STORE_PICKUP') };
  }

  it('b1208 stop-confirm: null before the visit is finished; the finish answer and the trip screens carry it after, with the sends and the answer', async () => {
    const d1 = await deliverX1(app, std, { deliver: false });
    const before = await stopConfirm(d1.trip.id, d1.stopId);
    expect(before.confirm).toBeNull();
    // The store stop has no customer OK at all.
    expect(before.pickup.confirm ?? null).toBeNull();

    const finished = await scans().finishStop(std.DR1, d1.trip.id, d1.stopId, {}).expect(200);
    expect(finished.body.confirm).toEqual({ status: 'PENDING', response: null, noAnswer: false, caseOpen: false, sendsUsed: 0, sendsLimit: 5, byOther: false });
    expect((await stopConfirm(d1.trip.id, d1.stopId)).confirm).toEqual(finished.body.confirm);
    // A double tap answers the same.
    const again = await scans().finishStop(std.DR1, d1.trip.id, d1.stopId, {}).expect(200);
    expect(again.headers['x-already-applied']).toBe('true');
    expect(again.body.confirm).toEqual(finished.body.confirm);

    // Sends count (a skipped text doesn't); the "Finish without answer" mark and its case show.
    await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }).expect(200);
    await links().send(std.DR1, d1.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }).expect(200);
    await waitForSends();
    await links().noAnswer(std.DR1, d1.order.id).expect(200);
    expect((await stopConfirm(d1.trip.id, d1.stopId)).confirm).toEqual({ status: 'PENDING', response: null, noAnswer: true, caseOpen: true, sendsUsed: 1, sendsLimit: 5, byOther: false });
    // The customer's "All received" closes the case: the chip turns to the answer.
    await pageCalls(app).answer(await currentToken(d1.order.id), 'YES').expect(303);
    expect((await stopConfirm(d1.trip.id, d1.stopId)).confirm).toEqual({ status: 'ANSWERED', response: 'YES', noAnswer: true, caseOpen: false, sendsUsed: 1, sendsLimit: 5, byOther: false });
  });

  it('b1208 stop-confirm: the status is effective (past its expiry a PENDING link reads EXPIRED); the limit follows the setting', async () => {
    const d1 = await deliverX1(app, std);
    await ageLink(d1.order.id, new Date(Date.now() - 60_000));
    await setSetting(app, 'confirmation.driverSendLimit', 3);
    expect((await stopConfirm(d1.trip.id, d1.stopId)).confirm).toEqual({ status: 'EXPIRED', response: null, noAnswer: false, caseOpen: false, sendsUsed: 0, sendsLimit: 3, byOther: false });
  });

  it('b1208 stop-confirm: null while confirmation is off, and for an order delivered while it was off (no row)', async () => {
    await setSetting(app, 'confirmation.enabled', false);
    const off = await deliverX1(app, std, { deliver: false });
    const finished = await scans().finishStop(std.DR1, off.trip.id, off.stopId, {}).expect(200);
    expect(finished.body.confirm).toBeNull();
    expect((await stopConfirm(off.trip.id, off.stopId)).confirm).toBeNull();
    // Switched on again: still no row for that order, so still null; a row made while on shows again once on.
    await setSetting(app, 'confirmation.enabled', true);
    expect((await stopConfirm(off.trip.id, off.stopId)).confirm).toBeNull();
    const on = await deliverX1(app, std);
    expect((await stopConfirm(on.trip.id, on.stopId)).confirm).toMatchObject({ status: 'PENDING' });
    await setSetting(app, 'confirmation.enabled', false);
    expect((await stopConfirm(on.trip.id, on.stopId)).confirm).toBeNull();
    await setSetting(app, 'confirmation.enabled', true);
  });
});
