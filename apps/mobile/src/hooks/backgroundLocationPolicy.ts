/**
 * [launch] The driver app's location sharing while it is off screen: the rules, with no React Native or
 * Expo import, so the API's unit tests run them (apps/api/test/unit/ui/mobile-launch-background-location.spec.ts).
 * driverLocationTask.ts wires them to expo-location's foreground service and the API.
 *
 * Why: on screen, useLiveLocation sends over the `/drivers` socket. Behind Google Maps' directions, a call,
 * WhatsApp or with the screen off, nothing was sent, so the office's dot froze and the shop's card hid. During a
 * trip or a refill run, Android's foreground service ("Sharing your location" in the notifications) now keeps
 * the phone's location coming, and each position is reported with `PATCH /drivers/:id/location`.
 *
 * What is sent: the phone gives a position every 15 seconds, moving or not (expo-location `timeInterval`, no
 * distance filter). One goes out when the phone has moved 25 m since the last report (as on screen), or when a
 * minute has passed (the heartbeat: a driver who stands still stays on the shop's map, which hides a position
 * older than 3 minutes). Never two within 10 seconds (the server keeps one per 5), never a position older than
 * a minute (the server stamps a report with its own time), and nothing at all while the phone gives none (phone
 * off, no location): the shop's card then hides, as it should.
 *
 * When it ends: Today stops it when its answers show the work is over, and each report's answer says whether
 * the driver is still on the road (`share`), so the phone also learns it with the app off screen (the shop
 * received the refill, the trip was finished or aborted). A run left open stops counting 12 hours after it
 * started, on both sides.
 */
import { LOCATION_HEARTBEAT_MS } from './locationHeartbeat';

/** How often the phone is asked for a position while sharing in the background. */
export const BACKGROUND_FIX_INTERVAL_MS = 15_000;
/** A move this long is reported at once (as the on-screen watch's distance filter). */
export const BACKGROUND_MIN_MOVE_M = 25;
/** Never two reports closer together than this (a little under the fix interval, for the phone's jitter). */
export const BACKGROUND_MIN_GAP_MS = 10_000;
/** A position older than this is not reported: the office would see an old place as new. */
export const BACKGROUND_MAX_FIX_AGE_MS = 60_000;

/**
 * Refill stages with the van on the road (shared-types REFILL_STAGES): the empties picked up, at the filling
 * station, coming back. Not before the first pick-up, and not once back at the store.
 */
export const DRIVING_REFILL_STAGES: readonly string[] = ['PICKED_UP', 'AT_STATION', 'COMING_BACK'];

/**
 * A run stops counting this long after it started, finished or not: a trip nobody finished, or a refill the shop
 * never scanned in, never keeps the phone sharing overnight. The server uses the same limit for `share`
 * (apps/api/src/modules/drivers/on-the-road.ts `RUN_SHARING_MAX_HOURS`).
 */
export const RUN_SHARING_MAX_MS = 12 * 60 * 60_000;

/** One position from the phone: where, and when the phone took it (milliseconds since 1970). */
export interface Fix {
  lat: number;
  lng: number;
  at: number;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * The newest usable position in a location task's `data.locations` (expo-location LocationObject[]:
 * `{ coords: { latitude, longitude }, timestamp }`), or null. Anything malformed is skipped.
 */
export function newestFix(locations: unknown): Fix | null {
  if (!Array.isArray(locations)) return null;
  let newest: Fix | null = null;
  for (const item of locations) {
    if (!item || typeof item !== 'object') continue;
    const { coords, timestamp } = item as { coords?: { latitude?: unknown; longitude?: unknown } | null; timestamp?: unknown };
    const lat = coords?.latitude;
    const lng = coords?.longitude;
    if (!finite(lat) || !finite(lng) || !finite(timestamp)) continue;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    if (!newest || timestamp > newest.at) newest = { lat, lng, at: timestamp };
  }
  return newest;
}

/** Metres between two points on the earth (haversine). */
export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface SendPolicy {
  /** True when this position should be reported now (`now` = the phone's clock, ms). */
  shouldSend(fix: Fix, now: number): boolean;
  /** The position was reported (the server answered OK). A failed report isn't: the next position tries again. */
  sent(fix: Fix, now: number): void;
  /** Sharing stopped: the next sharing starts with a report at once. */
  reset(): void;
}

export function createSendPolicy(): SendPolicy {
  let last: { lat: number; lng: number; sentAt: number } | null = null;
  return {
    shouldSend(fix, now) {
      if (now - fix.at > BACKGROUND_MAX_FIX_AGE_MS) return false;
      if (last === null) return true;
      const gap = now - last.sentAt;
      // A clock set back: report, rather than wait for a time that may be far away.
      if (gap < 0) return true;
      if (gap < BACKGROUND_MIN_GAP_MS) return false;
      if (gap >= LOCATION_HEARTBEAT_MS) return true;
      return distanceMeters(last, fix) >= BACKGROUND_MIN_MOVE_M;
    },
    sent(fix, now) {
      last = { lat: fix.lat, lng: fix.lng, sentAt: now };
    },
    reset() {
      last = null;
    },
  };
}

/**
 * True while a run that started at `startedAt` (ISO) is under {@link RUN_SHARING_MAX_MS} old. A start the
 * answer doesn't give (an older server) counts as recent: the server's `share` still ends it.
 */
export function runStillShared(startedAt: string | null | undefined, now: number): boolean {
  const at = startedAt ? Date.parse(startedAt) : Number.NaN;
  return !Number.isFinite(at) || now - at < RUN_SHARING_MAX_MS;
}

/**
 * The runs the driver app shares its location for in the background (Today), as keys ("trip:<id>",
 * "refill:<id>"): only while the driver is on duty AND on the road for work: a trip in progress (`GET
 * /driver/home` `activeTrip`, from "Start trip" until the trip is finished), or a refill run in a driving
 * stage, each until 12 hours after it started. Empty: off duty, between trips and after the day's work nothing
 * runs in the background (on screen, useLiveLocation still shares while on duty, as before).
 *
 * `null` = not known yet (Today's answers haven't loaded): nothing is started or stopped meanwhile.
 * `refills` = the driver's open refills (`stage`, `pickedUpAt`); undefined while not loaded (an error counts
 * as none). `now` = the phone's clock, ms.
 */
export function backgroundSharingRuns(
  onDuty: boolean,
  home: { activeTrip: { id: string; startedAt?: string | null } | null } | undefined,
  refills: ReadonlyArray<{ id: string; stage: string; pickedUpAt?: string | null }> | undefined,
  now: number,
): string[] | null {
  if (!onDuty) return [];
  if (home === undefined) return null;
  const trip = home.activeTrip && runStillShared(home.activeTrip.startedAt, now) ? [`trip:${home.activeTrip.id}`] : [];
  if (refills === undefined) return trip.length > 0 ? trip : null;
  const driving = refills.filter((refill) => DRIVING_REFILL_STAGES.includes(refill.stage) && runStillShared(refill.pickedUpAt, now));
  return [...trip, ...driving.map((refill) => `refill:${refill.id}`)];
}

/**
 * Answers to a report that end the background sharing, because sending again can't help: the session ended
 * (401 after the API client's renewal failed), not this driver (403, 404), or the app must be updated first
 * (APP_UPDATE_REQUIRED, APP_RESTART_TO_UPDATE). No answer, a timeout or a server fault (5xx) keeps it: the next
 * position tries again.
 */
export function endsBackgroundSharing(error: { status: number | null; code: string }): boolean {
  if (error.code === 'APP_UPDATE_REQUIRED' || error.code === 'APP_RESTART_TO_UPDATE') return true;
  return error.status === 401 || error.status === 403 || error.status === 404 || error.status === 426;
}
