/**
 * Review 23 (security, messaging), rewritten for b1208 (change 6, U-24, U-25; MSG-039, which replaces MSG-023):
 * texts the platform sends on its own SMS account can't be used as a flood.
 *
 * - The shop no longer sends at all: `new-link`, `share` and `send` answer it 403 and nothing is written or sent,
 *   whatever number it "fixes" the customer to.
 * - The office sends without a count (the owner's "as many times as they want"); only a flood guard of 30 rows per
 *   office user per order in any 60 minutes (429 with Retry-After) stops a stuck button or a script. A repeat of the
 *   same request and a new link without a text are never limited.
 *
 * With a real SMS company and test mode off (the provider spy below stands in for one).
 */
import { randomUUID } from 'crypto';
import type { INestApplication } from '@nestjs/common';
import { OrderStatus } from '@prisma/client';
import { authHeader } from '../../helpers/auth';
import { createConfirmation, customerLinks } from '../../helpers/customer-links';
import { getTestPrisma } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { http } from '../../helpers/http';
import { createOrder } from '../../helpers/runs';
import type { StandardData } from '../../helpers/standard-data';
import {
  BOOT_TIMEOUT_MS,
  createConfirmApp,
  deliverX1,
  freshStandard,
  setSetting,
  SpyProvider,
  waitForSends,
  withSpyProvider,
} from '../../inc2/confirm/support';

jest.setTimeout(180_000);

describeDb('review23 security: the platform texts can\'t be used as a flood (b1208: MSG-039)', () => {
  let app: INestApplication;
  let std: StandardData;
  const spy = new SpyProvider('sms-company', { delivers: true });

  beforeAll(async () => {
    app = await createConfirmApp(withSpyProvider(spy));
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await waitForSends().catch(() => undefined);
    await app?.close();
  });

  it('MSG-039 (REV23-SEC-SMS-FLOOD) the shop can send no text at all, to any number it picks: new-link, share and send answer 403', async () => {
    std = await freshStandard(app);
    // After the pilot: a real SMS company, test mode off.
    await setSetting(app, 'messaging.testMode', false);
    const d1 = await deliverX1(app, std, { takeBack118: 2 });
    await waitForSends();
    spy.reset();
    spy.next = { kind: 'SENT', providerMessageId: 'sms-company-1' };
    const rowsBefore = await getTestPrisma().outboundMessage.count();

    const statuses = new Set<number>();
    for (let i = 0; i < 10; i++) {
      // "Fix" the customer's number to any number at all, then try to text it a new link.
      const phone = `0300 ${String(5550000 + i).padStart(7, '0')}`;
      await http(app).patch(`/api/v1/clients/${std.C1.id}`).set(authHeader(std.DA.actor)).send({ phone }).expect(200);
      for (const res of [
        await customerLinks(app).newLink(std.DA, d1.order.id, { send: 'SMS' }),
        await customerLinks(app).share(std.DA, d1.order.id, 'SMS'),
        await customerLinks(app).send(std.DA, d1.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }),
      ]) {
        statuses.add(res.status);
        expect(res.body.code).toBe('PERMISSION_DENIED');
      }
    }
    await waitForSends();
    expect([...statuses]).toEqual([403]);
    expect(spy.calls).toHaveLength(0);
    expect(await getTestPrisma().outboundMessage.count()).toBe(rowsBefore);
    expect((await getTestPrisma().deliveryConfirmation.findUniqueOrThrow({ where: { orderId: d1.order.id } })).tokenVersion).toBe(1);
  });

  it("MSG-039 the office's texts have no count, only a flood guard of 30 an hour per user and order; a repeat and a new link without a text are never limited", async () => {
    std = await freshStandard(app);
    await setSetting(app, 'messaging.testMode', false);
    const d1 = await deliverX1(app, std, { takeBack118: 2 });
    await waitForSends();
    spy.reset();
    spy.next = { kind: 'SENT', providerMessageId: 'sms-company-2' };
    const links = customerLinks(app);
    const keys = Array.from({ length: 32 }, () => randomUUID());
    // 30 texts from one office user for one order: well past the old caps (3 per order, 20 per shop an hour).
    for (const key of keys.slice(0, 15)) await links.newLink(std.SA1, d1.order.id, { send: 'SMS' }, key).expect(200);
    for (const key of keys.slice(15, 30)) await links.send(std.SA1, d1.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }, key).expect(200);
    // The last one again (a retry): its answer, not a refusal.
    const repeat = await links.send(std.SA1, d1.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }, keys[29]);
    expect({ status: repeat.status, replay: repeat.headers['idempotent-replay'] }).toEqual({ status: 200, replay: 'true' });

    // The 31st: the flood guard, with the wait in whole minutes.
    const limited = await links.send(std.SA1, d1.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }, keys[30]);
    expect({ status: limited.status, code: limited.body.code }).toEqual({ status: 429, code: 'RATE_LIMITED' });
    expect(limited.body.details.minutes).toBeGreaterThanOrEqual(1);
    expect(limited.body.details.minutes).toBeLessThanOrEqual(60);
    expect(Number(limited.headers['retry-after'])).toBe(limited.body.details.minutes * 60);
    const textLimited = await links.newLink(std.SA1, d1.order.id, { send: 'SMS' }, keys[31]);
    expect({ status: textLimited.status, code: textLimited.body.code }).toEqual({ status: 429, code: 'RATE_LIMITED' });
    // Nothing changed with the refusals: the link is still the 15th new link's.
    const version = (await getTestPrisma().deliveryConfirmation.findUniqueOrThrow({ where: { orderId: d1.order.id } })).tokenVersion;
    expect(version).toBe(16);
    // A new link to pass on by hand (no text) is never limited.
    await links.newLink(std.SA1, d1.order.id, {}, randomUUID()).expect(200);
    await waitForSends();
    expect(spy.calls).toHaveLength(30);
    // Never the driver's count: the office's sends don't use the driver's five.
    expect((await links.view(std.SA1, d1.order.id).expect(200)).body.driverSends).toEqual({ used: 0, limit: 5 });
  });

  it('MSG-039 the guard counts per office user and per order: another office user, or another order, still sends', async () => {
    std = await freshStandard(app);
    await setSetting(app, 'messaging.testMode', false);
    spy.reset();
    spy.next = { kind: 'SENT', providerMessageId: 'sms-company-3' };
    const links = customerLinks(app);
    const orders = [];
    for (let i = 0; i < 2; i++) {
      const order = await createOrder({ distributor: std.DA, client: std.C1, lines: [{ cylinderTypeId: std.sizes.kg11_8, fullCount: 1 }], status: OrderStatus.DELIVERED });
      await createConfirmation({ order });
      orders.push(order);
    }
    for (let i = 0; i < 30; i++) await links.send(std.SA1, orders[0].id, { channel: 'COPY' }).expect(200);
    expect((await links.send(std.SA1, orders[0].id, { channel: 'COPY' })).status).toBe(429);
    // Another office user on the same order, and the same user on another order.
    await links.send(std.SA2, orders[0].id, { channel: 'SMS', recipient: { kind: 'MAIN' } }).expect(200);
    await links.send(std.SA1, orders[1].id, { channel: 'SMS', recipient: { kind: 'MAIN' } }).expect(200);
    await waitForSends();
    expect(spy.calls).toHaveLength(2);
  });
});
