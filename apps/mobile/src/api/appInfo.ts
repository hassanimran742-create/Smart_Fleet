import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import type { AppEnvironment } from '@smartfleet/shared-types';
import { JS_RELEASE_VERSION } from './release';

/** The two builds of this codebase (apps/mobile/app.config.ts `APP_VARIANT`). */
export type MobileVariant = 'distributor' | 'driver';

/** Chosen once per build. Sent as `X-App-Variant` (API_CONTRACT §1.2). */
export const APP_VARIANT: MobileVariant =
  Constants.expoConfig?.extra?.variant === 'driver' ? 'driver' : 'distributor';

export const IS_DRIVER_APP = APP_VARIANT === 'driver';

/** The installed APK's own version (app.config.ts `version`, "1.0.0" for the first production APK). */
export const NATIVE_VERSION: string = Constants.expoConfig?.version ?? '0.0.0';

/**
 * This app's version: the JS release (release.ts), or the native version when a newer APK carries older
 * JS. One value everywhere: sent as `X-App-Version`, checked against `app.minVersion.<variant>` by the
 * update gate (RootNavigator), and shown on Help. With over-the-air updates off it is the APK's version;
 * over the air it would be the JS release, so `app.minVersion` can stop the JS a release replaces (review23
 * contract-compat-02).
 */
export const APP_VERSION: string = laterVersion(JS_RELEASE_VERSION, NATIVE_VERSION);

export const API_BASE_URL: string =
  (Constants.expoConfig?.extra?.apiBaseUrl as string | undefined) ?? 'http://localhost:3000/api/v1';

/**
 * The download page for this app: `links.updateUrl` (one page for both apps) with `app=shop` or
 * `app=driver`, so the page can show this app's button first. Plain text work: React Native's URL has no
 * searchParams.
 */
export function appDownloadUrl(updateUrl: string, variant: MobileVariant = APP_VARIANT): string {
  const app = variant === 'driver' ? 'driver' : 'shop';
  const hashAt = updateUrl.indexOf('#');
  const address = hashAt < 0 ? updateUrl : updateUrl.slice(0, hashAt);
  const hash = hashAt < 0 ? '' : updateUrl.slice(hashAt);
  return `${address}${address.includes('?') ? '&' : '?'}app=${app}${hash}`;
}

/** The over-the-air update running now, for the Help screen; null in development builds. */
export function currentUpdateId(): string | null {
  return Updates.updateId ?? null;
}

const ENVIRONMENTS: readonly AppEnvironment[] = ['development', 'test', 'staging', 'training', 'production'];

/**
 * The build's environment from `EXPO_PUBLIC_ENV` (eas.json). It is only the fallback for the
 * training banner: `GET /app/config` says which server this is. A bundle built without the variable
 * (for example an `eas update` run without the profile's env) counts as production, so real phones
 * never show a test banner by mistake.
 */
export const BUILD_ENVIRONMENT: AppEnvironment = parseEnvironment(process.env.EXPO_PUBLIC_ENV);

function parseEnvironment(value: string | undefined): AppEnvironment {
  const found = ENVIRONMENTS.find((env) => env === value);
  return found ?? 'production';
}

/** Compares two "x.y.z" versions numerically: negative when `a` is older than `b`. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/** The later of two "x.y.z" versions (the first when they are equal). */
export function laterVersion(a: string, b: string): string {
  return compareVersions(a, b) >= 0 ? a : b;
}

/** True when `version` is below `minimum`. A malformed minimum never blocks the app. */
export function isVersionBelow(version: string, minimum: string | null | undefined): boolean {
  if (!minimum || !/^\d+(\.\d+){0,2}$/.test(minimum.trim())) return false;
  return compareVersions(version, minimum) < 0;
}

function parseVersion(text: string): [number, number, number] {
  const parts = text.trim().split('.').map((part) => Number.parseInt(part, 10));
  const at = (i: number) => (Number.isFinite(parts[i]) ? parts[i] : 0);
  return [at(0), at(1), at(2)];
}
