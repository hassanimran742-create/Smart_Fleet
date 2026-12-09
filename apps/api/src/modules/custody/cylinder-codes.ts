import { Prisma } from '@prisma/client';
import type { CylinderMakerRef, CylinderStampsDto } from '@smartfleet/shared-types';
import { formatCylinderLabel, formatNo, readCylinderEntry, type CylinderEntry } from '@smartfleet/shared-utils';
import type { Db } from '../orders/support/tx';

/** How a cylinder number reached the server (API_CONTRACT §9.2 step 4-5). */
export type EntryMethod = 'QR' | 'TYPED';

/** A distributor a typed number is read within: the run's, the caller's or the order's (API_CONTRACT §1.1). */
export interface CodeContext {
  id: string;
  code: string;
}

async function byQr(db: Db, code: string): Promise<string | null> {
  const cylinder = await db.cylinder.findUnique({ where: { qrCode: code }, select: { id: true } });
  return cylinder?.id ?? null;
}

// ---------- b1208 (change 8): one resolver for every caller (cylinders.md §5.1, API_CONTRACT §11.8 R3) ----------

/** What a scanned or typed code names. */
export type CylinderMatch =
  | { kind: 'FOUND'; cylinderId: string }
  | { kind: 'NONE' }
  /** One serial, two or more makers: the caller answers 409 `CYLINDER_PICK_MAKER` `{serial, makers}`. */
  | { kind: 'PICK_MAKER'; serial: string; makers: CylinderMakerRef[] };

/** How the code came: QR a camera read; TYPED typed in a scan; LOOKUP a search (history, manual delivery). */
export type ResolveHow = 'QR' | 'TYPED' | 'LOOKUP';

export interface ResolveCylinderParams {
  code: string;
  how: ResolveHow;
  /** The run's, the caller's or the order's distributor; null for the office's global lookups. */
  context: CodeContext | null;
  /** The maker the person picked on "Which maker?". */
  makerId?: string | null;
}

/** The most serial rows one lookup reads (the question lists their makers). */
const SERIAL_ROWS_MAX = 20;

interface SerialRow {
  id: string;
  distributor_id: string;
  maker_id: string;
  name: string;
  short_name: string;
}

/** Step 2: the old label's exact QR value, any owner. */
async function oldLabelId(db: Db, text: string): Promise<string | null> {
  return byQr(db, text);
}

/**
 * Step 3: the full old number (OLD_FULL): the cylinder, or null (another shop's number is unknown, as today; b1208
 * review SRV-4: the resolver then tries the serial step).
 */
async function oldFullId(db: Db, entry: Extract<CylinderEntry, { kind: 'OLD_FULL' }>, context: CodeContext | null): Promise<string | null> {
  if (context && context.code.toUpperCase() !== entry.code.toUpperCase()) return null;
  const distributor = context ?? (await db.distributor.findUnique({ where: { code: entry.code }, select: { id: true } }));
  if (!distributor) return null;
  const cylinder = await db.cylinder.findUnique({
    where: { distributorId_shortNo: { distributorId: distributor.id, shortNo: entry.shortNo } },
    select: { id: true },
  });
  return cylinder?.id ?? null;
}

/** Step 4: the SERIAL and MAKER_SERIAL readings in one query, by maker name then id (at most 20 rows). */
async function serialRows(db: Db, entries: CylinderEntry[]): Promise<SerialRow[]> {
  const serial = entries.find((e): e is Extract<CylinderEntry, { kind: 'SERIAL' }> => e.kind === 'SERIAL');
  const pairs = entries.filter((e): e is Extract<CylinderEntry, { kind: 'MAKER_SERIAL' }> => e.kind === 'MAKER_SERIAL');
  const conditions: Prisma.Sql[] = [];
  if (serial) conditions.push(Prisma.sql`c.serial_norm = ${serial.norm}`);
  if (pairs.length > 0) {
    const tuples = pairs.map((p) => Prisma.sql`(${p.makerShortName}, ${p.norm})`);
    conditions.push(Prisma.sql`(m.short_name, c.serial_norm) IN (${Prisma.join(tuples)})`);
  }
  if (conditions.length === 0) return [];
  return db.$queryRaw<SerialRow[]>`
    SELECT c.id, c.distributor_id, m.id AS maker_id, m.name, m.short_name
    FROM cylinders c JOIN cylinder_makers m ON m.id = c.maker_id
    WHERE ${Prisma.join(conditions, ' OR ')}
    ORDER BY m.name, c.id
    LIMIT ${SERIAL_ROWS_MAX}`;
}

/** Step 5: the short old forms (OLD_SHORT), typed or looked up within the context distributor. */
async function oldShortId(db: Db, entry: Extract<CylinderEntry, { kind: 'OLD_SHORT' }>, context: CodeContext): Promise<string | null> {
  const cylinder = await db.cylinder.findUnique({
    where: { distributorId_shortNo: { distributorId: context.id, shortNo: entry.shortNo } },
    select: { id: true },
  });
  return cylinder?.id ?? null;
}

/**
 * The one resolver (cylinders.md §5.1), stopping at the first step that decides:
 * 1. `text = code.trim()`; empty → NONE.
 * 2. Old label: `cylinders.qr_code = text` exactly, any owner → FOUND.
 * 3. Full old number (`OLD_FULL`): the distributor with that code; a context whose code differs → none; the
 *    (distributor, short_no) cylinder → FOUND; else (b1208 review SRV-4) step 4, so a stamped serial shaped like an
 *    old number is still found by its serial or its label.
 * 4. Serial (`SERIAL` and `MAKER_SERIAL` readings), one query. `makerId` keeps that maker's rows only (none left →
 *    step 5). One row → FOUND. Two or more: with a context and no row of the context's distributor → FOUND (the
 *    first; the caller's owner check answers); otherwise PICK_MAKER with the distinct makers (by name). None → step 5.
 * 5. Short old forms (`OLD_SHORT`), only when `how` is TYPED or LOOKUP and there is a context → FOUND.
 * 6. NONE.
 * It writes nothing; the caller maps NONE and PICK_MAKER to its own answer (§5.1 callers table).
 */
export async function resolveCylinder(db: Db, p: ResolveCylinderParams): Promise<CylinderMatch> {
  const text = typeof p.code === 'string' ? p.code.trim() : '';
  if (!text) return { kind: 'NONE' };
  const qr = await oldLabelId(db, text);
  if (qr) return { kind: 'FOUND', cylinderId: qr };
  const entries = readCylinderEntry(text);
  const full = entries.find((e): e is Extract<CylinderEntry, { kind: 'OLD_FULL' }> => e.kind === 'OLD_FULL');
  if (full) {
    const id = await oldFullId(db, full, p.context);
    if (id) return { kind: 'FOUND', cylinderId: id };
    // b1208 review (SRV-4): no old label of that number: the serial step, so a stamped serial shaped like an old
    // number ("LPG-C12345", stored before registration refused such serials) and its label stay findable.
  }
  let rows = await serialRows(db, entries);
  if (p.makerId) rows = rows.filter((row) => row.maker_id === p.makerId);
  if (rows.length === 1) return { kind: 'FOUND', cylinderId: rows[0].id };
  if (rows.length > 1) {
    if (p.context && !rows.some((row) => row.distributor_id === p.context?.id)) return { kind: 'FOUND', cylinderId: rows[0].id };
    const makers = new Map<string, CylinderMakerRef>();
    for (const row of rows) if (!makers.has(row.maker_id)) makers.set(row.maker_id, { id: row.maker_id, name: row.name, shortName: row.short_name });
    const serial = entries.find((e): e is Extract<CylinderEntry, { kind: 'SERIAL' }> => e.kind === 'SERIAL');
    return { kind: 'PICK_MAKER', serial: serial?.display ?? text, makers: [...makers.values()] };
  }
  const short = entries.find((e): e is Extract<CylinderEntry, { kind: 'OLD_SHORT' }> => e.kind === 'OLD_SHORT');
  if (short && p.context && (p.how === 'TYPED' || p.how === 'LOOKUP')) {
    const id = await oldShortId(db, short, p.context);
    if (id) return { kind: 'FOUND', cylinderId: id };
  }
  return { kind: 'NONE' };
}

/**
 * Every cylinder the text could name, ignoring `makerId` and the question: what each step of
 * {@link resolveCylinder} could find. A scan resend (§9.2 step 2) must name one of them, whether or not it
 * carries `makerId`.
 */
export async function cylinderCandidates(db: Db, p: Omit<ResolveCylinderParams, 'makerId'>): Promise<string[]> {
  const text = typeof p.code === 'string' ? p.code.trim() : '';
  if (!text) return [];
  const ids = new Set<string>();
  const qr = await oldLabelId(db, text);
  if (qr) ids.add(qr);
  const entries = readCylinderEntry(text);
  for (const entry of entries) {
    if (entry.kind === 'OLD_FULL') {
      const id = await oldFullId(db, entry, p.context);
      if (id) ids.add(id);
    } else if (entry.kind === 'OLD_SHORT' && p.context && (p.how === 'TYPED' || p.how === 'LOOKUP')) {
      const id = await oldShortId(db, entry, p.context);
      if (id) ids.add(id);
    }
  }
  for (const row of await serialRows(db, entries)) ids.add(row.id);
  return [...ids];
}

// ---------- the label at every producer (cylinders.md §5.4) ----------

/** The Prisma select every label needs (`cylinderLabelOf`). */
export const CYLINDER_LABEL_SELECT = {
  serial: true,
  shortNo: true,
  qrCode: true,
  maker: { select: { id: true, name: true, shortName: true } },
  distributor: { select: { code: true } },
} as const satisfies Prisma.CylinderSelect;

/** The Prisma select of a cylinder's stamps (`stampsOf`): the label's columns plus T.D and T.W. */
export const CYLINDER_STAMPS_SELECT = {
  ...CYLINDER_LABEL_SELECT,
  testDate: true,
  tareKg: true,
} as const satisfies Prisma.CylinderSelect;

/**
 * The raw-SQL pieces every label needs, for queries over `cylinders c` joined to `distributors d`
 * (`d.id = c.distributor_id`): put `join` after those, select `columns`, and read the row with
 * {@link cylinderLabelOfRow}.
 */
export const CYLINDER_LABEL_SQL = {
  join: Prisma.sql`LEFT JOIN cylinder_makers m ON m.id = c.maker_id`,
  columns: Prisma.sql`m.short_name AS maker_short, c.serial, c.short_no, c.qr_code, d.code AS distributor_code`,
} as const;

/** A row with the label's columns, as `CYLINDER_LABEL_SELECT` reads it. */
export interface CylinderLabelRow {
  serial: string;
  shortNo: number | null;
  qrCode: string | null;
  maker: { shortName: string } | null;
  distributor: { code: string | null };
}

/** A raw row with the label's columns, as `CYLINDER_LABEL_SQL.columns` names them. */
export interface CylinderLabelSqlRow {
  maker_short: string | null;
  serial: string;
  short_no: number | null;
  qr_code: string | null;
  distributor_code: string | null;
}

/**
 * The cylinder's label (ADR-27, `formatCylinderLabel`): "FAS 240225" with a maker, else the old label
 * "AG-C0042", else its QR value (every cylinder has one or the other: cylinders_findable_chk).
 */
export function cylinderLabelOf(row: CylinderLabelRow): string {
  return (
    formatCylinderLabel({
      makerShortName: row.maker?.shortName ?? null,
      serial: row.serial,
      distributorCode: row.distributor.code,
      shortNo: row.shortNo,
      qrCode: row.qrCode,
    }) ?? row.serial
  );
}

/** {@link cylinderLabelOf} for a raw row read with `CYLINDER_LABEL_SQL`. */
export function cylinderLabelOfRow(row: CylinderLabelSqlRow): string {
  return cylinderLabelOf({
    serial: row.serial,
    shortNo: row.short_no === null || row.short_no === undefined ? null : Number(row.short_no),
    qrCode: row.qr_code,
    maker: row.maker_short ? { shortName: row.maker_short } : null,
    distributor: { code: row.distributor_code },
  });
}

/** A row with the stamps' columns, as `CYLINDER_STAMPS_SELECT` reads it. */
export interface CylinderStampsRow extends Omit<CylinderLabelRow, 'maker'> {
  maker: CylinderMakerRef | null;
  testDate: Date | null;
  tareKg: Prisma.Decimal | number | null;
}

function monthOf(date: Date): string {
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** A cylinder's stamps (`CylinderStampsDto`): an old cylinder without a maker `needsStamps`. */
export function stampsOf(row: CylinderStampsRow): CylinderStampsDto {
  const maker = row.maker ? { id: row.maker.id, name: row.maker.name, shortName: row.maker.shortName } : null;
  return {
    maker,
    serial: maker ? row.serial : null,
    testDate: row.testDate ? monthOf(row.testDate) : null,
    tareKg: row.tareKg === null || row.tareKg === undefined ? null : Number(row.tareKg),
    needsStamps: maker === null,
    oldLabel: row.shortNo === null || row.shortNo === undefined ? null : formatNo(row.distributor.code ?? null, 'CYLINDER', row.shortNo),
  };
}
