/**
 * MSG-039 (unit part; b1208 change 6, confirm §2.5.1): one message row → `ConfirmSendDto`, the office's send log
 * and the driver's last-send line: the channel, the state and its reason, who sent it, to whom, and whether it went
 * with an older link. Never a provider's raw name.
 */
import { MessageChannel, MessageStatus, UserRole } from '@prisma/client';
import { sendChannelOf, sendRoleOf, sendStateOf, toSendDto, type SendLogContext, type SendRow } from '../../../src/modules/confirmation/send-log';

const NOW = new Date('2026-12-09T10:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);

function row(overrides: Partial<SendRow>): SendRow {
  return {
    id: 'm-1',
    channel: MessageChannel.SHARE_LINK,
    provider: 'share-whatsapp',
    status: MessageStatus.SENT,
    errorCode: null,
    createdAt: ago(60_000),
    sentAt: ago(60_000),
    createdByUserId: 'u-driver',
    sentByRole: UserRole.DRIVER,
    tokenVersion: 2,
    toPhoneE164: '+923001234567',
    recipientId: 'r-main',
    ...overrides,
  };
}

const context: SendLogContext = {
  currentVersion: 2,
  userNames: new Map([
    ['u-driver', 'Kashif'],
    ['u-office', 'Ops'],
    ['u-shop', 'Ahmed Gas'],
  ]),
  recipients: new Map([
    ['r-main', { kind: 'MAIN', name: null, phoneE164: '+923001234567' }],
    ['r-second', { kind: 'SECOND', name: null, phoneE164: '+923217654321' }],
    ['r-ali', { kind: 'OTHER', name: 'Ali', phoneE164: '+923012345678' }],
  ]),
  clientName: 'Sana',
  now: NOW,
};

describe('MSG-039 The send log: each row in the words the apps show', () => {
  it('MSG-039 the channel never shows a provider name', () => {
    expect(sendChannelOf({ channel: MessageChannel.SHARE_LINK, provider: 'share-whatsapp' })).toBe('WHATSAPP');
    expect(sendChannelOf({ channel: MessageChannel.SHARE_LINK, provider: 'share-sms' })).toBe('SMS');
    expect(sendChannelOf({ channel: MessageChannel.SHARE_LINK, provider: 'share-copy' })).toBe('COPY');
    expect(sendChannelOf({ channel: MessageChannel.SHARE_LINK, provider: 'share-sheet' })).toBe('OTHER_APP');
    expect(sendChannelOf({ channel: MessageChannel.SMS, provider: 'mock' })).toBe('SMS');
    expect(sendChannelOf({ channel: MessageChannel.SMS, provider: 'http' })).toBe('SMS');
  });

  it('MSG-039 the state: shares sent; a text sending, sent, not sent (skipped or lost after 2 minutes) or failed', () => {
    expect(sendStateOf({ channel: MessageChannel.SHARE_LINK, status: MessageStatus.SENT, errorCode: null, createdAt: ago(1) }, NOW)).toEqual({ state: 'SENT', reason: null });
    const text = (status: MessageStatus, errorCode: string | null, age: number) => sendStateOf({ channel: MessageChannel.SMS, status, errorCode, createdAt: ago(age) }, NOW);
    expect(text(MessageStatus.QUEUED, null, 30_000)).toEqual({ state: 'SENDING', reason: null });
    expect(text(MessageStatus.QUEUED, null, 3 * 60_000)).toEqual({ state: 'NOT_SENT', reason: 'LOST' });
    expect(text(MessageStatus.SENT, null, 1)).toEqual({ state: 'SENT', reason: null });
    expect(text(MessageStatus.DELIVERED, null, 1)).toEqual({ state: 'SENT', reason: null });
    expect(text(MessageStatus.SKIPPED, 'MOCK_PROVIDER', 1)).toEqual({ state: 'NOT_SENT', reason: 'MOCK_PROVIDER' });
    expect(text(MessageStatus.SKIPPED, 'NOT_A_TEST_PHONE', 1)).toEqual({ state: 'NOT_SENT', reason: 'NOT_A_TEST_PHONE' });
    expect(text(MessageStatus.FAILED, 'INVALID_NUMBER', 1)).toEqual({ state: 'FAILED', reason: 'INVALID_NUMBER' });
  });

  it('MSG-039 who sent it: driver, office, shop (old builds) or the system (the automatic text)', () => {
    expect(sendRoleOf(UserRole.DRIVER)).toBe('DRIVER');
    expect(sendRoleOf(UserRole.SUPER_ADMIN)).toBe('OFFICE');
    expect(sendRoleOf(UserRole.DISTRIBUTOR)).toBe('SHOP');
    expect(sendRoleOf(null)).toBe('SYSTEM');
  });

  it('MSG-039 a driver\'s WhatsApp to the customer, an office text to another person, a copy, an old shop share', () => {
    expect(toSendDto(row({}), context)).toEqual({
      at: ago(60_000).toISOString(),
      channel: 'WHATSAPP',
      state: 'SENT',
      reason: null,
      by: { role: 'DRIVER', name: 'Kashif' },
      to: { kind: 'MAIN', name: 'Sana', phoneDisplay: '0300 1234567' },
      oldLink: false,
    });
    expect(
      toSendDto(
        row({ channel: MessageChannel.SMS, provider: 'mock', status: MessageStatus.SKIPPED, errorCode: 'MOCK_PROVIDER', sentAt: null, createdByUserId: 'u-office', sentByRole: UserRole.SUPER_ADMIN, recipientId: 'r-ali', toPhoneE164: '+923012345678' }),
        context,
      ),
    ).toMatchObject({ channel: 'SMS', state: 'NOT_SENT', reason: 'MOCK_PROVIDER', by: { role: 'OFFICE', name: 'Ops' }, to: { kind: 'OTHER', name: 'Ali', phoneDisplay: '0301 2345678' } });
    expect(toSendDto(row({ recipientId: 'r-second', toPhoneE164: '+923217654321' }), context).to).toEqual({ kind: 'SECOND', name: 'Sana', phoneDisplay: '0321 7654321' });
    // A copied link names no one; nor does an old share sheet.
    expect(toSendDto(row({ provider: 'share-copy', recipientId: null, toPhoneE164: null, createdByUserId: 'u-office', sentByRole: UserRole.SUPER_ADMIN }), context)).toMatchObject({ channel: 'COPY', to: null });
    expect(toSendDto(row({ provider: 'share-sheet', recipientId: null, createdByUserId: 'u-shop', sentByRole: UserRole.DISTRIBUTOR }), context)).toMatchObject({
      channel: 'OTHER_APP',
      to: null,
      by: { role: 'SHOP', name: 'Ahmed Gas' },
    });
    // A share from before b1208 (no recipient): the number alone. The automatic text: the system.
    expect(toSendDto(row({ recipientId: null, createdByUserId: 'u-shop', sentByRole: UserRole.DISTRIBUTOR }), context).to).toEqual({ kind: null, name: null, phoneDisplay: '0300 1234567' });
    expect(toSendDto(row({ channel: MessageChannel.SMS, provider: 'mock', createdByUserId: null, sentByRole: null }), context).by).toEqual({ role: 'SYSTEM', name: null });
  });

  it('MSG-039 a send with an older link version reads oldLink (a new link was made since)', () => {
    expect(toSendDto(row({ tokenVersion: 1 }), context).oldLink).toBe(true);
    expect(toSendDto(row({ tokenVersion: 2 }), context).oldLink).toBe(false);
    expect(toSendDto(row({ tokenVersion: null }), context).oldLink).toBe(false);
    expect(toSendDto(row({ sentAt: null }), context).at).toBe(ago(60_000).toISOString());
  });
});
