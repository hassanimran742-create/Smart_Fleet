import { formatNo, normalizeSerial, parseCylinderNo } from '@smartfleet/shared-utils';

/** How a typed cylinder number reads (API_CONTRACT §1.1, ADR-22). */
export interface TypedCylinder {
  /** What to send or look up: the full number ("AG-C0042"), or the text as typed (a scanned QR value). */
  code: string;
  /** The distributor code written in the text ("AG" in "ag-c42"), else null. */
  written: string | null;
  /** True when the text read as a cylinder number at all. */
  isNumber: boolean;
}

/**
 * Reads what the office typed or scanned: `42`, `0042`, `C0042` or `AG-C0042` in any letter case
 * (`parseCylinderNo`), written out in full with the distributor code in context when the text has none
 * (`formatNo`: 1 → AG-C0001). Anything else, such as the QR value a USB scanner types, stays as it is.
 */
export function readCylinderNumber(text: string, contextCode: string | null | undefined): TypedCylinder {
  const trimmed = text.trim();
  const parsed = parseCylinderNo(trimmed);
  if (!parsed) return { code: trimmed, written: null, isNumber: false };
  const prefix = parsed.code ?? (contextCode?.trim() ? contextCode.trim().toUpperCase() : null);
  return { code: formatNo(prefix, 'CYLINDER', parsed.shortNo), written: parsed.code, isNumber: true };
}

/** The distributor code at the start of a full number ("AG" of "AG-C0042"), or null. */
export function codeOfNumber(shortCode: string | null | undefined): string | null {
  if (!shortCode) return null;
  const match = /^([A-Z][A-Z0-9]{1,5})-C\d+$/.exec(shortCode.trim().toUpperCase());
  return match ? (match[1] ?? null) : null;
}

/**
 * b1208 (change 8, cylinders §8.2–§8.3): what to look a typed or scanned text up as, in order. A cylinder is found by
 * its label ("FAS 240225"), its stamped serial ("240225"), an old full number ("AG-C0042") or an old QR value, all
 * of which the server resolves as sent; only a bare old number ("42", "C0042") needs the distributor in context,
 * which the office's lookups don't have, so it is written out ("AG-C0042"). A bare number that may also be a serial
 * ("240225", "0042") is tried as typed first, then written out. An old number with its code ("ag-c42") is written
 * out only.
 */
export function lookupCodes(text: string, contextCode: string | null | undefined): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const parsed = parseCylinderNo(trimmed);
  if (parsed && parsed.code !== null) return [readCylinderNumber(trimmed, contextCode).code];
  const codes: string[] = [];
  if (!parsed || normalizeSerial(trimmed)) codes.push(trimmed);
  if (parsed && contextCode?.trim()) {
    const written = readCylinderNumber(trimmed, contextCode).code;
    if (!codes.includes(written)) codes.push(written);
  }
  return codes.length > 0 ? codes : [trimmed];
}

/** b1208: a maker's label of a serial, "FAS 240225": it names one cylinder where the serial alone names several. */
export function pickedLabel(maker: { shortName: string }, serial: string): string {
  return `${maker.shortName} ${serial.trim()}`;
}
