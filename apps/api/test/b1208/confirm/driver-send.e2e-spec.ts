/**
 * MSG-035…038 (b1208 change 6, confirm §2.4–§2.5.2; U-21, U-22, U-24): the driver sends the customer's link at the
 * door, by WhatsApp (the server hands his phone the wa.me link with the recipient's SHARE-class link) or by a text
 * the server sends (the recipient's SMS-class link), at most `confirmation.driverSendLimit` (5) per order, only while
 * his trip is open. A skipped text doesn't count, a failed one does, a retry never counts twice. The shop never
 * sends. No money anywhere.
 *
 * The app's provider is a spy standing in for an SMS company that really delivers (U-22 rule 1: `smsOk` follows
 * test mode and the allowlist).
 */
import { randomUUID } from 'crypto';
import type { INestApplication } from '@nestjs/common';
import { ERROR_MESSAGE_EN } from '@smartfleet/shared-types';
import { confirmationToken, customerLinks, recipientToken } from '../../helpers/customer-links';
import { getTestPrisma } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { scanCalls } from '../../helpers/scan-calls';
import type { StandardData } from '../../helpers/standard-data';
import {
  auditRows,
  BOOT_TIMEOUT_MS,
  CASE_TIMEOUT_MS,
  confirmationOf,
  createConfirmApp,
  deliverX1,
  freshStandard,
  messagesOf,
  moneyOf,
  pageCalls,
  recipientsOf,
  setSetting,
  SpyProvider,
  waitForSends,
  withSpyProvider,
} from '../../inc2/confirm/support';

jest.setTimeout(CASE_TIMEOUT_MS);

const MAIN = { kind: 'MAIN' } as const;

describeDb('b1208 the driver sends the customer link at the door', () => {
  let app: INestApplication;
  let std: StandardData;
  const spy = new SpyProvider('sms-company', { delivers: true });
  const db = () => getTestPrisma();
  const links = () => customerLinks(app);

  beforeAll(async () => {
    app = await createConfirmApp(withSpyProvider(spy));
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await waitForSends().catch(() => undefined);
    await app?.close();
  });

  beforeEach(async () => {
    spy.reset();
    std = await freshStandard(app);
  });

  it('MSG-035 the driver sends the link on WhatsApp at the door, to the number he picks', async () => {
    const d1 = await deliverX1(app, std);
    const money = await moneyOf(std.DA.id);
    const view = await links().view(std.DR1, d1.order.id).expect(200);
    expect(view.body).toMatchObject({ allowedActions: ['SEND', 'NO_ANSWER'], defaultRecipientKey: 'MAIN', driverSends: { used: 0, limit: 5 }, comment: null, sends: null });

    const key = randomUUID();
    const sent = await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: MAIN }, key).expect(200);
    expect(sent.headers['cache-control']).toBe('no-store');
    const [main] = await recipientsOf(d1.order.id);
    expect(main).toMatchObject({ kind: 'MAIN', phoneE164: '+923001234567', clientContactId: null, name: null, tokenVersion: 1, createdByUserId: std.DR1.userId });
    const share = await recipientToken(main.id, 'SHARE');
    const message = `Ahmed Gas: Order ${d1.order.shortCode} delivered. Did you get it? Tap https://smartfleetpk.com/c/${share} Help: 03211234567`;
    expect(sent.body).toMatchObject({ whatsappUrl: `https://wa.me/923001234567?text=${encodeURIComponent(message)}`, message, url: null });
    expect(sent.body.view).toMatchObject({ driverSends: { used: 1, limit: 5 }, lastSend: { channel: 'WHATSAPP', state: 'SENT', by: { role: 'DRIVER', name: 'Kashif' } } });
    // Never the primary token, never the SMS-class one.
    const text = JSON.stringify(sent.body);
    expect(text).not.toContain(d1.token as string);
    expect(text).not.toContain(await recipientToken(main.id, 'SMS'));
    const [row] = await messagesOf(d1.order.id);
    expect(row).toMatchObject({
      channel: 'SHARE_LINK',
      provider: 'share-whatsapp',
      status: 'SENT',
      sentByRole: 'DRIVER',
      createdByUserId: std.DR1.userId,
      recipientId: main.id,
      toPhoneE164: '+923001234567',
      templateKey: 'sms.deliveryConfirm.v1',
      tokenVersion: 1,
      idempotencyKey: `send:${d1.order.id}:${key}`,
    });
    expect(row.sentAt).toBeInstanceOf(Date);
    expect(row.bodyRedacted).toContain('[link]');
    expect(row.bodyRedacted).not.toContain(share);
    // The link he handed over opens the customer's page and records who answered.
    await pageCalls(app).get(share).expect(200);

    // The second number, then someone else at the door (saved on the customer once).
    await db().client.update({ where: { id: std.C1.id }, data: { secondPhone: '+923217777777' } });
    const second = await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'SECOND' } }).expect(200);
    expect(second.body.whatsappUrl.startsWith('https://wa.me/923217777777?text=')).toBe(true);
    const neighbour = await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'NEW', name: 'Neighbour', phone: '0301 2345678' } }).expect(200);
    expect(neighbour.body.whatsappUrl.startsWith('https://wa.me/923012345678?text=')).toBe(true);
    const recipients = await recipientsOf(d1.order.id);
    expect(recipients.map((r) => [r.kind, r.phoneE164, r.name])).toEqual([
      ['MAIN', '+923001234567', null],
      ['SECOND', '+923217777777', null],
      ['OTHER', '+923012345678', 'Neighbour'],
    ]);
    const contact = await db().clientContact.findFirstOrThrow({ where: { clientId: std.C1.id } });
    expect(contact).toMatchObject({ name: 'Neighbour', phoneE164: '+923012345678', addedByUserId: std.DR1.userId, archivedAt: null });
    expect(await auditRows('client.contact_add', std.C1.id)).toHaveLength(1);
    // The view's picker now offers that person, and starts on the last one used.
    const after = await links().view(std.DR1, d1.order.id).expect(200);
    expect(after.body.recipientOptions.map((o: { key: string; kind: string }) => o.kind)).toEqual(['MAIN', 'SECOND', 'OTHER']);
    expect(after.body.defaultRecipientKey).toBe(contact.id);
    expect(after.body.driverSends).toEqual({ used: 3, limit: 5 });
    // No money moved; no audit row for a send (the message log is its record).
    expect(await moneyOf(std.DA.id)).toEqual(money);
    expect(await db().auditLog.count({ where: { action: { startsWith: 'confirmation.' } } })).toBe(0);
  });

  it("MSG-036 the driver sends the link by text; a skipped text doesn't count, a failed one does", async () => {
    const d1 = await deliverX1(app, std);
    // Test mode on, the number not allowlisted: the company can't reach it now (U-22), so the app hides "Text message".
    const before = await links().view(std.DR1, d1.order.id).expect(200);
    expect(before.body.recipientOptions[0]).toMatchObject({ key: 'MAIN', smsOk: false });
    // A text sent anyway is written and SKIPPED, shown honestly, and not counted.
    const skipped = await links().send(std.DR1, d1.order.id, { channel: 'SMS', recipient: MAIN }).expect(200);
    expect(skipped.body).toMatchObject({ whatsappUrl: null, message: null, url: null });
    await waitForSends();
    let rows = await messagesOf(d1.order.id);
    expect(rows[0]).toMatchObject({ channel: 'SMS', provider: 'sms-company', status: 'SKIPPED', errorCode: 'NOT_A_TEST_PHONE', sentByRole: 'DRIVER', templateKey: 'sms.deliveryConfirm.v2' });
    expect(spy.calls).toHaveLength(0);
    expect((await links().view(std.DR1, d1.order.id).expect(200)).body.driverSends).toEqual({ used: 0, limit: 5 });

    // Allowlisted: smsOk, and a text the company accepts counts.
    await setSetting(app, 'messaging.allowlist', ['+923001234567']);
    expect((await links().view(std.DR1, d1.order.id).expect(200)).body.recipientOptions[0]).toMatchObject({ smsOk: true });
    spy.next = { kind: 'SENT', providerMessageId: 'company-1' };
    await links().send(std.DR1, d1.order.id, { channel: 'SMS', recipient: MAIN }).expect(200);
    await waitForSends();
    const [main] = await recipientsOf(d1.order.id);
    const smsToken = await recipientToken(main.id, 'SMS');
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0]).toMatchObject({ toE164: '+923001234567', templateKey: 'sms.deliveryConfirm.v2', channel: 'SMS' });
    expect(spy.calls[0].text).toBe(
      `Ahmed Gas: Order ${d1.order.shortCode} delivered. Did you get it? Reply 1 All received, 2 Partly received, 3 Not received, 4 Other problem. Or tap https://smartfleetpk.com/c/${smsToken} Help: 03211234567`,
    );
    // The SMS-class link only ever leaves inside the text: the send's answer carries nothing.
    expect(JSON.stringify(await links().view(std.DR1, d1.order.id).expect(200).then((res) => res.body))).not.toContain(smsToken);
    // A text the company refused counts too (it reached the company).
    spy.next = { kind: 'FAILED', code: 'REJECTED' };
    await links().send(std.DR1, d1.order.id, { channel: 'SMS', recipient: MAIN }).expect(200);
    await waitForSends();
    rows = await messagesOf(d1.order.id);
    expect(rows.map((row) => row.status)).toEqual(['SKIPPED', 'SENT', 'FAILED']);
    const view = await links().view(std.DR1, d1.order.id).expect(200);
    expect(view.body.driverSends).toEqual({ used: 2, limit: 5 });
    expect(view.body.lastSend).toMatchObject({ channel: 'SMS', state: 'FAILED', reason: 'REJECTED', by: { role: 'DRIVER' } });
    // Test mode off: the company reaches any mobile.
    await setSetting(app, 'messaging.allowlist', []);
    await setSetting(app, 'messaging.testMode', false);
    expect((await links().view(std.DR1, d1.order.id).expect(200)).body.recipientOptions[0]).toMatchObject({ smsOk: true });

    // A text that can't be rendered (a link host far longer than the pilot's, confirm §2.4 step 13): 503, and nothing
    // is written: no message row, no person saved, nothing counted, no provider call.
    const previousBase = process.env.PUBLIC_LINK_BASE_URL;
    const contactsBefore = await db().clientContact.count();
    const callsBefore = spy.calls.length;
    process.env.PUBLIC_LINK_BASE_URL = `https://${'h'.repeat(240)}.com`;
    try {
      const unfit = await links().send(std.DR1, d1.order.id, { channel: 'SMS', recipient: { kind: 'NEW', name: 'Ali', phone: '0301 2345678' } }).expect(503);
      expect(unfit.body.code).toBe('SERVICE_UNAVAILABLE');
    } finally {
      if (previousBase === undefined) delete process.env.PUBLIC_LINK_BASE_URL;
      else process.env.PUBLIC_LINK_BASE_URL = previousBase;
    }
    await waitForSends();
    expect((await messagesOf(d1.order.id)).map((row) => row.status)).toEqual(['SKIPPED', 'SENT', 'FAILED']);
    expect(await db().clientContact.count()).toBe(contactsBefore);
    expect((await recipientsOf(d1.order.id)).map((r) => r.kind)).toEqual(['MAIN']);
    expect(spy.calls).toHaveLength(callsBefore);
    expect((await links().view(std.DR1, d1.order.id).expect(200)).body.driverSends).toEqual({ used: 2, limit: 5 });
  });

  it('MSG-037 at most 5 sends per order by the driver, across channels; a retry never counts twice', async () => {
    await setSetting(app, 'messaging.allowlist', ['+923001234567']);
    spy.next = { kind: 'SENT', providerMessageId: 'company-2' };
    const d1 = await deliverX1(app, std);
    const keys = Array.from({ length: 6 }, () => randomUUID());
    await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: MAIN }, keys[0]).expect(200);
    await links().send(std.DR1, d1.order.id, { channel: 'SMS', recipient: MAIN }, keys[1]).expect(200);
    // A retry with the same key (a lost signal): the same answer, nothing written or counted.
    const first = await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: MAIN }, keys[2]).expect(200);
    const replay = await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: MAIN }, keys[2]).expect(200);
    expect(replay.headers['idempotent-replay']).toBe('true');
    expect(replay.body.whatsappUrl).toBe(first.body.whatsappUrl);
    // The same key for another channel or another person: a conflict, nothing written.
    for (const res of [
      await links().send(std.DR1, d1.order.id, { channel: 'SMS', recipient: MAIN }, keys[2]).expect(409),
      await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'NEW', name: 'Ali', phone: '0301 2345678' } }, keys[2]).expect(409),
    ]) {
      expect(res.body.code).toBe('IDEMPOTENCY_CONFLICT');
    }
    await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: MAIN }, keys[3]).expect(200);
    await links().send(std.DR1, d1.order.id, { channel: 'SMS', recipient: MAIN }, keys[4]).expect(200);
    await waitForSends();
    expect((await messagesOf(d1.order.id)).filter((row) => row.sentByRole === 'DRIVER')).toHaveLength(5);
    // The sixth: refused with the limit and the count, in the catalogue's words.
    const sixth = await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: MAIN }, keys[5]).expect(409);
    expect(sixth.body).toMatchObject({ code: 'CONFIRM_SEND_LIMIT', details: { limit: 5, used: 5 }, message: 'Sent 5 times already. The office can send it again.' });
    const view = await links().view(std.DR1, d1.order.id).expect(200);
    expect(view.body).toMatchObject({ driverSends: { used: 5, limit: 5 }, allowedActions: ['NO_ANSWER'] });
    // The office still sends, without touching the driver's count.
    await links().send(std.SA1, d1.order.id, { channel: 'COPY' }).expect(200);
    expect((await links().view(std.DR1, d1.order.id).expect(200)).body.driverSends).toEqual({ used: 5, limit: 5 });
    // The stop's summary on the trip screens carries the same count.
    const stop = await scanCalls(app).trip(std.DR1, d1.trip.id).expect(200);
    const visit = stop.body.stops.find((s: { id: string }) => s.id === d1.stopId);
    expect(visit.confirm).toMatchObject({ sendsUsed: 5, sendsLimit: 5, status: 'PENDING' });

    // The limit is a setting: at 2, the third is refused.
    await setSetting(app, 'confirmation.driverSendLimit', 2);
    const d2 = await deliverX1(app, std);
    await links().send(std.DR1, d2.order.id, { channel: 'WHATSAPP', recipient: MAIN }).expect(200);
    await links().send(std.DR1, d2.order.id, { channel: 'WHATSAPP', recipient: MAIN }).expect(200);
    expect((await links().send(std.DR1, d2.order.id, { channel: 'WHATSAPP', recipient: MAIN }).expect(409)).body.details).toEqual({ limit: 2, used: 2 });
    await setSetting(app, 'confirmation.driverSendLimit', 5);

    // Seven at once with seven keys: exactly five are accepted (the confirmation row serialises them).
    const d3 = await deliverX1(app, std);
    const burst = await Promise.all(Array.from({ length: 7 }, () => links().send(std.DR1, d3.order.id, { channel: 'WHATSAPP', recipient: MAIN })));
    expect(burst.map((res) => res.status).sort()).toEqual([200, 200, 200, 200, 200, 409, 409]);
    expect((await messagesOf(d3.order.id)).filter((row) => row.sentByRole === 'DRIVER')).toHaveLength(5);
  });

  it('MSG-038 only the trip\'s driver, while the trip is open, and the office can send; the shop is refused', async () => {
    const d1 = await deliverX1(app, std);
    const send = (caller: Parameters<ReturnType<typeof customerLinks>['send']>[0], body: Record<string, unknown> = { channel: 'WHATSAPP', recipient: MAIN }) =>
      links().send(caller, d1.order.id, body);
    // The shop: 403, nothing written. Another driver: 404 (not his order).
    expect((await send(std.DA).expect(403)).body.code).toBe('PERMISSION_DENIED');
    expect((await send(std.DR2).expect(404)).body.code).toBe('NOT_FOUND');
    // The driver's channels are WhatsApp and a text: a copied link is the office's.
    expect((await send(std.DR1, { channel: 'COPY' }).expect(403)).body.code).toBe('PERMISSION_DENIED');
    // WhatsApp and a text need a recipient; the key is required.
    const noRecipient = await send(std.DR1, { channel: 'WHATSAPP' }).expect(400);
    expect(noRecipient.body.details.fields).toEqual([expect.objectContaining({ path: 'recipient', code: 'REQUIRED' })]);
    const noKey = await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: MAIN }, null).expect(400);
    expect(noKey.body.details.fields).toEqual([expect.objectContaining({ path: 'Idempotency-Key', code: 'REQUIRED' })]);
    expect(await messagesOf(d1.order.id)).toEqual([]);

    // The office: any channel, a copied link is the order's own (unaddressed) link.
    const copied = await send(std.SA1, { channel: 'COPY' }).expect(200);
    const primary = confirmationToken((await confirmationOf(d1.order.id))!.id, 1);
    expect(copied.body).toMatchObject({ url: `https://smartfleetpk.com/c/${primary}`, whatsappUrl: null });
    expect(copied.body.message).toContain(copied.body.url);
    expect((await messagesOf(d1.order.id))[0]).toMatchObject({ provider: 'share-copy', recipientId: null, toPhoneE164: null, sentByRole: 'SUPER_ADMIN' });

    // After "Finish trip" the driver's window is closed; the office takes over.
    await send(std.DR1).expect(200);
    await scanCalls(app).finishTrip(std.DR1, d1.trip.id).expect(200);
    const closed = await send(std.DR1).expect(409);
    expect(closed.body).toMatchObject({ code: 'SCAN_TRIP_CLOSED', message: ERROR_MESSAGE_EN.SCAN_TRIP_CLOSED });
    expect((await links().view(std.DR1, d1.order.id).expect(200)).body.allowedActions).toEqual([]);
    await send(std.SA1).expect(200);

    // An answered link: closed for everyone.
    const d2 = await deliverX1(app, std);
    await pageCalls(app).answer(d2.token as string, 'YES').expect(303);
    for (const caller of [std.DR1, std.SA1]) expect((await links().send(caller, d2.order.id, { channel: 'WHATSAPP', recipient: MAIN }).expect(409)).body.code).toBe('CONFIRM_CLOSED');

    // The switch off: 403 for everyone, before anything else.
    await setSetting(app, 'confirmation.enabled', false);
    const off = await send(std.DR1).expect(403);
    expect(off.body.code).toBe('FEATURE_DISABLED');
    expect(off.headers['x-feature-disabled']).toBe('confirmations');
    await setSetting(app, 'confirmation.enabled', true);
  });
});
