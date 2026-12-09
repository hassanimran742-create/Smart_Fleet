import { Injectable } from '@nestjs/common';
import { CustodyType, CylinderEventType, CylinderState, DistributorStatus, Prisma, UserRole } from '@prisma/client';
import type { CylinderStateValue, FieldError, RegisterCylindersResult, StampedCylinderDto } from '@smartfleet/shared-types';
import { isTestMonthInRange, normalizeSerial, serialReadsAsOldNumber, type SerialForms } from '@smartfleet/shared-utils';
import type { CylinderStampsInput, RegisterCylindersInput } from '@smartfleet/shared-validation';
import { randomUUID } from 'crypto';
import type { Actor, UserActor } from '../../common/auth/actor';
import { canSeeCylinder } from '../../common/auth/policies';
import { AppError } from '../../common/errors/app-error';
import { validationMessage } from '../../common/errors/messages';
import { isUniqueViolation } from '../../common/errors/prisma-errors';
import { alreadyApplied, type IdempotentResponse } from '../../common/idempotency/idempotency';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { CYLINDER_STAMPS_SELECT, cylinderLabelOf, stampsOf } from '../custody/cylinder-codes';
import { ScanService } from '../custody/scan.service';
import { LOCKING_TX, type Db, type Tx } from '../orders/support/tx';
import { sizeLabelOf } from '../pricing/size-label';
import { SettingsService } from '../settings/settings.service';
import { oldNumberSerialError } from './old-number-serial';

/** The unique key of a stamped cylinder: maker + matching serial, across every shop (cylinders R1). */
export const MAKER_SERIAL_KEY = 'cylinders_maker_id_serial_norm_key';

/** The name `X-Feature-Disabled` carries while shops may not add cylinders (`features.addCylinders`). */
export const ADD_CYLINDERS_SWITCH = 'addCylinders';

/** How a registered cylinder's REGISTERED event is recorded (`CylinderEventSource`). */
export type RegistrationSource = 'REGISTRATION' | 'SCAN' | 'TYPED';

/** One cylinder of a batch, checked: its serial's forms (null for an old label scanned here), T.D and T.W. */
export interface PreparedCylinder {
  /** The serial as read or typed (a scanned old label's exact QR value). */
  raw: string;
  /** The stamped serial; null when `raw` is an old label's QR value (it can only become an old-label conflict). */
  forms: SerialForms | null;
  tareKg: number;
  /** "YYYY-MM": its own T.D, else the batch's. */
  testDate: string;
  source: RegistrationSource;
}

/** A batch to register in one transaction: one shop, one maker, one size, one state. */
export interface RegisterBatch {
  /** The audit row's actor (the caller; SYSTEM `cli:pilot-setup` for the setup file). */
  actor: Actor;
  /** The REGISTERED events' actor (`cylinder_events.actor_user_id` is required). */
  eventActorUserId: string;
  distributor: { id: string; code: string | null; businessName: string; homeStoreId: string };
  makerId: string;
  cylinderType: { id: string; name: string; weightKg: Prisma.Decimal | number };
  state: CylinderState;
  /** The batch's T.D, for the audit row. */
  testDate: string;
  items: PreparedCylinder[];
}

/** One conflict of `CYLINDER_ALREADY_REGISTERED` (`details.items`). */
export interface RegisterConflict {
  index: number;
  serial: string;
  label: string;
  mine: boolean;
  needsStamps: boolean;
  cylinderId?: string;
}

export interface RegisterBatchOutcome {
  result: RegisterCylindersResult;
  /** How many cylinders were added (0 when every one was already there with the same stamps). */
  created: number;
}

/** The first day of a test month ("2025-12" → 2025-12-01, a `@db.Date`). */
export function testMonthDate(month: string): Date {
  const [year, mon] = month.split('-').map(Number);
  return new Date(Date.UTC(year, mon - 1, 1));
}

/** "YYYY-MM" of a stored test date. */
export function testMonthOf(date: Date | null): string | null {
  if (!date) return null;
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function sameTare(a: Prisma.Decimal | number | null, b: number): boolean {
  return a !== null && Math.abs(Number(a) - b) < 1e-9;
}

function fieldError(path: string, code: 'INVALID_SERIAL' | 'INVALID_TEST_DATE' | 'DUPLICATE_ITEM' | 'NOT_ALLOWED' | 'REQUIRED'): FieldError {
  return { path, code, message: validationMessage(code) };
}

function validationFailed(fields: FieldError[]): AppError<'VALIDATION_FAILED'> {
  return new AppError('VALIDATION_FAILED', { fields });
}

/** The cylinder row a stamped DTO is built from. */
export const STAMPED_ROW_SELECT = {
  id: true,
  state: true,
  cylinderTypeId: true,
  cylinderType: { select: { name: true, weightKg: true } },
  ...CYLINDER_STAMPS_SELECT,
} satisfies Prisma.CylinderSelect;

export type StampedRow = Prisma.CylinderGetPayload<{ select: typeof STAMPED_ROW_SELECT }>;

/** `StampedCylinderDto` of a cylinder row (cylinders.md §4.3). */
export function stampedDto(row: StampedRow): StampedCylinderDto {
  return {
    id: row.id,
    label: cylinderLabelOf(row),
    cylinderTypeId: row.cylinderTypeId,
    sizeLabel: sizeLabelOf(row.cylinderType),
    state: row.state as CylinderStateValue,
    stamps: stampsOf(row),
  };
}

/** The row a stamps change reads under the cylinder's lock. */
const STAMPS_TARGET_SELECT = {
  ...STAMPED_ROW_SELECT,
  distributorId: true,
  serialNorm: true,
  makerId: true,
  custodyType: true,
  custodyId: true,
  lastEvent: { select: { eventType: true } },
} satisfies Prisma.CylinderSelect;

/**
 * b1208 (change 8, cylinders.md §5.2 b–c, §5.5): adding cylinders by maker + stamped serial, and their stamps.
 *
 * - `POST /cylinders/register`: the shop (its own store; `cylinders.shopRegistration.enabled`) or the office (with
 *   `distributorId`) adds a batch: one maker, size, T.D and state; each cylinder its serial and T.W (its own T.D
 *   when it differs). Every cylinder starts in the shop's home store with one REGISTERED event (source SCAN for
 *   a QR read, TYPED for a typed serial), no old label (`qr_code`, `short_no` NULL). Nothing is written unless
 *   every cylinder passes; the same cylinder with the same stamps is "already" (natural idempotency).
 * - `PATCH /cylinders/:id/stamps`: add stamps to an old cylinder (anyone allowed, wherever it is), or fix them:
 *   the shop until the cylinder first moves, the office any time with a reason.
 *
 * Locks: a registration holds the maker `FOR SHARE` (an archive waits for it) and lets the unique key decide
 * races; a stamps change locks the cylinder `FOR UPDATE` (the scans' lock), then (b1208 review SRV-3) the maker
 * `FOR SHARE`, as a registration does. No money, ever.
 */
@Injectable()
export class CylinderRegistrationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly scans: ScanService,
    private readonly settings: SettingsService,
  ) {}

  // ---------- register ----------

  /**
   * `POST /cylinders/register`. Checks in order, nothing written unless all pass (cylinders §5.2 b): the body
   * (the pipe); the caller (shop: the switch, no `distributorId`, ACTIVE; office: a known `distributorId`); each
   * cylinder (serial, duplicates, test months; all field problems together); the maker, the size and the store.
   * Then one transaction ({@link registerTx}); a unique violation of two phones at once re-runs it once.
   * 201, or 200 `X-Already-Applied` when every cylinder was already there with the same stamps.
   */
  async register(actor: UserActor, body: RegisterCylindersInput): Promise<RegisterCylindersResult | IdempotentResponse<RegisterCylindersResult>> {
    const distributor = await this.batchDistributor(actor, body.distributorId);
    const items = await this.prepareItems(body);
    const maker = await this.prisma.cylinderMaker.findUnique({ where: { id: body.makerId }, select: { id: true, name: true, isActive: true } });
    if (!maker) throw new AppError('NOT_FOUND', { field: 'makerId' });
    if (!maker.isActive) throw new AppError('CYLINDER_MAKER_ARCHIVED', { name: maker.name });
    const type = await this.prisma.cylinderType.findUnique({ where: { id: body.cylinderTypeId }, select: { id: true, name: true, weightKg: true } });
    if (!type) throw new AppError('NOT_FOUND', { field: 'cylinderTypeId' });
    if (!distributor.homeStoreId) throw new AppError('DISTRIBUTOR_NO_STORE');

    const batch: RegisterBatch = {
      actor,
      eventActorUserId: actor.userId,
      distributor: { ...distributor, homeStoreId: distributor.homeStoreId },
      makerId: maker.id,
      cylinderType: type,
      state: body.state === 'EMPTY' ? CylinderState.EMPTY : CylinderState.FULL,
      testDate: body.testDate,
      items,
    };
    const run = () => this.prisma.$transaction((tx) => this.registerTx(tx, batch), LOCKING_TX);
    let outcome: RegisterBatchOutcome;
    try {
      outcome = await run();
    } catch (error) {
      // Two phones at once: one insert wins; the re-read then answers "already" or the conflict (edge case 11).
      if (!isUniqueViolation(error, MAKER_SERIAL_KEY)) throw error;
      outcome = await run();
    }
    return outcome.created === 0 ? alreadyApplied(outcome.result) : outcome.result;
  }

  /**
   * Steps 1–8 of a registration in one transaction (also the pilot setup's, in its run): the maker `FOR SHARE`
   * (archived meanwhile → `CYLINDER_MAKER_ARCHIVED`); what exists (maker + serial, or an old label's QR value);
   * each cylinder "already" (same shop, size, T.D and T.W), a conflict, or new; any conflict → 409
   * `CYLINDER_ALREADY_REGISTERED {label, items}` with nothing written; else the new cylinders, their REGISTERED
   * events, the inventory lots and one `cylinders.bulk_register` audit row (none when nothing was new).
   */
  async registerTx(tx: Tx, batch: RegisterBatch): Promise<RegisterBatchOutcome> {
    const makers = await tx.$queryRaw<Array<{ id: string; name: string; short_name: string; is_active: boolean }>>`
      SELECT id, name, short_name, is_active FROM cylinder_makers WHERE id = ${batch.makerId}::uuid FOR SHARE`;
    const maker = makers[0];
    if (!maker) throw new AppError('NOT_FOUND', { field: 'makerId' });
    if (!maker.is_active) throw new AppError('CYLINDER_MAKER_ARCHIVED', { name: maker.name });
    // b1208 review (SRV-4): with the locked maker's short name, no serial (or its label) may read as a full old
    // number; the route checked it before (prepareItems), this also covers every other caller and a renamed maker.
    const oldShaped = batch.items.flatMap((item, index) =>
      item.forms && serialReadsAsOldNumber(item.forms.display, maker.short_name) ? [oldNumberSerialError(`cylinders.${index}.serial`)] : [],
    );
    if (oldShaped.length > 0) throw validationFailed(oldShaped);

    const norms = batch.items.flatMap((item) => (item.forms ? [item.forms.norm] : []));
    const qrTexts = [...new Set(batch.items.flatMap((item) => [item.raw, ...(item.forms ? [item.forms.display] : [])]))];
    const [bySerial, byQr] = await Promise.all([
      norms.length
        ? tx.cylinder.findMany({ where: { makerId: maker.id, serialNorm: { in: norms } }, select: { ...STAMPS_TARGET_SELECT } })
        : Promise.resolve([]),
      qrTexts.length ? tx.cylinder.findMany({ where: { qrCode: { in: qrTexts } }, select: { ...STAMPS_TARGET_SELECT } }) : Promise.resolve([]),
    ]);
    const serialMatch = new Map(bySerial.map((row) => [row.serialNorm as string, row]));
    const qrMatch = new Map(byQr.map((row) => [row.qrCode as string, row]));

    const conflicts: RegisterConflict[] = [];
    const answerIds: string[] = [];
    const already = new Set<number>();
    const fresh: Array<{ index: number; id: string; item: PreparedCylinder & { forms: SerialForms } }> = [];
    batch.items.forEach((item, index) => {
      const oldLabel = qrMatch.get(item.raw) ?? (item.forms ? qrMatch.get(item.forms.display) : undefined);
      if (oldLabel) {
        // An old label scanned here: its stamps are added on the cylinder itself (PATCH …/stamps), never a new row.
        const mine = oldLabel.distributorId === batch.distributor.id;
        conflicts.push({
          index,
          serial: item.forms?.display ?? item.raw,
          label: cylinderLabelOf(oldLabel),
          mine,
          needsStamps: oldLabel.makerId === null,
          ...(mine ? { cylinderId: oldLabel.id } : {}),
        });
        return;
      }
      const forms = item.forms as SerialForms;
      const match = serialMatch.get(forms.norm);
      if (match) {
        const same =
          match.distributorId === batch.distributor.id &&
          match.cylinderTypeId === batch.cylinderType.id &&
          testMonthOf(match.testDate) === item.testDate &&
          sameTare(match.tareKg, item.tareKg);
        if (same) {
          already.add(index);
          answerIds[index] = match.id;
          return;
        }
        const mine = match.distributorId === batch.distributor.id;
        conflicts.push({ index, serial: forms.display, label: cylinderLabelOf(match), mine, needsStamps: false, ...(mine ? { cylinderId: match.id } : {}) });
        return;
      }
      const id = randomUUID();
      answerIds[index] = id;
      fresh.push({ index, id, item: { ...item, forms } });
    });
    if (conflicts.length > 0) throw new AppError('CYLINDER_ALREADY_REGISTERED', { label: conflicts[0].label, items: conflicts });

    if (fresh.length > 0) {
      await tx.cylinder.createMany({
        data: fresh.map(({ id, item }) => ({
          id,
          serial: item.forms.display,
          serialNorm: item.forms.norm,
          makerId: maker.id,
          testDate: testMonthDate(item.testDate),
          tareKg: new Prisma.Decimal(item.tareKg.toFixed(1)),
          qrCode: null,
          shortNo: null,
          distributorId: batch.distributor.id,
          cylinderTypeId: batch.cylinderType.id,
          custodyType: CustodyType.STORE,
          custodyId: batch.distributor.homeStoreId,
          state: batch.state,
        })),
      });
      await this.scans.registerMoves(tx, {
        actorUserId: batch.eventActorUserId,
        storeId: batch.distributor.homeStoreId,
        cylinderIds: fresh.map(({ id }) => id),
        sources: new Map(fresh.map(({ id, item }) => [id, item.source])),
      });
      const lot = {
        holderType: CustodyType.STORE,
        holderId: batch.distributor.homeStoreId,
        distributorId: batch.distributor.id,
        cylinderTypeId: batch.cylinderType.id,
        state: batch.state,
      };
      await tx.inventoryLot.upsert({
        where: { inventory_unique: lot },
        update: { count: { increment: fresh.length } },
        create: { ...lot, count: fresh.length },
      });
      await this.audit.record(
        {
          action: 'cylinders.bulk_register',
          actor: batch.actor,
          resourceType: 'distributor',
          resourceId: batch.distributor.id,
          distributorId: batch.distributor.id,
          diff: {
            cylinderTypeId: batch.cylinderType.id,
            count: fresh.length,
            state: batch.state,
            distributor: batch.distributor.businessName,
            makerId: maker.id,
            maker: maker.name,
            testDate: batch.testDate,
            labels: fresh.slice(0, 100).map(({ item }) => `${maker.short_name} ${item.forms.display}`),
          },
        },
        tx,
      );
    }

    const rows = await tx.cylinder.findMany({ where: { id: { in: answerIds } }, select: STAMPED_ROW_SELECT });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return {
      created: fresh.length,
      result: {
        items: answerIds.map((id, index) => ({ ...stampedDto(byId.get(id) as StampedRow), alreadyRegistered: already.has(index) })),
      },
    };
  }

  /** Step 2: the shop's own distributor (switch, no `distributorId`, ACTIVE) or the office's named one (any status). */
  private async batchDistributor(
    actor: UserActor,
    distributorId: string | undefined,
  ): Promise<{ id: string; code: string | null; businessName: string; homeStoreId: string | null }> {
    const select = { id: true, code: true, businessName: true, homeStoreId: true, status: true } as const;
    if (actor.role === UserRole.DISTRIBUTOR) {
      await this.assertShopSwitchOn();
      if (distributorId !== undefined) throw validationFailed([fieldError('distributorId', 'NOT_ALLOWED')]);
      if (!actor.distributorId) throw new AppError('PERMISSION_DENIED');
      const own = await this.prisma.distributor.findUnique({ where: { id: actor.distributorId }, select });
      if (!own) throw new AppError('PERMISSION_DENIED');
      if (own.status !== DistributorStatus.ACTIVE) throw new AppError('DISTRIBUTOR_NOT_ACTIVE');
      return own;
    }
    if (actor.role !== UserRole.SUPER_ADMIN) throw new AppError('PERMISSION_DENIED');
    if (distributorId === undefined) throw validationFailed([fieldError('distributorId', 'REQUIRED')]);
    const named = await this.prisma.distributor.findUnique({ where: { id: distributorId }, select });
    if (!named) throw new AppError('NOT_FOUND', { field: 'distributorId' });
    return named;
  }

  /** 403 FEATURE_DISABLED while shops may not add cylinders (the controller adds `X-Feature-Disabled: addCylinders`). */
  private async assertShopSwitchOn(): Promise<void> {
    if (!(await this.settings.get('cylinders.shopRegistration.enabled'))) throw new AppError('FEATURE_DISABLED');
  }

  /**
   * Step 3: each cylinder's serial (`normalizeSerial`, else INVALID_SERIAL; an old label's exact QR value skips it
   * and becomes an old-label conflict), the same serial twice (DUPLICATE_ITEM) and the test months
   * (`isTestMonthInRange`, else INVALID_TEST_DATE). Every field problem at once. b1208 review (SRV-4): a serial
   * whose display form, or its label with the batch's maker (when that maker exists), reads as a full old number is
   * INVALID_SERIAL too, with its own words (old-number-serial.ts).
   */
  private async prepareItems(body: RegisterCylindersInput): Promise<PreparedCylinder[]> {
    const raws = body.cylinders.map((item) => item.serial.trim());
    const oldLabels = new Set(
      (await this.prisma.cylinder.findMany({ where: { qrCode: { in: [...new Set(raws)] } }, select: { qrCode: true } })).map((row) => row.qrCode as string),
    );
    // An unknown maker is answered after the field problems (404 makerId); its label then can't be checked here.
    const makerShortName = (await this.prisma.cylinderMaker.findUnique({ where: { id: body.makerId }, select: { shortName: true } }))?.shortName ?? null;
    const fields: FieldError[] = [];
    if (!isTestMonthInRange(body.testDate)) fields.push(fieldError('testDate', 'INVALID_TEST_DATE'));
    const seen = new Set<string>();
    const items = body.cylinders.map((item, index): PreparedCylinder => {
      const raw = raws[index];
      let forms: SerialForms | null = null;
      if (oldLabels.has(raw)) {
        if (seen.has(`QR:${raw}`)) fields.push(fieldError(`cylinders.${index}.serial`, 'DUPLICATE_ITEM'));
        seen.add(`QR:${raw}`);
      } else {
        forms = normalizeSerial(raw);
        if (!forms) fields.push(fieldError(`cylinders.${index}.serial`, 'INVALID_SERIAL'));
        else if (serialReadsAsOldNumber(forms.display, makerShortName)) fields.push(oldNumberSerialError(`cylinders.${index}.serial`));
        else if (seen.has(forms.norm)) fields.push(fieldError(`cylinders.${index}.serial`, 'DUPLICATE_ITEM'));
        if (forms) seen.add(forms.norm);
      }
      if (item.testDate !== undefined && !isTestMonthInRange(item.testDate)) fields.push(fieldError(`cylinders.${index}.testDate`, 'INVALID_TEST_DATE'));
      return { raw, forms, tareKg: item.tareKg, testDate: item.testDate ?? body.testDate, source: item.entryMethod === 'QR' ? 'SCAN' : 'TYPED' };
    });
    if (fields.length > 0) throw validationFailed(fields);
    return items;
  }

  // ---------- stamps ----------

  /**
   * `PATCH /cylinders/:id/stamps` (cylinders §5.2 c). After the shop's switch and the serial and month checks, one
   * transaction under the cylinder's `FOR UPDATE` lock (the scans' lock), the maker then held `FOR SHARE`:
   * 1. who: an old cylinder (no maker) takes stamps from anyone allowed, wherever it is; a stamped one is the
   *    shop's to fix only while its last event is its REGISTERED event (else `CYLINDER_STAMPS_LOCKED`) and the
   *    office's any time with a `reason`;
   * 2. size: only while it is in a store (and, for the shop, never moved);
   * 3. the maker: known; archived only if it is already this cylinder's;
   * 4. maker + serial free (else `CYLINDER_ALREADY_REGISTERED`, one item);
   * 5. nothing changes → 200 `X-Already-Applied`, no write, no audit;
   * 6. the update (`qr_code` and `short_no` stay, so the old label still finds it), the lots on a size change, and
   *    `cylinders.stamps` with the label before and after.
   */
  async stamps(actor: UserActor, id: string, body: CylinderStampsInput): Promise<StampedCylinderDto | IdempotentResponse<StampedCylinderDto>> {
    if (actor.role === UserRole.DISTRIBUTOR) await this.assertShopSwitchOn();
    else if (actor.role !== UserRole.SUPER_ADMIN) throw new AppError('PERMISSION_DENIED');
    const forms = normalizeSerial(body.serial);
    const fields: FieldError[] = [];
    if (!forms) {
      fields.push(fieldError('serial', 'INVALID_SERIAL'));
    } else {
      // b1208 review (SRV-4): a serial (or its label with this maker) that reads as a full old number.
      const maker = await this.prisma.cylinderMaker.findUnique({ where: { id: body.makerId }, select: { shortName: true } });
      if (serialReadsAsOldNumber(forms.display, maker?.shortName ?? null)) fields.push(oldNumberSerialError('serial'));
    }
    if (!isTestMonthInRange(body.testDate)) fields.push(fieldError('testDate', 'INVALID_TEST_DATE'));
    if (fields.length > 0 || !forms) throw validationFailed(fields);

    // Two cylinders given one maker + serial at the same moment (a stamps change racing another, or a registration):
    // the unique key lets one win; the re-run then reads the winner and answers rule 4's 409 with its details.
    const run = () => this.prisma.$transaction((tx) => this.stampsTx(tx, actor, id, body, forms), LOCKING_TX);
    try {
      return await run();
    } catch (error) {
      if (!isUniqueViolation(error, MAKER_SERIAL_KEY)) throw error;
      return run();
    }
  }

  /** The stamps change of {@link stamps}, in one transaction under the cylinder's `FOR UPDATE` lock. */
  private async stampsTx(
    tx: Tx,
    actor: UserActor,
    id: string,
    body: CylinderStampsInput,
    forms: SerialForms,
  ): Promise<StampedCylinderDto | IdempotentResponse<StampedCylinderDto>> {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM cylinders WHERE id = ${id}::uuid FOR UPDATE`;
    const cylinder = canSeeCylinder(actor, locked[0] ? await tx.cylinder.findUnique({ where: { id }, select: STAMPS_TARGET_SELECT }) : null);
    const office = actor.role === UserRole.SUPER_ADMIN;
    // "Never moved": its last move is its REGISTERED event (a test fixture with no event at all counts too).
    const neverMoved = !cylinder.lastEvent || cylinder.lastEvent.eventType === CylinderEventType.REGISTERED;
    const reason = body.reason?.trim() ? body.reason.trim() : null;

    // 1. Who may change what.
    if (cylinder.makerId) {
      if (!office && !neverMoved) throw new AppError('CYLINDER_STAMPS_LOCKED');
      if (office && !reason) throw validationFailed([fieldError('reason', 'REQUIRED')]);
    }

    // 2. The size, only in a store (and for the shop never moved).
    const cylinderTypeId = body.cylinderTypeId ?? cylinder.cylinderTypeId;
    let newType: { id: string; name: string; weightKg: Prisma.Decimal } | null = null;
    if (cylinderTypeId !== cylinder.cylinderTypeId) {
      newType = await tx.cylinderType.findUnique({ where: { id: cylinderTypeId }, select: { id: true, name: true, weightKg: true } });
      if (!newType) throw new AppError('NOT_FOUND', { field: 'cylinderTypeId' });
      const inStore = cylinder.custodyType === CustodyType.STORE || cylinder.custodyType === CustodyType.DISTRIBUTOR;
      if (!office && (!inStore || !neverMoved)) throw new AppError('CYLINDER_STAMPS_LOCKED');
      if (office && !inStore) throw validationFailed([fieldError('cylinderTypeId', 'NOT_ALLOWED')]);
    }

    // 3. The maker, held FOR SHARE as a registration holds it (b1208 review SRV-3): an archive or a short-name change
    //    racing this stamp waits for it, or this stamp reads the maker as that change left it.
    const makers = await tx.$queryRaw<Array<{ id: string; name: string; short_name: string; is_active: boolean }>>`
      SELECT id, name, short_name, is_active FROM cylinder_makers WHERE id = ${body.makerId}::uuid FOR SHARE`;
    const maker = makers[0] ? { id: makers[0].id, name: makers[0].name, shortName: makers[0].short_name, isActive: makers[0].is_active } : null;
    if (!maker) throw new AppError('NOT_FOUND', { field: 'makerId' });
    if (!maker.isActive && maker.id !== cylinder.makerId) throw new AppError('CYLINDER_MAKER_ARCHIVED', { name: maker.name });
    // b1208 review (SRV-4): the label with the maker as locked must not read as a full old number either.
    if (serialReadsAsOldNumber(forms.display, maker.shortName)) throw validationFailed([oldNumberSerialError('serial')]);

    // 4. Maker + serial belong to one cylinder.
    const other = await tx.cylinder.findFirst({
      where: { makerId: maker.id, serialNorm: forms.norm, id: { not: cylinder.id } },
      select: { ...STAMPS_TARGET_SELECT },
    });
    if (other) {
      const label = cylinderLabelOf(other);
      const mine = other.distributorId === cylinder.distributorId;
      throw new AppError('CYLINDER_ALREADY_REGISTERED', {
        label,
        items: [{ index: 0, serial: forms.display, label, mine, needsStamps: false, ...(mine ? { cylinderId: other.id } : {}) }],
      });
    }

    // 5. Nothing changes.
    const unchanged =
      cylinder.makerId === maker.id &&
      cylinder.serial === forms.display &&
      cylinder.serialNorm === forms.norm &&
      testMonthOf(cylinder.testDate) === body.testDate &&
      sameTare(cylinder.tareKg, body.tareKg) &&
      newType === null;
    if (unchanged) return alreadyApplied(stampedDto(cylinder));

    // 6. The change, the lots of a size change, and the audit row.
    await tx.cylinder.update({
      where: { id: cylinder.id },
      data: {
        makerId: maker.id,
        serial: forms.display,
        serialNorm: forms.norm,
        testDate: testMonthDate(body.testDate),
        tareKg: new Prisma.Decimal(body.tareKg.toFixed(1)),
        ...(newType ? { cylinderTypeId: newType.id } : {}),
      },
    });
    if (newType) await moveLotSize(tx, cylinder, newType.id);
    const updated = await tx.cylinder.findUniqueOrThrow({ where: { id: cylinder.id }, select: STAMPED_ROW_SELECT });
    const before = stampsSnapshot(cylinder);
    const after = stampsSnapshot(updated);
    await this.audit.record(
      {
        action: 'cylinders.stamps',
        actor,
        resourceType: 'cylinder',
        resourceId: cylinder.id,
        distributorId: cylinder.distributorId,
        reason,
        before,
        after,
        diff: { label: after.label, before, after },
      },
      tx,
    );
    return stampedDto(updated);
  }
}

/** What the `cylinders.stamps` audit keeps of a cylinder: its label and stamps, and its size. */
function stampsSnapshot(row: StampedRow): { label: string; maker: string | null; serial: string | null; testDate: string | null; tareKg: number | null; size: string } {
  const stamps = stampsOf(row);
  return {
    label: cylinderLabelOf(row),
    maker: stamps.maker ? stamps.maker.shortName : null,
    // An old cylinder's legacy serial (never used to find it) is kept here too: the audit's "before".
    serial: row.serial,
    testDate: stamps.testDate,
    tareKg: stamps.tareKg,
    size: sizeLabelOf(row.cylinderType),
  };
}

/**
 * A size change in a store moves the cylinder between the legacy inventory lots (the old size's lot down, never
 * below 0; the new size's up). Damaged and lost cylinders aren't counted, as every move keeps them.
 */
async function moveLotSize(
  db: Db,
  cylinder: { distributorId: string; cylinderTypeId: string; custodyType: CustodyType; custodyId: string; state: CylinderState },
  newTypeId: string,
): Promise<void> {
  if (cylinder.state === CylinderState.FAULTY || cylinder.state === CylinderState.LOST) return;
  const side = { holderType: cylinder.custodyType, holderId: cylinder.custodyId, distributorId: cylinder.distributorId, state: cylinder.state };
  await db.inventoryLot.updateMany({ where: { ...side, cylinderTypeId: cylinder.cylinderTypeId, count: { gt: 0 } }, data: { count: { decrement: 1 } } });
  await db.inventoryLot.createMany({ data: [{ ...side, cylinderTypeId: newTypeId, count: 0 }], skipDuplicates: true });
  await db.inventoryLot.updateMany({ where: { ...side, cylinderTypeId: newTypeId }, data: { count: { increment: 1 } } });
}
