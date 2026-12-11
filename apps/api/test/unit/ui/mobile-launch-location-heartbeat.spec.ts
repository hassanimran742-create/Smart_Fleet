/**
 * Launch C-S3 (the driver app's part): the shop's tracking shows only a position reported in the last
 * 3 minutes (orders/shop-drivers.ts, SHOP_POSITION_MAX_AGE_MINUTES), but the phone's watch reports only after
 * it has moved 25 m. So, while the app is on screen and connected, a heartbeat sends a fresh position
 * whenever nothing went out for a minute (apps/mobile/src/hooks/locationHeartbeat.ts), and a driver who
 * stands still stays on the shop's map. In the background, offline or with location off, nothing is sent.
 *
 * The heartbeat has no native import, so it runs here with a clock, a phone and a socket standing in;
 * how useLiveLocation wires it is read from the source (the phone has no test runner).
 */
import * as fs from 'fs';
import * as path from 'path';

const MOBILE_SRC = path.resolve(__dirname, '..', '..', '..', '..', 'mobile', 'src');
const API_SRC = path.resolve(__dirname, '..', '..', '..', 'src');

/* eslint-disable @typescript-eslint/no-var-requires */
const { createLocationHeartbeat, LOCATION_HEARTBEAT_MS, HEARTBEAT_TICK_MS, HEARTBEAT_FIX_TIMEOUT_MS } = require(
  path.join(MOBILE_SRC, 'hooks', 'locationHeartbeat.ts'),
) as typeof import('../../../../mobile/src/hooks/locationHeartbeat');
/* eslint-enable @typescript-eslint/no-var-requires */

type Position = { lat: number; lng: number };

/** A phone: a clock, the app's state, a socket that records what it sends, and a location fix. */
function phone() {
  const state = {
    now: 0,
    foreground: true,
    connected: true,
    /** What the next position request does. */
    fix: 'ok' as 'ok' | 'off' | 'hang',
    here: { lat: 31.52, lng: 74.35 } as Position,
    asked: 0,
    sent: [] as Array<{ at: number; position: Position }>,
  };
  const heartbeat = createLocationHeartbeat({
    isForeground: () => state.foreground,
    isConnected: () => state.connected,
    currentPosition: () => {
      state.asked += 1;
      if (state.fix === 'off') return Promise.reject(new Error('Current location is unavailable'));
      if (state.fix === 'hang') return new Promise<Position>(() => undefined);
      return Promise.resolve({ ...state.here });
    },
    send: (position) => state.sent.push({ at: state.now, position }),
    now: () => state.now,
  });
  /** The watch sent a position now (it moved 25 m). */
  const watchSent = () => {
    state.sent.push({ at: state.now, position: { ...state.here } });
    heartbeat.sent();
  };
  /** Runs the app's interval for `ms`: a tick every HEARTBEAT_TICK_MS. */
  const run = async (ms: number) => {
    const end = state.now + ms;
    while (state.now + HEARTBEAT_TICK_MS <= end) {
      state.now += HEARTBEAT_TICK_MS;
      await heartbeat.tick();
    }
    state.now = end;
  };
  return { state, heartbeat, watchSent, run };
}

/** The longest time between two reports, from `from` to `to`. */
function longestGap(sent: Array<{ at: number }>, from: number, to: number): number {
  const times = [from, ...sent.map((s) => s.at).filter((at) => at >= from && at <= to), to];
  return Math.max(...times.slice(1).map((at, i) => at - times[i]));
}

describe('launch C-S3 the driver app keeps a standing driver on the shop map', () => {
  afterEach(() => jest.useRealTimers());

  it('C-S3 a driver who stands still for 20 minutes reports at least once a minute and a quarter', async () => {
    const p = phone();
    p.watchSent();
    await p.run(20 * 60_000);
    // The watch is silent (he hasn't moved 25 m), so every later report is the heartbeat's.
    expect(p.state.sent.length).toBeGreaterThanOrEqual(16);
    expect(longestGap(p.state.sent, 0, p.state.now)).toBeLessThanOrEqual(LOCATION_HEARTBEAT_MS + HEARTBEAT_TICK_MS);
    expect(p.state.sent.every((s) => s.position.lat === 31.52 && s.position.lng === 74.35)).toBe(true);
  });

  it("C-S3 the worst gap stays well inside the shop's window, even when a fix times out once", () => {
    const service = fs.readFileSync(path.join(API_SRC, 'modules', 'orders', 'shop-drivers.ts'), 'utf8');
    const minutes = Number(/export const SHOP_POSITION_MAX_AGE_MINUTES = (\d+);/.exec(service)?.[1]);
    expect(minutes).toBe(3);
    // A full period, a tick late, one fix given up and the next one slow: still under the window.
    const worst = LOCATION_HEARTBEAT_MS + HEARTBEAT_TICK_MS + HEARTBEAT_FIX_TIMEOUT_MS + HEARTBEAT_FIX_TIMEOUT_MS;
    expect(worst).toBeLessThan(minutes * 60_000);
  });

  it('C-S3 while the driver moves, the watch reports and the heartbeat sends nothing extra', async () => {
    const p = phone();
    for (let i = 0; i < 20; i += 1) {
      p.watchSent();
      await p.run(30_000);
    }
    expect(p.state.asked).toBe(0);
    expect(p.state.sent).toHaveLength(20);
  });

  it('C-S3 in the background, offline or with location off, nothing is sent, so the shop card hides in time', async () => {
    for (const setup of [
      (s: ReturnType<typeof phone>['state']) => (s.foreground = false),
      (s: ReturnType<typeof phone>['state']) => (s.connected = false),
      (s: ReturnType<typeof phone>['state']) => (s.fix = 'off'),
    ]) {
      const p = phone();
      p.watchSent();
      setup(p.state);
      await p.run(10 * 60_000);
      expect(p.state.sent).toHaveLength(1);
    }
  });

  it('C-S3 back on screen and connected, it reports again within a tick', async () => {
    const p = phone();
    p.watchSent();
    p.state.foreground = false;
    await p.run(10 * 60_000);
    p.state.foreground = true;
    await p.run(HEARTBEAT_TICK_MS);
    expect(p.state.sent).toHaveLength(2);
    expect(p.state.sent[1].at).toBe(10 * 60_000 + HEARTBEAT_TICK_MS);
  });

  it('C-S3 a position that arrives after the app went to the background, or after stop, is not sent', async () => {
    for (const late of ['background', 'disconnected', 'stopped'] as const) {
      const p = phone();
      p.state.now = LOCATION_HEARTBEAT_MS;
      let answer: (position: Position) => void = () => undefined;
      const slow = createLocationHeartbeat({
        isForeground: () => p.state.foreground,
        isConnected: () => p.state.connected,
        currentPosition: () => new Promise<Position>((resolve) => (answer = resolve)),
        send: (position) => p.state.sent.push({ at: p.state.now, position }),
        now: () => p.state.now,
      });
      const tick = slow.tick();
      if (late === 'background') p.state.foreground = false;
      if (late === 'disconnected') p.state.connected = false;
      if (late === 'stopped') slow.stop();
      answer({ lat: 1, lng: 2 });
      await tick;
      expect({ late, sent: p.state.sent }).toEqual({ late, sent: [] });
    }
  });

  it('C-S3 a fix that never comes is given up, and the next tick asks again; one request at a time', async () => {
    jest.useFakeTimers();
    const p = phone();
    p.state.now = LOCATION_HEARTBEAT_MS;
    p.state.fix = 'hang';
    const first = p.heartbeat.tick();
    // A second tick while the first request waits doesn't ask again.
    await p.heartbeat.tick();
    expect(p.state.asked).toBe(1);
    await jest.advanceTimersByTimeAsync(HEARTBEAT_FIX_TIMEOUT_MS);
    await first;
    expect(p.state.sent).toEqual([]);
    p.state.fix = 'ok';
    await p.heartbeat.tick();
    expect(p.state.asked).toBe(2);
    expect(p.state.sent).toHaveLength(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('C-S3 useLiveLocation wires it: on screen only, no settings dialog, the watch resets it, cleanup stops it', () => {
    const hook = fs.readFileSync(path.join(MOBILE_SRC, 'hooks', 'useLiveLocation.ts'), 'utf8').replace(/\r\n/g, '\n');
    expect(hook).toContain("import { createLocationHeartbeat, HEARTBEAT_TICK_MS } from './locationHeartbeat';");
    // [launch] Not while the background sharing sends every position (DRV-077).
    expect(hook).toContain("isForeground: () => AppState.currentState === 'active' && !backgroundOwnsSending(),");
    expect(hook).toContain('isConnected: () => socket?.connected === true,');
    expect(hook).toMatch(/getCurrentPositionAsync\(\{\n\s+accuracy: Location\.Accuracy\.High,\n[^}]*timeInterval: LOCATION_INTERVAL_MS,\n\s+mayShowUserSettingsDialog: false,\n\s+\}\)/);
    expect(hook).toMatch(/socket\?\.volatile\.emit\('location:update', position\);/);
    // The watch's own report resets the heartbeat, right after it is sent.
    expect(hook).toMatch(/socket\.volatile\.emit\('location:update', \{\n\s+lat: position\.coords\.latitude,\n\s+lng: position\.coords\.longitude,\n\s+\}\);\n\s+heartbeat\.sent\(\);/);
    // It starts once the watch runs, and stops with it.
    expect(hook).toMatch(/watcher = subscription;\n[^\n]*\n\s+if \(!heartbeatTimer\) heartbeatTimer = setInterval\(\(\) => void heartbeat\.tick\(\), HEARTBEAT_TICK_MS\);/);
    expect(hook).toMatch(/heartbeat\.stop\(\);\n\s+if \(heartbeatTimer\) clearInterval\(heartbeatTimer\);\n\s+watcher\?\.remove\(\);/);
    // The watch itself is unchanged: every 15 s at most, after 25 m.
    expect(hook).toMatch(/watchPositionAsync\(\n\s+\{ accuracy: Location\.Accuracy\.High, timeInterval: LOCATION_INTERVAL_MS, distanceInterval: 25 \}/);
  });
});
