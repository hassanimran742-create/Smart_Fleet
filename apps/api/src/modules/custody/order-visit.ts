import type { GiveShortReason, OrderVisitCylinder, OrderVisitDto, OrderVisitResultDto, ReturnState, TakeBackShortReason } from '@smartfleet/shared-types';
import { GIVE_SHORT_REASONS, TAKE_BACK_SHORT_REASONS } from '@smartfleet/shared-types';
import type { Db } from '../orders/support/tx';
import { CYLINDER_LABEL_SELECT, cylinderLabelOf } from './cylinder-codes';
import { sizeLabels } from './holders';
import { effectiveExpected } from './progress';

const RETURN_STATES: readonly string[] = ['EMPTY', 'PART_FILLED', 'FULL'];

function returnStateOf(value: string | null | undefined): ReturnState {
  return value && RETURN_STATES.includes(value) ? (value as ReturnState) : 'EMPTY';
}

/**
 * [Inc 2] An order's visit by cylinder number (`OrderVisitDto`, `GET /orders/:id` for the owning shop and
 * the office): the cylinders handed over and taken back on its visit (`stop_cylinders`, written by the
 * driver's scans and by the office's manual delivery), oldest first, and its unlabelled returns. Null
 * while nothing was given or taken back. Read only: it changes nothing and never touches money.
 * b1208 (change 8): each cylinder is named by its label ("FAS 240225" or "AG-C0042"). An undone hand-over left
 * the list with its GIVEN row (change 2b), so this list is always the visit's net list.
 */
export async function orderVisit(db: Db, orderId: string): Promise<OrderVisitDto | null> {
  const [rows, unlabelled] = await Promise.all([
    db.stopCylinder.findMany({
      where: { orderId },
      select: {
        cylinderTypeId: true,
        direction: true,
        returnState: true,
        cylinder: { select: CYLINDER_LABEL_SELECT },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    db.stopUnlabelledReturn.findMany({
      where: { orderId, count: { gt: 0 } },
      select: { cylinderTypeId: true, state: true, count: true },
      orderBy: [{ cylinderTypeId: 'asc' }, { state: 'asc' }],
    }),
  ]);
  if (rows.length === 0 && unlabelled.length === 0) return null;
  const sizes = await sizeLabels(db, [...rows.map((row) => row.cylinderTypeId), ...unlabelled.map((row) => row.cylinderTypeId)]);
  const label = (typeId: string) => sizes.get(typeId)?.label ?? '';
  const cylinderOf = (row: (typeof rows)[number]): OrderVisitCylinder => ({
    shortCode: cylinderLabelOf(row.cylinder),
    cylinderTypeId: row.cylinderTypeId,
    sizeLabel: label(row.cylinderTypeId),
  });
  return {
    given: rows.filter((row) => row.direction === 'GIVEN').map(cylinderOf),
    takenBack: rows.filter((row) => row.direction === 'TAKEN_BACK').map((row) => ({ ...cylinderOf(row), state: returnStateOf(row.returnState) })),
    unlabelled: unlabelled.map((row) => ({
      cylinderTypeId: row.cylinderTypeId,
      sizeLabel: label(row.cylinderTypeId),
      state: returnStateOf(row.state),
      count: row.count,
    })),
  };
}

/** What {@link visitResults} reads of an order: its status, its lines and the visit's reasons (`orders` columns). */
export interface VisitResultOrder {
  id: string;
  status: string;
  lines: ReadonlyArray<{ cylinderTypeId: string; fullCount: number; expectedReturnCount: number }>;
  giveShortReasonCode: string | null;
  giveShortNote: string | null;
  takeBackShortReasonCode: string | null;
  takeBackShortNote: string | null;
}

function giveReasonOf(code: string | null): GiveShortReason | null {
  return code && (GIVE_SHORT_REASONS as readonly string[]).includes(code) ? (code as GiveShortReason) : null;
}

function takeBackReasonOf(code: string | null): TakeBackShortReason | null {
  return code && (TAKE_BACK_SHORT_REASONS as readonly string[]).includes(code) ? (code as TakeBackShortReason) : null;
}

/**
 * b1208 (changes 2 and 3, visit §2.5i): what each DELIVERED order's visit came to (`OrderDto.visitResult`, for the
 * owning shop and the office): ordered (Σ fullCount) and given (the GIVEN rows of its visit, scans and the office's
 * manual delivery), the give-short reason, the effective expected take-back (U-12.6: lowered by the fulls not given)
 * and what was taken (TAKEN_BACK rows plus unlabelled counts), and the take-back reason with `problemOpen` (its
 * CUSTOMER_HAD_NONE problem is still OPEN or ACKNOWLEDGED). Three grouped reads for a whole page. Orders that aren't
 * DELIVERED get nothing (the caller shows null). Read only; no money.
 */
export async function visitResults(db: Db, orders: readonly VisitResultOrder[]): Promise<Map<string, OrderVisitResultDto>> {
  const delivered = orders.filter((order) => order.status === 'DELIVERED');
  const out = new Map<string, OrderVisitResultDto>();
  if (delivered.length === 0) return out;
  const ids = delivered.map((order) => order.id);
  const [moved, unlabelled, problems] = await Promise.all([
    db.$queryRaw<Array<{ order_id: string; direction: string; type_id: string; n: number }>>`
      SELECT sc.order_id, sc.direction::text AS direction, sc.cylinder_type_id AS type_id, count(*)::int AS n
      FROM stop_cylinders sc JOIN trip_stops ts ON ts.id = sc.trip_stop_id
      WHERE sc.order_id = ANY(${ids}::uuid[]) AND ts.status IN ('ARRIVED', 'DONE')
      GROUP BY sc.order_id, sc.direction, sc.cylinder_type_id`,
    db.$queryRaw<Array<{ order_id: string; n: number }>>`
      SELECT u.order_id, COALESCE(SUM(u.count), 0)::int AS n
      FROM stop_unlabelled_returns u JOIN trip_stops ts ON ts.id = u.trip_stop_id
      WHERE u.order_id = ANY(${ids}::uuid[]) AND ts.status IN ('ARRIVED', 'DONE')
      GROUP BY u.order_id`,
    db.alert.findMany({
      where: { alertType: 'CUSTOMER_HAD_NONE', resourceType: 'Order', resourceId: { in: ids }, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
      select: { resourceId: true },
    }),
  ]);
  const givenBy = new Map<string, number>();
  const takenBy = new Map<string, number>();
  for (const row of moved) {
    if (row.direction === 'GIVEN') givenBy.set(`${row.order_id}:${row.type_id}`, (givenBy.get(`${row.order_id}:${row.type_id}`) ?? 0) + Number(row.n));
    else if (row.direction === 'TAKEN_BACK') takenBy.set(row.order_id, (takenBy.get(row.order_id) ?? 0) + Number(row.n));
  }
  const unlabelledBy = new Map(unlabelled.map((row) => [row.order_id, Number(row.n)]));
  const open = new Set(problems.map((row) => row.resourceId));
  for (const order of delivered) {
    let ordered = 0;
    let given = 0;
    let expected = 0;
    for (const line of order.lines) {
      const sizeGiven = givenBy.get(`${order.id}:${line.cylinderTypeId}`) ?? 0;
      ordered += line.fullCount;
      given += sizeGiven;
      expected += effectiveExpected(line, sizeGiven);
    }
    const giveReason = giveReasonOf(order.giveShortReasonCode);
    const takeBackReason = takeBackReasonOf(order.takeBackShortReasonCode);
    out.set(order.id, {
      ordered,
      given,
      giveShort: giveReason ? { reasonCode: giveReason, note: order.giveShortNote ?? null } : null,
      expected,
      taken: (takenBy.get(order.id) ?? 0) + (unlabelledBy.get(order.id) ?? 0),
      takeBackShort: takeBackReason
        ? { reasonCode: takeBackReason, note: order.takeBackShortNote ?? null, problemOpen: open.has(order.id) }
        : null,
    });
  }
  return out;
}
