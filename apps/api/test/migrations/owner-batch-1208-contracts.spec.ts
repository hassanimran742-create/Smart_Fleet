/**
 * MIG-022…MIG-025 (the file): the owner_batch_1208 migration (DATA_MODEL §2.4, §5.8; BUILD_SPEC §2), without a
 * database. Made with the repo's new-migration flow (UTF-8 without a BOM, LF line endings, the newest folder, right
 * after flat_delivery_cost); its header; the four sections in order; its generated DDL unchanged (the diff from the
 * flat-cost schema, test/helpers/fixtures/schema.flatcost.prisma = prisma/schema.prisma at df24823, to
 * prisma/schema.prisma); no value it adds to an existing enum used as a literal (55P04); the three backfills, each
 * guarded to be re-runnable; the 19 CHECKs, only outbound_messages_sent_by_role_chk NOT VALID; and no money. The
 * database side is owner-batch-1208.e2e-spec.ts.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { FLAT_COST_MIGRATION, FLAT_COST_SCHEMA, MIGRATIONS_DIR, OWNER_BATCH_1208_MIGRATION, PRISMA_DIR } from '../helpers/migrations';

const API_DIR = path.resolve(__dirname, '..', '..');
const FILE = path.join(MIGRATIONS_DIR, OWNER_BATCH_1208_MIGRATION, 'migration.sql');
const sql = () => fs.readFileSync(FILE, 'utf8');
const MARKERS = ['-- (1) PRE-CHECK', '-- (2) GENERATED DDL (unchanged)', '-- (3) BACKFILLS', '-- (4) CHECK CONSTRAINTS'];
const section = (text: string, from: string, to?: string) =>
  (to ? text.slice(text.indexOf(from) + from.length, text.indexOf(to)) : text.slice(text.indexOf(from) + from.length)).trim();

/** The 19 CHECKs of BUILD_SPEC §2.3, in the file's order. */
const CHECKS = [
  'orders_give_short_note_chk',
  'orders_take_back_short_note_chk',
  'delivery_confirmations_no_answer_chk',
  'delivery_confirmations_attribution_chk',
  'outbound_messages_sent_by_role_chk',
  'clients_second_phone_chk',
  'client_contacts_phone_chk',
  'client_contacts_last_answer_chk',
  'confirmation_recipients_phone_chk',
  'confirmation_recipients_kind_chk',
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

function diff(from: string, to: string): string {
  const run = spawnSync(
    process.execPath,
    [require.resolve('prisma/build/index.js'), 'migrate', 'diff', '--from-schema-datamodel', from, '--to-schema-datamodel', to, '--script'],
    { cwd: API_DIR, encoding: 'utf8', env: { ...process.env, PRISMA_HIDE_UPDATE_MESSAGE: '1' }, maxBuffer: 64 * 1024 * 1024 },
  );
  if (run.status !== 0) throw new Error(`prisma migrate diff failed: ${run.stderr}`);
  return run.stdout.replace(/\r\n/g, '\n').trim();
}

/** The lines of a text that aren't comments or blank. */
function statementLines(text: string): string[] {
  return text.split('\n').filter((line) => line.trim() !== '' && !line.trim().startsWith('--'));
}

/** The statement lines of a section, without the rest of its marker's own (comment) line. */
function sectionStatements(text: string, from: string, to?: string): string[] {
  return statementLines(section(text, from, to).split('\n').slice(1).join('\n'));
}

describe('MIG-022…025 the owner_batch_1208 migration file', () => {
  it('MIG-022…025 is the newest migration, right after flat_delivery_cost, UTF-8 without a BOM, with LF line endings', () => {
    const names = fs.readdirSync(MIGRATIONS_DIR).filter((name) => /^\d{14}_/.test(name)).sort();
    expect(names.slice(-2)).toEqual([FLAT_COST_MIGRATION, OWNER_BATCH_1208_MIGRATION]);
    expect(OWNER_BATCH_1208_MIGRATION).toMatch(/^\d{14}_owner_batch_1208$/);
    const bytes = fs.readFileSync(FILE);
    expect(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);
    expect(bytes.includes(Buffer.from('\r\n'))).toBe(false);
    expect(Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes)).toBe(true);
  });

  it('MIG-022…025 has the header, and the four sections in order; the pre-check is a comment that says why nothing can block', () => {
    const text = sql();
    expect(text.split('\n')[0]).toBe(
      '-- owner_batch_1208 (docs/pilot/DATA_MODEL.md §5.8; owner decisions 2026-12-08, changes 2–8; changes 1 and 9 need no schema).',
    );
    expect(text.split('\n')[1]).toBe('-- One transaction. No money: nothing here reads or writes balances or ledger_entries.');
    const at = MARKERS.map((marker) => text.indexOf(marker));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const preCheck = section(text, MARKERS[0], MARKERS[1]);
    expect(sectionStatements(text, MARKERS[0], MARKERS[1])).toEqual([]);
    expect(preCheck).toMatch(/No existing row can block it/);
  });

  it('MIG-022…025 keeps the generated DDL unchanged: the diff from the flat-cost schema to schema.prisma', () => {
    const generated = diff(FLAT_COST_SCHEMA, path.join(PRISMA_DIR, 'schema.prisma'));
    expect(section(sql(), MARKERS[1], MARKERS[2])).toBe(generated);
    // The expected shape (BUILD_SPEC §2.3): three enum values, four new enums, the dropped serial key, four tables.
    for (const piece of [
      `ALTER TYPE "AlertType" ADD VALUE 'CUSTOMER_HAD_NONE';`,
      `ALTER TYPE "AlertType" ADD VALUE 'CUSTOMER_NO_ANSWER';`,
      `ALTER TYPE "CylinderEventType" ADD VALUE 'HANDOVER_UNDONE';`,
      'CREATE TYPE "ConfirmationRecipientKind"',
      'CREATE TYPE "ConfirmationAnswerSource"',
      'CREATE TYPE "ConfirmationNoAnswerSource"',
      'CREATE TYPE "InboundReplyOutcome"',
      'DROP INDEX "cylinders_serial_key";',
      'ALTER COLUMN "qr_code" DROP NOT NULL',
      'CREATE TABLE "cylinder_makers"',
      'CREATE TABLE "client_contacts"',
      'CREATE TABLE "confirmation_recipients"',
      'CREATE TABLE "inbound_messages"',
      'CREATE UNIQUE INDEX "cylinders_maker_id_serial_norm_key"',
      'CREATE INDEX "outbound_messages_to_phone_e164_created_at_idx"',
    ]) {
      expect({ piece, found: generated.includes(piece) }).toEqual({ piece, found: true });
    }
    // Every new foreign key is RESTRICT; delivery_confirmations.answered_recipient_id has none (pilot reset cycle).
    const fks = [...generated.matchAll(/ADD CONSTRAINT "(\w+_fkey)" FOREIGN KEY[^;]*ON DELETE (\w+)/g)].map((m) => [m[1], m[2]]);
    expect(fks).toHaveLength(7);
    for (const [name, rule] of fks) expect({ name, rule }).toEqual({ name, rule: 'RESTRICT' });
    expect(generated).not.toMatch(/answered_recipient_id_fkey/);
  }, 120_000);

  it('MIG-022…025 uses no value it adds to an existing enum as a literal (55P04)', () => {
    const text = sql();
    const added = [...text.matchAll(/ALTER TYPE "\w+" ADD VALUE '([A-Z_]+)'/g)].map((m) => m[1]);
    expect(added.sort()).toEqual(['CUSTOMER_HAD_NONE', 'CUSTOMER_NO_ANSWER', 'HANDOVER_UNDONE']);
    // B1's 'CUSTOMER_HAD_NONE' is a TakeBackShortReason read as text from trip_stops.notes, not the AlertType value.
    const b1Reasons = "s.reason_code IN ('CUSTOMER_KEPT', 'CUSTOMER_HAD_NONE', 'OTHER')";
    expect(text).toContain(b1Reasons);
    const handEdits = sectionStatements(text, MARKERS[2]).join('\n').replace(b1Reasons, '');
    for (const value of added) {
      expect({ value, literalUses: [...handEdits.matchAll(new RegExp(`'${value}'`, 'g'))].length }).toEqual({ value, literalUses: 0 });
    }
  });

  it('MIG-022…025 has the three backfills (B1 order reasons, B2 who sent, B3 answers on the order\'s own link), each re-runnable', () => {
    const backfills = section(sql(), MARKERS[2], MARKERS[3]);
    const statements = sectionStatements(sql(), MARKERS[2], MARKERS[3]).join('\n').split(';').map((s) => s.trim()).filter(Boolean);
    expect(statements).toHaveLength(3);
    expect(statements[0]).toMatch(/^UPDATE orders o\s+SET take_back_short_reason_code = s\.reason_code,\s+take_back_short_note\s+= s\.note/);
    expect(statements[0]).toContain("ts.notes LIKE '{\"takeBackShort\":%'");
    expect(statements[0]).toContain('DISTINCT ON (ts.order_id)');
    expect(statements[0]).toContain("LEFT(ts.notes::jsonb -> 'takeBackShort' ->> 'note', 300)");
    expect(statements[0]).toContain('AND o.take_back_short_reason_code IS NULL');
    expect(statements[1]).toBe(
      'UPDATE outbound_messages om SET sent_by_role = u.role\nFROM users u WHERE u.id = om.created_by_user_id AND om.sent_by_role IS NULL',
    );
    expect(statements[2]).toBe("UPDATE delivery_confirmations SET answer_source = 'LINK'\nWHERE status = 'ANSWERED' AND answer_source IS NULL");
    expect(backfills).toMatch(/No backfill for cylinders/);
  });

  it('MIG-022…025 adds the 19 CHECKs of BUILD_SPEC §2.3, NOT VALID only on outbound_messages_sent_by_role_chk; no money', () => {
    const text = sql();
    const checks = [...section(text, MARKERS[3]).matchAll(/ADD CONSTRAINT (\w+)\s+CHECK [\s\S]*?;/g)].map((m) => ({
      name: m[1],
      notValid: /NOT VALID;$/.test(m[0]),
    }));
    expect(checks).toEqual(CHECKS.map((name) => ({ name, notValid: name === 'outbound_messages_sent_by_role_chk' })));
    // The revised no-answer CHECK: a DRIVER mark needs its user; a LINK_EXPIRED mark (the system) has none.
    expect(text).toContain("AND (no_answer_source IS DISTINCT FROM 'DRIVER' OR no_answer_by_user_id IS NOT NULL)");
    // No money: the file never touches a balance or the ledger.
    expect(text).not.toMatch(/advance_balance_paisa|ledger_entries\s*\(|INSERT INTO ledger_entries|UPDATE\s+distributors|delivery_fee_paisa\s*=/i);
  });
});
