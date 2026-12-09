/**
 * b1208 (U-29): the answer chip, one rule for the shop app, the driver app and the website (confirm.md §2.3).
 * shared-utils has no dependencies, so the shared-types unions are repeated here; the contract-sync spec fails
 * if a copy drifts.
 */

/** A confirmation status, as Prisma and `ConfirmationStatus` of shared-types spell it. */
export type ConfirmationStatusLike = 'PENDING' | 'ANSWERED' | 'EXPIRED' | 'CANCELLED';

/** A customer's answer, as `ConfirmationResponse` of shared-types spells it. */
export type ConfirmationResponseLike = 'YES' | 'PARTLY' | 'NO' | 'OTHER';

/** What {@link deriveAnswerChip} returns: the same values as `AnswerChipValue` in @smartfleet/shared-types. */
export type DerivedAnswerChip = ConfirmationResponseLike | 'PENDING' | 'EXPIRED' | 'UNCONFIRMED' | 'CANCELLED';

/** What the chip reads: an order summary, a stop summary (`StopConfirmDto`) or a view. */
export interface AnswerChipInput {
  status: ConfirmationStatusLike;
  response: ConfirmationResponseLike | null;
  caseOpen?: boolean;
  /** A summary's boolean, or a view's `noAnswer` object (null while the step hasn't closed without an answer). */
  noAnswer?: boolean | object | null;
}

/**
 * The answer chip (UX_PRINCIPLES §4.2), first match:
 * 1. ANSWERED → the answer;
 * 2. not answered, with `noAnswer` and `caseOpen` → UNCONFIRMED ("Not confirmed");
 * 3. PENDING → PENDING; 4. EXPIRED → EXPIRED; 5. CANCELLED → CANCELLED.
 * Not answered with an open case can only be the no-answer case: a CUSTOMER_PROBLEM needs an answer.
 */
export function deriveAnswerChip(c: AnswerChipInput | null | undefined): DerivedAnswerChip | null {
  if (!c) return null;
  if (c.status === 'ANSWERED') return c.response ?? 'OTHER';
  if (c.noAnswer && c.caseOpen) return 'UNCONFIRMED';
  if (c.status === 'PENDING') return 'PENDING';
  if (c.status === 'EXPIRED') return 'EXPIRED';
  if (c.status === 'CANCELLED') return 'CANCELLED';
  return null;
}
