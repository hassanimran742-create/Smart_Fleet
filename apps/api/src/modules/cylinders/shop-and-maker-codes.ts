import { AppError } from '../../common/errors/app-error';
import type { Db, Tx } from '../orders/support/tx';

/**
 * b1208 (change 8, U-27.8): a maker's short name is never a shop code, in both directions. A label
 * "FAS 240225" and an old number "AG-C0042" share their first word's shape (2–6 capitals or digits, a
 * letter first), so a maker short name equal to a distributor code would make typed forms ambiguous.
 *
 * - `POST /cylinder-makers` and a short-name change refuse a short name that is a distributor code
 *   (409 `CYLINDER_MAKER_SHORT_TAKEN`).
 * - `POST /distributors`, `PATCH /distributors/:id/code` and the pilot-setup distributors refuse a code that
 *   is a maker's short name, active or archived (409 `DISTRIBUTOR_CODE_IN_USE {code}`); the default code skips them.
 * - Every one of those writes takes the same transaction-scoped advisory lock first, so two parallel writes
 *   (a maker "XY" and a shop "XY") can't both pass their check.
 */
export const SHOP_AND_MAKER_CODES_LOCK = 'b1208:shop-and-maker-codes';

/** Takes the shared lock of maker short names and distributor codes (released when the transaction ends). */
export async function lockShopAndMakerCodes(tx: Tx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${SHOP_AND_MAKER_CODES_LOCK}))`;
}

/** The given codes that are a maker's short name (active or archived), upper-cased. */
export async function makerShortNamesAmong(db: Db, codes: readonly string[]): Promise<Set<string>> {
  const wanted = [...new Set(codes.map((code) => code.trim().toUpperCase()).filter(Boolean))];
  if (wanted.length === 0) return new Set();
  const rows = await db.cylinderMaker.findMany({ where: { shortName: { in: wanted } }, select: { shortName: true } });
  return new Set(rows.map((row) => row.shortName));
}

/** 409 `DISTRIBUTOR_CODE_IN_USE {code}` when `code` is a maker's short name (U-27.8: the existing code and words). */
export async function assertCodeNotMakerShortName(db: Db, code: string): Promise<void> {
  if ((await makerShortNamesAmong(db, [code])).size > 0) throw new AppError('DISTRIBUTOR_CODE_IN_USE', { code });
}

/** True when a distributor uses `shortName` as its code (a maker short name may not be one). */
export async function isDistributorCode(db: Db, shortName: string): Promise<boolean> {
  const owner = await db.distributor.findFirst({ where: { code: shortName.trim().toUpperCase() }, select: { id: true } });
  return owner !== null;
}
