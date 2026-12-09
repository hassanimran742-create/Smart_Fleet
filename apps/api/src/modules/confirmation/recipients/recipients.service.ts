/**
 * b1208 (change 7, contacts §2.4.2, §2.8, §2.12; U-21): who a confirmation link goes to.
 *
 * One `confirmation_recipients` row per (confirmation, number), with two derived tokens (SMS-class and
 * SHARE-class; only their sha256 is stored). The server, never the app, decides who a number is: the customer's
 * main number → MAIN, the second number → SECOND, a person saved on the customer → OTHER, else (only from NEW) a
 * new other person, saved through `ClientContactsService`. A staff login's number is refused for every kind, the
 * main number included (409 CLIENT_PHONE_IS_STAFF), before anything is written.
 *
 * The picker's rows (`ConfirmationView.recipientOptions`) come from `optionsFor`; who answered
 * (`ConfirmationView.answeredBy`, the problem case's context) from `answeredBy`. Never money.
 *
 * b1208 review (SRV-5 = OWN-6 = SEC-2): a row's kind follows the customer's CURRENT numbers, not its first use: a send
 * gives an existing row the kind it resolves to now (`ensureRecipient`), and an answer is credited by the numbers at
 * answer time (`creditForAnswer`). Each change keeps the row's id and tokens and writes `confirmation.recipient_kind`.
 */
import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import {
  ConfirmationAnswerSource,
  ConfirmationRecipientKind,
  ConfirmationStatus,
  UserRole,
  type ClientContact,
  type ConfirmationRecipient,
  type Prisma,
} from '@prisma/client';
import type {
  ConfirmationAnsweredBy,
  ConfirmationRecipientInput,
  ConfirmationRecipientOption,
  ConfirmSendChannel,
} from '@smartfleet/shared-types';
import { formatPkPhone, normalizePkPhone } from '@smartfleet/shared-utils';
import { systemActor, type Actor, type UserActor } from '../../../common/auth/actor';
import { assertNotStaffPhone, staffPhones } from '../../../common/auth/staff-phone';
import { AppError } from '../../../common/errors/app-error';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { ClientContactsService } from '../../clients/client-contacts.service';
import { MessagingServiceImpl } from '../../messaging/messaging.service';
import { ConfirmationAccess, effectiveStatus, isTripDriver, LOCKING_TX, tripOpen } from '../confirmation-access';
import { readSnapshot } from '../confirmation-snapshot';
import { confirmLinkSecret, recipientTokenHashes } from '../confirmation-token';
import { sendChannelOf } from '../send-log';

type Db = Prisma.TransactionClient | PrismaService;

/** The customer as the recipients read it. */
export interface RecipientClient {
  id: string;
  name: string;
  phone: string;
  secondPhone: string | null;
}

/** The (locked) confirmation a recipient belongs to. */
export interface RecipientConfirmation {
  id: string;
  orderId: string;
  distributorId: string;
  tokenVersion: number;
}

export interface ResolvedRecipient {
  row: ConfirmationRecipient;
  /** A person was saved (new or revived) on the customer by this pick. */
  contactCreated: boolean;
}

/** The picker's rows and the row to start on. */
export interface RecipientOptions {
  options: ConfirmationRecipientOption[];
  defaultKey: string | null;
}

@Injectable()
export class ConfirmationRecipientsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contacts: ClientContactsService,
    private readonly messaging: MessagingServiceImpl,
    private readonly access: ConfirmationAccess,
    private readonly audit: AuditLogService,
  ) {}

  /**
   * `POST /orders/:id/confirmation/recipients` (contacts §2.8, U-21, U-24): resolves and saves who the link should go
   * to, without sending anything (the phone's "Someone else" sheet shows refusals under its fields). One transaction:
   * the confirmation row lock; the link not open → 409 CONFIRM_CLOSED; a driver whose trip closed → 409
   * SCAN_TRIP_CLOSED; then {@link resolve}. Answers the picked row as a `ConfirmationRecipientOption`.
   */
  async pick(orderId: string, input: ConfirmationRecipientInput, actor: UserActor): Promise<ConfirmationRecipientOption> {
    const { order, confirmation } = await this.access.findForCaller(orderId, actor);
    if (actor.role === UserRole.DRIVER && !isTripDriver(actor, order)) throw new AppError('NOT_FOUND');
    if (actor.role !== UserRole.DRIVER && actor.role !== UserRole.SUPER_ADMIN) throw new AppError('PERMISSION_DENIED');
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.access.lockConfirmation(tx, confirmation.id);
      if (effectiveStatus(locked) !== ConfirmationStatus.PENDING) throw new AppError('CONFIRM_CLOSED');
      if (actor.role === UserRole.DRIVER && !tripOpen(await this.access.orderOf(tx, order.id))) throw new AppError('SCAN_TRIP_CLOSED');
      const client = await tx.client.findUniqueOrThrow({ where: { id: order.clientId }, select: { id: true, name: true, phone: true, secondPhone: true } });
      const target = { id: locked.id, orderId, distributorId: locked.distributorId, tokenVersion: locked.tokenVersion };
      const { row } = await this.resolve(tx, { confirmation: target, client, input, actor });
      const { options } = await this.optionsFor(tx, { confirmation: target, client });
      const option = options.find((candidate) => candidate.phoneE164 === row.phoneE164);
      if (option) return option;
      // Not listed (a person whose number is the main or second one is listed under that kind): the row itself.
      return {
        key: row.kind === ConfirmationRecipientKind.OTHER ? (row.clientContactId ?? row.id) : row.kind,
        kind: row.kind,
        contactId: row.clientContactId,
        name: row.kind === ConfirmationRecipientKind.MAIN ? client.name : row.name,
        phoneE164: row.phoneE164,
        phoneDisplay: formatPkPhone(row.phoneE164, 'local'),
        blocked: null,
        smsOk: await this.messaging.smsAvailable(row.phoneE164),
        lastAnswer: null,
        sent: null,
      };
    }, LOCKING_TX);
  }

  /**
   * A send's recipient (contacts §2.4.2), inside the caller's transaction, after it locked the confirmation row and
   * checked the link is open. Throws 400 CLIENT_PHONE_INVALID `{ field: 'phone' }` (not a mobile), 409
   * CONFLICT_STALE_STATE (no second number, or the person was removed), 409 CLIENT_PHONE_IS_STAFF `{ field: 'phone' }`.
   */
  async resolve(
    tx: Prisma.TransactionClient,
    p: { confirmation: RecipientConfirmation; client: RecipientClient; input: ConfirmationRecipientInput; actor: UserActor },
  ): Promise<ResolvedRecipient> {
    const { client, input } = p;
    const main = normalizePkPhone(client.phone);
    const second = client.secondPhone ? normalizePkPhone(client.secondPhone) : null;
    let phone: string;
    let name: string | null = null;
    switch (input.kind) {
      case 'MAIN':
        if (!main) throw new AppError('CLIENT_PHONE_INVALID', { field: 'phone' });
        phone = main;
        break;
      case 'SECOND':
        if (!second) throw new AppError('CONFLICT_STALE_STATE');
        phone = second;
        break;
      case 'OTHER': {
        const contact = await tx.clientContact.findFirst({ where: { id: input.contactId, clientId: client.id, archivedAt: null } });
        if (!contact) throw new AppError('CONFLICT_STALE_STATE');
        phone = contact.phoneE164;
        name = contact.name;
        break;
      }
      case 'NEW': {
        const e164 = normalizePkPhone(input.phone);
        if (!e164) throw new AppError('CLIENT_PHONE_INVALID', { field: 'phone' });
        phone = e164;
        name = input.name.trim();
        break;
      }
      default:
        throw new AppError('VALIDATION_FAILED', { fields: [] });
    }

    // The server decides who the number is: main, second, else another person.
    const kind = kindOfNumber(phone, client);
    // Before anything is written: a staff number is never saved as a person and never gets a link.
    await assertNotStaffPhone(tx, phone, 'phone');

    let contact: ClientContact | null = null;
    let contactCreated = false;
    if (kind === ConfirmationRecipientKind.OTHER) {
      const found = await this.contacts.findOrCreate(tx, {
        clientId: client.id,
        distributorId: p.confirmation.distributorId,
        name: name ?? phone,
        phoneE164: phone,
        actor: p.actor,
        orderId: p.confirmation.orderId,
      });
      contact = found.contact;
      contactCreated = found.created || found.revived;
    }
    const row = await this.ensureRecipient(tx, {
      confirmation: p.confirmation,
      kind,
      phoneE164: phone,
      contact,
      createdByUserId: p.actor.userId,
      actor: p.actor,
    });
    return { row, contactCreated };
  }

  /**
   * The recipient row of a number on this confirmation (contacts §2.4.2 steps 5–6): the existing one, else a new one,
   * `ON CONFLICT DO NOTHING` and re-read; its hashes are re-derived when its link version is behind the confirmation's.
   * One token pair per number per confirmation.
   *
   * b1208 review (SRV-5 = OWN-6 = SEC-2; owner rules 4 and 7): an existing row whose kind is not the one just worked
   * out from the customer's current numbers takes that kind, person and name (its id and tokens stay; audit
   * `confirmation.recipient_kind`). This replaces contacts.md §2.4.2 step 5's "the first kind wins": a number keeps
   * answering as whoever it is now, not as whoever it was when the link was first sent.
   */
  async ensureRecipient(
    tx: Prisma.TransactionClient,
    p: {
      confirmation: RecipientConfirmation;
      kind: ConfirmationRecipientKind;
      phoneE164: string;
      contact: Pick<ClientContact, 'id' | 'name'> | null;
      createdByUserId: string | null;
      /** Who sends (for the audit of a kind change); a new confirmation's first row has none to change. */
      actor?: Actor;
    },
  ): Promise<ConfirmationRecipient> {
    const where = { confirmationId_phoneE164: { confirmationId: p.confirmation.id, phoneE164: p.phoneE164 } };
    let row = await tx.confirmationRecipient.findUnique({ where });
    if (row && row.kind !== p.kind) {
      row = await this.rekind(tx, row, {
        kind: p.kind,
        contactId: p.kind === ConfirmationRecipientKind.OTHER ? (p.contact?.id ?? null) : null,
        name: p.kind === ConfirmationRecipientKind.OTHER ? (p.contact?.name ?? null) : null,
        actor: p.actor ?? RECIPIENT_KIND_ACTOR,
        at: 'SEND',
      });
    }
    if (!row) {
      const id = randomUUID();
      const hashes = recipientTokenHashes(confirmLinkSecret(), p.confirmation.id, p.confirmation.tokenVersion, id);
      await tx.confirmationRecipient.createMany({
        data: [
          {
            id,
            confirmationId: p.confirmation.id,
            distributorId: p.confirmation.distributorId,
            kind: p.kind,
            clientContactId: p.kind === ConfirmationRecipientKind.OTHER ? (p.contact?.id ?? null) : null,
            phoneE164: p.phoneE164,
            name: p.kind === ConfirmationRecipientKind.OTHER ? (p.contact?.name ?? null) : null,
            tokenVersion: p.confirmation.tokenVersion,
            smsTokenHash: hashes.sms,
            shareTokenHash: hashes.share,
            createdByUserId: p.createdByUserId,
          },
        ],
        skipDuplicates: true,
      });
      row = await tx.confirmationRecipient.findUniqueOrThrow({ where });
    }
    if (row.tokenVersion !== p.confirmation.tokenVersion) {
      const hashes = recipientTokenHashes(confirmLinkSecret(), p.confirmation.id, p.confirmation.tokenVersion, row.id);
      row = await tx.confirmationRecipient.update({
        where: { id: row.id },
        data: { tokenVersion: p.confirmation.tokenVersion, smsTokenHash: hashes.sms, shareTokenHash: hashes.share },
      });
    }
    return row;
  }

  /**
   * b1208 review (SRV-5 = OWN-6 = SEC-2; owner rules 4 and 7): the recipient an answer is credited to, in the answer's
   * transaction after the confirmation lock (`recordAnswerTx`, for link answers and text replies alike). Who the number
   * is NOW decides: the customer's current main number → MAIN, the current second number → SECOND, anything else →
   * OTHER (the person saved with that number, else an archived row named by the number, `creditedPerson`). A row
   * whose kind differs takes the credited kind (audit `confirmation.recipient_kind`), so the answered-by line, the
   * lists' `byOther`, the problem's context and the U-17 auto-close all read the credited kind. Returns the row as
   * credited.
   */
  async creditForAnswer(
    tx: Prisma.TransactionClient,
    p: { recipient: ConfirmationRecipient; client: RecipientClient; actor: Actor },
  ): Promise<ConfirmationRecipient> {
    const kind = kindOfNumber(p.recipient.phoneE164, p.client);
    if (kind === p.recipient.kind) return p.recipient;
    if (kind !== ConfirmationRecipientKind.OTHER) {
      return this.rekind(tx, p.recipient, { kind, contactId: null, name: null, actor: p.actor, at: 'ANSWER' });
    }
    const credited = await this.contacts.creditedPerson(tx, { clientId: p.client.id, distributorId: p.recipient.distributorId, phoneE164: p.recipient.phoneE164 });
    return this.rekind(tx, p.recipient, {
      kind,
      contactId: credited.contact.id,
      name: credited.named ? credited.contact.name : null,
      actor: p.actor,
      at: 'ANSWER',
    });
  }

  /**
   * Gives an existing recipient row another kind, person and name (its id, number and tokens stay), under the
   * confirmation lock the caller holds, with the audit row `confirmation.recipient_kind` `{ no, recipientId, from,
   * to, at }` (no name and no number, as `confirmation.answer`), so the earlier kind stays in the history.
   */
  private async rekind(
    tx: Prisma.TransactionClient,
    row: ConfirmationRecipient,
    to: { kind: ConfirmationRecipientKind; contactId: string | null; name: string | null; actor: Actor; at: 'SEND' | 'ANSWER' },
  ): Promise<ConfirmationRecipient> {
    const updated = await tx.confirmationRecipient.update({
      where: { id: row.id },
      data: { kind: to.kind, clientContactId: to.contactId, name: to.name },
    });
    const confirmation = await tx.deliveryConfirmation.findUniqueOrThrow({ where: { id: row.confirmationId }, select: { orderId: true, snapshot: true } });
    await this.audit.record(
      {
        action: 'confirmation.recipient_kind',
        actor: to.actor,
        resourceType: 'Order',
        resourceId: confirmation.orderId,
        distributorId: row.distributorId,
        diff: { no: readSnapshot(confirmation.snapshot).orderNo, recipientId: row.id, from: row.kind, to: to.kind, at: to.at },
      },
      tx,
    );
    return updated;
  }

  /**
   * b1208 (contacts §2.4.6): a new link re-derives every recipient's tokens for the new version, in the rotation's
   * transaction, so every older link (primary and per recipient) stops working. Returns how many rows it changed.
   */
  async rederiveAll(tx: Prisma.TransactionClient, confirmationId: string, tokenVersion: number): Promise<number> {
    const rows = await tx.confirmationRecipient.findMany({ where: { confirmationId }, select: { id: true }, orderBy: { id: 'asc' } });
    for (const row of rows) {
      const hashes = recipientTokenHashes(confirmLinkSecret(), confirmationId, tokenVersion, row.id);
      await tx.confirmationRecipient.update({ where: { id: row.id }, data: { tokenVersion, smsTokenHash: hashes.sms, shareTokenHash: hashes.share } });
    }
    return rows.length;
  }

  /**
   * The picker's rows (contacts §2.8, U-21): MAIN; SECOND when set; then the active saved people, newest use first,
   * leaving out anyone whose number is the main or the second one. Each with why it is blocked (`INVALID_NUMBER`:
   * the main number isn't a mobile; `STAFF`), whether a text can reach it now (`smsOk`, U-22), an other person's last
   * answer, and this order's sends to that number. `defaultKey`: the last usable recipient used for this order, else
   * MAIN if usable, else SECOND if usable, else null (confirm D17).
   */
  async optionsFor(db: Db, p: { confirmation: RecipientConfirmation; client: RecipientClient }): Promise<RecipientOptions> {
    const { client } = p;
    const main = normalizePkPhone(client.phone);
    const second = client.secondPhone ? normalizePkPhone(client.secondPhone) : null;
    const people = (await db.clientContact.findMany({ where: { clientId: client.id, archivedAt: null } }))
      .filter((person) => person.phoneE164 !== main && person.phoneE164 !== second)
      .sort((a, b) => {
        const at = (a.lastUsedAt ?? a.createdAt).getTime();
        const bt = (b.lastUsedAt ?? b.createdAt).getTime();
        if (at !== bt) return bt - at;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
    const numbers = [main, second, ...people.map((person) => person.phoneE164)].filter((value): value is string => !!value);
    const [staff, sent, recipients] = await Promise.all([
      staffPhones(db, numbers),
      this.sentByNumber(db, p.confirmation.id),
      db.confirmationRecipient.findMany({ where: { confirmationId: p.confirmation.id }, select: { id: true, phoneE164: true, createdAt: true } }),
    ]);
    const smsOk = new Map<string, boolean>();
    for (const number of numbers) smsOk.set(number, await this.messaging.smsAvailable(number));

    const options: ConfirmationRecipientOption[] = [];
    options.push({
      key: 'MAIN',
      kind: ConfirmationRecipientKind.MAIN,
      contactId: null,
      name: client.name,
      phoneE164: main,
      phoneDisplay: formatPkPhone(client.phone, 'local'),
      blocked: main === null ? 'INVALID_NUMBER' : staff.has(main) ? 'STAFF' : null,
      smsOk: main !== null && !staff.has(main) && (smsOk.get(main) ?? false),
      lastAnswer: null,
      sent: main ? (sent.get(main) ?? null) : null,
    });
    if (second) {
      options.push({
        key: 'SECOND',
        kind: ConfirmationRecipientKind.SECOND,
        contactId: null,
        name: null,
        phoneE164: second,
        phoneDisplay: formatPkPhone(second, 'local'),
        blocked: staff.has(second) ? 'STAFF' : null,
        smsOk: !staff.has(second) && (smsOk.get(second) ?? false),
        lastAnswer: null,
        sent: sent.get(second) ?? null,
      });
    }
    for (const person of people) {
      options.push({
        key: person.id,
        kind: ConfirmationRecipientKind.OTHER,
        contactId: person.id,
        name: person.name,
        phoneE164: person.phoneE164,
        phoneDisplay: formatPkPhone(person.phoneE164, 'local'),
        blocked: staff.has(person.phoneE164) ? 'STAFF' : null,
        smsOk: !staff.has(person.phoneE164) && (smsOk.get(person.phoneE164) ?? false),
        lastAnswer: person.lastAnswer ?? null,
        sent: sent.get(person.phoneE164) ?? null,
      });
    }

    // The last usable recipient used for this order: picked (its row) or sent to, newest first.
    const usable = (phone: string) => options.find((option) => option.phoneE164 === phone && option.blocked === null);
    const lastUse = recipients
      .map((recipient) => {
        const sentAt = sent.get(recipient.phoneE164)?.lastAt;
        const at = Math.max(recipient.createdAt.getTime(), sentAt ? new Date(sentAt).getTime() : 0);
        return { phone: recipient.phoneE164, at };
      })
      .sort((a, b) => b.at - a.at);
    let defaultKey: string | null = null;
    for (const use of lastUse) {
      const option = usable(use.phone);
      if (option) {
        defaultKey = option.key;
        break;
      }
    }
    if (defaultKey === null) defaultKey = options.find((option) => (option.key === 'MAIN' || option.key === 'SECOND') && option.blocked === null)?.key ?? null;
    return { options, defaultKey };
  }

  /** This confirmation's addressed sends by number: how many, the newest time and its channel. */
  private async sentByNumber(db: Db, confirmationId: string): Promise<Map<string, NonNullable<ConfirmationRecipientOption['sent']>>> {
    const rows = await db.outboundMessage.findMany({
      where: { confirmationId, recipientId: { not: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { channel: true, provider: true, createdAt: true, sentAt: true, recipient: { select: { phoneE164: true } } },
    });
    const out = new Map<string, NonNullable<ConfirmationRecipientOption['sent']>>();
    for (const row of rows) {
      const phone = row.recipient?.phoneE164;
      if (!phone) continue;
      const seen = out.get(phone);
      if (seen) {
        seen.count += 1;
        continue;
      }
      out.set(phone, { count: 1, lastAt: (row.sentAt ?? row.createdAt).toISOString(), lastChannel: sendChannelOf(row) as ConfirmSendChannel | 'OTHER_APP' });
    }
    return out;
  }

  /**
   * Who answered and how (contacts §2.4.5): null until ANSWERED; the order's own link → kind null; else the
   * recipient's kind and number, with the customer's name for MAIN and the person's name for OTHER.
   */
  async answeredBy(
    db: Db,
    row: { status: ConfirmationStatus; answerSource: ConfirmationAnswerSource | null; answeredRecipientId: string | null },
    client: Pick<RecipientClient, 'name'>,
  ): Promise<ConfirmationAnsweredBy | null> {
    if (row.status !== ConfirmationStatus.ANSWERED || !row.answerSource) return null;
    if (!row.answeredRecipientId) return { kind: null, name: null, phoneE164: null, source: row.answerSource };
    const recipient = await db.confirmationRecipient.findUnique({
      where: { id: row.answeredRecipientId },
      select: { kind: true, name: true, phoneE164: true },
    });
    if (!recipient) return { kind: null, name: null, phoneE164: null, source: row.answerSource };
    return answeredByOf(recipient, row.answerSource, client.name);
  }
}

/** The audit actor of a kind change made without a known sender (not reached today: every send names its actor). */
const RECIPIENT_KIND_ACTOR = systemActor('confirm:recipient-kind');

/**
 * Who a number is on the customer now (contacts §2.4.2 step 2): the main number → MAIN, the second → SECOND, else
 * OTHER. Sends (`resolve`) and answers (`creditForAnswer`, b1208 review SRV-5) both use it.
 */
export function kindOfNumber(phoneE164: string, client: Pick<RecipientClient, 'phone' | 'secondPhone'>): ConfirmationRecipientKind {
  const main = normalizePkPhone(client.phone);
  const second = client.secondPhone ? normalizePkPhone(client.secondPhone) : null;
  if (main !== null && phoneE164 === main) return ConfirmationRecipientKind.MAIN;
  if (second !== null && phoneE164 === second) return ConfirmationRecipientKind.SECOND;
  return ConfirmationRecipientKind.OTHER;
}

/** `ConfirmationAnsweredBy` from a recipient row: the customer's name for MAIN, the person's for OTHER, none for SECOND. */
export function answeredByOf(
  recipient: { kind: ConfirmationRecipientKind; name: string | null; phoneE164: string } | null,
  source: ConfirmationAnswerSource,
  clientName: string,
): ConfirmationAnsweredBy {
  if (!recipient) return { kind: null, name: null, phoneE164: null, source };
  const name = recipient.kind === ConfirmationRecipientKind.MAIN ? clientName : recipient.kind === ConfirmationRecipientKind.OTHER ? recipient.name : null;
  return { kind: recipient.kind, name, phoneE164: recipient.phoneE164, source };
}
