import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { create } from 'zustand';
import i18n from '../i18n';
import { IS_DRIVER_APP } from '../api/appInfo';
import { api } from '../api/client';
import { toApiError } from '../api/errors';
import { useAuthStore } from '../store/auth';
import { BACKGROUND_FIX_INTERVAL_MS, createSendPolicy, endsBackgroundSharing, newestFix } from './backgroundLocationPolicy';

/**
 * [launch] The driver app's location sharing while it is off screen (driver spec §1.1; UX_MOBILE §7.2 Live
 * location). The rules are in backgroundLocationPolicy.ts.
 *
 * - **How:** expo-location's foreground service (`startLocationUpdatesAsync` with `foregroundService`). Android
 *   shows "Sharing your location" in the notifications while it runs, and the phone keeps giving positions with
 *   the app behind Google Maps, in a call, in WhatsApp or with the screen off. It needs only the location
 *   permission the app already has ("While using the app"): a location service started while the app is on
 *   screen keeps it in the background (Android 10+). The driver is never asked for "Allow all the time".
 *   [launch] Android 13+ shows the notification only with the notification permission: Today asks for it
 *   once per app run, right after the location question (`askNotificationsOnce`, from useLiveLocation), so no
 *   start waits for an answer; "Don't allow" hides the notification, never the sharing.
 *   Android 8.0 never runs the service (`SCREEN_ONLY_ANDROID`): only the screen shares there.
 * - **When:** only while Today says so (`useBackgroundLocation`): on duty AND a trip in progress or a refill
 *   run on the road, for at most 12 hours from the run's start. It stops when Today sees that end, when the
 *   driver goes off duty, on sign-out (the session store empties: a refused renewal ends the session too), when
 *   a report is refused for good (`endsBackgroundSharing`: 401, 403, 404, the app must be updated), and when a
 *   report's answer says the driver is no longer on the road (`share: false`, API_CONTRACT §7.14): that is how
 *   it learns, with the app off screen, that the shop received the refill or the trip was finished or aborted.
 *   Such a stop holds until another run is on the road. Never in the shop app.
 * - **One sender:** while the service runs (`backgroundOwnsSending()`), every position goes from here over HTTP,
 *   on screen too, and useLiveLocation's socket sends none (it still says "online" and shows "Location
 *   paused"). Otherwise useLiveLocation sends, as before. The server relays HTTP reports to the office's live
 *   map (API_CONTRACT §7.14).
 * - **The report:** `PATCH /drivers/:id/location` through the app's API client: the same server address, the
 *   app headers (X-App-Variant, X-App-Version: the sign-in gate SEC-040) and the session saved at sign-in
 *   (SecureStore, read at boot), renewed by the client's single refresh on a 401. One report at a time.
 * - **Only this run's sharing:** Android may hand the task positions in a fresh start of the app (after a
 *   phone restart, or after Android closed the app), with no notification showing. Those are never sent: the
 *   updates are stopped, and they start again when the driver opens the app.
 * - Leaving Today (Android closing the screen, a swipe from recents) doesn't stop it: the trip goes on, and
 *   so does the notification. `killServiceOnDestroy: false`.
 * - **Android's Doze:** expo-location hands the task its positions through Android's JobScheduler. With the
 *   screen off on battery for a few minutes, Android may hold those jobs for 5 to 15 minutes (light Doze), so
 *   the reports come late, each with the newest position. Not with the screen on (Google Maps' directions),
 *   not while charging, and not when the app's battery setting is "Unrestricted" (an app Android doesn't
 *   optimise): the office sets that at install (UX_MOBILE §7.2, TEST_CASES DRV-076).
 */

export const DRIVER_LOCATION_TASK = 'smartfleet-driver-location';

/**
 * `off`: not sharing in the background. `on`: the service runs. `waiting`: wanted, but the permission is
 * missing, the phone's location is off, or the app went off screen before it could start (it starts the next
 * time the app is on screen). `failed`: Android refused to start it twice: only the screen shares.
 * [launch] `screenOnly`: wanted, on Android 8.0, where it never starts: only the screen shares.
 */
export type BackgroundSharing = 'off' | 'on' | 'waiting' | 'failed' | 'screenOnly';

const useBackgroundStore = create<{ sharing: BackgroundSharing }>(() => ({ sharing: 'off' }));

/** The background sharing's state, for Today's duty row. */
export function useBackgroundSharing(): BackgroundSharing {
  return useBackgroundStore((s) => s.sharing);
}

/** The same, outside React. */
export function backgroundSharingState(): BackgroundSharing {
  return useBackgroundStore.getState().sharing;
}

/** True while the foreground service sends the positions: useLiveLocation's socket then sends none. */
export function backgroundOwnsSending(): boolean {
  return useBackgroundStore.getState().sharing === 'on';
}

/** A start Android refused while the app was on screen is tried once more after this. */
const START_RETRY_MS = 3_000;

/**
 * [launch] Android 8.0 (API 26): the service is never started. Its notification uses the app's adaptive
 * launcher icon as its small icon (expo-location 17), and on 8.0 (fixed in 8.1) that can crash the phone's
 * System UI again and again while it shows. There only the screen shares (useLiveLocation), and Today says
 * "Keep this app open while driving." Android 8.1 and newer are unchanged.
 */
const SCREEN_ONLY_ANDROID = Platform.OS === 'android' && Platform.Version === 26;

type NotificationsModule = typeof import('expo-notifications');

/** [launch] The notification permission is asked about at most once per app run. */
let notificationsAsked = false;

/**
 * [launch] Android 13+ shows the service's notification ("Sharing your location") only with the notification
 * permission, and nothing else asks for it: push.ts asks only once a push token exists, and the 1.0.0 APKs get
 * none (no Expo project id). So Today asks, right after the location question (useLiveLocation): on screen and
 * before any trip or refill, and nothing waits for the answer. Starting the sharing never asks. Driver app
 * only, once per app run, and only if Android still lets the app ask. Never throws; "Don't allow" never stops
 * the sharing, only the notification is missing. Guarded like push.ts's.
 */
export async function askNotificationsOnce(): Promise<void> {
  if (notificationsAsked || !IS_DRIVER_APP || Platform.OS !== 'android' || Platform.Version < 33) return;
  notificationsAsked = true;
  try {
    const notifications = require('expo-notifications') as NotificationsModule;
    const permission = await notifications.getPermissionsAsync();
    if (!permission.granted && permission.canAskAgain) await notifications.requestPermissionsAsync();
  } catch {
    // No answer: nothing waits for it.
  }
}

/** What Today wants; false in a fresh start of the app until Today says otherwise. */
let wanted = false;
let startRetried = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
/** start/stop calls run one after another, each reading `wanted` when its turn comes. */
let queue: Promise<void> = Promise.resolve();
let reporting = false;
const policy = createSendPolicy();

function setSharing(sharing: BackgroundSharing): void {
  if (useBackgroundStore.getState().sharing !== sharing) useBackgroundStore.setState({ sharing });
}

/** Brings the native side in line with `wanted`. */
function reconcile(): Promise<void> {
  queue = queue.then(apply, apply);
  return queue;
}

async function isRegistered(): Promise<boolean> {
  try {
    return await Location.hasStartedLocationUpdatesAsync(DRIVER_LOCATION_TASK);
  } catch {
    return false;
  }
}

async function stopUpdates(): Promise<void> {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  startRetried = false;
  if (await isRegistered()) {
    try {
      await Location.stopLocationUpdatesAsync(DRIVER_LOCATION_TASK);
    } catch {
      // Already gone.
    }
  }
  policy.reset();
  setSharing('off');
}

async function startUpdates(): Promise<void> {
  // [launch] Android 8.0: never started, never retried; the screen shares.
  if (SCREEN_ONLY_ANDROID) return setSharing('screenOnly');
  if (backgroundOwnsSending() && (await isRegistered())) return;
  const permission = await Location.getForegroundPermissionsAsync().catch(() => null);
  if (!permission?.granted) return setSharing('waiting');
  const locationOn = await Location.hasServicesEnabledAsync().catch(() => false);
  if (!locationOn) return setSharing('waiting');
  // Android starts a location service only while the app is on screen; the next 'active' tries again.
  // [launch] No question here: Today asks about notifications (askNotificationsOnce), so no start waits.
  if (AppState.currentState !== 'active') return setSharing('waiting');
  try {
    await Location.startLocationUpdatesAsync(DRIVER_LOCATION_TASK, {
      // Wi-Fi and mobile towers, about a street away, light on the battery. On screen the app's own watch asks
      // for GPS, and Google Maps' directions do too: those better positions reach this task as well.
      accuracy: Location.Accuracy.Balanced,
      timeInterval: BACKGROUND_FIX_INTERVAL_MS,
      // No distance filter: a position every 15 s even standing still, for the heartbeat (the policy filters).
      distanceInterval: 0,
      foregroundService: {
        notificationTitle: i18n.t('driver.location.service.title'),
        notificationBody: i18n.t('driver.location.service.body'),
        killServiceOnDestroy: false,
      },
    });
    if (!wanted) return; // Today changed its mind meanwhile: the queued apply stops it.
    startRetried = false;
    setSharing('on');
  } catch {
    if (!startRetried && AppState.currentState === 'active') {
      startRetried = true;
      setSharing('waiting');
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void reconcile();
      }, START_RETRY_MS);
      return;
    }
    setSharing('failed');
  }
}

async function apply(): Promise<void> {
  if (wanted && IS_DRIVER_APP && useAuthStore.getState().token !== null) await startUpdates();
  else await stopUpdates();
}

/**
 * Today's asks to share, counted: a `share: false` answer to a report sent before the latest ask (a new run on
 * the road meanwhile) doesn't stop it.
 */
let asks = 0;

/** Turns the background sharing on or off (Today, sign-out, a refused report). */
export function setBackgroundSharing(next: boolean): Promise<void> {
  wanted = next && IS_DRIVER_APP;
  if (wanted) asks += 1;
  if (wanted && useBackgroundStore.getState().sharing === 'failed') startRetried = false;
  return reconcile();
}

/** Reports one position, if the policy says it's due. Never throws. */
async function report(locations: unknown): Promise<void> {
  const fix = newestFix(locations);
  if (!fix || reporting || !policy.shouldSend(fix, Date.now())) return;
  const { driverId, token } = useAuthStore.getState();
  if (!driverId || !token) {
    void setBackgroundSharing(false);
    return;
  }
  reporting = true;
  const asked = asks;
  try {
    const { data } = await api.patch<{ share?: unknown } | null>(`/drivers/${driverId}/location`, { lat: fix.lat, lng: fix.lng });
    policy.sent(fix, Date.now());
    // The work is over (the shop received the refill, the trip was finished or aborted, or the run is 12 hours
    // old): stop, even with the app off screen. Not when Today asked again while this report was out (the next
    // trip started meanwhile): the next report decides. An older server sends no `share`: Today alone decides.
    if (data?.share === false && asked === asks) void setBackgroundSharing(false);
  } catch (thrown) {
    // No signal or a server fault: the next position (15 s) tries again. A refusal for good stops the service.
    if (endsBackgroundSharing(toApiError(thrown))) void setBackgroundSharing(false);
  } finally {
    reporting = false;
  }
}

/** The task: positions from expo-location, in the app's JS (on screen, in the background, or a fresh start). */
async function onLocations({ data, error }: TaskManager.TaskManagerTaskBody<{ locations?: unknown }>): Promise<void> {
  if (!wanted) {
    // Not this run's sharing (a phone restart, Android closed the app, or it was just stopped): stop it.
    void reconcile();
    return;
  }
  if (error) return;
  await report(data?.locations);
}

// Defined when the JS bundle loads (index.js imports this first), so Android can run the task with no screen.
if (IS_DRIVER_APP) {
  TaskManager.defineTask(DRIVER_LOCATION_TASK, onLocations);

  // Sign-out, or a session that ends (a refused renewal): stop at once.
  useAuthStore.subscribe((state, previous) => {
    if (previous.token !== null && state.token === null) void setBackgroundSharing(false);
  });

  // Back on screen (from Settings, after turning location on, or a start that had to wait): try again.
  AppState.addEventListener('change', (status) => {
    if (status === 'active' && wanted && useBackgroundStore.getState().sharing !== 'on') void reconcile();
  });
}

/**
 * Today: shares in the background while `runs` has a run (`backgroundSharingRuns`: on duty and on the road
 * for work); null = not known yet, nothing changes. It asks again only when the runs change, so a stop the
 * server asked for (`share: false`) holds while Today's answers still show the same runs, and another run on
 * the road (a new trip, the next refill) starts it again. Leaving the screen doesn't stop it (see above).
 */
export function useBackgroundLocation(runs: readonly string[] | null): void {
  const signedIn = useAuthStore((s) => s.token !== null);
  const key = runs === null ? null : runs.join(' ');
  useEffect(() => {
    if (key === null || !IS_DRIVER_APP) return;
    void setBackgroundSharing(key !== '' && signedIn);
  }, [key, signedIn]);
}
