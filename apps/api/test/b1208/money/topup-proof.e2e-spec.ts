/**
 * b1208 (change 9, uploads.md §2): a top-up request can be sent without its screenshot, but the office can't approve
 * it until the shop adds one (`POST /payments/:id/proof`); the shop can change it while the request is being checked.
 * The tech team's settings-CLI switch `topup.proofRequired` turns the rule off for a storage outage. The Today
 * summary counts the requests waiting for a screenshot, and its "Oldest" counts only the ones the office can approve.
 * TOP-032, TOP-033, TOP-034, TOP-039, and approve racing add-proof. No route here moves money except the approval.
 */
import { randomUUID } from 'crypto';
import type { INestApplication } from '@nestjs/common';
import type { StoredFilePurpose } from '@prisma/client';
import { SettingsService } from '../../../src/modules/settings/settings.service';
import { createTestApp } from '../../helpers/app';
import { authHeader } from '../../helpers/auth';
import { getTestPrisma, resetDb, walletMismatches } from '../../helpers/db';
import { describeDb } from '../../helpers/describe-db';
import { seedProofFile } from '../../helpers/factories';
import { http as client } from '../../helpers/http';
import { createStandardData, type StandardData } from '../../helpers/standard-data';
import { auditRows, balanceOf, key, minutesAgo, seedTopup, setCompanyAccount, setSetting } from '../../money/money-fixtures';

jest.setTimeout(300_000);

describeDb('b1208 money: the top-up screenshot', () => {
  let app: INestApplication;
  let std: StandardData;
  const db = () => getTestPrisma();
  const http = () => client(app);
  let n = 0;
  const nextKey = () => key('e', ++n);

  beforeAll(async () => {
    process.env.APP_ENV ??= 'test';
    app = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb();
    app.get(SettingsService).invalidate();
    std = await createStandardData();
    await setCompanyAccount(app);
  });

  afterAll(async () => {
    await app?.close();
  });

  const shop = () => authHeader(std.DA.actor);
  const office = () => authHeader(std.SA1.actor);

  /** "Tell us you paid", Rs 5,000, with or without a screenshot. */
  function tellUs(extra: Record<string, unknown> = {}, who = shop()) {
    return http()
      .post('/api/v1/payments/topup-requests')
      .set(who)
      .set('Idempotency-Key', nextKey())
      .send({ amountPaisa: 500000, payerName: 'Ahmed Raza', payerChannel: 'BANK_APP', ...extra });
  }

  function addProof(paymentId: string, proofFileId: unknown, who = shop()) {
    return http().post(`/api/v1/payments/${paymentId}/proof`).set(who).send({ proofFileId });
  }

  function approve(paymentId: string, bankReference: string, bankAmountPaisa = 500000) {
    return http().post(`/api/v1/payments/${paymentId}/approve`).set(office()).send({ bankReference, bankAmountPaisa, bankTime: minutesAgo(5) });
  }

  const summary = async () => (await http().get('/api/v1/admin/summary').set(office()).expect(200)).body.topups;

  /** A stored file of `purpose` uploaded by `userId`, as FilesService.upload stores it. */
  async function storedFile(userId: string, purpose: StoredFilePurpose): Promise<string> {
    const row = await db().storedFile.create({
      data: {
        storageKey: `uploads/2026-12-08/${randomUUID()}.jpg`,
        purpose,
        mimeType: 'image/jpeg',
        sizeBytes: 2048,
        sha256: randomUUID().replace(/-/g, '').padEnd(64, '7'),
        uploadedByUserId: userId,
      },
    });
    return row.id;
  }

  it('TOP-032 a request sent without a screenshot waits: the office can reject it but not approve it', async () => {
    const ledgerBefore = await db().ledgerEntry.count();
    // Step 1: sent without a screenshot.
    const created = await tellUs().expect(201);
    expect(created.body).toMatchObject({ status: 'PENDING', stage: 'BEING_CHECKED', proofUrl: null, hasProof: false, needsProof: true, allowedActions: ['ADD_PROOF'] });
    const id = created.body.id as string;
    // Step 2: the office sees it waiting for the shop: it can only reject it; the Today card says so.
    const seen = await http().get(`/api/v1/payments/${id}`).set(office()).expect(200);
    expect(seen.body).toMatchObject({ hasProof: false, needsProof: true, allowedActions: ['REJECT'] });
    const queue = await http().get('/api/v1/admin/topups?tab=to-check').set(office()).expect(200);
    expect(queue.body.items).toEqual([expect.objectContaining({ id, needsProof: true, allowedActions: ['REJECT'] })]);
    expect(await summary()).toMatchObject({ toCheck: 1, oldestWaitingAt: created.body.createdAt, waitingForProof: 1, oldestReadyAt: null });
    expect((await http().get('/api/v1/payments/mine').set(shop()).expect(200)).body[0]).toMatchObject({ id, needsProof: true, allowedActions: ['ADD_PROOF'] });
    // Step 3: approving is refused before any bank field is looked at; nothing moves, the reference stays unused.
    const refused = await approve(id, 'FT-9001').expect(409);
    expect(refused.body).toMatchObject({ code: 'TOPUP_PROOF_REQUIRED', message: "Waiting for the shop's screenshot." });
    expect(refused.body.details ?? {}).toEqual({});
    const odd = await http().post(`/api/v1/payments/${id}/approve`).set(office()).send({ bankReference: 'FT-9002', bankAmountPaisa: 450050, bankTime: minutesAgo(5) }).expect(400);
    expect(odd.body.code).toBe('AMOUNT_NOT_WHOLE_RUPEES');
    expect((await approve(id, 'FT-9003', 40000).expect(409)).body.code).toBe('TOPUP_PROOF_REQUIRED');
    expect(await db().payment.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'PENDING', bankReference: null, verifiedByUserId: null });
    expect(await db().ledgerEntry.count()).toBe(ledgerBefore);
    expect(await auditRows('topup.approve')).toEqual([]);
    expect(await db().payment.count({ where: { bankReferenceKey: 'FT9001' } })).toBe(0);
    // Step 4: rejecting it needs no screenshot.
    const rejected = await http().post(`/api/v1/payments/${id}/reject`).set(office()).send({ reasonCode: 'OTHER', note: 'Send it again with the screenshot.' }).expect(200);
    expect(rejected.body.payment).toMatchObject({ status: 'REJECTED', hasProof: false, needsProof: false, allowedActions: [] });
    expect(await summary()).toMatchObject({ toCheck: 0, waitingForProof: 0, oldestReadyAt: null });
    expect(await balanceOf(std.DA.id)).toBe(500_000n);
  });

  it('TOP-033 the shop adds the screenshot later, can change it while it is being checked, and the office then approves', async () => {
    const id = (await tellUs().expect(201)).body.id as string;
    const f1 = (await seedProofFile(db(), { userId: std.DA.userId, distributorId: std.DA.id })).id;
    const f2 = (await seedProofFile(db(), { userId: std.DA.userId, distributorId: std.DA.id })).id;
    // Step 1: added later.
    const added = await addProof(id, f1).expect(200);
    expect(added.headers['x-already-applied']).toBeUndefined();
    expect(added.body).toMatchObject({ id, status: 'PENDING', hasProof: true, needsProof: false, allowedActions: ['ADD_PROOF'] });
    expect(added.body.proofUrl).toEqual(expect.stringContaining('X-Amz-Signature'));
    let rows = await auditRows('topup.proof_add');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorKind: 'USER', actorUserId: std.DA.userId, resourceType: 'Payment', resourceId: id, distributorId: std.DA.id });
    expect(rows[0].diff).toMatchObject({ shortCode: 'AG-T001', distributor: 'Ahmed Gas', amountPaisa: '500000', replaced: false, before: { proofFileId: null }, after: { proofFileId: f1 } });
    // Step 2: the same file again (a lost answer retried): nothing changes.
    const repeat = await addProof(id, f1.toUpperCase()).expect(200);
    expect(repeat.headers['x-already-applied']).toBe('true');
    expect(await auditRows('topup.proof_add')).toHaveLength(1);
    // Step 3: changed to another picture; the first stays on record.
    const changed = await addProof(id, f2).expect(200);
    expect(changed.headers['x-already-applied']).toBeUndefined();
    expect((await db().payment.findUniqueOrThrow({ where: { id } })).proofFileId).toBe(f2);
    rows = await auditRows('topup.proof_add');
    expect(rows).toHaveLength(2);
    expect(rows[1].diff).toMatchObject({ replaced: true, before: { proofFileId: f1 }, after: { proofFileId: f2 } });
    expect(await db().storedFile.count({ where: { id: { in: [f1, f2] } } })).toBe(2);
    // Step 4: someone else's picture, an expense receipt, an unknown file: FILE_NOT_FOUND, nothing changes.
    const theirs = (await seedProofFile(db(), { userId: std.DB.userId, distributorId: std.DB.id })).id;
    const receipt = await storedFile(std.DA.userId, 'EXPENSE_RECEIPT');
    for (const fileId of [theirs, receipt, randomUUID()]) {
      const res = await addProof(id, fileId).expect(404);
      expect(res.body).toMatchObject({ code: 'FILE_NOT_FOUND', message: "We couldn't find this file. Upload it again." });
    }
    // Another shop: the request reads like an unknown one; the office and drivers can't add it; bad input.
    const other = await addProof(id, theirs, authHeader(std.DB.actor)).expect(404);
    const unknown = await addProof(randomUUID(), f1).expect(404);
    expect({ ...other.body, requestId: null, timestamp: null, path: null }).toEqual({ ...unknown.body, requestId: null, timestamp: null, path: null, code: 'NOT_FOUND' });
    expect((await addProof('not-an-id', f1).expect(404)).body.code).toBe('NOT_FOUND');
    for (const who of [office(), authHeader(std.DR1.actor)]) expect((await addProof(id, f1, who).expect(403)).body.code).toBe('PERMISSION_DENIED');
    for (const body of [{ proofFileId: 'x' }, {}]) {
      const res = await http().post(`/api/v1/payments/${id}/proof`).set(shop()).send(body).expect(400);
      expect(res.body.details.fields[0].path).toBe('proofFileId');
    }
    const badKey = await http().post(`/api/v1/payments/${id}/proof`).set(shop()).set('Idempotency-Key', 'nope').send({ proofFileId: f1 }).expect(400);
    expect(badKey.body.details.fields[0]).toMatchObject({ path: 'Idempotency-Key', code: 'INVALID_ID' });
    expect((await db().payment.findUniqueOrThrow({ where: { id } })).proofFileId).toBe(f2);
    expect(await auditRows('topup.proof_add')).toHaveLength(2);
    // Step 5: the office can approve now, once, against the screenshot it saw.
    expect((await http().get(`/api/v1/payments/${id}`).set(office()).expect(200)).body).toMatchObject({ hasProof: true, needsProof: false, allowedActions: ['APPROVE', 'REJECT'] });
    const approved = await approve(id, 'FT-3301').expect(200);
    expect(approved.body.payment).toMatchObject({ status: 'SUCCESS', allowedActions: [] });
    expect((await auditRows('topup.approve'))[0].diff).toMatchObject({ proofFileId: f2, bankReference: 'FT-3301' });
    expect(await balanceOf(std.DA.id)).toBe(1_000_000n);
    // Step 6: decided: the screenshot can't change any more, and the shop isn't told who decided.
    const late = await addProof(id, f1).expect(409);
    expect(late.body).toMatchObject({ code: 'TOPUP_NOT_PENDING', details: { status: 'SUCCESS', reviewedBy: null } });
    expect(late.body.details.reviewedAt).toEqual(expect.any(String));
    const same = await addProof(id, f2).expect(200);
    expect(same.headers['x-already-applied']).toBe('true');
    expect(same.body).toMatchObject({ status: 'SUCCESS', allowedActions: [] });
    expect(await auditRows('topup.proof_add')).toHaveLength(2);
    expect(await walletMismatches()).toEqual([]);
  });

  it("TOP-034 the tech team's switch topup.proofRequired lets the office approve without a screenshot", async () => {
    // Step 1: the website can't change it.
    const refused = await http().patch('/api/v1/settings/topup.proofRequired').set(office()).send({ value: false, reason: 'Uploads are down today' }).expect(403);
    expect(refused.body.code).toBe('SETTING_NOT_EDITABLE');
    const listed = await http().get('/api/v1/settings').set(office()).expect(200);
    expect((listed.body as Array<{ key: string; editable: boolean; value: unknown }>).find((row) => row.key === 'topup.proofRequired')).toMatchObject({ editable: false, value: true });
    // Step 2: the logged CLI switches it off (System cli:settings, with a reason).
    await setSetting(app, 'topup.proofRequired', false);
    const cli = (await auditRows('setting.update')).filter((row) => (row.diff as { key?: string })?.key === 'topup.proofRequired');
    expect(cli).toEqual([expect.objectContaining({ actorKind: 'SYSTEM', actorLabel: 'cli:settings' })]);
    // Step 3: a request without a screenshot is approvable; nothing waits for one.
    const id = (await tellUs().expect(201)).body.id as string;
    expect((await http().get(`/api/v1/payments/${id}`).set(shop()).expect(200)).body).toMatchObject({ hasProof: false, needsProof: false });
    expect((await http().get(`/api/v1/payments/${id}`).set(office()).expect(200)).body).toMatchObject({ needsProof: false, allowedActions: ['APPROVE', 'REJECT'] });
    expect(await summary()).toMatchObject({ toCheck: 1, waitingForProof: 0 });
    const approved = await approve(id, 'FT-3401').expect(200);
    expect(approved.body.payment.status).toBe('SUCCESS');
    expect((await auditRows('topup.approve'))[0].diff).toMatchObject({ proofFileId: null });
    // Step 4: back on, a new request without one waits again.
    await setSetting(app, 'topup.proofRequired', true);
    const next = (await tellUs().expect(201)).body;
    expect(next).toMatchObject({ needsProof: true });
    expect((await approve(next.id, 'FT-3402').expect(409)).body.code).toBe('TOPUP_PROOF_REQUIRED');
  });

  it('TOP-039 the Today card counts top-ups waiting for a screenshot; "Oldest" counts only the ones the office can approve', async () => {
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    // A: older, no screenshot; B: newer, with one; C: an approved one (never counted).
    const A = await seedTopup({ distributor: std.DA, amountPaisa: 500_000n, proof: false, createdAt: at(90) });
    const B = await seedTopup({ distributor: std.DB, amountPaisa: 200_000n, createdAt: at(30) });
    await seedTopup({ distributor: std.DA, amountPaisa: 100_000n, status: 'SUCCESS', bankReference: 'FT-3901', bankAmountPaisa: 100_000n, completedAt: at(10), verifiedByUserId: std.SA1.id, createdAt: at(120) });
    const rowA = await db().payment.findUniqueOrThrow({ where: { id: A.id } });
    const rowB = await db().payment.findUniqueOrThrow({ where: { id: B.id } });
    // Step 1.
    expect(await summary()).toMatchObject({
      toCheck: 2,
      oldestWaitingAt: rowA.createdAt.toISOString(),
      waitingForProof: 1,
      oldestReadyAt: rowB.createdAt.toISOString(),
    });
    // An old row's slip URL counts as a screenshot; an empty one doesn't.
    await db().payment.update({ where: { id: A.id }, data: { proofUrl: '' } });
    expect(await summary()).toMatchObject({ waitingForProof: 1, oldestReadyAt: rowB.createdAt.toISOString() });
    await db().payment.update({ where: { id: A.id }, data: { proofUrl: 'https://slips.example/uploads/2026-10-22/old.jpg' } });
    expect(await summary()).toMatchObject({ toCheck: 2, waitingForProof: 0, oldestReadyAt: rowA.createdAt.toISOString() });
    expect((await http().get(`/api/v1/payments/${A.id}`).set(office()).expect(200)).body).toMatchObject({ hasProof: true, allowedActions: ['APPROVE', 'REJECT'] });
    // With the rule off, every request being checked is approvable.
    await db().payment.update({ where: { id: A.id }, data: { proofUrl: null } });
    await setSetting(app, 'topup.proofRequired', false);
    expect(await summary()).toMatchObject({ toCheck: 2, waitingForProof: 0, oldestReadyAt: rowA.createdAt.toISOString() });
    await setSetting(app, 'topup.proofRequired', true);
  });

  it('TOP-033 approve racing add-proof: never a credit without the screenshot; ledger and audit rows match', async () => {
    const outcomes = new Set<string>();
    for (let round = 1; round <= 20; round++) {
      const P = await seedTopup({ distributor: std.DA, amountPaisa: 50_000n, proof: false });
      const file = (await seedProofFile(db(), { userId: std.DA.userId, distributorId: std.DA.id })).id;
      // Odd rounds send the approval first, even rounds the screenshot, so both orders get their turn at the lock.
      const approving = () => approve(P.id, `FT-RACE-${round}`, 50000);
      const adding = () => addProof(P.id, file);
      const [approval, proof] =
        round % 2 === 1
          ? await Promise.all([approving(), adding()])
          : await Promise.all([adding(), approving()]).then(([added, approved]) => [approved, added] as const);
      expect({ round, proof: proof.status }).toEqual({ round, proof: 200 });
      expect({ round, approval: approval.status, code: approval.body.code }).toEqual(
        approval.status === 200 ? { round, approval: 200, code: undefined } : { round, approval: 409, code: 'TOPUP_PROOF_REQUIRED' },
      );
      outcomes.add(String(approval.status));
      const row = await db().payment.findUniqueOrThrow({ where: { id: P.id } });
      expect({ round, proofFileId: row.proofFileId }).toEqual({ round, proofFileId: file });
      expect({ round, status: row.status }).toEqual({ round, status: approval.status === 200 ? 'SUCCESS' : 'PENDING' });
    }
    // Every credit has its screenshot; ledger rows, approvals and audit rows agree.
    const approved = await db().payment.findMany({ where: { status: 'SUCCESS' } });
    expect(approved.every((row) => row.proofFileId !== null)).toBe(true);
    expect(await db().ledgerEntry.count({ where: { entryType: 'CREDIT_TOPUP' } })).toBe(approved.length);
    expect(await auditRows('topup.approve')).toHaveLength(approved.length);
    expect(await auditRows('topup.proof_add')).toHaveLength(20);
    expect(await balanceOf(std.DA.id)).toBe(500_000n + 50_000n * BigInt(approved.length));
    expect(await walletMismatches()).toEqual([]);
    // eslint-disable-next-line no-console
    console.log(`[topup-proof race] approve answers seen: ${[...outcomes].sort().join(', ')}`);
  });
});
