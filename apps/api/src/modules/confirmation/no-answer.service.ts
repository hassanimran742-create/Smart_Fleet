/**
 * b1208 (change 4, confirm §2.5.3–§2.5.5; U-17, U-18): the customer's OK step closing without an answer.
 *
 * - "Finish without answer" (the trip's driver, while his trip is open): one mark on the confirmation
 *   (`no_answer_at`, source DRIVER, the driver), one CUSTOMER_NO_ANSWER case for the shop and the office, and the
 *   audit `confirmation.no_answer`, in one transaction. A repeat changes nothing (200 X-Already-Applied).
 * - The trip-end safety net is a switch that ships OFF (`confirmation.noAnswerAtTripEnd`, owner question Q1). Off,
 *   `closeUnansweredForTrip` returns 0 at once and the expiry job raises nothing. On: "Finish trip" marks every
 *   unanswered, unmarked link of the trip (TRIP_FINISHED), and the expiry job marks every unanswered, unmarked link
 *   past its expiry whose trip is still open (LINK_EXPIRED, no user).
 * - The case closes by itself only on the customer's "All received" (U-17): the answer YES, from the customer's own
 *   numbers or the order's own link, by a source in {@link NO_ANSWER_AUTO_CLOSE_SOURCES}. An other person's
 *   "All received" and every other answer leave it for the office.
 *
 * Every mark is set once (`no_answer_at IS NULL` guard; one case per order and kind). Never money.
 */
import { Injectable } from '@nestjs/common';
import {
  AlertSeverity,
  AlertStatus,
  AlertType,
  ConfirmationAnswerSource,
  ConfirmationNoAnswerSource,
  ConfirmationRecipientKind,
  ConfirmationStatus,
  MessageStatus,
  Prisma,
  type ConfirmationResponse,
} from '@prisma/client';
import type { ConfirmationAnsweredBy, ConfirmationView, CustomerNoAnswerContext } from '@smartfleet/shared-types';
import { formatNo } from '@smartfleet/shared-utils';
import { actorUserId, systemActor, type Actor, type UserActor } from '../../common/auth/actor';
import { AppError } from '../../common/errors/app-error';
import { alreadyApplied, type IdempotentResponse } from '../../common/idempotency/idempotency';
import { PrismaService } from '../../prisma/prisma.service';
import { AlertsService } from '../alerts/alerts.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { SettingsService } from '../settings/settings.service';
import { ConfirmationAccess, isTripDriver, LOCKING_TX, tripOpen } from './confirmation-access';
import { ConfirmationViews } from './confirmation-view';
import { countDriverSends } from './send-log';

/**
 * U-17 (the owner's rule, read literally): the answer sources whose "All received" from the customer's own numbers
 * closes a no-answer case by itself. Owner question Q2: to make a WhatsApp answer wait for the office, drop
 * 'LINK_SHARED' here (and its CAS-018 case). No migration, no app change.
 */
export const NO_ANSWER_AUTO_CLOSE_SOURCES: readonly ConfirmationAnswerSource[] = [
  ConfirmationAnswerSource.LINK,
  ConfirmationAnswerSource.LINK_SMS,
  ConfirmationAnswerSource.LINK_SHARED,
  ConfirmationAnswerSource.SMS_REPLY,
];

/** The recipient kinds that are "the customer" (null: the order's own, unaddressed link). */
const CUSTOMER_KINDS: ReadonlyArray<ConfirmationRecipientKind | null> = [ConfirmationRecipientKind.MAIN, ConfirmationRecipientKind.SECOND, null];

/** The system actor of the expiry job's marks. */
export const EXPIRY_JOB_ACTOR = systemActor('job:confirmation-expiry');
/** The system actor of the auto-close (U-17). */
export const AUTO_CLOSE_ACTOR = systemActor('confirm:customer-answered');
/** The English fallback of an auto-closed case's note (apps render from `context.autoResolved`). */
export const AUTO_CLOSE_NOTE = 'Closed by itself: the customer answered "All received".';

@Injectable()
export class NoAnswerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audit: AuditLogService,
    private readonly alerts: AlertsService,
    private readonly access: ConfirmationAccess,
    private readonly views: ConfirmationViews,
  ) {}

  /**
   * `POST /orders/:id/confirmation/no-answer` (the trip's driver). In one transaction under the confirmation row
   * lock: already marked (any source) → 200 X-Already-Applied; ANSWERED → 409 CONFIRM_ALREADY_ANSWERED
   * `{ currentStatus }`; CANCELLED → 409 CONFIRM_CLOSED; the trip closed → 409 SCAN_TRIP_CLOSED; else the mark, the
   * case and the audit. An EXPIRED, unanswered link is accepted (nobody confirmed).
   */
  async finishWithoutAnswer(orderId: string, actor: UserActor): Promise<ConfirmationView | IdempotentResponse<ConfirmationView>> {
    const { order, confirmation } = await this.access.findForCaller(orderId, actor);
    if (!isTripDriver(actor, order)) throw new AppError('NOT_FOUND');
    const outcome = await this.prisma.$transaction(async (tx) => {
      const row = await this.access.lockConfirmation(tx, confirmation.id);
      if (row.noAnswerAt) return 'already' as const;
      if (row.status === ConfirmationStatus.ANSWERED) throw new AppError('CONFIRM_ALREADY_ANSWERED', { currentStatus: ConfirmationStatus.ANSWERED });
      if (row.status === ConfirmationStatus.CANCELLED) throw new AppError('CONFIRM_CLOSED');
      if (!tripOpen(await this.access.orderOf(tx, order.id))) throw new AppError('SCAN_TRIP_CLOSED');
      await this.markNoAnswerTx(tx, { confirmationId: row.id, source: ConfirmationNoAnswerSource.DRIVER, actor });
      return 'marked' as const;
    }, LOCKING_TX);
    const view = await this.views.toView(await this.access.orderOf(this.prisma, order.id), await this.access.read(this.prisma, confirmation.id), actor);
    return outcome === 'already' ? alreadyApplied(view) : view;
  }

  /**
   * The one writer of a no-answer mark (the route, the trip-end net and the expiry job), in the caller's transaction
   * with the confirmation row locked: the mark (only while unmarked and PENDING or EXPIRED), one CUSTOMER_NO_ANSWER
   * case (WARNING; one open per order) and the audit `confirmation.no_answer`. False when there was nothing to mark.
   * If any step fails, the caller's transaction rolls back (a closed step never ends without its case).
   */
  async markNoAnswerTx(tx: Prisma.TransactionClient, p: { confirmationId: string; source: ConfirmationNoAnswerSource; actor: Actor }): Promise<boolean> {
    const byUserId = p.source === ConfirmationNoAnswerSource.LINK_EXPIRED ? null : actorUserId(p.actor);
    const marked = await tx.deliveryConfirmation.updateMany({
      where: { id: p.confirmationId, noAnswerAt: null, status: { in: [ConfirmationStatus.PENDING, ConfirmationStatus.EXPIRED] } },
      data: { noAnswerAt: new Date(), noAnswerSource: p.source, noAnswerByUserId: byUserId },
    });
    if (marked.count !== 1) return false;

    const confirmation = await tx.deliveryConfirmation.findUniqueOrThrow({
      where: { id: p.confirmationId },
      select: {
        orderId: true,
        distributorId: true,
        order: {
          select: {
            orderNo: true,
            distributor: { select: { code: true } },
            trip: { select: { id: true, driver: { select: { id: true, user: { select: { name: true } } } } } },
          },
        },
      },
    });
    const { order } = confirmation;
    const no = formatNo(order.distributor.code, 'ORDER', order.orderNo);
    const driver = order.trip?.driver ? { id: order.trip.driver.id, name: order.trip.driver.user.name } : null;
    const sends = await tx.outboundMessage.findMany({
      where: { orderId: confirmation.orderId, status: { not: MessageStatus.SKIPPED } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { createdAt: true, sentAt: true },
    });
    const context: CustomerNoAnswerContext = {
      orderId: confirmation.orderId,
      orderShortCode: no,
      distributorId: confirmation.distributorId,
      source: p.source,
      driver,
      tripId: order.trip?.id ?? null,
      sends: { driver: await countDriverSends(tx, confirmation.orderId), total: sends.length },
      lastSendAt: sends[0] ? (sends[0].sentAt ?? sends[0].createdAt).toISOString() : null,
    };
    const driverName = driver?.name ?? 'The driver';
    const body =
      p.source === ConfirmationNoAnswerSource.DRIVER
        ? `${driverName} finished the visit without the customer's answer.`
        : p.source === ConfirmationNoAnswerSource.TRIP_FINISHED
          ? `${driverName}'s trip ended without the customer's answer.`
          : `The link for ${no} expired without the customer's answer.`;
    // In the mark's own transaction: if the case can't open, the mark rolls back too.
    await this.alerts.raise(
      {
        alertType: AlertType.CUSTOMER_NO_ANSWER,
        severity: AlertSeverity.WARNING,
        title: `No customer answer: ${no}`,
        body,
        resourceType: 'Order',
        resourceId: confirmation.orderId,
        distributorId: confirmation.distributorId,
        context: context as unknown as Prisma.InputJsonValue,
        dedupeKey: { resourceType: 'Order', resourceId: confirmation.orderId, alertType: AlertType.CUSTOMER_NO_ANSWER },
        dedupeStatuses: [AlertStatus.OPEN, AlertStatus.ACKNOWLEDGED],
      },
      tx,
    );
    await this.audit.record(
      {
        action: 'confirmation.no_answer',
        actor: p.actor,
        resourceType: 'Order',
        resourceId: confirmation.orderId,
        distributorId: confirmation.distributorId,
        diff: { no, source: p.source, tripId: order.trip?.id ?? null },
      },
      tx,
    );
    return true;
  }

  /**
   * U-18 step 1 (the trip-end net), inside `finishTripTx` right after the COMPLETED update (both finish routes,
   * leftovers too). Off (the default): 0 at once. On: locks the trip's unanswered, unmarked confirmation rows in id
   * order (the trip row is already held) and marks each TRIP_FINISHED. Returns how many it marked.
   */
  async closeUnansweredForTrip(tx: Prisma.TransactionClient, p: { tripId: string; actor: UserActor }): Promise<number> {
    if (!(await this.netOn())) return 0;
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT dc.id FROM delivery_confirmations dc JOIN orders o ON o.id = dc.order_id
      WHERE o.trip_id = ${p.tripId}::uuid AND dc.no_answer_at IS NULL AND dc.status::text IN ('PENDING', 'EXPIRED')
      ORDER BY dc.id
      FOR UPDATE OF dc`;
    let marked = 0;
    for (const row of rows) {
      if (await this.markNoAnswerTx(tx, { confirmationId: row.id, source: ConfirmationNoAnswerSource.TRIP_FINISHED, actor: p.actor })) marked += 1;
    }
    return marked;
  }

  /**
   * U-18 step 2 (the expiry job, every 15 minutes), only while the net is on: every link past `expires_at`,
   * unanswered and unmarked, whose order's trip is still PLANNED or IN_PROGRESS, gets the mark LINK_EXPIRED (no
   * user) and a case, in one transaction with the rows it read. Links of finished trips never get a case here (the
   * trip-end net already looked at them). Returns how many it marked.
   */
  async markExpiredOnOpenTrips(now: Date = new Date()): Promise<number> {
    if (!(await this.netOn())) return 0;
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT dc.id FROM delivery_confirmations dc
        JOIN orders o ON o.id = dc.order_id
        JOIN trips t ON t.id = o.trip_id
        WHERE dc.expires_at <= (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')
          AND dc.status::text IN ('PENDING', 'EXPIRED') AND dc.no_answer_at IS NULL
          AND t.status::text IN ('PLANNED', 'IN_PROGRESS')
        ORDER BY dc.id
        FOR UPDATE OF dc`;
      let marked = 0;
      for (const row of rows) {
        if (await this.markNoAnswerTx(tx, { confirmationId: row.id, source: ConfirmationNoAnswerSource.LINK_EXPIRED, actor: EXPIRY_JOB_ACTOR })) marked += 1;
      }
      return marked;
    }, LOCKING_TX);
  }

  /**
   * U-17: called by the single answer writer (`recordAnswerTx`) in the answer's transaction, after the answer is
   * stored. Closes the order's OPEN (or ACKNOWLEDGED) no-answer case when the answer is YES, from the customer's own
   * numbers or the order's own link, by a source in {@link NO_ANSWER_AUTO_CLOSE_SOURCES}: RESOLVED with no user, the
   * English note, `context.autoResolved = { answer, source, at }`, and the audit `case.auto_resolve` (SYSTEM
   * `confirm:customer-answered`). Returns how many cases it closed.
   */
  async autoCloseOnAnswerTx(
    tx: Prisma.TransactionClient,
    p: {
      orderId: string;
      distributorId: string;
      orderNo: string;
      answer: ConfirmationResponse;
      answeredBy: Pick<ConfirmationAnsweredBy, 'kind' | 'source'>;
      at: Date;
    },
  ): Promise<number> {
    if (p.answer !== 'YES') return 0;
    if (!CUSTOMER_KINDS.includes(p.answeredBy.kind)) return 0;
    if (!NO_ANSWER_AUTO_CLOSE_SOURCES.includes(p.answeredBy.source)) return 0;
    const autoResolved = JSON.stringify({ autoResolved: { answer: p.answer, source: p.answeredBy.source, at: p.at.toISOString() } });
    const closed = await tx.$queryRaw<Array<{ id: string }>>`
      UPDATE alerts
      SET status = 'RESOLVED', resolved_at = (now() AT TIME ZONE 'UTC'), resolved_by_user_id = NULL,
          resolution_note = ${AUTO_CLOSE_NOTE}, updated_at = (now() AT TIME ZONE 'UTC'),
          context = COALESCE(context, '{}'::jsonb) || ${autoResolved}::jsonb
      WHERE alert_type::text = 'CUSTOMER_NO_ANSWER' AND resource_type = 'Order' AND resource_id = ${p.orderId}::uuid
        AND status::text IN ('OPEN', 'ACKNOWLEDGED')
      RETURNING id`;
    for (const row of closed) {
      await this.audit.record(
        {
          action: 'case.auto_resolve',
          actor: AUTO_CLOSE_ACTOR,
          resourceType: 'Alert',
          resourceId: row.id,
          distributorId: p.distributorId,
          diff: { orderId: p.orderId, no: p.orderNo, kind: AlertType.CUSTOMER_NO_ANSWER, answer: p.answer, source: p.answeredBy.source },
        },
        tx,
      );
    }
    return closed.length;
  }

  /** The net is on only while confirmations are on and `confirmation.noAnswerAtTripEnd` is on (U-18). */
  private async netOn(): Promise<boolean> {
    return (await this.settings.get('confirmation.enabled')) && (await this.settings.get('confirmation.noAnswerAtTripEnd'));
  }
}
