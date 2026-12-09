import type { ErrorDetails, FieldError } from '@smartfleet/shared-types';
import { normalizeSerial, parseTareKg } from '@smartfleet/shared-utils';
import type { RegisterCylindersInput } from '@smartfleet/shared-validation';
import i18n from '../../i18n';

/**
 * The rows of the office's "Add cylinders" (b1208 change 8, cylinders §8.1; CYL-011): one batch (a distributor, a
 * maker, a size, a test month, full or empty), then one row per cylinder: its stamped serial (S.NO) and tare (T.W).
 * The office types them, or pastes them from Excel into a Serial cell (a serial, then a tab or a comma, then the
 * tare, one cylinder per line): the paste fills that row and the ones after it. Every row is checked before
 * anything is sent, and the server's refusals mark their rows; nothing is added while any row is red. No React or
 * HTTP here (`__tests__/b1208-cylinders.spec.ts`). No money.
 */

/** One row of the table: what was typed, as typed. */
export interface AddRow {
  id: number;
  serial: string;
  tare: string;
}

/** The table starts with this many empty rows. */
export const START_ROWS = 5;

/** `count` empty rows, numbered from `firstId`. */
export function emptyRows(count: number = START_ROWS, firstId = 1): AddRow[] {
  return Array.from({ length: count }, (_, index) => ({ id: firstId + index, serial: '', tare: '' }));
}

/** One pasted line: a serial, and the tare when the line had one. */
export interface PastedLine {
  serial: string;
  tare: string;
}

/**
 * The lines of a paste from Excel or a text: each line is "serial", "serial<TAB>tare" or "serial,tare" (a decimal
 * comma in a tare, "13,5", is read when the cells are tab-separated, as Excel copies them); empty lines are dropped.
 */
export function parsePasted(text: string): PastedLine[] {
  return text
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const [serial = '', tare = ''] = line.split(line.includes('\t') ? '\t' : ',').map((cell) => cell.trim());
      return { serial, tare };
    });
}

/** True when a paste is more than one cell's text: several lines, or a serial and a tare on one line. */
export function isMultiPaste(text: string): boolean {
  const lines = parsePasted(text);
  return lines.length > 1 || (lines.length === 1 && lines[0]!.tare !== '');
}

/**
 * The rows after a paste into row `index`'s Serial: the pasted lines fill that row and the ones after it, and rows
 * are added at the end when the paste is longer than the table (`nextId` numbers them).
 */
export function pasteRows(rows: readonly AddRow[], index: number, text: string, nextId: () => number): AddRow[] {
  const lines = parsePasted(text);
  const out = rows.map((row) => ({ ...row }));
  lines.forEach((line, offset) => {
    const at = index + offset;
    if (at >= out.length) out.push({ id: nextId(), serial: '', tare: '' });
    out[at] = { ...out[at]!, serial: line.serial, tare: line.tare };
  });
  return out;
}

/** The rows with something typed, in table order, each with its place in the body (`cylinders[i]`). */
export function filledRows(rows: readonly AddRow[]): AddRow[] {
  return rows.filter((row) => row.serial.trim() !== '' || row.tare.trim() !== '');
}

/** How many cylinders the main button adds ("Add 12 cylinders"). */
export function countFilled(rows: readonly AddRow[]): number {
  return filledRows(rows).length;
}

/** What is wrong with a row; the words are `rowProblemWords`. */
export type RowProblem =
  | { kind: 'serialMissing' }
  | { kind: 'serial' }
  | { kind: 'tare' }
  | { kind: 'twice' }
  /** The server: this maker + serial is already there with the same stamps in this store. */
  | { kind: 'already'; label: string }
  /** The server: another distributor's cylinder. */
  | { kind: 'otherDistributor' }
  /** The server: an old cylinder (an old label's QR); its stamps are added on its page. */
  | { kind: 'oldLabel'; label: string };

/**
 * The rows' problems before sending (keyed by row id): a tare without a serial; a serial that isn't one
 * (`normalizeSerial`); a tare that isn't 1–150 kg with one decimal (`parseTareKg`); the same serial twice in the batch.
 */
export function rowProblems(rows: readonly AddRow[]): Map<number, RowProblem> {
  const problems = new Map<number, RowProblem>();
  const seen = new Set<string>();
  for (const row of filledRows(rows)) {
    const serial = row.serial.trim();
    if (!serial) {
      problems.set(row.id, { kind: 'serialMissing' });
      continue;
    }
    const forms = normalizeSerial(serial);
    if (!forms) {
      problems.set(row.id, { kind: 'serial' });
      continue;
    }
    if (seen.has(forms.norm)) {
      problems.set(row.id, { kind: 'twice' });
      continue;
    }
    seen.add(forms.norm);
    if (parseTareKg(row.tare) === null) problems.set(row.id, { kind: 'tare' });
  }
  return problems;
}

/** The batch every row shares. */
export interface AddBatch {
  distributorId: string;
  makerId: string;
  cylinderTypeId: string;
  /** "YYYY-MM". */
  testDate: string;
  state: 'FULL' | 'EMPTY';
}

/**
 * `POST /cylinders/register` (office, with `distributorId`): the batch, and every filled row as typed by the office
 * (`entryMethod: 'TYPED'`), its tare as a number. Call it only when `rowProblems` is empty.
 */
export function registerBody(batch: AddBatch, rows: readonly AddRow[]): RegisterCylindersInput {
  return {
    distributorId: batch.distributorId,
    makerId: batch.makerId,
    cylinderTypeId: batch.cylinderTypeId,
    testDate: batch.testDate,
    state: batch.state,
    cylinders: filledRows(rows).map((row) => ({
      serial: row.serial.trim(),
      tareKg: parseTareKg(row.tare) ?? Number.NaN,
      entryMethod: 'TYPED' as const,
    })),
  };
}

/**
 * The server's `CYLINDER_ALREADY_REGISTERED` (409, nothing added) on the rows it names (`items[].index` is the body's
 * order, the filled rows): "Already added (FAS 240225)" when it is this distributor's with the same maker and serial,
 * "Another distributor's cylinder", or an old label whose stamps are added on its page.
 */
export function conflictProblems(rows: readonly AddRow[], details: ErrorDetails<'CYLINDER_ALREADY_REGISTERED'>): Map<number, RowProblem> {
  const sent = filledRows(rows);
  const problems = new Map<number, RowProblem>();
  for (const item of details.items) {
    const row = sent[item.index];
    if (!row) continue;
    if (!item.mine) problems.set(row.id, { kind: 'otherDistributor' });
    else if (item.needsStamps) problems.set(row.id, { kind: 'oldLabel', label: item.label });
    else problems.set(row.id, { kind: 'already', label: item.label });
  }
  return problems;
}

/** The server's field errors on rows (`cylinders.3.serial`, `cylinders.3.tareKg`), by row id. */
export function fieldProblems(rows: readonly AddRow[], fields: readonly FieldError[]): Map<number, RowProblem> {
  const sent = filledRows(rows);
  const problems = new Map<number, RowProblem>();
  for (const field of fields) {
    const match = /^cylinders\.(\d+)\.(serial|tareKg)$/.exec(field.path);
    const row = match ? sent[Number(match[1])] : undefined;
    if (!match || !row) continue;
    if (match[2] === 'tareKg') problems.set(row.id, { kind: 'tare' });
    else problems.set(row.id, field.code === 'DUPLICATE_ITEM' ? { kind: 'twice' } : { kind: 'serial' });
  }
  return problems;
}

/** A row's problem in words, under the row. */
export function rowProblemWords(problem: RowProblem): string {
  const t = i18n.t;
  switch (problem.kind) {
    case 'serialMissing':
      return t('cylinders:add.row.serialMissing');
    case 'serial':
      return t('cylinders:add.row.serial');
    case 'tare':
      return t('cylinders:add.row.tare');
    case 'twice':
      return t('cylinders:add.row.twice');
    case 'already':
      return t('cylinders:add.row.already', { label: problem.label });
    case 'otherDistributor':
      return t('cylinders:add.row.otherDistributor');
    case 'oldLabel':
      return t('cylinders:add.row.oldLabel', { label: problem.label });
  }
}

/** The test month (T.D) as the API reads it, "2025-12", from the month ("12") and the year ("2025") picked. */
export function testMonthOf(month: string, year: string): string | null {
  return /^(0[1-9]|1[0-2])$/.test(month) && /^\d{4}$/.test(year) ? `${year}-${month}` : null;
}

/** The years the T.D picker offers, newest first: next year down to 25 years ago (the stamp is a recent test). */
export function testYears(now: number = Date.now()): string[] {
  const thisYear = new Date(now + 5 * 60 * 60 * 1000).getUTCFullYear();
  return Array.from({ length: 27 }, (_, index) => String(thisYear + 1 - index));
}

/** A size as people read it, "11.8 kg" (the type's weight), else its name. */
export function sizeWords(type: { name: string; weightKg?: string | number | null }): string {
  const kg = Number(type.weightKg);
  return Number.isFinite(kg) && kg > 0 ? `${kg} kg` : type.name;
}
