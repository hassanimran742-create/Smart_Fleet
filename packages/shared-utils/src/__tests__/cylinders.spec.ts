/**
 * FND-046 (b1208, change 8): cylinder labels and serials: format, read, normalise and compare
 * (cylinders.md §4.1, API_CONTRACT §11.8 R2, R3, R7).
 */
import {
  compareCylinders,
  formatCylinderLabel,
  formatTareKg,
  formatTestMonth,
  isTestMonthInRange,
  makerNameKey,
  normalizeMakerShortName,
  normalizeSerial,
  parseTareKg,
  parseTestMonth,
  readCylinderEntry,
  suggestMakerShortName,
} from '../cylinders';

describe('FND-046 Cylinder labels and serials: format, read, normalise and compare', () => {
  it('FND-046 normalises a serial from a QR read or a typed entry, dropping a stamp word', () => {
    expect(normalizeSerial('240225')).toEqual({ display: '240225', norm: '240225' });
    expect(normalizeSerial('  s.no:  240225 ')).toEqual({ display: '240225', norm: '240225' });
    for (const text of ['S.NO 240225', 'SNO-240225', 'S/NO 240225', 'S NO: 240225', 'SR NO 240225', 'SR.NO#240225', 'SERIAL 240225', 'Serial No. 240225']) {
      expect({ text, forms: normalizeSerial(text) }).toEqual({ text, forms: { display: '240225', norm: '240225' } });
    }
    // Urdu and full-width digits, runs of spaces, control characters.
    expect(normalizeSerial('۲۴۰۲۲۵')).toEqual({ display: '240225', norm: '240225' });
    expect(normalizeSerial('２４０２２５')).toEqual({ display: '240225', norm: '240225' });
    expect(normalizeSerial('ab   12\t34')).toEqual({ display: 'AB 12 34', norm: 'AB1234' });
    // A serial that merely starts with the letters SNO is kept.
    expect(normalizeSerial('SNOW123')).toEqual({ display: 'SNOW123', norm: 'SNOW123' });
  });

  it('FND-046 refuses what isn\'t a serial: too short or long, no digit, a web address', () => {
    for (const text of ['', '  ', '12', 'ABCDEF', 'https://maker.example/240225', 'WWW.MAKER.PK/1', 'http240225', 'S.NO', '1'.repeat(31), `A${'1'.repeat(40)}`]) {
      expect({ text, forms: normalizeSerial(text) }).toEqual({ text, forms: null });
    }
    expect(normalizeSerial('1'.repeat(30))).toEqual({ display: '1'.repeat(30), norm: '1'.repeat(30) });
  });

  it('FND-046 keys a maker name and reads or suggests its short name', () => {
    expect(makerNameKey('Fast-Gas ')).toBe('fastgas');
    expect(makerNameKey('FAST gas')).toBe('fastgas');
    expect(normalizeMakerShortName(' fas ')).toBe('FAS');
    expect(normalizeMakerShortName('A1')).toBe('A1');
    for (const bad of ['F', '1FA', 'FASTGAS', 'FA-S', '']) expect(normalizeMakerShortName(bad)).toBeNull();
    expect(suggestMakerShortName('Fast Gas')).toBe('FAS');
    expect(suggestMakerShortName('3M Gas Co')).toBe('MGA');
    expect(suggestMakerShortName('Al-Noor')).toBe('ALN');
  });

  it('FND-046 labels a cylinder "FAS 240225" with a maker, else its old label, else its QR value', () => {
    expect(formatCylinderLabel({ makerShortName: 'FAS', serial: '240225', distributorCode: 'AG', shortNo: 42, qrCode: 'QR-1' })).toBe('FAS 240225');
    expect(formatCylinderLabel({ makerShortName: null, serial: 'SN-1', distributorCode: 'AG', shortNo: 42, qrCode: 'QR-1' })).toBe('AG-C0042');
    expect(formatCylinderLabel({ distributorCode: 'AG', shortNo: null, qrCode: 'QR-1' })).toBe('QR-1');
    expect(formatCylinderLabel({ shortNo: null, qrCode: null })).toBeNull();
    // The serial is used only with a maker.
    expect(formatCylinderLabel({ serial: '240225', qrCode: null })).toBeNull();
  });

  it('FND-046 sorts old labels by number first, then by maker, then the shorter serial', () => {
    const rows = [
      { label: 'BET 240225', makerShortName: 'BET', serialNorm: '240225' },
      { label: 'ALP 1000000', makerShortName: 'ALP', serialNorm: '1000000' },
      { label: 'AG-C0010', shortNo: 10 },
      { label: 'ALP 240226', makerShortName: 'ALP', serialNorm: '240226' },
      { label: 'AG-C0002', shortNo: 2 },
      { label: 'ALP 240225', makerShortName: 'ALP', serialNorm: '240225' },
      { label: 'QR-ONLY', shortNo: null },
    ];
    expect([...rows].sort(compareCylinders).map((row) => row.label)).toEqual([
      'AG-C0002',
      'AG-C0010',
      'QR-ONLY',
      'ALP 240225',
      'ALP 240226',
      'ALP 1000000',
      'BET 240225',
    ]);
  });

  it('FND-046 reads a scanned or typed text in every way it can name a cylinder, most specific first', () => {
    expect(readCylinderEntry('AG-C0042')[0]).toEqual({ kind: 'OLD_FULL', code: 'AG', shortNo: 42 });
    expect(readCylinderEntry('ag-c0042').map((e) => e.kind)).not.toContain('OLD_SHORT');
    expect(readCylinderEntry('240225')).toEqual([
      { kind: 'SERIAL', norm: '240225', display: '240225' },
      { kind: 'OLD_SHORT', shortNo: 240225 },
    ]);
    expect(readCylinderEntry('42')).toEqual([{ kind: 'OLD_SHORT', shortNo: 42 }]);
    expect(readCylinderEntry('C0042')).toContainEqual({ kind: 'OLD_SHORT', shortNo: 42 });
    for (const text of ['FAS 240225', 'FAS-240225', 'FAS240225', 'fas 240225']) {
      const entries = readCylinderEntry(text);
      expect({ text, has: entries.some((e) => e.kind === 'MAKER_SERIAL' && e.makerShortName === 'FAS' && e.norm === '240225') }).toEqual({ text, has: true });
      expect(entries.filter((e) => e.kind === 'MAKER_SERIAL').length).toBeLessThanOrEqual(5);
      expect(entries.map((e) => e.kind)).not.toContain('OLD_FULL');
    }
    expect(readCylinderEntry('FAS 240225')).toContainEqual({ kind: 'SERIAL', norm: 'FAS240225', display: 'FAS 240225' });
    expect(readCylinderEntry('')).toEqual([]);
  });

  it('FND-046 reads a test month the way it is stamped or typed, and checks its range', () => {
    for (const [text, month] of [
      ['2025-12', '2025-12'],
      ['12.25', '2025-12'],
      ['12/25', '2025-12'],
      ['12-25', '2025-12'],
      ['12.2025', '2025-12'],
      ['12/2025', '2025-12'],
      ['Dec 2025', '2025-12'],
      ['dec-25', '2025-12'],
      ['1.24', '2024-01'],
      ['September 2024', '2024-09'],
    ]) {
      expect({ text, month: parseTestMonth(text) }).toEqual({ text, month });
    }
    for (const bad of ['13.25', '0.25', '2025-13', 'Dex 2025', '12', '']) expect({ bad, month: parseTestMonth(bad) }).toEqual({ bad, month: null });
    expect(formatTestMonth('2025-12')).toBe('12.25');
    const now = new Date('2026-12-08T12:00:00Z');
    expect(isTestMonthInRange('1970-01', now)).toBe(true);
    expect(isTestMonthInRange('2027-12', now)).toBe(true);
    expect(isTestMonthInRange('2028-01', now)).toBe(false);
    expect(isTestMonthInRange('1969-12', now)).toBe(false);
    expect(isTestMonthInRange('2025-13', now)).toBe(false);
    // New Year's Eve in Karachi is already the next year.
    expect(isTestMonthInRange('2028-06', new Date('2026-12-31T20:00:00Z'))).toBe(true);
  });

  it('FND-046 reads a tare weight of one decimal in kg (1.0–150.0) and shows it as stamped', () => {
    expect(parseTareKg('13.5')).toBe(13.5);
    expect(parseTareKg('13,5')).toBe(13.5);
    expect(parseTareKg(13.5)).toBe(13.5);
    expect(parseTareKg('۱۳.۵')).toBe(13.5);
    expect(parseTareKg('13')).toBe(13);
    for (const bad of ['13.25', '0.9', '150.1', 'abc', '', '13.', 13.25, 200]) expect({ bad, kg: parseTareKg(bad) }).toEqual({ bad, kg: null });
    expect(formatTareKg(13.5)).toBe('13.5 kg');
    expect(formatTareKg(13)).toBe('13.0 kg');
  });
});
