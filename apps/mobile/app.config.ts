import { ExpoConfig } from '@expo/config-types';

const variant = (process.env.APP_VARIANT ?? 'distributor') as 'distributor' | 'driver';
const googleMapsKey = process.env.GOOGLE_MAPS_ANDROID_API_KEY?.trim() ?? '';

refuseImpossibleReleaseConfig();

/**
 * Stops a production or staging config that can't work, before prebuild, Gradle or an export uses it:
 * otherwise a missing variable quietly builds the shop app, or an app that talks to
 * http://localhost:3000. Development and CI set no EXPO_PUBLIC_ENV and are not checked.
 */
function refuseImpossibleReleaseConfig(): void {
  const env = process.env.EXPO_PUBLIC_ENV;
  if (env !== 'production' && env !== 'staging') return;
  const problems: string[] = [];
  const appVariant = process.env.APP_VARIANT;
  if (appVariant !== 'distributor' && appVariant !== 'driver') {
    problems.push(`APP_VARIANT must be "distributor" or "driver" (it is ${appVariant ? `"${appVariant}"` : 'not set'})`);
  }
  const apiBaseUrl = process.env.EXPO_PUBLIC_API_BASE_URL;
  if (!apiBaseUrl || !/^https:\/\/[^/\s]+/.test(apiBaseUrl)) {
    problems.push(`EXPO_PUBLIC_API_BASE_URL must be an https:// address (it is ${apiBaseUrl ? `"${apiBaseUrl}"` : 'not set'})`);
  }
  // The Maps key goes into the APK's manifest, so only a native build (prebuild and Gradle; the APK
  // build script sets SF_NATIVE_BUILD=1) needs it. The shop app's map screens crash without one.
  if (process.env.SF_NATIVE_BUILD === '1' && appVariant === 'distributor' && !googleMapsKey && process.env.SF_NO_MAP !== '1') {
    problems.push('the shop app has no GOOGLE_MAPS_ANDROID_API_KEY: set it, or set SF_NO_MAP=1 to build without the map on purpose');
  }
  if (problems.length > 0) {
    throw new Error(`app.config.ts refuses this ${env} build:\n- ${problems.join('\n- ')}`);
  }
}

const baseName = 'LPG Management';
const isDriver = variant === 'driver';

const config: ExpoConfig = {
  name: isDriver ? `${baseName} Driver` : `${baseName}`,
  slug: isDriver ? 'smartfleet-driver' : 'smartfleet-distributor',
  scheme: isDriver ? 'smartfleet-driver' : 'smartfleet',
  // The APK's version (Android versionName; runtimeVersion follows it, and android.versionCode is
  // worked out from it below). Each new APK raises it: MINOR for a release (1.1.0, 1.2.0 …), PATCH for a
  // rebuild of the same code. 1.0.0 is the first production APK, above every pilot JS (0.1.0 to 0.1.2).
  version: '1.0.0',
  orientation: 'portrait',
  // Over-the-air updates are off: every change ships as a new APK. There is no Expo account, project id
  // or update URL here on purpose: whoever controls the update URL can run their own JS inside these
  // apps (the session tokens, our API as that shop or driver). App.tsx skips its update check when
  // updates are off. runtimeVersion stays (it follows `version`).
  runtimeVersion: { policy: 'appVersion' },
  updates: { enabled: false },
  // icon omitted until real assets ship; Expo falls back to a default icon.
  // A splash backgroundColor is required so the Android prebuild generates the
  // splashscreen_background color resource (without it, AAPT resource linking
  // fails: "resource color/splashscreen_background not found").
  splash: {
    backgroundColor: '#0F6CF0',
    resizeMode: 'contain',
  },
  userInterfaceStyle: 'light',
  assetBundlePatterns: ['**/*'],
  ios: {
    supportsTablet: false,
    bundleIdentifier: isDriver ? 'com.smartfleet.driver' : 'com.smartfleet.distributor',
    infoPlist: {
      NSCameraUsageDescription: 'Scan cylinder QR codes for chain-of-custody.',
      NSLocationWhenInUseUsageDescription: 'Show nearby stores and track deliveries.',
      ...(isDriver
        ? {
            NSLocationAlwaysAndWhenInUseUsageDescription:
              'Live driver location is required while on active deliveries.',
            UIBackgroundModes: ['location', 'fetch'],
          }
        : {}),
    },
  },
  android: {
    package: isDriver ? 'com.smartfleet.driver' : 'com.smartfleet.distributor',
    permissions: [
      'CAMERA',
      'ACCESS_COARSE_LOCATION',
      'ACCESS_FINE_LOCATION',
      ...(isDriver ? ['ACCESS_BACKGROUND_LOCATION', 'FOREGROUND_SERVICE'] : []),
    ],
    // Google Maps SDK for Android — needed for the distributor app's location
    // picker (AddClient, PlaceOrder, TrackOrder). Maps SDK display is free of
    // charge; key is restricted to package + SHA-1 at the Google Cloud Console.
    // Provided as an EAS secret named GOOGLE_MAPS_ANDROID_API_KEY.
    config: isDriver
      ? undefined
      : {
          googleMaps: {
            apiKey: googleMapsKey,
          },
        },
  },
  extra: {
    apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://localhost:3000/api/v1',
    variant,
  },
  plugins: [
    'expo-camera',
    'expo-location',
    'expo-notifications',
    'expo-updates',
    ['expo-secure-store', { faceIDPermission: 'Used to unlock saved credentials.' }],
    ...(isDriver ? ['expo-task-manager'] : []),
  ],
};

/**
 * Android's whole-number version, from `version`: major*10000 + minor*100 + patch (1.0.0 → 10000,
 * 1.1.0 → 10100). It rises with `version` and no counter is kept anywhere. Android refuses to install a
 * lower one over a higher one, so a rollback is a new, higher version built from the older commit.
 */
function androidVersionCode(version: string): number {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`app.config.ts: version must be "x.y.z", not "${version}"`);
  const [major, minor, patch] = match.slice(1).map(Number);
  if (minor > 99 || patch > 99) throw new Error(`app.config.ts: minor and patch must be 0 to 99 for the versionCode ("${version}")`);
  return major * 10000 + minor * 100 + patch;
}

function withAndroidVersionCode(expo: ExpoConfig): ExpoConfig {
  return { ...expo, android: { ...expo.android, versionCode: androidVersionCode(expo.version ?? '') } };
}

export default withAndroidVersionCode(config);
