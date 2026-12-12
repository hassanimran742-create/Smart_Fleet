import type { PayerChannel, PaymentDto, TopupAccount } from '@smartfleet/shared-types';
import i18n from '../../i18n';

/** How the distributor says they paid, in words ("Easypaisa"); null when they didn't say. */
export function channelWords(channel: PayerChannel | null | undefined): string | null {
  return channel ? i18n.t(`topups:channel.${channel}`) : null;
}

/**
 * b1208 (uploads §2.7, TOP-038): a request being checked that waits for the shop's payment screenshot
 * (`needsProof`): the row shows "No screenshot" instead of Review and never gets the late tint (the wait is the
 * shop's), and the drawer can't approve it yet. An older server never sends `needsProof`: no request waits then.
 */
export function waitingForProof(row: Pick<PaymentDto, 'status' | 'needsProof'>): boolean {
  return row.status === 'PENDING' && row.needsProof === true;
}

/** "Ali Raza · Easypaisa" (UX_ADMIN §2.2 "Paid from"): the payer and the channel, whichever are known. */
export function paidFromWords(payment: Pick<PaymentDto, 'payerName' | 'payerChannel'>): string {
  const name = payment.payerName?.trim() || null;
  const channel = channelWords(payment.payerChannel);
  if (name && channel) return i18n.t('topups:paidFrom', { name, channel });
  return name ?? channel ?? i18n.t('topups:table.none');
}

/**
 * The review drawer's company account line, "Smart Fleet (Pvt) Ltd · Test Bank · ending 0000"; null while setting
 * `topup.account` is unset. Since 2026-12-12 that is normal (the owner shows no bank details): shops pay the office
 * in the usual way and send a screenshot, so the drawer shows no line and no warning.
 */
export function accountWords(account: TopupAccount | null): string | null {
  if (!account) return null;
  const last4 = (account.accountNumber || account.iban).replace(/\s+/g, '').slice(-4);
  return i18n.t('topups:drawer.bank.account', { accountTitle: account.accountTitle, bankName: account.bankName, last4 });
}
