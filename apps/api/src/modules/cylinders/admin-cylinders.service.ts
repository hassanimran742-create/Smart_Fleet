import { Injectable } from '@nestjs/common';
import { CylinderEventSource, CylinderEventType, Prisma } from '@prisma/client';
import type { AdminCylinderRowDto, Page } from '@smartfleet/shared-types';
import { businessDayRange, parseCylinderNo, readCylinderEntry } from '@smartfleet/shared-utils';
import type { AdminCylindersQuery } from '@smartfleet/shared-validation';
import { AppError } from '../../common/errors/app-error';
import { decodeCursor, invalidCursor, toPage } from '../../common/pagination/cursor';
import { PrismaService } from '../../prisma/prisma.service';
import { holderLabels, labelOf, shownHolderType } from '../custody/holders';
import { businessDayOptions } from '../orders/support/business-day';
import { SettingsService } from '../settings/settings.service';
import { STAMPED_ROW_SELECT, stampedDto } from './cylinder-registration.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** A row of the office list: the stamped cylinder, where it is, and how it was added. */
const ROW_SELECT = {
  ...STAMPED_ROW_SELECT,
  createdAt: true,
  custodyType: true,
  custodyId: true,
  distributor: { select: { id: true, code: true, businessName: true } },
  events: {
    where: { eventType: CylinderEventType.REGISTERED },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 1,
    select: { source: true, actor: { select: { name: true, role: true } } },
  },
} satisfies Prisma.CylinderSelect;

/**
 * b1208 (change 8, cylinders.md §5.2 d): `GET /admin/cylinders`, the office's list of one shop's stamped cylinders
 * for the Stickers tab (an old cylinder without stamps has its printed label, so it isn't listed). Newest first
 * (`created_at DESC, id DESC`) with the §1.3 cursor rules. Filters: `makerId`; `addedFrom` (added on or after that
 * business date's start); `typed=true` (registered by a typed serial: such a cylinder may have no QR); `q` (its
 * label "ALP 240225", the start of its serial, or an old AG-C number of that shop). Read-only.
 */
@Injectable()
export class AdminCylindersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  async list(query: AdminCylindersQuery): Promise<Page<AdminCylinderRowDto>> {
    const cursor = decodeCursor(query.cursor, 2);
    if (cursor && (typeof cursor[0] !== 'string' || !ISO_INSTANT.test(cursor[0]) || typeof cursor[1] !== 'string' || !UUID.test(cursor[1]))) {
      throw invalidCursor();
    }
    const distributor = await this.prisma.distributor.findUnique({ where: { id: query.distributorId }, select: { id: true, code: true } });
    if (!distributor) throw new AppError('NOT_FOUND', { field: 'distributorId' });

    const where: Prisma.CylinderWhereInput[] = [{ distributorId: distributor.id }, { makerId: query.makerId ?? { not: null } }];
    if (query.addedFrom) {
      where.push({ createdAt: { gte: businessDayRange(query.addedFrom, await businessDayOptions(this.settings)).start } });
    }
    // `typed=true` is the only filter (cylinders.md §5.2 d): `typed=false`, like an absent flag, lists them all, so the
    // Stickers tab's "Typed in only" chip turned off shows every cylinder.
    if (query.typed === true) {
      where.push({ events: { some: { eventType: CylinderEventType.REGISTERED, source: CylinderEventSource.TYPED } } });
    }
    if (query.q) where.push(searchWhere(query.q, distributor.code));
    if (cursor) {
      const at = new Date(String(cursor[0]));
      where.push({ OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: String(cursor[1]) } }] });
    }

    const rows = await this.prisma.cylinder.findMany({
      where: { AND: where },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      select: ROW_SELECT,
    });
    const page = toPage(rows, query.limit, (row) => [row.createdAt.toISOString(), row.id]);
    const holders = await holderLabels(
      this.prisma,
      page.items.map((row) => ({ type: row.custodyType, id: row.custodyId })),
    );
    return {
      items: page.items.map((row) => {
        const registered = row.events[0];
        return {
          ...stampedDto(row),
          holder: { type: shownHolderType(row.custodyType), label: labelOf(holders, { type: row.custodyType, id: row.custodyId }) ?? '' },
          addedAt: row.createdAt.toISOString(),
          addedBy: registered ? { name: registered.actor.name, role: registered.actor.role } : null,
          typedIn: registered?.source === CylinderEventSource.TYPED,
          distributor: { id: row.distributor.id, code: row.distributor.code ?? '', businessName: row.distributor.businessName },
        };
      }),
      nextCursor: page.nextCursor,
    };
  }
}

/** `q`: the label ("ALP 240225", "ALP-240225"), the start of the serial ("2402"), or an old number of the shop ("AG-C0042", "42"). */
function searchWhere(q: string, distributorCode: string | null): Prisma.CylinderWhereInput {
  const or: Prisma.CylinderWhereInput[] = [];
  for (const entry of readCylinderEntry(q)) {
    if (entry.kind === 'MAKER_SERIAL') or.push({ maker: { shortName: entry.makerShortName }, serialNorm: entry.norm });
  }
  const prefix = q.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (prefix) or.push({ serialNorm: { startsWith: prefix } });
  const old = parseCylinderNo(q, distributorCode ?? undefined);
  if (old && (old.code === null || old.code === (distributorCode ?? '').toUpperCase())) or.push({ shortNo: old.shortNo });
  return or.length > 0 ? { OR: or } : { id: { in: [] } };
}
