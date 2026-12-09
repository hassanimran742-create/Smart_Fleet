import { Module } from '@nestjs/common';
import { PricingModule } from '../pricing/pricing.module';
import { ClientContactsService } from './client-contacts.service';
import { ClientsController } from './clients.controller';
import { ClientsService } from './clients.service';

/**
 * Customers (API_CONTRACT §5.1): owns `clients` and `client_addresses`; coverage comes from pricing.
 * b1208 (change 7): also `client_contacts` (`ClientContactsService`, the only writer), which the confirmation
 * module's recipients use.
 */
@Module({
  imports: [PricingModule],
  controllers: [ClientsController],
  providers: [ClientsService, ClientContactsService],
  exports: [ClientsService, ClientContactsService],
})
export class ClientsModule {}
