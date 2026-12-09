import { describe, expect, it, jest } from '@jest/globals';
import type { ConfirmationRecipientOption, ConfirmationView } from '@smartfleet/shared-types';
import {
  checkOf,
  defaultHow,
  howChoices,
  howFor,
  needsTextCheck,
  noTextLine,
  primaryAction,
  recipientWho,
  resendBody,
  SOMEONE_ELSE,
  textOk,
} from '../answer/resendModel';

// The app's i18n reads `import.meta`; the test stands in a real i18next with the same English resources (hoisted).
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());

/**
 * The b1208 review's fixes to "Resend link…" (office website findings WEB-2 and WEB-8), on the dialog's own model:
 * the reviewer's probe (`zz-rv4-resend.probe.ts`) with its expectations turned to the fixed behaviour. The dialog
 * itself is covered by `b1208-resend-dialog.spec.ts`.
 */

function option(over: Partial<ConfirmationRecipientOption>): ConfirmationRecipientOption {
  return {
    key: 'MAIN',
    kind: 'MAIN',
    contactId: null,
    name: 'Sana',
    phoneE164: '+923001234567',
    phoneDisplay: '0300 1234567',
    blocked: null,
    smsOk: true,
    lastAnswer: null,
    sent: null,
    ...over,
  };
}

function viewWith(options: ConfirmationRecipientOption[]): Pick<ConfirmationView, 'recipientOptions'> {
  return { recipientOptions: options };
}

const smsChoice = (view: Pick<ConfirmationView, 'recipientOptions'>, check: Parameters<typeof howChoices>[2] = null) =>
  howChoices(view, SOMEONE_ELSE, check).find((choice) => choice.value === 'SMS')!;

describe('RV-WEB-2 "Someone else" by text: the typed number is asked about, never guessed from the listed ones', () => {
  it('MSG-043 RV-WEB-2 test mode with a real SMS company, a customer who is no team phone: Text stays open for a typed team phone', () => {
    // The server: smsOk false for the customer's number (not on the allowlist); it is true for a team phone.
    const view = viewWith([option({ smsOk: false })]);
    expect(smsChoice(view)).toMatchObject({ disabled: false, disabledReason: null });
    expect(howFor(view, SOMEONE_ELSE, 'SMS')).toBe('SMS');
    // Before anything is sent the number is checked with the server…
    expect(needsTextCheck('SMS', SOMEONE_ELSE, null)).toBe(true);
    // …which says a text can reach the team phone: Text stays, and the text goes without asking again.
    const team = { name: 'Team', phone: '+923009999999' };
    const check = checkOf({ phone: '+923009999999', smsOk: true }, team);
    expect(textOk(view, SOMEONE_ELSE, check)).toBe(true);
    expect(needsTextCheck('SMS', SOMEONE_ELSE, check)).toBe(false);
    expect(resendBody(view, 'SMS', SOMEONE_ELSE, team).body).toEqual({ channel: 'SMS', recipient: { kind: 'NEW', name: 'Team', phone: '+923009999999' } });
  });

  it('MSG-043 RV-WEB-2 a listed team phone gives a typed number nothing: its text is checked first, and when it can\'t go, Text is off', () => {
    const view = viewWith([option({ smsOk: true })]);
    const someone = { name: 'Ali', phone: '+923012345678' };
    // Never sent straight away, whatever the listed numbers say.
    expect(needsTextCheck('SMS', SOMEONE_ELSE, checkOf(null, someone))).toBe(true);
    // The server: no text can reach Ali's number now. Text is off for it, How turns to WhatsApp, and the dialog says
    // nothing was sent (never "Text sent to Ali").
    const no = checkOf({ phone: '+923012345678', smsOk: false }, someone);
    expect(smsChoice(view, no)).toMatchObject({ disabled: true, disabledReason: 'Texts are off' });
    // Only the server's "yes" lets a text go without asking; a "no" is asked again, never sent as it stands.
    expect(needsTextCheck('SMS', SOMEONE_ELSE, no)).toBe(true);
    expect(howFor(view, SOMEONE_ELSE, 'SMS', no)).toBe('WHATSAPP');
    expect(defaultHow(view, SOMEONE_ELSE, no)).toBe('WHATSAPP');
    expect(noTextLine(recipientWho(view, SOMEONE_ELSE, someone))).toBe("Texts can't go to Ali now. Nothing was sent.");
    // Another number typed: that answer no longer counts; the new number is checked again.
    const other = { name: 'Ali', phone: '+923012345679' };
    expect(checkOf({ phone: '+923012345678', smsOk: false }, other)).toBeNull();
    expect(smsChoice(view, checkOf({ phone: '+923012345678', smsOk: false }, other)).disabled).toBe(false);
  });

  it('MSG-043 RV-WEB-2 listed cards keep their own smsOk, and other channels are never checked', () => {
    const view = viewWith([option({ smsOk: false }), option({ key: 'SECOND', kind: 'SECOND', name: null, phoneE164: '+923217654321', smsOk: true })]);
    expect(textOk(view, 'MAIN')).toBe(false);
    expect(textOk(view, 'SECOND')).toBe(true);
    expect(needsTextCheck('SMS', 'MAIN', null)).toBe(false);
    expect(needsTextCheck('WHATSAPP', SOMEONE_ELSE, null)).toBe(false);
    expect(needsTextCheck('COPY', SOMEONE_ELSE, null)).toBe(false);
  });
});

describe('RV-WEB-8 a press after a blocked copy or tab never sends again', () => {
  it('MSG-043 RV-WEB-8 once the link is in hand, the main button copies or opens it again instead of sending', () => {
    expect(primaryAction(null)).toBe('SEND');
    expect(primaryAction({ how: 'COPY', url: 'https://example.test/c/TOKEN' })).toBe('COPY_AGAIN');
    expect(primaryAction({ how: 'WHATSAPP', url: 'https://wa.me/923001234567?text=x' })).toBe('OPEN_AGAIN');
  });
});
