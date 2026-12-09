import { APP_ENVIRONMENTS, type AppEnvironment } from '@smartfleet/shared-types';

/** CORS_ORIGINS: a comma-separated list of origins ("https://office.example.pk,https://..."). */
export function parseCorsOrigins(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin.length > 0);
}

/**
 * The build that runs (`GET /health` `version`, the log lines): the commit baked into the image
 * (deploy.sh `--build-arg GIT_COMMIT_SHA`), else the one Railway deployed, else the package version,
 * else "dev". deploy.sh waits until `/health` reports the commit it built.
 */
export function deployedVersion(env: Record<string, string | undefined> = process.env): string {
  return env.GIT_COMMIT_SHA || env.RAILWAY_GIT_COMMIT_SHA || env.npm_package_version || 'dev';
}

/**
 * APP_ENV (deploy-level, API_CONTRACT §6): development, test, staging, training or production. It
 * drives `GET /app/config` `environment` and the training banner. Without it, NODE_ENV decides.
 */
export function appEnvironment(env: Record<string, string | undefined> = process.env): AppEnvironment {
  const raw = (env.APP_ENV ?? '').trim().toLowerCase();
  if ((APP_ENVIRONMENTS as readonly string[]).includes(raw)) return raw as AppEnvironment;
  const node = (env.NODE_ENV ?? '').trim().toLowerCase();
  if (node === 'production' || node === 'staging' || node === 'test') return node;
  return 'development';
}

/** b1208 (contacts §2.9.2): how the `http` SMS provider writes the number in `{{to}}`. */
export type MessagingHttpToFormat = 'intl' | 'e164' | 'local';

/** b1208: the default body of the `http` SMS provider (JSON; each value JSON-escaped). */
export const DEFAULT_MESSAGING_HTTP_BODY = '{"to":"{{to}}","text":"{{text}}","from":"{{from}}","ref":"{{ref}}"}';

/** b1208 (contacts §2.9.3): the messaging env, read in one place. Secrets live only here and in env. */
export interface MessagingConfig {
  /** `MESSAGING_PROVIDER`: mock (default) or http. */
  provider: string;
  /** `MESSAGING_SMS_SENDER`: the sender id or number (`{{from}}`). */
  sender: string;
  /** `MESSAGING_SMS_TWO_WAY=true`: the sender number takes replies. */
  twoWay: boolean;
  /** `MESSAGING_INBOUND_SECRET`: the inbound webhook's shared secret; empty = the webhook answers 404. */
  inboundSecret: string;
  http: {
    /** `MESSAGING_HTTP_URL`: the provider's send endpoint (https). */
    url: string;
    /** `MESSAGING_HTTP_HEADERS`: a JSON object of extra request headers. */
    headers: Record<string, string>;
    /** `MESSAGING_HTTP_BODY`: the body template with `{{to}}`, `{{text}}`, `{{from}}`, `{{ref}}` (`form:` prefix = form-encoded). */
    body: string;
    /** `MESSAGING_HTTP_TO_FORMAT`: intl 923001234567 (default), e164 +923001234567, local 03001234567. */
    toFormat: MessagingHttpToFormat;
    /** `MESSAGING_HTTP_ID_PATH`: the dot path of the provider's message id in its JSON answer (default `id`). */
    idPath: string;
  };
}

/**
 * The messaging env as the services read it (at call time, so a test can set it), and as the config factory
 * exposes it under `messaging`. An unreadable `MESSAGING_HTTP_HEADERS` reads as no headers (the boot guards refuse
 * it in production and staging).
 */
export function messagingConfig(env: Record<string, string | undefined> = process.env): MessagingConfig {
  let headers: Record<string, string> = {};
  try {
    const parsed: unknown = env.MESSAGING_HTTP_HEADERS ? JSON.parse(env.MESSAGING_HTTP_HEADERS) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      headers = Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter(([, value]) => typeof value === 'string')) as Record<string, string>;
    }
  } catch {
    headers = {};
  }
  const toFormat = (env.MESSAGING_HTTP_TO_FORMAT ?? '').trim().toLowerCase();
  return {
    provider: (env.MESSAGING_PROVIDER ?? '').trim() || 'mock',
    sender: (env.MESSAGING_SMS_SENDER ?? '').trim(),
    twoWay: (env.MESSAGING_SMS_TWO_WAY ?? '').trim().toLowerCase() === 'true',
    inboundSecret: (env.MESSAGING_INBOUND_SECRET ?? '').trim(),
    http: {
      url: (env.MESSAGING_HTTP_URL ?? '').trim(),
      headers,
      body: env.MESSAGING_HTTP_BODY && env.MESSAGING_HTTP_BODY.trim() !== '' ? env.MESSAGING_HTTP_BODY : DEFAULT_MESSAGING_HTTP_BODY,
      toFormat: toFormat === 'e164' || toFormat === 'local' ? toFormat : 'intl',
      idPath: (env.MESSAGING_HTTP_ID_PATH ?? '').trim() || 'id',
    },
  };
}

export default () => ({
  api: {
    port: Number(process.env.API_PORT ?? process.env.PORT ?? 3000),
  },
  /** b1208 (contacts §2.9.3): the confirmation texts' provider and the inbound webhook. */
  messaging: messagingConfig(),
  app: {
    environment: appEnvironment(),
    /** Where an out-of-date phone gets the new app (`GET /app/config` `links.updateUrl`). */
    updateUrl: process.env.APP_UPDATE_URL || null,
  },
  cors: {
    origins: parseCorsOrigins(process.env.CORS_ORIGINS),
  },
  db: {
    url: process.env.DATABASE_URL,
  },
  redis: {
    // Either REDIS_URL (rediss://user:pass@host:port) or REDIS_HOST/PORT.
    url: process.env.REDIS_URL,
    host: process.env.REDIS_HOST ?? 'localhost',
    port: Number(process.env.REDIS_PORT ?? 6379),
    /** Namespaces our own Redis keys (rate limits). Staging and production share one Redis today. */
    keyPrefix: process.env.BULLMQ_PREFIX || 'bull',
  },
  bullmq: {
    // BullMQ's own default is 'bull'; the boot guards require an environment-specific prefix in
    // production and staging (API_CONTRACT §3.7).
    prefix: process.env.BULLMQ_PREFIX || 'bull',
  },
  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET ?? 'change_me_access',
    refreshSecret: process.env.JWT_REFRESH_SECRET ?? 'change_me_refresh',
    // Access tokens last 12 hours (a full work day) and refresh tokens 30 days (API_CONTRACT §7.1).
    // The website's 30-minute idle sign-out runs in the browser only; on the server a session ends
    // only by expiry, a token-version bump or a locked role.
    accessTtl: Number(process.env.JWT_ACCESS_TTL ?? 12 * 60 * 60),
    refreshTtl: Number(process.env.JWT_REFRESH_TTL ?? 30 * 24 * 60 * 60),
  },
  encryption: {
    key: process.env.ENCRYPTION_KEY ?? '',
    keyOld: process.env.ENCRYPTION_KEY_OLD ?? '',
    blindIndexKey: process.env.BLIND_INDEX_KEY ?? '',
  },
  sms: {
    provider: process.env.SMS_PROVIDER ?? 'mock',
    from: process.env.SMS_FROM ?? 'SmartFleet',
    apiKey: process.env.SMS_API_KEY ?? '',
    eocean: {
      username: process.env.EOCEAN_USERNAME ?? '',
      password: process.env.EOCEAN_PASSWORD ?? '',
      // `|| undefined`, not `?? ''`: an empty value must let the provider's own default URL apply.
      baseUrl: process.env.EOCEAN_BASE_URL || undefined,
    },
  },
  routing: {
    provider: process.env.ROUTING_PROVIDER ?? 'google',
    googleKey: process.env.GOOGLE_MAPS_API_KEY ?? '',
    osrmUrl: process.env.OSRM_BASE_URL ?? 'http://localhost:5000',
  },
  s3: {
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION,
    accessKey: process.env.S3_ACCESS_KEY,
    secretKey: process.env.S3_SECRET_KEY,
    bucket: process.env.S3_BUCKET,
  },
  payments: {
    jazzcash: {
      merchantId: process.env.JAZZCASH_MERCHANT_ID ?? '',
      password: process.env.JAZZCASH_PASSWORD ?? '',
      integritySalt: process.env.JAZZCASH_INTEGRITY_SALT ?? '',
      returnUrl: process.env.JAZZCASH_RETURN_URL ?? '',
    },
    easypaisa: {
      storeId: process.env.EASYPAISA_STORE_ID ?? '',
      hashKey: process.env.EASYPAISA_HASH_KEY ?? '',
      returnUrl: process.env.EASYPAISA_RETURN_URL ?? '',
    },
  },
  push: {
    expoAccessToken: process.env.EXPO_ACCESS_TOKEN ?? '',
  },
  observability: {
    sentryDsn: process.env.SENTRY_DSN ?? '',
    betterStackToken: process.env.BETTER_STACK_TOKEN ?? '',
    betterStackHost: process.env.BETTER_STACK_HOST ?? '',
  },
});
