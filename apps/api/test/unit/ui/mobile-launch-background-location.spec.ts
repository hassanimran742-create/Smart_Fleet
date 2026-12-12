/**
 * [launch] DRV-077: the driver app shares its location while it is off screen, during a trip or a refill on the
 * road (apps/mobile/src/hooks/driverLocationTask.ts, backgroundLocationPolicy.ts; UX_MOBILE §7.2 Live location).
 * Before, the office's dot froze and the shop's card hid as soon as the driver opened Google Maps' directions,
 * took a call, sent the customer's WhatsApp or turned the screen off.
 *
 * The rules have no native import and run here as they are. The wiring runs too, with the native modules
 * standing in (expo-location's foreground service, expo-task-manager, expo-notifications' permission, the secure
 * store, AppState, the Android version) and an axios adapter as the server; how Today, useLiveLocation and
 * index.js use it is read from the source (the phone has no test runner). The real phone steps are DRV-076
 * ([launch] DRV-080 on Android 8.0).
 */
import * as fs from 'fs';
import * as path from 'path';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { QueryClient } from '@tanstack/react-query';
import { RUN_SHARING_MAX_HOURS } from '../../../src/modules/drivers/on-the-road';

const MOBILE_SRC = path.resolve(__dirname, '..', '..', '..', '..', 'mobile', 'src');
const MOBILE = path.dirname(MOBILE_SRC);

// The first load compiles the app's API client, i18n and stores (ts-jest): allow for a slow machine.
jest.setTimeout(60_000);

/** What the stand-in native modules saw and will answer (shared with the jest.mock factories). */
const mockNative = {
  variant: 'driver',
  /** Android's API level (Platform.Version): 34 is Android 14, 33 Android 13, 27 Android 8.1, 26 Android 8.0. */
  androidVersion: 34,
  appState: 'active' as string,
  appStateListeners: [] as Array<(status: string) => void>,
  permission: true,
  servicesOn: true,
  registered: false,
  /** Errors the next starts throw, in order. */
  startFailures: [] as Error[],
  starts: [] as Array<{ task: string; options: Record<string, unknown> }>,
  stops: 0,
  defined: new Map<string, (body: { data: unknown; error: unknown }) => Promise<void>>(),
  /** [launch] expo-notifications: the notification permission, and what the driver taps in its dialog. */
  notificationsGranted: true,
  notificationsCanAskAgain: true,
  notificationsAnswer: true,
  notificationsBroken: false,
  notificationChecks: 0,
  notificationAsks: 0,
  /** While set, the permission dialog stays up until it settles. */
  notificationDialog: null as Promise<void> | null,
};

jest.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return mockNative.appState;
    },
    addEventListener: (_event: string, listener: (status: string) => void) => {
      mockNative.appStateListeners.push(listener);
      return { remove() {} };
    },
  },
  Platform: {
    OS: 'android',
    get Version() {
      return mockNative.androidVersion;
    },
    select: (options: Record<string, unknown>) => options.android ?? options.default,
  },
}));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.2.0', extra: { variant: mockNative.variant, apiBaseUrl: 'https://api.test.local/api/v1' } } },
}));
jest.mock('expo-updates', () => ({ updateId: null, isEnabled: false }));
jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    getItemAsync: async (key: string) => store.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => void store.set(key, value),
    deleteItemAsync: async (key: string) => void store.delete(key),
  };
});
jest.mock('expo-location', () => ({
  Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5, BestForNavigation: 6 },
  getForegroundPermissionsAsync: async () => ({ granted: mockNative.permission, status: mockNative.permission ? 'granted' : 'denied' }),
  hasServicesEnabledAsync: async () => mockNative.servicesOn,
  hasStartedLocationUpdatesAsync: async () => mockNative.registered,
  startLocationUpdatesAsync: async (task: string, options: Record<string, unknown>) => {
    const failure = mockNative.startFailures.shift();
    if (failure) throw failure;
    mockNative.starts.push({ task, options });
    mockNative.registered = true;
  },
  stopLocationUpdatesAsync: async () => {
    mockNative.stops += 1;
    mockNative.registered = false;
  },
}));
jest.mock('expo-task-manager', () => ({
  defineTask: (name: string, executor: (body: { data: unknown; error: unknown }) => Promise<void>) => mockNative.defined.set(name, executor),
}));
jest.mock('expo-notifications', () => {
  const answer = () => ({ granted: mockNative.notificationsGranted, canAskAgain: mockNative.notificationsCanAskAgain });
  return {
    getPermissionsAsync: async () => {
      mockNative.notificationChecks += 1;
      if (mockNative.notificationsBroken) throw new Error('no notifications module');
      return answer();
    },
    requestPermissionsAsync: async () => {
      mockNative.notificationAsks += 1;
      if (mockNative.notificationDialog) await mockNative.notificationDialog;
      mockNative.notificationsGranted = mockNative.notificationsAnswer;
      return answer();
    },
  };
});

type TaskModule = typeof import('../../../../mobile/src/hooks/driverLocationTask');
type ClientModule = typeof import('../../../../mobile/src/api/client');
type AuthModule = typeof import('../../../../mobile/src/store/auth');
type Policy = typeof import('../../../../mobile/src/hooks/backgroundLocationPolicy');

/* eslint-disable @typescript-eslint/no-var-requires */
const policyModule = require(path.join(MOBILE_SRC, 'hooks', 'backgroundLocationPolicy.ts')) as Policy;
const { LOCATION_HEARTBEAT_MS } = require(path.join(MOBILE_SRC, 'hooks', 'locationHeartbeat.ts')) as typeof import('../../../../mobile/src/hooks/locationHeartbeat');
const { AxiosError } = require('axios') as typeof import('axios');
/* eslint-enable @typescript-eslint/no-var-requires */

const {
  BACKGROUND_FIX_INTERVAL_MS,
  BACKGROUND_MIN_GAP_MS,
  BACKGROUND_MAX_FIX_AGE_MS,
  RUN_SHARING_MAX_MS,
  createSendPolicy,
  newestFix,
  distanceMeters,
  backgroundSharingRuns,
  runStillShared,
  endsBackgroundSharing,
} = policyModule;

const read = (...parts: string[]) => fs.readFileSync(path.join(MOBILE_SRC, ...parts), 'utf8').replace(/\r\n/g, '\n');

/** About `metres` north of `lat` (1° of latitude ≈ 111 km). */
const north = (lat: number, metres: number) => lat + metres / 111_195;
const HOME = { lat: 31.52, lng: 74.35 };

describe('DRV-077 the background sharing rules (backgroundLocationPolicy.ts)', () => {
  /** Runs the policy over `ms` of fixes every 15 s, with the van at `where(t)`; returns the report times. */
  function drive(ms: number, where: (t: number) => { lat: number; lng: number }, start = 1_000_000): number[] {
    const policy = createSendPolicy();
    const sent: number[] = [];
    for (let t = start; t <= start + ms; t += BACKGROUND_FIX_INTERVAL_MS) {
      const fix = { ...where(t - start), at: t };
      if (policy.shouldSend(fix, t)) {
        policy.sent(fix, t);
        sent.push(t);
      }
    }
    return sent;
  }
  const gaps = (times: number[]) => times.slice(1).map((t, i) => t - times[i]);

  it('DRV-077 standing still for 20 minutes, it still reports at least every 75 s (the shop hides after 3 minutes)', () => {
    const sent = drive(20 * 60_000, () => HOME);
    expect(sent.length).toBeGreaterThanOrEqual(16);
    expect(Math.max(...gaps(sent))).toBeLessThanOrEqual(LOCATION_HEARTBEAT_MS + BACKGROUND_FIX_INTERVAL_MS);
    expect(LOCATION_HEARTBEAT_MS + BACKGROUND_FIX_INTERVAL_MS).toBeLessThan(3 * 60_000);
  });

  it('DRV-077 driving at 30 km/h, every position goes (15 s apart); never two within 10 s', () => {
    const sent = drive(10 * 60_000, (t) => ({ lat: north(HOME.lat, (30_000 / 3_600_000) * t), lng: HOME.lng }));
    expect(sent).toHaveLength(41);
    expect(gaps(sent).every((gap) => gap === BACKGROUND_FIX_INTERVAL_MS)).toBe(true);
    const policy = createSendPolicy();
    const first = { ...HOME, at: 0 };
    policy.sent(first, 0);
    const far = { lat: north(HOME.lat, 500), lng: HOME.lng, at: BACKGROUND_MIN_GAP_MS - 1 };
    expect(policy.shouldSend(far, BACKGROUND_MIN_GAP_MS - 1)).toBe(false);
    expect(policy.shouldSend({ ...far, at: BACKGROUND_MIN_GAP_MS }, BACKGROUND_MIN_GAP_MS)).toBe(true);
  });

  it('DRV-077 a move under 25 m waits for the minute; 25 m goes at once', () => {
    const policy = createSendPolicy();
    policy.sent({ ...HOME, at: 0 }, 0);
    expect(policy.shouldSend({ lat: north(HOME.lat, 20), lng: HOME.lng, at: 15_000 }, 15_000)).toBe(false);
    expect(policy.shouldSend({ lat: north(HOME.lat, 26), lng: HOME.lng, at: 15_000 }, 15_000)).toBe(true);
    expect(policy.shouldSend({ lat: north(HOME.lat, 20), lng: HOME.lng, at: LOCATION_HEARTBEAT_MS }, LOCATION_HEARTBEAT_MS)).toBe(true);
    expect(Math.round(distanceMeters(HOME, { lat: north(HOME.lat, 100), lng: HOME.lng }))).toBe(100);
  });

  it('DRV-077 an old position is never sent; a failed report is retried with the next one; reset starts afresh', () => {
    const policy = createSendPolicy();
    const now = 10 * 60_000;
    expect(policy.shouldSend({ ...HOME, at: now - BACKGROUND_MAX_FIX_AGE_MS - 1 }, now)).toBe(false);
    expect(policy.shouldSend({ ...HOME, at: now - 5_000 }, now)).toBe(true);
    // Not marked sent (the server didn't answer OK): the next position 15 s later goes.
    expect(policy.shouldSend({ ...HOME, at: now + 15_000 }, now + 15_000)).toBe(true);
    policy.sent({ ...HOME, at: now + 15_000 }, now + 15_000);
    expect(policy.shouldSend({ ...HOME, at: now + 30_000 }, now + 30_000)).toBe(false);
    policy.reset();
    expect(policy.shouldSend({ ...HOME, at: now + 30_000 }, now + 30_000)).toBe(true);
  });

  it("DRV-077 newestFix takes the newest valid position of the task's data, and skips anything malformed", () => {
    const at = (t: number, lat: unknown = 31.5, lng: unknown = 74.3) => ({ coords: { latitude: lat, longitude: lng, accuracy: 30 }, timestamp: t });
    expect(newestFix([at(1), at(3, 31.6), at(2)])).toEqual({ lat: 31.6, lng: 74.3, at: 3 });
    expect(newestFix([at(5, 'x'), at(6, 91), at(7, 31.5, NaN), null, 'junk', at(4)])).toEqual({ lat: 31.5, lng: 74.3, at: 4 });
    expect(newestFix(undefined)).toBeNull();
    expect(newestFix([])).toBeNull();
    expect(newestFix([{ coords: null, timestamp: 1 }])).toBeNull();
  });

  it('DRV-077 it runs only on duty AND on the road: a trip in progress, or a refill picked up, at the station or coming back', () => {
    const now = Date.parse('2026-12-11T10:00:00.000Z');
    const started = '2026-12-11T08:00:00.000Z';
    const trip = { activeTrip: { id: 't1', startedAt: started } };
    const noTrip = { activeTrip: null };
    const refill = (stage: string, id = 'r1') => ({ id, stage, pickedUpAt: started });
    expect(backgroundSharingRuns(false, trip, [refill('AT_STATION')], now)).toEqual([]);
    expect(backgroundSharingRuns(true, undefined, undefined, now)).toBeNull();
    expect(backgroundSharingRuns(true, trip, undefined, now)).toEqual(['trip:t1']);
    expect(backgroundSharingRuns(true, noTrip, undefined, now)).toBeNull();
    expect(backgroundSharingRuns(true, noTrip, [], now)).toEqual([]);
    for (const stage of ['PICKED_UP', 'AT_STATION', 'COMING_BACK']) expect(backgroundSharingRuns(true, noTrip, [refill(stage)], now)).toEqual(['refill:r1']);
    for (const stage of ['NEEDS_DRIVER', 'DRIVER_ASSIGNED', 'PICKING_UP', 'BACK_AT_STORE', 'DONE', 'CANCELLED']) {
      expect(backgroundSharingRuns(true, noTrip, [refill(stage)], now)).toEqual([]);
    }
    // Each run on the road has its own key, so a new one (the next trip, another refill) changes the answer.
    expect(backgroundSharingRuns(true, trip, [refill('COMING_BACK', 'r1'), refill('BACK_AT_STORE', 'r2'), refill('PICKED_UP', 'r3')], now)).toEqual([
      'trip:t1',
      'refill:r1',
      'refill:r3',
    ]);
  });

  it('DRV-077 a run stops counting 12 hours after it started, finished or not (a trip nobody finished, a refill never scanned in)', () => {
    const start = Date.parse('2026-12-11T08:00:00.000Z');
    const iso = new Date(start).toISOString();
    expect(RUN_SHARING_MAX_MS).toBe(12 * 60 * 60_000);
    expect(runStillShared(iso, start + RUN_SHARING_MAX_MS - 1)).toBe(true);
    expect(runStillShared(iso, start + RUN_SHARING_MAX_MS)).toBe(false);
    // A start the answer doesn't give (an older server) counts as recent: the server's `share` still ends it.
    expect(runStillShared(null, start)).toBe(true);
    expect(runStillShared(undefined, start)).toBe(true);
    expect(runStillShared('not a date', start)).toBe(true);
    const late = start + 13 * 60 * 60_000;
    expect(backgroundSharingRuns(true, { activeTrip: { id: 't1', startedAt: iso } }, [], late)).toEqual([]);
    expect(backgroundSharingRuns(true, { activeTrip: null }, [{ id: 'r1', stage: 'COMING_BACK', pickedUpAt: iso }], late)).toEqual([]);
    // The server keeps the same limit (`share`, DRV-079).
    expect(RUN_SHARING_MAX_HOURS * 60 * 60_000).toBe(RUN_SHARING_MAX_MS);
  });

  it('DRV-077 a refusal for good ends it (session ended, not this driver, update needed); no signal or a server fault never does', () => {
    for (const ends of [
      { status: 401, code: 'AUTH_REFRESH_INVALID' },
      { status: 403, code: 'PERMISSION_DENIED' },
      { status: 404, code: 'NOT_FOUND' },
      { status: 426, code: 'APP_UPDATE_REQUIRED' },
      { status: 426, code: 'APP_RESTART_TO_UPDATE' },
    ]) {
      expect({ ...ends, ends: endsBackgroundSharing(ends) }).toEqual({ ...ends, ends: true });
    }
    for (const keeps of [
      { status: null, code: 'NETWORK_OFFLINE' },
      { status: null, code: 'NETWORK_TIMEOUT' },
      { status: 500, code: 'INTERNAL_ERROR' },
      { status: 503, code: 'SERVICE_UNAVAILABLE' },
      { status: 400, code: 'VALIDATION_FAILED' },
      { status: 429, code: 'RATE_LIMITED' },
    ]) {
      expect({ ...keeps, ends: endsBackgroundSharing(keeps) }).toEqual({ ...keeps, ends: false });
    }
  });
});

describe('DRV-077 the foreground service and the reports (driverLocationTask.ts, native modules standing in)', () => {
  interface Loaded {
    task: TaskModule;
    client: ClientModule;
    auth: AuthModule;
    calls: Array<{ method: string; url: string; data: unknown; headers: Record<string, string | undefined> }>;
    answer: { status: number; body: unknown };
    /** While set, the server answers only once it settles (a slow network). */
    gate: Promise<void> | null;
  }

  let clock = 1_000_000;
  beforeEach(() => {
    clock = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    Object.assign(mockNative, {
      variant: 'driver',
      androidVersion: 34,
      appState: 'active',
      appStateListeners: [],
      permission: true,
      servicesOn: true,
      registered: false,
      startFailures: [],
      starts: [],
      stops: 0,
      notificationsGranted: true,
      notificationsCanAskAgain: true,
      notificationsAnswer: true,
      notificationsBroken: false,
      notificationChecks: 0,
      notificationAsks: 0,
      notificationDialog: null,
    });
    mockNative.defined.clear();
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  /** A JWT-shaped token for a driver. */
  const driverToken = (n = 1) =>
    `h.${Buffer.from(JSON.stringify({ sub: 'user-7', role: 'DRIVER', driverId: 'drv-7', n })).toString('base64url')}.s`;

  /** A fresh start of the app's JS (module state and all), signed in as a driver unless told otherwise. */
  async function load(signedIn = true): Promise<Loaded> {
    let loaded: Omit<Loaded, 'calls' | 'answer' | 'gate'> | undefined;
    jest.isolateModules(() => {
      loaded = {
        task: require(path.join(MOBILE_SRC, 'hooks', 'driverLocationTask.ts')) as TaskModule,
        client: require(path.join(MOBILE_SRC, 'api', 'client.ts')) as ClientModule,
        auth: require(path.join(MOBILE_SRC, 'store', 'auth.ts')) as AuthModule,
      };
    });
    if (!loaded) throw new Error('not loaded');
    const result: Loaded = { ...loaded, calls: [], answer: { status: 200, body: { ok: true, zoneId: null } }, gate: null };
    const adapter: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
      const headers: Record<string, string | undefined> = {};
      for (const name of ['Authorization', 'X-App-Version', 'X-App-Variant', 'X-Request-Id']) headers[name] = config.headers.get(name) as string | undefined;
      result.calls.push({ method: config.method ?? '', url: config.url ?? '', data: config.data ? JSON.parse(String(config.data)) : null, headers });
      if (result.gate) await result.gate;
      const response = { status: result.answer.status, statusText: '', data: result.answer.body, headers: {}, config, request: {} } as AxiosResponse;
      if (result.answer.status === 0) throw new AxiosError('Network Error', 'ERR_NETWORK', config);
      if (result.answer.status >= 400) throw new AxiosError(`status ${result.answer.status}`, 'ERR_BAD_RESPONSE', config, {}, response);
      return response;
    };
    result.client.api.defaults.adapter = adapter;
    if (signedIn) await result.auth.useAuthStore.getState().set({ accessToken: driverToken(), refreshToken: 'refresh-1', role: 'DRIVER' });
    return result;
  }

  const executor = () => {
    const run = mockNative.defined.get('smartfleet-driver-location');
    if (!run) throw new Error('the task is not defined');
    return run;
  };
  /** Android hands the task positions, as expo-location does. */
  const deliver = (lat: number, lng = HOME.lng, at = clock) =>
    executor()({ data: { locations: [{ coords: { latitude: lat, longitude: lng, accuracy: 25 }, timestamp: at }] }, error: null });
  const comeBack = (status: string) => {
    mockNative.appState = status;
    for (const listener of mockNative.appStateListeners) listener(status);
  };

  it('DRV-077 the driver app defines the task when the bundle loads; the shop app defines none and starts nothing', async () => {
    await load();
    expect([...mockNative.defined.keys()]).toEqual(['smartfleet-driver-location']);
    mockNative.defined.clear();
    mockNative.variant = 'distributor';
    const shop = await load();
    expect(mockNative.defined.size).toBe(0);
    await shop.task.setBackgroundSharing(true);
    expect(mockNative.starts).toEqual([]);
    expect(shop.task.backgroundOwnsSending()).toBe(false);
  });

  it('DRV-077 on the road it starts the foreground service: Balanced, every 15 s, no distance filter, the notification, kept after the screen closes', async () => {
    const app = await load();
    await app.task.setBackgroundSharing(true);
    expect(mockNative.starts).toEqual([
      {
        task: 'smartfleet-driver-location',
        options: {
          accuracy: 3,
          timeInterval: 15_000,
          distanceInterval: 0,
          foregroundService: {
            notificationTitle: 'Sharing your location',
            notificationBody: 'Only during a delivery or a refill.',
            killServiceOnDestroy: false,
          },
        },
      },
    ]);
    expect(app.task.backgroundOwnsSending()).toBe(true);
    // Asked again (Today re-renders): no second start.
    await app.task.setBackgroundSharing(true);
    expect(mockNative.starts).toHaveLength(1);
    // Off the road (the trip finished): stopped, and the screen sends again.
    await app.task.setBackgroundSharing(false);
    expect({ stops: mockNative.stops, registered: mockNative.registered, owns: app.task.backgroundOwnsSending() }).toEqual({ stops: 1, registered: false, owns: false });
  });

  it('DRV-077 each due position goes to PATCH /drivers/:id/location with the session and the app headers', async () => {
    const app = await load();
    await app.task.setBackgroundSharing(true);
    await deliver(HOME.lat);
    expect(app.calls).toHaveLength(1);
    expect(app.calls[0]).toMatchObject({
      method: 'patch',
      url: '/drivers/drv-7/location',
      data: { lat: HOME.lat, lng: HOME.lng },
      headers: { Authorization: `Bearer ${driverToken()}`, 'X-App-Version': '1.2.0', 'X-App-Variant': 'driver' },
    });
    expect(app.client.api.defaults.baseURL).toBe('https://api.test.local/api/v1');
    // 15 s later, 10 m away: not due. A minute after the last report: the heartbeat goes.
    clock += 15_000;
    await deliver(north(HOME.lat, 10));
    expect(app.calls).toHaveLength(1);
    clock += LOCATION_HEARTBEAT_MS - 15_000;
    await deliver(north(HOME.lat, 10));
    expect(app.calls).toHaveLength(2);
    // 15 s later, 200 m away: goes at once.
    clock += 15_000;
    await deliver(north(HOME.lat, 210));
    expect(app.calls).toHaveLength(3);
  });

  it('DRV-077 no signal or a server fault keeps it running and the next position tries again; a refusal for good stops it', async () => {
    const app = await load();
    await app.task.setBackgroundSharing(true);
    app.answer = { status: 0, body: null };
    await deliver(HOME.lat);
    app.answer = { status: 503, body: { statusCode: 503, code: 'SERVICE_UNAVAILABLE', message: 'busy' } };
    clock += 15_000;
    await deliver(HOME.lat);
    expect({ calls: app.calls.length, stops: mockNative.stops, owns: app.task.backgroundOwnsSending() }).toEqual({ calls: 2, stops: 0, owns: true });
    app.answer = { status: 200, body: { ok: true } };
    clock += 15_000;
    await deliver(HOME.lat);
    expect(app.calls).toHaveLength(3);
    // The driver's record is gone (404): stopped, quietly.
    app.answer = { status: 404, body: { statusCode: 404, code: 'NOT_FOUND', message: 'Not found' } };
    clock += LOCATION_HEARTBEAT_MS;
    await deliver(HOME.lat);
    await new Promise((resolve) => setImmediate(resolve));
    expect({ stops: mockNative.stops, owns: app.task.backgroundOwnsSending() }).toEqual({ stops: 1, owns: false });
  });

  it('DRV-077 an answer with share: false (the work is over) stops it, also off screen; it starts again only for another run', async () => {
    const app = await load();
    await app.task.setBackgroundSharing(true);
    // An older server sends no `share`: it goes on.
    app.answer = { status: 200, body: { ok: true, zoneId: null } };
    await deliver(HOME.lat);
    // Still on the road.
    app.answer = { status: 200, body: { ok: true, zoneId: null, share: true } };
    clock += LOCATION_HEARTBEAT_MS;
    await deliver(HOME.lat);
    expect({ calls: app.calls.length, stops: mockNative.stops, owns: app.task.backgroundOwnsSending() }).toEqual({ calls: 2, stops: 0, owns: true });
    // The shop scanned the refill in while the app is off screen: the next report's answer stops it.
    mockNative.appState = 'background';
    app.answer = { status: 200, body: { ok: true, zoneId: null, share: false } };
    clock += LOCATION_HEARTBEAT_MS;
    await deliver(HOME.lat);
    await new Promise((resolve) => setImmediate(resolve));
    expect({ calls: app.calls.length, stops: mockNative.stops, registered: mockNative.registered, owns: app.task.backgroundOwnsSending() }).toEqual({
      calls: 3,
      stops: 1,
      registered: false,
      owns: false,
    });
    // A position Android still hands over goes nowhere; back on screen it doesn't start by itself.
    clock += LOCATION_HEARTBEAT_MS;
    await deliver(HOME.lat);
    comeBack('active');
    await new Promise((resolve) => setImmediate(resolve));
    expect({ calls: app.calls.length, starts: mockNative.starts.length }).toEqual({ calls: 3, starts: 1 });
    // Today shows another run on the road (useBackgroundLocation asks again): it starts.
    await app.task.setBackgroundSharing(true);
    expect({ starts: mockNative.starts.length, owns: app.task.backgroundOwnsSending() }).toEqual({ starts: 2, owns: true });
  });

  it('DRV-077 a share: false answer to a report sent before Today asked again (the next trip started meanwhile) does not stop it', async () => {
    const app = await load();
    await app.task.setBackgroundSharing(true);
    // A report goes out on a slow network; the server answers it from before the next trip started.
    let release: () => void = () => undefined;
    app.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    app.answer = { status: 200, body: { ok: true, zoneId: null, share: false } };
    const late = deliver(HOME.lat);
    // Meanwhile the driver starts the next trip: Today asks again.
    await app.task.setBackgroundSharing(true);
    release();
    await late;
    await new Promise((resolve) => setImmediate(resolve));
    expect({ calls: app.calls.length, stops: mockNative.stops, owns: app.task.backgroundOwnsSending() }).toEqual({ calls: 1, stops: 0, owns: true });
    // The next report decides: answered false again, it stops.
    app.gate = null;
    clock += LOCATION_HEARTBEAT_MS;
    await deliver(HOME.lat);
    await new Promise((resolve) => setImmediate(resolve));
    expect({ calls: app.calls.length, stops: mockNative.stops, owns: app.task.backgroundOwnsSending() }).toEqual({ calls: 2, stops: 1, owns: false });
  });

  it('DRV-077 a refused renewal ends the session and stops it; so does signing out', async () => {
    const app = await load();
    await app.task.setBackgroundSharing(true);
    // The access token expired and the refresh is refused: the client signs out.
    app.answer = { status: 401, body: { statusCode: 401, code: 'AUTH_TOKEN_INVALID', message: 'expired' } };
    await deliver(HOME.lat);
    await new Promise((resolve) => setImmediate(resolve));
    expect(app.auth.useAuthStore.getState().token).toBeNull();
    expect({ stops: mockNative.stops, owns: app.task.backgroundOwnsSending() }).toEqual({ stops: 1, owns: false });

    const again = await load();
    await again.task.setBackgroundSharing(true);
    expect(again.task.backgroundOwnsSending()).toBe(true);
    await again.auth.useAuthStore.getState().clear();
    await new Promise((resolve) => setImmediate(resolve));
    expect({ stops: mockNative.stops, owns: again.task.backgroundOwnsSending() }).toEqual({ stops: 2, owns: false });
  });

  it("DRV-077 positions in a fresh start of the app (a phone restart, Android closed it) are never sent: the updates stop", async () => {
    mockNative.registered = true; // left registered by the last run
    const app = await load();
    await deliver(HOME.lat);
    await new Promise((resolve) => setImmediate(resolve));
    expect({ calls: app.calls.length, stops: mockNative.stops, registered: mockNative.registered }).toEqual({ calls: 0, stops: 1, registered: false });
    // The driver opens the app and Today, still on a trip, starts it again (with the notification).
    await app.task.setBackgroundSharing(true);
    expect(mockNative.starts).toHaveLength(1);
  });

  it('DRV-077 no permission, location off or off screen: it waits, and starts when the app is back on screen', async () => {
    const app = await load();
    mockNative.permission = false;
    await app.task.setBackgroundSharing(true);
    expect(mockNative.starts).toEqual([]);
    expect(app.task.backgroundSharingState()).toBe('waiting');
    // From Settings with the permission given, but the phone's location off.
    mockNative.permission = true;
    mockNative.servicesOn = false;
    comeBack('active');
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockNative.starts).toEqual([]);
    // Location on, but the app went off screen before it could start: Android allows the start only on screen.
    mockNative.servicesOn = true;
    mockNative.appState = 'background';
    await app.task.setBackgroundSharing(true);
    expect(mockNative.starts).toEqual([]);
    comeBack('active');
    await new Promise((resolve) => setImmediate(resolve));
    await app.task.setBackgroundSharing(true);
    expect(mockNative.starts).toHaveLength(1);
    expect(app.task.backgroundOwnsSending()).toBe(true);
  });

  it('DRV-077 a start Android refuses is tried once more after 3 s; refused twice, Today says "Keep this app open while driving."', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const app = await load();
    mockNative.startFailures = [new Error('Foreground service cannot be started when the application is in the background')];
    await app.task.setBackgroundSharing(true);
    expect({ starts: mockNative.starts, state: app.task.backgroundSharingState() }).toEqual({ starts: [], state: 'waiting' });
    await jest.advanceTimersByTimeAsync(3_000);
    await app.task.setBackgroundSharing(true);
    expect(mockNative.starts).toHaveLength(1);
    expect(app.task.backgroundOwnsSending()).toBe(true);

    const other = await load();
    mockNative.registered = false;
    mockNative.startFailures = [new Error('refused'), new Error('refused again')];
    await other.task.setBackgroundSharing(true);
    await jest.advanceTimersByTimeAsync(3_000);
    await new Promise((resolve) => setImmediate(resolve));
    expect({ state: other.task.backgroundSharingState(), owns: other.task.backgroundOwnsSending() }).toEqual({ state: 'failed', owns: false });
  });

  it('DRV-077 starting never asks and never waits: Android 13+ without notifications, a question never answered, it starts at once', async () => {
    mockNative.androidVersion = 34;
    mockNative.notificationsGranted = false;
    mockNative.notificationDialog = new Promise<void>(() => undefined); // never answered
    const app = await load();
    // "Start trip" or "Leave store", and the phone goes in the pocket: the service already runs.
    await app.task.setBackgroundSharing(true);
    expect({ checks: mockNative.notificationChecks, asks: mockNative.notificationAsks, starts: mockNative.starts.length, state: app.task.backgroundSharingState() }).toEqual({
      checks: 0,
      asks: 0,
      starts: 1,
      state: 'on',
    });
    // Today's question, left unanswered, holds nothing up: the next stop and start go through.
    void app.task.askNotificationsOnce();
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockNative.notificationAsks).toBe(1);
    await app.task.setBackgroundSharing(false);
    await app.task.setBackgroundSharing(true);
    expect({ starts: mockNative.starts.length, stops: mockNative.stops, owns: app.task.backgroundOwnsSending() }).toEqual({ starts: 2, stops: 1, owns: true });
  });

  it('DRV-077 Android 13+: Today asks for notifications once per app run; "Don\'t allow" still shares; the next app run asks again', async () => {
    mockNative.androidVersion = 33;
    mockNative.notificationsGranted = false;
    mockNative.notificationsAnswer = false; // the driver taps "Don't allow"
    const app = await load();
    // Today, right after the location question.
    await app.task.askNotificationsOnce();
    expect({ checks: mockNative.notificationChecks, asks: mockNative.notificationAsks, granted: mockNative.notificationsGranted }).toEqual({ checks: 1, asks: 1, granted: false });
    await app.task.setBackgroundSharing(true);
    expect({ starts: mockNative.starts.length, owns: app.task.backgroundOwnsSending() }).toEqual({ starts: 1, owns: true });
    // Today asks again in the same app run (On duty again, back from Settings): no second question.
    await app.task.askNotificationsOnce();
    expect({ checks: mockNative.notificationChecks, asks: mockNative.notificationAsks }).toEqual({ checks: 1, asks: 1 });
    // The next app run asks again, while Android still lets the app ask; "Allow" this time.
    mockNative.registered = false;
    mockNative.notificationsAnswer = true;
    const next = await load();
    await next.task.askNotificationsOnce();
    expect({ asks: mockNative.notificationAsks, granted: mockNative.notificationsGranted }).toEqual({ asks: 2, granted: true });
  });

  it('DRV-077 no question when notifications are allowed, when Android no longer lets the app ask, below Android 13 (not even a check) or in the shop app; a failing check never throws', async () => {
    const cases: Array<{ variant: string; androidVersion: number; granted: boolean; canAskAgain: boolean; broken?: boolean; checks: number }> = [
      { variant: 'driver', androidVersion: 34, granted: true, canAskAgain: true, checks: 1 },
      { variant: 'driver', androidVersion: 34, granted: false, canAskAgain: false, checks: 1 },
      { variant: 'driver', androidVersion: 32, granted: false, canAskAgain: true, checks: 0 },
      { variant: 'driver', androidVersion: 28, granted: false, canAskAgain: true, checks: 0 },
      { variant: 'driver', androidVersion: 33, granted: false, canAskAgain: true, broken: true, checks: 1 },
      { variant: 'distributor', androidVersion: 34, granted: false, canAskAgain: true, checks: 0 },
    ];
    for (const phone of cases) {
      Object.assign(mockNative, { variant: phone.variant, androidVersion: phone.androidVersion, notificationChecks: 0, notificationAsks: 0 });
      Object.assign(mockNative, { notificationsGranted: phone.granted, notificationsCanAskAgain: phone.canAskAgain, notificationsBroken: phone.broken === true });
      const app = await load();
      await expect(app.task.askNotificationsOnce()).resolves.toBeUndefined();
      expect({ phone, checks: mockNative.notificationChecks, asks: mockNative.notificationAsks }).toEqual({ phone, checks: phone.checks, asks: 0 });
    }
  });

  it("DRV-077 Today's question pauses the app like any dialog: a start meanwhile waits, and the 'active' Android sends before the answer starts it", async () => {
    mockNative.androidVersion = 34;
    mockNative.notificationsGranted = false;
    let answer: () => void = () => undefined;
    mockNative.notificationDialog = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const app = await load();
    // The app opens during a trip: Today asks, and the dialog takes the screen (React Native says 'background').
    const asking = app.task.askNotificationsOnce();
    comeBack('background');
    // Today's answers come in meanwhile, a trip in progress: off screen, the start waits.
    await app.task.setBackgroundSharing(true);
    expect({ asks: mockNative.notificationAsks, starts: mockNative.starts.length, state: app.task.backgroundSharingState() }).toEqual({ asks: 1, starts: 0, state: 'waiting' });
    // The driver taps a choice: React Native sends 'active' first, then the answer.
    comeBack('active');
    await new Promise((resolve) => setImmediate(resolve));
    expect({ starts: mockNative.starts.length, state: app.task.backgroundSharingState() }).toEqual({ starts: 1, state: 'on' });
    answer();
    await asking;
    await app.task.setBackgroundSharing(true);
    expect({ asks: mockNative.notificationAsks, starts: mockNative.starts.length, owns: app.task.backgroundOwnsSending() }).toEqual({ asks: 1, starts: 1, owns: true });
  });

  it('DRV-077 Android 8.0 never starts the service: only the screen shares, Today says "Keep this app open while driving.", nothing is retried', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    mockNative.androidVersion = 26;
    mockNative.notificationsGranted = false;
    const app = await load();
    await app.task.setBackgroundSharing(true);
    expect({ starts: mockNative.starts.length, state: app.task.backgroundSharingState(), owns: app.task.backgroundOwnsSending() }).toEqual({
      starts: 0,
      state: 'screenOnly',
      owns: false,
    });
    // No retry, no question, also when the app comes back on screen or Today asks again.
    await jest.advanceTimersByTimeAsync(10_000);
    comeBack('background');
    comeBack('active');
    await new Promise((resolve) => setImmediate(resolve));
    await app.task.setBackgroundSharing(true);
    expect({ starts: mockNative.starts.length, checks: mockNative.notificationChecks, state: app.task.backgroundSharingState() }).toEqual({
      starts: 0,
      checks: 0,
      state: 'screenOnly',
    });
    // The run ends: off, with nothing to stop.
    await app.task.setBackgroundSharing(false);
    expect({ stops: mockNative.stops, state: app.task.backgroundSharingState() }).toEqual({ stops: 0, state: 'off' });

    // Android 8.1 is unchanged: the service starts.
    mockNative.androidVersion = 27;
    const newer = await load();
    await newer.task.setBackgroundSharing(true);
    expect({ starts: mockNative.starts.length, state: newer.task.backgroundSharingState() }).toEqual({ starts: 1, state: 'on' });
  });
});

describe("DRV-077 the refill run screen keeps Today's list up to date (refillModel.ts putRefillInList, RefillRunScreen.tsx)", () => {
  type RefillModel = typeof import('../../../../mobile/src/screens/driver/refillModel');
  type DriverRefill = import('../../../../mobile/src/screens/driver/refillModel').DriverRefill;
  // Loaded on its own, as load() does: the app's modules it brings (the API client, expo-constants) stay out of
  // the other tests' way.
  let model!: RefillModel;
  beforeAll(() => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      model = require(path.join(MOBILE_SRC, 'screens', 'driver', 'refillModel.ts')) as RefillModel;
    });
  });
  const now = Date.parse('2026-12-11T10:00:00.000Z');
  const pickedUpAt = '2026-12-11T09:30:00.000Z';
  const refill = (id: string, status: DriverRefill['status'], stage: DriverRefill['stage'], received = 0): DriverRefill => ({
    id,
    status,
    stage,
    requestedCount: 2,
    counts: { requested: 2, picked: 2, filled: status === 'FILLED' ? 2 : 0, received },
    createdAt: '2026-12-11T08:00:00.000Z',
    pickedUpAt,
  });
  /** Today's runs on the road from the cached list, as TodayScreen.tsx builds them. */
  const todayRuns = (client: QueryClient) =>
    backgroundSharingRuns(
      true,
      { activeTrip: null },
      model.openRefillsOf(client.getQueryData<DriverRefill[]>(model.REFILLS_QUERY_KEY) ?? []).map((r) => ({ id: r.id, stage: model.stageOf(r), pickedUpAt: r.pickedUpAt })),
      now,
    );

  it('DRV-077 a refill whose step changed goes into the list at once, keeping the list\'s time; Today\'s runs follow', () => {
    const client = new QueryClient();
    const mine = refill('r1', 'ASSIGNED', 'PICKING_UP');
    const other = refill('r22', 'ASSIGNED', 'DRIVER_ASSIGNED');
    client.setQueryData(model.REFILLS_QUERY_KEY, [mine, other], { updatedAt: 1_000 });
    expect(todayRuns(client)).toEqual([]);
    // "Leave store" answered: the list has the new step at once (no refetch needed), its time unchanged.
    const leaving = refill('r1', 'EMPTIES_PICKED', 'PICKED_UP');
    model.putRefillInList(client, leaving);
    expect(client.getQueryData(model.REFILLS_QUERY_KEY)).toEqual([leaving, other]);
    expect(client.getQueryState(model.REFILLS_QUERY_KEY)?.dataUpdatedAt).toBe(1_000);
    expect(todayRuns(client)).toEqual(['refill:r1']);
    // At the station: a new step, in the list; then a poll after another fill scan, the same step: the list is
    // left alone (the same array), its own poll brings the counts.
    const atStation = { ...refill('r1', 'AT_STATION', 'AT_STATION'), counts: { requested: 2, picked: 2, filled: 1, received: 0 } };
    model.putRefillInList(client, atStation);
    expect(todayRuns(client)).toEqual(['refill:r1']);
    const before = client.getQueryData(model.REFILLS_QUERY_KEY);
    model.putRefillInList(client, { ...atStation, counts: { requested: 2, picked: 2, filled: 2, received: 0 } });
    expect(client.getQueryData(model.REFILLS_QUERY_KEY)).toBe(before);
    // The run screen's poll sees the shop's first receive scan: back at the store, Today's runs are empty.
    model.putRefillInList(client, refill('r1', 'FILLED', 'BACK_AT_STORE', 1));
    expect(todayRuns(client)).toEqual([]);
    // Done: still out of the runs.
    model.putRefillInList(client, refill('r1', 'COMPLETED', 'DONE', 2));
    expect(todayRuns(client)).toEqual([]);
    // A refill the list doesn't have, or no list yet: nothing changes (the list's own refetch brings it).
    const kept = client.getQueryData(model.REFILLS_QUERY_KEY);
    model.putRefillInList(client, refill('r333', 'EMPTIES_PICKED', 'PICKED_UP'));
    expect(client.getQueryData(model.REFILLS_QUERY_KEY)).toBe(kept);
    const empty = new QueryClient();
    model.putRefillInList(empty, leaving);
    expect(empty.getQueryData(model.REFILLS_QUERY_KEY)).toBeUndefined();
  });

  it('DRV-077 the run screen puts what it reads and what "Leave store" / "Leave station" answer into the list, before its refetch', () => {
    const run = read('screens', 'driver', 'RefillRunScreen.tsx');
    expect(run).toMatch(/const fresh = await fetchDriverRefill\(refillId\);\n(?:\s*\/\/[^\n]*\n)*\s+putRefillInList\(queryClient, fresh\);\n\s+return fresh;/);
    expect(run).toMatch(
      /setRefill\(\(\) => updated\);\n(?:\s*\/\/[^\n]*\n)*\s+putRefillInList\(queryClient, updated\);\n\s+\}\n\s+void queryClient\.invalidateQueries\(\{ queryKey: REFILLS_QUERY_KEY \}\);/,
    );
  });
});

describe('DRV-077 how the app wires it (read from the source)', () => {
  const task = read('hooks', 'driverLocationTask.ts');
  const live = read('hooks', 'useLiveLocation.ts');
  const today = read('screens', 'driver', 'TodayScreen.tsx');
  const index = fs.readFileSync(path.join(MOBILE, 'index.js'), 'utf8').replace(/\r\n/g, '\n');

  it('DRV-077 index.js loads the task before the app, so Android can run it with no screen', () => {
    const taskAt = index.indexOf("import './src/hooks/driverLocationTask';");
    expect(taskAt).toBeGreaterThan(-1);
    expect(taskAt).toBeLessThan(index.indexOf("import App from './App';"));
    expect(task).toMatch(/\nif \(IS_DRIVER_APP\) \{\n\s+TaskManager\.defineTask\(DRIVER_LOCATION_TASK, onLocations\);/);
  });

  it('DRV-077 Today starts it only on duty and on the road, and leaving Today never stops it', () => {
    expect(today).toContain('const roadRuns = backgroundSharingRuns(onDuty, home.data, refillRuns, Date.now());');
    expect(today).toContain('useBackgroundLocation(roadRuns);');
    // Each open refill with its stage and its first pickup (the 12-hour limit).
    expect(today).toMatch(/openRefills\.map\(\(refill\) => \(\{ id: refill\.id, stage: stageOf\(refill\), pickedUpAt: refill\.pickedUpAt \}\)\)/);
    // The hook's effect returns nothing: an unmount (Android closing the screen) is not a stop. It runs again
    // only when the runs change, so a stop the server asked for holds until another run is on the road.
    const hook = task.slice(task.indexOf('export function useBackgroundLocation'));
    expect(hook).toContain("const key = runs === null ? null : runs.join(' ');");
    expect(hook).toMatch(/useEffect\(\(\) => \{\n\s+if \(key === null \|\| !IS_DRIVER_APP\) return;\n\s+void setBackgroundSharing\(key !== '' && signedIn\);\n\s+\}, \[key, signedIn\]\);/);
  });

  it('DRV-077 on the road with only the screen sharing (Android refused twice, or Android 8.0), the duty row says "Keep this app open while driving."', () => {
    expect(today).toContain(
      "else if (onDuty && onTheRoad && (background === 'failed' || background === 'screenOnly')) problem = t('driver.location.backgroundFailed');",
    );
  });

  it('DRV-077 Today asks about notifications right after the location question, without waiting for the answer; starting the sharing never asks', () => {
    expect(live).toContain("import { askNotificationsOnce, backgroundOwnsSending } from './driverLocationTask';");
    // useLiveLocation's start: the location question, the socket and the watch, then the question, not awaited.
    expect(live).toMatch(
      /permission = await Location\.requestForegroundPermissionsAsync\(\);[\s\S]*?store\.setState\(\{ permission: 'granted' \}\);\n\s+if \(!socket\) socket = openSocket\(\);\n\s+await watchPosition\(\);\n(?:\s*\/\/[^\n]*\n)*\s+if \(!stopped\) void askNotificationsOnce\(\);\n\s+\} finally \{/,
    );
    expect(live.match(/askNotificationsOnce\(/g)).toHaveLength(1);
    // The background start has no question in it.
    const start = task.slice(task.indexOf('async function startUpdates'), task.indexOf('async function apply'));
    expect(start).toContain('await Location.startLocationUpdatesAsync(DRIVER_LOCATION_TASK, {');
    expect(start).not.toMatch(/askNotificationsOnce\(|expo-notifications|requestPermissionsAsync/);
  });

  it('DRV-077 one sender: while it runs, useLiveLocation sends no watch report and no heartbeat; off screen its watch rests', () => {
    expect(live).toContain("isForeground: () => AppState.currentState === 'active' && !backgroundOwnsSending(),");
    expect(live).toContain('if (!socket?.connected || backgroundOwnsSending()) return;');
    expect(live).toMatch(/if \(status === 'background'\) \{\n[^\n]*\n\s+watcher\?\.remove\(\);\n\s+watcher = null;/);
    expect(live).toContain("if (stopped || watcher || AppState.currentState === 'background') {");
  });

  it('DRV-077 the app never asks for "Allow all the time"', () => {
    const sources: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) sources.push(fs.readFileSync(full, 'utf8'));
      }
    };
    walk(MOBILE_SRC);
    expect(sources.some((source) => /requestBackgroundPermissionsAsync|getBackgroundPermissionsAsync/.test(source))).toBe(false);
  });
});
