/**
 * [launch C-S3] The driver app's location heartbeat.
 *
 * The phone's watch reports only after the phone has moved 25 m (useLiveLocation.ts). A driver who stands
 * still (unloading, collecting empties, waiting for the customer, a traffic jam) would send nothing, and the
 * shop's tracking shows only a position reported in the last 3 minutes (the API's
 * SHOP_POSITION_MAX_AGE_MINUTES), so his dot would hide while he waits.
 *
 * So, while the app is on screen and connected, this sends a fresh position whenever nothing has gone out
 * for LOCATION_HEARTBEAT_MS. With the app in the background, the screen off, no signal or the phone's
 * location off, nothing is sent: the shop's card then hides after 3 minutes, as intended.
 *
 * No React Native or Expo import: the API's unit tests run it.
 */

/** While the app is open, a driver who stands still still reports this often. */
export const LOCATION_HEARTBEAT_MS = 60_000;
/** How often the heartbeat looks whether a report is due. */
export const HEARTBEAT_TICK_MS = 15_000;
/** A position request that takes longer is given up; the next tick asks again. */
export const HEARTBEAT_FIX_TIMEOUT_MS = 20_000;

export interface HeartbeatPosition {
  lat: number;
  lng: number;
}

export interface HeartbeatDeps {
  /**
   * True while the app is on screen and this path sends (useLiveLocation; [launch] not while the background
   * sharing sends every position, driverLocationTask.ts).
   */
  isForeground(): boolean;
  /** True while the socket is connected. */
  isConnected(): boolean;
  /** A fresh position from the phone; rejects when it has none (location off, no fix). */
  currentPosition(): Promise<HeartbeatPosition>;
  /** Sends the position as a `location:update`. */
  send(position: HeartbeatPosition): void;
  now(): number;
}

export interface LocationHeartbeat {
  /** A position went out (from the watch): the next heartbeat waits a full period from now. */
  sent(): void;
  /** One look; called every HEARTBEAT_TICK_MS. Never rejects. */
  tick(): Promise<void>;
  /** After this, nothing more is sent, not even a position that arrives later. */
  stop(): void;
}

export function createLocationHeartbeat(deps: HeartbeatDeps): LocationHeartbeat {
  let lastSentAt: number | null = null;
  let busy = false;
  let stopped = false;

  const due = () => lastSentAt === null || deps.now() - lastSentAt >= LOCATION_HEARTBEAT_MS;
  const ready = () => !stopped && deps.isForeground() && deps.isConnected();

  return {
    sent() {
      lastSentAt = deps.now();
    },
    async tick() {
      if (busy || !ready() || !due()) return;
      busy = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const position = await Promise.race([
          deps.currentPosition(),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), HEARTBEAT_FIX_TIMEOUT_MS);
          }),
        ]);
        // Asked again: meanwhile the app may have gone to the background, lost its connection, or the watch
        // may have sent a position.
        if (position && ready() && due()) {
          deps.send(position);
          lastSentAt = deps.now();
        }
      } catch {
        // No position (the phone's location is off, or no fix): nothing is sent.
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        busy = false;
      }
    },
    stop() {
      stopped = true;
    },
  };
}
