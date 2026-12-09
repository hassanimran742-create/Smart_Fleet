/**
 * b1208 (change 8, cylinders.md §5.2, API_CONTRACT §11.8): CYL-016, who may call the new cylinder and maker routes.
 * A driver is refused every write and the office list; another shop's cylinder is unknown (404); the makers'
 * writes and the office list are the office's only; nobody signed out gets in. Nothing is written by a refusal.
 */
import type { INestApplication } from '@nestjs/common';
import { createTestApp } from '../../helpers/app';
import { describeDb } from '../../helpers/describe-db';
import { http } from '../../helpers/http';
import { API, cylinderWorld, type CylinderWorld } from './support';

jest.setTimeout(180_000);

describeDb('b1208 cylinders: access (CYL-016)', () => {
  let app: INestApplication;
  let w: CylinderWorld;

  beforeAll(async () => {
    app = await createTestApp();
    w = await cylinderWorld(app, { old: true, stamped: true });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('CYL-016 Access: the new cylinder and maker routes refuse drivers, other shops and the shop where office-only', async () => {
    const { calls, std, db } = w;
    const id = w.stamped.ALP240225;
    const before = { makers: await db.cylinderMaker.count(), cylinders: await db.cylinder.count(), audits: await db.auditLog.count() };
    const register = w.batch(w.makers.ALP.id, [{ serial: '510001', tareKg: 13.5 }]);
    const stamps = { makerId: w.makers.ALP.id, serial: '240225', testDate: '2025-12', tareKg: 13.9 };

    const expectCode = async (req: PromiseLike<{ status: number; body: { code?: string } }>, status: number, code: string, what: string) => {
      const res = await req;
      expect({ what, status: res.status, code: res.body.code }).toEqual({ what, status, code });
    };

    // A driver: reads the makers (for "Which maker?"), and nothing else here.
    await calls.makers(std.DR1).expect(200);
    await expectCode(calls.createMaker(std.DR1, { name: 'Driver Gas', shortName: 'DRV' }), 403, 'PERMISSION_DENIED', 'driver adds a maker');
    await expectCode(calls.updateMaker(std.DR1, w.makers.ALP.id, { name: 'Driver Gas' }), 403, 'PERMISSION_DENIED', 'driver edits a maker');
    await expectCode(calls.register(std.DR1, register), 403, 'PERMISSION_DENIED', 'driver registers');
    await expectCode(calls.stamps(std.DR1, id, stamps), 403, 'PERMISSION_DENIED', 'driver fixes stamps');
    await expectCode(calls.adminList(std.DR1, { distributorId: std.DA.id }), 403, 'PERMISSION_DENIED', 'driver lists');
    await expectCode(calls.history(std.DR1, 'ALP 240225'), 403, 'PERMISSION_DENIED', 'driver reads a history');

    // A shop: reads the makers and its own cylinders; makers' writes and the office list are the office's.
    await calls.makers(std.DA).expect(200);
    await expectCode(calls.createMaker(std.DA, { name: 'Shop Gas', shortName: 'SHP' }), 403, 'PERMISSION_DENIED', 'shop adds a maker');
    await expectCode(calls.updateMaker(std.DA, w.makers.ALP.id, { isActive: false }), 403, 'PERMISSION_DENIED', 'shop archives a maker');
    await expectCode(calls.adminList(std.DA, { distributorId: std.DA.id }), 403, 'PERMISSION_DENIED', 'shop lists');
    // Another shop's cylinder answers like an unknown one.
    await expectCode(calls.stamps(std.DB, id, stamps), 404, 'NOT_FOUND', "other shop's stamps");
    await expectCode(calls.history(std.DB, 'ALP 240225'), 404, 'NOT_FOUND', "other shop's history by label");
    await expectCode(calls.history(std.DB, '240226'), 404, 'NOT_FOUND', "other shop's history by serial");
    await expectCode(calls.history(std.DB, 'ALP 240225', w.makers.ALP.id), 404, 'NOT_FOUND', "other shop's history with the maker");
    // A shop never adds to another shop: naming a distributor is refused.
    await expectCode(calls.register(std.DB, { ...register, distributorId: std.DA.id }), 400, 'VALIDATION_FAILED', 'shop names a distributor');

    // Signed out.
    for (const [method, url] of [
      ['get', '/cylinder-makers'],
      ['post', '/cylinder-makers'],
      ['patch', `/cylinder-makers/${w.makers.ALP.id}`],
      ['post', '/cylinders/register'],
      ['patch', `/cylinders/${id}/stamps`],
      ['get', `/admin/cylinders?distributorId=${std.DA.id}`],
    ] as const) {
      const res = await http(app)[method](`${API}${url}`);
      expect({ url, status: res.status }).toEqual({ url, status: 401 });
    }

    // The office may do all of it.
    await calls.adminList(std.SA2, { distributorId: std.DA.id }).expect(200);
    await calls.history(std.SA2, 'ALP 240225').expect(200);

    expect({ makers: await db.cylinderMaker.count(), cylinders: await db.cylinder.count(), audits: await db.auditLog.count() }).toEqual(before);
  });
});
