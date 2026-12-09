/**
 * CNF-051…053 (b1208 change 7, contacts §2.4.2, §2.5, §2.8; U-21, U-24): who the customer's link goes to. The
 * picker's rows travel in the view (`recipientOptions`, `defaultRecipientKey`); `POST /orders/:id/confirmation/
 * recipients` resolves and saves a person without sending. The server decides who a number is; a staff login's
 * number is refused for every kind, the main number included. Never money.
 */
import type { INestApplication } from '@nestjs/common';
import { UserRole, UserStatus } from '@prisma/client';
import { windowSecondsLeft } from '../../../src/modules/confirmation/public/page-limits';
import { customerLinks } from '../../helpers/customer-links';
import { getTestPrisma } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { createUser } from '../../helpers/factories';
import { scanCalls } from '../../helpers/scan-calls';
import { STANDARD_PHONES, type StandardData } from '../../helpers/standard-data';
import {
  auditRows,
  BOOT_TIMEOUT_MS,
  CASE_TIMEOUT_MS,
  createConfirmApp,
  deliverX1,
  freshStandard,
  messagesOf,
  moneyOf,
  pageCalls,
  recipientsOf,
  setSetting,
  waitForSends,
} from '../../inc2/confirm/support';

jest.setTimeout(CASE_TIMEOUT_MS * 2);

describeDb('b1208 the recipients of the customer link', () => {
  let app: INestApplication;
  let std: StandardData;
  const db = () => getTestPrisma();
  const links = () => customerLinks(app);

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

  const optionsOf = async (orderId: string, caller?: Parameters<ReturnType<typeof customerLinks>['view']>[0]) =>
    (await links().view(caller ?? std.DR1, orderId).expect(200)).body;

  it('CNF-051 the recipient options: main, second number and saved other people, with wrong and staff numbers blocked', async () => {
    const d1 = await deliverX1(app, std);
    // A fresh link: the main number only, and it is the default.
    let view = await optionsOf(d1.order.id);
    expect(view.recipientOptions).toEqual([
      { key: 'MAIN', kind: 'MAIN', contactId: null, name: 'Sana', phoneE164: '+923001234567', phoneDisplay: '0300 1234567', blocked: null, smsOk: true, lastAnswer: null, sent: null },
    ]);
    expect(view.defaultRecipientKey).toBe('MAIN');

    // A second number and saved people (one whose number is the second number is listed as SECOND only; one is now staff).
    await db().client.update({ where: { id: std.C1.id }, data: { secondPhone: '+923217777777' } });
    await links().pickRecipient(std.DR1, d1.order.id, { kind: 'NEW', name: 'Ali', phone: '0301 2345678' }).expect(200);
    await links().pickRecipient(std.SA1, d1.order.id, { kind: 'NEW', name: 'Guard', phone: '+92 333 1112223' }).expect(200);
    await db().clientContact.create({ data: { clientId: std.C1.id, distributorId: std.DA.id, name: 'Old helper', phoneE164: '+923217777777', lastUsedAt: new Date() } });
    await db().clientContact.create({
      data: { clientId: std.C1.id, distributorId: std.DA.id, name: 'Was a customer', phoneE164: STANDARD_PHONES.DR2, lastUsedAt: new Date(Date.now() - 86_400_000) },
    });
    await db().clientContact.update({
      where: { clientId_phoneE164: { clientId: std.C1.id, phoneE164: '+923012345678' } },
      data: { lastAnswer: 'PARTLY', lastAnsweredAt: new Date(), lastAnswerOrderId: d1.order.id },
    });
    view = await optionsOf(d1.order.id);
    expect(view.recipientOptions.map((o: { key: string; kind: string; name: string | null; phoneE164: string; blocked: string | null; lastAnswer: string | null }) => [o.kind, o.name, o.phoneE164, o.blocked, o.lastAnswer])).toEqual([
      ['MAIN', 'Sana', '+923001234567', null, null],
      ['SECOND', null, '+923217777777', null, null],
      ['OTHER', 'Guard', '+923331112223', null, null],
      ['OTHER', 'Ali', '+923012345678', null, 'PARTLY'],
      ['OTHER', 'Was a customer', STANDARD_PHONES.DR2, 'STAFF', null],
    ]);
    expect(view.recipientOptions.find((o: { kind: string; blocked: string | null }) => o.blocked === 'STAFF').smsOk).toBe(false);
    // The last person picked for this order is the default.
    expect(view.defaultRecipientKey).toBe(view.recipientOptions[2].key);
    // The shop's view has no picker; the office's has the same rows.
    expect((await optionsOf(d1.order.id, std.DA)).recipientOptions).toEqual([]);
    expect((await optionsOf(d1.order.id, std.DA)).defaultRecipientKey).toBeNull();
    expect((await optionsOf(d1.order.id, std.SA1)).recipientOptions).toEqual(view.recipientOptions);

    // A main number that isn't a mobile is blocked; the default falls to the second number, then to nothing.
    const d2 = await deliverX1(app, std, { client: 'C2' });
    await db().client.update({ where: { id: std.C2.id }, data: { phone: '042 35551234', secondPhone: '+923218888888' } });
    view = await optionsOf(d2.order.id);
    expect(view.recipientOptions[0]).toMatchObject({ key: 'MAIN', phoneE164: null, phoneDisplay: '042 35551234', blocked: 'INVALID_NUMBER', smsOk: false });
    expect(view.defaultRecipientKey).toBe('SECOND');
    await db().client.update({ where: { id: std.C2.id }, data: { secondPhone: null } });
    expect((await optionsOf(d2.order.id)).defaultRecipientKey).toBeNull();
    // A main number that is a staff login's (a shop used its own) is blocked too.
    await db().client.update({ where: { id: std.C2.id }, data: { phone: STANDARD_PHONES.DR1 } });
    expect((await optionsOf(d2.order.id)).recipientOptions[0]).toMatchObject({ key: 'MAIN', blocked: 'STAFF', smsOk: false });
  });

  it('CNF-052 picking or adding a recipient saves an other person once; the server decides who a number is; at most 10 per customer', async () => {
    const d1 = await deliverX1(app, std);
    await db().client.update({ where: { id: std.C1.id }, data: { secondPhone: '+923217777777' } });
    const pick = (body: Record<string, unknown>) => links().pickRecipient(std.DR1, d1.order.id, body);
    expect((await pick({ kind: 'MAIN' }).expect(200)).body).toMatchObject({ key: 'MAIN', kind: 'MAIN', name: 'Sana', phoneE164: '+923001234567', blocked: null });
    expect((await pick({ kind: 'SECOND' }).expect(200)).body).toMatchObject({ key: 'SECOND', kind: 'SECOND', name: null, phoneE164: '+923217777777' });
    const ali = (await pick({ kind: 'NEW', name: 'Ali', phone: '0301 2345678' }).expect(200)).body;
    expect(ali).toMatchObject({ kind: 'OTHER', name: 'Ali', phoneE164: '+923012345678', contactId: expect.any(String) });
    expect(ali.key).toBe(ali.contactId);
    // Again, with another name: the saved person as they are; the same recipient row; one audit row.
    expect((await pick({ kind: 'NEW', name: 'Ali Khan', phone: '+923012345678' }).expect(200)).body).toMatchObject({ key: ali.key, name: 'Ali' });
    expect((await pick({ kind: 'OTHER', contactId: ali.contactId }).expect(200)).body.key).toBe(ali.key);
    // The customer's own numbers typed as "someone else" are the customer's (no person is made).
    expect((await pick({ kind: 'NEW', name: 'Me', phone: '0300 1234567' }).expect(200)).body).toMatchObject({ key: 'MAIN', kind: 'MAIN' });
    expect((await pick({ kind: 'NEW', name: 'Me again', phone: '03217777777' }).expect(200)).body).toMatchObject({ key: 'SECOND', kind: 'SECOND' });
    const recipients = await recipientsOf(d1.order.id);
    expect(recipients.map((r) => [r.kind, r.phoneE164, r.name, r.clientContactId])).toEqual([
      ['MAIN', '+923001234567', null, null],
      ['SECOND', '+923217777777', null, null],
      ['OTHER', '+923012345678', 'Ali', ali.contactId],
    ]);
    for (const recipient of recipients) expect(recipient.smsTokenHash).not.toBe(recipient.shareTokenHash);
    expect(await db().clientContact.count({ where: { clientId: std.C1.id } })).toBe(1);
    const added = await auditRows('client.contact_add', std.C1.id);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ actorKind: 'USER', actorUserId: std.DR1.userId });
    expect(added[0].diff).toMatchObject({ contact: 'Ali', revived: false, orderId: d1.order.id, no: d1.order.shortCode });
    // A pick sends nothing and moves no money.
    expect(await messagesOf(d1.order.id)).toEqual([]);

    // Ten more people: the least recently used (Ali) is archived to make room; ten stay active.
    const money = await moneyOf(std.DA.id);
    for (let i = 0; i < 10; i++) await links().pickRecipient(std.SA1, d1.order.id, { kind: 'NEW', name: `Person ${i}`, phone: `0334 2000${String(i).padStart(3, '0')}` }).expect(200);
    expect(await db().clientContact.count({ where: { clientId: std.C1.id, archivedAt: null } })).toBe(10);
    expect((await db().clientContact.findUniqueOrThrow({ where: { id: ali.contactId } })).archivedAt).toBeInstanceOf(Date);
    // A removed person can't be picked from a stale list...
    expect((await pick({ kind: 'OTHER', contactId: ali.contactId }).expect(409)).body.code).toBe('CONFLICT_STALE_STATE');
    // ...but typing the number again brings them back, with the new name.
    expect((await pick({ kind: 'NEW', name: 'Ali Raza', phone: '0301 2345678' }).expect(200)).body).toMatchObject({ key: ali.key, name: 'Ali Raza' });
    expect(await db().clientContact.count({ where: { clientId: std.C1.id, archivedAt: null } })).toBe(10);
    const revived = (await auditRows('client.contact_add', std.C1.id)).pop()!;
    expect(revived.diff).toMatchObject({ contact: 'Ali Raza', revived: true });
    expect(await moneyOf(std.DA.id)).toEqual(money);

    // No second number, or another customer's person: a stale pick.
    await db().client.update({ where: { id: std.C1.id }, data: { secondPhone: null } });
    expect((await pick({ kind: 'SECOND' }).expect(409)).body.code).toBe('CONFLICT_STALE_STATE');
    const theirs = await db().clientContact.create({ data: { clientId: std.C2.id, distributorId: std.DA.id, name: 'Not hers', phoneE164: '+923044444444' } });
    expect((await pick({ kind: 'OTHER', contactId: theirs.id }).expect(409)).body.code).toBe('CONFLICT_STALE_STATE');
    // Not a Pakistani mobile.
    const bad = await pick({ kind: 'NEW', name: 'Landline', phone: '042 35551234' }).expect(400);
    expect(bad.body.code).toBe('CLIENT_PHONE_INVALID');
    expect(bad.body).toMatchObject({ details: { field: 'phone' } }); // b1208 G1: §4.1 rows 1 and 3, contacts §2.4.2
    const nameless = await pick({ kind: 'NEW', name: '', phone: '0301 2345678' }).expect(400);
    expect(nameless.body.details.fields).toEqual([expect.objectContaining({ path: 'name' })]);
  });

  it('CNF-053 a staff number is refused as any recipient, the main number included, and nothing is written', async () => {
    const d1 = await deliverX1(app, std);
    const suspended = await createUser({ role: UserRole.DRIVER, status: UserStatus.SUSPENDED, phone: '+923449999999', name: 'Left the job' });
    const customerLogin = await createUser({ role: UserRole.CLIENT, phone: '+923448888888', name: 'A customer login' });
    // A person saved on the customer whose number later became a staff login's (the suspended driver's).
    const helper = await db().clientContact.create({ data: { clientId: std.C1.id, distributorId: std.DA.id, name: 'Old helper', phoneE164: suspended.phone, lastUsedAt: new Date() } });
    const before = { contacts: await db().clientContact.count(), recipients: await db().confirmationRecipient.count() };
    for (const phone of [STANDARD_PHONES.DA, STANDARD_PHONES.SA1, STANDARD_PHONES.DR2, suspended.phone]) {
      for (const res of [
        await links().pickRecipient(std.DR1, d1.order.id, { kind: 'NEW', name: 'Someone', phone }).expect(409),
        await links().send(std.DR1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'NEW', name: 'Someone', phone } }).expect(409),
      ]) {
        expect(res.body).toMatchObject({ code: 'CLIENT_PHONE_IS_STAFF', details: { field: 'phone' }, message: "This is a staff number. Use the customer's own number." });
      }
    }
    // A saved person (OTHER) whose number is now staff: listed as blocked, and refused when picked or sent to.
    expect((await optionsOf(d1.order.id)).recipientOptions.find((o: { key: string }) => o.key === helper.id)).toMatchObject({ kind: 'OTHER', blocked: 'STAFF', smsOk: false });
    for (const res of [
      await links().pickRecipient(std.DR1, d1.order.id, { kind: 'OTHER', contactId: helper.id }).expect(409),
      await links().send(std.SA1, d1.order.id, { channel: 'SMS', recipient: { kind: 'OTHER', contactId: helper.id } }).expect(409),
    ]) {
      expect(res.body).toMatchObject({ code: 'CLIENT_PHONE_IS_STAFF', details: { field: 'phone' } });
    }
    // A customer login's number is not staff.
    await links().pickRecipient(std.DR1, d1.order.id, { kind: 'NEW', name: 'Neighbour', phone: customerLogin.phone }).expect(200);
    // The second number and the main number are checked when sent to, too.
    await db().client.update({ where: { id: std.C1.id }, data: { secondPhone: STANDARD_PHONES.DR2 } });
    expect((await links().pickRecipient(std.DR1, d1.order.id, { kind: 'SECOND' }).expect(409)).body.code).toBe('CLIENT_PHONE_IS_STAFF');
    await db().client.update({ where: { id: std.C1.id }, data: { phone: STANDARD_PHONES.DR1, secondPhone: null } });
    for (const res of [
      await links().pickRecipient(std.DR1, d1.order.id, { kind: 'MAIN' }).expect(409),
      await links().send(std.SA1, d1.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }).expect(409),
    ]) {
      expect(res.body.code).toBe('CLIENT_PHONE_IS_STAFF');
    }
    expect(await db().clientContact.count()).toBe(before.contacts + 1);
    expect(await db().confirmationRecipient.count()).toBe(before.recipients + 1);
    expect(await messagesOf(d1.order.id)).toEqual([]);
  });

  it('CNF-051 access: the trip\'s driver while his trip is open, and the office; the shop 403; another driver 404; a closed link 409; 30 picks in 10 minutes', async () => {
    const d1 = await deliverX1(app, std);
    const main = { kind: 'MAIN' };
    await links().pickRecipient(std.DR1, d1.order.id, main).expect(200);
    await links().pickRecipient(std.SA1, d1.order.id, main).expect(200);
    expect((await links().pickRecipient(std.DA, d1.order.id, main).expect(403)).body.code).toBe('PERMISSION_DENIED');
    expect((await links().pickRecipient(std.DR2, d1.order.id, main).expect(404)).body.code).toBe('NOT_FOUND');
    // The trip finished: the driver's window is closed, the office still picks.
    await scanCalls(app).finishTrip(std.DR1, d1.trip.id).expect(200);
    expect((await links().pickRecipient(std.DR1, d1.order.id, main).expect(409)).body.code).toBe('SCAN_TRIP_CLOSED');
    await links().pickRecipient(std.SA1, d1.order.id, main).expect(200);
    // An answered link is closed for everyone.
    await pageCalls(app).answer(d1.token as string, 'YES').expect(303);
    expect((await links().pickRecipient(std.SA1, d1.order.id, main).expect(409)).body.code).toBe('CONFIRM_CLOSED');
    // The switch off: 403 for everyone.
    await setSetting(app, 'confirmation.enabled', false);
    expect((await links().pickRecipient(std.SA1, d1.order.id, main).expect(403)).body.code).toBe('FEATURE_DISABLED');
    await setSetting(app, 'confirmation.enabled', true);
    // 30 picks per user in a 10-minute window; the 31st waits.
    const d2 = await deliverX1(app, std);
    if (windowSecondsLeft(600) < 120) await new Promise((resolve) => setTimeout(resolve, windowSecondsLeft(600) * 1000 + 250));
    const office = await createUser({ role: UserRole.SUPER_ADMIN, name: 'Busy office' });
    for (let i = 0; i < 30; i++) await links().pickRecipient(office.actor, d2.order.id, main).expect(200);
    const limited = await links().pickRecipient(office.actor, d2.order.id, main).expect(429);
    expect(limited.body.code).toBe('RATE_LIMITED');
    expect(limited.headers['retry-after']).toMatch(/^\d+$/);
  });
});
