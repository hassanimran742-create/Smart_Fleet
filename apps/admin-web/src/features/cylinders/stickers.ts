import type { AdminCylinderRowDto, IsoDate } from '@smartfleet/shared-types';

/**
 * The office's Stickers tab (b1208 change 8, cylinders §8.1; CYL-012): the stamped cylinders of one distributor
 * (`GET /admin/cylinders`), filtered by when they were added and, by default, to those typed in (a cylinder
 * registered by a typed serial may have no QR yet). The office ticks rows and prints one sticker each: the QR holds
 * the stamped serial (what the phones read back), with the label in bold, the size and the distributor. Old
 * cylinders without stamps aren't listed: they have their labels. No React or HTTP here
 * (`__tests__/b1208-cylinders.spec.ts`).
 */

/** The "Added" chips. */
export const ADDED_CHOICES = ['today', 'week', 'all'] as const;
export type AddedChoice = (typeof ADDED_CHOICES)[number];

/** The page size of the list (the route takes 1–100). */
export const STICKERS_PAGE_SIZE = 100;

/** The business date `days` before `date` ("2026-12-09", 6 → "2026-12-03"). */
export function daysBefore(date: IsoDate, days: number): IsoDate {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day - days)).toISOString().slice(0, 10) as IsoDate;
}

/** `addedFrom` for a choice: today, the last 7 days (today and the 6 before), or none for All. */
export function addedFrom(choice: AddedChoice, today: IsoDate): IsoDate | undefined {
  if (choice === 'today') return today;
  if (choice === 'week') return daysBefore(today, 6);
  return undefined;
}

/** The list's query: one distributor, the chips, and `typed=true` only while "Typed in only" is on. */
export interface StickersFilters {
  distributorId: string;
  added: AddedChoice;
  typedOnly: boolean;
}

export function stickersQuery(filters: StickersFilters, today: IsoDate): Record<string, string | number | boolean | undefined> {
  return {
    distributorId: filters.distributorId,
    addedFrom: addedFrom(filters.added, today),
    typed: filters.typedOnly ? true : undefined,
    limit: STICKERS_PAGE_SIZE,
  };
}

/** The ticks after one row's box is pressed. */
export function toggleOne(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** "Select all": every listed row is ticked, or none when every one already was. */
export function toggleAll(rows: readonly Pick<AdminCylinderRowDto, 'id'>[], selected: ReadonlySet<string>): Set<string> {
  const all = rows.length > 0 && rows.every((row) => selected.has(row.id));
  return all ? new Set() : new Set(rows.map((row) => row.id));
}

/** The "Select all" box: ticked, half-ticked, or not. */
export function allState(rows: readonly Pick<AdminCylinderRowDto, 'id'>[], selected: ReadonlySet<string>): 'all' | 'some' | 'none' {
  const picked = rows.filter((row) => selected.has(row.id)).length;
  if (picked === 0) return 'none';
  return picked === rows.length ? 'all' : 'some';
}

/** One sticker to print. */
export interface Sticker {
  id: string;
  /** What the QR holds: the stamped serial ("240225"), which the phones read back. */
  qr: string;
  /** The label in bold: "FAS 240225". */
  label: string;
  size: string;
  distributor: string;
}

/** A stamped cylinder's sticker; null for a row without a serial (it can't be printed). */
export function stickerOf(row: Pick<AdminCylinderRowDto, 'id' | 'label' | 'sizeLabel' | 'stamps' | 'distributor'>): Sticker | null {
  const serial = row.stamps.serial?.trim();
  if (!serial) return null;
  return { id: row.id, qr: serial, label: row.label, size: row.sizeLabel, distributor: row.distributor.businessName };
}

/** The stickers to print: the ticked rows, in the list's order. */
export function stickersFor(rows: readonly AdminCylinderRowDto[], selected: ReadonlySet<string>): Sticker[] {
  return rows.filter((row) => selected.has(row.id)).flatMap((row) => {
    const sticker = stickerOf(row);
    return sticker ? [sticker] : [];
  });
}
