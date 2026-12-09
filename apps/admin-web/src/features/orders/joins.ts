import type { OrderDto, TripDetailDto } from '@smartfleet/shared-types';

/**
 * One trip carries many orders (b1208 change 1, trips §2.8). The assign dialog reads the board's In progress list
 * to tell which drivers have a trip still loading at the order's store: assigning the order to one of them adds
 * it to that trip (the server's join rule, R2), so that driver is ranked first ("Van LEA-101 · loading here") and
 * the main button says "Add to Kashif's trip". Information only: the server decides, and its answer
 * (`appendedToExistingTrip`) picks the toast. No React or HTTP here (`__tests__/b1208-joins.spec.ts`).
 */

/** A driver with orders in progress: those orders, and the stores where his trip still loads. */
export interface BusyDriver {
  orderIds: Set<string>;
  loadingStoreIds: Set<string>;
}

/**
 * From the board's In progress items: each driver's open orders, and the stores where his trip still loads. An
 * ASSIGNED order's trip hasn't left its store yet ("Done loading" puts every order of the trip on the way).
 */
export function busyFromBoard(items: readonly Pick<OrderDto, 'id' | 'status' | 'trip' | 'originStore'>[]): Map<string, BusyDriver> {
  const busy = new Map<string, BusyDriver>();
  for (const order of items) {
    const driverId = order.trip?.driver.id;
    if (!driverId) continue;
    const entry = busy.get(driverId) ?? { orderIds: new Set<string>(), loadingStoreIds: new Set<string>() };
    entry.orderIds.add(order.id);
    if (order.status === 'ASSIGNED' && order.originStore) entry.loadingStoreIds.add(order.originStore.id);
    busy.set(driverId, entry);
  }
  return busy;
}

/** True when the driver has orders in progress other than this one ("Van LEB-202 · on a trip"). */
export function onAnotherTrip(driverId: string, orderId: string | undefined, busy: ReadonlyMap<string, BusyDriver> | undefined): boolean {
  const entry = busy?.get(driverId);
  return entry ? [...entry.orderIds].some((id) => id !== orderId) : false;
}

/** True when the driver's trip still loads at this store: the order would join it. */
export function loadingAt(driverId: string, storeId: string | null | undefined, busy: ReadonlyMap<string, BusyDriver> | undefined): boolean {
  if (!storeId) return false;
  return busy?.get(driverId)?.loadingStoreIds.has(storeId) ?? false;
}

/**
 * True when assigning `order` to `driverId` adds it to that driver's trip still loading at the order's store
 * (trips §2.8). The order's start store is its own, else its distributor's store (an order placed before the
 * pilot), which the dialog passes as `originStore`.
 */
export function joinsLoadingTrip(
  order: { originStore: { id: string } | null | undefined },
  driverId: string,
  busy: ReadonlyMap<string, BusyDriver> | undefined,
): boolean {
  return loadingAt(driverId, order.originStore?.id, busy);
}

/**
 * The other customers of the order's trip while it is open ("Same trip: Sana, Usman", trips §2.8): the trip's
 * orders other than this one that aren't cancelled, in the trip's order. Empty once the trip is done or stopped.
 */
export function sameTripNames(orderId: string, trip: Pick<TripDetailDto, 'status' | 'orders'> | null | undefined): string[] {
  if (!trip || (trip.status !== 'PLANNED' && trip.status !== 'IN_PROGRESS')) return [];
  return trip.orders
    .filter((order) => order.id !== orderId && order.status !== 'CANCELLED')
    .map((order) => order.client?.name?.trim() ?? '')
    .filter((name) => name.length > 0);
}
