/**
 * [Inc 3] The day-end module's pure parts (API_CONTRACT §10.2), without a database: the upload's ZIP check
 * (signature, real unzipped size, lying headers), the workbook written and read back, and the row rules in
 * their contract order. The DAY cases themselves run end to end in the e2e suites of this folder.
 * b1208 (change 8): sheet format 2: the "Cylinder" column holds the label, every cylinder is listed, and there
 * is no Extra cylinders sheet.
 */
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { deflateRawSync } from 'zlib';
import {
  DAY_END_ROW_ERROR_EN,
  DAY_SHEET_ABOUT_KEYS,
  DAY_SHEET_CYLINDER_HEADERS,
  DAY_SHEET_EXTRA_HEADERS,
  DAY_SHEET_FORMAT,
  DAY_SHEET_LIMITS,
} from '@smartfleet/shared-types';
import type { DayClose } from '@prisma/client';
import {
  isRightAfterReopen,
  isRightAfterSendBack,
  latestOfficeNote,
  officeActionsOf,
  shopActionsOf,
  shopOfficeNote,
  stageOf,
} from '../../../src/modules/day-end/day-end-core';
import { applyRowRules, type DistributorCylinder } from '../../../src/modules/day-end/day-end-rows';
import { buildDaySheetWorkbook, cellText, loadDayWorkbook, readAbout, readUploadedRows, type UploadedDaySheet } from '../../../src/modules/day-end/day-end-workbook';
import { hasZipSignature, inspectZip } from '../../../src/modules/day-end/day-end-zip';

const LIMIT = { maxUnzippedBytes: DAY_SHEET_LIMITS.maxUnzippedBytes };

const ABOUT = {
  format: DAY_SHEET_FORMAT,
  distributorId: '11111111-1111-4111-8111-111111111111',
  distributorCode: 'AG',
  businessDate: '2026-10-21',
  sheetFileId: '22222222-2222-4222-8222-222222222222',
};

function cylinder(shortNo: number, over: Partial<DistributorCylinder> = {}): DistributorCylinder {
  return {
    id: `c-${shortNo}`,
    shortNo,
    makerShortName: null,
    serialNorm: null,
    label: `AG-C${String(shortNo).padStart(4, '0')}`,
    cylinderTypeId: 't-11',
    state: 'FULL',
    custodyType: 'STORE',
    custodyId: 'store-1',
    lastEventId: `e-${shortNo}`,
    lastEventAt: new Date('2026-10-21T10:00:00Z'),
    ...over,
  };
}

/** b1208: a cylinder registered by maker + serial (no old number). */
function stamped(maker: string, serial: string): DistributorCylinder {
  return cylinder(0, { id: `c-${maker}-${serial}`, shortNo: null, makerShortName: maker, serialNorm: serial, label: `${maker} ${serial}` });
}

const STOCK: DistributorCylinder[] = [
  cylinder(1),
  cylinder(2),
  cylinder(3, { custodyType: 'VEHICLE', custodyId: 'van-1' }),
  cylinder(4, { custodyType: 'CLIENT', custodyId: 'client-1' }),
  cylinder(5, { state: 'LOST' }),
  cylinder(6, { state: 'FAULTY' }),
  cylinder(42),
  stamped('ALP', '240225'),
  stamped('BET', '240225'),
  stamped('ALP', '240226'),
  // An old cylinder that got its stamps: its label is the maker's, its old number still names it.
  cylinder(7, { makerShortName: 'FAS', serialNorm: '777001', label: 'FAS 777001' }),
];

/** Every maker's short name: FAS, ALP and BET have cylinders here; GAS has none. */
const MAKERS = new Set(['ALP', 'BET', 'FAS', 'GAS']);

function rules(sheet: Partial<UploadedDaySheet>) {
  return applyRowRules({ distributorCode: 'AG', cylinders: STOCK, makerShortNames: MAKERS, sheet: { cylinders: sheet.cylinders ?? [], extra: sheet.extra ?? [] } });
}

function row(n: number, number: string, where = '', state = '', why = '') {
  return { row: n, number, where, state, why };
}

/** A ZIP of one entry, written by hand so its headers can lie. */
function zipOf(name: string, content: Buffer, opts: { method?: 0 | 8; declaredSize?: number } = {}): Buffer {
  const method = opts.method ?? 8;
  const data = method === 8 ? deflateRawSync(content) : content;
  const declared = opts.declaredSize ?? content.length;
  const nameBytes = Buffer.from(name, 'utf8');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(declared, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(declared, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt32LE(0, 42);
  const localPart = Buffer.concat([local, nameBytes, data]);
  const centralPart = Buffer.concat([central, nameBytes]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralPart.length, 12);
  end.writeUInt32LE(localPart.length, 16);
  return Buffer.concat([localPart, centralPart, end]);
}

describe('day-end upload: the ZIP check (API_CONTRACT §10.2 check 3)', () => {
  it('accepts a real workbook and reports its unzipped size', async () => {
    const sheet = await buildDaySheetWorkbook({ about: ABOUT, rows: [], createdAt: new Date() });
    expect(hasZipSignature(sheet)).toBe(true);
    const check = inspectZip(sheet, LIMIT);
    expect(check.ok).toBe(true);
    if (check.ok) expect(check.unzippedBytes).toBeGreaterThan(sheet.length);
  });

  it('refuses bytes that are not a ZIP: a PDF, an empty file, a lone signature', () => {
    for (const bytes of [Buffer.from('%PDF-1.4\n%%EOF'), Buffer.alloc(0), Buffer.from('PK\u0003\u0004')]) {
      expect(inspectZip(bytes, LIMIT).ok).toBe(false);
    }
    expect(hasZipSignature(Buffer.from('%PDF'))).toBe(false);
  });

  it('refuses an archive that inflates past 20 MB, even when its headers say it is small', async () => {
    const bomb = Buffer.alloc(DAY_SHEET_LIMITS.maxUnzippedBytes + 1, 0);
    const honest = zipOf('xl/padding.bin', bomb);
    expect(honest.length).toBeLessThan(100_000);
    expect(inspectZip(honest, LIMIT)).toEqual({ ok: false, why: 'declared unzipped size over the limit' });
    const lying = zipOf('xl/padding.bin', bomb, { declaredSize: 1_000 });
    expect(inspectZip(lying, LIMIT)).toEqual({ ok: false, why: 'entry does not inflate within the limit' });
    // Exactly at the limit is fine.
    expect(inspectZip(zipOf('xl/padding.bin', Buffer.alloc(DAY_SHEET_LIMITS.maxUnzippedBytes, 0)), LIMIT).ok).toBe(true);
    // The same through JSZip: many small entries adding up.
    const zip = new JSZip();
    for (let i = 0; i < 3; i++) zip.file(`xl/part${i}.bin`, Buffer.alloc(8 * 1024 * 1024, 0));
    const many = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    expect(inspectZip(many, LIMIT).ok).toBe(false);
    // [Inc 2/3 UI gate] Deflating about 80 MB of zeros takes 4–5 s on an idle laptop, at jest's 5 s default:
    // a loaded machine (the DB suites running beside it) timed it out, so it gets its own limit.
  }, 30_000);

  it('refuses a stored entry whose two sizes differ, an unknown method and encrypted entries', () => {
    expect(inspectZip(zipOf('a.xml', Buffer.from('<a/>'), { method: 0, declaredSize: 99 }), LIMIT).ok).toBe(false);
    const odd = zipOf('a.xml', Buffer.from('<a/>'));
    const method = Buffer.from(odd);
    // Central directory starts after the local part; set its method to 12 (bzip2) in both headers.
    method.writeUInt16LE(12, 8);
    const centralAt = method.readUInt32LE(method.length - 22 + 16);
    method.writeUInt16LE(12, centralAt + 10);
    expect(inspectZip(method, LIMIT).ok).toBe(false);
    const encrypted = Buffer.from(odd);
    encrypted.writeUInt16LE(1, encrypted.readUInt32LE(encrypted.length - 22 + 16) + 8);
    expect(inspectZip(encrypted, LIMIT)).toEqual({ ok: false, why: 'encrypted entry' });
  });
});

describe('day-end sheet: the workbook written and read back', () => {
  it('DAY-028 has the format-2 layout: Cylinders (the label first) and the very hidden About, no Extra cylinders sheet', async () => {
    const bytes = await buildDaySheetWorkbook({
      about: ABOUT,
      rows: [
        { cylinder: 'AG-C0001', size: '11.8 kg', appWhere: 'In my store', appState: 'Full' },
        { cylinder: 'AG-C0035', size: '45.4 kg', appWhere: 'Missing', appState: '' },
        { cylinder: 'ALP 240225', size: '11.8 kg', appWhere: 'In my store', appState: 'Full' },
      ],
      createdAt: new Date('2026-10-21T15:00:00Z'),
    });
    const book = await loadDayWorkbook(bytes, { maxRows: DAY_SHEET_LIMITS.maxRowsPerSheet });
    expect(book).not.toBeNull();
    const workbook = book as ExcelJS.Workbook;
    expect(workbook.worksheets.map((sheet) => [sheet.name, sheet.state])).toEqual([
      ['Cylinders', 'visible'],
      ['About', 'veryHidden'],
    ]);
    const sheet = workbook.getWorksheet('Cylinders') as ExcelJS.Worksheet;
    const header = sheet.getRow(1);
    expect(DAY_SHEET_CYLINDER_HEADERS.map((_, i) => cellText(header.getCell(i + 1).value))).toEqual([...DAY_SHEET_CYLINDER_HEADERS]);
    expect(cellText(header.getCell(1).value)).toBe('Cylinder');
    expect(sheet.getColumn(1).width).toBe(20);
    expect(readAbout(workbook)).toEqual(ABOUT);
    expect(readAbout(workbook)?.format).toBe('smart-fleet-day-end/2');
    expect(Object.keys(readAbout(workbook) ?? {})).toEqual([...DAY_SHEET_ABOUT_KEYS]);
    const rows = readUploadedRows(workbook);
    expect(rows).toEqual({
      cylinders: [
        { row: 2, number: 'AG-C0001', where: '', state: '', why: '' },
        { row: 3, number: 'AG-C0035', where: '', state: '', why: '' },
        { row: 4, number: 'ALP 240225', where: '', state: '', why: '' },
      ],
      extra: [],
    });
    // The "Your count" cells offer their words, without forcing them.
    const validations = (workbook.getWorksheet('Cylinders') as unknown as { dataValidations: { model: Record<string, { formulae: string[] }> } }).dataValidations.model;
    expect(JSON.stringify(validations)).toContain("In my store,On driver's van,With customer,Missing");
  });

  it('refuses a sheet with more than 20,000 rows, and reads headers loosely but completely', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Cylinders');
    sheet.addRow([...DAY_SHEET_CYLINDER_HEADERS]);
    // 20,000 rows in all (the header included) is the most a sheet may have.
    sheet.getCell(`A${DAY_SHEET_LIMITS.maxRowsPerSheet}`).value = 'AG-C0001';
    const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
    expect(await loadDayWorkbook(bytes, { maxRows: DAY_SHEET_LIMITS.maxRowsPerSheet })).not.toBeNull();
    sheet.getCell(`A${DAY_SHEET_LIMITS.maxRowsPerSheet + 1}`).value = 'AG-C0002';
    const tooMany = Buffer.from(await workbook.xlsx.writeBuffer());
    expect(await loadDayWorkbook(tooMany, { maxRows: DAY_SHEET_LIMITS.maxRowsPerSheet })).toBeNull();
    expect(await loadDayWorkbook(Buffer.from('not a workbook'), { maxRows: 10 })).toBeNull();

    // Header case and spaces don't matter; a missing sheet or a changed word does. b1208 (format 2): an Extra
    // cylinders sheet left in a file is ignored, whatever it holds.
    const loose = new ExcelJS.Workbook();
    loose.addWorksheet(' cylinders ').addRow(DAY_SHEET_CYLINDER_HEADERS.map((header) => `  ${header.toUpperCase()} `));
    const extra = loose.addWorksheet('Extra Cylinders');
    extra.addRow([...DAY_SHEET_EXTRA_HEADERS]);
    extra.addRow(['AG-C0099', '11.8 kg', 'Empty']);
    expect(readUploadedRows(loose)).toEqual({ cylinders: [], extra: [] });
    extra.getCell('B1').value = 'Weight';
    expect(readUploadedRows(loose)).toEqual({ cylinders: [], extra: [] });
    // The format-1 header "Cylinder number" is a changed header now.
    (loose.getWorksheet(' cylinders ') as ExcelJS.Worksheet).getCell('A1').value = 'Cylinder number';
    expect(readUploadedRows(loose)).toBeNull();
    const noCylinders = new ExcelJS.Workbook();
    noCylinders.addWorksheet('Extra cylinders').addRow([...DAY_SHEET_EXTRA_HEADERS]);
    expect(readUploadedRows(noCylinders)).toBeNull();
  });

  it('reads cells as people see them: numbers, rich text, formulas and links', () => {
    expect(cellText(42)).toBe('42');
    expect(cellText(11.8)).toBe('11.8');
    expect(cellText({ richText: [{ text: 'In my ' }, { text: 'store' }] })).toBe('In my store');
    expect(cellText({ formula: 'A1', result: 'Full' } as ExcelJS.CellFormulaValue)).toBe('Full');
    expect(cellText({ text: 'AG-C0042', hyperlink: 'https://example.com' })).toBe('AG-C0042');
    expect(cellText({ error: '#N/A' } as ExcelJS.CellErrorValue)).toBe('');
    expect(cellText(null)).toBe('');
  });
});

describe('day-end upload: the row rules (API_CONTRACT §10.2, G09-04, G09-05)', () => {
  it('reads every typed form of a number and the "Your count" words loosely', () => {
    const result = rules({
      cylinders: [
        row(2, '1', 'in my STORE', 'part filled', 'Gas used at the shop'),
        row(3, '0002', '  On driver’s van ', '', 'Kashif has it'),
        row(4, 'c0042', 'Missing', 'Full', 'Not found'),
        row(5, 'ag-C0006', 'In my store', 'Partfilled', 'Repaired'),
      ],
    });
    expect(result.errors).toEqual([]);
    expect(result.counts.get('c-1')).toEqual({ row: 2, reportedPlace: 'STORE', reportedState: 'PART_FILLED', note: 'Gas used at the shop' });
    expect(result.counts.get('c-2')).toEqual({ row: 3, reportedPlace: 'VAN', reportedState: null, note: 'Kashif has it' });
    expect(result.counts.get('c-42')).toEqual({ row: 4, reportedPlace: 'NOT_FOUND', reportedState: 'FULL', note: 'Not found' });
    expect(result.counts.get('c-6')).toEqual({ row: 5, reportedPlace: 'STORE', reportedState: 'PART_FILLED', note: 'Repaired' });
  });

  it('checks a Cylinders row in the contract order and gives each row its first broken rule', () => {
    const result = rules({
      cylinders: [
        row(2, 'AG-0001', 'Shop', 'Half'), // order-style number: NUMBER_INVALID first
        row(3, 'BG-C0001', 'Shop'), // another shop's code, decided from the code alone
        row(4, 'ZZ-C0007'), // a code no shop has is still another shop's
        row(5, 'AG-C0099', 'In my store'), // not one of the caller's cylinders
        row(6, 'AG-C0001', 'Shop', 'Half'),
        row(7, '1', 'In my store', 'Empty', 'Used'), // listed twice
        row(8, 'AG-C0002', 'In my store', 'Half'),
        row(9, 'AG-C0042', 'In my store', 'Empty', '  a\n '), // too short a reason after cleaning
        row(10, 'AG-C0005', 'In my store', '', 'Found it'), // LOST reported in the store needs a state
        row(11, '', 'In my store', 'Empty', 'Used at the shop'),
      ],
    });
    expect(result.errors.map((error) => [error.sheet, error.row, error.code])).toEqual([
      ['CYLINDERS', 2, 'NUMBER_INVALID'],
      ['CYLINDERS', 3, 'OTHER_SHOP_NUMBER'],
      ['CYLINDERS', 4, 'OTHER_SHOP_NUMBER'],
      ['CYLINDERS', 5, 'NOT_ON_LIST'],
      ['CYLINDERS', 6, 'PLACE_UNKNOWN'],
      ['CYLINDERS', 7, 'DUPLICATE_NUMBER'],
      ['CYLINDERS', 8, 'STATE_UNKNOWN'],
      ['CYLINDERS', 9, 'REASON_REQUIRED'],
      ['CYLINDERS', 10, 'STATE_UNKNOWN'],
      ['CYLINDERS', 11, 'NUMBER_INVALID'],
    ]);
    for (const error of result.errors) expect(error.message).toBe(DAY_END_ROW_ERROR_EN[error.code]);
  });

  it('needs no reason on a matching row and ignores one given there', () => {
    const result = rules({
      cylinders: [
        row(2, 'AG-C0001', 'In my store', 'Full', 'All fine'),
        row(3, 'AG-C0003', "On driver's van", '', ''),
        row(4, 'AG-C0004', 'With customer', 'Full', ''),
        row(5, 'AG-C0005', 'Missing', '', ''),
        row(6, 'AG-C0006', '', 'Damaged', ''),
      ],
    });
    expect(result.errors).toEqual([]);
    for (const id of ['c-1', 'c-3', 'c-4', 'c-5', 'c-6']) expect(result.counts.get(id)?.note).toBeNull();
  });

  it('DAY-028 reads a Cylinder cell as the label, an old number or a serial; a changed cell or a cylinder not listed is refused', () => {
    const result = rules({
      cylinders: [
        row(2, 'ALP 240225', 'In my store', 'Empty', 'Gas used at the shop'), // the label, as the sheet writes it
        row(3, ' bet   240225 ', 'Missing', '', 'Not found'), // case and spaces don't matter
        row(4, 'ALP-240226'), // a maker + serial reading
        row(5, 'FAS 777001', 'In my store', 'Damaged', 'Valve leaks'), // an old cylinder's new label
        row(6, 'AG-C0007'), // the same cylinder by its old number: read once
        row(7, '240225'), // a bare serial of two makers' cylinders: can't tell which
        row(8, '999999'), // a bare serial of none: the cell was changed
        row(9, 'XYZ 777'), // not a maker: only a serial, of none
        row(10, 'GAS 123456'), // a maker's label that isn't on the list
        row(11, 'ALP 240227'), // ALP's, but not on the list
        row(12, 'BG-C0001'), // another shop's old number
        row(13, 'AG-C0099'), // an old number not on the list
      ],
    });
    expect(result.errors.map((error) => [error.row, error.code])).toEqual([
      [6, 'DUPLICATE_NUMBER'],
      [7, 'NUMBER_INVALID'],
      [8, 'NUMBER_INVALID'],
      [9, 'NUMBER_INVALID'],
      [10, 'NOT_ON_LIST'],
      [11, 'NOT_ON_LIST'],
      [12, 'OTHER_SHOP_NUMBER'],
      [13, 'NOT_ON_LIST'],
    ]);
    for (const error of result.errors) expect(error).toMatchObject({ sheet: 'CYLINDERS', message: DAY_END_ROW_ERROR_EN[error.code] });
    expect(result.counts.get('c-ALP-240225')).toEqual({ row: 2, reportedPlace: 'STORE', reportedState: 'EMPTY', note: 'Gas used at the shop' });
    expect(result.counts.get('c-BET-240225')).toEqual({ row: 3, reportedPlace: 'NOT_FOUND', reportedState: null, note: 'Not found' });
    expect(result.counts.get('c-ALP-240226')).toEqual({ row: 4, reportedPlace: null, reportedState: null, note: null });
    expect(result.counts.get('c-7')).toEqual({ row: 5, reportedPlace: 'STORE', reportedState: 'FAULTY', note: 'Valve leaks' });
    // One serial of one cylinder names it; an old short number still names its old cylinder.
    const single = rules({ cylinders: [row(2, '240226'), row(3, 'C0007'), row(4, '42')] });
    expect(single.errors).toEqual([]);
    expect([...single.counts.keys()]).toEqual(['c-ALP-240226', 'c-7', 'c-42']);
  });

  it('DAY-028 has no Extra cylinders rules: the rows are read top to bottom', () => {
    const result = rules({ cylinders: [row(4, 'AG-C0099'), row(9, 'x')] });
    expect(result.errors.map((error) => `${error.sheet}:${error.row}:${error.code}`)).toEqual(['CYLINDERS:4:NOT_ON_LIST', 'CYLINDERS:9:NUMBER_INVALID']);
    expect(Object.keys(result)).toEqual(['errors', 'counts']);
  });
});

describe('day-end days: stage, buttons, the office note and the repeat windows (API_CONTRACT §1.4, §10.2)', () => {
  const t = (minute: number) => new Date(Date.UTC(2026, 9, 21, 15, minute));
  function day(over: Partial<DayClose>): DayClose {
    return {
      id: 'd',
      distributorId: 'x',
      businessDate: new Date('2026-10-21T00:00:00Z'),
      status: 'OPEN',
      sheetSnapshotAt: t(0),
      sheetFileId: 'sheet',
      uploadFileId: null,
      uploadVersion: 0,
      uploadedAt: null,
      uploadedByUserId: null,
      submittedAt: null,
      approvedAt: null,
      approvedByUserId: null,
      sentBackReason: null,
      sentBackAt: null,
      reopenReason: null,
      reopenedAt: null,
      lockedAt: null,
      totals: null,
      createdAt: t(0),
      updatedAt: t(0),
      ...over,
    };
  }

  it('gives the shop DOWNLOAD with no row, UPLOAD once a sheet is made, SUBMIT when READY, nothing once sent', () => {
    expect(shopActionsOf(null)).toEqual(['DOWNLOAD']);
    expect(stageOf(null)).toBe('NOT_STARTED');
    expect(shopActionsOf(day({ sheetFileId: null, sheetSnapshotAt: null }))).toEqual(['DOWNLOAD']);
    expect(shopActionsOf(day({}))).toEqual(['DOWNLOAD', 'UPLOAD']);
    const ready = day({ uploadVersion: 1, uploadedAt: t(5) });
    expect(stageOf(ready)).toBe('READY');
    expect(shopActionsOf(ready)).toEqual(['DOWNLOAD', 'UPLOAD', 'SUBMIT']);
    // A newer sheet than the upload: upload again before sending.
    expect(stageOf(day({ uploadVersion: 1, uploadedAt: t(5), sheetSnapshotAt: t(6) }))).toBe('NOT_STARTED');
    expect(shopActionsOf(day({ status: 'SUBMITTED', uploadVersion: 1, uploadedAt: t(5) }))).toEqual([]);
    expect(shopActionsOf(day({ status: 'APPROVED', uploadVersion: 1, uploadedAt: t(5), lockedAt: t(9) }))).toEqual([]);
    expect(officeActionsOf(day({ status: 'SUBMITTED' }))).toEqual(['APPROVE', 'SEND_BACK']);
    expect(officeActionsOf(day({ status: 'APPROVED' }))).toEqual(['REOPEN']);
    expect(officeActionsOf(day({}))).toEqual([]);
  });

  it('shows the later office note while SENT_BACK, and keeps the repeat window until the next upload', () => {
    const sentBack = day({ uploadVersion: 2, uploadedAt: t(5), sentBackAt: t(7), sentBackReason: 'Recheck AG-C0012' });
    expect(stageOf(sentBack)).toBe('SENT_BACK');
    expect(shopOfficeNote(sentBack)).toEqual({ kind: 'SENT_BACK', text: 'Recheck AG-C0012', at: t(7).toISOString() });
    expect(isRightAfterSendBack(sentBack)).toBe(true);
    expect(isRightAfterReopen(sentBack)).toBe(false);
    const reuploaded = { ...sentBack, uploadVersion: 3, uploadedAt: t(8), sheetSnapshotAt: t(7) };
    expect(stageOf(reuploaded)).toBe('READY');
    expect(shopOfficeNote(reuploaded)).toBeNull();
    expect(latestOfficeNote(reuploaded)).toMatchObject({ kind: 'SENT_BACK' });
    expect(isRightAfterSendBack(reuploaded)).toBe(false);

    const reopened = day({ uploadVersion: 2, uploadedAt: t(5), sentBackAt: t(3), sentBackReason: 'Old', reopenedAt: t(9), reopenReason: 'AG-C0012 was fixed wrongly' });
    expect(shopOfficeNote(reopened)).toEqual({ kind: 'REOPENED', text: 'AG-C0012 was fixed wrongly', at: t(9).toISOString() });
    expect(isRightAfterReopen(reopened)).toBe(true);
    expect(isRightAfterSendBack(reopened)).toBe(false);
    expect(isRightAfterReopen({ ...reopened, uploadedAt: t(10) })).toBe(false);
    expect(isRightAfterReopen({ ...reopened, status: 'SUBMITTED' })).toBe(false);
  });
});
