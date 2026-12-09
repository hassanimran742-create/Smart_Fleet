/**
 * b1208 (change 8, cylinders.md §5.2 a, U-27.8): the makers the office keeps. CYL-001: add, rename, archive and
 * restore; the name (as its name key) and the short name unique; a short name is never a shop code, in both
 * directions (a new shop code can't take a maker's short name, active or archived, and the default code skips
 * it); the short name locked once a cylinder uses the maker; the shop's and the driver's lists. No money.
 */
import type { INestApplication } from '@nestjs/common';
import { createTestApp } from '../../helpers/app';
import { describeDb } from '../../helpers/describe-db';
import { createStampedCylinder } from '../../helpers/factories';
import { cylinderWorld, fieldCodes, messageOf, type CylinderWorld } from './support';

jest.setTimeout(180_000);

describeDb('b1208 cylinders: makers (CYL-001)', () => {
  let app: INestApplication;
  let w: CylinderWorld;

  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(async () => {
    w = await cylinderWorld(app);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('CYL-001 the office adds, renames, archives and restores makers; names unique; a shop code refused; short name locked once used', async () => {
    const { calls, std, db } = w;
    const ledger = await w.ledgerCount();

    // Add: the short name is upper-cased; the office's answer carries the count and the lock.
    const added = await calls.createMaker(std.SA1, { name: ' Fast Gas ', shortName: 'fas' }).expect(201);
    expect(added.body).toEqual({ id: expect.any(String), name: 'Fast Gas', shortName: 'FAS', isActive: true, cylinders: 0, shortNameLocked: false });
    const fas = added.body.id as string;
    expect(await db.cylinderMaker.findUniqueOrThrow({ where: { id: fas } })).toMatchObject({ nameKey: 'fastgas', shortName: 'FAS' });
    const created = await db.auditLog.findMany({ where: { action: 'cylinder_maker.create' } });
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ actorUserId: std.SA1.id, resourceType: 'cylinder_maker', resourceId: fas, diff: { name: 'Fast Gas', shortName: 'FAS' } });

    // The same maker again: answered as already there, nothing written.
    const again = await calls.createMaker(std.SA1, { name: 'Fast Gas', shortName: 'FAS' }).expect(200);
    expect(again.headers['x-already-applied']).toBe('true');
    expect(again.body.id).toBe(fas);
    expect(await db.auditLog.count({ where: { action: 'cylinder_maker.create' } })).toBe(1);

    // The name key is the name: "fast-gas" is Fast Gas; the short name is unique; a shop code is never one.
    const name = await calls.createMaker(std.SA1, { name: 'fast-GAS', shortName: 'FGX' }).expect(409);
    expect(name.body).toMatchObject({ code: 'CYLINDER_MAKER_NAME_TAKEN', details: { name: 'Fast Gas' }, message: "There's already a maker called Fast Gas." });
    const short = await calls.createMaker(std.SA1, { name: 'Faster Gas', shortName: 'FAS' }).expect(409);
    expect(short.body).toMatchObject({ code: 'CYLINDER_MAKER_SHORT_TAKEN', details: { shortName: 'FAS' } });
    const shopCode = await calls.createMaker(std.SA1, { name: 'Ag Industries', shortName: 'ag' }).expect(409);
    expect(shopCode.body).toMatchObject({ code: 'CYLINDER_MAKER_SHORT_TAKEN', details: { shortName: 'AG' }, message: messageOf('CYLINDER_MAKER_SHORT_TAKEN', { shortName: 'AG' }) });
    expect(fieldCodes((await calls.createMaker(std.SA1, { name: 'Gas One', shortName: '1GO' }).expect(400)).body)).toEqual(['shortName:INVALID_FORMAT']);
    expect(fieldCodes((await calls.createMaker(std.SA1, { name: '--', shortName: 'DSH' }).expect(400)).body)).toEqual(['name:INVALID_FORMAT']);
    expect(await db.cylinderMaker.count()).toBe(3);

    // Rename and change the short name while no cylinder uses it: changed fields only in the audit.
    const renamed = await calls.updateMaker(std.SA1, fas, { name: 'Fast Gas Co' }).expect(200);
    expect(renamed.body).toMatchObject({ id: fas, name: 'Fast Gas Co', shortName: 'FAS', isActive: true });
    const reshort = await calls.updateMaker(std.SA1, fas, { shortName: 'fgc' }).expect(200);
    expect(reshort.body.shortName).toBe('FGC');
    const updates = await db.auditLog.findMany({ where: { action: 'cylinder_maker.update' }, orderBy: { createdAt: 'asc' } });
    expect(updates.map((row) => row.diff)).toEqual([
      { name: 'Fast Gas Co', before: { name: 'Fast Gas' }, after: { name: 'Fast Gas Co' } },
      { name: 'Fast Gas Co', before: { shortName: 'FAS' }, after: { shortName: 'FGC' } },
    ]);
    // Nothing changes: already applied, no audit row.
    const same = await calls.updateMaker(std.SA1, fas, { name: 'Fast Gas Co', shortName: 'FGC', isActive: true }).expect(200);
    expect(same.headers['x-already-applied']).toBe('true');
    expect(await db.auditLog.count({ where: { action: 'cylinder_maker.update' } })).toBe(2);
    // A rename onto another maker's name, or a short name another maker or a shop has.
    expect((await calls.updateMaker(std.SA1, fas, { name: 'alpha cylinders' }).expect(409)).body).toMatchObject({
      code: 'CYLINDER_MAKER_NAME_TAKEN',
      details: { name: 'Alpha Cylinders' },
    });
    expect((await calls.updateMaker(std.SA1, fas, { shortName: 'BET' }).expect(409)).body.code).toBe('CYLINDER_MAKER_SHORT_TAKEN');
    expect((await calls.updateMaker(std.SA1, fas, { shortName: 'BG' }).expect(409)).body).toMatchObject({ code: 'CYLINDER_MAKER_SHORT_TAKEN', details: { shortName: 'BG' } });

    // Archive and restore: no confirm, it can be undone; an archived maker leaves the lists.
    const archived = await calls.updateMaker(std.SA1, fas, { isActive: false }).expect(200);
    expect(archived.body.isActive).toBe(false);
    const officeList = (await calls.makers(std.SA1).expect(200)).body as Array<{ shortName: string; isActive: boolean }>;
    expect(officeList.map((maker) => maker.shortName)).toEqual(['ALP', 'BET']);
    const withArchived = (await calls.makers(std.SA1, { includeArchived: true }).expect(200)).body as Array<{ shortName: string; isActive: boolean }>;
    expect(withArchived.map((maker) => [maker.shortName, maker.isActive])).toEqual([
      ['ALP', true],
      ['BET', true],
      ['FGC', false],
    ]);
    expect(((await calls.makers(std.DA, { includeArchived: true }).expect(200)).body as Array<{ shortName: string }>).map((maker) => maker.shortName)).toEqual([
      'ALP',
      'BET',
    ]);
    const restored = await calls.updateMaker(std.SA1, fas, { isActive: true }).expect(200);
    expect(restored.body.isActive).toBe(true);
    expect((await db.auditLog.findMany({ where: { action: 'cylinder_maker.update' }, orderBy: { createdAt: 'asc' } })).slice(-2).map((row) => row.diff)).toEqual([
      { name: 'Fast Gas Co', before: { isActive: true }, after: { isActive: false } },
      { name: 'Fast Gas Co', before: { isActive: false }, after: { isActive: true } },
    ]);

    // Locked once a cylinder uses the maker: the short name stays; the name may still change.
    await createStampedCylinder(db, { distributorId: std.DA.id, makerId: w.makers.ALP.id, serial: '240225', cylinderTypeId: std.sizes.kg11_8, testDate: '2025-12', tareKg: 13.5 });
    const locked = await calls.updateMaker(std.SA1, w.makers.ALP.id, { shortName: 'ALX' }).expect(409);
    expect(locked.body).toMatchObject({ code: 'CYLINDER_MAKER_SHORT_LOCKED', details: { shortName: 'ALP' }, message: 'ALP is on cylinders already, so it stays.' });
    const alp = await calls.updateMaker(std.SA1, w.makers.ALP.id, { name: 'Alpha Cylinders Ltd' }).expect(200);
    expect(alp.body).toMatchObject({ name: 'Alpha Cylinders Ltd', shortName: 'ALP', cylinders: 1, shortNameLocked: true });

    // Unknown or malformed ids.
    expect((await calls.updateMaker(std.SA1, '00000000-0000-4000-8000-000000000000', { name: 'Ghost' }).expect(404)).body.code).toBe('NOT_FOUND');
    expect((await calls.updateMaker(std.SA1, 'nope', { name: 'Ghost' }).expect(404)).body.code).toBe('NOT_FOUND');
    expect(fieldCodes((await calls.updateMaker(std.SA1, fas, {}).expect(400)).body)).toEqual(['name:REQUIRED']);

    // No money anywhere.
    expect(await w.ledgerCount()).toBe(ledger);
    await w.walletClean();
  });

  it('CYL-001 a shop sees the active makers, its own most-used first; a driver by name; the office every count', async () => {
    const { calls, std, db } = w;
    const cherry = (await calls.createMaker(std.SA1, { name: 'Cherry Gas', shortName: 'CHE' }).expect(201)).body.id as string;
    const stamp = (distributorId: string, makerId: string, serial: string) =>
      createStampedCylinder(db, { distributorId, makerId, serial, cylinderTypeId: std.sizes.kg11_8, testDate: '2025-12', tareKg: 13.5 });
    // Ahmed Gas: 2 BET, 1 ALP; Bilal Gas: 3 Cherry.
    await stamp(std.DA.id, w.makers.BET.id, '100001');
    await stamp(std.DA.id, w.makers.BET.id, '100002');
    await stamp(std.DA.id, w.makers.ALP.id, '100003');
    for (const serial of ['200001', '200002', '200003']) await stamp(std.DB.id, cherry, serial);

    const shop = (await calls.makers(std.DA).expect(200)).body;
    expect(shop).toEqual([
      { id: w.makers.BET.id, name: 'Beta Cylinders', shortName: 'BET', isActive: true },
      { id: w.makers.ALP.id, name: 'Alpha Cylinders', shortName: 'ALP', isActive: true },
      { id: cherry, name: 'Cherry Gas', shortName: 'CHE', isActive: true },
    ]);
    expect(((await calls.makers(std.DB).expect(200)).body as Array<{ shortName: string }>).map((maker) => maker.shortName)).toEqual(['CHE', 'ALP', 'BET']);
    expect((await calls.makers(std.DR1).expect(200)).body).toEqual([
      { id: w.makers.ALP.id, name: 'Alpha Cylinders', shortName: 'ALP', isActive: true },
      { id: w.makers.BET.id, name: 'Beta Cylinders', shortName: 'BET', isActive: true },
      { id: cherry, name: 'Cherry Gas', shortName: 'CHE', isActive: true },
    ]);
    expect((await calls.makers(std.SA2).expect(200)).body).toEqual([
      { id: w.makers.ALP.id, name: 'Alpha Cylinders', shortName: 'ALP', isActive: true, cylinders: 1, shortNameLocked: true },
      { id: w.makers.BET.id, name: 'Beta Cylinders', shortName: 'BET', isActive: true, cylinders: 2, shortNameLocked: true },
      { id: cherry, name: 'Cherry Gas', shortName: 'CHE', isActive: true, cylinders: 3, shortNameLocked: true },
    ]);
    // An archived maker isn't offered to shops; its cylinders keep it.
    await calls.updateMaker(std.SA1, cherry, { isActive: false }).expect(200);
    expect(((await calls.makers(std.DB).expect(200)).body as Array<{ shortName: string }>).map((maker) => maker.shortName)).toEqual(['ALP', 'BET']);
    expect(await db.cylinder.count({ where: { makerId: cherry } })).toBe(3);
  });

  it("CYL-001 a new shop code can't take a maker's short name, active or archived, and the default code skips it (U-27.8)", async () => {
    const { calls, std, db } = w;
    const body = (over: Record<string, unknown>) => ({
      phone: '0321 5550001',
      name: 'Nadeem Akhtar',
      businessName: 'City Gas',
      store: { name: 'City Gas Store', address: '12 Main Boulevard', lat: 31.51, lng: 74.21 },
      ...over,
    });
    const before = await db.distributor.count();

    // POST /distributors with a maker's short name: 409 DISTRIBUTOR_CODE_IN_USE, the existing code and words.
    const alp = await calls.post(std.SA1, '/distributors', body({ code: 'ALP' })).expect(409);
    expect(alp.body).toMatchObject({ code: 'DISTRIBUTOR_CODE_IN_USE', details: { code: 'ALP' }, message: 'Another shop already uses the code ALP.' });
    // An archived maker's short name too.
    await calls.updateMaker(std.SA1, w.makers.BET.id, { isActive: false }).expect(200);
    expect((await calls.post(std.SA1, '/distributors', body({ code: 'BET' })).expect(409)).body).toMatchObject({ code: 'DISTRIBUTOR_CODE_IN_USE', details: { code: 'BET' } });
    expect(await db.distributor.count()).toBe(before);

    // The default code skips a maker's short name: "Alpha Lahore Petroleum" would be ALP, so it is ALP2.
    const made = await calls.post(std.SA1, '/distributors', body({ businessName: 'Alpha Lahore Petroleum' })).expect(201);
    expect(made.body.code).toBe('ALP2');

    // PATCH /distributors/:id/code (before the first order) refuses a maker's short name, archived or not.
    for (const code of ['ALP', 'BET']) {
      const res = await calls.patch(std.SA1, `/distributors/${made.body.id}/code`, { code }).expect(409);
      expect(res.body).toMatchObject({ code: 'DISTRIBUTOR_CODE_IN_USE', details: { code } });
    }
    expect((await calls.patch(std.SA1, `/distributors/${made.body.id}/code`, { code: 'ALQ' }).expect(200)).body.code).toBe('ALQ');

    // And the other way: a maker can't take a shop's code.
    expect((await calls.createMaker(std.SA1, { name: 'Alq Cylinders', shortName: 'ALQ' }).expect(409)).body).toMatchObject({
      code: 'CYLINDER_MAKER_SHORT_TAKEN',
      details: { shortName: 'ALQ' },
    });
  });

  it('CYL-001 a maker and a shop asking for the same code at the same moment: only one gets it (one shared lock)', async () => {
    const { calls, std, db } = w;
    for (let round = 0; round < 3; round++) {
      const code = `XY${round}`;
      const [maker, shop] = await Promise.all([
        calls.createMaker(std.SA1, { name: `Xylo ${round}`, shortName: code }),
        calls.post(std.SA1, '/distributors', {
          phone: `0321 555000${round + 2}`,
          name: 'Race Owner',
          businessName: `Race Gas ${round}`,
          code,
          store: { name: `Race Store ${round}`, address: 'Race Road', lat: 31.51, lng: 74.21 },
        }),
      ]);
      const won = [maker.status === 201, shop.status === 201].filter(Boolean).length;
      expect({ round, won }).toEqual({ round, won: 1 });
      const lost = maker.status === 201 ? shop : maker;
      expect(lost.status).toBe(409);
      expect(['DISTRIBUTOR_CODE_IN_USE', 'CYLINDER_MAKER_SHORT_TAKEN']).toContain(lost.body.code);
      const makers = await db.cylinderMaker.count({ where: { shortName: code } });
      const shops = await db.distributor.count({ where: { code } });
      expect(makers + shops).toBe(1);
    }
  });
});
