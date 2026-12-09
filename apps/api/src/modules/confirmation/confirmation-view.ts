/**
 * `ConfirmationView` (CUSTOMER_PAGE §10; b1208 confirm §2.5.1, contacts §2.12, BUILD_SPEC §3.1 and §4.4): one
 * builder for every caller, with the role rules.
 *
 * | Field | Shop | Driver (the trip's) | Office |
 * |---|---|---|---|
 * | `comment` | the customer's | null (the note may be about him) | the customer's |
 * | `sends`, `replies` | null | null | the newest 20 |
 * | `recipientOptions`, `defaultRecipientKey` | `[]`, null | the picker while SEND is his, else `[]`, null | the picker |
 * | `allowedActions` | `[]` | SEND, NO_ANSWER (§4.4) | SEND, NEW_LINK, SHARE, TEST_REPLY (§4.4) |
 *
 * `caseOpen` is an OPEN CUSTOMER_PROBLEM or CUSTOMER_NO_ANSWER case of the order. `driverSends.used` counts the
 * driver's accepted sends (not skipped; failed ones count). Never a token or a URL. Never money.
 */
import { Injectable } from '@nestjs/common';
import { AlertStatus, AlertType, ConfirmationStatus, MessageChannel, MessageStatus, UserRole } from '@prisma/client';
import type { ConfirmationAction, ConfirmationReach, ConfirmationReplyDto, ConfirmationShareVia, ConfirmationView } from '@smartfleet/shared-types';
import { formatNo, formatPkPhone } from '@smartfleet/shared-utils';
import type { UserActor } from '../../common/auth/actor';
import { PrismaService } from '../../prisma/prisma.service';
import { MessagingServiceImpl } from '../messaging/messaging.service';
import { SettingsService } from '../settings/settings.service';
import { effectiveStatus, isTripDriver, tripOpen, type ConfirmationRow, type OrderRow } from './confirmation-access';
import { readSnapshot } from './confirmation-snapshot';
import { answeredByOf, ConfirmationRecipientsService } from './recipients/recipients.service';
import { QUEUED_LOST_AFTER_MS, SEND_LOG_LIMIT, SEND_ROW_SELECT, toSendDto, type SendLogContext } from './send-log';

/** `share-<via>`: the provider of an old share row, and back. */
export const SHARE_PROVIDER: Record<ConfirmationShareVia, string> = {
  WHATSAPP: 'share-whatsapp',
  SMS: 'share-sms',
  SHARE_SHEET: 'share-sheet',
  COPY: 'share-copy',
};
const VIA_OF_PROVIDER: Record<string, ConfirmationShareVia> = Object.fromEntries(
  Object.entries(SHARE_PROVIDER).map(([via, provider]) => [provider, via as ConfirmationShareVia]),
);

/** The texts received for an order the office's view lists. */
export const REPLY_LOG_LIMIT = 20;

/** How far the current link got (CUSTOMER_PAGE §10), from the newest message row of its version. */
export function reachOf(
  latest: { channel: MessageChannel; status: MessageStatus; createdAt: Date } | null,
  now = new Date(),
): ConfirmationReach {
  if (!latest) return 'NOT_SENT';
  if (latest.channel === MessageChannel.SHARE_LINK) return 'SHARED';
  switch (latest.status) {
    case MessageStatus.QUEUED:
      return now.getTime() - latest.createdAt.getTime() < QUEUED_LOST_AFTER_MS ? 'SMS_SENDING' : 'NOT_SENT';
    case MessageStatus.SENT:
    case MessageStatus.DELIVERED:
      return 'SMS_SENT';
    case MessageStatus.FAILED:
      return 'SMS_FAILED';
    default:
      return 'NOT_SENT';
  }
}

@Injectable()
export class ConfirmationViews {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly messaging: MessagingServiceImpl,
    private readonly recipients: ConfirmationRecipientsService,
  ) {}

  /** True when the order has an OPEN case about its answer: a customer problem or a no-answer case. */
  async caseOpenFor(orderId: string): Promise<boolean> {
    const open = await this.prisma.alert.count({
      where: {
        alertType: { in: [AlertType.CUSTOMER_PROBLEM, AlertType.CUSTOMER_NO_ANSWER] },
        status: AlertStatus.OPEN,
        resourceType: 'Order',
        resourceId: orderId,
      },
    });
    return open > 0;
  }

  /** The view of `row` for this caller, with the role rules of the table above. */
  async toView(order: OrderRow, row: ConfirmationRow, actor: UserActor, now = new Date()): Promise<ConfirmationView> {
    const status = effectiveStatus(row, now);
    const snapshot = readSnapshot(row.snapshot);
    const office = actor.role === UserRole.SUPER_ADMIN;
    const driver = isTripDriver(actor, order);

    const messages = await this.prisma.outboundMessage.findMany({
      where: { confirmationId: row.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: SEND_ROW_SELECT,
    });
    const latest = messages.find((message) => message.tokenVersion === row.tokenVersion) ?? null;
    const shown = office ? messages.slice(0, SEND_LOG_LIMIT) : messages.slice(0, 1);
    const userIds = new Set<string>();
    for (const message of [latest, ...shown]) if (message?.createdByUserId) userIds.add(message.createdByUserId);
    if (row.noAnswerByUserId) userIds.add(row.noAnswerByUserId);
    const [users, recipientRows, limit, caseOpen] = await Promise.all([
      userIds.size ? this.prisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, name: true } }) : Promise.resolve([]),
      this.prisma.confirmationRecipient.findMany({ where: { confirmationId: row.id }, select: { id: true, kind: true, name: true, phoneE164: true } }),
      this.settings.get('confirmation.driverSendLimit'),
      this.caseOpenFor(order.id),
    ]);
    const userNames = new Map(users.map((user) => [user.id, user.name]));
    const recipientsById = new Map(recipientRows.map((recipient) => [recipient.id, recipient]));
    const context: SendLogContext = { currentVersion: row.tokenVersion, userNames, recipients: recipientsById, clientName: order.client.name, now };
    const used = messages.filter((message) => message.sentByRole === UserRole.DRIVER && message.status !== MessageStatus.SKIPPED).length;
    const open = tripOpen(order);

    const allowedActions: ConfirmationAction[] = [];
    if (office) {
      if (status === ConfirmationStatus.PENDING) allowedActions.push('SEND');
      if (status === ConfirmationStatus.PENDING || status === ConfirmationStatus.EXPIRED) allowedActions.push('NEW_LINK');
      if (status === ConfirmationStatus.PENDING) allowedActions.push('SHARE');
      if (this.messaging.simulationAllowed()) allowedActions.push('TEST_REPLY');
    } else if (driver) {
      if (status === ConfirmationStatus.PENDING && open && used < limit) allowedActions.push('SEND');
      if ((status === ConfirmationStatus.PENDING || status === ConfirmationStatus.EXPIRED) && open && row.noAnswerAt === null) {
        allowedActions.push('NO_ANSWER');
      }
    }

    // The picker (the customer's numbers and saved people) only for someone who may send now: the office, or the
    // trip's driver while SEND is his (b1208 review SEC-4: not after his trip, his last send or the answer).
    const picker = office || (driver && allowedActions.includes('SEND'));
    const options = picker
      ? await this.recipients.optionsFor(this.prisma, {
          confirmation: { id: row.id, orderId: row.orderId, distributorId: row.distributorId, tokenVersion: row.tokenVersion },
          client: order.client,
        })
      : { options: [], defaultKey: null };

    let replies: ConfirmationReplyDto[] | null = null;
    if (office) {
      const inbound = await this.prisma.inboundMessage.findMany({
        where: { confirmationId: row.id, outcome: { not: null } },
        orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
        take: REPLY_LOG_LIMIT,
        select: { id: true, receivedAt: true, fromPhoneE164: true, body: true, outcome: true, parsedAnswer: true, simulatedByUserId: true },
      });
      replies = inbound.map((reply) => ({
        id: reply.id,
        at: reply.receivedAt.toISOString(),
        fromPhoneE164: reply.fromPhoneE164,
        text: reply.body,
        outcome: reply.outcome as ConfirmationReplyDto['outcome'],
        answer: reply.parsedAnswer,
        simulated: reply.simulatedByUserId !== null,
      }));
    }

    const answeredBy =
      row.status === ConfirmationStatus.ANSWERED && row.answerSource
        ? answeredByOf(row.answeredRecipientId ? (recipientsById.get(row.answeredRecipientId) ?? null) : null, row.answerSource, order.client.name)
        : null;

    return {
      orderId: order.id,
      orderShortCode: formatNo(order.distributor.code, 'ORDER', order.orderNo),
      status,
      response: row.response,
      comment: driver ? null : row.comment,
      respondedAt: row.respondedAt ? row.respondedAt.toISOString() : null,
      expiresAt: row.expiresAt.toISOString(),
      reach: reachOf(latest, now),
      lastMessage: latest
        ? {
            channel: latest.channel,
            status: latest.status,
            errorCode: latest.errorCode,
            at: (latest.sentAt ?? latest.createdAt).toISOString(),
            byName: latest.createdByUserId ? (userNames.get(latest.createdByUserId) ?? null) : null,
            via: latest.channel === MessageChannel.SHARE_LINK ? (VIA_OF_PROVIDER[latest.provider] ?? null) : null,
          }
        : null,
      customer: {
        name: order.client.name,
        phoneDisplay: formatPkPhone(row.phoneE164 ?? order.client.phone, 'local'),
        phoneValid: row.phoneE164 !== null,
      },
      delivered: snapshot.delivered.map((line) =>
        typeof line.ordered === 'number' ? { size: line.size, count: line.count, ordered: line.ordered } : { size: line.size, count: line.count },
      ),
      takenBack: snapshot.takenBack.map((line) => ({ size: line.size, state: line.state, count: line.count, unlabelled: line.unlabelled })),
      caseOpen,
      allowedActions,
      driverSends: { used, limit },
      noAnswer:
        row.noAnswerAt && row.noAnswerSource
          ? {
              at: row.noAnswerAt.toISOString(),
              source: row.noAnswerSource,
              byName: row.noAnswerByUserId ? (userNames.get(row.noAnswerByUserId) ?? null) : null,
            }
          : null,
      lastSend: messages[0] ? toSendDto(messages[0], context) : null,
      sends: office ? shown.map((message) => toSendDto(message, context)) : null,
      recipientOptions: options.options,
      defaultRecipientKey: options.defaultKey,
      answeredBy,
      replies,
    };
  }
}
