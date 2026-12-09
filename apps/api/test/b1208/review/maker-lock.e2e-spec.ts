/**
 * b1208 review SRV-3 (hardening): `PATCH /cylinders/:id/stamps` now reads the maker `FOR SHARE`, as a registration
 * does, so a stamp racing the office's archive of that maker answers 409 CYLINDER_MAKER_ARCHIVED instead of landing
 * on the just-archived maker (probe zz-rv1-srv3, cases 3 and 4). The two orders that already held stay as they were:
 * a rename first, the stamp waits and gets the new short name; the stamp first, the rename waits and is refused.
 * Each interleaving holds one transaction open at its audit write, the last step before its commit.
 */
import type { INestApplication } from '@nestjs/common';
import { AuditLogService } from '../../../src/modules/audit-log/audit-log.service';
import { createTestApp } from '../../helpers/app';
import { describeDb } from '../../helpers/describe-db';
import { createMaker } from '../../helpers/factories';
import { cylinderWorld, type CylinderWorld } from '../cylinders/support';

jest.setTimeout(180_000);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describeDb('b1208 review SRV-3: stamps hold the maker FOR SHARE', () => {
  let app: INestApplication;
  let w: CylinderWorld;
  /** The audit action to hold, and the hooks of the hold. */
  let hold: { action: string; reached: () => void; release: Promise<void> } | null = null;

  beforeAll(async () => {
    app = await createTestApp();
    const audit = app.get(AuditLogService);
    const original = audit.record.bind(audit);
    jest.spyOn(audit, 'record').mockImplementation(async (event, tx) => {
      const h = hold;
      if (h && event.action === h.action) {
        hold = null;
        h.reached();
        await h.release;
      }
      return original(event, tx);
    });
  });

  beforeEach(async () => {
    hold = null;
    w = await cylinderWorld(app, { old: true });
  });

  afterAll(async () => {
    await app?.close();
  });

  /** Holds the next audit write of `action` open; `reached` resolves once a transaction is parked there. */
  function holdAt(action: string): { reached: Promise<void>; release: () => void } {
    let reached!: () => void;
    let release!: () => void;
    const reachedP = new Promise<void>((resolve) => (reached = resolve));
    const releaseP = new Promise<void>((resolve) => (release = resolve));
    hold = { action, reached, release: releaseP };
    return { reached: reachedP, release };
  }

  /** Starts a supertest request now; `done()` tells whether it answered yet. */
  function start(req: PromiseLike<{ status: number; body: Record<string, unknown> }>) {
    let finished = false;
    const result = Promise.resolve(req).then((res) => {
      finished = true;
      return res;
    });
    return { result, done: () => finished };
  }

  it('CYL-019 RV-SRV-3 an archive first: the stamp waits for it, then answers CYLINDER_MAKER_ARCHIVED (it no longer lands on the archived maker)', async () => {
    const { calls, std, db } = w;
    const gam = await createMaker(db, { name: 'Gamma Gas', shortName: 'GAM' });
    const target = w.old[2];

    const parked = holdAt('cylinder_maker.update');
    const archive = start(calls.updateMaker(std.SA1, gam.id, { isActive: false }));
    await parked.reached;

    const stamp = start(calls.stamps(std.DA, target.id, { makerId: gam.id, serial: '880003', testDate: '2025-12', tareKg: 13.5 }));
    await sleep(1_500);
    expect(stamp.done()).toBe(false); // waits on the maker's FOR UPDATE

    parked.release();
    expect((await archive.result).status).toBe(200);
    const stamped = await stamp.result;
    expect({ status: stamped.status, code: stamped.body.code }).toEqual({ status: 409, code: 'CYLINDER_MAKER_ARCHIVED' });
    expect(await db.cylinder.findUniqueOrThrow({ where: { id: target.id }, select: { makerId: true, serial: true } })).toMatchObject({ makerId: null });
    expect(await db.auditLog.count({ where: { action: 'cylinders.stamps', resourceId: target.id } })).toBe(0);
  });

  it('CYL-019 RV-SRV-3 an archive and a short-name change in one PATCH, first: the stamp is refused too (no cylinder on an archived maker)', async () => {
    const { calls, std, db } = w;
    const gam = await createMaker(db, { name: 'Gamma Gas', shortName: 'GAM' });
    const target = w.old[4];

    const parked = holdAt('cylinder_maker.update');
    const change = start(calls.updateMaker(std.SA1, gam.id, { isActive: false, shortName: 'GMX' }));
    await parked.reached;

    const stamp = start(calls.stamps(std.DA, target.id, { makerId: gam.id, serial: '880005', testDate: '2025-12', tareKg: 13.5 }));
    await sleep(1_500);
    expect(stamp.done()).toBe(false);

    parked.release();
    expect((await change.result).status).toBe(200);
    const stamped = await stamp.result;
    expect({ status: stamped.status, code: stamped.body.code }).toEqual({ status: 409, code: 'CYLINDER_MAKER_ARCHIVED' });
    expect(await db.cylinder.count({ where: { makerId: gam.id } })).toBe(0);
  });

  it('CYL-019 RV-SRV-3 a rename first: the stamp waits and is answered with the new short name; the stamp first: the rename waits and is refused', async () => {
    const { calls, std, db } = w;
    const gam = await createMaker(db, { name: 'Gamma Gas', shortName: 'GAM' });

    // The rename first.
    let parked = holdAt('cylinder_maker.update');
    const rename = start(calls.updateMaker(std.SA1, gam.id, { shortName: 'GMX' }));
    await parked.reached;
    const first = start(calls.stamps(std.DA, w.old[0].id, { makerId: gam.id, serial: '880001', testDate: '2025-12', tareKg: 13.5 }));
    await sleep(1_500);
    expect(first.done()).toBe(false);
    parked.release();
    expect((await rename.result).status).toBe(200);
    const stamped = await first.result;
    expect({ status: stamped.status, label: stamped.body.label }).toEqual({ status: 200, label: 'GMX 880001' });

    // The stamp first (another maker, never used): the rename waits for the stamp's lock, then the short name is used.
    const zed = await createMaker(db, { name: 'Zed Gas', shortName: 'ZED' });
    parked = holdAt('cylinders.stamps');
    const second = start(calls.stamps(std.DA, w.old[1].id, { makerId: zed.id, serial: '880002', testDate: '2025-12', tareKg: 13.5 }));
    await parked.reached;
    const blocked = start(calls.updateMaker(std.SA1, zed.id, { shortName: 'ZEX' }));
    await sleep(1_500);
    expect(blocked.done()).toBe(false);
    parked.release();
    expect((await second.result).body).toMatchObject({ label: 'ZED 880002' });
    const refused = await blocked.result;
    expect({ status: refused.status, code: refused.body.code }).toEqual({ status: 409, code: 'CYLINDER_MAKER_SHORT_LOCKED' });
    expect(await db.cylinderMaker.findUniqueOrThrow({ where: { id: zed.id }, select: { shortName: true } })).toEqual({ shortName: 'ZED' });
  });
});
