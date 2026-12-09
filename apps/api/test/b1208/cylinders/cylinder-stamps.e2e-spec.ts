/**
 * b1208 (change 8, cylinders.md §5.2 c, R9, R10): a cylinder's stamps, `PATCH /cylinders/:id/stamps`.
 * CYL-006 old AG-C labels keep working: adding stamps changes the label and the old QR and number still find it;
 * CYL-007 the shop fixes stamps only until the cylinder first moves, the office any time with a reason, audited.
 */
import type { INestApplication } from '@nestjs/common';
import { CustodyType, CylinderState } from '@prisma/client';
import { createTestApp } from '../../helpers/app';
import { describeDb } from '../../helpers/describe-db';
import { createOrder, createTrip, loadVan } from '../../helpers/runs';
import { cylinderWorld, fieldCodes, type CylinderWorld } from './support';

jest.setTimeout(180_000);

describeDb('b1208 cylinders: stamps (CYL-006, CYL-007)', () => {
  let app: INestApplication;
  let w: CylinderWorld;

  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(async () => {
    w = await cylinderWorld(app, { old: true, stamped: true });
  });

  afterAll(async () => {
    await app?.close();
  });

  /** Loads cylinders onto Kashif's van on a trip of Ahmed Gas (a fixture LOAD: their first move after registering). */
  async function moveOntoVan(...cylinderIds: string[]): Promise<void> {
    const order = await createOrder({ distributor: w.std.DA, client: w.std.C1, lines: [{ cylinderTypeId: w.std.sizes.kg11_8, fullCount: cylinderIds.length }] });
    const trip = await createTrip({ driver: w.std.DR1, distributor: w.std.DA, orders: [order] });
    await loadVan({ trip, driver: w.std.DR1, cylinders: cylinderIds.map((id) => ({ id })) });
  }

  const alp = () => ({ id: w.makers.ALP.id, name: 'Alpha Cylinders', shortName: 'ALP' });
  const lot = (cylinderTypeId: string) =>
    w.db.inventoryLot.findUnique({
      where: { inventory_unique: { holderType: CustodyType.STORE, holderId: w.std.DA.homeStoreId, distributorId: w.std.DA.id, cylinderTypeId, state: CylinderState.FULL } },
    });

  it('CYL-006 old AG-C labels keep working; adding stamps changes the label, and the old QR still finds it', async () => {
    const { calls, std, db } = w;
    const old = w.old[0];
    const ledger = await w.ledgerCount();

    // Before: an old label, its stamps still to add.
    const before = await calls.history(std.DA, 'AG-C0001').expect(200);
    expect(before.body.cylinder).toMatchObject({ shortCode: 'AG-C0001', code: old.qrCode, shortNo: 1 });
    expect(before.body.cylinder.stamps).toEqual({ maker: null, serial: null, testDate: null, tareKg: null, needsStamps: true, oldLabel: 'AG-C0001' });

    // The shop adds its stamps (as Add cylinders does after scanning the old label).
    const added = await calls.stamps(std.DA, old.id, { makerId: w.makers.ALP.id, serial: 'S.NO 770001', testDate: '2025-11', tareKg: 14.2 }).expect(200);
    expect(added.body).toEqual({
      id: old.id,
      label: 'ALP 770001',
      cylinderTypeId: std.sizes.kg11_8,
      sizeLabel: '11.8 kg',
      state: 'FULL',
      stamps: { maker: alp(), serial: '770001', testDate: '2025-11', tareKg: 14.2, needsStamps: false, oldLabel: 'AG-C0001' },
    });
    const row = await db.cylinder.findUniqueOrThrow({ where: { id: old.id } });
    expect(row).toMatchObject({ qrCode: old.qrCode, shortNo: 1, serial: '770001', serialNorm: '770001', makerId: w.makers.ALP.id });

    // Every old form still finds it, and so do the new label and the serial; the label is the maker's now.
    for (const [caller, code] of [
      [std.DA, 'AG-C0001'],
      [std.DA, '0001'],
      [std.DA, old.qrCode],
      [std.DA, 'ALP 770001'],
      [std.DA, '770001'],
      [std.SA1, 'AG-C0001'],
      [std.SA1, old.qrCode],
      [std.SA1, 'alp770001'],
    ] as const) {
      const history = await calls.history(caller, code).expect(200);
      expect({ code, id: history.body.cylinder.id, shortCode: history.body.cylinder.shortCode }).toEqual({ code, id: old.id, shortCode: 'ALP 770001' });
    }

    // Audited with the label and the stamps before and after (the old serial kept in "before").
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'cylinders.stamps' } });
    expect(audit).toMatchObject({ actorUserId: std.DA.userId, resourceType: 'cylinder', resourceId: old.id, distributorId: std.DA.id, reason: null });
    expect(audit.diff).toEqual({
      label: 'ALP 770001',
      before: { label: 'AG-C0001', maker: null, serial: old.serial, testDate: null, tareKg: null, size: '11.8 kg' },
      after: { label: 'ALP 770001', maker: 'ALP', serial: '770001', testDate: '2025-11', tareKg: 14.2, size: '11.8 kg' },
    });
    // The same stamps again: already applied, no write, no audit.
    const same = await calls.stamps(std.DA, old.id, { makerId: w.makers.ALP.id, serial: '770001', testDate: '2025-11', tareKg: 14.2 }).expect(200);
    expect(same.headers['x-already-applied']).toBe('true');
    expect(await db.auditLog.count({ where: { action: 'cylinders.stamps' } })).toBe(1);

    // An old cylinder out on a van still takes its stamps (stamps never move it); its holder doesn't change.
    const onVan = w.old[1];
    await moveOntoVan(onVan.id);
    const holder = await db.cylinder.findUniqueOrThrow({ where: { id: onVan.id }, select: { custodyType: true, custodyId: true, lastEventId: true } });
    await calls.stamps(std.DA, onVan.id, { makerId: w.makers.BET.id, serial: '770002', testDate: '2025-12', tareKg: 13.9 }).expect(200);
    expect(await db.cylinder.findUniqueOrThrow({ where: { id: onVan.id }, select: { custodyType: true, custodyId: true, lastEventId: true } })).toEqual(holder);

    // The office adds stamps to an old cylinder without a reason (nothing was set yet).
    await calls.stamps(std.SA2, w.old[2].id, { makerId: w.makers.BET.id, serial: '770003', testDate: '2025-12', tareKg: 13.7 }).expect(200);

    expect(await w.ledgerCount()).toBe(ledger);
    await w.walletClean();
  });

  it('CYL-007 the shop fixes stamps only before the first move; the office fixes them with a reason; size only in a store; audited', async () => {
    const { calls, std, db } = w;
    const id = w.stamped.ALP240225;

    // The shop's fix right after adding it (its last move is its REGISTERED event).
    const fixed = await calls.stamps(std.DA, id, { makerId: w.makers.ALP.id, serial: '240225', testDate: '2025-12', tareKg: 13.6 }).expect(200);
    expect(fixed.body).toMatchObject({ label: 'ALP 240225', stamps: { tareKg: 13.6 } });
    // A size change in the store, never moved: the lots move from 11.8 kg to 15 kg.
    const lots = { kg11_8: (await lot(std.sizes.kg11_8))?.count ?? 0, kg15: (await lot(std.sizes.kg15))?.count ?? 0 };
    const resized = await calls
      .stamps(std.DA, w.stamped.ALP240226, { makerId: w.makers.ALP.id, serial: '240226', testDate: '2025-12', tareKg: 13.6, cylinderTypeId: std.sizes.kg15 })
      .expect(200);
    expect(resized.body).toMatchObject({ cylinderTypeId: std.sizes.kg15, sizeLabel: '15 kg' });
    expect((await lot(std.sizes.kg11_8))?.count ?? 0).toBe(Math.max(0, lots.kg11_8 - 1));
    expect((await lot(std.sizes.kg15))?.count).toBe(lots.kg15 + 1);
    expect((await db.auditLog.findMany({ where: { action: 'cylinders.stamps', resourceId: w.stamped.ALP240226 } }))[0].diff).toMatchObject({
      before: { size: '11.8 kg' },
      after: { size: '15 kg' },
    });

    // After its first move the shop can't change it any more.
    await moveOntoVan(id);
    const locked = await calls.stamps(std.DA, id, { makerId: w.makers.ALP.id, serial: '240225', testDate: '2025-12', tareKg: 13.7 }).expect(409);
    expect(locked.body).toMatchObject({ code: 'CYLINDER_STAMPS_LOCKED', message: 'This cylinder has moved. Ask the office to fix it.' });

    // The office fixes it with a reason, audited before and after.
    expect(fieldCodes((await calls.stamps(std.SA1, id, { makerId: w.makers.ALP.id, serial: '240225', testDate: '2025-12', tareKg: 13.7 }).expect(400)).body)).toEqual([
      'reason:REQUIRED',
    ]);
    const office = await calls
      .stamps(std.SA1, id, { makerId: w.makers.ALP.id, serial: '240225', testDate: '2025-10', tareKg: 13.7, reason: 'T.D was misread' })
      .expect(200);
    expect(office.body.stamps).toMatchObject({ testDate: '2025-10', tareKg: 13.7 });
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'cylinders.stamps', resourceId: id, actorUserId: std.SA1.id } });
    expect(audit.reason).toBe('T.D was misread');
    expect(audit.diff).toMatchObject({
      label: 'ALP 240225',
      before: { label: 'ALP 240225', maker: 'ALP', serial: '240225', testDate: '2025-12', tareKg: 13.6 },
      after: { label: 'ALP 240225', maker: 'ALP', serial: '240225', testDate: '2025-10', tareKg: 13.7 },
    });
    // A size change off the store's shelf: the office is refused on the field, the shop is locked out.
    expect(
      fieldCodes(
        (
          await calls
            .stamps(std.SA1, id, { makerId: w.makers.ALP.id, serial: '240225', testDate: '2025-10', tareKg: 13.7, reason: 'Size check', cylinderTypeId: std.sizes.kg15 })
            .expect(400)
        ).body,
      ),
    ).toEqual(['cylinderTypeId:NOT_ALLOWED']);

    // Maker + serial belong to one cylinder; an archived maker can't be picked for another one.
    const taken = await calls.stamps(std.DA, w.stamped.BET240225, { makerId: w.makers.ALP.id, serial: '240-225', testDate: '2025-12', tareKg: 13.8 }).expect(409);
    expect(taken.body).toMatchObject({
      code: 'CYLINDER_ALREADY_REGISTERED',
      details: { label: 'ALP 240225', items: [{ index: 0, serial: '240-225', label: 'ALP 240225', mine: true, needsStamps: false, cylinderId: id }] },
    });
    await calls.updateMaker(std.SA1, w.makers.BET.id, { isActive: false }).expect(200);
    expect((await calls.stamps(std.DA, w.stamped.ALP240226, { makerId: w.makers.BET.id, serial: '240226', testDate: '2025-12', tareKg: 13.6 }).expect(409)).body).toMatchObject({
      code: 'CYLINDER_MAKER_ARCHIVED',
      details: { name: 'Beta Cylinders' },
    });
    // … but a cylinder of the archived maker keeps it when its other stamps are fixed.
    await calls.stamps(std.DA, w.stamped.BET240225, { makerId: w.makers.BET.id, serial: '240225', testDate: '2025-12', tareKg: 13.9 }).expect(200);

    // Who: another shop's or an unknown cylinder is 404 (as unknown); a driver is refused; a bad serial is 400.
    expect((await calls.stamps(std.DB, id, { makerId: w.makers.ALP.id, serial: '240225', testDate: '2025-12', tareKg: 13.5 }).expect(404)).body.code).toBe('NOT_FOUND');
    expect(
      (await calls.stamps(std.DA, '00000000-0000-4000-8000-000000000009', { makerId: w.makers.ALP.id, serial: '240225', testDate: '2025-12', tareKg: 13.5 }).expect(404)).body
        .code,
    ).toBe('NOT_FOUND');
    expect((await calls.stamps(std.DR1, id, { makerId: w.makers.ALP.id, serial: '240225', testDate: '2025-12', tareKg: 13.5 }).expect(403)).body.code).toBe(
      'PERMISSION_DENIED',
    );
    expect(fieldCodes((await calls.stamps(std.DA, w.stamped.BET240225, { makerId: w.makers.BET.id, serial: 'x', testDate: '2025-12', tareKg: 13.9 }).expect(400)).body)).toEqual([
      'serial:INVALID_SERIAL',
    ]);
    expect(fieldCodes((await calls.stamps(std.DA, w.stamped.BET240225, { makerId: w.makers.BET.id, serial: '240225', testDate: '2025-12', tareKg: 13.95 }).expect(400)).body)).toEqual([
      'tareKg:INVALID_TARE',
    ]);
    await w.walletClean();
  });

  it('CYL-007 two cylinders given one maker + serial at the same moment: one gets it, the other is told which cylinder has it', async () => {
    const { calls, std, db } = w;
    const pairs: Array<[string, string, string]> = [
      [w.old[0].id, w.old[1].id, '880001'],
      [w.old[2].id, w.old[3].id, '880002'],
      [w.old[4].id, w.stamped.ALP240226, '880003'],
    ];
    for (const [a, b, serial] of pairs) {
      const body = { makerId: w.makers.BET.id, serial, testDate: '2025-12', tareKg: 13.5 };
      const answers = await Promise.all([calls.stamps(std.DA, a, body), calls.stamps(std.DA, b, body)]);
      expect({ serial, statuses: answers.map((answer) => answer.status).sort() }).toEqual({ serial, statuses: [200, 409] });
      const won = answers.find((answer) => answer.status === 200)!;
      const lost = answers.find((answer) => answer.status === 409)!;
      // The refusal always carries its details (the label and the cylinder that has it), never a bare code.
      expect(lost.body).toMatchObject({
        code: 'CYLINDER_ALREADY_REGISTERED',
        message: `BET ${serial} is already added.`,
        details: { label: `BET ${serial}`, items: [{ index: 0, serial, label: `BET ${serial}`, mine: true, needsStamps: false, cylinderId: won.body.id }] },
      });
      expect(await db.cylinder.count({ where: { makerId: w.makers.BET.id, serialNorm: serial } })).toBe(1);
      expect(await db.auditLog.count({ where: { action: 'cylinders.stamps', resourceId: won.body.id } })).toBe(1);
      const loser = won.body.id === a ? b : a;
      expect(await db.auditLog.count({ where: { action: 'cylinders.stamps', resourceId: loser } })).toBe(0);
    }
    await w.walletClean();
  });
});
