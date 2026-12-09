import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  ClientAddressCreateResult,
  ClientAddressDto,
  ClientCreateResult,
  ClientDto,
  ClientUpdateResult,
  IdName,
  LocationQuote,
  PriceStatus,
} from '@smartfleet/shared-types';
import { normalizePkPhone } from '@smartfleet/shared-utils';
import type { ClientAddressInput, CreateClientInput, UpdateClientInput, ValidationCode } from '@smartfleet/shared-validation';
import type { UserActor } from '../../common/auth/actor';
import { canSeeClient, type PolicyCaller } from '../../common/auth/policies';
import { assertNotStaffPhone } from '../../common/auth/staff-phone';
import { AppError } from '../../common/errors/app-error';
import { validationMessage } from '../../common/errors/messages';
import { isUniqueViolation } from '../../common/errors/prisma-errors';
import { assertSameRequest, replayed, type IdempotentResponse } from '../../common/idempotency/idempotency';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { LOCKING_TX, type Db, type Tx } from '../orders/support/tx';
import { PricingService } from '../pricing/pricing.service';

/** The fields `PATCH /clients/:id` may change, as stored (b1208: and the second number). */
interface EditableFields {
  name: string;
  phone: string;
  notes: string | null;
  secondPhone: string | null;
}

/** The customer columns every answer carries (`ClientDto` without the addresses). */
const CLIENT_SELECT = { id: true, name: true, phone: true, secondPhone: true, area: true, notes: true } satisfies Prisma.ClientSelect;

/** b1208 (contacts §2.6): 400 VALIDATION_FAILED on `secondPhone` with a field code (INVALID_PHONE, SAME_AS_MAIN). */
function secondPhoneProblem(code: Extract<ValidationCode, 'INVALID_PHONE' | 'SAME_AS_MAIN'>): AppError {
  return new AppError('VALIDATION_FAILED', { fields: [{ path: 'secondPhone', code, message: validationMessage(code) }] });
}

/** b1208: the second number a body sends, normalised (a Pakistani mobile), else 400 `INVALID_PHONE` on the field. */
function normalizedSecondPhone(raw: string): string {
  const e164 = normalizePkPhone(raw);
  if (!e164) throw secondPhoneProblem('INVALID_PHONE');
  return e164;
}

/** A row of `GET /clients`: the ClientDto plus the free-text fields installed 0.1.0 apps still read. */
export interface ClientRow extends ClientDto {
  /** Legacy free-text address (installed apps); new apps use `addresses`. */
  address: string | null;
  /** Legacy, no longer written. */
  city: string | null;
}

/** `POST /clients`: the contract's result, plus `id`, `name` and `phone` for the installed app. */
export type ClientCreateResponse = ClientCreateResult & { id: string; name: string; phone: string };

interface LiveAddressRow {
  id: string;
  client_id: string;
  label: string;
  lat: number;
  lng: number;
  zone_id: string | null;
  zone_name: string | null;
  priced: boolean;
}

function priceStatusOf(row: LiveAddressRow): PriceStatus {
  if (!row.zone_id) return 'OUTSIDE';
  return row.priced ? 'SET' : 'NOT_SET';
}

function toAddressDto(row: LiveAddressRow): ClientAddressDto {
  return {
    id: row.id,
    label: row.label,
    lat: row.lat,
    lng: row.lng,
    zone: row.zone_id ? { id: row.zone_id, name: row.zone_name as string } : null,
    priceStatus: priceStatusOf(row),
  };
}

/** A blocked pin answers 422 with its own code (API_CONTRACT §7.4 rule 3). */
function assertServiceable(quote: LocationQuote): asserts quote is LocationQuote & { zone: IdName; price: NonNullable<LocationQuote['price']> } {
  if (quote.blockCode === 'PRICING_ZONE_NOT_COVERED') throw new AppError('PRICING_ZONE_NOT_COVERED');
  if (quote.blockCode === 'PRICING_PRICE_NOT_SET' || !quote.zone || !quote.price) {
    throw new AppError('PRICING_PRICE_NOT_SET', { zoneId: quote.zone?.id ?? '', zoneName: quote.zone?.name ?? '' });
  }
}

/**
 * Customers (API_CONTRACT §7.4): a distributor's own data. Phones are stored normalised and unique
 * within the distributor; an address must be covered by an active zone with this distributor's price.
 * Adding a customer or an address writes no audit row (Appendix B); from Inc 2 an edit writes
 * `client.update`. b1208 (change 7, contacts §2.6): an optional second number, a Pakistani mobile that is
 * never the main one and never a staff number, not unique across customers.
 */
@Injectable()
export class ClientsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
    private readonly audit: AuditLogService,
  ) {}

  /** `GET /clients` (a bare array, newest first), each address with its live zone and price status. */
  async list(distributorId: string): Promise<ClientRow[]> {
    const clients = await this.prisma.client.findMany({
      where: { distributorId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, name: true, phone: true, secondPhone: true, area: true, notes: true, address: true, city: true },
    });
    if (clients.length === 0) return [];
    const byClient = new Map<string, ClientAddressDto[]>();
    for (const row of await this.liveAddresses(this.prisma, distributorId)) {
      const list = byClient.get(row.client_id) ?? [];
      list.push(toAddressDto(row));
      byClient.set(row.client_id, list);
    }
    return clients.map((client) => ({
      id: client.id,
      name: client.name,
      phone: client.phone,
      secondPhone: client.secondPhone,
      area: client.area,
      notes: client.notes,
      addresses: byClient.get(client.id) ?? [],
      address: client.address,
      city: client.city,
    }));
  }

  /**
   * `POST /clients` (DISTRIBUTOR exact, Idempotency-Key). In order: the key (a retry gets the first
   * customer back, compared on name, phone and, from b1208, the second number); the phone (400
   * CLIENT_PHONE_INVALID); b1208: the second number, when sent (400 `secondPhone` INVALID_PHONE or
   * SAME_AS_MAIN, 409 CLIENT_PHONE_IS_STAFF `{ field: 'secondPhone' }`); unique within the distributor (409
   * CLIENT_PHONE_EXISTS, checked again under the distributor-row lock); with an address, its coverage (422).
   * The customer and the address are saved in one transaction.
   */
  async create(
    distributorId: string,
    body: CreateClientInput,
    key: string | undefined,
  ): Promise<ClientCreateResponse | IdempotentResponse<ClientCreateResponse>> {
    if (key) {
      const existing = await this.prisma.client.findUnique({
        where: { distributorId_clientRequestId: { distributorId, clientRequestId: key } },
        select: { id: true },
      });
      if (existing) return replayed(await this.replay(distributorId, existing.id, body));
    }

    const phone = normalizePkPhone(body.phone);
    if (!phone) throw new AppError('CLIENT_PHONE_INVALID');
    const secondPhone = body.secondPhone === undefined ? null : normalizedSecondPhone(body.secondPhone);
    if (secondPhone !== null) {
      if (secondPhone === phone) throw secondPhoneProblem('SAME_AS_MAIN');
      await assertNotStaffPhone(this.prisma, secondPhone, 'secondPhone');
    }
    await this.assertPhoneFree(this.prisma, distributorId, phone);

    let quote: LocationQuote | null = null;
    if (body.address) {
      quote = await this.pricing.quoteLocation(distributorId, body.address);
      assertServiceable(quote);
    }

    let created: { clientId: string; addressId: string | null };
    try {
      created = await this.prisma.$transaction(async (tx) => {
        // Two adds of one number at the same moment: the second waits here, then sees the first.
        await tx.$queryRaw`SELECT id FROM distributors WHERE id = ${distributorId}::uuid FOR UPDATE`;
        await this.assertPhoneFree(tx, distributorId, phone);
        const client = await tx.client.create({
          data: {
            distributorId,
            name: body.name,
            phone,
            secondPhone,
            area: body.area ?? null,
            notes: body.notes ?? null,
            address: body.legacyAddressText ?? null,
            clientRequestId: key ?? null,
          },
          select: { id: true },
        });
        const addressId = body.address && quote?.zone ? await this.insertAddress(tx, client.id, body.address, quote.zone.id) : null;
        return { clientId: client.id, addressId };
      }, LOCKING_TX);
    } catch (error) {
      if (key && isUniqueViolation(error, 'clients_distributor_id_client_request_id_key')) {
        const first = await this.prisma.client.findUnique({
          where: { distributorId_clientRequestId: { distributorId, clientRequestId: key } },
          select: { id: true },
        });
        if (first) return replayed(await this.replay(distributorId, first.id, body));
      }
      if (isUniqueViolation(error, 'clients_distributor_id_phone_key')) await this.assertPhoneFree(this.prisma, distributorId, phone);
      throw error;
    }

    const client = await this.prisma.client.findUniqueOrThrow({ where: { id: created.clientId }, select: CLIENT_SELECT });
    const address =
      created.addressId && body.address && quote?.zone
        ? { id: created.addressId, label: body.address.label, lat: body.address.lat, lng: body.address.lng, zone: quote.zone }
        : null;
    return { id: client.id, name: client.name, phone: client.phone, client, address, price: quote?.price ?? null };
  }

  /**
   * b1208: the customer when the caller may see it (`canSeeClient`: the owning distributor, or the office reading),
   * else 404 CLIENT_NOT_FOUND. The contacts routes check this first (contacts §2.7).
   */
  async visibleClient(caller: PolicyCaller, clientId: string, access: 'read' | 'write'): Promise<{ id: string; distributorId: string }> {
    return canSeeClient(caller, await this.prisma.client.findUnique({ where: { id: clientId }, select: { id: true, distributorId: true } }), { access });
  }

  /** `GET /clients/:id/addresses`: the owner, or the office reading; each with its live zone and price. */
  async listAddresses(caller: PolicyCaller, clientId: string): Promise<ClientAddressDto[]> {
    const client = canSeeClient(caller, await this.prisma.client.findUnique({ where: { id: clientId }, select: { id: true, distributorId: true } }));
    return (await this.liveAddresses(this.prisma, client.distributorId, client.id)).map(toAddressDto);
  }

  /** `POST /clients/:id/addresses` (owner only): the same coverage check as adding a customer. */
  async addAddress(caller: PolicyCaller, clientId: string, body: ClientAddressInput): Promise<ClientAddressCreateResult> {
    const client = canSeeClient(
      caller,
      await this.prisma.client.findUnique({ where: { id: clientId }, select: { id: true, distributorId: true } }),
      { access: 'write' },
    );
    const quote = await this.pricing.quoteLocation(client.distributorId, body);
    assertServiceable(quote);
    const id = await this.prisma.$transaction((tx) => this.insertAddress(tx, client.id, body, quote.zone.id));
    return { id, label: body.label, lat: body.lat, lng: body.lng, zone: quote.zone, price: quote.price, ok: true };
  }

  /**
   * [Inc 2] `PATCH /clients/:id` (the owning distributor; API_CONTRACT §9.4) `{ name?, phone?, notes?,
   * secondPhone? }`. In order: the customer is the caller's (else 404 CLIENT_NOT_FOUND, as for an unknown id);
   * the phone (400 CLIENT_PHONE_INVALID); b1208: a second number sent (400 `secondPhone` INVALID_PHONE; 409
   * CLIENT_PHONE_IS_STAFF `{ field: 'secondPhone' }` when it changes); then, under the distributor-row lock
   * `POST /clients` takes, the phone is unique within the distributor (409 CLIENT_PHONE_EXISTS) and the change
   * is saved with its `client.update` audit row in one transaction. A body that changes nothing writes nothing.
   * Addresses are add-only (§7.4).
   *
   * b1208 (contacts §2.6) the second number: absent keeps it, except when the new main number equals it (an older
   * shop app moving the main number onto the second): then it is cleared; `null` or blank clears it; a number must
   * differ from the main number after the change, else 400 SAME_AS_MAIN and nothing is saved. b1208 (U-26.7): the
   * answer never carries `confirmationNeedsNewLink` any more: sends resolve the main number from the current one.
   */
  async update(actor: UserActor, clientId: string, body: UpdateClientInput): Promise<ClientUpdateResult> {
    const owned = canSeeClient(
      actor,
      await this.prisma.client.findUnique({ where: { id: clientId }, select: { id: true, distributorId: true, secondPhone: true } }),
      { access: 'write' },
    );
    const phone = body.phone === undefined ? undefined : normalizePkPhone(body.phone);
    if (phone === null) throw new AppError('CLIENT_PHONE_INVALID');
    // b1208: undefined = absent (keep), null = clear, else the new second number.
    const second = body.secondPhone === undefined || body.secondPhone === null ? body.secondPhone : normalizedSecondPhone(body.secondPhone);
    // A number the customer already has is not checked again: a saved one that became staff later stays (edge 4).
    if (second && second !== owned.secondPhone) await assertNotStaffPhone(this.prisma, second, 'secondPhone');

    try {
      await this.prisma.$transaction(async (tx): Promise<void> => {
        // The lock POST /clients takes: an add and an edit to one number can't both pass the check.
        await tx.$queryRaw`SELECT id FROM distributors WHERE id = ${owned.distributorId}::uuid FOR UPDATE`;
        const current = await tx.client.findUniqueOrThrow({
          where: { id: clientId },
          select: { name: true, phone: true, notes: true, secondPhone: true },
        });
        const before: EditableFields = { name: current.name, phone: current.phone, notes: current.notes, secondPhone: current.secondPhone };
        // A parallel edit changed the stored second number since the check above skipped this one as unchanged: check it
        // now, under the lock, so a staff number is never saved anew.
        if (second && second !== before.secondPhone && second === owned.secondPhone) await assertNotStaffPhone(tx, second, 'secondPhone');
        const afterPhone = phone ?? before.phone;
        const afterSecond = second === undefined ? (before.secondPhone === afterPhone ? null : before.secondPhone) : second;
        if (afterSecond !== null && afterSecond === afterPhone) throw secondPhoneProblem('SAME_AS_MAIN');
        const after: EditableFields = {
          name: body.name ?? before.name,
          phone: afterPhone,
          notes: body.notes === undefined ? before.notes : body.notes,
          secondPhone: afterSecond,
        };
        const changed = (Object.keys(before) as Array<keyof EditableFields>).filter((key) => before[key] !== after[key]);
        if (changed.length === 0) return;
        if (after.phone !== before.phone) await this.assertPhoneFree(tx, owned.distributorId, after.phone, clientId);
        await tx.client.update({
          where: { id: clientId },
          data: { name: after.name, phone: after.phone, notes: after.notes, secondPhone: after.secondPhone },
        });
        await this.audit.record(
          {
            action: 'client.update',
            actor,
            resourceType: 'client',
            resourceId: clientId,
            distributorId: owned.distributorId,
            before: Object.fromEntries(changed.map((key) => [key, before[key]])),
            after: Object.fromEntries(changed.map((key) => [key, after[key]])),
            diff: { client: after.name, changed },
          },
          tx,
        );
      }, LOCKING_TX);
    } catch (error) {
      if (phone && isUniqueViolation(error, 'clients_distributor_id_phone_key')) {
        await this.assertPhoneFree(this.prisma, owned.distributorId, phone, clientId);
      }
      throw error;
    }

    const client = await this.prisma.client.findUniqueOrThrow({ where: { id: clientId }, select: CLIENT_SELECT });
    const addresses = (await this.liveAddresses(this.prisma, owned.distributorId, clientId)).map(toAddressDto);
    return { ...client, addresses };
  }

  // ---------- internals ----------

  /** 409 CLIENT_PHONE_EXISTS when another customer of the distributor has `phone` (`exceptClientId` aside). */
  private async assertPhoneFree(db: Db, distributorId: string, phone: string, exceptClientId?: string): Promise<void> {
    const existing = await db.client.findFirst({
      where: { distributorId, phone, ...(exceptClientId ? { id: { not: exceptClientId } } : {}) },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true },
    });
    if (existing) throw new AppError('CLIENT_PHONE_EXISTS', { clientId: existing.id, name: existing.name });
  }

  private async insertAddress(tx: Tx, clientId: string, address: ClientAddressInput, zoneId: string): Promise<string> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO client_addresses (id, client_id, label, location, zone_id, created_at)
      VALUES (gen_random_uuid(), ${clientId}::uuid, ${address.label},
              ST_SetSRID(ST_MakePoint(${address.lng}, ${address.lat}), 4326), ${zoneId}::uuid, (now() AT TIME ZONE 'UTC'))
      RETURNING id`;
    return rows[0].id;
  }

  /**
   * Addresses with the zone covering each pin now (active zones only, the one lookup rule) and this
   * distributor's price there: one query, never the stored `zone_id` (API_CONTRACT §7.4).
   */
  private liveAddresses(db: Db, distributorId: string, clientId?: string): Promise<LiveAddressRow[]> {
    const onlyClient = clientId ? Prisma.sql`AND a.client_id = ${clientId}::uuid` : Prisma.empty;
    return db.$queryRaw<LiveAddressRow[]>`
      SELECT a.id, a.client_id, a.label, ST_Y(a.location) AS lat, ST_X(a.location) AS lng,
             z.id AS zone_id, z.name AS zone_name, (p.id IS NOT NULL) AS priced
      FROM client_addresses a
      JOIN clients c ON c.id = a.client_id
      LEFT JOIN LATERAL (
        SELECT zz.id, zz.name FROM zones zz
        WHERE zz.is_active AND ST_Covers(zz.polygon, a.location)
        ORDER BY ST_Area(zz.polygon), zz.created_at, zz.id
        LIMIT 1
      ) z ON TRUE
      LEFT JOIN distributor_zone_prices p ON p.distributor_id = c.distributor_id AND p.zone_id = z.id
      WHERE c.distributor_id = ${distributorId}::uuid ${onlyClient}
      ORDER BY a.created_at, a.id`;
  }

  /**
   * A retried `POST /clients`: the key fields (name, normalised phone and, from b1208, the normalised second
   * number; absent and null are equal) must match the first request (409 IDEMPOTENCY_CONFLICT otherwise); the
   * answer is the first customer, its first address and today's price there.
   */
  private async replay(distributorId: string, clientId: string, body: CreateClientInput): Promise<ClientCreateResponse> {
    const client = await this.prisma.client.findUniqueOrThrow({ where: { id: clientId }, select: CLIENT_SELECT });
    const secondPhone = body.secondPhone === undefined ? null : (normalizePkPhone(body.secondPhone) ?? body.secondPhone);
    assertSameRequest(
      { name: client.name, phone: client.phone, secondPhone: client.secondPhone },
      { name: body.name, phone: normalizePkPhone(body.phone) ?? body.phone, secondPhone },
      ['name', 'phone', 'secondPhone'],
    );
    const first = (await this.liveAddresses(this.prisma, distributorId, clientId))[0];
    let address: ClientCreateResult['address'] = null;
    let price: ClientCreateResult['price'] = null;
    if (first) {
      const quote = await this.pricing.quoteLocation(distributorId, { lat: first.lat, lng: first.lng });
      price = quote.price;
      const stored = await this.prisma.clientAddress.findUnique({ where: { id: first.id }, select: { zone: { select: { id: true, name: true } } } });
      const zone = quote.zone ?? stored?.zone ?? null;
      address = zone ? { id: first.id, label: first.label, lat: first.lat, lng: first.lng, zone } : null;
    }
    return { id: client.id, name: client.name, phone: client.phone, client, address, price };
  }
}
