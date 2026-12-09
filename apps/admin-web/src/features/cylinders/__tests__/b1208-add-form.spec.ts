import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { RegisterCylindersResult } from '@smartfleet/shared-types';
import { addFormSnapshot, dispatchAddForm, resetAddForm } from '../addDraft';
import {
  addedCounts,
  addedTitle,
  addedToast,
  addFormReducer,
  formProblems,
  initialAddForm,
  type AddFormAction,
  type AddFormState,
} from '../addForm';
import { conflictProblems, registerBody, rowProblemWords, testMonthOf } from '../paste';

// The app's i18n reads `import.meta`; the test stands in a real i18next with the same English resources (hoisted).
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());

/**
 * The b1208 review's fixes to the office's Add cylinders form (office website findings WEB-X2, WEB-1, WEB-X1, WEB-4,
 * WEB-5), on the form's own model: each test replays a reviewer's probe step by step and asserts the fixed
 * behaviour. The page itself is covered by `b1208-add-page.spec.ts`.
 */

const apply = (state: AddFormState, ...actions: AddFormAction[]): AddFormState => actions.reduce(addFormReducer, state);

const batch = (state: AddFormState, distributorId = 'd1', makerId = 'm1'): AddFormState =>
  apply(state, { type: 'batch', patch: { distributorId, makerId, sizeId: 's1', month: '12', year: '2025' } });

/** Types a serial and a tare into the row at `n` (1-based), by its id, as the page does. */
const typeRow = (state: AddFormState, n: number, serial: string, tare: string): AddFormState => {
  const id = state.rows[n - 1]!.id;
  return apply(state, { type: 'edit', id, patch: { serial } }, { type: 'edit', id, patch: { tare } });
};

const ids = (state: AddFormState): number[] => state.rows.map((row) => row.id);

const bodyOf = (state: AddFormState) =>
  registerBody(
    {
      distributorId: state.batch.distributorId,
      makerId: state.batch.makerId,
      cylinderTypeId: state.batch.sizeId,
      testDate: testMonthOf(state.batch.month, state.batch.year) as string,
      state: state.batch.state,
    },
    state.rows,
  );

function item(id: string, serial: string, alreadyRegistered: boolean): RegisterCylindersResult['items'][number] {
  return {
    id,
    label: `FAS ${serial}`,
    cylinderTypeId: 's1',
    sizeLabel: '11.8 kg',
    state: 'FULL',
    stamps: { maker: null, serial, testDate: '2025-12', tareKg: 13.5 },
    alreadyRegistered,
  } as RegisterCylindersResult['items'][number];
}

const added = (state: AddFormState, items: RegisterCylindersResult['items']): AddFormState =>
  apply(state, { type: 'added', added: { distributorId: state.batch.distributorId, distributor: 'Ahmed Gas', result: { items } } });

/** The 409 CYLINDER_ALREADY_REGISTERED of the rows at these body places, marked on the rows sent. */
function conflict(state: AddFormState, items: Array<{ index: number; serial: string; mine: boolean }>): AddFormState {
  const details = {
    label: `FAS ${items[0]!.serial}`,
    items: items.map((entry) => ({ ...entry, label: `FAS ${entry.serial}`, needsStamps: false })),
  };
  return apply(state, { type: 'serverProblems', problems: conflictProblems(state.rows, details), alert: 'Fix the red rows. Nothing was added.' });
}

describe('RV-WEB-X2 rows never share an id, also after "Add more"', () => {
  it('CYL-021 RV-WEB-X2 after a success and "Add more", ids from "Add row" and from a long paste are unique', () => {
    let form = typeRow(batch(initialAddForm()), 1, '240225', '13.5');
    form = added(form, [item('c1', '240225', false)]);
    form = apply(form, { type: 'again' });
    expect(form.added).toBeNull();
    expect(ids(form)).toEqual([6, 7, 8, 9, 10]);

    // "Add row" twice: new ids, never one of the rows on screen or of the first batch.
    const more = apply(form, { type: 'addRow' }, { type: 'addRow' });
    expect(ids(more)).toEqual([6, 7, 8, 9, 10, 11, 12]);
    expect(new Set(ids(more)).size).toBe(more.rows.length);

    // Seven lines pasted into row 1: the two extra rows get new ids too.
    const lines = ['250001\t13.1', '250002\t13.2', '250003\t13.3', '250004\t13.4', '250005\t13.5', '250006\t1.36', '250007\t13.7'].join('\n');
    const pasted = apply(form, { type: 'paste', index: 0, text: lines });
    expect(ids(pasted)).toEqual([6, 7, 8, 9, 10, 11, 12]);
    expect(new Set(ids(pasted)).size).toBe(7);
    // And a row added after the paste is new again.
    expect(ids(apply(pasted, { type: 'addRow' })).at(-1)).toBe(13);
  });

  it('CYL-021 RV-WEB-X2 a typed 6th cylinder of the second batch never overwrites row 2, and removing it removes only it', () => {
    let form = typeRow(batch(initialAddForm()), 1, '240225', '13.5');
    form = apply(added(form, [item('c1', '240225', false)]), { type: 'again' });
    for (const [n, serial, tare] of [
      [1, '250001', '13.1'],
      [2, '250002', '13.2'],
      [3, '250003', '13.3'],
      [4, '250004', '13.4'],
      [5, '250005', '13.5'],
    ] as const) {
      form = typeRow(form, n, serial, tare);
    }
    form = typeRow(apply(form, { type: 'addRow' }), 6, '250006', '13.6');
    expect(form.rows.map((row) => [row.serial, row.tare])).toEqual([
      ['250001', '13.1'],
      ['250002', '13.2'],
      ['250003', '13.3'],
      ['250004', '13.4'],
      ['250005', '13.5'],
      ['250006', '13.6'],
    ]);
    expect(formProblems(form).size).toBe(0);
    const removed = apply(form, { type: 'removeRow', id: form.rows[5]!.id });
    expect(removed.rows.map((row) => row.serial)).toEqual(['250001', '250002', '250003', '250004', '250005']);
  });

  it('CYL-021 RV-WEB-X2 fixing a pasted row 6 tare changes only row 6: the body keeps row 2 as stamped', () => {
    let form = typeRow(batch(initialAddForm()), 1, '240225', '13.5');
    form = apply(added(form, [item('c1', '240225', false)]), { type: 'again' });
    const lines = ['250001\t13.1', '250002\t13.2', '250003\t13.3', '250004\t13.4', '250005\t13.5', '250006\t1.36', '250007\t13.7'].join('\n');
    form = apply(form, { type: 'paste', index: 0, text: lines });

    // The typo shows on row 6 only.
    const problems = formProblems(form);
    expect([...problems.keys()]).toEqual([form.rows[5]!.id]);
    expect(rowProblemWords(problems.get(form.rows[5]!.id)!)).toBe('Type the tare, like 13.5.');

    form = apply(form, { type: 'edit', id: form.rows[5]!.id, patch: { tare: '13.6' } });
    expect(formProblems(form).size).toBe(0);
    expect(form.rows[1]).toMatchObject({ serial: '250002', tare: '13.2' });
    const body = bodyOf(form);
    expect(body.cylinders[1]).toEqual({ serial: '250002', tareKg: 13.2, entryMethod: 'TYPED' });
    expect(body.cylinders[5]).toEqual({ serial: '250006', tareKg: 13.6, entryMethod: 'TYPED' });
  });
});

describe('RV-WEB-1 a batch change clears the server\'s red rows', () => {
  it('CYL-021 RV-WEB-1 after a 409, changing the maker, the distributor, the size, the month or the state clears the red rows and the alert', () => {
    let form = typeRow(typeRow(batch(initialAddForm()), 1, '240225', '13.5'), 2, '240226', '13.6');
    form = apply(form, { type: 'press' });
    form = conflict(form, [
      { index: 0, serial: '240225', mine: false },
      { index: 1, serial: '240226', mine: false },
    ]);
    expect([...formProblems(form).values()].map(rowProblemWords)).toEqual(["Another distributor's cylinder", "Another distributor's cylinder"]);
    expect(form.alert).toBe('Fix the red rows. Nothing was added.');

    const changes: AddFormAction[] = [
      { type: 'batch', patch: { makerId: 'm2' } },
      { type: 'batch', patch: { distributorId: 'd2' } },
      { type: 'batch', patch: { sizeId: 's2' } },
      { type: 'batch', patch: { month: '11', year: '2025' } },
      { type: 'batch', patch: { state: 'EMPTY' } },
    ];
    for (const change of changes) {
      const after = apply(form, change);
      expect(after.serverProblems.size).toBe(0);
      expect(formProblems(after).size).toBe(0);
      expect(after.alert).toBeNull();
      // The typed rows stay.
      expect(after.rows.map((row) => row.serial).slice(0, 2)).toEqual(['240225', '240226']);
    }
  });

  it('CYL-021 RV-WEB-1 picking the same value again changes nothing: the red rows stay', () => {
    let form = typeRow(batch(initialAddForm()), 1, '240225', '13.5');
    form = conflict(form, [{ index: 0, serial: '240225', mine: false }]);
    const same = apply(form, { type: 'batch', patch: { makerId: 'm1' } }, { type: 'batch', patch: { state: 'FULL' } });
    expect(same).toBe(form);
    expect(formProblems(same).size).toBe(1);
  });
});

describe('RV-WEB-X1 a removed row takes its server problem with it', () => {
  it('CYL-021 RV-WEB-X1 removing the red row leaves no hidden problem: the next press can send the other rows', () => {
    let form = batch(initialAddForm());
    form = typeRow(typeRow(typeRow(form, 1, '240225', '13.5'), 2, '240226', '13.6'), 3, '240227', '13.7');
    form = apply(form, { type: 'press' });
    form = conflict(form, [{ index: 1, serial: '240226', mine: true }]);
    expect([...formProblems(form).values()].map(rowProblemWords)).toEqual(['Already added (FAS 240226)']);

    form = apply(form, { type: 'removeRow', id: form.rows[1]!.id });
    expect(form.serverProblems.size).toBe(0);
    expect(formProblems(form).size).toBe(0);
    expect(bodyOf(form).cylinders.map((cylinder) => cylinder.serial)).toEqual(['240225', '240227']);
  });

  it('CYL-021 RV-WEB-X1 a server problem of a row that is no longer in the table never counts', () => {
    const form = typeRow(batch(initialAddForm()), 1, '240225', '13.5');
    const stale = { ...form, serverProblems: new Map([[99, { kind: 'otherDistributor' as const }]]) };
    expect(formProblems(stale).size).toBe(0);
  });
});

describe('RV-WEB-4 "N cylinders added" counts only what was written', () => {
  it('CYL-021 RV-WEB-4 rows that were already there are counted apart: "1 cylinder added · 2 were already there"', () => {
    const result = { items: [item('c1', '240225', true), item('c2', '240226', true), item('c3', '240227', false)] };
    expect(addedCounts(result)).toEqual({ added: 1, already: 2 });
    expect(addedToast(result, 'Ahmed Gas')).toBe("1 cylinder added to Ahmed Gas's store · 2 were already there");
    expect(addedTitle(result)).toBe('1 cylinder added · 2 were already there');

    const one = { items: [item('c1', '240225', true), item('c2', '240226', false), item('c3', '240227', false)] };
    expect(addedTitle(one)).toBe('2 cylinders added · 1 was already there');
  });

  it('CYL-021 RV-WEB-4 every row already there (a press again after a lost answer) keeps "added"; none there reads as before', () => {
    const retry = { items: [item('c1', '240225', true), item('c2', '240226', true)] };
    expect(addedCounts(retry)).toEqual({ added: 2, already: 0 });
    expect(addedToast(retry, 'Ahmed Gas')).toBe("2 cylinders added to Ahmed Gas's store");
    expect(addedTitle(retry)).toBe('2 cylinders added');

    const fresh = { items: [item('c1', '240225', false), item('c2', '240226', false), item('c3', '240227', false)] };
    expect(addedToast(fresh, 'Ahmed Gas')).toBe("3 cylinders added to Ahmed Gas's store");
    expect(addedTitle(fresh)).toBe('3 cylinders added');
  });
});

describe('RV-WEB-5 the form is kept outside the page', () => {
  beforeEach(() => resetAddForm());

  it('CYL-021 RV-WEB-5 what was typed is still there for the next mount of the page; a sign-out starts a new form', () => {
    dispatchAddForm({ type: 'batch', patch: { distributorId: 'd1', makerId: 'm1' } });
    dispatchAddForm({ type: 'edit', id: 1, patch: { serial: '240225', tare: '13.5' } });
    dispatchAddForm({ type: 'addRow' });
    // "Manage makers" unmounts the page; the next mount reads the same form.
    const kept = addFormSnapshot();
    expect(kept.batch).toMatchObject({ distributorId: 'd1', makerId: 'm1' });
    expect(kept.rows[0]).toEqual({ id: 1, serial: '240225', tare: '13.5' });
    expect(kept.rows).toHaveLength(6);

    resetAddForm();
    expect(addFormSnapshot()).toEqual(initialAddForm());
  });
});
