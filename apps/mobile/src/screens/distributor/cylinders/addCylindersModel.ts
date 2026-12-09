import type { TFunction } from 'i18next';
import type { CylinderHistoryDto, CylinderMakerDto, StampedCylinderDto, StoreStockDto } from '@smartfleet/shared-types';
import { formatCylinderLabel, formatTareKg, isTestMonthInRange, normalizeSerial, parseTareKg } from '@smartfleet/shared-utils';

/**
 * b1208 (change 8, cylinders.md §6; CYL-009): the rules of the shop's Cylinders (S21), Add cylinders · batch (S22)
 * and Add cylinders · scan (S22b), as plain logic. It imports only the shared packages, so the API's unit tests
 * load it; the screens only render it.
 *
 * A cylinder is its maker + its stamped serial (S.NO). One batch sets the maker, the size, the test month (T.D)
 * and Full or Empty once; then each cylinder is one scan (or a typed serial), its tare (T.W) and Save. Each Save
 * sends one cylinder: the answer says added, already added, another shop's, or an old label of this shop that
 * gets its stamps instead. A Save that got no answer keeps the card; its retry is answered from the data, so a
 * cylinder is never added twice. No money moves.
 */

export type BatchState = 'FULL' | 'EMPTY';
export type EntryMethod = 'QR' | 'TYPED';

/** A batch ready to scan: the four answers of S22 (S22b's route params). */
export interface Batch {
  makerId: string;
  cylinderTypeId: string;
  /** "YYYY-MM". */
  testDate: string;
  state: BatchState;
}

/** S22 while it is being filled in. */
export interface BatchDraft {
  makerId: string | null;
  cylinderTypeId: string | null;
  testDate: string | null;
  state: BatchState;
}

// ---- S21 Cylinders ------------------------------------------------------------------------------

const STOCK_STATES = ['FULL', 'EMPTY', 'PART_FILLED', 'FAULTY', 'LOST'] as const;

/** One size's line: "11.8 kg · 12 full · 3 empty" (zero counts left out); null for a size with none. */
export function stockLineOf(size: StoreStockDto['sizes'][number], t: TFunction): string | null {
  const parts: string[] = [];
  for (const state of STOCK_STATES) {
    const count = size.byState?.[state] ?? 0;
    if (count > 0) parts.push(t(`cylinders.count.${state}`, { count }));
  }
  return parts.length ? t('cylinders.sizeLine', { size: size.sizeLabel, counts: parts.join(' · ') }) : null;
}

/** "In your store": one line per size that has any, lightest first (the server's order). */
export function stockLines(stock: StoreStockDto | undefined, t: TFunction): { key: string; text: string }[] {
  const lines: { key: string; text: string }[] = [];
  for (const size of stock?.sizes ?? []) {
    const text = stockLineOf(size, t);
    if (text) lines.push({ key: size.cylinderTypeId, text });
  }
  return lines;
}

// ---- S22 Add cylinders · batch ---------------------------------------------------------------------

/** At most 6 maker chips (UX_PRINCIPLES §7.2); with more makers the 6th is "More makers". */
export const MAX_MAKER_CHIPS = 6;

/**
 * The maker chips: every maker while they fit; else the first 5 (the shop's most used come first) and "More
 * makers", with the picked maker always among the chips.
 */
export function makerChips(makers: readonly CylinderMakerDto[], selectedId: string | null): { chips: CylinderMakerDto[]; more: boolean } {
  if (makers.length <= MAX_MAKER_CHIPS) return { chips: [...makers], more: false };
  const first = makers.slice(0, MAX_MAKER_CHIPS - 1);
  const picked = selectedId ? makers.find((maker) => maker.id === selectedId) : undefined;
  if (picked && !first.includes(picked)) first[first.length - 1] = picked;
  return { chips: first, more: true };
}

export type BatchField = 'maker' | 'size' | 'testDate';

/** "Start scanning" stays enabled; pressed with a block left, the first one says what is missing. */
export function firstMissing(draft: BatchDraft): BatchField | null {
  if (!draft.makerId) return 'maker';
  if (!draft.cylinderTypeId) return 'size';
  if (!draft.testDate) return 'testDate';
  return null;
}

/** The draft as a batch, once nothing is missing. */
export function batchOf(draft: BatchDraft): Batch | null {
  if (!draft.makerId || !draft.cylinderTypeId || !draft.testDate) return null;
  return { makerId: draft.makerId, cylinderTypeId: draft.cylinderTypeId, testDate: draft.testDate, state: draft.state };
}

/** The remembered last batch (`cylinders.lastBatch`), or null when there is none or it doesn't read. */
export function parseLastBatch(raw: string | null | undefined): Batch | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<Batch> | null;
    if (!value || typeof value !== 'object') return null;
    const { makerId, cylinderTypeId, testDate, state } = value;
    if (typeof makerId !== 'string' || typeof cylinderTypeId !== 'string' || typeof testDate !== 'string') return null;
    if (state !== 'FULL' && state !== 'EMPTY') return null;
    return { makerId, cylinderTypeId, testDate, state };
  } catch {
    return null;
  }
}

/**
 * "Same as last time" (rule 10: offered as a chip, never filled silently): one tap fills the four answers of the
 * last batch, leaving out a maker no longer listed (archived), a size gone, or a test month out of range.
 */
export function applyLastBatch(
  last: Batch | null,
  makers: readonly { id: string }[] | undefined,
  sizes: readonly { id: string }[] | undefined,
  now: Date = new Date(),
): BatchDraft | null {
  if (!last) return null;
  return {
    makerId: makers?.some((maker) => maker.id === last.makerId) ? last.makerId : null,
    cylinderTypeId: sizes?.some((size) => size.id === last.cylinderTypeId) ? last.cylinderTypeId : null,
    testDate: isTestMonthInRange(last.testDate, now) ? last.testDate : null,
    state: last.state,
  };
}

// ---- S22b Add cylinders · scan ---------------------------------------------------------------------

/** The strip under the camera. */
export type AddStrip =
  | { kind: 'idle' }
  /** Green: "FAS 240225 · 11.8 kg added". */
  | { kind: 'added'; label: string; sizeLabel: string }
  /** Green: an old label got its stamps, "FAS 240225 · stamps added". */
  | { kind: 'stampsAdded'; label: string }
  /** Grey: "Already added · FAS 240225"; with a cylinder id, a small "Fix" opens the Fix sheet. */
  | { kind: 'already'; label: string; cylinderId: string | null }
  /** Red: the QR isn't a serial; the "Serial · S.NO" field opens. */
  | { kind: 'notSerial' }
  /** Red, with [Call office]: another shop has this maker and serial. */
  | { kind: 'otherShop' }
  /** Red: the catalogue's words for `code`; `change` offers [Change] (back to the batch). */
  | { kind: 'refused'; code: string; details: Record<string, unknown>; change: boolean };

/** A cylinder read and waiting for its tare and Save. */
export interface NewCard {
  mode: 'new';
  /** The read as it came (the QR's text or the serial typed): an old label is found by its exact QR value. */
  raw: string;
  /** The serial as shown ("240225"). */
  serial: string;
  /** The serial for matching ("240225"). */
  norm: string;
  entryMethod: EntryMethod;
  tare: string;
  /** "Different test date?": this cylinder's own T.D; null keeps the batch's. */
  testDate: string | null;
  /** A Save of this card got no answer: a later "already added" answer is its own save, so it counts as added. */
  sent: boolean;
}

/** An old label of this shop was scanned: it gets the batch's stamps and a typed serial ("Add stamps"). */
export interface OldLabelCard {
  mode: 'oldLabel';
  cylinderId: string;
  /** "AG-C0042". */
  oldLabel: string;
  serialText: string;
  tare: string;
  testDate: string | null;
}

export type AddCard = NewCard | OldLabelCard;

/** A row of "Added now", newest first, with what the Fix sheet needs. */
export interface AddedRow {
  id: string;
  label: string;
  sizeLabel: string;
  cylinderTypeId: string;
  makerId: string | null;
  /** The serial for matching: a read of the same maker and serial is "Already added". */
  norm: string;
  serial: string | null;
  testDate: string | null;
  tareKg: number | null;
}

/** A field's validation code (`validation.<CODE>`), e.g. INVALID_TARE. */
export type FieldCode = string;

/** A Save that failed: the server's code and details, or no answer at all. */
export interface AddFailure {
  code: string;
  details: Record<string, unknown>;
  network: boolean;
}

export interface AddState {
  card: AddCard | null;
  /** A Save is running: a second tap is ignored. */
  saving: boolean;
  strip: AddStrip;
  added: AddedRow[];
  /** "Type serial": the field under the camera. */
  typed: { open: boolean; text: string; letters: boolean; error: FieldCode | null };
  /** The card's field lines (Serial, T.W). */
  fields: { serial: FieldCode | null; tare: FieldCode | null };
  /** The Save button's own line ("Not sent. Tap again.", or the catalogue's words). */
  failure: AddFailure | null;
  /** Bumped on every outcome; `feedback` says which buzz, if any, it plays. */
  seq: number;
  feedback: 'recorded' | 'refused' | null;
}

export const initialAddState: AddState = {
  card: null,
  saving: false,
  strip: { kind: 'idle' },
  added: [],
  typed: { open: false, text: '', letters: false, error: null },
  fields: { serial: null, tare: null },
  failure: null,
  seq: 0,
  feedback: null,
};

export type AddEvent =
  /** A QR read, or a typed serial sent with "Next". */
  | { type: 'read'; text: string; entryMethod: EntryMethod; maker: { id: string; shortName: string } }
  | { type: 'typeOpen' }
  | { type: 'typedText'; text: string }
  | { type: 'typedLetters'; letters: boolean }
  | { type: 'tare'; text: string }
  /** The old label card's serial field. */
  | { type: 'serialText'; text: string }
  /** "Different test date?": null keeps the batch's. */
  | { type: 'cardDate'; testDate: string | null }
  /** Drop the card and read again. */
  | { type: 'scanAgain' }
  | { type: 'invalid'; fields: Partial<AddState['fields']> }
  | { type: 'saveStart' }
  | { type: 'registered'; item: StampedCylinderDto & { alreadyRegistered: boolean } }
  | { type: 'stamped'; item: StampedCylinderDto }
  | { type: 'failed'; failure: AddFailure }
  /** The Fix sheet saved one of "Added now". */
  | { type: 'fixed'; item: StampedCylinderDto };

const NO_FIELDS: AddState['fields'] = { serial: null, tare: null };

/** One `CYLINDER_ALREADY_REGISTERED` item, as far as this screen reads it. */
interface Conflict {
  label: string;
  mine: boolean;
  needsStamps: boolean;
  cylinderId: string | null;
}

function conflictOf(details: Record<string, unknown>): Conflict | null {
  const items = Array.isArray(details.items) ? (details.items as unknown[]) : [];
  const item = items[0] as Record<string, unknown> | undefined;
  if (!item || typeof item !== 'object') return null;
  const label = typeof item.label === 'string' ? item.label : typeof details.label === 'string' ? details.label : null;
  if (!label) return null;
  return {
    label,
    mine: item.mine === true,
    needsStamps: item.needsStamps === true,
    cylinderId: typeof item.cylinderId === 'string' ? item.cylinderId : null,
  };
}

/** `VALIDATION_FAILED` field codes on Serial and T.W (`cylinders.0.serial`, `serial`, `…tareKg`). */
export function fieldCodesOf(details: Record<string, unknown>): { serial: FieldCode | null; tare: FieldCode | null; other: boolean } {
  const out = { serial: null as FieldCode | null, tare: null as FieldCode | null, other: false };
  const fields = Array.isArray(details.fields) ? (details.fields as unknown[]) : [];
  for (const raw of fields) {
    const field = raw as { path?: unknown; code?: unknown };
    const path = typeof field.path === 'string' ? field.path : '';
    const code = typeof field.code === 'string' ? field.code : 'INVALID_VALUE';
    if (/(^|\.)serial$/.test(path)) out.serial = out.serial ?? code;
    else if (/(^|\.)tareKg$/.test(path)) out.tare = out.tare ?? code;
    else out.other = true;
  }
  return out;
}

/** A row of "Added now" from the server's answer. */
export function addedRowOf(item: StampedCylinderDto, norm: string): AddedRow {
  return {
    id: item.id,
    label: item.label,
    sizeLabel: item.sizeLabel,
    cylinderTypeId: item.cylinderTypeId,
    makerId: item.stamps.maker?.id ?? null,
    norm,
    serial: item.stamps.serial,
    testDate: item.stamps.testDate,
    tareKg: item.stamps.tareKg,
  };
}

function outcome(state: AddState, feedback: AddState['feedback']): Pick<AddState, 'seq' | 'feedback'> {
  return { seq: state.seq + 1, feedback };
}

/** S22b's states (cylinders.md §6.3): scanning, a card waiting for its Save, saving, and each answer. */
export function addCylindersReducer(state: AddState, event: AddEvent): AddState {
  switch (event.type) {
    case 'read': {
      if (state.card || state.saving) return state;
      const forms = normalizeSerial(event.text);
      if (!forms) {
        // A typed serial says so under its field; a QR that isn't one is red and opens the field.
        if (event.entryMethod === 'TYPED') return { ...state, typed: { ...state.typed, open: true, error: 'INVALID_SERIAL' } };
        return { ...state, strip: { kind: 'notSerial' }, typed: { ...state.typed, open: true, error: null }, ...outcome(state, 'refused') };
      }
      const typed = { ...state.typed, open: false, text: '', error: null };
      const label = formatCylinderLabel({ makerShortName: event.maker.shortName, serial: forms.display }) ?? forms.display;
      if (state.added.some((row) => row.makerId === event.maker.id && row.norm === forms.norm)) {
        return { ...state, typed, strip: { kind: 'already', label, cylinderId: null }, ...outcome(state, null) };
      }
      return {
        ...state,
        typed,
        card: { mode: 'new', raw: event.text.trim(), serial: forms.display, norm: forms.norm, entryMethod: event.entryMethod, tare: '', testDate: null, sent: false },
        strip: { kind: 'idle' },
        fields: NO_FIELDS,
        failure: null,
      };
    }
    case 'typeOpen':
      return { ...state, typed: { ...state.typed, open: true } };
    case 'typedText':
      return { ...state, typed: { ...state.typed, text: event.text, error: null } };
    case 'typedLetters':
      return { ...state, typed: { ...state.typed, letters: event.letters } };
    case 'tare':
      return state.card ? { ...state, card: { ...state.card, tare: event.text }, fields: { ...state.fields, tare: null } } : state;
    case 'serialText':
      return state.card?.mode === 'oldLabel' ? { ...state, card: { ...state.card, serialText: event.text }, fields: { ...state.fields, serial: null } } : state;
    case 'cardDate':
      return state.card ? { ...state, card: { ...state.card, testDate: event.testDate } } : state;
    case 'scanAgain':
      return state.saving ? state : { ...state, card: null, strip: { kind: 'idle' }, fields: NO_FIELDS, failure: null };
    case 'invalid':
      return { ...state, fields: { serial: event.fields.serial ?? null, tare: event.fields.tare ?? null } };
    case 'saveStart':
      return !state.card || state.saving ? state : { ...state, saving: true, failure: null, fields: NO_FIELDS };
    case 'registered': {
      const card = state.card;
      if (!card || card.mode !== 'new') return { ...state, saving: false };
      const item = event.item;
      // A retry of this card's own Save (its first answer was lost) is "already" now: it was this Save's.
      if (!item.alreadyRegistered || card.sent) {
        const row = addedRowOf(item, card.norm);
        return {
          ...state,
          saving: false,
          card: null,
          failure: null,
          strip: { kind: 'added', label: item.label, sizeLabel: item.sizeLabel },
          added: [row, ...state.added.filter((other) => other.id !== row.id)],
          ...outcome(state, 'recorded'),
        };
      }
      return { ...state, saving: false, card: null, failure: null, strip: { kind: 'already', label: item.label, cylinderId: null }, ...outcome(state, null) };
    }
    case 'stamped':
      if (!state.card || state.card.mode !== 'oldLabel') return { ...state, saving: false };
      return { ...state, saving: false, card: null, failure: null, strip: { kind: 'stampsAdded', label: event.item.label }, ...outcome(state, 'recorded') };
    case 'failed': {
      const card = state.card;
      const failure = event.failure;
      const base: AddState = { ...state, saving: false };
      if (!card) return base;
      // No answer: the card stays and its retry is answered from the data (never two cylinders).
      if (failure.network) return { ...base, failure, card: card.mode === 'new' ? { ...card, sent: true } : card };
      if (failure.code === 'CYLINDER_ALREADY_REGISTERED' && card.mode === 'new') {
        const conflict = conflictOf(failure.details);
        if (conflict) {
          if (!conflict.mine) return { ...base, card: null, failure: null, strip: { kind: 'otherShop' }, ...outcome(state, 'refused') };
          if (conflict.needsStamps && conflict.cylinderId) {
            return {
              ...base,
              failure: null,
              fields: NO_FIELDS,
              card: { mode: 'oldLabel', cylinderId: conflict.cylinderId, oldLabel: conflict.label, serialText: '', tare: card.tare, testDate: card.testDate },
            };
          }
          return { ...base, card: null, failure: null, strip: { kind: 'already', label: conflict.label, cylinderId: conflict.cylinderId }, ...outcome(state, null) };
        }
      }
      if (failure.code === 'CYLINDER_MAKER_ARCHIVED') {
        return { ...base, card: null, failure: null, strip: { kind: 'refused', code: failure.code, details: failure.details, change: true }, ...outcome(state, 'refused') };
      }
      if (failure.code === 'VALIDATION_FAILED') {
        const fields = fieldCodesOf(failure.details);
        if (fields.serial || fields.tare) return { ...base, fields: { serial: fields.serial, tare: fields.tare }, failure: fields.other ? failure : null };
      }
      return { ...base, failure };
    }
    case 'fixed': {
      const index = state.added.findIndex((row) => row.id === event.item.id);
      if (index < 0) return state;
      const forms = event.item.stamps.serial ? normalizeSerial(event.item.stamps.serial) : null;
      const added = [...state.added];
      added[index] = addedRowOf(event.item, forms?.norm ?? state.added[index].norm);
      return { ...state, added };
    }
  }
}

/** Leaving with a card open asks first ("Not saved"): the read would be lost. */
export function needsLeaveConfirm(state: Pick<AddState, 'card'>): boolean {
  return state.card !== null;
}

/** The card's checks before Save: T.W like 13.5 (`INVALID_TARE`); an old label's typed serial (`INVALID_SERIAL`). */
export function cardProblems(card: AddCard): { serial: FieldCode | null; tare: FieldCode | null } {
  const tare = parseTareKg(card.tare) === null ? 'INVALID_TARE' : null;
  const serial = card.mode === 'oldLabel' && !normalizeSerial(card.serialText) ? 'INVALID_SERIAL' : null;
  return { serial, tare };
}

/** `POST /cylinders/register` for one new card (its own T.D only when it differs from the batch's). */
export function registerBodyOf(batch: Batch, card: NewCard) {
  const tareKg = parseTareKg(card.tare) ?? 0;
  const own = card.testDate && card.testDate !== batch.testDate ? { testDate: card.testDate } : {};
  return {
    makerId: batch.makerId,
    cylinderTypeId: batch.cylinderTypeId,
    testDate: batch.testDate,
    state: batch.state,
    cylinders: [{ serial: card.raw, tareKg, ...own, entryMethod: card.entryMethod }],
  };
}

/** `PATCH /cylinders/:id/stamps` for an old label: the batch's maker and T.D (or its own), the typed serial and T.W. */
export function stampsBodyOf(batch: Batch, card: OldLabelCard) {
  return {
    makerId: batch.makerId,
    serial: card.serialText.trim(),
    testDate: card.testDate ?? batch.testDate,
    tareKg: parseTareKg(card.tare) ?? 0,
  };
}

/** The strip's words, except `refused`, whose words are the error catalogue's. */
export function stripText(strip: Exclude<AddStrip, { kind: 'refused' }>, t: TFunction): string {
  switch (strip.kind) {
    case 'idle':
      return t('cylinders.scan.hint');
    case 'added':
      return t('cylinders.scan.added', { label: strip.label, size: strip.sizeLabel });
    case 'stampsAdded':
      return t('cylinders.scan.stampsAdded', { label: strip.label });
    case 'already':
      return t('cylinders.scan.already', { label: strip.label });
    case 'notSerial':
      return t('cylinders.scan.notSerial');
    case 'otherShop':
      return t('cylinders.scan.otherShop');
  }
}

/** A row of "Added now": "FAS 240225 · T.W 13.5 kg". */
export function addedRowText(row: Pick<AddedRow, 'label' | 'tareKg'>, t: TFunction): string {
  return row.tareKg === null ? row.label : t('cylinders.scan.row', { label: row.label, tare: formatTareKg(row.tareKg) });
}

// ---- The Fix sheet -------------------------------------------------------------------------------

/** The Fix sheet's form: the cylinder's own stamps, prefilled (cylinders.md §6.4). */
export interface FixValues {
  makerId: string | null;
  cylinderTypeId: string | null;
  testDate: string | null;
  serial: string;
  tare: string;
}

/** Prefilled from a row of "Added now" (the register answer). */
export function fixValuesOfRow(row: AddedRow): FixValues {
  return {
    makerId: row.makerId,
    cylinderTypeId: row.cylinderTypeId,
    testDate: row.testDate,
    serial: row.serial ?? '',
    tare: row.tareKg === null ? '' : row.tareKg.toFixed(1),
  };
}

/** Prefilled from the cylinder's history (the strip's Fix): its stamps and size. */
export function fixValuesOfHistory(history: CylinderHistoryDto): FixValues {
  const stamps = history.cylinder.stamps;
  return {
    makerId: stamps?.maker?.id ?? null,
    cylinderTypeId: history.cylinder.size.id,
    testDate: stamps?.testDate ?? null,
    serial: stamps?.serial ?? '',
    tare: stamps?.tareKg === null || stamps?.tareKg === undefined ? '' : stamps.tareKg.toFixed(1),
  };
}

export type FixField = 'maker' | 'size' | 'testDate' | 'serial' | 'tare';

/** What Save says under each block left wrong (all five stamps are required). */
export function fixProblems(values: FixValues): Partial<Record<FixField, FieldCode>> {
  const problems: Partial<Record<FixField, FieldCode>> = {};
  if (!values.makerId) problems.maker = 'REQUIRED';
  if (!values.cylinderTypeId) problems.size = 'REQUIRED';
  if (!values.testDate) problems.testDate = 'INVALID_TEST_DATE';
  if (!normalizeSerial(values.serial)) problems.serial = 'INVALID_SERIAL';
  if (parseTareKg(values.tare) === null) problems.tare = 'INVALID_TARE';
  return problems;
}

/** The PATCH body; the size only when it changed (the server keeps a moved cylinder's size). */
export function fixBodyOf(values: FixValues, sizeBefore: string | null) {
  return {
    makerId: values.makerId ?? '',
    serial: values.serial.trim(),
    testDate: values.testDate ?? '',
    tareKg: parseTareKg(values.tare) ?? 0,
    ...(values.cylinderTypeId && values.cylinderTypeId !== sizeBefore ? { cylinderTypeId: values.cylinderTypeId } : {}),
  };
}
