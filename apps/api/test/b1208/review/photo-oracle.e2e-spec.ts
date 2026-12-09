/**
 * b1208 review SEC-1 (= SRV-2): the F1 photo re-sign must not sign a key the driver wrote into his own photo.
 *
 * The probes (zz-rv1-srv2, zz-rv2-sec1) showed a driver turning the key of the shop's private top-up screenshot, or
 * any made-up key, into a fresh signed link through `GET /users/me` and `GET /drivers/<self>`. Now:
 * - on the driver's own `PATCH /drivers/:id/profile`, a new photo must be his own picture upload (purpose OTHER),
 *   else 404 FILE_NOT_FOUND and nothing changes (removing it is fine);
 * - on every read, a stored photo is signed only when its key is a picture upload (OTHER) of that user or of the
 *   office; any other key answers null, which also covers rows stored before the fix. A link outside the bucket is
 *   answered as it is, as before F1.
 * Object storage is the real S3 client with `send` stubbed (as SEC-027): links are signed for real, no bucket needed.
 */
import type { INestApplication } from '@nestjs/common';
import { FilesService } from '../../../src/modules/files/files.service';
import { SettingsService } from '../../../src/modules/settings/settings.service';
import { createTestApp } from '../../helpers/app';
import { authHeader } from '../../helpers/auth';
import { getTestPrisma, resetDb } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { http as client } from '../../helpers/http';
import { createStandardData, type StandardData } from '../../helpers/standard-data';

jest.setTimeout(180_000);

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]), Buffer.alloc(2048, 0x47)]);
const jpeg = (fill: number) => Buffer.concat([JPEG.subarray(0, 11), Buffer.alloc(2048, fill)]);

describeDb('b1208 review SEC-1 (= SRV-2): the driver photo is never a signing oracle', () => {
  let app: INestApplication;
  let std: StandardData;
  const db = () => getTestPrisma();
  const http = () => client(app);

  beforeAll(async () => {
    app = await createTestApp();
    const s3 = (app.get(FilesService) as unknown as { s3: { send: (command: unknown) => Promise<unknown> } }).s3;
    jest.spyOn(s3, 'send').mockImplementation(async () => ({}));
  });

  beforeEach(async () => {
    await resetDb();
    app.get(SettingsService).invalidate();
    std = await createStandardData();
  });

  afterAll(async () => {
    await app?.close();
  });

  const upload = async (actor: StandardData['DA'] | StandardData['SA1'] | StandardData['DR1'], fill: number, purpose?: string) => {
    const req = http().post('/api/v1/files/upload').set(authHeader(actor.actor));
    if (purpose) req.field('purpose', purpose);
    return (await req.attach('file', jpeg(fill), { filename: 'photo.jpg', contentType: 'image/jpeg' }).expect(201)).body as { fileId: string; key: string; url: string };
  };
  const me = async () => (await http().get('/api/v1/users/me').set(authHeader(std.DR1.actor)).expect(200)).body.profilePictureUrl as string | null;
  const self = async () => (await http().get(`/api/v1/drivers/${std.DR1.id}`).set(authHeader(std.DR1.actor)).expect(200)).body.user.profilePictureUrl as string | null;
  const office = async () => (await http().get(`/api/v1/drivers/${std.DR1.id}`).set(authHeader(std.SA1.actor)).expect(200)).body.user.profilePictureUrl as string | null;
  const stored = async () => (await db().user.findUniqueOrThrow({ where: { id: std.DR1.userId } })).profilePictureUrl;
  const patchSelf = (profilePictureUrl: unknown) => http().patch(`/api/v1/drivers/${std.DR1.id}/profile`).set(authHeader(std.DR1.actor)).send({ profilePictureUrl });

  it("SEC-039 RV-SEC-1 (= SRV-2) the driver can't store another party's key, a made-up key or a link as his photo: 404 FILE_NOT_FOUND, nothing changes", async () => {
    // The shop's private top-up screenshot; the normal route refuses it to the driver.
    const slip = await upload(std.DA, 0x47);
    expect((await db().storedFile.findUniqueOrThrow({ where: { id: slip.fileId } })).purpose).toBe('TOPUP_PROOF');
    expect((await http().get(`/api/v1/files/${slip.fileId}/url`).set(authHeader(std.DR1.actor)).expect(404)).body.code).toBe('FILE_NOT_FOUND');
    // An office picture (purpose OTHER) is the office's to put on a driver, not his.
    const officePhoto = await upload(std.SA1, 0x48);
    const auditBefore = await db().auditLog.count({ where: { action: 'driver.update', resourceId: std.DR1.id } });
    for (const value of [
      slip.key,
      `https://example.invalid/x/${slip.key}?old=1`,
      slip.url,
      'uploads/2026-12-05/00000000-0000-4000-8000-000000000000.jpg',
      officePhoto.key,
      'https://cdn.example.com/kashif.jpg',
    ]) {
      const res = await patchSelf(value).expect(404);
      expect([value, res.body.code]).toEqual([value, 'FILE_NOT_FOUND']);
    }
    expect(await stored()).toBeNull();
    expect(await db().auditLog.count({ where: { action: 'driver.update', resourceId: std.DR1.id } })).toBe(auditBefore);
    expect(await me()).toBeNull();

    // His own picture upload (purpose OTHER): saved, and every read signs it.
    const own = await upload(std.DR1, 0x49);
    expect((await db().storedFile.findUniqueOrThrow({ where: { id: own.fileId } })).purpose).toBe('OTHER');
    await patchSelf(own.url).expect(200);
    expect(await stored()).toBe(own.url);
    for (const url of [await me(), await self(), await office()]) {
      expect(url).toEqual(expect.stringContaining(own.key));
      expect(url).toEqual(expect.stringContaining('X-Amz-Signature='));
    }
    // A name change with the same photo shown (a fresh link of it) is still no photo change; removing it is allowed.
    await http().patch(`/api/v1/drivers/${std.DR1.id}/profile`).set(authHeader(std.DR1.actor)).send({ name: 'Kashif K', profilePictureUrl: await me() }).expect(200);
    expect(await stored()).toBe(own.url);
    await patchSelf(null).expect(200);
    expect(await stored()).toBeNull();
  });

  it('SEC-039 RV-SEC-1 (= SRV-2) a photo already stored with a key that is not that driver\'s or the office\'s picture is never signed: null on every read', async () => {
    const slip = await upload(std.DA, 0x4a); // the shop's TOPUP_PROOF
    const receipt = await upload(std.SA1, 0x4b, 'EXPENSE_RECEIPT'); // the office's, but not a picture of a person
    const otherDriver = await upload(std.DR2, 0x4c); // another driver's own picture
    const invented = 'uploads/2026-12-05/00000000-0000-4000-8000-000000000000.jpg';
    for (const value of [slip.key, `https://example.invalid/x/${slip.key}?old=1`, receipt.url, otherDriver.key, invented]) {
      // Written before the fix (the old free-text PATCH), straight into the row.
      await db().user.update({ where: { id: std.DR1.userId }, data: { profilePictureUrl: value } });
      expect([value, await me(), await self(), await office()]).toEqual([value, null, null, null]);
      const users = (await http().get('/api/v1/users?role=DRIVER').set(authHeader(std.SA1.actor)).expect(200)).body as Array<{ id: string; profilePictureUrl: string | null }>;
      expect(users.find((u) => u.id === std.DR1.userId)?.profilePictureUrl).toBeNull();
      const list = (await http().get('/api/v1/drivers').set(authHeader(std.SA1.actor)).expect(200)).body as Array<{ id: string; user: { profilePictureUrl: string | null } }>;
      expect(list.find((d) => d.id === std.DR1.id)?.user.profilePictureUrl).toBeNull();
    }

    // The office's picture upload, saved by the office: signed for every reader, as F1 wants.
    const officePhoto = await upload(std.SA1, 0x4d);
    await http().patch(`/api/v1/drivers/${std.DR1.id}/profile`).set(authHeader(std.SA1.actor)).send({ profilePictureUrl: officePhoto.url }).expect(200);
    for (const url of [await me(), await self(), await office()]) {
      expect(url).toEqual(expect.stringContaining(officePhoto.key));
      expect(url).toEqual(expect.stringContaining('X-Amz-Signature='));
    }
    // The other driver's own picture on his own profile is his: signed.
    await db().user.update({ where: { id: std.DR2.userId }, data: { profilePictureUrl: otherDriver.url } });
    expect((await http().get(`/api/v1/drivers/${std.DR2.id}`).set(authHeader(std.SA1.actor)).expect(200)).body.user.profilePictureUrl).toEqual(
      expect.stringContaining(otherDriver.key),
    );
    // A link outside the bucket is answered as it is (nothing is signed).
    await db().user.update({ where: { id: std.DR1.userId }, data: { profilePictureUrl: 'https://cdn.example.com/kashif.jpg' } });
    expect(await me()).toBe('https://cdn.example.com/kashif.jpg');
  });
});
