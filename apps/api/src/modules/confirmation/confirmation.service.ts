import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AlertSeverity,
  AlertType,
  ConfirmationAnswerSource,
  ConfirmationRecipientKind,
  ConfirmationStatus,
  MessageChannel,
  MessageStatus,
  Prisma,
  StopCylinderDirection,
  UserRole,
  type ConfirmationRecipient,
} from '@prisma/client';
import type {
  ConfirmationResponse,
  ConfirmationShareResult,
  ConfirmationShareVia,
  ConfirmationSnapshot,
  ConfirmationView,
  CustomerProblemContext,
  OrderConfirmationSummary,
  StopConfirmDto,
} from '@smartfleet/shared-types';
import { formatNo, normalizePkPhone } from '@smartfleet/shared-utils';
import { cleanCustomerComment, CUSTOMER_OTHER_COMMENT_MIN } from '@smartfleet/shared-validation';
import { customerActor, type UserActor } from '../../common/auth/actor';
import { isStaffPhone } from '../../common/auth/staff-phone';
import { AppError } from '../../common/errors/app-error';
import { replayed, type IdempotentResponse } from '../../common/idempotency/idempotency';
import { PrismaService } from '../../prisma/prisma.service';
import { AlertsService } from '../alerts/alerts.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { ClientContactsService } from '../clients/client-contacts.service';
import { DELIVERY_CONFIRM_TEMPLATE, MESSAGING_PROVIDER, type MessagingProvider } from '../messaging/messaging.contract';
import { MessagingServiceImpl } from '../messaging/messaging.service';
import { redactLinkToken } from '../messaging/sms-text';
import { SettingsService } from '../settings/settings.service';
import {
  ConfirmationAccess,
  effectiveStatus,
  HOUR_MS,
  LOCKING_TX,
  UUID_RE,
  type ConfirmationRow,
} from './confirmation-access';
import { confirmationUrl, smsUrl, whatsappUrl } from './confirmation-links';
import { buildSnapshot, readSnapshot, type ReturnState } from './confirmation-snapshot';
import { confirmationTokenHash, confirmLinkSecret, deriveConfirmationToken, deriveRecipientToken } from './confirmation-token';
import { ConfirmationViews, SHARE_PROVIDER } from './confirmation-view';
import { shareMessage, smsMessage } from './confirm-message';
import { ConfirmSendService } from './confirm-send.service';
import {
  ConfirmationService,
  type ConfirmationDb,
  type IssueConfirmationInput,
  type IssuedConfirmation,
  type RecordAnswerInput,
  type RecordAnswerOutcome,
  type RecordAnswerResult,
} from './confirmation.contract';
import { NoAnswerService } from './no-answer.service';
import { answeredByOf, ConfirmationRecipientsService } from './recipients/recipients.service';
import { assertOfficeFlood } from './send-log';

export { effectiveStatus } from './confirmation-access';
export { reachOf } from './confirmation-view';
export { QUEUED_LOST_AFTER_MS } from './send-log';

const RETURN_STATES: readonly ReturnState[] = ['EMPTY', 'PART_FILLED', 'FULL'];

/** A link as the public page reads it: the row's state and the frozen snapshot. */
export type LinkRow = ConfirmationRow;

/** A link found by its token, and which token it was (b1208: the primary one, or a recipient's of one class). */
export interface FoundLink {
  row: LinkRow;
  /** The recipient whose token it is; null for the order's own (primary) link. */
  recipientId: string | null;
  /** LINK for the primary token; LINK_SMS or LINK_SHARED for a recipient's (contacts §2.4.3). */
  source: ConfirmationAnswerSource;
  tokenHash: string;
}

/**
 * The customer confirmation (CUSTOMER_PAGE.md, API_CONTRACT §9.7; ADR-15): one link per delivered order, answered
 * once on the public page or (b1208) by a text reply. A record only: **nothing here reaches the wallet or the
 * ledger**, and an answer at most opens or closes a case.
 *
 * - Issuing runs inside the delivering write's transaction and does nothing while `confirmation.enabled` is off;
 *   switching it on never back-fills. b1208: the automatic text goes out only while `confirmation.autoSms` is on
 *   (U-23), to the main number's recipient link.
 * - Tokens are derived (never stored): the row keeps their sha256. A new link bumps the version, so every old link
 *   (primary and per recipient) stops working. b1208: the office's new link reopens an unanswered expired link (U-25).
 * - The answer, its `confirmation.answer` audit row and its cases commit together, or not at all (`recordAnswerTx`,
 *   the single writer).
 * - b1208: who sends is the trip's driver and the office (ConfirmSendService); the shop only watches (U-24).
 */
@Injectable()
export class ConfirmationServiceImpl extends ConfirmationService {
  private readonly logger = new Logger('Confirmations');

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audit: AuditLogService,
    private readonly alerts: AlertsService,
    private readonly messaging: MessagingServiceImpl,
    @Inject(MESSAGING_PROVIDER) private readonly provider: MessagingProvider,
    private readonly access: ConfirmationAccess,
    private readonly views: ConfirmationViews,
    private readonly recipients: ConfirmationRecipientsService,
    private readonly noAnswer: NoAnswerService,
    private readonly sender: ConfirmSendService,
    private readonly contacts: ClientContactsService,
  ) {
    super();
    // Staging and production refuse to start without a real link secret (also a boot guard).
    confirmLinkSecret();
  }

  // ---------- issuing (inside the delivering transaction) ----------

  async issueForDeliveredOrder(tx: ConfirmationDb, input: IssueConfirmationInput): Promise<IssuedConfirmation | null> {
    if (!(await this.settings.get('confirmation.enabled'))) return null;
    const { orderId, stopId, deliveredAt } = input;

    const existing = await tx.deliveryConfirmation.findUnique({ where: { orderId }, select: { id: true } });
    if (existing) return { confirmationId: existing.id, orderId, messageId: null, created: false };

    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: {
        orderNo: true,
        distributorId: true,
        client: { select: { phone: true } },
        distributor: { select: { code: true, businessName: true, user: { select: { phone: true } } } },
        lines: { select: { cylinderTypeId: true, fullCount: true, cylinderType: { select: { weightKg: true } } } },
      },
    });
    if (!order) throw new AppError('NOT_FOUND');

    const weight = { cylinderType: { select: { weightKg: true } } } as const;
    const given = await tx.stopCylinder.findMany({
      where: { tripStopId: stopId, orderId, direction: StopCylinderDirection.GIVEN },
      select: { cylinderTypeId: true, ...weight },
    });
    const takenBack = await tx.stopCylinder.findMany({
      where: { tripStopId: stopId, orderId, direction: StopCylinderDirection.TAKEN_BACK },
      select: { cylinderTypeId: true, returnState: true, ...weight },
    });
    const unlabelled = await tx.stopUnlabelledReturn.findMany({
      where: { tripStopId: stopId, orderId },
      select: { cylinderTypeId: true, state: true, count: true, ...weight },
    });

    const orderNo = formatNo(order.distributor.code, 'ORDER', order.orderNo);
    const snapshot = buildSnapshot({
      shop: { name: order.distributor.businessName, phoneE164: normalizePkPhone(order.distributor.user.phone) ?? order.distributor.user.phone },
      orderNo,
      deliveredAt,
      given: given.map((row) => ({ cylinderTypeId: row.cylinderTypeId, weightKg: row.cylinderType.weightKg })),
      takenBack: takenBack
        .filter((row) => RETURN_STATES.includes(row.returnState as ReturnState))
        .map((row) => ({ cylinderTypeId: row.cylinderTypeId, weightKg: row.cylinderType.weightKg, state: row.returnState as ReturnState })),
      unlabelled: unlabelled
        .filter((row) => RETURN_STATES.includes(row.state as ReturnState))
        .map((row) => ({ cylinderTypeId: row.cylinderTypeId, weightKg: row.cylinderType.weightKg, state: row.state as ReturnState, count: row.count })),
      // b1208 (visit §2.5j): what was ordered per size, so the page reads "2 of 3 × 11.8 kg".
      ordered: order.lines.map((line) => ({ cylinderTypeId: line.cylinderTypeId, weightKg: line.cylinderType.weightKg, count: line.fullCount })),
    });

    const ttlHours = await this.settings.get('confirmation.linkTtlHours');
    const expiresAt = new Date(deliveredAt.getTime() + ttlHours * HOUR_MS);
    const id = randomUUID();
    const token = deriveConfirmationToken(confirmLinkSecret(), id, 1);
    const phoneE164 = normalizePkPhone(order.client.phone);

    // ON CONFLICT DO NOTHING: a racing issue for the same order never aborts the delivering transaction.
    const inserted = await tx.deliveryConfirmation.createMany({
      data: [
        {
          id,
          orderId,
          distributorId: order.distributorId,
          tokenHash: confirmationTokenHash(token),
          tokenVersion: 1,
          status: ConfirmationStatus.PENDING,
          expiresAt,
          phoneE164,
          snapshot: snapshot as unknown as Prisma.InputJsonValue,
        },
      ],
      skipDuplicates: true,
    });
    if (inserted.count === 0) {
      const row = await tx.deliveryConfirmation.findUnique({ where: { orderId }, select: { id: true } });
      if (!row) throw new AppError('CONFLICT_STALE_STATE');
      return { confirmationId: row.id, orderId, messageId: null, created: false };
    }

    // b1208 (U-23): the automatic text only while `confirmation.autoSms` is on, to a main number that is a
    // non-staff mobile, as a system send on the main recipient's link. It never counts toward the driver's sends.
    let messageId: string | null = null;
    if (phoneE164 && (await this.settings.get('confirmation.autoSms')) && !(await isStaffPhone(tx, phoneE164))) {
      const recipient = await this.recipients.ensureRecipient(tx, {
        confirmation: { id, orderId, distributorId: order.distributorId, tokenVersion: 1 },
        kind: ConfirmationRecipientKind.MAIN,
        phoneE164,
        contact: null,
        createdByUserId: null,
      });
      messageId = await this.queueSms(tx, {
        confirmationId: id,
        orderId,
        distributorId: order.distributorId,
        tokenVersion: 1,
        recipient,
        snapshot,
        createdByUserId: null,
        sentByRole: null,
      });
    }
    return { confirmationId: id, orderId, messageId, created: true };
  }

  async sendIssued(issued: IssuedConfirmation | null): Promise<void> {
    if (!issued?.messageId) return;
    await this.sender.sendText(issued.messageId);
  }

  // ---------- the routes ----------

  async view(orderId: string, actor: UserActor): Promise<ConfirmationView> {
    await this.assertSwitchOn();
    const { order, confirmation } = await this.access.findForCaller(orderId, actor);
    return this.views.toView(order, confirmation, actor);
  }

  async share(
    orderId: string,
    via: ConfirmationShareVia,
    idempotencyKey: string | undefined,
    actor: UserActor,
  ): Promise<ConfirmationShareResult | IdempotentResponse<ConfirmationShareResult>> {
    await this.assertSwitchOn();
    this.assertOffice(actor);
    const { order, confirmation } = await this.access.findForCaller(orderId, actor);
    const key = `share:${orderId}:${idempotencyKey ?? randomUUID()}`;

    const outcome = await this.prisma.$transaction(async (tx) => {
      const locked = await this.access.lockConfirmation(tx, confirmation.id);
      if (idempotencyKey) {
        const earlier = await tx.outboundMessage.findUnique({ where: { idempotencyKey: key }, select: { provider: true, tokenVersion: true } });
        if (earlier) {
          if (earlier.provider !== SHARE_PROVIDER[via]) throw new AppError('IDEMPOTENCY_CONFLICT');
          return { replay: true, tokenVersion: earlier.tokenVersion ?? locked.tokenVersion, row: locked };
        }
      }
      const now = new Date();
      if (effectiveStatus(locked, now) !== ConfirmationStatus.PENDING) throw new AppError('CONFIRM_CLOSED');
      // b1208 (U-25): the office's flood guard replaces the 20-shares-an-hour cap.
      await assertOfficeFlood(tx, orderId, actor.userId, now);
      const token = deriveConfirmationToken(confirmLinkSecret(), locked.id, locked.tokenVersion);
      const message = shareMessage(readSnapshot(locked.snapshot), confirmationUrl(token));
      await this.messaging.record(tx, {
        channel: MessageChannel.SHARE_LINK,
        provider: SHARE_PROVIDER[via],
        toPhoneE164: locked.phoneE164,
        templateKey: DELIVERY_CONFIRM_TEMPLATE,
        bodyRedacted: redactLinkToken(message.text, token),
        status: MessageStatus.SENT,
        idempotencyKey: key,
        confirmationId: locked.id,
        tokenVersion: locked.tokenVersion,
        orderId,
        distributorId: order.distributorId,
        createdByUserId: actor.userId,
        sentByRole: actor.role,
      });
      return { replay: false, tokenVersion: locked.tokenVersion, row: locked };
    }, LOCKING_TX);

    // The primary (unaddressed) link: the deprecated share never names a recipient (U-21).
    const token = deriveConfirmationToken(confirmLinkSecret(), outcome.row.id, outcome.tokenVersion);
    const message = shareMessage(readSnapshot(outcome.row.snapshot), confirmationUrl(token));
    const phone = outcome.row.phoneE164;
    const result: ConfirmationShareResult = {
      url: confirmationUrl(token),
      message: message.text,
      whatsappUrl: phone ? whatsappUrl(phone, message.text) : null,
      smsUrl: phone ? smsUrl(phone, message.text) : null,
      expiresAt: outcome.row.expiresAt.toISOString(),
    };
    return outcome.replay ? replayed(result) : result;
  }

  async newLink(
    orderId: string,
    p: { send?: 'SMS'; idempotencyKey?: string },
    actor: UserActor,
  ): Promise<ConfirmationView | IdempotentResponse<ConfirmationView>> {
    await this.assertSwitchOn();
    this.assertOffice(actor);
    const { order, confirmation } = await this.access.findForCaller(orderId, actor);
    const key = p.idempotencyKey ?? null;
    if (key && confirmation.lastNewLinkKey === key) return replayed(await this.views.toView(order, confirmation, actor));
    assertRotatable(confirmation);
    const phoneE164 = normalizePkPhone(order.client.phone);
    if (p.send === 'SMS' && !phoneE164) throw new AppError('CLIENT_PHONE_INVALID');

    const outcome = await this.prisma.$transaction(async (tx) => {
      const locked = await this.access.lockConfirmation(tx, confirmation.id);
      if (key && locked.lastNewLinkKey === key) return { replay: true as const, messageId: null };
      assertRotatable(locked);
      if (p.send === 'SMS') await assertOfficeFlood(tx, orderId, actor.userId);
      const now = new Date();
      // U-25: an unanswered link past its expiry is reopened for another lifetime; an open one keeps its expiry.
      const reopened = effectiveStatus(locked, now) === ConfirmationStatus.EXPIRED;
      const expiresAt = reopened ? new Date(now.getTime() + (await this.settings.get('confirmation.linkTtlHours')) * HOUR_MS) : locked.expiresAt;
      const version = locked.tokenVersion + 1;
      const token = deriveConfirmationToken(confirmLinkSecret(), locked.id, version);
      await tx.deliveryConfirmation.update({
        where: { id: locked.id },
        data: {
          tokenVersion: version,
          tokenHash: confirmationTokenHash(token),
          phoneE164,
          lastNewLinkKey: key,
          ...(reopened ? { status: ConfirmationStatus.PENDING, expiresAt } : {}),
        },
      });
      // Every recipient's links move to the new version, so every old link (primary and per person) stops (contacts §2.4.6).
      await this.recipients.rederiveAll(tx, locked.id, version);
      await this.audit.record(
        {
          action: 'confirmation.new_link',
          actor,
          resourceType: 'Order',
          resourceId: orderId,
          distributorId: order.distributorId,
          diff: {
            tokenVersion: version,
            send: p.send ?? null,
            no: formatNo(order.distributor.code, 'ORDER', order.orderNo ?? 0),
            reopened,
            expiresAt: expiresAt.toISOString(),
          },
        },
        tx,
      );
      let messageId: string | null = null;
      if (p.send === 'SMS') {
        // The office's text goes to the main number's recipient link (SMS-class), like any send (U-21, U-25).
        const client = await tx.client.findUniqueOrThrow({ where: { id: order.clientId }, select: { id: true, name: true, phone: true, secondPhone: true } });
        const { row: recipient } = await this.recipients.resolve(tx, {
          confirmation: { id: locked.id, orderId, distributorId: locked.distributorId, tokenVersion: version },
          client,
          input: { kind: 'MAIN' },
          actor,
        });
        messageId = await this.queueSms(tx, {
          confirmationId: locked.id,
          orderId,
          distributorId: order.distributorId,
          tokenVersion: version,
          recipient,
          snapshot: readSnapshot(locked.snapshot),
          createdByUserId: actor.userId,
          sentByRole: actor.role,
        });
      }
      return { replay: false as const, messageId };
    }, LOCKING_TX);

    // After commit: the SMS (if any) goes out on its own; the answer doesn't wait for the provider.
    if (outcome.messageId) void this.sender.sendText(outcome.messageId);
    const fresh = await this.access.read(this.prisma, confirmation.id);
    const view = await this.views.toView(await this.access.orderOf(this.prisma, order.id), fresh, actor);
    return outcome.replay ? replayed(view) : view;
  }

  // ---------- the public page ----------

  /** The link of a token, for the page (no lock). Null when no link has this token. */
  async findLink(token: string): Promise<LinkRow | null> {
    return (await this.findLinkWithSource(token))?.row ?? null;
  }

  /**
   * b1208 (contacts §2.4.3): the link of a token and which token it is. First the order's own (primary) token, then
   * a recipient's SMS-class or SHARE-class token, which counts only while it belongs to the link's current version.
   */
  async findLinkWithSource(token: string): Promise<FoundLink | null> {
    const tokenHash = confirmationTokenHash(token);
    const primary = await this.prisma.deliveryConfirmation.findUnique({ where: { tokenHash }, select: this.linkSelect() });
    if (primary) return { row: primary, recipientId: null, source: ConfirmationAnswerSource.LINK, tokenHash };
    const recipient = await this.prisma.confirmationRecipient.findFirst({
      where: { OR: [{ smsTokenHash: tokenHash }, { shareTokenHash: tokenHash }] },
      select: { id: true, tokenVersion: true, smsTokenHash: true, confirmation: { select: this.linkSelect() } },
    });
    if (!recipient || recipient.tokenVersion !== recipient.confirmation.tokenVersion) return null;
    return {
      row: recipient.confirmation,
      recipientId: recipient.id,
      source: recipient.smsTokenHash === tokenHash ? ConfirmationAnswerSource.LINK_SMS : ConfirmationAnswerSource.LINK_SHARED,
      tokenHash,
    };
  }

  async record(token: string, answer: ConfirmationResponse, comment: string | null): Promise<RecordAnswerResult> {
    const found = await this.findLinkWithSource(token);
    if (!found) throw new AppError('CONFIRM_LINK_INVALID');
    const note = cleanCustomerComment(comment);
    const no = readSnapshot(found.row.snapshot).orderNo;

    return this.prisma.$transaction(async (tx) => {
      await this.access.lockConfirmation(tx, found.row.id);
      // Under the lock: the token must still be the link's current one (a new link may have just replaced it).
      if (!(await this.tokenStillCurrent(tx, found))) throw new AppError('CONFIRM_LINK_INVALID');
      const outcome = await this.recordAnswerTx(tx, {
        confirmationId: found.row.id,
        recipientId: found.recipientId,
        source: found.source,
        answer,
        comment: note,
        requireOtherNote: true,
        actor: customerActor(`link:${no}`),
      });
      switch (outcome.kind) {
        case 'RECORDED':
          return { answer, recorded: true };
        case 'SAME_ANSWER':
          return { answer, recorded: false };
        case 'ALREADY_ANSWERED':
          throw new AppError('CONFIRM_ALREADY_ANSWERED');
        case 'EXPIRED':
          throw new AppError('CONFIRM_LINK_EXPIRED');
        default:
          throw new AppError('CONFIRM_LINK_INACTIVE');
      }
    }, LOCKING_TX);
  }

  async recordAnswerTx(tx: ConfirmationDb, input: RecordAnswerInput): Promise<RecordAnswerOutcome> {
    // 1. The confirmation row first (before any client, contact or alert row).
    const row = await this.access.lockConfirmation(tx, input.confirmationId);
    // 2. The CUSTOMER_PAGE §4 state order, under the lock.
    if (!(await this.settings.get('confirmation.enabled'))) return { kind: 'INACTIVE' };
    if (row.status === ConfirmationStatus.ANSWERED) {
      return row.response === input.answer ? { kind: 'SAME_ANSWER' } : { kind: 'ALREADY_ANSWERED', response: row.response };
    }
    if (row.status === ConfirmationStatus.CANCELLED) return { kind: 'INACTIVE' };
    const now = new Date();
    if (row.status === ConfirmationStatus.EXPIRED || now.getTime() >= row.expiresAt.getTime()) return { kind: 'EXPIRED' };
    // 3. The page's note rule for OTHER (a text reply needs none).
    const note = input.answer === 'YES' ? null : input.comment;
    if (input.requireOtherNote && input.answer === 'OTHER' && (note === null || Array.from(note).length < CUSTOMER_OTHER_COMMENT_MIN)) {
      throw new AppError('CONFIRM_NOTE_REQUIRED');
    }
    // 4. The recipient, if any: it must belong to this link.
    let recipient: ConfirmationRecipient | null = null;
    if (input.recipientId) {
      recipient = await tx.confirmationRecipient.findUnique({ where: { id: input.recipientId } });
      if (!recipient || recipient.confirmationId !== row.id) throw new AppError('CONFLICT_STALE_STATE');
    }
    const order = await tx.order.findUniqueOrThrow({
      where: { id: row.orderId },
      select: { client: { select: { id: true, name: true, phone: true, secondPhone: true } } },
    });
    // 4b. b1208 review (SRV-5 = OWN-6 = SEC-2; owner rules 4 and 7): the answer counts as whoever the number is NOW,
    //     by the customer's current numbers (main → MAIN, second → SECOND, else another person), not as whoever it
    //     was when the link went out. A row whose kind changed takes the credited kind (audited), so the audit, the
    //     answered-by line, `byOther`, the problem's context and the U-17 auto-close below all use it.
    if (recipient) recipient = await this.recipients.creditForAnswer(tx, { recipient, client: order.client, actor: input.actor });
    const source = recipient ? input.source : ConfirmationAnswerSource.LINK;
    // 5. The answer, with how it came and whose link or number it was.
    const updated = await tx.deliveryConfirmation.updateMany({
      where: { id: row.id, status: ConfirmationStatus.PENDING },
      data: {
        status: ConfirmationStatus.ANSWERED,
        response: input.answer,
        comment: note,
        respondedAt: now,
        answerSource: source,
        answeredRecipientId: recipient?.id ?? null,
      },
    });
    if (updated.count !== 1) throw new AppError('CONFLICT_STALE_STATE');

    const snapshot = readSnapshot(row.snapshot);
    const answeredBy = answeredByOf(recipient, source, order.client.name);
    // 6. The audit row: how and by whom (the kind), never the note, a name or a number (CNF-039).
    await this.audit.record(
      {
        action: 'confirmation.answer',
        actor: input.actor,
        resourceType: 'Order',
        resourceId: row.orderId,
        distributorId: row.distributorId,
        diff: { response: input.answer, no: snapshot.orderNo, source, by: recipient?.kind ?? null, ...(input.simulated ? { simulated: true } : {}) },
      },
      tx,
    );
    // 7. An other person's last answer, saved on them.
    if (recipient?.kind === ConfirmationRecipientKind.OTHER && recipient.clientContactId) {
      await this.contacts.recordAnswer(tx, recipient.clientContactId, { answer: input.answer, at: now, orderId: row.orderId });
    }
    // 8. The customer problem, in the answer's own transaction: if the case can't open, the answer rolls back too.
    const caseOnAnswers = await this.settings.get('confirmation.caseOnAnswers');
    if ((caseOnAnswers as readonly string[]).includes(input.answer)) {
      const context: CustomerProblemContext = {
        orderId: row.orderId,
        orderShortCode: snapshot.orderNo,
        distributorId: row.distributorId,
        answer: input.answer,
        comment: note,
        answeredBy,
      };
      await this.alerts.raise(
        {
          alertType: AlertType.CUSTOMER_PROBLEM,
          severity: input.answer === 'PARTLY' ? AlertSeverity.INFO : AlertSeverity.WARNING,
          title: `Customer problem: ${snapshot.orderNo}`,
          body: `The customer answered "${ANSWER_WORDS[input.answer]}" for ${snapshot.orderNo}.`,
          resourceType: 'Order',
          resourceId: row.orderId,
          distributorId: row.distributorId,
          context: context as unknown as Prisma.InputJsonValue,
          dedupeKey: { resourceType: 'Order', resourceId: row.orderId, alertType: AlertType.CUSTOMER_PROBLEM },
        },
        tx,
      );
    }
    // 9. U-17: the customer's own "All received" closes the order's no-answer case by itself.
    await this.noAnswer.autoCloseOnAnswerTx(tx, {
      orderId: row.orderId,
      distributorId: row.distributorId,
      orderNo: snapshot.orderNo,
      answer: input.answer,
      answeredBy,
      at: now,
    });
    // 10. No wallet or ledger call exists anywhere in this path (CNF-038).
    return { kind: 'RECORDED' };
  }

  // ---------- jobs and lists ----------

  async expireDue(now: Date = new Date()): Promise<number> {
    const expired = await this.prisma.deliveryConfirmation.updateMany({
      where: { status: ConfirmationStatus.PENDING, expiresAt: { lte: now } },
      data: { status: ConfirmationStatus.EXPIRED },
    });
    // U-18 step 2: only while `confirmation.noAnswerAtTripEnd` is on (off by default: nothing more happens). A failure
    // here never undoes the expiry above; the next run marks what is still unmarked (each mark is idempotent).
    try {
      await this.noAnswer.markExpiredOnOpenTrips(now);
    } catch (error) {
      this.logger.error(`confirmation expiry: the no-answer marks failed (${error instanceof Error ? error.name : typeof error}); the next run retries`);
    }
    return expired.count;
  }

  async summariesFor(orderIds: readonly string[], db: ConfirmationDb = this.prisma): Promise<Map<string, OrderConfirmationSummary>> {
    const ids = [...new Set(orderIds)].filter((id) => UUID_RE.test(id));
    const out = new Map<string, OrderConfirmationSummary>();
    if (ids.length === 0) return out;
    const rows = await db.$queryRaw<
      Array<{ orderId: string; status: ConfirmationStatus; response: ConfirmationResponse | null; expiresAt: Date; caseOpen: boolean; noAnswer: boolean; byOther: boolean }>
    >`
      SELECT dc.order_id AS "orderId", dc.status::text AS status, dc.response::text AS response, dc.expires_at AS "expiresAt",
             EXISTS (SELECT 1 FROM alerts a
                     WHERE a.alert_type::text IN ('CUSTOMER_PROBLEM', 'CUSTOMER_NO_ANSWER') AND a.status::text = 'OPEN'
                       AND a.resource_type = 'Order' AND a.resource_id = dc.order_id) AS "caseOpen",
             (dc.no_answer_at IS NOT NULL) AS "noAnswer",
             COALESCE(r.kind::text = 'OTHER', false) AS "byOther"
      FROM delivery_confirmations dc
      LEFT JOIN confirmation_recipients r ON r.id = dc.answered_recipient_id
      WHERE dc.order_id = ANY(${ids}::uuid[])`;
    const now = new Date();
    for (const row of rows) {
      out.set(row.orderId, {
        status: effectiveStatus(row, now),
        response: row.response,
        caseOpen: row.caseOpen,
        noAnswer: row.noAnswer,
        byOther: row.byOther,
      });
    }
    return out;
  }

  async hasPendingForClient(clientId: string, db: ConfirmationDb = this.prisma): Promise<boolean> {
    if (!UUID_RE.test(clientId)) return false;
    const pending = await db.deliveryConfirmation.count({
      where: { status: ConfirmationStatus.PENDING, expiresAt: { gt: new Date() }, order: { clientId } },
    });
    return pending > 0;
  }

  async stopSummariesFor(orderIds: readonly string[], db: ConfirmationDb = this.prisma): Promise<Map<string, StopConfirmDto>> {
    const ids = [...new Set(orderIds)].filter((id) => UUID_RE.test(id));
    const out = new Map<string, StopConfirmDto>();
    if (ids.length === 0) return out;
    // While confirmation is off the driver's screens show no "Customer's OK" (confirm §2.5.8).
    if (!(await this.settings.get('confirmation.enabled'))) return out;
    const sendsLimit = await this.settings.get('confirmation.driverSendLimit');
    // b1208 review (OWN-4): `byOther` with the same rule as the order lists' (summariesFor): answered by an OTHER
    // recipient, the kind as credited at answer time (SRV-5), so the driver's trip rows can say "Other person" too.
    const rows = await db.$queryRaw<
      Array<{
        orderId: string;
        status: ConfirmationStatus;
        response: ConfirmationResponse | null;
        expiresAt: Date;
        caseOpen: boolean;
        noAnswer: boolean;
        sendsUsed: number;
        byOther: boolean;
      }>
    >`
      SELECT dc.order_id AS "orderId", dc.status::text AS status, dc.response::text AS response, dc.expires_at AS "expiresAt",
             EXISTS (SELECT 1 FROM alerts a
                     WHERE a.alert_type::text IN ('CUSTOMER_PROBLEM', 'CUSTOMER_NO_ANSWER') AND a.status::text = 'OPEN'
                       AND a.resource_type = 'Order' AND a.resource_id = dc.order_id) AS "caseOpen",
             (dc.no_answer_at IS NOT NULL) AS "noAnswer",
             (SELECT count(*)::int FROM outbound_messages om
              WHERE om.order_id = dc.order_id AND om.sent_by_role::text = 'DRIVER' AND om.status::text <> 'SKIPPED') AS "sendsUsed",
             COALESCE(r.kind::text = 'OTHER', false) AS "byOther"
      FROM delivery_confirmations dc
      LEFT JOIN confirmation_recipients r ON r.id = dc.answered_recipient_id
      WHERE dc.order_id = ANY(${ids}::uuid[])`;
    const now = new Date();
    for (const row of rows) {
      out.set(row.orderId, {
        status: effectiveStatus(row, now),
        response: row.response,
        noAnswer: row.noAnswer,
        caseOpen: row.caseOpen,
        sendsUsed: row.sendsUsed,
        sendsLimit,
        byOther: row.byOther,
      });
    }
    return out;
  }

  async closeUnansweredForTrip(tx: ConfirmationDb, p: { tripId: string; actor: UserActor }): Promise<number> {
    return this.noAnswer.closeUnansweredForTrip(tx, p);
  }

  /** True when the order has an OPEN case about its answer (a customer problem, or b1208 a no-answer case). */
  async caseOpenFor(orderId: string): Promise<boolean> {
    return this.views.caseOpenFor(orderId);
  }

  // ---------- helpers ----------

  /** The route's switch, again in the service: a caller outside the guarded routes gets the same 403. */
  private async assertSwitchOn(): Promise<void> {
    if (!(await this.settings.get('confirmation.enabled'))) throw new AppError('FEATURE_DISABLED');
  }

  /** b1208 (U-24): `share` and `new-link` are the office's alone (the route's role rule, again in the service). */
  private assertOffice(actor: UserActor): void {
    if (actor.role !== UserRole.SUPER_ADMIN) throw new AppError('PERMISSION_DENIED');
  }

  private linkSelect() {
    return {
      id: true,
      orderId: true,
      distributorId: true,
      tokenVersion: true,
      lastNewLinkKey: true,
      status: true,
      expiresAt: true,
      phoneE164: true,
      snapshot: true,
      response: true,
      comment: true,
      respondedAt: true,
      noAnswerAt: true,
      noAnswerSource: true,
      noAnswerByUserId: true,
      answerSource: true,
      answeredRecipientId: true,
    } as const;
  }

  /** Under the confirmation lock: the token is still the link's current one (primary hash, or the recipient's at the link's version). */
  private async tokenStillCurrent(tx: Prisma.TransactionClient, found: FoundLink): Promise<boolean> {
    if (found.recipientId === null) {
      const row = await tx.deliveryConfirmation.findUnique({ where: { id: found.row.id }, select: { tokenHash: true } });
      return row?.tokenHash === found.tokenHash;
    }
    const rows = await tx.$queryRaw<Array<{ ok: boolean }>>`
      SELECT (r.token_version = dc.token_version
              AND (r.sms_token_hash = ${found.tokenHash} OR r.share_token_hash = ${found.tokenHash})) AS ok
      FROM confirmation_recipients r JOIN delivery_confirmations dc ON dc.id = r.confirmation_id
      WHERE r.id = ${found.recipientId}::uuid`;
    return rows[0]?.ok === true;
  }

  /**
   * Writes the QUEUED text of a link version (`confirm:<orderId>:v<n>:sms`) on a recipient's SMS-class link, with
   * the v2 text while replies are offered (v1 otherwise); null when none can be sent (the text doesn't fit, logged).
   */
  private async queueSms(
    tx: Prisma.TransactionClient,
    p: {
      confirmationId: string;
      orderId: string;
      distributorId: string;
      tokenVersion: number;
      recipient: ConfirmationRecipient;
      snapshot: ConfirmationSnapshot;
      createdByUserId: string | null;
      sentByRole: UserRole | null;
    },
  ): Promise<string | null> {
    const token = deriveRecipientToken(confirmLinkSecret(), p.confirmationId, p.tokenVersion, p.recipient.id, 'SMS');
    let rendered: ReturnType<typeof smsMessage>;
    try {
      rendered = smsMessage(p.snapshot, confirmationUrl(token), { replies: await this.messaging.repliesOffered() });
    } catch (error) {
      this.logger.error(`order ${p.orderId}: the confirmation text doesn't fit (${(error as Error).message}); no text queued`);
      return null;
    }
    const row = await this.messaging.record(tx, {
      channel: MessageChannel.SMS,
      provider: this.provider.name,
      toPhoneE164: p.recipient.phoneE164,
      templateKey: rendered.templateKey,
      bodyRedacted: redactLinkToken(rendered.text, token),
      status: MessageStatus.QUEUED,
      idempotencyKey: `confirm:${p.orderId}:v${p.tokenVersion}:sms`,
      confirmationId: p.confirmationId,
      tokenVersion: p.tokenVersion,
      orderId: p.orderId,
      distributorId: p.distributorId,
      createdByUserId: p.createdByUserId,
      sentByRole: p.sentByRole,
      recipientId: p.recipient.id,
    });
    return row.replayed ? null : row.id;
  }
}

/** A new link needs an unanswered link: PENDING, or (U-25) EXPIRED; ANSWERED and CANCELLED stay closed. */
function assertRotatable(row: { status: ConfirmationStatus; expiresAt: Date }): void {
  const status = effectiveStatus(row);
  if (status !== ConfirmationStatus.PENDING && status !== ConfirmationStatus.EXPIRED) throw new AppError('CONFIRM_CLOSED');
}

/** The answer's words for the alert's English fallback (apps render cases from `context`). */
const ANSWER_WORDS: Record<ConfirmationResponse, string> = {
  YES: 'All received',
  PARTLY: 'Partly received',
  NO: 'Not received',
  OTHER: 'Other problem',
};

// Not exported any more (b1208, U-25): SHARES_PER_HOUR, NEW_LINK_SMS_PER_ORDER_PER_HOUR,
// NEW_LINK_SMS_PER_SHOP_PER_HOUR and assertNewLinkSmsAllowed; the office's flood guard replaces them.
