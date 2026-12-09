import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import type { ClientAddressCreateResult, ClientAddressDto, ClientContactDto, ClientUpdateResult } from '@smartfleet/shared-types';
import {
  clientsQuerySchema,
  createClientAddressSchema,
  createClientSchema,
  updateClientSchema,
  type ClientsQuery,
  type CreateClientAddressInput,
  type CreateClientInput,
  type UpdateClientInput,
  uuidSchema,
} from '@smartfleet/shared-validation';
import type { UserActor } from '../../common/auth/actor';
import { ownDistributorId } from '../../common/auth/own-driver-id';
import { CurrentActor } from '../../common/decorators/current-user.decorator';
import { ExactRoles } from '../../common/decorators/roles.decorator';
import { AppError } from '../../common/errors/app-error';
import { validationMessage } from '../../common/errors/messages';
import { IdempotencyKey, type IdempotentResponse } from '../../common/idempotency/idempotency';
import { ZodBody, ZodQuery } from '../../common/pipes/zod-body.pipe';
import { UuidParam } from '../orders/support/uuid-param.pipe';
import { ClientContactsService } from './client-contacts.service';
import { ClientsService, type ClientRow } from './clients.service';

/**
 * Customers (API_CONTRACT §7.4): DISTRIBUTOR exact for its own customers; the office only reads, and
 * must say whose customers with `?distributorId=`. Distributor-scoped reads always use the token's
 * distributor, never a query value. b1208 (change 7): a customer's second number, and the "other people"
 * saved on a customer (contacts §2.7): the shop lists and removes them, the office only reads.
 */
@Controller('clients')
export class ClientsController {
  constructor(
    private readonly clients: ClientsService,
    private readonly contacts: ClientContactsService,
  ) {}

  @ExactRoles(UserRole.DISTRIBUTOR, UserRole.SUPER_ADMIN)
  @Get()
  list(@CurrentActor() actor: UserActor, @Query(new ZodQuery(clientsQuerySchema)) query: ClientsQuery): Promise<ClientRow[]> {
    if (actor.role === UserRole.DISTRIBUTOR) return this.clients.list(ownDistributorId(actor));
    if (!query.distributorId) {
      throw new AppError('VALIDATION_FAILED', {
        fields: [{ path: 'distributorId', code: 'REQUIRED', message: validationMessage('REQUIRED') }],
      });
    }
    return this.clients.list(query.distributorId);
  }

  @ExactRoles(UserRole.DISTRIBUTOR)
  @Post()
  create(
    @CurrentActor() actor: UserActor,
    @IdempotencyKey() key: string | undefined,
    @Body(new ZodBody(createClientSchema)) body: CreateClientInput,
  ) {
    return this.clients.create(ownDistributorId(actor), body, key);
  }

  /** [Inc 2] Fix a customer's name, phone, notes or (b1208) second number (API_CONTRACT §9.4); the addresses stay add-only. */
  @ExactRoles(UserRole.DISTRIBUTOR)
  @Patch(':id')
  update(
    @CurrentActor() actor: UserActor,
    @Param('id', new UuidParam('CLIENT_NOT_FOUND')) id: string,
    @Body(new ZodBody(updateClientSchema)) body: UpdateClientInput,
  ): Promise<ClientUpdateResult> {
    return this.clients.update(actor, id, body);
  }

  @ExactRoles(UserRole.DISTRIBUTOR, UserRole.SUPER_ADMIN)
  @Get(':id/addresses')
  addresses(@CurrentActor() actor: UserActor, @Param('id', new UuidParam('CLIENT_NOT_FOUND')) id: string): Promise<ClientAddressDto[]> {
    return this.clients.listAddresses(actor, id);
  }

  @ExactRoles(UserRole.DISTRIBUTOR)
  @Post(':id/addresses')
  addAddress(
    @CurrentActor() actor: UserActor,
    @Param('id', new UuidParam('CLIENT_NOT_FOUND')) id: string,
    @Body(new ZodBody(createClientAddressSchema)) body: CreateClientAddressInput,
  ): Promise<ClientAddressCreateResult> {
    return this.clients.addAddress(actor, id, body);
  }

  /**
   * b1208 (contacts §2.7.1) `GET /clients/:id/contacts`: the owning distributor, or the office reading (another
   * shop's or an unknown customer is 404 CLIENT_NOT_FOUND). The active other people, newest use first (at most 10),
   * with who added them, their last answer and whether the number now belongs to a staff login.
   */
  @ExactRoles(UserRole.DISTRIBUTOR, UserRole.SUPER_ADMIN)
  @Get(':id/contacts')
  async listContacts(@CurrentActor() actor: UserActor, @Param('id', new UuidParam('CLIENT_NOT_FOUND')) id: string): Promise<ClientContactDto[]> {
    const client = await this.clients.visibleClient(actor, id, 'read');
    return this.contacts.list(client.id);
  }

  /**
   * b1208 (contacts §2.7.2) `DELETE /clients/:id/contacts/:contactId` (the owning distributor only): archives the
   * person, audited `client.contact_remove`, and answers the people left. The customer is checked first (404
   * CLIENT_NOT_FOUND); a person of another customer, or an unknown one, is 404 NOT_FOUND; one already removed
   * answers 200 with X-Already-Applied. Links already sent to the person keep working.
   */
  @ExactRoles(UserRole.DISTRIBUTOR)
  @Delete(':id/contacts/:contactId')
  @HttpCode(200)
  async removeContact(
    @CurrentActor() actor: UserActor,
    @Param('id', new UuidParam('CLIENT_NOT_FOUND')) id: string,
    @Param('contactId') contactId: string,
  ): Promise<ClientContactDto[] | IdempotentResponse<ClientContactDto[]>> {
    const client = await this.clients.visibleClient(actor, id, 'write');
    const contact = uuidSchema.safeParse(contactId);
    if (!contact.success) throw new AppError('NOT_FOUND');
    return this.contacts.remove({ clientId: client.id, contactId: contact.data.toLowerCase(), actor });
  }
}
