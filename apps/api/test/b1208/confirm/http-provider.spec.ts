/**
 * MSG-033 (b1208 change 5, contacts §2.9.2): a configurable SMS company. Against a local HTTP server standing in for
 * one: the JSON and form body templates with their escaping, the three number formats, extra headers, the message id
 * path and its fallback, and each failure (401/403 AUTH, 400/404/422 REJECTED, 429/5xx UNAVAILABLE, a hang TIMEOUT,
 * a refused connection UNKNOWN). A failure's detail never holds the URL, the headers or the request body.
 */
import * as http from 'http';
import type { AddressInfo } from 'net';
import { messagingConfig } from '../../../src/config/configuration';
import { formatTo, HttpSmsProvider, renderBody, valueAtPath, type OutboundRequest } from '../../../src/modules/messaging/messaging.interface';

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

let server: http.Server;
let base = '';
const seen: Seen[] = [];
let reply: (req: Seen, res: http.ServerResponse) => void = (_req, res) => res.end('{}');

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (body += chunk));
    req.on('end', () => {
      const one = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body };
      seen.push(one);
      reply(one, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  seen.length = 0;
  reply = (_req, res) => res.end('{}');
});

const TEXT = 'Ahmed Gas: Order AG-0001 delivered. Did you get it? Reply 1 All received, 2 "Partly" & more\nOr tap https://x.pk/c/abc';
function request(overrides: Partial<OutboundRequest> = {}): OutboundRequest {
  return {
    messageId: 'msg-0001',
    channel: 'SMS',
    toE164: '+923001234567',
    templateKey: 'sms.deliveryConfirm.v2',
    locale: 'en',
    params: {},
    text: TEXT,
    ...overrides,
  };
}

function provider(env: Record<string, string>, timeoutMs?: number): HttpSmsProvider {
  return new HttpSmsProvider(
    messagingConfig({ MESSAGING_PROVIDER: 'http', MESSAGING_HTTP_URL: `${base}/send?key=url-secret`, MESSAGING_SMS_SENDER: 'SmartFleet', ...env }),
    timeoutMs ? { timeoutMs } : {},
  );
}

describe('MSG-033 A configurable SMS company sends, times out and fails safely', () => {
  it('MSG-033 the default JSON body escapes every value; the number in intl form; extra headers; the id at its path', async () => {
    reply = (_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: { messageId: 'prov-77' } }));
    };
    const sms = provider({ MESSAGING_HTTP_HEADERS: '{"Authorization":"Bearer api-key-1","X-Account":"acc-9"}', MESSAGING_HTTP_ID_PATH: 'data.messageId' });
    expect({ name: sms.name, delivers: sms.delivers, sms: sms.supports('SMS'), whatsapp: sms.supports('WHATSAPP') }).toEqual({
      name: 'http',
      delivers: true,
      sms: true,
      whatsapp: false,
    });
    expect(await sms.send(request())).toEqual({ kind: 'SENT', providerMessageId: 'prov-77' });
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe('POST');
    expect(seen[0].url).toBe('/send?key=url-secret');
    expect(seen[0].headers['content-type']).toContain('application/json');
    expect(seen[0].headers.authorization).toBe('Bearer api-key-1');
    expect(seen[0].headers['x-account']).toBe('acc-9');
    expect(JSON.parse(seen[0].body)).toEqual({ to: '923001234567', text: TEXT, from: 'SmartFleet', ref: 'msg-0001' });
  });

  it('MSG-033 a form template URL-encodes each value; the e164 and local number formats', async () => {
    const form = provider({ MESSAGING_HTTP_BODY: 'form:to={{to}}&msg={{text}}&sender={{from}}', MESSAGING_HTTP_TO_FORMAT: 'e164' });
    expect(await form.send(request())).toEqual({ kind: 'SENT', providerMessageId: 'msg-0001' });
    expect(seen[0].headers['content-type']).toContain('application/x-www-form-urlencoded');
    const params = new URLSearchParams(seen[0].body);
    expect({ to: params.get('to'), msg: params.get('msg'), sender: params.get('sender') }).toEqual({ to: '+923001234567', msg: TEXT, sender: 'SmartFleet' });
    expect(formatTo('+923001234567', 'local')).toBe('03001234567');
    expect(formatTo('+923001234567', 'intl')).toBe('923001234567');
    expect(renderBody('{"t":"{{text}}"}', { to: '', text: 'a"b\\c\nd', from: '', ref: '' }).body).toBe('{"t":"a\\"b\\\\c\\nd"}');
    expect(valueAtPath({ a: { b: 12 } }, 'a.b')).toBe('12');
    expect(valueAtPath({ a: {} }, 'a.b')).toBeNull();
  });

  it('MSG-033 without an id in the answer (or a non-JSON answer) our message id is kept', async () => {
    reply = (_req, res) => res.end('OK queued');
    expect(await provider({}).send(request({ messageId: 'msg-2' }))).toEqual({ kind: 'SENT', providerMessageId: 'msg-2' });
  });

  it('MSG-033 each refusal maps to its code; the detail is the status and the answer, never the URL, headers or body', async () => {
    const cases: Array<[number, string]> = [
      [401, 'AUTH'],
      [403, 'AUTH'],
      [400, 'REJECTED'],
      [404, 'REJECTED'],
      [422, 'REJECTED'],
      [429, 'UNAVAILABLE'],
      [500, 'UNAVAILABLE'],
      [503, 'UNAVAILABLE'],
    ];
    const sms = provider({ MESSAGING_HTTP_HEADERS: '{"Authorization":"Bearer api-key-1"}' });
    for (const [status, code] of cases) {
      reply = (_req, res) => {
        res.statusCode = status;
        res.end(`refused ${status}`);
      };
      const result = await sms.send(request());
      expect({ status, result }).toEqual({ status, result: { kind: 'FAILED', code, detail: `HTTP ${status}: refused ${status}` } });
      const detail = (result as { detail: string }).detail;
      for (const banned of ['127.0.0.1', 'url-secret', 'api-key-1', 'Ahmed Gas', '923001234567']) expect(detail).not.toContain(banned);
    }
  });

  it('MSG-033 a provider that never answers is TIMEOUT; a refused connection is UNKNOWN, with no URL in the detail', async () => {
    reply = () => undefined; // never answers
    const slow = await provider({}, 300).send(request());
    expect(slow).toEqual({ kind: 'FAILED', code: 'TIMEOUT', detail: 'no answer in 300 ms' });
    const dead = new HttpSmsProvider(messagingConfig({ MESSAGING_PROVIDER: 'http', MESSAGING_HTTP_URL: 'http://127.0.0.1:1/send?key=url-secret', MESSAGING_SMS_SENDER: 'x' }));
    const refused = await dead.send(request());
    expect(refused.kind).toBe('FAILED');
    expect((refused as { code: string }).code).toBe('UNKNOWN');
    expect((refused as { detail: string }).detail).not.toContain('url-secret');
    expect((refused as { detail: string }).detail).not.toContain('127.0.0.1');
  });
});
