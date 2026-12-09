import { Injectable } from '@nestjs/common';
import { AlertStatus, AlertType, Prisma, UserRole } from '@prisma/client';
import {
  CASE_KINDS,
  CONFIRMATION_ANSWER_SOURCES,
  CONFIRMATION_NO_ANSWER_SOURCES,
  CONFIRMATION_RECIPIENT_KINDS,
  CONFIRMATION_RESPONSES,
  type CaseDto,
  type CaseKind,
  type CaseStatus,
  type ConfirmationAnsweredBy,
  type ConfirmationAnswerSource,
  type ConfirmationNoAnswerSource,
  type ConfirmationRecipientKind,
  type ConfirmationResponse,
  type Page,
} from '@smartfleet/shared-types';
import { formatNo } from '@smartfleet/shared-utils';
import type { UserActor } from '../../common/auth/actor';
import { AppError } from '../../common/errors/app-error';
import { alreadyApplied, type IdempotentResponse } from '../../common/idempotency/idempotency';
import { decodeCursor, invalidCursor, toPage } from '../../common/pagination/cursor';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The alert types that are cases (API_CONTRACT §9.6; b1208 U-20: every kind of `CASE_KINDS`). */
const CASE_TYPES = [...CASE_KINDS] as AlertType[];

/** Who closed a case the customer's "All received" closed by itself (U-17): no user, `context.autoResolved` set. */
export const AUTO_RESOLVED_BY = "the customer's answer";

type CaseRow = Prisma.AlertGetPayload<{ select: typeof CASE_SELECT }>;
const CASE_SELECT = {
  id: true,
  alertType: true,
  status: true,
  resourceId: true,
  distributorId: true,
  context: true,
  createdAt: true,
  resolvedAt: true,
  resolvedByUserId: true,
  resolutionNote: true,
} satisfies Prisma.AlertSelect;

/** What a case's `context` may hold, read defensively (each kind writes its own shape, §3.1). */
interface CaseContextRead {
  orderId?: unknown;
  orderShortCode?: unknown;
  /** CUSTOMER_PROBLEM: the answer and the note that opened it; `answeredBy` from b1208. */
  answer?: unknown;
  comment?: unknown;
  answeredBy?: unknown;
  /** CUSTOMER_HAD_NONE: the effective expected take-back, what came back and the driver. */
  expected?: unknown;
  taken?: unknown;
  driver?: unknown;
  /** CUSTOMER_NO_ANSWER: how it opened, and the customer's answer that closed it (U-17). */
  source?: unknown;
  autoResolved?: unknown;
}

/** The order's confirmation, for a no-answer case: an answer that came after it opened, and who gave it. */
interface ConfirmationRead {
  answer: ConfirmationResponse | null;
  answeredBy: ConfirmationAnsweredBy | null;
}

function isCaseKind(value: unknown): value is CaseKind {
  return typeof value === 'string' && (CASE_KINDS as readonly string[]).includes(value);
}

function isResponse(value: unknown): value is ConfirmationResponse {
  return typeof value === 'string' && (CONFIRMATION_RESPONSES as readonly string[]).includes(value);
}

function isAnswerSource(value: unknown): value is ConfirmationAnswerSource {
  return typeof value === 'string' && (CONFIRMATION_ANSWER_SOURCES as readonly string[]).includes(value);
}

function isNoAnswerSource(value: unknown): value is ConfirmationNoAnswerSource {
  return typeof value === 'string' && (CONFIRMATION_NO_ANSWER_SOURCES as readonly string[]).includes(value);
}

function isRecipientKind(value: unknown): value is ConfirmationRecipientKind {
  return typeof value === 'string' && (CONFIRMATION_RECIPIENT_KINDS as readonly string[]).includes(value);
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** `context.answeredBy` when it has a valid kind (or null for the order's own link) and source; else null (contacts §2.12). */
function answeredByOf(value: unknown): ConfirmationAnsweredBy | null {
  const by = record(value);
  if (!by || !isAnswerSource(by.source)) return null;
  if (by.kind !== null && !isRecipientKind(by.kind)) return null;
  return { kind: by.kind, name: textOrNull(by.name), phoneE164: textOrNull(by.phoneE164), source: by.source };
}

/** `context.autoResolved` `{ answer, source, at }`, set when the customer's "All received" closed the case (U-17). */
function autoResolvedOf(value: unknown): CaseDto['autoResolved'] {
  const auto = record(value);
  if (!auto || !isResponse(auto.answer) || !isAnswerSource(auto.source) || typeof auto.at !== 'string') return null;
  return { answer: auto.answer, source: auto.source, at: auto.at };
}

/** The driver's name of a context (`{ id, name }`), or null. */
function driverNameOf(value: unknown): string | null {
  return textOrNull(record(value)?.name);
}

/** CUSTOMER_HAD_NONE: `{ expected, taken, driverName }` from the context the visit's finish wrote. */
function takeBackOf(context: CaseContextRead): CaseDto['takeBack'] {
  const { expected, taken } = context;
  if (typeof expected !== 'number' || typeof taken !== 'number') return null;
  return { expected, taken, driverName: driverNameOf(context.driver) ?? '' };
}

/** CUSTOMER_NO_ANSWER: `{ source, driverName }` from the context the no-answer mark wrote. */
function noAnswerOf(context: CaseContextRead): CaseDto['noAnswer'] {
  if (!isNoAnswerSource(context.source)) return null;
  return { source: context.source, driverName: driverNameOf(context.driver) };
}

/**
 * Customer problems (cases, API_CONTRACT §9.6). From b1208 they have kinds (U-20, `CASE_KINDS`):
 * - CUSTOMER_PROBLEM, opened by a customer's answer in its own transaction (ConfirmationService);
 * - CUSTOMER_HAD_NONE, opened by a visit finished short on take-back with "Customer had none";
 * - CUSTOMER_NO_ANSWER, opened when a visit's step closed without the customer's answer, and closed by itself by
 *   the customer's own "All received" (U-17).
 * Only the office closes one, with a 5–300 character note, once; the close is audited. **No money action exists**
 * here or anywhere for a case.
 */
@Injectable()
export class CasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  /**
   * `GET /alerts?type=CASES|<kind>&status=…` (office): OPEN oldest first; RESOLVED newest resolved first. `kinds`
   * left out reads CUSTOMER_PROBLEM (the Inc 2 list).
   */
  async list(
    query: { kinds?: readonly CaseKind[]; status: CaseStatus; cursor?: string | null; limit: number },
    viewer: UserActor,
  ): Promise<Page<CaseDto>> {
    return this.page({ kinds: query.kinds, status: query.status, cursor: query.cursor, limit: query.limit }, viewer);
  }

  /**
   * `GET /alerts/mine` (the shop): its OPEN cases of `kinds`, oldest first, with no actions. `kinds` left out
   * reads CUSTOMER_PROBLEM, what 0.1.1 shop builds asked for (U-20).
   */
  async mine(
    distributorId: string,
    query: { kinds?: readonly CaseKind[]; cursor?: string | null; limit: number },
    viewer: UserActor,
  ): Promise<Page<CaseDto>> {
    return this.page({ kinds: query.kinds, status: 'OPEN', cursor: query.cursor, limit: query.limit, distributorId }, viewer);
  }

  /**
   * `POST /alerts/:id/resolve` (office) `{ note }`: one transaction locks the case and moves it OPEN →
   * RESOLVED with who and the note, plus the `case.resolve` audit row (the note as its reason; b1208: its diff
   * names the `kind`). Any case kind. Already resolved by the caller: the case unchanged, X-Already-Applied. By
   * someone else: 409 CASE_ALREADY_RESOLVED naming them, or "the customer's answer" when the customer's "All
   * received" closed it (U-17). An id that isn't a case: 404.
   */
  async resolve(id: string, note: string, actor: UserActor): Promise<CaseDto | IdempotentResponse<CaseDto>> {
    if (!UUID.test(id)) throw new AppError('NOT_FOUND');
    const outcome = await this.prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<
          Array<{ id: string; alertType: string; status: string; resolvedByUserId: string | null; context: unknown }>
        >`
          SELECT id, alert_type::text AS "alertType", status::text AS status, resolved_by_user_id AS "resolvedByUserId", context
          FROM alerts WHERE id = ${id}::uuid FOR UPDATE`;
        const alert = locked[0];
        if (!alert || !isCaseKind(alert.alertType)) throw new AppError('NOT_FOUND');
        if (alert.status === AlertStatus.RESOLVED) {
          if (alert.resolvedByUserId === actor.userId) return 'already' as const;
          // No user and `context.autoResolved` set (whatever its shape): the customer's "All received" closed it (U-17).
          const by = alert.resolvedByUserId
            ? ((await tx.user.findUnique({ where: { id: alert.resolvedByUserId }, select: { name: true } }))?.name ?? 'the office')
            : record(record(alert.context)?.autoResolved)
              ? AUTO_RESOLVED_BY
              : 'the office';
          throw new AppError('CASE_ALREADY_RESOLVED', { by, currentStatus: AlertStatus.RESOLVED });
        }
        const now = new Date();
        const moved = await tx.alert.updateMany({
          where: { id, alertType: { in: CASE_TYPES }, status: { in: [AlertStatus.OPEN, AlertStatus.ACKNOWLEDGED] } },
          data: { status: AlertStatus.RESOLVED, resolvedAt: now, resolvedByUserId: actor.userId, resolutionNote: note },
        });
        if (moved.count !== 1) throw new AppError('CONFLICT_STALE_STATE');
        const row = await tx.alert.findUniqueOrThrow({ where: { id }, select: { distributorId: true, resourceId: true } });
        // The order's number, so the Activity line can say which order the problem was about.
        const order = row.resourceId
          ? await tx.order.findUnique({ where: { id: row.resourceId }, select: { orderNo: true, distributor: { select: { code: true } } } })
          : null;
        await this.audit.record(
          {
            action: 'case.resolve',
            actor,
            resourceType: 'Alert',
            resourceId: id,
            distributorId: row.distributorId,
            reason: note,
            diff: {
              orderId: row.resourceId,
              no: order ? formatNo(order.distributor.code, 'ORDER', order.orderNo ?? 0) : null,
              kind: alert.alertType,
            },
          },
          tx,
        );
        return 'resolved' as const;
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
    const dto = await this.one(id, actor);
    return outcome === 'already' ? alreadyApplied(dto) : dto;
  }

  /** One case of any kind as a CaseDto. */
  async one(id: string, viewer: UserActor): Promise<CaseDto> {
    const row = await this.prisma.alert.findFirst({ where: { id, alertType: { in: CASE_TYPES } }, select: CASE_SELECT });
    if (!row) throw new AppError('NOT_FOUND');
    const [dto] = await this.toDtos([row], viewer);
    return dto;
  }

  private async page(
    q: { kinds?: readonly CaseKind[]; status: CaseStatus; cursor?: string | null; limit: number; distributorId?: string },
    viewer: UserActor,
  ): Promise<Page<CaseDto>> {
    const open = q.status === 'OPEN';
    const kinds = (q.kinds && q.kinds.length > 0 ? [...q.kinds] : ['CUSTOMER_PROBLEM']) as AlertType[];
    const where: Prisma.AlertWhereInput = {
      alertType: { in: kinds },
      // A case is only ever OPEN or RESOLVED; the legacy acknowledge route refuses cases.
      status: open ? { in: [AlertStatus.OPEN, AlertStatus.ACKNOWLEDGED] } : AlertStatus.RESOLVED,
      ...(q.distributorId ? { distributorId: q.distributorId } : {}),
    };
    const cursor = decodeCursor(q.cursor, 2);
    if (cursor) {
      const [at, cursorId] = cursor;
      const atDate = new Date(String(at));
      if (Number.isNaN(atDate.getTime()) || typeof cursorId !== 'string' || !UUID.test(cursorId)) throw invalidCursor();
      where.AND = open
        ? [{ OR: [{ createdAt: { gt: atDate } }, { createdAt: atDate, id: { gt: cursorId } }] }]
        : [{ OR: [{ resolvedAt: { lt: atDate } }, { resolvedAt: atDate, id: { lt: cursorId } }] }];
    }
    const rows = await this.prisma.alert.findMany({
      where,
      select: CASE_SELECT,
      orderBy: open ? [{ createdAt: 'asc' }, { id: 'asc' }] : [{ resolvedAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
    });
    const dtos = await this.toDtos(rows, viewer);
    return toPage(dtos, q.limit, (dto) => [open ? dto.openedAt : (dto.resolvedAt ?? dto.openedAt), dto.id]);
  }

  /**
   * The CaseDto of each row (§3.1), by kind:
   * - CUSTOMER_PROBLEM: `answer` and `comment` from the context (as in Inc 2), `answeredBy` from `context.answeredBy`;
   * - CUSTOMER_HAD_NONE: `takeBack` from the context; no answer, comment or answeredBy;
   * - CUSTOMER_NO_ANSWER: `noAnswer` from the context; `answer` and `answeredBy` from the order's confirmation (an
   *   answer that came after it opened); `autoResolved` from the context when the customer's answer closed it.
   */
  private async toDtos(rows: CaseRow[], viewer: UserActor): Promise<CaseDto[]> {
    if (rows.length === 0) return [];
    const orderIds = [...new Set(rows.map((row) => orderIdOf(row)).filter((id): id is string => !!id))];
    const orders = await this.prisma.order.findMany({
      where: { id: { in: orderIds } },
      select: {
        id: true,
        orderNo: true,
        distributorId: true,
        client: { select: { name: true } },
        distributor: { select: { id: true, code: true, businessName: true } },
      },
    });
    const orderById = new Map(orders.map((order) => [order.id, order]));
    const resolverIds = [...new Set(rows.map((row) => row.resolvedByUserId).filter((id): id is string => !!id))];
    const resolvers = resolverIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: resolverIds } }, select: { id: true, name: true } })
      : [];
    const resolverById = new Map(resolvers.map((user) => [user.id, user]));
    const noAnswerOrderIds = rows
      .filter((row) => (row.alertType as string) === 'CUSTOMER_NO_ANSWER')
      .map((row) => orderIdOf(row))
      .filter((id): id is string => !!id);
    const confirmations = await this.confirmationsOf(noAnswerOrderIds, (orderId) => orderById.get(orderId)?.client.name ?? null);
    const office = viewer.role === UserRole.SUPER_ADMIN;

    return rows.map((row) => {
      const kind: CaseKind = isCaseKind(row.alertType) ? row.alertType : 'CUSTOMER_PROBLEM';
      const context = (record(row.context) ?? {}) as CaseContextRead;
      const orderId = orderIdOf(row) ?? '';
      const order = orderById.get(orderId);
      const status: CaseStatus = row.status === AlertStatus.RESOLVED ? 'RESOLVED' : 'OPEN';
      const resolver = row.resolvedByUserId ? resolverById.get(row.resolvedByUserId) : undefined;
      const problem = kind === 'CUSTOMER_PROBLEM';
      const confirmation = kind === 'CUSTOMER_NO_ANSWER' ? confirmations.get(orderId) : undefined;
      return {
        id: row.id,
        status,
        kind,
        order: {
          id: orderId,
          shortCode: order
            ? formatNo(order.distributor.code, 'ORDER', order.orderNo)
            : typeof context.orderShortCode === 'string'
              ? context.orderShortCode
              : '',
        },
        answer: problem ? (isResponse(context.answer) ? context.answer : 'OTHER') : (confirmation?.answer ?? null),
        comment: problem && typeof context.comment === 'string' ? context.comment : null,
        takeBack: kind === 'CUSTOMER_HAD_NONE' ? takeBackOf(context) : null,
        noAnswer: kind === 'CUSTOMER_NO_ANSWER' ? noAnswerOf(context) : null,
        answeredBy: problem ? answeredByOf(context.answeredBy) : (confirmation?.answeredBy ?? null),
        autoResolved: autoResolvedOf(context.autoResolved),
        customerName: order?.client.name ?? '',
        distributor: { id: order?.distributor.id ?? row.distributorId ?? '', businessName: order?.distributor.businessName ?? '' },
        openedAt: row.createdAt.toISOString(),
        resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
        resolvedBy: row.resolvedByUserId ? { id: row.resolvedByUserId, name: resolver?.name ?? '' } : null,
        resolutionNote: row.resolutionNote,
        allowedActions: office && status === 'OPEN' ? ['RESOLVE'] : [],
      } satisfies CaseDto;
    });
  }

  /**
   * The answer of each order's confirmation and who gave it (contacts §2.4.5): `answer_source` plus the answering
   * recipient (kind, name, number); MAIN carries the customer's name, the order's own link (LINK) names no one.
   * Only answered confirmations are listed.
   */
  private async confirmationsOf(orderIds: string[], customerNameOf: (orderId: string) => string | null): Promise<Map<string, ConfirmationRead>> {
    const out = new Map<string, ConfirmationRead>();
    if (orderIds.length === 0) return out;
    const rows = await this.prisma.deliveryConfirmation.findMany({
      where: { orderId: { in: [...new Set(orderIds)] }, status: 'ANSWERED' },
      select: { orderId: true, response: true, answerSource: true, answeredRecipientId: true },
    });
    const recipientIds = [...new Set(rows.map((row) => row.answeredRecipientId).filter((id): id is string => !!id))];
    const recipients = recipientIds.length
      ? await this.prisma.confirmationRecipient.findMany({
          where: { id: { in: recipientIds } },
          select: { id: true, kind: true, name: true, phoneE164: true },
        })
      : [];
    const recipientById = new Map(recipients.map((recipient) => [recipient.id, recipient]));
    for (const row of rows) {
      const recipient = row.answeredRecipientId ? recipientById.get(row.answeredRecipientId) : undefined;
      let answeredBy: ConfirmationAnsweredBy | null = null;
      if (row.answerSource) {
        answeredBy = recipient
          ? {
              kind: recipient.kind,
              name: recipient.kind === 'MAIN' ? customerNameOf(row.orderId) : recipient.kind === 'OTHER' ? recipient.name : null,
              phoneE164: recipient.phoneE164,
              source: row.answerSource,
            }
          : { kind: null, name: null, phoneE164: null, source: row.answerSource };
      }
      out.set(row.orderId, { answer: row.response, answeredBy });
    }
    return out;
  }
}

function orderIdOf(row: Pick<CaseRow, 'resourceId' | 'context'>): string | null {
  const context = (record(row.context) ?? {}) as CaseContextRead;
  if (row.resourceId) return row.resourceId;
  return typeof context.orderId === 'string' ? context.orderId : null;
}
