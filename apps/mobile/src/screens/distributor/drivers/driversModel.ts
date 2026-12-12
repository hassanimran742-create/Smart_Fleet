import type { TFunction } from 'i18next';
import {
  ORDER_STAGES,
  REFILL_STAGES,
  type DistributorDriverDto,
  type DistributorDriversDto,
  type OrderStage,
  type RefillStage,
} from '@smartfleet/shared-types';

/**
 * [launch] The rules of "Your drivers" (UX_MOBILE §7.3 S23 and Home's row; API_CONTRACT §7.3
 * `GET /distributor/drivers`), as plain logic over the shared types: the words, when a driver's dot shows, and
 * where the map looks. It imports no react-native, so the API's unit tests can load it; DriversScreen.tsx and
 * HomeScreen.tsx only render it.
 *
 * The server sends a driver's position only when his phone reported it in the last 3 minutes, with its age
 * (`ageSeconds`, on the database clock). The phone keeps that limit between polls and offline: once the age plus
 * the time since the answer came reaches {@link DOT_MAX_AGE_S}, his dot and distance lines hide and he reads "No
 * location right now", the same words as a position the server holds back.
 */

/** A dot hides at this age (s): the server's `SHOP_POSITION_MAX_AGE_MINUTES` (3) × 60. */
export const DOT_MAX_AGE_S = 180;

/** The zoom on one driver after his map button: the order card's (OrderDetailScreen `TRACKING_DELTA`). */
export const FOCUS_DELTA = 0.03;

/** The map never shows a smaller span than this (one point, or points close together). */
export const MIN_DELTA = 0.03;

/** Room around the points: the map shows their span × 1.5. */
const SPAN_PADDING = 1.5;

/** react-native-maps' `Region`, written out here so nothing imports that package but components/AppMap. */
export type MapRegion = { latitude: number; longitude: number; latitudeDelta: number; longitudeDelta: number };

/**
 * Where the map looks: `'all'` fits the store and every dot (the default); `{ driverId }` follows one driver
 * (after his map button); `'free'` after the person moved the map: nothing moves by itself until "Show all".
 */
export type CameraMode = 'all' | 'free' | { driverId: string };

type Driver = DistributorDriverDto;
type ShopOrder = Driver['orders'][number];
type ShopRefill = Driver['refills'][number];
type Point = { lat: number; lng: number };

const KNOWN_ORDER_STAGES: ReadonlySet<string> = new Set(ORDER_STAGES);
const KNOWN_REFILL_STAGES: ReadonlySet<string> = new Set(REFILL_STAGES);

function isOrderStage(stage: string): stage is OrderStage {
  return KNOWN_ORDER_STAGES.has(stage);
}

function isRefillStage(stage: string): stage is RefillStage {
  return KNOWN_REFILL_STAGES.has(stage);
}

/** The age of his report now (s): the server's age plus the time since that answer came; null without one. */
function ageNow(driver: Driver, fetchedAt: number, now: number): number | null {
  if (!driver.position) return null;
  return driver.position.ageSeconds + Math.max(0, now - fetchedAt) / 1000;
}

/** His dot, while his report is under {@link DOT_MAX_AGE_S} old; otherwise null. */
export function dotOf(driver: Driver, fetchedAt: number, now: number): Point | null {
  const age = ageNow(driver, fetchedAt, now);
  if (!driver.position || age === null || age >= DOT_MAX_AGE_S) return null;
  return { lat: driver.position.lat, lng: driver.position.lng };
}

/** "Updated just now" under a minute, then "Updated 2 min ago"; "No location right now" without a dot. */
export function freshnessText(t: TFunction, driver: Driver, fetchedAt: number, now: number): string {
  const age = ageNow(driver, fetchedAt, now);
  if (age === null || !dotOf(driver, fetchedAt, now)) return t('home.drivers.noLocation');
  if (age < 60) return t('home.drivers.updatedNow');
  return t('home.drivers.updatedMin', { count: Math.floor(age / 60) });
}

/** What screen readers hear for a driver's header: "Kashif, Updated 1 min ago". */
export function rowLabel(t: TFunction, driver: Driver, fetchedAt: number, now: number): string {
  return `${driver.name}, ${freshnessText(t, driver, fetchedAt, now)}`;
}

/**
 * One of the shop's orders the driver has: "AG-0142 · On the way to Sana". Any other stage reads with the chip's
 * word: since 2026-12-12 the server lists an order from the office's assignment, so "AG-0142 · Sana · Driver
 * assigned" and "AG-0142 · Sana · Loading" (the 1.1.0 APK already reads them so). A stage this build doesn't know
 * reads "… · Updating…", so a server that lists more stages one day still reads right in this APK.
 */
export function orderLine(t: TFunction, order: ShopOrder): string {
  if (order.stage === 'ON_THE_WAY') return t('home.drivers.order', { shortCode: order.shortCode, customer: order.customerName });
  const stage = isOrderStage(order.stage) ? t(`stages.order.${order.stage}`) : t('stages.unknown');
  return t('home.drivers.orderStage', { shortCode: order.shortCode, customer: order.customerName, stage });
}

/** One of the shop's refills on his van: "Refill AG-R007 · At the station" (the chip's word, or "Updating…"). */
export function refillLine(t: TFunction, refill: ShopRefill): string {
  const stage = isRefillStage(refill.stage) ? t(`stages.refill.${refill.stage}`) : t('stages.unknown');
  return t('home.drivers.refill', { shortCode: refill.shortCode, stage });
}

/**
 * How far he is: "Under 1 km from Sana" below 1000 m, else "About 3 km from Sana" (whole km); to the shop's store
 * for a refill. Null without a distance (the server sends none while it holds his position back).
 */
export function distanceText(t: TFunction, distanceM: number | null, to: { customer: string } | 'store'): string | null {
  if (distanceM === null || !Number.isFinite(distanceM)) return null;
  if (distanceM < 1000) return to === 'store' ? t('home.drivers.nearStore') : t('home.drivers.nearFrom', { name: to.customer });
  const km = Math.round(distanceM / 1000);
  return to === 'store' ? t('home.drivers.kmFromStore', { count: km }) : t('home.drivers.kmFrom', { count: km, name: to.customer });
}

/** A row under a driver: one of the shop's orders they have (from the assignment) or refills on their van. */
export interface JobRow {
  /** `order` opens Order detail, `refill` the refill. */
  kind: 'order' | 'refill';
  id: string;
  title: string;
  /** The distance line, only while his dot shows. */
  subtitle: string | null;
}

/** His rows in the server's order: the orders first, then the refills. */
export function jobRows(t: TFunction, driver: Driver, fetchedAt: number, now: number): JobRow[] {
  const located = dotOf(driver, fetchedAt, now) !== null;
  return [
    ...driver.orders.map(
      (order): JobRow => ({
        kind: 'order',
        id: order.id,
        title: orderLine(t, order),
        subtitle: located ? distanceText(t, order.distanceM, { customer: order.customerName }) : null,
      }),
    ),
    ...driver.refills.map(
      (refill): JobRow => ({
        kind: 'refill',
        id: refill.id,
        title: refillLine(t, refill),
        subtitle: located ? distanceText(t, refill.distanceM, 'store') : null,
      }),
    ),
  ];
}

/** Home's "Your drivers" line: "Kashif", "Kashif and Imran", "Kashif and 2 more"; null (no row) with nobody listed. */
export function homeDriversLine(t: TFunction, drivers: readonly Driver[]): string | null {
  const [first, second] = drivers;
  if (!first) return null;
  if (!second) return t('home.drivers.lineOne', { name: first.name });
  if (drivers.length === 2) return t('home.drivers.lineTwo', { first: first.name, second: second.name });
  return t('home.drivers.lineMore', { name: first.name, count: drivers.length - 1 });
}

/** A driver's pin on the map: his dot, his name and his first row's words (the pin's callout). */
export interface DriverPin {
  id: string;
  name: string;
  lat: number;
  lng: number;
  line: string;
}

/** The pins of the drivers whose dot shows, in the list's order. */
export function mapPins(t: TFunction, view: DistributorDriversDto, fetchedAt: number, now: number): DriverPin[] {
  return view.drivers.flatMap((driver) => {
    const dot = dotOf(driver, fetchedAt, now);
    if (!dot) return [];
    const first = driver.orders[0] ? orderLine(t, driver.orders[0]) : driver.refills[0] ? refillLine(t, driver.refills[0]) : '';
    return [{ id: driver.id, name: driver.name, lat: dot.lat, lng: dot.lng, line: first }];
  });
}

/** The region around some points: their box's centre, and its span × 1.5, at least {@link MIN_DELTA}. */
export function regionFor(points: readonly [Point, ...Point[]]): MapRegion {
  const lats = points.map((point) => point.lat);
  const lngs = points.map((point) => point.lng);
  const [south, north] = [Math.min(...lats), Math.max(...lats)];
  const [west, east] = [Math.min(...lngs), Math.max(...lngs)];
  return {
    latitude: (south + north) / 2,
    longitude: (west + east) / 2,
    latitudeDelta: Math.max(MIN_DELTA, (north - south) * SPAN_PADDING),
    longitudeDelta: Math.max(MIN_DELTA, (east - west) * SPAN_PADDING),
  };
}

/** The store and every dot: the fit of `'all'`, and the map's first view. */
export function fitAll(view: DistributorDriversDto, fetchedAt: number, now: number): MapRegion {
  const dots = view.drivers.map((driver) => dotOf(driver, fetchedAt, now)).filter((dot): dot is Point => dot !== null);
  return regionFor([view.store, ...dots]);
}

/**
 * Where the map should look now: the fit of the store and every dot, or the followed driver's dot at the order
 * card's zoom; null in `'free'` (the person moved the map). A followed driver without a dot falls back to the fit
 * ({@link settleMode} then makes that the mode).
 */
export function cameraTarget(mode: CameraMode, view: DistributorDriversDto, fetchedAt: number, now: number): MapRegion | null {
  if (mode === 'free') return null;
  if (mode !== 'all') {
    const driver = view.drivers.find((candidate) => candidate.id === mode.driverId);
    const dot = driver ? dotOf(driver, fetchedAt, now) : null;
    if (dot) return { latitude: dot.lat, longitude: dot.lng, latitudeDelta: FOCUS_DELTA, longitudeDelta: FOCUS_DELTA };
  }
  return fitAll(view, fetchedAt, now);
}

/**
 * The mode that holds now: following a driver who lost his dot or left the list becomes `'all'`, and so does any
 * mode while nobody is listed (no map), so the next map opens on the fit. Otherwise the same mode, the same object.
 */
export function settleMode(mode: CameraMode, view: DistributorDriversDto | undefined, fetchedAt: number, now: number): CameraMode {
  if (!view || view.drivers.length === 0) return 'all';
  if (mode === 'all' || mode === 'free') return mode;
  const driver = view.drivers.find((candidate) => candidate.id === mode.driverId);
  return driver && dotOf(driver, fetchedAt, now) ? mode : 'all';
}

/**
 * What the camera aims at, to move it only when that changed: the mode and the region to 4 decimals (about 11 m).
 * Null without a target (`'free'`).
 */
export function cameraKey(mode: CameraMode, region: MapRegion | null): string | null {
  if (!region) return null;
  const where = [region.latitude, region.longitude, region.latitudeDelta, region.longitudeDelta].map((value) => value.toFixed(4));
  return `${typeof mode === 'string' ? mode : `driver:${mode.driverId}`}|${where.join(',')}`;
}
