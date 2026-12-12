/**
 * The phone apps' build config for the production Android APKs (apps/mobile/app.config.ts; LAUNCH_PLAN
 * §3.1). app.config.ts is run here as `expo prebuild` and `expo config` run it: with the build's
 * environment variables set, reading its default export.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type { ExpoConfig } from '@expo/config-types';

// The phone's appInfo.ts with its native modules stubbed: the driver build.
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '1.0.0', extra: { variant: 'driver' } } } }));
jest.mock('expo-updates', () => ({ updateId: null, isEnabled: false }));

const MOBILE = path.resolve(__dirname, '..', '..', '..', '..', 'mobile');
const MOBILE_SRC = path.join(MOBILE, 'src');
const CONFIG_FILE = path.join(MOBILE, 'app.config.ts');

/** Every variable app.config.ts reads, cleared before each load so the machine's own never leak in. */
const BUILD_VARS = [
  'APP_VARIANT',
  'EXPO_PUBLIC_ENV',
  'EXPO_PUBLIC_API_BASE_URL',
  'GOOGLE_MAPS_ANDROID_API_KEY',
  'SF_NATIVE_BUILD',
  'SF_NO_MAP',
] as const;

type BuildEnv = Partial<Record<(typeof BUILD_VARS)[number], string>>;

/** app.config.ts's default export for this build environment (it throws when the config is refused). */
function loadConfig(env: BuildEnv): ExpoConfig {
  const saved = new Map(BUILD_VARS.map((name) => [name, process.env[name]]));
  for (const name of BUILD_VARS) delete process.env[name];
  // process.env turns undefined into the text "undefined": leave such a variable unset.
  for (const [name, value] of Object.entries(env)) if (value !== undefined) process.env[name] = value;
  try {
    let config: ExpoConfig | undefined;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      config = (require(CONFIG_FILE) as { default: ExpoConfig }).default;
    });
    if (!config) throw new Error('app.config.ts did not load');
    return config;
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

describe('Phone apps: no Expo account, over-the-air updates off', () => {
  it.each(['distributor', 'driver'])('the %s config names no Expo owner, project or update URL', (variant) => {
    const config = loadConfig({ APP_VARIANT: variant });
    expect(config.updates).toEqual({ enabled: false });
    expect(config).not.toHaveProperty('owner');
    expect(config.extra).not.toHaveProperty('eas');
    expect(JSON.stringify(config)).not.toMatch(/u\.expo\.dev|projectId/);
  });
});

describe("Phone apps: each app's own Android id and name", () => {
  const LIVE_URL = 'https://api.smartfleetpk.com/api/v1';
  const STAGING_URL = 'https://staging.smartfleetpk.com/api/v1';

  it.each([
    ['distributor', 'com.smartfleetpk.shop', 'Smart Fleet Shop'],
    ['driver', 'com.smartfleetpk.driver', 'Smart Fleet Driver'],
  ])('the %s app is %s, "%s", in development, staging and production alike', (variant, androidPackage, name) => {
    for (const env of [
      { APP_VARIANT: variant },
      { APP_VARIANT: variant, EXPO_PUBLIC_ENV: 'staging', EXPO_PUBLIC_API_BASE_URL: STAGING_URL, SF_NO_MAP: '1' },
      { APP_VARIANT: variant, EXPO_PUBLIC_ENV: 'production', EXPO_PUBLIC_API_BASE_URL: LIVE_URL, SF_NO_MAP: '1' },
    ]) {
      const config = loadConfig(env);
      expect({ env: env.EXPO_PUBLIC_ENV, package: config.android?.package, name: config.name }).toEqual({
        env: env.EXPO_PUBLIC_ENV,
        package: androidPackage,
        name,
      });
    }
  });

  it("never the pilot's ids (com.smartfleet.*), which the old developer's key also signs", () => {
    for (const variant of ['distributor', 'driver']) {
      const config = loadConfig({ APP_VARIANT: variant });
      expect(config.android?.package).not.toMatch(/^com\.smartfleet\./);
      expect(config.name).not.toMatch(/LPG Management/);
    }
  });

  it('the APK build box expects the same id and name (build-apk.sh checks both before and after the build)', () => {
    const script = fs.readFileSync(path.join(MOBILE, 'scripts', 'android', 'build-apk.sh'), 'utf8');
    for (const variant of ['distributor', 'driver']) {
      const config = loadConfig({ APP_VARIANT: variant });
      expect(script).toContain(`  ${variant}) APP_PACKAGE=${config.android?.package} APP_LABEL='${config.name}' ;;`);
    }
    expect(script).toMatch(/expect "package" .* "\$APP_PACKAGE"/);
    expect(script).toMatch(/expect "launcher name" .* "\$APP_LABEL"/);
  });
});

describe('Phone apps: version 1.2.0 and a versionCode worked out from it', () => {
  it.each(['distributor', 'driver'])('the %s APK is 1.2.0 with versionCode 10200 (major*10000 + minor*100 + patch)', (variant) => {
    const config = loadConfig({ APP_VARIANT: variant });
    expect(config.version).toBe('1.2.0');
    expect(config.runtimeVersion).toEqual({ policy: 'appVersion' });
    expect(config.android?.versionCode).toBe(10200);
  });
});

describe('Phone apps: a production or staging config that cannot work is refused', () => {
  const LIVE_URL = 'https://api.smartfleetpk.com/api/v1';

  it.each(['production', 'staging'])('%s: refuses a build with no APP_VARIANT, or another name', (env) => {
    expect(() => loadConfig({ EXPO_PUBLIC_ENV: env, EXPO_PUBLIC_API_BASE_URL: LIVE_URL })).toThrow(/APP_VARIANT must be "distributor" or "driver" \(it is not set\)/);
    expect(() => loadConfig({ EXPO_PUBLIC_ENV: env, EXPO_PUBLIC_API_BASE_URL: LIVE_URL, APP_VARIANT: 'shop' })).toThrow(/APP_VARIANT/);
  });

  it.each(['production', 'staging'])('%s: refuses a server address that is missing or not https', (env) => {
    expect(() => loadConfig({ EXPO_PUBLIC_ENV: env, APP_VARIANT: 'driver' })).toThrow(/EXPO_PUBLIC_API_BASE_URL must be an https:\/\/ address \(it is not set\)/);
    expect(() => loadConfig({ EXPO_PUBLIC_ENV: env, APP_VARIANT: 'driver', EXPO_PUBLIC_API_BASE_URL: 'http://api.smartfleetpk.com/api/v1' })).toThrow(/https/);
    expect(() => loadConfig({ EXPO_PUBLIC_ENV: env, APP_VARIANT: 'driver', EXPO_PUBLIC_API_BASE_URL: 'https://' })).toThrow(/https/);
  });

  it('names every problem at once', () => {
    expect(() => loadConfig({ EXPO_PUBLIC_ENV: 'production' })).toThrow(/APP_VARIANT[\s\S]*EXPO_PUBLIC_API_BASE_URL/);
  });

  it('a native shop build needs the Maps key, or SF_NO_MAP=1 on purpose', () => {
    const shop: BuildEnv = { EXPO_PUBLIC_ENV: 'production', APP_VARIANT: 'distributor', EXPO_PUBLIC_API_BASE_URL: LIVE_URL, SF_NATIVE_BUILD: '1' };
    expect(() => loadConfig(shop)).toThrow(/no GOOGLE_MAPS_ANDROID_API_KEY: set it, or set SF_NO_MAP=1/);
    expect(() => loadConfig({ ...shop, GOOGLE_MAPS_ANDROID_API_KEY: '   ' })).toThrow(/GOOGLE_MAPS_ANDROID_API_KEY/);
    expect(loadConfig({ ...shop, SF_NO_MAP: '1' }).extra?.variant).toBe('distributor');
    expect(loadConfig({ ...shop, GOOGLE_MAPS_ANDROID_API_KEY: 'test-key' }).android?.config?.googleMaps?.apiKey).toBe('test-key');
    // Only a native build writes the key into the APK: reading the config (an export) needs none.
    expect(() => loadConfig({ ...shop, SF_NATIVE_BUILD: undefined })).not.toThrow();
    // The driver app has no map.
    expect(() => loadConfig({ ...shop, APP_VARIANT: 'driver' })).not.toThrow();
  });

  it('a good production config loads, and development is never checked', () => {
    const live = loadConfig({ EXPO_PUBLIC_ENV: 'production', APP_VARIANT: 'driver', EXPO_PUBLIC_API_BASE_URL: LIVE_URL });
    expect(live.extra).toMatchObject({ apiBaseUrl: LIVE_URL, variant: 'driver' });
    // `expo start` and CI: no environment, the shop app against a local server.
    expect(loadConfig({}).extra).toMatchObject({ apiBaseUrl: 'http://localhost:3000/api/v1', variant: 'distributor' });
    expect(() => loadConfig({ EXPO_PUBLIC_ENV: 'development', EXPO_PUBLIC_API_BASE_URL: 'http://10.0.2.2:3000/api/v1' })).not.toThrow();
  });
});

describe('Phone apps: Android production settings', () => {
  it.each(['distributor', 'driver'])('the %s APK: no Android backup, and no microphone permission', (variant) => {
    const config = loadConfig({ APP_VARIANT: variant });
    expect(config.android?.allowBackup).toBe(false);
    // expo-camera's own manifest asks for RECORD_AUDIO; the QR scanner never records sound. [launch] Neither
    // app may ask for "Allow all the time"; the shop app runs no foreground service (DRV-077, below).
    // The other blocked permissions: "only the Android permissions the apps use", below.
    expect(config.android?.blockedPermissions).toEqual(
      expect.arrayContaining([
        'android.permission.RECORD_AUDIO',
        'android.permission.ACCESS_BACKGROUND_LOCATION',
        ...(variant === 'driver' ? [] : ['android.permission.FOREGROUND_SERVICE', 'android.permission.FOREGROUND_SERVICE_LOCATION']),
      ]),
    );
    expect(config.plugins).toContainEqual(['expo-camera', { recordAudioAndroid: false }]);
    expect(config.android?.permissions).not.toContain('RECORD_AUDIO');
  });

  it.each(['distributor', 'driver'])('the %s APK installs on Android 8.0 (API 26) and newer', async (variant) => {
    const config = loadConfig({ APP_VARIANT: variant });
    // `mods` is set by config plugins (expo/config-plugins), outside ExpoConfig's own type.
    type GradleMod = (props: unknown) => Promise<{ modResults: unknown[] }>;
    const mod = (config as { mods?: { android?: { gradleProperties?: GradleMod } } }).mods?.android?.gradleProperties;
    if (!mod) throw new Error('app.config.ts sets no gradle.properties');
    // As prebuild runs it: on the template's gradle.properties (a stale value is replaced, not doubled).
    const result = await mod({
      modRequest: { platform: 'android', modName: 'gradleProperties', projectRoot: '.', platformProjectRoot: 'android', introspect: true },
      modResults: [
        { type: 'property', key: 'hermesEnabled', value: 'true' },
        { type: 'property', key: 'android.minSdkVersion', value: '23' },
      ],
    });
    expect(result.modResults).toEqual([
      { type: 'property', key: 'hermesEnabled', value: 'true' },
      { type: 'property', key: 'android.minSdkVersion', value: '26' },
    ]);
  });
});

/**
 * [launch] No plain http in the production and staging APKs, on any Android they install on (app.config.ts
 * withoutCleartextTraffic). Android 9 and newer refuse it to this targetSdk anyway; Android 8.0 and 8.1 only with
 * `android:usesCleartextTraffic="false"` on <application>. Development builds keep prebuild's template, whose debug
 * manifest allows plain http for Metro. build-apk.sh checks the built APK's merged manifest (the next block).
 */
describe('Phone apps: the production and staging APKs refuse plain http, also on Android 8', () => {
  type Manifest = { manifest: { $: Record<string, string>; application: Array<{ $: Record<string, string> }> } };
  type ManifestMod = (props: unknown) => Promise<{ modResults: Manifest }>;
  const LIVE_URL = 'https://api.smartfleetpk.com/api/v1';
  const STAGING_URL = 'https://staging.smartfleetpk.com/api/v1';
  /** Part of the template's <application>. */
  const TEMPLATE = { 'android:name': '.MainApplication', 'android:allowBackup': 'false' };

  /** <application>'s attributes after app.config.ts's manifest changes, run as prebuild runs them. */
  async function applicationOf(env: BuildEnv): Promise<Record<string, string>> {
    const config = loadConfig(env);
    const mod = (config as { mods?: { android?: { manifest?: ManifestMod } } }).mods?.android?.manifest;
    if (!mod) throw new Error('app.config.ts changes no AndroidManifest.xml');
    const result = await mod({
      modRequest: { platform: 'android', modName: 'manifest', projectRoot: '.', platformProjectRoot: 'android', introspect: true },
      modResults: { manifest: { $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' }, application: [{ $: { ...TEMPLATE } }] } },
    });
    return result.modResults.manifest.application[0].$;
  }

  it.each([
    ['distributor', 'production', LIVE_URL],
    ['driver', 'production', LIVE_URL],
    ['distributor', 'staging', STAGING_URL],
    ['driver', 'staging', STAGING_URL],
  ])('the %s app, %s: usesCleartextTraffic="false" on <application>, the rest unchanged', async (variant, env, url) => {
    expect(await applicationOf({ APP_VARIANT: variant, EXPO_PUBLIC_ENV: env, EXPO_PUBLIC_API_BASE_URL: url, SF_NO_MAP: '1' })).toEqual({
      ...TEMPLATE,
      'android:usesCleartextTraffic': 'false',
    });
  });

  it.each(['distributor', 'driver'])("the %s app in development keeps the template's <application> (Metro reaches a debug build over http)", async (variant) => {
    expect(await applicationOf({ APP_VARIANT: variant })).toEqual(TEMPLATE);
    expect(await applicationOf({ APP_VARIANT: variant, EXPO_PUBLIC_ENV: 'development', EXPO_PUBLIC_API_BASE_URL: 'http://10.0.2.2:3000/api/v1' })).toEqual(TEMPLATE);
  });

  it("the APK build runs prebuild with the app's production or staging environment from eas.json; the development profile is neither", () => {
    type Profiles = { build: Record<string, { developmentClient?: boolean; env?: Record<string, string> }> };
    const eas = JSON.parse(fs.readFileSync(path.join(MOBILE, 'eas.json'), 'utf8')) as Profiles;
    for (const variant of ['distributor', 'driver']) {
      for (const env of ['production', 'staging']) {
        const profile = `${variant}-${env}`;
        expect({ profile, env: eas.build[profile]?.env }).toMatchObject({ profile, env: { APP_VARIANT: variant, EXPO_PUBLIC_ENV: env } });
      }
    }
    expect(eas.build.development).toMatchObject({ developmentClient: true, env: { EXPO_PUBLIC_ENV: 'development' } });
    // build-apk.sh exports the profile's variables and checks EXPO_PUBLIC_ENV before expo prebuild writes the manifest.
    const script = fs.readFileSync(path.join(MOBILE, 'scripts', 'android', 'build-apk.sh'), 'utf8');
    const exported = script.indexOf('export "${line%%=*}=${line#*=}"');
    const checked = script.indexOf('[ "${EXPO_PUBLIC_ENV:-}" = "$PROFILE" ]');
    const prebuild = script.indexOf('prebuild --platform android --clean --no-install');
    expect(exported).toBeGreaterThan(-1);
    expect(checked).toBeGreaterThan(exported);
    expect(prebuild).toBeGreaterThan(checked);
  });
});

/** bash: the system's on Linux and macOS, Git for Windows' on Windows (never WSL's); null when none (as in launch-deploy-scripts.spec.ts). */
function findBash(): string | null {
  if (process.platform !== 'win32') return 'bash';
  const candidates = [process.env.ProgramFiles, process.env.PROGRAMFILES, 'C:\\Program Files']
    .filter((dir): dir is string => !!dir)
    .map((dir) => path.join(dir, 'Git', 'bin', 'bash.exe'));
  return candidates.find((file) => fs.existsSync(file)) ?? null;
}

/**
 * [launch] After a build, build-apk.sh fails an APK whose manifest would allow plain http on Android 8 (check_apk):
 * <application> must have usesCleartextTraffic false and no networkSecurityConfig, which Android 7.0 and newer would
 * read instead. The checks run here in bash on manifests printed the way aapt2 34.0.0 prints them (Git for Windows'
 * bash on a Windows PC; skipped when there is none).
 */
describe('Phone apps: the APK build box fails an APK that would allow plain http', () => {
  const BASH = findBash();
  const withBash = BASH ? it : it.skip;
  const SCRIPT = fs.readFileSync(path.join(MOBILE, 'scripts', 'android', 'build-apk.sh'), 'utf8').replace(/\r\n/g, '\n');
  const NS = 'http://schemas.android.com/apk/res/android';
  // android.R.attr.usesCleartextTraffic and android.R.attr.networkSecurityConfig (android-34's android.jar).
  const CLEARTEXT = '0x010104ec';
  const NETWORK_CONFIG = '0x01010527';

  /** A release APK's manifest as `aapt2 dump xmltree --file AndroidManifest.xml` prints it, with these attributes added. */
  function dump(application: string[], activity: string[] = []): string {
    return [
      `N: android=${NS} (line=2)`,
      '  E: manifest (line=2)',
      `    A: ${NS}:versionCode(0x0101021b)=10200`,
      '    A: package="com.smartfleetpk.shop" (Raw: "com.smartfleetpk.shop")',
      '      E: application (line=103)',
      `        A: ${NS}:name(0x01010003)="com.smartfleetpk.shop.MainApplication" (Raw: "com.smartfleetpk.shop.MainApplication")`,
      `        A: ${NS}:allowBackup(0x01010280)=false`,
      ...application.map((attribute) => `        A: ${NS}:${attribute}`),
      '          E: meta-data (line=112)',
      `            A: ${NS}:name(0x01010003)="expo.modules.updates.ENABLED" (Raw: "expo.modules.updates.ENABLED")`,
      `            A: ${NS}:value(0x01010024)=false`,
      '          E: activity (line=120)',
      `            A: ${NS}:name(0x01010003)="com.smartfleetpk.shop.MainActivity" (Raw: "com.smartfleetpk.shop.MainActivity")`,
      ...activity.map((attribute) => `            A: ${NS}:${attribute}`),
      '',
    ].join('\n');
  }

  /** The text of a top-level function of build-apk.sh, `name() {` to its closing `}` at the start of a line. */
  function shellFunction(name: string): string {
    const start = SCRIPT.indexOf(`\n${name}() {\n`);
    expect(start).toBeGreaterThan(-1);
    return SCRIPT.slice(start + 1, SCRIPT.indexOf('\n}\n', start) + 3);
  }

  /** Runs a bash script with the manifest dump on its standard input; its output lines. */
  function bash(script: string, manifest: string): string[] {
    const result = spawnSync(BASH as string, ['-c', script], { input: manifest, encoding: 'utf8' });
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
    return result.stdout.split('\n').filter(Boolean);
  }

  /** check_apk's two plain-http checks, as they are in build-apk.sh, run on this dump; pass and fail print their line. */
  function plainHttpChecks(manifest: string): string[] {
    const check = SCRIPT.slice(SCRIPT.indexOf('\ncheck_apk() {\n'));
    const start = check.indexOf('\n  cleartext=$(app_attribute ');
    const end = check.indexOf('\n  fi\n', check.indexOf('\n  network_config=$(app_attribute ')) + 6;
    expect(start).toBeGreaterThan(-1);
    // The dump comes on standard input instead of the file check_apk writes with aapt2.
    const lines = check.slice(start + 1, end).split('"$c/manifest.txt"').join(`<(printf '%s\\n' "$DUMP")`);
    return bash(`DUMP=$(cat)\n${shellFunction('app_attribute')}pass() { echo "PASS  $1"; }\nfail() { echo "FAIL  $1"; }\n${lines}`, manifest);
  }

  withBash("app_attribute prints the value of <application>'s own attribute, found by its resource id", () => {
    const attribute = (manifest: string, id: string) => bash(`${shellFunction('app_attribute')}app_attribute /dev/stdin ${id}`, manifest);
    const released = dump([`usesCleartextTraffic(${CLEARTEXT})=false`]);
    expect(attribute(released, CLEARTEXT)).toEqual(['false']);
    expect(attribute(released, NETWORK_CONFIG)).toEqual([]);
    expect(attribute(released, '0x01010003')).toEqual(['com.smartfleetpk.shop.MainApplication']);
    // The 1.1.0 APKs have none; on another element it is not <application>'s.
    expect(attribute(dump([]), CLEARTEXT)).toEqual([]);
    expect(attribute(dump([], [`usesCleartextTraffic(${CLEARTEXT})=false`]), CLEARTEXT)).toEqual([]);
    expect(attribute(dump([`usesCleartextTraffic(${CLEARTEXT})=true`]), CLEARTEXT)).toEqual(['true']);
    expect(attribute(dump([`networkSecurityConfig(${NETWORK_CONFIG})=@0x7f150001`]), NETWORK_CONFIG)).toEqual(['@0x7f150001']);
  });

  withBash('check_apk passes only usesCleartextTraffic false with no networkSecurityConfig', () => {
    const passes = [
      'PASS  manifest refuses plain http, also on Android 8 (usesCleartextTraffic=false)',
      'PASS  manifest has no networkSecurityConfig (it would override usesCleartextTraffic)',
    ];
    expect(plainHttpChecks(dump([`usesCleartextTraffic(${CLEARTEXT})=false`]))).toEqual(passes);
    // The 1.1.0 APKs: Android 8.0 and 8.1 would allow plain http.
    expect(plainHttpChecks(dump([]))).toEqual(["FAIL  manifest: usesCleartextTraffic='', expected false (Android 8.0 and 8.1 allow plain http without it)", passes[1]]);
    expect(plainHttpChecks(dump([`usesCleartextTraffic(${CLEARTEXT})=true`]))).toEqual([
      "FAIL  manifest: usesCleartextTraffic='true', expected false (Android 8.0 and 8.1 allow plain http without it)",
      passes[1],
    ]);
    expect(plainHttpChecks(dump([`usesCleartextTraffic(${CLEARTEXT})=false`, `networkSecurityConfig(${NETWORK_CONFIG})=@0x7f150001`]))).toEqual([
      passes[0],
      'FAIL  manifest has networkSecurityConfig=@0x7f150001, which overrides usesCleartextTraffic',
    ]);
  });

  it("check_apk reads the signed APK's own manifest, and a failed check stops a release", () => {
    const check = SCRIPT.slice(SCRIPT.indexOf('\ncheck_apk() {\n'));
    const dumped = check.indexOf('aapt2 dump xmltree --file AndroidManifest.xml "$apk" > "$c/manifest.txt"');
    expect(dumped).toBeGreaterThan(-1);
    expect(check.indexOf('\n  cleartext=$(app_attribute "$c/manifest.txt" 0x010104ec)')).toBeGreaterThan(dumped);
    expect(check.indexOf('\n  network_config=$(app_attribute "$c/manifest.txt" 0x01010527)')).toBeGreaterThan(dumped);
    expect(SCRIPT).toMatch(/\n  check_apk "\$signed" "\$in_map"\n\n  if \[ "\$FAILED" -gt 0 \] && \[ "\$REHEARSAL" != 1 \]; then\n    die /);
  });
});

/**
 * [launch] DRV-077: the driver app shares its location during a trip with the app off screen, through
 * expo-location's foreground service (src/hooks/driverLocationTask.ts). Android 14 starts a location service only
 * with `foregroundServiceType="location"` and FOREGROUND_SERVICE_LOCATION; "While using the app" is enough for it.
 * The shop app gets none of it. The APK's merged manifest is checked with aapt2 after a build (DRV-076).
 */
describe('DRV-077 Phone apps: the driver app has the location foreground service, the shop app none', () => {
  type ManifestService = { $: Record<string, string> };
  type Manifest = { manifest: { $: Record<string, string>; application: Array<{ $: Record<string, string>; service?: ManifestService[] }> } };
  type ManifestMod = (props: unknown) => Promise<{ modResults: Manifest }>;

  /** Runs app.config.ts's manifest change as prebuild does, on a manifest that may already name the service. */
  async function manifestOf(variant: string, services: ManifestService[] = []): Promise<Manifest> {
    const config = loadConfig({ APP_VARIANT: variant });
    const mod = (config as { mods?: { android?: { manifest?: ManifestMod } } }).mods?.android?.manifest;
    if (!mod) throw new Error('app.config.ts changes no AndroidManifest.xml');
    const result = await mod({
      modRequest: { platform: 'android', modName: 'manifest', projectRoot: '.', platformProjectRoot: 'android', introspect: true },
      modResults: {
        manifest: {
          $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
          application: [{ $: { 'android:name': '.MainApplication' }, service: services }],
        },
      },
    });
    return result.modResults;
  }
  const SERVICE = 'expo.modules.location.services.LocationTaskService';

  it('DRV-077 the driver app: FOREGROUND_SERVICE and FOREGROUND_SERVICE_LOCATION, never background location', () => {
    const config = loadConfig({ APP_VARIANT: 'driver' });
    expect(config.android?.permissions).toEqual(expect.arrayContaining(['FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_LOCATION']));
    expect(config.android?.permissions).not.toContain('ACCESS_BACKGROUND_LOCATION');
    expect(config.plugins).toContainEqual(['expo-location', { isAndroidForegroundServiceEnabled: true, isAndroidBackgroundLocationEnabled: false }]);
    expect(config.plugins).toContain('expo-task-manager');
  });

  it('DRV-077 the shop app: no foreground service permission and no task manager plugin', () => {
    const config = loadConfig({ APP_VARIANT: 'distributor' });
    expect(config.android?.permissions).toEqual(['CAMERA', 'ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION']);
    expect(config.plugins).toContainEqual(['expo-location', { isAndroidForegroundServiceEnabled: false, isAndroidBackgroundLocationEnabled: false }]);
    expect(config.plugins).not.toContain('expo-task-manager');
  });

  it('DRV-077 the driver manifest declares the service with foregroundServiceType "location", as expo-location does', async () => {
    const manifest = await manifestOf('driver', [{ $: { 'android:name': SERVICE } }, { $: { 'android:name': 'some.other.Service' } }]);
    expect(manifest.manifest.application[0].service).toEqual([
      { $: { 'android:name': 'some.other.Service' } },
      { $: { 'android:name': SERVICE, 'android:exported': 'false', 'android:foregroundServiceType': 'location' } },
    ]);
    // The library's own manifest says the same, so the manifest merge never has to choose.
    const library = fs.readFileSync(path.join(path.dirname(require.resolve('expo-location/package.json', { paths: [MOBILE] })), 'android', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
    expect(library.replace(/\s+/g, ' ')).toContain('<service android:name=".services.LocationTaskService" android:exported="false" android:foregroundServiceType="location" />');
  });

  it('DRV-077 the shop manifest removes the service the library brings', async () => {
    const manifest = await manifestOf('distributor');
    expect(manifest.manifest.$['xmlns:tools']).toBe('http://schemas.android.com/tools');
    expect(manifest.manifest.application[0].service).toEqual([{ $: { 'android:name': SERVICE, 'tools:node': 'remove' } }]);
  });
});

/**
 * [launch] SEC-041: expo-image-picker brings the CanHub cropper's crop screen, which the cropper library declares
 * exported="true" with no permission: any app on the phone could open it. The apps never crop, so both manifests
 * remove it (app.config.ts withoutCropActivity). The built APKs are checked with aapt2 (SEC-041's steps).
 */
describe('SEC-041 Phone apps: no image crop screen in either app', () => {
  type ManifestActivity = { $: Record<string, string> };
  type Manifest = { manifest: { $: Record<string, string>; application: Array<{ $: Record<string, string>; activity?: ManifestActivity[] }> } };
  type ManifestMod = (props: unknown) => Promise<{ modResults: Manifest }>;
  const CROP = 'com.canhub.cropper.CropImageActivity';
  const PICKER = path.dirname(require.resolve('expo-image-picker/package.json', { paths: [MOBILE] }));

  /** Runs app.config.ts's manifest changes as prebuild does, on a manifest that may already name activities. */
  async function manifestOf(variant: string, activities: ManifestActivity[]): Promise<Manifest> {
    const config = loadConfig({ APP_VARIANT: variant });
    const mod = (config as { mods?: { android?: { manifest?: ManifestMod } } }).mods?.android?.manifest;
    if (!mod) throw new Error('app.config.ts changes no AndroidManifest.xml');
    const result = await mod({
      modRequest: { platform: 'android', modName: 'manifest', projectRoot: '.', platformProjectRoot: 'android', introspect: true },
      modResults: {
        manifest: {
          $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
          application: [{ $: { 'android:name': '.MainApplication' }, activity: activities }],
        },
      },
    });
    return result.modResults;
  }

  it.each(['distributor', 'driver'])("SEC-041 the %s manifest removes the crop screen and keeps the app's own screens", async (variant) => {
    const manifest = await manifestOf(variant, [{ $: { 'android:name': '.MainActivity', 'android:exported': 'true' } }, { $: { 'android:name': CROP } }]);
    expect(manifest.manifest.$['xmlns:tools']).toBe('http://schemas.android.com/tools');
    expect(manifest.manifest.application[0].activity).toEqual([
      { $: { 'android:name': '.MainActivity', 'android:exported': 'true' } },
      { $: { 'android:name': CROP, 'tools:node': 'remove' } },
    ]);
  });

  it('SEC-041 the image picker declares it, and opens it only for allowsEditing, which no app screen passes', () => {
    const library = fs.readFileSync(path.join(PICKER, 'android', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
    expect(library).toContain(`android:name="${CROP}"`);
    // expo-image-picker 15 (ImagePickerModule.kt launchContract): the crop screen follows a pick only with allowsEditing,
    // which is false unless the app passes it (ImagePickerOptions.kt).
    const kotlin = path.join(PICKER, 'android', 'src', 'main', 'java', 'expo', 'modules', 'imagepicker');
    const launch = fs.readFileSync(path.join(kotlin, 'ImagePickerModule.kt'), 'utf8').replace(/\r\n/g, '\n');
    expect(launch).toMatch(/\n\s+options\.allowsEditing &&\n[^{]*\) \{\n\s+result = launchPicker \{\n\s+cropImageLauncher\.launch\(/);
    expect(launch.match(/cropImageLauncher\.launch\(/g)).toHaveLength(1);
    expect(fs.readFileSync(path.join(kotlin, 'ImagePickerOptions.kt'), 'utf8')).toMatch(/var allowsEditing: Boolean = false/);
    // A screen that ever crops brings the crop screen back first (app.config.ts), or the phone has no screen to open.
    const croppers = sourceFiles(MOBILE_SRC).filter((file) => /allowsEditing/.test(fs.readFileSync(path.join(MOBILE_SRC, file), 'utf8')));
    expect(croppers).toEqual([]);
  });
});

/** Every .ts/.tsx file under `dir`, relative to apps/mobile/src with forward slashes. */
function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [path.relative(MOBILE_SRC, full).split(path.sep).join('/')] : [];
  });
}

describe('Phone apps: only the Android permissions the apps use', () => {
  const blocked = (variant: string) => loadConfig({ APP_VARIANT: variant }).android?.blockedPermissions ?? [];
  const named = (...names: string[]) => names.map((name) => `android.permission.${name}`);
  const NEVER = ['RECORD_AUDIO', 'SYSTEM_ALERT_WINDOW', 'USE_BIOMETRIC', 'USE_FINGERPRINT'];
  const PHOTOS = ['READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO'];
  const IN_USE = ['INTERNET', 'CAMERA', 'ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION', 'POST_NOTIFICATIONS', 'VIBRATE'];

  // Background location and the foreground service belong to the location settings: only the driver's
  // foreground service is pinned here (never blocked), and the shop's background location (always blocked).
  it('the shop app: keeps photo access (the top-up screenshot), never tracks location in the background', () => {
    expect(blocked('distributor')).toEqual(expect.arrayContaining(named(...NEVER, 'ACCESS_BACKGROUND_LOCATION', 'FOREGROUND_SERVICE_LOCATION')));
    for (const name of named(...PHOTOS, ...IN_USE)) expect(blocked('distributor')).not.toContain(name);
  });

  it('the driver app: no photo or file access; its foreground service for the location is never blocked', () => {
    expect(blocked('driver')).toEqual(expect.arrayContaining(named(...NEVER, ...PHOTOS)));
    for (const name of named(...IN_USE, 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_LOCATION')) expect(blocked('driver')).not.toContain(name);
  });

  it('the code uses nothing that is blocked: no SecureStore biometrics; photos and files in shop screens only', () => {
    const files = sourceFiles(MOBILE_SRC).filter((file) => !/(^|\/)__tests__\//.test(file));
    const using = (pattern: RegExp) => files.filter((file) => pattern.test(fs.readFileSync(path.join(MOBILE_SRC, file), 'utf8')));
    expect(using(/requireAuthentication|canUseBiometricAuthentication/)).toEqual([]);
    // The photo picker asks for the storage and media permissions; only the shop's top-up screens use it.
    expect(using(/from 'expo-image-picker'|require\('expo-image-picker'\)/)).toEqual(['api/upload.ts']);
    const uploaders = using(/from '(\.\.?\/)+(api\/)?upload'/);
    expect(uploaders.length).toBeGreaterThan(0);
    for (const file of uploaders) expect(file).toMatch(/^screens\/distributor\//);
    expect(using(/from 'expo-file-system'|require\('expo-file-system'\)/)).toEqual(['screens/distributor/dayend/sheetFiles.ts']);
    expect(fs.readFileSync(path.join(MOBILE_SRC, 'api', 'upload.ts'), 'utf8')).toMatch(/ImagePicker\.requestMediaLibraryPermissionsAsync\(\)/);
  });
});

describe('Phone apps: the shop app without a Maps key shows a card, never the crashing map', () => {
  const shop: BuildEnv = { APP_VARIANT: 'distributor' };

  it('extra.mapsEnabled is true only when the shop build writes a Maps key into its manifest', () => {
    const withKey = loadConfig({ ...shop, GOOGLE_MAPS_ANDROID_API_KEY: 'test-key' });
    expect(withKey.extra?.mapsEnabled).toBe(true);
    expect(withKey.android?.config?.googleMaps?.apiKey).toBe('test-key');
    expect(loadConfig(shop).extra?.mapsEnabled).toBe(false);
    expect(loadConfig({ ...shop, GOOGLE_MAPS_ANDROID_API_KEY: ' ' }).extra?.mapsEnabled).toBe(false);
    expect(loadConfig({ ...shop, GOOGLE_MAPS_ANDROID_API_KEY: 'test-key', SF_NO_MAP: '1' }).extra?.mapsEnabled).toBe(false);
    // The driver app's manifest never has the key.
    const driver = loadConfig({ APP_VARIANT: 'driver', GOOGLE_MAPS_ANDROID_API_KEY: 'test-key' });
    expect(driver.extra?.mapsEnabled).toBe(false);
    expect(driver.android?.config).toBeUndefined();
  });

  it('only AppMap imports react-native-maps, and it draws the real map only when the build says so', () => {
    const importers = sourceFiles(MOBILE_SRC).filter((file) =>
      /from 'react-native-maps'|require\('react-native-maps'\)/.test(fs.readFileSync(path.join(MOBILE_SRC, file), 'utf8')),
    );
    expect(importers).toEqual(['components/AppMap.tsx']);
    const appMap = fs.readFileSync(path.join(MOBILE_SRC, 'components', 'AppMap.tsx'), 'utf8');
    expect(appMap).toMatch(/Constants\.expoConfig\?\.extra\?\.mapsEnabled === true/);
    expect(appMap).toMatch(/\(MAPS_ENABLED \? RealMapView : StubMapView\)/);
    expect(appMap).toMatch(/\(MAPS_ENABLED \? RealMarker : StubMarker\)/);
    for (const screen of [
      'screens/distributor/shared/LocationPicker.tsx',
      'screens/distributor/OrderDetailScreen.tsx',
      // [launch] S23 Your drivers: its map renders only under MAPS_ENABLED (mobile-launch-shop-drivers, ORD-025).
      'screens/distributor/drivers/DriversScreen.tsx',
    ]) {
      expect(fs.readFileSync(path.join(MOBILE_SRC, screen), 'utf8')).toMatch(/^import MapView, \{[^}]*\bMarker\b[^}]*\} from '(\.\.\/)+components\/AppMap';$/m);
    }
    // The order's tracking card (and its polling) shows only with the real map.
    expect(fs.readFileSync(path.join(MOBILE_SRC, 'screens', 'distributor', 'OrderDetailScreen.tsx'), 'utf8')).toMatch(
      /order\.stage === 'ON_THE_WAY' && MAPS_ENABLED \? <TrackingCard/,
    );
  });
});

describe('Phone apps: "Get new version" opens the download page for this app', () => {
  it('adds app=shop or app=driver to the office link, and the update screen opens that', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { appDownloadUrl } = require(path.join(MOBILE_SRC, 'api', 'appInfo.ts')) as typeof import('../../../../mobile/src/api/appInfo');
    expect(appDownloadUrl('https://smartfleetpk.com/app/', 'distributor')).toBe('https://smartfleetpk.com/app/?app=shop');
    expect(appDownloadUrl('https://smartfleetpk.com/app/', 'driver')).toBe('https://smartfleetpk.com/app/?app=driver');
    // This build's own variant by default (the driver build here).
    expect(appDownloadUrl('https://smartfleetpk.com/app/')).toBe('https://smartfleetpk.com/app/?app=driver');
    expect(appDownloadUrl('https://example.test/app/?lang=ur', 'driver')).toBe('https://example.test/app/?lang=ur&app=driver');
    expect(appDownloadUrl('https://example.test/app/#install', 'distributor')).toBe('https://example.test/app/?app=shop#install');
    const screen = fs.readFileSync(path.join(MOBILE_SRC, 'screens', 'auth', 'UpdateRequiredScreen.tsx'), 'utf8');
    expect(screen).toMatch(/Linking\.openURL\(appDownloadUrl\(updateUrl\)\)/);
  });
});

describe('Phone apps: place search only on a tap, at most once a second (OSM Nominatim policy)', () => {
  const SHOP_SHARED = path.join(MOBILE_SRC, 'screens', 'distributor', 'shared');
  const realFetch = global.fetch;

  afterEach(() => {
    jest.useRealTimers();
    global.fetch = realFetch;
  });

  it("searchPlaces keeps this phone's searches at least a second apart, however fast they come", async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    const started: number[] = [];
    const fetchMock = jest.fn(async () => {
      started.push(Date.now());
      return { ok: true, json: async () => [{ place_id: 7, display_name: 'Model Town, Lahore', lat: '31.48', lon: '74.32' }] } as unknown as Response;
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    let places: typeof import('../../../../mobile/src/screens/distributor/shared/places') | undefined;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      places = require(path.join(SHOP_SHARED, 'places.ts'));
    });
    if (!places) throw new Error('places.ts did not load');
    expect(places.PLACE_SEARCH_MIN_INTERVAL_MS).toBe(1000);
    const searches = [places.searchPlaces('Model Town'), places.searchPlaces('Gulberg'), places.searchPlaces('DHA Phase 5')];
    await jest.advanceTimersByTimeAsync(5_000);
    const answers = await Promise.all(searches);
    expect(started).toEqual([1_000_000, 1_001_000, 1_002_000]);
    expect(answers[0]).toEqual([{ key: '7', name: 'Model Town, Lahore', lat: 31.48, lng: 74.32 }]);
    // Under 3 letters nothing is sent.
    expect(await places.searchPlaces('ab')).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('the picker searches only on Search or the keyboard search key, never while typing', () => {
    const picker = fs.readFileSync(path.join(SHOP_SHARED, 'LocationPicker.tsx'), 'utf8');
    expect(picker).toMatch(/onChangeText=\{changeQuery\}/);
    expect(picker).toMatch(/onSubmitEditing=\{runSearch\}/);
    expect(picker).toMatch(/rightAction=\{canSearch \? \{ label: t\('customers\.location\.searchAction'\), onPress: runSearch \} : undefined\}/);
    // One call site, inside runSearch; typing only clears the last answer.
    expect(picker.match(/searchPlaces\(/g)).toHaveLength(1);
    expect(/const runSearch = \(\) => \{[\s\S]*?searchPlaces\(text\)/.test(picker)).toBe(true);
    const changeQuery = /const changeQuery = [\s\S]*?\n  \};/.exec(picker)?.[0] ?? '';
    expect(changeQuery).toMatch(/setQuery\(text\)/);
    expect(changeQuery).not.toMatch(/searchPlaces|runSearch|setTimeout/);
    expect(picker).not.toMatch(/DEBOUNCE|setTimeout\(\s*\(\)\s*=>\s*\{\s*searchPlaces/);
  });
});

describe('Phone apps: the office can switch the place search off without an app update', () => {
  it('the shop app hides the search while features.placeSearch is off, and keeps it against an older server', () => {
    const defaults = fs.readFileSync(path.join(MOBILE_SRC, 'hooks', 'useAppConfig.ts'), 'utf8');
    // DEFAULT_APP_CONFIG, laid under every answer: an older server sends no placeSearch.
    expect(/export const DEFAULT_APP_CONFIG[\s\S]*?features: \{[\s\S]*?\bplaceSearch: true,[\s\S]*?\n  \},/.test(defaults)).toBe(true);
    const picker = fs.readFileSync(path.join(MOBILE_SRC, 'screens', 'distributor', 'shared', 'LocationPicker.tsx'), 'utf8');
    expect(picker).toMatch(/const searchOn = config\.features\.placeSearch;/);
    // The search box and its results sit inside the switch.
    const gated = /\{searchOn \? \(\n\s*<>([\s\S]*?)\n\s*<\/>\n\s*\) : null\}/.exec(picker)?.[1] ?? '';
    expect(gated).toMatch(/<Field[\s\S]*onSubmitEditing=\{runSearch\}/);
    expect(gated).toMatch(/results\.map\(/);
    expect(picker.match(/<Field\b/g)).toHaveLength(1);
    // The no-map card names the search only while it is on.
    expect(fs.readFileSync(path.join(MOBILE_SRC, 'components', 'MapStub.tsx'), 'utf8')).toMatch(
      /t\(searchOn \? 'customers\.map\.unavailableBody' : 'customers\.map\.unavailableBodyNoSearch'\)/,
    );
  });
});

describe('CUS-020 Phone apps: the place search credits OpenStreetMap under its results (OSM Nominatim policy)', () => {
  it('CUS-020 "© OpenStreetMap contributors" shows right under the listed places, whenever places are listed', () => {
    const picker = fs.readFileSync(path.join(MOBILE_SRC, 'screens', 'distributor', 'shared', 'LocationPicker.tsx'), 'utf8').replace(/\r\n/g, '\n');
    // What shows while places are listed: the list, then the credit after its last row.
    const listed = /\{results\.length > 0 \? \(\n([\s\S]*?)\n\s*\) : null\}/.exec(picker)?.[1] ?? '';
    expect(listed).toMatch(/results\.map\(/);
    expect(listed).toMatch(/<Text variant="caption" tone="secondary">\n\s*\{t\('customers\.location\.osmCredit'\)\}\n\s*<\/Text>/);
    expect(listed.indexOf("t('customers.location.osmCredit')")).toBeGreaterThan(listed.lastIndexOf('</Pressable>'));
    expect(picker.match(/customers\.location\.osmCredit/g)).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { customers } = require(path.join(MOBILE_SRC, 'i18n', 'en', 'customers.ts')) as typeof import('../../../../mobile/src/i18n/en/customers');
    expect(customers.location.osmCredit).toBe('© OpenStreetMap contributors');
  });
});

describe('Phone apps: the delivery-spot map has no zoom buttons under "Use my location"', () => {
  it('the picker\'s map turns off the Google Maps buttons and the zoom buttons; pinch and double-tap still zoom', () => {
    const picker = fs.readFileSync(path.join(MOBILE_SRC, 'screens', 'distributor', 'shared', 'LocationPicker.tsx'), 'utf8').replace(/\r\n/g, '\n');
    // "Use my location" spans the map's bottom edge, where Android draws the zoom buttons unless told not to.
    expect(picker).toMatch(/locate: \{ position: 'absolute', bottom: space\.sm, end: space\.sm, start: space\.sm \}/);
    const props = /<MapView\n\s+ref=\{mapRef\}([\s\S]*?)\n\s+onPress=/.exec(picker)?.[1] ?? '';
    expect(props).toMatch(/\n\s+toolbarEnabled=\{false\}/);
    expect(props).toMatch(/\n\s+zoomControlEnabled=\{false\}/);
    expect(picker).not.toMatch(/\bzoomEnabled=\{false\}/);
  });
});

describe('Phone apps: each app has its own launcher icon', () => {
  /** Width and height from a PNG's IHDR chunk. */
  const pngSize = (file: string) => {
    const bytes = fs.readFileSync(path.join(MOBILE, file));
    expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  };

  it.each([
    ['distributor', 'shop', '#0F6CF0'],
    ['driver', 'driver', '#12805A'],
  ])('the %s app: its icon and adaptive icon, 1024 px PNGs', (variant, app, colour) => {
    const config = loadConfig({ APP_VARIANT: variant });
    expect(config.icon).toBe(`./assets/icon-${app}.png`);
    expect(config.android?.adaptiveIcon).toEqual({ foregroundImage: `./assets/adaptive-icon-${app}.png`, backgroundColor: colour });
    for (const file of [config.icon, config.android?.adaptiveIcon?.foregroundImage]) {
      expect(pngSize(String(file))).toEqual({ width: 1024, height: 1024 });
    }
  });
});
