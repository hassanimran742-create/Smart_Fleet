/**
 * b1208 (U-24, confirm §2.5.1): who may reach an order's confirmation, and the row lock every write takes first.
 * Shared by the view, the sends, "Finish without answer" and the recipients, so they check callers the same way.
 *
 * Common checks, in order (API_CONTRACT §9.7, after the route's switch and role rule):
 * - the office; the owning distributor; the driver of the order's trip (`order.trip.driverId = actor.driverId`):
 *   anyone else 404 NOT_FOUND (a driver of another trip too);
 * - the order not DELIVERED: 409 CONFIRM_NOT_READY;
 * - no confirmation row (delivered while the switch was off): 404 NOT_FOUND.
 *
 * Lock order (BUILD_SPEC §4.3 S2): a confirmation row first, then (in a send) the client row for a new contact,
 * then alert rows; "Finish trip" holds the trip row, then locks confirmation rows in id order. Nothing takes a
 * confirmation row and then waits for a trip row, so there is no cycle.
 */
import { Injectable } from '@nestjs/common';
import { ConfirmationStatus, OrderStatus, Prisma, TripStatus, UserRole } from '@prisma/client';
import type { UserActor } from '../../common/auth/actor';
import { canSeeOrder } from '../../common/auth/policies';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../prisma/prisma.service';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Transactions that take row locks may wait behind a racing one. */
export const LOCKING_TX = { maxWait: 10_000, timeout: 20_000 } as const;
export const HOUR_MS = 3_600_000;
/** A trip the driver may still send from, or finish a visit without an answer on (U-24). */
export const OPEN_TRIP_STATUSES: readonly TripStatus[] = [TripStatus.PLANNED, TripStatus.IN_PROGRESS];

export const ORDER_SELECT = {
  id: true,
  orderNo: true,
  status: true,
  distributorId: true,
  clientId: true,
  tripId: true,
  client: { select: { id: true, name: true, phone: true, secondPhone: true } },
  distributor: { select: { code: true } },
  trip: { select: { id: true, status: true, driverId: true } },
} satisfies Prisma.OrderSelect;
export type OrderRow = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

export const CONFIRMATION_SELECT = {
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
} satisfies Prisma.DeliveryConfirmationSelect;
export type ConfirmationRow = Prisma.DeliveryConfirmationGetPayload<{ select: typeof CONFIRMATION_SELECT }>;

/** The state a link answers with: the stored status, except that a PENDING link past its expiry is EXPIRED. */
export function effectiveStatus(row: { status: ConfirmationStatus; expiresAt: Date }, now = new Date()): ConfirmationStatus {
  if (row.status === ConfirmationStatus.PENDING && now.getTime() >= row.expiresAt.getTime()) return ConfirmationStatus.EXPIRED;
  return row.status;
}

/** True when the order's trip is PLANNED or IN_PROGRESS (the driver's window, U-24). */
export function tripOpen(order: Pick<OrderRow, 'trip'>): boolean {
  return !!order.trip && OPEN_TRIP_STATUSES.includes(order.trip.status);
}

/** True when the caller is the driver of the order's trip. */
export function isTripDriver(actor: UserActor, order: Pick<OrderRow, 'trip'>): boolean {
  return actor.role === UserRole.DRIVER && !!actor.driverId && order.trip?.driverId === actor.driverId;
}

@Injectable()
export class ConfirmationAccess {
  constructor(private readonly prisma: PrismaService) {}

  /** The order and its confirmation for this caller, after the common checks above. */
  async findForCaller(orderId: string, actor: UserActor): Promise<{ order: OrderRow; confirmation: ConfirmationRow }> {
    if (!UUID_RE.test(orderId)) throw new AppError('NOT_FOUND');
    if (actor.role === UserRole.DISTRIBUTOR && !actor.distributorId) throw new AppError('NOT_FOUND');
    if (actor.role === UserRole.DRIVER && !actor.driverId) throw new AppError('NOT_FOUND');
    const found = await this.prisma.order.findUnique({ where: { id: orderId }, select: ORDER_SELECT });
    // The office, the owning distributor, or the driver of the order's trip; anyone else 404 (U-24).
    const order = canSeeOrder(actor, found);
    if (order.status !== OrderStatus.DELIVERED) throw new AppError('CONFIRM_NOT_READY');
    const confirmation = await this.prisma.deliveryConfirmation.findUnique({ where: { orderId }, select: CONFIRMATION_SELECT });
    if (!confirmation) throw new AppError('NOT_FOUND');
    return { order, confirmation };
  }

  /** The order as the caller's checks saw it, read again (the trip may have finished meanwhile). */
  async orderOf(db: Prisma.TransactionClient | PrismaService, orderId: string): Promise<OrderRow> {
    return db.order.findUniqueOrThrow({ where: { id: orderId }, select: ORDER_SELECT });
  }

  /** Locks the confirmation row (`SELECT … FOR UPDATE`) and reads it fresh. */
  async lockConfirmation(tx: Prisma.TransactionClient, id: string): Promise<ConfirmationRow> {
    await tx.$queryRaw`SELECT id FROM delivery_confirmations WHERE id = ${id}::uuid FOR UPDATE`;
    return tx.deliveryConfirmation.findUniqueOrThrow({ where: { id }, select: CONFIRMATION_SELECT });
  }

  /** A fresh read of the confirmation (no lock). */
  async read(db: Prisma.TransactionClient | PrismaService, id: string): Promise<ConfirmationRow> {
    return db.deliveryConfirmation.findUniqueOrThrow({ where: { id }, select: CONFIRMATION_SELECT });
  }
}
