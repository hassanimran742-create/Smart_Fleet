import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { RegisterCylindersInput } from '@smartfleet/shared-validation';
import { ApiError } from '../../../api/errors';
import { findAll, findOne, runtime, textOf, type El } from '../../../test/miniReact';
import { resetAddForm } from '../addDraft';
import { AddCylindersPage, type AddCylindersPageProps } from '../AddCylindersPage';

/**
 * The b1208 review's fixes to the office's Add cylinders page (office website findings WEB-X1, WEB-1, WEB-X2, WEB-4,
 * WEB-5), through the page itself: the reviewer's probes (`zz-rv4-add-cylinders.probe.ts`) with their expectations
 * turned to the fixed behaviour. The page runs as a function under the hook runtime of `test/miniReact.ts`; its
 * child components are stand-ins whose props the test calls. The real form model, words and paste rules run.
 */

jest.mock('react', () => {
  const helper = jest.requireActual<typeof import('../../../test/miniReact')>('../../../test/miniReact');
  return helper.reactWithRuntime(jest.requireActual<Record<string, unknown>>('react'));
});
// The app's i18n reads `import.meta`; a real i18next with the same English resources stands in.
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());
jest.mock('react-i18next', () => ({
  useTranslation: (ns: string | string[]) => {
    const i18n = (jest.requireMock('../../../i18n') as { default: { t: (key: string, options?: object) => string } }).default;
    return { t: (key: string, options?: object) => i18n.t(key, { ns, ...(options ?? {}) }) };
  },
}));
jest.mock('@tanstack/react-router', () => ({ Link: function Link() { return null; } }));
jest.mock('lucide-react', () => ({ Plus: 'Plus', X: 'X' }));
jest.mock('../../../ui', () => {
  const { stub } = jest.requireActual<typeof import('../../../test/miniReact')>('../../../test/miniReact');
  const toast = { success: jest.fn(), error: jest.fn() };
  return {
    Button: stub('Button'),
    ErrorState: stub('ErrorState'),
    Field: stub('Field'),
    FilterChips: stub('FilterChips'),
    IconButton: stub('IconButton'),
    InlineAlert: stub('InlineAlert'),
    Select: stub('Select'),
    SkeletonText: stub('SkeletonText'),
    TextInput: stub('TextInput'),
    useToast: () => toast,
    __toast: toast,
  };
});
jest.mock('../pickers', () => {
  const { stub } = jest.requireActual<typeof import('../../../test/miniReact')>('../../../test/miniReact');
  return { DistributorPicker: stub('DistributorPicker'), TestMonthPicker: stub('TestMonthPicker') };
});
jest.mock('../../distributors/api', () => {
  const data = [
    { id: 'd1', businessName: 'Ahmed Gas', store: { id: 'st1', name: 'Ahmed Gas Store' } },
    { id: 'd2', businessName: 'Bilal Gas', store: { id: 'st2', name: 'Bilal Gas Store' } },
  ];
  return { useDistributors: () => ({ data, isPending: false, isError: false, isFetching: false }) };
});
jest.mock('../api', () => {
  const makers = [
    { id: 'm1', name: 'Fast Gas', shortName: 'FAS' },
    { id: 'm2', name: 'Fatima Gas', shortName: 'FAT' },
  ];
  const sizes = [
    { id: 's1', code: 'C11', name: '11.8 kg', weightKg: '11.80' },
    { id: 's2', code: 'C15', name: '15 kg', weightKg: '15.00' },
  ];
  const register = { isPending: false, mutate: jest.fn() };
  return {
    useCylinderMakers: () => ({ data: makers, isPending: false, isError: false, isFetching: false }),
    useCylinderSizes: () => ({ data: sizes, isPending: false, isError: false, isFetching: false }),
    useRegisterCylinders: () => register,
    __register: register,
  };
});

const ui = jest.requireMock('../../../ui') as {
  Button: unknown;
  FilterChips: unknown;
  IconButton: unknown;
  InlineAlert: unknown;
  Select: unknown;
  TextInput: unknown;
  __toast: { success: jest.Mock };
};
const pickers = jest.requireMock('../pickers') as { DistributorPicker: unknown; TestMonthPicker: unknown };
const register = (jest.requireMock('../api') as { __register: { mutate: jest.Mock } }).__register;

type Callbacks = { onSuccess: (result: unknown) => void; onError: (error: unknown) => void };

const props: AddCylindersPageProps = { onPrint: jest.fn(), onManageMakers: jest.fn() };
const view = (): unknown => runtime.render(AddCylindersPage as (p: AddCylindersPageProps) => unknown, props);

function prop<T>(el: El, name: string): T {
  return el.props[name] as T;
}
const serialInput = (tree: unknown, n: number) => findOne(tree, (el) => el.type === ui.TextInput && el.props['aria-label'] === `Serial of cylinder ${n}`);
const tareInput = (tree: unknown, n: number) => findOne(tree, (el) => el.type === ui.TextInput && el.props['aria-label'] === `Tare of cylinder ${n}`);
const mainButton = (tree: unknown) => findOne(tree, (el) => el.type === ui.Button && el.props.variant === 'primary');
const button = (tree: unknown, words: string) => findOne(tree, (el) => el.type === ui.Button && textOf(el) === words);
const redRows = (tree: unknown) => findAll(tree, (el) => el.type === 'p' && el.props.className === 'sf-cylinders__error').map(textOf);
const alertText = (tree: unknown) => findAll(tree, (el) => el.type === ui.InlineAlert && el.props.tone === 'danger' && el.props.live === true).map(textOf);
const rowKeys = (tree: unknown) => findAll(tree, (el) => el.type === 'li' && el.props.className === 'sf-cylinders__row').map((el) => el.key);
const selectBy = (tree: unknown, placeholder: string) => findOne(tree, (el) => el.type === ui.Select && el.props.placeholder === placeholder);

const pickDistributor = (id: string) => prop<(id: string) => void>(findOne(view(), (el) => el.type === pickers.DistributorPicker), 'onChange')(id);
const pickMaker = (id: string) => prop<(e: unknown) => void>(selectBy(view(), 'Pick the maker'), 'onChange')({ target: { value: id } });
const pickSize = (id: string) => prop<(e: unknown) => void>(selectBy(view(), 'Pick a size'), 'onChange')({ target: { value: id } });
const pickMonth = (month: string, year: string) =>
  prop<(v: unknown) => void>(findOne(view(), (el) => el.type === pickers.TestMonthPicker), 'onChange')({ month, year });
const pickState = (state: 'FULL' | 'EMPTY') => prop<(v: string) => void>(findOne(view(), (el) => el.type === ui.FilterChips), 'onChange')(state);

function pickBatch(distributorId = 'd1', makerId = 'm1'): void {
  pickDistributor(distributorId);
  pickMaker(makerId);
  pickSize('s1');
  pickMonth('12', '2025');
}

function typeRow(n: number, serial: string, tare: string): void {
  prop<(e: unknown) => void>(serialInput(view(), n), 'onChange')({ target: { value: serial } });
  prop<(e: unknown) => void>(tareInput(view(), n), 'onChange')({ target: { value: tare } });
}

function press(): void {
  prop<() => void>(mainButton(view()), 'onClick')();
}

function lastCallbacks(): Callbacks {
  const calls = register.mutate.mock.calls;
  return calls[calls.length - 1]![1] as Callbacks;
}

function lastBody(): RegisterCylindersInput {
  const calls = register.mutate.mock.calls;
  return calls[calls.length - 1]![0] as RegisterCylindersInput;
}

function conflict(items: Array<{ index: number; serial: string; mine: boolean }>): ApiError {
  return new ApiError(
    'CYLINDER_ALREADY_REGISTERED',
    409,
    {
      label: `FAS ${items[0]!.serial}`,
      items: items.map((entry) => ({ ...entry, label: `FAS ${entry.serial}`, needsStamps: false, ...(entry.mine ? { cylinderId: `c-${entry.serial}` } : {}) })),
    },
    null,
    null,
  );
}

const stamped = (id: string, serial: string, alreadyRegistered: boolean) => ({
  id,
  label: `FAS ${serial}`,
  cylinderTypeId: 's1',
  sizeLabel: '11.8 kg',
  state: 'FULL',
  stamps: { maker: null, serial, testDate: '2025-12', tareKg: 13.5 },
  alreadyRegistered,
});

/** A first batch of one cylinder, added; then "Add more". */
function firstBatchThenAddMore(): void {
  pickBatch();
  typeRow(1, '240225', '13.5');
  press();
  lastCallbacks().onSuccess({ items: [stamped('c1', '240225', false)] });
  prop<() => void>(button(view(), 'Add more'), 'onClick')();
}

beforeEach(() => {
  runtime.reset();
  resetAddForm();
  register.mutate.mockReset();
  ui.__toast.success.mockReset();
});

describe('RV-WEB-X1 Add cylinders: removing a red row removes its problem', () => {
  it('CYL-021 RV-WEB-X1 after the server marks row 2 "Already added", its X removes it and the next press sends the other rows', () => {
    pickBatch();
    typeRow(1, '240225', '13.5');
    typeRow(2, '240226', '13.6');
    typeRow(3, '240227', '13.7');
    press();
    expect(register.mutate).toHaveBeenCalledTimes(1);
    lastCallbacks().onError(conflict([{ index: 1, serial: '240226', mine: true }]));
    let tree = view();
    expect(redRows(tree)).toEqual(['Already added (FAS 240226)']);
    expect(alertText(tree)).toEqual(['Fix the red rows. Nothing was added.']);

    const removes = findAll(tree, (el) => el.type === ui.IconButton);
    expect(prop<string>(removes[1]!, 'label')).toBe('Remove cylinder 2');
    prop<() => void>(removes[1]!, 'onClick')();
    tree = view();
    expect(redRows(tree)).toEqual([]);
    expect(textOf(mainButton(tree).props.children)).toBe('Add 2 cylinders');

    press();
    tree = view();
    expect(register.mutate).toHaveBeenCalledTimes(2);
    expect(lastBody().cylinders.map((cylinder) => cylinder.serial)).toEqual(['240225', '240227']);
    expect(alertText(tree)).toEqual([]);
  });
});

describe('RV-WEB-1 Add cylinders: a batch change clears the server\'s red rows', () => {
  const changes: Array<[string, () => void]> = [
    ['the maker', () => pickMaker('m2')],
    ['the distributor', () => pickDistributor('d2')],
    ['the size', () => pickSize('s2')],
    ['the test month', () => pickMonth('11', '2025')],
    ['full or empty', () => pickState('EMPTY')],
  ];

  it.each(changes)('CYL-021 RV-WEB-1 after a 409, changing %s clears the red rows and the alert, and the next press sends', (_name, change) => {
    pickBatch('d1', 'm1');
    typeRow(1, '240225', '13.5');
    typeRow(2, '240226', '13.6');
    press();
    lastCallbacks().onError(
      conflict([
        { index: 0, serial: '240225', mine: false },
        { index: 1, serial: '240226', mine: false },
      ]),
    );
    expect(redRows(view())).toEqual(["Another distributor's cylinder", "Another distributor's cylinder"]);

    change();
    const tree = view();
    expect(redRows(tree)).toEqual([]);
    expect(alertText(tree)).toEqual([]);
    press();
    expect(register.mutate).toHaveBeenCalledTimes(2);
    expect(lastBody().cylinders).toHaveLength(2);
  });
});

describe('RV-WEB-X2 Add cylinders: after "Add more", rows never share an id', () => {
  it('CYL-021 RV-WEB-X2 "Add row" after a success and "Add more" makes a row of its own: typing the 6th cylinder leaves row 2 alone', () => {
    firstBatchThenAddMore();
    let tree = view();
    expect(rowKeys(tree)).toEqual(['6', '7', '8', '9', '10']);

    typeRow(1, '250001', '13.1');
    typeRow(2, '250002', '13.2');
    typeRow(3, '250003', '13.3');
    typeRow(4, '250004', '13.4');
    typeRow(5, '250005', '13.5');
    prop<() => void>(button(view(), 'Add row'), 'onClick')();
    tree = view();
    const keys = rowKeys(tree);
    expect(keys).toEqual(['6', '7', '8', '9', '10', '11']);
    expect(new Set(keys).size).toBe(keys.length);

    typeRow(6, '250006', '13.6');
    tree = view();
    expect(prop<string>(serialInput(tree, 2), 'value')).toBe('250002');
    expect(prop<string>(tareInput(tree, 2), 'value')).toBe('13.2');
    press();
    expect(redRows(view())).toEqual([]);
    expect(register.mutate).toHaveBeenCalledTimes(2);
    expect(lastBody().cylinders.map((cylinder) => [cylinder.serial, cylinder.tareKg])).toEqual([
      ['250001', 13.1],
      ['250002', 13.2],
      ['250003', 13.3],
      ['250004', 13.4],
      ['250005', 13.5],
      ['250006', 13.6],
    ]);
  });

  it('CYL-021 RV-WEB-X2 removing the 6th row removes only it', () => {
    firstBatchThenAddMore();
    for (let n = 1; n <= 5; n += 1) typeRow(n, `25000${n}`, '13.5');
    prop<() => void>(button(view(), 'Add row'), 'onClick')();
    typeRow(6, '250006', '13.6');
    const removes = findAll(view(), (el) => el.type === ui.IconButton);
    prop<() => void>(removes[5]!, 'onClick')();
    const tree = view();
    expect(textOf(mainButton(tree).props.children)).toBe('Add 5 cylinders');
    expect(prop<string>(serialInput(tree, 2), 'value')).toBe('250002');
  });

  it('CYL-021 RV-WEB-X2 (paste) after "Add more", a long paste adds rows of their own: fixing row 6 tare never changes row 2', () => {
    firstBatchThenAddMore();
    const lines = ['250001\t13.1', '250002\t13.2', '250003\t13.3', '250004\t13.4', '250005\t13.5', '250006\t1.36', '250007\t13.7'].join('\n');
    prop<(event: unknown) => void>(serialInput(view(), 1), 'onPaste')({ clipboardData: { getData: () => lines }, preventDefault: () => undefined });
    let tree = view();
    const keys = rowKeys(tree);
    expect(keys).toEqual(['6', '7', '8', '9', '10', '11', '12']);
    expect(new Set(keys).size).toBe(7);

    // The press flags the typo on row 6 only.
    press();
    tree = view();
    expect(register.mutate).toHaveBeenCalledTimes(1);
    expect(redRows(tree)).toEqual(['Type the tare, like 13.5.']);
    prop<(e: unknown) => void>(tareInput(view(), 6), 'onChange')({ target: { value: '13.6' } });
    tree = view();
    expect(prop<string>(tareInput(tree, 2), 'value')).toBe('13.2');
    expect(redRows(tree)).toEqual([]);
    press();
    expect(register.mutate).toHaveBeenCalledTimes(2);
    expect(lastBody().cylinders[1]).toEqual({ serial: '250002', tareKg: 13.2, entryMethod: 'TYPED' });
    expect(lastBody().cylinders[5]).toEqual({ serial: '250006', tareKg: 13.6, entryMethod: 'TYPED' });
  });
});

describe('RV-WEB-4 Add cylinders: the count is what was added', () => {
  it('CYL-021 RV-WEB-4 the toast and the result card count only the new rows, "· 2 were already there"', () => {
    pickBatch();
    typeRow(1, '240225', '13.5');
    typeRow(2, '240226', '13.6');
    typeRow(3, '240227', '13.7');
    press();
    lastCallbacks().onSuccess({ items: [stamped('c1', '240225', true), stamped('c2', '240226', true), stamped('c3', '240227', false)] });
    expect(ui.__toast.success).toHaveBeenCalledWith("1 cylinder added to Ahmed Gas's store · 2 were already there");
    const title = findOne(view(), (el) => el.type === 'h2' && el.props.id === 'cylinders-added');
    expect(textOf(title)).toBe('1 cylinder added · 2 were already there');
  });

  it('CYL-021 RV-WEB-4 every row already there (a press again after a lost answer) still reads "3 cylinders added"', () => {
    pickBatch();
    typeRow(1, '240225', '13.5');
    typeRow(2, '240226', '13.6');
    typeRow(3, '240227', '13.7');
    press();
    lastCallbacks().onSuccess({ items: [stamped('c1', '240225', true), stamped('c2', '240226', true), stamped('c3', '240227', true)] });
    expect(ui.__toast.success).toHaveBeenCalledWith("3 cylinders added to Ahmed Gas's store");
    expect(textOf(findOne(view(), (el) => el.type === 'h2' && el.props.id === 'cylinders-added'))).toBe('3 cylinders added');
  });
});

describe('RV-WEB-5 Add cylinders: leaving the tab keeps what was typed', () => {
  it('CYL-021 RV-WEB-5 "Manage makers" (or an old label\'s link) unmounts the page; coming back shows the batch and every row as left', () => {
    pickBatch();
    typeRow(1, '240225', '13.5');
    typeRow(2, '240226', '13.6');
    prop<() => void>(button(view(), 'Add row'), 'onClick')();
    typeRow(6, '240230', '14.0');
    prop<() => void>(button(view(), 'Manage makers'), 'onClick')();
    expect(props.onManageMakers).toHaveBeenCalled();

    // The hub shows Makers: the page unmounts. Back on Add cylinders, a new mount.
    runtime.reset();
    const tree = view();
    expect(prop<string>(selectBy(tree, 'Pick the maker'), 'value')).toBe('m1');
    expect(prop<string>(findOne(tree, (el) => el.type === pickers.DistributorPicker), 'value')).toBe('d1');
    expect([1, 2, 6].map((n) => [prop<string>(serialInput(tree, n), 'value'), prop<string>(tareInput(tree, n), 'value')])).toEqual([
      ['240225', '13.5'],
      ['240226', '13.6'],
      ['240230', '14.0'],
    ]);
    expect(textOf(mainButton(tree).props.children)).toBe('Add 3 cylinders');
  });
});
