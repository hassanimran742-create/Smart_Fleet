import type { RegisterCylindersResult } from '@smartfleet/shared-types';
import i18n from '../../i18n';
import { emptyRows, pasteRows, rowProblems, START_ROWS, type AddRow, type RowProblem } from './paste';

/**
 * The office's "Add cylinders" form as one state and the changes the page makes to it (b1208 change 8, cylinders
 * §8.1; CYL-011). No React or HTTP here (`__tests__/b1208-add-form.spec.ts`). No money.
 *
 * Review fixes (b1208 review, office website):
 * - RV-WEB-X2: every row gets an id no other row of this form ever had (`nextId` only goes up), also the rows of
 *   "Add more", "Add row" and a paste longer than the table, so editing or removing one row never touches another.
 * - RV-WEB-1: a change of the batch (distributor, maker, size, test month, full or empty) clears the server's red
 *   rows and the alert: they were the answer to the old batch.
 * - RV-WEB-X1: removing a row removes its server problem, and only rows still in the table can block the main
 *   button (`formProblems`).
 * - RV-WEB-5: the page keeps this state outside itself (`addDraft.ts`), so leaving the tab keeps what was typed.
 */

/** The batch every row shares, as picked. */
export interface AddBatchFields {
  distributorId: string;
  makerId: string;
  sizeId: string;
  /** "01"–"12", or "" while not picked. */
  month: string;
  /** "2025", or "" while not picked. */
  year: string;
  state: 'FULL' | 'EMPTY';
}

/** What the last registration added, for the result card and "Print stickers for these". */
export interface AddedBatch {
  distributorId: string;
  distributor: string;
  result: RegisterCylindersResult;
}

export interface AddFormState {
  batch: AddBatchFields;
  rows: readonly AddRow[];
  /** The id the next new row gets: higher than every id this form ever gave, so no two rows share one. */
  nextId: number;
  /** The server's refusals of the last press (409 or field errors), by row id. */
  serverProblems: ReadonlyMap<number, RowProblem>;
  /** The main button was pressed: missing fields and row problems show. */
  pressed: boolean;
  /** The line above the form ("Fix the red rows. Nothing was added.", "Not sent. Tap again."). */
  alert: string | null;
  /** Set after a registration: the page shows the result card instead of the form. */
  added: AddedBatch | null;
}

export type AddFormAction =
  /** The office changed the batch. */
  | { type: 'batch'; patch: Partial<AddBatchFields> }
  /** The office typed in a row's Serial or Tare. */
  | { type: 'edit'; id: number; patch: Partial<Pick<AddRow, 'serial' | 'tare'>> }
  /** Several cells pasted into the Serial of the row at `index`. */
  | { type: 'paste'; index: number; text: string }
  | { type: 'addRow' }
  | { type: 'removeRow'; id: number }
  /** The main button: the checks show, the old alert goes. */
  | { type: 'press' }
  | { type: 'alert'; alert: string | null }
  /** The server refused some rows: they turn red, with the alert. */
  | { type: 'serverProblems'; problems: ReadonlyMap<number, RowProblem>; alert: string }
  /** Registered: the result card, and the form starts again with the batch kept. */
  | { type: 'added'; added: AddedBatch }
  /** "Add more": back to the form. */
  | { type: 'again' }
  /** A new form (sign-out). */
  | { type: 'reset' };

const NO_PROBLEMS: ReadonlyMap<number, RowProblem> = new Map();

export function initialAddForm(): AddFormState {
  return {
    batch: { distributorId: '', makerId: '', sizeId: '', month: '', year: '', state: 'FULL' },
    rows: emptyRows(START_ROWS, 1),
    nextId: START_ROWS + 1,
    serverProblems: NO_PROBLEMS,
    pressed: false,
    alert: null,
    added: null,
  };
}

/** The server problems without the row `id` (the same map when it had none). */
function withoutProblem(problems: ReadonlyMap<number, RowProblem>, id: number): ReadonlyMap<number, RowProblem> {
  if (!problems.has(id)) return problems;
  const next = new Map(problems);
  next.delete(id);
  return next;
}

export function addFormReducer(state: AddFormState, action: AddFormAction): AddFormState {
  switch (action.type) {
    case 'batch': {
      const changed = (Object.keys(action.patch) as (keyof AddBatchFields)[]).some(
        (field) => action.patch[field] !== undefined && action.patch[field] !== state.batch[field],
      );
      if (!changed) return state;
      // RV-WEB-1: the red rows and the alert answered the old batch.
      return { ...state, batch: { ...state.batch, ...action.patch }, serverProblems: NO_PROBLEMS, alert: null };
    }
    case 'edit':
      return {
        ...state,
        rows: state.rows.map((row) => (row.id === action.id ? { ...row, ...action.patch } : row)),
        serverProblems: withoutProblem(state.serverProblems, action.id),
      };
    case 'paste': {
      // RV-WEB-X2: rows a paste adds at the end get ids no row ever had.
      let next = state.nextId;
      const rows = pasteRows(state.rows, action.index, action.text, () => next++);
      return { ...state, rows, nextId: next, serverProblems: NO_PROBLEMS };
    }
    case 'addRow':
      return { ...state, rows: [...state.rows, { id: state.nextId, serial: '', tare: '' }], nextId: state.nextId + 1 };
    case 'removeRow':
      // The table keeps one row at least (its X is off then).
      if (state.rows.length <= 1 || !state.rows.some((row) => row.id === action.id)) return state;
      return {
        ...state,
        rows: state.rows.filter((row) => row.id !== action.id),
        // RV-WEB-X1: a removed row's problem goes with it.
        serverProblems: withoutProblem(state.serverProblems, action.id),
      };
    case 'press':
      return { ...state, pressed: true, alert: null };
    case 'alert':
      return { ...state, alert: action.alert };
    case 'serverProblems':
      return { ...state, serverProblems: action.problems, alert: action.alert };
    case 'added':
      // RV-WEB-X2: the new empty rows take the next ids, and the counter moves past all of them.
      return {
        ...state,
        added: action.added,
        rows: emptyRows(START_ROWS, state.nextId),
        nextId: state.nextId + START_ROWS,
        serverProblems: NO_PROBLEMS,
        pressed: false,
        alert: null,
      };
    case 'again':
      return { ...state, added: null };
    case 'reset':
      return initialAddForm();
  }
}

/**
 * Every row problem the main button checks (keyed by row id): the rows' own (`rowProblems`), then the server's for
 * rows still in the table (RV-WEB-X1: a problem whose row is gone never blocks the button).
 */
export function formProblems(state: Pick<AddFormState, 'rows' | 'serverProblems'>): Map<number, RowProblem> {
  const merged = rowProblems(state.rows);
  const present = new Set(state.rows.map((row) => row.id));
  for (const [id, problem] of state.serverProblems) if (present.has(id) && !merged.has(id)) merged.set(id, problem);
  return merged;
}

/**
 * RV-WEB-4: how many cylinders a registration added, and how many were already there (`alreadyRegistered`: the same
 * stamps in this store, not written again). When every one was already there, the press repeated one whose answer
 * was lost (the first press added them): they all count as added.
 */
export function addedCounts(result: RegisterCylindersResult): { added: number; already: number } {
  const already = result.items.filter((item) => item.alreadyRegistered).length;
  if (already === result.items.length) return { added: result.items.length, already: 0 };
  return { added: result.items.length - already, already };
}

/** " · 3 were already there", the end of the toast and the result title; null when none was. */
function alreadyPart(already: number): string | null {
  return already > 0 ? i18n.t('cylinders:add.alreadyThere', { count: already }) : null;
}

/** RV-WEB-4: "7 cylinders added to Ahmed Gas's store · 3 were already there". */
export function addedToast(result: RegisterCylindersResult, distributor: string): string {
  const { added, already } = addedCounts(result);
  return [i18n.t('cylinders:add.toast', { count: added, distributor }), alreadyPart(already)].filter(Boolean).join(' · ');
}

/** RV-WEB-4: the result card's title, "7 cylinders added · 3 were already there". */
export function addedTitle(result: RegisterCylindersResult): string {
  const { added, already } = addedCounts(result);
  return [i18n.t('cylinders:add.result.title', { count: added }), alreadyPart(already)].filter(Boolean).join(' · ');
}
