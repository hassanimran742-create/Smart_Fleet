/**
 * b1208 (change 8, cylinders.md §5.2 b, §5.5): adding cylinders by maker + stamped serial, `POST /cylinders/register`.
 * CYL-002 the shop adds one by QR and one typed; CYL-003 the refusals; CYL-004 "already", conflicts and two phones at
 * once; CYL-015 the switch "Shops add cylinders". No money anywhere.
 */
import type { INestApplication } from '@nestjs/common';
import { CustodyType, CylinderEventSource, CylinderEventType, CylinderState, DistributorStatus } from '@prisma/client';
import { createTestApp, forgetSettings } from '../../helpers/app';
import { describeDb } from '../../helpers/describe-db';
import { cylinderWorld, fieldCodes, messageOf, type CylinderWorld } from './support';

jest.setTimeout(180_000);

describeDb('b1208 cylinders: register by maker + serial (CYL-002, CYL-003, CYL-004, CYL-015)', () => {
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

  const lotOf = (holderId: string, distributorId: string, cylinderTypeId: string, state: CylinderState) =>
    w.db.inventoryLot.findUnique({ where: { inventory_unique: { holderType: CustodyType.STORE, holderId, distributorId, cylinderTypeId, state } } });

  it('CYL-002 the shop registers a cylinder by QR and one typed: label "ALP 240225", into its store, audited, no money', async () => {
    const { calls, std, db } = w;
    const ledger = await w.ledgerCount();
    const lotBefore = (await lotOf(std.DA.homeStoreId, std.DA.id, std.sizes.kg11_8, CylinderState.FULL))?.count ?? 0;

    const res = await calls
      .register(
        std.DA,
        w.batch(w.makers.ALP.id, [
          { serial: '240225', tareKg: 13.5, entryMethod: 'QR' },
          // Typed with the stamp word, and its own T.D.
          { serial: 's.no: 240226', tareKg: 13.6, testDate: '2026-01', entryMethod: 'TYPED' },
        ]),
      )
      .expect(201);
    const alp = { id: w.makers.ALP.id, name: 'Alpha Cylinders', shortName: 'ALP' };
    expect(res.body).toEqual({
      items: [
        {
          id: expect.any(String),
          label: 'ALP 240225',
          cylinderTypeId: std.sizes.kg11_8,
          sizeLabel: '11.8 kg',
          state: 'FULL',
          stamps: { maker: alp, serial: '240225', testDate: '2025-12', tareKg: 13.5, needsStamps: false, oldLabel: null },
          alreadyRegistered: false,
        },
        {
          id: expect.any(String),
          label: 'ALP 240226',
          cylinderTypeId: std.sizes.kg11_8,
          sizeLabel: '11.8 kg',
          state: 'FULL',
          stamps: { maker: alp, serial: '240226', testDate: '2026-01', tareKg: 13.6, needsStamps: false, oldLabel: null },
          alreadyRegistered: false,
        },
      ],
    });
    const [qr, typed] = res.body.items as Array<{ id: string }>;

    // The rows: maker + serial, T.D the month's first day, T.W, no old label; in Ahmed Gas Store.
    const row = await db.cylinder.findUniqueOrThrow({ where: { id: qr.id } });
    expect(row).toMatchObject({
      serial: '240225',
      serialNorm: '240225',
      makerId: w.makers.ALP.id,
      testDate: new Date('2025-12-01T00:00:00.000Z'),
      qrCode: null,
      shortNo: null,
      distributorId: std.DA.id,
      cylinderTypeId: std.sizes.kg11_8,
      custodyType: CustodyType.STORE,
      custodyId: std.DA.homeStoreId,
      state: CylinderState.FULL,
    });
    expect(Number(row.tareKg)).toBe(13.5);
    // One REGISTERED event each: SCAN for the QR read, TYPED for the typed serial; the shop user is the actor.
    for (const [cylinder, source] of [
      [qr, CylinderEventSource.SCAN],
      [typed, CylinderEventSource.TYPED],
    ] as const) {
      const events = await db.cylinderEvent.findMany({ where: { cylinderId: cylinder.id } });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        eventType: CylinderEventType.REGISTERED,
        source,
        toCustodyType: CustodyType.STORE,
        toCustodyId: std.DA.homeStoreId,
        actorUserId: std.DA.userId,
      });
      expect((await db.cylinder.findUniqueOrThrow({ where: { id: cylinder.id } })).lastEventId).toBe(events[0].id);
    }
    // The legacy lot counts them; the store's stock sees them.
    expect((await lotOf(std.DA.homeStoreId, std.DA.id, std.sizes.kg11_8, CylinderState.FULL))?.count).toBe(lotBefore + 2);
    const stock = await calls.get(std.DA, '/store/stock').expect(200);
    expect(stock.body.sizes.find((size: { sizeLabel: string }) => size.sizeLabel === '11.8 kg').byState.FULL).toBe(7);

    // One audit row, the shop user its actor.
    const audits = await db.auditLog.findMany({ where: { action: 'cylinders.bulk_register' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: std.DA.userId, resourceType: 'distributor', resourceId: std.DA.id, distributorId: std.DA.id });
    expect(audits[0].diff).toEqual({
      cylinderTypeId: std.sizes.kg11_8,
      count: 2,
      state: 'FULL',
      distributor: 'Ahmed Gas',
      makerId: w.makers.ALP.id,
      maker: 'Alpha Cylinders',
      testDate: '2025-12',
      labels: ['ALP 240225', 'ALP 240226'],
    });

    // The shop finds it by its label, its serial or a typed form of the label.
    for (const code of ['ALP 240225', 'alp-240225', '240225']) {
      const history = await calls.history(std.DA, code).expect(200);
      expect(history.body.cylinder).toMatchObject({ id: qr.id, code: '240225', shortNo: null, shortCode: 'ALP 240225' });
    }

    // The office registers for a shop by naming it, whatever the shop's status (Bilal Gas suspended).
    await db.distributor.update({ where: { id: std.DB.id }, data: { status: DistributorStatus.SUSPENDED } });
    const office = await calls
      .register(std.SA1, w.batch(w.makers.BET.id, [{ serial: '300001', tareKg: 14 }], { distributorId: std.DB.id, state: 'EMPTY' }))
      .expect(201);
    expect(office.body.items[0]).toMatchObject({ label: 'BET 300001', state: 'EMPTY', stamps: { tareKg: 14 } });
    const officeRow = await db.cylinder.findUniqueOrThrow({ where: { id: office.body.items[0].id }, include: { events: true } });
    expect(officeRow).toMatchObject({ distributorId: std.DB.id, custodyId: std.DB.homeStoreId, state: CylinderState.EMPTY });
    expect(officeRow.events).toEqual([expect.objectContaining({ source: CylinderEventSource.TYPED, actorUserId: std.SA1.id })]);

    expect(await w.ledgerCount()).toBe(ledger);
    await w.walletClean();
  });

  it('CYL-003 registration refuses a bad serial, month, tare, an archived maker, an unknown size, the wrong caller; nothing is written', async () => {
    const { calls, std, db } = w;
    const before = await db.cylinder.count();
    const audits = await db.auditLog.count();

    // Every field problem of the items at once.
    const many = await calls
      .register(
        std.DA,
        w.batch(
          w.makers.ALP.id,
          [
            { serial: 'https://maker.example/q/240225', tareKg: 13.5 },
            { serial: '250001', tareKg: 13.5, testDate: '1969-12' },
            { serial: '250002', tareKg: 13.5 },
            { serial: '25-00-02', tareKg: 13.5 },
            { serial: 'AB', tareKg: 13.5 },
          ],
          { testDate: `${new Date().getUTCFullYear() + 2}-01` },
        ),
      )
      .expect(400);
    expect(fieldCodes(many.body)).toEqual([
      'testDate:INVALID_TEST_DATE',
      'cylinders.0.serial:INVALID_SERIAL',
      'cylinders.1.testDate:INVALID_TEST_DATE',
      'cylinders.3.serial:DUPLICATE_ITEM',
      'cylinders.4.serial:INVALID_SERIAL',
    ]);
    expect(many.body.details.fields[1].message).toBe('Type the S.NO serial from the stamp.');
    // The body's own rules: a tare with two decimals, a month as typed, nothing to add.
    expect(fieldCodes((await calls.register(std.DA, w.batch(w.makers.ALP.id, [{ serial: '250003', tareKg: 13.25 }])).expect(400)).body)).toEqual([
      'cylinders.0.tareKg:INVALID_TARE',
    ]);
    expect(fieldCodes((await calls.register(std.DA, w.batch(w.makers.ALP.id, [{ serial: '250003', tareKg: 13.5 }], { testDate: '12.25' })).expect(400)).body)).toEqual([
      'testDate:INVALID_TEST_DATE',
    ]);
    expect(fieldCodes((await calls.register(std.DA, w.batch(w.makers.ALP.id, [])).expect(400)).body)).toEqual(['cylinders:TOO_FEW_ITEMS']);

    // Unknown maker or size: 404 with the field; an archived maker: 409 with its name.
    const unknown = '00000000-0000-4000-8000-000000000001';
    expect((await calls.register(std.DA, w.batch(unknown, [{ serial: '250003', tareKg: 13.5 }])).expect(404)).body).toMatchObject({
      code: 'NOT_FOUND',
      details: { field: 'makerId' },
    });
    expect(
      (await calls.register(std.DA, w.batch(w.makers.ALP.id, [{ serial: '250003', tareKg: 13.5 }], { cylinderTypeId: unknown })).expect(404)).body,
    ).toMatchObject({ code: 'NOT_FOUND', details: { field: 'cylinderTypeId' } });
    await calls.updateMaker(std.SA1, w.makers.BET.id, { isActive: false }).expect(200);
    const archived = await calls.register(std.DA, w.batch(w.makers.BET.id, [{ serial: '250003', tareKg: 13.5 }])).expect(409);
    expect(archived.body).toMatchObject({ code: 'CYLINDER_MAKER_ARCHIVED', details: { name: 'Beta Cylinders' }, message: 'Beta Cylinders is archived. Pick another maker.' });

    // The caller: a shop can't name a distributor; a shop not active is refused; a driver can't; the office must name one.
    expect(
      fieldCodes((await calls.register(std.DA, w.batch(w.makers.ALP.id, [{ serial: '250003', tareKg: 13.5 }], { distributorId: std.DB.id })).expect(400)).body),
    ).toEqual(['distributorId:NOT_ALLOWED']);
    for (const status of [DistributorStatus.PENDING, DistributorStatus.SUSPENDED]) {
      await db.distributor.update({ where: { id: std.DA.id }, data: { status } });
      const refused = await calls.register(std.DA, w.batch(w.makers.ALP.id, [{ serial: '250003', tareKg: 13.5 }]));
      expect({ status, answer: refused.status, code: refused.body.code }).toEqual({ status, answer: 403, code: 'DISTRIBUTOR_NOT_ACTIVE' });
    }
    await db.distributor.update({ where: { id: std.DA.id }, data: { status: DistributorStatus.ACTIVE } });
    expect((await calls.register(std.DR1, w.batch(w.makers.ALP.id, [{ serial: '250003', tareKg: 13.5 }])).expect(403)).body.code).toBe('PERMISSION_DENIED');
    expect(fieldCodes((await calls.register(std.SA1, w.batch(w.makers.ALP.id, [{ serial: '250003', tareKg: 13.5 }])).expect(400)).body)).toEqual([
      'distributorId:REQUIRED',
    ]);
    expect(
      (await calls.register(std.SA1, w.batch(w.makers.ALP.id, [{ serial: '250003', tareKg: 13.5 }], { distributorId: unknown })).expect(404)).body,
    ).toMatchObject({ code: 'NOT_FOUND', details: { field: 'distributorId' } });

    expect(await db.cylinder.count()).toBe(before);
    expect(await db.auditLog.count({ where: { action: 'cylinders.bulk_register' } })).toBe(0);
    expect(await db.auditLog.count()).toBe(audits + 1); // only the maker's archive
  });

  it('CYL-004 the same cylinder again is "already"; other stamps, another shop\'s or an old label are refused; two phones make one', async () => {
    const { calls, std, db } = w;
    const first = await calls.register(std.DA, w.batch(w.makers.ALP.id, [{ serial: '240225', tareKg: 13.5, entryMethod: 'QR' }])).expect(201);
    const id = first.body.items[0].id as string;
    const counts = async () => ({
      cylinders: await db.cylinder.count(),
      events: await db.cylinderEvent.count(),
      audits: await db.auditLog.count({ where: { action: 'cylinders.bulk_register' } }),
    });
    const after = await counts();

    // The same cylinder with the same stamps (a retry after a lost answer): 200 X-Already-Applied, nothing twice.
    const again = await calls.register(std.DA, w.batch(w.makers.ALP.id, [{ serial: ' 24 02 25 ', tareKg: 13.5, entryMethod: 'TYPED' }])).expect(200);
    expect(again.headers['x-already-applied']).toBe('true');
    expect(again.body.items).toEqual([expect.objectContaining({ id, label: 'ALP 240225', alreadyRegistered: true })]);
    expect(await counts()).toEqual(after);
    // With a new one in the batch: 201, items in body order.
    const mixed = await calls.register(std.DA, w.batch(w.makers.ALP.id, [{ serial: '240225', tareKg: 13.5 }, { serial: '240226', tareKg: 13.6 }])).expect(201);
    expect(mixed.body.items.map((item: { label: string; alreadyRegistered: boolean }) => [item.label, item.alreadyRegistered])).toEqual([
      ['ALP 240225', true],
      ['ALP 240226', false],
    ]);

    // Other stamps for the same maker + serial: a conflict, the shop's own (with its id).
    const other = await calls.register(std.DA, w.batch(w.makers.ALP.id, [{ serial: '240225', tareKg: 14 }])).expect(409);
    expect(other.body).toMatchObject({
      code: 'CYLINDER_ALREADY_REGISTERED',
      message: 'ALP 240225 is already added.',
      details: { label: 'ALP 240225', items: [{ index: 0, serial: '240225', label: 'ALP 240225', mine: true, needsStamps: false, cylinderId: id }] },
    });
    // Another shop's: not mine, no id. Nothing of the batch is written.
    const before = await counts();
    const theirs = await calls.register(std.DB, w.batch(w.makers.ALP.id, [{ serial: '260001', tareKg: 13 }, { serial: '240225', tareKg: 13.5 }])).expect(409);
    expect(theirs.body.details).toEqual({ label: 'ALP 240225', items: [{ index: 1, serial: '240225', label: 'ALP 240225', mine: false, needsStamps: false }] });
    expect(await counts()).toEqual(before);
    // An old label scanned here: its QR value names the old cylinder, which needs its stamps (PATCH …/stamps).
    const old = w.old[0];
    const label = await calls.register(std.DA, w.batch(w.makers.ALP.id, [{ serial: old.qrCode, tareKg: 15, entryMethod: 'QR' }])).expect(409);
    expect(label.body.details).toEqual({ label: 'AG-C0001', items: [{ index: 0, serial: old.qrCode, label: 'AG-C0001', mine: true, needsStamps: true, cylinderId: old.id }] });
    const otherShopsOld = await calls.register(std.DB, w.batch(w.makers.ALP.id, [{ serial: old.qrCode, tareKg: 15 }])).expect(409);
    expect(otherShopsOld.body.details.items).toEqual([{ index: 0, serial: old.qrCode, label: 'AG-C0001', mine: false, needsStamps: true }]);
    expect(await counts()).toEqual(before);

    // Two phones add one cylinder at the same moment: one cylinder, one REGISTERED event, one audit row.
    for (let round = 0; round < 5; round++) {
      const serial = `9${String(round).padStart(5, '0')}`;
      const body = w.batch(w.makers.BET.id, [{ serial, tareKg: 13.8, entryMethod: 'QR' }]);
      const answers = await Promise.all([calls.register(std.DA, body), calls.register(std.DA, body)]);
      expect({ round, statuses: answers.map((answer) => answer.status).sort() }).toEqual({ round, statuses: [200, 201] });
      const rows = await db.cylinder.findMany({ where: { makerId: w.makers.BET.id, serialNorm: serial }, include: { events: true } });
      expect(rows).toHaveLength(1);
      expect(rows[0].events).toHaveLength(1);
      expect(new Set(answers.map((answer) => answer.body.items[0].id))).toEqual(new Set([rows[0].id]));
    }
    await w.walletClean();
  });

  it('CYL-015 "Shops add cylinders" off refuses the shop (the app hides its button); the office still registers', async () => {
    const { calls, std } = w;
    const turn = async (value: boolean) => {
      await calls.patch(std.SA1, '/settings/cylinders.shopRegistration.enabled', { value, reason: 'Testing the shop registration switch' }).expect(200);
      forgetSettings(app);
    };
    const config = async () => (await calls.get(std.DA, '/app/config').expect(200)).body.features.addCylinders;
    expect(await config()).toBe(true);

    await turn(false);
    expect(await config()).toBe(false);
    const shop = await calls.register(std.DA, w.batch(w.makers.ALP.id, [{ serial: '240225', tareKg: 13.5 }])).expect(403);
    expect(shop.body.code).toBe('FEATURE_DISABLED');
    expect(shop.headers['x-feature-disabled']).toBe('addCylinders');
    const stamps = await calls.stamps(std.DA, w.old[0].id, { makerId: w.makers.ALP.id, serial: '770001', testDate: '2025-12', tareKg: 14 }).expect(403);
    expect(stamps.headers['x-feature-disabled']).toBe('addCylinders');
    // The office isn't behind the shops' switch.
    await calls.register(std.SA1, w.batch(w.makers.ALP.id, [{ serial: '240225', tareKg: 13.5 }], { distributorId: std.DA.id })).expect(201);
    await calls.stamps(std.SA1, w.old[0].id, { makerId: w.makers.ALP.id, serial: '770001', testDate: '2025-12', tareKg: 14 }).expect(200);

    await turn(true);
    expect(await config()).toBe(true);
    await calls.register(std.DA, w.batch(w.makers.ALP.id, [{ serial: '240226', tareKg: 13.6 }])).expect(201);
    expect(messageOf('FEATURE_DISABLED')).toBe(shop.body.message);
  });
});
