import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import type { CylinderMakerDto } from '@smartfleet/shared-types';
import {
  createCylinderMakerSchema,
  cylinderMakersQuerySchema,
  updateCylinderMakerSchema,
  type CreateCylinderMakerInput,
  type CylinderMakersQuery,
  type UpdateCylinderMakerInput,
} from '@smartfleet/shared-validation';
import type { UserActor } from '../../common/auth/actor';
import { CurrentActor } from '../../common/decorators/current-user.decorator';
import { ExactRoles, Roles } from '../../common/decorators/roles.decorator';
import type { IdempotentResponse } from '../../common/idempotency/idempotency';
import { ZodBody, ZodQuery } from '../../common/pipes/zod-body.pipe';
import { UuidParam } from '../orders/support/uuid-param.pipe';
import { CylinderMakersService } from './cylinder-makers.service';

/** b1208 (change 8, cylinders.md §5.2 a): the makers the office keeps; shops and drivers read them. */
@Controller('cylinder-makers')
export class CylinderMakersController {
  constructor(private readonly makers: CylinderMakersService) {}

  /** Any signed-in office, shop or driver user; `includeArchived=true` is the office's only. */
  @Roles(UserRole.DISTRIBUTOR, UserRole.DRIVER)
  @Get()
  list(@CurrentActor() actor: UserActor, @Query(new ZodQuery(cylinderMakersQuerySchema)) query: CylinderMakersQuery): Promise<CylinderMakerDto[]> {
    return this.makers.list(actor, query);
  }

  /** 201 the new maker; the same maker again 200 `X-Already-Applied`. */
  @ExactRoles(UserRole.SUPER_ADMIN)
  @Post()
  create(
    @CurrentActor() actor: UserActor,
    @Body(new ZodBody(createCylinderMakerSchema)) body: CreateCylinderMakerInput,
  ): Promise<CylinderMakerDto | IdempotentResponse<CylinderMakerDto>> {
    return this.makers.create(actor, body);
  }

  /** Rename, change the short name (until a cylinder uses it), archive or restore. */
  @ExactRoles(UserRole.SUPER_ADMIN)
  @Patch(':id')
  update(
    @CurrentActor() actor: UserActor,
    @Param('id', new UuidParam()) id: string,
    @Body(new ZodBody(updateCylinderMakerSchema)) body: UpdateCylinderMakerInput,
  ): Promise<CylinderMakerDto | IdempotentResponse<CylinderMakerDto>> {
    return this.makers.update(actor, id, body);
  }
}
