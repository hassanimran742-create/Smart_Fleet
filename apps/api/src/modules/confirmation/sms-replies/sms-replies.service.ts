/**
 * b1208 (change 5, contacts §2.10.5, §2.11): an incoming text, matched to the newest text we sent to that number and
 * recorded through the same single writer as a link answer (`recordAnswerTx`, source SMS_REPLY).
 *
 * One transaction per message:
 * 1. Claim it: `inbound_messages` `ON CONFLICT (provider, provider_message_id) DO NOTHING`. A repeat (a provider's
 *    retry, or two deliveries at once: the second waits on the unique index) is a replay: its stored outcome, nothing
 *    processed again.
 * 2. Read it (sms-reply-parse.ts).
 * 3. Match it (only a Pakistani mobile sender): our texts to that number in the last 8 days that weren't refused
 *    (an addressed SMS row, so texts from before b1208 never match); an order number in the reply keeps only the
 *    texts of that order; the newest wins ("your reply answers the last text you got").
 * 4. The first that applies is the outcome, and nothing else happens: confirmations off → CONFIRMATIONS_OFF; text
 *    replies off → REPLIES_OFF; no match → NO_MATCH; a staff number → STAFF_NUMBER; no answer read → NOT_UNDERSTOOD.
 * 5. Else the answer: RECORDED, SAME_ANSWER, ALREADY_ANSWERED or CLOSED (expired or cancelled).
 *
 * Every text is kept with its outcome. The log line names the message id and the outcome only: never a number,
 * a text, a token or a secret. No auto-reply text is ever sent. Never money.
 */
import { randomUUID } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfirmationAnswerSource, InboundReplyOutcome, MessageChannel, type ConfirmationResponse } from '@prisma/client';
import { normalizePkPhone } from '@smartfleet/shared-utils';
import { customerActor, type UserActor } from '../../../common/auth/actor';
import { isStaffPhone } from '../../../common/auth/staff-phone';
import { PrismaService } from '../../../prisma/prisma.service';
import { cutText, INBOUND_FROM_MAX, INBOUND_ID_MAX, INBOUND_TEXT_MAX } from '../../messaging/inbound-request';
import { SettingsService } from '../../settings/settings.service';
import { LOCKING_TX } from '../confirmation-access';
import { ConfirmationServiceImpl } from '../confirmation.service';
import { parseSmsReply } from './sms-reply-parse';

/** How far back a reply looks for the text it answers. */
export const REPLY_MATCH_DAYS = 8;

export interface ReceiveInput {
  /** The live provider's name ("mock" for a simulation). */
  provider: string;
  providerMessageId: string;
  /** The sender as received. */
  from: string;
  text: string;
  /** The provider's time; now when it gave none. */
  receivedAt: Date | null;
  /** The office user playing a test reply (contacts §2.11); absent for a real text. */
  simulatedBy?: UserActor | null;
}

export interface ReceiveResult {
  inboundId: string;
  /** True when this message was received before: nothing was processed again. */
  replayed: boolean;
  outcome: InboundReplyOutcome;
  orderId: string | null;
  orderShortCode: string | null;
  /** What the reply was read as. */
  answer: ConfirmationResponse | null;
}

interface Candidate {
  confirmationId: string;
  recipientId: string;
  distributorId: string;
  orderId: string;
  orderNo: string | null;
}

@Injectable()
export class SmsRepliesService {
  private readonly logger = new Logger('SmsReplies');

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly confirmations: ConfirmationServiceImpl,
  ) {}

  async receive(input: ReceiveInput): Promise<ReceiveResult> {
    const result = await this.prisma.$transaction(async (tx) => {
      const providerMessageId = cutText(input.providerMessageId, INBOUND_ID_MAX);
      const fromE164 = normalizePkPhone(input.from);
      const id = randomUUID();
      const claimed = await tx.inboundMessage.createMany({
        data: [
          {
            id,
            channel: MessageChannel.SMS,
            provider: input.provider,
            providerMessageId,
            fromPhoneE164: fromE164,
            fromRaw: cutText(input.from.trim(), INBOUND_FROM_MAX),
            body: cutText(input.text, INBOUND_TEXT_MAX),
            receivedAt: input.receivedAt ?? new Date(),
            simulatedByUserId: input.simulatedBy?.userId ?? null,
          },
        ],
        skipDuplicates: true,
      });
      if (claimed.count === 0) {
        const earlier = await tx.inboundMessage.findUniqueOrThrow({
          where: { provider_providerMessageId: { provider: input.provider, providerMessageId } },
          select: { id: true, outcome: true, parsedAnswer: true, confirmation: { select: { orderId: true, snapshot: true } } },
        });
        return {
          inboundId: earlier.id,
          replayed: true,
          outcome: earlier.outcome ?? InboundReplyOutcome.NO_MATCH,
          orderId: earlier.confirmation?.orderId ?? null,
          orderShortCode: orderNoOf(earlier.confirmation?.snapshot),
          answer: earlier.parsedAnswer,
        };
      }

      const parsed = parseSmsReply(input.text);
      let match: Candidate | null = null;
      if (fromE164) {
        const candidates = await tx.$queryRaw<Candidate[]>`
          SELECT dc.id AS "confirmationId", r.id AS "recipientId", dc.distributor_id AS "distributorId", dc.order_id AS "orderId",
                 dc.snapshot->>'orderNo' AS "orderNo"
          FROM outbound_messages m
          JOIN confirmation_recipients r ON r.id = m.recipient_id
          JOIN delivery_confirmations dc ON dc.id = r.confirmation_id
          WHERE m.channel::text = 'SMS' AND m.status::text <> 'FAILED' AND m.to_phone_e164 = ${fromE164}
            AND m.created_at > ((now() AT TIME ZONE 'UTC') - make_interval(days => ${REPLY_MATCH_DAYS}::int))
          ORDER BY m.created_at DESC, m.id DESC`;
        const named = parsed.orderNo ? candidates.filter((candidate) => (candidate.orderNo ?? '').toUpperCase() === parsed.orderNo) : [];
        match = (named.length > 0 ? named : candidates)[0] ?? null;
      }
      if (match) {
        // The office sees the text on the order whatever follows.
        await tx.inboundMessage.update({
          where: { id },
          data: { confirmationId: match.confirmationId, recipientId: match.recipientId, distributorId: match.distributorId },
        });
      }

      let outcome: InboundReplyOutcome;
      if (!(await this.settings.get('confirmation.enabled'))) outcome = InboundReplyOutcome.CONFIRMATIONS_OFF;
      else if (!(await this.settings.get('confirmation.smsReplies.enabled'))) outcome = InboundReplyOutcome.REPLIES_OFF;
      else if (!match || !fromE164) outcome = InboundReplyOutcome.NO_MATCH;
      else if (await isStaffPhone(tx, fromE164)) outcome = InboundReplyOutcome.STAFF_NUMBER;
      else if (!parsed.answer) outcome = InboundReplyOutcome.NOT_UNDERSTOOD;
      else {
        const recorded = await this.confirmations.recordAnswerTx(tx, {
          confirmationId: match.confirmationId,
          recipientId: match.recipientId,
          source: ConfirmationAnswerSource.SMS_REPLY,
          answer: parsed.answer,
          comment: parsed.comment,
          requireOtherNote: false,
          actor: input.simulatedBy ?? customerActor(`sms:${match.orderNo ?? 'unknown'}`),
          simulated: !!input.simulatedBy,
        });
        outcome =
          recorded.kind === 'RECORDED'
            ? InboundReplyOutcome.RECORDED
            : recorded.kind === 'SAME_ANSWER'
              ? InboundReplyOutcome.SAME_ANSWER
              : recorded.kind === 'ALREADY_ANSWERED'
                ? InboundReplyOutcome.ALREADY_ANSWERED
                : InboundReplyOutcome.CLOSED;
      }
      await tx.inboundMessage.update({ where: { id }, data: { outcome, parsedAnswer: parsed.answer } });
      return {
        inboundId: id,
        replayed: false,
        outcome,
        orderId: match?.orderId ?? null,
        orderShortCode: match?.orderNo ?? null,
        answer: parsed.answer,
      };
    }, LOCKING_TX);
    // One line: the message id and what it did. Never the number, the text or a token.
    this.logger.log(`inbound ${result.inboundId}: ${result.outcome}${result.replayed ? ' (repeat)' : ''}`);
    return result;
  }
}

function orderNoOf(snapshot: unknown): string | null {
  const value = (snapshot as { orderNo?: unknown } | null | undefined)?.orderNo;
  return typeof value === 'string' && value ? value : null;
}
