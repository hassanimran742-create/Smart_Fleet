/**
 * b1208 (change 5, contacts §2.9.2): a generic SMS company over HTTP, configured entirely by env, so a real
 * provider plugs in without code. It is built and tested now and used only when `MESSAGING_PROVIDER=http`.
 *
 * One POST per message to `MESSAGING_HTTP_URL`, with:
 * - the body `MESSAGING_HTTP_BODY`: a template with `{{to}}`, `{{text}}`, `{{from}}` and `{{ref}}` (our message
 *   id). JSON by default (each value JSON-string-escaped), or form-encoded when the template starts with `form:`
 *   (each value URL-encoded);
 * - `{{to}}` written per `MESSAGING_HTTP_TO_FORMAT`: `intl` 923001234567 (default), `e164` +923001234567,
 *   `local` 03001234567;
 * - extra headers from `MESSAGING_HTTP_HEADERS` (a JSON object, for example an Authorization header).
 *
 * The answer: 2xx → SENT with the provider's id at `MESSAGING_HTTP_ID_PATH` (a dot path into a JSON answer;
 * missing → our message id); 401/403 → FAILED AUTH; 400/404/422 (and any other 4xx) → FAILED REJECTED; 429 and
 * 5xx → FAILED UNAVAILABLE; no answer in time → FAILED TIMEOUT; anything thrown → FAILED UNKNOWN. A failure's
 * detail is the HTTP status and at most 200 characters of the answer: never the URL, the headers or the request
 * body (the message service then strips links and numbers from it before it logs).
 */
import axios, { type AxiosError } from 'axios';
import type { MessagingConfig } from '../../../config/configuration';
import type { MessagingProvider, OutboundRequest, ProviderChannel, SendResult } from '../messaging.contract';

/** How long the SMS company gets to answer (the message service also races its own 15 s limit). */
export const HTTP_SMS_TIMEOUT_MS = 15_000;
/** The longest piece of an answer a failure's detail keeps. */
const MAX_ANSWER = 200;

export interface HttpSmsProviderOptions {
  /** The provider's time to answer; tests shorten it. */
  timeoutMs?: number;
}

/** `{{to}}` as the provider wants it, from an E.164 Pakistani mobile. */
export function formatTo(e164: string, format: MessagingConfig['http']['toFormat']): string {
  const national = e164.replace(/^\+92/, '');
  if (format === 'e164') return e164;
  if (format === 'local') return `0${national}`;
  return e164.replace(/^\+/, '');
}

/** The request body from the template: JSON-escaped values, or URL-encoded ones after a `form:` prefix. */
export function renderBody(template: string, values: Record<'to' | 'text' | 'from' | 'ref', string>): { body: string; form: boolean } {
  const form = template.startsWith('form:');
  const source = form ? template.slice('form:'.length) : template;
  const escape = (value: string) => (form ? encodeURIComponent(value) : JSON.stringify(value).slice(1, -1));
  const body = source.replace(/\{\{(to|text|from|ref)\}\}/g, (_whole, name: keyof typeof values) => escape(values[name]));
  return { body, form };
}

/** The value at a dot path of a parsed JSON answer, as text; null when it isn't there. */
export function valueAtPath(answer: unknown, path: string): string | null {
  let value: unknown = answer;
  for (const part of path.split('.').filter(Boolean)) {
    if (value === null || typeof value !== 'object') return null;
    value = (value as Record<string, unknown>)[part];
  }
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/** A failure's detail: the status and the start of the answer, nothing else. */
function answerDetail(status: number, answer: string): string {
  const text = answer.replace(/\s+/g, ' ').trim().slice(0, MAX_ANSWER);
  return text ? `HTTP ${status}: ${text}` : `HTTP ${status}`;
}

function isTimeout(error: unknown): boolean {
  const code = (error as AxiosError | undefined)?.code;
  return code === 'ECONNABORTED' || code === 'ETIMEDOUT';
}

export class HttpSmsProvider implements MessagingProvider {
  readonly name = 'http';
  readonly delivers = true;
  readonly supportsReplies: boolean;
  private readonly timeoutMs: number;

  constructor(
    private readonly config: Pick<MessagingConfig, 'sender' | 'twoWay' | 'inboundSecret' | 'http'>,
    options: HttpSmsProviderOptions = {},
  ) {
    this.supportsReplies = config.twoWay && config.inboundSecret.length > 0;
    this.timeoutMs = options.timeoutMs ?? HTTP_SMS_TIMEOUT_MS;
  }

  supports(channel: ProviderChannel): boolean {
    return channel === 'SMS';
  }

  async send(req: OutboundRequest): Promise<SendResult> {
    const { body, form } = renderBody(this.config.http.body, {
      to: formatTo(req.toE164, this.config.http.toFormat),
      text: req.text,
      from: this.config.sender,
      ref: req.messageId,
    });
    const headers: Record<string, string> = {
      'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json',
      Accept: 'application/json, text/plain, */*',
      ...this.config.http.headers,
    };
    try {
      const res = await axios.post<string>(this.config.http.url, body, {
        headers,
        timeout: this.timeoutMs,
        responseType: 'text',
        transformResponse: [(data: unknown) => data],
        validateStatus: () => true,
        maxRedirects: 0,
      });
      const answer = typeof res.data === 'string' ? res.data : '';
      const status = res.status;
      if (status >= 200 && status < 300) {
        let parsed: unknown = null;
        try {
          parsed = answer ? JSON.parse(answer) : null;
        } catch {
          parsed = null;
        }
        return { kind: 'SENT', providerMessageId: valueAtPath(parsed, this.config.http.idPath) ?? req.messageId };
      }
      const detail = answerDetail(status, answer);
      if (status === 401 || status === 403) return { kind: 'FAILED', code: 'AUTH', detail };
      if (status === 429 || status >= 500) return { kind: 'FAILED', code: 'UNAVAILABLE', detail };
      if (status >= 400) return { kind: 'FAILED', code: 'REJECTED', detail };
      return { kind: 'FAILED', code: 'UNKNOWN', detail };
    } catch (error) {
      if (isTimeout(error)) return { kind: 'FAILED', code: 'TIMEOUT', detail: `no answer in ${this.timeoutMs} ms` };
      // Never the error's message: axios writes the URL into it.
      const code = (error as AxiosError | undefined)?.code;
      return { kind: 'FAILED', code: 'UNKNOWN', detail: typeof code === 'string' ? code : 'the request failed' };
    }
  }
}
