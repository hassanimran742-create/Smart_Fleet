/**
 * b1208 review SRV-X1: a shop cylinder whose stamped serial is shaped like a full old number ("LPG-C12345", label
 * "ALP LPG-C12345", stored before registration refused such serials) made the server's own day-end sheet
 * unreadable: the row read as another shop's number and the whole upload was refused, so the shop could not send
 * its day (probe zz-rv1-srv4b). The "Cylinder" cell is now read by its exact label first.
 */
import type { INestApplication } from '@nestjs/common';
import { readCylinderEntry } from '@smartfleet/shared-utils';
import { readDaySheet } from '../../helpers/day-end';
import { describeDb } from '../../helpers/describe-db';
import { createStampedCylinder } from '../../helpers/factories';
import { BOOT_TIMEOUT_MS, CASE_TIMEOUT_MS, createDayEndApp, D21, download, errorOf, freshWorld, upload, type DayWorld } from '../../inc3/dayend/support';

jest.setTimeout(CASE_TIMEOUT_MS);

describeDb('b1208 review SRV-X1: the day-end sheet with a serial shaped like an old number', () => {
  let app: INestApplication;
  let w: DayWorld;

  beforeAll(async () => {
    app = await createDayEndApp();
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    w = await freshWorld(app);
  });

  it('CYL-018 RV-SRV-X1 the shop downloads its sheet with "ALP LPG-C12345" and uploads it unchanged: accepted, and the day can be sent', async () => {
    const { db, std } = w;
    const stored = await createStampedCylinder(db, {
      distributorId: std.DA.id,
      makerId: std.makers.ALP.id,
      serial: 'LPG-C12345',
      cylinderTypeId: std.sizes.kg11_8,
      testDate: '2025-12',
      tareKg: 13.5,
      registered: { actorUserId: std.DA.userId, source: 'SCAN' },
    });
    // The label reads as an old number of a shop "ALPLPG": the cell must still be the shop's own cylinder.
    expect(readCylinderEntry('ALP LPG-C12345')[0]).toEqual({ kind: 'OLD_FULL', code: 'ALPLPG', shortNo: 12345 });

    const sheet = await download(w, D21);
    expect((await readDaySheet(sheet)).cylinders.map((row) => row.number)).toContain('ALP LPG-C12345');
    const accepted = await upload(w, sheet);
    expect(errorOf(accepted)).toEqual({ status: 200, code: undefined });
    // Its line is the stamped cylinder's.
    const day = await db.dayClose.findFirstOrThrow({ where: { distributorId: std.DA.id }, select: { id: true } });
    const line = await db.dayCloseLine.findFirst({ where: { dayCloseId: day.id, cylinderId: stored.id } });
    expect(line).not.toBeNull();
    // Sent for approval.
    const submit = await w.calls.submit(std.DA, D21, { version: accepted.body.version });
    expect(submit.status).toBe(200);
  });
});
