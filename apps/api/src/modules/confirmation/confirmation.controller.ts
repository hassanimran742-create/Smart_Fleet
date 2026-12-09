import { Body, Controller, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import {
  newLinkSchema,
  noAnswerSchema,
  sendConfirmationSchema,
  shareSchema,
  type NewLinkInput,
  type SendConfirmationInput,
  type ShareInput,
} from '@smartfleet/shared-validation';
import type { Response } from 'express';
import type { UserActor } from '../../common/auth/actor';
import { CurrentActor } from '../../common/decorators/current-user.decorator';
import { ExactRoles, Roles } from '../../common/decorators/roles.decorator';
import { AppError } from '../../common/errors/app-error';
import { SettingSwitch } from '../../common/features/feature';
import { RESPONSE_HEADER } from '../../common/http/headers';
import { IdempotencyKey } from '../../common/idempotency/idempotency';
import { ZodBody } from '../../common/pipes/zod-body.pipe';
import { ConfirmSendService } from './confirm-send.service';
import { ConfirmationService } from './confirmation.contract';
import { NoAnswerService } from './no-answer.service';

/** 429 RATE_LIMITED gets its `Retry-After` (whole minutes, in seconds). */
async function withRetryAfter<T>(res: Response, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (AppError.is(error, 'RATE_LIMITED')) {
      res.setHeader(RESPONSE_HEADER.retryAfter, String(Math.max(1, error.details.minutes) * 60));
    }
    throw error;
  }
}

/**
 * The customer confirmation for the shop app, the driver app and the office (API_CONTRACT §9.7, CUSTOMER_PAGE §10;
 * b1208 confirm §2.4, U-24).
 *
 * | Route | Shop | Driver | Office |
 * |---|---|---|---|
 * | `GET /orders/:id/confirmation` | own order, view-only | the trip's driver (no comment, no send log) | yes |
 * | `POST …/send` (Idempotency-Key required) | 403 | the trip's driver, trip open, at most 5 | yes, unlimited |
 * | `POST …/no-answer` | 403 | the trip's driver, trip open | 403 |
 * | `POST …/new-link`, `POST …/share` (deprecated) | 403 | 403 | yes |
 *
 * Common checks, in order: the switch (`confirmation.enabled` off: 403 FEATURE_DISABLED with `X-Feature-Disabled:
 * confirmations`, for every caller); the role rule (403 PERMISSION_DENIED); someone else's order (another shop, a
 * driver of another trip) 404; not DELIVERED 409 CONFIRM_NOT_READY; no confirmation row 404 NOT_FOUND.
 */
@Controller('orders')
@SettingSwitch('confirmation.enabled', 'confirmations')
@Roles(UserRole.DISTRIBUTOR, UserRole.DRIVER)
export class ConfirmationController {
  constructor(
    private readonly confirmations: ConfirmationService,
    private readonly sender: ConfirmSendService,
    private readonly noAnswer: NoAnswerService,
  ) {}

  /** `GET /orders/:id/confirmation`: the `ConfirmationView`, with the caller's role rules. */
  @Get(':id/confirmation')
  view(@Param('id') id: string, @CurrentActor() actor: UserActor) {
    return this.confirmations.view(id, actor);
  }

  /**
   * b1208: `POST /orders/:id/confirmation/send` `{ channel, recipient? }` (the trip's driver; the office passes).
   * WhatsApp answers its wa.me link and message, a copied link (office) the message and the link, a text nothing.
   */
  @Post(':id/confirmation/send')
  @Roles(UserRole.DRIVER)
  @HttpCode(200)
  async send(
    @Param('id') id: string,
    @Body(new ZodBody(sendConfirmationSchema)) body: SendConfirmationInput,
    @IdempotencyKey({ required: true }) key: string,
    @CurrentActor() actor: UserActor,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return withRetryAfter(res, () => this.sender.send(id, { channel: body.channel, recipient: body.recipient }, key, actor));
  }

  /** b1208: `POST /orders/:id/confirmation/no-answer` `{}` ("Finish without answer", the trip's driver). */
  @Post(':id/confirmation/no-answer')
  @ExactRoles(UserRole.DRIVER)
  @HttpCode(200)
  finishWithoutAnswer(@Param('id') id: string, @Body(new ZodBody(noAnswerSchema)) _body: unknown, @CurrentActor() actor: UserActor) {
    return this.noAnswer.finishWithoutAnswer(id, actor);
  }

  /**
   * `POST /orders/:id/confirmation/share` `{ via }` (b1208: the office only; deprecated, kept for the office's older
   * website): the primary link and the message to pass on, never cached; the office's flood guard (429).
   */
  @Post(':id/confirmation/share')
  @ExactRoles(UserRole.SUPER_ADMIN)
  @HttpCode(200)
  async share(
    @Param('id') id: string,
    @Body(new ZodBody(shareSchema)) body: ShareInput,
    @IdempotencyKey() key: string | undefined,
    @CurrentActor() actor: UserActor,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return withRetryAfter(res, () => this.confirmations.share(id, body.via, key, actor));
  }

  /**
   * `POST /orders/:id/confirmation/new-link` `{ send?: 'SMS' }` (b1208: the office only): a new link (the old one stops
   * working); on an unanswered expired link it reopens it (U-25). With `send: 'SMS'` the office's flood guard counts
   * the text (429 RATE_LIMITED with Retry-After).
   */
  @Post(':id/confirmation/new-link')
  @ExactRoles(UserRole.SUPER_ADMIN)
  @HttpCode(200)
  async newLink(
    @Param('id') id: string,
    @Body(new ZodBody(newLinkSchema)) body: NewLinkInput,
    @IdempotencyKey() key: string | undefined,
    @CurrentActor() actor: UserActor,
    @Res({ passthrough: true }) res: Response,
  ) {
    return withRetryAfter(res, () => this.confirmations.newLink(id, { send: body.send, idempotencyKey: key }, actor));
  }
}
