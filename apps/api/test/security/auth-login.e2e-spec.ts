/**
 * Sign-in (API_CONTRACT §3.3, §7.1): SEC-001, SEC-002, SEC-003, SEC-004, SEC-006 and SEC-040.
 */
import type { INestApplication } from '@nestjs/common';
import { DistributorStatus, UserRole, UserStatus } from '@prisma/client';
import { createHash } from 'crypto';
import { JS_RELEASE_VERSION } from '../../../mobile/src/api/release';
import { SettingsService } from '../../src/modules/settings/settings.service';
import { createTestApp } from '../helpers/app';
import { NEW_DRIVER_APP, NEW_SHOP_APP } from '../helpers/app-headers';
import { authHeader } from '../helpers/auth';
import { getTestPrisma, resetDb } from '../helpers/db';
import { describeDb } from '../helpers/describe-db';
import { createDistributor, createUser } from '../helpers/factories';
import { http } from '../helpers/http';
import { createStandardData, STANDARD_PHONES, type StandardData } from '../helpers/standard-data';
import { bearer, claimsOf, login, secretsIn, setPassword, useMemoryRateLimits, type MemoryRateLimitStore, APP_BOOT_TIMEOUT_MS, TEST_TIMEOUT_MS } from './security-helpers';

// Sign-ins hash with argon2 and the API boots once per suite: allow for a busy machine.
jest.setTimeout(TEST_TIMEOUT_MS);

const OTP_WORDS = /OTP|one-time code/i;

/** What the old pilot apps show (APP_RESTART_TO_UPDATE) and what the new apps' update screen opens on (APP_UPDATE_REQUIRED). */
const DELETE_THIS_APP = { statusCode: 426, code: 'APP_RESTART_TO_UPDATE', message: 'Delete this app and install Smart Fleet Shop or Driver from smartfleetpk.com/app.' };
const UPDATE_THE_APP = { statusCode: 426, code: 'APP_UPDATE_REQUIRED', message: 'Please update the app to continue.' };

describeDb('auth: sign-in', () => {
  let app: INestApplication;
  let limits: MemoryRateLimitStore;
  let std: StandardData;
  const db = () => getTestPrisma();

  beforeAll(async () => {
    app = await createTestApp();
    limits = useMemoryRateLimits(app);
  }, APP_BOOT_TIMEOUT_MS);

  beforeEach(async () => {
    await resetDb();
    limits.clear();
    std = await createStandardData();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('SEC-001 a distributor signs in with the phone typed in any normal form', async () => {
    await setPassword(std.DA.userId, 'Shop!Pass2026');
    // Step 1: local form with a space.
    const first = await login(app, '0321 1234567', 'Shop!Pass2026', 'distributor').expect(200);
    expect(Object.keys(first.body).sort()).toEqual(['accessToken', 'expiresIn', 'refreshToken', 'role']);
    expect(first.body).toMatchObject({ role: 'DISTRIBUTOR', expiresIn: 43200 });
    // Step 2: the claims.
    const user = await db().user.findUniqueOrThrow({ where: { id: std.DA.userId } });
    const claims = claimsOf(first.body.accessToken);
    expect(claims).toMatchObject({ sub: std.DA.userId, role: 'DISTRIBUTOR', distributorId: std.DA.id, tv: user.tokenVersion });
    expect(claims.driverId).toBeUndefined();
    // Step 3: the other forms.
    await login(app, '+923211234567', 'Shop!Pass2026', 'distributor').expect(200);
    await login(app, '0321-1234567', 'Shop!Pass2026', 'distributor').expect(200);
    // Step 4: the profile, with no secrets at any depth.
    for (const url of ['/api/v1/auth/me', '/api/v1/users/me']) {
      const res = await http(app).get(url).set(bearer(first.body.accessToken)).expect(200);
      expect(res.body).toMatchObject({ id: std.DA.userId, phone: STANDARD_PHONES.DA, role: 'DISTRIBUTOR' });
      expect({ url, secrets: secretsIn(res.body) }).toEqual({ url, secrets: [] });
    }
  });

  it('SEC-002 an unknown phone or a wrong password is refused the same way, and no account is created', async () => {
    await setPassword(std.DA.userId, 'Shop!Pass2026');
    const before = { users: await db().user.count(), tokens: await db().refreshToken.count() };
    const unknown = await login(app, '0300 9999999', 'Anything123').expect(401);
    const wrong = await login(app, STANDARD_PHONES.DA, 'WrongPass123').expect(401);
    for (const res of [unknown, wrong]) {
      expect(res.body).toMatchObject({ statusCode: 401, code: 'AUTH_INVALID_CREDENTIALS', message: 'Wrong phone number or password.' });
      expect(res.body.accessToken).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toMatch(OTP_WORDS);
    }
    const strip = (body: Record<string, unknown>) => ({ ...body, requestId: undefined, timestamp: undefined });
    expect(strip(unknown.body)).toEqual(strip(wrong.body));
    // Step 3.
    expect({ users: await db().user.count(), tokens: await db().refreshToken.count() }).toEqual(before);
    expect(await db().user.findUnique({ where: { phone: '+923009999999' } })).toBeNull();
  });

  it('SEC-003 accounts that aren\'t active can\'t sign in', async () => {
    const pending = await createDistributor({ businessName: 'Pending Gas', code: 'PG', zone: std.zones.North, status: DistributorStatus.PENDING });
    await db().user.update({ where: { id: pending.userId }, data: { status: UserStatus.PENDING } });
    const pendingPhone = (await db().user.findUniqueOrThrow({ where: { id: pending.userId } })).phone;
    await setPassword(pending.userId, 'Pending#2026');
    await setPassword(std.DR2.userId, 'Driver#2026');
    const office = authHeader(std.SA1.actor);
    await http(app)
      .patch(`/api/v1/users/${std.DR2.userId}/status`)
      .set(office)
      .send({ value: 'SUSPENDED', reason: 'Inactive sign-in test' })
      .expect(200);

    // Steps 1-2.
    for (const [phone, password, variant] of [
      [pendingPhone, 'Pending#2026', 'distributor'],
      [STANDARD_PHONES.DR2, 'Driver#2026', 'driver'],
    ] as const) {
      const res = await login(app, phone, password, variant).expect(403);
      expect(res.body).toMatchObject({ code: 'AUTH_ACCOUNT_NOT_ACTIVE', message: "This account isn't active. Call the office." });
      expect(res.body.accessToken).toBeUndefined();
    }
    // Step 3: a wrong password reveals nothing about the status.
    expect((await login(app, STANDARD_PHONES.DR2, 'Wrong#Pass1', 'driver').expect(401)).body.code).toBe('AUTH_INVALID_CREDENTIALS');
    // Step 4.
    await http(app).patch(`/api/v1/users/${std.DR2.userId}/status`).set(office).send({ value: 'ACTIVE', reason: 'Back on the road' }).expect(200);
    const back = await login(app, STANDARD_PHONES.DR2, 'Driver#2026', 'driver').expect(200);
    expect(back.body.accessToken).toEqual(expect.any(String));
  });

  it('SEC-004 locked roles can\'t sign in, including the seeded branch admin', async () => {
    const people = [
      await createUser({ role: UserRole.ADMIN, name: 'LPG Branch Admin' }),
      await createUser({ role: UserRole.DISPATCHER, name: 'Dispatcher Test' }),
      await createUser({ role: UserRole.STORE_KEEPER, name: 'Store Keeper Test' }),
      await createUser({ role: UserRole.CLIENT, name: 'Client Test' }),
    ];
    for (const person of people) await setPassword(person.id, 'Locked#2026');
    const attempts: Array<[string, string | undefined]> = [
      ...people.map((p) => [p.phone, 'admin-web'] as [string, string]),
      [people[3].phone, 'distributor'],
      ...people.map((p) => [p.phone, undefined] as [string, undefined]),
    ];
    for (const [phone, variant] of attempts) {
      limits.clear();
      const res = await login(app, phone, 'Locked#2026', variant).expect(403);
      expect({ variant, code: res.body.code }).toEqual({ variant, code: 'AUTH_ROLE_LOCKED' });
      expect(res.body.message).toBe("This account can't sign in. Call the office.");
      expect(res.body.accessToken).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toMatch(OTP_WORDS);
    }
  });

  it('SEC-006 signing in on the wrong app is refused with the name of the right app', async () => {
    await setPassword(std.DA.userId, 'Shop!Pass2026');
    await setPassword(std.DR1.userId, 'Driver#2026');
    await setPassword(std.SA1.id, 'Office#2026');
    const wrong = async (phone: string, password: string, variant: string, role: string, app_: string) => {
      const res = await login(app, phone, password, variant).expect(403);
      expect(res.body).toMatchObject({ code: 'AUTH_WRONG_APP', details: { role, app: app_ }, message: `This account is for the ${app_}.` });
      expect(res.body.accessToken).toBeUndefined();
    };
    // Step 1.
    await wrong(STANDARD_PHONES.DA, 'Shop!Pass2026', 'driver', 'DISTRIBUTOR', 'Smart Fleet shop app');
    await wrong(STANDARD_PHONES.DA, 'Shop!Pass2026', 'admin-web', 'DISTRIBUTOR', 'Smart Fleet shop app');
    // Step 2.
    await wrong(STANDARD_PHONES.DR1, 'Driver#2026', 'distributor', 'DRIVER', 'Smart Fleet Driver app');
    // Step 3.
    await wrong(STANDARD_PHONES.SA1, 'Office#2026', 'distributor', 'SUPER_ADMIN', 'Smart Fleet Office website');
    await wrong(STANDARD_PHONES.SA1, 'Office#2026', 'driver', 'SUPER_ADMIN', 'Smart Fleet Office website');
    limits.clear();
    // Step 4.
    await login(app, STANDARD_PHONES.DA, 'Shop!Pass2026', 'distributor').expect(200);
    await login(app, STANDARD_PHONES.DR1, 'Driver#2026', 'driver').expect(200);
    await login(app, STANDARD_PHONES.SA1, 'Office#2026', 'admin-web').expect(200);
    // Step 5: no variant header: no app check, but [launch] a shop or driver account then gets no tokens (SEC-040).
    expect((await login(app, STANDARD_PHONES.DA, 'Shop!Pass2026').expect(426)).body.code).toBe('APP_RESTART_TO_UPDATE');
    expect((await login(app, STANDARD_PHONES.DR1, 'Driver#2026').expect(426)).body.code).toBe('APP_RESTART_TO_UPDATE');
    await login(app, STANDARD_PHONES.SA1, 'Office#2026').expect(200);
  });

  it('SEC-040 a shop or driver gets tokens only from an app that sends a current X-App-Version; the office needs none', async () => {
    await setPassword(std.DA.userId, 'Shop!Pass2026');
    await setPassword(std.DR1.userId, 'Driver#2026');
    await setPassword(std.SA1.id, 'Office#2026');
    const office = authHeader(std.SA1.actor);
    const signIn = (phone: string, password: string, headers: Record<string, string>) =>
      http(app).post('/api/v1/auth/login').set(headers).send({ phone, password });
    const refresh = (refreshToken: string, headers: Record<string, string>) =>
      http(app).post('/api/v1/auth/refresh').set(headers).send({ refreshToken });
    const refusal = (res: { body: Record<string, unknown> }) => ({
      statusCode: res.body.statusCode,
      code: res.body.code,
      message: res.body.message,
      accessToken: res.body.accessToken,
    });
    const storedToken = (refreshToken: string) =>
      db().refreshToken.findUniqueOrThrow({ where: { tokenHash: createHash('sha256').update(refreshToken).digest('hex') } });
    const setMinimum = (variant: string, value: string) =>
      http(app).patch(`/api/v1/settings/app.minVersion.${variant}`).set(office).send({ value, reason: 'Sign-in gate test' }).expect(200);
    const tokensBefore = await db().refreshToken.count();

    // Step 1: the old pilot apps (no X-App-* header) with the right password: told to delete the app, no tokens.
    for (const phone of [STANDARD_PHONES.DA, STANDARD_PHONES.DR1]) {
      const res = await signIn(phone, phone === STANDARD_PHONES.DA ? 'Shop!Pass2026' : 'Driver#2026', {}).expect(426);
      expect(refusal(res)).toEqual({ ...DELETE_THIS_APP, accessToken: undefined });
      expect(JSON.stringify(res.body)).not.toMatch(OTP_WORDS);
    }
    expect(await db().refreshToken.count()).toBe(tokensBefore);
    // Nothing about the account shows without its password.
    expect((await signIn(STANDARD_PHONES.DA, 'Wrong#Pass1', {}).expect(401)).body.code).toBe('AUTH_INVALID_CREDENTIALS');
    // Step 2: a variant without a version, or with one that isn't x.y.z.
    expect(refusal(await signIn(STANDARD_PHONES.DA, 'Shop!Pass2026', { 'X-App-Variant': 'distributor' }).expect(426))).toEqual({
      ...DELETE_THIS_APP,
      accessToken: undefined,
    });
    expect(refusal(await signIn(STANDARD_PHONES.DR1, 'Driver#2026', { 'X-App-Variant': 'driver', 'X-App-Version': 'abc' }).expect(426))).toEqual({
      ...DELETE_THIS_APP,
      accessToken: undefined,
    });
    limits.clear();
    // Step 3: the office website sends no version (and may send no header at all).
    await signIn(STANDARD_PHONES.SA1, 'Office#2026', {}).expect(200);
    const officeSession = await signIn(STANDARD_PHONES.SA1, 'Office#2026', { 'X-App-Variant': 'admin-web' }).expect(200);
    // Step 4: the 1.0.0 apps (their variant and version, apps/mobile/src/api/client.ts appHeaders).
    const shop = await signIn(STANDARD_PHONES.DA, 'Shop!Pass2026', NEW_SHOP_APP).expect(200);
    expect(shop.body).toMatchObject({ role: 'DISTRIBUTOR', accessToken: expect.any(String), refreshToken: expect.any(String) });
    expect((await signIn(STANDARD_PHONES.DR1, 'Driver#2026', NEW_DRIVER_APP).expect(200)).body.role).toBe('DRIVER');

    // Step 5: refresh. Without a version it is refused before the rotation, so the token isn't spent.
    expect(refusal(await refresh(shop.body.refreshToken, {}).expect(426))).toEqual({ ...DELETE_THIS_APP, accessToken: undefined });
    expect((await storedToken(shop.body.refreshToken)).revokedAt).toBeNull();
    const renewed = await refresh(shop.body.refreshToken, NEW_SHOP_APP).expect(200);
    expect(renewed.body.role).toBe('DISTRIBUTOR');
    await refresh(officeSession.body.refreshToken, {}).expect(200);
    // Step 6: a password change issues tokens too: nothing is changed without a version.
    const tvBefore = (await db().user.findUniqueOrThrow({ where: { id: std.DA.userId } })).tokenVersion;
    const change = await http(app)
      .post('/api/v1/auth/change-password')
      .set(bearer(renewed.body.accessToken))
      .send({ currentPassword: 'Shop!Pass2026', newPassword: 'NewShop#2026' })
      .expect(426);
    expect(refusal(change)).toEqual({ ...DELETE_THIS_APP, accessToken: undefined });
    expect((await db().user.findUniqueOrThrow({ where: { id: std.DA.userId } })).tokenVersion).toBe(tvBefore);

    // Step 7: the shop minimum one release above the 1.0.0 apps.
    const [major, minor, patch] = JS_RELEASE_VERSION.split('.').map(Number);
    const next = `${major}.${minor}.${patch + 1}`;
    await setMinimum('distributor', next);
    limits.clear();
    // The 1.0.0 shop app gets its update screen (the update gate reads X-App-Variant first)...
    expect(refusal(await signIn(STANDARD_PHONES.DA, 'Shop!Pass2026', NEW_SHOP_APP).expect(426))).toEqual({ ...UPDATE_THE_APP, accessToken: undefined });
    expect(refusal(await refresh(renewed.body.refreshToken, NEW_SHOP_APP).expect(426))).toEqual({ ...UPDATE_THE_APP, accessToken: undefined });
    expect((await storedToken(renewed.body.refreshToken)).revokedAt).toBeNull();
    // ...a version below the minimum without a variant is told to delete the app...
    expect(refusal(await signIn(STANDARD_PHONES.DA, 'Shop!Pass2026', { 'X-App-Version': JS_RELEASE_VERSION }).expect(426))).toEqual({
      ...DELETE_THIS_APP,
      accessToken: undefined,
    });
    // ...and the next release signs in. The driver minimum didn't change.
    await signIn(STANDARD_PHONES.DA, 'Shop!Pass2026', { 'X-App-Variant': 'distributor', 'X-App-Version': next }).expect(200);
    await refresh(renewed.body.refreshToken, { 'X-App-Version': next }).expect(200);
    await signIn(STANDARD_PHONES.DR1, 'Driver#2026', NEW_DRIVER_APP).expect(200);
    await signIn(STANDARD_PHONES.SA1, 'Office#2026', {}).expect(200);
    await setMinimum('distributor', '0.0.0');
    app.get(SettingsService).invalidate();
  });
});
