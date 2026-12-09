import type { PaymentDto } from '@smartfleet/shared-types';

/**
 * b1208 (change 9, uploads §2.6; TOP-036, TOP-037): a top-up can be sent without its screenshot, but the office
 * can't add the money until the shop adds it. Plain logic over `PaymentDto`, so the API's unit tests can load it.
 *
 * - S6: while it waits for the screenshot (`needsProof`), the main button is "Add screenshot" and "Back to home"
 *   steps back to the secondary one; otherwise "Back to home" is the main button, as before.
 * - S6 with a screenshot: "Screenshot added · Change", while the shop may still change it (`ADD_PROOF`).
 * - S7 and Home: the "Screenshot needed" chip and row; Home opens the oldest request that needs one.
 * An older server sends no `needsProof` / `hasProof`: the screens are as before.
 */

/** Being checked and waiting for the shop's screenshot. */
export function needsScreenshot(payment: Pick<PaymentDto, 'stage' | 'needsProof'>): boolean {
  return payment.stage === 'BEING_CHECKED' && payment.needsProof === true;
}

/** S6's main action outside "Not added" (which keeps "Tell us again"). */
export function statusMainAction(payment: Pick<PaymentDto, 'stage' | 'needsProof'> | undefined): 'addScreenshot' | 'backHome' {
  return payment && needsScreenshot(payment) ? 'addScreenshot' : 'backHome';
}

/** S6: "Screenshot added" with "Change" while it is still being checked. */
export function canChangeScreenshot(payment: Pick<PaymentDto, 'stage' | 'hasProof' | 'allowedActions'>): boolean {
  return payment.stage === 'BEING_CHECKED' && payment.hasProof === true && payment.allowedActions.includes('ADD_PROOF');
}

/** Home's wallet row: the oldest request that needs its screenshot (`GET /payments/mine` is newest first). */
export function oldestNeedingScreenshot(payments: readonly PaymentDto[] | undefined): PaymentDto | null {
  if (!payments) return null;
  for (let index = payments.length - 1; index >= 0; index--) {
    if (needsScreenshot(payments[index])) return payments[index];
  }
  return null;
}
