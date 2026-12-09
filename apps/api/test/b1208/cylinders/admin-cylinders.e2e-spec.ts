/**
 * b1208 (change 8, cylinders.md §5.2 d): `GET /admin/cylinders`, the office's list of one shop's stamped cylinders
 * for the Stickers tab. Newest first with the §1.3 cursor rules; filters `makerId`, `addedFrom` (a business date),
 * `typed` (registered by a typed serial) and `q` (the label, the start of the serial, an old AG-C number). An old
 * cylinder without stamps has its printed label, so it isn't listed. Office only, read-only.
 */
import type { INestApplication } from '@nestjs/common';
import { businessDate } from '@smartfleet/shared-utils';
import { createTestApp } from '../../helpers/app';
import { describeDb } from '../../helpers/describe-db';
import { cylinderWorld, fieldCodes, type CylinderWorld } from './support';

jest.setTimeout(180_000);

describeDb('b1208 cylinders: the office list (admin-cylinders)', () => {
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

  type Row = { id: string; label: string; typedIn: boolean; addedAt: string; addedBy: { name: string; role: string } | null; holder: unknown; distributor: unknown; stamps: unknown };
  const labels = (body: { items: Row[] }) => body.items.map((row) => row.label);

  it('lists a shop\'s stamped cylinders newest first, with how and by whom each was added; filters, search and cursor', async () => {
    const { calls, std, db } = w;
    // Three batches by the shop (QR, then typed) and one by the office; then an old label gets its stamps.
    const add = async (caller: typeof std.DA | typeof std.SA1, makerId: string, serial: string, entryMethod: 'QR' | 'TYPED', distributorId?: string) =>
      (await calls.register(caller, w.batch(makerId, [{ serial, tareKg: 13.5, entryMethod }], distributorId ? { distributorId } : {})).expect(201)).body.items[0].id as string;
    const a = await add(std.DA, w.makers.ALP.id, '240225', 'QR');
    const b = await add(std.DA, w.makers.ALP.id, '240226', 'TYPED');
    const c = await add(std.DA, w.makers.BET.id, '240225', 'TYPED');
    const d = await add(std.SA1, w.makers.BET.id, '330001', 'QR', std.DA.id);
    await add(std.SA1, w.makers.BET.id, '440001', 'QR', std.DB.id); // Bilal Gas's: never in Ahmed Gas's list
    await calls.stamps(std.DA, w.old[0].id, { makerId: w.makers.ALP.id, serial: '770001', testDate: '2025-12', tareKg: 14 }).expect(200);
    // Spread the added times one minute apart (oldest a), so the order is plain; the old cylinder keeps its own time.
    const base = Date.now() - 60 * 60_000;
    for (const [index, id] of [a, b, c, d].entries()) await db.cylinder.update({ where: { id }, data: { createdAt: new Date(base + index * 60_000) } });

    // Newest first: the old cylinder (added when the world was made, now with stamps), then d, c, b, a. AG-C0002…
    // AG-C0005 have no stamps, so they aren't listed; Bilal Gas's never are.
    const all = await calls.adminList(std.SA1, { distributorId: std.DA.id }).expect(200);
    expect(labels(all.body)).toEqual(['ALP 770001', 'BET 330001', 'BET 240225', 'ALP 240226', 'ALP 240225']);
    expect(all.body.nextCursor).toBeNull();
    const row = (all.body.items as Row[]).find((item) => item.id === b) as Row;
    expect(row).toEqual({
      id: b,
      label: 'ALP 240226',
      cylinderTypeId: std.sizes.kg11_8,
      sizeLabel: '11.8 kg',
      state: 'FULL',
      stamps: {
        maker: { id: w.makers.ALP.id, name: 'Alpha Cylinders', shortName: 'ALP' },
        serial: '240226',
        testDate: '2025-12',
        tareKg: 13.5,
        needsStamps: false,
        oldLabel: null,
      },
      holder: { type: 'STORE', label: 'Ahmed Gas Store' },
      addedAt: new Date(base + 60_000).toISOString(),
      addedBy: { name: 'Ahmed Gas', role: 'DISTRIBUTOR' },
      typedIn: true,
      distributor: { id: std.DA.id, code: 'AG', businessName: 'Ahmed Gas' },
    });
    expect((all.body.items as Row[]).find((item) => item.id === d)).toMatchObject({ addedBy: { name: 'Owner', role: 'SUPER_ADMIN' }, typedIn: false });
    // The old cylinder keeps its old label in its stamps (it was added by bulk registration, never typed).
    expect((all.body.items as Row[]).find((item) => item.label === 'ALP 770001')).toMatchObject({ typedIn: false, stamps: { oldLabel: 'AG-C0001' } });

    // Filters.
    expect(labels((await calls.adminList(std.SA1, { distributorId: std.DA.id, makerId: w.makers.BET.id }).expect(200)).body)).toEqual(['BET 330001', 'BET 240225']);
    expect(labels((await calls.adminList(std.SA1, { distributorId: std.DA.id, typed: true }).expect(200)).body)).toEqual(['BET 240225', 'ALP 240226']);
    // `typed=true` is the only filter: `typed=false` (the Stickers chip "Typed in only" turned off) lists them all.
    expect(labels((await calls.adminList(std.SA1, { distributorId: std.DA.id, typed: 'false' }).expect(200)).body)).toEqual(labels(all.body));
    // q: the label (any spacing), the start of the serial, an old AG-C number of the shop.
    expect(labels((await calls.adminList(std.SA1, { distributorId: std.DA.id, q: 'alp-240226' }).expect(200)).body)).toEqual(['ALP 240226']);
    expect(labels((await calls.adminList(std.SA1, { distributorId: std.DA.id, q: '2402' }).expect(200)).body)).toEqual(['BET 240225', 'ALP 240226', 'ALP 240225']);
    expect(labels((await calls.adminList(std.SA1, { distributorId: std.DA.id, q: 'AG-C0001' }).expect(200)).body)).toEqual(['ALP 770001']);
    expect(labels((await calls.adminList(std.SA1, { distributorId: std.DA.id, q: 'zz' }).expect(200)).body)).toEqual([]);
    // addedFrom: a business date (today's) — everything added today; a later date — nothing.
    const today = businessDate(new Date(), { timezone: 'Asia/Karachi', cutoffLocalTime: '03:00' });
    const fromToday = labels((await calls.adminList(std.SA1, { distributorId: std.DA.id, addedFrom: today }).expect(200)).body);
    expect(fromToday.length).toBeGreaterThanOrEqual(1);
    expect(labels((await calls.adminList(std.SA1, { distributorId: std.DA.id, addedFrom: '2099-01-01' }).expect(200)).body)).toEqual([]);

    // The cursor: two a page, newest first, then the rest; a cursor of another list is refused.
    const first = await calls.adminList(std.SA1, { distributorId: std.DA.id, makerId: w.makers.ALP.id, limit: 2 }).expect(200);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await calls.adminList(std.SA1, { distributorId: std.DA.id, makerId: w.makers.ALP.id, limit: 2, cursor: first.body.nextCursor }).expect(200);
    expect([...labels(first.body), ...labels(second.body)].sort()).toEqual(['ALP 240225', 'ALP 240226', 'ALP 770001']);
    expect(second.body.nextCursor).toBeNull();
    expect(fieldCodes((await calls.adminList(std.SA1, { distributorId: std.DA.id, cursor: 'bm9wZQ' }).expect(400)).body)).toEqual(['cursor:INVALID_VALUE']);

    // The query's rules: a shop is required; an unknown one is 404; limit 1–100.
    expect(fieldCodes((await calls.adminList(std.SA1, {}).expect(400)).body)).toEqual(['distributorId:REQUIRED']);
    expect((await calls.adminList(std.SA1, { distributorId: '00000000-0000-4000-8000-000000000003' }).expect(404)).body).toMatchObject({
      code: 'NOT_FOUND',
      details: { field: 'distributorId' },
    });
    expect((await calls.adminList(std.SA1, { distributorId: std.DA.id, limit: 101 }).expect(400)).body.code).toBe('VALIDATION_FAILED');
  });
});
