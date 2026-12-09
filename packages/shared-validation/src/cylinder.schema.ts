import { z } from 'zod';
import {
  booleanQuerySchema,
  isoDateSchema,
  latSchema,
  lngSchema,
  optionalTextSchema,
  optionalUuidSchema,
  pageQuerySchema,
  requireBothCoordinates,
  textSchema,
  uuidSchema,
} from './common.schema';
import { LEGACY_SCAN_EVENT_TYPES, SCAN_ENTRY_METHODS } from './internal/codes';

/**
 * Legacy `POST /custody/scan` (driver), locked down for Inc 1 (API_CONTRACT §7.7). Installed apps send
 * `{ qrCode, eventType, tripId, orderId }`.
 * - Only the four driver moves parse; any other `eventType` is `SCAN_EVENT_NOT_ALLOWED` (403).
 * - `tripId` is required, and `orderId` too for DELIVERED and PICKED_UP_EMPTY.
 * - `toCustodyType` and `toCustodyId` are refused: the server derives where a cylinder goes.
 */
export const custodyScanSchema = z
  .object({
    qrCode: textSchema(3, 128),
    eventType: z.enum(LEGACY_SCAN_EVENT_TYPES, { message: 'SCAN_EVENT_NOT_ALLOWED' }),
    tripId: uuidSchema,
    orderId: optionalUuidSchema,
    lat: latSchema.optional(),
    lng: lngSchema.optional(),
    toCustodyType: z.never().optional(),
    toCustodyId: z.never().optional(),
  })
  .superRefine((scan, ctx) => {
    if ((scan.eventType === 'DELIVERED' || scan.eventType === 'PICKED_UP_EMPTY') && scan.orderId === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['orderId'], message: 'REQUIRED' });
    }
    requireBothCoordinates(scan, ctx);
  });
export type CustodyScanInput = z.infer<typeof custodyScanSchema>;

/** The legacy name of {@link custodyScanSchema}. */
export const scanEventSchema = custodyScanSchema;
export type ScanEventInput = CustodyScanInput;

/** The most cylinders one bulk registration may create (API_CONTRACT §7.2). */
export const BULK_REGISTER_MAX = 500;

const blankToUndefined = (value: unknown): unknown =>
  value === null || (typeof value === 'string' && value.trim() === '') ? undefined : value;

/**
 * `POST /cylinders/bulk-register` (office), audited `cylinders.bulk_register` from Inc 1. Exactly one of
 * `quantity` (codes generated `<typeCode>-<8 hex>`) or `serials` (each the serial and the QR value).
 * The first holder is always the distributor's home store: `initialCustodyType` may only be 'STORE'
 * (else `NOT_ALLOWED`), and the service refuses an `initialCustodyId` that isn't the home store
 * (`NOT_ALLOWED`). The legacy screens send both. Unknown distributor or size: 404 `NOT_FOUND`
 * `{field}`; a used serial: 409 `CONFLICT_DUPLICATE`, nothing created.
 */
export const bulkRegisterSchema = z
  .object({
    distributorId: uuidSchema,
    cylinderTypeId: uuidSchema,
    quantity: z.number().int().min(1).max(BULK_REGISTER_MAX).optional(),
    serials: z
      .array(textSchema(3, 128))
      .min(1)
      .max(BULK_REGISTER_MAX)
      .superRefine((serials, ctx) => {
        const seen = new Set<string>();
        serials.forEach((serial, index) => {
          if (seen.has(serial)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index], message: 'DUPLICATE_ITEM' });
          seen.add(serial);
        });
      })
      .optional(),
    state: z.enum(['FULL', 'EMPTY']).default('FULL'),
    initialCustodyType: z.preprocess(
      blankToUndefined,
      z
        .unknown()
        .refine((value) => value === 'STORE', 'NOT_ALLOWED')
        .transform((): 'STORE' => 'STORE')
        .optional(),
    ),
    initialCustodyId: optionalUuidSchema,
  })
  .superRefine((body, ctx) => {
    if (body.quantity === undefined && body.serials === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['quantity'], message: 'REQUIRED' });
    } else if (body.quantity !== undefined && body.serials !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['serials'], message: 'NOT_ALLOWED' });
    }
  });
export type BulkRegisterInput = z.infer<typeof bulkRegisterSchema>;

/** `POST /cylinder-types` (office). Seeded codes look like LPG_11.8KG; the code is kept upper-case. */
export const createCylinderTypeSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_.-]{1,40}$/, 'INVALID_FORMAT'),
  name: textSchema(1, 80),
  weightKg: z.number().finite().positive().max(1000),
  capacityUnits: z.number().int().min(1).max(100),
});
export type CreateCylinderTypeInput = z.infer<typeof createCylinderTypeSchema>;

// ---------- b1208 (change 8): cylinder identity = maker + stamped serial (cylinders.md §4.2) ----------
// The service normalises serials (normalizeSerial, INVALID_SERIAL) and checks the month range
// (isTestMonthInRange, INVALID_TEST_DATE): shared-validation depends on zod only.

/** The most cylinders one `POST /cylinders/register` may add. */
export const CYLINDER_REGISTER_MAX = 100;

/** A test month (T.D), "YYYY-MM". */
export const testMonthSchema = z.string().trim().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'INVALID_TEST_DATE');

/** A tare weight (T.W) in kg: 1.0–150.0, at most one decimal (13.25 is refused). */
export const tareKgSchema = z
  .number({ invalid_type_error: 'INVALID_TARE' })
  .finite()
  .refine((v) => v >= 1 && v <= 150 && Math.abs(v * 10 - Math.round(v * 10)) < 1e-9, 'INVALID_TARE');

/** A serial as read or typed; normalised by the service (INVALID_SERIAL). */
export const serialTextSchema = textSchema(1, 60);

/**
 * `POST /cylinders/register` (DISTRIBUTOR for its own store, or the office with `distributorId`). One batch: one
 * maker, size, test month and state; each cylinder its serial and tare (and its own test month when it differs).
 */
export const registerCylindersSchema = z.object({
  /** Office: required; shop: refused (NOT_ALLOWED), by the service. */
  distributorId: optionalUuidSchema,
  makerId: uuidSchema,
  cylinderTypeId: uuidSchema,
  /** The batch's T.D. */
  testDate: testMonthSchema,
  state: z.enum(['FULL', 'EMPTY']).default('FULL'),
  cylinders: z
    .array(
      z.object({
        serial: serialTextSchema,
        tareKg: tareKgSchema,
        /** This cylinder's own T.D, when it differs. */
        testDate: testMonthSchema.optional(),
        /** QR: the serial came from the camera. */
        entryMethod: z.enum(SCAN_ENTRY_METHODS).default('TYPED'),
      }),
    )
    .min(1)
    .max(CYLINDER_REGISTER_MAX),
});
export type RegisterCylindersInput = z.infer<typeof registerCylindersSchema>;

/** `PATCH /cylinders/:id/stamps`: add or fix a cylinder's stamps. */
export const cylinderStampsSchema = z.object({
  makerId: uuidSchema,
  serial: serialTextSchema,
  testDate: testMonthSchema,
  tareKg: tareKgSchema,
  /** A size change (cylinders §5.2 c). */
  cylinderTypeId: optionalUuidSchema,
  /** The office, when it replaces stamps already set. */
  reason: optionalTextSchema(300, 5),
});
export type CylinderStampsInput = z.infer<typeof cylinderStampsSchema>;

/** `POST /cylinder-makers` (office). */
export const createCylinderMakerSchema = z.object({
  name: textSchema(2, 60),
  shortName: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z][A-Z0-9]{1,5}$/, 'INVALID_FORMAT'),
});
export type CreateCylinderMakerInput = z.infer<typeof createCylinderMakerSchema>;

/** `PATCH /cylinder-makers/:id` (office): rename, change the short name, archive or restore. */
export const updateCylinderMakerSchema = z
  .object({
    name: textSchema(2, 60).optional(),
    shortName: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z][A-Z0-9]{1,5}$/, 'INVALID_FORMAT')
      .optional(),
    isActive: z.boolean().optional(),
  })
  .refine((b) => b.name !== undefined || b.shortName !== undefined || b.isActive !== undefined, {
    message: 'REQUIRED',
    path: ['name'],
  });
export type UpdateCylinderMakerInput = z.infer<typeof updateCylinderMakerSchema>;

/** `GET /cylinder-makers?includeArchived=true` (office only; ignored for others). */
export const cylinderMakersQuerySchema = z.object({ includeArchived: booleanQuerySchema.optional() });
export type CylinderMakersQuery = z.infer<typeof cylinderMakersQuerySchema>;

/** `GET /cylinders/:code/history?makerId=`: the maker picked on "Which maker?". */
export const cylinderHistoryQuerySchema = z.object({ makerId: optionalUuidSchema });
export type CylinderHistoryQuery = z.infer<typeof cylinderHistoryQuerySchema>;

/** `GET /admin/cylinders` (office), newest first, with the §1.3 cursor rules (`cursor`, `limit` 1–100). */
export const adminCylindersQuerySchema = pageQuerySchema.extend({
  distributorId: uuidSchema,
  makerId: optionalUuidSchema,
  /** A business date. */
  addedFrom: isoDateSchema.optional(),
  /** Registered by a typed serial. */
  typed: booleanQuerySchema.optional(),
  q: optionalTextSchema(60, 1),
});
export type AdminCylindersQuery = z.infer<typeof adminCylindersQuerySchema>;
