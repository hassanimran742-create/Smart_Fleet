/**
 * b1208 (change 7): a customer's "other people" (contacts.md §2.7.3). The only writer of `client_contacts`.
 *
 * A driver adds one at the door ("Someone else"), or the office does, through the confirmation recipients
 * (`ConfirmationRecipientsService.resolve`, S2); the shop sees and removes them (`GET`/`DELETE
 * /clients/:id/contacts`, S4). At most 10 are active per customer: the least recently used is archived to make
 * room. Rows are archived, never deleted. Never money. b1208 review (SRV-5): an answer from a number that is no
 * longer the customer's own is credited to the person saved with it, else to a new archived row named by the number
 * (`creditedPerson`).
 *
 * Lock order everywhere: the confirmation row, then the client row, then contact rows (PATCH /clients locks the
 * distributor then the client and never a confirmation, so no cycle).
 */
import { Injectable } from '@nestjs/common';
import type { ClientContact, ConfirmationResponse } from '@prisma/client';
import type { ClientContactDto } from '@smartfleet/shared-types';
import { formatNo, formatPkPhone } from '@smartfleet/shared-utils';
import type { UserActor } from '../../common/auth/actor';
import { staffPhones } from '../../common/auth/staff-phone';
import { AppError } from '../../common/errors/app-error';
import { alreadyApplied, type IdempotentResponse } from '../../common/idempotency/idempotency';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { LOCKING_TX, type Db, type Tx } from '../orders/support/tx';

/** The most active other people per customer (contacts.md §2.1 decision 2). */
export const CLIENT_CONTACTS_MAX = 10;

/** What {@link ClientContactsService.findOrCreate} did. */
export interface FoundContact {
  contact: ClientContact;
  /** A new row was inserted. */
  created: boolean;
  /** An archived row came back (with the newly typed name). */
  revived: boolean;
}

export interface FindOrCreateContactInput {
  clientId: string;
  /** The client's distributor (`client_contacts.distributor_id`, no foreign key). */
  distributorId: string;
  /** Trimmed, 1–80 characters (the schema checks it). Kept as it is for an active contact. */
  name: string;
  /** A Pakistani mobile in E.164, already normalised and checked against staff numbers by the caller. */
  phoneE164: string;
  /** The driver or office user who picked or added the person. */
  actor: UserActor;
  /** The order whose link is being sent, for the audit row. */
  orderId: string | null;
}

/** The client row the service locks: its name goes into the audit rows. */
interface LockedClient {
  id: string;
  name: string;
}

@Injectable()
export class ClientContactsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  /**
   * Finds or saves the person with this number on the customer (contacts.md §2.7.3), in the caller's transaction:
   * 1. locks the client row (`FOR UPDATE`), which serialises the 10-person cap;
   * 2. an active row for (client, number) is reused as it is (its saved name stays), `last_used_at = now()`;
   *    an archived one is revived with the new name, audit `client.contact_add` `revived: true` (b1208 review SRV-5:
   *    a row kept only to credit an answer, `creditedPerson`, is saved as new: `revived: false`, its adder this actor);
   * 3. else inserts one (`ON CONFLICT DO NOTHING`, then re-read), audit `client.contact_add` `revived: false`;
   * 4. when more than 10 are active, archives the extra ones with the oldest `COALESCE(last_used_at, created_at)`,
   *    never the one just used (no audit: a list tidy-up; the row stays).
   */
  async findOrCreate(tx: Tx, p: FindOrCreateContactInput): Promise<FoundContact> {
    const client = await this.lockClient(tx, p.clientId);
    const name = p.name.trim();
    const now = new Date();
    const existing = await tx.clientContact.findUnique({
      where: { clientId_phoneE164: { clientId: p.clientId, phoneE164: p.phoneE164 } },
    });
    if (existing && existing.archivedAt === null) {
      const contact = await tx.clientContact.update({ where: { id: existing.id }, data: { lastUsedAt: now } });
      return { contact, created: false, revived: false };
    }
    let contact: ClientContact;
    let created = false;
    // b1208 review (SRV-5): a row kept only to credit an answer (`creditedPerson`: archived, no adder, never used) is
    // saved by this actor now for the first time: a new person, not one saved again.
    const creditOnly = existing !== null && existing.addedByUserId === null && existing.lastUsedAt === null;
    if (existing) {
      contact = await tx.clientContact.update({
        where: { id: existing.id },
        data: { archivedAt: null, name, lastUsedAt: now, ...(creditOnly ? { addedByUserId: p.actor.userId } : {}) },
      });
      created = creditOnly;
    } else {
      const inserted = await tx.clientContact.createMany({
        data: [
          {
            clientId: p.clientId,
            distributorId: p.distributorId,
            name,
            phoneE164: p.phoneE164,
            addedByUserId: p.actor.userId,
            lastUsedAt: now,
          },
        ],
        skipDuplicates: true,
      });
      created = inserted.count === 1;
      contact = await tx.clientContact.findUniqueOrThrow({
        where: { clientId_phoneE164: { clientId: p.clientId, phoneE164: p.phoneE164 } },
      });
    }
    const revived = existing !== null && !creditOnly;
    if (created || revived) {
      await this.audit.record(
        {
          action: 'client.contact_add',
          actor: p.actor,
          resourceType: 'client',
          resourceId: p.clientId,
          distributorId: p.distributorId,
          after: { contactId: contact.id, name: contact.name, phone: contact.phoneE164 },
          diff: { client: client.name, contact: contact.name, revived, orderId: p.orderId, no: await this.orderNo(tx, p.orderId) },
        },
        tx,
      );
    }
    await this.capActive(tx, p.clientId, contact.id);
    return { contact, created, revived };
  }

  /**
   * b1208 review (SRV-5 = OWN-6 = SEC-2; owner rule 7): the person an answer is credited to when it came from a number
   * that is no longer the customer's own (`recordAnswerTx`, in its transaction, after the confirmation lock): the
   * person saved with that number on the customer (active or archived) as they are; else a new ARCHIVED row named by
   * the number, with no adder and no use. An OTHER recipient must name a person (confirmation_recipients_kind_chk), and
   * this row only keeps who answered: never listed or searched, not counted in the 10, no audit (nobody saved anyone).
   * Typing the number later as "Someone else" revives it under the typed name. `named` is false for such a row (a
   * person nobody named: the answer shows the number only).
   */
  async creditedPerson(tx: Tx, p: { clientId: string; distributorId: string; phoneE164: string }): Promise<{ contact: ClientContact; named: boolean }> {
    const where = { clientId_phoneE164: { clientId: p.clientId, phoneE164: p.phoneE164 } };
    let contact = await tx.clientContact.findUnique({ where });
    if (!contact) {
      await tx.clientContact.createMany({
        data: [
          {
            clientId: p.clientId,
            distributorId: p.distributorId,
            name: formatPkPhone(p.phoneE164, 'local'),
            phoneE164: p.phoneE164,
            addedByUserId: null,
            lastUsedAt: null,
            archivedAt: new Date(),
          },
        ],
        skipDuplicates: true,
      });
      contact = await tx.clientContact.findUniqueOrThrow({ where });
    }
    return { contact, named: contact.addedByUserId !== null || contact.lastUsedAt !== null };
  }

  /** Saves what an other person answered (the single answer writer, `recordAnswerTx`, calls it in its transaction). */
  async recordAnswer(tx: Tx, contactId: string, p: { answer: ConfirmationResponse; at: Date; orderId: string }): Promise<void> {
    await tx.clientContact.update({
      where: { id: contactId },
      data: { lastAnswer: p.answer, lastAnsweredAt: p.at, lastAnswerOrderId: p.orderId },
    });
  }

  /**
   * `GET /clients/:id/contacts` (the route checks who may see the customer): the active people, newest use first
   * (`COALESCE(last_used_at, created_at) DESC, id`), with who added them, their last answer and whether the number
   * now belongs to a staff login. At most 10 by construction.
   */
  async list(clientId: string, db: Db = this.prisma): Promise<ClientContactDto[]> {
    const rows = await db.clientContact.findMany({ where: { clientId, archivedAt: null } });
    rows.sort((a, b) => {
      const at = (a.lastUsedAt ?? a.createdAt).getTime();
      const bt = (b.lastUsedAt ?? b.createdAt).getTime();
      if (at !== bt) return bt - at;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    const userIds = [...new Set(rows.map((row) => row.addedByUserId).filter((id): id is string => !!id))];
    const orderIds = [...new Set(rows.map((row) => row.lastAnswerOrderId).filter((id): id is string => !!id))];
    const [users, orders, staff] = await Promise.all([
      userIds.length ? db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : Promise.resolve([]),
      orderIds.length
        ? db.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, orderNo: true, distributor: { select: { code: true } } } })
        : Promise.resolve([]),
      staffPhones(db, rows.map((row) => row.phoneE164)),
    ]);
    const userById = new Map(users.map((user) => [user.id, user]));
    const orderById = new Map(orders.map((order) => [order.id, formatNo(order.distributor.code ?? null, 'ORDER', order.orderNo)]));
    return rows.map((row) => {
      const addedBy = row.addedByUserId ? userById.get(row.addedByUserId) : undefined;
      return {
        id: row.id,
        name: row.name,
        phoneE164: row.phoneE164,
        addedBy: addedBy ? { id: addedBy.id, name: addedBy.name } : null,
        addedAt: row.createdAt.toISOString(),
        lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
        lastAnswer:
          row.lastAnswer && row.lastAnsweredAt
            ? {
                answer: row.lastAnswer,
                at: row.lastAnsweredAt.toISOString(),
                orderShortCode: row.lastAnswerOrderId ? orderById.get(row.lastAnswerOrderId) ?? null : null,
              }
            : null,
        staff: staff.has(row.phoneE164),
      };
    });
  }

  /**
   * `DELETE /clients/:id/contacts/:contactId` (the route checks the owning distributor first): archives the person
   * in one transaction, audit `client.contact_remove` (`before { contactId, name, phone }`, `diff { client, contact }`).
   * A contact of another customer or an unknown one is 404 NOT_FOUND; one already archived answers 200 with
   * `X-Already-Applied`. Answers the remaining people. Recipients already made for pending links keep working.
   */
  async remove(p: { clientId: string; contactId: string; actor: UserActor }): Promise<ClientContactDto[] | IdempotentResponse<ClientContactDto[]>> {
    return this.prisma.$transaction(async (tx) => {
      const client = await this.lockClient(tx, p.clientId);
      const contact = await tx.clientContact.findFirst({ where: { id: p.contactId, clientId: p.clientId } });
      if (!contact) throw new AppError('NOT_FOUND');
      if (contact.archivedAt !== null) return alreadyApplied(await this.list(p.clientId, tx));
      const archived = await tx.clientContact.updateMany({
        where: { id: contact.id, clientId: p.clientId, archivedAt: null },
        data: { archivedAt: new Date() },
      });
      if (archived.count === 0) return alreadyApplied(await this.list(p.clientId, tx));
      await this.audit.record(
        {
          action: 'client.contact_remove',
          actor: p.actor,
          resourceType: 'client',
          resourceId: p.clientId,
          distributorId: contact.distributorId,
          before: { contactId: contact.id, name: contact.name, phone: contact.phoneE164 },
          diff: { client: client.name, contact: contact.name },
        },
        tx,
      );
      return this.list(p.clientId, tx);
    }, LOCKING_TX);
  }

  /** Locks the client row; an unknown client is CLIENT_NOT_FOUND. */
  private async lockClient(tx: Tx, clientId: string): Promise<LockedClient> {
    const rows = await tx.$queryRaw<LockedClient[]>`SELECT id, name FROM clients WHERE id = ${clientId}::uuid FOR UPDATE`;
    if (!rows[0]) throw new AppError('CLIENT_NOT_FOUND');
    return rows[0];
  }

  /** Keeps at most 10 active people: archives the extras with the oldest use, never `keepId`. */
  private async capActive(tx: Tx, clientId: string, keepId: string): Promise<void> {
    await tx.$executeRaw`
      UPDATE client_contacts SET archived_at = (now() AT TIME ZONE 'UTC')
      WHERE id IN (
        SELECT id FROM client_contacts
        WHERE client_id = ${clientId}::uuid AND archived_at IS NULL AND id <> ${keepId}::uuid
        ORDER BY COALESCE(last_used_at, created_at) DESC, id DESC
        OFFSET ${CLIENT_CONTACTS_MAX - 1}
      )`;
  }

  /** The order's short code ("AG-0142") for the audit row; null without an order. */
  private async orderNo(tx: Tx, orderId: string | null): Promise<string | null> {
    if (!orderId) return null;
    const order = await tx.order.findUnique({ where: { id: orderId }, select: { orderNo: true, distributor: { select: { code: true } } } });
    return order ? formatNo(order.distributor.code ?? null, 'ORDER', order.orderNo) : null;
  }
}
