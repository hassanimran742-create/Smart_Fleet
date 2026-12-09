/**
 * b1208 change 7 (U-26.8): the office's order search (`GET /orders/board?q=`) also finds an order by its customer's
 * second number (exactly, or by its digits, like the main number) and by the number of a person saved on the
 * customer (exactly; an archived one no longer matches). The second number's own rules (add, change, clear) are S4's
 * part of CUS-015. Read only; no money.
 */
import { randomUUID } from 'crypto';
import type { INestApplication } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { ClientContactsService } from '../../../src/modules/clients/client-contacts.service';
import { SettingsService } from '../../../src/modules/settings/settings.service';
import { createTestApp } from '../../helpers/app';
import { authHeader } from '../../helpers/auth';
import { getTestPrisma, resetDb } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { http } from '../../helpers/http';
import { createStandardData, type StandardData } from '../../helpers/standard-data';

jest.setTimeout(180_000);

const API = '/api/v1';

describeDb('b1208 trips: the office order search', () => {
  let app: INestApplication;
  let std: StandardData;
  const db = () => getTestPrisma();

  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb();
    app.get(SettingsService).invalidate();
    std = await createStandardData();
  });

  afterAll(async () => {
    await app?.close();
  });

  async function placeFor(client: StandardData['C1']): Promise<string> {
    const res = await http(app)
      .post(`${API}/orders`)
      .set(authHeader(std.DA.actor))
      .set('Idempotency-Key', randomUUID())
      .send({ clientId: client.id, addressId: client.addressId, deliveryLabel: 'Home', lines: [{ cylinderTypeId: std.sizes.kg11_8, fullCount: 1, expectedReturnCount: 0 }] })
      .expect(201);
    return res.body.id;
  }

  /** The ids the office's board finds for `q` on the "Needs a driver" tab. */
  async function search(q: string): Promise<string[]> {
    const res = await http(app).get(`${API}/orders/board`).query({ tab: 'needs-driver', q }).set(authHeader(std.SA1.actor)).expect(200);
    return (res.body.items as Array<{ id: string }>).map((item) => item.id).sort();
  }

  it("CUS-015 the office's order search finds the second number and a saved other person's number", async () => {
    const sana = await placeFor(std.C1);
    const usman = await placeFor(std.C2);
    // Sana's second number; a neighbour saved on Usman (saved the way the link's "Someone else" saves one).
    await db().client.update({ where: { id: std.C1.id }, data: { secondPhone: '+923219998877' } });
    const contacts = app.get(ClientContactsService);
    const actor = { kind: 'USER' as const, userId: std.SA1.id, role: UserRole.SUPER_ADMIN };
    const saved = await db().$transaction((tx) =>
      contacts.findOrCreate(tx, { clientId: std.C2.id, distributorId: std.DA.id, name: 'Ali', phoneE164: '+923012345678', actor, orderId: usman }),
    );
    expect(saved.created).toBe(true);

    // The second number: exactly, in any typed form, and by its digits.
    expect(await search('+923219998877')).toEqual([sana]);
    expect(await search('0321 9998877')).toEqual([sana]);
    expect(await search('9998877')).toEqual([sana]);
    // The saved person's number, exactly (typed or stored form).
    expect(await search('03012345678')).toEqual([usman]);
    expect(await search('+923012345678')).toEqual([usman]);
    // The main numbers still match as before.
    expect(await search(std.C1.phone)).toEqual([sana]);
    // A number nobody has finds nothing.
    expect(await search('03110000000')).toEqual([]);

    // An archived (removed) person no longer matches.
    await db().clientContact.update({ where: { id: saved.contact.id }, data: { archivedAt: new Date() } });
    expect(await search('03012345678')).toEqual([]);
  });
});
