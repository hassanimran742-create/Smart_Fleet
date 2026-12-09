/**
 * Review 23 (security): the Inc 2/3 route table, probed over HTTP. These pass on today's code; they back
 * the review's "no hole" lines for the routes they touch (the holes found are in the other review23 files).
 *
 * - Ahmed Gas (DA) names Bilal Gas's (DB's) order, customer, cylinder, refill, day-end sheet and case: 404
 *   (or the scan's own SCAN_WRONG_OWNER), and nothing of DB's changes.
 * - Imran (DR2) names Kashif's (DR1's) trip, stops and refill: 404, nothing moves; a driver never reads
 *   the customer link of an order, even on his own trip.
 * - Each role gets 403 on the other roles' routes (office, store, driver, day-end), before any record is read.
 *
 * b1208 (BUILD_SPEC §7.3 S4): the batch's new routes (§4.1) by owner and role. S4's own rows (a customer's other
 * people, a top-up's screenshot, the case kinds) always run; the rows of the routes S1, S2 and S3 build run
 * unless B1208_ALL_ROUTES=0 (on by default since G1). Two pre-existing rows change with S2 (U-24): `share` and `new-link`
 * become office-only (403 for every shop and driver), and the trip's driver reads his order's confirmation (with
 * no link in it); under the switch those rows expect the new answers.
 */
import { randomUUID } from 'crypto';
import type { INestApplication } from '@nestjs/common';
import { OrderStatus } from '@prisma/client';
import { createTestApp } from '../../helpers/app';
import { authHeader } from '../../helpers/auth';
import { createConfirmation } from '../../helpers/customer-links';
import { resetDb } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { binaryParser, http, type TestResponse } from '../../helpers/http';
import { createRefill } from '../../helpers/refills';
import { createOrder } from '../../helpers/runs';
import { FilesService } from '../../../src/modules/files/files.service';
import { buildWorld, X1, type World } from '../../inc2/scan/support/world';
import { seedCase, seedProofFile } from '../../helpers/factories';
import { seedTopup } from '../../money/money-fixtures';
import { businessDate } from '@smartfleet/shared-utils';

jest.setTimeout(180_000);

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
type Call = [method: Method, url: string, body?: unknown];

/** b1208: every lane's rows run by default since G1 merged S1–S4; B1208_ALL_ROUTES=0 gives the stage-1 view (S4's and the old ones). */
const ALL_ROUTES = process.env.B1208_ALL_ROUTES !== '0';
const itAllRoutes = ALL_ROUTES ? it : it.skip;

/** b1208 (U-24): `share` and `new-link` are office-only from S2 on: a shop or a driver gets 403 before any record is read. */
const OFFICE_ONLY_LINK: [number, string] = ALL_ROUTES ? [403, 'PERMISSION_DENIED'] : [404, 'NOT_FOUND'];

describeDb('review23 security: Inc 2/3 access sweep', () => {
  let app: INestApplication;
  let w: World;

  beforeAll(async () => {
    app = await createTestApp();
    const s3 = (app.get(FilesService) as unknown as { s3: { send: (command: unknown) => Promise<unknown> } }).s3;
    jest.spyOn(s3, 'send').mockImplementation(async () => ({}));
  }, 120_000);

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await resetDb();
    w = await buildWorld(app);
    await w.setting('confirmation.enabled', true);
  });

  async function call(who: { actor: Parameters<typeof authHeader>[0] }, [method, url, body]: Call): Promise<TestResponse> {
    const req = http(app)[method](`/api/v1${url}`).set(authHeader(who.actor));
    // b1208 (confirm §2.4): `send` requires an Idempotency-Key; without one it answers 400 before any record is read.
    if (url.endsWith('/confirmation/send')) req.set('Idempotency-Key', randomUUID());
    return body === undefined ? req : req.send(body as object);
  }

  async function expectAll(who: { actor: Parameters<typeof authHeader>[0] }, calls: Array<[Call, number, string | undefined]>): Promise<void> {
    for (const [c, status, code] of calls) {
      const res = await call(who, c);
      expect({ call: `${c[0].toUpperCase()} ${c[1]}`, status: res.status, code: res.body?.code }).toEqual({ call: `${c[0].toUpperCase()} ${c[1]}`, status, code });
    }
  }

  it('REV23-SEC-SWEEP Ahmed Gas gets 404 (or SCAN_WRONG_OWNER) on every Inc 2/3 route that names Bilal Gas\'s records', async () => {
    const bg1 = await w.bg(1);
    const dbOrder = await createOrder({ distributor: w.std.DB, client: w.std.C3, lines: [{ cylinderTypeId: w.std.sizes.kg11_8, fullCount: 1 }], status: OrderStatus.DELIVERED });
    await createConfirmation({ order: dbOrder });
    const dbRefill = await createRefill({ distributor: w.std.DB, cylinderTypeId: w.std.sizes.kg11_8, requestedCount: 1 });
    const today = businessDate(new Date(), { timezone: 'Asia/Karachi', cutoffLocalTime: '03:00' });
    const sheet = await http(app).get(`/api/v1/day-end/${today}/sheet.xlsx`).set(authHeader(w.std.DB.actor)).buffer(true).parse(binaryParser);
    expect(sheet.status).toBe(200);
    const dbDay = await w.db.dayClose.findFirstOrThrow({ where: { distributorId: w.std.DB.id } });
    const dbCase = await w.db.alert.create({
      data: {
        alertType: 'CUSTOMER_PROBLEM',
        severity: 'WARNING',
        title: 'Customer problem',
        body: 'x',
        resourceType: 'Order',
        resourceId: dbOrder.id,
        distributorId: w.std.DB.id,
        context: { orderId: dbOrder.id, orderShortCode: dbOrder.shortCode, distributorId: w.std.DB.id, answer: 'NO', comment: 'Bilal secret' },
      },
    });
    const before = {
      events: await w.db.cylinderEvent.count(),
      bg1: await w.db.cylinder.findUniqueOrThrow({ where: { id: bg1.id } }),
      refill: await w.db.fillingOrder.findUniqueOrThrow({ where: { id: dbRefill.id } }),
      client: await w.db.client.findUniqueOrThrow({ where: { id: w.std.C3.id } }),
      messages: await w.db.outboundMessage.count(),
    };

    // b1208 (S4): an "other person" saved on Hina and a top-up of Bilal's being checked.
    const hinaContact = await w.db.clientContact.create({
      data: { clientId: w.std.C3.id, distributorId: w.std.DB.id, name: 'Hina neighbour', phoneE164: '+923015550301', addedByUserId: w.std.DR2.userId },
    });
    const dbTopup = await seedTopup({ distributor: w.std.DB, amountPaisa: 50_000n, proof: false, db: w.db });
    const ownPicture = await seedProofFile(w.db, { userId: w.std.DA.userId, distributorId: w.std.DA.id });
    const dbHadNone = await seedCase(w.db, {
      kind: 'CUSTOMER_HAD_NONE',
      orderId: dbOrder.id,
      distributorId: w.std.DB.id,
      context: { orderId: dbOrder.id, orderShortCode: dbOrder.shortCode, distributorId: w.std.DB.id, expected: 2, taken: 0, driver: { id: w.std.DR2.id, name: 'Imran' } },
    });

    await expectAll(w.std.DA, [
      [['get', `/orders/${dbOrder.id}/confirmation`], 404, 'NOT_FOUND'],
      [['post', `/orders/${dbOrder.id}/confirmation/share`, { via: 'COPY' }], ...OFFICE_ONLY_LINK],
      [['post', `/orders/${dbOrder.id}/confirmation/new-link`, { send: 'SMS' }], ...OFFICE_ONLY_LINK],
      [['patch', `/clients/${w.std.C3.id}`, { notes: 'Taken over' }], 404, 'CLIENT_NOT_FOUND'],
      // b1208 (S4): Hina's other people and second number, and Bilal's top-up screenshot.
      [['patch', `/clients/${w.std.C3.id}`, { secondPhone: '0321 5550302' }], 404, 'CLIENT_NOT_FOUND'],
      [['get', `/clients/${w.std.C3.id}/contacts`], 404, 'CLIENT_NOT_FOUND'],
      [['delete', `/clients/${w.std.C3.id}/contacts/${hinaContact.id}`], 404, 'CLIENT_NOT_FOUND'],
      [['post', `/payments/${dbTopup.id}/proof`, { proofFileId: ownPicture.id }], 404, 'NOT_FOUND'],
      [['get', `/cylinders/${encodeURIComponent(bg1.qrCode)}/history`], 404, 'NOT_FOUND'],
      [['get', `/cylinders/${bg1.shortCode}/history`], 404, 'NOT_FOUND'],
      [['post', '/store/scans', { scanId: '7e000000-0000-4000-8000-000000000001', code: bg1.qrCode, entryMethod: 'QR' }], 409, 'SCAN_WRONG_OWNER'],
      [['post', '/store/scans', { scanId: '7e000000-0000-4000-8000-000000000002', code: bg1.shortCode, entryMethod: 'TYPED' }], 404, 'SCAN_CYLINDER_UNKNOWN'],
      [['get', `/filling-orders/${dbRefill.id}`], 404, 'NOT_FOUND'],
      [['patch', `/filling-orders/${dbRefill.id}/cancel`, { reason: 'Not mine at all' }], 404, 'NOT_FOUND'],
      [['get', `/files/${dbDay.sheetFileId}/url`], 404, 'FILE_NOT_FOUND'],
    ]);
    // Bilal's sheet uploaded by Ahmed Gas names nothing of Bilal's.
    const upload = await http(app)
      .post(`/api/v1/day-end/${today}/upload`)
      .set(authHeader(w.std.DA.actor))
      .attach('file', sheet.body as Buffer, { filename: 'bilal.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    expect({ status: upload.status, code: upload.body.code }).toEqual({ status: 422, code: 'DAY_SHEET_WRONG_DISTRIBUTOR' });
    expect(JSON.stringify(upload.body)).not.toContain('Bilal');
    // Ahmed Gas's own day and cases show nothing of Bilal's.
    const ownDay = await call(w.std.DA, ['get', `/day-end/${today}`]);
    expect(ownDay.body).toMatchObject({ status: 'OPEN', stage: 'NOT_STARTED', lastUpload: null });
    const mine = await call(w.std.DA, ['get', '/alerts/mine']);
    expect(mine.status).toBe(200);
    expect(mine.body.items).toEqual([]);
    expect(JSON.stringify(mine.body)).not.toContain(dbCase.id);
    // b1208: nor any case of another kind (U-20).
    const mineAll = await call(w.std.DA, ['get', '/alerts/mine?type=CASES']);
    expect({ status: mineAll.status, items: mineAll.body.items }).toEqual({ status: 200, items: [] });
    expect(JSON.stringify(mineAll.body)).not.toContain(dbHadNone.id);
    expect((await w.db.payment.findUniqueOrThrow({ where: { id: dbTopup.id } })).proofFileId).toBeNull();
    expect((await w.db.clientContact.findUniqueOrThrow({ where: { id: hinaContact.id } })).archivedAt).toBeNull();

    expect(await w.db.cylinderEvent.count()).toBe(before.events);
    expect(await w.db.cylinder.findUniqueOrThrow({ where: { id: bg1.id } })).toEqual(before.bg1);
    expect(await w.db.fillingOrder.findUniqueOrThrow({ where: { id: dbRefill.id } })).toEqual(before.refill);
    expect(await w.db.client.findUniqueOrThrow({ where: { id: w.std.C3.id } })).toEqual(before.client);
    expect(await w.db.outboundMessage.count()).toBe(before.messages);
  });

  it('REV23-SEC-SWEEP Imran gets 404 on Kashif\'s trip, stops and refill; no driver reads a customer link', async () => {
    const x1 = await w.placeOrder(X1);
    const t1 = await w.assign(x1, w.std.DR1);
    const stop = await t1.stopFor(x1.id);
    const refill = await createRefill({ distributor: w.std.DA, cylinderTypeId: w.std.sizes.kg11_8, requestedCount: 1, assignTo: { id: w.std.DR1.id, vehicleId: w.std.DR1.vehicleId } });
    await w.markState(7, 'EMPTY');
    const events = await w.db.cylinderEvent.count();

    await expectAll(w.std.DR2, [
      [['get', `/trips/${t1.id}`], 404, 'NOT_FOUND'],
      [['get', `/trips/${t1.id}/stops/${stop}`], 404, 'NOT_FOUND'],
      [['post', `/trips/${t1.id}/scans`, { scanId: '7e000000-0000-4000-8000-000000000011', stopId: t1.pickupStopId, action: 'LOAD', code: w.ag(1).qrCode, entryMethod: 'QR' }], 404, 'NOT_FOUND'],
      [['put', `/trips/${t1.id}/stops/${stop}/unlabelled-returns`, { items: [{ cylinderTypeId: w.std.sizes.kg11_8, state: 'EMPTY', count: 2 }] }], 404, 'NOT_FOUND'],
      [['post', `/trips/${t1.id}/stops/${t1.pickupStopId}/finish`, {}], 404, 'NOT_FOUND'],
      [['post', `/trips/${t1.id}/finish`, {}], 404, 'NOT_FOUND'],
      [['post', `/filling-orders/${refill.id}/scans`, { scanId: '7e000000-0000-4000-8000-000000000012', phase: 'PICKUP', code: w.ag(7).qrCode, entryMethod: 'QR' }], 404, 'NOT_FOUND'],
      [['post', `/filling-orders/${refill.id}/advance`, { to: 'EMPTIES_PICKED' }], 404, 'NOT_FOUND'],
      [['get', `/filling-orders/${refill.id}`], 404, 'NOT_FOUND'],
    ]);
    // Even on his own trip, a driver never reads the customer's link (§9.7). b1208 (U-24, S2): the trip's driver
    // reads his order's confirmation, without the link or the comment; `share` and `new-link` are the office's.
    await w.load(w.std.DR1, t1, [1, 2, 31]);
    await w.doneLoading(w.std.DR1, t1);
    await w.hand(w.std.DR1, t1, x1, [1, 2, 31]);
    expect((await w.finishVisit(w.std.DR1, t1, x1)).status).toBe(200);
    await expectAll(w.std.DR1, [
      [['get', `/orders/${x1.id}/confirmation`], ...(ALL_ROUTES ? ([200, undefined] as const) : ([404, 'NOT_FOUND'] as const))],
      [['post', `/orders/${x1.id}/confirmation/share`, { via: 'COPY' }], ...OFFICE_ONLY_LINK],
      [['post', `/orders/${x1.id}/confirmation/new-link`, {}], ...OFFICE_ONLY_LINK],
    ]);
    if (ALL_ROUTES) {
      const view = await call(w.std.DR1, ['get', `/orders/${x1.id}/confirmation`]);
      expect(view.body).toMatchObject({ orderId: x1.id, comment: null, sends: null, replies: null });
      expect(JSON.stringify(view.body)).not.toMatch(/\/c\/[0-9a-z]{26}/);
    }
    const detail = await call(w.std.DR1, ['get', `/orders/${x1.id}`]);
    expect(detail.status).toBe(200);
    expect(detail.body).not.toHaveProperty('confirmation');
    expect(JSON.stringify(detail.body)).not.toMatch(/\/c\/[0-9a-z]{26}/);
    // Imran's attempts moved nothing (the 3 loads and 3 hand-overs are Kashif's own).
    expect(await w.db.cylinderEvent.count()).toBe(events + 6);
  });

  it('REV23-SEC-SWEEP every role gets 403 on the other roles\' Inc 2/3 routes', async () => {
    const x1 = await w.placeOrder(X1);
    const t1 = await w.assign(x1, w.std.DR1);
    const refill = await createRefill({ distributor: w.std.DA, cylinderTypeId: w.std.sizes.kg11_8, requestedCount: 1 });
    const anyDay = '00000000-0000-4000-8000-000000000001';
    const denied = (calls: Call[]): Array<[Call, number, string]> => calls.map((c) => [c, 403, 'PERMISSION_DENIED']);
    // The shop on office and driver routes.
    await expectAll(w.std.DA, denied([
      ['post', `/orders/${x1.id}/manual-delivery`, { reason: 'Shop tries the office route', cylinders: [{ code: w.ag(1).qrCode }] }],
      ['post', `/alerts/${anyDay}/resolve`, { note: 'Shop tries to close' }],
      ['get', '/alerts?type=CUSTOMER_PROBLEM'],
      ['get', '/admin/day-end'],
      ['post', `/admin/day-end/${anyDay}/approve`, { version: 1 }],
      ['patch', `/filling-orders/${refill.id}/assign`, { driverId: w.std.DR1.id }],
      ['post', '/cylinders/bulk-register', { distributorId: w.std.DA.id, cylinderTypeId: w.std.sizes.kg11_8, quantity: 1 }],
      ['patch', `/drivers/${w.std.DR1.id}/vehicle`, { vehicleId: null }],
      ['post', `/trips/${t1.id}/scans`, { scanId: '7e000000-0000-4000-8000-000000000021', stopId: t1.pickupStopId, action: 'LOAD', code: w.ag(1).qrCode, entryMethod: 'QR' }],
      ['get', '/driver/home'],
      ['post', `/filling-orders/${refill.id}/scans`, { scanId: '7e000000-0000-4000-8000-000000000022', phase: 'PICKUP', code: w.ag(1).qrCode, entryMethod: 'QR' }],
    ]));
    // The office on the shop's and the driver's own routes (exact roles, no bypass).
    await expectAll(w.std.SA1, denied([
      ['post', '/store/scans', { scanId: '7e000000-0000-4000-8000-000000000031', code: w.ag(1).qrCode, entryMethod: 'QR' }],
      ['get', '/store/incoming'],
      ['get', '/store/stock'],
      ['patch', `/clients/${w.std.C1.id}`, { notes: 'Office edit' }],
      // b1208 (S4): the shop removes a saved person and adds its own top-up's screenshot.
      ['delete', `/clients/${w.std.C1.id}/contacts/${anyDay}`],
      ['post', `/payments/${anyDay}/proof`, { proofFileId: anyDay }],
      ['get', '/alerts/mine'],
      ['get', '/day-end'],
      ['patch', `/filling-orders/${refill.id}/cancel`, { reason: 'Office cancel' }],
      ['post', `/trips/${t1.id}/scans`, { scanId: '7e000000-0000-4000-8000-000000000032', stopId: t1.pickupStopId, action: 'LOAD', code: w.ag(1).qrCode, entryMethod: 'QR' }],
      ['post', `/trips/${t1.id}/finish`, {}],
      ['get', '/driver/home'],
    ]));
    // The driver on the shop's and the office's routes.
    await expectAll(w.std.DR1, denied([
      ['post', '/store/scans', { scanId: '7e000000-0000-4000-8000-000000000041', code: w.ag(1).qrCode, entryMethod: 'QR' }],
      ['get', '/store/stock'],
      // b1208 (S4): a customer's other people and second number, a top-up's screenshot, the shop's case lists.
      ['get', `/clients/${w.std.C1.id}/contacts`],
      ['delete', `/clients/${w.std.C1.id}/contacts/${anyDay}`],
      ['patch', `/clients/${w.std.C1.id}`, { secondPhone: '0321 5550303' }],
      ['post', `/payments/${anyDay}/proof`, { proofFileId: anyDay }],
      ['get', '/alerts/mine?type=CASES'],
      ['get', '/alerts?type=CASES'],
      ['get', `/cylinders/${w.ag(1).shortCode}/history`],
      ['post', `/orders/${x1.id}/manual-delivery`, { reason: 'Driver tries the office route', cylinders: [{ code: w.ag(1).qrCode }] }],
      ['get', '/admin/day-end'],
      ['get', '/day-end'],
      ['get', '/alerts/mine'],
    ]));
    expect(await w.db.cylinderEvent.count({ where: { eventType: { not: 'REGISTERED' } } })).toBe(0);
  });

  itAllRoutes('REV23-SEC-SWEEP (b1208) the routes S1, S2 and S3 build: Ahmed Gas never reaches Bilal Gas\'s records, Imran never Kashif\'s', async () => {
    // Ahmed Gas names Bilal's delivered order and cylinder.
    const bg1 = await w.bg(1);
    const dbOrder = await createOrder({ distributor: w.std.DB, client: w.std.C3, lines: [{ cylinderTypeId: w.std.sizes.kg11_8, fullCount: 1 }], status: OrderStatus.DELIVERED });
    await createConfirmation({ order: dbOrder });
    const before = { bg1: await w.db.cylinder.findUniqueOrThrow({ where: { id: bg1.id } }), recipients: await w.db.confirmationRecipient.count() };
    await expectAll(w.std.DA, [
      // The shop never sends, finishes or adds recipients (U-24): refused before the order is read.
      [['post', `/orders/${dbOrder.id}/confirmation/send`, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }], 403, 'PERMISSION_DENIED'],
      [['post', `/orders/${dbOrder.id}/confirmation/no-answer`, {}], 403, 'PERMISSION_DENIED'],
      [['post', `/orders/${dbOrder.id}/confirmation/recipients`, { kind: 'NEW', name: 'Ali', phone: '0301 2345678' }], 403, 'PERMISSION_DENIED'],
      // Bilal's cylinder reads like an unknown one (cylinders §5.2 (c)).
      [['patch', `/cylinders/${bg1.id}/stamps`, { makerId: w.std.makers.ALP.id, serial: '240399', testDate: '2025-12', tareKg: 13.5 }], 404, 'NOT_FOUND'],
    ]);
    expect(await w.db.cylinder.findUniqueOrThrow({ where: { id: bg1.id } })).toEqual(before.bg1);
    expect(await w.db.confirmationRecipient.count()).toBe(before.recipients);

    // Imran names Kashif's delivered order and his trip's visit (the customer link and the undo).
    const x1 = await w.placeOrder(X1);
    const t1 = await w.assign(x1, w.std.DR1);
    const stop = await t1.stopFor(x1.id);
    await w.load(w.std.DR1, t1, [1, 2, 31]);
    await w.doneLoading(w.std.DR1, t1);
    await w.hand(w.std.DR1, t1, x1, [1, 2, 31]);
    expect((await w.finishVisit(w.std.DR1, t1, x1)).status).toBe(200);
    const events = await w.db.cylinderEvent.count();
    const messages = await w.db.outboundMessage.count({ where: { orderId: x1.id } });
    await expectAll(w.std.DR2, [
      [['post', `/orders/${x1.id}/confirmation/send`, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }], 404, 'NOT_FOUND'],
      [['post', `/orders/${x1.id}/confirmation/no-answer`, {}], 404, 'NOT_FOUND'],
      [['post', `/orders/${x1.id}/confirmation/recipients`, { kind: 'MAIN' }], 404, 'NOT_FOUND'],
      [['get', `/orders/${x1.id}/confirmation`], 404, 'NOT_FOUND'],
      [['post', `/trips/${t1.id}/scans`, { scanId: '7e000000-0000-4000-8000-000000000051', stopId: stop, action: 'UNDO_HANDOVER', code: w.ag(1).qrCode, entryMethod: 'QR' }], 404, 'NOT_FOUND'],
    ]);
    expect(await w.db.cylinderEvent.count()).toBe(events);
    expect(await w.db.outboundMessage.count({ where: { orderId: x1.id } })).toBe(messages);
  });

  itAllRoutes('REV23-SEC-SWEEP (b1208) every role gets 403 on the other roles\' routes S1, S2 and S3 build', async () => {
    const x1 = await w.placeOrder(X1);
    const anyId = '00000000-0000-4000-8000-000000000061';
    const denied = (calls: Call[]): Array<[Call, number, string]> => calls.map((c) => [c, 403, 'PERMISSION_DENIED']);
    const officeOnly: Call[] = [
      ['post', '/admin/messaging/sms-replies/simulate', { from: '0300 1234567', text: '1' }],
      ['post', '/cylinder-makers', { name: 'Gamma Cylinders', shortName: 'GAM' }],
      ['patch', `/cylinder-makers/${w.std.makers.BET.id}`, { isActive: false }],
      ['get', `/admin/cylinders?distributorId=${w.std.DA.id}`],
    ];
    // The shop: the office's routes, and the customer-link routes it only watches (U-24).
    await expectAll(w.std.DA, denied([
      ...officeOnly,
      ['post', `/orders/${x1.id}/confirmation/send`, { channel: 'COPY' }],
      ['post', `/orders/${x1.id}/confirmation/no-answer`, {}],
      ['post', `/orders/${x1.id}/confirmation/recipients`, { kind: 'MAIN' }],
    ]));
    // The office: "Finish without answer" is the trip's driver's alone.
    await expectAll(w.std.SA1, denied([['post', `/orders/${x1.id}/confirmation/no-answer`, {}]]));
    // The driver: the office's routes and the shop's cylinder routes.
    await expectAll(w.std.DR1, denied([
      ...officeOnly,
      ['post', '/cylinders/register', { makerId: w.std.makers.ALP.id, cylinderTypeId: w.std.sizes.kg11_8, testDate: '2025-12', cylinders: [{ serial: '240398', tareKg: 13.5 }] }],
      ['patch', `/cylinders/${anyId}/stamps`, { makerId: w.std.makers.ALP.id, serial: '240398', testDate: '2025-12', tareKg: 13.5 }],
    ]));
    expect(await w.db.cylinderMaker.count({ where: { shortName: 'GAM' } })).toBe(0);
    expect((await w.db.cylinderMaker.findUniqueOrThrow({ where: { id: w.std.makers.BET.id } })).isActive).toBe(true);
    expect(await w.db.inboundMessage.count()).toBe(0);
  });
});
