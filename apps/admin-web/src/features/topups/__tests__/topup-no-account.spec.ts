import { describe, expect, it, jest } from '@jest/globals';
import i18n from '../../../i18n';
import { accountWords } from '../words';

// The app's i18n reads `import.meta`; the test stands in a real i18next with the same English resources (hoisted).
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());

/**
 * The owner, 2026-12-12: no bank details in the apps; shops pay the office in the usual way, send the payment
 * screenshot, and the office approves it. `topup.account` stays an optional, CLI-only setting: unset is a normal
 * state, so neither Settings nor the top-up drawer warns about it, and a set account shows as before.
 */
describe('TOP-043 the office website with no company account: no warning, and the account line only when one is set', () => {
  it('TOP-043 the review drawer shows the account line only for a set account', () => {
    expect(accountWords(null)).toBeNull();
    expect(
      accountWords({ accountTitle: 'Smart Fleet (Pvt) Ltd', bankName: 'Test Bank', iban: 'PK00TEST0000000000000000', accountNumber: '0000000000' }),
    ).toBe('Smart Fleet (Pvt) Ltd · Test Bank · ending 0000');
    // No account number: the IBAN's last four, spaces ignored.
    expect(accountWords({ accountTitle: 'Smart Fleet (Pvt) Ltd', bankName: 'Test Bank', iban: 'PK00 TEST 0000 0000 0000 1234', accountNumber: '' })).toBe(
      'Smart Fleet (Pvt) Ltd · Test Bank · ending 1234',
    );
    // The old "isn't set. Ask the tech team." line is gone.
    expect(i18n.exists('topups:drawer.bank.accountMissing')).toBe(false);
  });

  it('TOP-043 Settings says in plain words that shops see no bank account and send a screenshot, not that top-ups are closed', () => {
    const none = i18n.t('settings:account.none');
    expect(none).toBe('Shops see no bank account. They send a screenshot of their payment.');
    expect(none.split(/\s+/).length).toBeLessThanOrEqual(12);
    expect(none).not.toMatch(/can't top up|closed|tech team/i);
    expect(i18n.exists('settings:account.missing')).toBe(false);
  });
});
