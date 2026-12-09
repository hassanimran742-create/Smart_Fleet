/**
 * MSG-026, 027, 029, 030, 031, 034 (b1208 change 5, contacts §2.10, §2.13): text replies through the SMS company's
 * inbound webhook, `POST /api/v1/webhooks/messaging/:provider/inbound`, with `MESSAGING_INBOUND_SECRET` set in this
 * suite. A reply goes to the newest text we sent to that number (an order number in it overrides) and is recorded
 * through the same single writer as a link answer; every text is kept with its outcome; nothing is logged but the
 * message id and the outcome. No money anywhere (CNF-037 extended).
 */
import { randomUUID } from 'crypto';
import type { INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { customerLinks, recipientToken } from '../../helpers/customer-links';
import { getTestPrisma } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { createUser } from '../../helpers/factories';
import type { StandardData } from '../../helpers/standard-data';
import {
  ageLink,
  auditRows,
  BOOT_TIMEOUT_MS,
  CASE_TIMEOUT_MS,
  casesOfKind,
  confirmationOf,
  createConfirmApp,
  deliverX1,
  freshStandard,
  moneyOf,
  pageCalls,
  recipientsOf,
  repliesOf,
  setSetting,
  waitForSends,
} from '../../inc2/confirm/support';

jest.setTimeout(CASE_TIMEOUT_MS * 2);

const SECRET = 'inbound-secret-for-the-b1208-suite-0123456789';
const SANA = '+923001234567';

describeDb('b1208 text replies through the inbound webhook', () => {
  let app: INestApplication;
  let std: StandardData;
  const previous = { secret: process.env.MESSAGING_INBOUND_SECRET, appEnv: process.env.APP_ENV };
  const db = () => getTestPrisma();
  const links = () => customerLinks(app);
  let ipSeq = 0;
  /** A delivery from the SMS company, from its own IP, with the secret (or the given headers). */
  const inbound = (body: unknown, headers: Record<string, string> = { 'X-Webhook-Secret': SECRET }, provider = 'mock') => {
    ipSeq += 1;
    return links().inbound(provider, body, { 'X-Forwarded-For': `192.0.2.${ipSeq % 250 || 1}`, ...headers });
  };
  const reply = (from: string, text: string, id: string = randomUUID()) => inbound({ id, from, text });

  beforeAll(async () => {
    process.env.MESSAGING_INBOUND_SECRET = SECRET;
    app = await createConfirmApp();
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await waitForSends().catch(() => undefined);
    await app?.close();
    if (previous.secret === undefined) delete process.env.MESSAGING_INBOUND_SECRET;
    else process.env.MESSAGING_INBOUND_SECRET = previous.secret;
  });

  beforeEach(async () => {
    std = await freshStandard(app);
  });

  /** A delivery whose link was texted (by the driver) to the main number, or to `recipient`. */
  async function texted(opts: { client?: 'C1' | 'C2'; recipient?: Record<string, unknown> } = {}) {
    const d = await deliverX1(app, std, { client: opts.client });
    await links().send(std.DR1, d.order.id, { channel: 'SMS', recipient: (opts.recipient ?? { kind: 'MAIN' }) as never }).expect(200);
    await waitForSends();
    return d;
  }

  it('MSG-026 the reply webhook: its secret, the live provider and the production guards', async () => {
    const body = { id: 'guard-1', from: SANA, text: '1' };
    // Without a configured secret, the route is as if it didn't exist.
    delete process.env.MESSAGING_INBOUND_SECRET;
    try {
      expect((await inbound(body).expect(404)).body.code).toBe('NOT_FOUND');
    } finally {
      process.env.MESSAGING_INBOUND_SECRET = SECRET;
    }
    // Only the live provider's path; never the mock on production.
    expect((await inbound(body, { 'X-Webhook-Secret': SECRET }, 'http').expect(404)).body.code).toBe('NOT_FOUND');
    process.env.APP_ENV = 'production';
    try {
      expect((await inbound(body).expect(404)).body.code).toBe('NOT_FOUND');
    } finally {
      if (previous.appEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = previous.appEnv;
    }
    // A missing or wrong secret: 401, nothing stored.
    const wrong: Array<Record<string, string>> = [{}, { 'X-Webhook-Secret': `${SECRET}x` }, { Authorization: 'Bearer nope' }];
    for (const headers of wrong) {
      expect((await inbound(body, headers).expect(401)).body.code).toBe('AUTH_TOKEN_INVALID');
    }
    expect(await db().inboundMessage.count()).toBe(0);
    // The secret in any of the three forms.
    await inbound({ id: 'bearer-1', from: SANA, text: 'ok' }, { Authorization: `Bearer ${SECRET}` }).expect(200);
    await inbound({ id: 'basic-1', from: SANA, text: 'ok' }, { Authorization: `Basic ${Buffer.from(`provider:${SECRET}`).toString('base64')}` }).expect(200);
    const form = await links()
      .inbound('mock', `MessageSid=form-1&From=${encodeURIComponent(SANA)}&Body=ok`, { 'X-Webhook-Secret': SECRET, 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '192.0.2.251' })
      .expect(200);
    expect(form.body).toEqual({ ok: true });
    expect(await db().inboundMessage.count()).toBe(3);
    // A body the reader can't use: 400; more than 20 fields: 400.
    expect((await inbound({ from: SANA, text: '1' }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    const wide = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`f${i}`, 'x']));
    expect((await inbound({ ...wide, id: 'w', from: SANA, text: '1' }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    // The webhook's own body limits (contacts §2.10.2): over 8 KB, or a form with more than 20 fields, is refused
    // by its parser before anything is read or stored (400, never the 100 KB app-wide parser).
    expect((await inbound({ id: 'big-1', from: SANA, text: `1 ${'x'.repeat(9 * 1024)}` }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    const manyFields = Array.from({ length: 21 }, (_, i) => `f${i}=x`).join('&');
    const formWide = await links()
      .inbound('mock', `${manyFields}&MessageSid=form-wide&From=${encodeURIComponent(SANA)}&Body=1`, {
        'X-Webhook-Secret': SECRET,
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Forwarded-For': '192.0.2.252',
      })
      .expect(400);
    expect(formWide.body.code).toBe('VALIDATION_FAILED');
    expect(await db().inboundMessage.count()).toBe(3);
    // 20 wrong secrets in 10 minutes from one IP: that IP gets 429 on this route, even with the right secret.
    const ip = `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
    for (let i = 0; i < 20; i++) await links().inbound('mock', body, { 'X-Webhook-Secret': 'wrong', 'X-Forwarded-For': ip }).expect(401);
    const blocked = await links().inbound('mock', { id: 'after-block', from: SANA, text: '1' }, { 'X-Webhook-Secret': SECRET, 'X-Forwarded-For': ip }).expect(429);
    expect(blocked.body.code).toBe('RATE_LIMITED');
    expect(blocked.headers['retry-after']).toMatch(/^\d+$/);
    expect(await db().inboundMessage.findFirst({ where: { providerMessageId: 'after-block' } })).toBeNull();
  });

  it('MSG-027 replies 1 to 4 are recorded like link answers, once', async () => {
    const cases: Array<[string, string, string | null]> = [
      ['1', 'YES', null],
      ['2 one cylinder missing', 'PARTLY', 'one cylinder missing'],
      ['3', 'NO', null],
      ['4', 'OTHER', null],
    ];
    for (const [text, answer, comment] of cases) {
      const d = await texted();
      const [main] = await recipientsOf(d.order.id);
      const money = await moneyOf(std.DA.id);
      const res = await reply(SANA, text).expect(200);
      expect(res.body).toEqual({ ok: true });
      // CNF-037 extended: a reply never moves money.
      expect(await moneyOf(std.DA.id)).toEqual(money);
      expect(await confirmationOf(d.order.id)).toMatchObject({ status: 'ANSWERED', response: answer, comment, answerSource: 'SMS_REPLY', answeredRecipientId: main.id });
      const [stored] = await repliesOf(d.order.id);
      expect(stored).toMatchObject({ outcome: 'RECORDED', parsedAnswer: answer, fromPhoneE164: SANA, recipientId: main.id, distributorId: std.DA.id, provider: 'mock', simulatedByUserId: null, body: text });
      const [audit] = await auditRows('confirmation.answer', d.order.id);
      expect(audit).toMatchObject({ actorKind: 'CUSTOMER', actorLabel: `sms:${d.order.shortCode}`, actorUserId: null, ip: null, userAgent: null });
      expect(audit.diff).toEqual({ response: answer, no: d.order.shortCode, source: 'SMS_REPLY', by: 'MAIN' });
      // "Not received" and "Other problem" open a customer problem, as on the page.
      expect((await casesOfKind('CUSTOMER_PROBLEM', d.order.id)).length).toBe(answer === 'NO' || answer === 'OTHER' ? 1 : 0);
      // The office's view lists the text; the shop's and the driver's don't.
      const office = await links().view(std.SA1, d.order.id).expect(200);
      expect(office.body.replies).toEqual([expect.objectContaining({ text, outcome: 'RECORDED', answer, simulated: false, fromPhoneE164: SANA })]);
      expect(office.body.answeredBy).toEqual({ kind: 'MAIN', name: 'Sana', phoneE164: SANA, source: 'SMS_REPLY' });
      expect((await links().view(std.DA, d.order.id).expect(200)).body.replies).toBeNull();
    }
    // The SMS company retries a delivery: processed once, answered as a replay.
    const d = await texted();
    const id = randomUUID();
    await reply(SANA, '3 nothing came', id).expect(200);
    const again = await reply(SANA, '3 nothing came', id).expect(200);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(await repliesOf(d.order.id)).toHaveLength(1);
    expect(await auditRows('confirmation.answer', d.order.id)).toHaveLength(1);
    expect(await casesOfKind('CUSTOMER_PROBLEM', d.order.id)).toHaveLength(1);
  });

  it('MSG-029 a reply goes to the newest text sent to that number; an order number overrides; a text from before b1208 never matches', async () => {
    const older = await texted();
    const newer = await texted();
    await reply(SANA, '1').expect(200);
    expect(await confirmationOf(newer.order.id)).toMatchObject({ status: 'ANSWERED', response: 'YES' });
    expect(await confirmationOf(older.order.id)).toMatchObject({ status: 'PENDING' });
    // Naming the older order sends the reply there.
    await reply(SANA, `${older.order.shortCode} 3 never came`).expect(200);
    expect(await confirmationOf(older.order.id)).toMatchObject({ status: 'ANSWERED', response: 'NO', comment: 'never came' });
    // A text sent before b1208 (no recipient: it never invited a reply) doesn't match.
    const legacy = await deliverX1(app, std, { client: 'C2' });
    await db().outboundMessage.create({
      data: {
        channel: 'SMS',
        provider: 'mock',
        toPhoneE164: '+923217654321',
        templateKey: 'sms.deliveryConfirm.v1',
        bodyRedacted: 'Ahmed Gas: Order AG-0003 delivered. Did you get it? Tap [link]',
        status: 'SKIPPED',
        errorCode: 'NOT_A_TEST_PHONE',
        idempotencyKey: `confirm:${legacy.order.id}:v1:sms`,
        confirmationId: legacy.confirmationId,
        tokenVersion: 1,
        orderId: legacy.order.id,
        distributorId: std.DA.id,
      },
    });
    await reply('+923217654321', '1').expect(200);
    const rows = await repliesOf();
    expect(rows[rows.length - 1]).toMatchObject({ outcome: 'NO_MATCH', confirmationId: null, recipientId: null, distributorId: null, parsedAnswer: 'YES' });
    expect(await confirmationOf(legacy.order.id)).toMatchObject({ status: 'PENDING' });
  });

  it('MSG-030 replies that can\'t be used are kept with their reason and change nothing', async () => {
    const outcomeOf = async (from: string, text: string) => {
      await reply(from, text).expect(200);
      const rows = await repliesOf();
      return rows[rows.length - 1];
    };
    // From a number we never texted, or not a mobile.
    expect(await outcomeOf('+923339998887', '1')).toMatchObject({ outcome: 'NO_MATCH', confirmationId: null, parsedAnswer: 'YES' });
    expect(await outcomeOf('8080', '1')).toMatchObject({ outcome: 'NO_MATCH', fromPhoneE164: null, fromRaw: '8080' });
    // Not one of the four answers: kept on the order for the office, nothing recorded.
    const d1 = await texted();
    expect(await outcomeOf(SANA, 'ok thanks')).toMatchObject({ outcome: 'NOT_UNDERSTOOD', confirmationId: d1.confirmationId, parsedAnswer: null });
    expect(await confirmationOf(d1.order.id)).toMatchObject({ status: 'PENDING' });
    // Answered already: the same answer, or another one.
    await reply(SANA, '1').expect(200);
    expect(await outcomeOf(SANA, '1')).toMatchObject({ outcome: 'SAME_ANSWER' });
    expect(await outcomeOf(SANA, '3')).toMatchObject({ outcome: 'ALREADY_ANSWERED', parsedAnswer: 'NO' });
    expect(await confirmationOf(d1.order.id)).toMatchObject({ response: 'YES' });
    // The link expired.
    const d2 = await texted();
    await ageLink(d2.order.id, new Date(Date.now() - 60_000));
    expect(await outcomeOf(SANA, '2')).toMatchObject({ outcome: 'CLOSED', confirmationId: d2.confirmationId });
    expect(await confirmationOf(d2.order.id)).toMatchObject({ status: 'PENDING', response: null });
    // A number that now belongs to a staff login.
    const d3 = await texted({ recipient: { kind: 'NEW', name: 'Helper', phone: '0335 4445556' } });
    await createUser({ role: UserRole.DRIVER, phone: '+923354445556', name: 'New driver' });
    expect(await outcomeOf('+923354445556', '1')).toMatchObject({ outcome: 'STAFF_NUMBER', confirmationId: d3.confirmationId });
    expect(await confirmationOf(d3.order.id)).toMatchObject({ status: 'PENDING' });
    // Text replies off, or confirmations off: stored with that reason.
    const d4 = await texted();
    await setSetting(app, 'confirmation.smsReplies.enabled', false);
    expect(await outcomeOf(SANA, '1')).toMatchObject({ outcome: 'REPLIES_OFF', confirmationId: d4.confirmationId });
    await setSetting(app, 'confirmation.smsReplies.enabled', true);
    await setSetting(app, 'confirmation.enabled', false);
    expect(await outcomeOf(SANA, '1')).toMatchObject({ outcome: 'CONFIRMATIONS_OFF' });
    await setSetting(app, 'confirmation.enabled', true);
    expect(await confirmationOf(d4.order.id)).toMatchObject({ status: 'PENDING', response: null });
    expect(await auditRows('confirmation.answer')).toHaveLength(1);
    // Texts that recorded nothing never answered anything on the page either.
    await pageCalls(app).get(await recipientToken((await recipientsOf(d4.order.id))[0].id, 'SMS')).expect(200);
  });

  it('MSG-031 a text reply and a link answer at the same moment record one answer, and one case at most', async () => {
    for (let round = 0; round < 4; round++) {
      const d = await texted();
      const [byText, byLink] = await Promise.all([reply(SANA, '3 nothing'), pageCalls(app).answer(d.token as string, 'NO', 'Nothing came')]);
      expect(byText.status).toBe(200);
      expect(byLink.status).toBe(303);
      const row = (await confirmationOf(d.order.id))!;
      expect(row).toMatchObject({ status: 'ANSWERED', response: 'NO' });
      expect(['SMS_REPLY', 'LINK']).toContain(row.answerSource);
      expect(await auditRows('confirmation.answer', d.order.id)).toHaveLength(1);
      expect(await casesOfKind('CUSTOMER_PROBLEM', d.order.id)).toHaveLength(1);
      const [stored] = await repliesOf(d.order.id);
      expect(stored.outcome).toBe(row.answerSource === 'SMS_REPLY' ? 'RECORDED' : 'SAME_ANSWER');
    }
  });

  it('MSG-034 logs never hold a sender number, a reply text, a link token or the secret', async () => {
    const captured: string[] = [];
    const methods = ['log', 'error', 'warn', 'debug', 'verbose'] as const;
    const spies = methods.map((method) =>
      jest.spyOn(Logger.prototype, method).mockImplementation(function (this: Logger, ...args: unknown[]) {
        captured.push(args.map((arg) => (arg instanceof Error ? `${arg.message} ${arg.stack}` : String(arg))).join(' '));
      }),
    );
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      captured.push(String(chunk));
      return true;
    }) as never);
    const d1 = await texted();
    const [main] = await recipientsOf(d1.order.id);
    try {
      await reply(SANA, '4 gas smell near the valve').expect(200);
      await reply('+923339998887', 'who is this?').expect(200);
      await inbound({ id: 'bad', from: SANA, text: '1' }, { 'X-Webhook-Secret': 'wrong-secret-value' }).expect(401);
      await links().simulateReply(std.SA1, { from: '0300 1234567', text: '2 private words' }).expect(200);
    } finally {
      for (const spy of spies) spy.mockRestore();
      stdout.mockRestore();
    }
    expect(captured.some((line) => /inbound [0-9a-f-]{36}: (RECORDED|NO_MATCH|ALREADY_ANSWERED)/.test(line))).toBe(true);
    const banned = [SANA, '3001234567', '+923339998887', '3339998887', 'gas smell', 'who is this', 'private words', SECRET, 'wrong-secret-value', await recipientToken(main.id, 'SMS'), await recipientToken(main.id, 'SHARE')];
    for (const line of captured) for (const word of banned) expect({ word, found: line.includes(word) }).toEqual({ word, found: false });
  });
});
