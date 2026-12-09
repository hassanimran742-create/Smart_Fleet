/**
 * CNF-054…058 (b1208 change 7, contacts §2.4; U-21): each person a link goes to gets their own two links (a
 * text-only SMS-class one and a SHARE-class one for WhatsApp); an answer records who answered and how; no answer of
 * any route ever carries an SMS-class token; links made before the change keep working; a new link re-makes every
 * person's links; an other person's answer is saved on them and shown as "confirmed by other person".
 */
import type { INestApplication } from '@nestjs/common';
import { authHeader } from '../../helpers/auth';
import { createConfirmation, customerLinks, recipientToken } from '../../helpers/customer-links';
import { getTestPrisma } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { http } from '../../helpers/http';
import { createOrder } from '../../helpers/runs';
import { scanCalls } from '../../helpers/scan-calls';
import type { StandardData } from '../../helpers/standard-data';
import {
  auditRows,
  BOOT_TIMEOUT_MS,
  CASE_TIMEOUT_MS,
  casesOfKind,
  confirmationOf,
  createConfirmApp,
  currentToken,
  deliverX1,
  freshStandard,
  pageCalls,
  recipientsOf,
  textOf,
  waitForSends,
} from '../../inc2/confirm/support';

jest.setTimeout(CASE_TIMEOUT_MS * 2);

describeDb('b1208 each recipient\'s own links, and who answered', () => {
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

  it("CNF-054 each recipient's text and WhatsApp links open the page and record who answered", async () => {
    const answerOn = async (recipient: { kind: string } & Record<string, unknown>, cls: 'SMS' | 'SHARE', answer = 'YES') => {
      const d = await deliverX1(app, std);
      await links().send(std.SA1, d.order.id, { channel: cls === 'SMS' ? 'SMS' : 'WHATSAPP', recipient: recipient as never }).expect(200);
      const row = (await recipientsOf(d.order.id)).pop()!;
      const token = await recipientToken(row.id, cls);
      expect(textOf((await page().get(token).expect(200)).text)).toContain('Did you get your delivery?');
      await page().answer(token, answer, answer === 'OTHER' ? 'Seal missing' : undefined).expect(303);
      return { d, row, confirmation: (await confirmationOf(d.order.id))! };
    };
    const mainSms = await answerOn({ kind: 'MAIN' }, 'SMS');
    expect(mainSms.confirmation).toMatchObject({ status: 'ANSWERED', answerSource: 'LINK_SMS', answeredRecipientId: mainSms.row.id });
    const mainShare = await answerOn({ kind: 'MAIN' }, 'SHARE');
    expect(mainShare.confirmation).toMatchObject({ answerSource: 'LINK_SHARED', answeredRecipientId: mainShare.row.id });
    await db().client.update({ where: { id: std.C1.id }, data: { secondPhone: '+923217777777' } });
    const second = await answerOn({ kind: 'SECOND' }, 'SMS', 'PARTLY');
    expect(second.confirmation).toMatchObject({ response: 'PARTLY', answerSource: 'LINK_SMS', answeredRecipientId: second.row.id });
    const other = await answerOn({ kind: 'NEW', name: 'Guard', phone: '0333 1112223' }, 'SHARE', 'OTHER');
    expect(other.confirmation).toMatchObject({ response: 'OTHER', comment: 'Seal missing', answerSource: 'LINK_SHARED', answeredRecipientId: other.row.id });
    // The audit says how and by whom (the kind), never a name or a number.
    const [audit] = await auditRows('confirmation.answer', other.d.order.id);
    expect(audit.diff).toEqual({ response: 'OTHER', no: other.d.order.shortCode, source: 'LINK_SHARED', by: 'OTHER' });
    expect(JSON.stringify(audit)).not.toContain('Guard');
    expect(JSON.stringify(audit)).not.toContain('3331112223');
    // The database refuses a recipient on an answer from the order's own link (delivery_confirmations_attribution_chk).
    await expect(
      db().$executeRawUnsafe(`UPDATE delivery_confirmations SET answer_source = 'LINK' WHERE id = '${mainSms.confirmation.id}'::uuid`),
    ).rejects.toThrow(/delivery_confirmations_attribution_chk/);
  });

  it('CNF-055 no answer of any route ever carries a text-only (SMS-class) link', async () => {
    const d1 = await deliverX1(app, std);
    await db().client.update({ where: { id: std.C1.id }, data: { secondPhone: '+923217777777' } });
    const answers: Array<{ name: string; body: unknown }> = [];
    const keep = (name: string, res: { body: unknown }) => answers.push({ name, body: res.body });
    const wa = await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }).expect(200);
    keep('driver whatsapp', wa);
    keep('driver text', await links().send(std.DR1, d1.order.id, { channel: 'SMS', recipient: { kind: 'SECOND' } }).expect(200));
    keep('office text', await links().send(std.SA1, d1.order.id, { channel: 'SMS', recipient: { kind: 'NEW', name: 'Ali', phone: '0301 2345678' } }).expect(200));
    keep('office whatsapp', await links().send(std.SA1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }).expect(200));
    keep('office copy', await links().send(std.SA1, d1.order.id, { channel: 'COPY' }).expect(200));
    keep('office share', await links().share(std.SA1, d1.order.id, 'WHATSAPP').expect(200));
    keep('pick', await links().pickRecipient(std.DR1, d1.order.id, { kind: 'MAIN' }).expect(200));
    keep('new link', await links().newLink(std.SA1, d1.order.id, { send: 'SMS' }).expect(200));
    await waitForSends();
    for (const [label, caller] of [['driver', std.DR1], ['shop', std.DA], ['office', std.SA1]] as const) {
      keep(`view (${label})`, await links().view(caller, d1.order.id).expect(200));
      keep(`order (${label})`, await http(app).get(`/api/v1/orders/${d1.order.id}`).set(authHeader(caller.actor)).expect(200));
    }
    keep('orders list', await http(app).get('/api/v1/orders').query({ tab: 'done' }).set(authHeader(std.DA.actor)).expect(200));
    keep('trip', await scanCalls(app).trip(std.DR1, d1.trip.id).expect(200));
    keep('stop', await scanCalls(app).stop(std.DR1, d1.trip.id, d1.stopId).expect(200));
    keep('home', await scanCalls(app).driverHome(std.DR1).expect(200));
    keep('no-answer', await links().noAnswer(std.DR1, d1.order.id).expect(200));

    // Every SMS-class token of every version this run made.
    const smsTokens: string[] = [];
    for (const recipient of await recipientsOf(d1.order.id)) {
      for (let version = 1; version <= recipient.tokenVersion; version++) smsTokens.push(await recipientToken(recipient.id, 'SMS', version));
    }
    expect(smsTokens.length).toBeGreaterThanOrEqual(6);
    for (const { name, body } of answers) {
      const text = JSON.stringify(body);
      for (const token of smsTokens) expect({ name, leaks: text.includes(token) }).toEqual({ name, leaks: false });
    }
    // The WhatsApp send carries the SHARE-class link of the person it went to.
    const [main] = await recipientsOf(d1.order.id);
    expect(wa.body.whatsappUrl).toContain(await recipientToken(main.id, 'SHARE', 1));
  });

  it('CNF-056 a link made before the change (no recipients) still answers, recorded as the order\'s own link', async () => {
    const order = await createOrder({ distributor: std.DA, client: std.C1, status: 'DELIVERED', lines: [{ cylinderTypeId: std.sizes.kg11_8, fullCount: 1 }] });
    const old = await createConfirmation({ order });
    await page().get(old.token).expect(200);
    await page().answer(old.token, 'NO', 'Nothing came').expect(303);
    expect(await confirmationOf(order.id)).toMatchObject({ status: 'ANSWERED', response: 'NO', answerSource: 'LINK', answeredRecipientId: null });
    const view = await links().view(std.SA1, order.id).expect(200);
    expect(view.body.answeredBy).toEqual({ kind: null, name: null, phoneE164: null, source: 'LINK' });
    const [problem] = await casesOfKind('CUSTOMER_PROBLEM', order.id);
    expect((problem.context as { answeredBy?: unknown }).answeredBy).toEqual({ kind: null, name: null, phoneE164: null, source: 'LINK' });
    expect(await recipientsOf(order.id)).toEqual([]);
  });

  it('CNF-057 a new link re-makes every recipient\'s links, the old ones stop, and text replies still match', async () => {
    const d1 = await deliverX1(app, std);
    await links().send(std.DR1, d1.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }).expect(200);
    await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'NEW', name: 'Neighbour', phone: '0301 2345678' } }).expect(200);
    const before = await recipientsOf(d1.order.id);
    const oldTokens = [];
    for (const recipient of before) oldTokens.push(await recipientToken(recipient.id, 'SMS', 1), await recipientToken(recipient.id, 'SHARE', 1));
    for (const token of oldTokens) await page().get(token).expect(200);

    await links().newLink(std.SA1, d1.order.id, {}).expect(200);
    const after = await recipientsOf(d1.order.id);
    expect(after.map((r) => r.tokenVersion)).toEqual([2, 2]);
    for (const [i, recipient] of after.entries()) {
      expect(recipient.smsTokenHash).not.toBe(before[i].smsTokenHash);
      expect(recipient.shareTokenHash).not.toBe(before[i].shareTokenHash);
    }
    for (const token of [...oldTokens, d1.token as string]) expect(textOf((await page().get(token).expect(404)).text)).toContain("We can't find this link");
    for (const recipient of after) await page().get(await recipientToken(recipient.id, 'SHARE', 2)).expect(200);
    await page().get(await currentToken(d1.order.id)).expect(200);
    // A text reply from the main number still matches the text sent with the old link (it matches by number).
    const reply = await links().simulateReply(std.SA1, { from: '0300 1234567', text: '1' }).expect(200);
    expect(reply.body).toMatchObject({ outcome: 'RECORDED', orderId: d1.order.id, answer: 'YES' });
    expect(await confirmationOf(d1.order.id)).toMatchObject({ answerSource: 'SMS_REPLY', answeredRecipientId: after[0].id });
  });

  it('CNF-058 another person\'s answer is saved on them and shown as "confirmed by other person"', async () => {
    const d1 = await deliverX1(app, std);
    await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'NEW', name: 'Ali', phone: '0301 2345678' } }).expect(200);
    const ali = (await recipientsOf(d1.order.id))[0];
    await page().answer(await recipientToken(ali.id, 'SHARE'), 'NO', 'Nothing came').expect(303);
    // Saved on the person.
    const contact = await db().clientContact.findUniqueOrThrow({ where: { id: ali.clientContactId as string } });
    expect(contact).toMatchObject({ lastAnswer: 'NO', lastAnswerOrderId: d1.order.id });
    expect(contact.lastAnsweredAt).toBeInstanceOf(Date);
    // The views and the order lists.
    const answeredBy = { kind: 'OTHER', name: 'Ali', phoneE164: '+923012345678', source: 'LINK_SHARED' };
    for (const caller of [std.DA, std.SA1, std.DR1]) expect((await links().view(caller, d1.order.id).expect(200)).body.answeredBy).toEqual(answeredBy);
    const listed = await http(app).get(`/api/v1/orders/${d1.order.id}`).set(authHeader(std.DA.actor)).expect(200);
    expect(listed.body.confirmation).toMatchObject({ response: 'NO', byOther: true, caseOpen: true });
    // The case the answer opened names the person (the problem lists read it from the context).
    const [problem] = await casesOfKind('CUSTOMER_PROBLEM', d1.order.id);
    expect(problem.context).toMatchObject({ answer: 'NO', comment: 'Nothing came', answeredBy });
    // The next order of the same customer offers that person, with what they answered.
    const d2 = await deliverX1(app, std);
    const options = (await links().view(std.DR1, d2.order.id).expect(200)).body.recipientOptions;
    expect(options.find((o: { kind: string }) => o.kind === 'OTHER')).toMatchObject({ name: 'Ali', lastAnswer: 'NO', phoneE164: '+923012345678' });
    // The customer's own answer is not "by other".
    await page().answer(d2.token as string, 'YES').expect(303);
    expect((await http(app).get(`/api/v1/orders/${d2.order.id}`).set(authHeader(std.DA.actor)).expect(200)).body.confirmation).toMatchObject({ byOther: false });
  });
});
