import { Injectable } from '@nestjs/common';
import type { TopupAccount } from '@smartfleet/shared-types';
import { formatRs } from '@smartfleet/shared-utils';
import { SettingsService } from '../../settings/settings.service';
import type { PaymentInstructions, PaymentProvider } from '../payment-provider.interface';

/**
 * The pilot's manual top-up (ADR-09): the shop pays, sends the payment screenshot, and the office approves the
 * request against the company bank app (TopupService). The company account is setting `topup.account`, set only by
 * the logged settings CLI; there is no fallback account in code. Since 2026-12-12 (the owner: no bank details in the
 * apps) the account is optional: while it is unset, no bank account is shown and the shop pays the office in the
 * usual way. Top-ups no longer close without it, so 503 TOPUP_ACCOUNT_NOT_CONFIGURED is no longer sent.
 */
@Injectable()
export class BankManualProvider implements PaymentProvider {
  readonly name = 'BANK_MANUAL' as const;
  readonly kind = 'MANUAL_REVIEW' as const;

  constructor(private readonly settings: SettingsService) {}

  /** Always on: a manual top-up needs no company account. */
  async enabled(): Promise<boolean> {
    return true;
  }

  /** The company account to show, or null while `topup.account` is unset (no bank account is shown). */
  async account(): Promise<TopupAccount | null> {
    const account = await this.settings.get('topup.account');
    if (!account) return null;
    return {
      accountTitle: account.accountTitle,
      bankName: account.bankName,
      iban: account.iban,
      accountNumber: account.accountNumber,
    };
  }

  /**
   * The installed app's steps. With a company account: "Transfer Rs 5,000 to:" and the bank lines, as before;
   * without one, only "Pay Rs 5,000 to the office in the usual way.". Then the reference and the receipt line.
   */
  async instructions(ctx: { distributorId: string; amountPaisa?: bigint; reference?: string }): Promise<PaymentInstructions> {
    const account = await this.account();
    const amount = ctx.amountPaisa === undefined ? null : formatRs(ctx.amountPaisa);
    const pay = account
      ? [
          amount === null ? 'Transfer the amount to:' : `Transfer ${amount} to:`,
          `Bank: ${account.bankName}`,
          `Account title: ${account.accountTitle}`,
          `IBAN: ${account.iban}`,
          `Account number: ${account.accountNumber}`,
        ]
      : [amount === null ? 'Pay the office in the usual way.' : `Pay ${amount} to the office in the usual way.`];
    const lines = [...pay, '', ...(ctx.reference ? [`Use reference: ${ctx.reference}`] : []), 'Then upload your receipt below.'];
    return { account, text: lines.join('\n') };
  }
}
