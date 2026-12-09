/**
 * b1208 (change 5, contacts §2.10.4): reading a customer's text reply to "Reply 1 All received, 2 Partly received,
 * 3 Not received, 4 Other problem".
 *
 * 1. Arabic-Indic and Urdu digits become ASCII; control characters go; runs of spaces become one; trimmed.
 * 2. An order number (`AG-0142`; a cylinder number like `AG-C0042` never matches) is taken out, upper-cased.
 * 3. Leading punctuation and quotes, and a leading word "reply", are dropped.
 * 4. A leading 1–4 not followed by another digit is the answer (1 YES, 2 PARTLY, 3 NO, 4 OTHER); the rest is the
 *    note. "12", "0", "5" are no answer.
 * 5. Only without a digit: the whole text (lower case, punctuation removed) equal to one of the four answer phrases
 *    ("all received", "partly received" or "partly", "not received", "other problem" or "other"). Nothing else is
 *    guessed: "ok", "yes", "thanks" are not understood.
 * 6. The note: for PARTLY, NO and OTHER the rest, cleaned like a page note (at most 300); none for YES. OTHER needs no
 *    words by text (the office calls).
 */
import type { ConfirmationResponse } from '@smartfleet/shared-types';
import { toAsciiDigits } from '@smartfleet/shared-utils';
import { cleanCustomerComment } from '@smartfleet/shared-validation';

export interface ParsedReply {
  answer: ConfirmationResponse | null;
  comment: string | null;
  /** The order number the reply names ("AG-0007"), upper-cased; null when none. */
  orderNo: string | null;
}

const DIGIT_ANSWER: Record<string, ConfirmationResponse> = { '1': 'YES', '2': 'PARTLY', '3': 'NO', '4': 'OTHER' };
const PHRASES: Record<string, ConfirmationResponse> = {
  'all received': 'YES',
  'partly received': 'PARTLY',
  partly: 'PARTLY',
  'not received': 'NO',
  'other problem': 'OTHER',
  other: 'OTHER',
};
/** An order number: a shop code, a dash, 4–6 digits (a cylinder number's "C0042" never matches). */
const ORDER_NO = /\b([A-Za-z][A-Za-z0-9]{1,5})-(\d{4,6})\b/;
/** Leading punctuation and quotes a reply may start with. */
const LEADING = /^["'“”‘’*#.,:;!\-\s]+/;
/** What may sit between the digit and the note. */
const AFTER_DIGIT = /^[.,:;)\-\s]+/;

/** Reads one reply. Never throws. */
export function parseSmsReply(raw: string): ParsedReply {
  let text = toAsciiDigits(typeof raw === 'string' ? raw : '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let orderNo: string | null = null;
  const order = ORDER_NO.exec(text);
  if (order) {
    orderNo = `${order[1]}-${order[2]}`.toUpperCase();
    text = `${text.slice(0, order.index)} ${text.slice(order.index + order[0].length)}`.replace(/\s+/g, ' ').trim();
  }

  text = text.replace(LEADING, '');
  text = text.replace(/^reply\b\s*/i, '');
  text = text.replace(LEADING, '');

  const digit = /^([1-4])(?![0-9])/.exec(text);
  if (digit) {
    const answer = DIGIT_ANSWER[digit[1]];
    const rest = text.slice(1).replace(AFTER_DIGIT, '');
    return { answer, comment: answer === 'YES' ? null : cleanCustomerComment(rest), orderNo };
  }
  if (/^[0-9]/.test(text)) return { answer: null, comment: null, orderNo };

  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const answer = PHRASES[words] ?? null;
  return { answer, comment: null, orderNo };
}
