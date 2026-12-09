/**
 * MIG-022…MIG-025: owner_batch_1208 (DATA_MODEL §5.8; BUILD_SPEC §2; the owner's batch of 2026-12-08, changes 2–8),
 * one migration in four parts:
 * - MIG-022 cylinder identity: makers, stamps and the maker + serial key, with nothing else changed;
 * - MIG-023 the visit's reasons: the "given fewer" and take-back reasons on the order, and backfill B1;
 * - MIG-024 the confirmation sends and the no-answer mark: who sent each message (backfill B2) and the revised
 *   `delivery_confirmations_no_answer_chk` (a DRIVER mark needs its user, a LINK_EXPIRED mark has none);
 * - MIG-025 customer contacts: the second number, other people, recipients, text replies, and backfill B3.
 *
 * Each part is proved two ways:
 * 1. a fresh database migrates from empty with no drift from schema.prisma, and has the part's tables, columns,
 *    keys, foreign keys (all RESTRICT) and CHECKs;
 * 2. a database at the flat-cost release (df24823) loaded with Increment 2-shaped rows (inc3/db/fixtures/inc2-today.sql,
 *    plus trip_stops notes with takeBackShort JSON and one non-JSON note, shop and office share rows beside the system
 *    text, and answered, pending and expired confirmations) goes on through migrate.sh with the current release: each
 *    backfill is exact, running it again changes nothing, every column every table had is unchanged, each CHECK
 *    refuses what it should, and no money moved. The file's own shape is checked in owner-batch-1208-contracts.spec.ts.
 */
import * as path from 'path';
import type { PrismaClient } from '@prisma/client';
import { describeDb } from '../helpers/describe-db';
import {
  appliedMigrations,
  createScratchDb,
  deployRelease,
  disconnectAdmin,
  executeSql,
  executeSqlFile,
  FLAT_COST_MIGRATION,
  makeRelease,
  migrationNames,
  OWNER_BATCH_1208_MIGRATION,
  ownerBatch1208BackfillSql,
  prisma,
  removeScratchRoot,
  runMigrateSh,
  tableDigest,
  type CommandResult,
  type ScratchDb,
} from '../helpers/migrations';

jest.setTimeout(600_000);

const ID = (suffix: string) => `20000000-0000-4000-8000-${suffix}`;
const AG = ID('00000000da00');
const SANA = ID('00000000c001');
const USMAN = ID('00000000c002');
const SA1_USER = ID('0000000000a1');
const DA_USER = ID('000000000da1');
const DR1_USER = ID('000000000e01');
const SIZE_11_8 = ID('0000000000a9');
const ORDER = { b1: ID('0000000000b1'), b2: ID('0000000000b2'), b3: ID('0000000000b3'), b4: ID('0000000000b4'), b5: ID('0000000000b5'), b6: ID('0000000000b6'), b7: ID('0000000000b7') };
const CONFIRMATION = { dc1: ID('0000000dc001'), dc2: ID('0000000dc002'), dc3: ID('0000000dc003') };
const MESSAGE = { system: ID('0000000d0001'), shop: ID('0000000d0002'), office: ID('0000000d0003') };
const CYLINDER_A1 = ID('00000000ca01');

/** Increment 2-shaped rows on top of inc2-today.sql, the way the Inc 2 code writes them. */
const EXTRA_ROWS = `
-- Six more delivered orders of Ahmed Gas on run T1, copied from AG-0001 (no cost: fee NONE).
INSERT INTO orders (id, distributor_id, client_id, delivery_address, delivery_address_label, dest_zone_id, origin_store_id, order_no,
                    status, payment_status, delivery_fee_paisa, fee_status, trip_id, assigned_at, delivered_at, delivery_method, created_at, updated_at)
SELECT v.id::uuid, o.distributor_id, o.client_id, o.delivery_address, o.delivery_address_label, o.dest_zone_id, o.origin_store_id, v.no,
       'DELIVERED', 'UNPAID', 0, 'NONE', o.trip_id, o.assigned_at, o.delivered_at, 'SCANNED', o.created_at, o.updated_at
FROM orders o
CROSS JOIN (VALUES ('${ORDER.b2}', 2), ('${ORDER.b3}', 3), ('${ORDER.b4}', 4), ('${ORDER.b5}', 5), ('${ORDER.b6}', 6), ('${ORDER.b7}', 7)) AS v(id, no)
WHERE o.id = '${ORDER.b1}';
UPDATE distributors SET next_order_no = 8 WHERE id = '${AG}';

-- Their visits. closeStop wrote JSON.stringify({takeBackShort}) on a short take-back; a hand-made note is plain text.
INSERT INTO trip_stops (id, trip_id, order_id, store_id, seq, stop_type, status, location, arrived_at, departed_at, completed_at, notes)
SELECT v.id::uuid, s.trip_id, v.order_id::uuid, NULL, v.seq, 'DELIVERY', v.status::"TripStopStatus", s.location, s.arrived_at, s.departed_at,
       v.done::timestamp, v.notes
FROM trip_stops s
CROSS JOIN (VALUES
  ('${ID('0000000072a3')}', '${ORDER.b2}', 2, 'DONE', '2026-10-06 10:10:00', '{"takeBackShort":{"reasonCode":"CUSTOMER_HAD_NONE","note":"Gave the empty to a neighbour"}}'),
  ('${ID('0000000072a4')}', '${ORDER.b3}', 3, 'DONE', '2026-10-06 10:12:00', '{"takeBackShort":{"reasonCode":"CUSTOMER_KEPT"}}'),
  ('${ID('0000000072a5')}', '${ORDER.b4}', 4, 'DONE', '2026-10-06 10:14:00', 'Gate was locked, rang twice'),
  ('${ID('0000000072a6')}', '${ORDER.b5}', 5, 'DONE', '2026-10-06 10:16:00', '{"takeBackShort":{"reasonCode":"CUSTOMER_KEPT"}}'),
  ('${ID('0000000072a7')}', '${ORDER.b5}', 6, 'DONE', '2026-10-06 10:30:00', '{"takeBackShort":{"reasonCode":"OTHER","note":"' || repeat('n', 350) || '"}}'),
  ('${ID('0000000072a8')}', '${ORDER.b6}', 7, 'ARRIVED', NULL, '{"takeBackShort":{"reasonCode":"OTHER","note":"Still at the door"}}'),
  ('${ID('0000000072a9')}', '${ORDER.b7}', 8, 'DONE', '2026-10-06 10:40:00', '{"takeBackShort":{"reasonCode":"LOST","note":"Not a reason code"}}')
) AS v(id, order_id, seq, status, done, notes)
WHERE s.id = '${ID('0000000072a2')}';

-- A pending link and an expired one beside the answered one (AG-0001).
INSERT INTO delivery_confirmations (id, order_id, distributor_id, token_hash, token_version, status, expires_at, phone_e164, snapshot, created_at, updated_at) VALUES
 ('${CONFIRMATION.dc2}', '${ORDER.b2}', '${AG}', repeat('c', 64), 1, 'PENDING', '2026-12-31T10:00:00Z', '+923001234567', '{"orderShortCode":"AG-0002"}', '2026-10-06T10:10:00Z', '2026-10-06T10:10:00Z'),
 ('${CONFIRMATION.dc3}', '${ORDER.b3}', '${AG}', repeat('d', 64), 1, 'EXPIRED', '2026-10-09T10:12:00Z', NULL, '{"orderShortCode":"AG-0003"}', '2026-10-06T10:12:00Z', '2026-10-09T10:15:00Z');

-- The shop and the office passed AG-0001's link on (share rows); the system text is the fixture's.
INSERT INTO outbound_messages (id, channel, provider, to_phone_e164, template_key, body_redacted, status, idempotency_key,
                               confirmation_id, token_version, order_id, distributor_id, created_by_user_id, created_at, sent_at) VALUES
 ('${MESSAGE.shop}', 'SHARE_LINK', 'share-whatsapp', '+923001234567', 'sms.deliveryConfirm.v1', 'Ahmed Gas: Order AG-0001 delivered. Did you get it? Tap [link]',
  'SENT', 'share:${ORDER.b1}:${ID('0000000e5001')}', '${CONFIRMATION.dc1}', 1, '${ORDER.b1}', '${AG}', '${DA_USER}', '2026-10-06T10:20:00Z', '2026-10-06T10:20:00Z'),
 ('${MESSAGE.office}', 'SHARE_LINK', 'share-copy', NULL, 'sms.deliveryConfirm.v1', 'Ahmed Gas: Order AG-0001 delivered. Did you get it? Tap [link]',
  'SENT', 'share:${ORDER.b1}:${ID('0000000e5002')}', '${CONFIRMATION.dc1}', 1, '${ORDER.b1}', '${AG}', '${SA1_USER}', '2026-10-06T10:25:00Z', '2026-10-06T10:25:00Z');
`;

type Db = ReturnType<ScratchDb['client']>;
type Digest = { rows: number; md5: string };

/** The tables of the public schema (not Prisma's history, not PostGIS's own). */
async function baseTables(db: Db): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ name: string }>>`
    SELECT table_name AS name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name NOT IN ('_prisma_migrations', 'spatial_ref_sys')
    ORDER BY 1`;
  return rows.map((row) => row.name);
}

async function columnsOf(db: Db, table: string): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ name: string }>>`
    SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${table} ORDER BY ordinal_position`;
  return rows.map((row) => row.name);
}

/** md5 of every row of `table` over `columns` only (ordered by its text), and the row count. */
async function columnDigest(db: Db, table: string, columns: readonly string[]): Promise<Digest> {
  const list = columns.map((column) => `t."${column}"`).join(', ');
  const rows = await db.$queryRawUnsafe<Array<{ rows: bigint; md5: string | null }>>(
    `SELECT count(*)::bigint AS rows, md5(coalesce(string_agg(r, '|' ORDER BY r), '')) AS md5 FROM (SELECT ROW(${list})::text AS r FROM "${table}" t) s`,
  );
  return { rows: Number(rows[0].rows), md5: rows[0].md5 ?? '' };
}

/**
 * Runs `sql` (statements split on ";") in a transaction that always rolls back: null when every statement was
 * accepted, else the first error's text (a CHECK refusal names its constraint). Nothing stays either way.
 */
async function probe(db: Db, sql: string): Promise<string | null> {
  const ROLLBACK = 'probe: rolled back';
  const statements = sql.split(';').map((part) => part.trim()).filter(Boolean);
  try {
    await (db as PrismaClient).$transaction(async (tx) => {
      for (const statement of statements) await tx.$executeRawUnsafe(statement);
      throw new Error(ROLLBACK);
    });
  } catch (error) {
    const text = String((error as Error).message ?? error);
    return text.includes(ROLLBACK) ? null : text;
  }
  return null;
}

/** Each CHECK of a part: what it refuses, and something it accepts. */
async function expectChecks(db: Db, cases: Array<{ check: string; refused: string[]; accepted?: string[] }>): Promise<void> {
  for (const { check, refused, accepted = [] } of cases) {
    for (const sql of refused) {
      const error = await probe(db, sql);
      expect({ check, sql, refusedBy: error?.includes(check) ?? false }).toEqual({ check, sql, refusedBy: true });
    }
    for (const sql of accepted) expect({ check, sql, error: await probe(db, sql) }).toEqual({ check, sql, error: null });
  }
}

/** Every balance equals its ledger (the nightly check's rule). */
async function walletMismatches(db: Db): Promise<unknown[]> {
  return db.$queryRaw<unknown[]>`
    SELECT d.id FROM distributors d LEFT JOIN ledger_entries l ON l.distributor_id = d.id
    GROUP BY d.id HAVING d.advance_balance_paisa <> COALESCE(sum(l.amount_paisa), 0) OR d.advance_balance_paisa < 0`;
}

async function checkFlags(db: Db, names: readonly string[]): Promise<Record<string, boolean>> {
  const rows = await db.$queryRaw<Array<{ conname: string; convalidated: boolean }>>`
    SELECT conname, convalidated FROM pg_constraint WHERE contype = 'c' AND conname = ANY(${[...names]})`;
  return Object.fromEntries(rows.map((row) => [row.conname, row.convalidated]));
}

async function enumValues(db: Db, type: string): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ value: string }>>`
    SELECT e.enumlabel AS value FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = ${type} ORDER BY e.enumsortorder`;
  return rows.map((row) => row.value);
}

async function indexNames(db: Db, table: string): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ indexname: string }>>`
    SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = ${table} ORDER BY 1`;
  return rows.map((row) => row.indexname);
}

async function foreignKeys(db: Db, names: readonly string[]): Promise<Record<string, string>> {
  const rows = await db.$queryRaw<Array<{ conname: string; confdeltype: string }>>`
    SELECT conname, confdeltype FROM pg_constraint WHERE contype = 'f' AND conname = ANY(${[...names]})`;
  return Object.fromEntries(rows.map((row) => [row.conname, row.confdeltype]));
}

describeDb('MIG-022…025 owner_batch_1208', () => {
  let fresh: ScratchDb;
  let today: ScratchDb;
  let freshDeploy: CommandResult;
  let freshDrift: CommandResult;
  let freshBackfill: CommandResult;
  let run: CommandResult;
  let upgradedDrift: CommandResult;
  /** Before the upgrade: every table's columns and their digest. */
  let before: Record<string, { columns: string[]; digest: Digest }>;

  beforeAll(async () => {
    // 1. A fresh database: every migration from empty.
    fresh = await createScratchDb('b1208fresh');
    freshDeploy = prisma(['migrate', 'deploy'], fresh.url);
    freshDrift = prisma(['migrate', 'diff', '--from-url', fresh.url, '--to-schema-datamodel', 'prisma/schema.prisma', '--exit-code'], fresh.url);
    freshBackfill = executeSql(fresh.url, ownerBatch1208BackfillSql());

    // 2. Today's data at the flat-cost release, then the current release.
    today = await createScratchDb('b1208today');
    const deployed = deployRelease(today, 'inc2');
    if (deployed.code !== 0) throw new Error(`inc2 deploy failed:\n${deployed.output}`);
    const load = executeSqlFile(today.url, path.join(__dirname, '..', 'inc3', 'db', 'fixtures', 'inc2-today.sql'));
    if (load.code !== 0) throw new Error(`fixture failed:\n${load.output}`);
    for (const kind of ['inc3', 'appseen', 'flatcost'] as const) {
      const step = runMigrateSh(makeRelease(kind), today.url);
      if (step.code !== 0) throw new Error(`${kind} release failed:\n${step.output}`);
    }
    const extra = executeSql(today.url, EXTRA_ROWS);
    if (extra.code !== 0) throw new Error(`extra rows failed:\n${extra.output}`);
    const db = today.client();
    expect(await appliedMigrations(db)).toEqual(migrationNames().slice(0, migrationNames().indexOf(FLAT_COST_MIGRATION) + 1));
    before = {};
    for (const table of await baseTables(db)) {
      const columns = await columnsOf(db, table);
      before[table] = { columns, digest: await columnDigest(db, table, columns) };
    }
    run = runMigrateSh(makeRelease('current'), today.url);
    upgradedDrift = prisma(['migrate', 'diff', '--from-url', today.url, '--to-schema-datamodel', 'prisma/schema.prisma', '--exit-code'], today.url);
  }, 600_000);

  afterAll(async () => {
    await fresh?.drop();
    await today?.drop();
    await disconnectAdmin();
    removeScratchRoot();
  });

  /**
   * The upgrade applied, with no drift, every column every table had unchanged, and no money moved. `tables` are the
   * part's own tables (checked first, so a failure names them); then every other table of the flat-cost database.
   */
  async function expectUpgradeClean(tables: readonly string[]): Promise<void> {
    expect({ code: run.code, output: run.code === 0 ? '' : run.output }).toEqual({ code: 0, output: '' });
    expect(run.output).toContain(OWNER_BATCH_1208_MIGRATION);
    expect({ code: upgradedDrift.code, output: upgradedDrift.code === 0 ? '' : upgradedDrift.output }).toEqual({ code: 0, output: '' });
    const db = today.client();
    expect(await appliedMigrations(db)).toEqual(migrationNames());
    for (const table of tables) expect({ table, known: before[table] !== undefined }).toEqual({ table, known: true });
    const everyTable = [...tables, ...Object.keys(before).filter((table) => !tables.includes(table)).sort()];
    expect(everyTable.length).toBeGreaterThan(40);
    for (const table of everyTable) {
      const was = before[table];
      expect({ table, digest: await columnDigest(db, table, was.columns) }).toEqual({ table, digest: was.digest });
    }
    expect(await walletMismatches(db)).toEqual([]);
  }

  /** Running section (3) again changes nothing in these tables. */
  async function expectBackfillRerunNoop(tables: readonly string[]): Promise<void> {
    const db = today.client();
    const digest = async () => {
      const out: Record<string, Digest> = {};
      for (const table of tables) out[table] = await tableDigest(db, table);
      return out;
    };
    const first = await digest();
    const again = executeSql(today.url, ownerBatch1208BackfillSql());
    expect({ code: again.code, output: again.code === 0 ? '' : again.output }).toEqual({ code: 0, output: '' });
    expect(await digest()).toEqual(first);
  }

  it('MIG-022…025 a fresh database migrates from empty with no drift, and the backfills are a no-op on it', async () => {
    expect({ code: freshDeploy.code, output: freshDeploy.code === 0 ? '' : freshDeploy.output }).toEqual({ code: 0, output: '' });
    expect(freshDeploy.output).toContain(OWNER_BATCH_1208_MIGRATION);
    expect({ code: freshDrift.code, output: freshDrift.code === 0 ? '' : freshDrift.output }).toEqual({ code: 0, output: '' });
    expect({ code: freshBackfill.code, output: freshBackfill.code === 0 ? '' : freshBackfill.output }).toEqual({ code: 0, output: '' });
    const db = fresh.client();
    for (const table of ['orders', 'outbound_messages', 'delivery_confirmations', 'cylinders', 'cylinder_makers', 'client_contacts']) {
      expect({ table, rows: (await tableDigest(db, table)).rows }).toEqual({ table, rows: 0 });
    }
  });

  describe('MIG-022 The cylinder identity migration: makers, stamps and the maker + serial key, with nothing else changed', () => {
    const CHECKS = [
      'cylinder_makers_name_chk',
      'cylinder_makers_name_key_chk',
      'cylinder_makers_short_name_chk',
      'cylinders_maker_serial_chk',
      'cylinders_serial_norm_chk',
      'cylinders_stamps_chk',
      'cylinders_test_date_chk',
      'cylinders_tare_chk',
      'cylinders_findable_chk',
    ];

    it('MIG-022 fresh: the makers table, the stamp columns, the maker + serial key and the nine CHECKs; serial no longer unique, qr_code nullable', async () => {
      expect(freshDrift.code).toBe(0);
      const db = fresh.client();
      expect(await indexNames(db, 'cylinder_makers')).toEqual(['cylinder_makers_name_key_key', 'cylinder_makers_pkey', 'cylinder_makers_short_name_key']);
      const cylinderIndexes = await indexNames(db, 'cylinders');
      expect(cylinderIndexes).toEqual(expect.arrayContaining(['cylinders_maker_id_serial_norm_key', 'cylinders_serial_norm_idx', 'cylinders_qr_code_key']));
      expect(cylinderIndexes).not.toContain('cylinders_serial_key');
      const columns = await db.$queryRaw<Array<{ c: string; nullable: string; type: string }>>`
        SELECT column_name AS c, is_nullable AS nullable, data_type || coalesce('(' || numeric_precision || ',' || numeric_scale || ')', '') AS type
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'cylinders' AND column_name IN ('maker_id', 'serial_norm', 'test_date', 'tare_kg', 'qr_code', 'serial')
        ORDER BY 1`;
      expect(columns).toEqual([
        { c: 'maker_id', nullable: 'YES', type: 'uuid' },
        { c: 'qr_code', nullable: 'YES', type: 'text' },
        { c: 'serial', nullable: 'NO', type: 'text' },
        { c: 'serial_norm', nullable: 'YES', type: 'text' },
        { c: 'tare_kg', nullable: 'YES', type: 'numeric(4,1)' },
        { c: 'test_date', nullable: 'YES', type: 'date' },
      ]);
      expect(await foreignKeys(db, ['cylinders_maker_id_fkey'])).toEqual({ cylinders_maker_id_fkey: 'r' });
      expect(await checkFlags(db, CHECKS)).toEqual(Object.fromEntries(CHECKS.map((name) => [name, true])));
      expect(await enumValues(db, 'CylinderEventType')).toContain('HANDOVER_UNDONE');
    });

    it('MIG-022 upgrade: every cylinder keeps its old label (no maker, no stamps), and nothing else changed; no money moved', async () => {
      await expectUpgradeClean(['cylinders', 'cylinder_events', 'cylinder_types', 'inventory_lots', 'stop_cylinders', 'distributors', 'ledger_entries']);
      const db = today.client();
      const rows = await db.$queryRaw<Array<{ n: number; stamped: number; withQr: number }>>`
        SELECT count(*)::int AS n,
               count(*) FILTER (WHERE maker_id IS NOT NULL OR serial_norm IS NOT NULL OR test_date IS NOT NULL OR tare_kg IS NOT NULL)::int AS stamped,
               count(*) FILTER (WHERE qr_code IS NOT NULL)::int AS "withQr"
        FROM cylinders`;
      expect(rows).toEqual([{ n: 5, stamped: 0, withQr: 5 }]);
      expect(await db.$queryRaw`SELECT count(*)::int AS n FROM cylinder_makers`).toEqual([{ n: 0 }]);
    });

    it('MIG-022 upgrade: the backfills change nothing here when run again', async () => {
      await expectBackfillRerunNoop(['cylinders', 'cylinder_makers']);
    });

    it('MIG-022 upgrade: each CHECK refuses what it should; serials repeat across makers but maker + serial is unique', async () => {
      const db = today.client();
      const maker = (id: string, name: string, key: string, short: string) =>
        `INSERT INTO cylinder_makers (id, name, name_key, short_name, updated_at) VALUES ('${id}', '${name}', '${key}', '${short}', now())`;
      const M1 = ID('0000000a1001');
      const M2 = ID('0000000a1002');
      const stamped = (id: string, makerId: string, serial: string, norm: string) =>
        `INSERT INTO cylinders (id, serial, serial_norm, maker_id, test_date, tare_kg, qr_code, distributor_id, cylinder_type_id, state, custody_type, custody_id, updated_at)
         VALUES ('${id}', '${serial}', '${norm}', '${makerId}', DATE '2025-12-01', 13.5, NULL, '${AG}', '${SIZE_11_8}', 'FULL', 'STORE', '${ID('0000000005a1')}', now())`;
      const withMakers = `${maker(M1, 'Alpha Cylinders', 'alphacylinders', 'ALP')}; ${maker(M2, 'Beta Cylinders', 'betacylinders', 'BET')}`;
      await expectChecks(db, [
        { check: 'cylinder_makers_name_chk', refused: [maker(M1, ' Alpha', 'alpha', 'ALP'), maker(M1, 'A', 'a1', 'ALP')], accepted: [maker(M1, 'Alpha', 'alpha', 'ALP')] },
        { check: 'cylinder_makers_name_key_chk', refused: [maker(M1, 'Fast Gas', 'Fast-Gas', 'FAS'), maker(M1, 'Fast Gas', 'x', 'FAS')] },
        { check: 'cylinder_makers_short_name_chk', refused: [maker(M1, 'Fast Gas', 'fastgas', '1FA'), maker(M1, 'Fast Gas', 'fastgas', 'fas'), maker(M1, 'Fast Gas', 'fastgas', 'FASTGAS')] },
        {
          check: 'cylinders_maker_serial_chk',
          refused: [`${withMakers}; UPDATE cylinders SET maker_id = '${M1}' WHERE id = '${CYLINDER_A1}'`, `UPDATE cylinders SET serial_norm = '240225' WHERE id = '${CYLINDER_A1}'`],
        },
        { check: 'cylinders_serial_norm_chk', refused: [`${withMakers}; ${stamped(ID('0000000ca901'), M1, '240225', 'ab12')}`, `${withMakers}; ${stamped(ID('0000000ca901'), M1, '24', '24')}`] },
        {
          check: 'cylinders_stamps_chk',
          refused: [`${withMakers}; UPDATE cylinders SET maker_id = '${M1}', serial_norm = 'SNAGC0001' WHERE id = '${CYLINDER_A1}'`],
          // Adding every stamp to an old cylinder keeps its old QR value (it still finds it).
          accepted: [`${withMakers}; UPDATE cylinders SET maker_id = '${M1}', serial = '240225', serial_norm = '240225', test_date = DATE '2025-12-01', tare_kg = 13.5 WHERE id = '${CYLINDER_A1}'`],
        },
        { check: 'cylinders_test_date_chk', refused: [`UPDATE cylinders SET test_date = DATE '2025-12-15' WHERE id = '${CYLINDER_A1}'`, `UPDATE cylinders SET test_date = DATE '1969-12-01' WHERE id = '${CYLINDER_A1}'`] },
        { check: 'cylinders_tare_chk', refused: [`UPDATE cylinders SET tare_kg = 0.5 WHERE id = '${CYLINDER_A1}'`, `UPDATE cylinders SET tare_kg = 150.1 WHERE id = '${CYLINDER_A1}'`] },
        { check: 'cylinders_findable_chk', refused: [`UPDATE cylinders SET qr_code = NULL WHERE id = '${CYLINDER_A1}'`] },
      ]);
      // One serial, two makers: allowed (the global unique on serial is gone). The same maker twice: refused.
      expect(await probe(db, `${withMakers}; ${stamped(ID('0000000ca901'), M1, '240225', '240225')}; ${stamped(ID('0000000ca902'), M2, '240225', '240225')}`)).toBeNull();
      const twice = await probe(db, `${withMakers}; ${stamped(ID('0000000ca901'), M1, '240225', '240225')}; ${stamped(ID('0000000ca902'), M1, '24-02-25', '240225')}`);
      expect(twice).toMatch(/cylinders_maker_id_serial_norm_key|23505/);
      // Two old cylinders may now share a serial text too (bulk register checks it in code, as before).
      expect(await probe(db, `UPDATE cylinders SET serial = 'SN-AG-C0001' WHERE id = '${ID('00000000ca02')}'`)).toBeNull();
    });
  });

  describe('MIG-023 The visit migration adds the "given fewer" and take-back reasons and copies the old reasons', () => {
    const reasonsOf = (db: Db) =>
      db.$queryRaw<Array<{ id: string; give: string | null; giveNote: string | null; take: string | null; takeNote: string | null }>>`
        SELECT id, give_short_reason_code AS give, give_short_note AS "giveNote", take_back_short_reason_code AS take, take_back_short_note AS "takeNote"
        FROM orders ORDER BY order_no`;

    it('MIG-023 fresh: the four order columns and their two CHECKs; CUSTOMER_HAD_NONE is an alert type', async () => {
      const db = fresh.client();
      const columns = await db.$queryRaw<Array<{ c: string; nullable: string; type: string; max: number | null }>>`
        SELECT column_name AS c, is_nullable AS nullable, data_type AS type, character_maximum_length AS max
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'orders' AND column_name LIKE '%short%'
        ORDER BY 1`;
      expect(columns).toEqual([
        { c: 'give_short_note', nullable: 'YES', type: 'character varying', max: 300 },
        { c: 'give_short_reason_code', nullable: 'YES', type: 'text', max: null },
        { c: 'take_back_short_note', nullable: 'YES', type: 'character varying', max: 300 },
        { c: 'take_back_short_reason_code', nullable: 'YES', type: 'text', max: null },
      ]);
      expect(await checkFlags(db, ['orders_give_short_note_chk', 'orders_take_back_short_note_chk'])).toEqual({
        orders_give_short_note_chk: true,
        orders_take_back_short_note_chk: true,
      });
      expect(await enumValues(db, 'AlertType')).toContain('CUSTOMER_HAD_NONE');
    });

    it('MIG-023 upgrade: B1 copies each order\'s newest finished short take-back reason from its stop notes, exactly', async () => {
      await expectUpgradeClean(['orders', 'trip_stops', 'order_lines', 'distributors', 'ledger_entries']);
      expect(await reasonsOf(today.client())).toEqual([
        // AG-0001: no notes on its visit.
        { id: ORDER.b1, give: null, giveNote: null, take: null, takeNote: null },
        { id: ORDER.b2, give: null, giveNote: null, take: 'CUSTOMER_HAD_NONE', takeNote: 'Gave the empty to a neighbour' },
        { id: ORDER.b3, give: null, giveNote: null, take: 'CUSTOMER_KEPT', takeNote: null },
        // A plain-text note is never cast or copied.
        { id: ORDER.b4, give: null, giveNote: null, take: null, takeNote: null },
        // Two finished visits: the newest wins, and its note is cut to 300.
        { id: ORDER.b5, give: null, giveNote: null, take: 'OTHER', takeNote: 'n'.repeat(300) },
        // A visit still open isn't a finished short take-back.
        { id: ORDER.b6, give: null, giveNote: null, take: null, takeNote: null },
        // An unknown code is left out.
        { id: ORDER.b7, give: null, giveNote: null, take: null, takeNote: null },
      ]);
      // No alert is back-filled for an old "Customer had none" visit.
      expect(await today.client().$queryRaw`SELECT alert_type::text AS type, count(*)::int AS n FROM alerts GROUP BY 1 ORDER BY 1`).toEqual([
        { type: 'CUSTOMER_PROBLEM', n: 1 },
      ]);
    });

    it('MIG-023 upgrade: running B1 again changes nothing', async () => {
      await expectBackfillRerunNoop(['orders', 'trip_stops']);
    });

    it('MIG-023 upgrade: a note needs its reason code', async () => {
      await expectChecks(today.client(), [
        {
          check: 'orders_give_short_note_chk',
          refused: [`UPDATE orders SET give_short_note = 'Short of cash' WHERE id = '${ORDER.b1}'`],
          accepted: [`UPDATE orders SET give_short_reason_code = 'OTHER', give_short_note = 'Short of cash' WHERE id = '${ORDER.b1}'`],
        },
        {
          check: 'orders_take_back_short_note_chk',
          refused: [`UPDATE orders SET take_back_short_reason_code = NULL WHERE id = '${ORDER.b2}'`],
          accepted: [`UPDATE orders SET take_back_short_note = NULL, take_back_short_reason_code = NULL WHERE id = '${ORDER.b2}'`],
        },
      ]);
    });
  });

  describe('MIG-024 The confirmation migration adds sends by role and the no-answer columns, with backfill', () => {
    it('MIG-024 fresh: the no-answer and sender columns, the reply index, the revised no-answer CHECK; sent_by_role\'s CHECK is NOT VALID', async () => {
      const db = fresh.client();
      const columns = await db.$queryRaw<Array<{ c: string; type: string }>>`
        SELECT table_name || '.' || column_name AS c, udt_name AS type FROM information_schema.columns
        WHERE table_schema = 'public' AND (table_name, column_name) IN (
          ('delivery_confirmations', 'no_answer_at'), ('delivery_confirmations', 'no_answer_source'), ('delivery_confirmations', 'no_answer_by_user_id'),
          ('outbound_messages', 'sent_by_role'), ('outbound_messages', 'recipient_id'))
        ORDER BY 1`;
      expect(columns).toEqual([
        { c: 'delivery_confirmations.no_answer_at', type: 'timestamp' },
        { c: 'delivery_confirmations.no_answer_by_user_id', type: 'uuid' },
        { c: 'delivery_confirmations.no_answer_source', type: 'ConfirmationNoAnswerSource' },
        { c: 'outbound_messages.recipient_id', type: 'uuid' },
        { c: 'outbound_messages.sent_by_role', type: 'UserRole' },
      ]);
      expect(await enumValues(db, 'ConfirmationNoAnswerSource')).toEqual(['DRIVER', 'TRIP_FINISHED', 'LINK_EXPIRED']);
      expect(await enumValues(db, 'AlertType')).toContain('CUSTOMER_NO_ANSWER');
      expect(await indexNames(db, 'outbound_messages')).toEqual(expect.arrayContaining(['outbound_messages_recipient_id_idx', 'outbound_messages_to_phone_e164_created_at_idx']));
      expect(await checkFlags(db, ['delivery_confirmations_no_answer_chk', 'outbound_messages_sent_by_role_chk'])).toEqual({
        delivery_confirmations_no_answer_chk: true,
        outbound_messages_sent_by_role_chk: false,
      });
    });

    it('MIG-024 upgrade: B2 names the sender\'s role on each message (shop, office); the system text stays NULL; no link is marked', async () => {
      await expectUpgradeClean(['outbound_messages', 'delivery_confirmations', 'users', 'distributors', 'ledger_entries']);
      const db = today.client();
      expect(await db.$queryRaw`SELECT id, sent_by_role::text AS role FROM outbound_messages ORDER BY id`).toEqual([
        { id: MESSAGE.system, role: null },
        { id: MESSAGE.shop, role: 'DISTRIBUTOR' },
        { id: MESSAGE.office, role: 'SUPER_ADMIN' },
      ]);
      expect(await db.$queryRaw`SELECT count(*)::int AS n FROM outbound_messages WHERE recipient_id IS NOT NULL`).toEqual([{ n: 0 }]);
      // Switches never back-fill: no old link gets a no-answer mark.
      expect(await db.$queryRaw`SELECT count(*)::int AS n FROM delivery_confirmations WHERE no_answer_at IS NOT NULL OR no_answer_source IS NOT NULL OR no_answer_by_user_id IS NOT NULL`).toEqual([{ n: 0 }]);
    });

    it('MIG-024 upgrade: running B2 again changes nothing', async () => {
      await expectBackfillRerunNoop(['outbound_messages', 'delivery_confirmations']);
    });

    it('MIG-024 upgrade: the no-answer mark is set together; a DRIVER mark needs its user, a LINK_EXPIRED mark has none; only senders\' roles', async () => {
      const mark = (source: string, user: string | null, at = 'now()') =>
        `UPDATE delivery_confirmations SET no_answer_at = ${at}, no_answer_source = '${source}', no_answer_by_user_id = ${user ? `'${user}'` : 'NULL'} WHERE id = '${CONFIRMATION.dc2}'`;
      await expectChecks(today.client(), [
        {
          check: 'delivery_confirmations_no_answer_chk',
          refused: [
            mark('DRIVER', null),
            mark('DRIVER', DR1_USER, 'NULL'),
            `UPDATE delivery_confirmations SET no_answer_at = now() WHERE id = '${CONFIRMATION.dc2}'`,
            `UPDATE delivery_confirmations SET no_answer_by_user_id = '${DR1_USER}' WHERE id = '${CONFIRMATION.dc2}'`,
          ],
          accepted: [mark('DRIVER', DR1_USER), mark('TRIP_FINISHED', DR1_USER), mark('LINK_EXPIRED', null)],
        },
        {
          check: 'outbound_messages_sent_by_role_chk',
          refused: [`UPDATE outbound_messages SET sent_by_role = 'CLIENT' WHERE id = '${MESSAGE.shop}'`, `UPDATE outbound_messages SET sent_by_role = 'ADMIN' WHERE id = '${MESSAGE.shop}'`],
          accepted: [`UPDATE outbound_messages SET sent_by_role = 'DRIVER' WHERE id = '${MESSAGE.shop}'`],
        },
      ]);
    });
  });

  describe('MIG-025 The contacts migration adds second numbers, other people, recipients and replies', () => {
    const CHECKS = [
      'clients_second_phone_chk',
      'client_contacts_phone_chk',
      'client_contacts_last_answer_chk',
      'confirmation_recipients_phone_chk',
      'confirmation_recipients_kind_chk',
      'delivery_confirmations_attribution_chk',
    ];

    it('MIG-025 fresh: the three tables with their keys, every foreign key RESTRICT, the second number and the CHECKs', async () => {
      const db = fresh.client();
      expect(await indexNames(db, 'client_contacts')).toEqual([
        'client_contacts_client_id_archived_at_idx',
        'client_contacts_client_id_phone_e164_key',
        'client_contacts_pkey',
      ]);
      expect(await indexNames(db, 'confirmation_recipients')).toEqual([
        'confirmation_recipients_client_contact_id_idx',
        'confirmation_recipients_confirmation_id_phone_e164_key',
        'confirmation_recipients_pkey',
        'confirmation_recipients_share_token_hash_key',
        'confirmation_recipients_sms_token_hash_key',
      ]);
      expect(await indexNames(db, 'inbound_messages')).toEqual([
        'inbound_messages_confirmation_id_created_at_idx',
        'inbound_messages_from_phone_e164_created_at_idx',
        'inbound_messages_pkey',
        'inbound_messages_provider_provider_message_id_key',
      ]);
      const fks = [
        'client_contacts_client_id_fkey',
        'confirmation_recipients_confirmation_id_fkey',
        'confirmation_recipients_client_contact_id_fkey',
        'outbound_messages_recipient_id_fkey',
        'inbound_messages_confirmation_id_fkey',
        'inbound_messages_recipient_id_fkey',
      ];
      expect(await foreignKeys(db, fks)).toEqual(Object.fromEntries(fks.map((name) => [name, 'r'])));
      // delivery_confirmations.answered_recipient_id has no foreign key (a cycle would block the pilot reset).
      expect(await db.$queryRaw`SELECT count(*)::int AS n FROM pg_constraint WHERE contype = 'f' AND conname LIKE 'delivery_confirmations_answered%'`).toEqual([{ n: 0 }]);
      expect(await checkFlags(db, CHECKS)).toEqual(Object.fromEntries(CHECKS.map((name) => [name, true])));
      expect(await enumValues(db, 'ConfirmationRecipientKind')).toEqual(['MAIN', 'SECOND', 'OTHER']);
      expect(await enumValues(db, 'ConfirmationAnswerSource')).toEqual(['LINK', 'LINK_SMS', 'LINK_SHARED', 'SMS_REPLY']);
      expect(await enumValues(db, 'InboundReplyOutcome')).toEqual([
        'RECORDED',
        'SAME_ANSWER',
        'ALREADY_ANSWERED',
        'CLOSED',
        'NO_MATCH',
        'NOT_UNDERSTOOD',
        'STAFF_NUMBER',
        'REPLIES_OFF',
        'CONFIRMATIONS_OFF',
      ]);
    });

    it('MIG-025 upgrade: B3 marks answers given before this release as the order\'s own link; nothing else is filled', async () => {
      await expectUpgradeClean(['clients', 'client_addresses', 'delivery_confirmations', 'users', 'distributors', 'ledger_entries']);
      const db = today.client();
      expect(await db.$queryRaw`SELECT id, status::text AS status, answer_source::text AS source, answered_recipient_id AS recipient FROM delivery_confirmations ORDER BY id`).toEqual([
        { id: CONFIRMATION.dc1, status: 'ANSWERED', source: 'LINK', recipient: null },
        { id: CONFIRMATION.dc2, status: 'PENDING', source: null, recipient: null },
        { id: CONFIRMATION.dc3, status: 'EXPIRED', source: null, recipient: null },
      ]);
      expect(await db.$queryRaw`SELECT count(*)::int AS n FROM clients WHERE second_phone IS NOT NULL`).toEqual([{ n: 0 }]);
      for (const table of ['client_contacts', 'confirmation_recipients', 'inbound_messages']) {
        expect({ table, rows: (await tableDigest(db, table)).rows }).toEqual({ table, rows: 0 });
      }
    });

    it('MIG-025 upgrade: running B3 again changes nothing', async () => {
      await expectBackfillRerunNoop(['delivery_confirmations', 'clients']);
    });

    it('MIG-025 upgrade: each CHECK refuses what it should', async () => {
      const C1 = ID('0000000c1001');
      const R1 = ID('0000000c2001');
      const contact = (id: string, phone: string, extra = '', extraValues = '', clientId = SANA) =>
        `INSERT INTO client_contacts (id, client_id, distributor_id, name, phone_e164${extra}) VALUES ('${id}', '${clientId}', '${AG}', 'Ali', '${phone}'${extraValues})`;
      const recipient = (kind: string, contactId: string | null, phone = '+923012345678') =>
        `INSERT INTO confirmation_recipients (id, confirmation_id, distributor_id, kind, client_contact_id, phone_e164, token_version, sms_token_hash, share_token_hash)
         VALUES ('${R1}', '${CONFIRMATION.dc2}', '${AG}', '${kind}', ${contactId ? `'${contactId}'` : 'NULL'}, '${phone}', 1, repeat('e', 64), repeat('f', 64))`;
      await expectChecks(today.client(), [
        {
          check: 'clients_second_phone_chk',
          refused: [
            `UPDATE clients SET second_phone = '03217650000' WHERE id = '${SANA}'`,
            `UPDATE clients SET second_phone = '+924217650000' WHERE id = '${SANA}'`,
            `UPDATE clients SET second_phone = phone WHERE id = '${SANA}'`,
          ],
          // Not unique: two customers may share a second number.
          accepted: [`UPDATE clients SET second_phone = '+923217650000' WHERE id IN ('${SANA}', '${ID('00000000c003')}')`],
        },
        { check: 'client_contacts_phone_chk', refused: [contact(C1, '0301 2345678'), contact(C1, '+92301234567')], accepted: [contact(C1, '+923012345678')] },
        {
          check: 'client_contacts_last_answer_chk',
          refused: [contact(C1, '+923012345678', ', last_answer', ", 'YES'"), contact(C1, '+923012345678', ', last_answered_at', ', now()')],
          accepted: [contact(C1, '+923012345678', ', last_answer, last_answered_at', ", 'YES', now()")],
        },
        { check: 'confirmation_recipients_phone_chk', refused: [recipient('MAIN', null, '+92300')] },
        {
          check: 'confirmation_recipients_kind_chk',
          refused: [recipient('OTHER', null), `${contact(C1, '+923012345678')}; ${recipient('MAIN', C1)}`],
          accepted: [recipient('MAIN', null, '+923001234567'), `${contact(C1, '+923012345678')}; ${recipient('OTHER', C1)}`],
        },
        {
          check: 'delivery_confirmations_attribution_chk',
          refused: [
            `UPDATE delivery_confirmations SET answer_source = 'LINK' WHERE id = '${CONFIRMATION.dc2}'`,
            `${recipient('MAIN', null, '+923001234567')}; UPDATE delivery_confirmations SET answered_recipient_id = '${R1}' WHERE id = '${CONFIRMATION.dc1}'`,
          ],
          accepted: [
            `${recipient('MAIN', null, '+923001234567')}; UPDATE delivery_confirmations SET answer_source = 'LINK_SMS', answered_recipient_id = '${R1}' WHERE id = '${CONFIRMATION.dc1}'`,
          ],
        },
      ]);
      // The same number once per customer; another customer may save it too.
      expect(await probe(today.client(), `${contact(C1, '+923012345678')}; ${contact(ID('0000000c1002'), '+923012345678')}`)).toMatch(/client_contacts_client_id_phone_e164_key|23505/);
      expect(await probe(today.client(), `${contact(C1, '+923012345678')}; ${contact(ID('0000000c1002'), '+923012345678', '', '', USMAN)}`)).toBeNull();
      // A customer with other people can't be deleted from under them (RESTRICT): Usman has no order or address.
      expect(await probe(today.client(), `DELETE FROM clients WHERE id = '${USMAN}'`)).toBeNull();
      expect(await probe(today.client(), `${contact(C1, '+923012345678', '', '', USMAN)}; DELETE FROM clients WHERE id = '${USMAN}'`)).toMatch(/client_contacts_client_id_fkey|23001|23503/);
    });
  });
});
