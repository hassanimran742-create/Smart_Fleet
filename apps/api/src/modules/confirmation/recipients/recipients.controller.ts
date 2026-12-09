import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { confirmationRecipientSchema, type ConfirmationRecipientBody } from '@smartfleet/shared-validation';
import type { UserActor } from '../../../common/auth/actor';
import { CurrentActor } from '../../../common/decorators/current-user.decorator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { SettingSwitch } from '../../../common/features/feature';
import { RateLimit } from '../../../common/rate-limit/rate-limit';
import { ZodBody } from '../../../common/pipes/zod-body.pipe';
import { ConfirmationRecipientsService } from './recipients.service';

/**
 * b1208 (change 7, contacts §2.8; U-21, U-24): `POST /orders/:id/confirmation/recipients`. The trip's driver while
 * his trip is open, and the office, resolve and save who the link should go to (MAIN, SECOND, a saved person, or a
 * NEW one by name and number). A shop gets 403. It never sends and never moves money. 30 per 10 minutes per user.
 *
 * Refusals: 400 CLIENT_PHONE_INVALID `{ field: 'phone' }` (not a mobile); 409 CLIENT_PHONE_IS_STAFF `{ field: 'phone' }`; 409
 * CONFLICT_STALE_STATE (no second number, or the person was removed); 409 CONFIRM_CLOSED; 409 SCAN_TRIP_CLOSED
 * (a driver after his trip closed); 404 (someone else's order).
 */
@Controller('orders')
@SettingSwitch('confirmation.enabled', 'confirmations')
@Roles(UserRole.DRIVER)
export class ConfirmationRecipientsController {
  constructor(private readonly recipients: ConfirmationRecipientsService) {}

  @Post(':id/confirmation/recipients')
  @HttpCode(200)
  @RateLimit('confirm.recipients.user', 30, 600, 'user')
  pick(@Param('id') id: string, @Body(new ZodBody(confirmationRecipientSchema)) body: ConfirmationRecipientBody, @CurrentActor() actor: UserActor) {
    return this.recipients.pick(id, body, actor);
  }
}
