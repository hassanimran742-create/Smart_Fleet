import type { AnswerChipValue, ConfirmationAnsweredBy, OrderConfirmationSummary } from '@smartfleet/shared-types';
import { deriveAnswerChip } from '@smartfleet/shared-utils';

/**
 * b1208 review RV-OWN-4 (owner rule 7: an answer from someone other than the customer is labelled as theirs): when an
 * answer chip gets the grey "Other person" chip after it. The same rule on every answer chip of the website, and the
 * same as the shop and driver apps (answered, and given by another person): the orders board (from the list's
 * `OrderConfirmationSummary.byOther`), the order's Customer answer and a Customer problems row (from `answeredBy`).
 * No React here (`__tests__/b1208-answer-chip.spec.ts`).
 */

/** The values that are an answer a person gave; the others say where the link stands ("Waiting for customer"). */
const GIVEN_ANSWERS: ReadonlySet<AnswerChipValue> = new Set<AnswerChipValue>(['YES', 'PARTLY', 'NO', 'OTHER']);

/**
 * Whether the answer chip is followed by "Other person": another person gave this answer. Never for where the link
 * stands ("Waiting for customer", "No answer", "Not confirmed").
 */
export function showsOtherPerson(value: AnswerChipValue, byOther: boolean | null | undefined): boolean {
  return byOther === true && GIVEN_ANSWERS.has(value);
}

/** Whether an answer came from another person: `answeredBy.kind` OTHER (the drawer's view, a problem row). */
export function answeredByOther(by: Pick<ConfirmationAnsweredBy, 'kind'> | null | undefined): boolean {
  return by?.kind === 'OTHER';
}

/** The board's answer chip: the value (`deriveAnswerChip`, incl. "Not confirmed") and who gave it; null for none. */
export function boardAnswerOf(
  confirmation: OrderConfirmationSummary | null | undefined,
): { value: AnswerChipValue; byOther: boolean } | null {
  const value = deriveAnswerChip(confirmation);
  return value ? { value, byOther: confirmation?.byOther === true } : null;
}
