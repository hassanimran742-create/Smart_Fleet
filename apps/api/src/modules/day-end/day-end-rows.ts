import type { CustodyType, CylinderState, DayClosePlace } from '@prisma/client';
import {
  DAY_END_ROW_ERROR_EN,
  type DayEndRowErrorCode,
  type DaySheetName,
  type DaySheetRowError,
} from '@smartfleet/shared-types';
import {
  appDayClosePlace,
  cleanDaySheetReason,
  deriveDayCloseDiff,
  isDaySheetReasonEnough,
  parseDaySheetPlace,
  parseDaySheetState,
  readCylinderEntry,
  type CylinderEntry,
  type DayClosePlaceLike,
  type DayCloseStateLike,
} from '@smartfleet/shared-utils';
import type { UploadedDaySheet } from './day-end-workbook';

/**
 * [Inc 3] The day-end sheet's row rules (API_CONTRACT §10.2 "Row rules", settled points G09-01, G09-04,
 * G09-05). Pure: it reads the uploaded rows against the caller's own cylinders, and returns every row error
 * (each row gets the code of the first rule it breaks) or what each readable row says.
 *
 * b1208 (change 8, sheet format 2, cylinders.md §5.7): a row's "Cylinder" cell is the cylinder's label
 * ("FAS 240225" or "AG-C0042"), read with `readCylinderEntry`, so an old number in any typed form ("42",
 * "C0042", "AG-C0042") and a serial are read too. Other shops' cylinders are never looked up:
 * - an old number with another shop's code is OTHER_SHOP_NUMBER, decided from the code alone;
 * - no reading at all, or a bare serial that names none or several of the shop's cylinders, is NUMBER_INVALID
 *   ("Don't change the Cylinder column.");
 * - a reading that names no cylinder of the shop is NOT_ON_LIST ("Add new cylinders in the app"): format 2 has
 *   no Extra cylinders sheet.
 *
 * Cylinders sheet, in this order: NUMBER_INVALID, OTHER_SHOP_NUMBER, NOT_ON_LIST, DUPLICATE_NUMBER (a later row
 * naming a cylinder already read), PLACE_UNKNOWN, STATE_UNKNOWN (also a LOST cylinder reported In my store with no
 * state), then REASON_REQUIRED (a differing row needs "Why different" of at least 3 characters after cleaning). A
 * blank "Your count" cell means the same as the app.
 */

/** One of the caller's cylinders, as the rules and the lines read it. */
export interface DistributorCylinder {
  id: string;
  /** The old label's number; b1208: null for a cylinder registered by maker + serial. */
  shortNo: number | null;
  /** b1208: its maker's short name ("FAS"); null for an old cylinder without stamps. */
  makerShortName: string | null;
  /** b1208: its serial's matching form ("240225"); null without a maker. */
  serialNorm: string | null;
  /** b1208: its label, the sheet's "Cylinder" cell and the line's `sheet_key` ("FAS 240225" or "AG-C0042"). */
  label: string;
  cylinderTypeId: string;
  state: CylinderState;
  custodyType: CustodyType;
  custodyId: string;
  lastEventId: string | null;
  /** When its last move was written; null when it has none. */
  lastEventAt: Date | null;
}

/** What a readable Cylinders row says (its raw "Your count" values: null is a blank cell). */
export interface CountedRow {
  row: number;
  reportedPlace: DayClosePlace | null;
  reportedState: CylinderState | null;
  /** "Why different", cleaned; only kept on a differing row. */
  note: string | null;
}

export interface RowRulesResult {
  /** Every row error, in row order. */
  errors: DaySheetRowError[];
  /** The readable Cylinders rows, by cylinder id. Cylinders without a row match. */
  counts: Map<string, CountedRow>;
}

function rowError(sheet: DaySheetName, row: number, code: DayEndRowErrorCode): DaySheetRowError {
  return { sheet, row, code, message: DAY_END_ROW_ERROR_EN[code] };
}

/** The app's side of a comparison: NOT_FOUND ("Missing") for a LOST cylinder, else its holder. */
export function appSideOf(cylinder: Pick<DistributorCylinder, 'custodyType' | 'state'>): { place: DayClosePlaceLike; state: DayCloseStateLike } {
  return { place: appDayClosePlace({ custodyType: cylinder.custodyType, state: cylinder.state }), state: cylinder.state };
}

/** A label as the sheet compares it: upper-case, single spaces, trimmed. */
function labelKey(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toUpperCase();
}

/** The shop's cylinders indexed the ways a "Cylinder" cell can name one. */
export interface CylinderIndex {
  byLabel: Map<string, DistributorCylinder>;
  byShortNo: Map<number, DistributorCylinder>;
  byMakerSerial: Map<string, DistributorCylinder>;
  bySerial: Map<string, DistributorCylinder[]>;
}

export function indexCylinders(cylinders: readonly DistributorCylinder[]): CylinderIndex {
  const index: CylinderIndex = { byLabel: new Map(), byShortNo: new Map(), byMakerSerial: new Map(), bySerial: new Map() };
  for (const cylinder of cylinders) {
    index.byLabel.set(labelKey(cylinder.label), cylinder);
    if (cylinder.shortNo !== null) index.byShortNo.set(cylinder.shortNo, cylinder);
    if (cylinder.makerShortName && cylinder.serialNorm) {
      index.byMakerSerial.set(`${cylinder.makerShortName}|${cylinder.serialNorm}`, cylinder);
      index.bySerial.set(cylinder.serialNorm, [...(index.bySerial.get(cylinder.serialNorm) ?? []), cylinder]);
    }
  }
  return index;
}

/** What a "Cylinder" cell names: one of the shop's cylinders, or the row error it gets. */
export type CylinderCell = { kind: 'CYLINDER'; cylinder: DistributorCylinder } | { kind: 'ERROR'; code: 'NUMBER_INVALID' | 'OTHER_SHOP_NUMBER' | 'NOT_ON_LIST' };

/**
 * Reads a "Cylinder" cell (b1208, cylinders.md §5.7), most specific first: the label exactly ("FAS 240225"; b1208
 * review SRV-X1: before the old number, so a label shaped like one is still the shop's own); an old number with a
 * written code (another shop's → OTHER_SHOP_NUMBER); a maker + serial reading; a bare serial
 * (exactly one of the shop's cylinders; several → NUMBER_INVALID); an old short number ("42", "C0042"). A bare
 * serial that names none, or no reading at all, is NUMBER_INVALID; any other reading that names none is
 * NOT_ON_LIST. `makerShortNames` are every maker's short names: "FAS 240252" (a known maker) is a label not on the
 * list, "XYZ 1" (no such maker) only a serial.
 */
export function readCylinderCell(text: string, p: { distributorCode: string; index: CylinderIndex; makerShortNames: ReadonlySet<string> }): CylinderCell {
  const code = p.distributorCode.trim().toUpperCase();
  // b1208 review (SRV-X1): the label exactly, first: the sheet's own cell of a stamped serial shaped like an old
  // number ("ALP LPG-C12345") must not be read as another shop's number.
  const exact = p.index.byLabel.get(labelKey(text));
  if (exact) return { kind: 'CYLINDER', cylinder: exact };
  const readings = readCylinderEntry(text);
  if (readings.length === 0) return { kind: 'ERROR', code: 'NUMBER_INVALID' };
  const full = readings.find((entry): entry is Extract<CylinderEntry, { kind: 'OLD_FULL' }> => entry.kind === 'OLD_FULL');
  if (full) {
    if (full.code.toUpperCase() !== code) return { kind: 'ERROR', code: 'OTHER_SHOP_NUMBER' };
    const cylinder = p.index.byShortNo.get(full.shortNo);
    return cylinder ? { kind: 'CYLINDER', cylinder } : { kind: 'ERROR', code: 'NOT_ON_LIST' };
  }
  const pairs = readings.filter((entry): entry is Extract<CylinderEntry, { kind: 'MAKER_SERIAL' }> => entry.kind === 'MAKER_SERIAL');
  for (const pair of pairs) {
    const cylinder = p.index.byMakerSerial.get(`${pair.makerShortName}|${pair.norm}`);
    if (cylinder) return { kind: 'CYLINDER', cylinder };
  }
  const serial = readings.find((entry): entry is Extract<CylinderEntry, { kind: 'SERIAL' }> => entry.kind === 'SERIAL');
  const knownMaker = pairs.some((pair) => p.makerShortNames.has(pair.makerShortName));
  if (serial && !knownMaker) {
    const named = p.index.bySerial.get(serial.norm) ?? [];
    if (named.length === 1) return { kind: 'CYLINDER', cylinder: named[0] };
    if (named.length > 1) return { kind: 'ERROR', code: 'NUMBER_INVALID' };
  }
  const short = readings.find((entry): entry is Extract<CylinderEntry, { kind: 'OLD_SHORT' }> => entry.kind === 'OLD_SHORT');
  if (short) {
    const cylinder = p.index.byShortNo.get(short.shortNo);
    if (cylinder) return { kind: 'CYLINDER', cylinder };
  }
  // A bare serial naming none of the shop's cylinders: the cell was changed.
  if (serial && !knownMaker) return { kind: 'ERROR', code: 'NUMBER_INVALID' };
  return { kind: 'ERROR', code: 'NOT_ON_LIST' };
}

/** Applies the row rules to an uploaded sheet (see the file comment). */
export function applyRowRules(p: {
  distributorCode: string;
  cylinders: readonly DistributorCylinder[];
  /** b1208: every maker's short name (a "FAS 240225" with a known maker is a label). */
  makerShortNames?: ReadonlySet<string>;
  sheet: UploadedDaySheet;
}): RowRulesResult {
  const index = indexCylinders(p.cylinders);
  const makerShortNames = p.makerShortNames ?? new Set<string>();
  const errors: DaySheetRowError[] = [];
  const counts = new Map<string, CountedRow>();

  for (const row of p.sheet.cylinders) {
    const cell = readCylinderCell(row.number, { distributorCode: p.distributorCode, index, makerShortNames });
    if (cell.kind === 'ERROR') {
      errors.push(rowError('CYLINDERS', row.row, cell.code));
      continue;
    }
    const cylinder = cell.cylinder;
    if (counts.has(cylinder.id)) {
      errors.push(rowError('CYLINDERS', row.row, 'DUPLICATE_NUMBER'));
      continue;
    }
    const where = parseDaySheetPlace(row.where);
    if (where.kind === 'UNKNOWN') {
      errors.push(rowError('CYLINDERS', row.row, 'PLACE_UNKNOWN'));
      counts.set(cylinder.id, { row: row.row, reportedPlace: null, reportedState: null, note: null });
      continue;
    }
    const state = parseDaySheetState(row.state);
    if (state.kind === 'UNKNOWN') {
      errors.push(rowError('CYLINDERS', row.row, 'STATE_UNKNOWN'));
      counts.set(cylinder.id, { row: row.row, reportedPlace: null, reportedState: null, note: null });
      continue;
    }
    const reportedPlace = where.kind === 'WORD' ? (where.value as DayClosePlace) : null;
    const reportedState = state.kind === 'WORD' ? (state.value as CylinderState) : null;
    // Read once: a later row with the same cylinder is a duplicate, whatever this row says.
    counts.set(cylinder.id, { row: row.row, reportedPlace, reportedState, note: null });
    const app = appSideOf(cylinder);
    if (app.state === 'LOST' && reportedPlace === 'STORE' && reportedState === null) {
      errors.push(rowError('CYLINDERS', row.row, 'STATE_UNKNOWN'));
      continue;
    }
    const diff = deriveDayCloseDiff({ app, sheet: { place: reportedPlace, state: reportedState } });
    if (diff === 'MATCH') continue;
    const note = cleanDaySheetReason(row.why);
    if (!isDaySheetReasonEnough(note)) {
      errors.push(rowError('CYLINDERS', row.row, 'REASON_REQUIRED'));
      continue;
    }
    counts.set(cylinder.id, { row: row.row, reportedPlace, reportedState, note });
  }

  // The rows were read top to bottom: already in row order. Format 2 has no Extra cylinders sheet.
  return { errors, counts };
}
