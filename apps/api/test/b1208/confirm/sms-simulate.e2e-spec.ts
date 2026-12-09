/**
 * MSG-032 (b1208 change 5, contacts §2.11; U-22): "Test text reply…". The office plays a customer's text reply
 * through the full pipeline (claim, read, match, record), only on a test server with the mock company: never on
 * production, never with a real SMS company (it would let staff fabricate answers). The view offers TEST_REPLY to the
 * office exactly when the route would take it. A simulated answer is audited as the office user, `simulated: true`.
 */
import type { INestApplication } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { windowSecondsLeft } from '../../../src/modules/confirmation/public/page-limits';
import { customerLinks } from '../../helpers/customer-links';
import { describeDb } from '../../helpers/describe-db';
import { createUser } from '../../helpers/factories';
import type { StandardData } from '../../helpers/standard-data';
import {
  auditRows,
  BOOT_TIMEOUT_MS,
  CASE_TIMEOUT_MS,
  confirmationOf,
  createConfirmApp,
  deliverX1,
  freshStandard,
  repliesOf,
  SpyProvider,
  waitForSends,
  withSpyProvider,
} from '../../inc2/confirm/support';

jest.setTimeout(CASE_TIMEOUT_MS * 2);

describeDb('b1208 the office plays a test text reply', () => {
  let app: INestApplication;
  let std: StandardData;
  const previousAppEnv = process.env.APP_ENV;
  const links = () => customerLinks(app);

  beforeAll(async () => {
    app = await createConfirmApp();
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await waitForSends().catch(() => undefined);
    await app?.close();
  });

  afterEach(() => {
    if (previousAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previousAppEnv;
  });

  beforeEach(async () => {
    std = await freshStandard(app);
  });

  it('MSG-032 "Test text reply" works only for the office, on a test server with the mock company', async () => {
    const d1 = await deliverX1(app, std);
    await links().send(std.DR1, d1.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }).expect(200);
    await waitForSends();
    // The office's view offers it on this test server; the shop and the driver never.
    expect((await links().view(std.SA1, d1.order.id).expect(200)).body.allowedActions).toContain('TEST_REPLY');
    expect((await links().view(std.DA, d1.order.id).expect(200)).body.allowedActions).not.toContain('TEST_REPLY');
    expect((await links().view(std.DR1, d1.order.id).expect(200)).body.allowedActions).not.toContain('TEST_REPLY');
    // Only the office: the shop and the driver 403.
    for (const caller of [std.DA, std.DR1]) {
      expect((await links().simulateReply(caller, { from: '0300 1234567', text: '1' }).expect(403)).body.code).toBe('PERMISSION_DENIED');
    }

    // The full pipeline: matched to the newest text to that number, recorded as a text reply, audited as the office.
    const res = await links().simulateReply(std.SA1, { from: '0300 1234567', text: '3 the seal was broken', providerMessageId: 'sim-fixed-1' }).expect(200);
    expect(res.body).toEqual({ outcome: 'RECORDED', replayed: false, orderId: d1.order.id, orderShortCode: d1.order.shortCode, answer: 'NO' });
    expect(await confirmationOf(d1.order.id)).toMatchObject({ status: 'ANSWERED', response: 'NO', comment: 'the seal was broken', answerSource: 'SMS_REPLY' });
    const [stored] = await repliesOf(d1.order.id);
    expect(stored).toMatchObject({ provider: 'mock', providerMessageId: 'sim-fixed-1', outcome: 'RECORDED', simulatedByUserId: std.SA1.id });
    const [audit] = await auditRows('confirmation.answer', d1.order.id);
    expect(audit).toMatchObject({ actorKind: 'USER', actorUserId: std.SA1.id });
    expect(audit.diff).toEqual({ response: 'NO', no: d1.order.shortCode, source: 'SMS_REPLY', by: 'MAIN', simulated: true });
    const view = await links().view(std.SA1, d1.order.id).expect(200);
    expect(view.body.replies).toEqual([expect.objectContaining({ simulated: true, outcome: 'RECORDED', text: '3 the seal was broken' })]);
    // The same id again replays; a fresh id records nothing more (the link is answered).
    expect((await links().simulateReply(std.SA1, { from: '0300 1234567', text: '3 the seal was broken', providerMessageId: 'sim-fixed-1' }).expect(200)).body).toMatchObject({ replayed: true, outcome: 'RECORDED' });
    expect((await links().simulateReply(std.SA1, { from: '0300 1234567', text: '1' }).expect(200)).body).toMatchObject({ replayed: false, outcome: 'ALREADY_ANSWERED' });
    // A number never texted: kept, no order.
    expect((await links().simulateReply(std.SA1, { from: '0345 7778889', text: '1' }).expect(200)).body).toEqual({ outcome: 'NO_MATCH', replayed: false, orderId: null, orderShortCode: null, answer: 'YES' });
    // Bad input: 400.
    expect((await links().simulateReply(std.SA1, { from: '0300 1234567', text: '' }).expect(400)).body.code).toBe('VALIDATION_FAILED');

    // On production: refused, and the office's view no longer offers it.
    process.env.APP_ENV = 'production';
    expect((await links().simulateReply(std.SA1, { from: '0300 1234567', text: '1' }).expect(403)).body.code).toBe('FEATURE_DISABLED');
    const production = (await links().view(std.SA1, d1.order.id).expect(200)).body;
    expect(production.allowedActions).not.toContain('TEST_REPLY');
    // U-22: with the mock on production no text can reach anyone, so "Text message" is hidden (no dead button);
    // on this test server it was offered (a simulated text).
    expect(production.recipientOptions[0]).toMatchObject({ key: 'MAIN', smsOk: false });
    if (previousAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previousAppEnv;
    expect((await links().view(std.SA1, d1.order.id).expect(200)).body.recipientOptions[0]).toMatchObject({ key: 'MAIN', smsOk: true });
  });

  it('MSG-032 at most 30 test replies a minute per office user (contacts §2.13.4); another office user still plays one', async () => {
    // A fresh minute window, so the count isn't split across two windows.
    if (windowSecondsLeft(60) < 20) await new Promise((resolve) => setTimeout(resolve, windowSecondsLeft(60) * 1000 + 250));
    const office = await createUser({ role: UserRole.SUPER_ADMIN, name: 'Busy office' });
    for (let i = 0; i < 30; i++) await links().simulateReply(office.actor, { from: '0345 7778889', text: 'ok' }).expect(200);
    const limited = await links().simulateReply(office.actor, { from: '0345 7778889', text: 'ok' }).expect(429);
    expect(limited.body.code).toBe('RATE_LIMITED');
    expect(limited.headers['retry-after']).toMatch(/^\d+$/);
    await links().simulateReply(std.SA1, { from: '0345 7778889', text: 'ok' }).expect(200);
    // The refused one stored nothing.
    expect(await repliesOf()).toHaveLength(31);
  });

  it('MSG-032 with a real SMS company (the http provider) it is refused and never offered', async () => {
    const real = await createConfirmApp(withSpyProvider(new SpyProvider('http', { delivers: true })));
    try {
      const d1 = await deliverX1(real, std);
      const view = await customerLinks(real).view(std.SA1, d1.order.id).expect(200);
      expect(view.body.allowedActions).toEqual(['SEND', 'NEW_LINK', 'SHARE']);
      expect((await customerLinks(real).simulateReply(std.SA1, { from: '0300 1234567', text: '1' }).expect(403)).body.code).toBe('FEATURE_DISABLED');
      expect(await repliesOf()).toEqual([]);
    } finally {
      await real.close();
    }
  });
});
