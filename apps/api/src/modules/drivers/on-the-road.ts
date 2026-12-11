import { FillingOrderCylinderStatus, FillingOrderStatus, TripStatus } from '@prisma/client';
import type { Db } from '../orders/support/tx';

/**
 * [launch] A run stops counting as "on the road" this long after it started, finished or not: a trip nobody
 * finished, or a refill the shop never scanned in, never keeps a driver's phone sharing its location overnight.
 * The driver app's Today uses the same limit (apps/mobile/src/hooks/backgroundLocationPolicy.ts
 * `RUN_SHARING_MAX_MS`).
 */
export const RUN_SHARING_MAX_HOURS = 12;

/**
 * Refill statuses with the van on the road: from "Leave store" until the store receives a cylinder back (the
 * stages PICKED_UP, AT_STATION and COMING_BACK; one receive scan makes it BACK_AT_STORE, API_CONTRACT §1.4).
 * [launch] The shop's "Your drivers" lists a refill's driver in the same statuses (orders/shop-drivers.ts).
 */
export const DRIVING_REFILL: FillingOrderStatus[] = [FillingOrderStatus.EMPTIES_PICKED, FillingOrderStatus.AT_STATION, FillingOrderStatus.FILLED];

/**
 * [launch] Whether the driver is on the road for work, for the driver app's location sharing while it is off
 * screen (`share` in the answer to `PATCH /drivers/:id/location`, API_CONTRACT §7.14; UX_MOBILE §7.2): a trip of
 * theirs IN_PROGRESS, or a refill of theirs past "Leave store" with no cylinder received back yet, that started
 * (the trip's `started_at`, the refill's first pickup `picked_up_at`) less than {@link RUN_SHARING_MAX_HOURS}
 * hours ago. When it is false the phone stops sharing: that is how it learns, even with the app off screen, that
 * the shop received the refill, the trip was finished or the office aborted it.
 */
export async function onTheRoad(db: Db, driverId: string, now: Date = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - RUN_SHARING_MAX_HOURS * 3_600_000);
  const trip = await db.trip.findFirst({
    where: { driverId, status: TripStatus.IN_PROGRESS, startedAt: { gt: since } },
    select: { id: true },
  });
  if (trip) return true;
  const refill = await db.fillingOrder.findFirst({
    where: {
      assignedDriverId: driverId,
      status: { in: DRIVING_REFILL },
      pickedUpAt: { gt: since },
      cylinders: { none: { status: FillingOrderCylinderStatus.RETURNED } },
    },
    select: { id: true },
  });
  return refill !== null;
}
