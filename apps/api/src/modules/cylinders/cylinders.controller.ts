import { Body, Controller, Get, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import type { CylinderHistoryDto, RegisterCylindersResult, StampedCylinderDto } from '@smartfleet/shared-types';
import {
  bulkRegisterSchema,
  cylinderHistoryQuerySchema,
  cylinderStampsSchema,
  registerCylindersSchema,
  type BulkRegisterInput,
  type CylinderHistoryQuery,
  type CylinderStampsInput,
  type RegisterCylindersInput,
} from '@smartfleet/shared-validation';
import type { Response } from 'express';
import type { UserActor } from '../../common/auth/actor';
import { CurrentActor } from '../../common/decorators/current-user.decorator';
import { ExactRoles, Roles } from '../../common/decorators/roles.decorator';
import { AppError } from '../../common/errors/app-error';
import { RESPONSE_HEADER } from '../../common/http/headers';
import type { IdempotentResponse } from '../../common/idempotency/idempotency';
import { ZodBody, ZodQuery } from '../../common/pipes/zod-body.pipe';
import { CylinderHistoryService } from '../custody/history.service';
import { UuidParam } from '../orders/support/uuid-param.pipe';
import { ADD_CYLINDERS_SWITCH, CylinderRegistrationService } from './cylinder-registration.service';
import { CylindersService } from './cylinders.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Cylinders (API_CONTRACT §7.2, §9.4, §9.5; b1208 §11.8: register and stamps). */
@Controller('cylinders')
export class CylindersController {
  constructor(
    private readonly cylinders: CylindersService,
    private readonly history: CylinderHistoryService,
    private readonly registration: CylinderRegistrationService,
  ) {}

  /** The office or the owning distributor; anyone else's cylinder is 404. Legacy: the exact old QR value only. */
  @Roles(UserRole.DISTRIBUTOR)
  @Get('by-qr/:qr')
  byQr(@CurrentActor() actor: UserActor, @Param('qr') qr: string) {
    return this.cylinders.findByQr(actor, qr);
  }

  @ExactRoles(UserRole.SUPER_ADMIN)
  @Get()
  list(@Query('distributorId') distributorId?: string) {
    if (distributorId !== undefined && distributorId !== '' && !UUID.test(distributorId)) throw new AppError('NOT_FOUND');
    return this.cylinders.list(distributorId || undefined);
  }

  /**
   * [Inc 2] The holder, the responsible driver and every move (the office's Find cylinder). b1208: `:code` is
   * read by the one resolver (an old QR value, an old number, a serial or a label "FAS 240225"); one serial of
   * two makers answers 409 `CYLINDER_PICK_MAKER` until `?makerId=` names one. The owning distributor may also
   * type an old short number (42); the office needs a full one. A driver gets 403; another distributor's 404.
   */
  @Roles(UserRole.DISTRIBUTOR)
  @Get(':code/history')
  cylinderHistory(
    @CurrentActor() actor: UserActor,
    @Param('code') code: string,
    @Query(new ZodQuery(cylinderHistoryQuerySchema)) query: CylinderHistoryQuery,
  ): Promise<CylinderHistoryDto> {
    return this.history.byCode(actor, code, query.makerId ?? null);
  }

  /** Legacy (test data, the pilot-setup count form): old-style AG-C labels. Not on the website any more. */
  @ExactRoles(UserRole.SUPER_ADMIN)
  @Post('bulk-register')
  bulkRegister(@CurrentActor() actor: UserActor, @Body(new ZodBody(bulkRegisterSchema)) body: BulkRegisterInput) {
    return this.cylinders.bulkRegister(actor, body);
  }

  /**
   * b1208: add cylinders by maker + stamped serial. The shop for its own store (while "Shops add cylinders" is on:
   * else 403 with `X-Feature-Disabled: addCylinders`) or the office for a named shop; a driver 403. 201, or 200
   * `X-Already-Applied` when every one was already added with the same stamps.
   */
  @Roles(UserRole.DISTRIBUTOR)
  @Post('register')
  async register(
    @CurrentActor() actor: UserActor,
    @Body(new ZodBody(registerCylindersSchema)) body: RegisterCylindersInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RegisterCylindersResult | IdempotentResponse<RegisterCylindersResult>> {
    return this.withSwitchHeader(res, () => this.registration.register(actor, body));
  }

  /** b1208: add or fix a cylinder's stamps: the owning shop (switch as for register) or the office. */
  @Roles(UserRole.DISTRIBUTOR)
  @Patch(':id/stamps')
  async stamps(
    @CurrentActor() actor: UserActor,
    @Param('id', new UuidParam()) id: string,
    @Body(new ZodBody(cylinderStampsSchema)) body: CylinderStampsInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StampedCylinderDto | IdempotentResponse<StampedCylinderDto>> {
    return this.withSwitchHeader(res, () => this.registration.stamps(actor, id, body));
  }

  /** The shop's switch refusal names the switch, as every switch does (API_CONTRACT §3.4). */
  private async withSwitchHeader<T>(res: Response, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (AppError.is(error, 'FEATURE_DISABLED')) res.setHeader(RESPONSE_HEADER.featureDisabled, ADD_CYLINDERS_SWITCH);
      throw error;
    }
  }
}
