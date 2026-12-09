import { randomUUID } from 'crypto';
import { Body, Controller, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { smsReplySimulateSchema, type SmsReplySimulateInput } from '@smartfleet/shared-validation';
import type { Request, Response } from 'express';
import type { UserActor } from '../../../common/auth/actor';
import { CurrentActor } from '../../../common/decorators/current-user.decorator';
import { Public } from '../../../common/decorators/public.decorator';
import { ExactRoles } from '../../../common/decorators/roles.decorator';
import { AppError } from '../../../common/errors/app-error';
import { RESPONSE_HEADER } from '../../../common/http/headers';
import { replayed } from '../../../common/idempotency/idempotency';
import { RateLimit } from '../../../common/rate-limit/rate-limit';
import { RateLimitService } from '../../../common/rate-limit/rate-limit.service';
import { ZodBody } from '../../../common/pipes/zod-body.pipe';
import { appEnvironment, messagingConfig } from '../../../config/configuration';
import { inboundFieldCount, inboundSecretMatches, INBOUND_MAX_FIELDS, readInboundSms } from '../../messaging/inbound-request';
import { MESSAGING_PROVIDER, type MessagingProvider } from '../../messaging/messaging.contract';
import { MessagingServiceImpl } from '../../messaging/messaging.service';
import { clientIp } from '../public/page-context';
import { SmsRepliesService } from './sms-replies.service';

/** An IP with this many wrong secrets in the window gets 429 on the webhook until the window ends. */
export const INBOUND_BAD_SECRETS = 20;
export const INBOUND_BAD_SECRET_WINDOW_SECONDS = 600;
const BAD_SECRET_BUCKET = 'messaging.inbound.badSecret';

/**
 * b1208 (change 5, contacts §2.10–§2.11): text replies.
 *
 * `POST /api/v1/webhooks/messaging/:provider/inbound` (public, a shared secret): answers 404, as an unknown path,
 * unless `MESSAGING_INBOUND_SECRET` is set, `:provider` is the live provider's name and it isn't the mock on
 * production. The secret comes as `Authorization: Bearer`, `Authorization: Basic` (the password) or
 * `X-Webhook-Secret` (wrong or missing: 401 AUTH_TOKEN_INVALID; 20 wrong in 10 minutes from one IP: 429). The body
 * is JSON or a form, at most 8 KB and 20 fields (400 when no sender, text or message id can be read). Every message
 * read answers 200 `{ ok: true }`, whatever it did (so providers don't retry); a repeat adds `Idempotent-Replay`.
 * 600 requests per minute per IP.
 *
 * `POST /api/v1/admin/messaging/sms-replies/simulate` (the office; 30 a minute): plays a reply through the same
 * pipeline, only with the mock provider on a server that isn't production (else 403 FEATURE_DISABLED).
 */
@Controller()
export class SmsRepliesController {
  constructor(
    private readonly replies: SmsRepliesService,
    private readonly messaging: MessagingServiceImpl,
    private readonly limiter: RateLimitService,
    @Inject(MESSAGING_PROVIDER) private readonly provider: MessagingProvider,
  ) {}

  @Post('webhooks/messaging/:provider/inbound')
  @Public()
  @HttpCode(200)
  @RateLimit('messaging.inbound.ip', 600, 60, 'ip')
  async inbound(@Param('provider') provider: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const config = messagingConfig();
    // Nothing listens until a provider is configured; never the mock on production.
    if (!config.inboundSecret || provider !== this.provider.name || (this.provider.name === 'mock' && appEnvironment() === 'production')) {
      throw new AppError('NOT_FOUND');
    }
    const ip = clientIp(req);
    const failures = await this.limiter.peek(BAD_SECRET_BUCKET, ip, INBOUND_BAD_SECRET_WINDOW_SECONDS);
    if (failures >= INBOUND_BAD_SECRETS) {
      const now = Math.floor(Date.now() / 1000);
      const left = Math.max(1, INBOUND_BAD_SECRET_WINDOW_SECONDS - (now % INBOUND_BAD_SECRET_WINDOW_SECONDS));
      res.setHeader(RESPONSE_HEADER.retryAfter, String(left));
      throw new AppError('RATE_LIMITED', { minutes: Math.max(1, Math.ceil(left / 60)) });
    }
    if (!inboundSecretMatches(req.headers, config.inboundSecret)) {
      await this.limiter.hit(BAD_SECRET_BUCKET, ip, INBOUND_BAD_SECRETS, INBOUND_BAD_SECRET_WINDOW_SECONDS);
      throw new AppError('AUTH_TOKEN_INVALID');
    }
    const body: unknown = req.body;
    if (inboundFieldCount(body) > INBOUND_MAX_FIELDS) throw new AppError('VALIDATION_FAILED', { fields: [] });
    const sms = this.provider.parseInbound?.({ headers: req.headers, body }) ?? readInboundSms(body);
    if (!sms) throw new AppError('VALIDATION_FAILED', { fields: [] });
    const result = await this.replies.receive({
      provider: this.provider.name,
      providerMessageId: sms.providerMessageId,
      from: sms.from,
      text: sms.text,
      receivedAt: sms.receivedAt,
    });
    return result.replayed ? replayed({ ok: true }) : { ok: true };
  }

  @Post('admin/messaging/sms-replies/simulate')
  @ExactRoles(UserRole.SUPER_ADMIN)
  @HttpCode(200)
  @RateLimit('messaging.simulate.user', 30, 60, 'user')
  async simulate(@Body(new ZodBody(smsReplySimulateSchema)) body: SmsReplySimulateInput, @CurrentActor() actor: UserActor) {
    // Test servers only: on live it would let staff fabricate customer answers.
    if (!this.messaging.simulationAllowed()) throw new AppError('FEATURE_DISABLED');
    const result = await this.replies.receive({
      provider: 'mock',
      providerMessageId: body.providerMessageId ?? `sim-${randomUUID()}`,
      from: body.from,
      text: body.text,
      receivedAt: null,
      simulatedBy: actor,
    });
    return { outcome: result.outcome, replayed: result.replayed, orderId: result.orderId, orderShortCode: result.orderShortCode, answer: result.answer };
  }
}
