import type { TFunction } from 'i18next';
import {
  MESSAGE_FAIL_CODES,
  type ConfirmationNoAnswerSource,
  type ConfirmationView,
  type ConfirmSendDto,
  type MessageFailCode,
  type OrderDto,
} from '@smartfleet/shared-types';
import { deriveAnswerChip, normalizePkPhone, type WhenTranslate } from '@smartfleet/shared-utils';
import type { AnswerChipState } from '../../../ui/statusTables';
import { keepTogether } from '../../../ui/keepTogether';
import { lineTime } from '../shared/format';
import { answeredByLineOf, type AnsweredByLine } from './answeredBy';

/**
 * b1208 (changes 4–7; BUILD_SPEC U-29, U-30; confirm §2.8): the shop's customer answer card is view-only. The
 * driver sends the link at the door and the office resends it; the shop watches. Plain logic over the shared
 * types, so the API's unit tests can load it (`CustomerAnswer.tsx` only renders it). It never offers a send, a
 * share or a new link, and never a money line.
 *
 * The lines, in this order (U-30):
 * 1. the chip (+ the answer's time), from `deriveAnswerChip` ("Not confirmed" while a no-answer problem is open);
 * 2. who answered, with how it came (`answeredBy.ts`);
 * 3. the customer's note in quotes;
 * 4. while not answered, the last send ("WhatsApp to Sana · 4:12 pm"), or "Not sent yet" while waiting;
 * 5. the no-answer line ("Kashif finished without an answer", "No answer when the trip ended", "No answer, link
 *    expired"), also once the customer answered later;
 * 6. "The office will look into it." while a problem is open;
 * 7. "Link open until …" while waiting;
 * 8. while waiting, when the customer's main number isn't a mobile: "Customer's number looks wrong." with the
 *    tap row "Fix it", which opens Edit customer. Navigation only: a fixed number reaches the next send, because
 *    every send resolves the main number as it is then.
 */

/** The order's answer chip on the rows (S10): null when there is none, or for a link not needed (CANCELLED). */
export function answerChipOf(order: Pick<OrderDto, 'confirmation'>): AnswerChipState | null {
  const chip = deriveAnswerChip(order.confirmation ?? null);
  return chip === null || chip === 'CANCELLED' ? null : chip;
}

/**
 * b1208 review (OWN-4, owner rule 7): the order's answer came from another person, not the customer
 * (`confirmation.byOther`). The order rows (S10, Home) add the grey "Other person" chip beside the answer chip, so a
 * neighbour's "All received" never reads as the customer's own; the card says who it was.
 */
export function answeredByOther(order: Pick<OrderDto, 'confirmation'>): boolean {
  const confirmation = order.confirmation;
  return confirmation?.status === 'ANSWERED' && confirmation.byOther === true;
}

export type CardChip =
  | { kind: 'answer'; value: AnswerChipState; at: string | null }
  /** The reserved CANCELLED state: a grey "Not needed". */
  | { kind: 'notNeeded' };

export type CardLine =
  | { kind: 'answeredBy'; line: AnsweredByLine }
  | { kind: 'comment'; comment: string }
  | { kind: 'notSent' }
  | { kind: 'send'; send: ConfirmSendDto; customerName: string }
  | { kind: 'noAnswer'; source: ConfirmationNoAnswerSource; byName: string | null }
  | { kind: 'officeLooking' }
  | { kind: 'until'; at: string }
  /** Line 8: the main number isn't a mobile; the card adds the tap row "Fix it" (Edit customer). */
  | { kind: 'numberWrong' };

export interface CardModel {
  chip: CardChip;
  lines: CardLine[];
}

/** The customer as the order names them: only the main number is read (line 8). */
export interface CardClient {
  phone: string | null | undefined;
}

/** The card for a confirmation view and the order's customer, as it is now. */
export function cardModel(view: ConfirmationView, client: CardClient | null | undefined): CardModel {
  const derived = deriveAnswerChip({ status: view.status, response: view.response, caseOpen: view.caseOpen, noAnswer: view.noAnswer ?? null });
  if (derived === 'CANCELLED') return { chip: { kind: 'notNeeded' }, lines: [] };

  const answered = view.status === 'ANSWERED';
  const pending = view.status === 'PENDING';
  const chip: CardChip = { kind: 'answer', value: derived ?? 'PENDING', at: answered ? view.respondedAt : null };
  const lines: CardLine[] = [];

  if (answered) {
    const by = answeredByLineOf(view);
    if (by) lines.push({ kind: 'answeredBy', line: by });
    const comment = view.comment?.trim();
    if (comment) lines.push({ kind: 'comment', comment });
  } else if (view.lastSend) {
    lines.push({ kind: 'send', send: view.lastSend, customerName: view.customer.name });
  } else if (pending) {
    lines.push({ kind: 'notSent' });
  }
  // Line 5 is the record of how the step closed, so it stays once the customer answers later (U-30 puts no
  // "while not answered" on it, unlike line 4): the shop's problem row still says it while that problem is open.
  if (view.noAnswer) lines.push({ kind: 'noAnswer', source: view.noAnswer.source, byName: view.noAnswer.byName });
  if (view.caseOpen) lines.push({ kind: 'officeLooking' });
  if (pending) {
    lines.push({ kind: 'until', at: view.expiresAt });
    if (normalizePkPhone(client?.phone ?? null) === null) lines.push({ kind: 'numberWrong' });
  }
  return { chip, lines };
}

function failReason(code: string | null | undefined): MessageFailCode {
  return (MESSAGE_FAIL_CODES as readonly string[]).includes(code ?? '') ? (code as MessageFailCode) : 'UNKNOWN';
}

/** Who a send went to: "Sana", "Sana's second number", "Ali · other person", else the number. */
export function sendWho(send: ConfirmSendDto, customerName: string, t: TFunction): string {
  const to = send.to;
  if (!to) return customerName;
  switch (to.kind) {
    case 'MAIN':
      return t('confirm.who.MAIN', { name: to.name ?? customerName });
    case 'SECOND':
      return t('confirm.who.SECOND', { name: to.name ?? customerName });
    case 'OTHER':
      return t('confirm.who.OTHER', { name: to.name ?? keepTogether(to.phoneDisplay) });
    default:
      // A send logged before b1208 names only its number.
      return to.name ?? keepTogether(to.phoneDisplay);
  }
}

/** The last-send line: "WhatsApp to Sana · 4:12 pm", "Text to Ali · other person not sent · texts are off"… */
export function sendLineText(send: ConfirmSendDto, customerName: string, t: TFunction, when?: WhenTranslate, now: number = Date.now()): string {
  const time = lineTime(send.at, when, now);
  if (send.channel === 'COPY') return t('confirm.sent.COPY', { time });
  if (send.channel === 'OTHER_APP') return t('confirm.sent.OTHER_APP', { time });
  const who = sendWho(send, customerName, t);
  if (send.channel === 'WHATSAPP') return t('confirm.sent.WHATSAPP', { who, time });
  switch (send.state) {
    case 'SENDING':
      return t('confirm.sending', { who });
    case 'NOT_SENT':
      return send.reason === 'LOST' ? t('confirm.textLost', { who }) : t('confirm.textOff', { who });
    case 'FAILED':
      return t('confirm.textFailed', { who, reason: t(`confirm.smsFailReason.${failReason(send.reason)}`) });
    default:
      return t('confirm.sent.SMS', { who, time });
  }
}

/** The words of a line; `answeredBy` has its own (`answeredByWords`), and line 8 adds the "Fix it" row. */
export function cardLineText(line: Exclude<CardLine, { kind: 'answeredBy' }>, t: TFunction, when?: WhenTranslate, now: number = Date.now()): string {
  switch (line.kind) {
    case 'comment':
      return t('confirm.comment', { comment: line.comment });
    case 'notSent':
      return t('confirm.notSent');
    case 'send':
      return sendLineText(line.send, line.customerName, t, when, now);
    case 'noAnswer':
      if (line.source === 'DRIVER') return line.byName ? t('confirm.noAnswer.DRIVER', { driver: line.byName }) : t('confirm.noAnswer.driverUnknown');
      return t(`confirm.noAnswer.${line.source}`);
    case 'officeLooking':
      return t('confirm.officeWillCheck');
    case 'until':
      return t('confirm.until', { time: lineTime(line.at, when, now) });
    case 'numberWrong':
      return t('confirm.card.numberWrong');
  }
}
