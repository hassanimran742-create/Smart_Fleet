import { Module } from '@nestjs/common';
import { CustodyModule } from '../custody/custody.module';
import { AdminCylindersController } from './admin-cylinders.controller';
import { AdminCylindersService } from './admin-cylinders.service';
import { CylinderMakersController } from './cylinder-makers.controller';
import { CylinderMakersService } from './cylinder-makers.service';
import { CylinderRegistrationService } from './cylinder-registration.service';
import { CylindersController } from './cylinders.controller';
import { CylindersService } from './cylinders.service';

/**
 * Cylinders: registration and lookups; the holder history and the REGISTERED moves come from custody.
 * b1208 (change 8): the makers the office keeps, registration by maker + stamped serial, stamps, and the
 * office's list of stamped cylinders.
 */
@Module({
  imports: [CustodyModule],
  controllers: [CylindersController, CylinderMakersController, AdminCylindersController],
  providers: [CylindersService, CylinderMakersService, CylinderRegistrationService, AdminCylindersService],
  exports: [CylindersService, CylinderMakersService, CylinderRegistrationService],
})
export class CylindersModule {}
