/**
 * CNF-059 (b1208 change 2, visit §2.5j and §2.9; BUILD_SPEC §5.4): after a short delivery the customer page says what
 * was delivered against what was ordered: "2 of 3 × 11.8 kg", and "0 of 1 × 45.4 kg" for a size that didn't come. It
 * never shows the driver's reason, a name, a recipient, a cylinder label or a serial.
 *
 * The set-up is built by direct database writes (the visit lane builds the short finish itself): a DELIVERED order
 * with 2 of its 3 × 11.8 kg and none of its 1 × 45.4 kg on the visit's GIVEN list, then `issueForDeliveredOrder`
 * through the Nest app.
 */
import type { INestApplication } from '@nestjs/common';
import { ConfirmationService } from '../../../src/modules/confirmation/confirmation.interface';
import { customerLinks } from '../../helpers/customer-links';
import { getTestPrisma } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import type { StandardData } from '../../helpers/standard-data';
import {
  BOOT_TIMEOUT_MS,
  CASE_TIMEOUT_MS,
  confirmationOf,
  createConfirmApp,
  deliverX1,
  finishDelivery,
  freshStandard,
  messagesOf,
  pageCalls,
  textOf,
  waitForSends,
} from '../../inc2/confirm/support';

jest.setTimeout(CASE_TIMEOUT_MS);

describeDb('b1208 the customer page after a short delivery', () => {
  let app: INestApplication;
  let std: StandardData;
  const db = () => getTestPrisma();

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

  it('CNF-059 the customer page shows "2 of 3 × 11.8 kg" after a short delivery, and "0 of 1 × 45.4 kg" for a size that didn\'t come', async () => {
    const placed = await deliverX1(app, std, {
      deliver: false,
      unlabelled: [],
      lines: [
        { size: 'kg11_8', count: 3 },
        { size: 'kg45_4', count: 1 },
      ],
    });
    // The visit gave 2 of the 3 × 11.8 kg and not the 45.4 kg: those two go back on the van.
    const notGiven = [placed.given[2], placed.given[3]];
    for (const cylinder of notGiven) {
      await db().stopCylinder.deleteMany({ where: { tripStopId: placed.stopId, cylinderId: cylinder.id } });
      await db().cylinder.update({ where: { id: cylinder.id }, data: { custodyType: 'VEHICLE', custodyId: placed.trip.vehicleId } });
    }
    await db().order.update({ where: { id: placed.order.id }, data: { giveShortReasonCode: 'OTHER', giveShortNote: 'Driver forgot the big one' } });
    const d1 = await finishDelivery(app, placed, std.DR1.userId);

    // The snapshot lists every ordered size, with what was ordered.
    const row = (await confirmationOf(d1.order.id))!;
    expect((row.snapshot as { delivered: unknown }).delivered).toEqual([
      { cylinderTypeId: std.sizes.kg11_8, size: '11.8 kg', count: 2, ordered: 3 },
      { cylinderTypeId: std.sizes.kg45_4, size: '45.4 kg', count: 0, ordered: 1 },
    ]);
    // The page: the short lines; never the driver's reason, a name or a cylinder label.
    const main = await pageCalls(app).get(d1.token as string).expect(200);
    const text = textOf(main.text);
    expect(text).toContain('Delivered 2 of 3 × 11.8 kg 0 of 1 × 45.4 kg');
    for (const banned of ['forgot', 'Driver', 'Kashif', 'Sana', '0300 1234567', 'AG-C']) expect({ banned, found: text.includes(banned) }).toEqual({ banned, found: false });
    // The office's and the shop's views carry the same counts.
    const view = await customerLinks(app).view(std.DA, d1.order.id).expect(200);
    expect(view.body.delivered).toEqual([
      { size: '11.8 kg', count: 2, ordered: 3 },
      { size: '45.4 kg', count: 0, ordered: 1 },
    ]);
    // A text with numbered replies names the count, so "All received" means "everything that was delivered".
    await customerLinks(app).send(std.SA1, d1.order.id, { channel: 'SMS', recipient: { kind: 'MAIN' } }).expect(200);
    await waitForSends();
    const sms = (await messagesOf(d1.order.id)).find((m) => m.channel === 'SMS')!;
    expect(sms.bodyRedacted).toContain(`Order ${d1.order.shortCode}: 2 of 4 cylinders delivered. Did you get them? Reply 1 All received`);
    // WhatsApp keeps the plain one-segment words (its page shows the lines).
    const wa = await customerLinks(app).send(std.SA1, d1.order.id, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }).expect(200);
    expect(wa.body.message).toMatch(new RegExp(`^Ahmed Gas: Order ${d1.order.shortCode} delivered\\. Did you get it\\? Tap https://smartfleetpk\\.com/c/[0-9a-z]{26} Help: 03211234567$`));
  });

  it('CNF-059 a complete delivery reads as before; a link from before b1208 (no `ordered`) too', async () => {
    const d1 = await deliverX1(app, std);
    const text = textOf((await pageCalls(app).get(d1.token as string).expect(200)).text);
    expect(text).toContain('Delivered 2 × 11.8 kg 1 × 45.4 kg');
    expect(text).not.toMatch(/\d+ of \d+ ×/);
    // An old snapshot without `ordered`.
    await db().deliveryConfirmation.update({
      where: { orderId: d1.order.id },
      data: {
        snapshot: {
          v: 1,
          shop: { name: 'Ahmed Gas', phoneE164: '+923211234567' },
          orderNo: d1.order.shortCode,
          deliveredAt: new Date().toISOString(),
          delivered: [{ cylinderTypeId: std.sizes.kg11_8, size: '11.8 kg', count: 2 }],
          takenBack: [],
        },
      },
    });
    expect(textOf((await pageCalls(app).get(d1.token as string).expect(200)).text)).toContain('Delivered 2 × 11.8 kg Taken back None');
    // Issuing again changes nothing (idempotent).
    const again = await getTestPrisma().$transaction((tx) =>
      app.get(ConfirmationService).issueForDeliveredOrder(tx, { orderId: d1.order.id, stopId: d1.stopId, deliveredAt: new Date() }),
    );
    expect(again).toMatchObject({ created: false, messageId: null });
  });
});
