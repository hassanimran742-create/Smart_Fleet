/**
 * b1208 (change 8): cylinder identity = maker + stamped serial (ADR-27, API_CONTRACT §11.8, cylinders.md §4.1).
 * A cylinder with stamps is named by its label "FAS 240225" (maker short name + serial); a cylinder without
 * stamps keeps its old label "AG-C0042". Every helper here is pure and has no dependency, so the API, the
 * phones (Hermes) and the website share them.
 */
import { toAsciiDigits } from './digits';
import { formatNo, parseCylinderNo } from './numbers';

/** A stamped serial in its two forms. */
export interface SerialForms {
  /** As shown: trimmed, upper-case, single spaces ("240225", "AB 1234"). */
  display: string;
  /** For matching: A–Z and 0–9 only ("AB1234"). */
  norm: string;
}

/** The longest serial shown (`cylinders.serial`, cylinders_serial_norm_chk). */
const SERIAL_DISPLAY_MAX = 40;
const SERIAL_NORM_MIN = 3;
const SERIAL_NORM_MAX = 30;
/** A leading stamp word: S.NO, SNO, S/NO, S NO, SR NO, SR.NO, SERIAL, SERIAL NO, then an optional : # - or . */
const STAMP_WORD = /^(?:S\.\s?NO|S\/\s?NO|SR\.?\s?NO|S\s?NO|SERIAL(?:\s?NO)?)\b\s*[:#.-]?\s*/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

/** NFKC (full-width forms become plain), where the engine has it. */
function nfkc(text: string): string {
  try {
    return typeof text.normalize === 'function' ? text.normalize('NFKC') : text;
  } catch {
    return text;
  }
}

/**
 * The serial (S.NO) from a QR read or a typed entry (API_CONTRACT §11.8 R2):
 * 1. toAsciiDigits; Unicode NFKC (full-width forms); upper-case.
 * 2. Control characters removed; runs of whitespace become one space; trimmed.
 * 3. A leading stamp word is dropped: S.NO, SNO, S/NO, S NO, SR NO, SR.NO, SERIAL, SERIAL NO, each with an
 *    optional ":", "#", "-" or "." after it ("S.NO: 240225" → "240225").
 * 4. display = the result; null when longer than 40 characters.
 * 5. norm = display without anything outside A–Z and 0–9.
 * Valid only when norm is 3–30 characters with at least one digit, and display has no "://" and doesn't start
 * with "HTTP" or "WWW.". Otherwise null (field code INVALID_SERIAL).
 */
export function normalizeSerial(text: string): SerialForms | null {
  if (typeof text !== 'string') return null;
  let value = nfkc(toAsciiDigits(text)).toUpperCase();
  value = value.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
  value = value.replace(STAMP_WORD, '').trim();
  if (value.length === 0 || value.length > SERIAL_DISPLAY_MAX) return null;
  if (value.includes('://') || value.startsWith('HTTP') || value.startsWith('WWW.')) return null;
  const norm = value.replace(/[^A-Z0-9]/g, '');
  if (norm.length < SERIAL_NORM_MIN || norm.length > SERIAL_NORM_MAX || !/[0-9]/.test(norm)) return null;
  return { display: value, norm };
}

/**
 * b1208 review (SRV-4, SRV-X1): true when a serial's display form, or its label "<maker short name> <display>",
 * reads as a full old number ("LPG-C12345", or "1-C12345" whose label "ALP 1-C12345" reads as shop ALP1's). Such
 * a serial would be read as an old label everywhere a code is typed or scanned, so registration and stamps
 * refuse it (field code INVALID_SERIAL: "Type the S.NO without the dash"). The same text without the dash is a
 * plain serial. Without a maker only the display form is checked.
 */
export function serialReadsAsOldNumber(serialDisplay: string, makerShortName?: string | null): boolean {
  if (typeof serialDisplay !== 'string') return false;
  if (parseCylinderNo(serialDisplay)?.code) return true;
  const maker = typeof makerShortName === 'string' ? makerShortName.trim() : '';
  return maker !== '' && !!parseCylinderNo(`${maker} ${serialDisplay}`)?.code;
}

/** "Fast-Gas " → "fastgas": NFKC, lower-case, a–z and 0–9 only (cylinder_makers.name_key). */
export function makerNameKey(name: string): string {
  return nfkc(toAsciiDigits(String(name ?? '')))
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

const MAKER_SHORT_NAME = /^[A-Z][A-Z0-9]{1,5}$/;

/** A maker short name: trimmed, upper-case, ^[A-Z][A-Z0-9]{1,5}$; else null. */
export function normalizeMakerShortName(text: string): string | null {
  if (typeof text !== 'string') return null;
  const value = nfkc(toAsciiDigits(text)).trim().toUpperCase();
  return MAKER_SHORT_NAME.test(value) ? value : null;
}

/**
 * "Fast Gas" → "FAS": the first three letters or digits, upper-case, a letter first (leading digits are
 * skipped, so the suggestion is a valid short name whenever the name has one). The office can change it.
 */
export function suggestMakerShortName(name: string): string {
  const compact = nfkc(toAsciiDigits(String(name ?? '')))
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/^[0-9]+/, '');
  return compact.slice(0, 3);
}

export interface CylinderLabelInput {
  makerShortName?: string | null;
  /** The display form; used only with a maker. */
  serial?: string | null;
  distributorCode?: string | null;
  shortNo?: number | null;
  qrCode?: string | null;
}

/**
 * The one label of a cylinder (ADR-27 "Cylinder identity"): "FAS 240225" (maker short name, one space, serial)
 * when it has a maker; else its old label "AG-C0042" (formatNo); else its QR value; else null.
 */
export function formatCylinderLabel(c: CylinderLabelInput): string | null {
  const maker = c.makerShortName?.trim();
  const serial = c.serial?.trim();
  if (maker && serial) return `${maker} ${serial}`;
  if (c.shortNo !== null && c.shortNo !== undefined && Number.isSafeInteger(c.shortNo) && c.shortNo >= 0) {
    return formatNo(c.distributorCode ?? null, 'CYLINDER', c.shortNo);
  }
  const qr = c.qrCode?.trim();
  return qr ? qr : null;
}

/** Lists of cylinders sort by: old labels by number first, then maker short name, then serial (shorter first, then text). */
export interface CylinderSortInput {
  shortNo?: number | null;
  makerShortName?: string | null;
  serialNorm?: string | null;
  label?: string | null;
}

function compareText(a: string | null | undefined, b: string | null | undefined): number {
  const x = a ?? '';
  const y = b ?? '';
  return x === y ? 0 : x < y ? -1 : 1;
}

/**
 * Sorts cylinders for every list: the old labels (no maker) first, by number (a cylinder without a number
 * last), then the stamped ones by maker short name, then serial (shorter first, then text); the label breaks ties.
 */
export function compareCylinders(a: CylinderSortInput, b: CylinderSortInput): number {
  const aOld = !a.makerShortName;
  const bOld = !b.makerShortName;
  if (aOld !== bOld) return aOld ? -1 : 1;
  if (aOld) {
    const an = a.shortNo ?? Number.POSITIVE_INFINITY;
    const bn = b.shortNo ?? Number.POSITIVE_INFINITY;
    if (an !== bn) return an < bn ? -1 : 1;
    return compareText(a.label, b.label);
  }
  const maker = compareText(a.makerShortName, b.makerShortName);
  if (maker !== 0) return maker;
  const as = a.serialNorm ?? '';
  const bs = b.serialNorm ?? '';
  if (as.length !== bs.length) return as.length - bs.length;
  const serial = compareText(as, bs);
  return serial !== 0 ? serial : compareText(a.label, b.label);
}

/** One reading of a scanned or typed text, in the order the resolver tries them (API_CONTRACT §11.8 R3). */
export type CylinderEntry =
  /** AG-C0042 (any case, spaces ignored). */
  | { kind: 'OLD_FULL'; code: string; shortNo: number }
  /** FAS 240225 · FAS-240225 · FAS240225. */
  | { kind: 'MAKER_SERIAL'; makerShortName: string; norm: string }
  /** 240225. */
  | { kind: 'SERIAL'; norm: string; display: string }
  /** 42 · 0042 · C0042 (typed, with a distributor). */
  | { kind: 'OLD_SHORT'; shortNo: number };

/**
 * Every reading, most specific first. OLD_FULL: parseCylinderNo with a written code. MAKER_SERIAL: take the
 * compact form (toAsciiDigits, upper-case, every space and - / : . # removed); for each length L = 2…6 whose
 * prefix P matches ^[A-Z][A-Z0-9]{1,5}$ and whose rest normalises to a valid serial, one reading {P, rest's
 * norm} (at most 5; the resolver keeps those whose P is a maker's short name). SERIAL: normalizeSerial(text).
 * OLD_SHORT: parseCylinderNo without a written code. A text can give several readings; the resolver queries
 * them together (cylinders §5.1 step 4).
 */
export function readCylinderEntry(text: string): CylinderEntry[] {
  if (typeof text !== 'string') return [];
  const readings: CylinderEntry[] = [];
  const parsed = parseCylinderNo(text);
  if (parsed && parsed.code !== null) readings.push({ kind: 'OLD_FULL', code: parsed.code, shortNo: parsed.shortNo });
  const compact = nfkc(toAsciiDigits(text))
    .toUpperCase()
    .replace(/[\s\-/:.#]/g, '');
  for (let length = 2; length <= 6 && length < compact.length; length++) {
    const prefix = compact.slice(0, length);
    if (!MAKER_SHORT_NAME.test(prefix)) continue;
    const rest = normalizeSerial(compact.slice(length));
    if (rest) readings.push({ kind: 'MAKER_SERIAL', makerShortName: prefix, norm: rest.norm });
  }
  const serial = normalizeSerial(text);
  if (serial) readings.push({ kind: 'SERIAL', norm: serial.norm, display: serial.display });
  if (parsed && parsed.code === null) readings.push({ kind: 'OLD_SHORT', shortNo: parsed.shortNo });
  return readings;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function monthOf(value: string): number | null {
  if (/^[0-9]{1,2}$/.test(value)) {
    const month = Number(value);
    return month >= 1 && month <= 12 ? month : null;
  }
  const word = value.toLowerCase();
  if (word.length < 3) return null;
  const index = MONTHS.findIndex((name) => name.startsWith(word));
  return index >= 0 ? index + 1 : null;
}

function yearOf(value: string): number | null {
  if (/^[0-9]{2}$/.test(value)) return 2000 + Number(value);
  if (/^[0-9]{4}$/.test(value)) return Number(value);
  return null;
}

function monthValue(year: number | null, month: number | null): string | null {
  if (year === null || month === null) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

/** Test month "YYYY-MM". Accepts "2025-12", "12.25", "12/25", "12-25", "12.2025", "12/2025", "Dec 2025", "dec-25" (two-digit years are 20YY). */
export function parseTestMonth(text: string): string | null {
  if (typeof text !== 'string') return null;
  const value = nfkc(toAsciiDigits(text)).trim().replace(/\s+/g, ' ');
  let match = /^([0-9]{4})-([0-9]{1,2})$/.exec(value);
  if (match) return monthValue(yearOf(match[1]), monthOf(match[2]));
  match = /^([0-9]{1,2}) ?[./-] ?([0-9]{2}|[0-9]{4})$/.exec(value);
  if (match) return monthValue(yearOf(match[2]), monthOf(match[1]));
  match = /^([A-Za-z]{3,9})\.? ?[-/.]? ?([0-9]{2}|[0-9]{4})$/.exec(value);
  if (match) return monthValue(yearOf(match[2]), monthOf(match[1]));
  return null;
}

/** "2025-12" → "12.25", as it is stamped. */
export function formatTestMonth(value: string): string {
  const match = /^([0-9]{4})-([0-9]{2})$/.exec(String(value ?? '').trim());
  if (!match) return String(value ?? '');
  return `${match[2]}.${match[1].slice(-2)}`;
}

/** Asia/Karachi is UTC+5 all year (no daylight saving). */
const KARACHI_OFFSET_MS = 5 * 60 * 60 * 1000;

/** 1970-01 up to December of next year (`now` in Asia/Karachi). */
export function isTestMonthInRange(value: string, now: Date = new Date()): boolean {
  const match = /^([0-9]{4})-(0[1-9]|1[0-2])$/.exec(String(value ?? '').trim());
  if (!match) return false;
  const year = Number(match[1]);
  const thisYear = new Date(now.getTime() + KARACHI_OFFSET_MS).getUTCFullYear();
  return year >= 1970 && year <= thisYear + 1;
}

const TARE_MIN = 1;
const TARE_MAX = 150;

/** "13.5", "13,5" or 13.5 → 13.5; at most one decimal; 1.0–150.0; else null (field code INVALID_TARE). */
export function parseTareKg(input: string | number): number | null {
  let value: number;
  if (typeof input === 'number') {
    value = input;
  } else if (typeof input === 'string') {
    const text = toAsciiDigits(input).trim().replace(',', '.');
    if (!/^[0-9]{1,3}(?:\.[0-9])?$/.test(text)) return null;
    value = Number(text);
  } else {
    return null;
  }
  if (!Number.isFinite(value) || value < TARE_MIN || value > TARE_MAX) return null;
  if (Math.abs(value * 10 - Math.round(value * 10)) >= 1e-9) return null;
  return Math.round(value * 10) / 10;
}

/** 13.5 → "13.5 kg"; 13 → "13.0 kg" (one decimal, as stamped). */
export function formatTareKg(kg: number): string {
  return `${kg.toFixed(1)} kg`;
}
