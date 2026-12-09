import type { TFunction } from 'i18next';
import type { ClientContactDto, ConfirmationResponse } from '@smartfleet/shared-types';
import { normalizePkPhone, toAsciiDigits } from '@smartfleet/shared-utils';
import { phoneText } from './format';

/**
 * b1208 (change 7, contacts §2.6, §2.14; CUS-019): the rules of a customer's second number on Add customer (S8)
 * and Edit customer (S15b), and the words of the "Other people" rows. Plain logic over the shared packages, so
 * the API's unit tests can load it; the screens only render it.
 *
 * - The second number is optional. Blank means none; on Edit customer, emptying it removes it (`null`).
 * - It must be a Pakistani mobile (`validation.INVALID_PHONE` under the field) and not the main number
 *   (`validation.SAME_AS_MAIN`), checked on the button like the main field. A staff number is refused by the
 *   server (409 CLIENT_PHONE_IS_STAFF `{ field: 'secondPhone' }`) and shown under the same field.
 * - Edit customer sends only what changed: absent leaves the stored number.
 */

export type SecondPhoneProblem = 'INVALID_PHONE' | 'SAME_AS_MAIN';

export interface SecondPhoneCheck {
  /** E.164, or null for none. */
  e164: string | null;
  problem: SecondPhoneProblem | null;
}

/** The second number as typed ("321 7654321", or blank) against the main number (E.164). */
export function checkSecondPhone(typed: string, mainE164: string | null): SecondPhoneCheck {
  if (toAsciiDigits(typed ?? '').replace(/\D/g, '') === '') return { e164: null, problem: null };
  const e164 = normalizePkPhone(typed);
  if (!e164) return { e164: null, problem: 'INVALID_PHONE' };
  if (mainE164 !== null && e164 === mainE164) return { e164, problem: 'SAME_AS_MAIN' };
  return { e164, problem: null };
}

/**
 * Edit customer's `secondPhone`: undefined when unchanged (left out of the body), the new E.164, or null to
 * remove it. A problem keeps the save from going.
 */
export function secondPhoneChange(
  stored: string | null | undefined,
  typed: string,
  mainE164: string | null,
): { value: string | null | undefined; problem: SecondPhoneProblem | null } {
  const check = checkSecondPhone(typed, mainE164);
  if (check.problem) return { value: undefined, problem: check.problem };
  const before = stored ? (normalizePkPhone(stored) ?? stored) : null;
  return { value: check.e164 === before ? undefined : check.e164, problem: null };
}

/** True when a server refusal belongs under the second-number field (S8 and S15b). */
export function isSecondPhoneRefusal(error: { code: string; details?: Record<string, unknown> } | null | undefined): boolean {
  return error?.code === 'CLIENT_PHONE_IS_STAFF' && (error.details?.field === undefined || error.details.field === 'secondPhone');
}

/** An "Other people" row (S15b): "0301 2345678 · Added by Kashif", or the number alone. */
export function contactLine(contact: Pick<ClientContactDto, 'phoneE164' | 'addedBy'>, t: TFunction): string {
  const phone = phoneText(contact.phoneE164);
  return contact.addedBy?.name ? t('customers.others.line', { phone, name: contact.addedBy.name }) : t('customers.others.lineNoAdder', { phone });
}

/** The chip under an "Other people" row: the danger "Staff number", else the answer chip of the last answer. */
export function contactChip(contact: Pick<ClientContactDto, 'staff' | 'lastAnswer'>): { kind: 'staff' } | { kind: 'answer'; value: ConfirmationResponse } | null {
  if (contact.staff) return { kind: 'staff' };
  return contact.lastAnswer ? { kind: 'answer', value: contact.lastAnswer.answer } : null;
}
