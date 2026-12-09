import type { ConfirmationRecipientOption, ConfirmationView, ConfirmSendChannel } from '@smartfleet/shared-types';
import { normalizePkPhone } from '@smartfleet/shared-utils';
import type { SendConfirmationInput } from '@smartfleet/shared-validation';
import i18n from '../../../i18n';
import { formatPhone } from '../../../i18n/format';

/**
 * "Resend link…" (b1208 confirm §2.9, U-21, U-25; MSG-021): the office sends the customer link again, as many times
 * as it wants, to whoever should get it and however it should go.
 * - **Send to**: one card per row of `ConfirmationView.recipientOptions` (the customer, the second number, the saved
 *   other people; a wrong or staff number is shown but can't be picked), then "Someone else" (a name and a number,
 *   sent as NEW in the same call). It is hidden for "Copy link", which carries the order's own link.
 * - **How**: Text message (off with "Texts are off" when the pick can't get a text now, `smsOk`) · WhatsApp · Copy link.
 * - One main button named by the choice: "Send text" / "Open WhatsApp" / "Copy link".
 * No React or HTTP here (`__tests__/b1208-answer.spec.ts`, `__tests__/b1208-resend-review.spec.ts`). Never money.
 *
 * b1208 review: "Someone else" is never given the other numbers' `smsOk` (RV-WEB-2: test mode texts only the team
 * phones, so it differs per number); a text to a typed number is checked with the server first (`needsTextCheck`).
 * Once a send succeeded but the browser blocked the copy or the new tab, the main button copies or opens that same
 * link again and never sends a second time (RV-WEB-8, `primaryAction`).
 */

/** The "Someone else" card's value: no option uses it ('MAIN', 'SECOND' or a contact id). */
export const SOMEONE_ELSE = 'NEW';

export type ResendHow = ConfirmSendChannel;

/** The How choices, in the dialog's order. */
export const RESEND_HOWS: readonly ResendHow[] = ['SMS', 'WHATSAPP', 'COPY'];

/** One Send to card. */
export interface ResendCard {
  value: string;
  label: string;
  description: string | null;
  disabled: boolean;
  disabledReason: string | null;
}

function optionsOf(view: Pick<ConfirmationView, 'recipientOptions'>): readonly ConfirmationRecipientOption[] {
  return view.recipientOptions ?? [];
}

/** The number of an option as the website writes it, "+92 300 1234567" (the stored text when it isn't a mobile). */
function phoneOf(option: Pick<ConfirmationRecipientOption, 'phoneE164' | 'phoneDisplay'>): string {
  return formatPhone(option.phoneE164 ?? option.phoneDisplay);
}

/**
 * The Send to cards: "Sana" · "Customer · +92 300 1234567"; "Second number" · "+92 321 7654321"; "Ali" · "Other
 * person · +92 301 2345678"; a wrong or staff number disabled with "Number looks wrong" / "Staff number"; then
 * "Someone else" last.
 */
export function recipientCards(view: Pick<ConfirmationView, 'recipientOptions'>): ResendCard[] {
  const t = i18n.t;
  const cards = optionsOf(view).map((option): ResendCard => {
    const phone = phoneOf(option);
    const blocked = option.blocked ? t(`orders:answer.resend.blocked.${option.blocked}`) : null;
    switch (option.kind) {
      case 'MAIN':
        return {
          value: option.key,
          label: option.name?.trim() || phone,
          description: t('orders:answer.resend.customer', { phone }),
          disabled: blocked !== null,
          disabledReason: blocked,
        };
      case 'SECOND':
        return { value: option.key, label: t('orders:answer.resend.second'), description: phone, disabled: blocked !== null, disabledReason: blocked };
      default:
        return {
          value: option.key,
          label: option.name?.trim() || phone,
          description: t('orders:answer.resend.other', { phone }),
          disabled: blocked !== null,
          disabledReason: blocked,
        };
    }
  });
  cards.push({
    value: SOMEONE_ELSE,
    label: t('orders:answer.resend.someoneElse'),
    description: t('orders:answer.resend.someoneElseHint'),
    disabled: false,
    disabledReason: null,
  });
  return cards;
}

/** The option behind a picked card; null for "Someone else" or nothing picked. */
export function pickedOption(view: Pick<ConfirmationView, 'recipientOptions'>, pick: string | null): ConfirmationRecipientOption | null {
  if (!pick || pick === SOMEONE_ELSE) return null;
  return optionsOf(view).find((option) => option.key === pick) ?? null;
}

/**
 * The card picked when the dialog opens: the server's `defaultRecipientKey` (the last usable recipient of this
 * order, else the customer, else the second number) while it can be picked, else the first that can; else none.
 */
export function defaultPick(view: Pick<ConfirmationView, 'recipientOptions' | 'defaultRecipientKey'>): string | null {
  const usable = optionsOf(view).filter((option) => option.blocked === null);
  const preferred = usable.find((option) => option.key === view.defaultRecipientKey);
  return (preferred ?? usable[0])?.key ?? null;
}

/**
 * RV-WEB-2: what the server said about the number typed for "Someone else" (`POST …/confirmation/recipients`
 * answers its `smsOk`), keyed by that number in E.164.
 */
export interface SomeoneCheck {
  phone: string;
  smsOk: boolean;
}

/** The check of the number typed now; null before any, or when it was made for another number. */
export function checkOf(check: SomeoneCheck | null, someone: SomeoneElseInput): SomeoneCheck | null {
  const phone = normalizePkPhone(someone.phone);
  return check !== null && phone !== null && check.phone === phone ? check : null;
}

/**
 * Whether Text message can be chosen for the pick (U-22 `smsOk`). A listed card: its own `smsOk`. "Someone else"
 * (RV-WEB-2): `smsOk` is per number (in test mode only the team phones get texts), so it is never guessed from the
 * numbers this order lists: Text can be chosen until the server has said this number can't get one (`check`).
 */
export function textOk(view: Pick<ConfirmationView, 'recipientOptions'>, pick: string | null, check: SomeoneCheck | null = null): boolean {
  if (pick === SOMEONE_ELSE) return check?.smsOk ?? true;
  return pickedOption(view, pick)?.smsOk ?? false;
}

/**
 * RV-WEB-2: a text to "Someone else" asks the server about the number first (it resolves and saves the person, as
 * the send would, and answers whether a text can reach them); nothing is sent when it can't. Only the server's "yes"
 * for this number skips the question: a "no" is asked again (the number typed away and back with Text picked in
 * between must never send). Listed cards already carry their own `smsOk`; other channels don't depend on it.
 */
export function needsTextCheck(how: ResendHow, pick: string | null, check: SomeoneCheck | null): boolean {
  return how === 'SMS' && pick === SOMEONE_ELSE && check?.smsOk !== true;
}

/** One How card. */
export interface HowChoice {
  value: ResendHow;
  label: string;
  disabled: boolean;
  disabledReason: string | null;
}

/** Text message (off with "Texts are off" when no text can go to the pick) · WhatsApp · Copy link. */
export function howChoices(view: Pick<ConfirmationView, 'recipientOptions'>, pick: string | null, check: SomeoneCheck | null = null): HowChoice[] {
  const t = i18n.t;
  const smsOk = pick === null ? optionsOf(view).some((option) => option.smsOk) : textOk(view, pick, check);
  return RESEND_HOWS.map((how) => {
    const off = how === 'SMS' && !smsOk;
    return { value: how, label: t(`orders:answer.resend.channel.${how}`), disabled: off, disabledReason: off ? t('orders:answer.resend.textsOff') : null };
  });
}

/** The How picked when the dialog opens or the pick changes: a text when one can go, else WhatsApp. */
export function defaultHow(view: Pick<ConfirmationView, 'recipientOptions'>, pick: string | null, check: SomeoneCheck | null = null): ResendHow {
  return textOk(view, pick, check) ? 'SMS' : 'WHATSAPP';
}

/** Keeps the How unless it is a text the new pick can't get. */
export function howFor(
  view: Pick<ConfirmationView, 'recipientOptions'>,
  pick: string | null,
  how: ResendHow,
  check: SomeoneCheck | null = null,
): ResendHow {
  return how === 'SMS' && !textOk(view, pick, check) ? 'WHATSAPP' : how;
}

/** The main button, named by the choice: "Send text", "Open WhatsApp" or "Copy link". */
export function primaryLabel(how: ResendHow): string {
  return i18n.t(`orders:answer.resend.primary.${how}`);
}

/** What the office typed for "Someone else". `phone` is what PhoneInput holds (E.164 once complete). */
export interface SomeoneElseInput {
  name: string;
  phone: string;
}

/** What the dialog says when the main button is pressed with something missing. */
export interface ResendProblems {
  pick?: string;
  name?: string;
  phone?: string;
}

/**
 * The send's body (`sendConfirmationSchema`), or what to fix first. Copy link sends no recipient (the order's own
 * link); a listed card is MAIN, SECOND or OTHER by its contact id; "Someone else" is NEW with the name and the number,
 * which the server saves on the customer in the same call (a staff number or a wrong one is refused there).
 */
export function resendBody(
  view: Pick<ConfirmationView, 'recipientOptions'>,
  how: ResendHow,
  pick: string | null,
  someone: SomeoneElseInput,
): { body: SendConfirmationInput; problems: null } | { body: null; problems: ResendProblems } {
  const t = i18n.t;
  if (how === 'COPY') return { body: { channel: 'COPY' }, problems: null };
  if (pick === SOMEONE_ELSE) {
    const name = someone.name.trim();
    const phone = normalizePkPhone(someone.phone);
    const problems: ResendProblems = {};
    if (!name) problems.name = t('orders:answer.resend.nameMissing');
    if (!phone) problems.phone = t('orders:answer.resend.phoneInvalid');
    if (!name || !phone) return { body: null, problems };
    return { body: { channel: how, recipient: { kind: 'NEW', name, phone } }, problems: null };
  }
  const option = pickedOption(view, pick);
  if (!option || option.blocked !== null) return { body: null, problems: { pick: t('orders:answer.resend.pickFirst') } };
  if (option.kind === 'MAIN') return { body: { channel: how, recipient: { kind: 'MAIN' } }, problems: null };
  if (option.kind === 'SECOND') return { body: { channel: how, recipient: { kind: 'SECOND' } }, problems: null };
  if (!option.contactId) return { body: null, problems: { pick: t('orders:answer.resend.pickFirst') } };
  return { body: { channel: how, recipient: { kind: 'OTHER', contactId: option.contactId } }, problems: null };
}

/** Who the toast names: the picked person's name, else the number. */
export function recipientWho(view: Pick<ConfirmationView, 'recipientOptions'>, pick: string | null, someone: SomeoneElseInput): string {
  if (pick === SOMEONE_ELSE) return someone.name.trim() || formatPhone(someone.phone);
  const option = pickedOption(view, pick);
  if (!option) return '';
  if (option.kind === 'SECOND') return phoneOf(option);
  return option.name?.trim() || phoneOf(option);
}

/** "Text sent to Sana", "WhatsApp opened for Sana" or "Link copied". */
export function sentToast(how: ResendHow, who: string): string {
  return how === 'COPY' ? i18n.t('orders:answer.resend.toast.COPY') : i18n.t(`orders:answer.resend.toast.${how}`, { who });
}

/** RV-WEB-2: the line after a check found that no text can reach the typed number: "Texts can't go to Ali now. …". */
export function noTextLine(who: string): string {
  return i18n.t('orders:answer.resend.noText', { who });
}

/**
 * RV-WEB-8: a send that succeeded while the browser blocked its last step, so the dialog stays open with the link:
 * the clipboard refused it (Copy link) or the new tab was blocked (WhatsApp).
 */
export type ResendHandoff = { how: 'COPY'; url: string } | { how: 'WHATSAPP'; url: string };

/**
 * What the main button does (RV-WEB-8): send; or, once a send succeeded and its link is in hand, copy it or open it
 * again, with no request. The send is done: another press would write a second send to the log. A new choice of
 * Send to or How (or other Someone else details) drops the handoff and sends again.
 */
export function primaryAction(handoff: ResendHandoff | null): 'SEND' | 'COPY_AGAIN' | 'OPEN_AGAIN' {
  if (!handoff) return 'SEND';
  return handoff.how === 'COPY' ? 'COPY_AGAIN' : 'OPEN_AGAIN';
}
