/**
 * b1208 review (SRV-4, SRV-X1): a stamped serial whose display form, or its label "<maker short name> <serial>",
 * reads as a full old number ("LPG-C12345", `serialReadsAsOldNumber` in shared-utils) would be taken for an old
 * label by every scan, typed entry, office search and day-end sheet, so registration, stamps and the pilot setup
 * file refuse it: field code INVALID_SERIAL (no new code), with these words. Written without the dash, the same
 * serial is a plain one ("LPGC12345"). Plain data, no Nest or database import, so the setup file's checks can use it.
 */
import type { FieldError } from '@smartfleet/shared-types';

/** The English of that INVALID_SERIAL (the apps show their own words for the code). */
export const SERIAL_READS_AS_OLD_NUMBER = 'This looks like an old label. Type the S.NO without the dash.';

/** The INVALID_SERIAL field error of a serial shaped like a full old number. */
export function oldNumberSerialError(path: string): FieldError {
  return { path, code: 'INVALID_SERIAL', message: SERIAL_READS_AS_OLD_NUMBER };
}
