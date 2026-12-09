/**
 * MSG-024 (b1208 change 5, contacts §2.9.1, BUILD_SPEC §4.3 S2): the text with numbered replies, template
 * `sms.deliveryConfirm.v2`: the owner's exact words, GSM-7 only, at most two segments (306); a short delivery names
 * the count ("2 of 3 cylinders delivered. Did you get them?"); v1 (WhatsApp, and texts with replies off) unchanged.
 */
import type { ConfirmationSnapshot } from '@smartfleet/shared-types';
import { shareMessage, smsMessage } from '../../../src/modules/confirmation/confirm-message';
import { CONFIRM_PAGE_EN } from '../../../src/modules/confirmation/page/messages.en';
import { isGsm7Basic, renderSms, SMS_MAX_LENGTH_TWO_PART, SMS_REPLY_LINE } from '../../../src/modules/messaging/messaging.interface';

const TOKEN = '3h7k9m2q4r6t8v0w1x5y7z9a2b';
const LINK = `https://smartfleetpk.com/c/${TOKEN}`;
const host = (length: number) => `https://${'h'.repeat(length - 4)}.com/c/`;
/** A link of exactly `length` characters (host(n) is n + 11 long, the token 26). */
const linkOf = (length: number) => `${host(length - 37)}${TOKEN}`;
const SHOP20 = 'ABCDEFGHIJKLMNOPQRST';

/** Nothing follows the link but " Help: …" or the end. */
function linkIsLast(text: string, link: string): boolean {
  const at = text.indexOf(link);
  if (at < 0) return false;
  const rest = text.slice(at + link.length);
  return rest === '' || /^ Help: \d+$/.test(rest);
}

function snapshot(delivered: ConfirmationSnapshot['delivered']): ConfirmationSnapshot {
  return {
    v: 1,
    shop: { name: 'Ahmed Gas', phoneE164: '+923211234567' },
    orderNo: 'AG-0001',
    deliveredAt: '2026-12-08T10:00:00.000Z',
    delivered,
    takenBack: [],
  };
}

describe('MSG-024 The text with numbered replies: exact words, GSM-7, at most two segments', () => {
  it('MSG-024 the reply line is the page\'s own answer labels, in the owner\'s words', () => {
    expect(SMS_REPLY_LINE).toBe('Reply 1 All received, 2 Partly received, 3 Not received, 4 Other problem.');
    expect(SMS_REPLY_LINE).toBe(
      `Reply 1 ${CONFIRM_PAGE_EN['answer.YES']}, 2 ${CONFIRM_PAGE_EN['answer.PARTLY']}, 3 ${CONFIRM_PAGE_EN['answer.NO']}, 4 ${CONFIRM_PAGE_EN['answer.OTHER']}.`,
    );
    expect(SMS_REPLY_LINE).toHaveLength(73);
  });

  it('MSG-024 the exact v2 text for the standard order AG-0001: 204 characters, two segments, template v2', () => {
    const v2 = renderSms({ shop: 'Ahmed Gas', orderNo: 'AG-0001', link: LINK, phone: '03211234567' }, { replies: true });
    expect(v2.text).toBe(
      `Ahmed Gas: Order AG-0001 delivered. Did you get it? Reply 1 All received, 2 Partly received, 3 Not received, 4 Other problem. Or tap ${LINK} Help: 03211234567`,
    );
    expect(v2.text).toHaveLength(204);
    expect(v2.templateKey).toBe('sms.deliveryConfirm.v2');
    expect(v2.params).toEqual({ shop: 'Ahmed Gas', orderNo: 'AG-0001', link: LINK, phone: '03211234567' });
    expect(isGsm7Basic(v2.text)).toBe(true);
    expect(linkIsLast(v2.text, LINK)).toBe(true);
  });

  it('MSG-024 a short delivery names the count: "AG-0001: 2 of 3 cylinders delivered. Did you get them?", same template', () => {
    const short = renderSms({ shop: 'Ahmed Gas', orderNo: 'AG-0001', link: LINK, phone: '03211234567', given: 2, ordered: 3 }, { replies: true });
    expect(short.text).toBe(
      `Ahmed Gas: Order AG-0001: 2 of 3 cylinders delivered. Did you get them? Reply 1 All received, 2 Partly received, 3 Not received, 4 Other problem. Or tap ${LINK} Help: 03211234567`,
    );
    expect(short.text).toContain('AG-0001: 2 of 3 cylinders delivered. Did you get them?');
    expect(short.templateKey).toBe('sms.deliveryConfirm.v2');
    expect(short.params).toMatchObject({ given: '2', ordered: '3' });
    // A complete delivery (or no counts) keeps the plain v2 words and no count params.
    const full = renderSms({ shop: 'Ahmed Gas', orderNo: 'AG-0001', link: LINK, phone: '03211234567', given: 3, ordered: 3 }, { replies: true });
    expect(full.text).toContain('AG-0001 delivered. Did you get it?');
    expect(full.params).not.toHaveProperty('given');
    // v1 never names the count (its page shows "2 of 3 × 11.8 kg").
    const v1 = renderSms({ shop: 'Ahmed Gas', orderNo: 'AG-0001', link: LINK, phone: '03211234567', given: 2, ordered: 3 });
    expect(v1.text).toBe(`Ahmed Gas: Order AG-0001 delivered. Did you get it? Tap ${LINK} Help: 03211234567`);
    expect(v1.templateKey).toBe('sms.deliveryConfirm.v1');
  });

  it('MSG-024 the worst cases: 228 of 306 for v2, 252 of 306 for the short form, GSM-7 only', () => {
    const link61 = `${host(24)}${TOKEN}`;
    expect(link61).toHaveLength(61);
    const worst = renderSms({ shop: SHOP20, orderNo: 'ABCDEF-10000', link: link61, phone: '03211234567' }, { replies: true });
    expect(worst.text).toHaveLength(228);
    expect(worst.helpDropped).toBe(false);
    const worstShort = renderSms({ shop: SHOP20, orderNo: 'ABCDEF-10000', link: link61, phone: '03211234567', given: 998, ordered: 999 }, { replies: true });
    expect(worstShort.text).toHaveLength(252);
    expect(worstShort.helpDropped).toBe(false);
    for (const text of [worst.text, worstShort.text]) {
      expect(text.length).toBeLessThanOrEqual(SMS_MAX_LENGTH_TWO_PART);
      expect(isGsm7Basic(text)).toBe(true);
      expect(linkIsLast(text, link61)).toBe(true);
    }
  });

  it('MSG-024 longer link hosts drop the help part first, then shorten the shop name; the link stays whole and last', () => {
    // 306 − (the v2 fixed text 117 + shop 20 + order 12 + help 18) = 139 for the link before the help goes.
    const link140 = linkOf(140);
    expect(link140).toHaveLength(140);
    const noHelp = renderSms({ shop: SHOP20, orderNo: 'ABCDEF-10000', link: link140, phone: '03211234567' }, { replies: true });
    expect(noHelp.helpDropped).toBe(true);
    expect(noHelp.text.endsWith(link140)).toBe(true);
    expect(noHelp.text.length).toBeLessThanOrEqual(306);
    const link160 = linkOf(160);
    const shorter = renderSms({ shop: SHOP20, orderNo: 'ABCDEF-10000', link: link160, phone: '03211234567' }, { replies: true });
    expect(shorter.text).toHaveLength(306);
    expect(shorter.text.startsWith(SHOP20)).toBe(false);
    expect(shorter.text.endsWith(link160)).toBe(true);
    expect(() => renderSms({ shop: SHOP20, orderNo: 'ABCDEF-10000', link: `${host(200)}${TOKEN}`, phone: '' }, { replies: true })).toThrow(/at most 306/);
  });

  it('MSG-024 from the snapshot: v2 with the count only for a short delivery; v1 while replies are off; WhatsApp always v1', () => {
    const shortSnapshot = snapshot([
      { cylinderTypeId: 'a', size: '11.8 kg', count: 2, ordered: 3 },
      { cylinderTypeId: 'b', size: '45.4 kg', count: 0, ordered: 1 },
    ]);
    expect(smsMessage(shortSnapshot, LINK, { replies: true }).text).toContain('AG-0001: 2 of 4 cylinders delivered. Did you get them?');
    const full = snapshot([{ cylinderTypeId: 'a', size: '11.8 kg', count: 3, ordered: 3 }]);
    expect(smsMessage(full, LINK, { replies: true }).text).toContain('Order AG-0001 delivered. Did you get it? Reply 1');
    // A snapshot from before b1208 has no `ordered`: the plain v2.
    const old = snapshot([{ cylinderTypeId: 'a', size: '11.8 kg', count: 2 }]);
    expect(smsMessage(old, LINK, { replies: true }).text).toContain('Order AG-0001 delivered. Did you get it? Reply 1');
    const off = smsMessage(shortSnapshot, LINK, { replies: false });
    expect(off.templateKey).toBe('sms.deliveryConfirm.v1');
    expect(off.text).toBe(`Ahmed Gas: Order AG-0001 delivered. Did you get it? Tap ${LINK} Help: 03211234567`);
    const whatsapp = shareMessage(shortSnapshot, LINK);
    expect(whatsapp.text).toBe(off.text);
    expect(whatsapp.text).not.toContain('Reply 1');
  });
});
