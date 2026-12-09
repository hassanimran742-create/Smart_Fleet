/**
 * Messaging (CUSTOMER_PAGE §8-§10, API_CONTRACT §9.7): the QUEUED SMS row written with the delivery, the
 * after-commit send through test mode and the provider (a spy standing in for an SMS company), failures,
 * the new link's SMS, a customer whose number is wrong, and (b1208) only the inbound reply webhook.
 *
 * b1208: the automatic text at delivery goes out only while `confirmation.autoSms` is on (U-23), on the main
 * number's own link; the shop no longer sends or makes links (the office does, U-24); a text the server sends
 * carries the numbered-reply line while replies are offered (template v2, MSG-025).
 */
import type { INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { ERROR_MESSAGE_EN } from '@smartfleet/shared-types';
import { ConfirmationService } from '../../../src/modules/confirmation/confirmation.interface';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { authHeader } from '../../helpers/auth';
import { confirmationToken, customerLinks, recipientToken } from '../../helpers/customer-links';
import { getTestPrisma } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { http } from '../../helpers/http';
import type { StandardData } from '../../helpers/standard-data';
import { scanCalls } from '../../helpers/scan-calls';
import {
  auditRows,
  BOOT_TIMEOUT_MS,
  CASE_TIMEOUT_MS,
  confirmationOf,
  createConfirmApp,
  currentToken,
  deliverX1,
  freshStandard,
  finishDelivery,
  messagesOf,
  messagingOf,
  recipientsOf,
  setSetting,
  SpyProvider,
  waitForSends,
  withSpyProvider,
  type X1Delivery,
} from './support';

jest.setTimeout(CASE_TIMEOUT_MS);

const TOKEN_26 = /[0-9a-z]{26}/;

describeDb('messaging: the SMS of a confirmation link', () => {
  let app: INestApplication;
  let std: StandardData;
  const spy = new SpyProvider();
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
    messagingOf(app).sendTimeoutMs = 15_000;
    std = await freshStandard(app);
  });

  /** The visit finish's transaction, without the after-commit send (the test sends, or watches it). */
  async function deliverWithoutSending(d: X1Delivery) {
    const prisma = app.get(PrismaService);
    const deliveredAt = new Date();
    return prisma.$transaction(async (tx) => {
      await tx.order.update({ where: { id: d.order.id }, data: { status: 'DELIVERED', deliveredAt, deliveryMethod: 'SCANNED', deliveredByUserId: std.DR1.userId } });
      await tx.tripStop.update({ where: { id: d.stopId }, data: { status: 'DONE', completedAt: deliveredAt } });
      return app.get(ConfirmationService).issueForDeliveredOrder(tx, { orderId: d.order.id, stopId: d.stopId, deliveredAt });
    });
  }

  it('MSG-001 the mock provider records the outgoing SMS in the message log', async () => {
    await setSetting(app, 'confirmation.autoSms', true);
    await setSetting(app, 'messaging.allowlist', ['+923001234567']);
    const d1 = await deliverX1(app, std, { deliver: false });
    const issued = await deliverWithoutSending(d1);
    // Written QUEUED inside the delivery's transaction...
    const queued = await messagesOf(d1.order.id);
    expect(queued.map((row) => row.status)).toEqual(['QUEUED']);
    expect(issued?.messageId).toBe(queued[0].id);
    // ...and updated after commit.
    await app.get(ConfirmationService).sendIssued(issued);
    const [row] = await messagesOf(d1.order.id);
    const confirmation = (await confirmationOf(d1.order.id))!;
    const [main] = await recipientsOf(d1.order.id);
    expect(row).toMatchObject({
      channel: 'SMS',
      provider: 'mock',
      toPhoneE164: '+923001234567',
      templateKey: 'sms.deliveryConfirm.v2',
      sentByRole: null,
      recipientId: main.id,
      locale: 'en',
      status: 'SKIPPED',
      errorCode: 'MOCK_PROVIDER',
      providerMessageId: null,
      idempotencyKey: `confirm:${d1.order.id}:v1:sms`,
      confirmationId: confirmation.id,
      orderId: d1.order.id,
      distributorId: std.DA.id,
      tokenVersion: 1,
    });
    expect(row.bodyRedacted.startsWith('Ahmed Gas: Order AG-0001 delivered. Did you get it? Reply 1 All received, 2 Partly received, 3 Not received, 4 Other problem. Or tap ')).toBe(true);
    expect(row.bodyRedacted).toContain('[link]');
    expect(row.bodyRedacted).not.toMatch(TOKEN_26);
    expect(row.bodyRedacted).not.toContain(confirmationToken(confirmation.id, 1));
    expect(row.bodyRedacted).not.toContain(await recipientToken(main.id, 'SMS'));
    expect(await db().outboundMessage.count({ where: { status: 'QUEUED' } })).toBe(0);
  });

  it('MSG-003 test mode sends real messages only to allowlisted phones', async () => {
    await setSetting(app, 'confirmation.autoSms', true);
    spy.next = { kind: 'SENT', providerMessageId: 'spy-1' };
    // Step 1: test mode on, nobody allowed.
    const d1 = await deliverX1(app, std);
    expect(spy.calls).toHaveLength(0);
    expect((await messagesOf(d1.order.id))[0]).toMatchObject({ status: 'SKIPPED', errorCode: 'NOT_A_TEST_PHONE' });

    // Step 2: Sana allowed; the view reads "sending" while the provider is still at it.
    await setSetting(app, 'messaging.allowlist', ['+923001234567']);
    let release!: () => void;
    const answered = new Promise<void>((resolve) => (release = resolve));
    spy.next = async () => {
      await answered;
      return { kind: 'SENT', providerMessageId: 'spy-1' };
    };
    const d2 = await deliverX1(app, std, { deliver: false });
    const issued = await deliverWithoutSending(d2);
    const sending = app.get(ConfirmationService).sendIssued(issued);
    for (let i = 0; i < 50 && spy.calls.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await links().view(std.DA, d2.order.id).expect(200)).body.reach).toBe('SMS_SENDING');
    release();
    await sending;
    const [row2] = await messagesOf(d2.order.id);
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0]).toMatchObject({ toE164: '+923001234567', templateKey: 'sms.deliveryConfirm.v2', messageId: row2.id, channel: 'SMS', locale: 'en' });
    // b1208: the text carries the main number's own SMS-class link (never the primary one) and the reply line.
    const [main] = await recipientsOf(d2.order.id);
    const token = await recipientToken(main.id, 'SMS');
    expect(spy.calls[0].text).toBe(
      `Ahmed Gas: Order ${d2.order.shortCode} delivered. Did you get it? Reply 1 All received, 2 Partly received, 3 Not received, 4 Other problem. Or tap https://smartfleetpk.com/c/${token} Help: 03211234567`,
    );
    expect(spy.calls[0].text).not.toContain(await currentToken(d2.order.id));
    expect(row2).toMatchObject({ status: 'SENT', providerMessageId: 'spy-1' });
    expect(row2.sentAt).toBeInstanceOf(Date);

    // Step 3: test mode off.
    spy.reset();
    spy.next = { kind: 'SENT', providerMessageId: 'spy-1' };
    await setSetting(app, 'messaging.allowlist', []);
    await setSetting(app, 'messaging.testMode', false);
    const d3 = await deliverX1(app, std);
    expect(spy.calls).toHaveLength(1);
    expect((await messagesOf(d3.order.id))[0]).toMatchObject({ status: 'SENT', providerMessageId: 'spy-1' });
  });

  it('MSG-004 a failed send is recorded and logged, the delivery still finishes, and nothing retries', async () => {
    await setSetting(app, 'confirmation.autoSms', true);
    await setSetting(app, 'messaging.testMode', false);
    messagingOf(app).sendTimeoutMs = 300;
    const errors = jest.spyOn(Logger.prototype, 'error');
    try {
      spy.next = { kind: 'FAILED', code: 'INVALID_NUMBER' };
      const d1 = await deliverX1(app, std);
      spy.next = async () => {
        throw new Error('socket hang up while calling https://sms.example/send?to=+923001234567');
      };
      const d2 = await deliverX1(app, std);
      spy.next = () => new Promise(() => undefined);
      const d3 = await deliverX1(app, std);

      for (const d of [d1, d2, d3]) {
        expect((await db().order.findUniqueOrThrow({ where: { id: d.order.id } })).status).toBe('DELIVERED');
        expect((await confirmationOf(d.order.id))?.status).toBe('PENDING');
      }
      const rows = await Promise.all([d1, d2, d3].map(async (d) => (await messagesOf(d.order.id))[0]));
      expect(rows.map((row) => [row.status, row.errorCode])).toEqual([
        ['FAILED', 'INVALID_NUMBER'],
        ['FAILED', 'UNKNOWN'],
        ['FAILED', 'TIMEOUT'],
      ]);
      const lines = errors.mock.calls.map((call) => call.map(String).join(' '));
      for (const [row, code] of [
        [rows[0], 'INVALID_NUMBER'],
        [rows[1], 'UNKNOWN'],
        [rows[2], 'TIMEOUT'],
      ] as const) {
        const line = lines.find((text) => text.includes(row.id));
        expect(line).toBeDefined();
        expect(line).toContain(code);
        expect(line).not.toMatch(/https?:\/\//);
        expect(line).not.toContain('+923001234567');
        expect(line).not.toMatch(/\/c\/[0-9a-z]{26}/);
      }

      // Step 5: the view, then the expiry job: nothing is sent again.
      const view = await links().view(std.DA, d1.order.id).expect(200);
      expect(view.body).toMatchObject({
        reach: 'SMS_FAILED',
        lastMessage: { channel: 'SMS', status: 'FAILED', errorCode: 'INVALID_NUMBER' },
        lastSend: { channel: 'SMS', state: 'FAILED', reason: 'INVALID_NUMBER', by: { role: 'SYSTEM', name: null } },
        // b1208: the shop only watches.
        allowedActions: [],
        customer: { name: 'Sana', phoneDisplay: '0300 1234567' },
      });
      const callsBefore = spy.calls.filter((call) => call.messageId === rows[0].id).length;
      await app.get(ConfirmationService).expireDue();
      expect((await messagesOf(d1.order.id))[0].status).toBe('FAILED');
      expect(spy.calls.filter((call) => call.messageId === rows[0].id).length).toBe(callsBefore);
      expect(callsBefore).toBe(1);
    } finally {
      errors.mockRestore();
    }
  });

  it('MSG-004 step 4: a visit that cannot finish writes no confirmation, no message and calls no provider', async () => {
    await setSetting(app, 'confirmation.autoSms', true);
    await setSetting(app, 'messaging.testMode', false);
    spy.next = { kind: 'FAILED', code: 'INVALID_NUMBER' };
    const d4 = await deliverX1(app, std, { deliver: false });
    // One cylinder not handed over: put the last one back on the van.
    await db().stopCylinder.deleteMany({ where: { tripStopId: d4.stopId, cylinderId: d4.given[2].id } });
    await db().cylinder.update({ where: { id: d4.given[2].id }, data: { custodyType: 'VEHICLE', custodyId: d4.trip.vehicleId } });
    const res = await scanCalls(app).finishStop(std.DR1, d4.trip.id, d4.stopId, {}).expect(409);
    // b1208 (U-19 step 3, built by the visit lane): 2 of 3 given with no reason → GIVE_SHORT {ordered, given}.
    // Gate-verified at G1 (BUILD_SPEC §7.3 S2): before S1's finish it answers DELIVERY_SCANS_INCOMPLETE.
    expect(res.body.code).toBe('GIVE_SHORT');
    expect(await confirmationOf(d4.order.id)).toBeNull();
    expect(await messagesOf(d4.order.id)).toEqual([]);
    expect(spy.calls).toHaveLength(0);
  });

  it('MSG-010 a new link (the office) can be sent by SMS and the SMS carries the new link', async () => {
    await setSetting(app, 'messaging.allowlist', ['+923001234567']);
    const d1 = await deliverX1(app, std, { takeBack118: 2 });
    const v1 = d1.token as string;
    spy.reset();
    const view = await links().newLink(std.SA1, d1.order.id, { send: 'SMS' }).expect(200);
    expect(view.body.orderId).toBe(d1.order.id);
    expect((await confirmationOf(d1.order.id))?.tokenVersion).toBe(2);
    await waitForSends();
    const row = (await messagesOf(d1.order.id)).find((m) => m.idempotencyKey === `confirm:${d1.order.id}:v2:sms`);
    const [main] = await recipientsOf(d1.order.id);
    expect(main).toMatchObject({ kind: 'MAIN', phoneE164: '+923001234567', tokenVersion: 2 });
    expect(row).toMatchObject({ toPhoneE164: '+923001234567', status: 'SKIPPED', errorCode: 'MOCK_PROVIDER', tokenVersion: 2, sentByRole: 'SUPER_ADMIN', recipientId: main.id });
    // The main number's own SMS-class link of the new version; never the old link.
    const v2 = await recipientToken(main.id, 'SMS', 2);
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0].text).toContain(`/c/${v2}`);
    expect(spy.calls[0].text).not.toContain(v1);
    expect(spy.calls[0].text).not.toContain(await currentToken(d1.order.id));
    const audits = await auditRows('confirmation.new_link', d1.order.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorKind: 'USER', actorUserId: std.SA1.id });
  });

  it('MSG-011 (the link part) after the customer\'s number is fixed, a new link and a share use the new number', async () => {
    const d1 = await deliverX1(app, std, { takeBack118: 2 });
    // The fix itself is PATCH /clients/:id (below); here the number changes as that route stores it.
    await db().client.update({ where: { id: std.C1.id }, data: { phone: '+923017654321' } });
    await links().newLink(std.SA1, d1.order.id, { send: 'SMS' }).expect(200);
    await waitForSends();
    const row = (await messagesOf(d1.order.id)).find((m) => m.idempotencyKey === `confirm:${d1.order.id}:v2:sms`);
    expect(row?.toPhoneE164).toBe('+923017654321');
    expect((await confirmationOf(d1.order.id))?.phoneE164).toBe('+923017654321');
    const shared = await links().share(std.SA1, d1.order.id, 'WHATSAPP').expect(200);
    expect(shared.body.whatsappUrl.startsWith('https://wa.me/923017654321?text=')).toBe(true);
    expect(await app.get(ConfirmationService).hasPendingForClient(std.C1.id)).toBe(true);
  });

  it('MSG-011 fixing the customer\'s number while a link is pending (PATCH /clients/:id)', async () => {
    const d1 = await deliverX1(app, std, { takeBack118: 2 });
    const patched = await http(app).patch(`/api/v1/clients/${std.C1.id}`).set(authHeader(std.DA.actor)).send({ phone: '0301 7654321' }).expect(200);
    // b1208 (U-26.7): `confirmationNeedsNewLink` is deprecated (the customers lane stops sending it); not asserted here.
    expect(patched.body).toMatchObject({ id: std.C1.id, phone: '+923017654321' });
    expect((await db().client.findUniqueOrThrow({ where: { id: std.C1.id } })).phone).toBe('+923017654321');
    expect(await auditRows('client.update', std.C1.id)).toHaveLength(1);
    // The office's new link and sends resolve the main number from the current one (U-25, U-21).
    await links().newLink(std.SA1, d1.order.id, { send: 'SMS' }).expect(200);
    await waitForSends();
    expect((await messagesOf(d1.order.id)).find((m) => m.idempotencyKey === `confirm:${d1.order.id}:v2:sms`)?.toPhoneE164).toBe('+923017654321');
    const shared = await links().share(std.SA1, d1.order.id, 'WHATSAPP').expect(200);
    expect(shared.body.whatsappUrl.startsWith('https://wa.me/923017654321?text=')).toBe(true);
    await http(app).post(`/c/${await currentToken(d1.order.id)}`).set('Content-Type', 'application/x-www-form-urlencoded').send('v=1&answer=YES').expect(303);
    await http(app).patch(`/api/v1/clients/${std.C1.id}`).set(authHeader(std.DA.actor)).send({ phone: '0300 1234567' }).expect(200);
  });

  it('MSG-012 a customer with a wrong number gets no SMS and copy-only links', async () => {
    await setSetting(app, 'confirmation.autoSms', true);
    await db().client.update({ where: { id: std.C1.id }, data: { phone: '042 35551234' } });
    const d1 = await deliverX1(app, std);
    const row = (await confirmationOf(d1.order.id))!;
    expect(row).toMatchObject({ status: 'PENDING', phoneE164: null });
    expect(await messagesOf(d1.order.id)).toEqual([]);
    expect(spy.calls).toHaveLength(0);

    const view = await links().view(std.DA, d1.order.id).expect(200);
    expect(view.body).toMatchObject({ customer: { name: 'Sana', phoneDisplay: '042 35551234', phoneValid: false }, reach: 'NOT_SENT', lastMessage: null });
    for (const via of ['COPY', 'WHATSAPP'] as const) {
      const shared = await links().share(std.SA1, d1.order.id, via).expect(200);
      expect(shared.body).toMatchObject({ whatsappUrl: null, smsUrl: null });
      expect(shared.body.url).toMatch(/^https:\/\/smartfleetpk\.com\/c\/[0-9a-z]{26}$/);
      expect(shared.body.message).toContain(shared.body.url);
    }
    const refused = await links().newLink(std.SA1, d1.order.id, { send: 'SMS' }).expect(400);
    expect(refused.body).toMatchObject({ code: 'CLIENT_PHONE_INVALID', message: ERROR_MESSAGE_EN.CLIENT_PHONE_INVALID });
    expect((await confirmationOf(d1.order.id))?.tokenVersion).toBe(1);
    expect((await messagesOf(d1.order.id)).filter((m) => m.channel === 'SMS')).toEqual([]);
  });

  it('MSG-014 only the inbound reply webhook exists: delivery reports still have no route and change nothing', async () => {
    await setSetting(app, 'confirmation.autoSms', true);
    const d1 = await deliverX1(app, std, { takeBack118: 2 });
    const [row] = await messagesOf(d1.order.id);
    expect(row.status).toBe('SKIPPED');
    for (const path of ['eocean', 'mock', 'mock/delivery', 'mock/status']) {
      const res = await http(app).post(`/api/v1/webhooks/messaging/${path}`).send({ messageId: row.id, status: 'DELIVERED' }).expect(404);
      expect(res.body).toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
    }
    // The inbound route exists but answers 404 (as an unknown path) while no inbound secret is configured.
    expect(process.env.MESSAGING_INBOUND_SECRET ?? '').toBe('');
    const inbound = await http(app).post('/api/v1/webhooks/messaging/mock/inbound').send({ id: 'x', from: '+923001234567', text: '1' }).expect(404);
    expect(inbound.body).toMatchObject({ code: 'NOT_FOUND' });
    expect((await messagesOf(d1.order.id))[0].status).toBe('SKIPPED');
    expect(await db().inboundMessage.count()).toBe(0);
  });

  it('MSG-025 a text to a recipient carries the reply line when replies are on, the plain text when off; a short delivery names the count', async () => {
    await setSetting(app, 'messaging.allowlist', ['+923001234567']);
    // A short delivery: 2 of the 3 ordered were given (the visit lane's finish allows it with a reason).
    const short = await deliverX1(app, std, { deliver: false });
    await db().stopCylinder.deleteMany({ where: { tripStopId: short.stopId, cylinderId: short.given[2].id } });
    await db().cylinder.update({ where: { id: short.given[2].id }, data: { custodyType: 'VEHICLE', custodyId: short.trip.vehicleId } });
    await finishDelivery(app, short, std.DR1.userId);
    const full = await deliverX1(app, std);

    // Replies on (the default) with the mock, which takes them: template v2.
    const textTo = async (orderId: string) => {
      await links().send(std.SA1, orderId, { channel: 'SMS', recipient: { kind: 'MAIN' } }).expect(200);
      await waitForSends();
      const sms = (await messagesOf(orderId)).filter((m) => m.channel === 'SMS').pop()!;
      const [main] = await recipientsOf(orderId);
      return { sms, main };
    };
    const one = await textTo(full.order.id);
    expect(one.sms).toMatchObject({ templateKey: 'sms.deliveryConfirm.v2', toPhoneE164: '+923001234567', recipientId: one.main.id, sentByRole: 'SUPER_ADMIN' });
    expect(one.sms.bodyRedacted).toBe(
      `Ahmed Gas: Order ${full.order.shortCode} delivered. Did you get it? Reply 1 All received, 2 Partly received, 3 Not received, 4 Other problem. Or tap https://smartfleetpk.com/c/[link] Help: 03211234567`,
    );
    expect(one.sms.bodyRedacted).not.toContain(await recipientToken(one.main.id, 'SMS'));
    const two = await textTo(short.order.id);
    expect(two.sms.bodyRedacted).toBe(
      `Ahmed Gas: Order ${short.order.shortCode}: 2 of 3 cylinders delivered. Did you get them? Reply 1 All received, 2 Partly received, 3 Not received, 4 Other problem. Or tap https://smartfleetpk.com/c/[link] Help: 03211234567`,
    );
    expect(spy.calls[spy.calls.length - 1]).toMatchObject({ templateKey: 'sms.deliveryConfirm.v2', params: expect.objectContaining({ given: '2', ordered: '3' }) });

    // Replies off: the plain one-segment text (v1), even for the short delivery.
    await setSetting(app, 'confirmation.smsReplies.enabled', false);
    const off = await textTo(short.order.id);
    expect(off.sms.templateKey).toBe('sms.deliveryConfirm.v1');
    expect(off.sms.bodyRedacted).toBe(`Ahmed Gas: Order ${short.order.shortCode} delivered. Did you get it? Tap https://smartfleetpk.com/c/[link] Help: 03211234567`);
    await setSetting(app, 'confirmation.smsReplies.enabled', true);
  });
});
