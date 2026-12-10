/**
 * Review (robustness and operations): fuzz every Increment 1 body, query and path id with wrong types,
 * huge numbers, unicode, empty strings, NUL characters and nulls. Nothing a client sends may produce a
 * 5xx: bad input is a 4xx with the §2.1 envelope (API_CONTRACT §2.2).
 *
 * This suite records every 5xx and prints them, then fails if there are any. The targeted suites next to
 * it confirm each class of failure on its own.
 *
 * b1208 (BUILD_SPEC §7.3 S4): the batch's new routes (§4.1) and the changed bodies are fuzzed too. S4's own
 * (a top-up's screenshot, a customer's second number and other people, the case lists and resolve) run in the
 * main test; the routes S1, S2 and S3 build run in their own test, unless B1208_ALL_ROUTES=0 (on by default since G1).
 */
import type { INestApplication } from '@nestjs/common';
import { NEW_DRIVER_APP, NEW_SHOP_APP } from '../../helpers/app-headers';
import { createTestApp } from '../../helpers/app';
import {
  addDeliveryStop,
  authHeader,
  createConfirmation,
  createDriver,
  createOrder,
  createStandardData,
  createTrip,
  createUser,
  describeDb,
  getTestPrisma,
  seedCase,
  seedProofFile,
  x1OrderBody,
  type StandardData,
  type TestActor,
} from '../../helpers';
import { http } from '../../helpers/http';
import { setCompanyAccount, setSetting } from '../../money/money-fixtures';
import { OrderStatus, TripStatus, UserRole } from '@prisma/client';

/** b1208: rows of routes another server lane builds (S1, S2, S3); on by default since G1 merged S1–S4 (B1208_ALL_ROUTES=0 skips them). */
const itAllRoutes = process.env.B1208_ALL_ROUTES === '0' ? it.skip : it;

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface Spec {
  name: string;
  method: Method;
  path: string;
  actor: TestActor | null;
  body?: Record<string, unknown>;
  query?: Record<string, string>;
  idempotent?: boolean;
  /** Extra headers (the new app's on a route the 0.1.0 JS can't use, so the body is still fuzzed). */
  headers?: Record<string, string>;
}

interface Failure {
  spec: string;
  variant: string;
  status: number;
  code: string | undefined;
}

const LONG = 'x'.repeat(5000);
/** Values put in place of one field at a time. */
const FUZZ: Array<[string, unknown]> = [
  ['null', null],
  ['true', true],
  ['zero', 0],
  ['minus one', -1],
  ['half', 0.5],
  ['huge', 1e308],
  ['unsafe int', 9007199254740993],
  ['empty', ''],
  ['blank', '   '],
  ['NUL', '\u0000'],
  ['text with NUL', 'ab\u0000cd'],
  ['emoji', '😀🚚'.repeat(10)],
  ['rtl', '‮اردو متن'],
  ['long', LONG],
  ['digit string 20', '99999999999999999999'],
  ['exp string', '1e3'],
  ['array', []],
  ['array of one', ['a']],
  ['object', {}],
  ['object nested', { a: { b: 1 } }],
  ['year zero', '0000-01-01T00:00:00Z'],
  ['far future', '9999-12-31T23:59:59Z'],
  ['bad date', '2026-02-30'],
  ['sql', "' OR 1=1 --"],
];

/** Whole-body replacements. */
const BODIES: Array<[string, unknown]> = [
  ['no body', undefined],
  ['array body', []],
  ['array of objects', [{}]],
  ['deep nesting', JSON.parse('['.repeat(2000) + ']'.repeat(2000))],
];

/** Path ids on routes that take one. */
const IDS: Array<[string, string]> = [
  ['not a uuid', 'not-a-uuid'],
  ['nil uuid', '00000000-0000-0000-0000-000000000000'],
  ['NUL', '%00'],
  ['long', 'a'.repeat(300)],
  ['unicode', encodeURIComponent('😀')],
];

/** A route taking a path id: each of {@link IDS} is put in its place. */
interface IdRoute {
  name: string;
  method: Method;
  path: (id: string) => string;
  actor: TestActor;
  body?: unknown;
  idempotent?: boolean;
}

/** Query values put in place of one key at a time. */
const QUERY_FUZZ: Array<[string, string]> = [
  ['empty', ''],
  ['NUL', '\u0000'],
  ['long', LONG],
  ['negative', '-1'],
  ['huge', '1e309'],
  ['word', 'abc'],
  ['emoji', '😀'],
  ['cursor junk', 'WyJ4Il0'],
  ['cursor old date', Buffer.from(JSON.stringify(['-271821-04-20T00:00:00.000Z', '00000000-0000-4000-8000-000000000000'])).toString('base64url')],
  ['cursor year 0', Buffer.from(JSON.stringify(['0000-01-01T00:00:00.000Z', '00000000-0000-4000-8000-000000000000'])).toString('base64url')],
  ['date year 0', '0000-01-01T00:00:00Z'],
  ['date far', '9999-12-31'],
];

function setPath(body: Record<string, unknown>, path: string[], value: unknown): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
  let node: Record<string, unknown> = copy;
  for (let i = 0; i < path.length - 1; i++) {
    node = node[path[i]] as Record<string, unknown>;
  }
  node[path[path.length - 1]] = value;
  return copy;
}

function fieldPaths(body: Record<string, unknown>, prefix: string[] = []): string[][] {
  const out: string[][] = [];
  for (const [key, value] of Object.entries(body)) {
    const path = [...prefix, key];
    out.push(path);
    if (value && typeof value === 'object' && !Array.isArray(value)) out.push(...fieldPaths(value as Record<string, unknown>, path));
    if (Array.isArray(value) && value[0] && typeof value[0] === 'object') {
      out.push(...fieldPaths(value[0] as Record<string, unknown>, [...path, '0']));
    }
  }
  return out;
}

let keyCounter = 0;
function freshKey(): string {
  keyCounter += 1;
  return `cccccccc-cccc-4ccc-8ccc-${String(keyCounter).padStart(12, '0')}`;
}

describeDb('review robustness: fuzzing Inc 1 inputs never gives a 5xx', () => {
  let app: INestApplication;
  let std: StandardData;
  const failures: Failure[] = [];
  let sent = 0;

  async function send(spec: Spec, variant: string, body: unknown, query?: Record<string, string>, path?: string): Promise<void> {
    const api = http(app);
    let req = api[spec.method](`/api/v1${path ?? spec.path}`);
    if (spec.actor) req = req.set(authHeader(spec.actor));
    if (spec.idempotent) req = req.set('Idempotency-Key', freshKey());
    if (spec.headers) req = req.set(spec.headers);
    if (query ?? spec.query) req = req.query(query ?? spec.query ?? {});
    if (body !== undefined) req = req.send(body);
    const res = await req;
    sent += 1;
    if (res.status >= 500) failures.push({ spec: spec.name, variant, status: res.status, code: res.body?.code });
  }

  beforeAll(async () => {
    app = await createTestApp();
    std = await createStandardData({ cylinders: true });
    await setCompanyAccount(app);
  }, 120_000);

  afterAll(async () => {
    await app.close();
  });

  /** Fuzzes each spec's body (one field at a time, then whole bodies), the lists' queries and the routes' path ids. */
  async function fuzzAll(specs: Spec[], lists: Spec[], idRoutes: IdRoute[]): Promise<void> {
    for (const spec of specs) {
      if (spec.body) {
        for (const path of fieldPaths(spec.body)) {
          for (const [label, value] of FUZZ) {
            await send(spec, `${path.join('.')}=${label}`, setPath(spec.body, path, value));
          }
        }
      }
      for (const [label, body] of BODIES) await send(spec, label, body);
    }
    for (const spec of lists) {
      const keys = [...Object.keys(spec.query ?? {}), 'cursor', 'limit'];
      for (const keyName of new Set(keys)) {
        for (const [label, value] of QUERY_FUZZ) {
          await send(spec, `?${keyName}=${label}`, undefined, { ...(spec.query ?? {}), [keyName]: value });
        }
        // An array and an object where a single value is expected (qs extended parsing).
        await send(spec, `?${keyName}[]`, undefined, { ...(spec.query ?? {}), [`${keyName}[]`]: 'a' });
        await send(spec, `?${keyName}[x]`, undefined, { ...(spec.query ?? {}), [`${keyName}[x]`]: 'a' });
      }
    }
    for (const route of idRoutes) {
      for (const [label, id] of IDS) {
        await send({ name: route.name, method: route.method, path: '', actor: route.actor, idempotent: route.idempotent }, `:id=${label}`, route.body, undefined, route.path(id));
      }
    }
  }

  /** Prints the 5xx answers recorded since `from`, and fails when there are any. */
  function expectNoFailures(from: number): void {
    const found = failures.slice(from);
    const summary = new Map<string, Failure[]>();
    for (const f of found) summary.set(f.spec, [...(summary.get(f.spec) ?? []), f]);
    const lines = [...summary.entries()].map(([spec, list]) => `${spec}: ${list.length} x 5xx, e.g. ${list.slice(0, 6).map((f) => f.variant).join(' | ')}`);
    // eslint-disable-next-line no-console
    console.log(`[fuzz] ${sent} requests, ${found.length} answered 5xx\n${lines.join('\n')}`);
    expect(found).toEqual([]);
  }

  it('records no 5xx for any fuzzed body, query or id', async () => {
    const db = getTestPrisma();
    const SA = std.SA1.actor;
    const DA = std.DA.actor;
    const DR = std.DR1.actor;

    // Resources the routes act on.
    const order = await http(app).post('/api/v1/orders').set(authHeader(DA)).set('Idempotency-Key', freshKey()).send(x1OrderBody(std));
    expect(order.status).toBe(201);
    const orderId = order.body.id as string;
    // b1208 (change 9): sent with its screenshot, so a valid approve body keeps its old answer.
    const screenshot = await seedProofFile(db, { userId: std.DA.userId, distributorId: std.DA.id });
    const topup = await http(app)
      .post('/api/v1/payments/topup-requests')
      .set(authHeader(DA))
      .set('Idempotency-Key', freshKey())
      .send({ amountPaisa: 100000, payerName: 'Ahmed', payerChannel: 'BANK_APP', proofFileId: screenshot.id });
    expect(topup.status).toBe(201);
    const paymentId = topup.body.id as string;
    // b1208: a second screenshot to change it to, an other person on Sana, and one case of each kind.
    const changeTo = await seedProofFile(db, { userId: std.DA.userId, distributorId: std.DA.id });
    const contact = await db.clientContact.create({
      data: { clientId: std.C1.id, distributorId: std.DA.id, name: 'Sana neighbour', phoneE164: '+923015550201', addedByUserId: std.DR1.userId },
    });
    const caseIds: string[] = [];
    for (const kind of ['CUSTOMER_PROBLEM', 'CUSTOMER_HAD_NONE', 'CUSTOMER_NO_ANSWER'] as const) {
      const row = await seedCase(db, { kind, orderId, distributorId: std.DA.id, context: { orderId, orderShortCode: order.body.shortCode, distributorId: std.DA.id } });
      caseIds.push(row.id);
    }
    const petrol = await db.expenseType.findFirstOrThrow({ where: { code: 'PETROL' } });
    const expense = await http(app)
      .post('/api/v1/expenses')
      .set(authHeader(SA))
      .set('Idempotency-Key', freshKey())
      .send({ expenseDate: '2026-10-01', amountPaisa: 50000, typeId: petrol.id, description: 'Fuel' });
    expect(expense.status).toBe(201);
    const expenseId = expense.body.id as string;
    // Throwaway targets for office actions that would otherwise sign the standard people out.
    const spareDriver = await createDriver({ zone: std.zones.North });
    const spareUser = await createUser({ role: UserRole.DRIVER });
    const store = await db.store.findFirstOrThrow({ where: { id: std.DA.homeStoreId } });

    const specs: Spec[] = [
      // Public and auth
      { name: 'POST /auth/login', method: 'post', path: '/auth/login', actor: null, body: { phone: '03211234567', password: 'secret123' } },
      { name: 'POST /auth/refresh', method: 'post', path: '/auth/refresh', actor: null, body: { refreshToken: 'x'.repeat(40) } },
      { name: 'POST /auth/change-password', method: 'post', path: '/auth/change-password', actor: DR, headers: NEW_DRIVER_APP, body: { currentPassword: 'a', newPassword: 'abcdefgh1' } },
      // Distributor
      { name: 'POST /clients', method: 'post', path: '/clients', actor: DA, idempotent: true, body: { name: 'Zara', phone: '0300 5550001', address: { label: 'Home', lat: 31.53, lng: 74.23 }, area: 'Gulberg', notes: 'n', secondPhone: '0321 5550202' } },
      // b1208: a customer's second number (S4).
      { name: 'PATCH /clients/:id', method: 'patch', path: `/clients/${std.C2.id}`, actor: DA, body: { name: 'Usman', phone: '0321 7654321', notes: 'n', secondPhone: '0321 5550203' } },
      { name: 'POST /clients/:id/addresses', method: 'post', path: `/clients/${std.C1.id}/addresses`, actor: DA, body: { label: 'Shop', lat: 31.53, lng: 74.23 } },
      { name: 'POST /orders/quote', method: 'post', path: '/orders/quote', actor: DA, body: x1OrderBody(std) },
      { name: 'POST /orders', method: 'post', path: '/orders', actor: DA, idempotent: true, body: { ...x1OrderBody(std), quotedTotalPaisa: '25000', scheduledWindowStart: '2026-10-23T10:00:00Z', scheduledWindowEnd: '2026-10-23T12:00:00Z', note: 'ring' } },
      { name: 'POST /orders (pin)', method: 'post', path: '/orders', actor: DA, idempotent: true, body: { clientId: std.C1.id, deliveryLocation: { lat: 31.53, lng: 74.23 }, deliveryLabel: 'Gate', lines: [{ cylinderTypeId: std.sizes.kg11_8, fullCount: 1, expectedReturnCount: 1 }] } },
      { name: 'POST /orders/:id/cancel (shop)', method: 'post', path: `/orders/${orderId}/cancel`, actor: DA, idempotent: true, body: { reasonCode: 'WRONG_ORDER', note: 'oops', confirmRefundPaisa: '0' } },
      { name: 'POST /payments/topup-requests', method: 'post', path: '/payments/topup-requests', actor: DA, idempotent: true, body: { amountPaisa: 100000, payerName: 'Ahmed', payerChannel: 'BANK_APP', transactionId: 'TX-1', proofFileId: '00000000-0000-4000-8000-000000000000' } },
      { name: 'POST /payments/topup', method: 'post', path: '/payments/topup', actor: DA, body: { amountPaisa: 100000, provider: 'BANK_MANUAL' } },
      { name: 'POST /payments/:id/bank-proof', method: 'post', path: `/payments/${paymentId}/bank-proof`, actor: DA, body: { proofUrl: 'uploads/2026-10-22/x.jpg' } },
      // b1208: the shop adds or changes a top-up's screenshot (S4).
      { name: 'POST /payments/:id/proof', method: 'post', path: `/payments/${paymentId}/proof`, actor: DA, idempotent: true, body: { proofFileId: changeTo.id } },
      { name: 'POST /filling-orders', method: 'post', path: '/filling-orders', actor: DA, headers: NEW_SHOP_APP, body: { fillingStationId: '00000000-0000-4000-8000-000000000000', cylinderTypeId: std.sizes.kg11_8, requestedCount: 2 } },
      { name: 'PATCH /users/me', method: 'patch', path: '/users/me', actor: DA, body: { name: 'Ahmed', email: 'a@b.pk' } },
      // Driver
      { name: 'PATCH /orders/:id/status (driver)', method: 'patch', path: `/orders/${orderId}/status`, actor: DR, body: { status: 'DELIVERED', reason: 'r', reasonCode: 'OTHER' } },
      { name: 'POST /orders/:id/fail (driver)', method: 'post', path: `/orders/${orderId}/fail`, actor: DR, body: { reasonCode: 'OTHER', note: 'not home', lat: 31.5, lng: 74.2 } },
      { name: 'POST /custody/scan', method: 'post', path: '/custody/scan', actor: DR, body: { qrCode: 'AG-C0001-QR', eventType: 'SCAN_OUT', tripId: '00000000-0000-4000-8000-000000000000', orderId, lat: 31.5, lng: 74.2 } },
      { name: 'PATCH /drivers/:id/location', method: 'patch', path: `/drivers/${std.DR1.id}/location`, actor: DR, body: { lat: 31.5, lng: 74.2 } },
      { name: 'PATCH /drivers/:id/online', method: 'patch', path: `/drivers/${std.DR1.id}/online`, actor: DR, body: { isOnline: true } },
      { name: 'PATCH /drivers/:id/profile (self)', method: 'patch', path: `/drivers/${std.DR1.id}/profile`, actor: DR, body: { name: 'Kashif', profilePictureUrl: 'https://x/y.jpg' } },
      // Office
      { name: 'POST /distributors', method: 'post', path: '/distributors', actor: SA, idempotent: true, body: { phone: '0333 5550002', name: 'Noor', businessName: 'Noor Gas', code: 'NG', cnic: '35202-7654321-3', email: 'n@g.pk', store: { name: 'Noor store', address: 'Main road', lat: 31.52, lng: 74.22 } } },
      { name: 'PATCH /distributors/:id', method: 'patch', path: `/distributors/${std.DB.id}`, actor: SA, body: { businessName: 'Bilal Gas', name: 'Bilal', email: 'b@g.pk' } },
      { name: 'PATCH /distributors/:id/store', method: 'patch', path: `/distributors/${std.DB.id}/store`, actor: SA, body: { name: 'Store', address: 'Road', lat: 31.52, lng: 74.28 } },
      { name: 'PATCH /distributors/:id/code', method: 'patch', path: `/distributors/${std.DB.id}/code`, actor: SA, body: { code: 'BG' } },
      { name: 'PUT /pricing/prices', method: 'put', path: `/pricing/prices/${std.DA.id}/${std.zones.East.id}`, actor: SA, body: { basePaisa: 10000, note: 'n' } },
      { name: 'DELETE /pricing/prices', method: 'delete', path: `/pricing/prices/${std.DB.id}/${std.zones.East.id}`, actor: SA, body: { reason: 'not served' } },
      { name: 'POST /orders/:id/assign-driver', method: 'post', path: `/orders/${orderId}/assign-driver`, actor: SA, body: { driverId: spareDriver.id, reason: 'r' } },
      { name: 'POST /orders/:id/manual-delivery', method: 'post', path: `/orders/${orderId}/manual-delivery`, actor: SA, body: { reason: 'forgotten in scan' } },
      { name: 'POST /orders/:id/cancel (office)', method: 'post', path: `/orders/${orderId}/cancel`, actor: SA, body: { reasonCode: 'OTHER', note: 'office note' } },
      { name: 'POST /orders/:id/fail (office)', method: 'post', path: `/orders/${orderId}/fail`, actor: SA, body: { reasonCode: 'OTHER', note: 'office note' } },
      { name: 'PATCH /orders/:id/status (office)', method: 'patch', path: `/orders/${orderId}/status`, actor: SA, body: { status: 'CONFIRMED' } },
      { name: 'POST /payments/:id/approve', method: 'post', path: `/payments/${paymentId}/approve`, actor: SA, body: { bankReference: 'FT-1', bankAmountPaisa: 1000, bankTime: '2026-10-01T10:00:00Z' } },
      { name: 'POST /payments/:id/reject', method: 'post', path: `/payments/${paymentId}/reject`, actor: SA, body: { reasonCode: 'OTHER', note: 'n' } },
      { name: 'POST /payments/:id/verify', method: 'post', path: `/payments/${paymentId}/verify`, actor: SA, body: { approve: true } },
      { name: 'POST wallet corrections', method: 'post', path: `/admin/distributors/${std.DB.id}/wallet/corrections`, actor: SA, idempotent: true, body: { direction: 'ADD', amountPaisa: 10000, reasonCode: 'OTHER', note: 'a test correction', relatedPaymentId: paymentId, relatedOrderId: orderId } },
      { name: 'PATCH /settings/:key', method: 'patch', path: '/settings/wallet.lowBalancePaisa', actor: SA, body: { value: 100000, reason: 'review' } },
      { name: 'POST /expense-types', method: 'post', path: '/expense-types', actor: SA, body: { name: 'Snacks' } },
      { name: 'PATCH /expense-types/:id', method: 'patch', path: `/expense-types/${petrol.id}`, actor: SA, body: { name: 'Petrol' } },
      { name: 'POST /expenses', method: 'post', path: '/expenses', actor: SA, idempotent: true, body: { expenseDate: '2026-10-02', amountPaisa: 50000, typeId: petrol.id, vehicleId: std.DR1.vehicleId, driverId: std.DR1.id, description: 'Fuel', receiptFileId: '00000000-0000-4000-8000-000000000000' } },
      { name: 'PATCH /expenses/:id', method: 'patch', path: `/expenses/${expenseId}`, actor: SA, body: { expenseDate: '2026-10-02', amountPaisa: 50000, typeId: petrol.id, vehicleId: null, driverId: null, description: 'Fuel', receiptFileId: null } },
      { name: 'POST /expenses/:id/void', method: 'post', path: `/expenses/${expenseId}/void`, actor: SA, body: { reason: 'typed twice' } },
      { name: 'POST /drivers', method: 'post', path: '/drivers', actor: SA, body: { name: 'Imran', phone: '0345 5550003', licenceNo: 'LIC-9', email: 'i@d.pk', cnic: '35202-1234567-1', profilePictureUrl: 'https://x/y.jpg' } },
      { name: 'PATCH /drivers/:id/profile (office)', method: 'patch', path: `/drivers/${spareDriver.id}/profile`, actor: SA, body: { name: 'N', email: 'e@x.pk', cnic: '35202-1234567-2', licenceNo: 'LIC-10', profilePictureUrl: 'https://x/z.jpg' } },
      { name: 'PATCH /drivers/:id/vehicle', method: 'patch', path: `/drivers/${spareDriver.id}/vehicle`, actor: SA, body: { vehicleId: spareDriver.vehicleId } },
      { name: 'PATCH /drivers/:id/availability', method: 'patch', path: `/drivers/${spareDriver.id}/availability`, actor: SA, body: { availability: 'ON_LEAVE', leaveStart: '2026-10-25', leaveEnd: '2026-10-26', reason: 'r' } },
      { name: 'PATCH /users/:id/status', method: 'patch', path: `/users/${spareUser.id}/status`, actor: SA, body: { value: 'ACTIVE', reason: 'review test' } },
      { name: 'POST /users/:id/password', method: 'post', path: `/users/${spareUser.id}/password`, actor: SA, body: { password: 'abcdefgh12' } },
      { name: 'POST /zones', method: 'post', path: '/zones', actor: SA, body: { cityId: std.zones.North.cityId, name: 'West', polygonGeoJson: { type: 'MultiPolygon', coordinates: [[[[74.1, 31.5], [74.15, 31.5], [74.15, 31.55], [74.1, 31.55], [74.1, 31.5]]]] } } },
      { name: 'PATCH /zones/:id', method: 'patch', path: `/zones/${std.zones.East.id}`, actor: SA, body: { name: 'East' } },
      { name: 'POST /stores', method: 'post', path: '/stores', actor: SA, body: { name: 'Spare store', address: 'Road', lat: 31.52, lng: 74.22 } },
      { name: 'PATCH /stores/:id', method: 'patch', path: `/stores/${store.id}`, actor: SA, body: { name: store.name } },
      { name: 'POST /cities', method: 'post', path: '/cities', actor: SA, body: { name: 'Multan', countryCode: 'PK' } },
      { name: 'POST /cylinder-types', method: 'post', path: '/cylinder-types', actor: SA, body: { code: 'X1', name: 'X', weightKg: 1, capacityUnits: 1 } },
      { name: 'POST /cylinders/bulk-register', method: 'post', path: '/cylinders/bulk-register', actor: SA, body: { distributorId: std.DB.id, cylinderTypeId: std.sizes.kg6, quantity: 1, state: 'FULL' } },
      { name: 'PATCH /trips/:id/status', method: 'patch', path: '/trips/00000000-0000-4000-8000-000000000000/status', actor: SA, body: { status: 'ABORTED', reason: 'abort it' } },
      // b1208: the office closes a case of any kind with a note (S4).
      { name: 'POST /alerts/:id/resolve', method: 'post', path: `/alerts/${caseIds[1]}/resolve`, actor: SA, body: { note: 'Called the customer' } },
    ];

    // Query strings of the Inc 1 lists.
    const lists: Spec[] = [
      { name: 'GET /orders', method: 'get', path: '/orders', actor: DA, query: { tab: 'active', limit: '30', cursor: '' } },
      { name: 'GET /orders/board', method: 'get', path: '/orders/board', actor: SA, query: { tab: 'all', q: 'Sana', distributorId: std.DA.id, limit: '30' } },
      { name: 'GET /wallet/statement', method: 'get', path: '/wallet/statement', actor: DA, query: { kind: 'DELIVERY_COST', from: '2026-10-01', to: '2026-10-30', limit: '30' } },
      { name: 'GET admin statement', method: 'get', path: `/admin/distributors/${std.DA.id}/wallet/statement`, actor: SA, query: { kind: 'DELIVERY_COST', from: '2026-10-01', to: '2026-10-30' } },
      { name: 'GET /admin/topups', method: 'get', path: '/admin/topups', actor: SA, query: { tab: 'all', q: 'Ahmed', limit: '30' } },
      { name: 'GET /expenses', method: 'get', path: '/expenses', actor: SA, query: { from: '2026-10-01', to: '2026-10-30', typeId: petrol.id, includeVoided: 'true' } },
      { name: 'GET /expenses/summary', method: 'get', path: '/expenses/summary', actor: SA, query: { from: '2026-10-01', to: '2026-10-30' } },
      { name: 'GET /audit-logs', method: 'get', path: '/audit-logs', actor: SA, query: { resourceType: 'order', action: 'order.create', from: '2026-10-01', to: '2026-10-30' } },
      { name: 'GET /pricing/quote', method: 'get', path: '/pricing/quote', actor: DA, query: { lat: '31.53', lng: '74.23' } },
      { name: 'GET /clients (office)', method: 'get', path: '/clients', actor: SA, query: { distributorId: std.DA.id } },
      { name: 'GET /orders/all', method: 'get', path: '/orders/all', actor: SA, query: { status: 'PENDING' } },
      { name: 'GET /filling-orders', method: 'get', path: '/filling-orders', actor: SA, query: { status: 'PENDING', driverId: std.DR1.id } },
      { name: 'GET /cylinders', method: 'get', path: '/cylinders', actor: SA, query: { distributorId: std.DA.id } },
      { name: 'GET /payments', method: 'get', path: '/payments', actor: SA, query: { status: 'PENDING' } },
      { name: 'GET /reports/delivery-funnel', method: 'get', path: '/reports/delivery-funnel', actor: SA, query: { since: '2026-10-01' } },
      { name: 'GET /zones/locate', method: 'get', path: '/zones/locate', actor: DA, query: { lat: '31.53', lng: '74.23' } },
      { name: 'GET /filling-stations/nearby', method: 'get', path: '/filling-stations/nearby', actor: DA, query: { lat: '31.53', lng: '74.23', radiusKm: '5' } },
      { name: 'GET /users', method: 'get', path: '/users', actor: SA, query: { role: 'DRIVER' } },
      // b1208: the case lists by kind (S4).
      { name: 'GET /alerts?type', method: 'get', path: '/alerts', actor: SA, query: { type: 'CASES', status: 'OPEN', limit: '30' } },
      { name: 'GET /alerts/mine?type', method: 'get', path: '/alerts/mine', actor: DA, query: { type: 'CASES', limit: '30' } },
    ];

    // Path ids.
    const idRoutes: IdRoute[] = [
      { name: 'GET /orders/:id', method: 'get', path: (id) => `/orders/${id}`, actor: DA },
      { name: 'GET /orders/:id/tracking', method: 'get', path: (id) => `/orders/${id}/tracking`, actor: DA },
      { name: 'GET /payments/:id', method: 'get', path: (id) => `/payments/${id}`, actor: DA },
      { name: 'POST /payments/:id/approve', method: 'post', path: (id) => `/payments/${id}/approve`, actor: SA, body: { bankReference: 'FT-1', bankAmountPaisa: 100000, bankTime: '2026-10-01T10:00:00Z' } },
      { name: 'POST /payments/:id/reject', method: 'post', path: (id) => `/payments/${id}/reject`, actor: SA, body: { reasonCode: 'NOT_IN_BANK' } },
      { name: 'GET /drivers/:id', method: 'get', path: (id) => `/drivers/${id}`, actor: SA },
      { name: 'PATCH /drivers/:id/location', method: 'patch', path: (id) => `/drivers/${id}/location`, actor: DR, body: { lat: 31.5, lng: 74.2 } },
      { name: 'DELETE /drivers/:id', method: 'delete', path: (id) => `/drivers/${id}`, actor: SA, body: { reason: 'leaving us' } },
      { name: 'GET /users/:id', method: 'get', path: (id) => `/users/${id}`, actor: SA },
      { name: 'PATCH /users/:id/status', method: 'patch', path: (id) => `/users/${id}/status`, actor: SA, body: { value: 'SUSPENDED', reason: 'review test' } },
      { name: 'POST /users/:id/password', method: 'post', path: (id) => `/users/${id}/password`, actor: SA, body: { password: 'abcdefgh12' } },
      { name: 'GET admin wallet', method: 'get', path: (id) => `/admin/distributors/${id}/wallet`, actor: SA },
      { name: 'GET admin statement', method: 'get', path: (id) => `/admin/distributors/${id}/wallet/statement`, actor: SA },
      { name: 'POST wallet corrections', method: 'post', path: (id) => `/admin/distributors/${id}/wallet/corrections`, actor: SA, body: { direction: 'ADD', amountPaisa: 10000, reasonCode: 'OTHER', note: 'a test correction' } },
      { name: 'PATCH /expenses/:id', method: 'patch', path: (id) => `/expenses/${id}`, actor: SA, body: { description: 'x' } },
      { name: 'POST /expenses/:id/void', method: 'post', path: (id) => `/expenses/${id}/void`, actor: SA, body: { reason: 'typed twice' } },
      { name: 'PATCH /expense-types/:id', method: 'patch', path: (id) => `/expense-types/${id}`, actor: SA, body: { name: 'Snacks 2' } },
      { name: 'POST /expense-types/:id/archive', method: 'post', path: (id) => `/expense-types/${id}/archive`, actor: SA },
      { name: 'GET /files/:id/url', method: 'get', path: (id) => `/files/${id}/url`, actor: DA },
      { name: 'GET /cylinders/by-qr/:qr', method: 'get', path: (id) => `/cylinders/by-qr/${id}`, actor: DA },
      { name: 'GET /vehicles/:id', method: 'get', path: (id) => `/vehicles/${id}`, actor: SA },
      { name: 'PATCH /settings/:key', method: 'patch', path: (id) => `/settings/${id}`, actor: SA, body: { value: 1, reason: 'review' } },
      { name: 'GET /inventory/store/:id', method: 'get', path: (id) => `/inventory/store/${id}`, actor: SA },
      { name: 'GET /alerts/:id ack', method: 'patch', path: (id) => `/alerts/${id}/acknowledge`, actor: SA },
      { name: 'GET /returns/store/:id/empties', method: 'get', path: (id) => `/returns/store/${id}/empties`, actor: SA },
      { name: 'GET /reports/orders-by-zone/:cityId', method: 'get', path: (id) => `/reports/orders-by-zone/${id}`, actor: SA },
      // b1208 (S4): a customer's other people, a top-up's screenshot, a case of any kind.
      { name: 'GET /clients/:id/contacts', method: 'get', path: (id) => `/clients/${id}/contacts`, actor: DA },
      { name: 'DELETE /clients/:id/contacts/:contactId (client)', method: 'delete', path: (id) => `/clients/${id}/contacts/${contact.id}`, actor: DA },
      { name: 'DELETE /clients/:id/contacts/:contactId (contact)', method: 'delete', path: (id) => `/clients/${std.C1.id}/contacts/${id}`, actor: DA },
      { name: 'POST /payments/:id/proof', method: 'post', path: (id) => `/payments/${id}/proof`, actor: DA, body: { proofFileId: changeTo.id } },
      { name: 'POST /alerts/:id/resolve', method: 'post', path: (id) => `/alerts/${id}/resolve`, actor: SA, body: { note: 'Called the customer' } },
    ];
    await fuzzAll(specs, lists, idRoutes);
    expectNoFailures(0);
  }, 900_000);

  itAllRoutes('records no 5xx for any fuzzed body, query or id of the routes S1, S2 and S3 build (b1208)', async () => {
    const db = getTestPrisma();
    const SA = std.SA1.actor;
    const DA = std.DA.actor;
    const DR = std.DR1.actor;
    const from = failures.length;
    await setSetting(app, 'confirmation.enabled', true);
    // A delivered order on Kashif's open trip, with its customer link, and an order still to deliver.
    const trip = await createTrip({ driver: std.DR1, distributor: std.DA, status: TripStatus.IN_PROGRESS });
    const delivered = await createOrder({ distributor: std.DA, client: std.C1, lines: [{ cylinderTypeId: std.sizes.kg11_8, fullCount: 2, expectedReturnCount: 1 }] });
    const deliveredStop = await addDeliveryStop({ trip, order: delivered });
    await db.order.update({ where: { id: delivered.id }, data: { status: OrderStatus.DELIVERED, deliveredAt: new Date() } });
    await createConfirmation({ order: delivered });
    const open = await createOrder({ distributor: std.DA, client: std.C2, lines: [{ cylinderTypeId: std.sizes.kg11_8, fullCount: 1 }] });
    const openStop = await addDeliveryStop({ trip, order: open });
    const cylinder = await db.cylinder.findFirstOrThrow({ where: { distributorId: std.DA.id, qrCode: { not: null } } });
    const maker = std.makers.ALP.id;
    const stamps = { makerId: maker, serial: '240301', testDate: '2025-12', tareKg: 13.5 };

    const specs: Spec[] = [
      // S2 (§4.1 rows 1–5).
      { name: 'POST /orders/:id/confirmation/send', method: 'post', path: `/orders/${delivered.id}/confirmation/send`, actor: SA, idempotent: true, body: { channel: 'SMS', recipient: { kind: 'NEW', name: 'Ali', phone: '0301 2345678' } } },
      { name: 'POST /orders/:id/confirmation/send (driver)', method: 'post', path: `/orders/${delivered.id}/confirmation/send`, actor: DR, idempotent: true, body: { channel: 'WHATSAPP', recipient: { kind: 'OTHER', contactId: '00000000-0000-4000-8000-000000000000' } } },
      { name: 'POST /orders/:id/confirmation/recipients', method: 'post', path: `/orders/${delivered.id}/confirmation/recipients`, actor: DR, body: { kind: 'NEW', name: 'Bilal', phone: '0301 2345679' } },
      { name: 'POST /orders/:id/confirmation/no-answer', method: 'post', path: `/orders/${open.id}/confirmation/no-answer`, actor: DR, body: {} },
      { name: 'POST /webhooks/messaging/:provider/inbound', method: 'post', path: '/webhooks/messaging/mock/inbound', actor: null, body: { from: '+923001234567', text: '1', id: 'fuzz-1' } },
      { name: 'POST /admin/messaging/sms-replies/simulate', method: 'post', path: '/admin/messaging/sms-replies/simulate', actor: SA, body: { from: '0300 1234567', text: '2 one missing', providerMessageId: 'sim-fuzz-1' } },
      // S3 (§4.1 rows 8–13).
      { name: 'POST /cylinder-makers', method: 'post', path: '/cylinder-makers', actor: SA, body: { name: 'Gamma Cylinders', shortName: 'GAM' } },
      { name: 'PATCH /cylinder-makers/:id', method: 'patch', path: `/cylinder-makers/${std.makers.BET.id}`, actor: SA, body: { name: 'Beta Cylinders', shortName: 'BET', isActive: true } },
      { name: 'POST /cylinders/register', method: 'post', path: '/cylinders/register', actor: DA, body: { makerId: maker, cylinderTypeId: std.sizes.kg11_8, testDate: '2025-12', state: 'FULL', cylinders: [{ serial: '240302', tareKg: 13.5, entryMethod: 'TYPED' }] } },
      { name: 'POST /cylinders/register (office)', method: 'post', path: '/cylinders/register', actor: SA, body: { distributorId: std.DB.id, makerId: maker, cylinderTypeId: std.sizes.kg6, testDate: '2025-11', state: 'EMPTY', cylinders: [{ serial: 'BG 240303', tareKg: 9.5, testDate: '2025-10', entryMethod: 'QR' }] } },
      { name: 'PATCH /cylinders/:id/stamps', method: 'patch', path: `/cylinders/${cylinder.id}/stamps`, actor: SA, body: { ...stamps, cylinderTypeId: std.sizes.kg11_8, reason: 'Fixing the stamps' } },
      // S1 (the changed bodies of §4.2).
      { name: 'POST /trips/:tripId/scans (undo)', method: 'post', path: `/trips/${trip.id}/scans`, actor: DR, body: { scanId: '7e000000-0000-4000-8000-0000000000f1', stopId: openStop, action: 'UNDO_HANDOVER', code: cylinder.qrCode, entryMethod: 'QR', makerId: maker } },
      { name: 'POST /trips/:tripId/stops/:stopId/finish', method: 'post', path: `/trips/${trip.id}/stops/${openStop}/finish`, actor: DR, body: { giveShort: { reasonCode: 'OTHER', note: 'Customer needs one' }, takeBackShort: { reasonCode: 'CUSTOMER_HAD_NONE' } } },
      { name: 'POST /orders/:id/manual-delivery', method: 'post', path: `/orders/${open.id}/manual-delivery`, actor: SA, body: { reason: 'forgotten in scan', cylinders: [{ code: 'ALP 240225' }], giveShort: { reasonCode: 'CUSTOMER_DID_NOT_NEED' } } },
    ];
    const lists: Spec[] = [
      { name: 'GET /cylinder-makers', method: 'get', path: '/cylinder-makers', actor: SA, query: { includeArchived: 'true' } },
      { name: 'GET /admin/cylinders', method: 'get', path: '/admin/cylinders', actor: SA, query: { distributorId: std.DA.id, makerId: maker, addedFrom: '2026-12-01', typed: 'true', q: 'ALP', limit: '30' } },
      { name: 'GET /cylinders/:code/history?makerId', method: 'get', path: '/cylinders/240225/history', actor: SA, query: { makerId: maker } },
    ];
    const idRoutes: IdRoute[] = [
      { name: 'POST /orders/:id/confirmation/send', method: 'post', path: (id) => `/orders/${id}/confirmation/send`, actor: SA, idempotent: true, body: { channel: 'COPY' } },
      { name: 'POST /orders/:id/confirmation/no-answer', method: 'post', path: (id) => `/orders/${id}/confirmation/no-answer`, actor: DR, body: {} },
      { name: 'POST /orders/:id/confirmation/recipients', method: 'post', path: (id) => `/orders/${id}/confirmation/recipients`, actor: SA, body: { kind: 'MAIN' } },
      { name: 'POST /webhooks/messaging/:provider/inbound', method: 'post', path: (id) => `/webhooks/messaging/${id}/inbound`, actor: SA, body: { from: '+923001234567', text: '1', id: 'fuzz-2' } },
      { name: 'PATCH /cylinder-makers/:id', method: 'patch', path: (id) => `/cylinder-makers/${id}`, actor: SA, body: { isActive: true } },
      { name: 'PATCH /cylinders/:id/stamps', method: 'patch', path: (id) => `/cylinders/${id}/stamps`, actor: DA, body: stamps },
      { name: 'POST /trips/:tripId/scans (undo)', method: 'post', path: (id) => `/trips/${id}/scans`, actor: DR, body: { scanId: '7e000000-0000-4000-8000-0000000000f2', stopId: deliveredStop, action: 'UNDO_HANDOVER', code: '240225', entryMethod: 'TYPED' } },
    ];
    await fuzzAll(specs, lists, idRoutes);
    expectNoFailures(from);
  }, 900_000);
});
