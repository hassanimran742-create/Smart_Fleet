/**
 * MSG-039 (b1208 change 6, the owner's amendment; confirm §2.4, §2.5.7; U-25): the office resends the customer's
 * link as many times as it wants, by text, WhatsApp or a copied link, also after the link expired: its new link
 * reopens an unanswered expired link for another `confirmation.linkTtlHours`. Only a flood guard (30 an hour per
 * office user and order) stops a stuck button (test/review23/security/new-link-sms-limit.e2e-spec.ts); the row
 * mapping is send-log.spec.ts.
 */
import type { INestApplication } from '@nestjs/common';
import { ConfirmationService } from '../../../src/modules/confirmation/confirmation.interface';
import { customerLinks, recipientToken } from '../../helpers/customer-links';
import { describeDb } from '../../helpers/describe-db';
import type { StandardData } from '../../helpers/standard-data';
import {
  ageLink,
  auditRows,
  BOOT_TIMEOUT_MS,
  CASE_TIMEOUT_MS,
  casesOfKind,
  confirmationOf,
  createConfirmApp,
  currentToken,
  deliverX1,
  freshStandard,
  messagesOf,
  moneyOf,
  pageCalls,
  recipientsOf,
  textOf,
  waitForSends,
} from '../../inc2/confirm/support';

jest.setTimeout(CASE_TIMEOUT_MS);

const HOUR = 3_600_000;

describeDb('b1208 the office resends the customer link', () => {
  let app: INestApplication;
  let std: StandardData;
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

  it('MSG-039 the office sends by text, WhatsApp or a copied link, with no count; the send log names each recipient', async () => {
    const d1 = await deliverX1(app, std);
    const money = await moneyOf(std.DA.id);
    const view = await links().view(std.SA1, d1.order.id).expect(200);
    expect(view.body.allowedActions).toEqual(['SEND', 'NEW_LINK', 'SHARE', 'TEST_REPLY']);
    // On a test server with the mock, a text can be "sent" (simulated): the office sees "Text message".
    expect(view.body.recipientOptions[0]).toMatchObject({ key: 'MAIN', smsOk: true });

    await links().send(std.SA1, d1.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }).expect(200);
    const wa = await links().send(std.SA1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'NEW', name: 'Ali', phone: '0301 2345678' } }).expect(200);
    expect(wa.body.whatsappUrl.startsWith('https://wa.me/923012345678?text=')).toBe(true);
    const copy = await links().send(std.SA1, d1.order.id, { channel: 'COPY', recipient: { kind: 'MAIN' } }).expect(200);
    expect(copy.body.url).toBe(`https://smartfleetpk.com/c/${d1.token}`);
    // Past the driver's 5, never CONFIRM_SEND_LIMIT for the office.
    for (let i = 0; i < 4; i++) await links().send(std.SA2, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }).expect(200);
    await waitForSends();

    const rows = await messagesOf(d1.order.id);
    expect(rows).toHaveLength(7);
    for (const row of rows) expect(row.sentByRole).toBe('SUPER_ADMIN');
    expect(rows[0]).toMatchObject({ channel: 'SMS', provider: 'mock', status: 'SKIPPED', templateKey: 'sms.deliveryConfirm.v2' });
    expect(rows[2]).toMatchObject({ channel: 'SHARE_LINK', provider: 'share-copy', recipientId: null, toPhoneE164: null });
    const after = await links().view(std.SA1, d1.order.id).expect(200);
    expect(after.body.driverSends).toEqual({ used: 0, limit: 5 });
    expect(after.body.sends).toHaveLength(7);
    expect(after.body.sends[6]).toMatchObject({ channel: 'SMS', state: 'NOT_SENT', reason: 'NOT_A_TEST_PHONE', by: { role: 'OFFICE', name: 'Owner' }, to: { kind: 'MAIN', name: 'Sana', phoneDisplay: '0300 1234567' }, oldLink: false });
    expect(after.body.sends[5]).toMatchObject({ channel: 'WHATSAPP', state: 'SENT', to: { kind: 'OTHER', name: 'Ali', phoneDisplay: '0301 2345678' } });
    expect(after.body.sends[4]).toMatchObject({ channel: 'COPY', to: null });
    expect(after.body.sends[0]).toMatchObject({ channel: 'WHATSAPP', by: { role: 'OFFICE', name: 'Ops' } });
    // The shop and the driver never see the send log.
    expect((await links().view(std.DA, d1.order.id).expect(200)).body.sends).toBeNull();
    expect((await links().view(std.DR1, d1.order.id).expect(200)).body.sends).toBeNull();
    expect(await moneyOf(std.DA.id)).toEqual(money);
  });

  it("MSG-039 a new link after the link expired reopens it: PENDING for another lifetime, the old link gone, the driver's count unchanged, audited reopened", async () => {
    const d1 = await deliverX1(app, std);
    await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }).expect(200);
    const [main] = await recipientsOf(d1.order.id);
    const oldShare = await recipientToken(main.id, 'SHARE');
    await links().noAnswer(std.DR1, d1.order.id).expect(200);
    // Expired, unanswered (the job ran): the office's main action is "Make a new link…".
    await ageLink(d1.order.id, new Date(Date.now() - 60_000));
    await app.get(ConfirmationService).expireDue();
    expect((await confirmationOf(d1.order.id))?.status).toBe('EXPIRED');
    expect(textOf((await page().get(d1.token as string).expect(410)).text)).toContain('This link has expired');
    const expiredView = await links().view(std.SA1, d1.order.id).expect(200);
    expect(expiredView.body).toMatchObject({ status: 'EXPIRED', allowedActions: ['NEW_LINK', 'TEST_REPLY'] });
    // Sends still need an open link.
    expect((await links().send(std.SA1, d1.order.id, { channel: 'COPY' }).expect(409)).body.code).toBe('CONFIRM_CLOSED');

    const before = Date.now();
    const reopened = await links().newLink(std.SA1, d1.order.id, {}).expect(200);
    const row = (await confirmationOf(d1.order.id))!;
    expect(row).toMatchObject({ status: 'PENDING', tokenVersion: 2, response: null });
    // A new lifetime from now (72 hours by default).
    expect(row.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 72 * HOUR - 1_000);
    expect(row.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 72 * HOUR + 1_000);
    expect(reopened.body).toMatchObject({ status: 'PENDING', expiresAt: row.expiresAt.toISOString() });
    expect(reopened.body.allowedActions).toEqual(['SEND', 'NEW_LINK', 'SHARE', 'TEST_REPLY']);
    // Every older link of it, primary and per person, is gone (the not-found page, as after any new link).
    for (const token of [d1.token as string, oldShare]) expect(textOf((await page().get(token).expect(404)).text)).toContain("We can't find this link");
    // The new links work: the primary one and the person's re-derived one.
    await page().get(await currentToken(d1.order.id)).expect(200);
    const newShare = await recipientToken(main.id, 'SHARE', 2);
    expect(newShare).not.toBe(oldShare);
    await page().get(newShare).expect(200);
    // The driver's count and window are unchanged; the no-answer mark and its case stay.
    const driverView = await links().view(std.DR1, d1.order.id).expect(200);
    expect(driverView.body).toMatchObject({ driverSends: { used: 1, limit: 5 }, noAnswer: { source: 'DRIVER' }, caseOpen: true });
    expect((await casesOfKind('CUSTOMER_NO_ANSWER', d1.order.id))[0].status).toBe('OPEN');
    // Audited, with the new end.
    const [audit] = await auditRows('confirmation.new_link', d1.order.id);
    expect(audit).toMatchObject({ actorKind: 'USER', actorUserId: std.SA1.id });
    expect(audit.diff).toMatchObject({ tokenVersion: 2, reopened: true, expiresAt: row.expiresAt.toISOString(), send: null });
    // The customer's "All received" on the reopened link closes the case by itself (U-17).
    await page().answer(newShare, 'YES').expect(303);
    expect((await casesOfKind('CUSTOMER_NO_ANSWER', d1.order.id))[0].status).toBe('RESOLVED');

    // An open link keeps its end; an answered link stays closed.
    const d2 = await deliverX1(app, std);
    const end = (await confirmationOf(d2.order.id))!.expiresAt;
    const rotated = await links().newLink(std.SA1, d2.order.id, { send: 'SMS' }).expect(200);
    expect((await confirmationOf(d2.order.id))!.expiresAt).toEqual(end);
    expect((await auditRows('confirmation.new_link', d2.order.id))[0].diff).toMatchObject({ reopened: false, send: 'SMS' });
    expect(rotated.body.status).toBe('PENDING');
    await page().answer(await currentToken(d2.order.id), 'NO').expect(303);
    await ageLink(d2.order.id, new Date(Date.now() - 60_000));
    for (const res of [await links().newLink(std.SA1, d2.order.id, {}).expect(409), await links().send(std.SA1, d2.order.id, { channel: 'COPY' }).expect(409)]) {
      expect(res.body.code).toBe('CONFIRM_CLOSED');
    }
    expect((await confirmationOf(d2.order.id))?.status).toBe('ANSWERED');

    // "Expired" is also a PENDING link past its end that the job hasn't reached yet (U-25): the office reopens it too.
    const d3 = await deliverX1(app, std);
    await ageLink(d3.order.id, new Date(Date.now() - 60_000));
    expect((await confirmationOf(d3.order.id))?.status).toBe('PENDING');
    expect((await links().view(std.SA1, d3.order.id).expect(200)).body).toMatchObject({ status: 'EXPIRED', allowedActions: ['NEW_LINK', 'TEST_REPLY'] });
    const beforeReopen = Date.now();
    await links().newLink(std.SA1, d3.order.id, {}).expect(200);
    const late = (await confirmationOf(d3.order.id))!;
    expect(late).toMatchObject({ status: 'PENDING', tokenVersion: 2 });
    expect(late.expiresAt.getTime()).toBeGreaterThanOrEqual(beforeReopen + 72 * HOUR - 1_000);
    expect((await auditRows('confirmation.new_link', d3.order.id))[0].diff).toMatchObject({ reopened: true, expiresAt: late.expiresAt.toISOString() });
    await page().get(await currentToken(d3.order.id)).expect(200);
  });

  it('MSG-039 a new link moves the send log to "old link" and re-makes every recipient\'s links', async () => {
    const d1 = await deliverX1(app, std);
    await links().send(std.SA1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }).expect(200);
    await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'NEW', name: 'Guard', phone: '0333 1112223' } }).expect(200);
    await links().newLink(std.SA1, d1.order.id, {}).expect(200);
    const view = await links().view(std.SA1, d1.order.id).expect(200);
    expect(view.body.sends.map((send: { oldLink: boolean }) => send.oldLink)).toEqual([true, true]);
    expect(view.body.lastSend).toMatchObject({ oldLink: true, by: { role: 'DRIVER', name: 'Kashif' } });
    expect(view.body.reach).toBe('NOT_SENT');
    const recipients = await recipientsOf(d1.order.id);
    expect(recipients.map((r) => r.tokenVersion)).toEqual([2, 2]);
  });
});
