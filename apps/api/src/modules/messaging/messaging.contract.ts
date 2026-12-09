/**
 * Messaging [Inc 2] (docs/pilot/CUSTOMER_PAGE.md §8, API_CONTRACT §5.9, ADR-20): the provider interface
 * every SMS or WhatsApp sender implements, the `MessagingService` contract, the mock provider and the
 * provider choice. The module itself (and the real service) live in messaging.interface.ts and
 * messaging.service.ts; this file imports neither, so the service can extend these classes without an
 * import cycle.
 *
 * Rules every implementation keeps:
 * - The provider is picked by env `MESSAGING_PROVIDER` (`mock` for the pilot, or the generic `http` SMS
 *   provider configured entirely by env, b1208); an unknown name refuses to boot. Nothing outside this
 *   module knows which provider is live.
 * - Test mode (`messaging.testMode`, default on) is checked before the provider: only numbers on
 *   `messaging.allowlist` are sent; everyone else is SKIPPED with `NOT_A_TEST_PHONE`.
 * - A provider is never called inside a transaction: the QUEUED row is written in the transaction that
 *   delivered the order (or made a new link, or the send), and the send runs after commit (API_CONTRACT §4.5).
 * - The link token never reaches a log or the database: rows keep `bodyRedacted` (`[link]`), and the
 *   mock logs only the masked number, the template and the length.
 * - No money, ever.
 */
import { Injectable, Logger } from '@nestjs/common';
import type { Prisma, UserRole } from '@prisma/client';
import type { MessageChannel, MessageFailCode, MessageSkipReason, MessageStatus } from '@smartfleet/shared-types';
import { maskPhone } from '@smartfleet/shared-utils';
import { AppError } from '../../common/errors/app-error';

/** The channels a provider sends on. `SHARE_LINK` rows are written by the apps' shares, never sent. */
export type ProviderChannel = Exclude<MessageChannel, 'SHARE_LINK'>;

/**
 * The one-segment template (CUSTOMER_PAGE §9): `{shop}: Order {orderNo} delivered. Did you get it? Tap {link} Help: {phone}`.
 * Every WhatsApp and app share carries it, and texts while replies are off.
 */
export const DELIVERY_CONFIRM_TEMPLATE = 'sms.deliveryConfirm.v1';
/**
 * b1208 (change 5): the two-segment template with the numbered-reply line, for texts the server sends while
 * replies are offered (`confirmation.smsReplies.enabled` and a provider that takes replies). A short delivery
 * uses its short form, with `params.given`/`params.ordered` (sms-text.ts).
 */
export const DELIVERY_CONFIRM_TEMPLATE_V2 = 'sms.deliveryConfirm.v2';
export type MessageTemplateKey = typeof DELIVERY_CONFIRM_TEMPLATE | typeof DELIVERY_CONFIRM_TEMPLATE_V2;

/** One message for a provider (CUSTOMER_PAGE §8). */
export interface OutboundRequest {
  /** `outbound_messages.id`: the provider's idempotency key. */
  messageId: string;
  channel: ProviderChannel;
  /** E.164, for example +923001234567. */
  toE164: string;
  templateKey: MessageTemplateKey;
  locale: 'en';
  /** shop, orderNo, link, phone (and given, ordered for a short delivery's v2 text). */
  params: Record<string, string>;
  /** Rendered and GSM-7 checked; WhatsApp adapters use `templateKey` and `params` instead. */
  text: string;
}

/** What a provider (or test mode in front of it) answers. */
export type SendResult =
  | { kind: 'SENT'; providerMessageId: string }
  | { kind: 'SKIPPED'; reason: MessageSkipReason }
  | { kind: 'FAILED'; code: MessageFailCode; detail?: string };

/** b1208 (change 5): one incoming text as a provider's webhook delivers it, read into plain fields. */
export interface InboundSms {
  /** The provider's own id of the message (the replay key with the provider's name). */
  providerMessageId: string;
  /** The sender as the provider wrote it (normalised later; kept raw as `from_raw`). */
  from: string;
  /** The text as the customer typed it (cut to 320 code points). */
  text: string;
  /** The provider's receive time, when it sent a readable one. */
  receivedAt: Date | null;
}

/** An SMS or WhatsApp sender: mock now, a configurable SMS company (`http`), WhatsApp after Meta agrees (ADR-20). */
export interface MessagingProvider {
  /** mock | http | (later) whatsapp-cloud. Stored as `outbound_messages.provider`. */
  readonly name: string;
  /**
   * b1208 (U-22): true when a text it accepts really reaches the phone. The mock sends nothing (false); the
   * `http` provider delivers. With test mode on, only allowlisted numbers are reached.
   */
  readonly delivers: boolean;
  /** b1208 (U-22): true when a text it sends can be answered by a text that comes back through the inbound webhook. */
  readonly supportsReplies: boolean;
  supports(channel: ProviderChannel): boolean;
  send(req: OutboundRequest): Promise<SendResult>;
  /** b1208: reads a provider's own inbound body; the generic reader (inbound-request.ts) is used otherwise. */
  parseInbound?(req: { headers: Record<string, string | string[] | undefined>; body: unknown }): InboundSms | null;
}

/** The DI token of the live {@link MessagingProvider}, chosen from env `MESSAGING_PROVIDER`. */
export const MESSAGING_PROVIDER = Symbol('MESSAGING_PROVIDER');

/** The provider names this build knows: the mock, and (b1208) the generic HTTP SMS provider configured by env. */
export const MESSAGING_PROVIDER_NAMES = ['mock', 'http'] as const;
export type MessagingProviderName = (typeof MESSAGING_PROVIDER_NAMES)[number];

/**
 * One `outbound_messages` row (DATA_MODEL §4.3). An SMS is written QUEUED in the transaction that asked for it and
 * sent after commit; a share or a WhatsApp send is written SENT with the provider `share-whatsapp`, `share-sms`,
 * `share-sheet` or `share-copy` and the user who sent it.
 */
export interface OutboundMessageRecord {
  channel: MessageChannel;
  /** mock | http | share-whatsapp | share-sms | share-sheet | share-copy */
  provider: string;
  toPhoneE164: string | null;
  templateKey: MessageTemplateKey;
  locale?: 'en';
  /** The text with the link token replaced by `[link]`; at most 320 characters. */
  bodyRedacted: string;
  /** QUEUED for an SMS still to send; SENT for a share. */
  status: Extract<MessageStatus, 'QUEUED' | 'SENT'>;
  /** `confirm:<orderId>:v<n>:sms` | `share:<orderId>:<Idempotency-Key, or a new uuid>` | b1208 `send:<orderId>:<Idempotency-Key>`. */
  idempotencyKey: string;
  confirmationId: string | null;
  /** The link version the message carried. */
  tokenVersion: number | null;
  orderId: string | null;
  distributorId: string | null;
  createdByUserId: string | null;
  /** b1208: the sender's role (DRIVER, SUPER_ADMIN; DISTRIBUTOR for old shop shares); null or absent = the system. */
  sentByRole?: UserRole | null;
  /** b1208: the `confirmation_recipients` row the send went to; null or absent for an unaddressed (primary) link. */
  recipientId?: string | null;
}

/**
 * The message log and the sends (API_CONTRACT §5.9: `MessagingProvider.send(m)` returns SENT, SKIPPED
 * or FAILED; `MessagingService.record(...)` writes `outbound_messages`). Inject it by this class.
 */
export abstract class MessagingService {
  /**
   * Writes one `outbound_messages` row in the caller's transaction. A row with the same
   * `idempotencyKey` (`outbound_messages_idempotency_key_key`) is returned as it is, with
   * `replayed: true`, and nothing is written.
   */
  abstract record(tx: Prisma.TransactionClient, row: OutboundMessageRecord): Promise<{ id: string; replayed: boolean }>;

  /**
   * After commit: sends one QUEUED row (test mode first, then the provider, with 15 seconds to answer)
   * and updates it to SENT, SKIPPED or FAILED with `sent_at` and `error_code`. No answer is FAILED
   * `TIMEOUT`, a thrown error FAILED `UNKNOWN` (its detail only in the log). Never throws, never retries.
   */
  abstract sendQueued(messageId: string, request: Omit<OutboundRequest, 'messageId'>): Promise<SendResult>;

  /**
   * b1208 (U-22 `smsOk`): true when a text to this E.164 number can go out now, so the apps show "Text message":
   * the provider sends SMS and either it delivers (and test mode is off, or the number is on the allowlist), or a
   * simulation is allowed (the mock provider on a server that isn't production).
   */
  abstract smsAvailable(toE164: string): Promise<boolean>;
}

/**
 * The Inc 2 default provider: sends nothing and answers SKIPPED `MOCK_PROVIDER`. It logs only the
 * masked number, the template and the length, never the text or the link (the old mock SMS logs the
 * whole body, so links must never go through it). b1208: it takes replies (the office's "Test text reply…"
 * plays them through the same pipeline on test servers).
 */
@Injectable()
export class MockMessagingProvider implements MessagingProvider {
  readonly name = 'mock';
  readonly delivers = false;
  readonly supportsReplies = true;
  private readonly logger = new Logger('MockMessagingProvider');

  supports(channel: ProviderChannel): boolean {
    return channel === 'SMS' || channel === 'WHATSAPP';
  }

  async send(req: OutboundRequest): Promise<SendResult> {
    this.logger.log(JSON.stringify({ to: maskPhone(req.toE164), templateKey: req.templateKey, chars: req.text.length }));
    return { kind: 'SKIPPED', reason: 'MOCK_PROVIDER' };
  }
}

/**
 * The no-op stand-in the database lane shipped before this lane: writes no row and sends nothing.
 * `record` answers INTERNAL_ERROR `{ reason: 'NOT_IMPLEMENTED' }` and `sendQueued` answers SKIPPED
 * `MOCK_PROVIDER` without calling a provider. The module no longer registers it (it provides
 * `MessagingServiceImpl`); it stays for unit tests that need a silent MessagingService.
 */
@Injectable()
export class NoopMessagingService extends MessagingService {
  async record(_tx: Prisma.TransactionClient, _row: OutboundMessageRecord): Promise<{ id: string; replayed: boolean }> {
    throw new AppError('INTERNAL_ERROR', { reason: 'NOT_IMPLEMENTED' });
  }

  async sendQueued(_messageId: string, _request: Omit<OutboundRequest, 'messageId'>): Promise<SendResult> {
    return { kind: 'SKIPPED', reason: 'MOCK_PROVIDER' };
  }

  async smsAvailable(_toE164: string): Promise<boolean> {
    return false;
  }
}

/**
 * Picks the provider from env `MESSAGING_PROVIDER` (default `mock`); an unknown name refuses to boot. `http` is
 * built only when asked for (its env is checked by the boot guards; `providers.http` makes it).
 */
export function chooseMessagingProvider(
  name: string | undefined,
  providers: { mock: MockMessagingProvider; http?: () => MessagingProvider },
): MessagingProvider {
  const wanted = (name ?? '').trim() || 'mock';
  if (wanted === 'mock') return providers.mock;
  if (wanted === 'http' && providers.http) return providers.http();
  throw new Error(`MESSAGING_PROVIDER "${wanted}" is not a known provider (known: ${MESSAGING_PROVIDER_NAMES.join(', ')})`);
}

/**
 * The boot-guard line for env `MESSAGING_PROVIDER` (API_CONTRACT §3.7, CNF-030): null when it is unset
 * or a known name, else a one-line reason naming the variable (never other env values). main.ts's
 * guards can push it with the others, so an unknown provider stops the API before Nest starts.
 */
export function messagingProviderProblem(env: Record<string, string | undefined> = process.env): string | null {
  const wanted = (env.MESSAGING_PROVIDER ?? '').trim();
  if (wanted === '' || (MESSAGING_PROVIDER_NAMES as readonly string[]).includes(wanted)) return null;
  return `MESSAGING_PROVIDER must be one of ${MESSAGING_PROVIDER_NAMES.join(', ')}`;
}

/** The shortest `MESSAGING_INBOUND_SECRET` the webhook takes (contacts §2.9.3). */
export const MESSAGING_INBOUND_SECRET_MIN_LENGTH = 32;

/**
 * b1208 (contacts §2.9.3, CNF-030): the boot-guard lines for the messaging env in production and staging, each
 * naming its variable and never a value. `MESSAGING_PROVIDER` must be known; with `http`, `MESSAGING_HTTP_URL`
 * must be set and https, `MESSAGING_SMS_SENDER` set, `MESSAGING_HTTP_HEADERS` (if set) a JSON object and
 * `MESSAGING_HTTP_BODY` (if set) must hold `{{to}}` and `{{text}}`; `MESSAGING_INBOUND_SECRET`, when set, must be
 * at least 32 characters, and a two-way `http` provider needs it.
 */
export function messagingEnvProblems(env: Record<string, string | undefined> = process.env): string[] {
  const problems: string[] = [];
  const provider = messagingProviderProblem(env);
  if (provider) problems.push(provider);
  const set = (value: string | undefined): value is string => value !== undefined && value.trim() !== '';
  const name = (env.MESSAGING_PROVIDER ?? '').trim();
  const secret = env.MESSAGING_INBOUND_SECRET;
  if (set(secret) && secret.trim().length < MESSAGING_INBOUND_SECRET_MIN_LENGTH) {
    problems.push(`MESSAGING_INBOUND_SECRET must be at least ${MESSAGING_INBOUND_SECRET_MIN_LENGTH} characters`);
  }
  if (name !== 'http') return problems;
  const url = (env.MESSAGING_HTTP_URL ?? '').trim();
  if (url === '') problems.push('MESSAGING_HTTP_URL is not set');
  else if (!/^https:\/\/[^\s/?#]+/i.test(url)) problems.push('MESSAGING_HTTP_URL must be an https URL');
  if (!set(env.MESSAGING_SMS_SENDER)) problems.push('MESSAGING_SMS_SENDER is not set');
  if (set(env.MESSAGING_HTTP_HEADERS)) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(env.MESSAGING_HTTP_HEADERS);
    } catch {
      parsed = null;
    }
    const ok =
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Object.values(parsed as Record<string, unknown>).every((value) => typeof value === 'string');
    if (!ok) problems.push('MESSAGING_HTTP_HEADERS must be a JSON object of text values');
  }
  if (set(env.MESSAGING_HTTP_BODY) && !(env.MESSAGING_HTTP_BODY.includes('{{to}}') && env.MESSAGING_HTTP_BODY.includes('{{text}}'))) {
    problems.push('MESSAGING_HTTP_BODY must contain {{to}} and {{text}}');
  }
  if ((env.MESSAGING_SMS_TWO_WAY ?? '').trim().toLowerCase() === 'true' && !set(secret)) {
    problems.push('MESSAGING_INBOUND_SECRET is required when MESSAGING_SMS_TWO_WAY=true');
  }
  return problems;
}
