/**
 * b1208 (change 7, contacts.md §2.7): the "other people" saved on a customer (a driver adds one at the door,
 * "Someone else"). `GET /clients/:id/contacts` lists them for the owning shop and the office; `DELETE
 * /clients/:id/contacts/:contactId` lets the shop remove one (archived, audited, never deleted). People are made
 * here with `ClientContactsService.findOrCreate`, as the confirmation recipients make them.
 */
import type { INestApplication } from '@nestjs/common';
import { OrderStatus, UserRole } from '@prisma/client';
import type { ClientContactDto } from '@smartfleet/shared-types';
import { userActor } from '../../../src/common/auth/actor';
import type { TestActor } from '../../helpers/auth';
import { ClientContactsService } from '../../../src/modules/clients/client-contacts.service';
import { resetDb } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { createUser } from '../../helpers/factories';
import { createOrder } from '../../helpers/runs';
import { createStandardData } from '../../helpers/standard-data';
import { OrdersFixture } from '../../orders/support/fixture';
import { createOrdersTestApp, freshSettings } from '../../orders/support/orders-app';

jest.setTimeout(300_000);

const UNKNOWN = '9b2f1c1e-0000-4000-8000-0000000000c1';

describeDb('b1208 customers: other people', () => {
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

  /** Saves (or reuses, or revives) a person on a customer, as a send to "Someone else" does. */
  async function savePerson(by: { actor: TestActor }, client: { id: string; distributorId: string }, name: string, phoneE164: string, orderId: string | null = null) {
    const contacts = app.get(ClientContactsService);
    return f.db.$transaction((tx) =>
      contacts.findOrCreate(tx, { clientId: client.id, distributorId: client.distributorId, name, phoneE164, actor: userActor(by.actor), orderId }),
    );
  }

  it('CUS-018 other people: the shop lists and removes them; the office only reads', async () => {
    const { std, db } = f;
    const shop = () => f.as(std.DA);
    const sana = { id: std.C1.id, distributorId: std.DA.id };
    const ledgerBefore = await db.ledgerEntry.count();
    const order = await createOrder({ distributor: std.DA, client: std.C1, lines: [{ cylinderTypeId: std.sizes.kg11_8, fullCount: 1 }], status: OrderStatus.DELIVERED });

    // Kashif saves a neighbour and a guard at the door; the office saves a cousin; another customer has her own.
    const ali = (await savePerson(std.DR1, sana, 'Ali', '+923015550501', order.id)).contact;
    const guard = (await savePerson(std.DR1, sana, 'Guard', '+923015550502', order.id)).contact;
    const cousin = (await savePerson(std.SA1, sana, 'Cousin', '+923015550503')).contact;
    const usmans = (await savePerson(std.DR1, { id: std.C2.id, distributorId: std.DA.id }, 'Brother', '+923015550504')).contact;
    // Their last use, so the list order is fixed: the guard, then Ali, then the cousin.
    await db.clientContact.update({ where: { id: guard.id }, data: { lastUsedAt: new Date('2026-12-08T10:00:00.000Z') } });
    await db.clientContact.update({ where: { id: ali.id }, data: { lastUsedAt: new Date('2026-12-08T09:00:00.000Z') } });
    await db.clientContact.update({ where: { id: cousin.id }, data: { lastUsedAt: new Date('2026-12-08T08:00:00.000Z') } });
    // Ali answered "All received" for AG-0001; the guard's number now belongs to a driver login.
    await db.$transaction((tx) => app.get(ClientContactsService).recordAnswer(tx, ali.id, { answer: 'YES', at: new Date('2026-12-08T09:05:00.000Z'), orderId: order.id }));
    await createUser({ role: UserRole.DRIVER, phone: '+923015550502' });

    // Step 1: the shop's list, newest use first, with who added each person and what they answered last.
    const listed = (await shop().get(`/clients/${std.C1.id}/contacts`).expect(200)).body as ClientContactDto[];
    expect(listed.map((c) => c.name)).toEqual(['Guard', 'Ali', 'Cousin']);
    expect(listed[1]).toEqual({
      id: ali.id,
      name: 'Ali',
      phoneE164: '+923015550501',
      addedBy: { id: std.DR1.userId, name: 'Kashif' },
      addedAt: ali.createdAt.toISOString(),
      lastUsedAt: '2026-12-08T09:00:00.000Z',
      lastAnswer: { answer: 'YES', at: '2026-12-08T09:05:00.000Z', orderShortCode: order.shortCode },
      staff: false,
    });
    expect(listed[0]).toMatchObject({ name: 'Guard', staff: true, lastAnswer: null, addedBy: { id: std.DR1.userId, name: 'Kashif' } });
    expect(listed[2]).toMatchObject({ name: 'Cousin', staff: false, addedBy: { id: std.SA1.id, name: 'Owner' } });
    // Step 2: the office reads the same list; nobody else does.
    expect((await f.as(std.SA1).get(`/clients/${std.C1.id}/contacts`).expect(200)).body).toEqual(listed);
    expect((await f.as(std.DA).get(`/clients/${std.C2.id}/contacts`).expect(200)).body.map((c: ClientContactDto) => c.id)).toEqual([usmans.id]);
    for (const url of [`/clients/${std.C1.id}/contacts`, `/clients/${UNKNOWN}/contacts`, '/clients/not-an-id/contacts']) {
      const res = await f.as(std.DB).get(url).expect(404);
      expect(res.body.code).toBe('CLIENT_NOT_FOUND');
      expect(JSON.stringify(res.body)).not.toMatch(/Ali|Guard|0150/);
    }
    expect((await f.as(std.DR1).get(`/clients/${std.C1.id}/contacts`).expect(403)).body.code).toBe('PERMISSION_DENIED');

    // Step 3: the shop removes the cousin: archived (never deleted), audited, and the rest answered.
    const removed = await shop().delete(`/clients/${std.C1.id}/contacts/${cousin.id}`).expect(200);
    expect(removed.headers['x-already-applied']).toBeUndefined();
    expect((removed.body as ClientContactDto[]).map((c) => c.name)).toEqual(['Guard', 'Ali']);
    const row = await db.clientContact.findUniqueOrThrow({ where: { id: cousin.id } });
    expect(row.archivedAt).not.toBeNull();
    const audits = await f.audits('client.contact_remove');
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: std.DA.userId, distributorId: std.DA.id, resourceType: 'client', resourceId: std.C1.id });
    expect(audits[0].diff).toMatchObject({ client: 'Sana', contact: 'Cousin', before: { contactId: cousin.id, name: 'Cousin', phone: '+923015550503' } });
    // Step 4: a repeat changes nothing.
    const again = await shop().delete(`/clients/${std.C1.id}/contacts/${cousin.id}`).expect(200);
    expect(again.headers['x-already-applied']).toBe('true');
    expect((again.body as ClientContactDto[]).map((c) => c.name)).toEqual(['Guard', 'Ali']);
    expect(await f.audits('client.contact_remove')).toHaveLength(1);

    // Step 5: the office only reads; another shop's customer and someone else's person are unknown.
    expect((await f.as(std.SA1).delete(`/clients/${std.C1.id}/contacts/${ali.id}`).expect(403)).body.code).toBe('PERMISSION_DENIED');
    expect((await f.as(std.DR1).delete(`/clients/${std.C1.id}/contacts/${ali.id}`).expect(403)).body.code).toBe('PERMISSION_DENIED');
    expect((await f.as(std.DB).delete(`/clients/${std.C1.id}/contacts/${ali.id}`).expect(404)).body.code).toBe('CLIENT_NOT_FOUND');
    expect((await shop().delete(`/clients/not-an-id/contacts/${ali.id}`).expect(404)).body.code).toBe('CLIENT_NOT_FOUND');
    for (const contactId of [usmans.id, UNKNOWN, 'not-an-id']) {
      expect((await shop().delete(`/clients/${std.C1.id}/contacts/${contactId}`).expect(404)).body.code).toBe('NOT_FOUND');
    }
    expect(await db.clientContact.count({ where: { archivedAt: { not: null } } })).toBe(1);
    expect(await f.audits('client.contact_remove')).toHaveLength(1);

    // Step 6: a driver saving the cousin's number again brings the person back, with the newly typed name.
    const revived = await savePerson(std.DR1, sana, 'Cousin Nadia', '+923015550503', order.id);
    expect(revived).toMatchObject({ created: false, revived: true, contact: { id: cousin.id, name: 'Cousin Nadia', archivedAt: null } });
    expect(((await shop().get(`/clients/${std.C1.id}/contacts`).expect(200)).body as ClientContactDto[]).map((c) => c.name)).toEqual(['Cousin Nadia', 'Guard', 'Ali']);
    // Saving or removing people never moves money.
    expect(await db.ledgerEntry.count()).toBe(ledgerBefore);
  });
});
