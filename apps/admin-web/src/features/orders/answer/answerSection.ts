import type { AnswerChipValue, ConfirmationReplyDto, ConfirmationView, ConfirmSendDto } from '@smartfleet/shared-types';
import { deriveAnswerChip, normalizePkPhone } from '@smartfleet/shared-utils';
import i18n from '../../../i18n';
import { formatPhone } from '../../../i18n/format';
import { whenText } from '../format';

/**
 * The order drawer's "Customer answer" section in words (b1208 U-30, confirm §2.9, contacts §2.16), from
 * `GET /orders/:id/confirmation`. Lines, in this order:
 * 1. the chip (`deriveAnswerChip`, incl. "Not confirmed") and the time;
 * 2. who answered, always with how it came ("From the customer's number · WhatsApp link", "Confirmed by other
 *    person: Ali · +92 301 2345678 · text reply", "On the order's own link");
 * 3. the comment;
 * 4. the no-answer line ("Kashif finished without answer", "No answer by trip end", "No answer, link expired");
 * 5. the last send, then the muted "Driver sent 2 of 5"; while the link is open, "Link open until …".
 * Then the buttons: "Resend link…" while the link is open; "Make a new link…" while it is open or expired without
 * an answer (on an expired link it is the section's main button and opens the link again, U-25); "Test text
 * reply…" on a test server. The section only renders these; no React or HTTP here
 * (`__tests__/b1208-answer.spec.ts`). Never money.
 */

/** The chip, by the one rule of every app (U-29); null when there is nothing to show. */
export function answerChip(view: Pick<ConfirmationView, 'status' | 'response' | 'caseOpen' | 'noAnswer'>): AnswerChipValue | null {
  return deriveAnswerChip(view);
}

/** Who answered, and how. `other` lines are an other person's answer, which the section marks with the warning sign. */
export interface AnsweredByLine {
  text: string;
  other: boolean;
}

/** Line 2: who answered, always with how it came; null until answered (or from an older server). */
export function answeredByLine(view: Pick<ConfirmationView, 'status' | 'answeredBy'>): AnsweredByLine | null {
  const by = view.answeredBy;
  if (view.status !== 'ANSWERED' || !by) return null;
  const t = i18n.t;
  if (by.kind === null) return { text: t('orders:answer.by.NONE'), other: false };
  const via = t(`orders:answer.via.${by.source}`);
  if (by.kind === 'MAIN') return { text: t('orders:answer.by.MAIN', { via }), other: false };
  if (by.kind === 'SECOND') return { text: t('orders:answer.by.SECOND', { via }), other: false };
  const phone = formatPhone(by.phoneE164);
  const name = by.name?.trim();
  return {
    text: name ? t('orders:answer.by.OTHER', { name, phone, via }) : t('orders:answer.by.OTHER_UNNAMED', { phone, via }),
    other: true,
  };
}

/** Line 4: how the step closed without an answer, with when; null while it hasn't. */
export function noAnswerLine(view: Pick<ConfirmationView, 'noAnswer'>, now: number = Date.now()): string | null {
  const mark = view.noAnswer;
  if (!mark) return null;
  const t = i18n.t;
  const time = whenText(mark.at, now);
  switch (mark.source) {
    case 'DRIVER':
      return mark.byName?.trim()
        ? t('orders:answer.noAnswer.DRIVER', { name: mark.byName.trim(), time })
        : t('orders:answer.noAnswer.DRIVER_UNNAMED', { time });
    case 'TRIP_FINISHED':
      return t('orders:answer.noAnswer.TRIP_FINISHED', { time });
    case 'LINK_EXPIRED':
      return t('orders:answer.noAnswer.LINK_EXPIRED', { time });
    default:
      return null;
  }
}

/** A failed text's reason in words (CUSTOMER_PAGE §8); an unknown code reads "something went wrong". */
function failReason(code: string | null): string {
  switch (code) {
    case 'INVALID_NUMBER':
    case 'REJECTED':
    case 'TIMEOUT':
    case 'AUTH':
    case 'UNAVAILABLE':
      return i18n.t(`orders:answer.failReason.${code}`);
    default:
      return i18n.t('orders:answer.failReason.UNKNOWN');
  }
}

/** Who a send went to: "Sana (+92 300 1234567)", "Ali, other person (+92 301 2345678)", or the number alone. */
function toWords(to: NonNullable<ConfirmSendDto['to']>): string {
  const phone = formatPhone(to.phoneDisplay);
  const name = to.name?.trim();
  if (!name) return phone;
  return to.kind === 'OTHER' ? i18n.t('orders:answer.send.toOther', { name, phone }) : i18n.t('orders:answer.send.to', { name, phone });
}

/** How it went out: "WhatsApp to Sana (+92 300 1234567)", "Text to …", "Link copied", "Shared from the shop app". */
function howWords(send: ConfirmSendDto): string {
  const t = i18n.t;
  if ((send.channel === 'WHATSAPP' || send.channel === 'SMS') && send.to) {
    return t(`orders:answer.send.how.${send.channel}`, { to: toWords(send.to) });
  }
  return t(`orders:answer.send.howNoTo.${send.channel}`);
}

/** Who sent it: "by Kashif (driver)", "by Owner", "sent by itself at delivery". */
function byWords(send: ConfirmSendDto): string {
  const name = send.by.name?.trim();
  return name && send.by.role !== 'SYSTEM'
    ? i18n.t(`orders:answer.send.by.${send.by.role}`, { name })
    : i18n.t(`orders:answer.send.byUnnamed.${send.by.role}`);
}

/** What became of it, only when it didn't simply go: "sending…", "not sent: texts are off", "didn't send: …". */
function stateWords(send: ConfirmSendDto): string | null {
  const t = i18n.t;
  switch (send.state) {
    case 'SENDING':
      return t('orders:answer.send.state.SENDING');
    case 'NOT_SENT':
      if (send.reason === 'MOCK_PROVIDER') return t('orders:answer.send.state.TEXTS_OFF');
      if (send.reason === 'NOT_A_TEST_PHONE') return t('orders:answer.send.state.NOT_A_TEAM_PHONE');
      return t('orders:answer.send.state.NOT_SENT');
    case 'FAILED':
      return t('orders:answer.send.state.FAILED', { reason: failReason(send.reason) });
    default:
      return null;
  }
}

/**
 * One send in words (confirm §2.9): `last` reads "WhatsApp to Sana (+92 300 1234567) · by Kashif (driver) · 4:12 pm",
 * the send log puts the time first ("4:12 pm · Text to … · by Owner · not sent: texts are off"), and a send of an
 * earlier link version ends " · old link".
 */
export function sendLine(send: ConfirmSendDto, order: 'last' | 'log', now: number = Date.now()): string {
  const time = whenText(send.at, now);
  const parts = [
    ...(order === 'log' ? [time] : []),
    howWords(send),
    byWords(send),
    ...(order === 'last' ? [time] : []),
    stateWords(send),
    send.oldLink ? i18n.t('orders:answer.send.oldLink') : null,
  ];
  return parts.filter((part): part is string => Boolean(part)).join(' · ');
}

/** Line 5: the newest send of any link version; "Not sent yet" while the link is open and nothing went out. */
export function lastSendLine(view: Pick<ConfirmationView, 'status' | 'lastSend'>, now: number = Date.now()): string | null {
  if (view.lastSend) return sendLine(view.lastSend, 'last', now);
  return view.status === 'PENDING' ? i18n.t('orders:answer.notSentYet') : null;
}

/** The muted "Driver sent 2 of 5" (`confirmation.driverSendLimit`); null from an older server. */
export function driverSendsLine(view: Pick<ConfirmationView, 'driverSends'>): string | null {
  const sends = view.driverSends;
  return sends ? i18n.t('orders:answer.driverSends', { used: sends.used, limit: sends.limit }) : null;
}

/** "Link open until 12 Dec, 4:12 pm" while the link is open (after a reopen, its new end). */
export function openUntilLine(view: Pick<ConfirmationView, 'status' | 'expiresAt'>, now: number = Date.now()): string | null {
  return view.status === 'PENDING' ? i18n.t('orders:answer.openUntil', { when: whenText(view.expiresAt, now) }) : null;
}

/** The section's lines, in U-30's order (null where a line doesn't apply). */
export interface AnswerLines {
  chip: AnswerChipValue | null;
  answeredBy: AnsweredByLine | null;
  comment: string | null;
  noAnswer: string | null;
  lastSend: string | null;
  driverSends: string | null;
  openUntil: string | null;
}

export function answerLines(view: ConfirmationView, now: number = Date.now()): AnswerLines {
  return {
    chip: answerChip(view),
    answeredBy: answeredByLine(view),
    comment: view.comment ? i18n.t('orders:answer.comment', { comment: view.comment }) : null,
    noAnswer: noAnswerLine(view, now),
    lastSend: lastSendLine(view, now),
    driverSends: driverSendsLine(view),
    openUntil: openUntilLine(view, now),
  };
}

/** A button of the section; `main` is its one stronger button. */
export interface SectionAction {
  id: 'RESEND' | 'NEW_LINK' | 'TEST_REPLY';
  main: boolean;
}

/**
 * The section's buttons, from the view's `allowedActions` (§4.4): "Resend link…" while the link is open (the main
 * one); "Make a new link…" while it is open or expired without an answer, and the main one on an expired link, which
 * it opens again (U-25); "Test text reply…" on a test server, any status. Never in the drawer's footer.
 */
export function sectionActions(view: Pick<ConfirmationView, 'status' | 'allowedActions'>): SectionAction[] {
  const allowed = new Set<string>(view.allowedActions);
  const actions: SectionAction[] = [];
  const open = view.status === 'PENDING';
  if (allowed.has('SEND')) actions.push({ id: 'RESEND', main: open });
  if (allowed.has('NEW_LINK')) actions.push({ id: 'NEW_LINK', main: !open });
  if (allowed.has('TEST_REPLY')) actions.push({ id: 'TEST_REPLY', main: false });
  return actions;
}

/** One received text: "10:21 am · +92 301 2345678 · “3 gas leak”", what it did, and whether it was a test. */
export interface ReplyLine {
  text: string;
  outcome: string;
  test: boolean;
}

export function replyLine(reply: ConfirmationReplyDto, now: number = Date.now()): ReplyLine {
  const t = i18n.t;
  const time = whenText(reply.at, now);
  return {
    text: reply.fromPhoneE164
      ? t('orders:answer.replies.line', { time, from: formatPhone(reply.fromPhoneE164), text: reply.text })
      : t('orders:answer.replies.lineUnknown', { time, text: reply.text }),
    outcome: t(`orders:answer.replies.outcome.${reply.outcome}`),
    test: reply.simulated,
  };
}

/** A number "Test text reply…" offers as the sender: one this order's link was texted to. */
export interface TextedNumber {
  /** E.164, what the test reply is sent from. */
  value: string;
  /** "+92 300 1234567". */
  label: string;
  /** "Sana", "Second number", "Ali, other person": who it is, when the view says. */
  description: string | null;
}

/**
 * The numbers this order's link was texted to (contacts §2.16: a test reply plays a customer answering a text):
 * from the send log's texts and the recipients whose last send was a text, newest first, each once.
 */
export function textedNumbers(view: Pick<ConfirmationView, 'sends' | 'recipientOptions'>): TextedNumber[] {
  const out: TextedNumber[] = [];
  const seen = new Set<string>();
  const add = (raw: string | null | undefined, description: string | null) => {
    const value = raw ? normalizePkPhone(raw) : null;
    if (!value || seen.has(value)) return;
    seen.add(value);
    out.push({ value, label: formatPhone(value), description });
  };
  const whoOf = (kind: string | null | undefined, name: string | null | undefined): string | null => {
    if (kind === 'SECOND') return i18n.t('orders:answer.resend.second');
    const trimmed = name?.trim();
    if (!trimmed) return null;
    return kind === 'OTHER' ? i18n.t('orders:answer.testReply.otherPerson', { name: trimmed }) : trimmed;
  };
  for (const send of view.sends ?? []) {
    if (send.channel === 'SMS' && send.to) add(send.to.phoneDisplay, whoOf(send.to.kind, send.to.name));
  }
  for (const option of view.recipientOptions ?? []) {
    if (option.sent?.lastChannel === 'SMS') add(option.phoneE164, whoOf(option.kind, option.name));
  }
  return out;
}

/** The quick answers of "Test text reply…": the digit a customer would text. */
export const REPLY_DIGITS = { YES: '1', PARTLY: '2', NO: '3', OTHER: '4' } as const;

/** Puts a quick answer's digit at the start of the reply, in place of one already there ("3 gas leak"). */
export function withReplyDigit(text: string, digit: string): string {
  const rest = text.replace(/^\s*[1-4](?![0-9])\s*/, '').trim();
  return rest ? `${digit} ${rest}` : digit;
}

/** The quick answer the reply starts with, if any. */
export function replyDigitOf(text: string): string | null {
  return /^\s*([1-4])(?![0-9])/.exec(text)?.[1] ?? null;
}
