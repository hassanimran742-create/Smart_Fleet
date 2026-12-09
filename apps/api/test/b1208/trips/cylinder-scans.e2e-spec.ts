/**
 * b1208 change 8 (cylinder identity, cylinders.md §5.1, §5.3, §5.4; U-27.4), the custody call sites: every driver,
 * store, legacy and office-manual read goes through the one resolver (the old QR value, the old number, the serial
 * bare or with the maker's short name, a typed short old form), a serial two makers share asks "Which maker?" (409
 * CYLINDER_PICK_MAKER, with the stop's progress on a driver scan), and every answer names a cylinder by its label
 * ("ALP 240225", "AG-C0042"). Uses the standard data's stamped cylinders: ALP 240225, BET 240225 and ALP 240226
 * (11.8 kg, Full, in Ahmed Gas Store). The refill, history, my-vehicle and day-end parts are S3's
 * (`b1208/cylinders/cylinder-lookups.e2e-spec.ts`).
 */
import { randomUUID } from 'crypto';
import type { INestApplication } from '@nestjs/common';
import { SettingsService } from '../../../src/modules/settings/settings.service';
import { createTestApp } from '../../helpers/app';
import { authHeader, type TestActor } from '../../helpers/auth';
import { getTestPrisma, resetDb, walletMismatches } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { createStampedCylinder } from '../../helpers/factories';
import { http } from '../../helpers/http';
import { placeWithCustomer, registerCylinders, type TestCylinder } from '../../helpers/runs';
import { scanCalls, type Caller, type ScanCalls } from '../../helpers/scan-calls';
import { createStandardData, type StandardData } from '../../helpers/standard-data';

jest.setTimeout(300_000);

const API = '/api/v1';
const OLD_APP = { 'X-App-Variant': 'driver', 'X-App-Version': '0.1.0' };

interface Trip {
  id: string;
  pickupStopId: string;
  stopFor(orderId: string): Promise<string>;
}

describeDb('b1208 trips: cylinder identity at the custody call sites', () => {
  let app: INestApplication;
  let std: StandardData;
  let scans: ScanCalls;
  /** AG-C0001 to AG-C0005: old labels (11.8 kg, Full, in Ahmed Gas Store). */
  let ag: TestCylinder[];
  const db = () => getTestPrisma();

  beforeAll(async () => {
    app = await createTestApp();
    scans = scanCalls(app);
  });

  beforeEach(async () => {
    await resetDb();
    app.get(SettingsService).invalidate();
    std = await createStandardData({ stampedCylinders: true });
    ag = await registerCylinders({ distributor: std.DA, cylinderTypeId: std.sizes.kg11_8, count: 5, actor: std.SA1 });
  });

  afterAll(async () => {
    await app?.close();
  });

  const actorOf = (caller: Caller): TestActor => ('actor' in caller ? caller.actor : caller);
  const as = (caller: Caller) => ({
    get: (url: string) => http(app).get(`${API}${url}`).set(authHeader(actorOf(caller))),
    post: (url: string) => http(app).post(`${API}${url}`).set(authHeader(actorOf(caller))),
    patch: (url: string) => http(app).patch(`${API}${url}`).set(authHeader(actorOf(caller))),
  });
  const ALP = () => ({ id: std.makers.ALP.id, name: 'Alpha Cylinders', shortName: 'ALP' });
  const BET = () => ({ id: std.makers.BET.id, name: 'Beta Cylinders', shortName: 'BET' });
  const stampedIds = () => std.stamped as NonNullable<StandardData['stamped']>;

  /** An order of `full` × 11.8 kg (and `back` empties) for Sana (C1), placed by Ahmed Gas. */
  async function placeOrder(full: number, back = 0, client: 'C1' | 'C2' = 'C1'): Promise<{ id: string; shortCode: string }> {
    const customer = client === 'C1' ? std.C1 : std.C2;
    const res = await as(std.DA)
      .post('/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ clientId: customer.id, addressId: customer.addressId, deliveryLabel: 'Home', lines: [{ cylinderTypeId: std.sizes.kg11_8, fullCount: full, expectedReturnCount: back }] })
      .expect(201);
    return { id: res.body.id, shortCode: res.body.shortCode };
  }

  async function assign(orderId: string, driver: { id: string } = std.DR1): Promise<Trip> {
    const res = await as(std.SA1).post(`/orders/${orderId}/assign-driver`).send({ driverId: driver.id }).expect(200);
    const tripId = res.body.tripId as string;
    const pickup = await db().tripStop.findFirstOrThrow({ where: { tripId, stopType: 'STORE_PICKUP' }, select: { id: true } });
    return {
      id: tripId,
      pickupStopId: pickup.id,
      stopFor: async (id: string) => (await db().tripStop.findFirstOrThrow({ where: { tripId, orderId: id, stopType: 'DELIVERY' }, select: { id: true } })).id,
    };
  }

  const load = (trip: Trip, code: string, extra: Record<string, unknown> = {}) =>
    scans.tripScan(std.DR1, trip.id, { stopId: trip.pickupStopId, action: 'LOAD', code, ...extra });
  const holderOf = (id: string) => db().cylinder.findUniqueOrThrow({ where: { id }, select: { custodyType: true, custodyId: true, state: true } });

  it('CYL-005 One serial, two makers: a driver scan asks which maker (with progress); the maker or "ALP 240225" resolves it; resends replay', async () => {
    const order = await placeOrder(2);
    const trip = await assign(order.id);

    const ask = await load(trip, '240225');
    expect(ask.status).toBe(409);
    expect(ask.body).toMatchObject({
      code: 'CYLINDER_PICK_MAKER',
      message: 'More than one maker uses this serial. Pick the maker.',
      details: { serial: '240225', makers: [ALP(), BET()], progress: { type: 'STORE_PICKUP', doneCount: 0, neededCount: 2 } },
    });
    // A question writes nothing.
    for (const id of [stampedIds().ALP240225, stampedIds().BET240225]) expect(await holderOf(id)).toMatchObject({ custodyType: 'STORE' });

    // The read again with the maker picked (a deliberate re-read: a new scan id).
    const scanId = randomUUID();
    const picked = await load(trip, '240225', { scanId, makerId: std.makers.ALP.id }).expect(201);
    expect(picked.body.cylinder).toMatchObject({ id: stampedIds().ALP240225, code: '240225', shortNo: null, shortCode: 'ALP 240225' });
    // Its resend replays with or without the maker; another cylinder under that scan id is refused.
    for (const extra of [{}, { makerId: std.makers.ALP.id }]) {
      const again = await load(trip, '240225', { scanId, ...extra });
      expect({ status: again.status, header: again.headers['idempotent-replay'], id: again.body.cylinder?.id }).toEqual({
        status: 200,
        header: 'true',
        id: stampedIds().ALP240225,
      });
    }
    expect((await load(trip, '240226', { scanId })).body.code).toBe('SCAN_ID_REUSED');
    // A maker that has no such serial: unknown.
    const unmatched = await load(trip, '240226', { makerId: std.makers.BET.id });
    expect({ status: unmatched.status, code: unmatched.body.code }).toEqual({ status: 404, code: 'SCAN_CYLINDER_UNKNOWN' });

    // The label typed with its maker never asks.
    const typed = await load(trip, 'ALP 240226', { entryMethod: 'TYPED' }).expect(201);
    expect(typed.body.cylinder).toMatchObject({ id: stampedIds().ALP240226, shortCode: 'ALP 240226' });
    await scans.finishStop(std.DR1, trip.id, trip.pickupStopId).expect(200);

    // Deliver: by the label (as a QR would read "ALP 240225") and by the bare serial only one maker uses.
    const stop = await trip.stopFor(order.id);
    await scans.tripScan(std.DR1, trip.id, { stopId: stop, action: 'HANDOVER', code: 'ALP 240225' }).expect(201);
    await scans.tripScan(std.DR1, trip.id, { stopId: stop, action: 'HANDOVER', code: '240226' }).expect(201);
    await scans.finishStop(std.DR1, trip.id, stop).expect(200);
    for (const id of [stampedIds().ALP240225, stampedIds().ALP240226]) expect(await holderOf(id)).toMatchObject({ custodyType: 'CLIENT', custodyId: std.C1.id });
    expect(await holderOf(stampedIds().BET240225)).toMatchObject({ custodyType: 'STORE' });
  });

  it('CYL-005 Old labels keep every form; the store, the 0.1.0 app and the office ask which maker too', async () => {
    // Sana holds AG-C0004 and AG-C0005 from an earlier delivery.
    for (const cylinder of [ag[3], ag[4]]) await placeWithCustomer({ cylinder, client: std.C1, actor: std.DR2 });
    const order = await placeOrder(1, 2);
    const trip = await assign(order.id);

    // The installed 0.1.0 app reads QR only: a serial two makers use is the server's question in English.
    const legacy = await as(std.DR1).post('/custody/scan').set(OLD_APP).send({ qrCode: '240225', eventType: 'SCAN_OUT', tripId: trip.id });
    expect({ status: legacy.status, code: legacy.body.code }).toEqual({ status: 409, code: 'CYLINDER_PICK_MAKER' });
    const old = await as(std.DR1).post('/custody/scan').set(OLD_APP).send({ qrCode: ag[0].qrCode, eventType: 'SCAN_OUT', tripId: trip.id });
    expect(old.status).toBe(201);
    await scans.finishStop(std.DR1, trip.id, trip.pickupStopId).expect(200);

    const stop = await trip.stopFor(order.id);
    // The full old number typed, the old QR value, the short old form typed.
    await scans.tripScan(std.DR1, trip.id, { stopId: stop, action: 'HANDOVER', code: 'AG-C0001', entryMethod: 'TYPED' }).expect(201);
    await scans.tripScan(std.DR1, trip.id, { stopId: stop, action: 'TAKE_BACK', code: ag[3].qrCode, returnState: 'EMPTY' }).expect(201);
    await scans.tripScan(std.DR1, trip.id, { stopId: stop, action: 'TAKE_BACK', code: '5', entryMethod: 'TYPED', returnState: 'EMPTY' }).expect(201);
    await scans.finishStop(std.DR1, trip.id, stop).expect(200);

    // The store: the question has no progress; old labels by their typed short form and their QR value.
    const ask = await scans.storeScan(std.DA, { code: '240225' });
    expect(ask.status).toBe(409);
    expect(ask.body.code).toBe('CYLINDER_PICK_MAKER');
    expect(ask.body.details).toEqual({ serial: '240225', makers: [ALP(), BET()] });
    await scans.storeScan(std.DA, { code: 'C0004', entryMethod: 'TYPED' }).expect(201);
    await scans.storeScan(std.DA, { code: ag[4].qrCode }).expect(201);
    expect(await holderOf(ag[3].id)).toMatchObject({ custodyType: 'STORE', custodyId: std.DA.homeStoreId });

    // The office's manual delivery: the code, the serial and the makers.
    const other = await placeOrder(1, 0, 'C2');
    await assign(other.id, std.DR2);
    const manual = await scans.manualDelivery(std.SA1, other.id, { reason: 'The driver phone broke at the door', cylinders: [{ code: '240225' }] });
    expect(manual.status).toBe(409);
    expect(manual.body).toMatchObject({ code: 'CYLINDER_PICK_MAKER', details: { code: '240225', serial: '240225', makers: [ALP(), BET()] } });
    const named = await scans.manualDelivery(std.SA1, other.id, { reason: 'The driver phone broke at the door', cylinders: [{ code: 'BET 240225' }] });
    expect(named.status).toBe(200);
    expect(await holderOf(stampedIds().BET240225)).toMatchObject({ custodyType: 'CLIENT', custodyId: std.C2.id });
    expect(await walletMismatches()).toEqual([]);
  });

  it('CYL-005 A take-back by bare serial asks which maker with the visit\'s progress; the maker resolves it; the store takes the label typed', async () => {
    // Sana holds BET 240225 from an earlier delivery; ALP 240225 is still in the store (one serial, two makers).
    await placeWithCustomer({ cylinder: { id: stampedIds().BET240225 }, client: std.C1, actor: std.DR2 });
    const order = await placeOrder(1, 1);
    const trip = await assign(order.id);
    await load(trip, ag[0].qrCode).expect(201);
    await scans.finishStop(std.DR1, trip.id, trip.pickupStopId).expect(200);
    const stop = await trip.stopFor(order.id);
    await scans.tripScan(std.DR1, trip.id, { stopId: stop, action: 'HANDOVER', code: ag[0].qrCode }).expect(201);

    // The bare serial (as the maker's QR reads it): "Which maker?", with the visit's progress; nothing moves.
    const ask = await scans.tripScan(std.DR1, trip.id, { stopId: stop, action: 'TAKE_BACK', code: '240225', returnState: 'EMPTY' });
    expect(ask.status).toBe(409);
    expect(ask.body).toMatchObject({
      code: 'CYLINDER_PICK_MAKER',
      details: { serial: '240225', makers: [ALP(), BET()], progress: { type: 'DELIVERY', give: { doneCount: 1 }, takeBack: { count: 0 } } },
    });
    expect(await holderOf(stampedIds().BET240225)).toMatchObject({ custodyType: 'CLIENT', custodyId: std.C1.id });
    // The read again with the maker picked takes back BET's, never ALP's (still in the store).
    const back = await scans.tripScan(std.DR1, trip.id, { stopId: stop, action: 'TAKE_BACK', code: '240225', makerId: std.makers.BET.id, returnState: 'EMPTY' }).expect(201);
    expect(back.body.cylinder).toMatchObject({ id: stampedIds().BET240225, code: '240225', shortCode: 'BET 240225' });
    expect(await holderOf(stampedIds().ALP240225)).toMatchObject({ custodyType: 'STORE', custodyId: std.DA.homeStoreId });
    await scans.finishStop(std.DR1, trip.id, stop).expect(200);

    // The store receives it by its label typed (a maker label never asks); the typed-entry audit names it.
    const received = await scans.storeScan(std.DA, { code: 'BET 240225', entryMethod: 'TYPED' }).expect(201);
    expect(received.body.cylinder).toMatchObject({ id: stampedIds().BET240225, shortCode: 'BET 240225', holder: { type: 'STORE' } });
    const typed = await db().auditLog.findFirstOrThrow({ where: { action: 'custody.typed_entry', resourceId: stampedIds().BET240225 } });
    expect(typed.diff).toMatchObject({ typed: 'BET 240225', shortCode: 'BET 240225', action: 'STORE_RECEIVE' });
    await scans.finishTrip(std.DR1, trip.id, {}).expect(200);
    expect(await walletMismatches()).toEqual([]);
  });

  it('CYL-005 Typed entry off: a typed serial is refused before any lookup', async () => {
    const order = await placeOrder(1);
    const trip = await assign(order.id);
    await as(std.SA1).patch('/settings/custody.typedEntry.enabled').send({ value: false, reason: 'Test typed serials off' }).expect(200);
    for (const code of ['240225', 'ALP 240225', '999999']) {
      const res = await load(trip, code, { entryMethod: 'TYPED' });
      expect({ code, status: res.status, error: res.body.code }).toEqual({ code, status: 403, error: 'FEATURE_DISABLED' });
      const store = await scans.storeScan(std.DA, { code, entryMethod: 'TYPED' });
      expect({ code, status: store.status, error: store.body.code }).toEqual({ code, status: 403, error: 'FEATURE_DISABLED' });
    }
    // The QR read still works (with the maker).
    await load(trip, '240225', { makerId: std.makers.BET.id }).expect(201);
    await as(std.SA1).patch('/settings/custody.typedEntry.enabled').send({ value: true, reason: 'Typed serials back on' }).expect(200);
  });

  it('CYL-008 The label shows in every answer: scans, the visit lists, the order, the van, "Finish trip", the store and the typed-entry audit', async () => {
    // Sana holds BET 240225 from an earlier delivery; her order is 2 × 11.8 kg with 1 back.
    await placeWithCustomer({ cylinder: { id: stampedIds().BET240225 }, client: std.C1, actor: std.DR2 });
    const order = await placeOrder(2, 1);
    const trip = await assign(order.id);
    const loaded = await load(trip, '240225', { makerId: std.makers.ALP.id }).expect(201);
    expect(loaded.body.cylinder.shortCode).toBe('ALP 240225');
    await load(trip, ag[0].qrCode).expect(201);

    // The van from the trip's point of view: labels, out for delivery.
    const van = (await scans.trip(std.DR1, trip.id).expect(200)).body.van.cylinders.map((c: { shortCode: string; outForDelivery: boolean }) => `${c.shortCode} ${c.outForDelivery}`);
    expect(van.sort()).toEqual(['AG-C0001 true', 'ALP 240225 true']);
    await scans.finishStop(std.DR1, trip.id, trip.pickupStopId).expect(200);

    const stop = await trip.stopFor(order.id);
    const given = await scans.tripScan(std.DR1, trip.id, { stopId: stop, action: 'HANDOVER', code: 'ALP 240225' }).expect(201);
    expect(given.body.stop.progress.give.items).toEqual([
      { code: '240225', shortNo: null, shortCode: 'ALP 240225', makerId: std.makers.ALP.id, sizeLabel: '11.8 kg', cylinderTypeId: std.sizes.kg11_8 },
    ]);
    await scans.tripScan(std.DR1, trip.id, { stopId: stop, action: 'HANDOVER', code: ag[0].qrCode }).expect(201);
    const back = await scans.tripScan(std.DR1, trip.id, { stopId: stop, action: 'TAKE_BACK', code: 'BET 240225', entryMethod: 'TYPED', returnState: 'EMPTY' }).expect(201);
    expect(back.body.cylinder).toMatchObject({ code: '240225', shortCode: 'BET 240225' });
    expect(back.body.stop.progress.takeBack.items).toEqual([
      { code: '240225', shortNo: null, shortCode: 'BET 240225', makerId: std.makers.BET.id, sizeLabel: '11.8 kg', state: 'EMPTY' },
    ]);
    // The typed-entry audit names it by its label.
    const typed = await db().auditLog.findFirstOrThrow({ where: { action: 'custody.typed_entry', resourceId: stampedIds().BET240225 } });
    expect(typed.diff).toMatchObject({ typed: 'BET 240225', shortCode: 'BET 240225', action: 'TAKE_BACK' });
    await scans.finishStop(std.DR1, trip.id, stop).expect(200);

    // The order's visit, for the shop.
    const view = await as(std.DA).get(`/orders/${order.id}`).expect(200);
    expect(view.body.visit.given.map((c: { shortCode: string }) => c.shortCode)).toEqual(['ALP 240225', 'AG-C0001']);
    expect(view.body.visit.takenBack).toEqual([{ shortCode: 'BET 240225', cylinderTypeId: std.sizes.kg11_8, sizeLabel: '11.8 kg', state: 'EMPTY' }]);

    // "Finish trip" and the store's list name it the same way.
    const refused = await scans.finishTrip(std.DR1, trip.id, {});
    expect(refused.status).toBe(409);
    expect(refused.body.details.cylinders).toEqual([{ shortCode: 'BET 240225', sizeLabel: '11.8 kg', state: 'EMPTY', came: 'TAKEN_BACK', outForDelivery: false }]);
    const incoming = await scans.storeIncoming(std.DA).expect(200);
    expect(incoming.body.vans[0].cylinders).toEqual([
      { shortCode: 'BET 240225', sizeLabel: '11.8 kg', state: 'EMPTY', came: 'TAKEN_BACK', from: { clientName: 'Sana', orderShortCode: order.shortCode }, refill: null },
    ]);
    const received = await scans.storeScan(std.DA, { code: '240225', makerId: std.makers.BET.id }).expect(201);
    expect(received.body.cylinder).toMatchObject({ shortCode: 'BET 240225', holder: { type: 'STORE' } });
    await scans.finishTrip(std.DR1, trip.id, {}).expect(200);

    // The store's stock counts the cylinders still on an old label: AG-C0002 to AG-C0005 (ALP 240226 has stamps).
    const stock = await scans.storeStock(std.DA).expect(200);
    expect(stock.body).toMatchObject({ total: 6, needsStamps: 4 });
  });

  it('CYL-017 Two-shop leak: another shop\'s serial is "wrong owner"; a which-maker question names makers only', async () => {
    const stamp = async (distributorId: string, makerId: string, serial: string) =>
      (await createStampedCylinder(db(), { distributorId, makerId, serial, cylinderTypeId: std.sizes.kg11_8, testDate: '2025-12', tareKg: 13.5 })).id;
    // Bilal Gas's own serials: 777777 (one maker), 888888 (two makers), and BET 240226 (Ahmed Gas has ALP 240226).
    const bg777 = await stamp(std.DB.id, std.makers.BET.id, '777777');
    await stamp(std.DB.id, std.makers.ALP.id, '888888');
    await stamp(std.DB.id, std.makers.BET.id, '888888');
    const bg240226 = await stamp(std.DB.id, std.makers.BET.id, '240226');
    const order = await placeOrder(1);
    const trip = await assign(order.id);

    for (const code of ['777777', '888888']) {
      const res = await load(trip, code);
      expect({ code, status: res.status, error: res.body.code }).toEqual({ code, status: 409, error: 'SCAN_WRONG_OWNER' });
    }
    expect(await holderOf(bg777)).toMatchObject({ custodyType: 'STORE', custodyId: std.DB.homeStoreId });
    // Its own serial and another shop's: the question lists both makers, never a shop.
    const ask = await load(trip, '240226');
    expect(ask.status).toBe(409);
    expect(ask.body.details.makers).toEqual([ALP(), BET()]);
    expect(JSON.stringify(ask.body)).not.toMatch(/Bilal|BG-|Ahmed/);
    // Picking the other shop's maker is "wrong owner"; its own maker loads it.
    const other = await load(trip, '240226', { makerId: std.makers.BET.id });
    expect({ status: other.status, code: other.body.code }).toEqual({ status: 409, code: 'SCAN_WRONG_OWNER' });
    expect(await holderOf(bg240226)).toMatchObject({ custodyType: 'STORE', custodyId: std.DB.homeStoreId });
    await load(trip, '240226', { makerId: std.makers.ALP.id }).expect(201);
    // The store can't receive another shop's cylinder either.
    const store = await scans.storeScan(std.DA, { code: '777777' });
    expect({ status: store.status, code: store.body.code }).toEqual({ status: 409, code: 'SCAN_WRONG_OWNER' });
  });
});
