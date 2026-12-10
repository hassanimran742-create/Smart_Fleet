/**
 * The phone apps' build config for the production Android APKs (apps/mobile/app.config.ts; LAUNCH_PLAN
 * §3.1). app.config.ts is run here as `expo prebuild` and `expo config` run it: with the build's
 * environment variables set, reading its default export.
 */
import * as path from 'path';
import type { ExpoConfig } from '@expo/config-types';

const CONFIG_FILE = path.resolve(__dirname, '..', '..', '..', '..', 'mobile', 'app.config.ts');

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
  Object.assign(process.env, env);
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

describe('Phone apps: version 1.0.0 and a versionCode worked out from it', () => {
  it.each(['distributor', 'driver'])('the %s APK is 1.0.0 with versionCode 10000 (major*10000 + minor*100 + patch)', (variant) => {
    const config = loadConfig({ APP_VARIANT: variant });
    expect(config.version).toBe('1.0.0');
    expect(config.runtimeVersion).toEqual({ policy: 'appVersion' });
    expect(config.android?.versionCode).toBe(10000);
  });
});
