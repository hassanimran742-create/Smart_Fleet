import { z } from 'zod';
import { latSchema, lngSchema, optionalTextSchema, phoneInputSchema, rupeeAmountSchema, textSchema } from './common.schema';
import { serialTextSchema, tareKgSchema, testMonthSchema } from './cylinder.schema';
import { distributorCodeSchema, optionalCnicSchema, storeInputSchema } from './distributor.schema';
import { validationErrorMap } from './issues';
import { priceAmountSchema } from './pricing.schema';
import { CORRECTION_MAX_PAISA } from './wallet.schema';
import { multiPolygonSchema } from './zone.schema';

/**
 * [Inc 3] The pilot setup file: `npm run pilot:setup -- --file pilot/<name>.json [--test] [--dry-run]`
 * (API_CONTRACT §10.3; there is no HTTP route). This schema checks the file's shape and that every
 * reference inside it resolves; the CLI then checks the rest against the database and the services'
 * rules (zone shapes `ST_IsValid` with area > 0 and no overlap, store and customer pins in an active zone
 * with a price, normalised phones, settings against the registry), and writes everything in one
 * transaction. A refused run names the first bad entry by its JSON path (a field issue's `path`) with its
 * code and English text.
 *
 * Re-runs upsert by natural key: city and zone names, phones, distributor codes, distributor and zone for
 * prices, the cylinder type code, b1208 the maker short name, plate numbers, station names, distributor and
 * phone for customers, b1208 maker + serial for a listed cylinder. So those keys must be unique in the file
 * (`DUPLICATE_ITEM`; a maker's name too, compared as its name key), and references name them: `distributor`
 * is a distributor's `code`, `zone` and `homeZone` a zone's `name`, `cylinderType` a cylinder type's `code`,
 * b1208 `maker` a maker's `shortName` (an unknown one is `INVALID_CHOICE`).
 *
 * Every object is strict: an unknown key is refused (`NOT_ALLOWED`), so a typo can't be silently dropped.
 */

/** A zone shape: a GeoJSON MultiPolygon, or a Polygon read as a one-part MultiPolygon. */
const polygonSchema = z
  .object({ type: z.literal('Polygon'), coordinates: multiPolygonSchema.shape.coordinates.element })
  .strict()
  .transform((polygon) => ({ type: 'MultiPolygon' as const, coordinates: [polygon.coordinates] }));

export const pilotZoneShapeSchema = z.union([multiPolygonSchema.strict(), polygonSchema]);

const cylinderTypeCodeSchema = z.string().trim().toUpperCase().regex(/^[A-Z0-9_.-]{1,40}$/, 'INVALID_FORMAT');

const pilotCitySchema = z
  .object({
    name: textSchema(1, 80),
    countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'INVALID_FORMAT').default('PK'),
  })
  .strict();

const pilotZoneSchema = z
  .object({
    name: textSchema(2, 60),
    shape: pilotZoneShapeSchema,
    /** Archived zones are kept for the record; only active zones may not overlap. */
    active: z.boolean().default(true),
  })
  .strict();

/** An office login: created as SUPER_ADMIN, never a test row (`--test` doesn't mark it). */
const pilotOfficeUserSchema = z
  .object({
    name: textSchema(1, 80),
    phone: phoneInputSchema,
  })
  .strict();

const pilotDistributorSchema = z
  .object({
    code: distributorCodeSchema,
    businessName: textSchema(1, 120),
    /** The shop-keeper's name, the login's name; the business name when left out. */
    ownerName: optionalTextSchema(80),
    phone: phoneInputSchema,
    cnic: optionalCnicSchema,
    store: storeInputSchema.strict(),
  })
  .strict();

const pilotCylinderTypeSchema = z
  .object({
    code: cylinderTypeCodeSchema,
    name: textSchema(1, 80),
    weightKg: z.number().finite().positive().max(1000),
    capacityUnits: z.number().int().min(1).max(100).default(1),
  })
  .strict();

const pilotPriceSchema = z
  .object({
    distributor: distributorCodeSchema,
    zone: textSchema(2, 60),
    /** The delivery cost per order (ADR-08): one flat amount, whatever cylinders the order holds. */
    basePaisa: priceAmountSchema,
    /**
     * Per-size amounts of a file written before 2026-10-26. They are no longer used: setup ignores them and
     * says so in a note (API_CONTRACT §10.5). New files leave the key out.
     */
    sizes: z.array(z.unknown()).max(20).optional(),
    note: optionalTextSchema(200),
  })
  .strict();

const pilotVanSchema = z
  .object({
    plateNo: textSchema(1, 20).transform((plate) => plate.toUpperCase()),
    capacityUnits: z.number().int().min(1).max(1000),
    homeZone: textSchema(2, 60),
  })
  .strict();

const pilotDriverSchema = z
  .object({
    name: textSchema(1, 80),
    phone: phoneInputSchema,
    licenceNo: textSchema(1, 40),
    cnic: optionalCnicSchema,
    /** The driver's van; a driver with no van can't be given trips or refills. */
    van: pilotVanSchema.optional(),
  })
  .strict();

const pilotStationSchema = z
  .object({
    name: textSchema(1, 120),
    address: textSchema(1, 255),
    lat: latSchema,
    lng: lngSchema,
    active: z.boolean().default(true),
  })
  .strict();

/** A maker short name as the file writes it: 2–6 capitals or digits, a letter first ("ALP"). */
const makerShortNameSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9]{1,5}$/, 'INVALID_FORMAT');

/**
 * b1208 (change 8, cylinders.md §5.8): a cylinder maker the office keeps, written after the cylinder types and
 * upserted by its short name (a changed name is updated; a name another maker has refuses the run). A short
 * name is never a distributor code.
 */
const pilotMakerSchema = z
  .object({
    name: textSchema(2, 60),
    shortName: makerShortNameSchema,
  })
  .strict();

/**
 * Labelled starting stock by count, old style (AG-C labels): topped up to `count` per distributor and size,
 * never removed. b1208: allowed only with `--test` (the CLI refuses it otherwise at `stock[i].count`); live
 * stock is listed cylinder by cylinder, or added in the shop app.
 */
const pilotStockCountSchema = z
  .object({
    distributor: distributorCodeSchema,
    cylinderType: cylinderTypeCodeSchema,
    count: z.number().int().min(1).max(500),
    state: z.enum(['FULL', 'EMPTY']).default('FULL'),
  })
  .strict();

/** b1208: one listed cylinder, by maker + stamped serial, with its stamps (T.D "YYYY-MM", T.W in kg). */
const pilotStockCylinderSchema = z
  .object({
    /** The maker's short name ("ALP"), one of the file's `makers`. */
    maker: makerShortNameSchema,
    serial: serialTextSchema,
    cylinderType: cylinderTypeCodeSchema,
    testDate: testMonthSchema,
    tareKg: tareKgSchema,
  })
  .strict();

/**
 * b1208: stock listed cylinder by cylinder (1–2000), each registered by maker + serial into the shop's store
 * (REGISTERED, source REGISTRATION). A re-run leaves an identical cylinder alone; another one with the same
 * maker + serial, or one of another shop, refuses the run naming `stock[i].cylinders[j]`.
 */
const pilotStockCylindersSchema = z
  .object({
    distributor: distributorCodeSchema,
    state: z.enum(['FULL', 'EMPTY']).default('FULL'),
    cylinders: z.array(pilotStockCylinderSchema).min(1).max(2000),
  })
  .strict();

export type PilotStockCountEntry = z.output<typeof pilotStockCountSchema>;
export type PilotStockCylindersEntry = z.output<typeof pilotStockCylindersSchema>;
export type PilotStockEntry = PilotStockCountEntry | PilotStockCylindersEntry;

/** b1208: true for a stock entry that lists its cylinders (else it is the old count form). */
export function isListedStock(entry: PilotStockEntry): entry is PilotStockCylindersEntry {
  return 'cylinders' in entry;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * A stock entry: the cylinders form when it has a `cylinders` key, else the count form. Read by its own form,
 * so a problem is named at its own field (a union would only say the entry is invalid).
 */
const pilotStockSchema = z.unknown().transform((value, ctx): PilotStockEntry => {
  const schema: z.ZodType<PilotStockEntry, z.ZodTypeDef, unknown> =
    isRecord(value) && 'cylinders' in value ? pilotStockCylindersSchema : pilotStockCountSchema;
  const parsed = schema.safeParse(value, { errorMap: validationErrorMap });
  if (parsed.success) return parsed.data;
  // Fatal: the entry has no value to check further (the file's reference rules would read a half entry).
  for (const issue of parsed.error.issues) ctx.addIssue({ ...issue, fatal: true });
  return z.NEVER;
});

/** The matching key of a maker's name (as `makerNameKey` in shared-utils): NFKC, ASCII digits, a–z and 0–9 only. */
function makerKey(name: string): string {
  let text = name.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (ch) => String(ch.charCodeAt(0) - (ch.charCodeAt(0) >= 0x06f0 ? 0x06f0 : 0x0660)));
  try {
    text = text.normalize('NFKC');
  } catch {
    // keep the text as it is
  }
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** A customer, added through the normal rules: a Pakistani mobile, unique per distributor, a pin in an active zone with a price. */
const pilotCustomerSchema = z
  .object({
    distributor: distributorCodeSchema,
    name: textSchema(1, 80),
    phone: phoneInputSchema,
    address: z.object({ label: textSchema(1, 60), lat: latSchema, lng: lngSchema }).strict(),
    notes: optionalTextSchema(200),
  })
  .strict();

/**
 * An opening balance (only with `--test`; a file with any and no `--test` is refused): written once per
 * distributor as a correction ADD with reason OPENING_BALANCE, request key
 * `pilot-setup:opening:<distributorId>`. The note follows the correction rule (10–300 characters).
 */
const pilotOpeningBalanceSchema = z
  .object({
    distributor: distributorCodeSchema,
    amountPaisa: rupeeAmountSchema(CORRECTION_MAX_PAISA),
    note: textSchema(10, 300),
  })
  .strict();

type Issue = { path: (string | number)[]; message: string };

/** Adds DUPLICATE_ITEM on each repeat of `key` (compared upper-cased and trimmed). */
function uniqueBy<T>(items: readonly T[], key: (item: T) => string, path: (index: number) => (string | number)[], out: Issue[]): void {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    const value = key(item).trim().toUpperCase();
    if (seen.has(value)) out.push({ path: path(index), message: 'DUPLICATE_ITEM' });
    seen.add(value);
  });
}

/** Adds INVALID_CHOICE when `value` names nothing in `known` (compared upper-cased and trimmed). */
function mustName(known: ReadonlySet<string>, value: string, path: (string | number)[], out: Issue[]): void {
  if (!known.has(value.trim().toUpperCase())) out.push({ path, message: 'INVALID_CHOICE' });
}

export const pilotSetupFileSchema = z
  .object({
    /** Free text for the people who keep the file; ignored by the CLI. */
    description: optionalTextSchema(500),
    city: pilotCitySchema,
    zones: z.array(pilotZoneSchema).min(1).max(50),
    officeUsers: z.array(pilotOfficeUserSchema).max(10).default([]),
    distributors: z.array(pilotDistributorSchema).min(1).max(50),
    cylinderTypes: z.array(pilotCylinderTypeSchema).min(1).max(20),
    prices: z.array(pilotPriceSchema).max(500).default([]),
    drivers: z.array(pilotDriverSchema).max(100).default([]),
    stations: z.array(pilotStationSchema).max(20).default([]),
    /** b1208: the cylinder makers the office keeps (at most 50), written after the cylinder types. */
    makers: z.array(pilotMakerSchema).max(50).default([]),
    /**
     * Settings to apply, by registry key (for example `topup.account`, `support.phone`,
     * `refill.maxCylinders`, `messaging.allowlist`). The CLI checks each against the registry
     * (`SETTING_UNKNOWN`, `SETTING_INVALID_VALUE`) and writes it with actor SYSTEM `cli:pilot-setup`.
     */
    settings: z.record(z.string().trim().min(1).max(64), z.unknown()).default({}),
    stock: z.array(pilotStockSchema).max(200).default([]),
    customers: z.array(pilotCustomerSchema).max(500).default([]),
    openingBalances: z.array(pilotOpeningBalanceSchema).max(50).default([]),
  })
  .strict()
  .superRefine((file, ctx) => {
    const issues: Issue[] = [];
    uniqueBy(file.zones, (z) => z.name, (i) => ['zones', i, 'name'], issues);
    uniqueBy(file.officeUsers, (u) => u.phone, (i) => ['officeUsers', i, 'phone'], issues);
    uniqueBy(file.distributors, (d) => d.code, (i) => ['distributors', i, 'code'], issues);
    uniqueBy(file.distributors, (d) => d.phone, (i) => ['distributors', i, 'phone'], issues);
    uniqueBy(file.cylinderTypes, (t) => t.code, (i) => ['cylinderTypes', i, 'code'], issues);
    uniqueBy(file.prices, (p) => `${p.distributor}|${p.zone}`, (i) => ['prices', i, 'zone'], issues);
    uniqueBy(file.drivers, (d) => d.phone, (i) => ['drivers', i, 'phone'], issues);
    uniqueBy(file.drivers, (d) => d.licenceNo, (i) => ['drivers', i, 'licenceNo'], issues);
    const plates = new Set<string>();
    file.drivers.forEach((driver, i) => {
      if (!driver.van) return;
      const plate = driver.van.plateNo.trim().toUpperCase();
      if (plates.has(plate)) issues.push({ path: ['drivers', i, 'van', 'plateNo'], message: 'DUPLICATE_ITEM' });
      plates.add(plate);
    });
    uniqueBy(file.stations, (s) => s.name, (i) => ['stations', i, 'name'], issues);
    uniqueBy(file.makers, (m) => m.shortName, (i) => ['makers', i, 'shortName'], issues);
    uniqueBy(file.makers, (m) => makerKey(m.name), (i) => ['makers', i, 'name'], issues);
    const countStock = new Set<string>();
    file.stock.forEach((stock, i) => {
      if (isListedStock(stock)) return;
      const key = `${stock.distributor}|${stock.cylinderType}`.trim().toUpperCase();
      if (countStock.has(key)) issues.push({ path: ['stock', i, 'cylinderType'], message: 'DUPLICATE_ITEM' });
      countStock.add(key);
    });
    uniqueBy(file.customers, (c) => `${c.distributor}|${c.phone}`, (i) => ['customers', i, 'phone'], issues);
    uniqueBy(file.openingBalances, (b) => b.distributor, (i) => ['openingBalances', i, 'distributor'], issues);

    const zones = new Set(file.zones.map((z) => z.name.trim().toUpperCase()));
    const shops = new Set(file.distributors.map((d) => d.code.trim().toUpperCase()));
    const sizes = new Set(file.cylinderTypes.map((t) => t.code.trim().toUpperCase()));
    const makers = new Set(file.makers.map((m) => m.shortName.trim().toUpperCase()));
    file.prices.forEach((price, i) => {
      mustName(shops, price.distributor, ['prices', i, 'distributor'], issues);
      mustName(zones, price.zone, ['prices', i, 'zone'], issues);
    });
    file.drivers.forEach((driver, i) => {
      if (driver.van) mustName(zones, driver.van.homeZone, ['drivers', i, 'van', 'homeZone'], issues);
    });
    // b1208: a listed cylinder's maker + serial once in the whole file (serials compared by their letters and digits).
    const listed = new Set<string>();
    file.stock.forEach((stock, i) => {
      mustName(shops, stock.distributor, ['stock', i, 'distributor'], issues);
      if (!isListedStock(stock)) {
        mustName(sizes, stock.cylinderType, ['stock', i, 'cylinderType'], issues);
        return;
      }
      stock.cylinders.forEach((cylinder, j) => {
        mustName(makers, cylinder.maker, ['stock', i, 'cylinders', j, 'maker'], issues);
        mustName(sizes, cylinder.cylinderType, ['stock', i, 'cylinders', j, 'cylinderType'], issues);
        const key = `${cylinder.maker.trim().toUpperCase()}|${cylinder.serial.toUpperCase().replace(/[^A-Z0-9]/g, '')}`;
        if (listed.has(key)) issues.push({ path: ['stock', i, 'cylinders', j, 'serial'], message: 'DUPLICATE_ITEM' });
        listed.add(key);
      });
    });
    file.customers.forEach((customer, i) => mustName(shops, customer.distributor, ['customers', i, 'distributor'], issues));
    file.openingBalances.forEach((balance, i) => mustName(shops, balance.distributor, ['openingBalances', i, 'distributor'], issues));

    for (const issue of issues) ctx.addIssue({ code: z.ZodIssueCode.custom, path: issue.path, message: issue.message });
  });

export type PilotSetupFileInput = z.input<typeof pilotSetupFileSchema>;
export type PilotSetupFile = z.output<typeof pilotSetupFileSchema>;
