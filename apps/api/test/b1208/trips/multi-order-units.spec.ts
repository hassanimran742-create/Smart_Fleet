/**
 * b1208 change 1 (multi-order trips, trips.md §5.1): the pure rules behind the join, the per-order load, the
 * REASSIGN button and the van's labels. No database.
 *
 * - `preferJoinTrip` (R2): which trip an order joins when several qualify (data from before the join rule).
 * - `shareTripLoad` (trips §2.5.5): a trip's load shared out to its orders in visit order (`OrderDto.load`).
 * - `allowedActions` REASSIGN (R5): per order, never from loads made before the order joined.
 * - `labelLoads` (R8): open visits' need first (out for delivery), then closed orders' shortfall (Not delivered,
 *   coming back), then SPARE.
 */
import { UserRole } from '@prisma/client';
import { allowedActions, type OrderForActions } from '../../../src/modules/orders/order-actions';
import { shareTripLoad, type LoadShareOrder } from '../../../src/modules/custody/progress';
import { labelLoads } from '../../../src/modules/custody/van';
import { preferJoinTrip, type JoinRow } from '../../../src/modules/trips/trips.service';

const at = (iso: string) => new Date(iso);

describe('b1208 trips: multi-order units', () => {
  it('ASG-013 (unit) preferJoinTrip: IN_PROGRESS before PLANNED, the latest started, the earliest planned, then the lowest id', () => {
    const row = (id: string, status: string, startedAt: string | null, plannedAt: string): JoinRow => ({
      id,
      status,
      startedAt: startedAt ? at(startedAt) : null,
      plannedAt: at(plannedAt),
    });
    expect(preferJoinTrip([])).toBeNull();
    const planned = row('b', 'PLANNED', null, '2026-12-08T08:00:00Z');
    const running = row('c', 'IN_PROGRESS', '2026-12-08T09:00:00Z', '2026-12-08T07:00:00Z');
    expect(preferJoinTrip([planned, running])?.id).toBe('c');
    // Among IN_PROGRESS: the latest started.
    const later = row('d', 'IN_PROGRESS', '2026-12-08T10:00:00Z', '2026-12-08T06:00:00Z');
    expect(preferJoinTrip([running, later, planned])?.id).toBe('d');
    // Among PLANNED: the earliest planned.
    const earlier = row('e', 'PLANNED', null, '2026-12-08T05:00:00Z');
    expect(preferJoinTrip([planned, earlier])?.id).toBe('e');
    // Ties: the lowest id.
    const twinA = row('a', 'PLANNED', null, '2026-12-08T08:00:00Z');
    expect(preferJoinTrip([planned, twinA])?.id).toBe('a');
    const runA = row('f', 'IN_PROGRESS', '2026-12-08T09:00:00Z', '2026-12-08T07:00:00Z');
    expect(preferJoinTrip([runA, running])?.id).toBe('c');
  });

  it('ORD-023 (unit) shareTripLoad: in visit order each order takes its own hand-overs, then its need from the van; spares are left over', () => {
    const order = (orderId: string, seq: number, lines: LoadShareOrder['lines']): LoadShareOrder => ({ orderId, seq, lines });
    // X1 (seq 1) 2 × 11.8 + 1 × 45.4, Y1 (seq 2) 1 × 11.8; two 11.8 kg on the van.
    const x1 = order('x1', 1, [
      { cylinderTypeId: 's11', need: 2, given: 0 },
      { cylinderTypeId: 's45', need: 1, given: 0 },
    ]);
    const y1 = order('y1', 2, [{ cylinderTypeId: 's11', need: 1, given: 0 }]);
    expect(Object.fromEntries(shareTripLoad([y1, x1], new Map([['s11', 2]])))).toEqual({
      x1: { done: 2, total: 3 },
      y1: { done: 0, total: 1 },
    });
    // A DELIVERED order needs only what it was given (R7): its own GIVEN rows cover it; the pool goes on to Y1.
    const delivered = order('x1', 1, [{ cylinderTypeId: 's11', need: 2, given: 2 }]);
    expect(Object.fromEntries(shareTripLoad([delivered, y1], new Map([['s11', 1]])))).toEqual({
      x1: { done: 2, total: 2 },
      y1: { done: 1, total: 1 },
    });
    // Spares beyond every need are ignored; the id breaks a seq tie.
    const a = order('a', 1, [{ cylinderTypeId: 's11', need: 1, given: 0 }]);
    const b = order('b', 1, [{ cylinderTypeId: 's11', need: 1, given: 0 }]);
    expect(Object.fromEntries(shareTripLoad([b, a], new Map([['s11', 5]])))).toEqual({ a: { done: 1, total: 1 }, b: { done: 1, total: 1 } });
    expect(Object.fromEntries(shareTripLoad([b, a], new Map([['s11', 1]])))).toEqual({ a: { done: 1, total: 1 }, b: { done: 0, total: 1 } });
    // The pool map passed in is never changed.
    const pool = new Map([['s11', 1]]);
    shareTripLoad([a], pool);
    expect(pool.get('s11')).toBe(1);
  });

  it('ASG-014 (unit) REASSIGN is offered per order: loadStartedAt null and nothing given to or taken back from its customer for it', () => {
    const office = { role: UserRole.SUPER_ADMIN, userId: 'office' } as never;
    const order = (over: Partial<OrderForActions> = {}): OrderForActions => ({
      id: 'o1',
      distributorId: 'da',
      status: 'ASSIGNED',
      feeStatus: 'DEDUCTED',
      feeStrategy: 'DISTRIBUTOR_ZONE',
      deliveryFeePaisa: 25_000n,
      assignedAt: at('2026-12-08T08:00:00Z'),
      loadStartedAt: null,
      storeDepartedAt: null,
      deliveryArrivedAt: null,
      handoverStarted: false,
      orderMoved: false,
      onTheWayAt: null,
      tripDriverId: 'dr1',
      ...over,
    });
    expect(allowedActions(order(), office, 'FIRST_LOAD_SCAN')).toContain('REASSIGN');
    // Its own load scan, or a cylinder given to or taken back from its customer for it (even undone), hides it.
    expect(allowedActions(order({ loadStartedAt: at('2026-12-08T09:00:00Z') }), office, 'FIRST_LOAD_SCAN')).not.toContain('REASSIGN');
    expect(allowedActions(order({ orderMoved: true }), office, 'FIRST_LOAD_SCAN')).not.toContain('REASSIGN');
    // An undone hand-over: no hand-over in force, but the order moved (U-13): REASSIGN stays hidden.
    expect(allowedActions(order({ orderMoved: true, handoverStarted: false }), office, 'FIRST_LOAD_SCAN')).not.toContain('REASSIGN');
    // There is no trip-wide input any more: an order that joined a loaded trip reads only its own columns.
    expect(allowedActions(order({ orderMoved: undefined }), office, 'FIRST_LOAD_SCAN')).toContain('REASSIGN');
    // Never for the shop or the driver.
    expect(allowedActions(order(), { role: UserRole.DISTRIBUTOR, userId: 'u', distributorId: 'da' } as never, 'FIRST_LOAD_SCAN')).not.toContain('REASSIGN');
    expect(allowedActions(order(), { role: UserRole.DRIVER, userId: 'u', driverId: 'dr1' } as never, 'FIRST_LOAD_SCAN')).not.toContain('REASSIGN');
  });

  it('DRV-063 HLD-026 (unit) labelLoads: an open visit\'s need first (out for delivery), then a closed order\'s shortfall (Not delivered), then SPARE', () => {
    const rows = [
      { loadTripId: 't1', cylinderTypeId: 's11' },
      { loadTripId: 't1', cylinderTypeId: 's11' },
      { loadTripId: null, cylinderTypeId: 's11' }, // a take-back or a refill: the caller labels it
      { loadTripId: 't1', cylinderTypeId: 's11' },
      { loadTripId: 't1', cylinderTypeId: 's11' },
    ];
    // T1 still owes one 11.8 kg to an open visit, and a DELIVERED-short or FAILED order left one undelivered.
    const open = new Map([['t1:s11', 1]]);
    const closed = new Map([['t1:s11', 1]]);
    expect(labelLoads(rows, open, closed)).toEqual([
      { came: 'NOT_DELIVERED', outForDelivery: true },
      { came: 'NOT_DELIVERED', outForDelivery: false },
      null,
      { came: 'SPARE', outForDelivery: false },
      { came: 'SPARE', outForDelivery: false },
    ]);
    // The maps are read, never changed.
    expect([open.get('t1:s11'), closed.get('t1:s11')]).toEqual([1, 1]);
    // From another run's point of view, T1's loads are spares (another open run's out-for-delivery loads are
    // left out before this, by vanCylinders).
    expect(labelLoads(rows.slice(0, 1), open, closed, 't2')).toEqual([{ came: 'SPARE', outForDelivery: false }]);
    expect(labelLoads(rows.slice(0, 1), open, closed, 't1')).toEqual([{ came: 'NOT_DELIVERED', outForDelivery: true }]);
    // Sizes are counted apart.
    expect(labelLoads([{ loadTripId: 't1', cylinderTypeId: 's45' }], open, closed)).toEqual([{ came: 'SPARE', outForDelivery: false }]);
  });
});
