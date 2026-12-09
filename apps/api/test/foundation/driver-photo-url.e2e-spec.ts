/**
 * b1208 F1 (uploads.md §2.11): the driver photo link. The website stores the upload's 1-hour signed URL in
 * `users.profile_picture_url`, so the photo stopped showing an hour after it was saved. Every read now signs the
 * photo's `uploads/…` key again (`GET /drivers`, `GET /drivers/:id`, `GET /users/me`, `GET /users`, `GET
 * /users/:id`), and saving the same photo again (a freshly signed link of it) is no change. Object storage is the
 * real S3 client with `send` stubbed: links are signed for real and no bucket is needed.
 */
import type { INestApplication } from '@nestjs/common';
import { FilesService } from '../../src/modules/files/files.service';
import { SettingsService } from '../../src/modules/settings/settings.service';
import { createTestApp } from '../helpers/app';
import { authHeader } from '../helpers/auth';
import { getTestPrisma, resetDb } from '../helpers/db';
import { describeDb } from '../helpers/describe-db';
import { http as client } from '../helpers/http';
import { createStandardData, type StandardData } from '../helpers/standard-data';

jest.setTimeout(180_000);

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]), Buffer.alloc(2048, 0x46)]);

/** When a signed link was signed (`X-Amz-Date`, "20261208T060000Z"), as epoch ms; NaN when it isn't signed. */
function signedAt(url: string): number {
  const stamp = new URL(url).searchParams.get('X-Amz-Date') ?? '';
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(stamp);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) : Number.NaN;
}

/** The same link as signed two hours ago (what the website stored then): its `X-Amz-Date` moved back. */
function signedTwoHoursAgo(url: string): string {
  const parsed = new URL(url);
  const old = new Date(Date.now() - 2 * 3_600_000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  parsed.searchParams.set('X-Amz-Date', old);
  return parsed.toString();
}

describeDb('b1208 F1: the driver photo link', () => {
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

  const office = () => authHeader(std.SA1.actor);

  /** A fresh link: signed within the last few minutes, for the same object. */
  function expectFresh(url: string | null, key: string): void {
    expect(url).toEqual(expect.stringContaining(key));
    expect(url).toEqual(expect.stringContaining('X-Amz-Signature'));
    expect(Math.abs(Date.now() - signedAt(url as string))).toBeLessThan(10 * 60_000);
  }

  it('SEC-027 (b1208 F1) the driver photo saved hours ago still opens: every read signs it again; the same photo saved again is no change', async () => {
    // The office uploads the photo (purpose OTHER) and saves the link it got back, as the Drivers screen does.
    const upload = await http().post('/api/v1/files/upload').set(office()).attach('file', JPEG, { filename: 'kashif.jpg', contentType: 'image/jpeg' }).expect(201);
    const key = upload.body.key as string;
    expect(Math.abs(Date.now() - signedAt(upload.body.url))).toBeLessThan(10 * 60_000);
    await http().patch(`/api/v1/drivers/${std.DR1.id}/profile`).set(office()).send({ profilePictureUrl: upload.body.url }).expect(200);
    // Two hours later the stored link has expired (signed two hours ago, for one hour).
    const stored = signedTwoHoursAgo(upload.body.url);
    await db().user.update({ where: { id: std.DR1.userId }, data: { profilePictureUrl: stored } });
    expect(Date.now() - signedAt(stored)).toBeGreaterThan(3_600_000);

    // Every read answers a freshly signed link of the same photo.
    const list = (await http().get('/api/v1/drivers').set(office()).expect(200)).body as Array<{ id: string; user: { profilePictureUrl: string | null } }>;
    expectFresh(list.find((d) => d.id === std.DR1.id)?.user.profilePictureUrl ?? null, key);
    expect(list.find((d) => d.id === std.DR2.id)?.user.profilePictureUrl).toBeNull();
    expectFresh((await http().get(`/api/v1/drivers/${std.DR1.id}`).set(office()).expect(200)).body.user.profilePictureUrl, key);
    expectFresh((await http().get(`/api/v1/drivers/${std.DR1.id}`).set(authHeader(std.DR1.actor)).expect(200)).body.user.profilePictureUrl, key);
    expectFresh((await http().get('/api/v1/users/me').set(authHeader(std.DR1.actor)).expect(200)).body.profilePictureUrl, key);
    expectFresh((await http().get(`/api/v1/users/${std.DR1.userId}`).set(office()).expect(200)).body.profilePictureUrl, key);
    const users = (await http().get('/api/v1/users?role=DRIVER').set(office()).expect(200)).body as Array<{ id: string; profilePictureUrl: string | null }>;
    expectFresh(users.find((u) => u.id === std.DR1.userId)?.profilePictureUrl ?? null, key);
    // What is stored doesn't change by reading.
    expect((await db().user.findUniqueOrThrow({ where: { id: std.DR1.userId } })).profilePictureUrl).toBe(stored);

    // Saving the driver with the photo the screen shows (a fresh link of the same photo) is no change.
    const before = await db().auditLog.count({ where: { action: 'driver.update', resourceId: std.DR1.id } });
    const shown = (await http().get(`/api/v1/drivers/${std.DR1.id}`).set(office()).expect(200)).body.user.profilePictureUrl as string;
    await http().patch(`/api/v1/drivers/${std.DR1.id}/profile`).set(office()).send({ name: 'Kashif', profilePictureUrl: shown }).expect(200);
    await http().patch(`/api/v1/drivers/${std.DR1.id}/profile`).set(authHeader(std.DR1.actor)).send({ profilePictureUrl: upload.body.url }).expect(200);
    expect(await db().auditLog.count({ where: { action: 'driver.update', resourceId: std.DR1.id } })).toBe(before);
    expect((await db().user.findUniqueOrThrow({ where: { id: std.DR1.userId } })).profilePictureUrl).toBe(stored);

    // A different photo is a change, audited once; removing it too.
    const other = await http().post('/api/v1/files/upload').set(office()).attach('file', Buffer.concat([JPEG, Buffer.from([1])]), { filename: 'new.jpg', contentType: 'image/jpeg' }).expect(201);
    await http().patch(`/api/v1/drivers/${std.DR1.id}/profile`).set(office()).send({ profilePictureUrl: other.body.url }).expect(200);
    expect(await db().auditLog.count({ where: { action: 'driver.update', resourceId: std.DR1.id } })).toBe(before + 1);
    expectFresh((await http().get(`/api/v1/drivers/${std.DR1.id}`).set(office()).expect(200)).body.user.profilePictureUrl, other.body.key);
    const cleared = await http().patch(`/api/v1/drivers/${std.DR1.id}/profile`).set(office()).send({ profilePictureUrl: null }).expect(200);
    expect(cleared.body.user.profilePictureUrl).toBeNull();
    expect(await db().auditLog.count({ where: { action: 'driver.update', resourceId: std.DR1.id } })).toBe(before + 2);

    // A link outside the photo store is answered as it is.
    await db().user.update({ where: { id: std.DR2.userId }, data: { profilePictureUrl: 'https://cdn.example.com/imran.jpg' } });
    expect((await http().get(`/api/v1/drivers/${std.DR2.id}`).set(office()).expect(200)).body.user.profilePictureUrl).toBe('https://cdn.example.com/imran.jpg');
  });
});
