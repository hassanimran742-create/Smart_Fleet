import { bootRefusalLine, checkBootEnvironment, deploymentName } from '../../src/common/bootstrap/boot-guards';

/** A production environment that passes every guard. */
const GOOD_PRODUCTION = {
  NODE_ENV: 'production',
  APP_ENV: 'production',
  JWT_ACCESS_SECRET: 'a'.repeat(48),
  JWT_REFRESH_SECRET: 'b'.repeat(48),
  DATABASE_URL: 'postgresql://app:secret@db.internal:5432/smartfleet',
  REDIS_URL: 'rediss://default:secret@redis.internal:6379',
  BULLMQ_PREFIX: 'sf-production',
  S3_BUCKET: 'smart-fleet-prod',
  S3_REGION: 'ap-southeast-1',
  S3_ACCESS_KEY: 'AKIAEXAMPLE',
  S3_SECRET_KEY: 'example-secret',
  CORS_ORIGINS: 'https://office.smartfleet.pk',
  ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
  BLIND_INDEX_KEY: 'FEDCBA9876543210'.repeat(4),
  // Required from Inc 2 (API_CONTRACT §3.7).
  PUBLIC_LINK_BASE_URL: 'https://api.smartfleetpk.com',
  CONFIRM_LINK_SECRET: 'c'.repeat(64),
};

describe('boot guards (API_CONTRACT §3.7)', () => {
  it('pass a well-configured production environment', () => {
    expect(checkBootEnvironment(GOOD_PRODUCTION)).toEqual([]);
  });

  it('SEC-019 refuses production or staging with default secrets or test switches, one problem per bad value', () => {
    const one = (overrides: Record<string, string | undefined>, env: Record<string, string | undefined> = GOOD_PRODUCTION) =>
      checkBootEnvironment({ ...env, ...overrides });
    // Step 1: one bad value at a time, each refused with a reason naming the variable.
    expect(one({ JWT_ACCESS_SECRET: 'change_me_access_secret_but_long_enough' })).toEqual([
      'JWT_ACCESS_SECRET is a default value',
    ]);
    expect(one({ JWT_ACCESS_SECRET: 'x'.repeat(31) })).toEqual(['JWT_ACCESS_SECRET must be at least 32 characters']);
    expect(one({ JWT_REFRESH_SECRET: GOOD_PRODUCTION.JWT_ACCESS_SECRET })).toEqual([
      'JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must differ',
    ]);
    expect(one({ DATABASE_URL: undefined })).toEqual(['DATABASE_URL is not set']);
    expect(one({ REDIS_URL: undefined, REDIS_HOST: undefined })).toEqual(['REDIS_URL or REDIS_HOST must be set']);
    expect(one({ BULLMQ_PREFIX: 'smartfleet' })).toEqual([
      'BULLMQ_PREFIX must contain the environment name (production or prod)',
    ]);
    expect(one({ S3_ACCESS_KEY: 'minio', S3_SECRET_KEY: 'minio123' })).toEqual([
      'S3_ACCESS_KEY is not set or is the MinIO default',
      'S3_SECRET_KEY is not set or is the MinIO default',
    ]);
    expect(one({ CORS_ORIGINS: '*' })).toEqual(["CORS_ORIGINS must list the allowed origins, not '*'"]);
    expect(one({ ENCRYPTION_KEY: undefined })).toEqual(['ENCRYPTION_KEY is not set']);
    expect(one({ ENCRYPTION_KEY: 'a'.repeat(63) })).toEqual(['ENCRYPTION_KEY must be 64 hex characters']);
    expect(one({ ENCRYPTION_KEY: 'g'.repeat(64) })).toEqual(['ENCRYPTION_KEY must be 64 hex characters']);
    expect(one({ BLIND_INDEX_KEY: undefined })).toEqual(['BLIND_INDEX_KEY is not set']);
    // Step 2: test switches are refused in production.
    expect(one({ AUTH_EXPOSE_OTP: 'true' })).toEqual(['AUTH_EXPOSE_OTP is not allowed in production']);
    expect(one({ TEST_PHONES: '+923001234567' })).toEqual(['TEST_PHONES is not allowed in production']);
    expect(one({ ALLOW_DEMO_SEED: 'true' })).toEqual(['ALLOW_DEMO_SEED is not allowed in production']);
    expect(one({ SEED_ADMIN_PASSWORD: 'x' })).toEqual(['SEED_* variables are not allowed in production (SEED_ADMIN_PASSWORD)']);
    expect(one({ PAYMENTS_WEBHOOK_ENABLED: 'true' })).toEqual(['PAYMENTS_WEBHOOK_ENABLED=true is not allowed in production']);
    // Step 3: staging is guarded too.
    const staging = { ...GOOD_PRODUCTION, NODE_ENV: 'staging', APP_ENV: 'staging', BULLMQ_PREFIX: 'sf-staging' };
    expect(checkBootEnvironment(staging)).toEqual([]);
    expect(one({ JWT_ACCESS_SECRET: 'change_me_access_secret_but_long_enough' }, staging)).toEqual([
      'JWT_ACCESS_SECRET is a default value',
    ]);
    expect(one({ BLIND_INDEX_KEY: 'abc' }, staging)).toEqual(['BLIND_INDEX_KEY must be 64 hex characters']);
    // Step 4: development starts with the defaults; the valid production env starts.
    expect(checkBootEnvironment({ NODE_ENV: 'development' })).toEqual([]);
    expect(checkBootEnvironment(GOOD_PRODUCTION)).toEqual([]);
    // Step 5: aliases. Staging with 'sf-stg' starts; production with APP_ENV=training needs its own name.
    expect(checkBootEnvironment({ ...staging, BULLMQ_PREFIX: 'sf-stg' })).toEqual([]);
    expect(one({ APP_ENV: 'training', BULLMQ_PREFIX: 'sf-prod' })).toEqual([
      'BULLMQ_PREFIX must contain the environment name (training or train)',
    ]);
    expect(one({ APP_ENV: 'training', BULLMQ_PREFIX: 'sf-train' })).toEqual([]);
    // Every refusal prints as one line.
    expect(bootRefusalLine(one({ ENCRYPTION_KEY: undefined }))).toBe('BOOT_REFUSED: ENCRYPTION_KEY is not set');
  });

  it('do not apply in development or test', () => {
    expect(checkBootEnvironment({ NODE_ENV: 'development' })).toEqual([]);
    expect(checkBootEnvironment({ NODE_ENV: 'test', JWT_ACCESS_SECRET: 'change_me_access' })).toEqual([]);
    expect(checkBootEnvironment({})).toEqual([]);
  });

  it('refuse default, short or equal JWT secrets', () => {
    expect(
      checkBootEnvironment({ ...GOOD_PRODUCTION, JWT_ACCESS_SECRET: 'change_me_access', JWT_REFRESH_SECRET: 'change_me_refresh' }),
    ).toEqual(['JWT_ACCESS_SECRET is a default value', 'JWT_REFRESH_SECRET is a default value']);
    expect(checkBootEnvironment({ ...GOOD_PRODUCTION, JWT_ACCESS_SECRET: 'short' })).toEqual([
      'JWT_ACCESS_SECRET must be at least 32 characters',
    ]);
    expect(checkBootEnvironment({ ...GOOD_PRODUCTION, JWT_REFRESH_SECRET: GOOD_PRODUCTION.JWT_ACCESS_SECRET })).toEqual([
      'JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must differ',
    ]);
    const { JWT_ACCESS_SECRET: _a, ...noAccess } = GOOD_PRODUCTION;
    expect(checkBootEnvironment(noAccess)).toEqual(['JWT_ACCESS_SECRET is not set']);
  });

  it("refuse CORS_ORIGINS '*' or missing", () => {
    expect(checkBootEnvironment({ ...GOOD_PRODUCTION, CORS_ORIGINS: '*' })).toEqual([
      "CORS_ORIGINS must list the allowed origins, not '*'",
    ]);
    expect(checkBootEnvironment({ ...GOOD_PRODUCTION, CORS_ORIGINS: ' , ' })).toEqual(['CORS_ORIGINS is not set']);
  });

  it('need BULLMQ_PREFIX with the environment name', () => {
    const { BULLMQ_PREFIX: _p, ...noPrefix } = GOOD_PRODUCTION;
    expect(checkBootEnvironment(noPrefix)).toEqual(['BULLMQ_PREFIX is not set']);
    expect(checkBootEnvironment({ ...GOOD_PRODUCTION, BULLMQ_PREFIX: 'sf' })).toEqual([
      'BULLMQ_PREFIX must contain the environment name (production or prod)',
    ]);
    expect(checkBootEnvironment({ ...GOOD_PRODUCTION, BULLMQ_PREFIX: 'SF-PROD' })).toEqual([]);
    // Staging runs with NODE_ENV=production; APP_ENV names it.
    expect(checkBootEnvironment({ ...GOOD_PRODUCTION, APP_ENV: 'staging', BULLMQ_PREFIX: 'sf-production' })).toEqual([
      'BULLMQ_PREFIX must contain the environment name (staging or stage or stg)',
    ]);
  });

  it('need the database, Redis and non-default object storage', () => {
    const problems = checkBootEnvironment({
      ...GOOD_PRODUCTION,
      DATABASE_URL: '',
      REDIS_URL: undefined,
      S3_ACCESS_KEY: 'minio',
      S3_SECRET_KEY: 'minio123',
      S3_BUCKET: undefined,
    });
    expect(problems).toEqual([
      'DATABASE_URL is not set',
      'REDIS_URL or REDIS_HOST must be set',
      'S3_BUCKET is not set',
      'S3_ACCESS_KEY is not set or is the MinIO default',
      'S3_SECRET_KEY is not set or is the MinIO default',
    ]);
    expect(checkBootEnvironment({ ...GOOD_PRODUCTION, REDIS_URL: undefined, REDIS_HOST: 'redis' })).toEqual([]);
  });

  it('launch C-S2 need the storage region (or an endpoint): without both the S3 client would use us-east-1', () => {
    const noRegion = { ...GOOD_PRODUCTION, S3_REGION: undefined, S3_ENDPOINT: undefined };
    expect(checkBootEnvironment(noRegion)).toEqual(['S3_REGION or S3_ENDPOINT must be set']);
    expect(checkBootEnvironment({ ...noRegion, S3_REGION: '  ' })).toEqual(['S3_REGION or S3_ENDPOINT must be set']);
    expect(checkBootEnvironment({ ...noRegion, NODE_ENV: 'staging', APP_ENV: 'staging', BULLMQ_PREFIX: 'sf-staging' })).toEqual([
      'S3_REGION or S3_ENDPOINT must be set',
    ]);
    // AWS names the region; storage outside AWS (MinIO, R2) names its endpoint.
    expect(checkBootEnvironment({ ...noRegion, S3_REGION: 'ap-southeast-1' })).toEqual([]);
    expect(checkBootEnvironment({ ...noRegion, S3_ENDPOINT: 'https://example.r2.cloudflarestorage.com' })).toEqual([]);
    // Development and test still boot without either (local MinIO).
    expect(checkBootEnvironment({ NODE_ENV: 'development' })).toEqual([]);
  });

  it('refuse test switches in production only', () => {
    const risky = {
      AUTH_EXPOSE_OTP: 'true',
      TEST_PHONES: '+923001234567',
      ALLOW_DEMO_SEED: '1',
      SEED_ADMIN_PHONE: '+923000000000',
      PAYMENTS_WEBHOOK_ENABLED: 'true',
    };
    expect(checkBootEnvironment({ ...GOOD_PRODUCTION, ...risky })).toEqual([
      'AUTH_EXPOSE_OTP is not allowed in production',
      'ALLOW_DEMO_SEED is not allowed in production',
      'TEST_PHONES is not allowed in production',
      'SEED_* variables are not allowed in production (SEED_ADMIN_PHONE)',
      'PAYMENTS_WEBHOOK_ENABLED=true is not allowed in production',
    ]);
    expect(checkBootEnvironment({ ...GOOD_PRODUCTION, AUTH_EXPOSE_OTP: 'false' })).toEqual([]);
    expect(
      checkBootEnvironment({ ...GOOD_PRODUCTION, ...risky, APP_ENV: 'staging', BULLMQ_PREFIX: 'sf-staging' }),
    ).toEqual([]);
  });

  it('check the Inc 2 link settings and message provider (required from Inc 2)', () => {
    expect(
      checkBootEnvironment({ ...GOOD_PRODUCTION, PUBLIC_LINK_BASE_URL: 'http://c.smartfleet.pk', CONFIRM_LINK_SECRET: 'short' }),
    ).toEqual(['CONFIRM_LINK_SECRET must be at least 32 characters', 'PUBLIC_LINK_BASE_URL must be an https URL']);
    expect(checkBootEnvironment({ ...GOOD_PRODUCTION, PUBLIC_LINK_BASE_URL: undefined, CONFIRM_LINK_SECRET: undefined })).toEqual([
      'CONFIRM_LINK_SECRET is not set',
      'PUBLIC_LINK_BASE_URL is not set',
    ]);
    expect(checkBootEnvironment({ ...GOOD_PRODUCTION, MESSAGING_PROVIDER: 'eocean' })).toEqual(['MESSAGING_PROVIDER must be one of mock, http']);
    expect(checkBootEnvironment({ ...GOOD_PRODUCTION, MESSAGING_PROVIDER: 'mock' })).toEqual([]);
    // Development and test still boot without them (the link falls back to a development secret).
    expect(checkBootEnvironment({ NODE_ENV: 'development' })).toEqual([]);
  });

  it('b1208 check the SMS company env (contacts §2.9.3): each problem names its variable, never a value', () => {
    const http = {
      ...GOOD_PRODUCTION,
      MESSAGING_PROVIDER: 'http',
      MESSAGING_HTTP_URL: 'https://sms.example.pk/send',
      MESSAGING_SMS_SENDER: 'SmartFleet',
      MESSAGING_HTTP_HEADERS: '{"Authorization":"Bearer secret-api-key-value"}',
      MESSAGING_HTTP_BODY: '{"to":"{{to}}","text":"{{text}}"}',
    };
    expect(checkBootEnvironment(http)).toEqual([]);
    expect(checkBootEnvironment({ ...http, MESSAGING_HTTP_URL: undefined, MESSAGING_SMS_SENDER: undefined })).toEqual([
      'MESSAGING_HTTP_URL is not set',
      'MESSAGING_SMS_SENDER is not set',
    ]);
    expect(checkBootEnvironment({ ...http, MESSAGING_HTTP_URL: 'http://sms.example.pk/send' })).toEqual(['MESSAGING_HTTP_URL must be an https URL']);
    expect(checkBootEnvironment({ ...http, MESSAGING_HTTP_HEADERS: '{not json' })).toEqual(['MESSAGING_HTTP_HEADERS must be a JSON object of text values']);
    expect(checkBootEnvironment({ ...http, MESSAGING_HTTP_HEADERS: '["a"]' })).toEqual(['MESSAGING_HTTP_HEADERS must be a JSON object of text values']);
    expect(checkBootEnvironment({ ...http, MESSAGING_HTTP_BODY: '{"text":"{{text}}"}' })).toEqual(['MESSAGING_HTTP_BODY must contain {{to}} and {{text}}']);
    expect(checkBootEnvironment({ ...http, MESSAGING_SMS_TWO_WAY: 'true' })).toEqual(['MESSAGING_INBOUND_SECRET is required when MESSAGING_SMS_TWO_WAY=true']);
    expect(checkBootEnvironment({ ...http, MESSAGING_SMS_TWO_WAY: 'true', MESSAGING_INBOUND_SECRET: 's'.repeat(32) })).toEqual([]);
    // The inbound secret, when set, is at least 32 characters, with any provider.
    expect(checkBootEnvironment({ ...GOOD_PRODUCTION, MESSAGING_INBOUND_SECRET: 's'.repeat(31) })).toEqual([
      'MESSAGING_INBOUND_SECRET must be at least 32 characters',
    ]);
    // Never a value in the lines.
    const lines = checkBootEnvironment({ ...http, MESSAGING_HTTP_URL: 'http://leaky.example/send', MESSAGING_HTTP_HEADERS: '{"Authorization":1}' }).join(' ');
    expect(lines).not.toContain('leaky');
    expect(lines).not.toContain('Authorization');
  });

  it('refuse an unknown APP_ENV', () => {
    expect(checkBootEnvironment({ NODE_ENV: 'development', APP_ENV: 'prod' })).toEqual([
      'APP_ENV must be one of development, test, staging, training, production',
    ]);
  });

  it('print one line', () => {
    const line = bootRefusalLine(checkBootEnvironment({ NODE_ENV: 'production' }));
    expect(line.startsWith('BOOT_REFUSED: ')).toBe(true);
    expect(line).not.toContain('\n');
    expect(line).toContain('JWT_ACCESS_SECRET is not set');
    expect(line).toContain('CORS_ORIGINS is not set');
    expect(line).toContain('BULLMQ_PREFIX is not set');
    expect(line).toContain('ENCRYPTION_KEY is not set');
    expect(line).toContain('BLIND_INDEX_KEY is not set');
  });

  it('name the deployment from APP_ENV, else NODE_ENV', () => {
    expect(deploymentName({ NODE_ENV: 'production', APP_ENV: 'Training' })).toBe('training');
    expect(deploymentName({ NODE_ENV: 'production' })).toBe('production');
    expect(deploymentName({})).toBe('development');
  });
});
