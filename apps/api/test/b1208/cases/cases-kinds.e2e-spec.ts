/**
 * b1208 (U-20, BUILD_SPEC §3.1 `CaseDto`): cases have kinds. CUSTOMER_PROBLEM (the customer's answer),
 * CUSTOMER_HAD_NONE (a visit finished with "Customer had none") and CUSTOMER_NO_ANSWER (a visit's step closed without
 * the customer's answer) are listed together for the office (`GET /alerts?type=CASES`) and the shop
 * (`GET /alerts/mine?type=CASES`), closed by the office with a note, and counted on the Today page. Older shop apps
 * (`/alerts/mine` without a type) and the older website (`?type=CUSTOMER_PROBLEM`) still see only customer answers;
 * the legacy alert routes never touch a case of any kind. Cases are seeded here with `seedCase`, with the contexts
 * the raising lanes write (S1's visit finish, S2's no-answer mark and answer writer).
 */
import { randomBytes } from 'crypto';
import type { INestApplication } from '@nestjs/common';
import { AlertStatus, OrderStatus } from '@prisma/client';
import { ERROR_MESSAGE_EN, type CaseDto } from '@smartfleet/shared-types';
import { createConfirmation } from '../../helpers/customer-links';
import { resetDb } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { seedCase } from '../../helpers/factories';
import { createOrder, type TestOrder } from '../../helpers/runs';
import { createStandardData } from '../../helpers/standard-data';
import { OrdersFixture } from '../../orders/support/fixture';
import { createOrdersTestApp, freshSettings } from '../../orders/support/orders-app';

jest.setTimeout(300_000);

const hash64 = () => randomBytes(32).toString('hex');

describeDb('b1208 cases: every kind', () => {
  let app: INestApplication;
  let f: OrdersFixture;

  beforeAll(async () => {
    app = await createOrdersTestApp();
  });

  beforeEach(async () => {
    await resetDb();
    freshSettings(app);
    f = new OrdersFixture(app, await createStandardData());
  });

  afterAll(async () => {
    await app?.close();
  });

  /** A delivered order of a shop's customer (no money: the cost isn't part of these cases). */
  async function delivered(client: 'C1' | 'C2' | 'C3' = 'C1'): Promise<TestOrder> {
    const { std } = f;
    const distributor = client === 'C3' ? std.DB : std.DA;
    return createOrder({ distributor, client: std[client], lines: [{ cylinderTypeId: std.sizes.kg11_8, fullCount: 3, expectedReturnCount: 3 }], status: OrderStatus.DELIVERED });
  }

  /** The case of each kind, as the lanes that raise them write it, opened at a fixed minute. */
  async function seed(kind: 'CUSTOMER_PROBLEM' | 'CUSTOMER_HAD_NONE' | 'CUSTOMER_NO_ANSWER', order: TestOrder, minute: number, extra: Record<string, unknown> = {}, status?: AlertStatus) {
    const { std } = f;
    const base = { orderId: order.id, orderShortCode: order.shortCode, distributorId: order.distributorId };
    const driver = { id: std.DR1.id, name: 'Kashif' };
    const context =
      kind === 'CUSTOMER_PROBLEM'
        ? { ...base, answer: 'NO', comment: 'Nothing came', ...extra }
        : kind === 'CUSTOMER_HAD_NONE'
          ? { ...base, tripId: '9b2f1c1e-0000-4000-8000-0000000000d1', stopId: '9b2f1c1e-0000-4000-8000-0000000000d2', expected: 3, taken: 1, driver, ...extra }
          : { ...base, source: 'DRIVER', driver, tripId: '9b2f1c1e-0000-4000-8000-0000000000d1', sends: { driver: 2, total: 2 }, lastSendAt: null, ...extra };
    const row = await seedCase(f.db, { kind, orderId: order.id, distributorId: order.distributorId, context, status });
    return f.db.alert.update({ where: { id: row.id }, data: { createdAt: new Date(Date.UTC(2026, 11, 8, 6, minute)) } });
  }

  const officeCases = (query: Record<string, string>) => f.as(f.std.SA1).get(`/alerts?${new URLSearchParams(query).toString()}`);
  const shopCases = (who: 'DA' | 'DB', type?: string) => f.as(f.std[who]).get(type ? `/alerts/mine?type=${type}` : '/alerts/mine');
  const ids = (body: { items: CaseDto[] }) => body.items.map((item) => item.id);

  it('CAS-014 "Customer had none" is listed for its shop and the office, with what came back', async () => {
    const { std } = f;
    const order = await delivered();
    const hadNone = await seed('CUSTOMER_HAD_NONE', order, 0);
    const expected: Partial<CaseDto> = {
      id: hadNone.id,
      status: 'OPEN',
      kind: 'CUSTOMER_HAD_NONE',
      order: { id: order.id, shortCode: order.shortCode },
      answer: null,
      comment: null,
      takeBack: { expected: 3, taken: 1, driverName: 'Kashif' },
      noAnswer: null,
      answeredBy: null,
      autoResolved: null,
      customerName: 'Sana',
      distributor: { id: std.DA.id, businessName: 'Ahmed Gas' },
      resolvedAt: null,
      resolvedBy: null,
      resolutionNote: null,
    };
    // The office: every kind, or that kind; the Inc 2 query never shows it.
    const all = await officeCases({ type: 'CASES' }).expect(200);
    expect(all.body).toEqual({ items: [{ ...expected, openedAt: '2026-12-08T06:00:00.000Z', allowedActions: ['RESOLVE'] }], nextCursor: null });
    expect(ids((await officeCases({ type: 'CUSTOMER_HAD_NONE' }).expect(200)).body)).toEqual([hadNone.id]);
    expect(ids((await officeCases({ type: 'CUSTOMER_PROBLEM' }).expect(200)).body)).toEqual([]);
    const legacy = await f.as(std.SA1).get('/alerts').expect(200);
    expect(Array.isArray(legacy.body) && legacy.body.some((alert: { id: string }) => alert.id === hadNone.id)).toBe(false);
    // The shop: with `type=CASES`, without any action; another shop never; an older app (no type) doesn't see it.
    const mine = await shopCases('DA', 'CASES').expect(200);
    expect(mine.body.items).toEqual([{ ...expected, openedAt: '2026-12-08T06:00:00.000Z', allowedActions: [] }]);
    expect((await shopCases('DA').expect(200)).body).toEqual({ items: [], nextCursor: null });
    expect((await shopCases('DB', 'CASES').expect(200)).body).toEqual({ items: [], nextCursor: null });
  });

  it('CAS-016 the office sorts a "Customer had none" problem with a note, once, audited; no money', async () => {
    const { std, db } = f;
    const order = await delivered();
    const hadNone = await seed('CUSTOMER_HAD_NONE', order, 0);
    const moneyBefore = { balance: await f.balance(), ledger: await db.ledgerEntry.count() };
    // Legacy alert routes never touch it.
    for (const path of ['acknowledge', 'resolve']) {
      expect((await f.as(std.SA1).patch(`/alerts/${hadNone.id}/${path}`).expect(404)).body.code).toBe('NOT_FOUND');
    }
    // The note: 5–300 characters.
    expect((await f.as(std.SA1).post(`/alerts/${hadNone.id}/resolve`).send({ note: 'Done' }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    // The shop and the driver can't close it.
    for (const who of [std.DA, std.DR1]) {
      expect((await f.as(who).post(`/alerts/${hadNone.id}/resolve`).send({ note: 'Sorted it myself' }).expect(403)).body.code).toBe('PERMISSION_DENIED');
    }
    const note = 'Called Sana: she had given the empty to a neighbour';
    const res = await f.as(std.SA1).post(`/alerts/${hadNone.id}/resolve`).send({ note }).expect(200);
    expect(res.body).toMatchObject({
      id: hadNone.id,
      kind: 'CUSTOMER_HAD_NONE',
      status: 'RESOLVED',
      resolvedBy: { id: std.SA1.id, name: 'Owner' },
      resolutionNote: note,
      takeBack: { expected: 3, taken: 1, driverName: 'Kashif' },
      allowedActions: [],
    });
    expect(await db.alert.findUniqueOrThrow({ where: { id: hadNone.id } })).toMatchObject({ status: 'RESOLVED', resolvedByUserId: std.SA1.id, resolutionNote: note });
    const audits = await f.audits('case.resolve', hadNone.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: std.SA1.id, resourceType: 'Alert', distributorId: std.DA.id, reason: note });
    expect(audits[0].diff).toEqual({ orderId: order.id, no: order.shortCode, kind: 'CUSTOMER_HAD_NONE' });
    // A repeat by the same user changes nothing; another office user is told who sorted it.
    const repeat = await f.as(std.SA1).post(`/alerts/${hadNone.id}/resolve`).send({ note }).expect(200);
    expect(repeat.headers['x-already-applied']).toBe('true');
    const other = await f.as(std.SA2).post(`/alerts/${hadNone.id}/resolve`).send({ note: 'Second try' }).expect(409);
    expect(other.body).toMatchObject({ code: 'CASE_ALREADY_RESOLVED', details: { by: 'Owner', currentStatus: 'RESOLVED' } });
    expect(await f.audits('case.resolve', hadNone.id)).toHaveLength(1);
    // Gone from the open lists, in the resolved one.
    expect((await shopCases('DA', 'CASES').expect(200)).body.items).toEqual([]);
    expect(ids((await officeCases({ type: 'CASES', status: 'RESOLVED' }).expect(200)).body)).toEqual([hadNone.id]);
    // No money: there is no money action on a case.
    expect({ balance: await f.balance(), ledger: await db.ledgerEntry.count() }).toEqual(moneyBefore);
    for (const path of ['refund', 'charge']) await f.as(std.SA1).post(`/alerts/${hadNone.id}/${path}`).send({ amountPaisa: '25000' }).expect(404);
  });

  it('CAS-020 the problem lists show every kind; old shop apps and the old query still see only customer answers', async () => {
    const { std } = f;
    const [o1, o2, o3, o4] = [await delivered(), await delivered(), await delivered('C2'), await delivered()];
    const problem = await seed('CUSTOMER_PROBLEM', o1, 1);
    const noAnswer = await seed('CUSTOMER_NO_ANSWER', o2, 2);
    const hadNone = await seed('CUSTOMER_HAD_NONE', o3, 3);
    const sorted = await seed('CUSTOMER_NO_ANSWER', o4, 0, {}, AlertStatus.RESOLVED);
    const bilal = await seed('CUSTOMER_HAD_NONE', await delivered('C3'), 4);

    // The office: oldest first, every kind; one kind; the resolved ones.
    const all = (await officeCases({ type: 'CASES' }).expect(200)).body as { items: CaseDto[] };
    expect(all.items.map((item) => [item.kind, item.id])).toEqual([
      ['CUSTOMER_PROBLEM', problem.id],
      ['CUSTOMER_NO_ANSWER', noAnswer.id],
      ['CUSTOMER_HAD_NONE', hadNone.id],
      ['CUSTOMER_HAD_NONE', bilal.id],
    ]);
    expect(all.items[0]).toMatchObject({ answer: 'NO', comment: 'Nothing came', takeBack: null, noAnswer: null, answeredBy: null, autoResolved: null });
    expect(all.items[1]).toMatchObject({ answer: null, comment: null, takeBack: null, noAnswer: { source: 'DRIVER', driverName: 'Kashif' }, answeredBy: null });
    expect(all.items[3]).toMatchObject({ customerName: 'Hina', distributor: { id: std.DB.id, businessName: 'Bilal Gas' } });
    expect(ids((await officeCases({ type: 'CUSTOMER_PROBLEM' }).expect(200)).body)).toEqual([problem.id]);
    expect(ids((await officeCases({ type: 'CUSTOMER_NO_ANSWER' }).expect(200)).body)).toEqual([noAnswer.id]);
    expect(ids((await officeCases({ type: 'CUSTOMER_NO_ANSWER', status: 'RESOLVED' }).expect(200)).body)).toEqual([sorted.id]);
    // Paging keeps the order across kinds.
    const page1 = (await officeCases({ type: 'CASES', limit: '3' }).expect(200)).body;
    const page2 = (await officeCases({ type: 'CASES', limit: '3', cursor: page1.nextCursor }).expect(200)).body;
    expect([...ids(page1), ...ids(page2)]).toEqual(ids(all));
    expect(page2.nextCursor).toBeNull();
    // A type that isn't a case list is the legacy alert array, which leaves out every kind; so do its counts.
    await f.db.alert.create({ data: { alertType: 'VAN_NOT_EMPTY', title: 'Van not empty', body: 'LEA-101' } });
    const legacy = (await f.as(std.SA1).get('/alerts').expect(200)).body as Array<{ alertType: string }>;
    expect(legacy.map((alert) => alert.alertType)).toEqual(['VAN_NOT_EMPTY']);
    expect(((await f.as(std.SA1).get('/alerts?type=VAN_NOT_EMPTY').expect(200)).body as unknown[]).length).toBe(1);
    expect((await f.as(std.SA1).get('/alerts/unread-count').expect(200)).body).toEqual({ count: 1 });
    expect((await officeCases({ type: 'CASES', status: 'LATER' }).expect(400)).body.code).toBe('VALIDATION_FAILED');

    // The shop: its own open cases; without a type (the 0.1.1 app) only the customer answers.
    expect(ids((await shopCases('DA').expect(200)).body)).toEqual([problem.id]);
    expect(ids((await shopCases('DA', 'CASES').expect(200)).body)).toEqual([problem.id, noAnswer.id, hadNone.id]);
    expect(ids((await shopCases('DA', 'CUSTOMER_NO_ANSWER').expect(200)).body)).toEqual([noAnswer.id]);
    expect(ids((await shopCases('DA', 'CUSTOMER_PROBLEM').expect(200)).body)).toEqual([problem.id]);
    expect(ids((await shopCases('DB', 'CASES').expect(200)).body)).toEqual([bilal.id]);
    for (const type of ['MAYBE', 'VAN_NOT_EMPTY']) {
      const refused = await shopCases('DA', type).expect(400);
      expect(refused.body.code).toBe('VALIDATION_FAILED');
      expect(refused.body.details.fields[0].path).toBe('type');
    }
    // Only the office lists every shop's.
    expect((await f.as(std.DA).get('/alerts?type=CASES').expect(403)).body.code).toBe('PERMISSION_DENIED');
    expect((await f.as(std.SA1).get('/alerts/mine?type=CASES').expect(403)).body.code).toBe('PERMISSION_DENIED');

    // Legacy acknowledge and resolve: 404 for every kind.
    for (const id of [problem.id, noAnswer.id, hadNone.id]) {
      for (const path of ['acknowledge', 'resolve']) expect((await f.as(std.SA1).patch(`/alerts/${id}/${path}`).expect(404)).body.code).toBe('NOT_FOUND');
    }
    // The office closes any kind with a note.
    for (const id of [problem.id, noAnswer.id]) {
      expect((await f.as(std.SA1).post(`/alerts/${id}/resolve`).send({ note: 'Called the customer' }).expect(200)).body.status).toBe('RESOLVED');
    }
    expect((await f.audits('case.resolve')).map((row) => (row.diff as { kind: string }).kind).sort()).toEqual(['CUSTOMER_NO_ANSWER', 'CUSTOMER_PROBLEM']);
  });

  it('CAS-021 an answer from another person names that person in the problem lists, with how it came', async () => {
    const { std, db } = f;
    const [o1, o2, o3] = [await delivered(), await delivered(), await delivered()];
    // A customer problem opened by an other person's "Not received" (S2's answer writer adds `answeredBy`).
    const ali = { kind: 'OTHER', name: 'Ali', phoneE164: '+923012345678', source: 'LINK_SHARED' };
    const problem = await seed('CUSTOMER_PROBLEM', o1, 1, { answeredBy: ali });
    // A no-answer case answered later by the same person ("Answered later: Not received · WhatsApp link").
    const noAnswer = await seed('CUSTOMER_NO_ANSWER', o2, 2);
    const answered = await createConfirmation({ order: o2, response: 'NO', comment: 'Nothing came' });
    const contact = await db.clientContact.create({ data: { clientId: std.C1.id, distributorId: std.DA.id, name: 'Ali', phoneE164: '+923012345678', addedByUserId: std.DR1.userId } });
    const recipient = await db.confirmationRecipient.create({
      data: {
        confirmationId: answered.id,
        distributorId: std.DA.id,
        kind: 'OTHER',
        clientContactId: contact.id,
        phoneE164: '+923012345678',
        name: 'Ali',
        tokenVersion: 1,
        smsTokenHash: hash64(),
        shareTokenHash: hash64(),
        createdByUserId: std.DR1.userId,
      },
    });
    await db.deliveryConfirmation.update({
      where: { id: answered.id },
      data: { answerSource: 'LINK_SHARED', answeredRecipientId: recipient.id, noAnswerAt: new Date(), noAnswerSource: 'DRIVER', noAnswerByUserId: std.DR1.userId },
    });
    // A no-answer case the customer answered later from her own number, by text reply ("Partly").
    const ownAnswer = await seed('CUSTOMER_NO_ANSWER', o3, 3);
    const own = await createConfirmation({ order: o3, response: 'PARTLY', comment: 'One missing' });
    const main = await db.confirmationRecipient.create({
      data: { confirmationId: own.id, distributorId: std.DA.id, kind: 'MAIN', phoneE164: '+923001234567', tokenVersion: 1, smsTokenHash: hash64(), shareTokenHash: hash64() },
    });
    await db.deliveryConfirmation.update({ where: { id: own.id }, data: { answerSource: 'SMS_REPLY', answeredRecipientId: main.id } });

    for (const body of [(await officeCases({ type: 'CASES' }).expect(200)).body, (await shopCases('DA', 'CASES').expect(200)).body] as Array<{ items: CaseDto[] }>) {
      const byId = new Map(body.items.map((item) => [item.id, item]));
      expect(byId.get(problem.id)).toMatchObject({ kind: 'CUSTOMER_PROBLEM', answer: 'NO', answeredBy: ali });
      expect(byId.get(noAnswer.id)).toMatchObject({
        kind: 'CUSTOMER_NO_ANSWER',
        status: 'OPEN',
        answer: 'NO',
        comment: null,
        answeredBy: { kind: 'OTHER', name: 'Ali', phoneE164: '+923012345678', source: 'LINK_SHARED' },
      });
      expect(byId.get(ownAnswer.id)).toMatchObject({
        answer: 'PARTLY',
        answeredBy: { kind: 'MAIN', name: 'Sana', phoneE164: '+923001234567', source: 'SMS_REPLY' },
      });
    }
    // A context written before b1208 (or with a broken attribution) names no one.
    const old = await seed('CUSTOMER_PROBLEM', await delivered(), 4, { answeredBy: { kind: 'NEIGHBOUR', source: 'LINK' } });
    const items = (await officeCases({ type: 'CUSTOMER_PROBLEM' }).expect(200)).body.items as CaseDto[];
    expect(items.find((item) => item.id === old.id)?.answeredBy).toBeNull();
  });

  it("CAS-007 (b1208) a no-answer problem the customer's All received closed: shown closed by her answer, and the office is told so", async () => {
    const { std } = f;
    const order = await delivered();
    const at = '2026-12-08T09:30:00.000Z';
    const closed = await seed('CUSTOMER_NO_ANSWER', order, 0, { autoResolved: { answer: 'YES', source: 'LINK_SMS', at } }, AlertStatus.RESOLVED);
    await f.db.alert.update({ where: { id: closed.id }, data: { resolvedAt: new Date(at), resolvedByUserId: null, resolutionNote: 'Closed by itself: the customer answered "All received".' } });
    const resolved = (await officeCases({ type: 'CASES', status: 'RESOLVED' }).expect(200)).body.items as CaseDto[];
    expect(resolved).toEqual([
      expect.objectContaining({ id: closed.id, kind: 'CUSTOMER_NO_ANSWER', status: 'RESOLVED', resolvedBy: null, autoResolved: { answer: 'YES', source: 'LINK_SMS', at }, allowedActions: [] }),
    ]);
    const late = await f.as(std.SA1).post(`/alerts/${closed.id}/resolve`).send({ note: 'Called the customer' }).expect(409);
    const by = "the customer's answer";
    expect(late.body).toMatchObject({
      code: 'CASE_ALREADY_RESOLVED',
      details: { by, currentStatus: 'RESOLVED' },
      message: ERROR_MESSAGE_EN.CASE_ALREADY_RESOLVED.replace('{{by}}', by),
    });
    // The customer's answer is named whenever no user closed it and `context.autoResolved` is set, whatever its
    // shape; closed without a user and without it, the office is named, as before b1208.
    const bare = await seed('CUSTOMER_NO_ANSWER', await delivered(), 1, { autoResolved: { answer: 'YES' } }, AlertStatus.RESOLVED);
    const plain = await seed('CUSTOMER_HAD_NONE', await delivered(), 2, {}, AlertStatus.RESOLVED);
    for (const [row, who] of [[bare, by], [plain, 'the office']] as const) {
      const refused = await f.as(std.SA1).post(`/alerts/${row.id}/resolve`).send({ note: 'Called the customer' }).expect(409);
      expect({ id: row.id, body: refused.body }).toMatchObject({ id: row.id, body: { code: 'CASE_ALREADY_RESOLVED', details: { by: who, currentStatus: 'RESOLVED' } } });
    }
    expect(await f.audits('case.resolve')).toEqual([]);
  });

  it('OFF-002 (b1208) GET /admin/summary counts the open problems of every kind', async () => {
    const { std } = f;
    expect((await f.as(std.SA1).get('/admin/summary').expect(200)).body.problems).toEqual({ open: 0, oldestOpenAt: null });
    const [o1, o2, o3, o4] = [await delivered(), await delivered(), await delivered(), await delivered('C3')];
    await seed('CUSTOMER_NO_ANSWER', o1, 5);
    await seed('CUSTOMER_HAD_NONE', o2, 7);
    await seed('CUSTOMER_PROBLEM', o3, 9);
    await seed('CUSTOMER_HAD_NONE', o4, 3, {}, AlertStatus.RESOLVED);
    await f.db.alert.create({ data: { alertType: 'VAN_NOT_EMPTY', title: 'Van not empty', body: 'LEA-101', createdAt: new Date('2026-12-01T00:00:00.000Z') } });
    expect((await f.as(std.SA1).get('/admin/summary').expect(200)).body.problems).toEqual({ open: 3, oldestOpenAt: '2026-12-08T06:05:00.000Z' });
  });
});
