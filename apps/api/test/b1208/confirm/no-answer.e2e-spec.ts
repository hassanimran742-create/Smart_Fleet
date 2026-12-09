/**
 * CAS-017…019 (b1208 change 4, confirm §2.5.3–§2.5.5; U-17, U-18): "Finish without answer", the trip-end safety
 * net (a switch that ships OFF, owner question Q1) and the auto-close on the customer's own "All received" (owner
 * question Q2). Assertions on the `alerts` and `delivery_confirmations` rows. No money anywhere.
 */
import type { INestApplication } from '@nestjs/common';
import { ConfirmationService, NO_ANSWER_AUTO_CLOSE_SOURCES } from '../../../src/modules/confirmation/confirmation.interface';
import { SettingsService } from '../../../src/modules/settings/settings.service';
import { authHeader } from '../../helpers/auth';
import { customerLinks, recipientToken } from '../../helpers/customer-links';
import { getTestPrisma } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { http } from '../../helpers/http';
import { loadVan, registerCylinders } from '../../helpers/runs';
import { scanCalls } from '../../helpers/scan-calls';
import type { StandardData } from '../../helpers/standard-data';
import {
  ageLink,
  auditRows,
  BOOT_TIMEOUT_MS,
  CASE_TIMEOUT_MS,
  casesOfKind,
  confirmationOf,
  createConfirmApp,
  deliverOnOneTrip,
  deliverX1,
  freshStandard,
  moneyOf,
  pageCalls,
  recipientsOf,
  setSetting,
  waitForSends,
} from '../../inc2/confirm/support';

jest.setTimeout(CASE_TIMEOUT_MS * 2);

describeDb('b1208 the customer OK closing without an answer', () => {
  let app: INestApplication;
  let std: StandardData;
  const db = () => getTestPrisma();
  const links = () => customerLinks(app);
  const page = () => pageCalls(app);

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

  it('CAS-017 "Finish without answer" opens one "Not confirmed" problem for the shop and the office', async () => {
    const d1 = await deliverX1(app, std);
    await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }).expect(200);
    const money = await moneyOf(std.DA.id);
    const res = await links().noAnswer(std.DR1, d1.order.id).expect(200);
    expect(res.headers['x-already-applied']).toBeUndefined();
    expect(res.body).toMatchObject({ status: 'PENDING', noAnswer: { source: 'DRIVER', byName: 'Kashif' }, caseOpen: true, allowedActions: ['SEND'] });

    const row = (await confirmationOf(d1.order.id))!;
    expect(row).toMatchObject({ status: 'PENDING', noAnswerSource: 'DRIVER', noAnswerByUserId: std.DR1.userId });
    expect(row.noAnswerAt).toBeInstanceOf(Date);
    const cases = await casesOfKind('CUSTOMER_NO_ANSWER', d1.order.id);
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({ severity: 'WARNING', status: 'OPEN', distributorId: std.DA.id, resourceType: 'Order', resourceId: d1.order.id });
    expect(cases[0].context).toEqual({
      orderId: d1.order.id,
      orderShortCode: d1.order.shortCode,
      distributorId: std.DA.id,
      source: 'DRIVER',
      driver: { id: std.DR1.id, name: 'Kashif' },
      tripId: d1.trip.id,
      sends: { driver: 1, total: 1 },
      lastSendAt: expect.any(String),
    });
    const [audit] = await auditRows('confirmation.no_answer', d1.order.id);
    expect(audit).toMatchObject({ actorKind: 'USER', actorUserId: std.DR1.userId, resourceType: 'Order', distributorId: std.DA.id });
    expect(audit.diff).toEqual({ no: d1.order.shortCode, source: 'DRIVER', tripId: d1.trip.id });

    // A repeat changes nothing.
    const again = await links().noAnswer(std.DR1, d1.order.id).expect(200);
    expect(again.headers['x-already-applied']).toBe('true');
    expect(await casesOfKind('CUSTOMER_NO_ANSWER', d1.order.id)).toHaveLength(1);
    expect(await auditRows('confirmation.no_answer', d1.order.id)).toHaveLength(1);

    // The shop and the office see it: the order lists and the views.
    const listed = await http(app).get(`/api/v1/orders/${d1.order.id}`).set(authHeader(std.DA.actor)).expect(200);
    expect(listed.body.confirmation).toEqual({ status: 'PENDING', response: null, caseOpen: true, noAnswer: true, byOther: false });
    for (const caller of [std.DA, std.SA1]) {
      expect((await links().view(caller, d1.order.id).expect(200)).body).toMatchObject({ caseOpen: true, noAnswer: { source: 'DRIVER', byName: 'Kashif' } });
    }
    // Only the trip's driver: the shop and the office 403, another driver 404.
    expect((await links().noAnswer(std.DA, d1.order.id).expect(403)).body.code).toBe('PERMISSION_DENIED');
    expect((await links().noAnswer(std.SA1, d1.order.id).expect(403)).body.code).toBe('PERMISSION_DENIED');
    expect((await links().noAnswer(std.DR2, d1.order.id).expect(404)).body.code).toBe('NOT_FOUND');
    expect(await moneyOf(std.DA.id)).toEqual(money);

    // Answered first: refused, no case.
    const d2 = await deliverX1(app, std);
    await page().answer(d2.token as string, 'YES').expect(303);
    const answered = await links().noAnswer(std.DR1, d2.order.id).expect(409);
    expect(answered.body).toMatchObject({ code: 'CONFIRM_ALREADY_ANSWERED', details: { currentStatus: 'ANSWERED' } });
    expect(await casesOfKind('CUSTOMER_NO_ANSWER', d2.order.id)).toEqual([]);
    // Expired without an answer: accepted (nobody confirmed).
    const d3 = await deliverX1(app, std);
    await ageLink(d3.order.id, new Date(Date.now() - 60_000));
    await app.get(ConfirmationService).expireDue();
    await links().noAnswer(std.DR1, d3.order.id).expect(200);
    expect(await confirmationOf(d3.order.id)).toMatchObject({ status: 'EXPIRED', noAnswerSource: 'DRIVER' });
    // Cancelled (reserved): closed.
    const d4 = await deliverX1(app, std);
    await db().deliveryConfirmation.update({ where: { orderId: d4.order.id }, data: { status: 'CANCELLED' } });
    expect((await links().noAnswer(std.DR1, d4.order.id).expect(409)).body.code).toBe('CONFIRM_CLOSED');
    // The trip finished: the driver's window is closed.
    const d5 = await deliverX1(app, std);
    await scanCalls(app).finishTrip(std.DR1, d5.trip.id).expect(200);
    expect((await links().noAnswer(std.DR1, d5.order.id).expect(409)).body.code).toBe('SCAN_TRIP_CLOSED');
    expect(await casesOfKind('CUSTOMER_NO_ANSWER', d5.order.id)).toEqual([]);
  });

  it('CAS-017 a "Finish without answer" racing the customer\'s answer: never an open no-answer case on an answered link', async () => {
    for (let round = 0; round < 6; round++) {
      const d = await deliverX1(app, std);
      const [closed, answered] = await Promise.all([links().noAnswer(std.DR1, d.order.id), page().answer(d.token as string, 'YES')]);
      expect(answered.status).toBe(303);
      const cases = await casesOfKind('CUSTOMER_NO_ANSWER', d.order.id);
      if (closed.status === 200) {
        // The mark came first: the answer closed it by itself in its own transaction.
        expect(cases.map((c) => c.status)).toEqual(['RESOLVED']);
      } else {
        expect(closed.body.code).toBe('CONFIRM_ALREADY_ANSWERED');
        expect(cases).toEqual([]);
      }
      expect(await confirmationOf(d.order.id)).toMatchObject({ status: 'ANSWERED', response: 'YES' });
    }
  });

  it('CAS-018 the customer\'s own "All received" closes the problem by itself, by a text link, a text reply or the WhatsApp link; other answers leave it for the office', async () => {
    // U-17 (owner question Q2): one constant; dropping LINK_SHARED makes WhatsApp answers wait for the office.
    expect(NO_ANSWER_AUTO_CLOSE_SOURCES).toEqual(['LINK', 'LINK_SMS', 'LINK_SHARED', 'SMS_REPLY']);
    const closedBy = async (answer: (d: Awaited<ReturnType<typeof deliverX1>>) => Promise<void>) => {
      const d = await deliverX1(app, std);
      await links().noAnswer(std.DR1, d.order.id).expect(200);
      await answer(d);
      return { d, cases: await casesOfKind('CUSTOMER_NO_ANSWER', d.order.id) };
    };
    const tokenOf = async (orderId: string, cls: 'SMS' | 'SHARE') => recipientToken((await recipientsOf(orderId))[0].id, cls);

    // A text link from the main number.
    const sms = await closedBy(async (d) => {
      await links().send(std.DR1, d.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }).expect(200);
      await page().answer(await tokenOf(d.order.id, 'SMS'), 'YES').expect(303);
    });
    // A text reply from the main number (the office plays it on this test server).
    const reply = await closedBy(async (d) => {
      await links().send(std.DR1, d.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }).expect(200);
      expect((await links().simulateReply(std.SA1, { from: '0300 1234567', text: '1' }).expect(200)).body).toMatchObject({ outcome: 'RECORDED', orderId: d.order.id });
    });
    // The WhatsApp link (it passed through the driver's phone: the answered-by line says so).
    const whatsapp = await closedBy(async (d) => {
      await links().send(std.DR1, d.order.id, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }).expect(200);
      await page().answer(await tokenOf(d.order.id, 'SHARE'), 'YES').expect(303);
    });
    for (const [one, source] of [
      [sms, 'LINK_SMS'],
      [reply, 'SMS_REPLY'],
      [whatsapp, 'LINK_SHARED'],
    ] as const) {
      expect(one.cases).toHaveLength(1);
      expect(one.cases[0]).toMatchObject({ status: 'RESOLVED', resolvedByUserId: null, resolutionNote: 'Closed by itself: the customer answered "All received".' });
      expect((one.cases[0].context as { autoResolved: unknown }).autoResolved).toEqual({ answer: 'YES', source, at: expect.any(String) });
      const [audit] = await auditRows('case.auto_resolve', one.cases[0].id);
      expect(audit).toMatchObject({ actorKind: 'SYSTEM', actorLabel: 'confirm:customer-answered' });
      expect(audit.diff).toMatchObject({ kind: 'CUSTOMER_NO_ANSWER', answer: 'YES', source, orderId: one.d.order.id });
      expect(await confirmationOf(one.d.order.id)).toMatchObject({ answerSource: source, response: 'YES' });
      expect((await links().view(std.DA, one.d.order.id).expect(200)).body).toMatchObject({ caseOpen: false, noAnswer: { source: 'DRIVER' } });
    }

    // From the second number: the customer's own, so it closes too.
    const second = await closedBy(async (d) => {
      await db().client.update({ where: { id: std.C1.id }, data: { secondPhone: '+923217777777' } });
      await links().send(std.DR1, d.order.id, { channel: 'SMS', recipient: { kind: 'SECOND' } }).expect(200);
      await page().answer(await tokenOf(d.order.id, 'SMS'), 'YES').expect(303);
    });
    expect(second.cases[0].status).toBe('RESOLVED');

    // From another person: not "the customer" (anti-fraud): it stays for the office, which sees who answered.
    const other = await closedBy(async (d) => {
      await links().send(std.DR1, d.order.id, { channel: 'SMS', recipient: { kind: 'NEW', name: 'Neighbour', phone: '0301 2345678' } }).expect(200);
      const neighbour = (await recipientsOf(d.order.id)).find((r) => r.kind === 'OTHER')!;
      await page().answer(await recipientToken(neighbour.id, 'SMS'), 'YES').expect(303);
    });
    expect(other.cases.map((c) => c.status)).toEqual(['OPEN']);
    expect((await links().view(std.SA1, other.d.order.id).expect(200)).body).toMatchObject({
      caseOpen: true,
      answeredBy: { kind: 'OTHER', name: 'Neighbour', phoneE164: '+923012345678', source: 'LINK_SMS' },
    });
    expect(await auditRows('case.auto_resolve')).toHaveLength(4);

    // Not received: the no-answer case stays open, and the answer opens its own customer problem.
    const no = await closedBy(async (d) => {
      await page().answer(d.token as string, 'NO', 'Nothing came').expect(303);
    });
    expect(no.cases.map((c) => c.status)).toEqual(['OPEN']);
    expect((await casesOfKind('CUSTOMER_PROBLEM', no.d.order.id)).map((c) => c.status)).toEqual(['OPEN']);
    // Partly received (not a problem by default): the no-answer case stays open, nothing else opens.
    const partly = await closedBy(async (d) => {
      await page().answer(d.token as string, 'PARTLY', 'One missing').expect(303);
    });
    expect(partly.cases.map((c) => c.status)).toEqual(['OPEN']);
    expect(await casesOfKind('CUSTOMER_PROBLEM', partly.d.order.id)).toEqual([]);

    // The office sorted it first: the customer's later YES changes nothing about it.
    const sorted = await closedBy(async (d) => {
      const [open] = await casesOfKind('CUSTOMER_NO_ANSWER', d.order.id);
      await db().alert.update({ where: { id: open.id }, data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedByUserId: std.SA1.id, resolutionNote: 'Called the customer' } });
      await page().answer(d.token as string, 'YES').expect(303);
    });
    expect(sorted.cases[0]).toMatchObject({ status: 'RESOLVED', resolvedByUserId: std.SA1.id, resolutionNote: 'Called the customer' });
    expect((sorted.cases[0].context as { autoResolved?: unknown }).autoResolved).toBeUndefined();
  });

  it('CAS-019 off (the default): "Finish trip" and the expiry job open no no-answer problem and mark nothing', async () => {
    expect(await app.get(SettingsService).get('confirmation.noAnswerAtTripEnd')).toBe(false);
    const { trip, deliveries } = await deliverOnOneTrip(app, std, { orders: 2 });
    await scanCalls(app).finishTrip(std.DR1, trip.id).expect(200);
    // The legacy route of the 0.1.0/0.1.1 apps too.
    const other = await deliverOnOneTrip(app, std, { orders: 1 });
    await http(app).patch(`/api/v1/trips/${other.trip.id}/status`).set(authHeader(std.DR1.actor)).send({ status: 'COMPLETED' }).expect(200);
    // And the expiry job on a trip still open.
    const open = await deliverX1(app, std);
    await ageLink(open.order.id, new Date(Date.now() - 60_000));
    expect(await app.get(ConfirmationService).expireDue()).toBe(1);
    for (const d of [...deliveries, ...other.deliveries, open]) {
      expect(await confirmationOf(d.order.id)).toMatchObject({ noAnswerAt: null, noAnswerSource: null, noAnswerByUserId: null });
    }
    expect(await casesOfKind('CUSTOMER_NO_ANSWER')).toEqual([]);
    expect(await auditRows('confirmation.no_answer')).toEqual([]);
  });

  it('CAS-019 on: "Finish trip" (both routes, leftovers too) marks every unanswered delivery once; the expiry job marks an open trip\'s expired link, never a finished trip\'s', async () => {
    await setSetting(app, 'confirmation.noAnswerAtTripEnd', true);
    // A three-order trip: one answered, one the driver closed, one still waiting.
    const { trip, deliveries } = await deliverOnOneTrip(app, std, { orders: 3 });
    const [answered, driverClosed, waiting] = deliveries;
    await page().answer(answered.token as string, 'YES').expect(303);
    await links().noAnswer(std.DR1, driverClosed.order.id).expect(200);
    const money = await moneyOf(std.DA.id);
    await scanCalls(app).finishTrip(std.DR1, trip.id).expect(200);
    // Exactly one more case: the waiting one, marked TRIP_FINISHED by the driver who finished the trip.
    expect(await confirmationOf(answered.order.id)).toMatchObject({ status: 'ANSWERED', noAnswerAt: null });
    expect(await confirmationOf(driverClosed.order.id)).toMatchObject({ noAnswerSource: 'DRIVER' });
    expect(await confirmationOf(waiting.order.id)).toMatchObject({ status: 'PENDING', noAnswerSource: 'TRIP_FINISHED', noAnswerByUserId: std.DR1.userId });
    const cases = await casesOfKind('CUSTOMER_NO_ANSWER');
    expect(cases.map((c) => [c.resourceId, (c.context as { source: string }).source])).toEqual([
      [driverClosed.order.id, 'DRIVER'],
      [waiting.order.id, 'TRIP_FINISHED'],
    ]);
    const [audit] = await auditRows('confirmation.no_answer', waiting.order.id);
    expect(audit).toMatchObject({ actorKind: 'USER', actorUserId: std.DR1.userId });
    expect(audit.diff).toEqual({ no: waiting.order.shortCode, source: 'TRIP_FINISHED', tripId: trip.id });
    // A repeat "Finish trip" opens none.
    const repeat = await scanCalls(app).finishTrip(std.DR1, trip.id).expect(200);
    expect(repeat.headers['x-already-applied']).toBe('true');
    expect(await casesOfKind('CUSTOMER_NO_ANSWER')).toHaveLength(2);
    expect(await moneyOf(std.DA.id)).toEqual(money);

    // The legacy route (PATCH …/status COMPLETED) with a cylinder left on the van (leftovers allowed, with a reason).
    await setSetting(app, 'trip.allowFinishWithLeftovers', true);
    const legacy = await deliverOnOneTrip(app, std, { orders: 1 });
    const [spare] = await registerCylinders({ distributor: std.DA, cylinderTypeId: std.sizes.kg15, count: 1 });
    await loadVan({ trip: legacy.trip, driver: std.DR1, cylinders: [spare] });
    await http(app)
      .patch(`/api/v1/trips/${legacy.trip.id}/status`)
      .set(authHeader(std.DR1.actor))
      .send({ status: 'COMPLETED', reason: 'A spare full stays on the van' })
      .expect(200);
    expect(await confirmationOf(legacy.deliveries[0].order.id)).toMatchObject({ noAnswerSource: 'TRIP_FINISHED' });

    // The expiry job: an unanswered link past its expiry on a trip still open gets LINK_EXPIRED (no user)...
    const open = await deliverX1(app, std);
    // ...but not one whose trip finished (the trip-end net already looked at it), nor an answered one.
    const finished = await deliverX1(app, std);
    await page().answer(finished.token as string, 'NO').expect(303);
    const finishedTrip = await deliverOnOneTrip(app, std, { orders: 1 });
    await setSetting(app, 'confirmation.noAnswerAtTripEnd', false);
    // The spare full is still on the van (leftovers allowed, with a reason).
    await scanCalls(app).finishTrip(std.DR1, finishedTrip.trip.id, { leftoverReason: 'A spare full stays on the van' }).expect(200);
    await setSetting(app, 'confirmation.noAnswerAtTripEnd', true);
    for (const d of [open, finished, finishedTrip.deliveries[0]]) await ageLink(d.order.id, new Date(Date.now() - 60_000));
    const casesBefore = (await casesOfKind('CUSTOMER_NO_ANSWER')).length;
    const moneyBefore = await moneyOf(std.DA.id);
    await app.get(ConfirmationService).expireDue();
    expect(await confirmationOf(open.order.id)).toMatchObject({ status: 'EXPIRED', noAnswerSource: 'LINK_EXPIRED', noAnswerByUserId: null });
    expect(await confirmationOf(finishedTrip.deliveries[0].order.id)).toMatchObject({ status: 'EXPIRED', noAnswerAt: null });
    expect(await confirmationOf(finished.order.id)).toMatchObject({ status: 'ANSWERED', noAnswerAt: null });
    const expiredCase = (await casesOfKind('CUSTOMER_NO_ANSWER', open.order.id))[0];
    expect(expiredCase.context).toMatchObject({ source: 'LINK_EXPIRED', driver: { id: std.DR1.id, name: 'Kashif' }, tripId: open.trip.id });
    const [expiredAudit] = await auditRows('confirmation.no_answer', open.order.id);
    expect(expiredAudit).toMatchObject({ actorKind: 'SYSTEM', actorLabel: 'job:confirmation-expiry', actorUserId: null });
    expect((await casesOfKind('CUSTOMER_NO_ANSWER')).length).toBe(casesBefore + 1);
    // A repeat run changes nothing.
    await app.get(ConfirmationService).expireDue();
    expect((await casesOfKind('CUSTOMER_NO_ANSWER')).length).toBe(casesBefore + 1);
    expect(await moneyOf(std.DA.id)).toEqual(moneyBefore);
  });
});
