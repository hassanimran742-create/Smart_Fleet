/**
 * MSG-026 (unit part; b1208 change 5, contacts §2.10.2–§2.10.3): reading an SMS company's inbound webhook,
 * whatever its shape, and checking its shared secret.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  cutText,
  inboundFieldCount,
  inboundSecretMatches,
  inboundTime,
  offeredSecrets,
  readInboundSms,
} from '../../../src/modules/messaging/messaging.interface';

const NOW = new Date('2026-12-09T10:00:00.000Z');
const SECRET = 's'.repeat(40);

describe('MSG-026 The reply webhook: reading any provider\'s message, and its secret', () => {
  it('MSG-026 reads the JSON and form shapes of common providers through the field aliases', () => {
    // A JSON provider with plain names.
    expect(readInboundSms({ id: 'm-1', from: '+923001234567', text: '1', receivedAt: '2026-12-09T09:59:00Z' }, NOW)).toEqual({
      providerMessageId: 'm-1',
      from: '+923001234567',
      text: '1',
      receivedAt: new Date('2026-12-09T09:59:00Z'),
    });
    // A Twilio-style form post (strings, capitalised keys).
    expect(readInboundSms({ MessageSid: 'SM123', From: '+923001234567', Body: ' 3 nothing came ', To: '+15550000' }, NOW)).toEqual({
      providerMessageId: 'SM123',
      from: '+923001234567',
      text: '3 nothing came',
      receivedAt: null,
    });
    // An aggregator with msisdn/message and epoch seconds, and a numeric id.
    expect(readInboundSms({ message_id: 98765, msisdn: '923001234567', message: '2', timestamp: String(Math.floor(NOW.getTime() / 1000) - 60) }, NOW)).toEqual({
      providerMessageId: '98765',
      from: '923001234567',
      text: '2',
      receivedAt: new Date(NOW.getTime() - 60_000),
    });
    // The first present alias wins; empty values are skipped.
    expect(readInboundSms({ id: '', messageId: 'm-2', sender: '03001234567', content: 'ok' }, NOW)?.providerMessageId).toBe('m-2');
  });

  it('MSG-026 a body without an id, a sender or a text reads as nothing (the route answers 400)', () => {
    expect(readInboundSms({ from: '+923001234567', text: '1' }, NOW)).toBeNull();
    expect(readInboundSms({ id: 'm', text: '1' }, NOW)).toBeNull();
    expect(readInboundSms({ id: 'm', from: '+923001234567' }, NOW)).toBeNull();
    expect(readInboundSms({ id: 'm', from: '+923001234567', text: '   ' }, NOW)).toBeNull();
    expect(readInboundSms(null, NOW)).toBeNull();
    expect(readInboundSms('id=m&from=x&text=1', NOW)).toBeNull();
    expect(readInboundSms([{ id: 'm' }], NOW)).toBeNull();
  });

  it('MSG-026 the provider\'s time: ISO or epoch seconds or milliseconds; unreadable or more than 5 minutes ahead is ignored', () => {
    expect(inboundTime('2026-12-09T09:00:00Z', NOW)).toEqual(new Date('2026-12-09T09:00:00Z'));
    expect(inboundTime(String(NOW.getTime() - 1_000), NOW)).toEqual(new Date(NOW.getTime() - 1_000));
    expect(inboundTime(String(NOW.getTime() / 1000 + 240), NOW)).toEqual(new Date(NOW.getTime() + 240_000));
    expect(inboundTime(String(NOW.getTime() / 1000 + 600), NOW)).toBeNull();
    expect(inboundTime('yesterday', NOW)).toBeNull();
    expect(inboundTime('2026-13-45T99:00:00Z', NOW)).toBeNull();
    expect(inboundTime(null, NOW)).toBeNull();
  });

  it('MSG-026 cuts the id to 200, the sender to 32 and the text to 320 code points; a lone surrogate becomes U+FFFD', () => {
    const read = readInboundSms({ id: 'i'.repeat(250), from: `+92${'3'.repeat(60)}`, text: `${'\u{1F600}'.repeat(400)}` }, NOW)!;
    expect(read.providerMessageId).toHaveLength(200);
    expect(read.from).toHaveLength(32);
    expect(Array.from(read.text)).toHaveLength(320);
    expect(cutText('ab\ud83d', 10)).toBe('ab�');
    expect(inboundFieldCount({ a: 1, b: 2 })).toBe(2);
    expect(inboundFieldCount('x')).toBe(0);
  });

  it('MSG-026 the secret: Bearer, Basic (the password part) or X-Webhook-Secret; a wrong or missing one never passes', () => {
    const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
    expect(inboundSecretMatches({ authorization: `Bearer ${SECRET}` }, SECRET)).toBe(true);
    expect(inboundSecretMatches({ Authorization: basic('provider', SECRET) }, SECRET)).toBe(true);
    expect(inboundSecretMatches({ 'x-webhook-secret': SECRET }, SECRET)).toBe(true);
    expect(inboundSecretMatches({ 'X-Webhook-Secret': [SECRET] }, SECRET)).toBe(true);
    expect(inboundSecretMatches({ authorization: `Bearer ${SECRET}x` }, SECRET)).toBe(false);
    expect(inboundSecretMatches({ authorization: basic(SECRET, 'wrong') }, SECRET)).toBe(false);
    expect(inboundSecretMatches({ 'x-webhook-secret': SECRET.slice(1) }, SECRET)).toBe(false);
    expect(inboundSecretMatches({}, SECRET)).toBe(false);
    // Unset on the server: nothing matches (the route answers 404 before this).
    expect(inboundSecretMatches({ 'x-webhook-secret': '' }, '')).toBe(false);
    expect(offeredSecrets({ authorization: `Bearer a`, 'x-webhook-secret': 'b' })).toEqual(['a', 'b']);
  });

  it('MSG-026 the comparison is constant-time on sha256 digests (timingSafeEqual), and nothing is logged', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../../src/modules/messaging/inbound-request.ts'), 'utf8');
    expect(source).toContain('timingSafeEqual(digest(offered), want)');
    expect(source).not.toMatch(/Logger|console\./);
  });
});
