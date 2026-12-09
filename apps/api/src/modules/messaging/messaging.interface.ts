/**
 * Messaging [Inc 2] (docs/pilot/CUSTOMER_PAGE.md §8, API_CONTRACT §5.9, ADR-20): the cross-lane entry
 * point. Every name other lanes and tests import is re-exported here (the contract is in
 * messaging.contract.ts, the real service in messaging.service.ts, the SMS text in sms-text.ts), and
 * the global module is defined here, so app.module.ts keeps its import.
 *
 * What the module provides:
 * - `MESSAGING_PROVIDER`: the live provider, chosen by env `MESSAGING_PROVIDER` (default `mock`; b1208: or the
 *   generic `http` SMS provider configured by env; an unknown name refuses to boot). Tests override it with a spy.
 * - `MessagingService` → `MessagingServiceImpl`: the outbound_messages log (record, in the caller's
 *   transaction), the after-commit send with test mode in front of the provider, and (b1208) `smsAvailable`.
 */
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { messagingConfig, type MessagingConfig } from '../../config/configuration';
import { chooseMessagingProvider, MESSAGING_PROVIDER, MessagingService, MockMessagingProvider } from './messaging.contract';
import { MessagingServiceImpl } from './messaging.service';
import { HttpSmsProvider } from './providers/http-sms.provider';

export * from './messaging.contract';
export { MessagingServiceImpl, PROVIDER_TIMEOUT_MS } from './messaging.service';
export {
  isGsm7Basic,
  redactLinkToken,
  renderSms,
  smsShopName,
  SMS_MAX_LENGTH,
  SMS_MAX_LENGTH_TWO_PART,
  SMS_REPLY_LINE,
  SMS_SHOP_FALLBACK,
  SMS_SHOP_MAX,
  type RenderedSms,
  type RenderOptions,
  type SmsParts,
} from './sms-text';
export { formatTo, HTTP_SMS_TIMEOUT_MS, HttpSmsProvider, renderBody, valueAtPath } from './providers/http-sms.provider';
export {
  cutText,
  inboundFieldCount,
  inboundSecretMatches,
  inboundTime,
  INBOUND_FROM_KEYS,
  INBOUND_ID_KEYS,
  INBOUND_MAX_FIELDS,
  INBOUND_TEXT_KEYS,
  INBOUND_TIME_KEYS,
  offeredSecrets,
  readInboundSms,
} from './inbound-request';

/** Global, so the confirmation module and any later sender inject `MessagingService` without imports. */
@Global()
@Module({
  providers: [
    MockMessagingProvider,
    {
      provide: MESSAGING_PROVIDER,
      inject: [ConfigService, MockMessagingProvider],
      useFactory: (config: ConfigService, mock: MockMessagingProvider) => {
        const messaging = config.get<MessagingConfig>('messaging') ?? messagingConfig();
        return chooseMessagingProvider(config.get<string>('MESSAGING_PROVIDER') ?? messaging.provider, {
          mock,
          http: () => new HttpSmsProvider(messaging),
        });
      },
    },
    MessagingServiceImpl,
    { provide: MessagingService, useExisting: MessagingServiceImpl },
  ],
  exports: [MessagingService, MessagingServiceImpl, MESSAGING_PROVIDER],
})
export class MessagingModule {}
