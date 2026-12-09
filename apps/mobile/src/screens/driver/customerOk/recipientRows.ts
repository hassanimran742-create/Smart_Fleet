import type { TFunction } from 'i18next';
import type { ConfirmationRecipientInput, ConfirmationRecipientOption } from '@smartfleet/shared-types';
import { normalizePkPhone } from '@smartfleet/shared-utils';
import type { AnswerChipState } from '../../../ui';
import { keepTogether } from '../../../ui/keepTogether';

/**
 * b1208 (contacts §2.15, U-21; BUILD_SPEC §5.1): who gets the customer's link, as plain logic the API's unit tests
 * load (MSG-041). The rows come from the view (`ConfirmationView.recipientOptions`, `defaultRecipientKey`): the
 * server decides who a number is and whether it can be used. `RecipientSheet.tsx`, `RecipientRow.tsx` and
 * `SomeoneElseSheet.tsx` only render these.
 */

/** The last row of the "Send to" sheet: a person not listed yet. */
export const SOMEONE_ELSE = 'SOMEONE_ELSE';

/** "Someone else": one tap fills the name. */
export const SOMEONE_QUICK = ['FAMILY', 'NEIGHBOUR', 'GUARD', 'WORKER'] as const;
export type SomeoneQuick = (typeof SOMEONE_QUICK)[number];

/** True when the option can be sent to: the server didn't block it (a wrong main number, a staff number). */
export function isUsable(option: Pick<ConfirmationRecipientOption, 'blocked'> | null | undefined): boolean {
  return !!option && option.blocked === null;
}

/**
 * Who the link goes to now: the driver's own pick for this order (kept for the app run) while the view still has
 * it usable (a person just saved through "Someone else" counts until the view lists them), else the view's default
 * (the last usable recipient of this order, else the main number, else the second), else nobody: then "Send on
 * WhatsApp" opens the sheet.
 */
export function chosenRecipient(
  options: readonly ConfirmationRecipientOption[],
  kept: ConfirmationRecipientOption | null,
  defaultKey: string | null | undefined,
): ConfirmationRecipientOption | null {
  if (kept) {
    const fresh = options.find((option) => option.key === kept.key) ?? kept;
    if (isUsable(fresh)) return fresh;
  }
  const byDefault = defaultKey ? options.find((option) => option.key === defaultKey) : undefined;
  return byDefault && isUsable(byDefault) ? byDefault : null;
}

/** The send's `recipient` for an option: MAIN, SECOND, or the saved person; null for a person without an id. */
export function recipientInput(option: Pick<ConfirmationRecipientOption, 'kind' | 'contactId'>): ConfirmationRecipientInput | null {
  if (option.kind === 'MAIN') return { kind: 'MAIN' };
  if (option.kind === 'SECOND') return { kind: 'SECOND' };
  return option.contactId ? { kind: 'OTHER', contactId: option.contactId } : null;
}

/** The "Send to" row of the step: "To Sana · 0300 1234567", with "Second number" / "Other person" under it. */
export function recipientLine(
  option: ConfirmationRecipientOption | null,
  customerName: string,
  t: TFunction,
): { title: string; subtitle: string | null } {
  if (!option) return { title: t('driver.ok.pick'), subtitle: null };
  const phone = keepTogether(option.phoneDisplay);
  // The second number is the customer's own: their name, like the main one.
  let name: string;
  if (option.kind === 'OTHER') name = option.name ?? phone;
  else if (option.kind === 'MAIN') name = option.name ?? customerName;
  else name = customerName;
  return {
    title: t('driver.ok.to', { name, phone }),
    subtitle: option.kind === 'SECOND' ? t('driver.ok.kind.SECOND') : option.kind === 'OTHER' ? t('driver.ok.kind.OTHER') : null,
  };
}

/** One row of the "Send to" sheet. */
export interface RecipientSheetRow {
  /** The option's key ('MAIN', 'SECOND', a contact id), or SOMEONE_ELSE. */
  key: string;
  option: ConfirmationRecipientOption | null;
  /** MAIN and SECOND first; then "Other people"; then the "Someone else" action. */
  section: 'CUSTOMER' | 'OTHERS' | 'ACTION';
  title: string;
  subtitle: string | null;
  /** A blocked row's chip ("Number looks wrong", "Staff number"); such a row can't be picked. */
  blocked: string | null;
  /** An other person's last answer, as its chip. */
  answer: AnswerChipState | null;
  /** The current pick: the tick. */
  selected: boolean;
}

/**
 * The "Send to" sheet's rows (BUILD_SPEC §5.1, contacts §2.15): the main number "{{phone}} · Customer", the second
 * number, then "Other people" ("{{phone}} · Other person", with what they answered last); a blocked row says why
 * and can't be picked; the current pick is ticked; "Someone else" always comes last.
 */
export function recipientRows(
  options: readonly ConfirmationRecipientOption[],
  selectedKey: string | null,
  customerName: string,
  t: TFunction,
): RecipientSheetRow[] {
  const rows: RecipientSheetRow[] = [];
  const blockedWords = (option: ConfirmationRecipientOption): string | null =>
    option.blocked === 'INVALID_NUMBER' ? t('driver.ok.sheet.badNumber') : option.blocked === 'STAFF' ? t('driver.ok.sheet.staff') : null;
  for (const option of options) {
    const phone = keepTogether(option.phoneDisplay);
    const base = { key: option.key, option, blocked: blockedWords(option), selected: option.key === selectedKey && isUsable(option) };
    if (option.kind === 'MAIN') {
      rows.push({ ...base, section: 'CUSTOMER', title: option.name ?? customerName, subtitle: t('driver.ok.sheet.customer', { phone }), answer: null });
    } else if (option.kind === 'SECOND') {
      rows.push({ ...base, section: 'CUSTOMER', title: t('driver.ok.sheet.second'), subtitle: phone, answer: null });
    } else {
      rows.push({ ...base, section: 'OTHERS', title: option.name ?? phone, subtitle: t('driver.ok.sheet.other', { phone }), answer: option.lastAnswer ?? null });
    }
  }
  // The customer's own numbers first, then the other people, in the server's order.
  const ordered = [...rows.filter((row) => row.section === 'CUSTOMER'), ...rows.filter((row) => row.section === 'OTHERS')];
  ordered.push({
    key: SOMEONE_ELSE,
    option: null,
    section: 'ACTION',
    title: t('driver.ok.sheet.someoneElse'),
    subtitle: null,
    blocked: null,
    answer: null,
    selected: false,
  });
  return ordered;
}

/** "Someone else" before it is sent: a name (typed or one tap) and a Pakistani mobile number. */
export function someoneElseProblems(name: string, phone: string): { name: boolean; phone: boolean } {
  return { name: name.trim().length === 0, phone: normalizePkPhone(phone) === null };
}

/**
 * Where a refusal of "Use this number" shows (contacts §2.15): a number the server refuses (not a mobile, a staff
 * number) under the number; a link that closed meanwhile closes the sheet with a toast; anything else on the line
 * above the button ("Not sent. Tap again." when there was no answer).
 */
export function someoneElseErrorPlace(code: string): 'PHONE' | 'CLOSE' | 'LINE' {
  if (code === 'CLIENT_PHONE_INVALID' || code === 'CLIENT_PHONE_IS_STAFF') return 'PHONE';
  if (code === 'CONFIRM_CLOSED' || code === 'SCAN_TRIP_CLOSED') return 'CLOSE';
  return 'LINE';
}
