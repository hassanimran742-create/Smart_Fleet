import { describe, expect, it, jest } from '@jest/globals';
import type { ConfirmationRecipientOption, ConfirmationView, ConfirmSendDto } from '@smartfleet/shared-types';
import { ApiError } from '../../../api/errors';
import i18n from '../../../i18n';
import {
  answerLines,
  answeredByLine,
  noAnswerLine,
  replyDigitOf,
  replyLine,
  sectionActions,
  sendLine,
  textedNumbers,
  withReplyDigit,
} from '../answer/answerSection';
import {
  defaultHow,
  defaultPick,
  howChoices,
  howFor,
  primaryLabel,
  recipientCards,
  recipientWho,
  resendBody,
  sentToast,
  SOMEONE_ELSE,
} from '../answer/resendModel';
import { sendFailure } from '../answer/sendFailure';

// The app's i18n reads `import.meta`; the test stands in a real i18next with the same English resources (hoisted).
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());

/** 4:12 pm in Karachi on 9 Dec 2026, and "now" a little later the same day. */
const AT = '2026-12-09T11:12:00.000Z';
const NOW = Date.parse('2026-12-09T11:30:00.000Z');
const CONTACT = '00000000-0000-4000-8000-0000000000c1';

function option(over: Partial<ConfirmationRecipientOption>): ConfirmationRecipientOption {
  return {
    key: 'MAIN',
    kind: 'MAIN',
    contactId: null,
    name: 'Sana',
    phoneE164: '+923001234567',
    phoneDisplay: '0300 1234567',
    blocked: null,
    smsOk: true,
    lastAnswer: null,
    sent: null,
    ...over,
  };
}

const OPTIONS: ConfirmationRecipientOption[] = [
  option({}),
  option({ key: 'SECOND', kind: 'SECOND', name: null, phoneE164: '+923217654321', phoneDisplay: '0321 7654321' }),
  option({ key: CONTACT, kind: 'OTHER', contactId: CONTACT, name: 'Ali', phoneE164: '+923012345678', phoneDisplay: '0301 2345678', lastAnswer: 'YES' }),
];

function view(over: Partial<ConfirmationView> = {}): ConfirmationView {
  return {
    orderId: 'o1',
    orderShortCode: 'AG-0142',
    status: 'PENDING',
    response: null,
    comment: null,
    respondedAt: null,
    expiresAt: '2026-12-12T11:12:00.000Z',
    reach: 'NOT_SENT',
    lastMessage: null,
    customer: { name: 'Sana', phoneDisplay: '0300 1234567', phoneValid: true },
    delivered: [{ size: '11.8 kg', count: 2, ordered: 3 }],
    takenBack: [],
    caseOpen: false,
    allowedActions: ['SEND', 'NEW_LINK', 'SHARE', 'TEST_REPLY'],
    driverSends: { used: 2, limit: 5 },
    noAnswer: null,
    lastSend: null,
    sends: [],
    recipientOptions: OPTIONS,
    defaultRecipientKey: 'MAIN',
    answeredBy: null,
    replies: [],
    ...over,
  };
}

function send(over: Partial<ConfirmSendDto>): ConfirmSendDto {
  return {
    at: AT,
    channel: 'WHATSAPP',
    state: 'SENT',
    reason: null,
    by: { role: 'DRIVER', name: 'Kashif' },
    to: { kind: 'MAIN', name: 'Sana', phoneDisplay: '0300 1234567' },
    oldLink: false,
    ...over,
  };
}

describe('OFF-026 the order drawer\'s Customer answer section: who answered, the send log, text replies and "Test text reply…"', () => {
  it('OFF-026 who answered always says how it came: WhatsApp link, text link, text reply, or the order\'s own link', () => {
    const answered = (answeredBy: ConfirmationView['answeredBy']) => answeredByLine(view({ status: 'ANSWERED', response: 'YES', answeredBy }));
    expect(answered({ kind: 'MAIN', name: 'Sana', phoneE164: '+923001234567', source: 'LINK_SHARED' })).toEqual({
      text: "From the customer's number · WhatsApp link",
      other: false,
    });
    expect(answered({ kind: 'MAIN', name: 'Sana', phoneE164: '+923001234567', source: 'LINK_SMS' })?.text).toBe("From the customer's number · text link");
    expect(answered({ kind: 'SECOND', name: 'Sana', phoneE164: '+923217654321', source: 'SMS_REPLY' })?.text).toBe('From the second number · text reply');
    expect(answered({ kind: 'OTHER', name: 'Ali', phoneE164: '+923012345678', source: 'LINK_SHARED' })).toEqual({
      text: 'Confirmed by other person: Ali · +92 301 2345678 · WhatsApp link',
      other: true,
    });
    expect(answered({ kind: null, name: null, phoneE164: null, source: 'LINK' })?.text).toBe("On the order's own link");
    // Not answered yet, or an older server without it: no line.
    expect(answeredByLine(view({ answeredBy: null }))).toBeNull();
  });

  it('OFF-026 the no-answer line names the driver, the trip end or the link running out', () => {
    const mark = (source: 'DRIVER' | 'TRIP_FINISHED' | 'LINK_EXPIRED', byName: string | null) => noAnswerLine(view({ noAnswer: { at: AT, source, byName } }), NOW);
    expect(mark('DRIVER', 'Kashif')).toBe('Kashif finished without answer · 4:12 pm');
    expect(mark('DRIVER', null)).toBe('Finished without answer · 4:12 pm');
    expect(mark('TRIP_FINISHED', 'Kashif')).toBe('No answer by trip end · 4:12 pm');
    expect(mark('LINK_EXPIRED', null)).toBe('No answer, link expired · 4:12 pm');
    expect(noAnswerLine(view(), NOW)).toBeNull();
  });

  it('OFF-026 the section reads chip, comment, last send, "Driver sent 2 of 5" and "Link open until …"', () => {
    const lines = answerLines(view({ lastSend: send({}) }), NOW);
    expect(lines.chip).toBe('PENDING');
    expect(lines.lastSend).toBe('WhatsApp to Sana (+92 300 1234567) · by Kashif (driver) · 4:12 pm');
    expect(lines.driverSends).toBe('Driver sent 2 of 5');
    expect(lines.openUntil).toBe('Link open until 12 Dec, 4:12 pm');
    expect(answerLines(view(), NOW).lastSend).toBe('Not sent yet');
    // Finished without an answer, problem open: "Not confirmed" (U-29).
    expect(answerLines(view({ status: 'EXPIRED', caseOpen: true, noAnswer: { at: AT, source: 'DRIVER', byName: 'Kashif' } }), NOW).chip).toBe('UNCONFIRMED');
    const answered = answerLines(view({ status: 'ANSWERED', response: 'NO', comment: 'Only one came', respondedAt: AT }), NOW);
    expect(answered.chip).toBe('NO');
    expect(answered.comment).toBe('“Only one came”');
    expect(answered.openUntil).toBeNull();
  });

  it('OFF-026 the send log names each recipient, who sent it and what became of it', () => {
    expect(sendLine(send({ channel: 'SMS', state: 'NOT_SENT', reason: 'MOCK_PROVIDER', by: { role: 'OFFICE', name: 'Owner' } }), 'log', NOW)).toBe(
      '4:12 pm · Text to Sana (+92 300 1234567) · by Owner · not sent: texts are off',
    );
    expect(
      sendLine(send({ to: { kind: 'OTHER', name: 'Ali', phoneDisplay: '0301 2345678' }, oldLink: true }), 'log', NOW),
    ).toBe('4:12 pm · WhatsApp to Ali, other person (+92 301 2345678) · by Kashif (driver) · old link');
    expect(sendLine(send({ channel: 'COPY', to: null, by: { role: 'OFFICE', name: 'Owner' } }), 'last', NOW)).toBe('Link copied · by Owner · 4:12 pm');
    expect(sendLine(send({ channel: 'SMS', state: 'FAILED', reason: 'INVALID_NUMBER', by: { role: 'SYSTEM', name: null } }), 'last', NOW)).toBe(
      "Text to Sana (+92 300 1234567) · sent by itself at delivery · 4:12 pm · didn't send: the number looks wrong",
    );
  });

  it('OFF-026 the buttons: Resend while open; Make a new link while open or expired without an answer (the main one then); Test text reply', () => {
    expect(sectionActions(view())).toEqual([
      { id: 'RESEND', main: true },
      { id: 'NEW_LINK', main: false },
      { id: 'TEST_REPLY', main: false },
    ]);
    // U-25: an unanswered expired link: "Make a new link…" is the section's main button and opens the link again.
    expect(sectionActions(view({ status: 'EXPIRED', allowedActions: ['NEW_LINK'] }))).toEqual([{ id: 'NEW_LINK', main: true }]);
    expect(sectionActions(view({ status: 'ANSWERED', allowedActions: [] }))).toEqual([]);
    expect(i18n.t('orders:answer.newLink.title', { no: 'AG-0142' })).toBe('Make a new link for AG-0142?');
    expect(i18n.t('orders:answer.newLink.body')).toBe('The old link stops working.');
    expect(i18n.t('orders:answer.actions.newLink')).toBe('Make a new link…');
  });

  it('OFF-026 text replies: what came in, what it did, and a test reply marked; "Test text reply…" offers the texted numbers', () => {
    const reply = replyLine({ id: 'r1', at: AT, fromPhoneE164: '+923012345678', text: '3 gas leak', outcome: 'RECORDED', answer: 'NO', simulated: true }, NOW);
    expect(reply).toEqual({ text: '4:12 pm · +92 301 2345678 · “3 gas leak”', outcome: 'Saved as the answer', test: true });
    expect(replyLine({ id: 'r2', at: AT, fromPhoneE164: null, text: 'hi', outcome: 'NOT_UNDERSTOOD', answer: null, simulated: false }, NOW).outcome).toBe(
      'Not understood',
    );
    const numbers = textedNumbers(
      view({
        sends: [send({ channel: 'SMS' }), send({ channel: 'WHATSAPP', to: { kind: 'OTHER', name: 'Ali', phoneDisplay: '0301 2345678' } })],
        recipientOptions: [OPTIONS[0]!, { ...OPTIONS[1]!, sent: { count: 1, lastAt: AT, lastChannel: 'SMS' } }],
      }),
    );
    expect(numbers).toEqual([
      { value: '+923001234567', label: '+92 300 1234567', description: 'Sana' },
      { value: '+923217654321', label: '+92 321 7654321', description: 'Second number' },
    ]);
    expect(withReplyDigit('', '1')).toBe('1');
    expect(withReplyDigit('3 gas leak', '4')).toBe('4 gas leak');
    expect(withReplyDigit('gas leak', '4')).toBe('4 gas leak');
    expect(replyDigitOf('2 one missing')).toBe('2');
    expect(replyDigitOf('12 cylinders')).toBeNull();
  });
});

describe('MSG-021 the office resends the customer link by text, WhatsApp or a copied link, to whoever should get it', () => {
  it('MSG-021 Send to lists the customer, the second number and saved people, a blocked number disabled, then "Someone else"', () => {
    const cards = recipientCards(view({ recipientOptions: [...OPTIONS, option({ key: 'x', kind: 'OTHER', contactId: 'x', name: 'Guard', blocked: 'STAFF' })] }));
    expect(cards.map((card) => [card.label, card.description, card.disabledReason])).toEqual([
      ['Sana', 'Customer · +92 300 1234567', null],
      ['Second number', '+92 321 7654321', null],
      ['Ali', 'Other person · +92 301 2345678', null],
      ['Guard', 'Other person · +92 300 1234567', 'Staff number'],
      ['Someone else', 'A name and their mobile number', null],
    ]);
    const wrong = recipientCards(view({ recipientOptions: [option({ blocked: 'INVALID_NUMBER', phoneE164: null, phoneDisplay: '0300' })] }));
    expect(wrong[0]).toMatchObject({ disabled: true, disabledReason: 'Number looks wrong' });
    expect(wrong[wrong.length - 1]?.value).toBe(SOMEONE_ELSE);
  });

  it('MSG-021 the dialog opens on the server\'s default pick while it can be picked, else the first usable one', () => {
    expect(defaultPick(view({ defaultRecipientKey: CONTACT }))).toBe(CONTACT);
    expect(defaultPick(view({ defaultRecipientKey: 'MAIN', recipientOptions: [option({ blocked: 'INVALID_NUMBER' }), OPTIONS[1]!] }))).toBe('SECOND');
    expect(defaultPick(view({ recipientOptions: [] }))).toBeNull();
  });

  it('MSG-021 Text message is off with "Texts are off" when no text can go to the pick; the main button is named by the choice', () => {
    const noText = view({ recipientOptions: [option({ smsOk: false })] });
    expect(howChoices(noText, 'MAIN').map((choice) => [choice.label, choice.disabled, choice.disabledReason])).toEqual([
      ['Text message', true, 'Texts are off'],
      ['WhatsApp', false, null],
      ['Copy link', false, null],
    ]);
    expect(defaultHow(noText, 'MAIN')).toBe('WHATSAPP');
    expect(defaultHow(view(), 'MAIN')).toBe('SMS');
    expect(howFor(noText, 'MAIN', 'SMS')).toBe('WHATSAPP');
    expect(howFor(noText, 'MAIN', 'COPY')).toBe('COPY');
    expect([primaryLabel('SMS'), primaryLabel('WHATSAPP'), primaryLabel('COPY')]).toEqual(['Send text', 'Open WhatsApp', 'Copy link']);
  });

  it('MSG-021 the body: MAIN, SECOND, OTHER by its contact, NEW with a name and a number; Copy link sends no recipient', () => {
    const none = { name: '', phone: '' };
    expect(resendBody(view(), 'SMS', 'MAIN', none).body).toEqual({ channel: 'SMS', recipient: { kind: 'MAIN' } });
    expect(resendBody(view(), 'WHATSAPP', 'SECOND', none).body).toEqual({ channel: 'WHATSAPP', recipient: { kind: 'SECOND' } });
    expect(resendBody(view(), 'SMS', CONTACT, none).body).toEqual({ channel: 'SMS', recipient: { kind: 'OTHER', contactId: CONTACT } });
    expect(resendBody(view(), 'COPY', null, none).body).toEqual({ channel: 'COPY' });
    expect(resendBody(view(), 'WHATSAPP', SOMEONE_ELSE, { name: ' Ali ', phone: '+923012345678' }).body).toEqual({
      channel: 'WHATSAPP',
      recipient: { kind: 'NEW', name: 'Ali', phone: '+923012345678' },
    });
  });

  it('MSG-021 "Someone else" needs a name and a mobile number; nothing picked asks for a pick', () => {
    expect(resendBody(view(), 'SMS', SOMEONE_ELSE, { name: '', phone: '+92301' }).problems).toEqual({
      name: 'Type a name.',
      phone: 'Enter a number like 300 1234567.',
    });
    expect(resendBody(view(), 'SMS', null, { name: '', phone: '' }).problems).toEqual({ pick: 'Pick who gets the link.' });
    expect(resendBody(view({ recipientOptions: [option({ blocked: 'STAFF' })] }), 'SMS', 'MAIN', { name: '', phone: '' }).problems).toEqual({
      pick: 'Pick who gets the link.',
    });
  });

  it('MSG-021 the toast names who got it: "Text sent to Sana", "WhatsApp opened for Ali", "Link copied"', () => {
    expect(sentToast('SMS', recipientWho(view(), 'MAIN', { name: '', phone: '' }))).toBe('Text sent to Sana');
    expect(sentToast('WHATSAPP', recipientWho(view(), SOMEONE_ELSE, { name: 'Ali', phone: '+923012345678' }))).toBe('WhatsApp opened for Ali');
    expect(sentToast('SMS', recipientWho(view(), 'SECOND', { name: '', phone: '' }))).toBe('Text sent to +92 321 7654321');
    expect(sentToast('COPY', '')).toBe('Link copied');
  });

  it('MSG-021 a send that never reached the server reads "Not sent. Tap again."; a refusal reads its catalogue words', () => {
    expect(sendFailure(new ApiError('NETWORK_OFFLINE', null, {}, null, null))).toBe('Not sent. Tap again.');
    expect(sendFailure(new ApiError('RATE_LIMITED', 429, { minutes: 12 }, null, null))).toBe('Too many tries. Please wait 12 min and try again.');
    expect(sendFailure(new ApiError('CONFIRM_CLOSED', 409, {}, null, null))).toBe('The customer can no longer answer for this order.');
  });
});
