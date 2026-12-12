/**
 * Unit tests for the manual top-up provider (API_CONTRACT §5.7, §7.9; ADR-09) after the owner's decision of
 * 2026-12-12 (no bank details in the apps): `topup.account` is optional. Unset, the provider stays on, shows no
 * account (null, never 503 TOPUP_ACCOUNT_NOT_CONFIGURED), and the legacy instructions leave out the bank lines;
 * set, everything reads as before. TOP-001, TOP-026, TOP-041.
 */
import type { TopupAccount } from '@smartfleet/shared-types';
import { BankManualProvider } from '../../src/modules/payments/providers/bank-manual.provider';
import type { SettingsService } from '../../src/modules/settings/settings.service';

/** The standard data's dummy company account (TEST_CASES.md), as the settings CLI stores it. */
const ACCOUNT: TopupAccount = {
  accountTitle: 'Smart Fleet (Pvt) Ltd',
  bankName: 'Test Bank',
  iban: 'PK00TEST0000000000000000',
  accountNumber: '0000000000',
};

/** A provider over a settings stand-in holding only `topup.account`. */
function provider(account: TopupAccount | null): BankManualProvider {
  const settings = {
    get: async (key: string) => {
      if (key !== 'topup.account') throw new Error(`unexpected setting ${key}`);
      return account;
    },
  };
  return new BankManualProvider(settings as unknown as SettingsService);
}

describe('BankManualProvider: the company account is optional (2026-12-12)', () => {
  it('stays on whether or not a company account is set', async () => {
    await expect(provider(null).enabled()).resolves.toBe(true);
    await expect(provider(ACCOUNT).enabled()).resolves.toBe(true);
  });

  it('TOP-001 gives null without a company account, never an error, and the account when it is set', async () => {
    await expect(provider(null).account()).resolves.toBeNull();
    await expect(provider(ACCOUNT).account()).resolves.toEqual(ACCOUNT);
  });

  it('TOP-041 the legacy instructions without a company account: no bank lines, then the reference and the receipt line', async () => {
    const instructions = await provider(null).instructions({ distributorId: 'd-1', amountPaisa: 500_000n, reference: 'AG-T001' });
    expect(instructions.account).toBeNull();
    expect(instructions.text).toBe(['Pay Rs 5,000 to the office in the usual way.', '', 'Use reference: AG-T001', 'Then upload your receipt below.'].join('\n'));
    expect(instructions.text).not.toMatch(/Bank:|Account title|IBAN|Account number|Transfer/);
    // Without an amount or a reference.
    expect((await provider(null).instructions({ distributorId: 'd-1' })).text).toBe(
      ['Pay the office in the usual way.', '', 'Then upload your receipt below.'].join('\n'),
    );
  });

  it('TOP-026 the legacy instructions with a company account are unchanged: the transfer and the bank lines', async () => {
    const instructions = await provider(ACCOUNT).instructions({ distributorId: 'd-1', amountPaisa: 500_000n, reference: 'AG-T001' });
    expect(instructions.account).toEqual(ACCOUNT);
    expect(instructions.text).toBe(
      [
        'Transfer Rs 5,000 to:',
        'Bank: Test Bank',
        'Account title: Smart Fleet (Pvt) Ltd',
        'IBAN: PK00TEST0000000000000000',
        'Account number: 0000000000',
        '',
        'Use reference: AG-T001',
        'Then upload your receipt below.',
      ].join('\n'),
    );
    expect((await provider(ACCOUNT).instructions({ distributorId: 'd-1' })).text.split('\n')[0]).toBe('Transfer the amount to:');
  });
});
