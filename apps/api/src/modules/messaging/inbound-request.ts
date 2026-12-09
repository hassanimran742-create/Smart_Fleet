/**
 * b1208 (change 5, contacts §2.10.2–§2.10.3): reading an SMS company's inbound webhook, whatever its shape.
 *
 * - `readInboundSms(body)` takes the first present field of each alias list (case-sensitive keys, as providers send
 *   them), trims the strings and cuts them: the message id to 200, the sender to 32 and the text to 320 code points
 *   (a lone surrogate becomes U+FFFD). Null when no id, sender or text can be read. A provider whose shape differs
 *   implements `MessagingProvider.parseInbound` instead.
 * - `inboundSecretMatches(headers, secret)` accepts the shared secret in `Authorization: Bearer <secret>`,
 *   `Authorization: Basic base64(<anything>:<secret>)` (providers that only put credentials in the callback URL) or
 *   `X-Webhook-Secret: <secret>`, compared in constant time on sha256 digests.
 *
 * Nothing here logs: a sender's number, a text or a secret never reaches a log line.
 */
import { createHash, timingSafeEqual } from 'crypto';
import { toWellFormedText } from '@smartfleet/shared-validation';
import type { InboundSms } from './messaging.contract';

/** The aliases of each field, in the order they are tried. */
export const INBOUND_ID_KEYS = ['id', 'messageId', 'message_id', 'MessageSid', 'SmsSid', 'smsId', 'uuid'] as const;
export const INBOUND_FROM_KEYS = ['from', 'From', 'msisdn', 'sender', 'mobile', 'phone'] as const;
export const INBOUND_TEXT_KEYS = ['text', 'Text', 'body', 'Body', 'message', 'msg', 'content'] as const;
export const INBOUND_TIME_KEYS = ['receivedAt', 'timestamp', 'date'] as const;

/** The most fields an inbound body may have (the form parser's `parameterLimit`; JSON is counted here). */
export const INBOUND_MAX_FIELDS = 20;
/** The cuts, in code points (the database columns' sizes). */
export const INBOUND_ID_MAX = 200;
export const INBOUND_FROM_MAX = 32;
export const INBOUND_TEXT_MAX = 320;
/** A provider time more than this far in the future is ignored (the server's own time is used). */
const FUTURE_SLACK_MS = 5 * 60_000;

/** The first `max` code points of `value`, well-formed. */
export function cutText(value: string, max: number): string {
  return Array.from(toWellFormedText(value)).slice(0, max).join('');
}

function fieldOf(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return null;
}

/** A provider's time: ISO-8601, or epoch seconds or milliseconds; null when unreadable or too far ahead. */
export function inboundTime(raw: string | null, now: Date = new Date()): Date | null {
  if (raw === null) return null;
  let at: Date | null = null;
  if (/^\d{9,13}$/.test(raw)) {
    const n = Number(raw);
    at = new Date(raw.length <= 10 ? n * 1000 : n);
  } else if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    at = new Date(raw);
  }
  if (!at || Number.isNaN(at.getTime())) return null;
  if (at.getTime() > now.getTime() + FUTURE_SLACK_MS) return null;
  return at;
}

/** The number of top-level fields of a body (a JSON object or a parsed form). */
export function inboundFieldCount(body: unknown): number {
  return body !== null && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body as object).length : 0;
}

/** The generic reader of an inbound text: null when no message id, sender or text can be read. */
export function readInboundSms(body: unknown, now: Date = new Date()): InboundSms | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const id = fieldOf(record, INBOUND_ID_KEYS);
  const from = fieldOf(record, INBOUND_FROM_KEYS);
  const text = fieldOf(record, INBOUND_TEXT_KEYS);
  if (!id || !from || !text) return null;
  return {
    providerMessageId: cutText(id, INBOUND_ID_MAX),
    from: cutText(from, INBOUND_FROM_MAX),
    text: cutText(text, INBOUND_TEXT_MAX),
    receivedAt: inboundTime(fieldOf(record, INBOUND_TIME_KEYS), now),
  };
}

type Headers = Record<string, string | string[] | undefined>;

function header(headers: Headers, name: string): string | null {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    const one = Array.isArray(value) ? value[0] : value;
    return typeof one === 'string' ? one : null;
  }
  return null;
}

/** Every secret the request offers: the Bearer token, the Basic password and `X-Webhook-Secret`. */
export function offeredSecrets(headers: Headers): string[] {
  const out: string[] = [];
  const auth = header(headers, 'authorization')?.trim() ?? '';
  const bearer = /^Bearer\s+(.+)$/i.exec(auth);
  if (bearer) out.push(bearer[1].trim());
  const basic = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(auth);
  if (basic) {
    const decoded = Buffer.from(basic[1], 'base64').toString('utf8');
    const colon = decoded.indexOf(':');
    if (colon >= 0) out.push(decoded.slice(colon + 1));
  }
  const custom = header(headers, 'x-webhook-secret');
  if (custom !== null && custom.trim() !== '') out.push(custom.trim());
  return out;
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** True when one of the offered secrets equals `secret` (constant time on sha256 digests). An empty secret never matches. */
export function inboundSecretMatches(headers: Headers, secret: string): boolean {
  if (!secret) return false;
  const want = digest(secret);
  let ok = false;
  for (const offered of offeredSecrets(headers)) {
    // Every candidate is compared, so the time doesn't tell which header was right.
    if (timingSafeEqual(digest(offered), want)) ok = true;
  }
  return ok;
}
