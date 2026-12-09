/**
 * MSG-028 (b1208 change 5, contacts §2.10.4): reading a reply. A leading 1–4 (any digit script, after optional
 * "reply" and punctuation) or exactly one of the four answer phrases; the words after 2, 3 or 4 are the note; an
 * order number ("AG-0007") anywhere picks the order; nothing else is guessed.
 */
import { parseSmsReply } from '../../../src/modules/confirmation/sms-replies/sms-reply-parse';

describe('MSG-028 Reading a reply: digits, words, notes, order numbers, Urdu and Arabic digits', () => {
  it('MSG-028 "1" in its everyday forms is All received, with no note', () => {
    for (const raw of ['1', ' 1 ', '1.', '1)', 'Reply 1', 'reply 1', '"1"', '*1', '1 thanks', '1 Thank you so much']) {
      expect({ raw, parsed: parseSmsReply(raw) }).toEqual({ raw, parsed: { answer: 'YES', comment: null, orderNo: null } });
    }
  });

  it('MSG-028 2, 3 and 4 with and without words: the words become the note; "4" needs none', () => {
    expect(parseSmsReply('2 one cylinder missing')).toEqual({ answer: 'PARTLY', comment: 'one cylinder missing', orderNo: null });
    expect(parseSmsReply('2')).toEqual({ answer: 'PARTLY', comment: null, orderNo: null });
    expect(parseSmsReply('3')).toEqual({ answer: 'NO', comment: null, orderNo: null });
    expect(parseSmsReply('3 - nothing came')).toEqual({ answer: 'NO', comment: 'nothing came', orderNo: null });
    expect(parseSmsReply('4')).toEqual({ answer: 'OTHER', comment: null, orderNo: null });
    expect(parseSmsReply('4 gas smell')).toEqual({ answer: 'OTHER', comment: 'gas smell', orderNo: null });
    expect(parseSmsReply('4: Seal missing on one cylinder')).toEqual({ answer: 'OTHER', comment: 'Seal missing on one cylinder', orderNo: null });
  });

  it('MSG-028 not an answer: other numbers, empty, and words that are not the four phrases', () => {
    for (const raw of ['12', '0', '5', '9', '', '   ', 'ok', 'yes', 'thanks', 'ok thanks', 'received', '1st']) {
      expect({ raw, answer: parseSmsReply(raw).answer }).toEqual({ raw, answer: raw === '1st' ? 'YES' : null });
    }
  });

  it('MSG-028 the four answer phrases, in any case and with punctuation', () => {
    expect(parseSmsReply('all received').answer).toBe('YES');
    expect(parseSmsReply('All Received!').answer).toBe('YES');
    expect(parseSmsReply('Partly').answer).toBe('PARTLY');
    expect(parseSmsReply('partly received').answer).toBe('PARTLY');
    expect(parseSmsReply('NOT RECEIVED').answer).toBe('NO');
    expect(parseSmsReply('other problem').answer).toBe('OTHER');
    expect(parseSmsReply('Other.').answer).toBe('OTHER');
    expect(parseSmsReply('all received thanks').answer).toBeNull();
  });

  it('MSG-028 Arabic-Indic and Urdu digits read as 1–4; an Urdu note is kept', () => {
    expect(parseSmsReply('١').answer).toBe('YES');
    expect(parseSmsReply('۳').answer).toBe('NO');
    expect(parseSmsReply('۲ ایک سلنڈر کم')).toEqual({
      answer: 'PARTLY',
      comment: 'ایک سلنڈر کم',
      orderNo: null,
    });
    // Urdu words alone are not understood.
    expect(parseSmsReply('سب مل گیا').answer).toBeNull();
  });

  it('MSG-028 an order number anywhere picks the order and leaves the answer; a cylinder number never does', () => {
    expect(parseSmsReply('AG-0007 1')).toEqual({ answer: 'YES', comment: null, orderNo: 'AG-0007' });
    expect(parseSmsReply('1 ag-0007')).toEqual({ answer: 'YES', comment: null, orderNo: 'AG-0007' });
    expect(parseSmsReply('3 AG-0142 nothing came')).toEqual({ answer: 'NO', comment: 'nothing came', orderNo: 'AG-0142' });
    expect(parseSmsReply('AG-C0042 1').orderNo).toBeNull();
    expect(parseSmsReply('AG-C0042 1').answer).toBeNull();
  });

  it('MSG-028 notes are cleaned like a page note and cut at 300', () => {
    expect(parseSmsReply('2  one\u0000 missing \n\n please   call').comment).toBe('one missing please call');
    const long = parseSmsReply(`3 ${'x'.repeat(400)}`);
    expect(long.answer).toBe('NO');
    expect(long.comment).toHaveLength(300);
  });
});
