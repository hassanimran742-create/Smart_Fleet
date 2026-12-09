/**
 * b1208 (change 7): the staff-number block (contacts.md §2.5, U-21). No confirmation link ever goes to, and no text
 * reply is applied from, a number that belongs to a staff login. Every login whose role isn't CLIENT counts,
 * whatever its status (a suspended driver's phone is still a staff number). `users.phone` is unique and stored in
 * E.164 (sign-in normalises before it looks a user up), so the lookup is exact.
 *
 * Applied to: a customer's second number (POST/PATCH /clients), every send target (main number included) and every
 * saved other person (`ConfirmationRecipientsService.resolve`), and an SMS reply's sender (`STAFF_NUMBER`). Not to
 * the customer's main number when the shop saves it.
 */
import { UserRole, type Prisma, type PrismaClient } from '@prisma/client';
import { AppError } from '../errors/app-error';

/** A Prisma client or the client of an open transaction. */
type StaffDb = PrismaClient | Prisma.TransactionClient;

/** The roles whose logins are staff: every role except CLIENT (a customer login, off in the pilot). */
export const STAFF_ROLES = ['SUPER_ADMIN', 'ADMIN', 'DISPATCHER', 'STORE_KEEPER', 'DISTRIBUTOR', 'DRIVER'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

/** True when the E.164 number is the phone of a staff login, whatever its status (suspended included). */
export async function isStaffPhone(db: StaffDb, e164: string): Promise<boolean> {
  if (!e164) return false;
  const user = await db.user.findFirst({ where: { phone: e164, role: { not: UserRole.CLIENT } }, select: { id: true } });
  return user !== null;
}

/** The staff numbers among `e164s`, in one query (lists flag them: `blocked: 'STAFF'`, `staff: true`). */
export async function staffPhones(db: StaffDb, e164s: readonly string[]): Promise<Set<string>> {
  const numbers = [...new Set(e164s.filter((value) => typeof value === 'string' && value.length > 0))];
  if (numbers.length === 0) return new Set();
  const rows = await db.user.findMany({
    where: { phone: { in: numbers }, role: { not: UserRole.CLIENT } },
    select: { phone: true },
  });
  return new Set(rows.map((row) => row.phone).filter((phone): phone is string => typeof phone === 'string'));
}

/** 409 CLIENT_PHONE_IS_STAFF `{ field }` when the number belongs to a staff login. */
export async function assertNotStaffPhone(db: StaffDb, e164: string, field: 'secondPhone' | 'phone'): Promise<void> {
  if (await isStaffPhone(db, e164)) throw new AppError('CLIENT_PHONE_IS_STAFF', { field });
}
