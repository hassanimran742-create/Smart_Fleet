/**
 * b1208 review fixes, unit part (fx-server):
 * - RV-SRV-4: a serial whose display form, or its label "<maker> <serial>", reads as a full old number
 *   (`serialReadsAsOldNumber`) is what registration and stamps refuse; the same serial without the dash is a plain one.
 * - RV-SRV-X1: a day-end "Cylinder" cell is read by the exact label first, so the sheet's own cell of a stamped serial
 *   shaped like an old number ("ALP LPG-C12345") is the shop's cylinder, not "another shop's number".
 * - RV-SRV-5: a send's replay is the same send when the asked recipient names the stored row's number now, even after
 *   a later send gave that row another kind (`assertSameSend`'s `asked`).
 */
import { readFileSync } from 'fs';
import * as path from 'path';
import { MessageChannel } from '@prisma/client';
import { AppError } from '../../../src/common/errors/app-error';
import { normalizeSerial, readCylinderEntry, serialReadsAsOldNumber } from '@smartfleet/shared-utils';
import { assertSameSend } from '../../../src/modules/confirmation/confirm-send.service';
import { kindOfNumber } from '../../../src/modules/confirmation/recipients/recipients.service';
import { oldNumberSerialError, SERIAL_READS_AS_OLD_NUMBER } from '../../../src/modules/cylinders/old-number-serial';
import { applyRowRules, readCylinderCell, indexCylinders, type DistributorCylinder } from '../../../src/modules/day-end/day-end-rows';
import { storageKeyOf } from '../../../src/modules/files/files.service';
import { PilotRefusal } from '../../../src/modules/pilot-setup/refusal';
import { checkSetupFile, parseSetupFile } from '../../../src/modules/pilot-setup/setup/setup-file';

/** The error code a call throws, or null. */
function codeOf(run: () => void): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof AppError ? error.code : String(error);
  }
}

function cylinder(id: string, over: Partial<DistributorCylinder>): DistributorCylinder {
  return {
    id,
    shortNo: null,
    makerShortName: null,
    serialNorm: null,
    label: id,
    cylinderTypeId: 'size-11',
    state: 'FULL',
    custodyType: 'STORE',
    custodyId: 'store-1',
    lastEventId: null,
    lastEventAt: null,
    ...over,
  };
}

describe('RV-SRV-4 a serial shaped like a full old number', () => {
  it('CYL-018 RV-SRV-4 reads as an old number by its display form, or by its label with the maker; without the dash it is a plain serial', () => {
    // The display form alone: "<code>-C<digits>" is shop LPG's old number 12345.
    const shaped = normalizeSerial('LPG-C12345');
    expect(shaped).toEqual({ display: 'LPG-C12345', norm: 'LPGC12345' });
    expect(serialReadsAsOldNumber('LPG-C12345')).toBe(true);
    expect(serialReadsAsOldNumber('LPG-C12345', 'ALP')).toBe(true);
    expect(readCylinderEntry('ALP LPG-C12345')[0]).toEqual({ kind: 'OLD_FULL', code: 'ALPLPG', shortNo: 12345 });
    // Only its label reads as one: "ALP 1-C12345" is shop ALP1's old number.
    expect(serialReadsAsOldNumber('1-C12345')).toBe(false);
    expect(serialReadsAsOldNumber('1-C12345', 'ALP')).toBe(true);
    expect(serialReadsAsOldNumber('-C12345', 'ALP')).toBe(true);
    // Plain serials, and the same ones typed without the dash.
    for (const serial of ['240225', 'LPGC12345', '1C12345', 'AB 1234', 'C0042', '24-0225', 'AB-C1234567']) {
      expect([serial, serialReadsAsOldNumber(serial, 'ALP')]).toEqual([serial, false]);
    }
    // A label whose letters before "-C" are too many for an old number's code (more than 6) is a plain one.
    expect(serialReadsAsOldNumber('1-C12345', 'FASTGS')).toBe(false);
    expect(serialReadsAsOldNumber('LPG-C12345', 'FASTGS')).toBe(true);
    // The refusal: INVALID_SERIAL (no new code) with its own words.
    expect(oldNumberSerialError('cylinders.0.serial')).toEqual({ path: 'cylinders.0.serial', code: 'INVALID_SERIAL', message: SERIAL_READS_AS_OLD_NUMBER });
    expect(SERIAL_READS_AS_OLD_NUMBER).toBe('This looks like an old label. Type the S.NO without the dash.');
  });
});

describe('RV-SRV-4 the pilot setup file', () => {
  const SAMPLE = path.resolve(__dirname, '..', '..', '..', '..', '..', 'docs', 'pilot', 'pilot-setup.sample.json');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sample = (): Record<string, any> => JSON.parse(readFileSync(SAMPLE, 'utf8'));
  const check = (json: unknown) => {
    const parsed = parseSetupFile(json);
    if (!parsed.ok) return parsed.refusal;
    return checkSetupFile(parsed.file, json, { test: true });
  };

  it('CYL-018 RV-SRV-4 a listed cylinder whose serial (or label) reads as an old number is refused at its serial; without the dash it passes', () => {
    const listed = (json: Record<string, any>) => json.stock.findIndex((row: { cylinders?: unknown }) => Array.isArray(row.cylinders));
    for (const serial of ['LPG-C12345', '1-C12345']) {
      const json = sample();
      const i = listed(json);
      json.stock[i].cylinders[0].serial = serial; // maker ALP: "ALP 1-C12345" is shop ALP1's old number
      const refusal = check(json);
      expect(refusal).toBeInstanceOf(PilotRefusal);
      expect((refusal as PilotRefusal).path).toEqual(['stock', i, 'cylinders', 0, 'serial']);
      expect((refusal as PilotRefusal).lines().slice(1)).toEqual(['  INVALID_SERIAL: Type the S.NO serial from the stamp.', `  ${SERIAL_READS_AS_OLD_NUMBER}`]);
    }
    const json = sample();
    json.stock[listed(json)].cylinders[0].serial = 'LPGC12345';
    expect(check(json)).not.toBeInstanceOf(PilotRefusal);
  });
});

describe('RV-SRV-X1 the day-end sheet reads a cell by its exact label first', () => {
  const stock = [
    cylinder('c-alp-lpg', { makerShortName: 'ALP', serialNorm: 'LPGC12345', label: 'ALP LPG-C12345' }),
    cylinder('c-7', { shortNo: 7, label: 'AG-C0007' }),
    cylinder('c-fas', { shortNo: 9, makerShortName: 'FAS', serialNorm: '777001', label: 'FAS 777001' }),
  ];
  const makers = new Set(['ALP', 'FAS']);

  it('CYL-018 RV-SRV-X1 the label "ALP LPG-C12345", as the sheet writes it, is the shop\'s own cylinder; old numbers keep their rules', () => {
    const index = indexCylinders(stock);
    const read = (text: string) => readCylinderCell(text, { distributorCode: 'AG', index, makerShortNames: makers });
    expect(read('ALP LPG-C12345')).toEqual({ kind: 'CYLINDER', cylinder: stock[0] });
    expect(read(' alp  lpg-c12345 ')).toEqual({ kind: 'CYLINDER', cylinder: stock[0] });
    // Old numbers: the shop's own, another shop's, one not listed; a stamped old cylinder by its old number.
    expect(read('AG-C0007')).toEqual({ kind: 'CYLINDER', cylinder: stock[1] });
    expect(read('BG-C0001')).toEqual({ kind: 'ERROR', code: 'OTHER_SHOP_NUMBER' });
    expect(read('AG-C0099')).toEqual({ kind: 'ERROR', code: 'NOT_ON_LIST' });
    expect(read('AG-C0009')).toEqual({ kind: 'CYLINDER', cylinder: stock[2] });
    // The whole sheet, unchanged, has no row error.
    const result = applyRowRules({
      distributorCode: 'AG',
      cylinders: stock,
      makerShortNames: makers,
      sheet: { cylinders: stock.map((c, i) => ({ row: i + 2, number: c.label, where: '', state: '', why: '' })), extra: [] },
    });
    expect(result.errors).toEqual([]);
    expect([...result.counts.keys()]).toEqual(['c-alp-lpg', 'c-7', 'c-fas']);
  });
});

describe('RV-SRV-5 recipients follow the customer\'s current numbers', () => {
  it('CNF-060 RV-SRV-5 kindOfNumber: the main number is MAIN, the second SECOND, anything else OTHER', () => {
    const client = { phone: '0300 1234567', secondPhone: '+923217777777' };
    expect(kindOfNumber('+923001234567', client)).toBe('MAIN');
    expect(kindOfNumber('+923217777777', client)).toBe('SECOND');
    expect(kindOfNumber('+923012345678', client)).toBe('OTHER');
    expect(kindOfNumber('+923217777777', { phone: '0300 1234567', secondPhone: null })).toBe('OTHER');
    // A main number that isn't a mobile names nobody.
    expect(kindOfNumber('+923001234567', { phone: '042 35551234', secondPhone: null })).toBe('OTHER');
  });

  it('CNF-060 RV-SRV-5 a replay names the same row when the asked recipient names its number now, whatever kind the row has since', () => {
    const whatsapp = { channel: MessageChannel.SHARE_LINK, provider: 'share-whatsapp' };
    const row = { kind: 'MAIN' as const, clientContactId: null, phoneE164: '+923012222222' };
    // The row was "Someone else: Ali" when the key was first used; a later send made it the main number.
    expect(codeOf(() => assertSameSend(whatsapp, row, { channel: 'WHATSAPP', recipient: { kind: 'OTHER', contactId: 'c-ali' } }, '+923012222222'))).toBeNull();
    expect(codeOf(() => assertSameSend(whatsapp, row, { channel: 'WHATSAPP', recipient: { kind: 'OTHER', contactId: 'c-ali' } }))).toBe('IDEMPOTENCY_CONFLICT');
    // Another number, another channel: still a conflict.
    expect(codeOf(() => assertSameSend(whatsapp, row, { channel: 'WHATSAPP', recipient: { kind: 'SECOND' } }, '+923217777777'))).toBe('IDEMPOTENCY_CONFLICT');
    expect(codeOf(() => assertSameSend(whatsapp, row, { channel: 'SMS', recipient: { kind: 'MAIN' } }, '+923012222222'))).toBe('IDEMPOTENCY_CONFLICT');
    // The rules before the fix still hold.
    expect(codeOf(() => assertSameSend(whatsapp, row, { channel: 'WHATSAPP', recipient: { kind: 'MAIN' } }))).toBeNull();
    expect(codeOf(() => assertSameSend(whatsapp, row, { channel: 'WHATSAPP', recipient: { kind: 'NEW', name: 'Ali', phone: '0301 2222222' } }))).toBeNull();
  });
});

describe('RV-SEC-1 the photo key', () => {
  it('SEC-039 RV-SEC-1 storageKeyOf finds the uploads/ key in a signed link, a bare key or another host, and nothing elsewhere', () => {
    expect(storageKeyOf('uploads/2026-12-05/a.jpg')).toBe('uploads/2026-12-05/a.jpg');
    expect(storageKeyOf('http://localhost:9000/smartfleet/uploads/2026-12-05/a.jpg?X-Amz-Signature=1')).toBe('uploads/2026-12-05/a.jpg');
    expect(storageKeyOf('https://example.invalid/x/uploads/2026-12-05/a.jpg?old=1')).toBe('uploads/2026-12-05/a.jpg');
    expect(storageKeyOf('https://cdn.example.com/imran.jpg')).toBeNull();
    expect(storageKeyOf('https://cdn.example.com/uploads/')).toBeNull();
  });
});
