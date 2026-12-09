/**
 * [Inc 2] Cylinder history and the responsible driver (API_CONTRACT §9.2, §9.4, G06-02), registration
 * (§9.5) and the reserved custody settings (§6): HLD-013 to HLD-017. b1208 (change 8): the history's `:code` goes
 * through the one resolver (a serial, a label "ALP 240225", an old number or QR value), one serial of two makers
 * asks which maker (409 CYLINDER_PICK_MAKER, `?makerId=`), and the answer carries the label, the stamps and the
 * owning shop (STR-012, the office's Find cylinder).
 */
import type { INestApplication } from '@nestjs/common';
import { createTestApp } from '../../helpers/app';
import { resetDb } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { createStampedCylinder } from '../../helpers/factories';
import { buildWorld, X1, type PlacedOrder, type Trip, type World } from './support/world';

jest.setTimeout(180_000);

describeDb('inc2 scan: cylinder history, registration and custody settings', () => {
  let app: INestApplication;
  let w: World;

  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb();
    w = await buildWorld(app);
  });

  afterAll(async () => {
    await app?.close();
  });

  /** DR1 delivers X1 (AG-C0001, AG-C0002, AG-C0031) and finishes the run. */
  async function dr1Delivers(): Promise<{ x1: PlacedOrder; t1: Trip }> {
    const { std, scans } = w;
    const x1 = await w.placeOrder(X1);
    const t1 = await w.assign(x1, std.DR1);
    await w.load(std.DR1, t1, [1, 2, 31]);
    await w.doneLoading(std.DR1, t1);
    await w.hand(std.DR1, t1, x1, [1, 2, 31]);
    expect((await w.finishVisit(std.DR1, t1, x1)).status).toBe(200);
    await scans.finishTrip(std.DR1, t1.id, {}).expect(200);
    return { x1, t1 };
  }

  /** A later order for Sana on DR2's run, where DR2 takes AG-C0001 back as Empty. */
  async function dr2TakesBack(): Promise<{ later: PlacedOrder; t2: Trip }> {
    const later = await w.placeOrder([{ size: '11.8', full: 1, back: 1 }]);
    const t2 = await w.assign(later, w.std.DR2);
    await w.load(w.std.DR2, t2, [4]);
    await w.doneLoading(w.std.DR2, t2);
    await w.takeBack(w.std.DR2, t2, later, 1, 'EMPTY');
    return { later, t2 };
  }

  it('HLD-013 The responsible driver is the last one who scanned the cylinder onto a van', async () => {
    const { std, scans } = w;
    const history = async () => (await scans.cylinderHistory(std.DA, 'AG-C0001').expect(200)).body;

    const x1 = await w.placeOrder(X1);
    const t1 = await w.assign(x1, std.DR1);
    await w.load(std.DR1, t1, [1]);
    expect((await history()).holder).toMatchObject({ type: 'VEHICLE', label: 'LEA-101', responsible: { name: 'Kashif', role: 'DRIVER', userId: std.DR1.userId } });

    await w.load(std.DR1, t1, [2, 31]);
    await w.doneLoading(std.DR1, t1);
    await w.hand(std.DR1, t1, x1, [1, 2, 31]);
    expect((await w.finishVisit(std.DR1, t1, x1)).status).toBe(200);
    await scans.finishTrip(std.DR1, t1.id, {}).expect(200);
    expect((await history()).holder).toMatchObject({ type: 'CLIENT', label: 'Sana', responsible: { name: 'Kashif', role: 'DRIVER' } });

    await dr2TakesBack();
    const taken = await history();
    expect(taken.holder).toMatchObject({ type: 'VEHICLE', label: 'LEB-202', responsible: { name: 'Imran', role: 'DRIVER' } });
    const takeBack = taken.events.find((e: { action: string }) => e.action === 'PICKED_UP_EMPTY');
    expect(takeBack.actor).toEqual({ name: 'Imran', role: 'DRIVER' });
    for (const event of taken.events) expect(event.actor).toMatchObject({ name: expect.any(String), role: expect.any(String) });

    expect((await w.receive(1)).status).toBe(201);
    expect((await history()).holder).toEqual({ type: 'STORE', label: 'Ahmed Gas Store', since: expect.any(String), responsible: null });
  });

  it('HLD-014 Holder history lists every move in order with who, where, order, source and state', async () => {
    const { std, scans } = w;
    const { x1 } = await dr1Delivers();
    const { later } = await dr2TakesBack();
    await scans.storeScan(std.DA, { code: '0001', entryMethod: 'TYPED' }).expect(201);

    const res = await scans.cylinderHistory(std.DA, 'AG-C0001').expect(200);
    expect(res.body.cylinder).toMatchObject({ shortCode: 'AG-C0001', shortNo: 1, size: { label: '11.8 kg' }, state: 'EMPTY' });
    // b1208: an old label's stamps are still to add; the owning shop is named.
    expect(res.body.cylinder.stamps).toEqual({ maker: null, serial: null, testDate: null, tareKg: null, needsStamps: true, oldLabel: 'AG-C0001' });
    expect(res.body.cylinder.distributor).toEqual({ id: std.DA.id, code: 'AG', businessName: 'Ahmed Gas' });
    expect(res.body.holder).toMatchObject({ type: 'STORE', label: 'Ahmed Gas Store' });
    const moves = res.body.events.map((e: Record<string, unknown>) => ({
      action: e.action,
      actor: (e.actor as { name: string }).name,
      role: (e.actor as { role: string }).role,
      from: e.from,
      to: e.to,
      order: (e.order as { shortCode: string } | null)?.shortCode ?? null,
      source: e.source,
      returnState: e.returnState,
      refill: e.refill,
    }));
    expect(moves).toEqual([
      { action: 'REGISTERED', actor: 'Owner', role: 'SUPER_ADMIN', from: null, to: 'Ahmed Gas Store', order: null, source: 'REGISTRATION', returnState: null, refill: null },
      { action: 'SCAN_OUT', actor: 'Kashif', role: 'DRIVER', from: 'Ahmed Gas Store', to: 'LEA-101', order: null, source: 'SCAN', returnState: null, refill: null },
      { action: 'DELIVERED', actor: 'Kashif', role: 'DRIVER', from: 'LEA-101', to: 'Sana', order: x1.shortCode, source: 'SCAN', returnState: null, refill: null },
      { action: 'PICKED_UP_EMPTY', actor: 'Imran', role: 'DRIVER', from: 'Sana', to: 'LEB-202', order: later.shortCode, source: 'SCAN', returnState: 'EMPTY', refill: null },
      { action: 'SCAN_IN', actor: 'Ahmed Gas', role: 'DISTRIBUTOR', from: 'LEB-202', to: 'Ahmed Gas Store', order: null, source: 'TYPED', returnState: null, refill: null },
    ]);
    const text = JSON.stringify(res.body);
    for (const secret of ['passwordHash', 'cnic', 'tokenHash', 'codeHash']) expect(text).not.toContain(secret);
  });

  it('HLD-015 Another distributor can\'t read a cylinder\'s history', async () => {
    const { std, scans } = w;
    await w.bg(1);
    const strip = (body: Record<string, unknown>) => ({ statusCode: body.statusCode, code: body.code, message: body.message, details: body.details });
    const theirs = await scans.cylinderHistory(std.DB, 'AG-C0001');
    const nobody = await scans.cylinderHistory(std.DB, 'AG-C0999');
    expect(theirs.status).toBe(404);
    expect(strip(theirs.body)).toEqual(strip(nobody.body));
    expect(theirs.body.code).toBe('NOT_FOUND');
    const byId = await w.as(std.DB).get(`/custody/cylinders/${w.ag(1).id}/history`);
    expect(byId.status).toBe(404);
    expect(byId.body.code).toBe('NOT_FOUND');

    const own = await scans.cylinderHistory(std.DB, 'BG-C0001').expect(200);
    expect(own.body.cylinder.shortCode).toBe('BG-C0001');
    await scans.cylinderHistory(std.SA2, 'AG-C0001').expect(200);
    await scans.cylinderHistory(std.DA, 'AG-C0001').expect(200);
    // The office needs the full number or the QR value; a bare number names no shop.
    await scans.cylinderHistory(std.SA2, w.ag(1).qrCode).expect(200);
    expect((await scans.cylinderHistory(std.SA2, '0001')).status).toBe(404);

    for (const res of [await scans.cylinderHistory(std.DR1, 'AG-C0001'), await w.as(std.DR1).get(`/custody/cylinders/${w.ag(1).id}/history`)]) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('PERMISSION_DENIED');
    }

    // b1208: a cylinder of Ahmed Gas's registered by maker + serial is unknown to Bilal Gas by its label or serial,
    // even with the maker named; the office's which-maker question names the makers only, never a shop.
    const stamp = (makerId: string) =>
      createStampedCylinder(w.db, { distributorId: std.DA.id, makerId, serial: '240225', cylinderTypeId: std.sizes.kg11_8, testDate: '2025-12', tareKg: 13.5 });
    const alp = await stamp(std.makers.ALP.id);
    await stamp(std.makers.BET.id);
    for (const [code, makerId] of [
      ['ALP 240225', undefined],
      ['240225', undefined],
      ['240225', std.makers.ALP.id],
    ] as const) {
      const res = await w.as(std.DB).get(`/cylinders/${encodeURIComponent(code)}/history${makerId ? `?makerId=${makerId}` : ''}`);
      expect({ typed: code, makerId, answer: strip(res.body), status: res.status }).toEqual({ typed: code, makerId, answer: strip(nobody.body), status: 404 });
    }
    const question = await scans.cylinderHistory(std.SA2, '240225').expect(409);
    expect(question.body).toMatchObject({
      code: 'CYLINDER_PICK_MAKER',
      message: 'More than one maker uses this serial. Pick the maker.',
      details: {
        serial: '240225',
        makers: [
          { id: std.makers.ALP.id, name: 'Alpha Cylinders', shortName: 'ALP' },
          { id: std.makers.BET.id, name: 'Beta Cylinders', shortName: 'BET' },
        ],
      },
    });
    expect(JSON.stringify(question.body)).not.toMatch(/Ahmed|AG-|distributor/i);
    expect((await w.as(std.SA2).get(`/cylinders/240225/history?makerId=${std.makers.ALP.id}`).expect(200)).body.cylinder.id).toBe(alp.id);
  });

  it('HLD-016 Registering new cylinders gives them the store as their first holder and the next short numbers', async () => {
    const { std, scans } = w;
    // b1208: the legacy bulk register (test data; not on the website) still makes old-style AG-C labels.
    const body = { distributorId: std.DA.id, cylinderTypeId: std.sizes.kg11_8, quantity: 2, state: 'FULL' as const };
    const res = await scans.bulkRegister(std.SA1, body).expect(201);
    expect(res.body).toEqual([
      { id: expect.any(String), code: expect.any(String), shortNo: 36, shortCode: 'AG-C0036', sizeLabel: '11.8 kg' },
      { id: expect.any(String), code: expect.any(String), shortNo: 37, shortCode: 'AG-C0037', sizeLabel: '11.8 kg' },
    ]);
    for (const row of res.body as Array<{ id: string }>) {
      const events = await w.db.cylinderEvent.findMany({ where: { cylinderId: row.id } });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ eventType: 'REGISTERED', source: 'REGISTRATION', toCustodyType: 'STORE', toCustodyId: std.DA.homeStoreId, actorUserId: std.SA1.id });
      expect((await w.db.cylinder.findUniqueOrThrow({ where: { id: row.id } })).lastEventId).toBe(events[0].id);
    }

    expect((await scans.bulkRegister(std.DA, body)).status).toBe(403);
    const van = await scans.bulkRegister(std.SA1, { ...body, initialCustodyType: 'VEHICLE' } as never);
    expect(van.status).toBe(400);
    expect(van.body.details.fields).toEqual([expect.objectContaining({ path: 'initialCustodyType', code: 'NOT_ALLOWED' })]);
    const otherStore = await scans.bulkRegister(std.SA1, { ...body, initialCustodyId: std.DB.homeStoreId } as never);
    expect(otherStore.status).toBe(400);
    expect(otherStore.body.details.fields).toEqual([expect.objectContaining({ path: 'initialCustodyId', code: 'NOT_ALLOWED' })]);
    expect(await w.db.cylinder.count({ where: { distributorId: std.DA.id } })).toBe(37);

    const stock = await scans.storeStock(std.DA).expect(200);
    expect(stock.body.sizes.find((s: { sizeLabel: string }) => s.sizeLabel === '11.8 kg').byState.FULL).toBe(22);
    const audits = await w.db.auditLog.findMany({ where: { action: 'cylinders.bulk_register' } });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorUserId).toBe(std.SA1.id);
    expect(audits[0].diff).toMatchObject({ from: 'AG-C0036', to: 'AG-C0037', count: 2 });
    for (const row of res.body as Array<{ id: string; code: string }>) {
      expect(await w.db.cylinder.findUniqueOrThrow({ where: { id: row.id }, select: { makerId: true, qrCode: true, serial: true } })).toEqual({
        makerId: null,
        qrCode: row.code,
        serial: row.code,
      });
    }
  });

  it('STR-012 Find cylinder shows the label, the stamps and the owning shop, and asks which maker for a serial of two', async () => {
    const { std, scans } = w;
    // Ahmed Gas added ALP 240225 by a typed serial and BET 240225 by a QR scan (their REGISTERED events).
    const stamp = (makerId: string, tareKg: number, source: 'SCAN' | 'TYPED') =>
      createStampedCylinder(w.db, {
        distributorId: std.DA.id,
        makerId,
        serial: '240225',
        cylinderTypeId: std.sizes.kg11_8,
        testDate: '2025-12',
        tareKg,
        registered: { actorUserId: std.DA.userId, source },
      });
    const alp = await stamp(std.makers.ALP.id, 13.5, 'TYPED');
    const bet = await stamp(std.makers.BET.id, 13.8, 'SCAN');

    // The serial alone names two: the office and the shop are asked which maker.
    for (const caller of [std.SA1, std.DA]) {
      const res = await scans.cylinderHistory(caller, '240225').expect(409);
      expect(res.body.details).toEqual({
        serial: '240225',
        makers: [
          { id: std.makers.ALP.id, name: 'Alpha Cylinders', shortName: 'ALP' },
          { id: std.makers.BET.id, name: 'Beta Cylinders', shortName: 'BET' },
        ],
      });
    }
    // The label, a typed form of it or the maker picked names one.
    for (const [code, makerId] of [
      ['ALP 240225', undefined],
      ['alp-240225', undefined],
      ['240225', std.makers.ALP.id],
    ] as const) {
      const res = await w.as(std.SA1).get(`/cylinders/${encodeURIComponent(code)}/history${makerId ? `?makerId=${makerId}` : ''}`).expect(200);
      expect(res.body.cylinder).toEqual({
        id: alp.id,
        code: '240225',
        shortNo: null,
        shortCode: 'ALP 240225',
        size: { id: std.sizes.kg11_8, label: '11.8 kg' },
        state: 'FULL',
        stamps: {
          maker: { id: std.makers.ALP.id, name: 'Alpha Cylinders', shortName: 'ALP' },
          serial: '240225',
          testDate: '2025-12',
          tareKg: 13.5,
          needsStamps: false,
          oldLabel: null,
        },
        distributor: { id: std.DA.id, code: 'AG', businessName: 'Ahmed Gas' },
      });
      expect(res.body.holder).toMatchObject({ type: 'STORE', label: 'Ahmed Gas Store' });
      expect(res.body.events).toEqual([expect.objectContaining({ action: 'REGISTERED', source: 'TYPED', to: 'Ahmed Gas Store', actor: { name: 'Ahmed Gas', role: 'DISTRIBUTOR' } })]);
    }
    const scanned = await scans.cylinderHistory(std.DA, 'BET 240225').expect(200);
    expect(scanned.body.cylinder).toMatchObject({ id: bet.id, shortCode: 'BET 240225', stamps: { tareKg: 13.8 } });
    expect(scanned.body.events[0]).toMatchObject({ action: 'REGISTERED', source: 'SCAN' });
    // A maker named that doesn't make it, or a serial nobody has: not found.
    const other = await createStampedCylinder(w.db, { distributorId: std.DA.id, makerId: std.makers.ALP.id, serial: '240226', cylinderTypeId: std.sizes.kg11_8, testDate: '2025-12', tareKg: 13.6 });
    expect((await w.as(std.SA1).get(`/cylinders/240226/history?makerId=${std.makers.BET.id}`).expect(404)).body.code).toBe('NOT_FOUND');
    expect((await w.as(std.SA1).get(`/cylinders/240226/history`).expect(200)).body.cylinder.id).toBe(other.id);
    expect((await scans.cylinderHistory(std.SA1, '999999').expect(404)).body.code).toBe('NOT_FOUND');
    expect((await w.as(std.SA1).get(`/cylinders/240225/history?makerId=nope`).expect(400)).body.code).toBe('VALIDATION_FAILED');
  });

  it('HLD-017 Reserved custody settings can\'t be changed over the API', async () => {
    const { std } = w;
    const before = await w.db.auditLog.count({ where: { action: 'setting.update' } });
    for (const [key, value] of [
      ['custody.forgottenInPolicy', 'BLOCK_OUT_MANUAL_DELIVERY'],
      ['walkIn.counterSwap.enabled', true],
    ] as const) {
      const res = await w.as(std.SA1).patch(`/settings/${key}`).send({ value, reason: 'Try to edit' });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'SETTING_NOT_EDITABLE', message: "This setting can't be changed here." });
    }
    const settings = await w.as(std.SA1).get('/settings').expect(200);
    const rows = Object.fromEntries((settings.body as Array<{ key: string; value: unknown }>).map((row) => [row.key, row.value]));
    expect(rows['custody.forgottenInPolicy']).toBe('BLOCK_OUT_MANUAL_DELIVERY');
    expect(rows['walkIn.counterSwap.enabled']).toBe(false);
    expect(await w.db.auditLog.count({ where: { action: 'setting.update' } })).toBe(before);
  });
});
