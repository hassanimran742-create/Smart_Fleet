import { describe, expect, it, jest } from '@jest/globals';
import type { AdminCylinderRowDto, CylinderHistoryDto, CylinderStampsDto, IsoDate } from '@smartfleet/shared-types';
import { ApiError } from '../../../api/errors';
import { saveFailure } from '../failure';
import { historyLine, hasStamps, stampsNone, stampsRows } from '../history';
import {
  conflictProblems,
  countFilled,
  emptyRows,
  fieldProblems,
  isMultiPaste,
  parsePasted,
  pasteRows,
  registerBody,
  rowProblems,
  rowProblemWords,
  testMonthOf,
  type AddRow,
} from '../paste';
import { addedFrom, allState, stickerOf, stickersFor, stickersQuery, toggleAll, toggleOne } from '../stickers';

// The app's i18n reads `import.meta`; the test stands in a real i18next with the same English resources (hoisted).
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());

function rows(...cells: [string, string][]): AddRow[] {
  return cells.map(([serial, tare], index) => ({ id: index + 1, serial, tare }));
}

describe('CYL-011 the office adds a batch of cylinders: rows, a paste from Excel, row errors', () => {
  it('CYL-011 a paste from Excel fills the rows from the cell it lands in, adding rows when it is longer', () => {
    const text = '240225\t13.5\r\n240226\t13,6\n\n240227\t14\n';
    expect(parsePasted(text)).toEqual([
      { serial: '240225', tare: '13.5' },
      { serial: '240226', tare: '13,6' },
      { serial: '240227', tare: '14' },
    ]);
    expect(parsePasted('A1001,13.5')).toEqual([{ serial: 'A1001', tare: '13.5' }]);
    expect(isMultiPaste(text)).toBe(true);
    expect(isMultiPaste('240225')).toBe(false);
    let next = 10;
    const filled = pasteRows(emptyRows(2), 1, text, () => ++next);
    expect(filled.map((row) => [row.id, row.serial, row.tare])).toEqual([
      [1, '', ''],
      [2, '240225', '13.5'],
      [11, '240226', '13,6'],
      [12, '240227', '14'],
    ]);
    expect(countFilled(filled)).toBe(3);
  });

  it('CYL-011 each row is checked before anything is sent: a serial, a tare of one decimal, no serial twice', () => {
    const problems = rowProblems(rows(['240225', '13.5'], ['', '13'], ['http://x', '13'], ['240-225', '12'], ['999999', '13.55'], ['', '']));
    expect([...problems.entries()].map(([id, problem]) => [id, problem.kind])).toEqual([
      [2, 'serialMissing'],
      [3, 'serial'],
      [4, 'twice'],
      [5, 'tare'],
    ]);
    expect(rowProblemWords({ kind: 'tare' })).toBe('Type the tare, like 13.5.');
    expect(rowProblemWords({ kind: 'twice' })).toBe('This serial is in the list twice.');
  });

  it('CYL-011 the body: the batch, every filled row typed in, its tare a number', () => {
    const body = registerBody(
      { distributorId: 'd1', makerId: 'm1', cylinderTypeId: 't1', testDate: testMonthOf('12', '2025') as string, state: 'FULL' },
      rows(['240225', '13.5'], ['', ''], [' 240226 ', '13,6']),
    );
    expect(body).toEqual({
      distributorId: 'd1',
      makerId: 'm1',
      cylinderTypeId: 't1',
      testDate: '2025-12',
      state: 'FULL',
      cylinders: [
        { serial: '240225', tareKg: 13.5, entryMethod: 'TYPED' },
        { serial: '240226', tareKg: 13.6, entryMethod: 'TYPED' },
      ],
    });
    expect(testMonthOf('13', '2025')).toBeNull();
    expect(testMonthOf('', '2025')).toBeNull();
  });

  it('CYL-011 the server\'s refusals mark their rows: already added, another distributor\'s, an old label; field errors', () => {
    const table = rows(['240225', '13.5'], ['', ''], ['240226', '13'], ['AG-QR-1', '13']);
    const conflicts = conflictProblems(table, {
      label: 'FAS 240225',
      items: [
        { index: 0, serial: '240225', label: 'FAS 240225', mine: true, needsStamps: false, cylinderId: 'c1' },
        { index: 1, serial: '240226', label: 'FAS 240226', mine: false, needsStamps: false },
        { index: 2, serial: 'AG-QR-1', label: 'AG-C0042', mine: true, needsStamps: true, cylinderId: 'c2' },
      ],
    });
    expect([...conflicts.entries()].map(([id, problem]) => [id, rowProblemWords(problem)])).toEqual([
      [1, 'Already added (FAS 240225)'],
      [3, "Another distributor's cylinder"],
      [4, 'Old label AG-C0042: add its stamps on its page'],
    ]);
    const fields = fieldProblems(table, [
      { path: 'cylinders.1.serial', code: 'INVALID_SERIAL', message: '' },
      { path: 'cylinders.2.tareKg', code: 'INVALID_TARE', message: '' },
      { path: 'testDate', code: 'INVALID_TEST_DATE', message: '' },
    ]);
    expect([...fields.entries()].map(([id, problem]) => [id, problem.kind])).toEqual([
      [3, 'serial'],
      [4, 'tare'],
    ]);
  });

  it('CYL-011 a save that never reached the server reads "Not sent. Tap again."; a refusal reads its catalogue words', () => {
    expect(saveFailure(new ApiError('NETWORK_OFFLINE', null, {}, null, null))).toBe('Not sent. Tap again.');
    expect(saveFailure(new ApiError('NETWORK_TIMEOUT', null, {}, null, null))).toBe('Not sent. Tap again.');
    expect(saveFailure(new ApiError('CYLINDER_MAKER_ARCHIVED', 409, { name: 'Fast Gas' }, null, null))).toBe('Fast Gas is archived. Pick another maker.');
  });
});

function row(id: string, serial: string | null, label = `FAS ${serial}`): AdminCylinderRowDto {
  const stamps: CylinderStampsDto = { maker: { id: 'm1', name: 'Fast Gas', shortName: 'FAS' }, serial, testDate: '2025-12', tareKg: 13.5, needsStamps: false, oldLabel: null };
  return {
    id,
    label,
    cylinderTypeId: 't1',
    sizeLabel: '11.8 kg',
    state: 'FULL',
    stamps,
    holder: { type: 'STORE', label: 'Ahmed Gas Store' },
    addedAt: '2026-12-09T05:00:00.000Z',
    addedBy: null,
    typedIn: true,
    distributor: { id: 'd1', code: 'AG', businessName: 'Ahmed Gas' },
  };
}

describe('CYL-012 the office prints stickers: filters and the ticked rows; the QR holds the serial', () => {
  it('CYL-012 Added Today · Last 7 days · All, and "Typed in only" sends typed=true only while it is on', () => {
    const today = '2026-12-09' as IsoDate;
    expect(addedFrom('today', today)).toBe('2026-12-09');
    expect(addedFrom('week', today)).toBe('2026-12-03');
    expect(addedFrom('all', today)).toBeUndefined();
    expect(addedFrom('week', '2026-03-02' as IsoDate)).toBe('2026-02-24');
    expect(stickersQuery({ distributorId: 'd1', added: 'today', typedOnly: true }, today)).toEqual({
      distributorId: 'd1',
      addedFrom: '2026-12-09',
      typed: true,
      limit: 100,
    });
    expect(stickersQuery({ distributorId: 'd1', added: 'all', typedOnly: false }, today).typed).toBeUndefined();
  });

  it('CYL-012 ticking rows and "Select all"; the stickers follow the list\'s order', () => {
    const list = [row('a', '240225'), row('b', '240226'), row('c', '240227')];
    let picked = toggleOne(new Set(), 'c');
    picked = toggleOne(picked, 'a');
    expect(allState(list, picked)).toBe('some');
    expect(stickersFor(list, picked).map((sticker) => sticker.id)).toEqual(['a', 'c']);
    picked = toggleAll(list, picked);
    expect(allState(list, picked)).toBe('all');
    expect(allState(list, toggleAll(list, picked))).toBe('none');
    expect(toggleOne(picked, 'a').has('a')).toBe(false);
  });

  it('CYL-012 a sticker: the QR is the stamped serial, the label in bold, the size and the distributor', () => {
    expect(stickerOf(row('a', '240225'))).toEqual({ id: 'a', qr: '240225', label: 'FAS 240225', size: '11.8 kg', distributor: 'Ahmed Gas' });
    expect(stickerOf(row('b', null, 'AG-C0042'))).toBeNull();
  });
});

type HistoryEvent = CylinderHistoryDto['events'][number];

function event(over: Partial<HistoryEvent>): HistoryEvent {
  return {
    at: '2026-12-09T10:00:00.000Z',
    action: 'DELIVERED',
    from: 'LEA-101',
    to: 'Sana',
    actor: { name: 'Kashif', role: 'DRIVER' },
    order: { shortCode: 'AG-0142' },
    refill: null,
    source: 'SCAN',
    returnState: null,
    reason: null,
    ...over,
  };
}

describe('HLD-027 Find cylinder reads an undone hand-over as one move, with how it was read', () => {
  it('HLD-027 "Delivery to Sana undone · back on LEA-101 · AG-0142", and " · typed in" for a typed number', () => {
    const undo = event({ action: 'HANDOVER_UNDONE', from: 'Sana', to: 'LEA-101' });
    expect(historyLine(undo, [])).toBe('Delivery to Sana undone · back on LEA-101 · AG-0142');
    expect(historyLine({ ...undo, source: 'TYPED' }, [])).toBe('Delivery to Sana undone · back on LEA-101 · AG-0142 · typed in');
    expect(historyLine({ ...undo, order: null }, [])).toBe('Delivery to Sana undone · back on LEA-101');
    expect(historyLine(event({}), [])).toBe('Delivered to Sana · AG-0142');
  });

  it('HLD-027 the Stamps section: maker, S.NO, T.D and T.W; an old cylinder has none yet', () => {
    const stamps: CylinderStampsDto = { maker: { id: 'm1', name: 'Fast Gas', shortName: 'FAS' }, serial: '240225', testDate: '2025-12', tareKg: 13.5, needsStamps: false, oldLabel: null };
    expect(stampsRows(stamps).map((item) => [item.label, item.value])).toEqual([
      ['Maker', 'Fast Gas (FAS)'],
      ['Serial (S.NO)', '240225'],
      ['Test date (T.D)', '12.25'],
      ['Tare weight (T.W)', '13.5 kg'],
    ]);
    expect(hasStamps(stamps)).toBe(true);
    const old: CylinderStampsDto = { maker: null, serial: null, testDate: null, tareKg: null, needsStamps: true, oldLabel: 'AG-C0042' };
    expect(stampsRows(old)).toEqual([]);
    expect(stampsNone(old, 'AG-C0042')).toBe('No stamps yet · Old label AG-C0042');
    expect(hasStamps(old)).toBe(false);
    expect(stampsNone(undefined, 'AG-C0042')).toBeNull();
  });
});
