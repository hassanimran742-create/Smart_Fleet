import { ExpoConfig } from '@expo/config-types';
import { AndroidConfig, withAndroidManifest, withGradleProperties, type ConfigPlugin } from 'expo/config-plugins';

const variant = (process.env.APP_VARIANT ?? 'distributor') as 'distributor' | 'driver';
const googleMapsKey = process.env.GOOGLE_MAPS_ANDROID_API_KEY?.trim() ?? '';

refuseImpossibleReleaseConfig();

/**
 * Stops a production or staging config that can't work, before prebuild, Gradle or an export uses it:
 * otherwise a missing variable quietly builds the shop app, or an app that talks to
 * http://localhost:3000. Development and CI set no EXPO_PUBLIC_ENV and are not checked.
 *
 * A native build reads this file twice: `expo prebuild` writes the manifest (package, Maps key), then
 * Gradle's createExpoConfig task (expo-constants) runs it again and packs that result into the APK as
 * assets/app.config, which is where the app reads `extra` (apiBaseUrl, variant, mapsEnabled) at run
 * time. So the APK build script must give both steps the same environment, including EXPO_PUBLIC_ENV:
 * a Gradle step without it is not checked here and packs the development defaults.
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
  // build script sets SF_NATIVE_BUILD=1) needs it. Without one the shop app has no map (AppMap shows a
  // card), which must be a choice (SF_NO_MAP=1), not a forgotten key.
  if (process.env.SF_NATIVE_BUILD === '1' && appVariant === 'distributor' && !googleMapsKey && process.env.SF_NO_MAP !== '1') {
    problems.push('the shop app has no GOOGLE_MAPS_ANDROID_API_KEY: set it, or set SF_NO_MAP=1 to build without the map on purpose (the screens then show a card instead of the map)');
  }
  if (problems.length > 0) {
    throw new Error(`app.config.ts refuses this ${env} build:\n- ${problems.join('\n- ')}`);
  }
}

const isDriver = variant === 'driver';

/**
 * Each app's Android identity (owner decision 2026-12-11). New application ids, not the pilot's
 * com.smartfleet.*, so nothing the old developer's key or Expo account signed can ever claim or update
 * them. Production and staging builds share the id and differ only by the signing key. The names tell
 * the two apps apart, as a phone can have both. Changing an id later makes it another app again: every
 * phone would have to delete the app and install the new one.
 */
const androidApp = isDriver
  ? { name: 'Smart Fleet Driver', package: 'com.smartfleetpk.driver' }
  : { name: 'Smart Fleet Shop', package: 'com.smartfleetpk.shop' };

/**
 * Permissions the prebuild template or a library's manifest adds but the app never uses, removed from
 * the APK's merged manifest (prebuild writes each as `tools:node="remove"`):
 * - RECORD_AUDIO: the QR scanner never records sound, but expo-camera's manifest asks for the microphone;
 * - SYSTEM_ALERT_WINDOW ("Display over other apps"): the template's, for the development menu only;
 * - USE_BIOMETRIC, USE_FINGERPRINT: androidx.biometric, through expo-secure-store; the app never uses
 *   SecureStore's requireAuthentication (a sign-in kept behind the fingerprint);
 * - ACCESS_BACKGROUND_LOCATION ("Allow all the time"): neither app asks for it. The driver app's location
 *   service starts on screen, so "While using the app" is enough for it.
 * The shop app keeps photo access for the top-up screenshot: src/api/upload.ts asks with expo-image-picker's
 * requestMediaLibraryPermissionsAsync, which wants READ/WRITE_EXTERNAL_STORAGE up to Android 12 and
 * READ_MEDIA_IMAGES/VIDEO from Android 13, and Android refuses one the manifest lacks. It runs no foreground
 * service (withLocationService below), so it also blocks FOREGROUND_SERVICE and FOREGROUND_SERVICE_LOCATION.
 * Its FOREGROUND_SERVICE comes from WorkManager, which react-native-maps uses for its tile cache: plain
 * background work, never a foreground service, and the app shows no tile layer.
 * The driver app picks no photo or file, so it has no storage or media access. Its foreground service for
 * the location during a trip (FOREGROUND_SERVICE, FOREGROUND_SERVICE_LOCATION) is never blocked.
 * Kept in both: internet, camera, location while the app is in use, notifications, vibration (the scan
 * feedback) and the rest of what Google Play services, Firebase and WorkManager declare. A permission used
 * later comes off this list.
 */
const blockedAndroidPermissions = [
  'RECORD_AUDIO',
  'SYSTEM_ALERT_WINDOW',
  'USE_BIOMETRIC',
  'USE_FINGERPRINT',
  'ACCESS_BACKGROUND_LOCATION',
  ...(isDriver
    ? ['READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO']
    : ['FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_LOCATION']),
].map((name) => `android.permission.${name}`);

const config: ExpoConfig = {
  name: androidApp.name,
  slug: isDriver ? 'smartfleet-driver' : 'smartfleet-distributor',
  scheme: isDriver ? 'smartfleet-driver' : 'smartfleet',
  // The APK's version (Android versionName; runtimeVersion follows it, and android.versionCode is
  // worked out from it below). Each new APK raises it: MINOR for a release (1.1.0, 1.2.0 …), PATCH for a
  // rebuild of the same code. 1.0.0 is the first production APK, above every pilot JS (0.1.0 to 0.1.2).
  version: '1.2.0',
  orientation: 'portrait',
  // Over-the-air updates are off: every change ships as a new APK. There is no Expo account, project id
  // or update URL here on purpose: whoever controls the update URL can run their own JS inside these
  // apps (the session tokens, our API as that shop or driver). App.tsx skips its update check when
  // updates are off. runtimeVersion stays (it follows `version`).
  runtimeVersion: { policy: 'appVersion' },
  updates: { enabled: false },
  // Each app has its own launcher icon, so a phone with both shows them apart: a gas cylinder on blue
  // (shop), a delivery truck on green (driver). Stand-ins drawn by scripts/make-icons.mjs until the owner
  // gives real artwork (keep the file names and 1024 px size).
  icon: isDriver ? './assets/icon-driver.png' : './assets/icon-shop.png',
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
    package: androidApp.package,
    // Android 8+ launchers draw the white shape on this colour, in the phone's own icon shape.
    adaptiveIcon: {
      foregroundImage: isDriver ? './assets/adaptive-icon-driver.png' : './assets/adaptive-icon-shop.png',
      backgroundColor: isDriver ? '#12805A' : '#0F6CF0',
    },
    permissions: [
      'CAMERA',
      'ACCESS_COARSE_LOCATION',
      'ACCESS_FINE_LOCATION',
      // [launch] The driver app shares its location during a trip with the app off screen, through
      // expo-location's foreground service of type "location" (src/hooks/driverLocationTask.ts); Android 14
      // needs FOREGROUND_SERVICE_LOCATION for it. "While using the app" is enough for a service started on
      // screen, so "Allow all the time" (ACCESS_BACKGROUND_LOCATION) is never asked for: it is blocked below.
      ...(isDriver ? ['FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_LOCATION'] : []),
    ],
    // See blockedAndroidPermissions above. Neither app asks for "Allow all the time", and the shop app runs
    // no foreground service (withLocationService below).
    blockedPermissions: blockedAndroidPermissions,
    // No Android backup of the app's data: the saved sign-in (SecureStore) can't be read after a restore
    // to another phone anyway, and nothing else on the phone is worth restoring. Expo's default is true.
    allowBackup: false,
    // Google Maps SDK for Android, for the shop app's map (the delivery-spot picker on Add customer and
    // New address, and the order's tracking card). The key (GOOGLE_MAPS_ANDROID_API_KEY, given to the
    // native build, never committed) is restricted to the package and the signing key's SHA-1 in Google
    // Cloud. An empty key leaves it out of the manifest; `extra.mapsEnabled` below then shows the MapStub.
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
    // True only when this build writes a Maps key into the shop app's manifest (SF_NO_MAP=1 builds
    // without the map on purpose). src/components/AppMap.tsx shows the real map only then: the native
    // MapView crashes the app without a key. The manifest comes from prebuild and this flag from the
    // Gradle run (see refuseImpossibleReleaseConfig), so both need the same key and SF_NO_MAP.
    mapsEnabled: !isDriver && googleMapsKey !== '' && process.env.SF_NO_MAP !== '1',
  },
  plugins: [
    ['expo-camera', { recordAudioAndroid: false }],
    // [launch] The driver app's foreground service permissions (the shop app gets none); never background location.
    ['expo-location', { isAndroidForegroundServiceEnabled: isDriver, isAndroidBackgroundLocationEnabled: false }],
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

/** expo-location's service, which its own library manifest declares in both apps. */
const LOCATION_SERVICE = 'expo.modules.location.services.LocationTaskService';

type ManifestService = NonNullable<AndroidConfig.Manifest.ManifestApplication['service']>[number];

/**
 * [launch] expo-location's foreground service in the app's own manifest. The driver app declares it as its
 * library does, with `foregroundServiceType="location"` (Android 14 refuses a location service without it;
 * if the library ever declares it differently, the manifest merge fails instead of quietly changing it).
 * The shop app removes it (`tools:node="remove"`), so its APK has no foreground service at all.
 */
const withLocationService: ConfigPlugin<boolean> = (expo, driver) =>
  withAndroidManifest(expo, (mod) => {
    const manifest = AndroidConfig.Manifest.ensureToolsAvailable(mod.modResults);
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
    const attributes = driver
      ? { 'android:name': LOCATION_SERVICE, 'android:exported': 'false', 'android:foregroundServiceType': 'location' }
      : { 'android:name': LOCATION_SERVICE, 'tools:node': 'remove' };
    const others = (application.service ?? []).filter((service) => service.$['android:name'] !== LOCATION_SERVICE);
    application.service = [...others, { $: attributes } as unknown as ManifestService];
    mod.modResults = manifest;
    return mod;
  });

/** expo-image-picker's crop screen (the CanHub cropper), which the libraries' manifests declare in both apps. */
const CROP_ACTIVITY = 'com.canhub.cropper.CropImageActivity';

type ManifestActivity = NonNullable<AndroidConfig.Manifest.ManifestApplication['activity']>[number];

/**
 * [launch] The crop screen, removed from both apps' manifests (`tools:node="remove"`). The cropper library
 * declares it `exported="true"` with no permission, so any app on the phone could open it, and the apps never
 * crop: expo-image-picker opens it only for `allowsEditing: true`, which src/api/upload.ts never passes.
 */
const withoutCropActivity: ConfigPlugin = (expo) =>
  withAndroidManifest(expo, (mod) => {
    const manifest = AndroidConfig.Manifest.ensureToolsAvailable(mod.modResults);
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
    const others = (application.activity ?? []).filter((activity) => activity.$['android:name'] !== CROP_ACTIVITY);
    application.activity = [...others, { $: { 'android:name': CROP_ACTIVITY, 'tools:node': 'remove' } } as unknown as ManifestActivity];
    mod.modResults = manifest;
    return mod;
  });

/**
 * The oldest Android the APKs install on: 26, Android 8.0 (Expo's default is 23). Below 7.1.1 a phone
 * doesn't trust our server's Let's Encrypt certificate, and below 7.0 it loses Google Play services, so
 * the app would open and then fail on every call. Refusing the install says so at once, and "Android 8
 * or newer" is easy to tell shops and drivers. If a real client has a 7.1 phone, 25 works too.
 */
const ANDROID_MIN_SDK = 26;

/** Sets `android.minSdkVersion` in gradle.properties, which the prebuild template's build.gradle reads. */
const withAndroidMinSdk: ConfigPlugin<number> = (expo, minSdk) =>
  withGradleProperties(expo, (mod) => {
    mod.modResults = mod.modResults.filter((item) => !(item.type === 'property' && item.key === 'android.minSdkVersion'));
    mod.modResults.push({ type: 'property', key: 'android.minSdkVersion', value: String(minSdk) });
    return mod;
  });

/**
 * [launch] No plain http in the production and staging APKs: `android:usesCleartextTraffic="false"` on the
 * manifest's <application>. Android 9 and newer refuse plain http to this targetSdk unless the manifest allows
 * it, but Android 8.0 and 8.1 (ANDROID_MIN_SDK) allow it unless the manifest says no. These builds call only an
 * https:// server (refuseImpossibleReleaseConfig), so the apps work as before: a plain http address would fail
 * instead of going out unencrypted. Development builds keep prebuild's template as it is: its debug manifest
 * (src/debug/AndroidManifest.xml) allows plain http, for Metro and a local server. build-apk.sh fails an APK
 * whose manifest lacks the attribute, or has a networkSecurityConfig (Android 7.0 and newer read that instead).
 */
const withoutCleartextTraffic: ConfigPlugin = (expo) =>
  withAndroidManifest(expo, (mod) => {
    AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults).$['android:usesCleartextTraffic'] = 'false';
    return mod;
  });

/** The production and staging builds, the ones refuseImpossibleReleaseConfig checks (EXPO_PUBLIC_ENV, from eas.json's profile). */
const isReleaseBuild = process.env.EXPO_PUBLIC_ENV === 'production' || process.env.EXPO_PUBLIC_ENV === 'staging';

const configured = withoutCropActivity(withLocationService(withAndroidMinSdk(withAndroidVersionCode(config), ANDROID_MIN_SDK), isDriver));

export default isReleaseBuild ? withoutCleartextTraffic(configured) : configured;
