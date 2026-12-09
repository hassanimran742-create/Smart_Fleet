/**
 * b1208 (change 6, confirm §2.4–§2.5.2; U-21, U-22, U-24, U-25): `POST /orders/:id/confirmation/send`.
 *
 * Who: the trip's driver while his trip is open (WhatsApp or a text, at most `confirmation.driverSendLimit` sends
 * per order: accepted sends count, a replay never, a skipped text never, a failed text does), and the office
 * (WhatsApp, a text or a copied link, with no count; a flood guard of 30 rows per office user per order per hour).
 * The shop never sends (403 on the route).
 *
 * The order of checks: the switch and the role (route); a driver's COPY 403; who may see the order (404, 409
 * CONFIRM_NOT_READY, 404); then in one transaction under the confirmation row lock: the replay (same
 * Idempotency-Key: 200 Idempotent-Replay, nothing written or counted; another channel or recipient: 409
 * IDEMPOTENCY_CONFLICT); the link not open: 409 CONFIRM_CLOSED; the driver's trip closed: 409 SCAN_TRIP_CLOSED; the
 * driver's limit: 409 CONFIRM_SEND_LIMIT `{ limit, used }`; the office's flood guard: 429; the recipient
 * (WhatsApp, SMS; contacts §2.4.2); a text that can't be rendered: 503. Then one `outbound_messages` row.
 *
 * Links per channel (U-21): a server text carries the recipient's SMS-class link and the v2 text (v1 while replies
 * are off); WhatsApp the recipient's SHARE-class link and the v1 text; COPY the primary link. No answer ever
 * carries an SMS-class token or URL. No audit row (the message log is the record of a send). Never money.
 */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfirmationStatus, MessageChannel, MessageStatus, Prisma, UserRole, type ConfirmationRecipient } from '@prisma/client';
import type { ConfirmationRecipientInput, ConfirmationSendResult, ConfirmSendChannel } from '@smartfleet/shared-types';
import { normalizePkPhone } from '@smartfleet/shared-utils';
import type { UserActor } from '../../common/auth/actor';
import { AppError } from '../../common/errors/app-error';
import { replayed, type IdempotentResponse } from '../../common/idempotency/idempotency';
import { PrismaService } from '../../prisma/prisma.service';
import { DELIVERY_CONFIRM_TEMPLATE, MESSAGING_PROVIDER, type MessagingProvider } from '../messaging/messaging.contract';
import { MessagingServiceImpl } from '../messaging/messaging.service';
import { redactLinkToken, type RenderedSms } from '../messaging/sms-text';
import { SettingsService } from '../settings/settings.service';
import { ConfirmationAccess, effectiveStatus, isTripDriver, LOCKING_TX, tripOpen, type ConfirmationRow } from './confirmation-access';
import { confirmationUrl, whatsappUrl } from './confirmation-links';
import { readSnapshot } from './confirmation-snapshot';
import { confirmLinkSecret, deriveConfirmationToken, deriveRecipientToken } from './confirmation-token';
import { ConfirmationViews } from './confirmation-view';
import { shareMessage, smsMessage } from './confirm-message';
import { ConfirmationRecipientsService } from './recipients/recipients.service';
import { assertOfficeFlood, countDriverSends } from './send-log';

/** The provider column of a send's row, by channel (the text's row takes the live provider's name). */
const SEND_PROVIDER: Record<Exclude<ConfirmSendChannel, 'SMS'>, string> = { WHATSAPP: 'share-whatsapp', COPY: 'share-copy' };

/** The send's input as the route passes it. */
export interface SendInput {
  channel: ConfirmSendChannel;
  recipient?: ConfirmationRecipientInput;
}

interface SentRow {
  id: string;
  channel: MessageChannel;
  provider: string;
  tokenVersion: number | null;
  toPhoneE164: string | null;
  recipientId: string | null;
}

@Injectable()
export class ConfirmSendService {
  private readonly logger = new Logger('ConfirmSend');

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly access: ConfirmationAccess,
    private readonly views: ConfirmationViews,
    private readonly recipients: ConfirmationRecipientsService,
    private readonly messaging: MessagingServiceImpl,
    @Inject(MESSAGING_PROVIDER) private readonly provider: MessagingProvider,
  ) {}

  async send(orderId: string, input: SendInput, key: string, actor: UserActor): Promise<ConfirmationSendResult | IdempotentResponse<ConfirmationSendResult>> {
    if (!(await this.settings.get('confirmation.enabled'))) throw new AppError('FEATURE_DISABLED');
    const driver = actor.role === UserRole.DRIVER;
    // The driver's channels are WhatsApp and a text (R2); a copied link is the office's.
    if (driver && input.channel === 'COPY') throw new AppError('PERMISSION_DENIED');
    if (actor.role !== UserRole.DRIVER && actor.role !== UserRole.SUPER_ADMIN) throw new AppError('PERMISSION_DENIED');
    const { order, confirmation } = await this.access.findForCaller(orderId, actor);
    if (driver && !isTripDriver(actor, order)) throw new AppError('NOT_FOUND');
    const msgKey = `send:${orderId}:${key}`;
    const repliesOffered = input.channel === 'SMS' ? await this.messaging.repliesOffered() : false;

    const outcome = await this.prisma.$transaction(async (tx) => {
      const locked = await this.access.lockConfirmation(tx, confirmation.id);
      const earlier = await tx.outboundMessage.findUnique({
        where: { idempotencyKey: msgKey },
        select: { id: true, channel: true, provider: true, tokenVersion: true, toPhoneE164: true, recipientId: true, recipient: true },
      });
      if (earlier) {
        assertSameSend(earlier, earlier.recipient, input, earlier.recipient ? await askedNumber(tx, order.clientId, input) : null);
        return { replay: true as const, row: earlier as SentRow, recipient: earlier.recipient, locked, messageId: null };
      }
      if (effectiveStatus(locked) !== ConfirmationStatus.PENDING) throw new AppError('CONFIRM_CLOSED');
      if (driver) {
        if (!tripOpen(await this.access.orderOf(tx, order.id))) throw new AppError('SCAN_TRIP_CLOSED');
        const limit = await this.settings.get('confirmation.driverSendLimit');
        const used = await countDriverSends(tx, orderId);
        if (used >= limit) throw new AppError('CONFIRM_SEND_LIMIT', { limit, used });
      } else {
        await assertOfficeFlood(tx, orderId, actor.userId);
      }

      let recipient: ConfirmationRecipient | null = null;
      if (input.channel !== 'COPY') {
        if (!input.recipient) throw new AppError('VALIDATION_FAILED', { fields: [] });
        const client = await tx.client.findUniqueOrThrow({ where: { id: order.clientId }, select: { id: true, name: true, phone: true, secondPhone: true } });
        recipient = (
          await this.recipients.resolve(tx, {
            confirmation: { id: locked.id, orderId, distributorId: locked.distributorId, tokenVersion: locked.tokenVersion },
            client,
            input: input.recipient,
            actor,
          })
        ).row;
      }

      const snapshot = readSnapshot(locked.snapshot);
      const { message, token } = this.render(input.channel, locked, recipient, snapshot, repliesOffered);
      const written = await this.messaging.record(tx, {
        channel: input.channel === 'SMS' ? MessageChannel.SMS : MessageChannel.SHARE_LINK,
        provider: input.channel === 'SMS' ? this.provider.name : SEND_PROVIDER[input.channel],
        toPhoneE164: recipient?.phoneE164 ?? null,
        templateKey: message.templateKey,
        bodyRedacted: redactLinkToken(message.text, token),
        status: input.channel === 'SMS' ? MessageStatus.QUEUED : MessageStatus.SENT,
        idempotencyKey: msgKey,
        confirmationId: locked.id,
        tokenVersion: locked.tokenVersion,
        orderId,
        distributorId: order.distributorId,
        createdByUserId: actor.userId,
        sentByRole: actor.role,
        recipientId: recipient?.id ?? null,
      });
      const row: SentRow = {
        id: written.id,
        channel: input.channel === 'SMS' ? MessageChannel.SMS : MessageChannel.SHARE_LINK,
        provider: input.channel === 'SMS' ? this.provider.name : SEND_PROVIDER[input.channel],
        tokenVersion: locked.tokenVersion,
        toPhoneE164: recipient?.phoneE164 ?? null,
        recipientId: recipient?.id ?? null,
      };
      return { replay: false as const, row, recipient, locked, messageId: input.channel === 'SMS' && !written.replayed ? written.id : null };
    }, LOCKING_TX);

    // After commit: a text goes out on its own (never throws); the answer doesn't wait for the provider.
    if (outcome.messageId) void this.sendText(outcome.messageId);

    const fresh = await this.access.read(this.prisma, confirmation.id);
    const view = await this.views.toView(await this.access.orderOf(this.prisma, order.id), fresh, actor);
    const result = this.resultOf(input.channel, outcome.row, outcome.recipient, outcome.locked, view);
    return outcome.replay ? replayed(result) : result;
  }

  /**
   * The text the row carries and the token in it (for the redaction): a text → the recipient's SMS-class link and
   * v2 (v1 while replies are off; 503 when it can't fit); WhatsApp → the recipient's SHARE-class link and v1; COPY →
   * the primary link and v1.
   */
  private render(
    channel: ConfirmSendChannel,
    locked: ConfirmationRow,
    recipient: ConfirmationRecipient | null,
    snapshot: ReturnType<typeof readSnapshot>,
    repliesOffered: boolean,
  ): { message: RenderedSms; token: string } {
    const secret = confirmLinkSecret();
    if (channel === 'COPY' || !recipient) {
      const token = deriveConfirmationToken(secret, locked.id, locked.tokenVersion);
      return { message: shareMessage(snapshot, confirmationUrl(token)), token };
    }
    if (channel === 'WHATSAPP') {
      const token = deriveRecipientToken(secret, locked.id, locked.tokenVersion, recipient.id, 'SHARE');
      return { message: shareMessage(snapshot, confirmationUrl(token)), token };
    }
    const token = deriveRecipientToken(secret, locked.id, locked.tokenVersion, recipient.id, 'SMS');
    try {
      return { message: smsMessage(snapshot, confirmationUrl(token), { replies: repliesOffered }), token };
    } catch (error) {
      this.logger.error(`order ${locked.orderId}: the confirmation text doesn't fit (${(error as Error).message}); nothing sent`);
      throw new AppError('SERVICE_UNAVAILABLE');
    }
  }

  /** The answer: WhatsApp → its wa.me link and message (the SHARE-class link); COPY → the message and the primary link; a text → nothing. */
  private resultOf(
    channel: ConfirmSendChannel,
    row: SentRow,
    recipient: ConfirmationRecipient | null,
    locked: ConfirmationRow,
    view: ConfirmationSendResult['view'],
  ): ConfirmationSendResult {
    const version = row.tokenVersion ?? locked.tokenVersion;
    const snapshot = readSnapshot(locked.snapshot);
    const secret = confirmLinkSecret();
    if (channel === 'WHATSAPP' && recipient) {
      const link = confirmationUrl(deriveRecipientToken(secret, locked.id, version, recipient.id, 'SHARE'));
      const message = shareMessage(snapshot, link).text;
      return { view, whatsappUrl: whatsappUrl(recipient.phoneE164, message), message, url: null };
    }
    if (channel === 'COPY') {
      const url = confirmationUrl(deriveConfirmationToken(secret, locked.id, version));
      return { view, whatsappUrl: null, message: shareMessage(snapshot, url).text, url };
    }
    return { view, whatsappUrl: null, message: null, url: null };
  }

  /** After commit: sends one QUEUED text with its link rebuilt from the row's version and recipient. Never throws. */
  async sendText(messageId: string): Promise<void> {
    try {
      const row = await this.prisma.outboundMessage.findUnique({
        where: { id: messageId },
        select: {
          status: true,
          channel: true,
          toPhoneE164: true,
          tokenVersion: true,
          templateKey: true,
          recipient: { select: { id: true } },
          confirmation: { select: { id: true, snapshot: true } },
        },
      });
      if (!row || row.status !== MessageStatus.QUEUED || row.channel !== MessageChannel.SMS) return;
      if (!row.toPhoneE164 || !row.confirmation || row.tokenVersion === null) return;
      const secret = confirmLinkSecret();
      const token = row.recipient
        ? deriveRecipientToken(secret, row.confirmation.id, row.tokenVersion, row.recipient.id, 'SMS')
        : deriveConfirmationToken(secret, row.confirmation.id, row.tokenVersion);
      const replies = row.templateKey !== DELIVERY_CONFIRM_TEMPLATE;
      const sms = smsMessage(readSnapshot(row.confirmation.snapshot), confirmationUrl(token), { replies });
      await this.messaging.sendQueued(messageId, {
        channel: 'SMS',
        toE164: row.toPhoneE164,
        templateKey: sms.templateKey,
        locale: 'en',
        params: sms.params as Record<string, string>,
        text: sms.text,
      });
    } catch (error) {
      this.logger.error(`message ${messageId}: the send could not start (${error instanceof Error ? error.name : typeof error})`);
    }
  }
}

/**
 * A replay must be the same send: the same channel and, for WhatsApp and a text, the same recipient (MAIN, SECOND,
 * the same saved person, or a NEW one with the same number); else 409 IDEMPOTENCY_CONFLICT. b1208 review (SRV-5): a
 * recipient row takes the kind its number has now, so a row a later send gave another kind is still the same
 * recipient when the asked one names its number now (`asked`, from {@link askedNumber}).
 */
export function assertSameSend(
  earlier: { channel: MessageChannel; provider: string },
  recipient: Pick<ConfirmationRecipient, 'kind' | 'clientContactId' | 'phoneE164'> | null,
  input: SendInput,
  asked: string | null = null,
): void {
  const channel: ConfirmSendChannel | null =
    earlier.channel === MessageChannel.SMS ? 'SMS' : earlier.provider === 'share-whatsapp' ? 'WHATSAPP' : earlier.provider === 'share-copy' ? 'COPY' : null;
  if (channel !== input.channel) throw new AppError('IDEMPOTENCY_CONFLICT');
  if (input.channel === 'COPY') return;
  const want = input.recipient;
  if (!want || !recipient) throw new AppError('IDEMPOTENCY_CONFLICT');
  const same =
    (want.kind === 'MAIN' && recipient.kind === 'MAIN') ||
    (want.kind === 'SECOND' && recipient.kind === 'SECOND') ||
    (want.kind === 'OTHER' && recipient.clientContactId === want.contactId) ||
    (want.kind === 'NEW' && normalizePkPhone(want.phone) === recipient.phoneE164) ||
    (asked !== null && asked === recipient.phoneE164);
  if (!same) throw new AppError('IDEMPOTENCY_CONFLICT');
}

/**
 * b1208 review (SRV-5): the number a send's asked recipient names now (a replay's check): the customer's main or second
 * number, the saved person's number (archived too), a NEW number; null when it names none.
 */
export async function askedNumber(tx: Prisma.TransactionClient, clientId: string, input: SendInput): Promise<string | null> {
  const want = input.recipient;
  if (!want) return null;
  switch (want.kind) {
    case 'MAIN':
    case 'SECOND': {
      const client = await tx.client.findUnique({ where: { id: clientId }, select: { phone: true, secondPhone: true } });
      if (!client) return null;
      if (want.kind === 'MAIN') return normalizePkPhone(client.phone);
      return client.secondPhone ? normalizePkPhone(client.secondPhone) : null;
    }
    case 'OTHER': {
      const person = await tx.clientContact.findFirst({ where: { id: want.contactId, clientId }, select: { phoneE164: true } });
      return person?.phoneE164 ?? null;
    }
    case 'NEW':
      return normalizePkPhone(want.phone);
    default:
      return null;
  }
}
