import { Controller, Get, Query } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import type { AdminCylinderRowDto, Page } from '@smartfleet/shared-types';
import { adminCylindersQuerySchema, type AdminCylindersQuery } from '@smartfleet/shared-validation';
import { ExactRoles } from '../../common/decorators/roles.decorator';
import { ZodQuery } from '../../common/pipes/zod-body.pipe';
import { AdminCylindersService } from './admin-cylinders.service';

/** b1208 (change 8, cylinders.md §5.2 d): the office's list of a shop's stamped cylinders (the Stickers tab). */
@Controller('admin/cylinders')
export class AdminCylindersController {
  constructor(private readonly cylinders: AdminCylindersService) {}

  @ExactRoles(UserRole.SUPER_ADMIN)
  @Get()
  list(@Query(new ZodQuery(adminCylindersQuerySchema)) query: AdminCylindersQuery): Promise<Page<AdminCylinderRowDto>> {
    return this.cylinders.list(query);
  }
}
