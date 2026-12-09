import { Injectable } from '@nestjs/common';
import { UserRole, type CylinderMaker } from '@prisma/client';
import type { CylinderMakerDto } from '@smartfleet/shared-types';
import { makerNameKey } from '@smartfleet/shared-utils';
import type { CreateCylinderMakerInput, CylinderMakersQuery, UpdateCylinderMakerInput } from '@smartfleet/shared-validation';
import type { Actor, UserActor } from '../../common/auth/actor';
import { AppError } from '../../common/errors/app-error';
import { validationMessage } from '../../common/errors/messages';
import { isUniqueViolation } from '../../common/errors/prisma-errors';
import { alreadyApplied, type IdempotentResponse } from '../../common/idempotency/idempotency';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { LOCKING_TX, type Db, type Tx } from '../orders/support/tx';
import { isDistributorCode, lockShopAndMakerCodes } from './shop-and-maker-codes';

/** The audit rows of a maker point at it. */
export const MAKER_RESOURCE_TYPE = 'cylinder_maker';

const NAME_KEY_MIN = 2;
const NAME_KEY_MAX = 60;

/** The fields of a maker an edit can change (the audit's before and after hold the changed ones). */
interface MakerFields {
  name: string;
  shortName: string;
  isActive: boolean;
}

function byName(a: Pick<CylinderMaker, 'name' | 'id'>, b: Pick<CylinderMaker, 'name' | 'id'>): number {
  return a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** A maker name whose matching key is too short or long ("--", "!!"): 400 on `name`. */
function nameKeyOf(name: string): string {
  const key = makerNameKey(name);
  if (key.length < NAME_KEY_MIN || key.length > NAME_KEY_MAX) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'name', code: 'INVALID_FORMAT', message: validationMessage('INVALID_FORMAT') }] });
  }
  return key;
}

/**
 * b1208 (change 8, cylinders.md §5.2 a): the makers the office keeps. A cylinder is identified by maker +
 * stamped serial, so the maker list is the office's: shops and drivers only read it, and pick from it by tap.
 *
 * - A maker's `name_key` (a–z and 0–9 only) is unique, so "Fast-Gas" and "fast gas" are one maker.
 * - Its short name (2–6 capitals or digits, a letter first) is unique, never a distributor code (U-27.8, under
 *   the shared advisory lock), and locked once a cylinder uses the maker.
 * - Archive and restore are `isActive`; they never touch cylinders. An archived maker can't be picked for a new
 *   cylinder; a registration holds the maker `FOR SHARE`, so an archive waits for it.
 *
 * Every write is one transaction with its audit row; a repeat answers 200 `X-Already-Applied`. No money.
 */
@Injectable()
export class CylinderMakersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  /**
   * `GET /cylinder-makers`. A shop: the active makers, its own most-used first (its cylinders per maker), then by
   * name. A driver: the active makers by name. The office: the active makers (every maker with `includeArchived`),
   * active first, then by name, with `cylinders` (all shops) and `shortNameLocked`.
   */
  async list(caller: UserActor, query: CylinderMakersQuery): Promise<CylinderMakerDto[]> {
    if (caller.role === UserRole.SUPER_ADMIN) {
      const makers = await this.prisma.cylinderMaker.findMany({ where: query.includeArchived ? {} : { isActive: true } });
      const counts = await this.cylinderCounts(this.prisma, makers.map((maker) => maker.id));
      return makers
        .sort((a, b) => (a.isActive === b.isActive ? byName(a, b) : a.isActive ? -1 : 1))
        .map((maker) => this.officeDto(maker, counts.get(maker.id) ?? 0));
    }
    const makers = await this.prisma.cylinderMaker.findMany({ where: { isActive: true } });
    if (caller.role === UserRole.DISTRIBUTOR && caller.distributorId) {
      const own = await this.cylinderCounts(this.prisma, makers.map((maker) => maker.id), caller.distributorId);
      return makers
        .sort((a, b) => (own.get(b.id) ?? 0) - (own.get(a.id) ?? 0) || byName(a, b))
        .map((maker) => this.dto(maker));
    }
    return makers.sort(byName).map((maker) => this.dto(maker));
  }

  /**
   * `POST /cylinder-makers` (office), in order: a short name that is a distributor code → 409
   * `CYLINDER_MAKER_SHORT_TAKEN`; the same name key with the same short name → 200 `X-Already-Applied` with it;
   * the name key taken → 409 `CYLINDER_MAKER_NAME_TAKEN {name}` (the existing name); the short name taken → 409
   * `CYLINDER_MAKER_SHORT_TAKEN`. Else 201, audited `cylinder_maker.create {name, shortName}`.
   */
  async create(actor: Actor, body: CreateCylinderMakerInput): Promise<CylinderMakerDto | IdempotentResponse<CylinderMakerDto>> {
    const name = body.name.trim();
    const shortName = body.shortName.trim().toUpperCase();
    const nameKey = nameKeyOf(name);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockShopAndMakerCodes(tx);
        if (await isDistributorCode(tx, shortName)) throw new AppError('CYLINDER_MAKER_SHORT_TAKEN', { shortName });
        const sameKey = await tx.cylinderMaker.findUnique({ where: { nameKey } });
        if (sameKey && sameKey.shortName === shortName) {
          return alreadyApplied(this.officeDto(sameKey, (await this.cylinderCounts(tx, [sameKey.id])).get(sameKey.id) ?? 0));
        }
        if (sameKey) throw new AppError('CYLINDER_MAKER_NAME_TAKEN', { name: sameKey.name });
        if (await tx.cylinderMaker.findUnique({ where: { shortName }, select: { id: true } })) {
          throw new AppError('CYLINDER_MAKER_SHORT_TAKEN', { shortName });
        }
        const created = await tx.cylinderMaker.create({ data: { name, nameKey, shortName } });
        await this.audit.record(
          {
            action: 'cylinder_maker.create',
            actor,
            resourceType: MAKER_RESOURCE_TYPE,
            resourceId: created.id,
            after: { name, shortName },
            diff: { name, shortName },
          },
          tx,
        );
        return this.officeDto(created, 0);
      }, LOCKING_TX);
    } catch (error) {
      throw this.uniqueAsCode(error, { name, shortName });
    }
  }

  /**
   * `PATCH /cylinder-makers/:id` (office): rename, change the short name, archive or restore, under the maker's
   * row lock. A short-name change while any cylinder uses the maker → 409 `CYLINDER_MAKER_SHORT_LOCKED`; the
   * name and short-name conflicts as in POST; nothing changes → 200 `X-Already-Applied`. Audited
   * `cylinder_maker.update {name, before, after}` with the changed fields only.
   */
  async update(actor: Actor, id: string, body: UpdateCylinderMakerInput): Promise<CylinderMakerDto | IdempotentResponse<CylinderMakerDto>> {
    const wantedName = body.name?.trim();
    const wantedShort = body.shortName?.trim().toUpperCase();
    if (wantedName !== undefined) nameKeyOf(wantedName);
    try {
      return await this.prisma.$transaction(async (tx) => {
        // The shared lock first (a short name is checked against the distributor codes), then the maker's row.
        await lockShopAndMakerCodes(tx);
        const current = await this.lockMaker(tx, id);
        const next: MakerFields = {
          name: wantedName ?? current.name,
          shortName: wantedShort ?? current.shortName,
          isActive: body.isActive ?? current.isActive,
        };
        const changed = (Object.keys(next) as Array<keyof MakerFields>).filter((field) => next[field] !== current[field]);
        const used = (await this.cylinderCounts(tx, [current.id])).get(current.id) ?? 0;
        if (changed.length === 0) return alreadyApplied(this.officeDto(current, used));

        if (changed.includes('shortName')) {
          if (used > 0) throw new AppError('CYLINDER_MAKER_SHORT_LOCKED', { shortName: current.shortName });
          if (await isDistributorCode(tx, next.shortName)) throw new AppError('CYLINDER_MAKER_SHORT_TAKEN', { shortName: next.shortName });
        }
        const nameKey = makerNameKey(next.name);
        if (changed.includes('name') && nameKey !== current.nameKey) {
          const other = await tx.cylinderMaker.findUnique({ where: { nameKey }, select: { id: true, name: true } });
          if (other && other.id !== current.id) throw new AppError('CYLINDER_MAKER_NAME_TAKEN', { name: other.name });
        }
        if (changed.includes('shortName')) {
          const other = await tx.cylinderMaker.findUnique({ where: { shortName: next.shortName }, select: { id: true } });
          if (other && other.id !== current.id) throw new AppError('CYLINDER_MAKER_SHORT_TAKEN', { shortName: next.shortName });
        }

        const updated = await tx.cylinderMaker.update({
          where: { id: current.id },
          data: { name: next.name, nameKey, shortName: next.shortName, isActive: next.isActive },
        });
        const before = Object.fromEntries(changed.map((field) => [field, current[field]]));
        const after = Object.fromEntries(changed.map((field) => [field, next[field]]));
        await this.audit.record(
          {
            action: 'cylinder_maker.update',
            actor,
            resourceType: MAKER_RESOURCE_TYPE,
            resourceId: current.id,
            before,
            after,
            diff: { name: next.name, before, after },
          },
          tx,
        );
        return this.officeDto(updated, used);
      }, LOCKING_TX);
    } catch (error) {
      throw this.uniqueAsCode(error, { name: wantedName ?? '', shortName: wantedShort ?? '' });
    }
  }

  /** Locks a maker `FOR UPDATE` and reads it; an unknown id is 404 NOT_FOUND. */
  private async lockMaker(tx: Tx, id: string): Promise<CylinderMaker> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM cylinder_makers WHERE id = ${id}::uuid FOR UPDATE`;
    if (!rows[0]) throw new AppError('NOT_FOUND');
    return tx.cylinderMaker.findUniqueOrThrow({ where: { id } });
  }

  /** Cylinders per maker: of every shop, or of one distributor. */
  private async cylinderCounts(db: Db, makerIds: readonly string[], distributorId?: string): Promise<Map<string, number>> {
    if (makerIds.length === 0) return new Map();
    const groups = await db.cylinder.groupBy({
      by: ['makerId'],
      where: { makerId: { in: [...makerIds] }, ...(distributorId ? { distributorId } : {}) },
      _count: { _all: true },
    });
    return new Map(groups.filter((group) => group.makerId !== null).map((group) => [group.makerId as string, group._count._all]));
  }

  /** A unique violation that slipped past the checks (a race) as its code: the safety net of cylinders.md §3.5. */
  private uniqueAsCode(error: unknown, given: { name: string; shortName: string }): unknown {
    if (isUniqueViolation(error, 'cylinder_makers_name_key_key')) return new AppError('CYLINDER_MAKER_NAME_TAKEN', { name: given.name }, { cause: error });
    if (isUniqueViolation(error, 'cylinder_makers_short_name_key')) {
      return new AppError('CYLINDER_MAKER_SHORT_TAKEN', { shortName: given.shortName }, { cause: error });
    }
    return error;
  }

  /** A shop's or a driver's maker (no counts). */
  private dto(maker: CylinderMaker): CylinderMakerDto {
    return { id: maker.id, name: maker.name, shortName: maker.shortName, isActive: maker.isActive };
  }

  /** The office's maker: with its cylinders (all shops) and whether its short name is locked. */
  private officeDto(maker: CylinderMaker, cylinders: number): CylinderMakerDto {
    return { ...this.dto(maker), cylinders, shortNameLocked: cylinders > 0 };
  }
}
