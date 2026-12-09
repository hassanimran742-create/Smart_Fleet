/**
 * b1208 (changes 6–7, confirm §2.5.1, §2.5.7): the message log as the apps read it, and the two counts that
 * bound sending.
 *
 * - `toSendDto(row, context)`: one `outbound_messages` row → `ConfirmSendDto` (never raw provider names):
 *   - channel: `share-whatsapp` → WHATSAPP, `share-sms` → SMS, `share-sheet` → OTHER_APP, `share-copy` → COPY, an
 *     SMS row → SMS;
 *   - state: a share → SENT; a text QUEUED under 2 minutes → SENDING, QUEUED longer → NOT_SENT (LOST), SENT or
 *     DELIVERED → SENT, SKIPPED → NOT_SENT (its reason), FAILED → FAILED (its code);
 *   - by: DRIVER, SUPER_ADMIN → OFFICE, DISTRIBUTOR → SHOP, none → SYSTEM (the automatic text), with the sender's name;
 *   - to: the recipient (kind, name, number), or the number alone for rows before b1208; null for COPY and OTHER_APP;
 *   - oldLink: sent with an earlier link version.
 * - `countDriverSends`: the driver's sends of an order, `sent_by_role = 'DRIVER' AND status <> 'SKIPPED'` (a replay
 *   writes nothing, a skipped text doesn't count, a failed one does). Read under the confirmation row lock.
 * - `assertOfficeFlood`: the office's flood guard, 30 rows per office user per order in any 60 minutes (429).
 */
import { MessageChannel, MessageStatus, Prisma, UserRole } from '@prisma/client';
import type { ConfirmationRecipientKind, ConfirmSendChannel, ConfirmSendDto } from '@smartfleet/shared-types';
import { formatPkPhone } from '@smartfleet/shared-utils';
import { AppError } from '../../common/errors/app-error';
import { HOUR_MS } from './confirmation-access';

/** A QUEUED SMS older than this counts as not sent: the process died before the send (CUSTOMER_PAGE §8). */
export const QUEUED_LOST_AFTER_MS = 2 * 60_000;
/** b1208 (U-25): the office's flood guard: at most this many rows per office user per order in any 60 minutes. */
export const OFFICE_SENDS_PER_HOUR = 30;
/** b1208: the newest sends the office's view lists. */
export const SEND_LOG_LIMIT = 20;

/** The columns of a message row the log reads. */
export const SEND_ROW_SELECT = {
  id: true,
  channel: true,
  provider: true,
  status: true,
  errorCode: true,
  createdAt: true,
  sentAt: true,
  createdByUserId: true,
  sentByRole: true,
  tokenVersion: true,
  toPhoneE164: true,
  recipientId: true,
} satisfies Prisma.OutboundMessageSelect;
export type SendRow = Prisma.OutboundMessageGetPayload<{ select: typeof SEND_ROW_SELECT }>;

/** What the mapping needs besides the row. */
export interface SendLogContext {
  /** The confirmation's current link version (`oldLink`). */
  currentVersion: number;
  /** Users' names by id (`by.name`). */
  userNames: ReadonlyMap<string, string>;
  /** The recipients by id (`to`). */
  recipients: ReadonlyMap<string, { kind: ConfirmationRecipientKind; name: string | null; phoneE164: string }>;
  /** The customer's name (MAIN and SECOND recipients carry it). */
  clientName: string;
  now: Date;
}

/** The channel a row reads as. */
export function sendChannelOf(row: Pick<SendRow, 'channel' | 'provider'>): ConfirmSendChannel | 'OTHER_APP' {
  if (row.channel === MessageChannel.SHARE_LINK) {
    switch (row.provider) {
      case 'share-whatsapp':
        return 'WHATSAPP';
      case 'share-sms':
        return 'SMS';
      case 'share-copy':
        return 'COPY';
      default:
        return 'OTHER_APP';
    }
  }
  return row.channel === MessageChannel.WHATSAPP ? 'WHATSAPP' : 'SMS';
}

/** The state (and its reason) a row reads as. */
export function sendStateOf(
  row: Pick<SendRow, 'channel' | 'status' | 'errorCode' | 'createdAt'>,
  now: Date,
): { state: ConfirmSendDto['state']; reason: string | null } {
  if (row.channel === MessageChannel.SHARE_LINK) return { state: 'SENT', reason: null };
  switch (row.status) {
    case MessageStatus.QUEUED:
      return now.getTime() - row.createdAt.getTime() < QUEUED_LOST_AFTER_MS ? { state: 'SENDING', reason: null } : { state: 'NOT_SENT', reason: 'LOST' };
    case MessageStatus.SENT:
    case MessageStatus.DELIVERED:
      return { state: 'SENT', reason: null };
    case MessageStatus.SKIPPED:
      return { state: 'NOT_SENT', reason: row.errorCode ?? 'MOCK_PROVIDER' };
    case MessageStatus.FAILED:
    default:
      return { state: 'FAILED', reason: row.errorCode ?? 'UNKNOWN' };
  }
}

/** Who sent a row, by the sender's role at send time. */
export function sendRoleOf(role: UserRole | null): ConfirmSendDto['by']['role'] {
  switch (role) {
    case UserRole.DRIVER:
      return 'DRIVER';
    case UserRole.SUPER_ADMIN:
      return 'OFFICE';
    case UserRole.DISTRIBUTOR:
      return 'SHOP';
    default:
      return 'SYSTEM';
  }
}

/** One row of the log as the apps read it. */
export function toSendDto(row: SendRow, context: SendLogContext): ConfirmSendDto {
  const channel = sendChannelOf(row);
  const { state, reason } = sendStateOf(row, context.now);
  let to: ConfirmSendDto['to'] = null;
  if (channel !== 'COPY' && channel !== 'OTHER_APP') {
    const recipient = row.recipientId ? context.recipients.get(row.recipientId) : undefined;
    if (recipient) {
      to = {
        kind: recipient.kind,
        name: recipient.kind === 'OTHER' ? recipient.name : context.clientName,
        phoneDisplay: formatPkPhone(recipient.phoneE164, 'local'),
      };
    } else if (row.toPhoneE164) {
      to = { kind: null, name: null, phoneDisplay: formatPkPhone(row.toPhoneE164, 'local') };
    }
  }
  return {
    at: (row.sentAt ?? row.createdAt).toISOString(),
    channel,
    state,
    reason,
    by: { role: sendRoleOf(row.sentByRole), name: row.createdByUserId ? (context.userNames.get(row.createdByUserId) ?? null) : null },
    to,
    oldLink: row.tokenVersion !== null && row.tokenVersion < context.currentVersion,
  };
}

/** The driver's sends of an order (R4): accepted, not skipped; failed ones count. */
export async function countDriverSends(db: Prisma.TransactionClient, orderId: string): Promise<number> {
  const rows = await db.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM outbound_messages
    WHERE order_id = ${orderId}::uuid AND sent_by_role::text = 'DRIVER' AND status::text <> 'SKIPPED'`;
  return rows[0]?.n ?? 0;
}

/**
 * 429 RATE_LIMITED `{ minutes }` once this office user wrote 30 rows for this order in the last 60 minutes, until
 * the oldest of the last 30 is an hour old (rounded up to whole minutes). A stuck button or a script, never a person.
 */
export async function assertOfficeFlood(db: Prisma.TransactionClient, orderId: string, userId: string, now = new Date()): Promise<void> {
  const recent = await db.outboundMessage.findMany({
    where: { orderId, createdByUserId: userId, createdAt: { gt: new Date(now.getTime() - HOUR_MS) } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { createdAt: true },
  });
  if (recent.length < OFFICE_SENDS_PER_HOUR) return;
  const freeAt = recent[recent.length - OFFICE_SENDS_PER_HOUR].createdAt.getTime() + HOUR_MS;
  throw new AppError('RATE_LIMITED', { minutes: Math.max(1, Math.ceil((freeAt - now.getTime()) / 60_000)) });
}
