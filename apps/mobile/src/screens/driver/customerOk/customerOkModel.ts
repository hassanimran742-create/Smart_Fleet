import type { TFunction } from 'i18next';
import {
  MESSAGE_FAIL_CODES,
  type ConfirmationRecipientOption,
  type ConfirmationView,
  type ConfirmSendDto,
  type MessageFailCode,
} from '@smartfleet/shared-types';
import { deriveAnswerChip, formatPkTime } from '@smartfleet/shared-utils';
import type { AnswerChipState, IconName, Tone } from '../../../ui';
import { isUsable } from './recipientRows';

/**
 * b1208 (confirm §2.7, U-21, U-24; BUILD_SPEC §5.1): the driver's "Customer's OK" step as plain logic the API's unit
 * tests load (MSG-040, MSG-042). After a visit the driver asks the customer to confirm: he sends the link from his
 * own phone (WhatsApp) or by text, at most `driverSends.limit` times while his trip is open; the office can send
 * it again. The screen (CustomerOkScreen.tsx) only renders this. Never money, never the link itself.
 */

/**
 * The step's phases (confirm §2.7):
 * - NOT_SENT: the link is open and nothing on the current link went out (none yet, only an older link's, or the
 *   last text was skipped or failed);
 * - WAITING: the link is open and the newest send of the current link is sending or sent;
 * - ANSWERED: the customer (or someone for them) answered;
 * - CLOSED: the step closed without an answer ("Finish without answer", or the office's trip-end switch);
 * - LINK_CLOSED: the link expired or was cancelled, unanswered and not closed.
 */
export type OkPhase = 'NOT_SENT' | 'WAITING' | 'ANSWERED' | 'CLOSED' | 'LINK_CLOSED';

/** The newest send of the current link; an older link's send doesn't count (that link no longer works). */
export function currentSend(view: Pick<ConfirmationView, 'lastSend'>): ConfirmSendDto | null {
  const send = view.lastSend ?? null;
  return send && !send.oldLink ? send : null;
}

export function okPhase(view: Pick<ConfirmationView, 'status' | 'noAnswer' | 'lastSend'>): OkPhase {
  if (view.status === 'ANSWERED') return 'ANSWERED';
  if (view.noAnswer) return 'CLOSED';
  if (view.status !== 'PENDING') return 'LINK_CLOSED';
  const send = currentSend(view);
  return send && (send.state === 'SENDING' || send.state === 'SENT') ? 'WAITING' : 'NOT_SENT';
}

/** The state strip (the step's `count` slot). */
export interface OkStrip {
  tone: Tone;
  icon: IconName | null;
  /** ANSWERED: the answer chip whose look the strip takes (the screen reads it from the status table). */
  answer: AnswerChipState | null;
  message: string;
  detail: string | null;
}

export interface OkModel {
  phase: OkPhase;
  /** The state strip; null in NOT_SENT (nothing to say yet). */
  strip: OkStrip | null;
  /** NOT_SENT: one warning line about the last text that didn't go out. */
  warning: string | null;
  /** The "Send to" row shows while the driver can send. */
  recipientRow: boolean;
  /** WAITING: the secondary [WhatsApp] beside [Text message], to send again. */
  whatsappAgain: boolean;
  /** [Text message]: only when a text can reach the chosen number now (`smsOk`, U-22). */
  textButton: boolean;
  /** "2 of 5 sent", once the driver sent at least once, while he can still send. */
  countLine: string | null;
  /**
   * "No sends left. The office can send it.", in place of the send buttons and the count whenever the server no
   * longer lets the driver send on an open link (confirm §2.7): every send used, or his trip closed (U-24).
   */
  noSends: boolean;
  /** The rare "Finish without answer" (allowed: NO_ANSWER). */
  finishWithoutAnswer: boolean;
  /**
   * The footer: SEND "Send on WhatsApp" to the chosen number; PICK the same button with nobody usable chosen (it
   * opens "Send to"); NEXT the trip's next step.
   */
  footer: 'SEND' | 'PICK' | 'NEXT';
}

function failCodeOf(reason: string | null): MessageFailCode {
  return (MESSAGE_FAIL_CODES as readonly string[]).includes(reason ?? '') ? (reason as MessageFailCode) : 'UNKNOWN';
}

/** NOT_SENT's warning: the current link's last text was skipped (texts are off) or failed. */
export function sendWarning(send: ConfirmSendDto | null, t: TFunction): string | null {
  if (!send || send.channel !== 'SMS') return null;
  if (send.state === 'FAILED') return t('driver.ok.textFailed', { reason: t(`driver.ok.failReason.${failCodeOf(send.reason)}`) });
  if (send.state === 'NOT_SENT') {
    if (send.reason === 'MOCK_PROVIDER' || send.reason === 'NOT_A_TEST_PHONE') return t('driver.ok.textOff');
    // LOST: queued and never sent.
    return t('driver.ok.textFailed', { reason: t('driver.ok.failReason.UNKNOWN') });
  }
  return null;
}

/** WAITING's detail: how the newest send went out, and when ("Sent on WhatsApp · 4:12 pm"). */
export function sentLine(send: ConfirmSendDto, t: TFunction): string {
  const time = formatPkTime(send.at);
  if (send.by.role === 'OFFICE') return t('driver.ok.byOffice', { time });
  if (send.channel === 'SMS') return send.state === 'SENDING' ? t('driver.ok.sending') : t('driver.ok.sent.SMS', { time });
  if (send.channel === 'WHATSAPP') return t('driver.ok.sent.WHATSAPP', { time });
  return t('driver.ok.sent.OTHER', { time });
}

/**
 * What the step shows for this view and the chosen recipient (confirm §2.7's table): the strip, the details, the
 * rare action and the footer. SEND and NO_ANSWER come from the server's `allowedActions` (§4.4: the trip's driver,
 * trip open, sends under the limit; NO_ANSWER while unanswered and not closed).
 */
export function okModel(
  view: ConfirmationView,
  chosen: ConfirmationRecipientOption | null,
  customerName: string,
  t: TFunction,
): OkModel {
  const phase = okPhase(view);
  const canSend = view.allowedActions.includes('SEND');
  const canClose = view.allowedActions.includes('NO_ANSWER');
  const used = view.driverSends?.used ?? 0;
  const limit = view.driverSends?.limit ?? 0;
  const usable = isUsable(chosen);
  const sending = phase === 'NOT_SENT' || phase === 'WAITING';
  const model: OkModel = {
    phase,
    strip: null,
    warning: null,
    recipientRow: sending && canSend,
    whatsappAgain: phase === 'WAITING' && canSend,
    textButton: sending && canSend && usable && chosen?.smsOk === true,
    countLine: sending && canSend && used > 0 && limit > 0 ? t('driver.ok.count', { used, limit }) : null,
    noSends: sending && !canSend,
    finishWithoutAnswer: (sending || phase === 'LINK_CLOSED') && canClose,
    footer: phase === 'NOT_SENT' && canSend ? (usable ? 'SEND' : 'PICK') : 'NEXT',
  };

  switch (phase) {
    case 'NOT_SENT':
      model.warning = sendWarning(currentSend(view), t);
      break;
    case 'WAITING': {
      const send = currentSend(view) as ConfirmSendDto;
      model.strip = {
        tone: 'warning',
        icon: 'checking',
        answer: null,
        message: t('driver.ok.waiting', { name: send.to?.name || customerName }),
        detail: sentLine(send, t),
      };
      break;
    }
    case 'ANSWERED': {
      const answer = (deriveAnswerChip(view) ?? 'OTHER') as AnswerChipState;
      // b1208 review (SRV-5): another person nobody saved (the customer's old number) has no name, and is still
      // labelled "Confirmed by other person" (owner rule 7).
      const by = view.answeredBy?.kind === 'OTHER' ? view.answeredBy : null;
      const byName = by?.name?.trim();
      model.strip = {
        tone: 'neutral',
        icon: null,
        answer,
        message: t(`stages.answer.${answer}`),
        detail: !by ? null : byName ? t('driver.ok.byOther', { name: byName }) : t('driver.ok.byOtherUnnamed'),
      };
      break;
    }
    case 'CLOSED':
      model.strip = {
        tone: 'neutral',
        icon: null,
        answer: null,
        message: t('driver.ok.closed'),
        detail: view.caseOpen ? t('driver.ok.officeWillCheck') : null,
      };
      break;
    case 'LINK_CLOSED':
      model.strip = { tone: 'neutral', icon: null, answer: null, message: t('driver.ok.linkClosed'), detail: null };
      break;
  }
  return model;
}
