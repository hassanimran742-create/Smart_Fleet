/**
 * b1208 review fixes on the customer's OK (fx-server), turned from the skeptics' probes (zz-rv1-srv5, zz-rv2-sec2-sec4,
 * zz-rv5-own6), with their wrong outcomes flipped:
 *
 * - RV-SRV-5 = RV-OWN-6 = RV-SEC-2 (owner rules 4 and 7): a recipient's kind follows the customer's CURRENT numbers.
 *   An answer is credited by the numbers at answer time (main → MAIN, second → SECOND, anything else → another
 *   person); a send gives an existing row the kind it resolves to now (id and tokens kept). Each change writes
 *   `confirmation.recipient_kind`. So only the customer's own "All received" closes a no-answer problem by itself,
 *   and an answer from a number that is no longer hers reads "Confirmed by other person". (contacts.md §2.4.2 step 5,
 *   "the first kind wins", is replaced by this rule.)
 * - RV-SEC-4: the trip's driver gets the picker (the customer's numbers and saved people) only while he may send.
 * - RV-OWN-4 (server part): the driver's trip rows (`StopConfirmDto.byOther`) say "another person" as the order lists do.
 */
import { randomUUID } from 'crypto';
import type { INestApplication } from '@nestjs/common';
import { authHeader } from '../../helpers/auth';
import { customerLinks, recipientToken } from '../../helpers/customer-links';
import { getTestPrisma } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { http } from '../../helpers/http';
import { scanCalls } from '../../helpers/scan-calls';
import type { StandardData } from '../../helpers/standard-data';
import {
  auditRows,
  BOOT_TIMEOUT_MS,
  CASE_TIMEOUT_MS,
  casesOfKind,
  confirmationOf,
  createConfirmApp,
  deliverOnOneTrip,
  deliverX1,
  freshStandard,
  messagesOf,
  pageCalls,
  recipientsOf,
  waitForSends,
  type X1Delivery,
} from '../../inc2/confirm/support';

jest.setTimeout(CASE_TIMEOUT_MS * 2);

const OLD_MAIN = '+923001234567'; // C1 Sana's main number in the standard data
const NEW_NUMBER = '0345 7778899';
const NEW_E164 = '+923457778899';

describeDb('b1208 review: recipient kinds follow the current numbers; the picker; byOther on the trip rows', () => {
  let app: INestApplication;
  let std: StandardData;
  const db = () => getTestPrisma();
  const links = () => customerLinks(app);
  const page = () => pageCalls(app);
  const patchClient = (body: Record<string, unknown>) => http(app).patch(`/api/v1/clients/${std.C1.id}`).set(authHeader(std.DA.actor)).send(body).expect(200);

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

  /** The order's `confirmation` summary as the shop's list and detail read it, and the driver's trip row of the visit. */
  async function labels(d: X1Delivery) {
    const order = (await http(app).get(`/api/v1/orders/${d.order.id}`).set(authHeader(std.DA.actor)).expect(200)).body.confirmation;
    const trip = (await scanCalls(app).trip(std.DR1, d.trip.id).expect(200)).body;
    const stop = trip.stops.find((s: { id: string }) => s.id === d.stopId);
    return { order, stop: stop.confirm };
  }

  /** The `confirmation.recipient_kind` rows of an order: what changed, never a name or a number. */
  async function kindChanges(orderId: string) {
    const rows = await auditRows('confirmation.recipient_kind', orderId);
    for (const row of rows) {
      const text = JSON.stringify(row.diff);
      for (const secret of ['Sana', 'Ali', '+923', '0300', '0301', '0345']) expect({ secret, leaked: text.includes(secret) }).toEqual({ secret, leaked: false });
    }
    return rows.map((row) => ({ actorKind: row.actorKind, actorUserId: row.actorUserId, diff: row.diff }));
  }

  it('CNF-060 RV-SRV-5 (b) a number first sent to as "someone else" then saved as her main number answers as the customer: the send re-kinds it, a retry replays, her "All received" closes the problem', async () => {
    const d = await deliverX1(app, std);
    await links().noAnswer(std.DR1, d.order.id).expect(200);
    // At the door she gives a new number; the driver sends to it as "Someone else" (saved as an other person).
    const driverKey = randomUUID();
    const driverSend = { channel: 'SMS', recipient: { kind: 'NEW', name: 'Sana new', phone: NEW_NUMBER } } as const;
    await links().send(std.DR1, d.order.id, driverSend, driverKey).expect(200);
    const [first] = await recipientsOf(d.order.id);
    expect([first.kind, first.phoneE164, first.name]).toEqual(['OTHER', NEW_E164, 'Sana new']);
    // The shop saves it as her main number; the office sends to the main number: the same row, now MAIN.
    await patchClient({ phone: NEW_NUMBER });
    const key = randomUUID();
    await links().send(std.SA1, d.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }, key).expect(200);
    const rows = await recipientsOf(d.order.id);
    expect(rows.map((r) => ({ id: r.id, phone: r.phoneE164, kind: r.kind, name: r.name, contact: r.clientContactId }))).toEqual([
      { id: first.id, phone: NEW_E164, kind: 'MAIN', name: null, contact: null },
    ]);
    // Its tokens are kept: the link the driver's text carried still opens.
    expect([rows[0].smsTokenHash, rows[0].shareTokenHash]).toEqual([first.smsTokenHash, first.shareTokenHash]);
    expect(await kindChanges(d.order.id)).toEqual([
      { actorKind: 'USER', actorUserId: std.SA1.id, diff: { no: d.order.shortCode, recipientId: first.id, from: 'OTHER', to: 'MAIN', at: 'SEND' } },
    ]);
    // A network retry of that same send (same key) is a replay, not a conflict.
    const retry = await links().send(std.SA1, d.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }, key).expect(200);
    expect(retry.headers['idempotent-replay']).toBe('true');
    // So is a retry of the driver's first send ("Someone else" with that number): nothing more is written or counted.
    const driverRetry = await links().send(std.DR1, d.order.id, driverSend, driverKey).expect(200);
    expect(driverRetry.headers['idempotent-replay']).toBe('true');
    expect((await recipientsOf(d.order.id)).length).toBe(1);
    expect((await messagesOf(d.order.id)).map((m) => m.sentByRole)).toEqual(['DRIVER', 'SUPER_ADMIN']);

    // She answers "All received" on the driver's text link: the customer's own, so the problem closes by itself.
    await page().answer(await recipientToken(first.id, 'SMS'), 'YES').expect(303);
    expect((await casesOfKind('CUSTOMER_NO_ANSWER', d.order.id)).map((c) => c.status)).toEqual(['RESOLVED']);
    const view = (await links().view(std.SA1, d.order.id).expect(200)).body;
    expect(view.answeredBy).toEqual({ kind: 'MAIN', name: 'Sana', phoneE164: NEW_E164, source: 'LINK_SMS' });
    const [answer] = await auditRows('confirmation.answer', d.order.id);
    expect(answer.diff).toMatchObject({ response: 'YES', source: 'LINK_SMS', by: 'MAIN' });
    const shown = await labels(d);
    expect(shown.order).toMatchObject({ response: 'YES', byOther: false });
    expect(shown.stop).toMatchObject({ status: 'ANSWERED', response: 'YES', byOther: false });
  });

  it('CNF-060 RV-SRV-5 (a) = RV-SEC-2 (a) after the shop corrects her main number, a text reply "1" from the old number counts as another person: the problem stays open', async () => {
    const d = await deliverX1(app, std);
    await links().noAnswer(std.DR1, d.order.id).expect(200);
    // A text to the main number on file (0300 1234567, in fact a stranger's).
    await links().send(std.DR1, d.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }).expect(200);
    await waitForSends();
    // She calls the shop; the shop fixes her main number; the office sends to the right one.
    await patchClient({ phone: NEW_NUMBER });
    await links().send(std.SA1, d.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }).expect(200);
    const before = await recipientsOf(d.order.id);
    expect(before.map((r) => [r.kind, r.phoneE164])).toEqual([
      ['MAIN', OLD_MAIN],
      ['MAIN', NEW_E164],
    ]);
    // The stranger replies "1": recorded, but credited as another person (the number is no longer hers).
    const reply = await links().simulateReply(std.SA1, { from: '0300 1234567', text: '1' }).expect(200);
    expect(reply.body).toMatchObject({ outcome: 'RECORDED', orderId: d.order.id, answer: 'YES' });
    expect((await casesOfKind('CUSTOMER_NO_ANSWER', d.order.id)).map((c) => [c.status, c.resolvedByUserId])).toEqual([['OPEN', null]]);
    const view = (await links().view(std.SA1, d.order.id).expect(200)).body;
    expect(view.answeredBy).toEqual({ kind: 'OTHER', name: null, phoneE164: OLD_MAIN, source: 'SMS_REPLY' });
    expect(view.caseOpen).toBe(true);
    const [answer] = await auditRows('confirmation.answer', d.order.id);
    expect(answer.diff).toMatchObject({ response: 'YES', source: 'SMS_REPLY', by: 'OTHER' });
    const old = (await recipientsOf(d.order.id)).find((r) => r.phoneE164 === OLD_MAIN)!;
    // (A played test reply is the office user's, as its answer row is.)
    expect(await kindChanges(d.order.id)).toEqual([
      { actorKind: 'USER', actorUserId: std.SA1.id, diff: { no: d.order.shortCode, recipientId: old.id, from: 'MAIN', to: 'OTHER', at: 'ANSWER' } },
    ]);
    // The number is kept as an archived person, named by nobody: never listed for the shop, never in the picker.
    const person = await db().clientContact.findUniqueOrThrow({ where: { id: old.clientContactId as string } });
    expect(person).toMatchObject({ phoneE164: OLD_MAIN, addedByUserId: null, lastUsedAt: null, lastAnswer: 'YES' });
    expect(person.archivedAt).toBeInstanceOf(Date);
    expect((await http(app).get(`/api/v1/clients/${std.C1.id}/contacts`).set(authHeader(std.DA.actor)).expect(200)).body).toEqual([]);
    const shown = await labels(d);
    expect(shown.order).toMatchObject({ response: 'YES', byOther: true, caseOpen: true });
    expect(shown.stop).toMatchObject({ status: 'ANSWERED', response: 'YES', byOther: true, caseOpen: true });
    // First answer wins, as before: her own "Not received" is refused; the office sorts the open problem.
    const fixed = (await recipientsOf(d.order.id)).find((r) => r.phoneE164 === NEW_E164)!;
    expect((await page().answer(await recipientToken(fixed.id, 'SMS'), 'NO', 'Nothing came')).status).toBe(409);

    // Typed later as "Someone else" on her next order: the driver saves that person now (a new person, not one
    // "saved again"), under the name he types.
    const next = await deliverX1(app, std);
    const picked = (await links().pickRecipient(std.DR1, next.order.id, { kind: 'NEW', name: 'Bilal', phone: '0300 1234567' }).expect(200)).body;
    expect(picked).toMatchObject({ kind: 'OTHER', name: 'Bilal', contactId: person.id, phoneE164: OLD_MAIN });
    expect(await db().clientContact.findUniqueOrThrow({ where: { id: person.id } })).toMatchObject({ name: 'Bilal', addedByUserId: std.DR1.userId, archivedAt: null });
    const added = await auditRows('client.contact_add', std.C1.id);
    expect(added.map((row) => row.diff)).toEqual([expect.objectContaining({ contact: 'Bilal', revived: false, orderId: next.order.id })]);
  });

  it('CNF-060 RV-OWN-6 A a number sent to as "Someone else: Ali", then saved as her second number, answers as her second number and closes the problem', async () => {
    const d = await deliverX1(app, std);
    await links().send(std.DR1, d.order.id, { channel: 'WHATSAPP', recipient: { kind: 'NEW', name: 'Ali', phone: '0301 2222222' } }).expect(200);
    await links().noAnswer(std.DR1, d.order.id).expect(200);
    const [ali] = await recipientsOf(d.order.id);
    expect([ali.kind, ali.name]).toEqual(['OTHER', 'Ali']);
    const contactId = ali.clientContactId as string;
    // Next day the shop saves that number as Sana's second number; the office resends to "Second number".
    expect((await patchClient({ secondPhone: '0301 2222222' })).body.secondPhone).toBe('+923012222222');
    await links().send(std.SA1, d.order.id, { channel: 'WHATSAPP', recipient: { kind: 'SECOND' } }).expect(200);
    const rows = await recipientsOf(d.order.id);
    expect(rows.map((r) => [r.id, r.kind, r.phoneE164, r.name, r.clientContactId])).toEqual([[ali.id, 'SECOND', '+923012222222', null, null]]);
    // Sana answers "All received" on the link the office's send carried: her own number, so it closes by itself.
    await page().answer(await recipientToken(rows[0].id, 'SHARE'), 'YES').expect(303);
    const answered = (await links().view(std.DA, d.order.id).expect(200)).body;
    expect(answered.answeredBy).toEqual({ kind: 'SECOND', name: null, phoneE164: '+923012222222', source: 'LINK_SHARED' });
    expect((await casesOfKind('CUSTOMER_NO_ANSWER', d.order.id)).map((c) => c.status)).toEqual(['RESOLVED']);
    expect(await confirmationOf(d.order.id)).toMatchObject({ status: 'ANSWERED', response: 'YES', answerSource: 'LINK_SHARED' });
    // Not saved as Ali's answer: it was hers.
    expect((await db().clientContact.findUniqueOrThrow({ where: { id: contactId } })).lastAnswer).toBeNull();
    expect((await kindChanges(d.order.id)).map((row) => row.diff)).toEqual([{ no: d.order.shortCode, recipientId: ali.id, from: 'OTHER', to: 'SECOND', at: 'SEND' }]);
    expect((await labels(d)).stop).toMatchObject({ byOther: false });
  });

  it('CNF-060 RV-OWN-6 B a main number the shop corrected away answers as another person: "All received" on its old link leaves the problem open', async () => {
    const d = await deliverX1(app, std);
    await links().send(std.DR1, d.order.id, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }).expect(200);
    await links().noAnswer(std.DR1, d.order.id).expect(200);
    const [old] = await recipientsOf(d.order.id);
    expect([old.kind, old.phoneE164]).toEqual(['MAIN', OLD_MAIN]);
    // The shop corrects Sana's main number.
    expect((await patchClient({ phone: '0300 9999999' })).body.phone).toBe('+923009999999');
    // Whoever holds the old number's link answers "All received".
    await page().answer(await recipientToken(old.id, 'SHARE'), 'YES').expect(303);
    const answered = (await links().view(std.SA1, d.order.id).expect(200)).body;
    expect(answered.answeredBy).toEqual({ kind: 'OTHER', name: null, phoneE164: OLD_MAIN, source: 'LINK_SHARED' });
    expect((await casesOfKind('CUSTOMER_NO_ANSWER', d.order.id)).map((c) => c.status)).toEqual(['OPEN']);
    // The office's problem row reads the same "another person".
    const problems = (await http(app).get('/api/v1/alerts').query({ type: 'CUSTOMER_NO_ANSWER', status: 'OPEN' }).set(authHeader(std.SA1.actor)).expect(200)).body;
    const row = (problems.items as Array<{ order: { id: string }; answeredBy?: unknown }>).find((item) => item.order.id === d.order.id);
    expect(row?.answeredBy).toEqual({ kind: 'OTHER', name: null, phoneE164: OLD_MAIN, source: 'LINK_SHARED' });
    const shown = await labels(d);
    expect(shown.order).toMatchObject({ byOther: true });
    expect(shown.stop).toMatchObject({ byOther: true, response: 'YES' });
  });

  it('CNF-060 RV-SEC-2 (b) after the fix, the old number sent to as "Someone else" is another person everywhere: the pick, the row and its answer; the problem stays open', async () => {
    const d = await deliverX1(app, std);
    await links().send(std.DR1, d.order.id, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }).expect(200);
    await links().noAnswer(std.DR1, d.order.id).expect(200);
    await patchClient({ phone: '+923007654321' });

    const picked = (await links().pickRecipient(std.DR1, d.order.id, { kind: 'NEW', name: 'Old number', phone: '0300 1234567' }).expect(200)).body;
    expect(picked).toMatchObject({ kind: 'OTHER', name: 'Old number', phoneE164: OLD_MAIN });
    // What the phone is told is what the server keeps.
    const oldRow = (await recipientsOf(d.order.id)).find((r) => r.phoneE164 === OLD_MAIN)!;
    expect([oldRow.kind, oldRow.name, oldRow.clientContactId]).toEqual(['OTHER', 'Old number', picked.contactId]);
    expect((await kindChanges(d.order.id)).map((row) => [row.actorUserId, row.diff])).toEqual([
      [std.DR1.userId, { no: d.order.shortCode, recipientId: oldRow.id, from: 'MAIN', to: 'OTHER', at: 'SEND' }],
    ]);

    await links().send(std.DR1, d.order.id, { channel: 'WHATSAPP', recipient: { kind: 'OTHER', contactId: picked.contactId } }).expect(200);
    await page().answer(await recipientToken(oldRow.id, 'SHARE'), 'YES').expect(303);
    const view = (await links().view(std.SA1, d.order.id).expect(200)).body;
    expect(view.answeredBy).toEqual({ kind: 'OTHER', name: 'Old number', phoneE164: OLD_MAIN, source: 'LINK_SHARED' });
    expect((await casesOfKind('CUSTOMER_NO_ANSWER', d.order.id)).map((c) => c.status)).toEqual(['OPEN']);
    expect((await db().clientContact.findUniqueOrThrow({ where: { id: picked.contactId } })).lastAnswer).toBe('YES');
    // The answer itself changed nothing more: the row already was another person.
    expect(await kindChanges(d.order.id)).toHaveLength(1);
  });

  it("CNF-063 RV-SEC-4 the trip's driver gets the picker only while he may send: not after his trip, his last send or the answer", async () => {
    const { trip, deliveries } = await deliverOnOneTrip(app, std, { orders: 1 });
    const [d] = deliveries;
    // While his trip is open he may send: the picker is his.
    const during = (await links().view(std.DR1, d.order.id).expect(200)).body;
    expect(during.allowedActions).toContain('SEND');
    expect(during.recipientOptions.map((o: { kind: string }) => o.kind)).toEqual(['MAIN']);
    expect(during.defaultRecipientKey).toBe('MAIN');

    await scanCalls(app).finishTrip(std.DR1, trip.id).expect(200);
    // Later, someone else adds a second number and a saved person on the customer.
    await db().client.update({ where: { id: std.C1.id }, data: { secondPhone: '+923217777777' } });
    await links().pickRecipient(std.SA1, d.order.id, { kind: 'NEW', name: 'Guard Aslam', phone: '0333 1112223' }).expect(200);

    const after = (await links().view(std.DR1, d.order.id).expect(200)).body;
    expect(after.allowedActions).toEqual([]);
    expect({ options: after.recipientOptions, defaultKey: after.defaultRecipientKey }).toEqual({ options: [], defaultKey: null });
    expect(JSON.stringify(after)).not.toContain('Guard Aslam');
    expect(JSON.stringify(after)).not.toContain('923331112223');
    // The office still gets the whole picker; the shop never does.
    const office = (await links().view(std.SA1, d.order.id).expect(200)).body;
    expect(office.recipientOptions.map((o: { kind: string; name: string | null }) => [o.kind, o.name])).toEqual([
      ['MAIN', 'Sana'],
      ['SECOND', null],
      ['OTHER', 'Guard Aslam'],
    ]);
    expect((await links().view(std.DA, d.order.id).expect(200)).body).toMatchObject({ recipientOptions: [], defaultRecipientKey: null });
  });

  it('CNF-063 RV-SEC-4 an open trip, but no sends left or the customer answered: no picker for the driver', async () => {
    const used = await deliverX1(app, std);
    for (let i = 0; i < 5; i++) await links().send(std.DR1, used.order.id, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }).expect(200);
    const spent = (await links().view(std.DR1, used.order.id).expect(200)).body;
    expect(spent.allowedActions).not.toContain('SEND');
    expect(spent.driverSends).toEqual({ used: 5, limit: 5 });
    expect([spent.recipientOptions, spent.defaultRecipientKey]).toEqual([[], null]);

    const answered = await deliverX1(app, std);
    await page().answer(answered.token as string, 'YES').expect(303);
    const done = (await links().view(std.DR1, answered.order.id).expect(200)).body;
    expect(done).toMatchObject({ status: 'ANSWERED', allowedActions: [], recipientOptions: [], defaultRecipientKey: null });
  });

  it("CNF-062 RV-OWN-4 the driver's trip rows carry byOther like the order lists: another person's answer, and the customer's own", async () => {
    const other = await deliverX1(app, std);
    await links().send(std.DR1, other.order.id, { channel: 'WHATSAPP', recipient: { kind: 'NEW', name: 'Neighbour', phone: '0301 2345678' } }).expect(200);
    const [neighbour] = await recipientsOf(other.order.id);
    await page().answer(await recipientToken(neighbour.id, 'SHARE'), 'YES').expect(303);
    const byOther = await labels(other);
    expect(byOther.order).toMatchObject({ response: 'YES', byOther: true });
    expect(byOther.stop).toEqual({ status: 'ANSWERED', response: 'YES', noAnswer: false, caseOpen: false, sendsUsed: 1, sendsLimit: 5, byOther: true });
    // The stop detail and the finish answer of a repeat say the same.
    const detail = (await scanCalls(app).stop(std.DR1, other.trip.id, other.stopId).expect(200)).body;
    expect(detail.stop.confirm).toEqual(byOther.stop);

    const own = await deliverX1(app, std);
    await page().answer(own.token as string, 'YES').expect(303);
    const byCustomer = await labels(own);
    expect(byCustomer.order).toMatchObject({ response: 'YES', byOther: false });
    expect(byCustomer.stop).toMatchObject({ response: 'YES', byOther: false });
    // Not answered yet: false.
    const waiting = await deliverX1(app, std);
    expect((await labels(waiting)).stop).toMatchObject({ status: 'PENDING', byOther: false });
  });
});
