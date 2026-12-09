/**
 * b1208 (change 7, contacts.md §2.6, BUILD_SPEC U-21, U-26.7): a customer's optional second number. It is a
 * Pakistani mobile, never the main number, never a staff login's number, and not unique across customers. The
 * shop adds, changes and clears it (POST and PATCH /clients); an older app moving the main number onto the second
 * clears the second. `PATCH /clients/:id` no longer answers `confirmationNeedsNewLink`.
 */
import type { INestApplication } from '@nestjs/common';
import { OrderStatus, UserRole, UserStatus } from '@prisma/client';
import { createConfirmation } from '../../helpers/customer-links';
import { resetDb } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { createUser } from '../../helpers/factories';
import { createOrder } from '../../helpers/runs';
import { createStandardData, STANDARD_PHONES } from '../../helpers/standard-data';
import { newKey, OrdersFixture } from '../../orders/support/fixture';
import { createOrdersTestApp, freshSettings } from '../../orders/support/orders-app';

jest.setTimeout(300_000);

const northPin = { lat: 31.53, lng: 74.23 };

/** A number no one uses: "0321 55504nn" and its E.164 form. */
const spare = (n: number) => ({ typed: `0321 55504${String(n).padStart(2, '0')}`, e164: `+9232155504${String(n).padStart(2, '0')}` });

describeDb('b1208 customers: the second number', () => {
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

  /** `client.update` audit rows of a customer, oldest first. */
  const updates = (clientId: string) => f.db.auditLog.findMany({ where: { action: 'client.update', resourceId: clientId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });

  /** A 400 VALIDATION_FAILED naming `secondPhone` with the field code. */
  function expectSecondPhoneProblem(body: { code: string; details: { fields: Array<{ path: string; code: string; message: string }> } }, code: string, message: string): void {
    expect(body.code).toBe('VALIDATION_FAILED');
    expect(body.details.fields).toEqual([{ path: 'secondPhone', code, message }]);
  }

  it('CUS-015 a second number: add, change, clear; a wrong one or one equal to the main number is refused', async () => {
    const { std, db } = f;
    const shop = () => f.as(std.DA);
    const zara = { name: 'Zara', phone: '0333 5550401', address: { label: 'House 4', ...northPin } };
    const ledgerBefore = await db.ledgerEntry.count();

    // Step 1: added with the customer, normalised; GET /clients lists it.
    const K = newKey();
    const created = await shop().post('/clients').set('Idempotency-Key', K).send({ ...zara, secondPhone: spare(1).typed }).expect(201);
    expect(created.body.client).toMatchObject({ name: 'Zara', phone: '+923335550401', secondPhone: spare(1).e164 });
    const zaraId = created.body.client.id as string;
    expect((await db.client.findUniqueOrThrow({ where: { id: zaraId } })).secondPhone).toBe(spare(1).e164);
    const listed = (await shop().get('/clients').expect(200)).body as Array<{ id: string; secondPhone: string | null }>;
    expect(listed.find((c) => c.id === zaraId)?.secondPhone).toBe(spare(1).e164);
    expect(listed.find((c) => c.id === std.C1.id)?.secondPhone).toBeNull();
    // The office reads it too.
    const office = (await f.as(std.SA1).get(`/clients?distributorId=${std.DA.id}`).expect(200)).body as Array<{ id: string; secondPhone: string | null }>;
    expect(office.find((c) => c.id === zaraId)?.secondPhone).toBe(spare(1).e164);

    // Step 2: a retry compares the second number too (normalised; absent and null are equal).
    const again = await shop().post('/clients').set('Idempotency-Key', K).send({ ...zara, secondPhone: '+92 321 5550401' }).expect(200);
    expect([again.headers['idempotent-replay'], again.body.client.id, again.body.client.secondPhone]).toEqual(['true', zaraId, spare(1).e164]);
    for (const secondPhone of [spare(2).typed, undefined]) {
      const conflict = await shop().post('/clients').set('Idempotency-Key', K).send({ ...zara, secondPhone }).expect(409);
      expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT');
    }
    const K2 = newKey();
    const plain = await shop().post('/clients').set('Idempotency-Key', K2).send({ name: 'Yasir', phone: '0333 5550402', secondPhone: '   ' }).expect(201);
    expect(plain.body.client.secondPhone).toBeNull();
    expect((await shop().post('/clients').set('Idempotency-Key', K2).send({ name: 'Yasir', phone: '0333 5550402' }).expect(200)).headers['idempotent-replay']).toBe('true');

    // Step 3: a number that isn't a Pakistani mobile, or the main number again, is refused on the field.
    const before = await db.client.count();
    for (const secondPhone of ['0423 1234567', '0300 12']) {
      const res = await shop().post('/clients').set('Idempotency-Key', newKey()).send({ name: 'Wrong', phone: '0333 5550403', secondPhone }).expect(400);
      expectSecondPhoneProblem(res.body, 'INVALID_PHONE', 'Enter a mobile number like 0300 1234567.');
    }
    const same = await shop().post('/clients').set('Idempotency-Key', newKey()).send({ name: 'Same', phone: '0333 5550404', secondPhone: '+923335550404' }).expect(400);
    expectSecondPhoneProblem(same.body, 'SAME_AS_MAIN', 'Use a number different from the main one.');
    expect(await db.client.count()).toBe(before);

    // Step 4: Sana gets one; the change is audited like the main number's.
    const added = await shop().patch(`/clients/${std.C1.id}`).send({ secondPhone: spare(3).typed }).expect(200);
    expect(added.body).toMatchObject({ id: std.C1.id, phone: STANDARD_PHONES.C1, secondPhone: spare(3).e164 });
    expect(added.body).not.toHaveProperty('confirmationNeedsNewLink');
    // Changed; a body without it keeps it; blank clears it; null again changes nothing.
    expect((await shop().patch(`/clients/${std.C1.id}`).send({ secondPhone: spare(4).typed }).expect(200)).body.secondPhone).toBe(spare(4).e164);
    expect((await shop().patch(`/clients/${std.C1.id}`).send({ notes: 'Ring twice' }).expect(200)).body).toMatchObject({ notes: 'Ring twice', secondPhone: spare(4).e164 });
    expect((await shop().patch(`/clients/${std.C1.id}`).send({ secondPhone: '' }).expect(200)).body.secondPhone).toBeNull();
    expect((await shop().patch(`/clients/${std.C1.id}`).send({ secondPhone: null }).expect(200)).body.secondPhone).toBeNull();
    const rows = await updates(std.C1.id);
    expect(rows.map((row) => (row.diff as { changed: string[] }).changed)).toEqual([['secondPhone'], ['secondPhone'], ['notes'], ['secondPhone']]);
    expect(rows[0].diff).toMatchObject({ before: { secondPhone: null }, after: { secondPhone: spare(3).e164 } });
    expect(rows[1].diff).toMatchObject({ before: { secondPhone: spare(3).e164 }, after: { secondPhone: spare(4).e164 } });
    expect(rows[3].diff).toMatchObject({ before: { secondPhone: spare(4).e164 }, after: { secondPhone: null } });
    for (const row of rows) expect(row).toMatchObject({ actorUserId: std.DA.userId, distributorId: std.DA.id, resourceType: 'client' });

    // Step 5: equal to the main number, before or after the change: refused, nothing saved.
    const asMain = await shop().patch(`/clients/${std.C1.id}`).send({ secondPhone: '0300 1234567' }).expect(400);
    expectSecondPhoneProblem(asMain.body, 'SAME_AS_MAIN', 'Use a number different from the main one.');
    const moved = await shop().patch(`/clients/${std.C1.id}`).send({ phone: spare(5).typed, secondPhone: spare(5).typed }).expect(400);
    expectSecondPhoneProblem(moved.body, 'SAME_AS_MAIN', 'Use a number different from the main one.');
    const wrong = await shop().patch(`/clients/${std.C1.id}`).send({ secondPhone: '0300 12' }).expect(400);
    expectSecondPhoneProblem(wrong.body, 'INVALID_PHONE', 'Enter a mobile number like 0300 1234567.');
    expect(await db.client.findUniqueOrThrow({ where: { id: std.C1.id } })).toMatchObject({ phone: STANDARD_PHONES.C1, secondPhone: null });
    expect(await updates(std.C1.id)).toHaveLength(4);

    // Step 6: not unique: two customers may share it (a family's phone).
    await shop().patch(`/clients/${std.C1.id}`).send({ secondPhone: spare(6).typed }).expect(200);
    await shop().patch(`/clients/${std.C2.id}`).send({ secondPhone: spare(6).typed }).expect(200);
    expect(await db.client.count({ where: { secondPhone: spare(6).e164 } })).toBe(2);

    // Step 7: the database refuses a second number equal to the main one, whatever writes it.
    await expect(db.$executeRaw`UPDATE clients SET second_phone = phone WHERE id = ${std.C1.id}::uuid`).rejects.toThrow(/clients_second_phone_chk/);
    await expect(db.$executeRaw`UPDATE clients SET second_phone = '+92300' WHERE id = ${std.C1.id}::uuid`).rejects.toThrow(/clients_second_phone_chk/);

    // Step 8 (U-26.7): changing the main number while Sana's link is still waiting never answers the old
    // "make a new link" flag: sends take the main number from the customer as it is now.
    const order = await createOrder({ distributor: std.DA, client: std.C1, lines: [{ cylinderTypeId: std.sizes.kg11_8, fullCount: 1 }], status: OrderStatus.DELIVERED });
    await createConfirmation({ order });
    expect(await db.deliveryConfirmation.count({ where: { orderId: order.id, status: 'PENDING' } })).toBe(1);
    const changed = await shop().patch(`/clients/${std.C1.id}`).send({ phone: spare(7).typed }).expect(200);
    expect(changed.body.phone).toBe(spare(7).e164);
    expect(changed.body).not.toHaveProperty('confirmationNeedsNewLink');
    expect(Object.keys(changed.body).sort()).toEqual(['addresses', 'area', 'id', 'name', 'notes', 'phone', 'secondPhone']);
    // No money anywhere.
    expect(await db.ledgerEntry.count()).toBe(ledgerBefore);
  });

  it('CUS-016 a staff number is refused as a second number, whatever the login and its status', async () => {
    const { std, db } = f;
    const shop = () => f.as(std.DA);
    const staff = [
      STANDARD_PHONES.SA1,
      STANDARD_PHONES.DA,
      STANDARD_PHONES.DB,
      STANDARD_PHONES.DR1,
      (await createUser({ role: UserRole.ADMIN })).phone,
      (await createUser({ role: UserRole.DISPATCHER })).phone,
      (await createUser({ role: UserRole.STORE_KEEPER })).phone,
      (await createUser({ role: UserRole.DRIVER, status: UserStatus.SUSPENDED })).phone,
      (await createUser({ role: UserRole.DISTRIBUTOR, status: UserStatus.PENDING })).phone,
    ];
    for (const number of staff) {
      const typed = `0${number.slice(3)}`;
      const added = await shop().post('/clients').set('Idempotency-Key', newKey()).send({ name: 'Staff Test', phone: '0333 5550411', secondPhone: typed }).expect(409);
      expect({ number, code: added.body.code, details: added.body.details, message: added.body.message }).toEqual({
        number,
        code: 'CLIENT_PHONE_IS_STAFF',
        details: { field: 'secondPhone' },
        message: "This is a staff number. Use the customer's own number.",
      });
      const edited = await shop().patch(`/clients/${std.C1.id}`).send({ secondPhone: typed }).expect(409);
      expect({ number, code: edited.body.code, details: edited.body.details }).toEqual({ number, code: 'CLIENT_PHONE_IS_STAFF', details: { field: 'secondPhone' } });
    }
    expect(await db.client.count({ where: { name: 'Staff Test' } })).toBe(0);
    expect((await db.client.findUniqueOrThrow({ where: { id: std.C1.id } })).secondPhone).toBeNull();
    expect(await updates(std.C1.id)).toEqual([]);

    // A customer login (CLIENT, off in the pilot) is not staff: its number is the customer's own.
    const customerLogin = await createUser({ role: UserRole.CLIENT });
    expect((await shop().patch(`/clients/${std.C1.id}`).send({ secondPhone: customerLogin.phone }).expect(200)).body.secondPhone).toBe(customerLogin.phone);
    // The main number is never checked against staff logins (contacts D-6): only sends to it are refused.
    const mainIsStaff = await shop().post('/clients').set('Idempotency-Key', newKey()).send({ name: 'Driver Family', phone: `0${STANDARD_PHONES.DR2.slice(3)}` }).expect(201);
    expect(mainIsStaff.body.client.phone).toBe(STANDARD_PHONES.DR2);

    // A number saved before it became staff stays, and saving the customer again doesn't refuse it.
    await db.client.update({ where: { id: std.C2.id }, data: { secondPhone: '+923215550412' } });
    await createUser({ role: UserRole.DRIVER, phone: '+923215550412' });
    const kept = await shop().patch(`/clients/${std.C2.id}`).send({ name: 'Usman Ali', secondPhone: '0321 5550412' }).expect(200);
    expect(kept.body).toMatchObject({ name: 'Usman Ali', secondPhone: '+923215550412' });
  });

  it('CUS-017 moving the main number onto the second number clears the second (an older app\'s edit)', async () => {
    const { std, db } = f;
    const shop = () => f.as(std.DA);
    await shop().patch(`/clients/${std.C1.id}`).send({ secondPhone: spare(21).typed }).expect(200);
    // The 0.1.1 shop app sends only name, phone and notes.
    const moved = await shop().patch(`/clients/${std.C1.id}`).send({ name: 'Sana', phone: spare(21).typed, notes: null }).expect(200);
    expect(moved.body).toMatchObject({ phone: spare(21).e164, secondPhone: null });
    expect(await db.client.findUniqueOrThrow({ where: { id: std.C1.id } })).toMatchObject({ phone: spare(21).e164, secondPhone: null });
    const [, last] = await updates(std.C1.id);
    expect(last.diff).toMatchObject({
      changed: ['phone', 'secondPhone'],
      before: { phone: STANDARD_PHONES.C1, secondPhone: spare(21).e164 },
      after: { phone: spare(21).e164, secondPhone: null },
    });
    // A new main number that isn't the second keeps the second.
    await shop().patch(`/clients/${std.C1.id}`).send({ secondPhone: spare(22).typed }).expect(200);
    expect((await shop().patch(`/clients/${std.C1.id}`).send({ phone: spare(23).typed }).expect(200)).body).toMatchObject({ phone: spare(23).e164, secondPhone: spare(22).e164 });
    // The old main number can become the second in the same edit.
    expect((await shop().patch(`/clients/${std.C1.id}`).send({ phone: spare(22).typed, secondPhone: spare(23).typed }).expect(200)).body).toMatchObject({
      phone: spare(22).e164,
      secondPhone: spare(23).e164,
    });
  });
});
