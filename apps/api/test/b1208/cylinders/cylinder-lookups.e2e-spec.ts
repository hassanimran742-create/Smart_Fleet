/**
 * b1208 (change 8, cylinders.md §5.1, §5.3, §5.4, §5.7): the one resolver and the label in S3's lookups. CYL-005
 * (one serial, two makers: the refill scan and the history ask which maker; the maker or "BET 240225" resolves it;
 * resends replay with or without the maker), CYL-008 (the label in the refill lines, the typed-entry audit, My van
 * and the day-end differences) and CYL-017 (another shop's serial is "wrong owner"; a which-maker question shows
 * maker names only). The driver, store, legacy and manual-delivery scans are S1's (b1208/trips/cylinder-scans).
 * No money moves.
 */
import type { INestApplication } from '@nestjs/common';
import { CylinderState } from '@prisma/client';
import { resetDb } from '../../helpers/db';
import { fillDaySheet, readDaySheet } from '../../helpers/day-end';
import { describeDb } from '../../helpers/describe-db';
import { createMaker, createStampedCylinder } from '../../helpers/factories';
import { dayEndCalls } from '../../helpers/inc3-calls';
import { createDayEndApp, D21, DEFAULT_CLOCK, patchSetting, pinClock } from '../../inc3/dayend/support';
import { buildRefillWorld, type RefillWorld } from '../../inc3/refills/support/refill-world';
import { cylinderCalls, messageOf, scanId } from './support';

jest.setTimeout(240_000);

/**
 * The scan answer's `cylinder` comes from S1's `scannedCylinder` (custody/holders.ts): its label is checked where
 * every lane's routes run: on by default since the server gate G1 merged S1–S4 (B1208_ALL_ROUTES=0 skips it).
 */
const itAllRoutes = process.env.B1208_ALL_ROUTES === '0' ? it.skip : it;

describeDb('b1208 cylinders: lookups and labels (CYL-005, CYL-008, CYL-017)', () => {
  let app: INestApplication;
  let w: RefillWorld;
  let ids: { ALP240225: string; BET240225: string; ALP240226: string; DB990001: string };

  beforeAll(async () => {
    app = await createDayEndApp();
  }, 300_000);

  beforeEach(async () => {
    await resetDb();
    pinClock(app, DEFAULT_CLOCK);
    w = await buildRefillWorld(app);
    // Empty 11.8 kg cylinders by maker + serial in the shops' stores, each with its REGISTERED event.
    const stamp = async (distributorId: string, makerId: string, serial: string, tareKg: number) =>
      (
        await createStampedCylinder(w.db, {
          distributorId,
          makerId,
          serial,
          cylinderTypeId: w.std.sizes.kg11_8,
          testDate: '2025-12',
          tareKg,
          state: CylinderState.EMPTY,
          registered: { actorUserId: w.std.SA1.id, source: 'TYPED' },
        })
      ).id;
    ids = {
      ALP240225: await stamp(w.std.DA.id, w.std.makers.ALP.id, '240225', 13.5),
      BET240225: await stamp(w.std.DA.id, w.std.makers.BET.id, '240225', 13.8),
      ALP240226: await stamp(w.std.DA.id, w.std.makers.ALP.id, '240226', 13.6),
      // Bilal Gas's own: no other cylinder has its serial.
      DB990001: await stamp(w.std.DB.id, w.std.makers.ALP.id, '990001', 13.1),
    };
  });

  afterAll(async () => {
    await app?.close();
  });

  const refillOf = (count: number) => w.refill({ count, assignTo: w.std.DR2 });
  const scan = (refillId: string, body: Record<string, unknown>) => w.refills.scan(w.std.DR2, refillId, { phase: 'PICKUP', ...body } as never);
  const makerRef = (key: 'ALP' | 'BET') => ({ id: w.std.makers[key].id, name: key === 'ALP' ? 'Alpha Cylinders' : 'Beta Cylinders', shortName: key });

  it('CYL-005 one serial, two makers: the refill scan and the history ask which maker; the maker or "BET 240225" resolves it; resends replay', async () => {
    const calls = cylinderCalls(app);
    const refill = await refillOf(3);
    const ledger = await w.ledgerCount();

    // The serial alone: 409 with the makers (by name) and the refill's progress; nothing written.
    const question = await scan(refill.id, { code: '240225' }).expect(409);
    expect(question.body).toMatchObject({
      code: 'CYLINDER_PICK_MAKER',
      message: messageOf('CYLINDER_PICK_MAKER'),
      details: { serial: '240225', makers: [makerRef('ALP'), makerRef('BET')], progress: { type: 'REFILL', status: 'ASSIGNED', picked: 0, requested: 3 } },
    });
    expect(await w.db.cylinderEvent.count({ where: { fillingOrderId: refill.id } })).toBe(0);

    // The read again with the maker picked (a new scan): BET 240225 is picked up.
    const picked = scanId();
    const bet = await scan(refill.id, { code: '240225', makerId: w.std.makers.BET.id, scanId: picked }).expect(201);
    expect(bet.body).toMatchObject({ result: 'RECORDED', cylinder: { id: ids.BET240225 }, refill: { picked: 1 } });
    // A resend of that scan, with or without the maker: the recorded answer, nothing written twice.
    for (const body of [{ code: '240225', scanId: picked }, { code: '240225', makerId: w.std.makers.BET.id, scanId: picked }]) {
      const replay = await scan(refill.id, body).expect(200);
      expect(replay.headers['idempotent-replay']).toBe('true');
      expect(replay.body.cylinder.id).toBe(ids.BET240225);
    }
    expect(await w.db.cylinderEvent.count({ where: { fillingOrderId: refill.id } })).toBe(1);
    // The same scan id with a code that can't name that cylinder is refused.
    expect((await scan(refill.id, { code: '240226', scanId: picked }).expect(409)).body.code).toBe('SCAN_ID_REUSED');

    // The label typed (any case, a dash) never asks; nor does a serial only one maker uses.
    const typed = await scan(refill.id, { code: 'alp-240225', entryMethod: 'TYPED' }).expect(201);
    expect(typed.body.cylinder.id).toBe(ids.ALP240225);
    const single = await scan(refill.id, { code: '240226' }).expect(201);
    expect(single.body.cylinder.id).toBe(ids.ALP240226);

    // A maker that doesn't match is an unknown cylinder (with the progress).
    const refill2 = await w.refill({ count: 1, assignTo: w.std.DR1 });
    const unknown = await w.refills
      .scan(w.std.DR1, refill2.id, { phase: 'PICKUP', code: '240225', makerId: '00000000-0000-4000-8000-000000000001' })
      .expect(404);
    expect(unknown.body).toMatchObject({ code: 'SCAN_CYLINDER_UNKNOWN', details: { progress: { type: 'REFILL', picked: 0 } } });
    // Typed entry switched off: refused before any lookup (403).
    expect((await patchSetting(app, w.std.SA1, 'custody.typedEntry.enabled', false, 'Typed entry off for the test')).status).toBe(200);
    const off = await w.refills.scan(w.std.DR1, refill2.id, { phase: 'PICKUP', code: 'BET 240225', entryMethod: 'TYPED' }).expect(403);
    expect(off.body.code).toBe('FEATURE_DISABLED');
    expect((await patchSetting(app, w.std.SA1, 'custody.typedEntry.enabled', true, 'Typed entry on again')).status).toBe(200);

    // The history: the shop and the office are asked which maker; the maker picked or the label resolves it.
    for (const caller of [w.std.DA, w.std.SA1]) {
      const asked = await calls.history(caller, '240225').expect(409);
      expect(asked.body).toMatchObject({ code: 'CYLINDER_PICK_MAKER', message: messageOf('CYLINDER_PICK_MAKER') });
      expect(asked.body.details).toEqual({ serial: '240225', makers: [makerRef('ALP'), makerRef('BET')] });
    }
    expect((await calls.history(w.std.DA, '240225', w.std.makers.BET.id).expect(200)).body.cylinder).toMatchObject({ id: ids.BET240225, shortCode: 'BET 240225' });
    expect((await calls.history(w.std.SA1, 'BET 240225').expect(200)).body.cylinder.id).toBe(ids.BET240225);
    expect((await calls.history(w.std.DA, 'bet240225').expect(200)).body.cylinder.id).toBe(ids.BET240225);

    expect(await w.ledgerCount()).toBe(ledger);
    await w.walletClean();
  });

  it('CYL-008 the label shows in the refill lines, the typed-entry audit, My van and the day-end differences', async () => {
    const refill = await refillOf(3);
    await w.empty(1);
    await scan(refill.id, { code: 'BET 240225', entryMethod: 'TYPED' }).expect(201);
    await scan(refill.id, { code: '240226' }).expect(201);
    await w.pickup(w.std.DR2, refill, 1).expect(201);

    // The refill's lines, in pickup order: the label, and as the code the old QR value or the serial.
    const view = await w.refills.get(w.std.DR2, refill.id).expect(200);
    type Line = { cylinder: { shortCode: string; code: string; shortNo: number | null } };
    expect((view.body.cylinders as Line[]).map((line) => [line.cylinder.shortCode, line.cylinder.code, line.cylinder.shortNo])).toEqual([
      ['BET 240225', '240225', null],
      ['ALP 240226', '240226', null],
      ['AG-C0001', w.ag(1).qrCode, 1],
    ]);
    // The typed read's audit names the cylinder by its label.
    const typed = await w.db.auditLog.findFirstOrThrow({ where: { action: 'custody.typed_entry', resourceId: ids.BET240225 } });
    expect(typed.diff).toMatchObject({ typed: 'BET 240225', shortCode: 'BET 240225', action: 'REFILL_PICKUP', fillingOrderId: refill.id });

    // My van: every cylinder on it by its label, old labels first, then by maker and serial.
    const van = await w.as(w.std.DR2).get('/inventory/my-vehicle').expect(200);
    expect((van.body.cylinders as Array<{ shortCode: string }>).map((row) => row.shortCode)).toEqual(['AG-C0001', 'ALP 240226', 'BET 240225']);
    expect(van.body).toMatchObject({ totalEmpty: 3 });

    // The day-end: the sheet lists every cylinder by its label (old labels first), and a difference shows the label.
    const dayEnd = dayEndCalls(app);
    const sheet = (await dayEnd.sheet(w.std.DA, D21).expect(200)).body as Buffer;
    const labels = (await readDaySheet(sheet)).cylinders.map((row) => row.number);
    expect(labels).toHaveLength(38);
    expect(labels.slice(0, 35).every((label) => /^AG-C\d{4}$/.test(label))).toBe(true);
    expect(labels.slice(-3)).toEqual(['ALP 240225', 'ALP 240226', 'BET 240225']);
    const filled = await fillDaySheet(sheet, { rows: { 'ALP 240225': { where: 'Missing', why: 'Not on the shelf' } } });
    const answer = await dayEnd.upload(w.std.DA, D21, filled).expect(200);
    expect(answer.body.checked).toBe(38);
    expect((answer.body.differences as Array<{ shortCode: string; fix: string }>).map((d) => [d.shortCode, d.fix])).toEqual([['ALP 240225', 'MARK_LOST']]);
  });

  itAllRoutes("CYL-008 the refill scan answer carries the label (S1's scannedCylinder)", async () => {
    const refill = await refillOf(1);
    const res = await scan(refill.id, { code: 'BET 240225', entryMethod: 'TYPED' }).expect(201);
    expect(res.body.cylinder).toMatchObject({ id: ids.BET240225, shortNo: null, shortCode: 'BET 240225' });
  });

  it('CYL-017 Two-shop leak: another shop\'s serial is "wrong owner"; a which-maker question shows maker names only', async () => {
    const calls = cylinderCalls(app);
    const refill = await refillOf(2);

    // Bilal Gas's serial on Ahmed Gas's refill: wrong owner, nothing written, nothing of Bilal Gas named.
    const theirs = await scan(refill.id, { code: '990001' }).expect(409);
    expect(theirs.body).toMatchObject({ code: 'SCAN_WRONG_OWNER', details: { progress: { picked: 0 } } });
    expect(JSON.stringify(theirs.body)).not.toMatch(/Bilal|BG-|990001/);
    expect(await w.db.cylinder.findUniqueOrThrow({ where: { id: ids.DB990001 }, select: { custodyType: true, custodyId: true } })).toEqual({
      custodyType: 'STORE',
      custodyId: w.std.DB.homeStoreId,
    });

    // A serial both shops use (Bilal Gas's of a third maker): the question lists the makers, no shop; picking
    // Bilal Gas's maker is wrong owner, so Ahmed Gas's driver can't move Bilal Gas's cylinder.
    const gam = await createMaker(w.db, { name: 'Gamma Gas', shortName: 'GAM' });
    const theirsToo = (
      await createStampedCylinder(w.db, {
        distributorId: w.std.DB.id,
        makerId: gam.id,
        serial: '240225',
        cylinderTypeId: w.std.sizes.kg11_8,
        testDate: '2025-12',
        tareKg: 12,
        state: CylinderState.EMPTY,
      })
    ).id;
    const asked = await scan(refill.id, { code: '240225' }).expect(409);
    expect(asked.body.details.makers).toEqual([makerRef('ALP'), makerRef('BET'), { id: gam.id, name: 'Gamma Gas', shortName: 'GAM' }]);
    expect(JSON.stringify(asked.body)).not.toMatch(/Ahmed|Bilal|AG-|BG-/);
    const wrong = await scan(refill.id, { code: '240225', makerId: gam.id }).expect(409);
    expect(wrong.body.code).toBe('SCAN_WRONG_OWNER');
    expect((await scan(refill.id, { code: 'GAM 240225', entryMethod: 'TYPED' }).expect(409)).body.code).toBe('SCAN_WRONG_OWNER');
    expect(await w.db.cylinder.findUniqueOrThrow({ where: { id: theirsToo }, select: { custodyType: true } })).toEqual({ custodyType: 'STORE' });
    expect(await w.db.cylinderEvent.count({ where: { fillingOrderId: refill.id } })).toBe(0);

    // The history: Bilal Gas finds its own cylinder by the maker; Ahmed Gas's is unknown to it.
    expect((await calls.history(w.std.DB, '240225', gam.id).expect(200)).body.cylinder.id).toBe(theirsToo);
    expect((await calls.history(w.std.DB, '240225', w.std.makers.ALP.id).expect(404)).body.code).toBe('NOT_FOUND');
    expect((await calls.history(w.std.DB, 'ALP 240225').expect(404)).body.code).toBe('NOT_FOUND');
    const shopAsked = await calls.history(w.std.DB, '240225').expect(409);
    expect(JSON.stringify(shopAsked.body)).not.toMatch(/Ahmed|AG-/);
  });
});
