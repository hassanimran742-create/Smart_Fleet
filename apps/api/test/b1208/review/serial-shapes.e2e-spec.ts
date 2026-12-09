/**
 * b1208 review SRV-4 (part 1; part 2 is the spec's own R3 order and stays): a stamped serial shaped like a full old
 * number ("LPG-C12345") was accepted, then could never be scanned, typed by its label or found by the office
 * (probe zz-rv1-srv4, step 3 of the resolver decided NONE). Now:
 * - registration and stamps refuse a serial whose display form, or its label with the maker ("ALP 1-C12345"),
 *   reads as a full old number: 400 VALIDATION_FAILED, field code INVALID_SERIAL, "Type the S.NO without the dash";
 *   the same serial without the dash is accepted;
 * - the resolver falls through from step 3 to the serial step when no old label has that number, so a cylinder
 *   stored before the fix is still found by its QR (the serial), its serial typed, its label and the office search.
 */
import type { INestApplication } from '@nestjs/common';
import { createTestApp } from '../../helpers/app';
import { describeDb } from '../../helpers/describe-db';
import { createStampedCylinder } from '../../helpers/factories';
import { resolveCylinder } from '../../../src/modules/custody/cylinder-codes';
import { cylinderWorld, fieldCodes, type CylinderWorld } from '../cylinders/support';

jest.setTimeout(180_000);

const WORDS = 'This looks like an old label. Type the S.NO without the dash.';

describeDb('b1208 review SRV-4: serials shaped like an old number', () => {
  let app: INestApplication;
  let w: CylinderWorld;

  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(async () => {
    w = await cylinderWorld(app, { old: true });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('CYL-018 RV-SRV-4 registration refuses a serial that reads as an old number (alone or as its label) with INVALID_SERIAL; without the dash it registers', async () => {
    const { calls, std, db } = w;
    const before = await db.cylinder.count();
    const refused = await calls
      .register(
        std.DA,
        w.batch(w.makers.ALP.id, [
          { serial: 'LPG-C12345', tareKg: 13.5, entryMethod: 'QR' }, // the display form: shop LPG's old number
          { serial: '1-C12345', tareKg: 13.5 }, // its label "ALP 1-C12345": shop ALP1's old number
          { serial: '250010', tareKg: 13.5 },
        ]),
      )
      .expect(400);
    expect(refused.body.code).toBe('VALIDATION_FAILED');
    expect(fieldCodes(refused.body)).toEqual(['cylinders.0.serial:INVALID_SERIAL', 'cylinders.1.serial:INVALID_SERIAL']);
    expect(refused.body.details.fields.map((f: { message: string }) => f.message)).toEqual([WORDS, WORDS]);
    expect(await db.cylinder.count()).toBe(before);
    // The office's batch (with distributorId) is refused the same way.
    const office = await calls.register(std.SA1, { ...w.batch(w.makers.BET.id, [{ serial: 'lpg-c12345', tareKg: 13.5 }]), distributorId: std.DB.id }).expect(400);
    expect(fieldCodes(office.body)).toEqual(['cylinders.0.serial:INVALID_SERIAL']);

    // Typed without the dash: plain serials, registered, and their QR (the serial) finds them.
    const ok = await calls
      .register(
        std.DA,
        w.batch(w.makers.ALP.id, [
          { serial: 'LPGC12345', tareKg: 13.5 },
          { serial: '1C12345', tareKg: 13.5 },
        ]),
      )
      .expect(201);
    expect(ok.body.items.map((item: { label: string }) => item.label)).toEqual(['ALP LPGC12345', 'ALP 1C12345']);
    const ctx = { id: std.DA.id, code: 'AG' };
    expect(await resolveCylinder(db, { code: 'LPGC12345', how: 'QR', context: ctx })).toEqual({ kind: 'FOUND', cylinderId: ok.body.items[0].id });
  });

  it('CYL-018 RV-SRV-4 stamps refuse such a serial too, for the shop and the office; without the dash they are added', async () => {
    const { calls, std, db } = w;
    const target = w.old[0];
    const stamps = { makerId: w.makers.ALP.id, testDate: '2025-12', tareKg: 13.5 };
    for (const serial of ['LPG-C12345', '1-C12345']) {
      const res = await calls.stamps(std.DA, target.id, { ...stamps, serial }).expect(400);
      expect([serial, fieldCodes(res.body), res.body.details.fields[0].message]).toEqual([serial, ['serial:INVALID_SERIAL'], WORDS]);
    }
    // With another field problem, all at once.
    const both = await calls.stamps(std.SA1, target.id, { ...stamps, serial: 'LPG-C12345', testDate: '1969-12' }).expect(400);
    expect(fieldCodes(both.body)).toEqual(['serial:INVALID_SERIAL', 'testDate:INVALID_TEST_DATE']);
    expect(await db.cylinder.findUniqueOrThrow({ where: { id: target.id }, select: { makerId: true } })).toEqual({ makerId: null });
    // Without the dash: added; the old label and the new label both find it.
    const added = await calls.stamps(std.DA, target.id, { ...stamps, serial: 'LPGC12345' }).expect(200);
    expect(added.body.label).toBe('ALP LPGC12345');
    const ctx = { id: std.DA.id, code: 'AG' };
    expect(await resolveCylinder(db, { code: 'ALP LPGC12345', how: 'LOOKUP', context: ctx })).toEqual({ kind: 'FOUND', cylinderId: target.id });
    expect(await resolveCylinder(db, { code: target.shortCode, how: 'TYPED', context: ctx })).toEqual({ kind: 'FOUND', cylinderId: target.id });
  });

  it('CYL-018 RV-SRV-4 a cylinder stored before the fix with serial "LPG-C12345" is found by its QR, its serial typed, its label and the office search', async () => {
    const { calls, std, db } = w;
    const stored = await createStampedCylinder(db, {
      distributorId: std.DA.id,
      makerId: w.makers.ALP.id,
      serial: 'LPG-C12345',
      cylinderTypeId: std.sizes.kg11_8,
      testDate: '2025-12',
      tareKg: 13.5,
      registered: { actorUserId: std.DA.userId, source: 'SCAN' },
    });
    const found = { kind: 'FOUND', cylinderId: stored.id };
    const ctx = { id: std.DA.id, code: 'AG' };
    // Its QR (the office sticker holds the serial) read by a driver of the shop, and typed.
    expect(await resolveCylinder(db, { code: 'LPG-C12345', how: 'QR', context: ctx })).toEqual(found);
    expect(await resolveCylinder(db, { code: 'LPG-C12345', how: 'TYPED', context: ctx })).toEqual(found);
    // Its label, typed or sent by the website, with the shop's context and the office's (none).
    expect(await resolveCylinder(db, { code: 'ALP LPG-C12345', how: 'LOOKUP', context: ctx })).toEqual(found);
    expect(await resolveCylinder(db, { code: 'ALP LPG-C12345', how: 'LOOKUP', context: null })).toEqual(found);
    expect(await resolveCylinder(db, { code: 'LPG-C12345', how: 'LOOKUP', context: null })).toEqual(found);
    // The history route of the shop and the office.
    expect((await calls.history(std.DA, 'LPG-C12345').expect(200)).body.cylinder.id).toBe(stored.id);
    expect((await calls.history(std.DA, 'ALP LPG-C12345').expect(200)).body.cylinder.id).toBe(stored.id);
    expect((await calls.history(std.SA1, 'ALP LPG-C12345').expect(200)).body.cylinder.id).toBe(stored.id);
    // The form without the dash still finds it; an old label of the shop is still found first by its number.
    expect(await resolveCylinder(db, { code: 'LPGC12345', how: 'QR', context: ctx })).toEqual(found);
    expect(await resolveCylinder(db, { code: w.old[2].shortCode, how: 'TYPED', context: ctx })).toEqual({ kind: 'FOUND', cylinderId: w.old[2].id });
    // Another shop's old number that no stamped serial matches stays unknown, as before.
    expect(await resolveCylinder(db, { code: 'BG-C0001', how: 'TYPED', context: ctx })).toEqual({ kind: 'NONE' });
  });
});
